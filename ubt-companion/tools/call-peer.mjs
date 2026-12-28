#!/usr/bin/env node
// Local test peer for Companion CallAudioBridge (raw TCP, 2-byte BE length + PCM16LE 16k mono).
// Usage:
//   node tools/call-peer.mjs --port 8890 --token testtoken --tone 660 --seconds 8 \
//     --record-dir C:/temp/bridge-rec [--play known.wav] [--reject 1] [--once]
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

const RATE = 16000;
const FRAME_BYTES = 640; // 20ms @ 16k mono 16-bit

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  if (i >= 0 && process.argv[i + 1] !== undefined) return process.argv[i + 1];
  return def;
}
const HOST = arg('host', '0.0.0.0');
const PORT = Number(arg('port', '8890'));
const TOKEN = arg('token', 'testtoken');
const PLAY = arg('play', '');
const TONE = Number(arg('tone', '0'));
const SECONDS = Number(arg('seconds', '8'));
const RECORD_DIR = arg('record-dir', 'C:/temp/bridge-rec');
const ONCE = process.argv.includes('--once');
const REJECT_FIRST = Number(arg('reject', '0'));
const PLAY_DELAY_MS = Number(arg('play-delay', '0'));
const PLAY_ONCE = process.argv.includes('--play-once');

fs.mkdirSync(RECORD_DIR, { recursive: true });

function wavWrite(file, pcm, rate = RATE) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, pcm]));
}

function wavRead(file) {
  const b = fs.readFileSync(file);
  if (b.length < 44 || b.toString('ascii', 0, 4) !== 'RIFF') throw new Error('not wav');
  let off = 12;
  let fmt = null;
  let data = null;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    const body = b.subarray(off + 8, off + 8 + size);
    if (id === 'fmt ') {
      fmt = { format: body.readUInt16LE(0), channels: body.readUInt16LE(2), rate: body.readUInt32LE(4), bits: body.readUInt16LE(14) };
    } else if (id === 'data') {
      data = body;
      break;
    }
    off += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('wav missing fmt/data');
  if (fmt.format !== 1 || fmt.bits !== 16) throw new Error('only PCM16 wav supported');
  let pcm = Buffer.from(data);
  if (fmt.channels > 1) {
    const frames = Math.floor(pcm.length / (2 * fmt.channels));
    const mono = Buffer.alloc(frames * 2);
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      for (let c = 0; c < fmt.channels; c++) sum += pcm.readInt16LE((i * fmt.channels + c) * 2);
      mono.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sum / fmt.channels))), i * 2);
    }
    pcm = mono;
  }
  if (fmt.rate !== RATE && pcm.length >= 2) {
    const inN = Math.floor(pcm.length / 2);
    const outN = Math.round((inN * RATE) / fmt.rate);
    const out = Buffer.alloc(outN * 2);
    for (let i = 0; i < outN; i++) {
      const pos = (i * fmt.rate) / RATE;
      const idx = Math.floor(pos); const frac = pos - idx;
      const s0 = pcm.readInt16LE(Math.min(idx, inN - 1) * 2);
      const s1 = pcm.readInt16LE(Math.min(idx + 1, inN - 1) * 2);
      out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s0 + (s1 - s0) * frac))), i * 2);
    }
    pcm = out;
  }
  return pcm;
}

function tonePcm(freq, seconds) {
  const n = Math.floor(RATE * seconds);
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * freq * i) / RATE) * 6000);
    b.writeInt16LE(v, i * 2);
  }
  return b;
}

function rmsPcm(pcm) {
  const n = Math.floor(pcm.length / 2);
  if (!n) return 0;
  let s = 0;
  for (let i = 0; i < n; i++) { const v = pcm.readInt16LE(i * 2); s += v * v; }
  return Math.round(Math.sqrt(s / n) * 10) / 10;
}
function peakPcm(pcm) {
  let p = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) p = Math.max(p, Math.abs(pcm.readInt16LE(i)));
  return p;
}

let playPcm = Buffer.alloc(0);
if (PLAY) playPcm = wavRead(PLAY);
else if (TONE > 0) playPcm = tonePcm(TONE, Math.max(1, SECONDS));
let served = 0;
let rejected = 0;

function frame(pcm) {
  const out = Buffer.alloc(2 + pcm.length);
  out.writeUInt16BE(pcm.length, 0);
  pcm.copy(out, 2);
  return out;
}

