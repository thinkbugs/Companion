import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xz-unit-'));
process.env.XIAOZHI_DATA_DIR = tmp;
process.env.XIAOZHI_MOCK_PROVIDERS = '1';
const require = createRequire(import.meta.url);

const { encodeFrame, decodeFrame } = require('../src/ws-server.js');
const { encodeRemainingLength, decodeRemainingLength, parseConnect } = require('../src/mqtt-broker.js');
const config = require('../src/config.js');
const { Vad } = require('../src/vad.js');
const knowledge = require('../src/knowledge.js');
const memory = require('../src/memory.js');
const conversations = require('../src/conversations.js');
const ttsCache = require('../src/tts-cache.js');
const { parseWav } = require('../src/providers/sapi.js');

test('SAPI WAV parser reads PCM mono audio', () => {
  const samples = Buffer.alloc(320);
  for (let i = 0; i < 160; i++) samples.writeInt16LE(i, i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(22050, 24);
  header.writeUInt32LE(44100, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.length, 40);
  const parsed = parseWav(Buffer.concat([header, samples]));
  assert.equal(parsed.sampleRate, 22050);
  assert.equal(parsed.channels, 1);
  assert.equal(parsed.pcm.length, samples.length);
  assert.equal(parsed.pcm.readInt16LE(10), samples.readInt16LE(10));
});

function toneFrame(amp = 4000) {
  const pcm = Buffer.alloc(960 * 2);
  for (let i = 0; i < 960; i++) pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 420 * i / 16000) * amp), i * 2);
  return pcm;
}
function silenceFrame() {
  return Buffer.alloc(960 * 2);
}

test('WebSocket framing v1/v2/v3 round-trips', () => {
  const opus = Buffer.from([0xaa, 0xbb, 0xcc]);
  const raw = encodeFrame(1, opus, 60);
  assert.equal(raw.length, opus.length);
  const d1 = decodeFrame(1, raw);
  assert.equal(d1.type, 0);
  assert.deepEqual([...d1.payload], [...opus]);

  const f2 = encodeFrame(2, opus, 120);
  assert.equal(f2.readUInt16BE(0), 2);
  assert.equal(f2.readUInt32BE(8), 120);
  assert.equal(f2.readUInt32BE(12), opus.length);
  const d2 = decodeFrame(2, f2);
  assert.deepEqual([...d2.payload], [...opus]);

  const f3 = encodeFrame(3, opus, 180);
  assert.equal(f3.readUInt8(0), 0);
  assert.equal(f3.readUInt16BE(2), opus.length);
  const d3 = decodeFrame(3, f3);
  assert.deepEqual([...d3.payload], [...opus]);
});

test('MQTT remaining length codec', () => {
  for (const len of [0, 1, 127, 128, 300, 16383, 16384, 2097151]) {
    const enc = encodeRemainingLength(len);
    const dec = decodeRemainingLength(enc, 0);
    assert.equal(dec.value, len, `length ${len}`);
    assert.equal(dec.bytes, enc.length);
  }
  assert.equal(decodeRemainingLength(Buffer.from([0x80]), 0), null);
});

test('MQTT CONNECT parser extracts client id, username, password', () => {
  const s = (v) => { const b = Buffer.from(v, 'utf8'); const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); };
  const body = Buffer.concat([
    s('MQTT'), Buffer.from([4, 0xc2, 0x00, 0x3c]),
    s('GID_default@@@c5_71_81_19_ac_42@@@uuid-1'),
    s('user-name'),
    s('pass-word'),
  ]);
  const parsed = parseConnect(body);
  assert.equal(parsed.level, 4);
  assert.equal(parsed.clientId, 'GID_default@@@c5_71_81_19_ac_42@@@uuid-1');
  assert.equal(parsed.username, 'user-name');
  assert.equal(parsed.password, 'pass-word');
  assert.equal(parsed.keepalive, 60);
});

