<#
.SYNOPSIS
  Start World Out Loud in Docker so the phone, the laptop and the server find each other on ANY network.
.DESCRIPTION
  Run it after joining a Wi-Fi or a hotspot (and again after changing network). It:
  1. finds this laptop's current network address(es);
  2. renews the server certificate when an address is new (same local CA: the installed phone app keeps
     trusting it; the CA private key never leaves certs\ca and is never mounted into the container);
  3. allows the server's ports through the Windows firewall once (TCP 8443, UDP 40000-40019 for live video;
     Windows asks for confirmation);
  4. starts the GPU vision model if it is installed and not running (optional; without it: evidence-only answers);
  5. starts the database and the server with Docker Compose and waits until the server answers.
  The phone app then finds the laptop by itself (it scans the local network for this server's certificate).
  The server needs no address setting: WebRTC uses the address the phone connected to (backend/app/services/webrtc/nat.py).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\start-docker.ps1
  powershell -ExecutionPolicy Bypass -File scripts\windows\start-docker.ps1 -Build      # after a code change
#>
param([switch]$Build, [switch]$NoVlm, [switch]$NoFirewall)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Set-Location $Root
$py = "$Root\backend\.venv\Scripts\python.exe"
if (-not (Test-Path $py)) { throw "backend\.venv missing - run scripts\bootstrap_windows.ps1 first" }
docker info *> $null
if ($LASTEXITCODE) { throw "Docker is not running - start Docker Desktop first" }

# --- 1. this laptop's addresses on the current network(s) -----------------------------------------------
$ips = @(Get-NetIPConfiguration -ErrorAction SilentlyContinue |
    Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq "Up" } |
    ForEach-Object { $_.IPv4Address.IPAddress })
# the laptop's own Windows "Mobile hotspot" has no gateway but phones connect to it
$ips += @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -like "192.168.137.*" } | ForEach-Object { $_.IPAddress })
$ips = @($ips | Where-Object { $_ -and $_ -notlike "169.254.*" } | Select-Object -Unique)
if (-not $ips) { throw "No network address found. Join a Wi-Fi or a hotspot first." }
Write-Host "Laptop address(es): $($ips -join ', ')"

# --- 2. a certificate that covers them ---------------------------------------------------------------------
& $py scripts\https_local_ca.py init-ca | Out-Null  # keeps the existing CA (never replaced here)
$info = & $py scripts\https_local_ca.py info | ConvertFrom-Json
$covered = @($info.server_sans | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' -and $_ -ne "127.0.0.1" })
$missing = @($ips | Where-Object { $covered -notcontains $_ })
$certChanged = $false
if (-not (Test-Path certs\wol-server.pem) -or $missing) {
    # current addresses first, then up to 6 earlier ones, so going back to a known network needs no renewal
    $keep = @($ips) + @($covered | Where-Object { $ips -notcontains $_ } | Select-Object -First 6)
    $issue = @("scripts\https_local_ca.py", "issue", "--host", $env:COMPUTERNAME.ToLower())
    foreach ($a in $keep) { $issue += @("--ip", $a) }
    & $py @issue
    & $py scripts\https_local_ca.py export | Out-Null
    icacls certs\wol-server-key.pem /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
    $certChanged = $true
    Write-Host "Server certificate renewed for: $($keep -join ', ')"
}

# --- 3. firewall (once) --------------------------------------------------------------------------------------
$rule = "World Out Loud (server)"
if (-not $NoFirewall -and -not (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue)) {
    Write-Host "Allowing TCP 8443 and UDP 40000-40019 through the Windows firewall (confirm the Windows prompt)..."
    $cmd = "New-NetFirewallRule -DisplayName '$rule' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8443 -Profile Any | Out-Null; " +
           "New-NetFirewallRule -DisplayName '$rule' -Direction Inbound -Action Allow -Protocol UDP -LocalPort 40000-40019 -Profile Any | Out-Null"
    try {
        Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList "-NoProfile", "-Command", $cmd
    } catch {
        Write-Warning "Firewall rule not added (prompt declined). The phone may not reach the server; run this script again to retry."
    }
}

# --- 4. GPU vision model (optional) ----------------------------------------------------------------------------
if (-not $NoVlm -and -not (Get-NetTCPConnection -State Listen -LocalPort 8090 -ErrorAction SilentlyContinue)) {
    $vlm = "$PSScriptRoot\start-vlm-gpu.ps1"
    if (Test-Path $vlm) {
        Write-Host "Starting the GPU vision model in its own window (close that window to stop it)..."
        Start-Process powershell -WindowStyle Minimized -ArgumentList "-ExecutionPolicy", "Bypass", "-File", "`"$vlm`""
    }
}

# --- 5. database + server ---------------------------------------------------------------------------------------
$native = Get-NetTCPConnection -State Listen -LocalPort 8443 -ErrorAction SilentlyContinue |
    Where-Object { (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName -eq "python" }
if ($native) { throw "A native server (start-secure.ps1) is using port 8443 - stop it first (Ctrl+C in its window)." }
$up = @("compose", "up", "-d")
$haveImage = docker image inspect world-out-loud:local *> $null; $haveImage = -not $LASTEXITCODE
if ($Build -or -not $haveImage) { $up += "--build" }
if ($certChanged) { $up += @("--force-recreate", "server") }  # the container reads the certificate at start
& docker @up
if ($LASTEXITCODE) { throw "docker compose failed" }

Write-Host "Waiting for the server (models load on the first start; this can take a few minutes)..."
$ok = $false
for ($i = 0; $i -lt 180 -and -not $ok; $i++) {
    $code = curl.exe -sk -o NUL -w "%{http_code}" https://localhost:8443/health
    if ($code -eq "200") { $ok = $true } else { Start-Sleep -Seconds 2 }
}
if (-not $ok) { throw "The server did not answer. Logs: docker logs world-out-loud" }

Write-Host "`nReady."
Write-Host "  Dashboard on this laptop: https://localhost:8443/dashboard/"
foreach ($ip in $ips) {
    Write-Host "  On the network:           https://$($ip):8443/dashboard/   (phone web app: /m/)"
}
Write-Host "  Phone app: open it - it finds this laptop by itself. The phone must be on the same network."
Write-Host "  Stop: docker compose stop server   (the database can keep running)"
