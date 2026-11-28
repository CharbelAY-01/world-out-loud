<#
.SYNOPSIS
  Build the World Out Loud Android app (Flutter) for THIS laptop, optionally install it on a USB-connected phone.
.DESCRIPTION
  1. Uses the local toolchain in C:\Users\<you>\dev (Flutter, JDK 21, Android SDK) - see
     docs/setup/ANDROID_APP_SETUP.md for the one-time install.
  2. Copies ONLY the public local-CA certificate (certs\share\WorldOutLoud-LocalDevCA.crt) into the app, so the
     phone trusts https://<laptop-ip>:8443 without installing a certificate in Android settings.
     The CA private key (certs\ca\rootCA-key.pem) is never copied.
  3. Bakes in the default laptop address (editable in the app on the pairing screen).
  4. Builds a release APK -> dist\WorldOutLoud.apk (signed with the Flutter debug key: for sideloading on test
     phones only, not for the Play Store).
  5. -Install: installs it with adb on a phone connected by USB (USB debugging on).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\build-android.ps1
  powershell -ExecutionPolicy Bypass -File scripts\windows\build-android.ps1 -Server https://192.168.137.1:8443 -Install
#>
param([string]$Server, [switch]$Install, [switch]$Debug, [string]$Tools = "$env:USERPROFILE\dev", [string]$CaCert)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$App = "$Root\apps\mobile-flutter"

$env:JAVA_HOME = "$Tools\jdk-21"
$env:ANDROID_HOME = "$Tools\android-sdk"
$env:PATH = "$Tools\flutter\bin;$Tools\jdk-21\bin;$Tools\android-sdk\platform-tools;$env:PATH"
foreach ($p in @("$Tools\flutter\bin\flutter.bat", "$Tools\jdk-21\bin\java.exe", "$Tools\android-sdk\platform-tools\adb.exe")) {
  if (-not (Test-Path $p)) { throw "Missing $p - follow docs/setup/ANDROID_APP_SETUP.md (toolchain install)" }
}

# --- 1. trust: the public CA only
# -CaCert: another copy of the PUBLIC CA certificate (e.g. from the main checkout when building in a worktree)
$ca = if ($CaCert) { $CaCert } else { "$Root\certs\share\WorldOutLoud-LocalDevCA.crt" }
if (-not (Test-Path $ca)) { throw "No local CA yet - run scripts\windows\setup-https.ps1 first" }
$caText = Get-Content $ca -Raw
if ($caText -match "PRIVATE KEY") { throw "Refusing: $ca contains a private key" }
New-Item -ItemType Directory -Force "$App\assets\certs" | Out-Null
Copy-Item $ca "$App\assets\certs\laptop-ca.pem" -Force

# --- 2. default server address: first LAN IP in the server certificate unless given
if (-not $Server) {
  $py = "$Root\backend\.venv\Scripts\python.exe"
  $info = & $py "$Root\scripts\https_local_ca.py" info | ConvertFrom-Json
  $ip = @($info.server_sans) | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' -and $_ -ne '127.0.0.1' } | Select-Object -First 1
  if (-not $ip) { throw "The server certificate has no LAN IP - rerun setup-https.ps1" }
  $Server = "https://${ip}:8443"
}
Write-Host "Default laptop address baked into the app: $Server"

# --- 3. build
Push-Location $App
try {
  flutter pub get | Out-Null
  $mode = if ($Debug) { "--debug" } else { "--release" }
  flutter build apk $mode "--dart-define=WOL_SERVER=$Server"
  if ($LASTEXITCODE -ne 0) { throw "flutter build failed" }
} finally { Pop-Location }
$built = if ($Debug) { "$App\build\app\outputs\flutter-apk\app-debug.apk" } else { "$App\build\app\outputs\flutter-apk\app-release.apk" }
New-Item -ItemType Directory -Force "$Root\dist" | Out-Null
Copy-Item $built "$Root\dist\WorldOutLoud.apk" -Force
$hash = (Get-FileHash "$Root\dist\WorldOutLoud.apk" -Algorithm SHA256).Hash
Write-Host "`nAPK: $Root\dist\WorldOutLoud.apk  ($([math]::Round((Get-Item "$Root\dist\WorldOutLoud.apk").Length/1MB,1)) MB)"
Write-Host "SHA-256: $hash"

# --- 4. install over USB
if ($Install) {
  $devices = (adb devices) -split "`n" | Where-Object { $_ -match "\tdevice$" }
  if (-not $devices) { throw "No phone found by adb. Enable Developer options > USB debugging, connect by USB, accept the prompt on the phone." }
  adb install -r "$Root\dist\WorldOutLoud.apk"
  if ($LASTEXITCODE -ne 0) { throw "adb install failed" }
  Write-Host "Installed. Open 'World Out Loud' on the phone."
}
