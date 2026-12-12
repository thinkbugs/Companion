"""Human voice check: listens one window and prints what the robot heard.

Usage: python voice_check.py [seconds]
Say e.g. "云班长，优待证怎么申领" within the window.
"""
import asyncio
import os
import sys
import time
import pathlib

sys.path.insert(0, "C:/Users/戎耀会/Documents/codex/ubtrobot")
from ubt import compat  # noqa: E402

IP = "192.168.1.100"
SECONDS = int(sys.argv[1]) if len(sys.argv) > 1 else 10
WAKE = ("云班长", "班长")


async def main():
    dev = compat.WiFiDevice(name="Mini", address=IP, port=8800)
    print("connect", await compat.MiniSdk.connect(dev), flush=True)
    print("listening %ss ... say: 云班长，优待证怎么申领" % SECONDS, flush=True)
    started = time.time()
    resp = await compat.MiniSdk.speech_recognise(SECONDS * 1000)
    text = (getattr(resp, "text", "") or "").strip()
    print("resultCode:", getattr(resp, "resultCode", None), flush=True)
    print("text:", repr(text), flush=True)
    query = ""
    for w in WAKE:
        if w in text:
            query = text.split(w, 1)[1].strip(" ，,。.！!？?、")
            break
    print("wake:", bool(query) or any(w in text for w in WAKE), "| query:", repr(query), "| %.1fs" % (time.time() - started), flush=True)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    finally:
        os._exit(0)
