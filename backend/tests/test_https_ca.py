"""Local CA / TLS tests: certificate structure, SANs, chain trust, and a real TLS handshake that succeeds
with the local CA and fails without it. Uses temporary directories - never touches the real certs/."""

from __future__ import annotations

import importlib.util
import socket
import ssl
import threading
from pathlib import Path

import pytest
from cryptography import x509
from cryptography.x509.oid import ExtendedKeyUsageOID

from tests.conftest import ROOT


@pytest.fixture
def ca(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    spec = importlib.util.spec_from_file_location("https_local_ca", ROOT / "scripts" / "https_local_ca.py")
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader
    spec.loader.exec_module(mod)
    certs = tmp_path / "certs"
    for name, value in {
        "CERTS": certs,
        "CA_DIR": certs / "ca",
        "SHARE_DIR": certs / "share",
        "CA_KEY": certs / "ca" / "rootCA-key.pem",
        "CA_CERT": certs / "ca" / "rootCA.pem",
        "LEAF_KEY": certs / "wol-server-key.pem",
        "LEAF_CERT": certs / "wol-server.pem",
    }.items():
        monkeypatch.setattr(mod, name, value)
    return mod


def test_issue_requires_ca(ca):
    with pytest.raises(SystemExit):
        ca.issue(["192.168.1.20"], [])


def test_ca_and_server_certificate_structure(ca):
    root = ca.init_ca()
    bc = root.extensions.get_extension_for_class(x509.BasicConstraints).value
    ku = root.extensions.get_extension_for_class(x509.KeyUsage).value
    assert bc.ca and bc.path_length == 0 and ku.key_cert_sign and ku.crl_sign
    assert ca.init_ca().serial_number == root.serial_number  # idempotent: does not replace an existing CA
    leaf = ca.issue(["192.168.1.20", "192.168.137.1"], ["my-laptop.local"])
    leaf.verify_directly_issued_by(root)
    san = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    assert {str(i) for i in san.get_values_for_type(x509.IPAddress)} == {
        "127.0.0.1",
        "192.168.1.20",
        "192.168.137.1",
    }
    assert set(san.get_values_for_type(x509.DNSName)) == {"localhost", "my-laptop.local"}
    assert (
        ExtendedKeyUsageOID.SERVER_AUTH
        in leaf.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value
    )
    assert not leaf.extensions.get_extension_for_class(x509.BasicConstraints).value.ca
    assert (leaf.not_valid_after_utc - leaf.not_valid_before_utc).days <= 398
    with pytest.raises(ValueError):
        ca.issue(["not-an-ip"], [])


def test_export_contains_only_public_material(ca):
    ca.init_ca()
    files = ca.export_public()
    for f in files:
        data = f.read_bytes()
        assert b"PRIVATE KEY" not in data
    assert {f.parent for f in files} == {ca.SHARE_DIR}
    assert not any(p.name.endswith("key.pem") for p in ca.SHARE_DIR.iterdir())


def _tls_server(cert: Path, key: Path) -> tuple[int, threading.Thread]:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(str(cert), str(key))
    srv = socket.socket()
    srv.bind(("127.0.0.1", 0))
    srv.listen(2)
    port = srv.getsockname()[1]

    def serve() -> None:
        for _ in range(2):
            conn, _ = srv.accept()
            try:
                with ctx.wrap_socket(conn, server_side=True) as s:
                    s.sendall(b"ok")
            except (ssl.SSLError, OSError):
                pass
        srv.close()

    t = threading.Thread(target=serve, daemon=True)
    t.start()
    return port, t


def test_real_tls_handshake_trusts_local_ca_only(ca):
    ca.init_ca()
    ca.issue(["127.0.0.1"], [])
    port, t = _tls_server(ca.LEAF_CERT, ca.LEAF_KEY)
    trusted = ssl.create_default_context(cafile=str(ca.CA_CERT))
    with (
        socket.create_connection(("127.0.0.1", port)) as raw,
        trusted.wrap_socket(raw, server_hostname="127.0.0.1") as s,
    ):
        assert s.recv(2) == b"ok"  # chain + IP SAN verified
    untrusted = ssl.create_default_context()  # system roots only: must reject the local CA
    with pytest.raises(ssl.SSLCertVerificationError):
        with socket.create_connection(("127.0.0.1", port)) as raw:
            untrusted.wrap_socket(raw, server_hostname="127.0.0.1")
    t.join(timeout=5)
