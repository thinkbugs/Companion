"""Persistent JSON bridge over the official UBTech mini SDK.

Reads one JSON request per line on stdin, writes one JSON response per line
on stdout. Uses the SDK's own connection/enter-program handling so TTS,
actions, face and speech remain reliable.
"""
import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..')))

from ubt import compat  # noqa: E402


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def ok_of(result_type):
    return getattr(result_type, 'name', '') == 'Success'


def simplify(value):
    if isinstance(value, (bool, int, float, str)) or value is None:
        return value
    out = {}
    for name in ('count', 'isSuccess', 'resultCode', 'text', 'id', 'name', 'gender', 'age', 'version'):
        try:
            v = getattr(value, name)
            if not callable(v):
                out[name] = simplify(v)
        except Exception:
            pass
    faces = getattr(value, 'faceInfos', None)
    if faces is not None:
        try:
            out['faces'] = [simplify(f) for f in faces]
        except Exception:
            pass
    if not out:
        out = {'repr': str(value)[:300]}
    return out


async def run(ip, port, enter):
    dev = compat.WiFiDevice(name='Mini', address=ip, port=int(port))
    connected = await compat.MiniSdk.connect(dev)
    if not connected:
        emit({'type': 'ready', 'ok': False, 'error': 'connect failed'})
        return
    entered = False
    if enter:
        try:
            entered = bool(await compat.MiniSdk.enter_program())
        except Exception as e:
            emit({'type': 'log', 'message': f'enter_program: {e}'})
    emit({'type': 'ready', 'ok': True, 'entered': entered})
    loop = asyncio.get_running_loop()
    while True:
        line = await loop.run_in_executor(None, sys.stdin.readline)
        if not line:
            break
        try:
            req = json.loads(line)
        except Exception:
            continue
        rid = req.get('id')
        name = req.get('op')
        try:
            if name == 'say':
                res = await compat.MiniSdk.play_tts(str(req.get('text', '')))
                emit({'id': rid, 'ok': bool(res), 'result': res})
            elif name == 'play_url':
                res = await compat.MiniSdk.play_online_audio(str(req.get('url', '')))
                emit({'id': rid, 'ok': bool(res), 'result': res})
            elif name == 'action':
                res = await compat.MiniSdk.play_action(str(req.get('name', '')))
                emit({'id': rid, 'ok': bool(res), 'result': res})
            elif name == 'custom_action':
                res = await compat.MiniSdk.play_custom_action(str(req.get('action', '')))
                emit({'id': rid, 'ok': bool(res), 'result': res})
            elif name == 'expression':
                res = await compat.MiniSdk.play_expression(str(req.get('name', '')))
                emit({'id': rid, 'ok': bool(res), 'result': res})
            elif name == 'behavior':
                res = await compat.MiniSdk.play_behavior(str(req.get('name', '')))
                emit({'id': rid, 'ok': bool(res), 'result': res})
            elif name == 'stop':
                r1 = await compat.MiniSdk.stop_action()
                r2 = await compat.MiniSdk.stop_tts()
                emit({'id': rid, 'ok': bool(r1 or r2), 'result': {'action': bool(r1), 'tts': bool(r2)}})
            elif name == 'volume':
                res = await compat.MiniSdk.change_volume(float(req.get('value', 0.6)))
                emit({'id': rid, 'ok': bool(res), 'result': res})
            elif name == 'face_detect':
                res = await compat.MiniSdk.face_detect()
                emit({'id': rid, 'ok': True, 'result': simplify(res)})
            elif name == 'face_recognise':
                res = await compat.MiniSdk.face_recognise()
                emit({'id': rid, 'ok': True, 'result': simplify(res)})
            elif name == 'speech':
                res = await compat.MiniSdk.speech_recognise(int(req.get('ms', 8000)))
                emit({'id': rid, 'ok': True, 'result': simplify(res)})
            elif name == 'ping':
                emit({'id': rid, 'ok': True, 'result': True})
            else:
                emit({'id': rid, 'ok': False, 'error': f'unknown command {name}'})
        except Exception as e:
            emit({'id': rid, 'ok': False, 'error': f'{type(e).__name__}: {e}'})


def main():
    ip = os.environ.get('MINI_IP', '192.168.1.100')
    port = os.environ.get('MINI_PORT', '8800')
    enter = os.environ.get('MINI_ENTER', '1') != '0'
    try:
        asyncio.run(run(ip, port, enter))
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
