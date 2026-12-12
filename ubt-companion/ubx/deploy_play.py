"""Deploy a .ubx to the robot and play it by name.

Usage: python deploy_play.py action.ubx name [robot_ip]
"""
import os
import subprocess
import sys

os.environ.setdefault("PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION", "python")

import asyncio  # noqa: E402

import websockets  # noqa: E402
from websockets.asyncio.client import ClientConnection  # noqa: E402

if not hasattr(ClientConnection, "closed"):
    ClientConnection.closed = property(lambda self: self.close_code is not None)

import mini.mini_sdk as MiniSdk  # noqa: E402
from mini.dns.dns_browser import WiFiDevice  # noqa: E402

ADB = os.environ.get("ADB", r"D:\AndroidSdk\platform-tools\adb.exe")
SERIAL = os.environ.get("ROBOT_ADB_SERIAL", "EXAMPLE00000000000")


async def play(ip, name):
    MiniSdk.set_robot_type(MiniSdk.RobotType.MINI)
    await MiniSdk.connect(WiFiDevice(name="Mini", address=ip, port=8800))
    try:
        ok = await MiniSdk.play_custom_action(name)
        print("play:", ok)
    finally:
        await MiniSdk.release()


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    path, name = sys.argv[1], sys.argv[2]
    ip = sys.argv[3] if len(sys.argv) > 3 else "192.168.1.100"
    remote = f"/sdcard/customize/actions/{name}.ubx"
    subprocess.run([ADB, "-s", SERIAL, "push", path, remote], check=True)
    asyncio.run(play(ip, name))
    return 0


if __name__ == "__main__":
    sys.exit(main())
