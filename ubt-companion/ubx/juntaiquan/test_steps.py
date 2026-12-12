"""Incremental stance/action test with health checks between steps.

Pushes probe actions, plays each via a fresh websocket, then verifies the
robot still answers TTS. Stops at the first failure so a hang can be
attributed to one action.

Usage: python test_steps.py
"""
import asyncio
import base64
import os
import pathlib
import subprocess
import sys
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

import websockets

from play_pack import build_msg, parse_response  # noqa: E402

HERE = pathlib.Path(__file__).resolve().parent
ADB = os.environ.get("ADB", r"D:\AndroidSdk\platform-tools\adb.exe")
SERIAL = os.environ.get("ROBOT_ADB_SERIAL", "EXAMPLE00000000000")
IP = "192.168.1.100"
STEPS = [
    (r"C:\temp\probe_stand.ubx", "probe_stand"),
    (r"C:\temp\probe_horse.ubx", "probe_horse"),
    (r"C:\temp\probe_bow.ubx", "probe_bow"),
    (HERE / "actions" / "jq_start.ubx", "jq_start"),
    (r"C:\temp\probe_squat.ubx", "probe_squat"),
]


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


async def tts_health(timeout=15):
    body = b""
    text = "健康检查".encode()
    body += b"\x0a" + varint(len(text)) + text + b"\x10" + varint(1)
    header = b"\x0a\x01h\x18" + varint(4)
    msg = b"\x0a" + varint(len(header)) + header + b"\x12" + varint(len(body)) + body
    payload = base64.b64encode(msg).decode() + "&"
    try:
        async with websockets.connect(f"ws://{IP}:8800", open_timeout=5) as ws:
            await ws.send(payload)
            data = await asyncio.wait_for(ws.recv(), timeout)
            target, success, code = parse_response(data)
            return target != -1 and success != 0, f"target={target} code={code}"
    except Exception as e:
        return False, f"{type(e).__name__}"


async def play_one(name, timeout=90):
    async with websockets.connect(f"ws://{IP}:8800", open_timeout=5) as ws:
        await ws.send(build_msg("7", name))
        data = await asyncio.wait_for(ws.recv(), timeout)
        target, success, code = parse_response(data)
        return target != -1 and success != 0, f"target={target} code={code}"


async def main():
    for path, name in STEPS:
        subprocess.run([ADB, "-s", SERIAL, "push", str(path), f"/sdcard/customize/actions/{name}.ubx"],
                       check=True, stdout=subprocess.DEVNULL)
    print("probes pushed", flush=True)

    for _, name in STEPS:
        ok, detail = await tts_health()
        if not ok:
            print(f"pre-health FAIL before {name}: {detail}", flush=True)
            return 1
        t0 = time.time()
        try:
            ok, detail = await play_one(name)
        except Exception as e:
            ok, detail = False, type(e).__name__
        print(f"{name:12s} play={'PASS' if ok else 'FAIL'} {time.time()-t0:5.1f}s {detail}", flush=True)
        if not ok:
            print("stop: playback failed", flush=True)
            return 1
        ok, detail = await tts_health()
        print(f"{name:12s} post-health {'PASS' if ok else 'FAIL'} {detail}", flush=True)
        if not ok:
            print("stop: robot unresponsive after this action", flush=True)
            return 1
        await asyncio.sleep(1.0)
    print("ALL STEPS PASS", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
