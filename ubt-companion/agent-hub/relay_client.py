#!/usr/bin/env python3
"""PC-side outbound tunnel client: pulls relay requests, calls local hub, responds."""
import base64
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request

BASE = os.path.dirname(os.path.abspath(__file__))
CFG_PATH = os.path.join(BASE, "relay_client.json")
CFG = {}
if os.path.isfile(CFG_PATH):
    with open(CFG_PATH, "r", encoding="utf-8") as f:
        CFG = json.load(f)

RELAY_URL = (os.environ.get("RELAY_URL") or CFG.get("relay_url", "http://127.0.0.1:9100/tunnel")).rstrip("/")
TUNNEL_KEY = os.environ.get("RELAY_TUNNEL_KEY") or CFG.get("tunnel_key", "tunnel-dev-key")
HUB_URL = (os.environ.get("HUB_URL") or CFG.get("hub_url", "http://127.0.0.1:9000")).rstrip("/")
HUB_TOKEN = os.environ.get("HUB_TOKEN") or CFG.get("hub_token", "change-me")
WORKERS = int(CFG.get("workers", 4))


def post_json(url, obj, headers=None, timeout=30):
    data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="POST")
    req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
    return json.loads(raw.decode("utf-8")) if raw else {}


def pull():
    req = urllib.request.Request(RELAY_URL + "/pull", data=b"{}", method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("X-Tunnel-Key", TUNNEL_KEY)
    with urllib.request.urlopen(req, timeout=35) as r:
        raw = r.read()
    return json.loads(raw.decode("utf-8")) if raw else {}


def respond(rid, status, body, ctype):
    payload = {
        "id": rid,
        "status": status,
        "body_b64": base64.b64encode(body).decode("ascii"),
        "content_type": ctype or "application/json; charset=utf-8",
    }
    post_json(RELAY_URL + "/respond", payload, {"X-Tunnel-Key": TUNNEL_KEY}, timeout=10)


def call_hub(req):
    method = req.get("method", "GET")
    path = req.get("path", "/")
    body = base64.b64decode(req.get("body_b64", "")) if req.get("body_b64") else None
    url = HUB_URL + path
    r = urllib.request.Request(url, data=body, method=method)
    r.add_header("Content-Type", req.get("content_type") or "application/json")
    r.add_header("Authorization", "Bearer " + HUB_TOKEN)
    r.add_header("Accept-Encoding", "identity")
    try:
        with urllib.request.urlopen(r, timeout=30) as resp:
            return resp.getcode(), resp.read(), resp.headers.get("Content-Type")
    except urllib.error.HTTPError as e:
        return e.code, e.read(), e.headers.get("Content-Type")


def worker(idx):
    print("[client] worker", idx, "relay", RELAY_URL, "hub", HUB_URL)
    while True:
        try:
            req = pull()
            if not req or not req.get("id"):
                continue
            rid = req["id"]
            try:
                status, body, ctype = call_hub(req)
            except Exception as e:
                status, body, ctype = 502, json.dumps(
                    {"ok": False, "error": "hub unreachable: %s" % e}).encode(), "application/json"
            respond(rid, status, body, ctype)
            print("[client] %s %s -> %s" % (req.get("method"), req.get("path"), status))
        except Exception as e:
            print("[client] tunnel error:", e)
            time.sleep(2)


def main():
    threads = []
    for i in range(max(1, WORKERS)):
        t = threading.Thread(target=worker, args=(i,), daemon=True)
        t.start()
        threads.append(t)
    for t in threads:
        t.join()


if __name__ == "__main__":
    main()
