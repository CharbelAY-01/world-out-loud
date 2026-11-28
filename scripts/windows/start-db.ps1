<#
.SYNOPSIS
  Start the PostgreSQL 17 + pgvector database (compose service "db", container world-out-loud-db) and wait
  until it is healthy. Idempotent: does nothing but wait if it is already running.
.DESCRIPTION
  Needs Docker Desktop (free for personal/education use). The database is published on 127.0.0.1:15432 only
  (this computer); data lives in the Docker volume world-out-loud_wol-pg. Stop it with: docker compose stop db
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\start-db.ps1
#>
param([int]$TimeoutSeconds = 90)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw "docker not found. Install/start Docker Desktop, or point WOL_DATABASE_URL at another PostgreSQL 17 + pgvector server."
}
Push-Location $Root
try {
  docker compose up -d db
  if ($LASTEXITCODE) { throw "docker compose up -d db failed (is Docker Desktop running?)" }
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  do {
    $health = (docker inspect -f "{{.State.Health.Status}}" world-out-loud-db 2>$null)
    if ($health -eq "healthy") { Write-Host "Database ready: 127.0.0.1:15432 (PostgreSQL 17 + pgvector)"; return }
    Start-Sleep -Seconds 1
  } while ((Get-Date) -lt $deadline)
  throw "database did not become healthy within $TimeoutSeconds s (docker logs world-out-loud-db)"
} finally {
  Pop-Location
}
