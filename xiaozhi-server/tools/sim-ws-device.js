'use strict';

// Simulates an AIControl/xiaozhi device over WebSocket so the full local
// pipeline (framing -> VAD -> ASR -> LLM -> TTS -> Opus audio) can be verified
// without the robot. Works with XIAOZHI_MOCK_PROVIDERS=1 for keyless testing.

const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const OpusScript = require('opusscript');
const { wavFromPcm16 } = require('../src/util');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.split('=').slice(1).join('=');
  return fallback;
}

const HOST = arg('host', '127.0.0.1');
const PORT = Number(arg('port', '8002'));
const VERSION = Number(arg('version', '3'));
const DURATION_MS = Number(arg('duration', '1200'));
const FRAME_MS = Number(arg('frame', '60'));
const FRAME_SAMPLES = Math.round(16000 * FRAME_MS / 1000);
const FRAME_BYTES = FRAME_SAMPLES * 2;
const WAV_IN = arg('wav', '');
const TAIL_MS = Number(arg('tail', '0'));
const HOLD_MS = Number(arg('hold', '0'));
const OUT = arg('out', `sim-tts-v${VERSION}.wav`);

const enc = new OpusScript(16000, 1, OpusScript.Application.VOIP);
const dec = new OpusScript(16000, 1);

function encodeFrame(version, opus, timestamp) {
  if (version === 2) {
    const h = Buffer.alloc(16);
    h.writeUInt16BE(2, 0);
    h.writeUInt16BE(0, 2);
    h.writeUInt32BE(0, 4);
    h.writeUInt32BE(timestamp >>> 0, 8);
    h.writeUInt32BE(opus.length, 12);
    return Buffer.concat([h, opus]);
  }
  if (version === 3) {
    const h = Buffer.alloc(4);
    h.writeUInt8(0, 0);
    h.writeUInt8(0, 1);
    h.writeUInt16BE(opus.length, 2);
    return Buffer.concat([h, opus]);
  }
  return opus;
}

function decodeFrame(version, data) {
  if (version === 2) {
    if (data.length < 16) return null;
    return { type: data.readUInt16BE(2), payload: data.subarray(16, 16 + data.readUInt32BE(12)) };
  }
  if (version === 3) {
    if (data.length < 4) return null;
    return { type: data.readUInt8(0), payload: data.subarray(4, 4 + data.readUInt16BE(2)) };
  }
  return { type: 0, payload: data };
}

function speechPcm() {
  if (WAV_IN) {
    const buf = fs.readFileSync(WAV_IN);
    const idx = buf.indexOf(Buffer.from('data'));
    if (idx < 0) throw new Error('WAV 缺少 data 段');
    return { rate: buf.readUInt32LE(24), pcm: buf.subarray(idx + 8) };
  }
  const samples = Math.round((DURATION_MS / 1000) * 16000);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const t = i / 16000;
    const wobble = 1 + 0.35 * Math.sin(2 * Math.PI * 3.1 * t);
    const v = Math.round(Math.sin(2 * Math.PI * 420 * t) * 5200 * wobble / 1.35);
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, v)), i * 2);
  }
  return { rate: 16000, pcm };
}

function resample16k(pcm, rate) {
  if (rate === 16000) return pcm;
  const n = Math.floor(pcm.length / 2);
  const outN = Math.floor(n * 16000 / rate);
  const out = Buffer.alloc(outN * 2);
  for (let i = 0; i < outN; i++) {
    const pos = i * rate / 16000;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, n - 1);
    const s0 = pcm.readInt16LE(i0 * 2);
    const s1 = pcm.readInt16LE(i1 * 2);
    out.writeInt16LE(Math.round(s0 + (s1 - s0) * (pos - i0)), i * 2);
  }
  return out;
}

