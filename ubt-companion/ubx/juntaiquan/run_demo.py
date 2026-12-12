"""Narrated demo: TTS announces each form, then plays it.

Usage: python run_demo.py [--limit N] [--ip 192.168.1.100]
"""
import argparse
import asyncio
import json
import os
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
os.environ.setdefault("PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION", "python")

import websockets  # noqa: E402
from websockets.asyncio.client import ClientConnection  # noqa: E402

if not hasattr(ClientConnection, "closed"):
    ClientConnection.closed = property(lambda self: self.close_code is not None)

import mini.mini_sdk as MiniSdk  # noqa: E402
from mini.dns.dns_browser import WiFiDevice  # noqa: E402

HERE = pathlib.Path(__file__).resolve().parent


async def run(ip, limit):
    manifest = json.loads((HERE / "manifest.json").read_text(encoding="utf-8"))
    forms = [m for m in manifest if m["name"] != "juntaiquan_1"]
    if limit:
        forms = forms[:limit]
    MiniSdk.set_robot_type(MiniSdk.RobotType.MINI)
    await MiniSdk.connect(WiFiDevice(name="Mini", address=ip, port=8800))
    try:
        await MiniSdk.play_tts("军体拳第一套，演示开始")
        for item in forms:
            print(f"== {item['title']} ({item['name']})")
            await MiniSdk.play_tts(item["title"])
            ok = await MiniSdk.play_custom_action(item["name"])
            print("   ", "ok" if ok else "FAIL")
        await MiniSdk.play_tts("演示结束")
    finally:
        await MiniSdk.release()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ip", default="192.168.1.100")
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()
    asyncio.run(run(args.ip, args.limit))


if __name__ == "__main__":
    main()
