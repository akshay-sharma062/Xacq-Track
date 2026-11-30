#Requires -Version 5.1
<#
  D-31 — CloudFlare quick-tunnel self-heal.

  Usage:
    .\scripts\point-tunnel.ps1 <LIVE-HOST>   # re-point everything at a host
                                              # you already see running
    .\scripts\point-tunnel.ps1               # start a fresh cloudflared,
                                              # capture its host, then re-point

  What it does (both modes end the same way):
    1. Resolve the live host (from the arg, or by starting cloudflared and
       parsing the free URL it prints).
    2. Update .env PUBLIC_BASE_URL in place (all other .env keys untouched).
    3. Re-point every ACTIVE WebhookEndpoint.inboundUrl to the host
       (pnpm webhooks:refresh-url, explicit-base arg; idempotent).
    4. Verify reachability (GET {host}/xt.js until 200, retrying for the
       Cloudflare edge propagation lag; the app keeps running).
    5. Print the fresh dashboard URLs to paste (CashFree Cracckify + test,
       and a pointer to the full 6-row list from the refresh output).

  NOTE: $liveHost (not $host — $host is a reserved PowerShell automatic
  variable and MUST NOT be used as a normal variable).
#>
$ErrorActionPreference = "Stop"
$Repo   = Split-Path -Parent $PSScriptRoot   # D:\Xacq-Track
Set-Location $Repo

function Update-EnvBase([string]$liveHost) {
  $envPath = Join-Path $Repo ".env"
  $lines   = [System.IO.File]::ReadAllLines($envPath)
  $found   = $false
  $out     = New-Object System.Collections.Generic.List[string]
  foreach ($l in $lines) {
    if ($l -match '^PUBLIC_BASE_URL\s*=') { $out.Add('PUBLIC_BASE_URL="' + $liveHost + '"'); $found = $true }
    else { $out.Add($l) }
  }
  if (-not $found) { $out.Add('PUBLIC_BASE_URL="' + $liveHost + '"') }
  [System.IO.File]::WriteAllLines($envPath, $out)
  Write-Host "  .env PUBLIC_BASE_URL -> $liveHost" -ForegroundColor Green
}

