"""Build an Alpha Mini .ubx action from a small JSON spec.

Spec:
{
  "template": "templates/011.ubx",
  "frames": [
    {"run": 5,  "halt": 3, "motors": {"1": 132, "2": 132}},
    {"run": 10, "halt": 5, "motors": {"1": 108, "2": 108}},
    {"run": 8,  "halt": 0}
  ]
}

Motor values are the robot's 0-240 joint units (120 is upright);
unspecified motors stay at 120. Time units are 100 ms.

Usage: python build_action.py spec.json out.ubx
"""
import json
import pathlib
import struct
import sys

import ubxlib
import ubxwrite

BASE = 120


def build(spec):
    template = pathlib.Path(spec.get("template", "templates/011.ubx"))
    flow = ubxlib.parse(str(template))
    layer = flow["pages"][0]["blocks"][0]["layer"]
    group = layer["layers"][0]["groups"][0]

    frames = []
    total = 0
    for idx, item in enumerate(spec["frames"], start=1):
        run = int(item["run"])
        halt = int(item.get("halt", 0))
        total += run + halt
        motors = {int(k): int(v) for k, v in item.get("motors", {}).items()}
        extra = b"".join(struct.pack("<ii", i, motors.get(i, BASE)) for i in range(1, 15)) + b"\x00\x00\x00\x00"
        frames.append(dict(id=idx, run_time=run, halt_time=halt, desc=b"\x00" * 60,
                           raw_extra=extra, motors=[], ftype=1))

    group["frames"] = frames
    group["start"] = 0
    group["end"] = total
    group["desc"] = b"\x00" * 60
    layer["time"]["time"] = total
    return ubxwrite.serialize(flow), total


def main():
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    spec = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"))
    data, total = build(spec)
    pathlib.Path(sys.argv[2]).write_bytes(data)
    ubxlib.parse(sys.argv[2])  # validate by re-parsing
    print(f"wrote {sys.argv[2]} ({len(data)} bytes, {total * 100} ms, {len(spec['frames'])} frames)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
