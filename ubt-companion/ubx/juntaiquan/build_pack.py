"""Generate the full-length JunTiQuan (军体拳第一套) action pack (v2).

Stances are taken verbatim from official actions so the robot uses poses
UBTech already validated:
  028 右弓步 -> BOW legs   031 蹲 -> HORSE legs
  018/019 抬腿 -> KICK legs 011 假装飞 -> LEAN pose
Joint map: 1/2 right arm, 3/4 left arm, 5-7 right leg, 8-10 left leg,
11 head roll, 12 head pitch, 13 head yaw, 14 waist.
Values 0-240 (120 upright), time unit 100 ms.

Usage: python build_pack.py
"""
import json
import pathlib
import struct
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import ubxlib
import ubxwrite

HERE = pathlib.Path(__file__).resolve().parent
TEMPLATE = HERE.parent / "templates" / "011.ubx"
BASE = 120
REST = {1: 150, 2: 120, 3: 90, 4: 120}


def M(*ds):
    out = {}
    for d in ds:
        out.update(d)
    return out


def pose(d=None):
    p = {i: BASE for i in range(1, 15)}
    p.update(REST)
    p.update(d or {})
    return p


NEUTRAL = pose()
GUARD = pose({1: 122, 2: 136, 3: 118, 4: 104, 14: 116})
SALUTE = pose({1: 102, 2: 150, 3: 138, 4: 90, 12: 128, 14: 112})

BOW_LEGS = {5: 164, 6: 167, 7: 112, 8: 176, 9: 170, 10: 128}
HORSE_LEGS = {5: 84, 6: 88, 8: 156, 9: 152}
PREP_LEGS = {5: 76, 6: 80, 8: 180, 9: 176}
LOW_LEGS = {5: 95, 6: 99, 8: 150, 9: 146, 10: 126}
KICK_R_LEGS = {5: 200, 6: 204, 7: 110, 10: 131}
KICK_L_LEGS = {7: 130, 8: 85, 9: 120, 10: 109}
LOW_R_LEGS = {5: 148, 6: 142}
LOW_L_LEGS = {8: 92, 9: 98}

BOW = pose(BOW_LEGS)
HORSE = pose(HORSE_LEGS)
PREP = pose(PREP_LEGS)
LOW = pose(LOW_LEGS)
KICK_R = pose(M(KICK_R_LEGS, {1: 62, 3: 178}))
KICK_L = pose(M(KICK_L_LEGS, {1: 62, 3: 178}))

PUNCH_R = pose(M(BOW_LEGS, {1: 94, 2: 140, 3: 115, 4: 135, 13: 112, 14: 136}))
PUNCH_L = pose(M(BOW_LEGS, {1: 125, 2: 100, 3: 146, 4: 100, 13: 128, 14: 104}))
HEHA = pose(M(BOW_LEGS, {1: 94, 2: 70, 3: 233, 4: 100, 12: 130, 13: 97}))
CHOP_R = pose(M(HORSE_LEGS, {1: 115, 2: 148, 3: 126, 4: 92, 14: 130}))
HOOK = pose(M(HORSE_LEGS, {1: 122, 2: 145, 3: 118, 4: 95, 14: 128}))
CROSS = pose(M(HORSE_LEGS, {1: 108, 2: 146, 3: 132, 4: 94, 12: 122}))
BLOCK = pose(M(HORSE_LEGS, {1: 70, 2: 120, 3: 170, 4: 120, 12: 118}))
SIDE = pose(M(HORSE_LEGS, {1: 120, 2: 148, 3: 120, 4: 90, 14: 132}))
PUSH = pose(M(BOW_LEGS, {1: 96, 2: 150, 3: 144, 4: 90, 14: 130, 12: 124}))
ELBOW = pose(M(BOW_LEGS, {1: 110, 2: 135, 3: 120, 4: 110, 14: 130}))
TURN = pose(M(HORSE_LEGS, {13: 135, 14: 132, 1: 140, 2: 96, 3: 100, 4: 144}))
LOW_R = pose(M(BOW_LEGS, M(LOW_R_LEGS, {1: 100, 2: 140, 3: 140, 4: 100, 14: 128})))
LOW_L = pose(M(HORSE_LEGS, M(LOW_L_LEGS, {1: 100, 2: 140, 3: 140, 4: 100, 14: 112})))
BEND = pose(M(BOW_LEGS, {1: 120, 2: 112, 3: 120, 4: 128, 14: 102, 12: 130}))
LEAN = pose({1: 218, 2: 170, 3: 26, 4: 70, 5: 95, 6: 89, 8: 145, 9: 150, 10: 122,
             11: 121, 12: 130, 14: 120})
SWEEP = pose(M(LOW_LEGS, {1: 140, 2: 110, 3: 150, 4: 95, 14: 110}))
CLINCH = pose(M(BOW_LEGS, {1: 108, 2: 128, 3: 132, 4: 112, 12: 126, 14: 134}))
STEP = pose(M(BOW_LEGS, {1: 130, 2: 120, 3: 110, 4: 120, 14: 120}))
CHOP_BOW = pose(M(BOW_LEGS, {1: 112, 2: 162, 3: 128, 4: 78, 14: 142}))
KNEE = pose(M(KICK_R_LEGS, {1: 118, 2: 132, 3: 122, 4: 108}))


TIME_SCALE = 1.6


def frames(seq):
    out = []
    for p, run, halt in seq:
        out.append({"run": max(6, int(round(run * TIME_SCALE))),
                    "halt": int(round(halt * 1.2)),
                    "motors": {k: v for k, v in p.items() if v != BASE}})
    return out


