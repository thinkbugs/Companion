#!/usr/bin/env python3
"""Wave1 stream.mjpg probe: counts real MJPEG frames, decodes dims, measures fps.

Usage: python tools/wave1_stream_test.py --out evidence/wave1-stream-0.9.144.json
"""
import argparse
import json
import os
import time
import urllib.request

BASE = os.environ.get("UBT_BASE", "http://192.168.1.100:8081")
TOKEN = os.environ.get("UBT_TOKEN", "local-dev-token")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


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


def probe(query, seconds, save_first=None):
    url = BASE + "/stream.mjpg" + ("?" + query + "&" if query else "?") + "t=" + TOKEN
    rec = {"query": query, "status": None, "content_type": None, "frames": 0,
           "dims_first": None, "bytes_first": None, "intervals_ms": [], "fps_avg": 0.0,
           "errors": []}
    try:
        req = urllib.request.Request(url)
        resp = urllib.request.urlopen(req, timeout=5)
        rec["status"] = resp.status
        rec["content_type"] = resp.headers.get("Content-Type")
        t0 = time.time()
        buf = b""
        times = []
        first_bytes = None
        while time.time() - t0 < seconds:
            try:
                chunk = resp.read(2048)
            except Exception:
                # socket timeout between frames is fine; keep reading until duration ends
                time.sleep(0.05)
                continue
            if not chunk:
                break
            buf += chunk
            while True:
                idx = buf.find(b"--frame")
                if idx < 0:
                    break
                hend = buf.find(b"\r\n\r\n", idx)
                if hend < 0:
                    break
                head = buf[idx:hend].decode("ascii", "replace")
                mlen = None
                for line in head.split("\r\n"):
                    if line.lower().startswith("content-length:"):
                        try:
                            mlen = int(line.split(":", 1)[1].strip())
                        except Exception:
                            mlen = None
                if mlen is None:
                    buf = buf[hend + 4:]
                    continue
                body_start = hend + 4
                if len(buf) < body_start + mlen + 2:
                    break
                jpg = buf[body_start:body_start + mlen]
                buf = buf[body_start + mlen + 2:]
                if jpg[:2] == b"\xff\xd8":
                    times.append(time.time())
                    rec["frames"] += 1
                    if rec["dims_first"] is None:
                        rec["dims_first"] = jpeg_size(jpg)
                        rec["bytes_first"] = len(jpg)
                        first_bytes = jpg
                    if rec["frames"] >= 400:
                        break
            if rec["frames"] >= 400:
                break
        if len(times) >= 2:
            dts = [round((times[i] - times[i - 1]) * 1000, 1) for i in range(1, len(times))]
            rec["intervals_ms"] = dts[:12]
            span = times[-1] - times[0]
            rec["fps_avg"] = round((len(times) - 1) / span, 2) if span > 0 else 0.0
        if save_first and first_bytes:
            p = save_first if os.path.isabs(save_first) else os.path.join(ROOT, save_first)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "wb") as f:
                f.write(first_bytes)
            rec["saved_first_frame"] = save_first
        resp.close()
    except Exception as e:
        rec["errors"].append(str(e))
    return rec


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="evidence/wave1-stream-0.9.144.json")
    args = ap.parse_args()
    report = {"date": "2026-12-16",
              "param_stream": probe("w=320&quality=60&fps=5", 4.0,
                                    "evidence/frame-320x240-q60.jpg"),
              "default_stream": probe("", 2.5, "evidence/frame-default-640x480.jpg")}
    p = report["param_stream"]
    d = report["default_stream"]
    report["pass"] = bool(
        p.get("status") == 200 and p.get("dims_first") == (320, 240) and p.get("frames", 0) >= 8
        and 3.0 <= (p.get("fps_avg") or 0) <= 7.0
        and d.get("status") == 200 and d.get("dims_first") == (640, 480) and d.get("frames", 0) >= 8)
    out = args.out if os.path.isabs(args.out) else os.path.join(ROOT, args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print("param_stream:", {k: p.get(k) for k in ["status", "content_type", "frames", "dims_first",
                                                 "bytes_first", "fps_avg", "errors"]})
    print("default_stream:", {k: d.get(k) for k in ["status", "frames", "dims_first",
                                                   "bytes_first", "fps_avg", "errors"]})
    print("PASS", report["pass"], "saved", out)


if __name__ == "__main__":
    main()
