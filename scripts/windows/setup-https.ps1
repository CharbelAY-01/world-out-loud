<#
.SYNOPSIS
  One-time trusted-HTTPS setup for phone testing on the LAN (free, no admin rights needed).
.DESCRIPTION
  1. Detects this laptop's IPv4 addresses and lets you pick the one the phone will use.
  2. Creates a LOCAL development CA (certs\ca\rootCA-key.pem stays on this laptop - never share it).
  3. Issues a server certificate whose SAN covers localhost, 127.0.0.1, the chosen IP and hostname.
  4. Installs the CA into YOUR Windows user trust store (Windows asks you to confirm).
  5. Exports ONLY the public CA certificate to certs\share\ for installing on test phones.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\setup-https.ps1
  powershell -ExecutionPolicy Bypass -File scripts\windows\setup-https.ps1 -Ip 192.168.1.20 -NoTrustStore
#>
param([string]$Ip, [string[]]$ExtraHost = @(), [switch]$NoTrustStore, [switch]$NewCA)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$py = "$Root\backend\.venv\Scripts\python.exe"
if (-not (Test-Path $py)) { throw "backend\.venv missing - run scripts\bootstrap_windows.ps1 first" }

if (-not $Ip) {
  $cands = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } |
    Sort-Object InterfaceAlias
  if (-not $cands) { throw "No IPv4 network address found. Connect to Wi-Fi first." }
  Write-Host "`nNetwork addresses on this laptop:"
  $i = 0
  foreach ($c in $cands) { $i++; Write-Host ("  [{0}] {1,-16} {2}" -f $i, $c.IPAddress, $c.InterfaceAlias) }
  Write-Host "  (Windows 'Mobile hotspot' is usually 'Local Area Connection* N' = 192.168.137.1)"
  $sel = if ($cands.Count -eq 1) { 1 } else { Read-Host "Which one will the phone use? Enter number" }
  $Ip = @($cands)[[int]$sel - 1].IPAddress
}
Write-Host "`nUsing $Ip"

$caArgs = @("$Root\scripts\https_local_ca.py", "init-ca"); if ($NewCA) { $caArgs += "--force" }
& $py @caArgs
$issueArgs = @("$Root\scripts\https_local_ca.py", "issue", "--ip", $Ip, "--host", $env:COMPUTERNAME.ToLower())
foreach ($h in $ExtraHost) { $issueArgs += @("--host", $h) }
& $py @issueArgs
& $py "$Root\scripts\https_local_ca.py" export | Out-Null

# Private keys: readable only by the current user
foreach ($k in @("$Root\certs\ca\rootCA-key.pem", "$Root\certs\wol-server-key.pem")) {
  icacls $k /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
}

if (-not $NoTrustStore) {
  Write-Host "`nInstalling the local CA into your Windows user trust store (confirm the Windows prompt)..."
  Import-Certificate -FilePath "$Root\certs\share\WorldOutLoud-LocalDevCA.cer" -CertStoreLocation Cert:\CurrentUser\Root | Out-Null
}

$fp = (& $py "$Root\scripts\https_local_ca.py" info | ConvertFrom-Json).ca_sha256
Write-Host "`nDone."
Write-Host "  Phone URL (after starting):  https://$($Ip):8443/m/"
Write-Host "  Public CA for the phone:     $Root\certs\share\WorldOutLoud-LocalDevCA.crt"
Write-Host "  CA SHA-256 fingerprint:      $fp"
Write-Host "  Copy the .crt to the phone by USB cable, Quick Share/AirDrop or e-mail to yourself;"
Write-Host "  install it as a CA certificate (see docs\setup\WINDOWS_HTTPS_PHONE_SETUP.md)."
Write-Host "  NEVER share certs\ca\rootCA-key.pem."
Write-Host "`nNext: powershell -ExecutionPolicy Bypass -File scripts\windows\start-secure.ps1"
