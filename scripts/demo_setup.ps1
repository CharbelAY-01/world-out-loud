<#
.SYNOPSIS
  Live demo: build both apps and serve everything from ONE HTTPS origin on the LAN (port 8443).
.DESCRIPTION
  1. builds apps/mobile-pwa and apps/dashboard (served by FastAPI at /m/ and /dashboard/)
  2. creates a self-signed LAN certificate (certs/, gitignored) - phones need HTTPS for camera/mic
  3. optionally seeds a clearly-labelled synthetic demo session
  4. starts uvicorn with TLS on 0.0.0.0:8443
  Phone and laptop must be on the same Wi-Fi. Allow Python through Windows Firewall (private network
  only) when prompted. Nothing is exposed to the internet; no tunnel is used.
#>
param([switch]$Seed, [switch]$SkipBuild, [int]$Port = 8443)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$py = "$Root\backend\.venv\Scripts\python.exe"
$env:HF_HUB_DISABLE_SYMLINKS_WARNING = "1"
$env:HF_HUB_OFFLINE = "1"
if (-not $SkipBuild) { npm run build }
& $py scripts\make_cert.py
if ($Seed) { & $py scripts\seed_demo.py --questions }
$env:WOL_ENV = "demo"
$env:WOL_PRELOAD_MODELS = "true"   # warm models in the background so the first answer is not slow
Set-Location "$Root\backend"
& $py -m uvicorn app.main:app --host 0.0.0.0 --port $Port --ssl-keyfile "$Root\certs\wol-dev.key" --ssl-certfile "$Root\certs\wol-dev.crt"
