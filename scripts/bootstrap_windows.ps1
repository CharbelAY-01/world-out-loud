<#
.SYNOPSIS
  One-time setup on Windows (CPU only, no admin rights, no paid services).
.DESCRIPTION
  Creates backend\.venv (Python 3.11 via uv if available, else py -3.11), installs pinned backend
  dependencies (CPU torch), installs the npm workspace, creates .env, starts the PostgreSQL + pgvector
  database (Docker, scripts\windows\start-db.ps1) and downloads open models.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\bootstrap_windows.ps1
  powershell -ExecutionPolicy Bypass -File scripts\bootstrap_windows.ps1 -SkipModels -CoreOnly
#>
param(
  [switch]$SkipModels,
  [switch]$CoreOnly,   # no ML extras (fast; deterministic fallbacks only)
  [switch]$WithVlm     # also download SmolVLM-256M (CPU-feasible VLM)
)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Need($cmd, $hint) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "$cmd not found. $hint" }
}
Need node "Install Node.js 20+ from https://nodejs.org (free)."
Need git "Install Git for Windows (free)."
Need docker "Install Docker Desktop (free for personal/education use): it runs the PostgreSQL + pgvector database."

$py = $null
if (Get-Command uv -ErrorAction SilentlyContinue) {
  Write-Host "== creating backend\.venv with uv (Python 3.11)"
  uv venv --python 3.11 backend\.venv
  $pip = { param($a) uv pip install --python backend\.venv\Scripts\python.exe @a }
} else {
  Need py "Install Python 3.11 from https://python.org (free) or uv (https://docs.astral.sh/uv/)."
  Write-Host "== creating backend\.venv with py -3.11"
  py -3.11 -m venv backend\.venv
  backend\.venv\Scripts\python.exe -m pip install --upgrade pip
  $pip = { param($a) backend\.venv\Scripts\python.exe -m pip install @a }
}
$py = "backend\.venv\Scripts\python.exe"

if ($CoreOnly) {
  & $pip @("-e", "backend[dev]")
} else {
  Write-Host "== installing CPU torch (no CUDA download)"
  & $pip @("torch==2.14.1", "torchvision==0.29.1", "--index-url", "https://download.pytorch.org/whl/cpu")
  & $pip @("-e", "backend[ml,dev]")
}

Write-Host "== ffmpeg check (bundled via imageio-ffmpeg; a system ffmpeg on PATH is used if present)"
& $py -c "import imageio_ffmpeg,subprocess; e=imageio_ffmpeg.get_ffmpeg_exe(); print(e); print(subprocess.run([e,'-hide_banner','-version'],capture_output=True,text=True).stdout.splitlines()[0])"

Write-Host "== npm workspace install"
npm install --no-audit --no-fund

if (-not (Test-Path .env)) {
  Copy-Item .env.example .env
  $pw = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 20 | ForEach-Object { [char]$_ })
  $sk = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })
  (Get-Content .env) -replace '^WOL_ADMIN_PASSWORD=.*', "WOL_ADMIN_PASSWORD=$pw" -replace '^WOL_SECRET_KEY=.*', "WOL_SECRET_KEY=$sk" | Set-Content -Encoding utf8 .env
  Write-Host "== created .env (admin password is in .env; it is gitignored)"
}

Write-Host "== starting the database (PostgreSQL 17 + pgvector in Docker; the server creates the schema on start)"
& "$Root\scripts\windows\start-db.ps1"

if (-not $SkipModels -and -not $CoreOnly) {
  Write-Host "== downloading open models (first time ~3-6 GB)"
  $env:HF_HUB_DISABLE_SYMLINKS_WARNING = "1"
  if ($WithVlm) { & $py scripts\download_models.py --with-vlm } else { & $py scripts\download_models.py }
}
Write-Host "`nDone. Next: scripts\dev_windows.ps1 (dev servers) or scripts\demo_setup.ps1 (phone demo over LAN HTTPS)."
