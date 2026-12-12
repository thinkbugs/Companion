#!/usr/bin/env python3
"""Zero-dependency Agent Gateway for 云班长.

Channels are not implemented here; the robot calls this HTTP API.
Agents are plugins described by hub.json. Tasks run in threads and are
polled by the robot, which keeps the device side simple and robust.
"""
import json
import os
import random
import string
import threading
import time
import urllib.request
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = os.path.dirname(os.path.abspath(__file__))
ARTIFACTS = os.path.join(BASE, "artifacts")
os.makedirs(ARTIFACTS, exist_ok=True)

with open(os.path.join(BASE, "hub.json"), "r", encoding="utf-8") as f:
    CFG = json.load(f)
TOKEN = os.environ.get("HUB_TOKEN") or CFG.get("token", "")
AGENTS = {a["id"]: a for a in CFG.get("agents", [])}
TASKS = {}
LOCK = threading.Lock()


def now_ms():
    return int(time.time() * 1000)


def new_id():
    return "t_" + str(int(time.time())) + "_" + "".join(
        random.choice(string.ascii_lowercase + string.digits) for _ in range(4))


def get_task(tid):
    with LOCK:
        return TASKS.get(tid)


def emit(task, kind, message):
    with LOCK:
        task["events"].append({"ts": now_ms(), "type": kind, "message": message})
        task["updated_at"] = now_ms()
        if kind == "status":
            task["status"] = message


def finish(task, result=None, error=None, cancelled=False):
    with LOCK:
        if cancelled:
            task["status"] = "cancelled"
            task["events"].append({"ts": now_ms(), "type": "status", "message": "任务已取消"})
        elif error:
            task["status"] = "failed"
            task["error"] = str(error)
            task["events"].append({"ts": now_ms(), "type": "error", "message": str(error)})
        else:
            task["status"] = "done"
            task["result"] = result or ""
            task["events"].append({"ts": now_ms(), "type": "done", "message": "任务完成"})
        task["updated_at"] = now_ms()


def is_cancelled(task):
    with LOCK:
        return task.get("cancelled", False)


def artifact_dir(tid):
    d = os.path.join(ARTIFACTS, tid)
    os.makedirs(d, exist_ok=True)
    return d


def add_artifact(task, name, data):
    d = artifact_dir(task["id"])
    path = os.path.join(d, name)
    with open(path, "wb") as f:
        f.write(data)
    with LOCK:
        task["artifacts"].append({"name": name, "url": "/v1/artifacts/%s/%s" % (task["id"], name)})


def run_mock(task, agent):
    delay = float(agent.get("delay", 1))
    steps = [
        "正在分析任务",
        "正在拆解步骤",
        "正在整理结果",
        "正在生成产物",
    ]
    for i, step in enumerate(steps):
        if is_cancelled(task):
            finish(task, cancelled=True)
            return
        emit(task, "progress", step)
        time.sleep(delay)
    text = ("已完成模拟任务。\n用户需求：%s\n\n模拟结果：这是 Mock 智能体生成的联调结果。"
            % task["prompt"])
    add_artifact(task, "mock_report.txt", text.encode("utf-8"))
    finish(task, result=text)


def run_openai(task, agent):
    base = str(agent.get("base_url", "")).rstrip("/")
    if not base:
        finish(task, error="未配置 base_url")
        return
    emit(task, "progress", "正在调用模型 " + str(agent.get("model", "")))
    body = json.dumps({
        "model": agent.get("model", "gpt-4o-mini"),
        "messages": [{"role": "user", "content": task["prompt"]}],
    }).encode("utf-8")
    req = urllib.request.Request(base + "/chat/completions", data=body, method="POST")
    req.add_header("Content-Type", "application/json")
    key = agent.get("api_key") or os.environ.get("OPENAI_API_KEY", "")
    if key:
        req.add_header("Authorization", "Bearer " + key)
    try:
        with urllib.request.urlopen(req, timeout=float(agent.get("timeout", 90))) as r:
            data = json.loads(r.read().decode("utf-8"))
        content = data["choices"][0]["message"]["content"]
        if is_cancelled(task):
            finish(task, cancelled=True)
            return
        finish(task, result=content)
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:500]
        finish(task, error="HTTP %s %s" % (e.code, detail))
    except Exception as e:
        finish(task, error=str(e))


def run_http(task, agent):
    url = agent.get("url", "")
    if not url:
        finish(task, error="未配置 url")
        return
    emit(task, "progress", "正在调用 HTTP 智能体")
    method = agent.get("method", "POST").upper()
    body = agent.get("body_template", '{"prompt":"{prompt}"}').replace("{prompt}", task["prompt"])
    data = body.encode("utf-8") if method in ("POST", "PUT", "PATCH") else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    for k, v in (agent.get("headers") or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=float(agent.get("timeout", 90))) as r:
            raw = r.read().decode("utf-8", "replace")
        try:
            payload = json.loads(raw)
            result = payload.get(agent.get("response_field", "result"), raw)
        except Exception:
            result = raw
        if is_cancelled(task):
            finish(task, cancelled=True)
            return
        finish(task, result=str(result))
    except Exception as e:
        finish(task, error=str(e))


