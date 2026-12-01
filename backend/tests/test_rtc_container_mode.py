"""Container (Docker) mode for WebRTC: fixed UDP ports and the laptop address in the answer's candidates."""

import asyncio
import socket

import pytest
from aiortc import RTCPeerConnection

from app.services.webrtc import nat
from app.services.webrtc.nat import advertised_ip, parse_port_range, rewrite_host_candidates

SDP = (
    "v=0\r\n"
    "c=IN IP4 172.18.0.3\r\n"
    "a=candidate:abc 1 udp 2130706431 172.18.0.3 40002 typ host\r\n"
    "a=candidate:def 1 udp 2130706431 fe80::1 40003 typ host\r\n"
    "a=end-of-candidates\r\n"
)


def test_port_range_parsing() -> None:
    assert parse_port_range("") is None
    assert parse_port_range("40000-40019") == (40000, 40019)
    for bad in ("40000", "50-60", "40019-40000", "a-b"):
        with pytest.raises(ValueError):
            parse_port_range(bad)


def test_advertised_ip_is_the_address_the_client_used() -> None:
    assert advertised_ip("192.168.18.183:8443") == "192.168.18.183"
    assert advertised_ip("10.0.0.5") == "10.0.0.5"
    assert advertised_ip("localhost:8443") == "127.0.0.1"
    assert advertised_ip("laptop.local:8443") is None
    assert advertised_ip("[::1]:8443") is None
    assert advertised_ip("192.168.18.183:8443", override="10.1.1.1") == "10.1.1.1"


def test_host_candidates_carry_the_laptop_address() -> None:
    out = rewrite_host_candidates(SDP, "192.168.18.183")
    assert "a=candidate:abc 1 udp 2130706431 192.168.18.183 40002 typ host" in out
    assert "c=IN IP4 192.168.18.183" in out
    assert "172.18.0.3" not in out
    assert "fe80::1" not in out, "IPv6 container candidates are unreachable and dropped"
    assert out.endswith("\r\n")


def _free_range(n: int) -> tuple[int, int]:
    for lo in range(41000, 49000, 50):
        socks = []
        try:
            for p in range(lo, lo + n):
                s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                socks.append(s)
                s.bind(("127.0.0.1", p))
            return lo, lo + n - 1
        except OSError:
            continue
        finally:
            for s in socks:
                s.close()
    raise RuntimeError("no free UDP range")


async def test_candidates_use_only_the_published_ports(monkeypatch: pytest.MonkeyPatch) -> None:
    from aioice import ice

    monkeypatch.setattr(ice.Connection, "get_component_candidates", ice.Connection.get_component_candidates)
    monkeypatch.setattr(nat, "_installed", None)
    lo, hi = _free_range(5)
    nat.install_port_range(lo, hi)
    pc = RTCPeerConnection()
    pc.addTransceiver("video", direction="recvonly")
    await pc.setLocalDescription(await pc.createOffer())
    ports = [
        int(line.split()[5])
        for line in pc.localDescription.sdp.splitlines()
        if line.startswith("a=candidate:") and " typ host" in line
    ]
    await pc.close()
    await asyncio.sleep(0)
    assert ports, "at least one host candidate"
    assert all(lo <= p <= hi for p in ports), ports
