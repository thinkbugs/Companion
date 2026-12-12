import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../server/db');
const BASE = 'http://127.0.0.1:8801';
let passed = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) { passed++; console.log(`PASS ${label}`); }
  else { failures.push(label); console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`); }
}
async function call(method, path, body, token, timeout) {
  const res = await fetch(BASE + path, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: `Bearer ${token}` } : {}),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: timeout ? AbortSignal.timeout(timeout) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { status: res.status, data };
}

const ts = Date.now().toString(36);
function wavBuffer({ channels = 1, sampleRate = 16000, bits = 16, bytes = 32000 } = {}) {
  const data = Buffer.alloc(bytes, 0);
  const blockAlign = channels * bits / 8;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bits, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
let userId = 0;
let secondUserId = 0;
let deviceId = 0;
let profileId = 0;
try {
  const login = await call('POST', '/api/app/v1/auth/login', { devOpenid: `fv_api_${ts}`, nickname: '女儿小云', consent: true });
  ok(login.status === 200 && login.data.token, 'app dev login');
  const token = login.data.token;
  userId = login.data.user.id;

  const dev = db.run(`INSERT INTO devices (sn, name, model, ip, sdk_port, group_name, capability, notes, deleted, created_at, protocol, settings, owner_type, activation_status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    `FVAPI${ts}`, '家人音色 API 测试设备', 'Alpha Mini', '127.0.0.1', 8800, '测试', '{}', 'temp', 0, Date.now(), 'mini', '{}', 'none', 'active');
  deviceId = Number(dev.lastInsertRowid);
  db.run('INSERT INTO app_device_members (user_id, device_id, relation, created_at) VALUES (?,?,?,?)', userId, deviceId, 'owner', Date.now());

  const prof = db.run(`INSERT INTO voice_profiles (name, voice_id, target_model, status, provider, duration_ms, created_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`,
    '小云的音色', `qwen-api-test-${ts}`, 'qwen-audio-3.1-tts-plus', 'OK', 'qwen', 20000, `app:${userId}`, Date.now(), Date.now());
  profileId = Number(prof.lastInsertRowid);
  db.run('INSERT INTO app_user_voices (app_user_id, voice_profile_id, status, consent_at, created_at, updated_at) VALUES (?,?,?,?,?,?)',
    userId, profileId, 'active', Date.now(), Date.now(), Date.now());

  const get = await call('GET', '/api/app/v1/family-voice', undefined, token);
  ok(get.status === 200 && get.data.voice && get.data.voice.status === 'active' && get.data.voice.profile.name === '小云的音色',
    'family voice binding visible to app', JSON.stringify(get.data));
  ok(get.data.voice && get.data.voice.profile && get.data.voice.profile.voiceId === undefined,
    'provider voiceId hidden from app', JSON.stringify(get.data.voice && get.data.voice.profile));

  const noConsent = await call('POST', '/api/app/v1/family-voice', { audioBase64: 'UklGRg==', audioFormat: 'wav', consent: false }, token);
  ok(noConsent.status === 400 && String(noConsent.data.error).includes('授权'), 'consent is required', JSON.stringify(noConsent.data));
  const badAudio = await call('POST', '/api/app/v1/family-voice', { audioBase64: Buffer.from('not-a-wav').toString('base64'), audioFormat: 'wav', consent: true }, token);
  ok(badAudio.status === 400 && String(badAudio.data.error).includes('WAV'), 'non-WAV sample rejected', JSON.stringify(badAudio.data));
  const stereo = await call('POST', '/api/app/v1/family-voice', {
    audioBase64: wavBuffer({ channels: 2, sampleRate: 44100 }).toString('base64'), audioFormat: 'wav', consent: true,
  }, token);
  ok(stereo.status === 400 && /单声道|16kHz/.test(String(stereo.data.error)), 'stereo/44k WAV rejected honestly', JSON.stringify(stereo.data));

  const del = await call('DELETE', '/api/app/v1/family-voice', undefined, token);
  ok(del.status === 200 && del.data.ok, 'family voice deleted');
  const after = await call('GET', '/api/app/v1/family-voice', undefined, token);
  ok(after.status === 200 && !after.data.voice, 'binding cleared after delete', JSON.stringify(after.data));
  const preview = await call('POST', '/api/app/v1/family-voice/preview', { text: '你好' }, token);
  ok(preview.status === 400 && String(preview.data.error).includes('家人音色'), 'preview requires active voice', JSON.stringify(preview.data));

  const login2 = await call('POST', '/api/app/v1/auth/login', { devOpenid: `fv_rate_${ts}`, nickname: '限流用户', consent: true });
  secondUserId = login2.data?.user?.id || 0;
  const token2 = login2.data?.token;
  const statuses = [];
  for (let i = 0; i < 7; i += 1) {
    const r = await call('POST', '/api/app/v1/family-voice/preview', { text: '你好' }, token2);
    statuses.push(r.status);
  }
  ok(statuses.slice(0, 6).every((s) => s === 400) && statuses[6] === 429, 'preview rate limited after 6/min', JSON.stringify(statuses));
} finally {
  try { if (userId) { db.run('DELETE FROM app_user_voices WHERE app_user_id = ?', userId); db.run('DELETE FROM app_sessions WHERE user_id = ?', userId); db.run('DELETE FROM app_device_members WHERE user_id = ?', userId); db.run('DELETE FROM app_users WHERE id = ?', userId); } } catch { /* ignore */ }
  try { if (secondUserId) { db.run('DELETE FROM app_sessions WHERE user_id = ?', secondUserId); db.run('DELETE FROM app_user_voices WHERE app_user_id = ?', secondUserId); db.run('DELETE FROM app_users WHERE id = ?', secondUserId); } } catch { /* ignore */ }
  try { if (profileId) db.run('DELETE FROM voice_profiles WHERE id = ?', profileId); } catch { /* ignore */ }
  try { if (deviceId) { db.run('DELETE FROM device_state WHERE device_id = ?', deviceId); db.run('DELETE FROM devices WHERE id = ?', deviceId); } } catch { /* ignore */ }
}
console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
if (failures.length) process.exit(1);
