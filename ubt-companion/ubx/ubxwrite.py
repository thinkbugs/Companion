"""Serializer for ubx-mini actions; mirrors the Java toBytes() layout."""
import struct
import sys

import ubxlib


def p32(v):
    return struct.pack("<i", v)


def port_bytes(p):
    data = p["data"]
    mlen = 62 + len(data)
    out = p32(mlen) + p32(p["id"]) + bytes([p["direction"]])
    out += p32(p["data_type"]) + p32(p["type"]) + p32(len(data)) + data
    out += bytes([p["flag"]]) + p["name"]
    assert len(out) == mlen
    return out


def section(items, ser):
    """items: payloads already serialized (without the 4-byte prefix)."""
    total = 8 + sum(4 + len(x) for x in items)
    out = p32(total) + p32(total) + p32(len(items))
    for x in items:
        out += p32(len(x)) + x
    return total, out


def line_bytes(l):
    return p32(20) + p32(l["out_block"]) + p32(l["out_port"]) + p32(l["in_block"]) + p32(l["in_port"])


def frame_bytes(fr):
    extra = fr["raw_extra"]
    mlen = 84 + len(extra)
    out = p32(mlen) + p32(fr["id"]) + p32(fr["run_time"]) + p32(fr["halt_time"])
    out += fr["desc"] + p32(4 + len(extra)) + p32(4 + len(extra)) + extra
    assert len(out) == mlen
    return out


def group_bytes(g):
    frames = [frame_bytes(f) for f in g["frames"]]
    mlen = 80 + sum(4 + len(f) for f in frames)
    out = p32(mlen) + p32(g["id"]) + p32(g["start"]) + p32(g["end"])
    out += g["desc"] + p32(len(frames))
    for f in frames:
        out += p32(len(f)) + f
    assert len(out) == mlen
    return out


def group_layer_bytes(lay):
    groups = [group_bytes(g) for g in lay["groups"]]
    mlen = 8 + sum(4 + len(g) for g in groups)
    out = p32(mlen) + p32(len(groups))
    for g in groups:
        out += p32(len(g)) + g
    assert len(out) == mlen
    return out


def motion_layer_bytes(layer):
    objs = layer["layers"]
    layers = [group_layer_bytes(x) for x in objs]
    time_payload = p32(layer["time"]["time_scale"]) + p32(layer["time"]["time"])
    mlen = 4 + 4 + 16 + sum(8 + len(x) for x in layers)
    out = p32(mlen) + p32(len(layers) + 1)
    out += p32(0) + p32(8) + time_payload
    for obj, data in zip(objs, layers):
        out += p32(obj["type"]) + p32(len(data)) + data
    assert len(out) == mlen, (len(out), mlen)
    return out


def block_bytes(b):
    ports = [port_bytes(p) for p in b["ports"]]
    port_total, port_section = section(ports, None)
    layer = motion_layer_bytes(b["layer"]) if b["layer"] else b""
    mlen = 4 + 4 + 4 + len(port_section) - 8 + 8 + 200 + 12 + (4 + len(layer) if layer else 0)
    # direct layout check:
    out = p32(mlen) + p32(port_total) + p32(port_total) + p32(len(ports))
    for p in ports:
        out += p32(len(p)) + p
    out += p32(b["x"]) + p32(b["y"]) + b["title"] + b["desc"]
    out += p32(b["id"]) + p32(b["type"]) + p32(b["link"])
    if layer:
        out += p32(len(layer)) + layer
    assert len(out) == mlen, (len(out), mlen, len(ports), len(layer))
    return out


def page_bytes(page):
    ports = [port_bytes(p) for p in page["ports"]]
    lines = [line_bytes(l) for l in page["lines"]]
    blocks = [block_bytes(b) for b in page["blocks"]]
    port_total, port_sec = section(ports, None)
    line_total, line_sec = section(lines, None)
    block_total, block_sec = section(blocks, None)
    mlen = 8 + len(port_sec) + len(line_sec) + len(block_sec)
    out = p32(mlen) + p32(page["id"])
    out += port_sec + line_sec + block_sec
    assert len(out) == mlen, (len(out), mlen)
    return out


def serialize(flow):
    pages = [page_bytes(p) for p in flow["pages"]]
    events = [e["raw"] for e in flow["events"]]
    page_total, page_sec = section(pages, None)
    event_total, event_sec = section(events, None)
    event_entries = [p32(0) + p32(len(e)) + e for e in events]
    ev_total = 8 + sum(len(e) for e in event_entries)
    total = 4 + 9 + 4 + (4 if flow["version"] >= 2 else 0) + 4
    total += (8 + sum(4 + len(p) for p in pages)) if pages else 0
    total += 4 + ev_total
    out = p32(total) + flow["header"] + p32(flow["version"])
    if flow["version"] >= 2:
        out += p32(flow["extras"])
    out += p32(page_total if pages else 0)
    if pages:
        out += p32(page_total) + p32(len(pages))
        for p in pages:
            out += p32(len(p)) + p
    out += p32(ev_total) + p32(ev_total) + p32(len(events))
    for e in event_entries:
        out += e
    assert len(out) == total, (len(out), total)
    return out


def roundtrip(path):
    flow = ubxlib.parse(path)
    data = open(path, "rb").read()
    out = serialize(flow)
    if out == data:
        print(path, "ROUNDTRIP OK", len(data))
        return True
    n = min(len(out), len(data))
    for i in range(n):
        if out[i] != data[i]:
            print(path, "DIFF at", i, "real", data[i:i + 16].hex(), "mine", out[i:i + 16].hex())
            return False
    print(path, "LENGTH DIFF", len(data), len(out))
    return False


if __name__ == "__main__":
    ok = all([roundtrip(p) for p in sys.argv[1:]])
    sys.exit(0 if ok else 1)
