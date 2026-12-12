"""YunBanZhang robot agent: cloud heartbeat/commands + on-robot voice loop.

Voice chain: speech_recognise -> wake word -> device chat -> TTS.
Run: python cloud_agent.py [--inject "云班长，优待证怎么申领"]
"""
import asyncio
import json
import os
import pathlib
import re
import sys
import time
import urllib.error
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE / "juntaiquan"))

try:
    from ubt import compat  # dev machine toolkit
except Exception:
    import robot_compat as compat  # on-robot shim over the vendored SDK

CFG = json.loads((HERE / "cloud_agent.json").read_text(encoding="utf-8"))
BASE = CFG.get("base", "https://www.rongyaohui.com.cn/api/robot/v1")
SN = CFG["sn"]
KEY = CFG["device_key"]
IP = CFG.get("robot_ip", "192.168.1.100")
HB = int(CFG.get("heartbeat_sec", 60))
ASR_WINDOW_MS = int(CFG.get("asr_window_ms", 9000))
WAKE_WORDS = tuple(CFG.get("wake_words", ["云班长", "班长"]))
SESSION_IDLE = int(os.environ.get("SESSION_IDLE_SEC", CFG.get("session_idle_sec", 300)))
INJECT = ""
INJECT_TEXT = ""
args = sys.argv[1:]
for i, a in enumerate(args):
    if a == "--inject" and i + 1 < len(args):
        INJECT = args[i + 1]
    if a == "--inject-text" and i + 1 < len(args):
        INJECT_TEXT = args[i + 1]

speak_lock = asyncio.Lock()
speaking = asyncio.Event()
current_speak = None
last_answer = ""
last_answer_at = 0.0
session_token = None
last_turn_at = 0.0
device_config = {}
stats = {"turns": 0, "errors": 0}


def load_config():
    global device_config
    try:
        d = call("GET", f"/devices/{SN}/config")
        device_config = d.get("data") or {}
        log("config: v%s" % device_config.get("version"))
        voice = (device_config.get("config") or {}).get("voice") or {}
        volume = voice.get("volume")
        if isinstance(volume, (int, float)):
            asyncio.get_event_loop().create_task(compat.MiniSdk.change_volume(max(0.0, min(1.0, float(volume) / 100.0))))
            log("volume: %.2f" % (float(volume) / 100.0))
        return device_config
    except Exception as e:
        log("config error:", e)
        return device_config


def welcome_text():
    message = ((device_config.get("config") or {}).get("welcome_message") or "").strip()
    return message or "我在，请讲。"


def speech_text(text):
    t = re.sub(r"[【\[]\s*资料\s*\d+\s*[】\]]", "", text or "")
    t = re.sub(r"（\s*资料\s*\d+\s*）", "", t)
    t = re.sub(r"\[(\d+)\]", "", t)
    t = re.sub(r"资料\s*\d+(?:\s*[、和及]\s*资料\s*\d+)*", "资料", t)
    t = t.replace("**", "").replace("##", "").replace("`", "")
    t = re.sub(r"[ \t]+", " ", t)
    t = re.sub(r"\n{2,}", "\n", t)
    return t.strip()


def log(*parts):
    print(time.strftime("%H:%M:%S"), *parts, flush=True)


def call(method, path, payload=None):
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers={
        "Content-Type": "application/json", "Authorization": "Bearer " + KEY})
    try:
        with urllib.request.urlopen(req, timeout=40) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"HTTP {e.code} {path}: {e.read().decode('utf-8', 'replace')[:300]}") from None


async def stop_speaking():
    target = current_speak
    if not target or target.done():
        return False
    try:
        await compat.MiniSdk.stop_tts()
        log("tts: stop_tts sent")
    except Exception as e:
        log("stop_tts failed:", type(e).__name__)
    target.cancel()
    try:
        await target
    except (asyncio.CancelledError, Exception):
        pass
    return True


async def speak(text, interrupt=False):
    global last_answer, last_answer_at, current_speak
    spoken = speech_text(text)
    if not spoken:
        return
    if interrupt:
        await stop_speaking()
    async with speak_lock:
        speaking.set()
        current_speak = asyncio.current_task()
        try:
            log("tts: %d chars (raw %d)" % (len(spoken), len(text or "")))
            await asyncio.wait_for(compat.MiniSdk.play_tts(spoken), 180)
        finally:
            current_speak = None
            last_answer, last_answer_at = spoken, time.time()
            await asyncio.sleep(0.4)
            speaking.clear()
    log("tts: done")


