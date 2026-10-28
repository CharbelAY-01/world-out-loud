# Windows laptop + phone: trusted HTTPS, WSS and WebRTC on the local network

**Why this is needed.** Phones only allow the camera and microphone (and WebRTC, service workers, wake lock)
in a *secure context*. `http://192.168.x.x` is **not** a secure context, and a self-signed certificate that you
"click through" is not a proper solution (and some browsers refuse it entirely). This setup creates a
**local development certificate authority (CA)** on your laptop, signs a server certificate for the laptop's
LAN address, and you install the CA's **public** certificate on your test phone so it trusts the laptop like
any normal HTTPS website. Everything is free and local; nothing is uploaded.

| what | secured by |
|---|---|
| web pages, REST API, signaling WebSocket (`wss://…/api/v1/rtc/signal`) | **TLS** (this certificate) |
| live camera video and call audio | **WebRTC DTLS-SRTP** (separate keys negotiated per call, always on) |
| who may see/hear what | **backend auth**: pairing code → device token; admin login → dashboard token; session checks |

HTTPS does not encrypt the WebRTC media for you, and DTLS-SRTP does not decide who is allowed in — all three
layers are needed.

## 0. Prerequisites
* Project installed (`scripts\bootstrap_windows.ps1`) — gives `backend\.venv` with Python + `cryptography`.
* Laptop and phone on the **same network**. Best: the laptop's own **Windows Mobile hotspot**
  (*Settings → Network & internet → Mobile hotspot → On*), phone connected to it. University/guest Wi-Fi often
  blocks device-to-device traffic ("client isolation").
* No GPU, no paid service, no admin rights needed (except once for the firewall rule).

## 1. Create the certificates (once per laptop address)
```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\setup-https.ps1
```
Expected output (your values differ):
```
Network addresses on this laptop:
  [1] 192.168.137.1    Local Area Connection* 10
  [2] 172.16.188.179   Wi-Fi
Which one will the phone use? Enter number: 1
local CA ready: …\certs\ca\rootCA.pem
SHA-256 F9:B1:B3:…:3A
server certificate: …\certs\wol-server.pem  valid until 2027-11-29
Done.
  Phone URL (after starting):  https://192.168.137.1:8443/m/
  Public CA for the phone:     …\certs\share\WorldOutLoud-LocalDevCA.crt
  CA SHA-256 fingerprint:      F9:B1:B3:…:3A
```
* Windows asks to confirm installing the CA into **your user** trust store — answer **Yes** (this makes the
  laptop's own browser trust the dashboard). Use `-NoTrustStore` to skip.
* Files: `certs\ca\rootCA-key.pem` = **CA private key — never copy, upload, e-mail or commit it** (the folder is
  gitignored and its permissions are limited to your Windows user). `certs\share\*.crt|.cer` = public CA
  certificate (safe to give to your test phone). `certs\wol-server*.pem` = the server certificate/key.
* If your IP changes (different Wi-Fi), run the script again; it reuses the same CA, so the phone does not need
  to re-install anything. `-NewCA` replaces the CA (phones must re-install).

## 2. Allow the laptop through Windows Firewall (admin PowerShell, once)
```powershell
New-NetFirewallRule -DisplayName "World Out Loud HTTPS 8443" -Direction Inbound -Protocol TCP -LocalPort 8443 -Action Allow -Profile Private,Public
$pys = & backend\.venv\Scripts\python.exe -c "import sys,os; b=sys._base_executable; print(b); print(os.path.realpath(b))"
$pys | Select-Object -Unique | ForEach-Object { New-NetFirewallRule -DisplayName "World Out Loud WebRTC media (Python)" -Direction Inbound -Protocol UDP -Program $_ -Action Allow -Profile Private,Public }
```
WebRTC media uses **UDP** on ports chosen at runtime by the Python WebRTC stack, so the second rule allows UDP
for the project's Python interpreter only. (On Windows the venv's `python.exe` is a launcher; the process that
opens the sockets is the base interpreter — the command adds a rule for its path and for the real file behind that link.) If Windows shows an "allow access" prompt for Python, tick both network types.
Remove the rules after testing: `Remove-NetFirewallRule -DisplayName "World Out Loud*"`.

## 3. Install the public CA on the test phone
Copy `certs\share\WorldOutLoud-LocalDevCA.crt` to the phone by **USB cable**, **Quick Share/Nearby Share**,
**AirDrop** or an e-mail to yourself. (We deliberately do not run a download server: the CA must reach the phone
over a channel you trust. Compare the SHA-256 fingerprint shown on the phone, if it shows one, with step 1.)

