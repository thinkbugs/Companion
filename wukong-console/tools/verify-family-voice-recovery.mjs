import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../server/db');
const voiceEnroll = require('../server/voice-enroll');
const familyVoice = require('../server/family-voice');

let passed = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) { passed++; console.log(`PASS ${label}`); }
  else { failures.push(label); console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = Date.now().toString(36);

function wavBuffer({ channels = 1, sampleRate = 16000, bits = 16, bytes = 16000 } = {}) {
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

const originalEnroll = voiceEnroll.enroll;
const originalDelete = voiceEnroll.deleteProvider;
let userA = 0;
let userB = 0;
let profileA = 0;
let profileB = 0;

try {
  const ua = db.run("INSERT INTO app_users (openid, nickname, role, status, consent_at, created_at) VALUES (?,?,?,?,?,?)",
    `fvr_a_${ts}`, '重录用户', 'owner', 'active', Date.now(), Date.now());
  userA = Number(ua.lastInsertRowid);
  const ub = db.run("INSERT INTO app_users (openid, nickname, role, status, consent_at, created_at) VALUES (?,?,?,?,?,?)",
    `fvr_b_${ts}`, '新用户', 'owner', 'active', Date.now(), Date.now());
  userB = Number(ub.lastInsertRowid);
  const pa = db.run(`INSERT INTO voice_profiles (name, voice_id, target_model, status, provider, created_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?)`, '旧音色', `voice-a-${ts}`, 'qwen-audio-3.1-tts-plus', 'OK', 'qwen', `app:${userA}`, Date.now(), Date.now());
  profileA = Number(pa.lastInsertRowid);
  const pb = db.run(`INSERT INTO voice_profiles (name, voice_id, target_model, status, provider, created_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?)`, '新音色', `voice-b-${ts}`, 'qwen-audio-3.1-tts-plus', 'OK', 'qwen', `app:${userA}`, Date.now(), Date.now());
  profileB = Number(pb.lastInsertRowid);
  db.run('INSERT INTO app_user_voices (app_user_id, voice_profile_id, status, consent_at, created_at, updated_at) VALUES (?,?,?,?,?,?)',
    userA, profileA, 'active', Date.now(), Date.now(), Date.now());

  const invalid = familyVoice.startEnroll({ user: { id: userA, nickname: '重录用户' }, audioBase64: wavBuffer({ channels: 2 }).toString('base64'), consent: true });
  ok(invalid.error && /单声道/.test(invalid.error), 'stereo WAV rejected before provider', invalid.error);

  voiceEnroll.enroll = async () => { throw new Error('provider rejected'); };
  voiceEnroll.deleteProvider = async () => ({ ok: true });
  const start = familyVoice.startEnroll({ user: { id: userA, nickname: '重录用户' }, audioBase64: wavBuffer().toString('base64'), consent: true });
  ok(start.status === 'enrolling', 're-enroll accepted', JSON.stringify(start));
  await sleep(300);
  const afterFail = db.get('SELECT * FROM app_user_voices WHERE app_user_id = ?', userA);
  ok(afterFail.status === 'active' && afterFail.voice_profile_id === profileA && String(afterFail.error).includes('恢复原音色'),
    'failed re-enroll restores previous active voice', JSON.stringify(afterFail));
  const prevProfile = db.get('SELECT * FROM voice_profiles WHERE id = ?', profileA);
  ok(prevProfile.deleted === 0, 'previous profile not deleted on failure', `${prevProfile.deleted}`);

  voiceEnroll.enroll = async () => ({ id: profileB, voiceId: `voice-b-${ts}`, name: '新音色' });
  const start2 = familyVoice.startEnroll({ user: { id: userA, nickname: '重录用户' }, audioBase64: wavBuffer().toString('base64'), consent: true });
  ok(start2.status === 'enrolling', 're-enroll after failure accepted', JSON.stringify(start2));
  await sleep(300);
  const afterSuccess = db.get('SELECT * FROM app_user_voices WHERE app_user_id = ?', userA);
  ok(afterSuccess.status === 'active' && afterSuccess.voice_profile_id === profileB, 'success switches to new profile', JSON.stringify(afterSuccess));
  const oldDeleted = db.get('SELECT * FROM voice_profiles WHERE id = ?', profileA);
  ok(oldDeleted.deleted === 1, 'previous profile soft-deleted after success', `${oldDeleted.deleted}`);

  db.run("UPDATE app_user_voices SET status='enrolling', updated_at=? WHERE app_user_id=?", Date.now() - 200000, userA);
  voiceEnroll.enroll = async () => { throw new Error('again'); };
  const stale = familyVoice.startEnroll({ user: { id: userA, nickname: '重录用户' }, audioBase64: wavBuffer().toString('base64'), consent: true });
  ok(stale.status === 'enrolling', 'stale enrolling allows retry', JSON.stringify(stale));
  await sleep(250);

  voiceEnroll.enroll = async () => { throw new Error('new user rejected'); };
  const newFail = familyVoice.startEnroll({ user: { id: userB, nickname: '新用户' }, audioBase64: wavBuffer().toString('base64'), consent: true });
  ok(newFail.status === 'enrolling', 'new user enrollment accepted', JSON.stringify(newFail));
  await sleep(300);
  const newBinding = db.get('SELECT * FROM app_user_voices WHERE app_user_id = ?', userB);
  ok(newBinding.status === 'failed' && String(newBinding.error).includes('new user rejected'), 'new user failure is failed honestly', JSON.stringify(newBinding));
} finally {
  voiceEnroll.enroll = originalEnroll;
  voiceEnroll.deleteProvider = originalDelete;
  try { for (const id of [userA, userB]) { if (!id) continue; db.run('DELETE FROM app_user_voices WHERE app_user_id = ?', id); db.run('DELETE FROM app_users WHERE id = ?', id); } } catch { /* ignore */ }
  try { for (const id of [profileA, profileB]) { if (id) db.run('DELETE FROM voice_profiles WHERE id = ?', id); } } catch { /* ignore */ }
}
console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
if (failures.length) process.exit(1);
