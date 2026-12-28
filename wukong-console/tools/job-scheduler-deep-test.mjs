#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UTC = (y, mo, d, h, mi, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s, 0);

function argValue(name, fallback = '') {
  const argv = process.argv.slice(2);
  const pref = `--${name}=`;
  const eq = argv.find((a) => a.startsWith(pref));
  if (eq !== undefined) return eq.slice(pref.length);
  const idx = argv.indexOf(`--${name}`);
  return idx >= 0 && argv[idx + 1] !== undefined ? argv[idx + 1] : fallback;
}
const OUT = argValue('out', '');
const report = { ok: false, status: 'FAIL', fakeClock: {}, checks: {}, direct: {}, api: {}, cleanup: {} };
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
function jsonResponse(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

// ---------- Part A: direct scheduler/integration tests on isolated temp DB ----------
const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-sched-deep-a-'));
const cfgA = path.join(dirA, 'config.json');
fs.writeFileSync(cfgA, JSON.stringify({
  host: '127.0.0.1', port: 1, hubUrl: 'http://127.0.0.1:1', hubToken: 'deep-a',
  controlMode: 'companion', companionPort: 1, companionToken: '',
  admin: { username: 'admin', password: 'DeepA@2026' },
  robots: [{ sn: 'DEEPSCHEDA01', name: 'Deep A 设备', ip: '127.0.0.1', sdkPort: 8800 }],
}, null, 2), 'utf8');
process.env.WC_DATA_DIR = dirA;
process.env.WC_CONFIG_FILE = cfgA;
process.env.WC_DISABLE_HUB_SYNC = '1';
process.env.WC_DISABLE_AICONTROL_SYNC = '1';
const require = createRequire(import.meta.url);
const db = require(path.join(root, 'server', 'db.js'));
const scheduler = require(path.join(root, 'server', 'job-scheduler.js'));
const jobRuntime = require(path.join(root, 'server', 'job-runtime.js'));
const { now } = require(path.join(root, 'server', 'util.js'));

let dirB = '';
let srv = null;

async function waitSessionDone(id, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = db.get('SELECT * FROM job_sessions WHERE id = ?', id);
    if (last && ['completed', 'failed', 'aborted'].includes(last.status)) return last;
    await sleep(20);
  }
  throw new Error(`direct session ${id} not completed (last=${last && last.status}, error=${last && last.error})`);
}

function insertJob(code, name, steps, tools) {
  const ts = now();
  const r = db.run(
    'INSERT INTO job_definitions (code,name,role,description,status,current_version,config_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    code, name, 'test', 'B7 isolated test job', 'published', 1, '{}', ts, ts
  );
  const id = Number(r.lastInsertRowid);
  const manifest = { code, name, role: 'test', description: '', prompt: '', tools: tools || steps.map((s) => s.tool), steps };
  db.run(
    'INSERT INTO job_versions (job_id,version,manifest_json,prompt,tools_json,guards_json,changelog,created_by,created_at,published_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    id, 1, JSON.stringify(manifest), '', JSON.stringify(tools || steps.map((s) => s.tool)), '{}', 'deep-test', 'deep-test', ts, ts
  );
  return id;
}
function insertDevice(sn, name) {
  const ts = now();
  const r = db.run(
    'INSERT INTO devices (sn,name,ip,org_id,deleted,activation_status,owner_type,protocol,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    sn, name, '127.0.0.1', 1, 0, 'active', 'org', 'companion', ts, ts
  );
  return Number(r.lastInsertRowid);
}
function insertShift({ jobId, deviceId, name, cron = '* * * * *', timezone = 'Asia/Shanghai', params = { mock: true }, nextRunAt, createdAt }) {
  const id = require('node:crypto').randomUUID();
  const ts = createdAt || now();
  db.run(
    'INSERT INTO job_shifts (id,job_id,device_id,name,cron,timezone,enabled,params_json,last_run_at,next_run_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    id, jobId, deviceId, name, cron, timezone, 1, JSON.stringify(params), null, nextRunAt === undefined ? null : nextRunAt, ts, ts
  );
  return id;
}
function shiftAudits(id) {
  return db.all("SELECT * FROM audit_logs WHERE action = 'job.shift.run' AND target = ? ORDER BY id", id)
    .map((a) => ({ id: a.id, detail: JSON.parse(a.detail || '{}') }));
}

