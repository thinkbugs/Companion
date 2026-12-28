#!/usr/bin/env python3
import json
import os
import subprocess
import sys
import time
import urllib.request

BASE = 'http://192.168.1.100:8081'
TOKEN = 'local-dev-token'
ADB = os.environ.get('ADB', 'D:/AndroidSdk/platform-tools/adb.exe')
SERIAL = os.environ.get('PHONE_SERIAL', '2c0813eb')
REMOTE_DIR = '/sdcard/Download'
FILES = {
    'wake2': 'tts_wake2.wav',
    'hello': 'tts_hello.wav',
    'common': 'tts_common.wav',
    'service': 'tts_service.wav',
    'weather': 'tts_weather.wav',
    'stop': 'tts_stop.wav',
}


def get(path, timeout=5):
    sep = '&' if '?' in path else '?'
    url = BASE + path + sep + 't=' + TOKEN
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return json.loads(r.read().decode('utf-8'))
    except Exception as e:
        return {'_error': str(e)}


def post(path, timeout=8):
    sep = '&' if '?' in path else '?'
    url = BASE + path + sep + 't=' + TOKEN
    req = urllib.request.Request(url, data=b'', method='POST')
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode('utf-8'))
    except Exception as e:
        return {'_error': str(e)}


def snap():
    h = get('/api/health')
    st = get('/api/status')
    return {
        't': round(time.time(), 3),
        'speaking': h.get('speaking'),
        'wakeCount': h.get('wakeCount'),
        'realtime': h.get('realtime'),
        'sdk': h.get('sdk'),
        'muted': h.get('muted'),
        'privacy': h.get('privacy'),
        'gestureCount': h.get('gestureCount'),
        'expressionCount': h.get('expressionCount'),
        'lastGesture': h.get('lastGesture'),
        'caption': st.get('caption'),
        'status': st.get('status'),
        'battery': h.get('battery'),
    }


def adb(args, timeout=20):
    env = dict(os.environ)
    env['MSYS_NO_PATHCONV'] = '1'
    p = subprocess.run([ADB, '-s', SERIAL] + args, capture_output=True, text=True, timeout=timeout, env=env)
    return p.returncode, (p.stdout or '').strip(), (p.stderr or '').strip()


def phone_ready():
    adb(['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'], timeout=8)
    adb(['shell', 'wm', 'dismiss-keyguard'], timeout=8)


def play(key):
    name = FILES[key]
    uri = 'file://' + REMOTE_DIR + '/' + name
    t0 = time.time()
    rc, out, err = adb(['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', uri, '-t', 'audio/wav'], timeout=20)
    t1 = time.time()
    return {'key': key, 'file': name, 'rc': rc, 'durMs': round((t1 - t0) * 1000), 't0': round(t0, 3), 't1': round(t1, 3),
            'out': out[:160], 'err': err[:120]}


def changed(prev, s):
    if not prev:
        return True
    return (s['caption'] != prev.get('caption') or s['speaking'] != prev.get('speaking')
            or s['gestureCount'] != prev.get('gestureCount') or s['expressionCount'] != prev.get('expressionCount'))


def wait_quiet(need_s=3.0, timeout=30.0, timeline=None):
    t0 = time.time()
    quiet_since = None
    last = None
    while time.time() - t0 < timeout:
        s = snap()
        if timeline is not None and changed(timeline[-1] if timeline else None, s):
            timeline.append(s)
        cap = s.get('caption')
        if not s.get('speaking') and cap == last:
            if quiet_since is None:
                quiet_since = time.time()
            if time.time() - quiet_since >= need_s:
                return True, s
        else:
            quiet_since = None
        last = cap
        time.sleep(0.3)
    return False, snap()


def wait_until(pred, timeout, timeline=None, interval=0.25):
    t0 = time.time()
    while time.time() - t0 < timeout:
        s = snap()
        if timeline is not None and changed(timeline[-1] if timeline else None, s):
            timeline.append(s)
        if pred(s):
            return True, s
        time.sleep(interval)
    return False, snap()


def wake_and_settle():
    wait_quiet(3.0, 30.0)
    pre = snap()
    tl = []
    wp = play('wake2')
    ok, ws = wait_until(lambda s: isinstance(s.get('wakeCount'), int) and isinstance(pre.get('wakeCount'), int)
                        and s['wakeCount'] > pre['wakeCount'], 15, tl)
    if not ok:
        wp = play('wake2')
        ok, ws = wait_until(lambda s: isinstance(s.get('wakeCount'), int) and isinstance(pre.get('wakeCount'), int)
                            and s['wakeCount'] > pre['wakeCount'], 15, tl)
    # wait ack + greeting quiet for 6s
    quiet, end = wait_quiet(6.0, 35.0, tl)
    return {'pre': pre, 'play': wp, 'woke': ok, 'wakeCountBefore': pre.get('wakeCount'),
            'wakeCountAfter': end.get('wakeCount'), 'quiet': quiet, 'end': end,
            'gesture_delta': {'actions': (end.get('gestureCount') or 0) - (pre.get('gestureCount') or 0),
                              'expressions': (end.get('expressionCount') or 0) - (pre.get('expressionCount') or 0),
                              'lastGesture': end.get('lastGesture')},
            'samples': tl}


