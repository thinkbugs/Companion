#!/usr/bin/env python3
"""Voice golden-path verification on 0.9.141 via phone audio (file:// WAVs).

Cases: wake2 -> weather/common/service questions, hello2 (triple wake + social
security question), HTTP /api/stop interrupt, voice "停止" barge interrupt.
Records raw health/status/caption samples to a JSON evidence file.

Usage: python tools/voice_golden_path.py --out evidence/voice-golden-path-0.9.141.json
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
        "realtime": h.get("realtime"),
        "charging": h.get("charging"),
        "battery": h.get("battery"),
        "caption": (s.get("caption") or "")[:160],
    }


def play(key):
    env = dict(os.environ)
    env["MSYS_NO_PATHCONV"] = "1"
    r = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "phone_audio.py"),
                        "--play", key, "--execute"], capture_output=True, text=True,
                       env=env, cwd=ROOT, timeout=30)
    return {"rc": r.returncode, "out": (r.stdout or "").strip().splitlines()[-1:],
            "err": (r.stderr or "").strip()[-120:]}


def wait_quiet(need_stable=3.0, max_wait=20.0):
    t0 = time.time()
    last = None
    quiet_since = None
    while time.time() - t0 < max_wait:
        s = snap()
        if not s.get("speaking") and s.get("caption") == last:
            if quiet_since is None:
                quiet_since = time.time()
            if time.time() - quiet_since >= need_stable:
                return True
        else:
            quiet_since = None
        last = s.get("caption")
        time.sleep(0.5)
    return False


def wait_until(pred, timeout, step=0.4):
    t0 = time.time()
    while time.time() - t0 < timeout:
        s = snap()
        if pred(s):
            return True, s
        time.sleep(0.3 if step < 0.4 else step)
    return False, snap()


def collect_changes(samples, start_id, s):
    if not samples or samples[-1].get("caption") != s.get("caption") or samples[-1].get("speaking") != s.get("speaking"):
        samples.append(dict(s))


def wake_and_settle(rec):
    pre = snap()
    p = play("wake2")
    rec["wake_play"] = p
    ok, s = wait_until(lambda x: isinstance(x.get("wakeCount"), int)
                       and isinstance(pre.get("wakeCount"), int)
                       and x["wakeCount"] > pre["wakeCount"], 12.0)
    rec["wake_increment_within_12s"] = ok
    rec["after_increment"] = s
    # Wait for the whole ack + greeting reply (there is a silence gap between them).
    seen = []
    t0 = time.time()
    last = None
    quiet_since = None
    while time.time() - t0 < 35.0:
        cur = snap()
        cap = cur.get("caption") or ""
        if not seen or seen[-1] != cap:
            seen.append(cap[:120])
        if not cur.get("speaking") and cap == last:
            if quiet_since is None:
                quiet_since = time.time()
            if time.time() - quiet_since >= 8.0:
                break
        else:
            quiet_since = None
        last = cap
        time.sleep(0.5)
    rec["wake_settle_captions"] = seen
    rec["after_ack"] = snap()
    rec["wake_delta_total"] = (rec["after_ack"].get("wakeCount") or 0) - (pre.get("wakeCount") or 0)


def run_question(label, wake_first, q_key, reply_timeout=50.0, min_wait=0.0):
    rec = {"label": label, "q_key": q_key}
    wait_quiet(8.0, 30.0)
    rec["pre"] = snap()
    if wake_first:
        wake_and_settle(rec)
    t_play = time.time()
    rec["q_play"] = play(q_key)
    samples = []
    replies = []
    reply_seen = False
    transcript_seen = None
    last_change = time.time()
    deadline = time.time() + reply_timeout
    while time.time() < deadline:
        s = snap()
        prev_cap = samples[-1].get("caption") if samples else None
        prev_sp = samples[-1].get("speaking") if samples else None
        if s.get("caption") != prev_cap or s.get("speaking") != prev_sp:
            samples.append({"t": round(time.time() - t_play, 1), **s})
            last_change = time.time()
        cap = s.get("caption") or ""
        if cap.startswith("你说：") and not transcript_seen:
            transcript_seen = cap
        if cap.startswith("云班长：") and (time.time() - t_play) > 1.0:
            reply_seen = True
            if not replies or replies[-1] != cap:
                replies.append(cap[:200])
        if (reply_seen and time.time() - t_play >= min_wait
                and not s.get("speaking") and time.time() - last_change >= 4.0):
            break
        time.sleep(0.5)
    rec["transcript_seen"] = transcript_seen
    rec["reply_seen"] = reply_seen
    rec["replies"] = replies
    rec["samples"] = samples
    rec["end"] = snap()
    rec["wake_delta_total"] = (rec["end"].get("wakeCount") or 0) - (rec["pre"].get("wakeCount") or 0)
    # 8s quiet check
    q0 = time.time()
    qlast = rec["end"].get("caption")
    quiet_ok = True
    while time.time() - q0 < 8.0:
        s = snap()
        if s.get("speaking") or s.get("caption") != qlast:
            quiet_ok = False
            samples.append({"t": round(time.time() - t_play, 1), "post": True, **s})
            qlast = s.get("caption")
        time.sleep(0.5)
    rec["post_quiet_8s"] = quiet_ok
    rec["post_end"] = snap()
    return rec


def http_stop_test():
    rec = {"label": "http_stop_during_tts"}
    wait_quiet(8.0, 30.0)
    wake_and_settle(rec)
    rec["before_question"] = snap()
    rec["q_play"] = play("service")
    started, s = wait_until(lambda x: x.get("speaking") is True, 22.0)
    rec["speaking_started"] = started
    time.sleep(0.6)
    mid = snap()
    rec["mid"] = mid
    t_stop = time.time()
    rec["stop_resp"] = call("/api/stop", None, "POST", 10)
    stopped, s2 = wait_until(lambda x: x.get("speaking") is False, 6.0)
    rec["stop_latency_s"] = round(time.time() - t_stop, 2)
    rec["stopped_within_6s"] = stopped
    rec["after_stop"] = snap()
    # quiet & no echo for 10s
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


def voice_stop_test():
    rec = {"label": "voice_stop_during_tts"}
    wait_quiet(8.0, 30.0)
    if snap().get("muted"):
        call("/api/silence?on=0", None, "POST", 6)
        time.sleep(1)
    wake_and_settle(rec)
    rec["before_question"] = snap()
    rec["q_play"] = play("service")
    started, s = wait_until(lambda x: x.get("speaking") is True, 22.0)
    rec["speaking_started"] = started
    time.sleep(0.4)
    rec["mid_before_stop"] = snap()
    rec["stop_play"] = play("stop")
    t_s = time.time()
    samples = []
    detected = False
    while time.time() - t_s < 14.0:
        s = snap()
        if not samples or samples[-1].get("caption") != s.get("caption") or samples[-1].get("speaking") != s.get("speaking"):
            samples.append({"t": round(time.time() - t_s, 1), **s})
        cap = s.get("caption") or ""
        if ("已停止" in cap or "已静音" in cap or "停止" in cap) and not s.get("speaking"):
            detected = True
            break
        time.sleep(0.4)
    rec["samples"] = samples
    rec["stop_detected"] = detected
    rec["end"] = snap()
    # if not detected and still speaking, stop via HTTP to keep robot quiet
    if snap().get("speaking"):
        call("/api/stop", None, "POST", 10)
        time.sleep(2)
        call("/api/silence?on=0", None, "POST", 6)
        rec["fallback_http_stop"] = True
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
    ap.add_argument("--out", default="evidence/voice-golden-path-0.9.141.json")
    args = ap.parse_args()
    report = {"date": "2026-12-15", "robot_version": call("/api/status", None, "GET", 5).get("versionCode"),
              "baseline": snap(), "cases": []}
    cases = [
        ("wake_weather", True, "weather", 0.0),
        ("wake_common", True, "common", 0.0),
        ("wake_service", True, "service", 0.0),
        ("hello2_single_input", False, "hello2", 12.0),
    ]
    for label, wake_first, q_key, min_wait in cases:
        rec = run_question(label, wake_first, q_key, min_wait=min_wait)
        report["cases"].append(rec)
        last = rec.get("samples", [])[-1] if rec.get("samples") else rec.get("end")
        print("CASE %-20s wake_delta=%s transcript=%s reply_seen=%s quiet=%s cap=%s"
              % (label, rec.get("wake_delta_total"), rec.get("transcript_seen"),
                 rec.get("reply_seen"), rec.get("post_quiet_8s"),
                 (rec.get("post_end") or {}).get("caption", "")[:70]))
    report["http_stop"] = http_stop_test()
    print("CASE http_stop stopped=%s latency=%ss quiet10=%s cap=%s"
          % (report["http_stop"].get("stopped_within_6s"), report["http_stop"].get("stop_latency_s"),
             report["http_stop"].get("quiet_10s_after_stop"),
             (report["http_stop"].get("after_stop") or {}).get("caption", "")[:60]))
    report["voice_stop"] = voice_stop_test()
    print("CASE voice_stop detected=%s quiet10=%s cap=%s"
          % (report["voice_stop"].get("stop_detected"), report["voice_stop"].get("quiet_10s_after"),
             (report["voice_stop"].get("end") or {}).get("caption", "")[:60]))
    report["final"] = snap()
    out = args.out if os.path.isabs(args.out) else os.path.join(ROOT, args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print("SAVED", out)


if __name__ == "__main__":
    main()