def lcs(a, b):
    if not a or not b:
        return 0
    prev = [0] * (len(b) + 1)
    best = 0
    for ca in a:
        cur = [0]
        for j, cb in enumerate(b, 1):
            v = prev[j - 1] + 1 if ca == cb else 0
            cur.append(v)
            if v > best:
                best = v
        prev = cur
    return best


def is_echo(text):
    if not last_answer or time.time() - last_answer_at > 20:
        return False
    if len(text) < 3:
        return False
    return lcs(text, last_answer) >= max(3, int(len(text) * 0.6))


def extract_query(text):
    for w in WAKE_WORDS:
        idx = text.find(w)
        if idx >= 0:
            return text[idx + len(w):].strip(" ，,。.！!？?、：:")
    return ""


def new_session():
    global session_token
    d = call("POST", f"/devices/{SN}/sessions/activate", {"auth_mode": "anonymous"})
    session_token = (d.get("data") or {}).get("session_token")
    globals()["last_turn_at"] = time.time()
    log("session: ok")
    return session_token


async def session_janitor():
    global session_token
    while True:
        await asyncio.sleep(10)
        try:
            if session_token and last_turn_at and time.time() - last_turn_at > SESSION_IDLE:
                call("POST", f"/devices/{SN}/sessions/end", {"session_token": session_token, "reason": "idle"})
                log("session: ended idle %ss" % SESSION_IDLE)
                session_token = None
                globals()["last_turn_at"] = 0.0
        except Exception as e:
            log("session end error:", e)
            globals()["last_turn_at"] = time.time()


def chat(query):
    global session_token
    if not session_token:
        new_session()
    body = {"session_token": session_token, "query": query, "stream": False}
    try:
        d = call("POST", f"/devices/{SN}/chat", body)
    except RuntimeError:
        new_session()
        d = call("POST", f"/devices/{SN}/chat", body)
    data = d.get("data") or {}
    return data.get("content") or "抱歉，这次没有生成回答，请稍后再试。", data.get("sources") or []


def report_event(query, sources):
    try:
        call("POST", f"/devices/{SN}/events", {
            "event_type": "voice_turn",
            "payload": {"query": query[:200], "sources": [s.get("title") for s in sources][:5]},
        })
    except Exception:
        pass


def maybe_handoff(content):
    if "转人工" not in content and "转接人工" not in content:
        return
    try:
        call("POST", f"/devices/{SN}/handoffs", {
            "session_token": session_token,
            "reason": "voice_escalation",
            "description": content[:300],
        })
        log("handoff: created")
    except Exception as e:
        log("handoff error:", e)


async def answer(query):
    started = time.time()
    try:
        content, sources = await asyncio.to_thread(chat, query)
    except Exception as e:
        stats["errors"] += 1
        log("chat error:", e)
        await speak("云服务暂时不可用，请稍后再试，或联系服务站工作人员。")
        return
    log("chat: %.1fs, %s sources" % (time.time() - started, len(sources)))
    await asyncio.to_thread(report_event, query, sources)
    await asyncio.to_thread(maybe_handoff, content)
    stats["turns"] += 1
    globals()["last_turn_at"] = time.time()
    await speak(content)


async def voice_loop():
    log("voice: listening, wake words", WAKE_WORDS)
    expecting = False
    injected = False
    consecutive_errors = 0
    while True:
        try:
            if INJECT and not injected:
                injected = True
                log("inject:", INJECT)
                pending = asyncio.create_task(compat.MiniSdk.speech_recognise(ASR_WINDOW_MS))
                await asyncio.sleep(0.7)
                await speak(INJECT)
                resp = await asyncio.wait_for(pending, ASR_WINDOW_MS / 1000 + 20)
                globals()["last_answer"] = ""
                text = (getattr(resp, "text", "") or "").strip()
            else:
                if speaking.is_set():
                    await asyncio.sleep(0.3)
                    continue
                resp = await asyncio.wait_for(compat.MiniSdk.speech_recognise(ASR_WINDOW_MS), ASR_WINDOW_MS / 1000 + 15)
                text = (getattr(resp, "text", "") or "").strip()
            consecutive_errors = 0
            if not text:
                continue
            log("asr:", repr(text))
            if is_echo(text):
                log("asr: ignored echo")
                continue
            query = extract_query(text)
            if not query and not expecting:
                continue
            query = query or text
            expecting = False
            if len(query) < 2:
                expecting = True
                await speak(welcome_text())
                continue
            log("query:", query)
            await answer(query)
        except asyncio.TimeoutError:
            continue
        except Exception as e:
            stats["errors"] += 1
            consecutive_errors += 1
            log("voice error:", type(e).__name__, e, "(%d)" % consecutive_errors)
            if consecutive_errors >= 10:
                log("voice: channel lost after 10 errors, exit for supervisor restart")
                os._exit(3)
            await asyncio.sleep(1.5)


