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
  ok: false, status: 'FAIL', generatedAt: new Date().toISOString(),
  feature: '4.38 角色 IA/权限重构：服务站顾问端（jobs/job-sessions/job-approvals/job-shifts/job-artifacts/skill-market/staff）仅 staff 可用',
  mode: 'isolated server + Hub stub + four App identities (staff/owner/family/visitor) + staff-without-org; exact-ID cleanup',
  checks: {}, matrix: [], personal: {}, overview: {}, cleanup: {}, apiContract: {},
  limitations: [
    '隔离测试直接创建临时 App 用户/绑定码并清理精确 ID；不触真实生产数据、不公网部署、不改 App/小程序/P0_TODO。',
    'skill-market 全量（catalog/versions/install|uninstall|enable|disable/rating）按“岗位/技能市场属顾问端”原则改为 staff-only；普通用户不再有技能市场只读目录。',
    'staff 资格统一为 user.role===staff && user.org_id && 设备同 org（relation=staff）；staff-without-org 按普通受限身份返回 403 staff_only 且 capabilities 不宣称顾问端。',
    '个人服务 API（appointments/tickets/reviews/messages/voice/rituals/devices/binding/control/shows 等）逻辑未改；仅验证代表端点。',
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
  return new Promise((resolve) => { if (!s) return resolve(); try { s.closeAllConnections && s.closeAllConnections(); } catch {} s.close(() => resolve()); setTimeout(resolve, 1000).unref(); });
}
async function api(port, method, pathname, body, ctx = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (ctx.cookie) headers.Cookie = ctx.cookie;
  if (ctx.csrf && !['GET', 'HEAD'].includes(method)) headers['x-csrf-token'] = ctx.csrf;
  if (ctx.token) headers.Authorization = `Bearer ${ctx.token}`;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data, headers: res.headers, text };
}
async function loginAdmin(port, user) {
  const raw = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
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
      ...process.env, WC_DATA_DIR: dataDir, WC_CONFIG_FILE: cfgPath,
      WC_DISABLE_HUB_SYNC: '1', WC_DISABLE_AICONTROL_SYNC: '1',
      WC_PORT: String(port), WC_HOST: '127.0.0.1',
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
function cookieFrom(res) { return (res.headers.get('set-cookie') || '').split(';')[0]; }
function assertStaffOnly(res, label) {
  const d = res.data || {};
  expect(res.status === 403 && d.ok === false && d.code === 'staff_only' && d.error === '仅服务站顾问可使用此功能',
    `${label} expected staff_only 403 got ${res.status} ${JSON.stringify(d).slice(0, 220)}`);
}

let srv = null;
let tmpDir = '';
let hubStub = null;
let dbFile = '';

function dbExec(sql, ...params) {
  const d = new DatabaseSync(dbFile);
  try { d.exec('PRAGMA busy_timeout = 3000'); return d.prepare(sql).run(...params); } finally { try { d.close(); } catch {} }
}
function dbGet(sql, ...params) {
  const d = new DatabaseSync(dbFile);
  try { d.exec('PRAGMA busy_timeout = 3000'); return d.prepare(sql).get(...params) || null; } finally { try { d.close(); } catch {} }
}

try {
  hubStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    await readReqBody(req);
    if (u.pathname === '/config' && req.method === 'POST') { jsonResponse(res, 200, { ok: true, version: Date.now() }); return; }
    if (u.pathname === '/health') { jsonResponse(res, 200, { ok: true, version: 'stub', devices: 1, online: 0 }); return; }
    jsonResponse(res, 404, { ok: false, error: `hub stub no route ${u.pathname}` });
  });
  const port = await freePort();
  const admin = { username: 'admin', password: 'RoleIA@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-role-ia-'));
  dbFile = path.join(tmpDir, 'console.db');
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port,
    hubUrl: `http://127.0.0.1:${hubStub.port}`, hubToken: 'isolated-role-ia-hub-token',
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion',
    companionPort: 1, companionToken: '', sessionTtlHours: 1, admin,
    robots: [{ sn: 'ISOLATEDROLE01', name: '隔离角色设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  srv = await startServer(port, cfgPath, tmpDir);
  const adminAuth = await loginAdmin(port, admin);
  const adminCtx = { cookie: adminAuth.cookie, csrf: adminAuth.csrf };
  report.isolated = { dataDir: path.basename(tmpDir), port, hubPort: hubStub.port };
  report.checks.serverHealth = true;

  const devResp = await api(port, 'GET', '/api/devices', undefined, adminCtx);
  const device = (devResp.data && devResp.data.devices || [])[0];
  if (!device) throw new Error('seeded device missing');
  const deviceId = device.id;
  const orgId = device.orgId || 1;
  report.device = { id: deviceId, orgId, sn: device.sn };

  // create app identities
  async function appLogin(label) {
    const r = await api(port, 'POST', '/api/app/v1/auth/login', { devOpenid: `roleia-${label}-${Date.now()}`, nickname: `角色测试-${label}`, consent: true });
    expect(r.status === 200 && r.data && r.data.token && r.data.user, `app login ${label}=${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
    return { token: r.data.token, userId: r.data.user.id, label };
  }
  const staff = await appLogin('staff');
  const owner = await appLogin('owner');
  const family = await appLogin('family');
  const visitor = await appLogin('visitor');
  const staffNoOrg = await appLogin('staff_no_org');
  const identities = { staff, owner, family, visitor, staffNoOrg };
  report.identities = Object.fromEntries(Object.entries(identities).map(([k, v]) => [k, { userId: v.userId }]));

  // promote staff; promote staffNoOrg with role staff but org null
  const upStaff = await api(port, 'PATCH', `/api/app-users/${staff.userId}`, { role: 'staff', orgId }, adminCtx);
  expect(upStaff.status === 200 && upStaff.data.user && upStaff.data.user.role === 'staff' && Number(upStaff.data.user.orgId) === Number(orgId), `promote staff=${upStaff.status} ${JSON.stringify(upStaff.data)}`);
  const upStaffNoOrg = await api(port, 'PATCH', `/api/app-users/${staffNoOrg.userId}`, { role: 'staff', orgId: null }, adminCtx);
  expect(upStaffNoOrg.status === 200 && upStaffNoOrg.data.user && upStaffNoOrg.data.user.role === 'staff' && upStaffNoOrg.data.user.orgId === null, `promote staffNoOrg=${upStaffNoOrg.status} ${JSON.stringify(upStaffNoOrg.data)}`);

  // bind owner/family/visitor
  const bindCodeIds = [];
  async function bind(user, relation) {
    const iss = await api(port, 'POST', `/api/devices/${deviceId}/app-code`, { relation, ttlSeconds: 600, note: `role-ia-${relation}` }, adminCtx);
    expect(iss.status === 200 && iss.data && iss.data.code && iss.data.code.code, `issue ${relation} code=${iss.status} ${JSON.stringify(iss.data)}`);
    bindCodeIds.push(iss.data.code.id);
    const b = await api(port, 'POST', '/api/app/v1/bind', { code: iss.data.code.code }, { token: user.token });
    expect(b.status === 200 && b.data && b.data.ok === true && b.data.relation === relation, `bind ${relation}=${b.status} ${JSON.stringify(b.data)}`);
  }
  await bind(owner, 'owner');
  await bind(family, 'family');
  await bind(visitor, 'visitor');

  // create + publish jobs (wait-only / approval notify so no robot required)
  const jobIds = [];
  async function createJob({ code, steps, tools }) {
    const r = await api(port, 'POST', '/api/jobs', {
      code, name: code, role: 'inspector', description: '4.38 role IA test',
      manifest: { code, name: code, role: 'inspector', description: '', prompt: '', tools, steps },
      prompt: '', tools, guards: { maxSteps: 20, maxDurationMs: 60000, maxToolCalls: 20, maxCostUnits: 100, failureThreshold: 0, maxMoveSteps: 20, minIrMm: 0, postureStaleMs: 30000 },
    }, adminCtx);
    expect(r.status === 200 && r.data && r.data.job && r.data.job.id, `create job ${code}=${r.status} ${JSON.stringify(r.data)}`);
    const id = r.data.job.id;
    const pub = await api(port, 'POST', `/api/jobs/${id}/publish`, { changelog: 'role ia publish' }, adminCtx);
    expect(pub.status === 200, `publish job ${code}=${pub.status} ${JSON.stringify(pub.data)}`);
    jobIds.push(id);
    return id;
  }
  await createJob({ code: 'role_ia_simple', tools: ['wait'], steps: [{ seq: 1, kind: 'act', title: '等待', tool: 'wait', args: { ms: 300 } }] });
  await createJob({ code: 'role_ia_wait', tools: ['wait'], steps: [{ seq: 1, kind: 'act', title: '长等待', tool: 'wait', args: { ms: 2500 } }] });
  await createJob({ code: 'role_ia_approval', tools: ['notify'], steps: [{ seq: 1, kind: 'approval', title: '等待审批', tool: 'notify', args: { channel: 'staff', text: 'role ia test' }, requiresApproval: true }] });
  report.checks.fixturesPrepared = true;

  // Staff allowed actions
  const staffCtx = { token: staff.token };
  const jobsResp = await api(port, 'GET', '/api/app/v1/jobs', undefined, staffCtx);
  expect(jobsResp.status === 200 && jobsResp.data.ok === true && Array.isArray(jobsResp.data.jobs) && jobsResp.data.jobs.some((j) => j.code === 'role_ia_simple'), `staff jobs=${jobsResp.status} ${JSON.stringify(jobsResp.data).slice(0, 250)}`);
  const startSimple = await api(port, 'POST', '/api/app/v1/jobs/role_ia_simple/start', { deviceId, params: {}, goal: 'staff role test' }, staffCtx);
  expect(startSimple.status === 200 && startSimple.data.ok === true && startSimple.data.session && startSimple.data.session.id, `staff start simple=${startSimple.status} ${JSON.stringify(startSimple.data).slice(0, 250)}`);
  const sessionId = startSimple.data.session.id;
  const sessionsResp = await api(port, 'GET', '/api/app/v1/job-sessions', undefined, staffCtx);
  expect(sessionsResp.status === 200 && sessionsResp.data.ok === true && (sessionsResp.data.sessions || []).some((s) => s.id === sessionId), `staff sessions=${sessionsResp.status}`);
  const sessionDetail = await api(port, 'GET', `/api/app/v1/job-sessions/${encodeURIComponent(sessionId)}`, undefined, staffCtx);
  expect(sessionDetail.status === 200 && sessionDetail.data.ok === true && sessionDetail.data.session.id === sessionId, `staff session detail=${sessionDetail.status}`);
  const eventsResp = await api(port, 'GET', `/api/app/v1/job-sessions/${encodeURIComponent(sessionId)}/events`, undefined, staffCtx);
  expect(eventsResp.status === 200 && eventsResp.data.ok === true && Array.isArray(eventsResp.data.events), `staff events=${eventsResp.status}`);
  const artifactsResp = await api(port, 'GET', `/api/app/v1/job-sessions/${encodeURIComponent(sessionId)}/artifacts`, undefined, staffCtx);
  expect(artifactsResp.status === 200 && artifactsResp.data.ok === true && Array.isArray(artifactsResp.data.artifacts), `staff artifacts=${artifactsResp.status}`);
  const rawPerm = await api(port, 'GET', '/api/app/v1/job-artifacts/not-exist/raw', undefined, staffCtx);
  expect(rawPerm.status === 404 && rawPerm.data && rawPerm.data.code === 'artifact_not_found', `staff raw artifact permission=${rawPerm.status} ${JSON.stringify(rawPerm.data)}`);

  // pause/resume/cancel on wait session
  const startWait = await api(port, 'POST', '/api/app/v1/jobs/role_ia_wait/start', { deviceId, params: {}, goal: 'staff pause test' }, staffCtx);
  expect(startWait.status === 200 && startWait.data.session && startWait.data.session.id, `staff start wait=${startWait.status} ${JSON.stringify(startWait.data).slice(0, 200)}`);
  const waitSessionId = startWait.data.session.id;
  await sleep(200);
  const pauseResp = await api(port, 'POST', `/api/app/v1/job-sessions/${encodeURIComponent(waitSessionId)}/pause`, {}, staffCtx);
  expect(pauseResp.status === 200 && pauseResp.data.ok === true && pauseResp.data.session && pauseResp.data.session.status === 'paused', `staff pause=${pauseResp.status} ${JSON.stringify(pauseResp.data).slice(0, 220)}`);
  const resumeResp = await api(port, 'POST', `/api/app/v1/job-sessions/${encodeURIComponent(waitSessionId)}/resume`, {}, staffCtx);
  expect(resumeResp.status === 200 && resumeResp.data.ok === true, `staff resume=${resumeResp.status} ${JSON.stringify(resumeResp.data).slice(0, 200)}`);
  const cancelResp = await api(port, 'POST', `/api/app/v1/job-sessions/${encodeURIComponent(waitSessionId)}/cancel`, {}, staffCtx);
  expect(cancelResp.status === 200 && cancelResp.data.ok === true, `staff cancel=${cancelResp.status} ${JSON.stringify(cancelResp.data).slice(0, 200)}`);

  // approvals
  const startApproval = await api(port, 'POST', '/api/app/v1/jobs/role_ia_approval/start', { deviceId, params: {}, goal: 'staff approval test' }, staffCtx);
  expect(startApproval.status === 200 && startApproval.data.session && startApproval.data.session.id, `staff start approval=${startApproval.status} ${JSON.stringify(startApproval.data).slice(0, 200)}`);
  const approvalSessionId = startApproval.data.session.id;
  await waitSessionStatus(port, staff.token, approvalSessionId, ['waiting_approval'], 10000);
  const approvalsResp = await api(port, 'GET', '/api/app/v1/job-approvals?status=pending', undefined, staffCtx);
  expect(approvalsResp.status === 200 && approvalsResp.data.ok === true, `staff approvals=${approvalsResp.status}`);
  const approval = (approvalsResp.data.approvals || []).find((a) => a.session_id === approvalSessionId) || null;
  expect(approval && approval.id, `staff approval pending missing=${JSON.stringify(approvalsResp.data.approvals || []).slice(0, 200)}`);
  const approvalId = approval.id;
  const decideResp = await api(port, 'POST', `/api/app/v1/job-approvals/${encodeURIComponent(approvalId)}/decide`, { decision: 'approved' }, staffCtx);
  expect(decideResp.status === 200 && decideResp.data.ok === true, `staff approve=${decideResp.status} ${JSON.stringify(decideResp.data).slice(0, 200)}`);

  // shifts
  const shiftsGet = await api(port, 'GET', '/api/app/v1/job-shifts', undefined, staffCtx);
  expect(shiftsGet.status === 200 && shiftsGet.data.ok === true && Array.isArray(shiftsGet.data.shifts), `staff shifts get=${shiftsGet.status}`);
  const shiftCreate = await api(port, 'POST', '/api/app/v1/job-shifts', { deviceId, jobCode: 'role_ia_simple', name: 'Role IA 班次', cron: '0 9 * * *', timezone: 'Asia/Shanghai', enabled: false }, staffCtx);
  expect(shiftCreate.status === 200 && shiftCreate.data.ok === true && shiftCreate.data.id, `staff shift create=${shiftCreate.status} ${JSON.stringify(shiftCreate.data)}`);
  const shiftId = shiftCreate.data.id;
  const shiftPatch = await api(port, 'PATCH', `/api/app/v1/job-shifts/${encodeURIComponent(shiftId)}`, { name: 'Role IA 班次更新', enabled: false }, staffCtx);
  expect(shiftPatch.status === 200 && shiftPatch.data.ok === true && shiftPatch.data.shift && shiftPatch.data.shift.name === 'Role IA 班次更新', `staff shift patch=${shiftPatch.status} ${JSON.stringify(shiftPatch.data).slice(0, 200)}`);

  // skill market staff
  const catResp = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${deviceId}`, undefined, staffCtx);
  expect(catResp.status === 200 && catResp.data.ok === true && catResp.data.relation === 'staff' && Array.isArray(catResp.data.catalog), `staff catalog=${catResp.status} ${JSON.stringify(catResp.data).slice(0, 250)}`);
  const verResp = await api(port, 'GET', `/api/app/v1/skill-market/catalog/get_weather/versions?deviceId=${deviceId}`, undefined, staffCtx);
  expect(verResp.status === 200 && verResp.data.ok === true, `staff versions=${verResp.status}`);
  const disResp = await api(port, 'POST', `/api/app/v1/skill-market/devices/${deviceId}/skills/get_weather/disable`, {}, staffCtx);
  expect(disResp.status === 200 && disResp.data.ok === true, `staff skill disable=${disResp.status} ${JSON.stringify(disResp.data).slice(0, 200)}`);
  const enResp = await api(port, 'POST', `/api/app/v1/skill-market/devices/${deviceId}/skills/get_weather/enable`, {}, staffCtx);
  expect(enResp.status === 200 && enResp.data.ok === true, `staff skill enable=${enResp.status} ${JSON.stringify(enResp.data).slice(0, 200)}`);
  const rateResp = await api(port, 'POST', `/api/app/v1/skill-market/devices/${deviceId}/skills/get_weather/rating`, { rating: 5, comment: 'role ia staff rating' }, staffCtx);
  expect(rateResp.status === 200 && rateResp.data.ok === true && rateResp.data.rating, `staff rating=${rateResp.status} ${JSON.stringify(rateResp.data).slice(0, 220)}`);
  const ratingId = rateResp.data.rating.id;
  const staffOverview = await api(port, 'GET', '/api/app/v1/staff/overview', undefined, staffCtx);
  expect(staffOverview.status === 200 && staffOverview.data.ok === true, `staff overview=${staffOverview.status}`);
  const handoffsResp = await api(port, 'GET', '/api/app/v1/handoffs', undefined, staffCtx);
  expect(handoffsResp.status === 200 && handoffsResp.data.ok === true, `staff handoffs=${handoffsResp.status}`);
  report.checks.staffAllowedJobsSessionsApprovalsShiftsSkills = true;

  // Overview capabilities + visible devices
  const ovStaff = await api(port, 'GET', '/api/app/v1/me/overview', undefined, staffCtx);
  const staffOv = ovStaff.data || {};
  expect(ovStaff.status === 200 && staffOv.ok === true && staffOv.capabilities && staffOv.capabilities.isStaff === true && staffOv.capabilities.canStaffConsole === true && staffOv.staff && staffOv.staff.orgName && (staffOv.devices || []).some((d) => d.id === deviceId && d.relation === 'staff'), `staff overview caps=${ovStaff.status} ${JSON.stringify({ caps: staffOv.capabilities, staff: staffOv.staff, devices: (staffOv.devices || []).map((d) => ({ id: d.id, relation: d.relation })) })}`);
  const staffDevices = await api(port, 'GET', '/api/app/v1/devices', undefined, staffCtx);
  expect(staffDevices.status === 200 && (staffDevices.data.devices || []).some((d) => d.id === deviceId && d.relation === 'staff'), `staff devices=${JSON.stringify((staffDevices.data && staffDevices.data.devices || []).slice(0, 3))}`);
  for (const [label, ctx, expectedStaff] of [['owner', owner, false], ['family', family, false], ['visitor', visitor, false], ['staffNoOrg', staffNoOrg, false], ['staff', staff, true]]) {
    const r = await api(port, 'GET', '/api/app/v1/me/overview', undefined, { token: ctx.token });
    const d = r.data || {};
    const caps = d.capabilities || {};
    expect(r.status === 200 && d.ok === true && caps.isStaff === expectedStaff && caps.canStaffConsole === expectedStaff, `${label} overview caps=${JSON.stringify(caps)}`);
    expect(!('canJobs' in caps) && !('canSkillMarket' in caps) && !('canStaffJobs' in caps), `${label} capabilities must not hint job functions: ${JSON.stringify(caps)}`);
    if (!expectedStaff) expect(!d.staff, `${label} must not expose staff block`);
    else expect(!!d.staff, 'staff setup missing');
    report.overview[label] = { isStaff: caps.isStaff, canStaffConsole: caps.canStaffConsole, canControl: caps.canControl, canFamily: caps.canFamily, canInvite: caps.canInvite, staffOrg: d.staff ? d.staff.orgName : null };
  }
  // staffNoOrg must be denied staff endpoints too
  const noOrgJobs = await api(port, 'GET', '/api/app/v1/jobs', undefined, { token: staffNoOrg.token });
  assertStaffOnly(noOrgJobs, 'staff-without-org jobs');
  report.checks.overviewCapabilitiesAndStaffVisibleDevices = true;
  report.checks.staffWithoutOrgDenied = true;

  // Nonstaff permission matrix (owner/family/visitor + staffNoOrg)
  const deniedMatrix = [
    ['GET', '/api/app/v1/jobs'],
    ['POST', '/api/app/v1/jobs/role_ia_simple/start', { deviceId }],
    ['GET', '/api/app/v1/job-sessions'],
    ['GET', `/api/app/v1/job-sessions/${encodeURIComponent(sessionId)}`],
    ['GET', `/api/app/v1/job-sessions/${encodeURIComponent(sessionId)}/events`],
    ['GET', `/api/app/v1/job-sessions/${encodeURIComponent(sessionId)}/artifacts`],
    ['POST', `/api/app/v1/job-sessions/${encodeURIComponent(sessionId)}/pause`, {}],
    ['POST', `/api/app/v1/job-sessions/${encodeURIComponent(sessionId)}/resume`, {}],
    ['POST', `/api/app/v1/job-sessions/${encodeURIComponent(sessionId)}/cancel`, {}],
    ['GET', '/api/app/v1/job-approvals'],
    ['POST', `/api/app/v1/job-approvals/${encodeURIComponent(approvalId)}/decide`, { decision: 'approved' }],
    ['GET', '/api/app/v1/job-artifacts/not-exist/raw'],
    ['GET', '/api/app/v1/job-shifts'],
    ['POST', '/api/app/v1/job-shifts', { deviceId, jobCode: 'role_ia_simple', name: 'forbidden shift' }],
    ['PATCH', `/api/app/v1/job-shifts/${encodeURIComponent(shiftId)}`, { name: 'forbidden' }],
    ['GET', `/api/app/v1/skill-market/catalog?deviceId=${deviceId}`],
    ['GET', `/api/app/v1/skill-market/catalog/get_weather/versions?deviceId=${deviceId}`],
    ['POST', `/api/app/v1/skill-market/devices/${deviceId}/skills/get_weather/disable`, {}],
    ['POST', `/api/app/v1/skill-market/devices/${deviceId}/skills/get_weather/rating`, { rating: 5 }],
    ['GET', '/api/app/v1/staff/overview'],
    ['GET', '/api/app/v1/handoffs'],
    ['POST', '/api/app/v1/staff/tickets/999999/serve', {}],
  ];
  for (const [label, ident] of [['owner', owner], ['family', family], ['visitor', visitor], ['staffNoOrg', staffNoOrg]]) {
    for (const [method, pathname, body] of deniedMatrix) {
      const r = await api(port, method, pathname, body, { token: ident.token });
      assertStaffOnly(r, `${label} ${method} ${pathname}`);
      report.matrix.push({ role: label, method, path: pathname, status: r.status, code: r.data && r.data.code, error: r.data && r.data.error, pass: true });
    }
  }
  // staff allowed matrix statuses (record)
  const staffAllowed = [
    ['GET', '/api/app/v1/jobs'], ['GET', '/api/app/v1/job-sessions'], ['GET', '/api/app/v1/job-approvals'], ['GET', '/api/app/v1/job-shifts'],
    ['GET', `/api/app/v1/skill-market/catalog?deviceId=${deviceId}`], ['GET', '/api/app/v1/staff/overview'], ['GET', '/api/app/v1/handoffs'],
  ];
  for (const [method, pathname, body] of staffAllowed) {
    const r = await api(port, method, pathname, body, staffCtx);
    report.matrix.push({ role: 'staff', method, path: pathname, status: r.status, pass: [200, 409].includes(r.status) || (method === 'POST' && pathname.endsWith('/start') && r.status === 200) });
  }
  report.checks.ownerFamilyVisitorAllStaffOnly403 = report.matrix.filter((x) => ['owner', 'family', 'visitor'].includes(x.role)).every((x) => x.pass && x.status === 403 && x.code === 'staff_only');
  report.checks.staffNoOrgAllStaffOnly403 = report.matrix.filter((x) => x.role === 'staffNoOrg').every((x) => x.pass && x.status === 403 && x.code === 'staff_only');

  // Personal service APIs remain for normal users
  const personalPaths = [
    '/api/app/v1/me', '/api/app/v1/me/overview', '/api/app/v1/devices',
    `/api/app/v1/devices/${deviceId}`, `/api/app/v1/devices/${deviceId}/tickets/current`,
    `/api/app/v1/devices/${deviceId}/appointments/mine`, `/api/app/v1/devices/${deviceId}/reviews/mine`,
    `/api/app/v1/devices/${deviceId}/messages`, `/api/app/v1/devices/${deviceId}/rituals`,
    `/api/app/v1/devices/${deviceId}/performances`, '/api/app/v1/performances', '/api/app/v1/media',
    '/api/app/v1/favorites', '/api/app/v1/memories',
  ];
  for (const [label, ident] of [['owner', owner], ['family', family]]) {
    const rows = [];
    for (const p of personalPaths) {
      const r = await api(port, 'GET', p, undefined, { token: ident.token });
      rows.push({ path: p, status: r.status, ok: !!(r.data && r.data.ok !== false) });
      expect(r.status === 200, `${label} personal ${p}=${r.status} ${JSON.stringify(r.data).slice(0, 160)}`);
    }
    report.personal[label] = rows;
  }
  const visitorPaths = ['/api/app/v1/me', '/api/app/v1/me/overview', '/api/app/v1/devices', `/api/app/v1/devices/${deviceId}`];
  const visitorRows = [];
  for (const p of visitorPaths) {
    const r = await api(port, 'GET', p, undefined, { token: visitor.token });
    visitorRows.push({ path: p, status: r.status });
    expect(r.status === 200, `visitor personal ${p}=${r.status}`);
  }
  report.personal.visitor = visitorRows;
  report.checks.personalServicesUnchangedForNormalUsers = true;

  // Audit checks
  const auditsDenied = await api(port, 'GET', '/api/audit?action=app.staff_only.denied&limit=50', undefined, adminCtx);
  const deniedLogs = (auditsDenied.data && auditsDenied.data.logs) || [];
  expect(deniedLogs.length > 0, 'staff_only denial audit missing');
  const auditActions = ['app.job.start', 'app.job.shift.create', 'app.job.shift.update', 'app.skill_market.disable', 'app.skill_market.enable', 'app.skill_market.rate', 'app.job.approval.approved'];
  const auditChecks = {};
  for (const action of auditActions) {
    const r = await api(port, 'GET', `/api/audit?action=${encodeURIComponent(action)}&limit=20`, undefined, adminCtx);
    auditChecks[action] = ((r.data && r.data.logs) || []).length > 0;
    expect(auditChecks[action], `audit missing ${action}`);
  }
  report.checks.auditTrail = true;

  // Exact-ID cleanup within isolated DB (then temp dir removed anyway)
  const userIds = Object.values(identities).map((x) => x.userId);
  const cleanupCounts = {};
  try {
    const delSessionIds = [sessionId, waitSessionId, approvalSessionId].filter(Boolean);
    for (const sid of delSessionIds) {
      for (const table of ['job_artifacts', 'job_observations', 'job_approvals', 'job_tool_calls', 'job_steps', 'job_events']) {
        try { dbExec(`DELETE FROM ${table} WHERE session_id = ?`, sid); } catch { /* ignore */ }
      }
      try { dbExec('DELETE FROM job_sessions WHERE id = ?', sid); } catch { /* ignore */ }
    }
    try { dbExec('DELETE FROM job_shifts WHERE id = ?', shiftId); } catch { /* ignore */ }
    try { dbExec('DELETE FROM skill_ratings WHERE id = ?', ratingId); } catch { /* ignore */ }
    for (const jid of jobIds) {
      try { dbExec('DELETE FROM job_versions WHERE job_id = ?', jid); } catch { /* ignore */ }
      try { dbExec('DELETE FROM job_definitions WHERE id = ?', jid); } catch { /* ignore */ }
    }
    for (const cid of bindCodeIds) { try { dbExec('DELETE FROM app_bind_codes WHERE id = ?', cid); } catch { /* ignore */ } }
    for (const uid of userIds) {
      for (const table of ['app_sessions', 'app_device_members', 'app_events', 'service_appointments', 'service_tickets', 'user_favorites']) {
        try { dbExec(`DELETE FROM ${table} WHERE ${table === 'user_favorites' || table === 'app_sessions' || table === 'app_device_members' ? 'user_id' : 'app_user_id'} = ?`, uid); } catch { /* ignore */ }
      }
      try { dbExec('DELETE FROM audit_logs WHERE app_user_id = ?', uid); } catch { /* ignore */ }
      try { dbExec('DELETE FROM app_users WHERE id = ?', uid); } catch { /* ignore */ }
    }
    cleanupCounts.appUsersRemaining = userIds.length ? dbGet(`SELECT COUNT(*) AS c FROM app_users WHERE id IN (${userIds.map(() => '?').join(',')})`, ...userIds).c : 0;
    cleanupCounts.sessionsRemaining = [sessionId, waitSessionId, approvalSessionId].filter(Boolean).length ? dbGet(`SELECT COUNT(*) AS c FROM job_sessions WHERE id IN (${[sessionId, waitSessionId, approvalSessionId].filter(Boolean).map(() => '?').join(',')})`, ...[sessionId, waitSessionId, approvalSessionId].filter(Boolean)).c : 0;
    cleanupCounts.jobDefsRemaining = jobIds.length ? dbGet(`SELECT COUNT(*) AS c FROM job_definitions WHERE id IN (${jobIds.map(() => '?').join(',')})`, ...jobIds).c : 0;
    cleanupCounts.shiftRemaining = dbGet('SELECT COUNT(*) AS c FROM job_shifts WHERE id = ?', shiftId).c;
  } catch (e) {
    cleanupCounts.error = e.message;
  }
  report.cleanup.details = cleanupCounts;
  report.checks.exactIdCleanup = !cleanupCounts.error && cleanupCounts.appUsersRemaining === 0 && cleanupCounts.sessionsRemaining === 0 && cleanupCounts.jobDefsRemaining === 0 && cleanupCounts.shiftRemaining === 0;

  report.apiContract = {
    staffEligibility: 'user.role === "staff" && user.org_id && device.org_id === user.org_id (relation === "staff"); staff without org_id is NOT staff',
    staffOnlyError: 'HTTP 403 { ok:false, code:"staff_only", error:"仅服务站顾问可使用此功能" }',
    staffOnlyEndpoints: [
      'GET /api/app/v1/jobs', 'POST /api/app/v1/jobs/:code/start',
      'GET /api/app/v1/job-sessions', 'GET /api/app/v1/job-sessions/:id', 'GET|POST /api/app/v1/job-sessions/:id/{events,artifacts,pause,resume,cancel}',
      'GET /api/app/v1/job-approvals', 'POST /api/app/v1/job-approvals/:id/decide', 'GET /api/app/v1/job-artifacts/:id/raw',
      'GET|POST /api/app/v1/job-shifts', 'PATCH /api/app/v1/job-shifts/:id',
      'GET /api/app/v1/skill-market/catalog', 'GET /api/app/v1/skill-market/catalog/:skillKey/versions',
      'POST /api/app/v1/skill-market/devices/:deviceId/skills/:skillKey/{install,uninstall,enable,disable}',
      'POST|PUT /api/app/v1/skill-market/devices/:deviceId/skills/:skillKey/rating',
      '/api/app/v1/staff/*', 'GET /api/app/v1/handoffs',
    ],
    overviewCapabilities: 'capabilities.isStaff / capabilities.canStaffConsole = isStaffUser(user); owner/family/visitor both false and staff=null; staff has staff block + org devices relation staff',
    personalUnchanged: 'owner/family/visitor personal services unchanged (me/overview/devices/appointments/tickets/reviews/messages/rituals/performances/media/favorites/memories)',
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
  try { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); tempRemoved = !tmpDir || !fs.existsSync(tmpDir); } catch { tempRemoved = false; }
  report.cleanup = Object.assign({ serverStopped: stopped, stubsClosed: true, tempDirRemoved: tempRemoved, tempDir: tmpDir ? path.basename(tmpDir) : '' }, report.cleanup);
  if (!stopped || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
