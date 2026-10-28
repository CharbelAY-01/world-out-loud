"""SUPERSEDED by scripts/https_local_ca.py + scripts/windows/setup-https.ps1 (a trusted local CA chain;
self-signed leaf certificates make phones show warnings and are not a proper secure setup).

Create a self-signed TLS certificate for LAN HTTPS demos (phones require a secure context for the
camera/microphone). The certificate covers localhost and this laptop's LAN IPv4 addresses.

    backend\\.venv\\Scripts\\python scripts\\make_cert.py      -> certs/wol-dev.crt, certs/wol-dev.key

The phone will show a certificate warning once; accept it only on your own network. This is a
development certificate, not production hosting.
"""

from __future__ import annotations

import datetime as dt
import ipaddress
import socket
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

ROOT = Path(__file__).resolve().parents[1]


def lan_ips() -> list[str]:
    ips = {"127.0.0.1"}
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("192.0.2.1", 9))  # no packet is sent; selects the outbound interface
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(str(info[4][0]))
    except OSError:
        pass
    return sorted(ips)


def main() -> None:
    out = ROOT / "certs"
    out.mkdir(exist_ok=True)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    ips = lan_ips()
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "World Out Loud dev")])
    san = x509.SubjectAlternativeName(
        [x509.DNSName("localhost"), x509.DNSName(socket.gethostname())]
        + [x509.IPAddress(ipaddress.ip_address(ip)) for ip in ips]
    )
    now = dt.datetime.now(dt.UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=30))
        .add_extension(san, critical=False)
        .sign(key, hashes.SHA256())
    )
    (out / "wol-dev.key").write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.TraditionalOpenSSL,
            serialization.NoEncryption(),
        )
    )
    (out / "wol-dev.crt").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    print("certificate for:", ", ".join(["localhost"] + ips))
    for ip in ips:
        if ip != "127.0.0.1":
            print(f"phone URL:      https://{ip}:8443/m/")
            print(f"dashboard URL:  https://{ip}:8443/dashboard/")


if __name__ == "__main__":
    main()
