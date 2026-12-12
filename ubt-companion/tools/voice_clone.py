#!/usr/bin/env python3
"""Create a Qwen-Audio cloned voice from a local sample (no third-party deps).

Env:
  DASHSCOPE_API_KEY   required, never printed
  DASHSCOPE_WORKSPACE required, business workspace id
  VOICE_PREFIX        optional, default "yunbanzhang"
  TARGET_MODEL        optional, default qwen-audio-3.1-tts-plus

Usage:
  python tools/voice_clone.py path/to/sample.wav
  python tools/voice_clone.py https://public/sample.wav
"""
import base64
import json
import mimetypes
import os
import sys
import urllib.request


def main() -> int:
    key = os.environ.get("DASHSCOPE_API_KEY", "").strip()
    workspace = os.environ.get("DASHSCOPE_WORKSPACE", "").strip()
    if not key or not workspace:
        print("missing DASHSCOPE_API_KEY / DASHSCOPE_WORKSPACE", file=sys.stderr)
        return 2
    if len(sys.argv) < 2:
        print("usage: voice_clone.py <sample.wav|https-url>", file=sys.stderr)
        return 2
    audio = sys.argv[1]
    if not audio.startswith("http"):
        with open(audio, "rb") as f:
            raw = f.read()
        mime = mimetypes.guess_type(audio)[0] or "audio/wav"
        audio = "data:%s;base64,%s" % (mime, base64.b64encode(raw).decode("ascii"))
    body = {
        "model": "voice-enrollment",
        "input": {
            "action": "create_voice",
            "target_model": os.environ.get("TARGET_MODEL", "qwen-audio-3.1-tts-plus"),
            "prefix": os.environ.get("VOICE_PREFIX", "yunbanzhang"),
            "audio": audio,
            "language_hints": ["zh"],
            "enable_volume_normalization": "false",
        },
    }
    url = ("https://%s.cn-beijing.maas.aliyuncs.com"
           "/api/v1/services/audio/tts/customization" % workspace)
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        print("HTTP %s: %s" % (e.code, e.read().decode("utf-8", "ignore")), file=sys.stderr)
        return 1
    out = data.get("output") or {}
    voice_id = out.get("voice_id") or out.get("voice") or ""
    print(json.dumps({"voice_id": voice_id, "output": out}, ensure_ascii=False, indent=2))
    if not voice_id:
        return 1
    print("\nNext: publish voice.voice_name=%s to the robot config." % voice_id)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
