"""Local development certificate authority (same trust model as mkcert) for HTTPS on the LAN.

* ``init-ca``  creates a private root CA in ``certs/ca/`` (``rootCA-key.pem`` NEVER leaves the laptop).
* ``issue``    signs a server certificate for localhost + the chosen LAN IPs/hostnames (SAN), 397 days.
* ``export``   writes ONLY the public CA certificate (PEM + DER) to ``certs/share/`` for test phones.
* ``info``     prints SHA-256 fingerprints and SANs so you can verify what a phone installed.

Why a CA and not a self-signed leaf: browsers trust a server certificate only through a trusted chain.
Installing this CA on the laptop/test phone makes ``https://<lan-ip>:8443`` a real secure context
(camera, microphone, WebRTC, service worker) with no "proceed anyway" warning. Remove it when done.

    backend\\.venv\\Scripts\\python scripts\\https_local_ca.py init-ca
    backend\\.venv\\Scripts\\python scripts\\https_local_ca.py issue --ip 192.168.1.20 --host my-laptop.local
"""

from __future__ import annotations

import argparse
import datetime as dt
import ipaddress
import json
import os
import sys
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

ROOT = Path(__file__).resolve().parents[1]
CERTS = ROOT / "certs"
CA_DIR = CERTS / "ca"
SHARE_DIR = CERTS / "share"
CA_KEY = CA_DIR / "rootCA-key.pem"
CA_CERT = CA_DIR / "rootCA.pem"
LEAF_KEY = CERTS / "wol-server-key.pem"
LEAF_CERT = CERTS / "wol-server.pem"
CA_NAME = "World Out Loud LOCAL DEV CA (test devices only)"


def _write_private(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    try:
        os.chmod(path, 0o600)  # POSIX; on Windows the PowerShell script restricts the ACL with icacls
    except OSError:
        pass


def fingerprint(cert: x509.Certificate) -> str:
    return cert.fingerprint(hashes.SHA256()).hex(":").upper()


def init_ca(force: bool = False) -> x509.Certificate:
    if CA_CERT.exists() and CA_KEY.exists() and not force:
        return x509.load_pem_x509_certificate(CA_CERT.read_bytes())
    key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    name = x509.Name(
        [
            x509.NameAttribute(NameOID.COMMON_NAME, CA_NAME),
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "World Out Loud (development)"),
        ]
    )
    now = dt.datetime.now(dt.UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=3 * 365))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=False,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=True,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .sign(key, hashes.SHA256())
    )
    _write_private(
        CA_KEY,
        key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        ),
    )
    CA_CERT.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    return cert


def issue(ips: list[str], hosts: list[str], days: int = 397) -> x509.Certificate:
    if not (CA_CERT.exists() and CA_KEY.exists()):
        raise SystemExit("no local CA yet: run `init-ca` first")
    ca_cert = x509.load_pem_x509_certificate(CA_CERT.read_bytes())
    ca_key = serialization.load_pem_private_key(CA_KEY.read_bytes(), password=None)
    names = ["localhost", *hosts]
    addrs = ["127.0.0.1", *ips]
    for a in addrs:
        ipaddress.ip_address(a)  # validate
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    now = dt.datetime.now(dt.UTC)
    san = x509.SubjectAlternativeName(
        [x509.DNSName(n) for n in dict.fromkeys(names)]
        + [x509.IPAddress(ipaddress.ip_address(a)) for a in dict.fromkeys(addrs)]
    )
    cert = (
        x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "World Out Loud dev server")]))
        .issuer_name(ca_cert.subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=days))
        .add_extension(san, critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=True,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False
        )  # type: ignore[arg-type]
        .sign(ca_key, hashes.SHA256())  # type: ignore[arg-type]
    )
    _write_private(
        LEAF_KEY,
        key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        ),
    )
    # full chain (leaf + CA) so clients that do not have the CA cached can still build the path
    LEAF_CERT.write_bytes(cert.public_bytes(serialization.Encoding.PEM) + CA_CERT.read_bytes())
    return cert


def export_public() -> list[Path]:
    ca = x509.load_pem_x509_certificate(CA_CERT.read_bytes())
    SHARE_DIR.mkdir(parents=True, exist_ok=True)
    pem = SHARE_DIR / "WorldOutLoud-LocalDevCA.crt"  # Android / iOS accept PEM with .crt
    der = SHARE_DIR / "WorldOutLoud-LocalDevCA.cer"
    pem.write_bytes(ca.public_bytes(serialization.Encoding.PEM))
    der.write_bytes(ca.public_bytes(serialization.Encoding.DER))
    return [pem, der]


def info() -> dict[str, object]:
    out: dict[str, object] = {}
    if CA_CERT.exists():
        ca = x509.load_pem_x509_certificate(CA_CERT.read_bytes())
        out["ca_subject"] = ca.subject.rfc4514_string()
        out["ca_sha256"] = fingerprint(ca)
        out["ca_expires"] = ca.not_valid_after_utc.isoformat()
    if LEAF_CERT.exists():
        leaf = x509.load_pem_x509_certificates(LEAF_CERT.read_bytes())[0]
        san = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        out["server_sans"] = [str(v) for v in san.get_values_for_type(x509.DNSName)] + [
            str(v) for v in san.get_values_for_type(x509.IPAddress)
        ]
        out["server_expires"] = leaf.not_valid_after_utc.isoformat()
        out["server_sha256"] = fingerprint(leaf)
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("init-ca")
    c.add_argument("--force", action="store_true", help="replace the existing CA (phones must re-install)")
    i = sub.add_parser("issue")
    i.add_argument("--ip", action="append", default=[], help="LAN IPv4 the phone will use (repeatable)")
    i.add_argument("--host", action="append", default=[], help="extra DNS name, e.g. my-laptop.local")
    sub.add_parser("export")
    sub.add_parser("info")
    a = ap.parse_args()
    if a.cmd == "init-ca":
        ca = init_ca(a.force)
        print(
            f"local CA ready: {CA_CERT}\nSHA-256 {fingerprint(ca)}\n(private key {CA_KEY} - never share it)"
        )
    elif a.cmd == "issue":
        leaf = issue(a.ip, a.host)
        print(
            f"server certificate: {LEAF_CERT}  (key {LEAF_KEY})  valid until {leaf.not_valid_after_utc:%Y-%m-%d}"
        )
    elif a.cmd == "export":
        for p in export_public():
            print(f"public CA certificate for test phones: {p}")
    else:
        print(json.dumps(info(), indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