function Get-Fresh-CloudFlared-Host {
  # Stop any running cloudflared so there is exactly ONE live quick tunnel.
  $procs = Get-Process -Name cloudflared -ErrorAction SilentlyContinue
  if ($procs) {
    Write-Host "Stopping $($procs.Count) running cloudflared process(es)..." -ForegroundColor Yellow
    Stop-Process -Name cloudflared -Force
    Start-Sleep -Seconds 2
  }
  # Start-Process needs DIFFERENT files for stdout and stderr (redirecting both
  # to one file throws), so split them. cloudflared prints the free URL to
  # STDERR, so poll BOTH (guarding the read until each file exists).
  $outLog = Join-Path $env:TEMP "cloudflared-quick.out.log"
  $errLog = Join-Path $env:TEMP "cloudflared-quick.err.log"
  if (Test-Path $outLog) { Remove-Item $outLog -Force -ErrorAction SilentlyContinue }
  if (Test-Path $errLog) { Remove-Item $errLog -Force -ErrorAction SilentlyContinue }
  # Read the log with a SHARED read handle so we can poll while cloudflared is
  # still writing it (ReadAllText takes an exclusive handle and fails on the
  # in-flight redirect file).
  function Read-Log([string]$p) {
    if (-not (Test-Path $p)) { return "" }
    $fs = [System.IO.File]::Open($p, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    try {
      $sr = [System.IO.StreamReader]::new($fs, [System.Text.Encoding]::UTF8)
      return $sr.ReadToEnd()
    } finally {
      $sr.Dispose()
      $fs.Dispose()
    }
  }
  Write-Host "Starting cloudflared quick tunnel -> http://localhost:3000 (logs: $outLog, $errLog)" -ForegroundColor Cyan
  Start-Process -FilePath "cloudflared" `
    -ArgumentList @("tunnel", "--url", "http://localhost:3000") `
    -RedirectStandardOutput $outLog -RedirectStandardError $errLog `
    -NoNewWindow -PassThru | Out-Null
  # cloudflared prints the free URL to stderr, ~5-15s in. Poll for it.
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Seconds 2
    $txt = (Read-Log $outLog) + " " + (Read-Log $errLog)
    $m = [regex]::Match($txt, 'https://[a-z0-9-]+\.trycloudflare\.com')
    if ($m.Success) { return $m.Value.TrimEnd('/') }
  }
  Write-Error "cloudflared started but the free URL did not appear in $outLog / $errLog after 80s. Open them and check."
  exit 1
}

function Test-Reachable([string]$liveHost) {
  # The Cloudflare edge can lag a brand-new subdomain for a few minutes;
  # retry so a still-propagating host does not read as a failure.
  for ($i = 0; $i -lt 30; $i++) {
    try {
      $r = Invoke-WebRequest -Uri "$liveHost/xt.js" -UseBasicParsing -TimeoutSec 15
      if ($r.StatusCode -eq 200) {
        Write-Host "  Reachable: $liveHost/xt.js -> 200" -ForegroundColor Green
        return $true
      }
      Write-Host "  attempt $($i+1): status $($r.StatusCode) (edge may still be warming up)..." -ForegroundColor DarkYellow
    } catch {
      Write-Host "  attempt $($i+1): not reachable yet ($($_.Exception.Message))" -ForegroundColor DarkYellow
    }
    Start-Sleep -Seconds 5
  }
  Write-Host "  WARNING: $liveHost still not reachable after 150s. If it was just" -ForegroundColor Red
  Write-Host "  created, wait a couple of minutes and retry; if it is an OLD" -ForegroundColor Red
  Write-Host "  subdomain with no cloudflared bound to it, run: .\scripts\point-tunnel.ps1  (no arg)" -ForegroundColor Red
  return $false
}

# ---- resolve the live host --------------------------------------------
if ($args.Count -ge 1 -and $args[0]) {
  $liveHost = $args[0].Trim().TrimEnd('/')
  if ($liveHost -notmatch '^https?://') { $liveHost = "https://" + $liveHost }
  Write-Host "Using provided live host: $liveHost" -ForegroundColor Cyan
} else {
  Write-Host "No host given - starting a FRESH cloudflared quick tunnel..." -ForegroundColor Cyan
  $liveHost = Get-Fresh-CloudFlared-Host
  Write-Host "New live host: $liveHost" -ForegroundColor Green
}

# ---- point everything at it -------------------------------------------
Write-Host "Re-pointing .env + all active webhook connections to $liveHost ..." -ForegroundColor Cyan
Update-EnvBase $liveHost
& pnpm webhooks:refresh-url $liveHost   # explicit base (also already in .env)

Write-Host "Verifying reachability of $liveHost ..." -ForegroundColor Cyan
Test-Reachable $liveHost | Out-Null

# ---- tell the PO exactly what to paste ---------------------------------
Write-Host ""
Write-Host "=== PASTE THESE INTO THE DASHBOARD (this rotation) ===" -ForegroundColor Green
Write-Host "CashFree Cracckify : $liveHost/api/webhooks/cashfree?client=cl_fml-new&conn=cmwvtrsn70011izp8r2m99eru"
Write-Host "CashFree-test      : $liveHost/api/webhooks/cashfree?client=cl_fml-new&conn=cmx092w6k000vizs0yjlq9p2d"
Write-Host " (all 6 active connections - flexi / lovable / tagmango / both cashfree -"
Write-Host "  were re-pointed in the refresh output above; the app UI Admin ->"
Write-Host "  Webhooks & API keys shows the current URLs.)"
Write-Host ""
Write-Host "Next: in the CashFree dashboard, update the Cracckify webhook URL to the line"
Write-Host "above, then Send Test Webhook / drive a real payment -> a receipt should"
Write-Host "land in /cashfree-leads. If the tunnel rotates again, just re-run this script."
