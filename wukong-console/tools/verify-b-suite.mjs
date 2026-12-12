#!/usr/bin/env node
// B 端专项验证：30+ 节目、排期 CRUD/真实定时触发、多机同演/停止、员工今日节目单
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const DEVICE_ID = Number(process.env.APP_DEVICE_ID || 1);
const results = [];

function record(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

async function req(path, { method = 'GET', token, cookie, csrf, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: res.status, data, headers: res.headers };
}

function pad(n) { return n < 10 ? '0' + n : '' + n; }
function nextMinute() { const d = new Date(Date.now() + 65000); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function main() {
  const adminLogin = await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' } });
  const cookie = (adminLogin.headers.get('set-cookie') || '').split(';')[0];
  const csrf = (await req('/api/auth/me', { cookie })).data.csrf;

  const { DatabaseSync } = require('node:sqlite');
  const path = require('node:path');
  const seedDb = new DatabaseSync(path.join(process.cwd(), 'data', 'console.db'));
  seedDb.prepare("INSERT INTO handoffs (device_id, person_key, reason, summary, status, created_at) VALUES (?,?,?,?,?,?)").run(DEVICE_ID, 'b-verify', 'B验证-工单', 'B验证-工单摘要', 'pending', Date.now());
  seedDb.prepare("INSERT INTO alerts (type, severity, device_id, message, status, payload, created_at) VALUES (?,?,?,?,?,?,?)").run('service', 'low', DEVICE_ID, 'B验证-告警', 'open', '{}', Date.now());
  seedDb.close();

  {
    const { DatabaseSync } = require('node:sqlite');
    const path = require('node:path');
    const db = new DatabaseSync(path.join(process.cwd(), 'data', 'console.db'));
    db.prepare(`INSERT OR REPLACE INTO performance_programs
      (code, name, subtitle, description, category, audiences, tags, cover, duration_ms, min_battery, need_space, steps, status, sort_order, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('verify_blocked', '验证用不可演节目', '测试', '仅测试', '测试', '["c","b"]', '[]', 'jade', 10000, 100, 0, '[]', 'published', 999, 'verify', Date.now(), Date.now());
    db.close();
  }

  const programs = (await req('/api/performances', { cookie })).data.programs || [];
  record('节目库达到 30+', programs.length >= 30, `${programs.length} 个`);
  record('节目覆盖 15+ 场景分类', new Set(programs.map((p) => p.category)).size >= 15, `${new Set(programs.map((p) => p.category)).size} 类`);

  // 排期 CRUD
  const created = await req('/api/performance-schedules', {
    method: 'POST', cookie, csrf,
    body: { deviceId: DEVICE_ID, programCode: 'verify_blocked', timeOfDay: '23:59', weekdays: [1, 2, 3, 4, 5], name: 'B验证-晚间军体拳' },
  });
  const sched = created.data.schedule;
  record('新增节目排期', created.status === 200 && !!sched && sched.enabled === true, sched ? `${sched.timeOfDay} ${sched.programName}` : '');

  const runNow = await req(`/api/performance-schedules/${sched.id}/run`, { method: 'POST', cookie, csrf });
  record('排期立即开演：低电量记录未开演', runNow.status === 409 && runNow.data.blocked === true, runNow.data.reason || '');
  const afterRun = (await req('/api/performance-schedules', { cookie })).data.schedules.find((s) => s.id === sched.id);
  record('排期记录最近状态', !!afterRun && afterRun.lastStatus === 'blocked', afterRun ? afterRun.lastStatus : 'missing');

  const disabled = await req(`/api/performance-schedules/${sched.id}`, { method: 'PATCH', cookie, csrf, body: { enabled: false } });
  record('停用排期', disabled.status === 200 && disabled.data.schedule.enabled === false);
  const removed = await req(`/api/performance-schedules/${sched.id}`, { method: 'DELETE', cookie, csrf });
  record('删除排期', removed.status === 200);

  // 真实定时触发（下一分钟；电量不足 → blocked）
  const schedTime = nextMinute();
  const timer = await req('/api/performance-schedules', {
    method: 'POST', cookie, csrf,
    body: { deviceId: DEVICE_ID, programCode: 'verify_blocked', timeOfDay: schedTime, weekdays: [1, 2, 3, 4, 5, 6, 7], name: 'B验证-定时触发' },
  });
  const timerId = timer.data.schedule.id;
  let fired = null;
  for (let i = 0; i < 20; i += 1) {
    await sleep(5000);
    const list = (await req('/api/performance-schedules', { cookie })).data.schedules;
    const row = list.find((s) => s.id === timerId);
    if (row && row.lastStatus && row.lastStatus !== '') { fired = row; break; }
  }
  record('定时器到点真实触发', !!fired && fired.lastStatus === 'blocked', fired ? `${fired.lastRunDate} ${fired.lastStatus}` : 'timeout');
  await req(`/api/performance-schedules/${timerId}`, { method: 'DELETE', cookie, csrf });

  // 多机同演：电量不足 → 全部跳过
  const groupBlocked = await req('/api/performance-groups/run', {
    method: 'POST', cookie, csrf, body: { programCode: 'verify_blocked', deviceIds: [DEVICE_ID], leadMs: 1500 },
  });
  record('多机同演：不满足条件时拒绝', groupBlocked.status === 409 && Array.isArray(groupBlocked.data.skipped), groupBlocked.data.skipped ? groupBlocked.data.skipped[0].reason : '');

  // 多机同演：纯语音节目（低门槛）真实开演并停止
  const group = await req('/api/performance-groups/run', {
    method: 'POST', cookie, csrf, body: { programCode: 'goodnight_story', deviceIds: [DEVICE_ID], leadMs: 1500 },
  });
  record('多机同演：可演设备开演', group.status === 200 && group.data.group && group.data.group.runs.length === 1,
    group.data.group ? `${group.data.group.groupKey} / ${group.data.group.status}` : '');
  if (group.data.group) {
    await sleep(2600);
    const before = await req('/api/performance-groups/' + group.data.group.groupKey, { cookie });
    record('多机同演：可查询运行状态', before.status === 200 && ['scheduled', 'running', 'success', 'partial'].includes(before.data.group.status), before.data.group.status);
    const stopped = await req('/api/performance-groups/' + group.data.group.groupKey + '/stop', { method: 'POST', cookie, csrf });
    record('多机同演：一键停止', stopped.status === 200, stopped.data.group ? stopped.data.group.status : '');
  }

  // 员工今日节目单
  const dev = 'b_verify_' + Date.now();
  const appLogin = await req('/api/app/v1/auth/login', { method: 'POST', body: { devOpenid: dev, nickname: 'B验证', consent: true } });
  const token = appLogin.data.token;
  const userId = appLogin.data.user.id;
  await req(`/api/app-users/${userId}`, { method: 'PATCH', cookie, csrf, body: { role: 'staff', orgId: 1 } });
  const todaySchedule = await req('/api/performance-schedules', {
    method: 'POST', cookie, csrf,
    body: { deviceId: DEVICE_ID, programCode: 'verify_blocked', timeOfDay: '08:00', weekdays: [1, 2, 3, 4, 5, 6, 7], name: 'B验证-员工今日' },
  });
  const staff = await req('/api/app/v1/staff/overview', { token });
  record('员工工作台返回今日节目单', staff.status === 200 && Array.isArray(staff.data.schedules) && staff.data.schedules.some((s) => s.id === todaySchedule.data.schedule.id),
    `${staff.data.schedules ? staff.data.schedules.length : 0} 场`);
  const staffRun = await req(`/api/app/v1/staff/schedules/${todaySchedule.data.schedule.id}/run`, { method: 'POST', token });
  record('员工可立即开演（低电量记录未开演）', staffRun.status === 409 && staffRun.data.blocked === true, staffRun.data.reason || '');
  await req(`/api/performance-schedules/${todaySchedule.data.schedule.id}`, { method: 'DELETE', cookie, csrf });

  const db2 = new DatabaseSync(path.join(process.cwd(), 'data', 'console.db'));
  const hRow = db2.prepare("SELECT id FROM handoffs WHERE reason = 'B验证-工单' ORDER BY id DESC LIMIT 1").get();
  const aRow = db2.prepare("SELECT id FROM alerts WHERE message = 'B验证-告警' ORDER BY id DESC LIMIT 1").get();
  db2.close();
  const rHandoff = await req(`/api/app/v1/staff/handoffs/${hRow.id}/resolve`, { method: 'POST', token });
  const rAlert = await req(`/api/app/v1/staff/alerts/${aRow.id}/resolve`, { method: 'POST', token });
  record('员工手机处理转人工工单', rHandoff.status === 200 && rHandoff.data.status === 'resolved');
  record('员工手机处理告警', rAlert.status === 200 && rAlert.data.status === 'resolved');

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
  cleanup();
}

function cleanup() {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const path = require('node:path');
    const db = new DatabaseSync(path.join(process.cwd(), 'data', 'console.db'));
    db.prepare("DELETE FROM performance_schedules WHERE name LIKE 'B验证-%'").run();
    db.prepare("DELETE FROM performance_programs WHERE code = 'verify_blocked'").run();
    db.prepare("DELETE FROM handoffs WHERE reason = 'B验证-工单'").run();
    db.prepare("DELETE FROM alerts WHERE message = 'B验证-告警'").run();
    db.prepare("DELETE FROM app_device_members WHERE user_id IN (SELECT id FROM app_users WHERE nickname = 'B验证')").run();
    db.prepare("DELETE FROM app_users WHERE nickname = 'B验证'").run();
    db.close();
    console.log('已清理 B 端验证数据');
  } catch (e) {
    console.warn('清理失败：' + e.message);
  }
}

main().catch((e) => { console.error('verify B suite error:', e); process.exit(2); });
