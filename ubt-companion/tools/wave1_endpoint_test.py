#!/usr/bin/env python3
"""Wave1 endpoint self-test on 0.9.143: A1 frame params, A3 local vision,
A7 safety fields, A9 privacy linkage + privacy event audit.

Usage: python tools/wave1_endpoint_test.py --out evidence/wave1-endpoints-0.9.143.json
"""
import argparse
import json
import os
import time
import urllib.error
import urllib.request

BASE = os.environ.get("UBT_BASE", "http://192.168.1.100:8081")
TOKEN = os.environ.get("UBT_TOKEN", "local-dev-token")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SID = "wave1-143"


def call(path, payload=None, method="POST", timeout=15, raw=False):
    url = BASE + path + ("&" if "?" in path else "?") + "t=" + TOKEN
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"},
                                 method=method)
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


def jpeg_size(data):
    i = 2
    n = len(data)
    while i + 1 < n:
        if data[i] != 0xFF:
            i += 1
            continue
        while i < n and data[i] == 0xFF:
            i += 1
        if i >= n:
            break
        marker = data[i]
        i += 1
        if marker in (0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
            continue
        if i + 2 > n:
            break
        seglen = (data[i] << 8) | data[i + 1]
        if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7):
            if i + 7 >= n:
                break
            h = (data[i + 3] << 8) | data[i + 4]
            w = (data[i + 5] << 8) | data[i + 6]
            return w, h
        i += seglen
    return None


