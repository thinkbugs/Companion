"""Build 7 ceremony action packs (.ubx) using UBTech-validated joint ranges."""
import json
import pathlib
import struct
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import ubxlib  # noqa: E402
import ubxwrite  # noqa: E402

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
SALUTE = pose({1: 60, 2: 150, 3: 118, 4: 104, 12: 124, 14: 114})
FIST = pose({1: 105, 2: 148, 3: 150, 4: 148, 12: 122, 14: 112})
HAND = pose({1: 132, 2: 95, 3: 96, 4: 120, 14: 118})
WELCOME = pose({1: 96, 2: 142, 3: 146, 4: 142, 12: 124, 14: 110})
WAVE_UP = pose({1: 52, 2: 150, 3: 96, 4: 120, 13: 132})
WAVE_DOWN = pose({1: 52, 2: 118, 3: 96, 4: 120, 13: 108})
CLAP_IN = pose({1: 110, 2: 80, 3: 132, 4: 80, 12: 122})
CLAP_OUT = pose({1: 112, 2: 112, 3: 130, 4: 112, 12: 122})
BOW = pose({14: 148, 12: 118, 1: 148, 3: 92})

FORMS = [
    ("cer_salute", "军礼", [(NEUTRAL, 8, 2), (SALUTE, 10, 16), (NEUTRAL, 10, 4)]),
    ("cer_fist_palm", "抱拳", [(NEUTRAL, 8, 2), (FIST, 10, 14), (NEUTRAL, 10, 4)]),
    ("cer_handshake", "握手示意", [(NEUTRAL, 8, 2), (HAND, 10, 10), (NEUTRAL, 10, 4)]),
    ("cer_welcome", "迎宾", [(NEUTRAL, 8, 2), (WELCOME, 10, 12), (NEUTRAL, 10, 4)]),
    ("cer_wave", "挥手", [
        (NEUTRAL, 8, 2), (WAVE_UP, 8, 4), (WAVE_DOWN, 6, 2),
        (WAVE_UP, 6, 2), (WAVE_DOWN, 6, 2), (WAVE_UP, 6, 2),
        (WAVE_DOWN, 6, 2), (NEUTRAL, 10, 4)]),
    ("cer_clap", "鼓掌", [
        (NEUTRAL, 8, 2), (CLAP_IN, 6, 2), (CLAP_OUT, 5, 1),
        (CLAP_IN, 5, 1), (CLAP_OUT, 5, 1), (CLAP_IN, 5, 1),
        (CLAP_OUT, 5, 1), (NEUTRAL, 10, 4)]),
    ("cer_bow", "鞠躬", [(NEUTRAL, 8, 2), (BOW, 12, 16), (NEUTRAL, 10, 4)]),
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
    out_path.write_bytes(ubxwrite.serialize(flow))
    ubxlib.parse(str(out_path))
    return total


def main():
    out_dir = HERE / "actions"
    out_dir.mkdir(exist_ok=True)
    manifest = []
    for name, title, seq in FORMS:
        spec = [{"run": max(6, int(round(r * 1.6))), "halt": int(round(h * 1.2)),
                 "motors": {k: v for k, v in p.items() if v != BASE}} for p, r, h in seq]
        total = build_action(spec, out_dir / f"{name}.ubx")
        manifest.append({"name": name, "title": title, "frames": len(spec), "ms": total * 100})
    (HERE / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print("built", len(manifest), "actions")


if __name__ == "__main__":
    main()
