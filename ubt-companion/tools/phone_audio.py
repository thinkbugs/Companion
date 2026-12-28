#!/usr/bin/env python3
"""Play the pre-pushed TTS WAV files on the USB-connected OnePlus phone.

Files on phone (pushed by main control):
  /sdcard/Download/tts_wake.wav   -> "云班长"
  /sdcard/Download/tts_hello.wav  -> "云班长你好，请问社保怎么办理"

Safety: --play is DRY-RUN unless --execute is given, so nothing is audible by
accident (a loud tts_wake.wav would wake the robot during other tests).
Keep phone playback serial with the robot audio path.

Usage (from Git Bash; MSYS_NO_PATHCONV avoids /sdcard path rewriting):
  MSYS_NO_PATHCONV=1 python tools/phone_audio.py --list
  MSYS_NO_PATHCONV=1 python tools/phone_audio.py --play wake
  MSYS_NO_PATHCONV=1 python tools/phone_audio.py --play hello --execute
  MSYS_NO_PATHCONV=1 python tools/phone_audio.py --stop --execute

Env: ADB (default D:/AndroidSdk/platform-tools/adb.exe), PHONE_SERIAL (default 2c0813eb).
"""
import argparse
import os
import subprocess
import sys
import time
from urllib.parse import quote

ADB = os.environ.get("ADB", "D:/AndroidSdk/platform-tools/adb.exe")
SERIAL = os.environ.get("PHONE_SERIAL", "2c0813eb")
REMOTE_DIR = "/sdcard/Download"
FILES = {
    "wake": "tts_wake.wav",
    "hello": "tts_hello.wav",
    "wake2": "tts_wake2.wav",
    "weather": "tts_weather.wav",
    "weather2": "tts_weather2.wav",
    "common": "tts_common.wav",
    "service": "tts_service.wav",
    "stop": "tts_stop.wav",
    "hello2": "tts_hello2.wav",
    "wq_weather": "tts_wq_weather.wav",
    "wq_common": "tts_wq_common.wav",
    "wq_service": "tts_wq_service.wav",
    "service2": "tts_service2.wav",
}
# wake2 is proven with generic VIEW on file:// (main control: wakeCount 4->5).
RAW_FILE_KEYS = ("wake2",)


def adb(args, timeout=20, print_only=False):
    cmd = [ADB, "-s", SERIAL] + args
    shifted = "[ADB] " + " ".join(args)
    if print_only:
        print("DRY-RUN:", shifted)
        return 0, "", ""
    env = dict(os.environ)
    env["MSYS_NO_PATHCONV"] = "1"
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env)
        return p.returncode, (p.stdout or "").strip(), (p.stderr or "").strip()
    except Exception as e:
        return 1, "", str(e)


def ensure_online():
    rc, out, err = adb(["get-state"], timeout=10)
    if rc == 0 and out.strip() == "device":
        print("phone %s online" % SERIAL)
        return True
    print("phone %s NOT online (rc=%s out=%s err=%s)" % (SERIAL, rc, out, err))
    return False


def list_files():
    ok = ensure_online()
    if not ok:
        return False
    paths = [REMOTE_DIR + "/" + FILES[k] for k in FILES]
    rc, out, err = adb(["shell", "ls", "-l"] + paths, timeout=15)
    print("ls rc=%s" % rc)
    print(out if out else "(no stdout)")
    if err:
        print("stderr:", err)
    return rc == 0 and all(FILES[k] in out for k in FILES)


def set_volume(level):
    # Android 7: `media volume`; newer: `cmd media_session volume`; try both, warn only.
    lvl = max(0, min(15, level))
    for args in (["shell", "cmd", "media_session", "volume", "--stream", "3", "--set", str(lvl)],
                 ["shell", "media", "volume", "--stream", "3", "--set", str(lvl)]):
        rc, out, err = adb(args, timeout=10)
        if rc == 0:
            print("volume set to %d/15" % lvl)
            return True
    print("WARN: could not set phone media volume; keep phone volume manually controlled")
    return False


