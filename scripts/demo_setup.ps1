<#
.SYNOPSIS
  Live demo shortcut: trusted HTTPS setup (first run only) + secure start on one origin.
.DESCRIPTION
  Wraps scripts\windows\setup-https.ps1 (local CA + server certificate with the LAN IP in its SAN) and
  scripts\windows\start-secure.ps1 (builds both apps; FastAPI serves /m/, /dashboard/, /api and WSS signaling).
  The old self-signed certificate flow (scripts\make_cert.py) is superseded: it produced browser warnings.
#>
param([switch]$Seed, [switch]$SkipBuild, [int]$Port = 8443, [string]$Ip)
$Here = $PSScriptRoot
$Root = Split-Path -Parent $Here
if (-not (Test-Path "$Root\certs\wol-server.pem")) {
  if ($Ip) { & "$Here\windows\setup-https.ps1" -Ip $Ip } else { & "$Here\windows\setup-https.ps1" }
}
$args2 = @{ Port = $Port }
if ($Seed) { $args2.Seed = $true }
if ($SkipBuild) { $args2.SkipBuild = $true }
& "$Here\windows\start-secure.ps1" @args2
