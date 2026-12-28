#!/usr/bin/env python3
"""E-07 extended soak with scheduled phone audio triggers (0.9.139 robot).

Samples wakeCount/speaking/caption every 10s (2s during trigger windows), plays
phone WAVs via tools/phone_audio.py --execute at fixed offsets, and records
unsolicited speech after the expected reply window. If self-talk continues
beyond --loop-threshold seconds after a trigger it records the event and calls
POST /api/stop (never hides it). Evidence is written as JSON.

Usage:
  python tools/e07_soak.py --duration 540 --triggers 240:wake2,390:hello,480:wake2 \
      --out evidence/e07-soak-2026-12-15.json
"""
import argparse
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

BASE = os.environ.get("UBT_BASE", "http://192.168.1.100:8081")
TOKEN = os.environ.get("UBT_TOKEN", "local-dev-token")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def call(path, payload=None, method="POST", timeout=8):
    url = BASE + path + ("&" if "?" in path else "?") + "t=" + TOKEN
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"},
                                 method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except Exception as e:
        return {"ok": False, "error": str(e)}


def snap():
    h = call("/api/health", None, "GET", 5)
    s = call("/api/status", None, "GET", 5)
    return {
        "wakeCount": h.get("wakeCount"),
        "lastWakeAge": h.get("lastWakeAge"),
        "speaking": h.get("speaking"),
        "muted": h.get("muted"),
        "privacy": h.get("privacy"),
        "charging": h.get("charging"),
        "battery": h.get("battery"),
        "caption": (s.get("caption") or "")[:120],
    }


def play(key):
    env = dict(os.environ)
    env["MSYS_NO_PATHCONV"] = "1"
    r = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "phone_audio.py"),
                        "--play", key, "--execute"],
                       capture_output=True, text=True, env=env, cwd=ROOT, timeout=30)
    return {"rc": r.returncode, "out": (r.stdout or "").strip()[-200:], "err": (r.stderr or "").strip()[-200:]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--duration", type=int, default=540)
    ap.add_argument("--triggers", default="240:wake2,390:hello,480:wake2")
    ap.add_argument("--out", default="evidence/e07-soak-2026-12-15.json")
    ap.add_argument("--loop-threshold", type=int, default=30,
                    help="seconds after trigger before continued new captions count as loop")
    args = ap.parse_args()
    triggers = []
    for part in args.triggers.split(","):
        if ":" in part:
            off, key = part.split(":", 1)
            triggers.append((int(off), key.strip()))
    triggers.sort()

    t0 = time.time()
    baseline = snap()
    samples = []
    trigger_log = []
    events = []
    next_sample = 0.0
    pending_trigger = None
    loop_clock_since = 0.0
    last_caption = baseline.get("caption")
    stop_sent = 0
    trig_idx = 0

    while True:
        elapsed = time.time() - t0
        if elapsed >= args.duration:
            break
        # scheduled trigger
        if trig_idx < len(triggers) and elapsed >= triggers[trig_idx][0]:
            off, key = triggers[trig_idx]
            trig_idx += 1
            pre = snap()
            p = play(key)
            trig = {"offset": off, "key": key, "at": round(elapsed, 1),
                    "pre_wakeCount": pre.get("wakeCount"), "play": p,
                    "post": []}
            trigger_log.append(trig)
            pending_trigger = trig
            loop_clock_since = 0.0
            next_sample = time.time()  # sample immediately
        # pick interval
        interval = 2.0 if pending_trigger is not None else 10.0
        now = time.time()
        if now >= next_sample:
            s = snap()
            samples.append({"t": round(now - t0, 1), **s})
            # trigger window observation (24s)
            if pending_trigger is not None:
                pending_trigger["post"].append({"t": round(now - t0, 1), **s})
                trig_start = t0 + pending_trigger["at"]
                if now - trig_start >= 24:
                    pending_trigger = None
            # unsolicited / loop detection
            changed = s.get("caption") != last_caption
            if pending_trigger is None and trig_idx <= len(triggers) and changed:
                since_trigger = None
                if trigger_log:
                    since_trigger = (now - t0) - trigger_log[-1]["at"]
                if since_trigger is not None and since_trigger < 12:
                    pass  # immediate reply after trigger
                else:
                    if loop_clock_since == 0.0:
                        loop_clock_since = now
                    events.append({"t": round(now - t0, 1), "type": "caption_without_trigger",
                                   "caption": s.get("caption")})
                    if now - loop_clock_since >= args.loop_threshold:
                        r = call("/api/stop", None, "POST", 10)
                        stop_sent += 1
                        events.append({"t": round(now - t0, 1), "type": "self_talk_stop_sent",
                                       "stop": r, "caption": s.get("caption")})
                        loop_clock_since = 0.0
                        time.sleep(3)
            if not changed and not s.get("speaking"):
                loop_clock_since = 0.0
            last_caption = s.get("caption")
            next_sample = now + interval
        time.sleep(0.5)

    # final: stop if still speaking
    end = snap()
    if end.get("speaking"):
        r = call("/api/stop", None, "POST", 10)
        stop_sent += 1
        events.append({"t": round(time.time() - t0, 1), "type": "end_stop_sent", "stop": r})
        time.sleep(3)
        end = snap()

    # summary
    wake_deltas = []
    for tr in trigger_log:
        post_counts = [p.get("wakeCount") for p in tr["post"] if isinstance(p.get("wakeCount"), int)]
        pre = tr.get("pre_wakeCount")
        delta = (max(post_counts) - pre) if (post_counts and isinstance(pre, int)) else None
        wake_deltas.append({"key": tr["key"], "at": tr["at"], "pre": pre,
                            "max_post": max(post_counts) if post_counts else None, "delta": delta})
    total_wake_delta = None
    if isinstance(baseline.get("wakeCount"), int) and isinstance(end.get("wakeCount"), int):
        total_wake_delta = end["wakeCount"] - baseline["wakeCount"]
    expected_wake = sum(d["delta"] or 0 for d in wake_deltas)
    report = {
        "date": "2026-12-15",
        "robot_version": call("/api/status", None, "GET", 5).get("versionCode"),
        "duration_s": args.duration,
        "duration_note": "10-minute variant (540s) per instruction allowance" if args.duration <= 600
                         else "extended 15-20 minute soak",
        "triggers": [{"offset": t, "key": k} for t, k in triggers],
        "baseline": baseline,
        "end": end,
        "trigger_results": trigger_log,
        "wake_deltas": wake_deltas,
        "total_wake_delta": total_wake_delta,
        "expected_wake_from_triggers": expected_wake,
        "stop_sent_count": stop_sent,
        "events": events,
        "samples": samples,
    }
    out = args.out if os.path.isabs(args.out) else os.path.join(ROOT, args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print("SOAK_DONE out=%s duration=%ss samples=%s triggers=%s wake_deltas=%s events=%s stops=%s"
          % (out, args.duration, len(samples), len(trigger_log), wake_deltas, len(events), stop_sent))
    print("FINAL", json.dumps(end, ensure_ascii=False))


if __name__ == "__main__":
    main()
