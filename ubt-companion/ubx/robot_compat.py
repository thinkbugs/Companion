"""On-robot compatibility shim: vendored UBTech mini SDK at ~/vendor/mini."""
import logging
import os
import sys

os.environ.setdefault("PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION", "python")
sys.path.insert(0, os.path.expanduser("~/vendor"))

import websockets  # noqa: E402

try:
    from websockets.asyncio.client import ClientConnection  # noqa: E402
    if not hasattr(ClientConnection, "closed"):
        ClientConnection.closed = property(lambda self: self.close_code is not None)
except Exception:
    pass

import mini.mini_sdk as MiniSdk  # noqa: E402
from mini.dns.dns_browser import WiFiDevice  # noqa: E402

MiniSdk.set_robot_type(MiniSdk.RobotType.MINI)
for _name in ("mini", "mini.mini_sdk", "mini.channels.websocket_client", "mini.dns.dns_browser"):
    logging.getLogger(_name).setLevel(logging.ERROR)
