#!/usr/bin/env python3
"""0.9.141 golden-path verification with combined wake+question WAVs.

Files: tts_wq_weather.wav / tts_wq_common.wav / tts_wq_service.wav
("云班长，云班长，云班长，<question>"), played via file:// on the phone.
Then HTTP /api/stop and voice "停止，不要说了" interrupt tests during TTS.

Usage: python tools/voice_golden_combined.py --out evidence/voice-golden-combined-0.9.141.json
"""
import argparse
import json
import os
import subprocess
import sys
import time
import urllib.request

BASE = os.environ.get("UBT_BASE", "http://192.168.1.100:8081")
TOKEN = os.environ.get("UBT_TOKEN", "local-dev-token")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ACKS = ("云班长：我在",)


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
        "realtime": h.get("realtime"),
        "charging": h.get("charging"),
        "battery": h.get("battery"),
        "caption": (s.get("caption") or "")[:180],
    }


def play(key):
    env = dict(os.environ)
    env["MSYS_NO_PATHCONV"] = "1"
    r = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "phone_audio.py"),
                        "--play", key, "--execute"], capture_output=True, text=True,
                       env=env, cwd=ROOT, timeout=30)
    return {"rc": r.returncode, "out": (r.stdout or "").strip().splitlines()[-1:],
            "err": (r.stderr or "").strip()[-120:]}


def wait_quiet(need=8.0, max_wait=35.0):
    t0 = time.time()
    last = None
    qs = None
    while time.time() - t0 < max_wait:
        s = snap()
        if not s.get("speaking") and s.get("caption") == last:
            if qs is None:
                qs = time.time()
            if time.time() - qs >= need:
                return True
        else:
            qs = None
        last = s.get("caption")
        time.sleep(0.5)
    return False


