<#
.SYNOPSIS
  Verify the secure LAN setup (run while start-secure.ps1 is running): certificate chain and SAN, TLS
  handshake against the local CA, HTTPS pages, WSS signaling upgrade, no mixed content, firewall rule.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\check-https.ps1
#>
param([string]$Ip, [int]$Port = 8443)
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$py = "$Root\backend\.venv\Scripts\python.exe"
if (-not $Ip) {
  $Ip = (& $py "$Root\scripts\https_local_ca.py" info | ConvertFrom-Json).server_sans |
    Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' -and $_ -ne "127.0.0.1" } | Select-Object -First 1
}
& $py "$Root\scripts\https_check.py" --ip $Ip --port $Port
$code = $LASTEXITCODE

$rule = Get-NetFirewallRule -Direction Inbound -Enabled True -Action Allow -ErrorAction SilentlyContinue |
  Where-Object { ($_ | Get-NetFirewallPortFilter).LocalPort -contains "$Port" }
if ($rule) { Write-Host "PASS  Windows Firewall allows inbound TCP $Port ($($rule[0].DisplayName))" }
else {
  Write-Host "WARN  No inbound firewall rule for TCP $Port. In an ADMIN PowerShell run:"
  Write-Host "      New-NetFirewallRule -DisplayName 'World Out Loud HTTPS $Port' -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Private"
}
$bases = @(& $py -c "import sys,os; b=sys._base_executable; print(b); print(os.path.realpath(b))") | Select-Object -Unique
$base = $bases[0]
$udp = Get-NetFirewallRule -Direction Inbound -Enabled True -Action Allow -ErrorAction SilentlyContinue |
  Where-Object { ($bases -contains ($_ | Get-NetFirewallApplicationFilter).Program) -and (($_ | Get-NetFirewallPortFilter).Protocol -in @("UDP","Any")) }
if ($udp) { Write-Host "PASS  Windows Firewall allows inbound UDP for $base (WebRTC media)" }
else {
  Write-Host "WARN  WebRTC media uses UDP on dynamic ports; no inbound UDP rule for $base. In an ADMIN PowerShell run:"
  Write-Host "      New-NetFirewallRule -DisplayName 'World Out Loud WebRTC media (Python)' -Direction Inbound -Protocol UDP -Program '$base' -Action Allow -Profile Private,Public"
}
$profile = (Get-NetConnectionProfile | Select-Object -First 1).NetworkCategory
if ($profile -eq "Public") { Write-Host "NOTE  This network is 'Public' in Windows; rules limited to 'Private' will not apply." }
exit $code
