# start-named-tunnel.ps1
# Starts the existing Cloudflare Named Tunnel (xacqora-track.xaccq-track.com).
# Uses the global ~/.cloudflared/config.yml which has the tunnel credentials.

param()

$ErrorActionPreference = "Stop"

# Check Next.js is running
try {
    $r = Invoke-WebRequest -Uri "http://localhost:3000/" -UseBasicParsing -TimeoutSec 5 -ErrorAction Stop
    Write-Host "Next.js is running on port 3000 (status: $($r.StatusCode))"
} catch {
    Write-Host "ERROR: Next.js is not running on port 3000." -ForegroundColor Red
    Write-Host "Start it with: pnpm dev" -ForegroundColor Yellow
    exit 1
}

Write-Host "Starting Named Tunnel (xacqora-track.xaccq-track.com)..." -ForegroundColor Cyan
Write-Host "Press Ctrl+C to stop.`n" -ForegroundColor Gray

# Uses the global ~/.cloudflared/config.yml which has:
#   tunnel: 537a37f7-bd77-44c4-86b7-59264f497276
#   credentials-file: C:\Users\_akshay_\.cloudflared\537a37f7-bd77-44c4-86b7-59264f497276.json
cloudflared tunnel run
