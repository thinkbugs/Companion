'use strict';

const pb = require('./protobuf');
const log = require('../logger');

let seq = 1;

class SdkError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code || 'sdk_error';
  }
}

class SdkClient {
  constructor(ip, port = 8800) {
    this.ip = ip;
    this.port = port;
  }

  get url() {
    return `ws://${this.ip}:${this.port}`;
  }

  request(command, bodyBuf, parser, timeout = 8000) {
    const id = String(seq++);
    return new Promise((resolve, reject) => {
      let settled = false;
      let opened = false;
      let ws;
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { if (ws) ws.close(); } catch { /* ignore */ }
        if (err) reject(err); else resolve(value);
      };
      const timer = setTimeout(() => finish(new SdkError(`机器人 SDK 应答超时（${timeout}ms）`, 'sdk_timeout')), timeout);
      try {
        ws = new WebSocket(this.url);
      } catch (e) {
        finish(new SdkError(`SDK 连接失败：${e.message}`, 'sdk_offline'));
        return;
      }
      ws.addEventListener('open', () => {
        opened = true;
        try {
          ws.send(pb.encodeBase64(pb.encodeMessage({ id, command, target: 0 }, bodyBuf)));
        } catch (e) {
          finish(new SdkError(e.message, 'sdk_error'));
        }
      });
      ws.addEventListener('message', (ev) => {
        try {
          const raw = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8');
          const msg = pb.decodeMessage(pb.decodeBase64(raw));
          if (msg.header.id && msg.header.id !== id) return;
          finish(null, parser ? parser(msg.body) : msg.body);
        } catch (e) {
          finish(new SdkError(`SDK 应答解析失败：${e.message}`, 'sdk_bad_response'));
        }
      });
      ws.addEventListener('error', () => {
        finish(new SdkError(opened ? 'SDK 连接中断' : `SDK 服务未启动（${this.ip}:${this.port}）`, opened ? 'sdk_error' : 'sdk_offline'));
      });
      ws.addEventListener('close', () => { if (!settled) finish(new SdkError('SDK 连接已关闭', opened ? 'sdk_error' : 'sdk_offline')); });
    });
  }

  async enterProgram(waitMs = 6500) {
    const res = await this.request(pb.CMD.GET_VERSION, pb.body.empty(), pb.parseBoolResponse, 10000);
    await new Promise((r) => setTimeout(r, waitMs));
    return res;
  }

  async probe() {
    try {
      await this.request(pb.CMD.GET_VERSION, pb.body.empty(), null, 3500);
      return true;
    } catch (e) {
      log.warn(`SDK 探测失败 ${this.ip}:${this.port} ${e.code} ${e.message}`);
      return false;
    }
  }

  speakNative(text) {
    return this.request(pb.CMD.PLAY_TTS, pb.body.tts(text, 1), pb.parseBoolResponse, 12000);
  }

  stopTTS() {
    return this.request(pb.CMD.PLAY_TTS, pb.body.tts('', 0), pb.parseBoolResponse, 6000);
  }

  playUrl(url, volume = 1) {
    return this.request(pb.CMD.PLAY_AUDIO, pb.body.speakUrl(url, volume), pb.parseBoolResponse, 12000);
  }

  stopAudio() {
    return this.request(pb.CMD.STOP_AUDIO, pb.body.empty(), pb.parseBoolResponse, 6000);
  }

  action(name) {
    return this.request(pb.CMD.PLAY_ACTION, pb.body.action(name), pb.parseBoolResponse, 10000);
  }

  customAction(name) {
    return this.request(pb.CMD.PLAY_CUSTOM_ACTION, pb.body.customAction(name), pb.parseBoolResponse, 10000);
  }

  stopAction() {
    return this.request(pb.CMD.STOP_ACTION, pb.body.empty(), pb.parseBoolResponse, 6000);
  }

  expression(name) {
    return this.request(pb.CMD.PLAY_EXPRESSION, pb.body.expression(name), pb.parseBoolResponse, 8000);
  }

  behavior(name) {
    return this.request(pb.CMD.CONTROL_BEHAVIOR, pb.body.behavior(name, 1), pb.parseBoolResponse, 10000);
  }

  volume(value) {
    return this.request(pb.CMD.CHANGE_VOLUME, pb.body.volume(value), pb.parseBoolResponse, 6000);
  }

  speech(timeLimitMs) {
    const t = Math.max(2000, Number(timeLimitMs) || 8000);
    return this.request(pb.CMD.SPEECH_RECOGNISE, pb.body.speech(t), pb.parseSpeechResponse, t + 12000);
  }

  faceDetect(timeoutMs) {
    return this.request(pb.CMD.FACE_DETECT, pb.body.faceDetect(timeoutMs), pb.parseFaceCount, 12000);
  }

  faceRecognise(timeoutMs) {
    return this.request(pb.CMD.FACE_RECOGNISE_TASK, pb.body.faceDetect(timeoutMs), pb.parseFaceRecognise, 12000);
  }
}

module.exports = { SdkClient, SdkError };

if (require.main === module) {
  const ip = process.argv[2] || '192.168.1.100';
  const port = Number(process.argv[3]) || 8800;
  const sdk = new SdkClient(ip, port);
  sdk.probe().then((ok) => { console.log('sdk online:', ok); process.exit(ok ? 0 : 1); });
}
