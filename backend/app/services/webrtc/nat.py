"""WebRTC from inside a container (Docker): fixed UDP ports and the laptop's address in the candidates.

Inside Docker the server only sees its private container address (e.g. 172.18.0.3) and picks random UDP ports,
so a phone on the Wi-Fi cannot reach the media. Two small changes make it work on any network, with nothing to
configure per network:

1. ``install_port_range``: host candidates bind only to a fixed UDP range (``WOL_RTC_UDP_PORTS``, e.g.
   ``40000-40019``), which compose publishes 1:1 on the laptop.
2. ``rewrite_host_candidates``: the container address in the answer SDP is replaced by the address the client
   used to reach this server (the IP in its HTTPS ``Host`` header), or ``WOL_RTC_ADVERTISE_IP`` when set.

Native runs leave ``WOL_RTC_UDP_PORTS`` empty and nothing here is used. Only host candidates are gathered in
this mode (LAN use; no STUN/TURN).
"""

from __future__ import annotations

import asyncio
import ipaddress
import itertools
import logging
import re
import socket
from typing import Any

logger = logging.getLogger("wol.rtc")

_installed: tuple[int, int] | None = None


def parse_port_range(spec: str) -> tuple[int, int] | None:
    """``"40000-40019"`` -> (40000, 40019); empty -> None. Raises ValueError on a malformed range."""
    spec = (spec or "").strip()
    if not spec:
        return None
    m = re.fullmatch(r"(\d{1,5})\s*-\s*(\d{1,5})", spec)
    if not m:
        raise ValueError(f"WOL_RTC_UDP_PORTS must look like 40000-40019, got {spec!r}")
    lo, hi = int(m.group(1)), int(m.group(2))
    if not (1024 <= lo <= hi <= 65535):
        raise ValueError(f"WOL_RTC_UDP_PORTS out of range: {spec!r}")
    return lo, hi


def install_port_range(lo: int, hi: int) -> None:
    """Make aioice bind its host candidates inside [lo, hi] only (aioice has no option for it)."""
    global _installed
    from aioice import ice

    if _installed == (lo, hi):
        return
    ports = itertools.cycle(range(lo, hi + 1))  # rotate, so a port just released is not reused at once
    size = hi - lo + 1

    async def get_component_candidates(
        self: Any,
        component: int,
        addresses: list[str],
        timeout: int = 5,  # noqa: ASYNC109 - same signature as the aioice method it replaces
    ) -> list[Any]:
        loop = asyncio.get_running_loop()
        candidates: list[Any] = []
        for address in addresses:
            if ":" in address:
                continue  # IPv6 container addresses are not published by Docker
            for _ in range(size):
                port = next(ports)
                try:
                    transport, protocol = await loop.create_datagram_endpoint(
                        lambda: ice.StunProtocol(self), local_addr=(address, port)
                    )
                    break
                except OSError:
                    continue  # in use by another peer connection: try the next one
            else:
                logger.warning("no free WebRTC UDP port in %d-%d for %s", lo, hi, address)
                continue
            sock = transport.get_extra_info("socket")
            if sock is not None:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, ice.turn.UDP_SOCKET_BUFFER_SIZE)
            self._protocols.append(protocol)
            host, bound = transport.get_extra_info("sockname")[:2]
            protocol.local_candidate = ice.Candidate(
                foundation=ice.candidate_foundation("host", "udp", host),
                component=component,
                transport="udp",
                priority=ice.candidate_priority(component, "host"),
                host=host,
                port=bound,
                type="host",
            )
            candidates.append(protocol.local_candidate)
        return candidates

    ice.Connection.get_component_candidates = get_component_candidates  # type: ignore[method-assign]
    _installed = (lo, hi)
    logger.info("WebRTC host candidates limited to UDP %d-%d (container mode)", lo, hi)


def advertised_ip(host_header: str | None, override: str = "") -> str | None:
    """The IPv4 address to put in host candidates: the override, else the IP the client typed to reach us."""
    if override.strip():
        return override.strip()
    host = (host_header or "").strip()
    if not host or host.startswith("["):
        return None  # empty or IPv6 literal
    host = host.rsplit(":", 1)[0] if host.count(":") == 1 else host
    if host == "localhost":
        return "127.0.0.1"
    try:
        return str(ipaddress.IPv4Address(host))
    except ValueError:
        return None  # a name: leave the candidates alone


_CAND = re.compile(r"^(a=candidate:\S+ \d+ udp \d+ )(\S+)( \d+ typ host.*)$", re.IGNORECASE)


def rewrite_host_candidates(sdp: str, ip: str) -> str:
    """Replace the address of every IPv4 host candidate (and the c= lines) by ``ip``; drop IPv6 host candidates."""
    out = []
    for line in sdp.splitlines():
        m = _CAND.match(line)
        if m:
            if ":" in m.group(2):
                continue
            line = f"{m.group(1)}{ip}{m.group(3)}"
        elif line.startswith("c=IN IP4 "):
            line = f"c=IN IP4 {ip}"
        out.append(line)
    return "\r\n".join(out) + "\r\n"
