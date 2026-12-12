"""CLI for the Alpha Mini dev toolkit.

Usage:
  python -m ubt status
  python -m ubt actions [--custom] [--limit 20]
  python -m ubt say "你好"
  python -m ubt action 019
  python -m ubt dance custom_0035
  python -m ubt expression codemao13
  python -m ubt shell "uname -a"
  python -m ubt move left --step 1 --yes
  python -m ubt scan
"""
import argparse
import asyncio
import json
import pathlib
import sys

from .robot import Robot, RobotError

CONFIG = pathlib.Path(__file__).resolve().parent.parent / "config.json"


def load_config():
    if CONFIG.exists():
        return json.loads(CONFIG.read_text(encoding="utf-8"))
    return {}


def build_parser():
    p = argparse.ArgumentParser(prog="ubt", description="Alpha Mini dev toolkit")
    p.add_argument("--ip", help="robot IP (default: config.json or multicast scan)")
    p.add_argument("--port", type=int, default=0, help="SDK channel port (default 8800)")
    p.add_argument("--timeout", type=float, default=20.0)
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("status", help="connection, firmware and serial info")
    s = sub.add_parser("actions", help="list built-in actions")
    s.add_argument("--custom", action="store_true")
    s.add_argument("--limit", type=int, default=20)

    s = sub.add_parser("say", help="text to speech")
    s.add_argument("text")

    s = sub.add_parser("action", help="play a built-in action by name")
    s.add_argument("name")

    s = sub.add_parser("dance", help="play a behavior/dance by name")
    s.add_argument("name")

    s = sub.add_parser("expression", help="play an expression by name")
    s.add_argument("name")

    s = sub.add_parser("shell", help="run a shell command on the robot (termux uid)")
    s.add_argument("command")

    s = sub.add_parser("move", help="move the robot (requires --yes)")
    s.add_argument("direction", choices=["forward", "backward", "left", "right"])
    s.add_argument("--step", type=int, default=1)
    s.add_argument("--yes", action="store_true")

    sub.add_parser("scan", help="best-effort multicast discovery")
    return p


async def run(args):
    cfg = load_config()
    ip = args.ip or cfg.get("ip")
    if not ip:
        print("no IP configured; pass --ip or run: python -m ubt scan", file=sys.stderr)
        return 2
    port = args.port or cfg.get("port", 8800)

    async with Robot(ip, port, args.timeout) as robot:
        if args.cmd == "status":
            print(json.dumps(await robot.status(), ensure_ascii=False, indent=2))
        elif args.cmd == "actions":
            items = await robot.action_list(custom=args.custom)
            for a in items[: args.limit]:
                print(a.id)
            print(f"# total {len(items)}")
        elif args.cmd == "say":
            print("ok" if await robot.say(args.text) else "failed")
        elif args.cmd == "action":
            print("ok" if await robot.action(args.name) else "failed")
        elif args.cmd == "dance":
            print("ok" if await robot.dance(args.name) else "failed")
        elif args.cmd == "expression":
            print("ok" if await robot.expression(args.name) else "failed")
        elif args.cmd == "shell":
            print(await robot.shell(args.command))
        elif args.cmd == "move":
            if not args.yes:
                print("refusing to move without --yes (robot may fall)", file=sys.stderr)
                return 3
            print("ok" if await robot.move(args.direction, args.step) else "failed")
    return 0


def main(argv=None):
    args = build_parser().parse_args(argv)
    if args.cmd == "scan":
        from . import discovery

        print("multicast (may be blocked by firewall):")
        for d in discovery.multicast_scan(6):
            print(f"  {d.name} {d.address}:{d.port}")
        cfg = load_config()
        if cfg.get("ip"):
            ep = discovery.resolve(cfg["ip"])
            print(f"unicast {cfg['ip']}: serial={ep.serial or '?'} srv_port={ep.srv_port or '?'}")
        return 0
    try:
        return asyncio.run(run(args))
    except KeyboardInterrupt:
        return 130
    except RobotError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