def run_task(task):
    agent = AGENTS.get(task["agent"])
    if not agent:
        finish(task, error="未知智能体")
        return
    emit(task, "status", "running")
    try:
        kind = agent.get("type", "mock")
        if kind == "mock":
            run_mock(task, agent)
        elif kind == "openai":
            run_openai(task, agent)
        elif kind == "http":
            run_http(task, agent)
        else:
            finish(task, error="不支持的智能体类型: " + kind)
    except Exception as e:
        finish(task, error=str(e))


class Handler(BaseHTTPRequestHandler):
    server_version = "YunBanZhangAgentHub/0.1"

    def log_message(self, fmt, *args):
        print("[hub]", fmt % args)

    def _send(self, code, obj, content_type="application/json; charset=utf-8", raw=None):
        data = raw if raw is not None else json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization,Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.end_headers()
        self.wfile.write(data)

    def _auth(self):
        if not TOKEN:
            return True
        h = self.headers.get("Authorization", "")
        return h == "Bearer " + TOKEN or self.headers.get("X-Token") == TOKEN

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return {}
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def do_OPTIONS(self):
        self._send(200, {})

    def do_GET(self):
        if not self._auth():
            self._send(401, {"ok": False, "error": "unauthorized"})
            return
        path = self.path.split("?")[0]
        if path == "/health":
            self._send(200, {"ok": True, "agents": len(AGENTS), "tasks": len(TASKS)})
            return
        if path == "/v1/agents":
            self._send(200, {"ok": True, "agents": [
                {"id": a["id"], "name": a.get("name", a["id"]),
                 "description": a.get("description", ""), "type": a.get("type", "mock")}
                for a in AGENTS.values()]})
            return
        if path == "/v1/tasks":
            with LOCK:
                items = sorted(TASKS.values(), key=lambda t: t["created_at"], reverse=True)
            self._send(200, {"ok": True, "tasks": [summary(t) for t in items[:50]]})
            return
        if path.startswith("/v1/tasks/"):
            tid = path.split("/")[3]
            task = get_task(tid)
            if not task:
                self._send(404, {"ok": False, "error": "not found"})
                return
            self._send(200, {"ok": True, "task": detail(task)})
            return
        if path.startswith("/v1/artifacts/"):
            parts = path.split("/")
            if len(parts) < 5:
                self._send(404, {"ok": False})
                return
            tid, name = parts[3], parts[4]
            fp = os.path.join(ARTIFACTS, tid, name)
            if not os.path.isfile(fp):
                self._send(404, {"ok": False})
                return
            with open(fp, "rb") as f:
                raw = f.read()
            self._send(200, None, "application/octet-stream", raw=raw)
            return
        self._send(404, {"ok": False, "error": "not found"})

    def do_POST(self):
        if not self._auth():
            self._send(401, {"ok": False, "error": "unauthorized"})
            return
        path = self.path.split("?")[0]
        try:
            body = self._body()
        except Exception as e:
            self._send(400, {"ok": False, "error": "bad json: %s" % e})
            return
        if path == "/v1/tasks":
            agent = str(body.get("agent", "")).strip()
            prompt = str(body.get("prompt", "")).strip()
            if agent not in AGENTS or not prompt:
                self._send(400, {"ok": False, "error": "agent/prompt required"})
                return
            task = {
                "id": new_id(), "agent": agent, "prompt": prompt,
                "session_id": body.get("session_id", ""),
                "status": "queued", "events": [], "result": "", "error": "",
                "artifacts": [], "created_at": now_ms(), "updated_at": now_ms(),
            }
            with LOCK:
                TASKS[task["id"]] = task
            threading.Thread(target=run_task, args=(task,), daemon=True).start()
            self._send(200, {"ok": True, "id": task["id"], "status": "queued"})
            return
        if path.startswith("/v1/tasks/") and path.endswith("/cancel"):
            tid = path.split("/")[3]
            task = get_task(tid)
            if not task:
                self._send(404, {"ok": False})
                return
            with LOCK:
                task["cancelled"] = True
                if task["status"] in ("queued", "running"):
                    task["status"] = "cancelled"
                    task["events"].append({"ts": now_ms(), "type": "status", "message": "任务已取消"})
            self._send(200, {"ok": True, "status": "cancelled"})
            return
        if path.startswith("/v1/tasks/") and path.endswith("/reply"):
            self._send(200, {"ok": True})
            return
        self._send(404, {"ok": False})


def summary(t):
    with LOCK:
        last = t["events"][-1]["message"] if t["events"] else ""
        return {"id": t["id"], "agent": t["agent"], "status": t["status"],
                "prompt": t["prompt"][:120], "last": last,
                "updated_at": t["updated_at"]}


def detail(t):
    with LOCK:
        return {"id": t["id"], "agent": t["agent"], "status": t["status"],
                "prompt": t["prompt"], "events": list(t["events"]),
                "result": t["result"], "error": t["error"],
                "artifacts": list(t["artifacts"]),
                "created_at": t["created_at"], "updated_at": t["updated_at"]}


def main():
    port = int(os.environ.get("HUB_PORT") or CFG.get("port", 9000))
    srv = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print("agent hub on http://0.0.0.0:%d agents=%s token=%s"
          % (port, ",".join(AGENTS), "set" if TOKEN else "empty"))
    srv.serve_forever()


if __name__ == "__main__":
    main()