def wait_speaking_started(timeout=25.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        s = snap()
        if s.get("speaking"):
            return True, s
        time.sleep(0.3)
    return False, snap()


def run_combined(key, label):
    rec = {"label": label, "key": key}
    rec["pre"] = snap()
    wait_quiet(8.0, 35.0)
    rec["pre"] = snap()
    t0 = time.time()
    rec["play"] = play(key)
    samples = []
    transcripts = []
    replies = []
    last_change = time.time()
    deadline = time.time() + 50.0
    answered = False
    while time.time() < deadline:
        s = snap()
        cap = s.get("caption") or ""
        prev_cap = samples[-1].get("caption") if samples else None
        prev_sp = samples[-1].get("speaking") if samples else None
        if cap != prev_cap or s.get("speaking") != prev_sp:
            samples.append({"t": round(time.time() - t0, 1), **s})
            last_change = time.time()
        if cap.startswith("你说："):
            if not transcripts or transcripts[-1] != cap:
                transcripts.append(cap[:160])
        if cap.startswith("云班长：") and cap not in ACKS:
            answered = True
            if not replies or replies[-1] != cap:
                replies.append(cap[:200])
        if (answered and time.time() - t0 > 8.0 and not s.get("speaking")
                and time.time() - last_change >= 4.0):
            break
        time.sleep(0.5)
    rec["samples"] = samples
    rec["transcripts"] = transcripts
    rec["replies"] = replies
    rec["end"] = snap()
    rec["wake_delta"] = (rec["end"].get("wakeCount") or 0) - (rec["pre"].get("wakeCount") or 0)
    # quiet 8s check
    q0 = time.time()
    qlast = rec["end"].get("caption")
    quiet_ok = True
    while time.time() - q0 < 8.0:
        s = snap()
        if s.get("speaking") or s.get("caption") != qlast:
            quiet_ok = False
            samples.append({"t": round(time.time() - t0, 1), "post": True, **s})
            qlast = s.get("caption")
        time.sleep(0.5)
    rec["post_quiet_8s"] = quiet_ok
    rec["post_end"] = snap()
    return rec


def http_stop_case():
    rec = {"label": "http_stop_during_tts", "key": "wq_service"}
    wait_quiet(8.0, 35.0)
    rec["pre"] = snap()
    rec["play"] = play("wq_service")
    started, s = wait_speaking_started(25.0)
    rec["speaking_started"] = started
    time.sleep(1.0)
    rec["mid"] = snap()
    t_stop = time.time()
    rec["stop_resp"] = call("/api/stop", None, "POST", 10)
    t0 = time.time()
    stopped = False
    while time.time() - t0 < 6.0:
        s = snap()
        if not s.get("speaking"):
            stopped = True
            break
        time.sleep(0.2)
    rec["stopped_within_6s"] = stopped
    rec["stop_latency_s"] = round(time.time() - t_stop, 2)
    rec["after_stop"] = snap()
    q0 = time.time()
    qlast = rec["after_stop"].get("caption")
    quiet_ok = True
    while time.time() - q0 < 10.0:
        s = snap()
        if s.get("speaking") or s.get("caption") != qlast:
            quiet_ok = False
            qlast = s.get("caption")
        time.sleep(0.5)
    rec["quiet_10s_after_stop"] = quiet_ok
    rec["post_10s"] = snap()
    rec["unmute_resp"] = call("/api/silence?on=0", None, "POST", 6)
    time.sleep(2)
    rec["after_unmute"] = snap()
    return rec


def voice_stop_case():
    rec = {"label": "voice_stop_during_tts", "key": "wq_service -> stop"}
    wait_quiet(8.0, 35.0)
    if snap().get("muted"):
        call("/api/silence?on=0", None, "POST", 6)
        time.sleep(1)
    rec["pre"] = snap()
    rec["play"] = play("wq_service")
    started, s = wait_speaking_started(25.0)
    rec["speaking_started"] = started
    time.sleep(0.5)
    rec["mid_before_stop"] = snap()
    rec["stop_play"] = play("stop")
    t0 = time.time()
    samples = []
    detected = False
    while time.time() - t0 < 15.0:
        s = snap()
        if not samples or samples[-1].get("caption") != s.get("caption") or samples[-1].get("speaking") != s.get("speaking"):
            samples.append({"t": round(time.time() - t0, 1), **s})
        cap = s.get("caption") or ""
        if (("已停止" in cap) or ("已静音" in cap)) and not s.get("speaking"):
            detected = True
            break
        time.sleep(0.4)
    rec["samples"] = samples
    rec["stop_detected"] = detected
    rec["end"] = snap()
    if snap().get("speaking"):
        rec["fallback_http_stop"] = call("/api/stop", None, "POST", 10)
        time.sleep(2)
        call("/api/silence?on=0", None, "POST", 6)
        rec["end"] = snap()
    q0 = time.time()
    qlast = rec["end"].get("caption")
    quiet_ok = True
    while time.time() - q0 < 10.0:
        s = snap()
        if s.get("speaking") or s.get("caption") != qlast:
            quiet_ok = False
            qlast = s.get("caption")
        time.sleep(0.5)
    rec["quiet_10s_after"] = quiet_ok
    rec["post"] = snap()
    return rec


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="evidence/voice-golden-combined-0.9.141.json")
    args = ap.parse_args()
    report = {"date": "2026-12-15", "robot_version": call("/api/status", None, "GET", 5).get("versionCode"),
              "baseline": snap(), "cases": []}
    for key, label in [("wq_weather", "weather"), ("wq_common", "common"), ("wq_service", "service")]:
        rec = run_combined(key, label)
        report["cases"].append(rec)
        print("CASE %-8s wake_delta=%s transcripts=%s replies=%s quiet=%s"
              % (label, rec["wake_delta"], rec["transcripts"][:2],
                 [r[:60] for r in rec["replies"][:3]], rec["post_quiet_8s"]))
    report["http_stop"] = http_stop_case()
    print("CASE http_stop started=%s stopped=%s latency=%ss quiet10=%s cap=%s"
          % (report["http_stop"].get("speaking_started"), report["http_stop"].get("stopped_within_6s"),
             report["http_stop"].get("stop_latency_s"), report["http_stop"].get("quiet_10s_after_stop"),
             (report["http_stop"].get("after_stop") or {}).get("caption", "")[:50]))
    report["voice_stop"] = voice_stop_case()
    print("CASE voice_stop started=%s detected=%s quiet10=%s end=%s"
          % (report["voice_stop"].get("speaking_started"), report["voice_stop"].get("stop_detected"),
             report["voice_stop"].get("quiet_10s_after"),
             (report["voice_stop"].get("end") or {}).get("caption", "")[:60]))
    report["final"] = snap()
    out = args.out if os.path.isabs(args.out) else os.path.join(ROOT, args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print("SAVED", out)


if __name__ == "__main__":
    main()
