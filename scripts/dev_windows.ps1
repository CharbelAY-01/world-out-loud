<#
.SYNOPSIS
  Start backend (http://127.0.0.1:8000) + mobile PWA dev server (5173) + dashboard dev server (5174).
.DESCRIPTION
  Opens three PowerShell windows. Stop them with Ctrl+C in each window (or close them).
  For a real phone you need HTTPS: use scripts\demo_setup.ps1 instead, or add -Https here
  (Vite self-signed HTTPS for the mobile dev server, reachable on the LAN).
#>
param([switch]$Https, [switch]$Seed)
$Root = Split-Path -Parent $PSScriptRoot
$env:HF_HUB_DISABLE_SYMLINKS_WARNING = "1"
& "$Root\scripts\windows\start-db.ps1"  # PostgreSQL + pgvector on 127.0.0.1:15432
if ($Seed) { & "$Root\backend\.venv\Scripts\python.exe" "$Root\scripts\seed_demo.py" --questions }
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$Root\backend'; .\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000"
$httpsEnv = if ($Https) { "`$env:WOL_HTTPS='1';" } else { "" }
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$Root\apps\mobile-pwa'; $httpsEnv npx vite --port 5173"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$Root\apps\dashboard'; npx vite --port 5174"
Write-Host "Database  postgresql://127.0.0.1:15432/wol (docker container world-out-loud-db)"
Write-Host "Backend   http://127.0.0.1:8000/docs"
Write-Host "Mobile    $(if ($Https) {'https'} else {'http'})://localhost:5173/m/"
Write-Host "Dashboard http://localhost:5174/dashboard/   (admin password: WOL_ADMIN_PASSWORD in .env, or data\ADMIN_PASSWORD.txt)"
