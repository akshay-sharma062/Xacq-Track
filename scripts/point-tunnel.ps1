#Requires -Version 5.1
<#
  D-32 — CloudFlare quick-tunnel self-heal (ARG-ONLY; the PO starts the tunnel).

  Usage:
    .\scripts\point-tunnel.ps1 <LIVE-HOST>   # re-point everything at a host
                                              # you already see running
    .\scripts\point-tunnel.ps1               # no host -> print instructions,
                                              # DO NOT auto-start, exit 0

  D-32 removes D-31's auto-start: this script NEVER starts cloudflared. The PO
  starts the tunnel themselves (`pnpm tunnel:start`) and pastes the free URL
  they see. That way a running tunnel is not disturbed / replaced.

  What the ARG mode does:
    1. Normalize the arg (accept it with or without a scheme; strip a trailing
       slash).
    2. Update .env PUBLIC_BASE_URL in place (all other .env keys untouched).
    3. Re-point every ACTIVE WebhookEndpoint.inboundUrl to the host
       (pnpm webhooks:refresh-url, explicit-base arg; idempotent).
    4. Verify reachability (GET {host}/xt.js until 200, retrying for the
       Cloudflare edge propagation lag; the app keeps running).
    5. Print ALL the dashboard URLs + which 2 to update: the 2 CashFree lines
       (Cracckify + test) are the ones the PO pastes; flexi / lovable /
       tagmango are informational — no dashboard URL to paste, just confirms
       the refresh re-pointed them.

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
  Write-Host "  started, wait a couple of minutes and re-run the same command; if it is" -ForegroundColor Red
  Write-Host "  an OLD subdomain with no cloudflared bound to it, start a fresh tunnel" -ForegroundColor Red
  Write-Host "  (pnpm tunnel:start) and re-point at THAT url." -ForegroundColor Red
  return $false
}

# -------------------------------------------------------------------
# 1. NO ARG: print the instructions, DO NOT auto-start, exit 0
# -------------------------------------------------------------------
if ($args.Count -lt 1 -or [string]::IsNullOrWhiteSpace($args[0])) {
  Write-Host "No host given - this script does NOT auto-start a tunnel (D-32)." -ForegroundColor Yellow
  Write-Host "The PO starts the tunnel, then re-runs this command with the URL." -ForegroundColor Yellow
  Write-Host ""
  Write-Host "  Steps for this rotation:" -ForegroundColor Cyan
  Write-Host "    1. Start the quick tunnel:          pnpm tunnel:start"
  Write-Host "       (or: cloudflared tunnel --url http://localhost:3000)"
  Write-Host "    2. Read the URL cloudflared prints, e.g. https://foo-bar.trycloudflare.com"
  Write-Host "    3. Re-point everything at it:       pnpm tunnel:point <that-URL>"
  Write-Host "    4. Update the 2 CashFree dashboard URLs to the lines that run prints."
  Write-Host "    5. Drive a real CashFree payment -> a receipt lands in /cashfree-leads."
  Write-Host ""
  Write-Host "  If a tunnel is already running, copy its URL from the cloudflared log /"
  Write-Host "  terminal and run:  pnpm tunnel:point <that-URL>"
  Write-Host "  (the app keeps running; only the URLs are re-pointed.)"
  exit 0
}

# -------------------------------------------------------------------
# 2. ARG MODE: normalize the host + re-point .env + all active connections
# -------------------------------------------------------------------
$liveHost = $args[0].Trim().TrimEnd('/')
# D-32: accept the arg with or without a scheme; canonical form is the BARE
# host so every consumer builds the same URL. The consumers below (.env /
# refresh-url / dashboard paste) need the https scheme, so a SCHEME-PREFIXED
# copy is what they receive -- this keeps the DB inboundUrls identical to the
# printed paste URLs (a scheme-less base would yield non-pasteable URLs).
$liveHost = $liveHost -replace '^https?://', ''
$fullHost = "https://" + $liveHost

Write-Host "Using provided live host: $fullHost" -ForegroundColor Cyan

# (a) normalize .env (idempotent: only rewrites PUBLIC_BASE_URL)
Write-Host "Re-pointing .env + all active webhook connections to $fullHost ..." -ForegroundColor Cyan
Update-EnvBase $fullHost

# (b) re-point every ACTIVE WebhookEndpoint.inboundUrl (idempotent)
& pnpm webhooks:refresh-url $fullHost   # explicit base (also already in .env)

# (c) verify reachability (retry for the Cloudflare edge propagation lag; the
#     app keeps running throughout)
Write-Host "Verifying reachability of $fullHost ..." -ForegroundColor Cyan
Test-Reachable $fullHost | Out-Null

# (d) print ALL the dashboard URLs + which 2 to update
Write-Host ""
Write-Host "=== DASHBOARD URLS FOR THIS ROTATION (update the 2 marked UPDATE) ===" -ForegroundColor Green
Write-Host ""
Write-Host "  [UPDATE] CashFree-Cracckify  : $fullHost/api/webhooks/cashfree?client=cl_fml-new&conn=cmwvtrsn70011izp8r2m99eru"
Write-Host "           (CashFree dashboard -> the 'Cracckify' webhook -> replace the old subdomain, or paste fresh)"
Write-Host "  [UPDATE] CashFree-test       : $fullHost/api/webhooks/cashfree?client=cl_fml-new&conn=cmx092w6k000vizs0yjlq9p2d"
Write-Host ""
Write-Host "  [info]   flexi / lovable / tagmango were re-pointed in the refresh above"
Write-Host "           (no dashboard URL to paste for those - the app UI Admin -> Webhooks &"
Write-Host "           API keys shows their current URLs)."
Write-Host ""
Write-Host "  Next: update the 2 CashFree dashboard URLs above, then drive a real payment ->"
Write-Host "  a receipt should land in /cashfree-leads. If the tunnel rotates again, just"
Write-Host "  re-run this command with the new URL."
