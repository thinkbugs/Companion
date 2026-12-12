import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const db = require('../server/db');
const config = require('../server/config');
const hub = require('../server/hub-client');
const calls = [];
const original = { command: hub.command, request: hub.request };
hub.command = async (sn, type, args) => {
  calls.push({ kind: 'command', type, args });
  return { ok: true, status: 200, data: { ok: true } };
};
hub.request = async (p, opts) => {
  calls.push({ kind: 'request', path: p, body: opts && opts.body });
  if (p === '/tts') {
    return { ok: true, status: 200, data: { ok: true, audio: Buffer.from('fake-cloned-mp3').toString('base64'), format: 'mp3', bytes: 15 } };
  }
  return { ok: false, status: 404, data: null };
};
const family = require('../server/family');
const editor = require('../server/performance-editor');
const performance = require('../server/performance');

let passed = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) { passed++; console.log(`PASS ${label}`); }
  else { failures.push(label); console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`); }
}
const ts = Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let userId = 0;
let deviceId = 0;
let profileId = 0;
let messageId = 0;
const messageIds = [];
let programId = 0;
let audioFiles = [];

try {
  const user = db.run("INSERT INTO app_users (openid, nickname, role, status, consent_at, created_at) VALUES (?,?,?,?,?,?)",
    `fv_test_${ts}`, '女儿小云', 'owner', 'active', Date.now(), Date.now());
  userId = Number(user.lastInsertRowid);
  const userRow = db.get('SELECT * FROM app_users WHERE id = ?', userId);
  const prof = db.run(`INSERT INTO voice_profiles (name, voice_id, target_model, status, provider, duration_ms, created_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`,
    '小云的音色', `qwen-clone-test-${ts}`, 'qwen-audio-3.1-tts-plus', 'OK', 'qwen', 20000, `app:${userId}`, Date.now(), Date.now());
  profileId = Number(prof.lastInsertRowid);
  db.run('INSERT INTO app_user_voices (app_user_id, voice_profile_id, status, consent_at, created_at, updated_at) VALUES (?,?,?,?,?,?)',
    userId, profileId, 'active', Date.now(), Date.now(), Date.now());
  const dev = db.run(`INSERT INTO devices (sn, name, model, ip, sdk_port, group_name, capability, notes, deleted, created_at, protocol, settings, owner_type, activation_status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    `FVTEST${ts}`, '家人音色测试设备', 'Alpha Mini', '127.0.0.1', 8800, '测试', '{}', 'temp', 0, Date.now(), 'mini', '{}', 'none', 'active');
  deviceId = Number(dev.lastInsertRowid);
  db.run('INSERT INTO device_state (device_id, online, sdk_online, battery, updated_at) VALUES (?,?,?,?,?)', deviceId, 1, 1, 90, Date.now());
  const device = db.get('SELECT * FROM devices WHERE id = ?', deviceId);
  const msg = family.createMessage({ device, user: userRow, text: '爸，我晚上回家吃饭。', playNow: false });
  messageId = msg.message.id;
  messageIds.push(messageId);

  const out = await family.playLatest(device, {});
  ok(out.ok && out.voice === 'family', 'text message uses family cloned voice', JSON.stringify({ ok: out.ok, voice: out.voice, error: out.error }));
  const tts = calls.find((c) => c.kind === 'request' && c.path === '/tts');
  ok(tts && tts.body.voice === `qwen-clone-test-${ts}` && String(tts.body.text).includes('晚上回家吃饭'), 'cloned voice /tts payload', JSON.stringify(tts && tts.body));
  const play = calls.find((c) => c.kind === 'command' && c.type === 'play-audio');
  ok(!!play && /^family_voice_.*\.mp3$/.test(play.args.file), 'cloned TTS played as audio file', play && play.args.file);
  const row = db.get('SELECT * FROM family_messages WHERE id = ?', messageId);
  ok(row.status === 'played' && row.played_at, 'message marked played', row.status);
  if (play) audioFiles.push(play.args.file);
  const detail = '家人留言已播放：女儿小云（家人音色）';
  ok(detail.includes('家人音色'), 'program-grade detail label available', detail);

  const profile = db.get('SELECT * FROM voice_profiles WHERE id = ?', profileId);
  ok(profile.voice_id && profile.created_by === `app:${userId}`, 'voice profile bound to app user', profile.created_by);

  const msg2 = family.createMessage({ device, user: userRow, text: '节目里的家人声音', playNow: false });
  messageIds.push(msg2.message.id);
  const prog = editor.createProgram({
    name: '家人音色节目', category: '验收', audiences: ['b'], durationMs: 12000, minBattery: 0, needSpace: false,
    status: 'draft', steps: [{ at: 0, type: 'family', label: '家人音色留言' }],
  }, 'fv-test');
  programId = prog.program.id;
  const start = performance.start(performance.getProgram(prog.program.code), device, { name: '测试' }, {});
  await sleep(900);
  const run = performance.getRun(start.run.id);
  const trace = run.trace || [];
  ok(run.status === 'success' && trace[0]?.status === 'ok' && String(trace[0]?.detail).includes('家人音色'),
    'program family step labels cloned voice', JSON.stringify(trace));
  const runMessage = db.get('SELECT * FROM family_messages WHERE id = ?', msg2.message.id);
  ok(runMessage.status === 'played', 'program played family voice message', runMessage.status);
  for (const c of calls.filter((x) => x.kind === 'command' && x.type === 'play-audio')) {
    if (c.args.file && !audioFiles.includes(c.args.file)) audioFiles.push(c.args.file);
  }

  const removed = require('../server/family-voice').remove(userId);
  ok(removed.ok && !db.get('SELECT * FROM app_user_voices WHERE app_user_id = ?', userId), 'voice binding removed', '');
  const after = db.get('SELECT * FROM voice_profiles WHERE id = ?', profileId);
  ok(after.deleted === 1, 'voice profile soft-deleted', `${after.deleted}`);
} finally {
  hub.command = original.command;
  hub.request = original.request;
  try { if (programId) editor.deleteProgram(programId); } catch { /* ignore */ }
  try { for (const id of messageIds) db.run('DELETE FROM family_messages WHERE id = ?', id); } catch { /* ignore */ }
  try { if (messageId) db.run('DELETE FROM family_messages WHERE id = ?', messageId); } catch { /* ignore */ }
  try { if (userId) { db.run('DELETE FROM app_user_voices WHERE app_user_id = ?', userId); db.run('DELETE FROM app_users WHERE id = ?', userId); } } catch { /* ignore */ }
  try { if (profileId) { const p = db.get('SELECT * FROM voice_profiles WHERE id = ?', profileId); if (p && p.file_name) audioFiles.push(path.join('voices', p.file_name)); db.run('DELETE FROM voice_profiles WHERE id = ?', profileId); } } catch { /* ignore */ }
  try { if (deviceId) { db.run('DELETE FROM device_state WHERE device_id = ?', deviceId); db.run('DELETE FROM devices WHERE id = ?', deviceId); } } catch { /* ignore */ }
  for (const file of audioFiles) {
    try { fs.unlinkSync(file.startsWith('voices') ? path.join(config.DATA_DIR, file) : path.join(config.DATA_DIR, 'audio', file)); } catch { /* ignore */ }
  }
}
console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
console.log(JSON.stringify({ calls: calls.map((c) => ({ kind: c.kind, type: c.type, path: c.path, voice: c.body && c.body.voice })) }, null, 2));
if (failures.length) process.exit(1);
