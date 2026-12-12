"""High-level Alpha Mini session: SDK channel (8800) + shell channel (8801)."""
import asyncio
import itertools

from . import compat

SHELL_PORT = 8801
CMD_RUN_WHEEL = 4
_ids = itertools.count(1)


class RobotError(RuntimeError):
    pass


class Robot:
    def __init__(self, ip: str, port: int = 8800, timeout: float = 20.0):
        self.ip = ip
        self.port = port
        self.timeout = timeout

    async def __aenter__(self):
        await self.connect()
        return self

    async def __aexit__(self, *exc):
        await self.close()

    async def connect(self):
        dev = compat.WiFiDevice(name="Mini", address=self.ip, port=self.port)
        ok = await asyncio.wait_for(compat.MiniSdk.connect(dev), 8)
        if not ok:
            raise RobotError(f"connect failed: ws://{self.ip}:{self.port}")
        return True

    async def close(self):
        try:
            await asyncio.wait_for(compat.MiniSdk.release(), 5)
        except Exception:
            pass

    async def _call(self, coro, name: str):
        try:
            return await asyncio.wait_for(coro, self.timeout)
        except asyncio.TimeoutError:
            raise RobotError(f"{name}: timeout after {self.timeout}s") from None

    async def say(self, text: str) -> bool:
        return await self._call(compat.MiniSdk.play_tts(text), "say")

    async def action(self, name: str) -> bool:
        return await self._call(compat.MiniSdk.play_action(name), "action")

    async def stop_action(self) -> bool:
        return await self._call(compat.MiniSdk.stop_action(), "stop_action")

    async def dance(self, name: str) -> bool:
        return await self._call(compat.MiniSdk.play_behavior(name), "dance")

    async def stop_dance(self) -> bool:
        return await self._call(compat.MiniSdk.stop_behavior(), "stop_dance")

    async def expression(self, name: str) -> bool:
        return await self._call(compat.MiniSdk.play_expression(name), "expression")

    async def move(self, direction: str, step: int = 1) -> bool:
        d = compat.MiniSdk.MoveRobotDirection
        table = {"forward": d.FORWARD, "backward": d.BACKWARD, "left": d.LEFTWARD, "right": d.RIGHTWARD}
        if direction not in table:
            raise RobotError(f"direction must be one of {sorted(table)}")
        return await self._call(compat.MiniSdk.move(table[direction], step), "move")

    async def action_list(self, custom: bool = False):
        if custom:
            return await self._call(compat.MiniSdk.get_custom_action_list(), "action_list")
        return await self._call(compat.MiniSdk.get_action_list(), "action_list")

    async def shell(self, command: str, timeout: float = 15.0) -> str:
        req = compat.RunWheelRequest()
        req.wheelName = command
        msg = compat.msg_utils.build_request_msg(CMD_RUN_WHEEL, next(_ids), req)
        try:
            async with compat.websockets.connect(f"ws://{self.ip}:{SHELL_PORT}", open_timeout=4) as ws:
                await ws.send(compat.msg_utils.base64_encode(msg.SerializeToString()))
                data = await asyncio.wait_for(ws.recv(), timeout)
        except asyncio.TimeoutError:
            raise RobotError(f"shell: no reply in {timeout}s") from None
        except OSError as e:
            raise RobotError(f"shell: {e}") from None
        resp = compat.Message()
        resp.ParseFromString(compat.msg_utils.base64_decode(data))
        if resp.header.target == -1:
            raise RobotError(f"shell: command unsupported (cmd={resp.header.command})")
        out = compat.RunWheelResponse()
        out.ParseFromString(resp.bodyData)
        return out.message

    async def status(self) -> dict:
        # the pkg runner executes one command per frame; chained `;` commands drop earlier output
        def clean(v: str) -> str:
            v = v.strip()
            return "" if v == "success." else v

        info = {
            "firmware": clean(await self.shell("getprop ro.build.display.id")),
            "utb_sn": clean(await self.shell("getprop persist.mini.sid")),
            "model": clean(await self.shell("getprop ro.product.model")),
            "android_sn": clean(await self.shell("getprop ro.serialno")),
            "adb_tcp_port": clean(await self.shell("getprop service.adb.tcp.port")),
            "ip": self.ip,
            "port": self.port,
        }
        return info
