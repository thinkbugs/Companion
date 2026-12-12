#!/usr/bin/env python3
"""Cloud-side reverse tunnel relay for the 云班长 Agent Gateway.

Robot -> HTTPS /agent-hub/* -> relay -> (long-poll tunnel) -> PC relay_client
     -> local Agent Hub :9000 -> back.

Zero third-party dependencies (stdlib only). Deploy behind HTTPS/Nginx.
"""
import base64
import json
import os
import threading
import time
import uuid
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = os.path.dirname(os.path.abspath(__file__))
CFG_PATH = os.path.join(BASE, "relay.json")
CFG = {}
if os.path.isfile(CFG_PATH):
    with open(CFG_PATH, "r", encoding="utf-8") as f:
        CFG = json.load(f)

PORT = int(os.environ.get("RELAY_PORT") or CFG.get("port", 9100))
TUNNEL_KEY = os.environ.get("RELAY_TUNNEL_KEY") or CFG.get("tunnel_key", "tunnel-dev-key")
CLIENT_TOKEN = os.environ.get("RELAY_CLIENT_TOKEN") or CFG.get("client_token", "relay-dev-token")
MAX_BODY = int(CFG.get("max_body", 5 * 1024 * 1024))
REQUEST_TIMEOUT = float(CFG.get("request_timeout", 30))

COND = threading.Condition()
QUEUE = deque()
INFLIGHT = {}
RESPONSES = {}
GATEWAY_LAST = 0.0


def now():
    return time.time()


def enqueue(req):
    with COND:
        QUEUE.append(req)
        COND.notify_all()


def pull(timeout):
    global GATEWAY_LAST
    with COND:
        GATEWAY_LAST = now()
        if not QUEUE:
            COND.wait(timeout)
        if not QUEUE:
            return None
        req = QUEUE.popleft()
        INFLIGHT[req["id"]] = req
        return req


def respond(rid, resp):
    global GATEWAY_LAST
    with COND:
        GATEWAY_LAST = now()
        RESPONSES[rid] = resp
        INFLIGHT.pop(rid, None)
        COND.notify_all()


def wait_response(rid, timeout):
    end = now() + timeout
    with COND:
        while rid not in RESPONSES:
            rem = end - now()
            if rem <= 0:
                return None
            COND.wait(rem)
        return RESPONSES.pop(rid, None)


def gateway_online():
    return now() - GATEWAY_LAST < 40


class Handler(BaseHTTPRequestHandler):
    server_version = "YunBanZhangRelay/0.1"

    def log_message(self, fmt, *args):
        print("[relay]", fmt % args)

    def _json(self, code, obj):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _raw(self, code, body, ctype="application/octet-stream"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return b""
        if n > MAX_BODY:
            raise ValueError("body too large")
        return self.rfile.read(n)

    def _tunnel_auth(self):
        return self.headers.get("X-Tunnel-Key") == TUNNEL_KEY

    def _client_auth(self):
        h = self.headers.get("Authorization", "")
        return h == "Bearer " + CLIENT_TOKEN or self.headers.get("X-Relay-Token") == CLIENT_TOKEN

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/health":
            self._json(200, {"ok": True, "gateway_online": gateway_online(),
                             "pending": len(QUEUE), "inflight": len(INFLIGHT),
                             "last_gateway": GATEWAY_LAST})
            return
        if path == "/agent-hub" or path.startswith("/agent-hub/"):
            self.handle_proxy("GET")
            return
        self._json(404, {"ok": False, "error": "not found"})

    def do_POST(self):
        path = self.path.split("?")[0]
        if path == "/tunnel/pull":
            if not self._tunnel_auth():
                self._json(401, {"ok": False})
                return
            req = pull(25)
            if req is None:
                self._json(200, {})
            else:
                self._json(200, req)
            return
        if path == "/tunnel/respond":
            if not self._tunnel_auth():
                self._json(401, {"ok": False})
                return
            try:
                body = json.loads(self._body().decode("utf-8"))
            except Exception as e:
                self._json(400, {"ok": False, "error": str(e)})
                return
            rid = body.get("id")
            if not rid:
                self._json(400, {"ok": False, "error": "id required"})
                return
            respond(rid, body)
            self._json(200, {"ok": True})
            return
        if path == "/agent-hub" or path.startswith("/agent-hub/"):
            self.handle_proxy("POST")
            return
        self._json(404, {"ok": False, "error": "not found"})

    def do_PUT(self):
        self.handle_proxy("PUT")

    def do_DELETE(self):
        self.handle_proxy("DELETE")

    def handle_proxy(self, method):
        if not self._client_auth():
            self._json(401, {"ok": False, "error": "unauthorized"})
            return
        if not gateway_online():
            self._json(502, {"ok": False, "error": "gateway offline"})
            return
        path = self.path.split("?")[0]
        query = self.path[len(path):]
        forward = path[len("/agent-hub"):] if path.startswith("/agent-hub") else path
        if not forward:
            forward = "/"
        try:
            raw = self._body()
        except Exception as e:
            self._json(413, {"ok": False, "error": str(e)})
            return
        req = {
            "id": uuid.uuid4().hex,
            "method": method,
            "path": forward + query,
            "content_type": self.headers.get("Content-Type", "application/json"),
            "body_b64": base64.b64encode(raw).decode("ascii"),
            "created": now(),
        }
        enqueue(req)
        resp = wait_response(req["id"], REQUEST_TIMEOUT)
        if resp is None:
            self._json(504, {"ok": False, "error": "gateway timeout"})
            return
        status = int(resp.get("status", 502))
        body = base64.b64decode(resp.get("body_b64", ""))
        ctype = resp.get("content_type") or "application/json; charset=utf-8"
        self._raw(status, body, ctype)


def main():
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print("relay on http://0.0.0.0:%d tunnel_key=%s client_token=%s"
          % (PORT, "set" if TUNNEL_KEY else "empty", "set" if CLIENT_TOKEN else "empty"))
    srv.serve_forever()


if __name__ == "__main__":
    main()
