# start-quick-tunnel.ps1
# Starts a Cloudflare Quick Tunnel (ephemeral, random subdomain).
# Creates an isolated temporary config to avoid the global config.yml
# which contains Named Tunnel rules that cause 404s.

param()

$ErrorActionPreference = "Stop"

# Check Next.js is running on port 8080 (accept any response — 200, 307, etc.)
try {
    $r = Invoke-WebRequest -Uri "http://localhost:8080/" -UseBasicParsing -TimeoutSec 5 -MaximumRedirection 0 -ErrorAction Stop
    Write-Host "Next.js is running on port 8080 (status: $($r.StatusCode))"
} catch {
    if ($_.Exception.Response.StatusCode.value__ -match "^(200|301|302|307|308)$") {
        Write-Host "Next.js is running on port 8080 (redirect detected)"
    } else {
        Write-Host "ERROR: Next.js is not running on port 8080." -ForegroundColor Red
        Write-Host "Start it with: pnpm dev -p 8080" -ForegroundColor Yellow
        exit 1
    }
}

# Create an isolated temporary config file (no ingress rules, no named tunnel)
$tempConfig = Join-Path $env:TEMP "cloudflared-quick-tunnel.yml"
$configContent = @"
# Isolated config for Quick Tunnel — no named tunnel, no ingress rules.
# This avoids the global ~/.cloudflared/config.yml which has Named Tunnel
# rules that cause 404s on Quick Tunnel requests.
"@
Set-Content -Path $tempConfig -Value $configContent -Encoding UTF8

Write-Host "Starting Cloudflare Quick Tunnel..." -ForegroundColor Cyan
Write-Host "Press Ctrl+C to stop.`n" -ForegroundColor Gray

try {
    cloudflared tunnel --url http://localhost:8080 --config $tempConfig
} finally {
    Remove-Item $tempConfig -Force -ErrorAction SilentlyContinue
}
