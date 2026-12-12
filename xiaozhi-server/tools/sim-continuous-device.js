'use strict';

// Two consecutive questions in one AIControl WS session, without reconnecting.
// Usage: node tools/sim-continuous-device.js --port 8012 --token ... --wav1 ... --wav2 ...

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
const WAV1 = arg('wav1', 'C:/temp/qjob16.wav');
const WAV2 = arg('wav2', 'C:/temp/qfollow16.wav');
const OUT = arg('out', 'C:/temp/continuous.wav');
const FRAME_BYTES = 1920;

const enc = new OpusScript(16000, 1, OpusScript.Application.VOIP);
const dec = new OpusScript(16000, 1);
const chunks = [];
let sessionId = '';
let turn = 0;
let started = Date.now();
let firstAudio = 0;
let done = false;
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/xiaozhi/v1/`, {
  headers: TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {},
});

function pcmOf(file) {
  const buf = fs.readFileSync(file);
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.slice(off, off + 4).toString();
    const size = buf.readUInt32LE(off + 4);
    if (id === 'data') return buf.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size % 2);
  }
  return buf;
}

function sendSpeech(file) {
  const pcm = pcmOf(file);
  ws.send(JSON.stringify({ type: 'listen', state: 'start', mode: 'realtime', session_id: sessionId }));
  console.log('send speech', turn, (pcm.length / 2 / 16000).toFixed(2) + 's');
  let ts = 0;
  for (let off = 0; off < pcm.length; off += FRAME_BYTES) {
    const slice = pcm.subarray(off, Math.min(off + FRAME_BYTES, pcm.length));
    const padded = Buffer.alloc(FRAME_BYTES);
    slice.copy(padded);
    const opus = Buffer.from(enc.encode(padded, 960));
    const h = Buffer.alloc(4);
    h.writeUInt8(0, 0); h.writeUInt8(0, 1); h.writeUInt16BE(opus.length, 2);
    ws.send(Buffer.concat([h, opus]), { binary: true });
    ts += 60; // unused
  }
  setTimeout(() => {
    ws.send(JSON.stringify({ type: 'listen', state: 'stop', session_id: sessionId }));
    console.log('send stop', turn);
  }, 250);
}

ws.on('open', () => {
  console.log('connected');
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
  if (msg.session_id) sessionId = msg.session_id;
  if (msg.type === 'hello') {
    console.log('server hello');
    setTimeout(() => { turn = 1; sendSpeech(WAV1); }, 2200);
  } else if (msg.type === 'stt') {
    console.log('STT', JSON.stringify(msg.text));
  } else if (msg.type === 'llm') {
    console.log('LLM', msg.emotion || '');
  } else if (msg.type === 'tts') {
    console.log('TTS', msg.state, msg.text || '');
    if (msg.state === 'stop') {
      if (turn === 1) {
        setTimeout(() => { turn = 2; sendSpeech(WAV2); }, 900);
      } else if (turn === 2) {
        finish();
      }
    }
  }
});

ws.on('error', (e) => { console.log('error', e.message); finish(); });
ws.on('close', () => console.log('closed'));

function finish() {
  if (done) return;
  done = true;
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

setTimeout(() => { console.log('timeout'); finish(); }, 60000);
