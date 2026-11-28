<#
.SYNOPSIS
  Start World Out Loud on ONE trusted HTTPS origin: phone app /m/, dashboard /dashboard/, REST API /api/,
  WSS signaling /api/v1/rtc/signal. WebRTC media itself is DTLS-SRTP (UDP), negotiated over that WSS.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\start-secure.ps1
  powershell -ExecutionPolicy Bypass -File scripts\windows\start-secure.ps1 -SkipBuild -Port 9443 -Seed
#>
param([int]$Port = 8443, [switch]$SkipBuild, [switch]$Seed, [string]$BindAddress = "0.0.0.0")
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$py = "$Root\backend\.venv\Scripts\python.exe"
$cert = "$Root\certs\wol-server.pem"; $key = "$Root\certs\wol-server-key.pem"
if (-not (Test-Path $cert)) { throw "No server certificate - run scripts\windows\setup-https.ps1 first" }

$busy = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
if ($busy) { throw "Port $Port is already in use (PID $($busy[0].OwningProcess)). Choose another with -Port." }

Set-Location $Root
& "$PSScriptRoot\start-db.ps1"  # PostgreSQL + pgvector (docker compose up -d db, waits until healthy)
if (-not $SkipBuild) { npm run build; if ($LASTEXITCODE) { throw "frontend build failed" } }
if (-not (Test-Path .env)) {
  $pw = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 16 | ForEach-Object { [char]$_ })
  "WOL_ADMIN_PASSWORD=$pw`nHF_HUB_DISABLE_SYMLINKS_WARNING=1" | Set-Content -Encoding utf8 .env
  Write-Host "Created .env with a new dashboard password: $pw"
}
$env:HF_HUB_OFFLINE = "1"; $env:WOL_ENV = "demo"; $env:WOL_PRELOAD_MODELS = "true"
if ($Seed) { & $py scripts\seed_demo.py --questions }

$sans = (& $py scripts\https_local_ca.py info | ConvertFrom-Json).server_sans |
  Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' -and $_ -ne "127.0.0.1" }
Write-Host "`nSecure URLs (certificate covers: $($sans -join ', ')):"
foreach ($ip in $sans) {
  Write-Host "  Phone:     https://$($ip):$Port/m/"
  Write-Host "  Dashboard: https://$($ip):$Port/dashboard/   (open the dashboard with THIS address so its pairing QR is right)"
}
Write-Host "  Check:     powershell -ExecutionPolicy Bypass -File scripts\windows\check-https.ps1 -Port $Port`n"
Set-Location "$Root\backend"
& $py -m uvicorn app.main:app --host $BindAddress --port $Port --ssl-keyfile $key --ssl-certfile $cert
