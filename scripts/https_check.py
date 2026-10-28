"""Verify the secure LAN setup the way a phone would: trusted chain, SAN, TLS, HTTPS pages, WSS signaling,
and no mixed content in the built apps. Exit code 0 only if every check passes.

    backend\\.venv\\Scripts\\python scripts\\https_check.py --ip 192.168.1.20 --port 8443
"""

from __future__ import annotations

import argparse
import asyncio
import ipaddress
import json
import re
import ssl
import sys
from pathlib import Path

import httpx
import websockets
from cryptography import x509

ROOT = Path(__file__).resolve().parents[1]
CA_CERT = ROOT / "certs" / "ca" / "rootCA.pem"
LEAF_CERT = ROOT / "certs" / "wol-server.pem"
# insecure URLs in places where the browser would actually load/connect them (mixed content).
# Library code such as React Router uses "http://localhost" only as a URL-parsing base - not a request.
INSECURE_USE = re.compile(
    r"""(fetch|WebSocket|EventSource|importScripts)\(\s*["'`](http|ws)://|(src|href|action)=["'](http|ws)://(?!www\.w3\.org)"""
)
SOURCE_LITERAL = re.compile(r"""["'`](http://localhost|http://127\.0\.0\.1|ws://)""")


def check(name: str, ok: bool, detail: str = "") -> bool:
    print(f"{'PASS' if ok else 'FAIL'}  {name}{('  - ' + detail) if detail else ''}")
    return ok


def cert_checks(ip: str) -> list[bool]:
    res = []
    res.append(check("local CA certificate exists", CA_CERT.exists(), str(CA_CERT)))
    res.append(check("server certificate exists", LEAF_CERT.exists(), str(LEAF_CERT)))
    if not all(res):
        return res
    ca = x509.load_pem_x509_certificate(CA_CERT.read_bytes())
    leaf = x509.load_pem_x509_certificates(LEAF_CERT.read_bytes())[0]
    try:
        leaf.verify_directly_issued_by(ca)
        signed = True
    except Exception:
        signed = False
    res.append(check("server certificate is signed by the local CA (not self-signed)", signed))
    san = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    ips = [str(a) for a in san.get_values_for_type(x509.IPAddress)]
    res.append(
        check(
            f"certificate SAN contains {ip}",
            ipaddress.ip_address(ip) in [ipaddress.ip_address(a) for a in ips],
            f"SAN IPs: {', '.join(ips)}",
        )
    )
    eku = leaf.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value
    res.append(
        check(
            "certificate is for TLS servers (EKU serverAuth)", x509.oid.ExtendedKeyUsageOID.SERVER_AUTH in eku
        )
    )
    days = (leaf.not_valid_after_utc - leaf.not_valid_before_utc).days
    res.append(
        check("server certificate lifetime <= 397 days (iOS/Chrome limits)", days <= 398, f"{days} days")
    )
    return res


async def ws_check(url: str, ctx: ssl.SSLContext) -> tuple[bool, str]:
    try:
        async with websockets.connect(url, ssl=ctx) as ws:
            await ws.send(json.dumps({"token": "deliberately-invalid", "session_id": "x"}))
            await asyncio.wait_for(ws.recv(), 5)
    except websockets.ConnectionClosed as exc:
        code = exc.rcvd.code if exc.rcvd else None
        return code == 4401, f"upgraded over TLS, then closed {code} (expected 4401 for a bad token)"
    except Exception as exc:
        return False, f"{type(exc).__name__}: {exc}"
    return False, "server accepted an invalid token"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ip", required=True)
    ap.add_argument("--port", type=int, default=8443)
    a = ap.parse_args()
    results = cert_checks(a.ip)
    base = f"https://{a.ip}:{a.port}"
    if CA_CERT.exists():
        ctx = ssl.create_default_context(cafile=str(CA_CERT))  # trust ONLY our CA, verify hostname/IP
        try:
            with httpx.Client(verify=ctx, timeout=10) as c:
                h = c.get(f"{base}/health")
                results.append(
                    check(
                        "TLS handshake verified against the local CA + /health",
                        h.status_code == 200,
                        f"HTTP {h.status_code}",
                    )
                )
                for path in ("/m/", "/dashboard/"):
                    r = c.get(base + path)
                    results.append(
                        check(
                            f"{path} served over HTTPS",
                            r.status_code == 200 and "<html" in r.text.lower(),
                            f"HTTP {r.status_code}",
                        )
                    )
                plain = None
                try:
                    plain = httpx.get(f"http://{a.ip}:{a.port}/health", timeout=3).status_code
                except Exception:
                    plain = None
                results.append(
                    check(
                        "plain HTTP is NOT served on the secure port",
                        plain is None,
                        "refused/failed as expected" if plain is None else f"got HTTP {plain}",
                    )
                )
        except Exception as exc:
            results.append(
                check("TLS handshake verified against the local CA", False, f"{type(exc).__name__}: {exc}")
            )
        ok, detail = asyncio.run(ws_check(f"wss://{a.ip}:{a.port}/api/v1/rtc/signal", ctx))
        results.append(check("WSS signaling upgrade through TLS", ok, detail))
    offenders = []
    for app in ("mobile-pwa", "dashboard"):
        for js in (ROOT / "apps" / app / "dist" / "assets").glob("*.js"):
            for m in INSECURE_USE.finditer(js.read_text("utf-8", errors="ignore")):
                offenders.append(f"{app}/dist/{js.name}: {m.group(0)[:60]}")
        for src in (ROOT / "apps" / app / "src").rglob("*.ts*"):
            if ".test." in src.name or "test" in src.parts:
                continue
            for m in SOURCE_LITERAL.finditer(src.read_text("utf-8", errors="ignore")):
                offenders.append(f"{src.relative_to(ROOT)}: {m.group(0)}")
    for src in (ROOT / "packages").rglob("*.ts*"):
        for m in SOURCE_LITERAL.finditer(src.read_text("utf-8", errors="ignore")):
            offenders.append(f"{src.relative_to(ROOT)}: {m.group(0)}")
    results.append(
        check(
            "no insecure http:// / ws:// URLs fetched by the apps or hard-coded in app source (no mixed content)",
            not offenders,
            "; ".join(offenders[:3]),
        )
    )
    print(f"\n{sum(results)}/{len(results)} checks passed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
