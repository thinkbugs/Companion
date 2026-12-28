#!/usr/bin/env python3
"""R-05 physical acceptance helper for Companion (0.9.139).

DO NOT run while the E-07 self-talk soak is active. Nothing here runs by itself:
without --step only the checklist is printed; every step needs --confirm because
it speaks, lights up or moves the robot.

Usage:
  python tools/r05-physical-check.py                       # print plan (no network)
  python tools/r05-physical-check.py --step precheck --confirm
  python tools/r05-physical-check.py --step action017 --confirm --human-confirmed
  python tools/r05-physical-check.py --step wake --confirm --wait 30
  python tools/r05-physical-check.py --step light --confirm
  python tools/r05-physical-check.py --step audio --confirm --human-confirmed
  python tools/r05-physical-check.py --step screen

Env: UBT_BASE (default http://192.168.1.100:8081), UBT_TOKEN (default local-dev-token).
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import quote

BASE = os.environ.get("UBT_BASE", "http://192.168.1.100:8081")
TOKEN = os.environ.get("UBT_TOKEN", "local-dev-token")
STEPS = ["precheck", "action017", "wake", "light", "audio", "screen"]


def call(path, payload=None, method="POST", timeout=30, raw=False):
    url = BASE + path + ("&" if "?" in path else "?") + "t=" + TOKEN
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"},
                                 method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read()
            return (r.status, body) if raw else (r.status, json.loads(body.decode("utf-8")))
    except urllib.error.HTTPError as e:
        body = e.read()
        if raw:
            return e.code, {}, body
        try:
            return e.code, json.loads(body.decode("utf-8"))
        except Exception:
            return e.code, {"ok": False, "error": body.decode("utf-8", "replace")}
    except Exception as e:
        if raw:
            return 0, {}, str(e).encode("utf-8")
        return 0, {"ok": False, "error": "request failed: %s" % e}


def state():
    _, h = call("/api/health", None, "GET", 6)
    _, s = call("/api/sensor", None, "GET", 6)
    return h, s


def report(ok, name, detail):
    print(("PASS " if ok else "FAIL ") + name + " | " + detail)
    return ok


def step_precheck():
    h, s = state()
    print("health: version unknown(sdk=%s privacy=%s muted=%s speaking=%s charging=%s battery=%s wakeCount=%s)"
          % (h.get("sdk"), h.get("privacy"), h.get("muted"), h.get("speaking"),
             h.get("charging"), h.get("battery"), h.get("wakeCount")))
    print("sensor: posture=%s(%s) postureAt=%s postureAgeMs=%s ir=%s"
          % (s.get("posture"), s.get("posture_name"), s.get("postureAt"),
             s.get("postureAgeMs"), s.get("ir")))
    ok = True
    ok &= report(h.get("privacy") is False, "privacy off", "需本地关闭隐私模式")
    ok &= report(h.get("muted") is False, "not muted", "/api/silence?on=0")
    ok &= report(bool(h.get("sdk")), "SDK channel online", "sdk=false 时动作/灯/音效不可验")
    return ok


def step_action017(confirm, human):
    h, s = state()
    if h.get("charging"):
        print("NOT-RUN action017: 正在充电（%s%%），需拔电站立后复测" % h.get("battery"))
        return False
    if not confirm:
        print("DRY action017: 需 --confirm（会真实执行动作 017）")
        return False
    t0 = time.time()
    st, r = call("/api/action?name=017", None, "POST", timeout=25)
    dt = round(time.time() - t0, 2)
    ok = st == 200 and r.get("ok") is True and r.get("code") == 0
    print("resp(%ss): %s" % (dt, json.dumps(r, ensure_ascii=False)))
    ok &= report(ok, "success code normalized", "期望 ok:true, code:0（sdkCode 可保留 -1）")
    print("HUMAN_CONFIRM=%s (017 动作肉眼确认)" % ("PASS" if human else "REQUIRED"))
    return ok and human


def step_wake(confirm, wait_s):
    h, _ = state()
    base = h.get("wakeCount")
    base_age = h.get("lastWakeAge")
    if not confirm:
        print("DRY wake: 需 --confirm；基线 wakeCount=%s" % base)
        return False
    print("请现在对机器人清晰说一次：云班长（等待 %ds）" % wait_s)
    deadline = time.time() + wait_s
    woke = False
    while time.time() < deadline:
        time.sleep(0.5)
        try:
            h, _ = state()
        except Exception:
            continue
        if h.get("ok") is not True:
            continue
        wc = h.get("wakeCount")
        age = h.get("lastWakeAge")
        count_up = isinstance(base, int) and isinstance(wc, int) and wc > base
        age_reset = (isinstance(age, int) and 0 <= age <= 3
                     and (not isinstance(base_age, int) or base_age < 0 or age < base_age))
        if count_up or age_reset:
            woke = True
            print("health: wakeCount=%s lastWakeAge=%s speaking=%s"
                  % (wc, age, h.get("speaking")))
            break
    ok = report(woke, "real wake word", "真词“云班长”触发 KWS（wakeCount 增长）")
    print("HUMAN_CONFIRM=REQUIRED (应答一句后保持安静；自说由 E-07 长跑独立覆盖)")
    return ok


def step_light(confirm):
    h, _ = state()
    if not confirm:
        print("DRY light: 需 --confirm（会尝试点亮灯光）；当前 charging=%s" % h.get("charging"))
        return False
    st, r = call("/api/light?mode=solid&color=red&duration=5000", None, "POST", timeout=12)
    print("resp: " + json.dumps(r, ensure_ascii=False))
    charging = bool(h.get("charging"))
    if charging:
        ok = r.get("ok") is False and ("busy_source" in r or r.get("code") in (403, -1))
        ok &= report(ok, "light busy reported honestly while charging",
                     "充电中应返回 busy/未确认，不得假成功")
        print("NOTE: 拔掉充电线后重跑本步，期望 ok:true 或诚实 -1（灯光指令未确认）")
        return ok
    ok = r.get("ok") is True
    ok &= report(ok, "light accepted while unplugged",
                 "若 ok=false 需带中文 message/hint（不允许假成功）")
    call("/api/light?mode=off", None, "POST", timeout=10)
    return ok


def step_audio(confirm, human):
    _, lst = call("/api/audio/list?scope=system", None, "GET", 10)
    items = lst.get("audio") or []
    print("system sounds: %d" % len(items))
    if not items:
        return report(False, "audio list", "cmd25 返回空或失败: %s" % (lst.get("message") or lst.get("error")))
    name = items[0].get("name", "")
    if not confirm:
        print("DRY audio: 需 --confirm（会播放音效 %s）" % name)
        return False
    st, r = call("/api/audio/play?name=" + quote(name) + "&volume=0.5",
                 None, "POST", timeout=12)
    print("resp: " + json.dumps(r, ensure_ascii=False))
    ok = r.get("ok") is True and r.get("accepted") is True
    report(ok, "audio play accepted", "name=%s" % name)
    call("/api/audio/stop", None, "POST", timeout=10)
    print("HUMAN_CONFIRM=%s (音效是否可听)" % ("PASS" if human else "REQUIRED"))
    return ok and human


def step_screen():
    print("N/A screen: 本机经用户确认无屏（屏幕类验收不适用）；眼表情走 /api/expression 另列")
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--step", choices=STEPS)
    ap.add_argument("--confirm", action="store_true", help="allow physical side effects")
    ap.add_argument("--human-confirmed", action="store_true", help="human verified visual/audio")
    ap.add_argument("--wait", type=int, default=30, help="wake listen seconds")
    args = ap.parse_args()
    if not args.step:
        print("R-05 checklist (static, no network):")
        print("  1. precheck : privacy off / unmuted / sdk online / postureAgeMs")
        print("  2. action017: 拔电站立后 ok:true, code:0, sdkCode:-1（等主控 E-07 结束通知）")
        print("  3. wake     : 真词“云班长”一次 -> wakeCount+1；应答一句后静默")
        print("  4. light    : 充电中诚实 busy；拔电后 ok:true 或诚实 -1")
        print("  5. audio    : cmd25 列表 -> cmd23 播放 accepted -> 人耳确认 -> stop")
        print("  6. screen   : N/A（本机无屏，用户已确认）")
        return 0
    if args.step == "precheck":
        return 0 if step_precheck() else 1
    if args.step == "action017":
        return 0 if step_action017(args.confirm, args.human_confirmed) else 1
    if args.step == "wake":
        return 0 if step_wake(args.confirm, args.wait) else 1
    if args.step == "light":
        return 0 if step_light(args.confirm) else 1
    if args.step == "audio":
        return 0 if step_audio(args.confirm, args.human_confirmed) else 1
    if args.step == "screen":
        return 0 if step_screen() else 1
    return 1


if __name__ == "__main__":
    sys.exit(main())