test('VAD detects speech start and endpoint; discards too-short utterances', () => {
  const cfg = config.get().pipeline;
  const vad = new Vad(cfg, 60);
  let started = false;
  let ended = null;
  for (let i = 0; i < 12 && !started; i++) {
    if (vad.feed(toneFrame())?.event === 'start') started = true;
  }
  assert.equal(started, true);
  for (let i = 0; i < 8; i++) vad.feed(toneFrame());
  for (let i = 0; i < 12 && !ended; i++) {
    const ev = vad.feed(silenceFrame());
    if (ev && ev.event === 'end') ended = ev;
  }
  assert.ok(ended, 'endpoint should fire');
  assert.ok(ended.pcm.length > 0);
  assert.ok(ended.durationMs >= 600);

  const shortVad = new Vad(cfg, 60);
  let disc = null;
  for (let i = 0; i < 4; i++) shortVad.feed(toneFrame());
  for (let i = 0; i < 14 && !disc; i++) {
    const ev = shortVad.feed(silenceFrame());
    if (ev) disc = ev;
  }
  assert.equal(disc && disc.event, 'discard');
});

test('knowledge base indexes, scores and removes documents', () => {
  const doc = knowledge.addDoc({
    title: '优抚金申领指南',
    tags: ['优抚', '政策'],
    text: '退役军人优抚金申领需要携带身份证、退伍证、户口簿到户籍所在地退役军人服务站办理。工作日 9:00-17:00。',
  });
  assert.ok(doc.chunkCount >= 1);
  const hits = knowledge.search('优抚金需要带什么材料');
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].title, '优抚金申领指南');
  const prompt = knowledge.buildPrompt(hits);
  assert.ok(prompt.includes('优抚金'));
  const unrelated = knowledge.search('今天天气怎么样啊啊');
  assert.equal(unrelated.length, 0);
  assert.equal(knowledge.removeDoc(doc.id), true);
  assert.equal(knowledge.docChunks(doc.id).length, 0);
});

test('long-term memory add/list/remove', () => {
  const mac = 'c5:71:81:19:ac:99';
  const item = memory.add(mac, '陈鑫喜欢听红歌');
  assert.ok(item);
  assert.equal(memory.list(mac).length, 1);
  assert.ok(memory.promptLines(mac).join('\n').includes('红歌'));
  assert.equal(memory.add(mac, '陈鑫喜欢听红歌'), null);
  assert.equal(memory.remove(mac, item.id), true);
  assert.equal(memory.list(mac).length, 0);
});

test('conversations persist and load recent messages', () => {
  const mac = 'c5:71:81:19:ac:98';
  conversations.clear(mac);
  conversations.addTurn({ mac, user: '你好', assistant: '你好呀', metrics: { asrMs: 10, totalMs: 500 } });
  conversations.addTurn({ mac, user: '再见', assistant: '再见', metrics: { asrMs: 20, totalMs: 600 } });
  const msgs = conversations.loadMessages(mac, 4);
  assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  const turns = conversations.recent(10, mac);
  assert.equal(turns.length, 2);
  assert.ok(conversations.summary().turns24h >= 2);
  conversations.clear(mac);
  assert.equal(conversations.recent(10, mac).length, 0);
});

test('TTS cache stores, hits and evicts', () => {
  ttsCache.clear();
  const cfg = config.get().tts;
  const key = ttsCache.keyOf([cfg.url, cfg.model, cfg.voice, '你好']);
  const pcm = Buffer.alloc(3200);
  ttsCache.set(key, { pcm, sampleRate: 24000, bytes: pcm.length });
  const hit = ttsCache.get(key);
  assert.ok(hit);
  assert.equal(hit.pcm.length, pcm.length);
  ttsCache.noteMiss();
  const desc = ttsCache.describe();
  assert.equal(desc.items, 1);
  assert.equal(desc.hits, 1);
  assert.equal(desc.misses, 1);
  ttsCache.clear();
  assert.equal(ttsCache.get(key), null);
});
