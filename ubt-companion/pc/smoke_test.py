"""Smoke test for the companion app WebSocket link.

Checks, in order:
  1. hello frame
  2. say -> ack ok (audible TTS)
  3. expression -> ok, or WARN with 403 when AIControl holds the expression channel
  4. action with a bogus name -> ack (proves the command path; ok=false expected)
  5. heartbeat within 8s
  6. status -> ack with battery

Usage: python smoke_test.py [host] [--port 7788]
"""
import argparse
import asyncio
import json

import websockets

RESULTS = {}


def mark(name, status, detail=""):
    RESULTS[name] = (status, detail)
    print(f"[{status}] {name} {detail}")


async def wait_for(ws, pred, timeout=8):
    end = asyncio.get_running_loop().time() + timeout
    while True:
        remaining = end - asyncio.get_running_loop().time()
        if remaining <= 0:
            return None
        msg = await asyncio.wait_for(ws.recv(), remaining)
        try:
            obj = json.loads(msg)
        except Exception:
            continue
        if pred(obj):
            return obj


async def run(host, port):
    uri = f"ws://{host}:{port}"
    async with websockets.connect(uri, open_timeout=8) as ws:
        hello = await wait_for(ws, lambda o: o.get("type") == "hello")
        mark("hello", "PASS" if hello else "FAIL",
             json.dumps(hello, ensure_ascii=False)[:140] if hello else "")

        await ws.send(json.dumps({"id": 101, "cmd": "say", "text": "接待模式自检，连接正常"}))
        ack = await wait_for(ws, lambda o: o.get("type") == "ack" and o.get("id") == 101, 25)
        mark("say", "PASS" if ack and ack.get("ok") else "FAIL", str(ack))

        await ws.send(json.dumps({"id": 102, "cmd": "expression", "name": "emo_007"}))
        ack = await wait_for(ws, lambda o: o.get("type") == "ack" and o.get("id") == 102, 15)
        if ack and ack.get("ok"):
            mark("expression", "PASS", str(ack))
        elif ack and "403" in str(ack.get("error", "")):
            mark("expression", "WARN", "busy 403: AIControl holds the expression channel")
        else:
            mark("expression", "FAIL", str(ack))

        await ws.send(json.dumps({"id": 103, "cmd": "action", "name": "zzz_not_exist"}))
        ack = await wait_for(ws, lambda o: o.get("type") == "ack" and o.get("id") == 103, 25)
        mark("action_path", "PASS" if ack else "FAIL", str(ack))

        hb = await wait_for(ws, lambda o: o.get("type") == "heartbeat", 8)
        mark("heartbeat", "PASS" if hb else "FAIL",
             json.dumps(hb, ensure_ascii=False)[:140] if hb else "")

        await ws.send(json.dumps({"id": 104, "cmd": "status"}))
        ack = await wait_for(ws, lambda o: o.get("type") == "ack" and o.get("id") == 104, 10)
        mark("status", "PASS" if ack and ack.get("ok") else "FAIL", str(ack))

    passed = sum(1 for s, _ in RESULTS.values() if s == "PASS")
    warned = [k for k, (s, _) in RESULTS.items() if s == "WARN"]
    failed = [k for k, (s, _) in RESULTS.items() if s == "FAIL"]
    print(f"\n{passed}/{len(RESULTS)} passed, {len(warned)} warn, {len(failed)} failed")
    if warned:
        print("warn:", ", ".join(warned))
    if failed:
        print("failed:", ", ".join(failed))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("host", nargs="?", default="192.168.1.100")
    ap.add_argument("--port", type=int, default=7788)
    args = ap.parse_args()
    asyncio.run(run(args.host, args.port))


if __name__ == "__main__":
    main()