def resolve_uri(remote, print_only=False):
    """Prefer MediaStore content:// URI (Android 13 blocks file:// for other apps)."""
    name = remote.rsplit("/", 1)[-1]
    if print_only:
        return "content://media/external/audio/media/<id-for-%s>" % name
    # Single remote-shell string so the --where quoting survives adb shell.
    cmd = ("content query --uri content://media/external/audio/media "
           "--projection _id:_display_name --where \"_display_name='%s'\"" % name)
    rc, out, err = adb(["shell", cmd], timeout=10)
    if rc == 0 and out:
        for line in out.splitlines():
            if name in line and "_id=" in line:
                mid = line.split("_id=", 1)[1].split()[0].strip().rstrip(",")
                if mid.isdigit():
                    return "content://media/external/audio/media/" + mid
    return "file://" + quote(remote)


def resolve_files():
    if not ensure_online():
        return False
    ok = True
    for k in ("wake", "hello"):
        uri = resolve_uri(REMOTE_DIR + "/" + FILES[k])
        print("%s -> %s" % (k, uri))
        if not uri.startswith("content://"):
            ok = False
    print("wake2 -> file://%s/%s" % (REMOTE_DIR, FILES["wake2"]))
    return ok


def play(key, execute, volume, player):
    if key == "all":
        keys = ["wake", "hello"]
    else:
        keys = [key]
    if not ensure_online():
        return False
    if execute and volume is not None:
        set_volume(volume)
    ok = True
    for k in keys:
        remote = REMOTE_DIR + "/" + FILES[k]
        # Main-control verified recipe: generic VIEW + file:// + audio/wav.
        # content:// playback was silent for tts_hello during the 2026-12-15 soak.
        uri = "file://" + quote(remote)
        mime = "audio/wav"
        args = ["shell", "am", "start", "-a", "android.intent.action.VIEW",
                "-d", uri, "-t", mime]
        if player:
            args += ["-p", player]
        rc, out, err = adb(args, timeout=20, print_only=not execute)
        if not execute:
            print("  (%s = %s -> %s, %s)" % (k, FILES[k], uri, mime))
            continue
        print("play %s uri=%s mime=%s rc=%s out=%s err=%s"
              % (k, uri, mime, rc, out[:120], err[:160]))
        if rc != 0:
            ok = False
        if len(keys) > 1:
            time.sleep(8)
    if not execute:
        print("DRY-RUN only; add --execute when the audio window is scheduled.")
    return ok


def stop_playback(execute):
    if not ensure_online():
        return False
    ok = True
    for keycode in (86, 127):  # MEDIA_STOP, MEDIA_PAUSE
        rc, out, err = adb(["shell", "input", "keyevent", str(keycode)], timeout=10,
                           print_only=not execute)
        if execute and rc != 0:
            ok = False
    if not execute:
        print("DRY-RUN only; add --execute to stop phone playback.")
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--list", action="store_true", help="list device + WAV files (read-only)")
    ap.add_argument("--resolve", action="store_true", help="resolve MediaStore content URIs (read-only)")
    ap.add_argument("--play", choices=list(FILES.keys()) + ["all"], help="play a pushed WAV (dry-run unless --execute)")
    ap.add_argument("--stop", action="store_true", help="send MEDIA_STOP/PAUSE (dry-run unless --execute)")
    ap.add_argument("--execute", action="store_true", help="really trigger phone audio")
    ap.add_argument("--volume", type=int, default=None, help="optional phone media volume 0-15 before playing")
    ap.add_argument("--player", default=None, help="optional package override for the VIEW intent")
    args = ap.parse_args()
    if not (args.list or args.resolve or args.play or args.stop):
        ap.print_help()
        return 0
    ok = True
    if args.list:
        ok &= list_files()
    if args.resolve:
        ok &= resolve_files()
    if args.play:
        ok &= play(args.play, args.execute, args.volume, args.player)
    if args.stop:
        ok &= stop_playback(args.execute)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
