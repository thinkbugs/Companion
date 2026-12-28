#!/usr/bin/env python3
"""Post-install check for Wave3 (0.9.145): local vision FaceDetector, local TTS status,
privacy gate. Run after main control installs 0.9.145.

Usage: python tools/wave3_local_check.py --out evidence/wave3-local-0.9.145.json
"""
import argparse
import json
import os
import urllib.error
import urllib.request

BASE = os.environ.get("UBT_BASE", "http://192.168.1.100:8081")
TOKEN = os.environ.get("UBT_TOKEN", "local-dev-token")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SID = "wave3-145"


def call(path, payload=None, method="POST", timeout=20, raw=False):
    url = BASE + path + ("&" if "?" in path else "?") + "t=" + TOKEN
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"},
                                 method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read()
            if raw:
                return r.status, body
            return r.status, json.loads(body.decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read()
        if raw:
            return e.code, body
        try:
            return e.code, json.loads(body.decode("utf-8"))
        except Exception:
            return e.code, {"raw": body.decode("utf-8", "replace")}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="evidence/wave3-local-0.9.145.json")
    args = ap.parse_args()
    rep = {"date": "2026-12-16"}
    rep["version"] = call("/api/status", None, "GET", 5)[1].get("versionCode")
    import time as _t
    timings = {}
    t0 = _t.time()
    rep["local_vision_1"] = call("/api/vision/local", None, "GET", 20)[1]
    timings["local_1_ms"] = round((_t.time() - t0) * 1000, 1)
    t0 = _t.time()
    rep["local_vision_2"] = call("/api/vision/local", None, "GET", 20)[1]
    timings["local_2_ms"] = round((_t.time() - t0) * 1000, 1)
    t0 = _t.time()
    rep["local_vision_t50"] = call("/api/vision/local?threshold=50", None, "GET", 20)[1]
    timings["local_t50_ms"] = round((_t.time() - t0) * 1000, 1)
    rep["timings"] = timings
    st_f1, body_f1 = call("/api/vision/frame?w=320&quality=60", None, "GET", 12, raw=True)
    rep["frame_after_local"] = {"status": st_f1, "bytes": len(body_f1),
                                "is_jpeg": body_f1[:2] == b"\xff\xd8"}
    _t.sleep(8.0)
    st_f2, body_f2 = call("/api/vision/frame?w=320&quality=60", None, "GET", 12, raw=True)
    rep["frame_after_idle_8s"] = {"status": st_f2, "bytes": len(body_f2),
                                  "is_jpeg": body_f2[:2] == b"\xff\xd8"}
    rep["safety"] = call("/api/safety", None, "GET", 10)[1]
    rep["tts_local_status"] = call("/api/tts/local/status", None, "GET", 20)[1]
    call("/api/privacy?on=1&sessionId=" + SID, None, "POST", 8)
    st_l, body_l = call("/api/vision/local?sessionId=" + SID, None, "GET", 8)
    st_f, body_f = call("/api/vision/frame?sessionId=" + SID, None, "GET", 8, raw=True)
    call("/api/privacy?on=0&sessionId=" + SID, None, "POST", 8)
    rep["privacy"] = {"local_status": st_l, "local_body": body_l,
                      "frame_status": st_f, "frame_is_privacy": b"privacy_mode" in body_f[:200]}
    rep["events"] = call("/api/privacy/events?sessionId=" + SID, None, "GET", 8)[1]
    out = args.out if os.path.isabs(args.out) else os.path.join(ROOT, args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(rep, f, ensure_ascii=False, indent=2)
    lv = rep["local_vision_1"]
    print("version", rep["version"], "| local:", {k: lv.get(k) for k in
          ["faces", "facesSource", "personPresent", "obstacle", "confidence", "bbox", "sdkFaces"]})
    print("tts_local:", rep["tts_local_status"])
    print("privacy:", rep["privacy"]["local_status"], rep["privacy"]["frame_status"],
          rep["privacy"]["frame_is_privacy"])
    print("saved", out)


if __name__ == "__main__":
    main()
