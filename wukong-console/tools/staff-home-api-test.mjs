#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = (() => {
  const argv = process.argv.slice(2);
  const idx = argv.indexOf('--out');
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  const eq = argv.find((a) => a.startsWith('--out='));
  return eq ? eq.slice(6) : '';
})();
const report = {
  ok: false,
  status: 'FAIL',
  generatedAt: new Date().toISOString(),
  feature: '4.38 补充：服务站顾问端首页聚合接口 GET /api/app/v1/staff/home（staff-only + 严格 org 隔离 + 真实空态）',
  mode: 'isolated server + Hub stub + 3 orgs (A data / B isolated data / C empty) + staff/owner/family/visitor/staffNoOrg/negative + exact-ID cleanup',
  checks: {},
  fixture: {},
  staffA: {},
  staffB: {},
  staffC: {},
  nonStaff: [],
  kpiConsistency: {},
  isolation: {},
  compatibility: {},
  cleanup: {},
  apiContract: {},
  limitations: [
    '隔离测试使用临时数据库/配置目录与精确 ID fixture，不触真实生产数据、不公网部署、不改 App/小程序/P0_TODO。',
    'devices[].sn 沿用小程序设备视图脱敏规则（maskSn），非完整 SN；staff 自身手机号不返回。',
    'recentReviews 仅返回最近 5 条，comment 中手机号按 138****5678 脱敏并按 200 字截断；不返回评价用户 ID。',
    'tickets 队列沿用 serviceDesk.listTickets 上限 200 后再过滤 waiting/called/serving；今日口径使用服务器本地日界。',
    'todayAppointments 为本地今天日期列表；todayCompleted 使用当日创建且 status=done 的工单口径（与 serviceDesk.ticketStats 一致）。',
    '当前不改 /staff/overview 旧字段，保持兼容；新字段契约以 /staff/home 为准。',
  ],
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
function readReqBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try { resolve(text ? JSON.parse(text) : {}); } catch { resolve({ raw: text }); }
    });
  });
}
function jsonResponse(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function startStub(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(async (req, res) => {
      try { await handler(req, res); } catch (e) { jsonResponse(res, 500, { ok: false, error: e.message }); }
    });
    s.listen(0, '127.0.0.1', () => resolve({ server: s, port: s.address().port }));
  });
}
function closeStub(s) {
  return new Promise((resolve) => {
    if (!s) return resolve();
    try { s.closeAllConnections && s.closeAllConnections(); } catch { /* ignore */ }
    s.close(() => resolve());
    setTimeout(resolve, 1000).unref();
  });
}
async function api(port, method, pathname, body, ctx = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (ctx.cookie) headers.Cookie = ctx.cookie;
  if (ctx.csrf && !['GET', 'HEAD'].includes(method)) headers['x-csrf-token'] = ctx.csrf;
  if (ctx.token) headers.Authorization = `Bearer ${ctx.token}`;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data, headers: res.headers, text };
}
async function loginAdmin(port, user) {
  const raw = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user.username, password: user.password }),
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
    if (child && child.exitCode !== null) throw new Error(`isolated server exited code=${child.exitCode}: ${logs.join('').slice(-1200)}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (r.status === 200) return true;
    } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error(`isolated health timeout: ${logs.join('').slice(-1200)}`);
}
async function startServer(port, cfgPath, dataDir) {
  const logs = [];
  const child = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: {
      ...process.env,
      WC_DATA_DIR: dataDir,
      WC_CONFIG_FILE: cfgPath,
      WC_DISABLE_HUB_SYNC: '1',
      WC_DISABLE_AICONTROL_SYNC: '1',
      WC_PORT: String(port),
      WC_HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (c) => { logs.push(String(c)); if (logs.length > 400) logs.shift(); });
  child.stderr.on('data', (c) => { logs.push(String(c)); if (logs.length > 400) logs.shift(); });
  await waitHealth(port, child, logs);
  return { child, logs };
}
async function stopServer(srv) {
  if (!srv || !srv.child || srv.child.exitCode !== null) return true;
  const exited = new Promise((resolve) => srv.child.once('exit', () => resolve(true)));
  srv.child.kill('SIGTERM');
  const done = await Promise.race([exited, sleep(3500).then(() => false)]);
  if (!done && srv.child.exitCode === null) {
    srv.child.kill('SIGKILL');
    await Promise.race([exited, sleep(1500)]);
  }
  return srv.child.exitCode !== null || srv.child.killed;
}
async function waitSessionStatus(port, token, id, statuses, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const r = await api(port, 'GET', `/api/app/v1/job-sessions/${encodeURIComponent(id)}`, undefined, { token });
    if (r.status === 200 && r.data && r.data.session) {
      last = r.data.session;
      if (statuses.includes(last.status)) return last;
    }
    await sleep(120);
  }
  throw new Error(`session ${id} status timeout last=${last && last.status}`);
}
function assertStaffOnly(res, label) {
  const d = res.data || {};
  expect(
    res.status === 403 && d.ok === false && d.code === 'staff_only' && d.error === '仅服务站顾问可使用此功能',
    `${label} expected staff_only 403 got ${res.status} ${JSON.stringify(d).slice(0, 220)}`
  );
}

let srv = null;
let tmpDir = '';
let hubStub = null;
let dbFile = '';

function dbRun(sql, ...params) {
  const d = new DatabaseSync(dbFile);
  try {
    d.exec('PRAGMA busy_timeout = 3000');
    return d.prepare(sql).run(...params);
  } finally {
    try { d.close(); } catch { /* ignore */ }
  }
}
function dbExec(sql, ...params) {
  return dbRun(sql, ...params);
}
function dbGet(sql, ...params) {
  const d = new DatabaseSync(dbFile);
  try {
    d.exec('PRAGMA busy_timeout = 3000');
    return d.prepare(sql).get(...params) || null;
  } finally {
    try { d.close(); } catch { /* ignore */ }
  }
}

const ids = {
  users: [],
  jobDefs: [],
  jobSessions: [],
  tickets: [],
  reviews: [],
  appointments: [],
  alerts: [],
  handoffs: [],
  turns: [],
  schedules: [],
  bindCodes: [],
  memberships: [],
  devices: [],
  orgs: [],
};

try {
  hubStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    await readReqBody(req);
    if (u.pathname === '/config' && req.method === 'POST') { jsonResponse(res, 200, { ok: true, version: Date.now() }); return; }
    if (u.pathname === '/health') { jsonResponse(res, 200, { ok: true, version: 'stub', devices: 1, online: 0 }); return; }
    jsonResponse(res, 404, { ok: false, error: `hub stub no route ${u.pathname}` });
  });
  const port = await freePort();
  const admin = { username: 'admin', password: 'StaffHome@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-staff-home-'));
  dbFile = path.join(tmpDir, 'console.db');
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1',
    port,
    hubUrl: `http://127.0.0.1:${hubStub.port}`,
    hubToken: 'isolated-staff-home-hub-token',
    aicontrolUrl: `http://127.0.0.1:${port}`,
    controlMode: 'companion',
    companionPort: 1,
    companionToken: '',
    sessionTtlHours: 1,
    admin,
    robots: [{ sn: 'ISOLATEDHOME01', name: '隔离首页主设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  srv = await startServer(port, cfgPath, tmpDir);
  const adminAuth = await loginAdmin(port, admin);
  const adminCtx = { cookie: adminAuth.cookie, csrf: adminAuth.csrf };
  report.isolated = { dataDir: path.basename(tmpDir), port, hubPort: hubStub.port };
  report.checks.serverHealth = true;

  // org A is seeded org; device A1 is seeded device
  const devResp = await api(port, 'GET', '/api/devices', undefined, adminCtx);
  const deviceA1 = (devResp.data && devResp.data.devices || [])[0];
  if (!deviceA1) throw new Error('seeded device missing');
  const orgA = Number(deviceA1.orgId || 1);
  const deviceA1Id = Number(deviceA1.id);
  ids.devices.push(deviceA1Id);

  // org B (isolated data) and org C (empty)
  const stamp = `${Date.now()}`.slice(-7);
  async function createOrg(name, code) {
    const r = await api(port, 'POST', '/api/orgs', { name, code, type: 'service_station' }, adminCtx);
    expect(r.status === 200 && r.data && r.data.id, `create org ${code}=${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
    ids.orgs.push(Number(r.data.id));
    return Number(r.data.id);
  }
  const orgB = await createOrg('隔离测试机构B', `SHB${stamp}`);
  const orgC = await createOrg('隔离测试空机构C', `SHC${stamp}`);

  async function createDevice(sn, name, orgId) {
    const r = await api(port, 'POST', '/api/devices', { sn, name, orgId, model: 'Alpha Mini' }, adminCtx);
    expect(r.status === 200 && r.data && r.data.device && r.data.device.id, `create device ${sn}=${r.status} ${JSON.stringify(r.data).slice(0, 220)}`);
    const id = Number(r.data.device.id);
    ids.devices.push(id);
    return id;
  }
  const deviceA2Id = await createDevice(`HOMEADEV2${stamp}`, '隔离A设备2', orgA);
  const deviceBId = await createDevice(`HOMEBDEV${stamp}`, '隔离B设备', orgB);
  report.fixture.orgs = {
    A: { id: orgA, name: (dbGet('SELECT name FROM orgs WHERE id = ?', orgA) || {}).name || '' },
    B: { id: orgB, name: '隔离测试机构B' },
    C: { id: orgC, name: '隔离测试空机构C' },
  };
  report.fixture.devices = { A1: deviceA1Id, A2: deviceA2Id, B: deviceBId };

  // device_state: A1 online/charging, A2 offline, B online
  dbRun('INSERT INTO device_state (device_id, online, battery, charging, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET online=excluded.online, battery=excluded.battery, charging=excluded.charging, updated_at=excluded.updated_at', deviceA1Id, 1, 76, 1, Date.now());
  dbRun('INSERT INTO device_state (device_id, online, battery, charging, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET online=excluded.online, battery=excluded.battery, charging=excluded.charging, updated_at=excluded.updated_at', deviceA2Id, 0, null, 0, Date.now());
  dbRun('INSERT INTO device_state (device_id, online, battery, charging, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET online=excluded.online, battery=excluded.battery, charging=excluded.charging, updated_at=excluded.updated_at', deviceBId, 1, 90, 0, Date.now());

  // app identities
  async function appLogin(label) {
    const r = await api(port, 'POST', '/api/app/v1/auth/login', { devOpenid: `staffhome-${label}-${Date.now()}`, nickname: `首页测试-${label}`, consent: true });
    expect(r.status === 200 && r.data && r.data.token && r.data.user, `app login ${label}=${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
    ids.users.push(Number(r.data.user.id));
    return { token: r.data.token, userId: Number(r.data.user.id), label };
  }
  const staffA = await appLogin('staffA');
  const staffB = await appLogin('staffB');
  const staffC = await appLogin('staffC');
  const staffNoOrg = await appLogin('staffNoOrg');
  const owner = await appLogin('owner');
  const family = await appLogin('family');
  const visitor = await appLogin('visitor');

  async function promoteStaff(ident, orgId) {
    const r = await api(port, 'PATCH', `/api/app-users/${ident.userId}`, { role: 'staff', orgId }, adminCtx);
    expect(r.status === 200 && r.data && r.data.user && r.data.user.role === 'staff', `promote ${ident.label}=${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
  }
  await promoteStaff(staffA, orgA);
  await promoteStaff(staffB, orgB);
  await promoteStaff(staffC, orgC);
  await promoteStaff(staffNoOrg, null);
  report.fixture.users = { staffA: staffA.userId, staffB: staffB.userId, staffC: staffC.userId, staffNoOrg: staffNoOrg.userId, owner: owner.userId, family: family.userId, visitor: visitor.userId };

  const nowTs = Date.now();
  const localDate = (() => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  })();
  const isoWeekday = ((new Date().getDay() + 6) % 7) + 1;
  const windowA = dbGet('SELECT id, name FROM service_windows WHERE org_id = ? ORDER BY id LIMIT 1', orgA);

  // tickets: waiting/called/serving + done today + done yesterday (org A); one waiting (org B)
  function insertTicket({ deviceId, orgId, no, type, status, createdAt, person }) {
    const r = dbRun(
      'INSERT INTO service_tickets (ticket_no, device_id, org_id, service_type, person_name, phone, status, counter, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      no, deviceId, orgId, type, person || '', '', status, status === 'called' || status === 'serving' ? '1号窗口' : '', createdAt, createdAt
    );
    const id = Number(r.lastInsertRowid);
    ids.tickets.push(id);
    return id;
  }
  const ticketWaiting = insertTicket({ deviceId: deviceA1Id, orgId: orgA, no: 'HOME-A-W1', type: 'policy', status: 'waiting', createdAt: nowTs - 3000, person: '待叫号甲' });
  const ticketCalled = insertTicket({ deviceId: deviceA1Id, orgId: orgA, no: 'HOME-A-C1', type: 'benefit', status: 'called', createdAt: nowTs - 2000, person: '已叫号乙' });
  const ticketServing = insertTicket({ deviceId: deviceA1Id, orgId: orgA, no: 'HOME-A-S1', type: 'job', status: 'serving', createdAt: nowTs - 1000, person: '办理中丙' });
  const ticketDoneToday = insertTicket({ deviceId: deviceA1Id, orgId: orgA, no: 'HOME-A-D1', type: 'policy', status: 'done', createdAt: nowTs - 500, person: '已完成丁' });
  const ticketDoneYesterday = insertTicket({ deviceId: deviceA1Id, orgId: orgA, no: 'HOME-A-D0', type: 'policy', status: 'done', createdAt: nowTs - 25 * 3600 * 1000, person: '昨日完成' });
  const ticketB = insertTicket({ deviceId: deviceBId, orgId: orgB, no: 'HOMEB-T1', type: 'other', status: 'waiting', createdAt: nowTs - 1000, person: '机构B' });

  // reviews: org A 5+4 (7d) with phone in comment + org B 1 (must not affect org A)
  const reviewCommentRaw = '手机13812345678，服务很好';
  const review1 = dbRun(
    'INSERT INTO service_reviews (device_id, org_id, ticket_id, app_user_id, rating, tags, comment, source, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    deviceA1Id, orgA, ticketDoneToday, owner.userId, 5, '["耐心"]', reviewCommentRaw, 'app', nowTs + 20
  );
  ids.reviews.push(Number(review1.lastInsertRowid));
  const review2 = dbRun(
    'INSERT INTO service_reviews (device_id, org_id, ticket_id, app_user_id, rating, tags, comment, source, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    deviceA1Id, orgA, null, family.userId, 4, '[]', '整体不错', 'app', nowTs + 10
  );
  ids.reviews.push(Number(review2.lastInsertRowid));
  const reviewB = dbRun(
    'INSERT INTO service_reviews (device_id, org_id, ticket_id, app_user_id, rating, tags, comment, source, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    deviceBId, orgB, ticketB, owner.userId, 1, '[]', 'HOMEB_REVIEW_ONLY low', 'app', nowTs + 30
  );
  ids.reviews.push(Number(reviewB.lastInsertRowid));

  // appointments: org A today + org B today
  const apptA = dbRun(
    `INSERT INTO service_appointments (code, device_id, org_id, app_user_id, name, phone, service_type, date, slot, status, window_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    `HA${stamp}`, deviceA1Id, orgA, owner.userId, 'HOME_A_APPT_NAME', '13800001234', 'policy', localDate, '09:00', 'booked', windowA ? windowA.id : null, nowTs, nowTs
  );
  ids.appointments.push(Number(apptA.lastInsertRowid));
  const apptB = dbRun(
    `INSERT INTO service_appointments (code, device_id, org_id, app_user_id, name, phone, service_type, date, slot, status, window_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    `HB${stamp}`, deviceBId, orgB, owner.userId, 'HOMEB_APPT_ONLY', '13900009999', 'other', localDate, '14:00', 'confirmed', null, nowTs, nowTs
  );
  ids.appointments.push(Number(apptB.lastInsertRowid));

  // alerts: org A open + resolved + org B open
  function insertAlert(deviceId, message, status, createdAt) {
    const r = dbRun('INSERT INTO alerts (type, severity, device_id, message, status, created_at) VALUES (?,?,?,?,?,?)', 'custom', 'warning', deviceId, message, status, createdAt);
    const id = Number(r.lastInsertRowid);
    ids.alerts.push(id);
    return id;
  }
  const alertA = insertAlert(deviceA1Id, 'HOME_A_ALERT_OPEN', 'open', nowTs - 100);
  insertAlert(deviceA1Id, 'HOME_A_ALERT_RESOLVED', 'resolved', nowTs - 200);
  const alertB = insertAlert(deviceBId, 'HOMEB_ALERT_ONLY', 'open', nowTs - 50);

  // handoffs: org A pending + org B pending
  const handoffA = dbRun('INSERT INTO handoffs (device_id, person_key, reason, summary, ticket, status, created_at) VALUES (?,?,?,?,?,?,?)', deviceA1Id, 'appu_1', 'HOME_A_HANDOFF_REASON', 'HOME_A_HANDOFF_SUMMARY', 'HOME-A-W1', 'pending', nowTs - 80);
  ids.handoffs.push(Number(handoffA.lastInsertRowid));
  const handoffB = dbRun('INSERT INTO handoffs (device_id, person_key, reason, summary, ticket, status, created_at) VALUES (?,?,?,?,?,?,?)', deviceBId, 'appu_2', 'HOMEB_HANDOFF_ONLY', 'B summary', 'HOMEB-T1', 'pending', nowTs - 40);
  ids.handoffs.push(Number(handoffB.lastInsertRowid));

  // turns: org A 2 today + 1 yesterday; org B 1 today
  for (const [deviceId, ts] of [[deviceA1Id, nowTs - 300], [deviceA1Id, nowTs - 200], [deviceA1Id, nowTs - 25 * 3600 * 1000], [deviceBId, nowTs - 100]]) {
    const r = dbRun('INSERT INTO turns (device_id, user_text, assistant_text, ts) VALUES (?,?,?,?)', deviceId, '你好', '您好', ts);
    ids.turns.push(Number(r.lastInsertRowid));
  }

  // schedules: org A today enabled + org B today enabled
  const programCode = (dbGet('SELECT code FROM performance_programs LIMIT 1') || {}).code || 'home_test_program';
  function insertSchedule(deviceId, orgId, name) {
    const r = dbRun(
      `INSERT INTO performance_schedules (device_id, org_id, program_code, name, time_of_day, weekdays, enabled, last_status, created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      deviceId, orgId, programCode, name, '09:30', '1,2,3,4,5,6,7', 1, 'running', 'test', nowTs, nowTs
    );
    const id = Number(r.lastInsertRowid);
    ids.schedules.push(id);
    return id;
  }
  const scheduleA = insertSchedule(deviceA1Id, orgA, 'HOME_A_SCHEDULE');
  const scheduleB = insertSchedule(deviceBId, orgB, 'HOMEB_SCHEDULE_ONLY');

  // bind codes: org A active x2 + expired x1; org B active x1
  function insertBindCode(deviceId, orgId, suffix, expiresAt, status) {
    const r = dbRun(
      'INSERT INTO app_bind_codes (code, device_id, org_id, purpose, relation, ttl_seconds, expires_at, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      `SHA${stamp}${suffix}`, deviceId, orgId, 'invite', 'owner', 3600, expiresAt, status, nowTs
    );
    const id = Number(r.lastInsertRowid);
    ids.bindCodes.push(id);
    return id;
  }
  insertBindCode(deviceA1Id, orgA, '1', nowTs + 3600 * 1000, 'active');
  insertBindCode(deviceA2Id, orgA, '2', nowTs + 3600 * 1000, 'active');
  insertBindCode(deviceA1Id, orgA, '3', nowTs - 1000, 'active');
  insertBindCode(deviceBId, orgB, '4', nowTs + 3600 * 1000, 'active');

  // extra membership: staffA bound as member to device B (must NOT leak org B into staff/home)
  const memB = dbRun('INSERT OR IGNORE INTO app_device_members (user_id, device_id, relation, created_at) VALUES (?,?,?,?)', staffA.userId, deviceBId, 'owner', nowTs);
  if (Number(memB.changes) > 0) ids.memberships.push(Number(memB.lastInsertRowid));

  // jobs: wait job on A1 (paused) + approval job on A2 (waiting_approval)
  async function createJob({ code, steps, tools }) {
    const r = await api(port, 'POST', '/api/jobs', {
      code,
      name: code,
      role: 'inspector',
      description: 'staff home test',
      manifest: { code, name: code, role: 'inspector', description: '', prompt: '', tools, steps },
      prompt: '',
      tools,
      guards: { maxSteps: 20, maxDurationMs: 60000, maxToolCalls: 20, maxCostUnits: 100, failureThreshold: 0, maxMoveSteps: 20, minIrMm: 0, postureStaleMs: 30000 },
    }, adminCtx);
    expect(r.status === 200 && r.data && r.data.job && r.data.job.id, `create job ${code}=${r.status} ${JSON.stringify(r.data).slice(0, 220)}`);
    const id = Number(r.data.job.id);
    const pub = await api(port, 'POST', `/api/jobs/${id}/publish`, { changelog: 'staff home publish' }, adminCtx);
    expect(pub.status === 200, `publish job ${code}=${pub.status} ${JSON.stringify(pub.data).slice(0, 200)}`);
    ids.jobDefs.push(id);
    return id;
  }
  const waitJobCode = `home_wait_${stamp}`;
  const approvalJobCode = `home_approval_${stamp}`;
  await createJob({ code: waitJobCode, tools: ['wait'], steps: [{ seq: 1, kind: 'act', title: '等待步骤', tool: 'wait', args: { ms: 8000 } }] });
  await createJob({ code: approvalJobCode, tools: ['notify'], steps: [{ seq: 1, kind: 'approval', title: '首页审批', tool: 'notify', args: { channel: 'staff', text: 'home approval' }, requiresApproval: true }] });

  const staffACtx = { token: staffA.token };
  const startWait = await api(port, 'POST', `/api/app/v1/jobs/${waitJobCode}/start`, { deviceId: deviceA1Id, params: {}, goal: 'staff home wait' }, staffACtx);
  expect(startWait.status === 200 && startWait.data.session && startWait.data.session.id, `staffA start wait=${startWait.status} ${JSON.stringify(startWait.data).slice(0, 220)}`);
  const waitSessionId = startWait.data.session.id;
  ids.jobSessions.push(waitSessionId);
  await sleep(150);
  const pauseWait = await api(port, 'POST', `/api/app/v1/job-sessions/${encodeURIComponent(waitSessionId)}/pause`, {}, staffACtx);
  expect(pauseWait.status === 200 && pauseWait.data.session && pauseWait.data.session.status === 'paused', `staffA pause wait=${pauseWait.status} ${JSON.stringify(pauseWait.data).slice(0, 220)}`);

  const startApproval = await api(port, 'POST', `/api/app/v1/jobs/${approvalJobCode}/start`, { deviceId: deviceA2Id, params: {}, goal: 'staff home approval' }, staffACtx);
  expect(startApproval.status === 200 && startApproval.data.session && startApproval.data.session.id, `staffA start approval=${startApproval.status} ${JSON.stringify(startApproval.data).slice(0, 220)}`);
  const approvalSessionId = startApproval.data.session.id;
  ids.jobSessions.push(approvalSessionId);
  await waitSessionStatus(port, staffA.token, approvalSessionId, ['waiting_approval'], 12000);

  report.fixture.ids = {
    tickets: { waiting: ticketWaiting, called: ticketCalled, serving: ticketServing, doneToday: ticketDoneToday, doneYesterday: ticketDoneYesterday, orgB: ticketB },
    alerts: { aOpen: alertA, bOpen: alertB },
    schedules: { a: scheduleA, b: scheduleB },
    jobSessions: { wait: waitSessionId, approval: approvalSessionId },
    jobDefs: ids.jobDefs.slice(),
    reviews: ids.reviews.slice(),
    appointments: ids.appointments.slice(),
    handoffs: ids.handoffs.slice(),
    turns: ids.turns.slice(),
    bindCodes: ids.bindCodes.slice(),
  };
  report.checks.fixturesPrepared = true;

  // 1) staff A home: real aggregate
  const homeA = await api(port, 'GET', '/api/app/v1/staff/home', undefined, staffACtx);
  expect(homeA.status === 200 && homeA.data && homeA.data.ok === true, `staffA home=${homeA.status} ${JSON.stringify(homeA.data).slice(0, 300)}`);
  const a = homeA.data;
  expect(a.org && Number(a.org.id) === orgA && a.org.name, `staffA org=${JSON.stringify(a.org)}`);
  expect(a.staff && a.staff.id === staffA.userId && a.staff.role === 'staff' && Number(a.staff.orgId) === orgA, `staffA staff=${JSON.stringify(a.staff)}`);
  expect(a.date === localDate && ['早上好', '下午好', '晚上好'].includes(a.greeting), `staffA date/greeting=${a.date}/${a.greeting}`);
  expect(Array.isArray(a.devices) && a.devices.some((d) => d.id === deviceA1Id && d.name === '隔离首页主设备' && d.online === true && d.battery === 76 && d.charging === true && d.relation === 'staff'), `staffA device A1=${JSON.stringify(a.devices)}`);
  expect(a.devices.some((d) => d.id === deviceA2Id && d.online === false && d.battery === null && d.charging === false && d.relation === 'staff'), `staffA device A2=${JSON.stringify(a.devices)}`);
  expect(!a.devices.some((d) => d.id === deviceBId), 'staffA must not include org B device even with membership');
  expect(a.devices.every((d) => typeof d.sn === 'string' && d.sn.length > 0), 'staffA device sn missing');
  const devA1 = a.devices.find((d) => d.id === deviceA1Id);
  expect(devA1.currentSession && devA1.currentSession.jobCode === waitJobCode && devA1.currentSession.status === 'paused' && devA1.currentSession.totalSteps === 1 && devA1.currentSession.currentStep === 1, `staffA A1 currentSession=${JSON.stringify(devA1.currentSession)}`);
  const devA2 = a.devices.find((d) => d.id === deviceA2Id);
  expect(devA2.currentSession && devA2.currentSession.jobCode === approvalJobCode && devA2.currentSession.status === 'waiting_approval', `staffA A2 currentSession=${JSON.stringify(devA2.currentSession)}`);
  const L = a.lists || {};
  const K = a.kpis || {};
  expect(Array.isArray(L.todaySchedules) && L.todaySchedules.some((s) => s.name === 'HOME_A_SCHEDULE' && s.timeText === '09:30' && s.statusText === '演出中'), `staffA schedules=${JSON.stringify(L.todaySchedules)}`);
  expect(Array.isArray(L.activeSessions) && L.activeSessions.length === 2 && L.activeSessions.some((s) => s.id === waitSessionId && s.jobName === waitJobCode && s.currentStep === 1 && s.totalSteps === 1) && L.activeSessions.some((s) => s.id === approvalSessionId && s.status === 'waiting_approval'), `staffA activeSessions=${JSON.stringify(L.activeSessions)}`);
  expect(Array.isArray(L.pendingApprovals) && L.pendingApprovals.length === 1 && L.pendingApprovals[0].title === '首页审批' && L.pendingApprovals[0].risk === 'high' && L.pendingApprovals[0].riskLevel === 'high' && L.pendingApprovals[0].sessionId === approvalSessionId && L.pendingApprovals[0].jobName === approvalJobCode, `staffA approvals=${JSON.stringify(L.pendingApprovals)}`);
  expect(Array.isArray(L.tickets) && L.tickets.length === 3 && L.tickets.some((t) => t.id === ticketWaiting && t.ticketNo === 'HOME-A-W1' && t.status === 'waiting' && t.position >= 1 && t.serviceLabel === '政策咨询') && L.tickets.some((t) => t.id === ticketCalled && t.status === 'called') && L.tickets.some((t) => t.id === ticketServing && t.status === 'serving'), `staffA tickets=${JSON.stringify(L.tickets)}`);
  expect(Array.isArray(L.alerts) && L.alerts.length === 1 && L.alerts[0].id === alertA && L.alerts[0].message === 'HOME_A_ALERT_OPEN', `staffA alerts=${JSON.stringify(L.alerts)}`);
  expect(Array.isArray(L.handoffs) && L.handoffs.length === 1 && L.handoffs[0].reason === 'HOME_A_HANDOFF_REASON' && L.handoffs[0].ticket === 'HOME-A-W1', `staffA handoffs=${JSON.stringify(L.handoffs)}`);
  expect(Array.isArray(L.todayAppointments) && L.todayAppointments.length === 1 && L.todayAppointments[0].name === 'HOME_A_APPT_NAME' && L.todayAppointments[0].status === 'booked' && L.todayAppointments[0].slot === '09:00' && L.todayAppointments[0].time === '09:00' && typeof L.todayAppointments[0].windowName === 'string', `staffA appts=${JSON.stringify(L.todayAppointments)}`);
  expect(Array.isArray(L.recentReviews) && L.recentReviews.length === 2, `staffA reviews len=${L.recentReviews && L.recentReviews.length}`);
  report.checks.staffAHomeAggregatesRealData = true;
  report.staffA = {
    org: a.org,
    staff: a.staff,
    date: a.date,
    greeting: a.greeting,
    devices: a.devices,
    kpis: K,
    listSizes: Object.fromEntries(Object.entries(L).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])),
    lists: {
      todaySchedules: L.todaySchedules,
      activeSessions: L.activeSessions,
      pendingApprovals: L.pendingApprovals,
      tickets: L.tickets,
      alerts: L.alerts,
      handoffs: L.handoffs,
      todayAppointments: L.todayAppointments,
      recentReviews: L.recentReviews,
    },
  };

  // 2) review desensitization
  const rv = (L.recentReviews || []).find((x) => x.rating === 5);
  expect(rv && rv.serviceLabel === '政策咨询' && rv.comment.includes('138****5678') && !rv.comment.includes('13812345678'), `review desensitize=${JSON.stringify(L.recentReviews)}`);
  expect(!JSON.stringify(L.recentReviews).includes('HOMEB_REVIEW_ONLY'), 'org B review leaked into staffA');
  expect(L.recentReviews.every((x) => !('appUserId' in x) && !('phone' in x)), 'review must not expose appUserId/phone');
  report.checks.recentReviewsDesensitized = true;

  // 3) KPIs consistent with lists and DB
  const orgADeviceIds = dbGet('SELECT COUNT(*) AS c FROM devices WHERE deleted = 0 AND org_id = ?', orgA).c;
  const expectedCompleted = dbGet("SELECT COUNT(*) AS c FROM service_tickets WHERE status = 'done' AND created_at >= ? AND device_id IN (SELECT id FROM devices WHERE deleted = 0 AND org_id = ?)", new Date(new Date().setHours(0, 0, 0, 0)).getTime(), orgA).c;
  const expectedTurns = dbGet('SELECT COUNT(*) AS c FROM turns WHERE ts >= ? AND device_id IN (SELECT id FROM devices WHERE deleted = 0 AND org_id = ?)', new Date(new Date().setHours(0, 0, 0, 0)).getTime(), orgA).c;
  const expectedBind = dbGet("SELECT COUNT(*) AS c FROM app_bind_codes WHERE status = 'active' AND expires_at > ? AND device_id IN (SELECT id FROM devices WHERE deleted = 0 AND org_id = ?)", Date.now(), orgA).c;
  const expectedReviews = dbGet('SELECT COUNT(*) AS c, ROUND(AVG(rating), 1) AS a FROM service_reviews WHERE created_at >= ? AND device_id IN (SELECT id FROM devices WHERE deleted = 0 AND org_id = ?)', Date.now() - 7 * 86400000, orgA);
  const expectedAvg = expectedReviews.c ? Number(expectedReviews.a) : null;
  const kpiChecks = {
    devicesTotal: K.devicesTotal === a.devices.length && a.devices.length === orgADeviceIds,
    online: K.online === a.devices.filter((d) => d.online).length,
    waitingTickets: K.waitingTickets === L.tickets.filter((t) => t.status === 'waiting').length && K.waitingTickets === 1,
    calledTickets: K.calledTickets === L.tickets.filter((t) => t.status === 'called').length && K.calledTickets === 1,
    servingTickets: K.servingTickets === L.tickets.filter((t) => t.status === 'serving').length && K.servingTickets === 1,
    todayAppointments: K.todayAppointments === L.todayAppointments.length && K.todayAppointments === 1,
    pendingApprovals: K.pendingApprovals === L.pendingApprovals.length && K.pendingApprovals === 1,
    activeJobSessions: K.activeJobSessions === L.activeSessions.length && K.activeJobSessions === 2,
    openAlerts: K.openAlerts === L.alerts.length && K.openAlerts === 1,
    pendingHandoffs: K.pendingHandoffs === L.handoffs.length && K.pendingHandoffs === 1,
    todayTurns: K.todayTurns === expectedTurns && K.todayTurns === 2,
    todayCompleted: K.todayCompleted === expectedCompleted && K.todayCompleted === 1,
    avgRating: K.avgRating === expectedAvg && K.avgRating === 4.5,
    reviewCount: K.reviewCount === expectedReviews.c && K.reviewCount === 2,
    activeBindCodes: K.activeBindCodes === expectedBind && K.activeBindCodes === 2,
  };
  expect(Object.values(kpiChecks).every(Boolean), `kpi consistency failed ${JSON.stringify({ K, kpiChecks, expectedTurns, expectedCompleted, expectedBind, expectedReviews })}`);
  report.kpiConsistency = { kpis: K, checks: kpiChecks };
  report.checks.kpisMatchListsAndDb = true;

  // 4) org isolation: staffA must not contain any org B markers; staffB sees only org B
  const textA = JSON.stringify(a);
  const markersB = ['隔离B设备', 'HOMEB-T1', 'HOMEB_ALERT_ONLY', 'HOMEB_HANDOFF_ONLY', 'HOMEB_APPT_ONLY', 'HOMEB_REVIEW_ONLY', 'HOMEB_SCHEDULE_ONLY', '/api/app/v1/staff/home'];
  const leaked = markersB.filter((m) => m !== '/api/app/v1/staff/home' && textA.includes(m));
  expect(leaked.length === 0, `staffA leaked org B markers: ${leaked.join(',')}`);
  const homeB = await api(port, 'GET', '/api/app/v1/staff/home', undefined, { token: staffB.token });
  expect(homeB.status === 200 && homeB.data && homeB.data.ok === true, `staffB home=${homeB.status} ${JSON.stringify(homeB.data).slice(0, 200)}`);
  const b = homeB.data;
  expect(b.org && Number(b.org.id) === orgB, `staffB org=${JSON.stringify(b.org)}`);
  expect(b.devices.length === 1 && b.devices[0].id === deviceBId && b.devices[0].name === '隔离B设备', `staffB devices=${JSON.stringify(b.devices)}`);
  expect(b.kpis.devicesTotal === 1 && b.kpis.waitingTickets === 1 && b.kpis.reviewCount === 1 && b.kpis.avgRating === 1 && b.kpis.todayAppointments === 1 && b.kpis.openAlerts === 1 && b.kpis.pendingHandoffs === 1 && b.kpis.activeJobSessions === 0 && b.kpis.pendingApprovals === 0 && b.kpis.todayCompleted === 0 && b.kpis.todayTurns === 1, `staffB kpis=${JSON.stringify(b.kpis)}`);
  expect(b.lists.tickets.length === 1 && b.lists.tickets[0].ticketNo === 'HOMEB-T1', `staffB tickets=${JSON.stringify(b.lists.tickets)}`);
  expect(b.lists.alerts.length === 1 && b.lists.alerts[0].message === 'HOMEB_ALERT_ONLY', `staffB alerts=${JSON.stringify(b.lists.alerts)}`);
  expect(b.lists.handoffs.length === 1 && b.lists.handoffs[0].reason === 'HOMEB_HANDOFF_ONLY', `staffB handoffs=${JSON.stringify(b.lists.handoffs)}`);
  expect(b.lists.todayAppointments.length === 1 && b.lists.todayAppointments[0].name === 'HOMEB_APPT_ONLY', `staffB appts=${JSON.stringify(b.lists.todayAppointments)}`);
  expect(b.lists.recentReviews.length === 1 && b.lists.recentReviews[0].rating === 1 && b.lists.recentReviews[0].comment === 'HOMEB_REVIEW_ONLY low', `staffB reviews=${JSON.stringify(b.lists.recentReviews)}`);
  expect(b.lists.todaySchedules.length === 1 && b.lists.todaySchedules[0].name === 'HOMEB_SCHEDULE_ONLY', `staffB schedules=${JSON.stringify(b.lists.todaySchedules)}`);
  const textB = JSON.stringify(b);
  const markersA = ['隔离首页主设备', '隔离A设备2', 'HOME-A-W1', 'HOME-A-C1', 'HOME-A-S1', 'HOME_A_ALERT_OPEN', 'HOME_A_HANDOFF_REASON', 'HOME_A_APPT_NAME', 'HOME_A_SCHEDULE', waitJobCode, approvalJobCode];
  const leakedB = markersA.filter((m) => textB.includes(m));
  expect(leakedB.length === 0, `staffB leaked org A markers: ${leakedB.join(',')}`);
  report.staffB = { org: b.org, devices: b.devices, kpis: b.kpis, listSizes: Object.fromEntries(Object.entries(b.lists).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])) };
  report.isolation = { staffAMarkersLeakedFromOrgB: leaked, staffBMarkersLeakedFromOrgA: leakedB, extraMembershipStaffAToOrgBTested: true };
  report.checks.staffBOrgIsolation = true;

  // 5) empty org C: honest empty arrays/0/null, no fabricated data
  const homeC = await api(port, 'GET', '/api/app/v1/staff/home', undefined, { token: staffC.token });
  expect(homeC.status === 200 && homeC.data && homeC.data.ok === true, `staffC home=${homeC.status} ${JSON.stringify(homeC.data).slice(0, 220)}`);
  const c = homeC.data;
  expect(c.org && Number(c.org.id) === orgC && c.org.name === '隔离测试空机构C', `staffC org=${JSON.stringify(c.org)}`);
  expect(Array.isArray(c.devices) && c.devices.length === 0, `staffC devices=${JSON.stringify(c.devices)}`);
  const zeroKpis = { devicesTotal: 0, online: 0, waitingTickets: 0, calledTickets: 0, servingTickets: 0, todayAppointments: 0, pendingApprovals: 0, activeJobSessions: 0, openAlerts: 0, pendingHandoffs: 0, todayTurns: 0, todayCompleted: 0, avgRating: null, reviewCount: 0, activeBindCodes: 0 };
  expect(JSON.stringify(c.kpis) === JSON.stringify(zeroKpis), `staffC kpis expected zeros/null got ${JSON.stringify(c.kpis)}`);
  for (const key of ['todaySchedules', 'activeSessions', 'pendingApprovals', 'tickets', 'alerts', 'handoffs', 'todayAppointments', 'recentReviews']) {
    expect(Array.isArray(c.lists[key]) && c.lists[key].length === 0, `staffC list ${key} must be empty got ${JSON.stringify(c.lists[key])}`);
  }
  report.staffC = { org: c.org, devices: c.devices, kpis: c.kpis, listSizes: Object.fromEntries(Object.entries(c.lists).map(([k, v]) => [k, v.length])) };
  report.checks.emptyOrgNoFabricatedData = true;

  // 6) non-staff 403 staff_only (owner/family/visitor + staff without org)
  for (const [label, ident] of [['owner', owner], ['family', family], ['visitor', visitor], ['staffNoOrg', staffNoOrg]]) {
    const r = await api(port, 'GET', '/api/app/v1/staff/home', undefined, { token: ident.token });
    assertStaffOnly(r, `${label} GET /staff/home`);
    report.nonStaff.push({ role: label, status: r.status, code: r.data && r.data.code, error: r.data && r.data.error });
  }
  const noAuth = await api(port, 'GET', '/api/app/v1/staff/home');
  expect(noAuth.status === 401, `no-auth expected 401 got ${noAuth.status}`);
  report.checks.nonStaffForbidden403 = true;

  // 7) old /staff/overview remains backward compatible
  const ov = await api(port, 'GET', '/api/app/v1/staff/overview', undefined, staffACtx);
  expect(ov.status === 200 && ov.data && ov.data.ok === true && ov.data.org && Array.isArray(ov.data.devices) && ov.data.stats && ov.data.stats.online === 1 && ov.data.service && Array.isArray(ov.data.alerts) && Array.isArray(ov.data.schedules) && Array.isArray(ov.data.tickets) && Array.isArray(ov.data.handoffs), `overview compat=${ov.status} ${JSON.stringify(ov.data).slice(0, 300)}`);
  expect(!('lists' in ov.data) && !('kpis' in ov.data), 'overview should keep old shape without home-only fields');
  report.compatibility = { staffOverviewStatus: ov.status, oldKeys: Object.keys(ov.data).sort() };
  report.checks.overviewBackwardCompatible = true;

  // cleanup: cancel job sessions first via API
  for (const sid of [waitSessionId, approvalSessionId]) {
    try { await api(port, 'POST', `/api/app/v1/job-sessions/${encodeURIComponent(sid)}/cancel`, {}, staffACtx); } catch { /* ignore */ }
  }
  await sleep(250);
  const cleanupCounts = {};
  try {
    for (const sid of ids.jobSessions) {
      for (const table of ['job_artifacts', 'job_observations', 'job_approvals', 'job_tool_calls', 'job_steps', 'job_events']) {
        try { dbExec(`DELETE FROM ${table} WHERE session_id = ?`, sid); } catch { /* ignore */ }
      }
      try { dbExec('DELETE FROM job_sessions WHERE id = ?', sid); } catch { /* ignore */ }
    }
    for (const jid of ids.jobDefs) {
      try { dbExec('DELETE FROM job_versions WHERE job_id = ?', jid); } catch { /* ignore */ }
      try { dbExec('DELETE FROM job_definitions WHERE id = ?', jid); } catch { /* ignore */ }
    }
    for (const id of ids.tickets) { try { dbExec('DELETE FROM service_tickets WHERE id = ?', id); } catch { /* ignore */ } }
    for (const id of ids.reviews) { try { dbExec('DELETE FROM service_reviews WHERE id = ?', id); } catch { /* ignore */ } }
    for (const id of ids.appointments) { try { dbExec('DELETE FROM service_appointments WHERE id = ?', id); } catch { /* ignore */ } }
    for (const id of ids.alerts) { try { dbExec('DELETE FROM alerts WHERE id = ?', id); } catch { /* ignore */ } }
    for (const id of ids.handoffs) { try { dbExec('DELETE FROM handoffs WHERE id = ?', id); } catch { /* ignore */ } }
    for (const id of ids.turns) { try { dbExec('DELETE FROM turns WHERE id = ?', id); } catch { /* ignore */ } }
    for (const id of ids.schedules) { try { dbExec('DELETE FROM performance_schedules WHERE id = ?', id); } catch { /* ignore */ } }
    for (const id of ids.bindCodes) { try { dbExec('DELETE FROM app_bind_codes WHERE id = ?', id); } catch { /* ignore */ } }
    for (const id of ids.memberships) { try { dbExec('DELETE FROM app_device_members WHERE id = ?', id); } catch { /* ignore */ } }
    for (const uid of ids.users) {
      for (const [table, col] of [['app_sessions', 'user_id'], ['app_device_members', 'user_id'], ['app_events', 'app_user_id'], ['service_appointments', 'app_user_id'], ['service_tickets', 'app_user_id'], ['service_reviews', 'app_user_id'], ['user_favorites', 'user_id']]) {
        try { dbExec(`DELETE FROM ${table} WHERE ${col} = ?`, uid); } catch { /* ignore */ }
      }
      try { dbExec('DELETE FROM audit_logs WHERE app_user_id = ?', uid); } catch { /* ignore */ }
      try { dbExec('DELETE FROM app_users WHERE id = ?', uid); } catch { /* ignore */ }
    }
    // org B/C devices and orgs exact IDs
    for (const did of [deviceBId]) {
      for (const table of ['device_state', 'app_device_members', 'app_bind_codes']) {
        try { dbExec(`DELETE FROM ${table} WHERE device_id = ?`, did); } catch { /* ignore */ }
      }
      try { dbExec('DELETE FROM device_lifecycle WHERE device_id = ?', did); } catch { /* ignore */ }
      try { dbExec('DELETE FROM call_rules WHERE device_id = ?', did); } catch { /* ignore */ }
      try { dbExec('DELETE FROM devices WHERE id = ?', did); } catch { /* ignore */ }
    }
    for (const oid of [orgB, orgC]) { try { dbExec('DELETE FROM orgs WHERE id = ?', oid); } catch { /* ignore */ } }

    const countIn = (table, col, list) => list.length ? dbGet(`SELECT COUNT(*) AS c FROM ${table} WHERE ${col} IN (${list.map(() => '?').join(',')})`, ...list).c : 0;
    cleanupCounts.usersRemaining = countIn('app_users', 'id', ids.users);
    cleanupCounts.sessionsRemaining = countIn('job_sessions', 'id', ids.jobSessions);
    cleanupCounts.jobDefsRemaining = countIn('job_definitions', 'id', ids.jobDefs);
    cleanupCounts.ticketsRemaining = countIn('service_tickets', 'id', ids.tickets);
    cleanupCounts.reviewsRemaining = countIn('service_reviews', 'id', ids.reviews);
    cleanupCounts.appointmentsRemaining = countIn('service_appointments', 'id', ids.appointments);
    cleanupCounts.alertsRemaining = countIn('alerts', 'id', ids.alerts);
    cleanupCounts.handoffsRemaining = countIn('handoffs', 'id', ids.handoffs);
    cleanupCounts.turnsRemaining = countIn('turns', 'id', ids.turns);
    cleanupCounts.schedulesRemaining = countIn('performance_schedules', 'id', ids.schedules);
    cleanupCounts.bindCodesRemaining = countIn('app_bind_codes', 'id', ids.bindCodes);
    cleanupCounts.membershipsRemaining = countIn('app_device_members', 'id', ids.memberships);
    cleanupCounts.devicesRemaining = countIn('devices', 'id', [deviceBId]);
    cleanupCounts.orgsRemaining = countIn('orgs', 'id', [orgB, orgC]);
  } catch (e) {
    cleanupCounts.error = e.message;
  }
  report.cleanup.details = cleanupCounts;
  report.checks.exactIdCleanup = !cleanupCounts.error && Object.values(cleanupCounts).every((v) => v === 0);

  report.apiContract = {
    endpoint: 'GET /api/app/v1/staff/home',
    auth: 'App Bearer token; staff-only (user.role==="staff" && user.org_id), non-staff 403',
    forbiddenBody: { ok: false, code: 'staff_only', error: '仅服务站顾问可使用此功能' },
    topLevel: ['ok', 'org', 'staff', 'date', 'greeting', 'devices', 'kpis', 'lists'],
    org: '{ id, name } | null',
    staff: '{ id, nickname, role:"staff", orgId }',
    devices: '[{ id, name, sn(masked), online, battery, charging, relation:"staff", currentSession?:{id,jobCode,jobName,status,currentStep,totalSteps} }]',
    kpis: '{ devicesTotal, online, waitingTickets, calledTickets, servingTickets, todayAppointments, pendingApprovals, activeJobSessions, openAlerts, pendingHandoffs, todayTurns, todayCompleted, avgRating(7d|null), reviewCount(7d), activeBindCodes }',
    lists: {
      todaySchedules: '[scheduleDto + statusText/timeText]',
      activeSessions: '[{ id, jobCode, jobName, deviceId, deviceName, status, currentStep, totalSteps, startedAt, updatedAt }]',
      pendingApprovals: 'top5 [{ id, title, risk, riskLevel, sessionId, jobName, jobCode, deviceName, createdAt }]',
      tickets: 'active queue waiting/called/serving [{ id, ticketNo, serviceLabel, status, deviceName, position, createdAt }]',
      alerts: 'top5 open [{ id, type, severity, message, deviceName, createdAt }]',
      handoffs: 'top5 pending [{ id, ticket, reason, summary, deviceName, createdAt }]',
      todayAppointments: '[{ id, code, deviceId, deviceName, name, phone, serviceType, serviceLabel, date, slot, time, status, windowId, windowName, ticketId, createdAt, updatedAt }]',
      recentReviews: 'top5 [{ id, rating, comment(masked), serviceLabel, createdAt }]',
    },
    isolation: 'all queries scoped to devices WHERE deleted=0 AND org_id=user.org_id; candidate membership to other-org device ignored',
    emptyState: 'no devices/data => devices/lists [], kpis numeric 0, avgRating null, org/staff/date/greeting still present',
  };

  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.ok = false;
  report.status = 'FAIL';
} finally {
  const stopped = srv ? await stopServer(srv) : true;
  await Promise.all([closeStub(hubStub && hubStub.server)]);
  let tempRemoved = false;
  try {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tempRemoved = !tmpDir || !fs.existsSync(tmpDir);
  } catch {
    tempRemoved = false;
  }
  report.cleanup = Object.assign({
    serverStopped: stopped,
    stubsClosed: true,
    tempDirRemoved: tempRemoved,
    tempDir: tmpDir ? path.basename(tmpDir) : '',
  }, report.cleanup);
  if (!stopped || !tempRemoved) {
    report.ok = false;
    report.status = 'FAIL';
  }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
