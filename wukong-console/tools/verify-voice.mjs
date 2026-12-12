import { createRequire } from 'module';
import fs from 'fs';

const require = createRequire(import.meta.url);
const config = require('../server/config');
const BASE = 'http://127.0.0.1:8801';
const WAV = process.env.WAV || 'C:/temp/voice_enroll.wav';
const admin = config.get().admin;
let passed = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) { passed++; console.log(`PASS ${label}`); }
  else { failures.push(label); console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`); }
}
function cookieOf(res) { const m = /wc_sid=([^;]+)/.exec(res.headers.get('set-cookie') || ''); return m ? `wc_sid=${m[1]}` : ''; }
async function call(method, path, body, ctx) {
  const headers = { 'Content-Type': 'application/json' };
  if (ctx?.cookie) headers.Cookie = ctx.cookie;
  if (ctx?.csrf && method !== 'GET') headers['x-csrf-token'] = ctx.csrf;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { status: res.status, data, headers: res.headers };
}
const login = await call('POST', '/api/auth/login', { username: admin.username, password: admin.password });
const ctx = { cookie: cookieOf(login), csrf: login.data.csrf };
ok(login.status === 200, 'admin login');

const wav = fs.readFileSync(WAV);
ok(wav.toString('ascii', 0, 4) === 'RIFF', 'sample is WAV', `${wav.length} bytes`);
const enroll = await call('POST', '/api/voices/enroll', {
  name: `验证克隆音色 ${Date.now()}`, audioBase64: wav.toString('base64'), mime: 'audio/wav', createRealtime: true,
}, ctx);
ok(enroll.status === 200 && enroll.data.voice && enroll.data.voice.voiceId, 'voice enrollment API', JSON.stringify(enroll.data).slice(0, 300));
const profile = enroll.data?.voice;
if (!profile) { console.log('RESULT', passed, failures); process.exit(1); }
ok(profile.durationMs >= 10000 && profile.durationMs <= 61000, 'enrollment duration parsed', `${profile.durationMs}ms`);
ok(!!profile.realtimeVoiceId, 'realtime clone voice created', profile.realtimeVoiceId || 'none');

const audition = await call('POST', `/api/voices/${profile.id}/audition`, { text: '老班长您好，这是后台克隆音色试听。' }, ctx);
ok(audition.status === 200 && audition.data.bytes > 10000 && audition.data.format === 'mp3', 'clone audition MP3', JSON.stringify({ bytes: audition.data?.bytes, latency: audition.data?.latencyMs, format: audition.data?.format }));
if (audition.data?.audioBase64) fs.writeFileSync('C:/temp/voice_api_preview.mp3', Buffer.from(audition.data.audioBase64, 'base64'));

const persona = await call('POST', '/api/personas', {
  name: `验证音色角色 ${Date.now()}`, systemPrompt: '你是测试角色，回答简洁。', ttsVoice: 'longanhuan_v3.1',
  profile: { identity: { gender: '女', age: 30 } },
}, ctx);
ok(persona.status === 200 && persona.data.id, 'temp persona created');
const personaId = persona.data.id;

const publish = await call('POST', `/api/voices/${profile.id}/publish`, { personaId }, ctx);
ok(publish.status === 200 && publish.data.voiceId === profile.voiceId, 'publish clone to persona', JSON.stringify(publish.data).slice(0, 300));
const personas = await call('GET', '/api/personas', undefined, ctx);
const row = (personas.data.personas || []).find((p) => p.id === personaId);
ok(row && row.tts_voice === profile.voiceId && row.realtime_voice === profile.realtimeVoiceId, 'persona stores TTS + realtime voice', JSON.stringify({ tts: row?.tts_voice, rt: row?.realtime_voice }));

const fallback = await call('POST', '/api/voices/fallback', { personaId }, ctx);
ok(fallback.status === 200 && fallback.data.ttsVoice && fallback.data.ttsVoice !== profile.voiceId, 'fallback to default voice', JSON.stringify(fallback.data));
const after = await call('GET', '/api/personas', undefined, ctx);
const row2 = (after.data.personas || []).find((p) => p.id === personaId);
ok(row2 && row2.tts_voice !== profile.voiceId && row2.realtime_voice !== profile.realtimeVoiceId, 'fallback persisted');

if (personaId) await call('DELETE', `/api/personas/${personaId}`, undefined, ctx);
if (profile.id) await call('DELETE', `/api/voices/${profile.id}`, undefined, ctx);
console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
console.log(JSON.stringify({ voiceId: profile.voiceId, realtimeVoiceId: profile.realtimeVoiceId, durationMs: profile.durationMs, auditionBytes: audition.data?.bytes, auditionLatencyMs: audition.data?.latencyMs }, null, 2));
if (failures.length) process.exit(1);