function main() {
  const started = Date.now();
  const log = (...a) => console.log(`[${String(Date.now() - started).padStart(5)}ms]`, ...a);
  const mac = arg('mac', 'c5:71:81:19:ac:42');
  const token = arg('token', '');
  const url = `ws://${HOST}:${PORT}/xiaozhi/v1/`;
  log(`连接 ${url} version=${VERSION}`);
  const ws = new WebSocket(url, {
    headers: {
      'Device-Id': mac,
      'Client-Id': 'sim-' + Date.now(),
      'Protocol-Version': String(VERSION),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
  });

  let sessionId = '';
  let ttsChunks = [];
  let ttsStarted = false;
  let firstAudioAt = 0;
  let done = false;

  const finish = (code) => {
    if (done) return;
    done = true;
    try { ws.close(); } catch { /* ignore */ }
    if (ttsChunks.length) {
      const pcm = Buffer.concat(ttsChunks);
      fs.writeFileSync(path.resolve(OUT), wavFromPcm16(pcm, 16000));
      log(`TTS 音频已保存 ${path.resolve(OUT)} (${pcm.length} bytes, ${(pcm.length / 2 / 16000).toFixed(2)}s)`);
    } else {
      log('没有收到 TTS 音频');
    }
    setTimeout(() => process.exit(code), 100);
  };

  ws.on('open', () => {
    log('WS 已连接，发送 hello');
    ws.send(JSON.stringify({
      type: 'hello',
      version: VERSION,
      transport: 'websocket',
      features: { mcp: true },
      audio_params: { format: 'opus', sample_rate: 16000, channels: 1, frame_duration: FRAME_MS },
    }));
  });

  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      const frame = decodeFrame(VERSION, data);
      if (!frame || frame.type !== 0) return;
      const pcm = Buffer.from(dec.decode(frame.payload, 960));
      ttsChunks.push(pcm);
      if (!firstAudioAt) {
        firstAudioAt = Date.now() - started;
        log(`收到首帧 TTS 音频（${firstAudioAt}ms）`);
      }
      return;
    }
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (msg.session_id) sessionId = msg.session_id;

    if (msg.type === 'hello') {
      log(`服务器 hello session=${(msg.session_id || '').slice(0, 8)} audio=${JSON.stringify(msg.audio_params)}`);
      setTimeout(() => sendSpeech(), 150);
      return;
    }
    if (msg.type === 'goodbye') {
      log(`服务器 goodbye${msg.reason ? ' (' + msg.reason + ')' : ''}`);
      finish(0);
      return;
    }
    if (msg.type === 'stt') {
      log(`STT: ${JSON.stringify(msg.text)}`);
      return;
    }
    if (msg.type === 'llm') {
      log(`LLM emotion=${msg.emotion || ''}`);
      return;
    }
    if (msg.type === 'tts') {
      if (msg.state === 'start') { ttsStarted = true; log('TTS start'); }
      else if (msg.state === 'sentence_start') log(`TTS 句子: ${msg.text}`);
      else if (msg.state === 'stop') { log(`TTS stop，共 ${ttsChunks.length} 帧`); if (HOLD_MS > 0) { log(`保持连接 ${HOLD_MS}ms 以便测试管理台播报`); setTimeout(() => finish(0), HOLD_MS); } else finish(0); }
      return;
    }
    if (msg.type === 'mcp') {
      handleMcp(msg.payload);
      return;
    }
  });

  function sendJson(obj) {
    ws.send(JSON.stringify(Object.assign({ session_id: sessionId }, obj)));
  }

  function handleMcp(payload) {
    if (!payload) return;
    if (!payload.id && payload.method) return;
    if (payload.method === 'initialize') {
      sendJson({
        type: 'mcp',
        payload: {
          jsonrpc: '2.0',
          id: payload.id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'sim-device', version: '1.0.0' },
          },
        },
      });
      return;
    }
    if (payload.method === 'tools/list') {
      sendJson({
        type: 'mcp',
        payload: {
          jsonrpc: '2.0',
          id: payload.id,
          result: {
            tools: [{
              name: 'self.AIControl',
              description: '控制机器人动作：前进/后退/左转/右转/抬头/低头/转圈/停止',
              inputSchema: {
                type: 'object',
                properties: {
                  action_type: { type: 'integer', description: '1前进 2后退 3左转 4右转 5抬头 6低头 7左转圈 8右转圈 99停止' },
                  steps: { type: 'integer' },
                  speed: { type: 'integer' },
                },
                required: ['action_type'],
              },
            }],
          },
        },
      });
      return;
    }
    if (payload.method === 'tools/call') {
      log(`MCP 工具调用 ${payload.params && payload.params.name} ${JSON.stringify(payload.params && payload.params.arguments)}`);
      sendJson({
        type: 'mcp',
        payload: {
          jsonrpc: '2.0',
          id: payload.id,
          result: { content: [{ type: 'text', text: '{"ok":true,"action":"executed"}' }] },
        },
      });
    }
  }

  function sendSpeech() {
    const { rate, pcm } = speechPcm();
    const pcm16 = resample16k(pcm, rate);
    sendJson({ type: 'listen', state: 'start', mode: 'auto' });
    log(`发送语音 ${(pcm16.length / 2 / 16000).toFixed(2)}s`);
    let ts = 0;
    for (let off = 0; off < pcm16.length; off += FRAME_BYTES) {
      const slice = pcm16.subarray(off, Math.min(off + FRAME_BYTES, pcm16.length));
      const padded = Buffer.alloc(FRAME_BYTES);
      slice.copy(padded);
      const opus = Buffer.from(enc.encode(padded, FRAME_SAMPLES));
      ws.send(encodeFrame(VERSION, opus, ts = (ts + FRAME_MS) >>> 0), { binary: true });
    }
    if (TAIL_MS > 0) {
      const silence = Buffer.alloc(FRAME_BYTES);
      const frames = Math.round(TAIL_MS / FRAME_MS);
      log(`发送 ${TAIL_MS}ms 静音帧，等待服务端 VAD 端点`);
      for (let i = 0; i < frames; i++) {
        const opus = Buffer.from(enc.encode(silence, FRAME_SAMPLES));
        ws.send(encodeFrame(VERSION, opus, ts = (ts + FRAME_MS) >>> 0), { binary: true });
      }
    } else {
      setTimeout(() => {
        log('发送 listen stop');
        sendJson({ type: 'listen', state: 'stop' });
      }, 250);
    }
  }

  ws.on('error', (e) => { log('WS 错误:', e.message); finish(2); });
  ws.on('close', () => log('WS 已关闭'));
  setTimeout(() => { log('超时退出'); finish(3); }, 30000);
}

main();
