import json
import time
import urllib.request

import os
BASE = os.environ.get("UBT_BASE", "http://192.168.1.100:8081")
TOKEN = os.environ.get("UBT_TOKEN", "local-dev-token")
results = []


def call(path, payload=None, method="POST", timeout=40, raw=False):
    url = BASE + path + ("&" if "?" in path else "?") + "t=" + TOKEN
    data = None
    headers = {}
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read()
            if raw:
                return r.status, dict(r.headers), body
            return r.status, json.loads(body.decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read()
        if raw:
            return e.code, dict(e.headers), body
        try:
            return e.code, json.loads(body.decode("utf-8"))
        except Exception:
            return e.code, {"raw": body.decode("utf-8", "replace")}


def check(name, cond, detail=""):
    results.append((name, cond, detail))
    print(("PASS " if cond else "FAIL ") + name + (" | " + detail if detail else ""))


# 1. read-only tool
st, r = call("/api/tool", {"name": "get_state"})
check("tool get_state", st == 200 and r.get("ok") and r.get("data", {}).get("battery") is not None,
      "battery=%s charging=%s" % (r.get("data", {}).get("battery"), r.get("data", {}).get("charging")))

# 2. say + idempotent replay
st, r = call("/api/tool", {"name": "say", "args": {"text": "岗位接待自检，语音正常。"},
                           "sessionId": "s-api", "stepId": "st-1", "idempotencyKey": "api-say-1"})
check("tool say", st == 200 and r.get("ok") and r.get("data", {}).get("spoken") is True,
      "latency=%sms" % r.get("latencyMs"))
st, r2 = call("/api/tool", {"name": "say", "args": {"text": "岗位接待自检，语音正常。"},
                            "sessionId": "s-api", "stepId": "st-1", "idempotencyKey": "api-say-1"})
check("tool say idempotent replay", r2.get("replayed") is True and r2.get("ok") is True)

# 3. missing idempotency key for mutating tool
st, r = call("/api/tool", {"name": "say", "args": {"text": "x"}})
check("say without idem rejected", r.get("ok") is False and r.get("code") == "bad_request")

# 4. move must be denied while charging (preflight, Chinese)
st, r = call("/api/tool", {"name": "move", "args": {"dir": "front", "steps": 1},
                           "sessionId": "s-api", "stepId": "st-2", "idempotencyKey": "api-move-1"})
check("move preflight charging", r.get("ok") is False and r.get("code") == "charging"
      and "充电" in (r.get("error") or ""), r.get("error"))

# 5. gesture preflight (charging)
st, r = call("/api/tool", {"name": "gesture", "args": {"name": "cer_wave"},
                           "sessionId": "s-api", "stepId": "st-3", "idempotencyKey": "api-gesture-1"})
check("gesture preflight charging", r.get("ok") is False and r.get("code") == "charging", r.get("error"))

# 6. expression by id
st, r = call("/api/tool", {"name": "expression", "args": {"id": "codemao10"},
                           "sessionId": "s-api", "stepId": "st-4", "idempotencyKey": "api-expr-1"})
check("tool expression", r.get("ok") is True and r.get("data", {}).get("code") in (0, 1, 2),
      str(r.get("data")))

# 7. who_is_there
st, r = call("/api/tool", {"name": "who_is_there", "args": {"timeoutMs": 3000}})
check("tool who_is_there", r.get("ok") is True and "count" in (r.get("data") or {}),
      "count=%s" % (r.get("data") or {}).get("count"))

# 8. distance
st, r = call("/api/tool", {"name": "distance"})
check("tool distance", r.get("ok") is True and "irMm" in (r.get("data") or {}),
      "ir=%s posture=%s" % ((r.get("data") or {}).get("irMm"), (r.get("data") or {}).get("postureName")))

# 9. vision see honest delegation
st, r = call("/api/tool", {"name": "see", "args": {"labels": ["person"]}})
check("tool see delegates vision", r.get("ok") is False and r.get("code") == "vision_unavailable")

# 10. notify requires backend approval
st, r = call("/api/tool", {"name": "notify", "args": {"channel": "staff", "text": "x"},
                           "sessionId": "s-api", "stepId": "st-5", "idempotencyKey": "api-notify-1"})
check("tool notify approval_required", r.get("ok") is False and r.get("code") == "approval_required")

# 11. turn_to_bearing honest unavailability
st, r = call("/api/tool", {"name": "turn_to_bearing", "args": {"bearingDeg": 90},
                           "sessionId": "s-api", "stepId": "st-6", "idempotencyKey": "api-turn-1"})
check("tool turn_to_bearing honest", r.get("ok") is False and r.get("code") == "bearing_unavailable")

# 12. wait + log + stop allowed even paused
st, r = call("/api/tool", {"name": "wait", "args": {"ms": 200},
                           "sessionId": "s-api", "stepId": "st-7", "idempotencyKey": "api-wait-1"})
check("tool wait", r.get("ok") is True and r.get("data", {}).get("waitedMs") == 200)
st, r = call("/api/tool", {"name": "log", "args": {"event": "api_test"},
                           "sessionId": "s-api", "stepId": "st-8", "idempotencyKey": "api-log-1"})
check("tool log", r.get("ok") is True and (r.get("data") or {}).get("eventId", "").startswith("evt-"))

# 13. pause blocks say, stop still allowed, resume unblocks
st, r = call("/api/job/pause", {"sessionId": "s-api"})
check("job pause", r.get("ok") is True and (r.get("session") or {}).get("status") == "paused")
st, r = call("/api/tool", {"name": "say", "args": {"text": "不应播报"},
                           "sessionId": "s-api", "stepId": "st-9", "idempotencyKey": "api-say-paused"})
check("paused session blocks say", r.get("ok") is False and r.get("code") == "session_paused")
st, r = call("/api/tool", {"name": "get_state", "sessionId": "s-api"})
check("paused session allows get_state", r.get("ok") is True)
st, r = call("/api/job/state?sessionId=s-api", None, method="GET")
check("job state endpoint", r.get("ok") is True and r.get("status") == "paused"
      and isinstance(r.get("recentLog"), list), "status=%s logs=%s" % (r.get("status"), len(r.get("recentLog") or [])))
st, r = call("/api/job/resume", {"sessionId": "s-api"})
check("job resume", r.get("ok") is True and (r.get("session") or {}).get("status") == "running")

# 14. cancel is terminal
st, r = call("/api/job/cancel", {"sessionId": "s-api"})
check("job cancel", r.get("ok") is True and (r.get("session") or {}).get("status") == "cancelled")
st, r = call("/api/job/resume", {"sessionId": "s-api"})
check("cancelled cannot resume", r.get("ok") is False and r.get("code") == "session_cancelled")
st, r = call("/api/tool", {"name": "get_state", "sessionId": "s-api"})
check("cancelled allows get_state", r.get("ok") is True)

# 15. vision frame + headers
st, headers, body = call("/api/vision/frame?sessionId=s-api", None, method="GET", raw=True, timeout=8)
check("vision frame jpeg", st == 200 and headers.get("Content-Type") == "image/jpeg"
      and body[:2] == b"\xff\xd8", "bytes=%s X-Frame-Id=%s X-Width=%s X-Height=%s"
      % (len(body), headers.get("X-Frame-Id"), headers.get("X-Width"), headers.get("X-Height")))
check("vision frame headers", all(headers.get(h) for h in ("X-Frame-Id", "X-Ts", "X-Width", "X-Height")))

# 16. ask timeout path (no human answer): should speak then time out, not hang
st, r = call("/api/ask", {"question": "请说一句测试口令。", "timeoutMs": 4000}, timeout=25)
check("ask timeout", r.get("ok") is True and r.get("data", {}).get("timedOut") is True
      and r.get("data", {}).get("confidence") is None, str(r.get("data")))

print("RESULT passed=%d failed=%d" % (sum(1 for x in results if x[1]), sum(1 for x in results if not x[1])))