async function api(port, method, pathname, body, ctx = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (ctx.cookie) headers.Cookie = ctx.cookie;
  if (ctx.csrf && method !== 'GET') headers['x-csrf-token'] = ctx.csrf;
  if (ctx.hubToken) headers['x-hub-token'] = ctx.hubToken;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data };
}
async function loginAdmin(port, admin) {
  const raw = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: admin.username, password: admin.password }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await raw.json().catch(() => null);
  if (raw.status !== 200 || !data) throw new Error(`admin login failed HTTP ${raw.status}`);
  const m = /wc_sid=([^;]+)/.exec(raw.headers.get('set-cookie') || '');
  if (!m) throw new Error('admin login missing cookie');
  return { cookie: `wc_sid=${m[1]}`, csrf: data.csrf };
}
async function waitHealth(port, child, logs) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`isolated api server exited early code=${child.exitCode}: ${logs.join('').slice(-1000)}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (r.status === 200) return true;
    } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error(`isolated api server health timeout: ${logs.join('').slice(-1000)}`);
}
async function stopServer(s) {
  const child = s && (s.child || s);
  if (!child || typeof child.kill !== 'function' || child.exitCode !== null) return true;
  const exited = new Promise((resolve) => child.once('exit', () => resolve(true)));
  child.kill('SIGTERM');
  const done = await Promise.race([exited, sleep(3500).then(() => false)]);
  if (!done && child.exitCode === null) {
    child.kill('SIGKILL');
    await Promise.race([exited, sleep(1500)]);
  }
  return child.exitCode !== null || child.killed;
}

try {
  // 1) Pure holiday/blocked date skip + next_run_at
  const fakeNow = UTC(2030, 1, 7, 1, 0, 0); // 2030-01-07 09:00 Asia/Shanghai
  report.fakeClock = { epochMs: fakeNow, iso: new Date(fakeNow).toISOString() };
  const replaced = scheduler.replaceBlockedDates(['2030-01-07', { date: '2030-01-08', name: '禁排日' }]);
  expect(replaced.length === 2 && replaced[1].name === '禁排日', 'blocked dates replace');
  const blocked = scheduler.getBlockedDates();
  expect(blocked.has('2030-01-07') && blocked.has('2030-01-08'), 'blocked set loaded');
  const nextSkip = scheduler.computeNextRun('0 9 * * *', 'Asia/Shanghai', fakeNow, blocked);
  expect(nextSkip === UTC(2030, 1, 9, 1, 0, 0), `blocked computeNextRun=${new Date(nextSkip).toISOString()}`);
  const nextUnblocked = scheduler.computeNextRun('0 9 * * *', 'Asia/Shanghai', fakeNow);
  expect(nextUnblocked === UTC(2030, 1, 8, 1, 0, 0), `unblocked computeNextRun=${new Date(nextUnblocked).toISOString()}`);

  const ts0 = now();
  const dev1 = db.get('SELECT id FROM devices WHERE sn = ?', 'DEEPSCHEDA01').id;
  const jobA = insertJob('rot_a', '轮换A', [{ seq: 1, kind: 'note', title: '记录', tool: 'log', args: { event: 'rot_a' } }]);
  const jobB = insertJob('rot_b', '轮换B', [{ seq: 1, kind: 'note', title: '记录', tool: 'log', args: { event: 'rot_b' } }]);
  const jobC = insertJob('rot_c', '轮换C', [{ seq: 1, kind: 'note', title: '记录', tool: 'log', args: { event: 'rot_c' } }]);
  const jobD = insertJob('rot_d', '轮换D', [{ seq: 1, kind: 'note', title: '记录', tool: 'log', args: { event: 'rot_d' } }]);
  const holidayShift = insertShift({ jobId: jobA, deviceId: dev1, name: '节假日班次', cron: '* * * * *', nextRunAt: fakeNow, createdAt: ts0 + 1 });
  const tHoliday = scheduler.tick(fakeNow);
  const hSkip = tHoliday.skipped.find((x) => x.shiftId === holidayShift);
  expect(tHoliday.started.length === 0 && hSkip && hSkip.reason === 'blocked_date' && hSkip.blockedDate === '2030-01-07', `holiday skip=${JSON.stringify(tHoliday.skipped)}`);
  const hRow = db.get('SELECT * FROM job_shifts WHERE id = ?', holidayShift);
  expect(hRow.next_run_at === UTC(2030, 1, 8, 16, 0, 0), `holiday postponed next=${new Date(hRow.next_run_at).toISOString()}`);
  expect(shiftAudits(holidayShift).some((a) => a.detail.reason === 'blocked_date' && a.detail.outcome === 'skipped'), 'holiday audit');
  // clear holidays; due shift runs
  scheduler.replaceBlockedDates([]);
  db.run('UPDATE job_shifts SET next_run_at = ? WHERE id = ?', fakeNow, holidayShift);
  const tAfterHoliday = scheduler.tick(fakeNow + 1000);
  expect(tAfterHoliday.started.some((x) => x.shiftId === holidayShift), 'after clearing blocked date shift starts');
  await waitSessionDone(tAfterHoliday.started.find((x) => x.shiftId === holidayShift).sessionId);
  db.run('UPDATE job_shifts SET enabled = 0 WHERE id = ?', holidayShift);
  report.direct.holiday = {
    blocked: [...blocked], nextSkip: new Date(nextSkip).toISOString(), nextUnblocked: new Date(nextUnblocked).toISOString(),
    tickSkip: hSkip, nextRunAtAfterSkip: new Date(hRow.next_run_at).toISOString(),
    audit: shiftAudits(holidayShift).find((a) => a.detail.reason === 'blocked_date'),
    resumedAfterClear: true,
  };
  report.checks.holidayBlockedDates = true;

  // 2) Rotation by sequence over 4 jobs, persisted position
  const rotShift = insertShift({ jobId: jobA, deviceId: dev1, name: '轮换班次', cron: '* * * * *', nextRunAt: null, createdAt: ts0 + 10 });
  const rotSet = scheduler.setShiftRotation(rotShift, { jobCodes: ['rot_a', 'rot_b', 'rot_c', 'rot_d'], mode: 'sequence' });
  expect(rotSet.configured && rotSet.mode === 'sequence' && rotSet.position === 0 && rotSet.jobCodes.length === 4, 'rotation set');
  const seqExpected = ['rot_a', 'rot_b', 'rot_c', 'rot_d', 'rot_a'];
  const seqObserved = [];
  const seqPositions = [];
  for (let i = 0; i < 5; i++) {
    const t = fakeNow + (i + 5) * 60000;
    db.run('UPDATE job_shifts SET next_run_at = ? WHERE id = ?', t, rotShift);
    const tr = scheduler.tick(t);
    const started = tr.started.find((x) => x.shiftId === rotShift);
    expect(started, `sequence rotation tick ${i} not started: ${JSON.stringify(tr.skipped)}`);
    const sess = await waitSessionDone(started.sessionId);
    const def = db.get('SELECT code FROM job_definitions WHERE id = ?', sess.job_id);
    seqObserved.push(def.code);
    seqPositions.push(scheduler.getShiftRotation(rotShift).position);
    expect(new Date(started.dueAt).getUTCMinutes() === (t / 60000) % 60, 'due clock');
  }
  expect(JSON.stringify(seqObserved) === JSON.stringify(seqExpected), `sequence rotation observed=${JSON.stringify(seqObserved)}`);
  expect(JSON.stringify(seqPositions) === JSON.stringify([1, 2, 3, 0, 1]), `sequence positions=${JSON.stringify(seqPositions)}`);
  const rotRow = db.get('SELECT * FROM job_shift_rotations WHERE shift_id = ?', rotShift);
  expect(rotRow && Number(rotRow.position) === 1, 'rotation position persisted in DB');
  report.direct.rotationSequence = { jobCodes: rotSet.jobCodes, observed: seqObserved, positions: seqPositions, dbPosition: rotRow.position };
  report.checks.rotationSequence = true;
  db.run('UPDATE job_shifts SET enabled = 0 WHERE id = ?', rotShift);

  // 3) Rotation by date (local day ordinal modulo N)
  const dateShift = insertShift({ jobId: jobA, deviceId: dev1, name: '日期轮换班次', cron: '0 9 * * *', nextRunAt: null, createdAt: ts0 + 20 });
  scheduler.setShiftRotation(dateShift, { jobCodes: ['rot_a', 'rot_b', 'rot_c', 'rot_d'], mode: 'date' });
  const codes = ['rot_a', 'rot_b', 'rot_c', 'rot_d'];
  const dayIdx = (ms) => Math.floor((ms + 8 * 3600 * 1000) / 86400000);
  const day1 = UTC(2031, 3, 3, 1, 0, 0); // 09:00 Shanghai
  const day2 = UTC(2031, 3, 4, 1, 0, 0);
  const exp1 = codes[((dayIdx(day1) % 4) + 4) % 4];
  const exp2 = codes[((dayIdx(day2) % 4) + 4) % 4];
  const dateObserved = [];
  for (const t of [day1, day2]) {
    // clear active busy if previous session still around (wait done below)
    db.run('UPDATE job_shifts SET next_run_at = ? WHERE id = ?', t, dateShift);
    const tr = scheduler.tick(t);
    const st = tr.started.find((x) => x.shiftId === dateShift);
    expect(st, `date rotation tick not started: ${JSON.stringify(tr.skipped)}`);
    const sess = await waitSessionDone(st.sessionId);
    dateObserved.push(db.get('SELECT code FROM job_definitions WHERE id = ?', sess.job_id).code);
  }
  expect(dateObserved[0] === exp1 && dateObserved[1] === exp2 && exp2 !== exp1, `date rotation observed=${JSON.stringify(dateObserved)} expected=${exp1},${exp2}`);
  const dateRotView = scheduler.getShiftRotation(dateShift);
  expect(dateRotView.mode === 'date' && dateRotView.position === (((((dayIdx(day2) % 4) + 4) % 4) + 1) % 4), `date rotation position=${dateRotView.position}`);
  db.run('UPDATE job_shifts SET enabled = 0 WHERE id = ?', dateShift);
  report.direct.rotationDate = { expected: [exp1, exp2], observed: dateObserved, positionAfter: dateRotView.position };
  report.checks.rotationDate = true;

  // 4) Conflict: two due shifts same device in same tick -> one started, other conflict + audit + postponed
  const dev2 = insertDevice('DEEPSCHEDB02', 'Deep B 设备');
  const conflictA = insertShift({ jobId: jobA, deviceId: dev2, name: '冲突班次1', cron: '* * * * *', nextRunAt: fakeNow + 300000, createdAt: ts0 + 100 });
  const conflictB = insertShift({ jobId: jobB, deviceId: dev2, name: '冲突班次2', cron: '* * * * *', nextRunAt: fakeNow + 300000, createdAt: ts0 + 101 });
  const tConflict = fakeNow + 300000;
  const trConflict = scheduler.tick(tConflict);
  const startsForDev2 = trConflict.started.filter((x) => x.deviceId === dev2);
  const skipConflict = trConflict.skipped.find((x) => x.shiftId === conflictB);
  expect(startsForDev2.length === 1 && startsForDev2[0].shiftId === conflictA, `conflict started=${JSON.stringify(startsForDev2)}`);
  expect(skipConflict && skipConflict.reason === 'conflict' && skipConflict.conflictingShiftId === conflictA && skipConflict.activeSessionId === startsForDev2[0].sessionId, `conflict skip=${JSON.stringify(skipConflict)}`);
  expect(trConflict.started.some((x) => x.shiftId === conflictB) === false, 'conflict shift must not start');
  const conflictBRow = db.get('SELECT * FROM job_shifts WHERE id = ?', conflictB);
  expect(conflictBRow.next_run_at === UTC(2030, 1, 7, 1, 6, 0), `conflict postponed next=${conflictBRow.next_run_at} ${new Date(conflictBRow.next_run_at).toISOString()}`);
  expect(shiftAudits(conflictB).some((a) => a.detail.reason === 'conflict' && a.detail.outcome === 'skipped' && a.detail.conflictingShiftId === conflictA), 'conflict audit');
  const dev2Sessions = db.all('SELECT * FROM job_sessions WHERE device_id = ?', dev2);
  expect(dev2Sessions.length === 1 && dev2Sessions[0].id === startsForDev2[0].sessionId, 'only one session for conflicting device');
  await waitSessionDone(startsForDev2[0].sessionId);
  db.run('UPDATE job_shifts SET enabled = 0 WHERE id IN (?, ?)', conflictA, conflictB);
  report.direct.conflict = {
    started: startsForDev2[0], skipped: skipConflict,
    secondShiftNextRunAt: conflictBRow.next_run_at,
    secondShiftAudit: shiftAudits(conflictB).find((a) => a.detail.reason === 'conflict'),
    deviceSessionCount: dev2Sessions.length,
  };
  report.checks.conflictSameTick = true;

  // 5) Pure trigger cooldown/busy via scheduler.triggerEvent fake clock (no HTTP)
  const rule = scheduler.createEventTrigger({
    name: 'direct event', eventCode: 'direct.event', jobId: jobA, deviceId: dev1,
    params: { mock: true }, cooldownMs: 60000,
  });
  const ev1 = scheduler.triggerEvent({ eventCode: 'direct.event', deviceId: dev1, at: fakeNow + 500000 });
  expect(ev1.matched === 1 && ev1.triggered.length === 1, `direct trigger1=${JSON.stringify(ev1)}`);
  await waitSessionDone(ev1.triggered[0].sessionId);
  const ev2 = scheduler.triggerEvent({ eventCode: 'direct.event', deviceId: dev1, at: fakeNow + 510000 });
  expect(ev2.triggered.length === 0 && ev2.skipped.some((x) => x.reason === 'cooldown'), `direct trigger cooldown=${JSON.stringify(ev2.skipped)}`);
  // active session conflict: create busy session on dev1, then cooldown=0 rule
  const busyId = require('node:crypto').randomUUID();
  db.run(
    'INSERT INTO job_sessions (id,job_id,job_version,device_id,app_user_id,status,goal,params_json,context_json,plan_json,started_at,last_heartbeat_at,resume_count) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0)',
    busyId, jobA, 1, dev1, null, 'running', 'busy', '{}', '{}', '{}', now(), now()
  );
  scheduler.updateEventTrigger(rule.id, { cooldownMs: 0 });
  const ev3 = scheduler.triggerEvent({ eventCode: 'direct.event', deviceId: dev1, at: fakeNow + 600000 });
  expect(ev3.triggered.length === 0 && ev3.skipped.some((x) => x.reason === 'device_busy' && x.activeSessionId === busyId), `direct trigger busy=${JSON.stringify(ev3.skipped)}`);
  db.run('DELETE FROM job_sessions WHERE id = ?', busyId);
  const evAudits = db.all("SELECT * FROM audit_logs WHERE action = 'job.event.trigger' AND target = ? ORDER BY id", rule.id).map((a) => ({ detail: JSON.parse(a.detail || '') }));
  expect(evAudits.some((a) => a.detail.outcome === 'started') && evAudits.some((a) => a.detail.reason === 'cooldown') && evAudits.some((a) => a.detail.reason === 'device_busy'), 'direct trigger audits');
  report.direct.eventTrigger = {
    ruleId: rule.id, first: ev1, cooldownSkipped: ev2.skipped, busySkipped: ev3.skipped,
    audits: evAudits.map((a) => ({ outcome: a.detail.outcome, reason: a.detail.reason || '', jobCode: a.detail.jobCode || '' })),
  };
  report.checks.directEventTriggerCooldownBusy = true;

  // close direct DB before removing temp dir
  try { db.db.close(); } catch { /* ignore */ }
  let dirARemoved = false;
  try { fs.rmSync(dirA, { recursive: true, force: true }); dirARemoved = !fs.existsSync(dirA); } catch { dirARemoved = false; }
  expect(dirARemoved, 'direct temp dir removed');
  report.cleanup.directTempRemoved = dirARemoved;

  // ---------- Part B: Admin/internal API integration on isolated server ----------
  const port = await freePort();
  dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-sched-deep-b-'));
  const cfgBPath = path.join(dirB, 'config.json');
  const hubToken = 'deep-b-hub-token';
  const admin = { username: 'admin', password: 'DeepB@2026' };
  fs.writeFileSync(cfgBPath, JSON.stringify({
    host: '127.0.0.1', port, hubUrl: 'http://127.0.0.1:1', hubToken,
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion', companionPort: 1, companionToken: '',
    admin, robots: [{ sn: 'DEEPSCHEDB01', name: 'Deep B 设备', ip: '127.0.0.1', sdkPort: 8800 }],
  }, null, 2), 'utf8');
  const logs = [];
  srv = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: {
      ...process.env,
      WC_DATA_DIR: dirB, WC_CONFIG_FILE: cfgBPath,
      WC_DISABLE_HUB_SYNC: '1', WC_DISABLE_AICONTROL_SYNC: '1',
      WC_PORT: String(port), WC_HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout.on('data', (c) => { logs.push(String(c)); if (logs.length > 200) logs.shift(); });
  srv.stderr.on('data', (c) => { logs.push(String(c)); if (logs.length > 200) logs.shift(); });
  await waitHealth(port, srv, logs);
  const auth = await loginAdmin(port, admin);
  report.api.isolated = { port, dataDir: path.basename(dirB) };
  report.checks.apiServerHealth = true;

  async function apiWaitSession(id, expected = ['completed'], timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      const r = await api(port, 'GET', `/api/job-sessions/${id}`, undefined, auth);
      last = r.data && r.data.session;
      if (last && expected.includes(last.status)) return last;
      await sleep(100);
    }
    throw new Error(`api session ${id} did not reach ${expected.join('/')} (last=${last && last.status}, error=${last && last.error})`);
  }

  // Calendar API read/write
  const calPut = await api(port, 'PUT', '/api/job-calendar', { dates: ['2030-10-01', { date: '2030-10-02', name: '国庆禁排' }] }, auth);
  expect(calPut.status === 200 && JSON.stringify(calPut.data.blockedDates) === JSON.stringify(['2030-10-01', '2030-10-02']), `calendar put=${calPut.status} ${JSON.stringify(calPut.data)}`);
  const calGet = await api(port, 'GET', '/api/job-calendar', undefined, auth);
  expect(calGet.status === 200 && calGet.data.items.length === 2 && calGet.data.items[1].name === '国庆禁排' && calGet.data.blockedDates.length === 2, 'calendar get');
  const calBad = await api(port, 'PUT', '/api/job-calendar', { dates: ['2030-02-30'] }, auth);
  expect(calBad.status === 400 && calBad.data.code === 'invalid_date', `calendar invalid=${calBad.status}`);
  const calClear = await api(port, 'PUT', '/api/job-calendar', { dates: [] }, auth);
  expect(calClear.status === 200 && calClear.data.blockedDates.length === 0, 'calendar clear');
  const calUnauth = await api(port, 'GET', '/api/job-calendar');
  expect(calUnauth.status === 401, `calendar unauth=${calUnauth.status}`);
  report.api.calendar = { put: calPut.data, get: calGet.data, invalid: calBad.status, clear: calClear.data, unauth: calUnauth.status };
  report.checks.calendarAdminApi = true;

  // Create trigger test jobs through Admin API
  const job1 = await api(port, 'POST', '/api/jobs', {
    code: 'trigger_probe', name: '触发测试岗位', role: 'test',
    manifest: { code: 'trigger_probe', name: '触发测试岗位', role: 'test', tools: ['log'], steps: [{ seq: 1, kind: 'note', title: '记录', tool: 'log', args: { event: 'trigger_probe' } }] },
    prompt: '', tools: ['log'], guards: {},
  }, auth);
  expect(job1.status === 200, `create trigger_probe HTTP ${job1.status}`);
  const pub1 = await api(port, 'POST', `/api/jobs/${job1.data.job.id}/publish`, {}, auth);
  expect(pub1.status === 200, `publish trigger_probe HTTP ${pub1.status}: ${JSON.stringify(pub1.data)}`);
  const jobSlow = await api(port, 'POST', '/api/jobs', {
    code: 'trigger_slow', name: '慢岗位测试', role: 'test',
    manifest: { code: 'trigger_slow', name: '慢岗位测试', role: 'test', tools: ['wait'], steps: [{ seq: 1, kind: 'act', title: '等待', tool: 'wait', args: { ms: 1200 } }] },
    prompt: '', tools: ['wait'], guards: {},
  }, auth);
  expect(jobSlow.status === 200, `create trigger_slow HTTP ${jobSlow.status}`);
  const pubSlow = await api(port, 'POST', `/api/jobs/${jobSlow.data.job.id}/publish`, {}, auth);
  expect(pubSlow.status === 200, `publish trigger_slow HTTP ${pubSlow.status}`);

  // Event trigger CRUD
  const trCreate = await api(port, 'POST', '/api/job-event-triggers', {
    name: '设备上线触发', eventCode: 'device.online', jobCode: 'trigger_probe', deviceId: 1,
    params: { mock: true }, cooldownMs: 60000,
  }, auth);
  expect(trCreate.status === 200 && trCreate.data.trigger && trCreate.data.trigger.event_code === 'device.online' && trCreate.data.trigger.jobCode === 'trigger_probe', `trigger create=${trCreate.status} ${JSON.stringify(trCreate.data)}`);
  const triggerId = trCreate.data.trigger.id;
  const trPatch = await api(port, 'PATCH', `/api/job-event-triggers/${triggerId}`, { cooldownMs: 120000, enabled: true }, auth);
  expect(trPatch.status === 200 && trPatch.data.trigger.cooldown_ms === 120000, 'trigger patch cooldown');
  const trList = await api(port, 'GET', '/api/job-event-triggers', undefined, auth);
  expect(trList.status === 200 && trList.data.triggers.some((x) => x.id === triggerId && x.cooldown_ms === 120000), 'trigger list');

  // Admin trigger -> session created + audit; second within cooldown skipped
  const trigAdmin1 = await api(port, 'POST', '/api/job-events/trigger', { event: 'device.online', deviceId: 1, payload: { source: 'test' } }, auth);
  expect(trigAdmin1.status === 200 && trigAdmin1.data.matched === 1 && trigAdmin1.data.triggered.length === 1, `admin trigger1=${JSON.stringify(trigAdmin1.data)}`);
  const sidOnline = trigAdmin1.data.triggered[0].sessionId;
  const doneOnline = await apiWaitSession(sidOnline);
  expect(doneOnline.status === 'completed', 'triggered session completed');
  const trigAdmin2 = await api(port, 'POST', '/api/job-events/trigger', { event: 'device.online', deviceId: 1 }, auth);
  expect(trigAdmin2.status === 200 && trigAdmin2.data.triggered.length === 0 && trigAdmin2.data.skipped.some((x) => x.reason === 'cooldown' && x.ruleId === triggerId), `admin trigger cooldown=${JSON.stringify(trigAdmin2.data.skipped)}`);
  const trigAudit = await api(port, 'GET', '/api/audit?action=job.event.trigger&limit=100', undefined, auth);
  const trigAuditLogs = (trigAudit.data && trigAudit.data.logs) || [];
  expect(trigAuditLogs.some((l) => l.target === triggerId && l.detail.outcome === 'started' && l.detail.sessionId === sidOnline && l.detail.eventCode === 'device.online'), 'trigger started audit');
  expect(trigAuditLogs.some((l) => l.target === triggerId && l.detail.reason === 'cooldown' && l.detail.outcome === 'skipped'), 'trigger cooldown audit');

  // Generic event + cooldown=0 + busy conflict (trigger while slow session active)
  const slowRule = await api(port, 'POST', '/api/job-event-triggers', {
    name: '慢任务触发', eventCode: 'generic.event', jobCode: 'trigger_slow', deviceId: 1, params: { mock: true }, cooldownMs: 0,
  }, auth);
  expect(slowRule.status === 200, 'slow rule create');
  const slowRuleId = slowRule.data.trigger.id;
  const slowTrig1 = await api(port, 'POST', '/api/job-events/trigger', { eventCode: 'generic.event', deviceId: 1 }, auth);
  expect(slowTrig1.status === 200 && slowTrig1.data.triggered.length === 1, `slow trigger1=${JSON.stringify(slowTrig1.data)}`);
  const slowSid = slowTrig1.data.triggered[0].sessionId;
  const slowTrig2 = await api(port, 'POST', '/api/job-events/trigger', { eventCode: 'generic.event', deviceId: 1 }, auth);
  expect(slowTrig2.status === 200 && slowTrig2.data.triggered.length === 0 && slowTrig2.data.skipped.some((x) => x.reason === 'device_busy' && x.activeSessionId === slowSid), `slow busy=${JSON.stringify(slowTrig2.data)}`);
  const slowDone = await apiWaitSession(slowSid, ['completed'], 6000);
  expect(slowDone.status === 'completed', 'slow session completed');

  // Internal API: 401 without token; 200 with x-hub-token; triggered session + audit source internal
  const intRule = await api(port, 'POST', '/api/job-event-triggers', {
    name: '内部事件', eventCode: 'device.internal_evt', jobCode: 'trigger_probe', deviceId: 1, params: { mock: true }, cooldownMs: 0,
  }, auth);
  expect(intRule.status === 200, 'internal rule create');
  const intBad = await api(port, 'POST', '/api/internal/events/trigger', { event: 'device.internal_evt', deviceId: 1 });
  expect(intBad.status === 401, `internal trigger unauth=${intBad.status}`);
  const intOk = await api(port, 'POST', '/api/internal/events/trigger', { event: 'device.internal_evt', deviceId: 1, payload: { ok: true } }, { hubToken });
  expect(intOk.status === 200 && intOk.data.triggered.length === 1 && intOk.data.source === 'internal', `internal trigger=${intOk.status} ${JSON.stringify(intOk.data)}`);
  const intSid = intOk.data.triggered[0].sessionId;
  const intDone = await apiWaitSession(intSid);
  expect(intDone.status === 'completed', 'internal triggered session completed');
  const auditInt = await api(port, 'GET', '/api/audit?action=job.event.trigger&limit=100', undefined, auth);
  expect(((auditInt.data && auditInt.data.logs) || []).some((l) => l.target === intRule.data.trigger.id && l.detail.source === 'internal' && l.detail.outcome === 'started' && l.detail.sessionId === intSid), 'internal trigger audit');

  // Delete trigger
  const trDel = await api(port, 'DELETE', `/api/job-event-triggers/${triggerId}`, undefined, auth);
  expect(trDel.status === 200 && trDel.data.deleted === 1, 'trigger delete');
  const trList2 = await api(port, 'GET', '/api/job-event-triggers', undefined, auth);
  expect(trList2.status === 200 && trList2.data.triggers.every((x) => x.id !== triggerId), 'trigger deleted from list');

  report.api.eventTriggers = {
    rule: trCreate.data.trigger, patchedCooldown: trPatch.data.trigger.cooldown_ms,
    adminTrigger1: { matched: trigAdmin1.data.matched, triggered: trigAdmin1.data.triggered[0], sessionStatus: doneOnline.status },
    adminTrigger2Skipped: trigAdmin2.data.skipped,
    slowTrigger1: slowTrig1.data.triggered[0], slowTrigger2Skipped: slowTrig2.data.skipped, slowSession: slowDone.status,
    internalUnauth: intBad.status, internalOk: { triggered: intOk.data.triggered[0], sessionStatus: intDone.status },
    auditSamples: trigAuditLogs.filter((l) => l.target === triggerId).slice(0, 4).map((l) => l.detail),
    deletedRuleId: triggerId, slowRuleId, internalRuleId: intRule.data.trigger.id,
  };
  report.checks.eventTriggerAdminApi = true;
  report.checks.eventTriggerCooldownAndBusy = true;
  report.checks.eventTriggerInternalApi = true;

  const stopped = await stopServer(srv);
  srv = null;
  expect(stopped, 'api server stopped');
  let dirBRemoved = false;
  try { fs.rmSync(dirB, { recursive: true, force: true }); dirBRemoved = !fs.existsSync(dirB); } catch { dirBRemoved = false; }
  expect(dirBRemoved, 'api temp dir removed');
  report.cleanup.api = { serverStopped: stopped, tempDirRemoved: dirBRemoved, tempDir: path.basename(dirB) };
  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  if (srv && srv._logs) report.api.logs = srv._logs.slice(-30);
} finally {
  try { await stopServer(srv); } catch { /* ignore */ }
  try { db.db.close(); } catch { /* ignore */ }
  try { if (dirA && fs.existsSync(dirA)) fs.rmSync(dirA, { recursive: true, force: true }); } catch { /* ignore */ }
  try { if (dirB && fs.existsSync(dirB)) fs.rmSync(dirB, { recursive: true, force: true }); } catch { /* ignore */ }
  report.cleanup.final = {
    directTempExists: fs.existsSync(dirA),
    apiTempExists: dirB ? fs.existsSync(dirB) : false,
    directTempRemoved: report.cleanup.directTempRemoved === true,
    apiTempRemoved: report.cleanup.api ? report.cleanup.api.tempDirRemoved === true : false,
  };
  if (!report.ok) { report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
