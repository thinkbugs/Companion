'use strict';

// Connects as an AIControl device, sends the front-desk greeting trigger,
// and saves the realtime greeting audio.
// Usage: node tools/sim-greet-device.js [--port 8012] [--token ...]

const fs = require('fs');
const WebSocket = require('ws');
const OpusScript = require('opusscript');
const { wavFromPcm16 } = require('../src/util');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return fallback;
}

const PORT = Number(arg('port', '8012'));
const TOKEN = arg('token', '');
const OUT = arg('out', 'C:/temp/greet.wav');
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/xiaozhi/v1/`, {
  headers: TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {},
});
const dec = new OpusScript(16000, 1);
const chunks = [];
let started = Date.now();
let firstAudio = 0;

ws.on('open', () => {
  console.log('connected, hello');
  ws.send(JSON.stringify({
    type: 'hello',
    version: 3,
    transport: 'websocket',
    features: { mcp: true },
    audio_params: { format: 'opus', sample_rate: 16000, channels: 1, frame_duration: 60 },
  }));
});

ws.on('message', (data, isBinary) => {
  if (isBinary) {
    if (data.length < 4) return;
    const payload = data.subarray(4, 4 + data.readUInt16BE(2));
    try {
      const pcm = Buffer.from(dec.decode(payload, 960));
      chunks.push(pcm);
      if (!firstAudio) {
        firstAudio = Date.now() - started;
        console.log('first audio', firstAudio + 'ms');
      }
    } catch { /* ignore */ }
    return;
  }
  let msg;
  try { msg = JSON.parse(data.toString()); } catch { return; }
  if (msg.type === 'hello') {
    console.log('server hello');
    setTimeout(() => {
      console.log('send detect 随机说和执行前台闲聊');
      ws.send(JSON.stringify({ type: 'listen', state: 'detect', text: '随机说和执行前台闲聊', session_id: msg.session_id }));
    }, 2200);
  } else if (msg.type === 'stt') {
    console.log('STT', msg.text);
  } else if (msg.type === 'tts') {
    console.log('TTS', msg.state, msg.text || '');
    if (msg.state === 'stop') finish();
  } else if (msg.type === 'llm') {
    console.log('LLM', msg.emotion);
  }
});

ws.on('error', (e) => { console.log('error', e.message); finish(); });
ws.on('close', () => console.log('closed'));

function finish() {
  if (finish.done) return;
  finish.done = true;
  if (chunks.length) {
    const pcm = Buffer.concat(chunks);
    fs.writeFileSync(OUT, wavFromPcm16(pcm, 16000));
    console.log('saved', OUT, (pcm.length / 2 / 16000).toFixed(2) + 's');
  } else {
    console.log('no audio');
  }
  try { ws.close(); } catch { /* ignore */ }
  setTimeout(() => process.exit(chunks.length ? 0 : 1), 100);
}

setTimeout(() => { console.log('timeout'); finish(); }, 25000);
