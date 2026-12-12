"""Robust player: one fresh websocket per action (works around SDK loop.stop).

Usage: python play_pack.py [robot_ip]
"""
import asyncio
import base64
import json
import pathlib
import sys
import time

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import websockets

from verify_pack import validate, write_report  # noqa: E402

CMD_PLAY_CUSTOM = 37


def varint(v):
    out = bytearray()
    while True:
        b = v & 0x7F
        v >>= 7
        if v:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def build_msg(mid, name):
    action = name.encode("utf-8")
    body = b"\x0a" + varint(len(action)) + action
    header = b"\x0a" + varint(len(mid)) + mid.encode() + b"\x18" + varint(CMD_PLAY_CUSTOM)
    msg = b"\x0a" + varint(len(header)) + header + b"\x12" + varint(len(body)) + body
    return base64.b64encode(msg).decode() + "&"


def _rdvar(b, i):
    v = 0
    shift = 0
    while True:
        x = b[i]
        i += 1
        v |= (x & 0x7F) << shift
        if not x & 0x80:
            return v, i
        shift += 7


def parse_response(text):
    raw = base64.b64decode(text[:-1] if text.endswith("&") else text)
    target, success, code = 0, 0, -1
    i = 0
    while i < len(raw):
        key, i = _rdvar(raw, i)
        field, wire = key >> 3, key & 7
        if wire == 2:
            ln, i = _rdvar(raw, i)
            val = raw[i:i + ln]
            i += ln
            if field == 1:
                j = 0
                while j < len(val):
                    k, j = _rdvar(val, j)
                    f2, w2 = k >> 3, k & 7
                    if w2 == 0:
                        n, j = _rdvar(val, j)
                        if f2 == 2:
                            target = n
                    elif w2 == 2:
                        n, j = _rdvar(val, j)
                        j += n
            elif field == 2:
                j = 0
                while j < len(val):
                    k, j = _rdvar(val, j)
                    f2, w2 = k >> 3, k & 7
                    if w2 == 0:
                        n, j = _rdvar(val, j)
                        if f2 == 1:
                            success = n
                        elif f2 == 2:
                            code = n
        else:
            _, i = _rdvar(raw, i)
    return target, success, code


async def _send(ip, payload, timeout):
    async with websockets.connect(f"ws://{ip}:8800", open_timeout=5) as ws:
        await ws.send(payload)
        return await asyncio.wait_for(ws.recv(), timeout)


async def play_one(ip, name, timeout=180):
    data = await _send(ip, build_msg("1", name), timeout)
    target, success, code = parse_response(data)
    return target != -1 and success != 0, target, code


async def tts_health(ip, timeout=15):
    text = "健康检查".encode()
    body = b"\x0a" + varint(len(text)) + text + b"\x10" + varint(1)
    header = b"\x0a\x01h\x18" + varint(4)
    msg = b"\x0a" + varint(len(header)) + header + b"\x12" + varint(len(body)) + body
    payload = base64.b64encode(msg).decode() + "&"
    try:
        data = await _send(ip, payload, timeout)
        target, success, code = parse_response(data)
        return target != -1 and success != 0, f"target={target} code={code}"
    except Exception as e:
        return False, type(e).__name__


async def run(ip, manifest):
    results = []
    for item in manifest:
        name = item["name"]
        t0 = time.time()
        ok = False
        detail = ""
        for attempt in (1, 2):
            try:
                ok, target, code = await play_one(ip, name)
                detail = f"target={target} code={code}"
                break
            except Exception as e:
                detail = type(e).__name__
                await asyncio.sleep(1.5)
        healthy, hdetail = await tts_health(ip)
        elapsed = round(time.time() - t0, 1)
        ok = bool(ok) and healthy
        print(f"  {name:14s} -> {'PASS' if ok else 'FAIL'}  {elapsed:5.1f}s  {detail}  health={hdetail}", flush=True)
        results.append({"name": name, "ok": ok, "elapsed": elapsed})
        if not ok:
            break
        await asyncio.sleep(2.5)
    return results


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    ip = args[0] if args else "192.168.1.100"
    start = ""
    for a in sys.argv[1:]:
        if a.startswith("--start="):
            start = a.split("=", 1)[1]
    manifest = json.loads((HERE / "manifest.json").read_text(encoding="utf-8"))
    if start:
        names = [m["name"] for m in manifest]
        manifest = manifest[names.index(start):]
    bounds = json.loads((HERE / "bounds.json").read_text(encoding="utf-8"))
    rows, static_ok = validate(manifest, bounds)
    print("static:", "PASS" if static_ok else "FAIL", flush=True)
    results = asyncio.run(run(ip, manifest))
    write_report(rows, results, ip)
    print("report:", HERE / "TEST_REPORT.md")
    return 0 if static_ok and all(r["ok"] for r in results) else 1


if __name__ == "__main__":
    sys.exit(main())
