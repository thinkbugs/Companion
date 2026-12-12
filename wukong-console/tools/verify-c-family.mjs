#!/usr/bin/env node
// C 端验证：家人留言（文字/语音）、每日仪式、个性化节目变量
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import path from 'node:path';
import fs from 'node:fs';

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const DEVICE_ID = Number(process.env.APP_DEVICE_ID || 1);
const results = [];
let audioFile = '';

function record(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}
async function req(pathname, { method = 'GET', token, cookie, csrf, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  const res = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: res.status, data, headers: res.headers };
}
function tinyWav() {
  const sr = 16000, samples = 1600;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(samples * 2, 40);
  return buf.toString('base64');
}

async function main() {
  const admin = await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' } });
  const cookie = (admin.headers.get('set-cookie') || '').split(';')[0];
  const csrf = (await req('/api/auth/me', { cookie })).data.csrf;
  const login = await req('/api/app/v1/auth/login', { method: 'POST', body: { devOpenid: 'c_' + Date.now(), nickname: 'C端验证', consent: true } });
  const token = login.data.token;
  const userId = login.data.user.id;
  const code = (await req(`/api/devices/${DEVICE_ID}/app-code`, { method: 'POST', cookie, csrf, body: { relation: 'owner', ttlSeconds: 600, note: 'c-verify' } })).data.code.code;
  await req('/api/app/v1/bind', { method: 'POST', token, body: { code } });

  const textMsg = await req(`/api/app/v1/devices/${DEVICE_ID}/messages`, { method: 'POST', token, body: { text: '爸，今天降温，记得多穿点。', playNow: false } });
  record('家人文字留言保存', textMsg.status === 200 && textMsg.data.message.text.includes('降温') && textMsg.data.delivered === false);

  const replyMsg = await req(`/api/app/v1/devices/${DEVICE_ID}/messages`, { method: 'POST', token, body: { text: '收到，我会多穿点。', parentId: textMsg.data.message.id, playNow: false } });
  record('家人可回复留言', replyMsg.status === 200 && replyMsg.data.message.parentId === textMsg.data.message.id, replyMsg.data.message && replyMsg.data.message.parentName);

  const audioMsg = await req(`/api/app/v1/devices/${DEVICE_ID}/messages`, { method: 'POST', token, body: { audioBase64: tinyWav(), audioFormat: 'wav', text: '语音留言', playNow: false } });
  record('家人语音留言保存', audioMsg.status === 200 && audioMsg.data.message.hasAudio === true, audioMsg.data.message && audioMsg.data.message.audioFile);
  audioFile = audioMsg.data.message ? audioMsg.data.message.audioFile : '';

  const list = await req(`/api/app/v1/devices/${DEVICE_ID}/messages`, { token });
  record('留言列表可见且带回复关系', list.status === 200 && list.data.messages.length >= 3 && list.data.messages.some((m) => m.parentName));

  const rituals = await req(`/api/app/v1/devices/${DEVICE_ID}/rituals`, { token });
  record('家庭仪式列表可读', rituals.status === 200 && Array.isArray(rituals.data.rituals));

  const created = await req(`/api/app/v1/devices/${DEVICE_ID}/rituals`, { method: 'POST', token, body: { programCode: 'personal_morning', timeOfDay: '07:30', weekdays: [1, 2, 3, 4, 5, 6, 7] } });
  const ritual = created.data.ritual;
  record('创建每日专属早安', created.status === 200 && ritual && ritual.programCode === 'personal_morning', ritual && `${ritual.timeOfDay} ${ritual.programName}`);

  const invalid = await req(`/api/app/v1/devices/${DEVICE_ID}/rituals`, { method: 'POST', token, body: { programCode: 'jq_showcase', timeOfDay: '09:00' } });
  record('非 C 端节目不能设为仪式', invalid.status === 400);

  const toggled = await req(`/api/app/v1/devices/${DEVICE_ID}/rituals/${ritual.id}/toggle`, { method: 'POST', token, body: { enabled: false } });
  record('停用每日仪式', toggled.status === 200 && toggled.data.ritual.enabled === false);
  const removed = await req(`/api/app/v1/devices/${DEVICE_ID}/rituals/${ritual.id}`, { method: 'DELETE', token });
  record('删除每日仪式', removed.status === 200);

  const nowDate = new Date();
  const anniv = await req(`/api/app/v1/devices/${DEVICE_ID}/anniversaries`, {
    method: 'POST', token,
    body: { title: 'C端验证纪念日', personName: 'C端验证', kind: 'enlistment', month: nowDate.getMonth() + 1, day: nowDate.getDate(), year: 2000, programCode: 'anniversary_memory' },
  });
  const annivId = anniv.data.anniversary && anniv.data.anniversary.id;
  record('创建纪念日', anniv.status === 200 && anniv.data.anniversary && anniv.data.anniversary.month === nowDate.getMonth() + 1);
  const annivList = await req(`/api/app/v1/devices/${DEVICE_ID}/anniversaries`, { token });
  record('纪念日列表可读', annivList.status === 200 && annivList.data.anniversaries.some((x) => x.id === annivId));
  let due = [];
  try {
    const modulePath = path.join(process.cwd(), 'server', 'anniversaries.js');
    const annivMod = require(modulePath);
    const yy = nowDate.getFullYear();
    const mm = String(nowDate.getMonth() + 1).padStart(2, '0');
    const dd = String(nowDate.getDate()).padStart(2, '0');
    due = annivMod.dueFor(`${yy}-${mm}-${dd}`).filter((x) => x.id === annivId);
  } catch (e) { due = []; }
  record('纪念日到期匹配', due.length === 1);
  const annivDel = await req(`/api/app/v1/devices/${DEVICE_ID}/anniversaries/${annivId}`, { method: 'DELETE', token });
  record('删除纪念日', annivDel.status === 200);

  const programs = await req(`/api/app/v1/performances?deviceId=${DEVICE_ID}`, { token });
  const personal = (programs.data.programs || []).find((p) => p.code === 'personal_morning');
  record('专属早安节目可用', !!personal, personal && `${personal.durationMs}ms`);
  const annivProgram = (programs.data.programs || []).find((p) => p.code === 'anniversary_memory');
  record('纪念日节目可用', !!annivProgram, annivProgram && `${annivProgram.durationMs}ms`);

  const preview = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/personal_morning/preview`, { method: 'POST', token });
  const labels = ((preview.data.run && preview.data.run.trace) || []).map((x) => x.label + ' ' + x.detail).join(' ');
  record('个性化变量替换为本人称呼', preview.status === 200 && labels.includes('C端验证'), labels.slice(0, 60));

  const familyMsgCount = (await req(`/api/app/v1/devices/${DEVICE_ID}/messages`, { token })).data.messages.length;
  record('留言均写入设备频道', familyMsgCount >= 2, `${familyMsgCount} 条`);

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
  cleanup(userId);
}

function cleanup(userId) {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(process.cwd(), 'data', 'console.db'));
    const rows = db.prepare('SELECT audio_file FROM family_messages WHERE from_user_id = ?').all(userId);
    for (const r of rows) if (r.audio_file) { try { fs.unlinkSync(path.join(process.cwd(), 'data', 'audio', r.audio_file)); } catch { /* ignore */ } }
    db.prepare('DELETE FROM family_messages WHERE from_user_id = ?').run(userId);
    db.prepare('DELETE FROM family_anniversaries WHERE app_user_id = ?').run(userId);
    db.prepare('DELETE FROM app_events WHERE app_user_id = ?').run(userId);
    db.prepare('DELETE FROM performance_schedules WHERE name = ?').run('家庭仪式');
    db.prepare('DELETE FROM app_device_members WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM app_users WHERE id = ?').run(userId);
    db.prepare("DELETE FROM app_bind_codes WHERE note = 'c-verify'").run();
    db.close();
    console.log('已清理 C 端验证数据');
  } catch (e) { console.warn('清理失败：' + e.message); }
}

main().catch((e) => { console.error('verify C error:', e); process.exit(2); });
