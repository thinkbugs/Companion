"""Validate and deploy the JunTiQuan pack, then play every action on the robot.

Checks per file:
  - parses with ubxlib and round-trips byte-exactly (ubxwrite)
  - every motor value is inside the official action envelope (bounds.json)
  - duration matches the manifest

Then pushes all files to /sdcard/customize/actions and plays each one,
reporting success and wall-clock time. Writes TEST_REPORT.md.

Usage: python verify_pack.py [--no-play] [robot_ip]
"""
import asyncio
import json
import os
import pathlib
import subprocess
import sys
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import ubxlib  # noqa: E402
import ubxwrite  # noqa: E402

os.environ.setdefault("PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION", "python")
import websockets  # noqa: E402
from websockets.asyncio.client import ClientConnection  # noqa: E402

if not hasattr(ClientConnection, "closed"):
    ClientConnection.closed = property(lambda self: self.close_code is not None)

import mini.mini_sdk as MiniSdk  # noqa: E402
from mini.dns.dns_browser import WiFiDevice  # noqa: E402

HERE = pathlib.Path(__file__).resolve().parent
ADB = os.environ.get("ADB", r"D:\AndroidSdk\platform-tools\adb.exe")
SERIAL = os.environ.get("ROBOT_ADB_SERIAL", "EXAMPLE00000000000")


def load_frames(path):
    flow = ubxlib.parse(str(path))
    out = []
    for p in flow["pages"]:
        for b in p["blocks"]:
            layer = b["layer"]
            if not layer:
                continue
            for lay in layer["layers"]:
                for g in lay["groups"]:
                    out.extend(g["frames"])
    return flow, out


def validate(manifest, bounds):
    rows = []
    ok_all = True
    for item in manifest:
        path = HERE / "actions" / f"{item['name']}.ubx"
        flow, frames = load_frames(path)
        raw = path.read_bytes()
        roundtrip = ubxwrite.serialize(flow) == raw
        dur_ms = sum(f["run_time"] + f["halt_time"] for f in frames) * 100
        bad = []
        warn = []
        for fr in frames:
            for mid, val in fr["motors"]:
                b = bounds[str(mid)]
                lo, hi = b.get("limit_min", b["min"]), b.get("limit_max", b["max"])
                if val < lo or val > hi:
                    bad.append((fr["id"], mid, val, lo, hi))
                elif val < b["p5"] or val > b["p95"]:
                    warn.append((fr["id"], mid, val))
        steps_bad = []
        for a, b in zip(frames, frames[1:]):
            da = dict(a["motors"])
            db = dict(b["motors"])
            for mid in range(1, 15):
                va, vb = da.get(mid), db.get(mid)
                if va is not None and vb is not None and va >= 0 and vb >= 0:
                    if abs(vb - va) > bounds[str(mid)]["max_step"]:
                        steps_bad.append((mid, va, vb))
        duration_ok = dur_ms == item["ms"]
        ok = roundtrip and not bad and duration_ok and not steps_bad
        ok_all = ok_all and ok
        rows.append(dict(name=item["name"], title=item["title"], ok=ok, roundtrip=roundtrip,
                         duration=dur_ms, expected=item["ms"], duration_ok=duration_ok,
                         out_of_bounds=bad, outside_p5p95=warn, bad_steps=steps_bad, frames=len(frames)))
        print(f"[{'PASS' if ok else 'FAIL'}] {item['name']:10s} {dur_ms/1000:5.1f}s "
              f"frames={len(frames):2d} roundtrip={roundtrip} bounds={'ok' if not bad else bad[:3]}"
              + (f" step={steps_bad[:2]}" if steps_bad else "")
              + (f" soft={warn[:3]}" if warn else ""))
    return rows, ok_all


async def play_all(manifest, ip):
    MiniSdk.set_robot_type(MiniSdk.RobotType.MINI)
    await MiniSdk.connect(WiFiDevice(name="Mini", address=ip, port=8800))
    results = []
    try:
        for item in manifest:
            t0 = time.time()
            try:
                ok = await asyncio.wait_for(MiniSdk.play_custom_action(item["name"]), 120)
            except Exception as e:
                ok = f"ERR {e}"
            elapsed = time.time() - t0
            results.append({"name": item["name"], "ok": ok is True, "elapsed": round(elapsed, 1)})
            print(f"  play {item['name']:10s} -> {ok}  {elapsed:.1f}s")
    finally:
        await MiniSdk.release()
    return results


def write_report(rows, play_results, ip):
    lines = ["# 军体拳动作包验证报告", "", f"- 机器人: {ip}", f"- 日期: {time.strftime('%Y-%m-%d %H:%M')}", "",
             "## 静态校验", "", "| 动作 | 名称 | 时长 | 帧数 | 往返一致 | 安全区间 | 步长 | 结果 |",
             "|---|---|---|---|---|---|---|---|"]
    for r in rows:
        bounds = "OK" if not r["out_of_bounds"] else f"越界 {r['out_of_bounds'][:2]}"
        steps = "OK" if not r.get("bad_steps") else f"超限 {r['bad_steps'][:2]}"
        lines.append(f"| {r['name']} | {r['title']} | {r['duration']/1000:.1f}s | {r['frames']} | "
                     f"{'是' if r['roundtrip'] else '否'} | {bounds} | {steps} | {'PASS' if r['ok'] else 'FAIL'} |")
    lines += ["", "## 真机播放", ""]
    if play_results is None:
        lines.append("未执行（--no-play）")
    else:
        lines += ["| 动作 | 结果 | 实测耗时 |", "|---|---|---|"]
        for p in play_results:
            lines.append(f"| {p['name']} | {'PASS' if p['ok'] else 'FAIL'} | {p['elapsed']}s |")
        passed = sum(1 for p in play_results if p["ok"])
        lines += ["", f"播放通过: {passed}/{len(play_results)}"]
    (HERE / "TEST_REPORT.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    ip = args[0] if args else "192.168.1.100"
    no_play = "--no-play" in sys.argv
    manifest = json.loads((HERE / "manifest.json").read_text(encoding="utf-8"))
    bounds = json.loads((HERE / "bounds.json").read_text(encoding="utf-8"))

    rows, static_ok = validate(manifest, bounds)
    print("\nstatic:", "PASS" if static_ok else "FAIL")

    play_results = None
    if not no_play:
        for item in manifest:
            subprocess.run([ADB, "-s", SERIAL, "push", str(HERE / "actions" / f"{item['name']}.ubx"),
                            f"/sdcard/customize/actions/{item['name']}.ubx"],
                           check=True, stdout=subprocess.DEVNULL)
        print("\npushed", len(manifest), "actions")
        play_results = asyncio.run(play_all(manifest, ip))

    write_report(rows, play_results, ip)
    print("\nreport:", HERE / "TEST_REPORT.md")
    return 0 if static_ok and (play_results is None or all(p["ok"] for p in play_results)) else 1


if __name__ == "__main__":
    sys.exit(main())