**Android (Chrome)** — wording varies by brand/version:
1. *Settings → Security & privacy → More security settings → Encryption & credentials → Install a certificate →
   **CA certificate*** (Samsung: *Settings → Security and privacy → Other security settings → Install from device
   storage → CA certificate*).
2. Confirm the warning ("Your network may be monitored" is expected for any user-installed CA), choose the `.crt`.
3. Check: *Encryption & credentials → User credentials / Trusted credentials → User* lists
   "World Out Loud LOCAL DEV CA".
4. Chrome on Android trusts user-installed CAs for websites (apps may not). Open the phone URL; the address
   bar must show the normal lock with **no warning**. If Chrome still warns, restart Chrome and re-check step 3.

**iPhone / iPad (Safari)**:
1. Open the `.crt` (AirDrop / Files / Mail) → "Profile downloaded".
2. *Settings → General → VPN & Device Management → World Out Loud LOCAL DEV CA → Install*.
3. **Required:** *Settings → General → About → Certificate Trust Settings →* enable full trust for
   "World Out Loud LOCAL DEV CA".

**Remove it when the course/demo is over**: Android *Trusted credentials → User → remove*; iOS *VPN & Device
Management → Remove Profile*. On the laptop: `certmgr.msc` → *Trusted Root Certification Authorities →
Certificates* → delete "World Out Loud LOCAL DEV CA". A locally trusted development root is for **your own test
devices only** — never install it on other people's devices and never use it for public hosting.

## 4. Start the secure server
```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\start-secure.ps1          # add -Seed for demo data
```
It builds both apps and serves **one HTTPS origin**: phone app `https://<ip>:8443/m/`, dashboard
`https://<ip>:8443/dashboard/`, API `/api/…`, WSS signaling `/api/v1/rtc/signal`. The dashboard password is
in `.env` (`WOL_ADMIN_PASSWORD`). Stop with **Ctrl+C**.

## 5. Verify before touching the phone
```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\check-https.ps1
```
Expected: `PASS` lines for chain signed by the local CA, SAN contains your IP, TLS handshake verified against the
local CA, `/health`, `/m/`, `/dashboard/` over HTTPS, plain HTTP refused on the secure port, **WSS signaling
upgrade through TLS**, no mixed content — `12/12 checks passed` — plus firewall notes.

## 6. On the phone
1. Open `https://<laptop-ip>:8443/m/` (type it, or scan the dashboard's QR — the QR is only a sighted-helper
   shortcut; the 6-digit pairing code can always be typed or entered with a screen reader).
2. If the app shows **"This page is not secure"**, the CA is not trusted yet (step 3) or the address is not the one
   in the certificate (step 1). Do not proceed with warnings.
3. Follow onboarding → pair with the code from *Dashboard → Devices & Sessions → Pair a phone* → **Start
   assistance**. The dashboard's *Live* page shows the WebRTC video.

## Troubleshooting
| symptom | likely cause / fix |
|---|---|
| phone: "site can't be reached" / `ERR_CONNECTION_TIMED_OUT` | not the same network, client isolation (use the laptop hotspot), firewall rule missing (step 2), phone VPN/"Secure Wi-Fi"/private DNS active — turn them off |
| phone: certificate warning / `NET::ERR_CERT_AUTHORITY_INVALID` | CA not installed/trusted (step 3; iOS needs the Certificate Trust Settings switch) |
| `NET::ERR_CERT_COMMON_NAME_INVALID` | you opened a different IP than the one in the certificate → rerun setup-https.ps1 |
| page loads but "Camera connected" never appears; dashboard stays "waiting for phone camera" | WebRTC UDP blocked → UDP firewall rule (step 2); check `check-https.ps1` notes; ICE needs both devices on one subnet |
| no sound on the phone during a call | tap **Enable sound**; check media volume; browsers block autoplay until you tap |
| echo / feedback | use headphones on the laptop (and ideally on the phone) |
| dashboard QR points to `localhost` | open the dashboard with `https://<ip>:8443/dashboard/`, not localhost |

## Safe cleanup
`Ctrl+C` the server; remove firewall rules; remove the CA from phone and laptop (step 3); delete the
`certs\` folder if you are done with the project. Nothing in `certs\` is ever committed.

## Future public hosting (not needed for this course)
A real domain name + an ACME certificate (e.g. Let's Encrypt) on a reachable server, plus a TURN server for
phones on other networks, would replace the local CA. That requires DNS, networking and security work and is
explicitly **not** part of this free LAN proof of concept; a local CA certificate is never trusted worldwide.
