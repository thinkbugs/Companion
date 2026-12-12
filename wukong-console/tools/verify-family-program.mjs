import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const db = require('../server/db');
const config = require('../server/config');
const hub = require('../server/hub-client');

const calls = [];
const originalCommand = hub.command;
hub.command = async (sn, type, args) => {
  calls.push({ sn, type, args });
  return { ok: true, status: 200, data: { ok: true } };
};
const performance = require('../server/performance');
const editor = require('../server/performance-editor');
const family = require('../server/family');

let passed = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) { passed++; console.log(`PASS ${label}`); }
  else { failures.push(label); console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = Date.now().toString(36);
let deviceId = 0;
let userId = 0;
let programId = 0;
let messageIds = [];
let audioFiles = [];

try {
  const user = db.run("INSERT INTO app_users (openid, nickname, role, status, consent_at, created_at) VALUES (?,?,?,?,?,?)",
    `family_test_${ts}`, '女儿小云', 'family', 'active', Date.now(), Date.now());
  userId = Number(user.lastInsertRowid);
  const dev = db.run(`INSERT INTO devices (sn, name, model, ip, sdk_port, group_name, capability, notes, deleted, created_at, protocol, settings, owner_type, activation_status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    `FAMTEST${ts}`, '家人留言测试设备', 'Alpha Mini', '127.0.0.1', 8800, '测试', '{}', 'temp', 0, Date.now(), 'mini', '{}', 'none', 'active');
  deviceId = Number(dev.lastInsertRowid);
  db.run('INSERT INTO device_state (device_id, online, sdk_online, battery, updated_at) VALUES (?,?,?,?,?)',
    deviceId, 1, 1, 90, Date.now());
  const device = db.get('SELECT * FROM devices WHERE id = ?', deviceId);
  const userRow = db.get('SELECT * FROM app_users WHERE id = ?', userId);

  const textMsg = family.createMessage({ device, user: userRow, text: '记得按时吃药，晚上早点休息。', playNow: false });
  messageIds.push(textMsg.message.id);
  const audioMsg = family.createMessage({
    device, user: userRow, text: '这是妈妈录给你的语音。',
    audioBase64: Buffer.from('fake-mp3-bytes-for-mock').toString('base64'), audioFormat: 'mp3', playNow: false,
  });
  messageIds.push(audioMsg.message.id);
  for (const id of messageIds) {
    const row = db.get('SELECT * FROM family_messages WHERE id = ?', id);
    if (row.audio_file) audioFiles.push(row.audio_file);
  }
  ok(audioMsg.message.hasAudio, 'family audio message stored', '');

  const created = editor.createProgram({
    name: '家人留言节目', category: '验收', audiences: ['b'], durationMs: 15000, minBattery: 0, needSpace: false,
    status: 'draft', steps: [{ at: 0, type: 'family', label: '家人留言' }],
  }, 'family-test');
  programId = created.program?.id;
  ok(!!created.program && created.program.stepCount === 1, 'program with family step created', JSON.stringify(created.error || created.program?.steps));

  const program = performance.getProgram('family_such') || performance.getProgram(created.program.code);
  const start1 = performance.start(program, device, { name: '测试' }, {});
  ok(!start1.error, 'first family run starts', JSON.stringify(start1.error));
  await sleep(900);
  const run1 = performance.getRun(start1.run.id);
  const trace1 = run1.trace || [];
  ok(run1.status === 'success' && trace1[0]?.status === 'ok', 'latest pending family message played', JSON.stringify(trace1));
  ok(calls.some((c) => c.type === 'play-audio' && c.args.file === audioMsg.message.audioFile), 'audio original played first', JSON.stringify(calls.map((c) => c.type)));
  const audioRow = db.get('SELECT * FROM family_messages WHERE id = ?', audioMsg.message.id);
  ok(audioRow.status === 'played' && audioRow.played_at, 'audio message marked played', audioRow.status);

  const start2 = performance.start(program, device, { name: '测试' }, {});
  await sleep(900);
  const run2 = performance.getRun(start2.run.id);
  const trace2 = run2.trace || [];
  ok(run2.status === 'success' && trace2[0]?.status === 'ok', 'next pending text message played', JSON.stringify(trace2));
  ok(calls.some((c) => c.type === 'say' && String(c.args.text).includes('女儿小云')), 'text fallback uses family speaker', JSON.stringify(calls.filter((c) => c.type === 'say').slice(-1)));
  const textRow = db.get('SELECT * FROM family_messages WHERE id = ?', textMsg.message.id);
  ok(textRow.status === 'played', 'text message marked played', textRow.status);

  const start3 = performance.start(program, device, { name: '测试' }, {});
  await sleep(900);
  const run3 = performance.getRun(start3.run.id);
  const trace3 = run3.trace || [];
  ok(run3.status === 'success' && trace3[0]?.status === 'skipped', 'no pending message is honestly skipped', JSON.stringify(trace3));

  const validate = editor.validate({
    name: '家人留言节目', audiences: ['b'],
    steps: [{ at: 0, type: 'family', messageId: 999999 }],
  }, program);
  ok(validate.errors.length === 0 && validate.warnings.some((x) => x.includes('指定留言')), 'specific message warns about device scope', JSON.stringify(validate.warnings));
} finally {
  hub.command = originalCommand;
  try { if (programId) editor.deleteProgram(programId); } catch { /* ignore */ }
  try { for (const id of messageIds) db.run('DELETE FROM family_messages WHERE id = ?', id); } catch { /* ignore */ }
  try { if (deviceId) { db.run('DELETE FROM device_state WHERE device_id = ?', deviceId); db.run('DELETE FROM devices WHERE id = ?', deviceId); } } catch { /* ignore */ }
  try { if (userId) db.run('DELETE FROM app_users WHERE id = ?', userId); } catch { /* ignore */ }
  for (const file of audioFiles) {
    try { fs.unlinkSync(path.join(config.DATA_DIR, 'audio', file)); } catch { /* ignore */ }
  }
}
console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
console.log(JSON.stringify({ calls: calls.map((c) => ({ type: c.type, file: c.args.file || '', text: (c.args.text || '').slice(0, 40) })) }, null, 2));
if (failures.length) process.exit(1);