const server = net.createServer((sock) => {
  const remote = `${sock.remoteAddress}:${sock.remotePort}`;
  let hello = null;
  let buf = Buffer.alloc(0);
  let ready = false;
  const rec = [];
  const startedAt = Date.now();
  const calls = { served: ++served };

  if (REJECT_FIRST > 0 && rejected < REJECT_FIRST) {
    rejected++;
    calls.rejected = rejected;
    sock.on('data', (d) => {
      const idx = d.indexOf(0x0a);
      const line = idx >= 0 ? d.subarray(0, idx).toString('utf8') : '';
      try { hello = JSON.parse(line); } catch { hello = null; }
      console.log('PEER_REJECT ' + JSON.stringify({ remote, callId: hello && hello.call_id, rejected }));
      sock.write(JSON.stringify({ type: 'reject', reason: 'test_reject' }) + '\n');
      sock.end();
    });
    return;
  }

  let timeout = null;
  function finish(reason) {
    if (!ready) return;
    ready = false;
    if (timeout) clearTimeout(timeout);
    try { sock.destroy(); } catch {}
    const pcm = Buffer.concat(rec);
    const safeCall = String((hello && hello.call_id) || 'call').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    const file = path.join(RECORD_DIR, `rec-${Date.now()}-${safeCall}.wav`);
    try { wavWrite(file, pcm); } catch (e) { console.log('PEER_WRITE_ERR ' + e.message); }
    const summary = {
      ok: true, remote, callId: hello && hello.call_id, mode: hello && hello.mode,
      tokenOk: true, number: hello && hello.number,
      reason, seconds: Math.round((Date.now() - startedAt) / 100) / 10,
      framesDown: calls.framesDown || 0, framesUp: rec.length / FRAME_BYTES,
      playBytes: calls.playBytes || 0, recordBytes: pcm.length,
      recordRms: rmsPcm(pcm), recordPeak: peakPcm(pcm), recordFile: file,
      recordDurationMs: Math.round((pcm.length / 2 / RATE) * 1000),
    };
    console.log('PEER_RESULT ' + JSON.stringify(summary));
    if (ONCE) setTimeout(() => { server.close(); }, 50);
  }

  sock.on('data', (chunk) => {
    if (!ready) {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf(0x0a);
      if (idx < 0) return;
      const line = buf.subarray(0, idx).toString('utf8').trim();
      buf = buf.subarray(idx + 1);
      try { hello = JSON.parse(line); } catch { hello = null; }
      if (!hello || hello.type !== 'hello' || hello.token !== TOKEN) {
        console.log('PEER_AUTH_FAIL ' + JSON.stringify({ remote, hasHello: !!hello }));
        sock.write(JSON.stringify({ type: 'reject', reason: 'bad_token' }) + '\n');
        sock.end();
        return;
      }
      ready = true;
      sock.write(JSON.stringify({ type: 'ready', sampleRate: RATE, channels: 1 }) + '\n');
      console.log('PEER_CONNECT ' + JSON.stringify({ remote, callId: hello.call_id, mode: hello.mode, number: hello.number, tone: TONE, playFile: PLAY, seconds: SECONDS }));
      // send playback in 20ms frames
      if (playPcm.length) {
        calls.framesDown = 0;
        calls.playBytes = 0;
        let off = 0;
        let playDone = false;
        let playStarted = false;
        const timer = setInterval(() => {
          if (!ready || playDone) return;
          if (!playStarted) {
            if (Date.now() - startedAt < PLAY_DELAY_MS) return;
            playStarted = true;
          }
          if (off >= playPcm.length) {
            if (PLAY_ONCE) { playDone = true; clearInterval(timer); return; }
            if (SECONDS > 0 && Date.now() - startedAt > SECONDS * 1000) return;
            // loop playback until timeout
            off = 0;
          }
          const f = playPcm.subarray(off, Math.min(off + FRAME_BYTES, playPcm.length));
          off += f.length;
          const padded = f.length === FRAME_BYTES ? f : Buffer.concat([f, Buffer.alloc(FRAME_BYTES - f.length)]);
          try { sock.write(frame(padded)); calls.framesDown++; calls.playBytes += padded.length; } catch { /* close */ }
        }, 20);
        timeout = setTimeout(() => { clearInterval(timer); finish('seconds'); }, Math.max(1, SECONDS) * 1000);
      } else {
        timeout = setTimeout(() => finish('seconds'), Math.max(1, SECONDS) * 1000);
      }
      if (buf.length) {
        const rest = buf; buf = Buffer.alloc(0);
        sock.emit('data', rest);
      }
      return;
    }
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const len = buf.readUInt16BE(0);
      if (len <= 0 || len > 8192) { buf = Buffer.alloc(0); break; }
      if (buf.length < 2 + len) break;
      rec.push(Buffer.from(buf.subarray(2, 2 + len)));
      calls.framesUp = rec.length;
      buf = buf.subarray(2 + len);
    }
  });
  sock.on('error', (e) => { if (ready) finish('error:' + e.message); });
  sock.on('close', () => { if (ready) finish('closed'); });
});

server.listen(PORT, HOST, () => {
  console.log(`CALL_PEER_READY host=${HOST} port=${PORT} tokenSet=${!!TOKEN} play=${PLAY || ('tone:' + TONE)} seconds=${SECONDS} recordDir=${RECORD_DIR}`);
});
process.on('SIGINT', () => { try { server.close(); } catch {} process.exit(0); });
process.on('SIGTERM', () => { try { server.close(); } catch {} process.exit(0); });
