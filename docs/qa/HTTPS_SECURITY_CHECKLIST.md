# HTTPS, WSS, WebRTC security checklist

Status: **AUTO** = verified by an automated test/script in this repo · **MANUAL** = needs a real device or human ·
**N/A** = not applicable to this design (with reason).

| # | control | how it is implemented | evidence | status |
|---|---|---|---|---|
| 1 | Server certificate chains to a trusted root (no self-signed leaf, no click-through) | `scripts/https_local_ca.py` local CA + leaf | `tests/test_https_ca.py::test_real_tls_handshake_trusts_local_ca_only`, `https_check.py` "signed by the local CA" | AUTO |
| 2 | SAN covers every name/IP the phone opens | `setup-https.ps1` picks LAN IP; leaf SAN = localhost, 127.0.0.1, IP(s), hostname | `test_ca_and_server_certificate_structure`, `https_check.py` SAN check | AUTO |
| 3 | Leaf lifetime ≤ 397 days, `serverAuth` EKU, not a CA | issuer code | same tests | AUTO |
| 4 | CA private key never shared/committed; restricted permissions | `certs/` gitignored; `icacls` grants only the current user; export writes public cert only | `test_export_contains_only_public_material`; `git check-ignore`; icacls output recorded in UPGRADE_STATUS | AUTO |
| 5 | No certificate download endpoint on the server | CA moved by USB/Quick Share/AirDrop/e-mail | code review: no route serves `certs/` | AUTO (review) |
| 6 | Plain HTTP not served on the secure port | uvicorn TLS only | `https_check.py` "plain HTTP is NOT served" | AUTO |
| 7 | One HTTPS origin; no mixed content; no hard-coded `http://localhost`/`ws://` in app code | relative URLs, `wsUrl()` derives `wss:` from the page | `https_check.py` mixed-content check | AUTO |
| 8 | Signaling over WSS through TLS | `/api/v1/rtc/signal` on the HTTPS origin | `https_check.py` WSS upgrade check | AUTO |
| 9 | Signaling authenticated; token not in URL | first message `{token, session_id}` | `test_signaling_authorization_and_validation` (4401) | AUTO |
| 10 | Session isolation: a device can only join its own session; cross-session watch/listen rejected | ownership check in `routes_rtc.py` | same test (4404) | AUTO |
| 11 | Origin check against cross-site WebSocket hijacking | `origin_allowed()` | same test (4403 for `https://evil.example`) | AUTO |
| 12 | Message size & rate limits, malformed SDP/ICE rejected without crashing | `MAX_SDP_BYTES`, 70 kB frames, 300 msg/10 s, `SignalError` | same test (1009, `bad_sdp`, `bad_candidate`, `bad_json`) | AUTO |
| 13 | Media encrypted (DTLS-SRTP) | WebRTC mandatory; aiortc + browsers | protocol property; the integration test runs over DTLS-SRTP | AUTO (by protocol) |
| 14 | Operator cannot activate phone camera/mic | no such message exists; phone captures only on user taps | code review + mobile E2E (sender track null until Accept) | AUTO (see mobile report) |
| 15 | Call audio forwarded only during an accepted call; muted phone not forwarded | `CallState` gating in pumps | `test_webrtc_ingest_relay_and_consented_two_way_audio` (silence before accept, after mute, after hangup) | AUTO |
| 16 | No recording of WebRTC media/call audio; only selected stills stored per retention | queues only; frame pipeline unchanged | code review; existing retention/erase tests | AUTO |
| 17 | Session end/erase closes every peer connection | `close_room()` from end/erase | WebRTC test (closed messages, room removed) | AUTO |
| 18 | Revoked device loses access | token checks; ingest re-auth (legacy); RTC: token checked at join | `test_revoked_device_*`, `test_revoked_device_signaling_socket_is_closed` (open RTC socket closed 4401 after revocation) | AUTO |
| 19 | STUN/TURN off by default (no IP leak to third parties) | `rtc_ice_servers: []` | ready message `ice_servers == []` asserted | AUTO |
| 20 | Firewall scope limited and removable | documented rules + removal commands | `check-https.ps1` | MANUAL |
| 21 | Phone trusts the CA without warnings (Android Chrome / iOS Safari) | install steps in setup guide | — | **MANUAL TEST REQUIRED** |
| 22 | Cookies / CSRF | bearer tokens in headers, no cookies | N/A: no cookie-based auth, so CSRF does not apply | N/A |
| 23 | Dependency advisories | pip-audit / npm audit | CI + local runs | AUTO |

Open signaling sockets re-check their token every `WOL_RTC_REAUTH_S` (10 s); a revoked device is disconnected
(close 4401) and its peer connection is torn down.
