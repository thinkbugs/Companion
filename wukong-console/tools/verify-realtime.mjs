import { createRequire } from 'module';
import fs from 'fs';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');
const keys = require('../server/api-keys');
const config = require('../server/config');

const SN = process.env.SN || 'EAA000UBT00000000';
const PCM = process.env.PCM || 'C:/temp/asr_test.pcm';
const BASE = process.env.BASE || 'http://127.0.0.1:8801';
const WS_BASE = BASE.replace('http', 'ws');

const admin = config.get().admin;
const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: admin.username, password: admin.password }),
});
if (!login.ok) throw new Error(`login ${login.status}`);
const tempKey = keys.createKey({ name: `realtime-e2e-${Date.now()}`, scopes: ['devices:read', 'devices:command'], deviceIds: [1] }, 'realtime-e2e');

const pcm = fs.readFileSync(PCM);
const url = `${WS_BASE}/robot/v1/devices/${encodeURIComponent(SN)}/realtime?token=${encodeURIComponent(tempKey.secret)}${process.env.VOICE ? `&voice=${encodeURIComponent(process.env.VOICE)}` : ''}`;
console.log('WS', url.replace(tempKey.secret, '<temp-key>'), 'pcm_bytes', pcm.length);
const ws = new WebSocket(url);
const events = [];
let audioBytes = 0;
let audioDeltas = 0;
let ready = false;
let stt = '';
let reply = '';
let firstAudioMs = 0;
const toolsCalled = [];
const raw = [];

const done = new Promise((resolve) => {
  const timer = setTimeout(() => resolve('timeout'), 40000);
  ws.on('message', (data) => {
    let ev;
    try { ev = JSON.parse(data.toString()); } catch { return; }
    events.push(ev.type);
    raw.push(ev);
    if (ev.type === 'session.ready') {
      ready = true;
      console.log('READY', JSON.stringify({ voice: ev.voice, model: ev.model, input: ev.input_sample_rate, output: ev.output_sample_rate, vad: ev.turn_detection, tools: ev.tools.length }));
      console.log('TOOLS', ev.tools.slice(0, 12).join(','));
      sendAudio();
    } else if (ev.type === 'stt') {
      stt = ev.text;
      console.log('STT', stt);
    } else if (ev.type === 'conversation.item.input_audio_transcription.delta') {
      stt += ev.delta || '';
    } else if (ev.type === 'conversation.item.input_audio_transcription.completed') {
      if (ev.transcript) stt = ev.transcript;
      console.log('STT_DONE', stt);
    } else if (ev.type === 'response.first_audio') {
      firstAudioMs = ev.ms;
      console.log('FIRST_AUDIO', ev.ms, 'ms');
    } else if (ev.type === 'response.audio.delta') {
      audioDeltas += 1;
      audioBytes += Buffer.from(ev.delta || '', 'base64').length;
    } else if (ev.type === 'response.audio_transcript.delta') {
      reply += ev.delta || '';
    } else if (ev.type === 'response.audio_transcript.done') {
      if (ev.transcript) reply = ev.transcript;
    } else if (ev.type === 'tool.call') {
      toolsCalled.push(ev.name);
      console.log('TOOL', ev.name, JSON.stringify(ev.args || {}).slice(0, 120));
    } else if (ev.type === 'response.done') {
      console.log('DONE', JSON.stringify(ev.metrics || {}), 'transcript', String(reply || '').slice(0, 160), 'audio_deltas', audioDeltas, 'stt', stt);
      setTimeout(() => { clearTimeout(timer); resolve('done'); }, 2000);
    } else if (ev.type === 'session.fallback') {
      console.log('FALLBACK', ev.reason);
      clearTimeout(timer);
      resolve('fallback');
    } else if (ev.type === 'error') {
      console.log('ERROR', JSON.stringify(ev.error || ev).slice(0, 240));
    }
  });
  ws.on('close', (code) => { console.log('CLOSE', code); clearTimeout(timer); resolve('closed'); });
  ws.on('error', (e) => { console.log('WS_ERROR', e.message); clearTimeout(timer); resolve('error'); });
});

async function sendAudio() {
  const chunk = 3200;
  for (let i = 0; i < pcm.length; i += chunk) {
    if (ws.readyState !== WebSocket.OPEN) break;
    ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: pcm.subarray(i, i + chunk).toString('base64') }));
    await new Promise((r) => setTimeout(r, 100));
  }
  const silence = Buffer.alloc(32000);
  for (let i = 0; i < silence.length; i += chunk) {
    ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: silence.subarray(i, i + chunk).toString('base64') }));
    await new Promise((r) => setTimeout(r, 100));
  }
}

const outcome = await done;
try { ws.close(); } catch { /* ignore */ }
keys.removeKey(tempKey.id);
console.log('RESULT', JSON.stringify({ outcome, ready, stt, reply: reply.slice(0, 200), audioBytes, audioDeltas, firstAudioMs, toolsCalled, events: [...new Set(events)] }, null, 2));
console.log('DETAIL', JSON.stringify(raw.filter((e) => /response|transcription/.test(e.type)).map((e) => ({ type: e.type, keys: Object.keys(e), text: e.transcript || e.delta || '', item: e.item && e.item.type })).slice(-20), null, 2));
if (!ready || !stt || !reply || !audioBytes) process.exit(1);