async def run_command(cmd):
    ctype = cmd.get("type")
    payload = cmd.get("payload") or {}
    if ctype == "speak":
        await speak(str(payload.get("text", ""))[:500], interrupt=payload.get("interrupt") is True)
        return "spoken"
    if ctype == "action":
        name = str(payload.get("name") or payload.get("action") or "")
        if name == "ask":
            query = str(payload.get("query") or "")[:2000]
            if not query:
                raise RuntimeError("ask 缺少 query")
            await asyncio.to_thread(report_event, query, [])
            content, sources = await asyncio.to_thread(chat, query)
            log("chat(cmd): %s sources" % len(sources))
            await asyncio.to_thread(maybe_handoff, content)
            await speak(content)
            return f"asked, {len(sources)} sources"
        if not name:
            raise RuntimeError("action 缺少 name")
        if name.startswith("jq_") or name.endswith("_1"):
            await asyncio.wait_for(compat.MiniSdk.play_custom_action(name), 90)
        else:
            await asyncio.wait_for(compat.MiniSdk.play_action(name), 90)
        return f"played {name}"
    if ctype == "sync_config":
        cfg = load_config()
        return f"config v{cfg.get('version')}"
    raise RuntimeError(f"unsupported command type: {ctype}")


def ack(command_id, lease_token, ok, result=None, err=None):
    body = {"status": "succeeded" if ok else "failed"}
    if lease_token:
        body["lease_token"] = lease_token
    if result:
        body["result"] = {"detail": result}
    if err:
        body["error_message"] = str(err)[:1000]
    return call("POST", f"/devices/{SN}/commands/{command_id}/ack", body)


def heartbeat_once():
    try:
        d = call("POST", f"/devices/{SN}/heartbeat", {
            "firmware_version": "2.2.5.917",
            "network_type": "wifi",
            "error_codes": [],
        })
        data = d.get("data") or {}
        log("hb ok, cfg v%s, pending %s, turns %s" % (
            data.get("latest_config_version"), data.get("pending_commands"), stats["turns"]))
    except Exception as e:
        log("hb error:", e)


async def heartbeat_loop():
    while True:
        await asyncio.to_thread(heartbeat_once)
        await asyncio.sleep(HB)


async def execute_command(cmd, lease):
    try:
        detail = await asyncio.wait_for(run_command(cmd), 240)
        ack(cmd["id"], lease, True, detail)
        log("ack ok:", detail)
    except asyncio.CancelledError:
        try:
            ack(cmd["id"], lease, False, None, "interrupted by newer command")
            log("ack interrupted:", cmd.get("type"))
        except Exception:
            pass
        raise
    except Exception as e:
        try:
            ack(cmd["id"], lease, False, None, e)
        except Exception as e2:
            log("ack error:", e2)
        log("exec failed:", e)


async def command_loop():
    while True:
        try:
            d = call("POST", f"/devices/{SN}/commands/claim", {"limit": 1})
            data = d.get("data") or {}
            lease = data.get("lease_token")
            for cmd in data.get("commands") or []:
                log("claim", cmd.get("type"), cmd.get("id"), json.dumps(cmd.get("payload"), ensure_ascii=False))
                asyncio.create_task(execute_command(cmd, lease))
        except Exception as e:
            log("claim error:", e)
        await asyncio.sleep(3)


async def main():
    log("agent start", SN, "robot", IP)
    dev = compat.WiFiDevice(name="Mini", address=IP, port=8800)
    for attempt in range(1, 6):
        if await compat.MiniSdk.connect(dev):
            log("robot channel: connected")
            break
        log("robot channel: retry", attempt)
        await asyncio.sleep(3)
    else:
        log("robot channel: unavailable, exit")
        os._exit(2)
    load_config()
    if INJECT_TEXT:
        await asyncio.sleep(0.8)
        log("inject-text:", INJECT_TEXT)
        await answer(INJECT_TEXT)
    await asyncio.gather(heartbeat_loop(), command_loop(), voice_loop(), session_janitor())


if __name__ == "__main__":
    try:
        asyncio.run(main())
    finally:
        os._exit(0)