FORMS = [
    ("jq_start", "军体拳第一套起势", [
        (NEUTRAL, 8, 2), (GUARD, 10, 4), (PREP, 12, 8)]),
    ("jq_01", "弓步冲拳", [
        (PREP, 6, 2), (BOW, 10, 4), (PUNCH_R, 6, 8), (PUNCH_R, 4, 4), (BOW, 8, 2), (GUARD, 8, 4)]),
    ("jq_02", "穿喉弹踢", [
        (BOW, 6, 2), (PUNCH_L, 6, 4), (KICK_R, 6, 6), (PUNCH_L, 6, 2), (BOW, 8, 2), (GUARD, 8, 4)]),
    ("jq_03", "马步横打", [
        (GUARD, 6, 2), (HORSE, 12, 4), (CHOP_R, 6, 8), (HORSE, 10, 2), (GUARD, 8, 4)]),
    ("jq_04", "内拨下勾", [
        (HORSE, 10, 2), (CROSS, 6, 2), (HOOK, 8, 6), (HORSE, 10, 2), (GUARD, 8, 4)]),
    ("jq_05", "交错侧踹", [
        (HORSE, 10, 2), (CROSS, 6, 2), (KICK_L, 8, 6), (CROSS, 6, 2), (HORSE, 10, 2), (GUARD, 8, 4)]),
    ("jq_06", "外格横勾", [
        (HORSE, 10, 2), (BLOCK, 6, 2), (CHOP_R, 6, 6), (HORSE, 10, 2), (GUARD, 8, 4)]),
    ("jq_07", "反击勾踢", [
        (HORSE, 10, 2), (LOW_R, 8, 6), (HORSE, 8, 2), (GUARD, 8, 4)]),
    ("jq_08", "转身别臂", [
        (HORSE, 10, 2), (TURN, 10, 6), (TURN, 4, 4), (HORSE, 8, 2), (GUARD, 8, 4)]),
    ("jq_09", "虚步砍肋", [
        (GUARD, 6, 2), (BOW, 8, 2), (BEND, 8, 6), (CHOP_BOW, 6, 2), (BOW, 8, 2), (GUARD, 8, 4)]),
    ("jq_10", "弹裆顶肘", [
        (GUARD, 6, 2), (KNEE, 6, 4), (ELBOW, 8, 6), (BOW, 6, 2), (GUARD, 8, 4)]),
    ("jq_11", "反弹侧击", [
        (HORSE, 10, 2), (BLOCK, 6, 2), (SIDE, 8, 6), (HORSE, 10, 2), (GUARD, 8, 4)]),
    ("jq_12", "弓步靠掌", [
        (GUARD, 6, 2), (BOW, 8, 2), (PUSH, 8, 8), (PUSH, 4, 4), (BOW, 6, 2), (GUARD, 8, 4)]),
    ("jq_13", "上步砸肘", [
        (GUARD, 6, 2), (STEP, 6, 2), (CHOP_BOW, 8, 6), (BOW, 6, 2), (GUARD, 8, 4)]),
    ("jq_14", "仆步撩裆", [
        (GUARD, 6, 2), (LOW, 12, 4), (SWEEP, 8, 6), (LOW, 10, 2), (GUARD, 8, 4)]),
    ("jq_15", "挡击绊腿", [
        (HORSE, 10, 2), (BLOCK, 6, 2), (LOW_L, 8, 6), (HORSE, 10, 2), (GUARD, 8, 4)]),
    ("jq_16", "击腰锁喉", [
        (GUARD, 6, 2), (BOW, 6, 2), (PUNCH_R, 6, 4), (CLINCH, 8, 8), (BOW, 6, 2), (GUARD, 8, 4)]),
    ("jq_end", "收势", [
        (GUARD, 6, 2), (SALUTE, 10, 8), (NEUTRAL, 10, 4)]),
]


def build_action(spec_frames, out_path):
    flow = ubxlib.parse(str(TEMPLATE))
    layer = flow["pages"][0]["blocks"][0]["layer"]
    group = layer["layers"][0]["groups"][0]
    built = []
    total = 0
    for idx, item in enumerate(spec_frames, start=1):
        run = int(item["run"])
        halt = int(item["halt"])
        total += run + halt
        motors = {int(k): int(v) for k, v in item.get("motors", {}).items()}
        extra = b"".join(struct.pack("<ii", i, motors.get(i, BASE)) for i in range(1, 15)) + b"\x00\x00\x00\x00"
        built.append(dict(id=idx, run_time=run, halt_time=halt, desc=b"\x00" * 60,
                          raw_extra=extra, motors=[], ftype=1))
    group["frames"] = built
    group["start"] = 0
    group["end"] = total
    group["desc"] = b"\x00" * 60
    layer["time"]["time"] = total
    data = ubxwrite.serialize(flow)
    out_path.write_bytes(data)
    ubxlib.parse(str(out_path))
    return total


def main():
    out_dir = HERE / "actions"
    out_dir.mkdir(exist_ok=True)
    manifest = []
    merged = []
    for name, title, seq in FORMS:
        spec = frames(seq)
        total = build_action(spec, out_dir / f"{name}.ubx")
        manifest.append({"name": name, "title": title, "frames": len(spec), "ms": total * 100})
        mspec = [dict(f) for f in spec]
        mspec[-1]["halt"] += 18  # 2s standing rest without adding frames
        merged.extend(mspec)
    total = build_action(merged, out_dir / "juntaiquan_1.ubx")
    manifest.append({"name": "juntaiquan_1", "title": "军体拳第一套（完整合并版）", "frames": len(merged), "ms": total * 100})
    (HERE / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"built {len(manifest)} actions, merged {total * 100 / 1000:.1f} s")


if __name__ == "__main__":
    main()