def ask(key, timeout=55.0):
    pre = snap()
    tl = [pre]
    qp = play(key)
    heard_caption = ''
    reply_captions = []
    first_reply_t = None
    first_speech_t = None
    saw_speaking = False
    quiet_since = None
    deadline = time.time() + timeout
    while time.time() < deadline:
        s = snap()
        if changed(tl[-1], s):
            tl.append(s)
        cap = s.get('caption') or ''
        if cap.startswith('你说：') and cap != pre.get('caption') and not heard_caption:
            heard_caption = cap
        if cap.startswith('云班长：') and cap != pre.get('caption'):
            if cap not in reply_captions:
                reply_captions.append(cap)
                if first_reply_t is None:
                    first_reply_t = time.time()
        if s.get('speaking'):
            saw_speaking = True
            if first_speech_t is None:
                first_speech_t = time.time()
            quiet_since = None
        else:
            if saw_speaking and quiet_since is None:
                quiet_since = time.time()
            if saw_speaking and quiet_since and time.time() - quiet_since >= 1.8:
                break
        time.sleep(0.2)
    end = snap()
    tl.append(end)
    final_reply = reply_captions[-1] if reply_captions else ''
    return {
        'pre': pre, 'play': qp, 'heard_caption': heard_caption, 'reply_captions': reply_captions,
        'reply_caption': final_reply,
        'first_speech_latency_ms': round((first_speech_t - qp['t1']) * 1000, 1) if first_speech_t else None,
        'first_reply_caption_latency_ms': round((first_reply_t - qp['t1']) * 1000, 1) if first_reply_t else None,
        'gesture_delta': {'actions': (end.get('gestureCount') or 0) - (pre.get('gestureCount') or 0),
                          'expressions': (end.get('expressionCount') or 0) - (pre.get('expressionCount') or 0),
                          'lastGesture': end.get('lastGesture')},
        'timeline': tl, 'final': end,
    }


def main():
    out = {'version': get('/api/health').get('version')}
    post('/api/realtime?on=0')
    post('/api/silence?on=0')
    phone_ready()
    time.sleep(1.0)
    wait_quiet(3.0, 30.0)
    out['baseline'] = snap()
    out['wake1'] = wake_and_settle()
    out['q_service'] = ask('service')
    time.sleep(1.0)
    out['q_followup_weather'] = ask('weather')
    time.sleep(1.0)
    out['wake2_hello'] = wake_and_settle()
    out['q_hello'] = ask('hello')
    out['final'] = snap()
    return out


def brief_wake(x):
    if not x:
        return None
    return {'woke': x.get('woke'), 'wakeCountBefore': x.get('wakeCountBefore'), 'wakeCountAfter': x.get('wakeCountAfter'),
            'quiet': x.get('quiet'), 'gesture_delta': x.get('gesture_delta'), 'end_caption': (x.get('end') or {}).get('caption')}


def brief_q(x):
    if not x:
        return None
    return {'play': x.get('play', {}).get('durMs'), 'heard': x.get('heard_caption'), 'reply': x.get('reply_caption'),
            'lat_first_speech_ms': x.get('first_speech_latency_ms'),
            'lat_reply_caption_ms': x.get('first_reply_caption_latency_ms'),
            'gesture_delta': x.get('gesture_delta')}


if __name__ == '__main__':
    r = main()
    out_path = sys.argv[1] if len(sys.argv) > 1 else 'phone_voice_track_out.json'
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump(r, f, ensure_ascii=False, indent=2)
    print(json.dumps({
        'version': r.get('version'),
        'baseline': {k: r['baseline'].get(k) for k in ('wakeCount', 'speaking', 'realtime', 'muted', 'privacy', 'sdk')},
        'wake1': brief_wake(r.get('wake1')),
        'q_service': brief_q(r.get('q_service')),
        'q_followup_weather': brief_q(r.get('q_followup_weather')),
        'wake2_hello': brief_wake(r.get('wake2_hello')),
        'q_hello': brief_q(r.get('q_hello')),
    }, ensure_ascii=False, indent=2))
