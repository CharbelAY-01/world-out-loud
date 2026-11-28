<#
.SYNOPSIS
  Run every free, deterministic quality gate (same as CI): lint, format, types, tests, builds.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\run_checks.ps1
  powershell -ExecutionPolicy Bypass -File scripts\run_checks.ps1 -WithMl -WithE2E
#>
param([switch]$WithMl, [switch]$WithE2E)
$Root = Split-Path -Parent $PSScriptRoot
$py = "$Root\backend\.venv\Scripts\python.exe"
$failed = @()
function Step($name, [scriptblock]$cmd) {
  Write-Host "`n=== $name" -ForegroundColor Cyan
  & $cmd
  if ($LASTEXITCODE -ne 0) { $script:failed += $name; Write-Host "FAIL: $name" -ForegroundColor Red }
  else { Write-Host "PASS: $name" -ForegroundColor Green }
}
Set-Location $Root
Step "source files tracked by git (guards against an over-broad .gitignore)" {
  $ignored = git ls-files --others --ignored --exclude-standard -- backend/app apps/mobile-pwa/src apps/dashboard/src packages |
    Where-Object { $_ -notmatch "__pycache__|\.pyc$|node_modules" }
  if ($ignored) { Write-Host "ignored source files:`n$($ignored -join "`n")"; $global:LASTEXITCODE = 1 } else { $global:LASTEXITCODE = 0 }
}
Step "database for the tests (PostgreSQL + pgvector, docker compose up -d db)" {
  try { & "$Root\scripts\windows\start-db.ps1"; $global:LASTEXITCODE = 0 } catch { Write-Host $_; $global:LASTEXITCODE = 1 }
}
Set-Location "$Root\backend"
Step "ruff lint" { & .\.venv\Scripts\ruff.exe check app tests ..\scripts }
Step "ruff format" { & .\.venv\Scripts\ruff.exe format --check app tests }
Step "mypy" { & $py -m mypy app }
Step "pytest (deterministic)" { & $py -m pytest -q }
if ($WithMl) { $env:HF_HUB_OFFLINE = "1"; Step "pytest (real models, -m ml)" { & $py -m pytest -q -m ml } }
Step "pip-audit" { & $py -m pip_audit --progress-spinner off }
Set-Location $Root
Step "frontend typecheck" { npm run typecheck }
Step "frontend lint" { npm run lint }
Step "frontend unit tests" { npm run test }
Step "frontend build" { npm run build }
if ($WithE2E) {
  Step "mobile e2e" { npm run e2e -w @wol/mobile-pwa }
  Step "dashboard e2e" { npm run e2e -w @wol/dashboard }
}
if ($failed.Count) { Write-Host "`nFAILED: $($failed -join ', ')" -ForegroundColor Red; exit 1 }
Write-Host "`nAll checks passed." -ForegroundColor Green
