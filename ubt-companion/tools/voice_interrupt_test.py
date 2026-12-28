#!/usr/bin/env python3
"""Interrupt tests on 0.9.141 using local TTS (/api/say) + phone audio.

1) HTTP /api/stop during TTS
2) Voice "停止，不要说了" (tts_stop.wav) during TTS (barge ASR)
3) wake2 played during TTS (WakeGuard should ignore KWS; no wakeCount increase)

Usage: python tools/voice_interrupt_test.py --out evidence/voice-interrupt-0.9.141.json
"""
import argparse
import json
import os
import subprocess
import sys
import time
import urllib.request
from urllib.parse import quote

BASE = os.environ.get("UBT_BASE", "http://192.168.1.100:8081")
TOKEN = os.environ.get("UBT_TOKEN", "local-dev-token")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LONG_TEXT = ("各位老班长大家好，今天我们服务站为大家介绍最新的优待证办理流程，"
             "请携带身份证和退伍证明到服务窗口办理，有不清楚的地方可以随时问工作人员。")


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
        "wakeCount": h.get("wakeCount"), "lastWakeAge": h.get("lastWakeAge"),
        "speaking": h.get("speaking"), "muted": h.get("muted"),
        "privacy": h.get("privacy"), "caption": (s.get("caption") or "")[:160],
    }


def play(key):
    env = dict(os.environ)
    env["MSYS_NO_PATHCONV"] = "1"
    r = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "phone_audio.py"),
                        "--play", key, "--execute"], capture_output=True, text=True,
                       env=env, cwd=ROOT, timeout=30)
    return {"rc": r.returncode, "out": (r.stdout or "").strip().splitlines()[-1:],
            "err": (r.stderr or "").strip()[-120:]}


def wait_quiet(need=6.0, max_wait=30.0):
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


def start_say():
    resp = call("/api/say?text=" + quote(LONG_TEXT), None, "POST", 10)
    t0 = time.time()
    started = False
    while time.time() - t0 < 8.0:
        s = snap()
        if s.get("speaking"):
            started = True
            break
        time.sleep(0.2)
    return resp, started


def quiet_after(seconds=10.0):
    q0 = time.time()
    last = snap().get("caption")
    ok = True
    while time.time() - q0 < seconds:
        s = snap()
        if s.get("speaking") or s.get("caption") != last:
            ok = False
            last = s.get("caption")
        time.sleep(0.3)
    return ok


def http_stop():
    rec = {"label": "http_stop_during_say"}
    wait_quiet(6.0, 30.0)
    rec["pre"] = snap()
    resp, started = start_say()
    rec["say_resp"] = resp
    rec["speaking_started"] = started
    time.sleep(1.0)
    rec["mid"] = snap()
    t0 = time.time()
    rec["stop_resp"] = call("/api/stop", None, "POST", 10)
    stopped = False
    while time.time() - t0 < 6.0:
        if not snap().get("speaking"):
            stopped = True
            break
        time.sleep(0.2)
    rec["stop_latency_s"] = round(time.time() - t0, 2)
    rec["stopped_within_6s"] = stopped
    rec["after_stop"] = snap()
    rec["quiet_10s"] = quiet_after(10.0)
    rec["unmute"] = call("/api/silence?on=0", None, "POST", 6)
    time.sleep(2)
    rec["after_unmute"] = snap()
    return rec


def voice_stop():
    rec = {"label": "voice_stop_during_say"}
    wait_quiet(6.0, 30.0)
    if snap().get("muted"):
        call("/api/silence?on=0", None, "POST", 6)
        time.sleep(1)
    rec["pre"] = snap()
    resp, started = start_say()
    rec["say_resp"] = resp
    rec["speaking_started"] = started
    time.sleep(0.8)
    rec["mid_before_stop"] = snap()
    rec["stop_play"] = play("stop")
    t0 = time.time()
    samples = []
    detected = False
    while time.time() - t0 < 18.0:
        s = snap()
        if not samples or samples[-1].get("caption") != s.get("caption") or samples[-1].get("speaking") != s.get("speaking"):
            samples.append({"t": round(time.time() - t0, 1), **s})
        cap = s.get("caption") or ""
        if ("已停止" in cap or "已静音" in cap) and not s.get("speaking"):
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
    rec["quiet_10s"] = quiet_after(10.0)
    rec["post"] = snap()
    return rec


def wake_during_tts():
    rec = {"label": "wake_during_tts"}
    wait_quiet(6.0, 30.0)
    if snap().get("muted"):
        call("/api/silence?on=0", None, "POST", 6)
        time.sleep(1)
    rec["pre"] = snap()
    resp, started = start_say()
    rec["say_resp"] = resp
    rec["speaking_started"] = started
    time.sleep(0.8)
    rec["wake_play"] = play("wake2")
    t0 = time.time()
    samples = []
    wc_peak = rec["pre"].get("wakeCount")
    while time.time() - t0 < 18.0:
        s = snap()
        if not samples or samples[-1].get("caption") != s.get("caption") or samples[-1].get("speaking") != s.get("speaking") or samples[-1].get("wakeCount") != s.get("wakeCount"):
            samples.append({"t": round(time.time() - t0, 1), **s})
        if isinstance(s.get("wakeCount"), int):
            wc_peak = max(wc_peak or 0, s["wakeCount"])
        time.sleep(0.5)
    rec["samples"] = samples
    rec["end"] = snap()
    rec["wake_delta_during_tts"] = (rec["end"].get("wakeCount") or 0) - (rec["pre"].get("wakeCount") or 0)
    rec["quiet_10s"] = quiet_after(10.0)
    rec["post"] = snap()
    return rec


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="evidence/voice-interrupt-0.9.141.json")
    args = ap.parse_args()
    report = {"date": "2026-12-15", "robot_version": call("/api/status", None, "GET", 5).get("versionCode"),
              "baseline": snap()}
    report["http_stop"] = http_stop()
    h = report["http_stop"]
    print("http_stop started=%s stopped=%s latency=%ss quiet=%s cap=%s"
          % (h.get("speaking_started"), h.get("stopped_within_6s"), h.get("stop_latency_s"),
             h.get("quiet_10s"), (h.get("after_stop") or {}).get("caption", "")[:50]))
    report["voice_stop"] = voice_stop()
    v = report["voice_stop"]
    print("voice_stop started=%s detected=%s quiet=%s end=%s"
          % (v.get("speaking_started"), v.get("stop_detected"), v.get("quiet_10s"),
             (v.get("end") or {}).get("caption", "")[:70]))
    report["wake_during_tts"] = wake_during_tts()
    w = report["wake_during_tts"]
    print("wake_during_tts started=%s wake_delta=%s quiet=%s end=%s"
          % (w.get("speaking_started"), w.get("wake_delta_during_tts"), w.get("quiet_10s"),
             (w.get("end") or {}).get("caption", "")[:70]))
    report["final"] = snap()
    out = args.out if os.path.isabs(args.out) else os.path.join(ROOT, args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print("SAVED", out)


if __name__ == "__main__":
    main()
