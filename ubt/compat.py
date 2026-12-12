"""Compatibility shims for alphamini SDK on modern Python/websockets.

Imports must go through this module before touching `mini`, so the
protobuf env var is in place and websockets' removed `closed` property
is restored.
"""
import logging
import os

os.environ.setdefault("PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION", "python")

import websockets  # noqa: E402
from websockets.asyncio.client import ClientConnection  # noqa: E402

if not hasattr(ClientConnection, "closed"):
    ClientConnection.closed = property(lambda self: self.close_code is not None)

import mini.mini_sdk as MiniSdk  # noqa: E402
from mini.dns.dns_browser import WiFiDevice  # noqa: E402
from mini.channels import msg_utils  # noqa: E402
from mini.pb2.pccodemao_message_pb2 import Message  # noqa: E402
from mini.tool.pb2.PyPi_RunWheel_pb2 import RunWheelRequest, RunWheelResponse  # noqa: E402

MiniSdk.set_robot_type(MiniSdk.RobotType.MINI)
for _name in ("mini", "mini.mini_sdk", "mini.channels.websocket_client", "mini.dns.dns_browser"):
    logging.getLogger(_name).setLevel(logging.ERROR)

__all__ = ["MiniSdk", "WiFiDevice", "websockets", "msg_utils", "Message", "RunWheelRequest", "RunWheelResponse"]
