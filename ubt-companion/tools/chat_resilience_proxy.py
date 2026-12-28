#!/usr/bin/env python3
"""Local forward proxy for chat-resilience tests (temporary cloud base override)."""
import http.client
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

UPSTREAM = "yunbanzhang.tingxin.love"
STATE = {"mode": "pass", "chatCount": 0, "events": [], "t0": time.time()}
LOCK = threading.Lock()


def log_event(path, mode, status, extra=""):
    with LOCK:
        STATE["events"].append({
            "t": round(time.time() - STATE["t0"], 2),
            "path": path,
            "method": "POST",
            "mode": mode,
            "status": status,
            "extra": extra,
        })


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        p = urlparse(self.path)
        if p.path == "/__ctl":
            q = parse_qs(p.query)
            with LOCK:
                if "mode" in q:
                    STATE["mode"] = q["mode"][0]
                if "reset" in q:
                    STATE["chatCount"] = 0
                    STATE["events"] = []
                    STATE["t0"] = time.time()
                out = {"mode": STATE["mode"], "chatCount": STATE["chatCount"], "events": list(STATE["events"])}
            self._json(200, out)
            return
        if p.path == "/__state":
            with LOCK:
                out = {"mode": STATE["mode"], "chatCount": STATE["chatCount"], "events": list(STATE["events"])}
            self._json(200, out)
            return
        self._forward("GET")

    def do_POST(self):
        p = urlparse(self.path)
        if p.path == "/__ctl":
            self.do_GET()
            return
        length = int(self.headers.get("Content-Length", "0") or "0")
        body = self.rfile.read(length) if length > 0 else b""
        if p.path.endswith("/chat"):
            with LOCK:
                STATE["chatCount"] += 1
                n = STATE["chatCount"]
                mode = STATE["mode"]
            if mode == "hang_all" or (mode == "hang_one" and n == 1):
                log_event(p.path, mode, "hang", "req#%d" % n)
                # Hold the request open without sending any response until the
                # client times out and disconnects (or the test ends).
                end = time.time() + 35
                while time.time() < end:
                    time.sleep(0.5)
                try:
                    self.close_connection = True
                except Exception:
                    pass
                log_event(p.path, mode, "hang_closed", "req#%d" % n)
                return
            self._forward("POST", body)
            return
        self._forward("POST", body)

    def _forward(self, method, body=None):
        parsed = urlparse(self.path)
        path = parsed.path + (("?" + parsed.query) if parsed.query else "")
        if body is None and method == "POST":
            length = int(self.headers.get("Content-Length", "0") or "0")
            body = self.rfile.read(length) if length > 0 else b""
        headers = {}
        for k, v in self.headers.items():
            lk = k.lower()
            if lk in ("host", "connection", "proxy-connection", "transfer-encoding", "content-length"):
                continue
            headers[k] = v
        headers["Host"] = UPSTREAM
        headers["Connection"] = "close"
        if body is not None:
            headers["Content-Length"] = str(len(body))
        conn = None
        try:
            conn = http.client.HTTPSConnection(UPSTREAM, timeout=90)
            conn.request(method, path, body=body, headers=headers)
            resp = conn.getresponse()
            self.send_response(resp.status)
            ctype = resp.getheader("Content-Type", "")
            for k, v in resp.getheaders():
                lk = k.lower()
                if lk in ("transfer-encoding", "connection", "content-length", "keep-alive"):
                    continue
                self.send_header(k, v)
            self.send_header("Connection", "close")
            self.end_headers()
            while True:
                try:
                    chunk = resp.read1(4096)
                except AttributeError:
                    chunk = resp.read(1024)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
            if parsed.path.endswith("/chat"):
                log_event(parsed.path, "pass", resp.status, "resp")
        except Exception as e:
            log_event(parsed.path, "pass", "error", str(e)[:80])
            try:
                self._json(502, {"error": str(e)[:120]})
            except Exception:
                pass
        finally:
            try:
                if conn is not None:
                    conn.close()
            except Exception:
                pass
            self.close_connection = True


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8902
    srv = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print("proxy listening on", port, flush=True)
    srv.serve_forever()