def frame(path):
    st, h, b = call(path, None, "GET", 12, raw=True)
    dims = jpeg_size(b) if st == 200 and b[:2] == b"\xff\xd8" else None
    return {
        "status": st,
        "content_type": h.get("Content-Type"),
        "x_frame_id": h.get("X-Frame-Id"),
        "x_ts": h.get("X-Ts"),
        "x_width": h.get("X-Width"),
        "x_height": h.get("X-Height"),
        "bytes": len(b),
        "jpeg_dims": dims,
        "preview": b[:100].decode("utf-8", "replace") if st != 200 else "",
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="evidence/wave1-endpoints-0.9.143.json")
    args = ap.parse_args()
    _, st_json = call("/api/status", None, "GET", 5)
    _, base_health = call("/api/health", None, "GET", 5)
    report = {"date": "2026-12-15", "robot_version": st_json.get("versionCode"),
              "baseline": base_health}
    # ---------- A1 frame params ----------
    r_default = frame("/api/vision/frame")
    r_320 = frame("/api/vision/frame?w=320&quality=60")
    r_mw = frame("/api/vision/frame?maxWidth=480&quality=40")
    r_960 = frame("/api/vision/frame?w=960")
    lease = [frame("/api/vision/frame?w=320&quality=60") for _ in range(3)]
    time.sleep(8)
    lease_after_idle = frame("/api/vision/frame?w=320&quality=60")
    report["A1"] = {
        "default": r_default, "w320_q60": r_320, "maxWidth480_q40": r_mw, "w960": r_960,
        "lease_rapid3": [{"status": x["status"], "dims": x["jpeg_dims"], "bytes": x["bytes"]} for x in lease],
        "lease_after_idle_8s": {"status": lease_after_idle["status"], "dims": lease_after_idle["jpeg_dims"]},
    }
    a1_ok = (r_default["status"] == 200 and r_default["jpeg_dims"] == (640, 480)
             and r_default["x_width"] == "640" and r_default["x_height"] == "480")
    a1_ok &= (r_320["status"] == 200 and r_320["jpeg_dims"] == (320, 240)
              and r_320["x_width"] == "320" and r_320["x_height"] == "240"
              and "320x240-q60" in (r_320["x_frame_id"] or "") and r_320["bytes"] < r_default["bytes"])
    a1_ok &= (r_mw["status"] == 200 and r_mw["jpeg_dims"] == (480, 360)
              and r_mw["x_width"] == "480" and r_mw["x_height"] == "360")
    a1_ok &= (r_960["status"] == 200 and r_960["jpeg_dims"] == (960, 720)
              and r_960["x_width"] == "960" and r_960["x_height"] == "720")
    a1_ok &= all(x["status"] == 200 and x["jpeg_dims"] == (320, 240) for x in lease)
    a1_ok &= (lease_after_idle["status"] == 200 and lease_after_idle["jpeg_dims"] == (320, 240))
    report["A1"]["pass"] = bool(a1_ok)
    print("A1 default", r_default["jpeg_dims"], r_default["bytes"], "| w320q60", r_320["jpeg_dims"],
          r_320["bytes"], r_320["x_frame_id"], "| mw480", r_mw["jpeg_dims"], "| w960", r_960["jpeg_dims"],
          "| lease3", [x["status"] for x in lease], "| idle8", lease_after_idle["status"], "| PASS", a1_ok)

    # ---------- A3 local vision ----------
    st, loc = call("/api/vision/local?sessionId=" + SID, None, "GET", 15)
    st2, loc50 = call("/api/vision/local?threshold=50", None, "GET", 15)
    low_keys = {"ok", "source", "fallback", "ts", "irMm", "faces", "personPresent", "obstacle",
                "confidence", "bbox", "note"}
    a3_shape = st == 200 and loc.get("ok") is True and loc.get("source") == "local_ir_face" \
        and loc.get("fallback") is True and low_keys.issubset(set(loc.keys())) \
        and loc.get("confidence") is None and loc.get("bbox") is None
    a3_truth = True
    if isinstance(loc.get("faces"), int) and loc["faces"] >= 0:
        a3_truth &= (loc.get("personPresent") == (loc["faces"] > 0))
    if isinstance(loc.get("irMm"), int) and loc["irMm"] >= 0:
        a3_truth &= (loc.get("obstacle") == (0 < loc["irMm"] < loc.get("obstacleThresholdMm", 500)))
    report["A3"] = {"default": loc, "threshold50": loc50, "shape_pass": bool(a3_shape),
                    "truth_pass": bool(a3_truth)}
    print("A3 local:", json.dumps(loc, ensure_ascii=False)[:320])
    print("A3 threshold50 obstacle:", loc50.get("obstacle"), "irMm", loc50.get("irMm"),
          "| PASS", a3_shape and a3_truth)

    # ---------- A7 safety ----------
    st, safety = call("/api/safety", None, "GET", 10)
    st_set, safety550 = call("/api/safety?obstacleMm=550", None, "GET", 10)
    st_back, safety_back = call("/api/safety?obstacleMm=500", None, "GET", 10)
    a7_keys = {"fallDetected", "lastFallAt", "irMm", "obstacle", "obstacleThresholdMm"}
    a7_shape = st == 200 and a7_keys.issubset(set(safety.keys()))
    report["A7"] = {"safety": safety, "safety_550": safety550, "safety_back": safety_back,
                    "shape_pass": bool(a7_shape)}
    print("A7 safety keys:", {k: safety.get(k) for k in a7_keys}, "| set550 ->",
          safety550.get("obstacleThresholdMm"), "restore ->", safety_back.get("obstacleThresholdMm"),
          "| PASS", a7_shape)

    # ---------- A9 privacy linkage ----------
    st_ev0, ev0 = call("/api/privacy/events?sessionId=" + SID, None, "GET", 10)
    st_on, on = call("/api/privacy?on=1&sessionId=" + SID, None, "POST", 10)
    st_f, h_f, f_p = call("/api/vision/frame?sessionId=" + SID, None, "GET", 8, raw=True)
    st_l, l_p = call("/api/vision/local?sessionId=" + SID, None, "GET", 8)
    st_a, a_p = call("/api/ask", {"question": "test", "timeoutMs": 2000, "sessionId": SID},
                     "POST", 8)
    st_ev1, ev1 = call("/api/privacy/events?sessionId=" + SID + "&limit=50", None, "GET", 10)
    st_off, off = call("/api/privacy?on=0&sessionId=" + SID, None, "POST", 10)
    st_lo, local_after = call("/api/vision/local?sessionId=" + SID, None, "GET", 12)
    r_after = frame("/api/vision/frame?w=320&quality=60")
    st_ev2, ev2 = call("/api/privacy/events?sessionId=" + SID + "&limit=100", None, "GET", 10)
    events = ev2.get("events") if isinstance(ev2.get("events"), list) else []
    types = [e.get("type") for e in events]
    paths = [e.get("path") for e in events if e.get("type") == "privacy_denied"]
    a9_ok = (st_on == 200 and on.get("on") is True)
    a9_ok &= (st_f == 403 and b'"privacy_mode"' in f_p)
    a9_ok &= (st_l == 403 and l_p.get("code") == "privacy_mode")
    a9_ok &= (st_a == 403 and a_p.get("code") == "privacy_mode")
    a9_ok &= ("privacy_on" in types and "privacy_denied" in types and "privacy_off" in types)
    a9_ok &= (paths.count("/api/vision/frame") >= 1 and paths.count("/api/vision/local") >= 1
              and paths.count("/api/ask") >= 1)
    a9_ok &= all(e.get("sessionId") == SID for e in events)
    a9_ok &= (st_off == 200 and off.get("on") is False and st_lo == 200
              and local_after.get("ok") is True and local_after.get("source") == "local_ir_face")
    report["A9"] = {
        "events_before": ev0, "privacy_on": on,
        "frame_403": {"status": st_f, "body": f_p[:160].decode("utf-8", "replace")},
        "local_403": {"status": st_l, "body": l_p},
        "ask_403": {"status": st_a, "body": a_p},
        "events_after": events, "privacy_off": off,
        "local_after_off": {"status": st_lo, "body": local_after},
        "frame_after_off": {"status": r_after["status"], "dims": r_after["jpeg_dims"],
                            "preview": r_after.get("preview", "")[:120]},
        "pass": bool(a9_ok),
    }
    print("A9 privacy on/off:", st_on, st_f, st_l, st_a, "events types:", types,
          "denied paths:", paths, "after_off local:", st_lo, local_after.get("source"),
          "frame:", r_after["status"], "| PASS", a9_ok)

    report["summary"] = {"A1": bool(a1_ok), "A3": bool(a3_shape and a3_truth),
                         "A7": bool(a7_shape), "A9": bool(a9_ok)}
    _, final_health = call("/api/health", None, "GET", 5)
    report["final"] = final_health
    out = args.out if os.path.isabs(args.out) else os.path.join(ROOT, args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print("SUMMARY", report["summary"])
    print("SAVED", out)


if __name__ == "__main__":
    main()
