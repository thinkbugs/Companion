"""Interactive hub for the robot companion app (M1).

Connects to the companion WebSocket server on the robot and exposes a
tiny line protocol:
    say <text>            robot TTS
    action <name>         built-in action (see ubt actions)
    dance <name>          behavior/dance
    expr <name>           expression
    stop                  stop current action
    screen <text>         update the robot screen
    status                ask the app for battery/firmware
    raw <json>            send arbitrary JSON
"""
import argparse
import asyncio
import json
import sys

import websockets


async def run(host, port):
    uri = f"ws://{host}:{port}"
    async with websockets.connect(uri, open_timeout=6) as ws:
        print(f"connected {uri}")
        seq = [0]

        async def pump():
            async for msg in ws:
                print("<<", msg)

        reader = asyncio.create_task(pump())
        loop = asyncio.get_running_loop()
        while True:
            line = await loop.run_in_executor(None, sys.stdin.readline)
            if not line:
                break
            cmd, _, rest = line.strip().partition(" ")
            rest = rest.strip()
            seq[0] += 1
            mid = seq[0]
            if cmd == "raw":
                obj = json.loads(rest)
            elif cmd == "say":
                obj = {"id": mid, "cmd": "say", "text": rest}
            elif cmd in ("action", "dance", "expr"):
                name = {"action": "action", "dance": "behavior", "expr": "expression"}[cmd]
                obj = {"id": mid, "cmd": name, "name": rest}
            elif cmd == "stop":
                obj = {"id": mid, "cmd": "stop"}
            elif cmd == "screen":
                obj = {"id": mid, "cmd": "screen", "text": rest}
            elif cmd == "status":
                obj = {"id": mid, "cmd": "status"}
            else:
                print("unknown command:", cmd)
                continue
            await ws.send(json.dumps(obj, ensure_ascii=False))
            print(">>", json.dumps(obj, ensure_ascii=False))
        await reader


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("host", nargs="?", default="192.168.1.100")
    ap.add_argument("--port", type=int, default=7788)
    args = ap.parse_args()
    try:
        asyncio.run(run(args.host, args.port))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
