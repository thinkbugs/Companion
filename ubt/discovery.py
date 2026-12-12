"""mDNS discovery for Alpha Mini.

Multicast is often blocked by the host firewall, so unicast querying a
known robot IP is the reliable path here; multicast via the SDK is a
best-effort fallback.
"""
import socket
import struct
from dataclasses import dataclass

SERVICE = "_Mini_mini_channel_server._tcp.local"


@dataclass
class Endpoint:
    ip: str
    serial: str = ""
    srv_port: int = 0
    target: str = ""


def _qname(name: str) -> bytes:
    out = b""
    for part in name.rstrip(".").split("."):
        out += bytes([len(part)]) + part.encode()
    return out + b"\x00"


def _parse_name(data: bytes, off: int):
    labels = []
    end = None
    while True:
        ln = data[off]
        if ln == 0:
            return ".".join(labels), (end if end is not None else off + 1)
        if ln & 0xC0 == 0xC0:
            ptr = struct.unpack(">H", data[off:off + 2])[0] & 0x3FFF
            sub, _ = _parse_name(data, ptr)
            labels.append(sub)
            return ".".join(labels), (end if end is not None else off + 2)
        labels.append(data[off + 1:off + 1 + ln].decode("utf-8", "replace"))
        off += 1 + ln


def _query(ip: str, items, timeout=3.0):
    pkt = struct.pack(">HHHHHH", 0, 0, len(items), 0, 0, 0)
    for name, qtype in items:
        pkt += _qname(name) + struct.pack(">HH", qtype, 1)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.settimeout(timeout)
        s.sendto(pkt, (ip, 5353))
        return s.recvfrom(9000)[0]


def _parse(data: bytes):
    _, _, qd, an, ns, ar = struct.unpack(">HHHHHH", data[:12])
    off = 12
    for _ in range(qd):
        _, off = _parse_name(data, off)
        off += 4
    out = []
    for _ in range(an + ns + ar):
        name, off = _parse_name(data, off)
        rtype, _, ttl, rdlen = struct.unpack(">HHIH", data[off:off + 10])
        off += 10
        val = None
        if rtype == 12:
            val, _ = _parse_name(data, off)
        elif rtype == 33:
            _, _, port = struct.unpack(">HHH", data[off:off + 6])
            target, _ = _parse_name(data, off + 6)
            val = (port, target)
        elif rtype == 1:
            val = socket.inet_ntoa(data[off:off + 4])
        elif rtype == 16:
            val = ""
        out.append((name, rtype, val, ttl))
        off += rdlen
    return out


def resolve(ip: str, timeout=3.0) -> Endpoint:
    """Ask the robot itself for its service record (unicast mDNS)."""
    recs = _parse(_query(ip, [(SERVICE, 12)], timeout))
    instance = next((v for _, t, v, _ in recs if t == 12), None)
    ep = Endpoint(ip=ip)
    if not instance:
        return ep
    prefix = f"Mini_"
    if instance.startswith(prefix):
        ep.serial = instance[len(prefix):].split(".")[0]
    recs = _parse(_query(ip, [(instance, 33), ("Android.local", 1)], timeout))
    for _, t, v, _ in recs:
        if t == 33 and v:
            ep.srv_port, ep.target = v
        elif t == 1 and v:
            ep.ip = v
    return ep


def multicast_scan(timeout=6):
    """Best-effort SDK scan; returns [] when multicast is filtered."""
    import asyncio

    from . import compat  # noqa: F401

    async def run():
        try:
            return await asyncio.wait_for(compat.MiniSdk.get_device_list(timeout), timeout + 2)
        except Exception:
            return ()

    return list(asyncio.run(run()))
