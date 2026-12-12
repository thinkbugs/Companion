"""One-shot battery read over the pkg shell channel (8801)."""
import asyncio
import os
import re
import sys
import pathlib

sys.path.insert(0, "C:/Users/戎耀会/Documents/codex/ubtrobot")
from ubt.robot import Robot  # noqa: E402


async def main():
    async with Robot("192.168.1.100") as robot:
        out = await robot.shell("cat /sys/class/power_supply/battery/capacity 2>/dev/null || cat /sys/class/power_supply/*/capacity 2>/dev/null")
    level = re.search(r"level:\s*(\d+)", out)
    status = re.search(r"status:\s*(\d+)", out)
    print((level.group(1) if level else "?"), (status.group(1) if status else "?"))
    print(out[:200].replace("\n", " | "), file=sys.stderr)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    finally:
        os._exit(0)
