#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function argValue(name, fallback = '') {
  const argv = process.argv.slice(2);
  const pref = `--${name}=`;
  const eq = argv.find((a) => a.startsWith(pref));
  if (eq !== undefined) return eq.slice(pref.length);
  const idx = argv.indexOf(`--${name}`);
  return idx >= 0 && argv[idx + 1] !== undefined ? argv[idx + 1] : fallback;
}
const OUT = argValue('out', '');
const report = { ok: false, status: 'FAIL', checks: {}, scenarios: {}, cleanup: {} };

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
  return new Promise((resolve) => { if (!s) return resolve(); s.close(() => resolve()); setTimeout(resolve, 1000).unref(); });
}

async function api(port, method, pathname, body, auth) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && auth.cookie) headers.Cookie = auth.cookie;
  if (auth && auth.csrf && method !== 'GET') headers['x-csrf-token'] = auth.csrf;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data };
}

async function loginAdmin(port, cfg) {
  const raw = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: cfg.admin.username, password: cfg.admin.password }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await raw.json().catch(() => null);
  if (raw.status !== 200 || !data) throw new Error(`admin login failed HTTP ${raw.status}`);
  const sm = /wc_sid=([^;]+)/.exec(raw.headers.get('set-cookie') || '');
  if (!sm) throw new Error('admin login missing cookie');
  return { cookie: `wc_sid=${sm[1]}`, csrf: data.csrf };
}

async function waitHealth(port, child, logs) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`isolated server exited early code=${child.exitCode}: ${logs.join('').slice(-1000)}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (r.status === 200) return true;
    } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error(`isolated server health timeout: ${logs.join('').slice(-1000)}`);
}

async function startServer(port, cfgPath, dataDir) {
  const logs = [];
  const child = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: {
      ...process.env,
      WC_DATA_DIR: dataDir, WC_CONFIG_FILE: cfgPath,
      WC_DISABLE_HUB_SYNC: '1', WC_DISABLE_AICONTROL_SYNC: '1',
      WC_PORT: String(port), WC_HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (c) => { logs.push(String(c)); if (logs.length > 200) logs.shift(); });
  child.stderr.on('data', (c) => { logs.push(String(c)); if (logs.length > 200) logs.shift(); });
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

async function waitFinal(port, auth, id, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const r = await api(port, 'GET', `/api/job-sessions/${id}`, undefined, auth);
    if (r.status === 200 && r.data && r.data.session) {
      last = r.data.session;
      if (['completed', 'failed', 'aborted'].includes(last.status)) return last;
    }
    await sleep(120);
  }
  throw new Error(`session ${id} did not finish (last=${last && last.status}, error=${last && last.error})`);
}

let srv = null;
let tmpDir = '';
let companionStub = null;
let hubStub = null;
let companionMode = 'normal';
let companionHits = 0;
const hubCommands = [];

const baseState = {
  ok: true, irMm: 1200, ir: 1200, posture: 1, posture_name: '站立', postureAt: 0, postureAgeMs: 100,
  fallDetected: false, lastFallAt: null, obstacle: false, obstacleThresholdMm: 500, auto_stand: true,
};
function stateForMode(mode) {
  if (mode === 'fall_true') return { ...baseState, posture: 7, posture_name: '侧躺', fallDetected: true };
  if (mode === 'fall_posture8') return { ...baseState, posture: 8, posture_name: '平躺', fallDetected: null };
  if (mode === 'obstacle_true') return { ...baseState, obstacle: true, irMm: 800, ir: 800 };
  if (mode === 'ir_low') return { ...baseState, irMm: 300, ir: 300, obstacle: false };
  if (mode === 'stale_fallen') return { ...baseState, posture: 7, posture_name: '侧躺', postureAgeMs: 60000, fallDetected: null };
  return { ...baseState };
}

async function runScenario(port, auth, deviceId, name, mode, params, jobCode = 'safety_probe') {
  companionMode = mode;
  const baseCompanionHits = companionHits;
  hubCommands.length = 0;
  const start = await api(port, 'POST', '/api/job-sessions', {
    deviceId, jobCode, params: params || {}, goal: `安全护栏-${name}`,
  }, auth);
  if (start.status !== 200 || !start.data.session) throw new Error(`${name}: start failed HTTP ${start.status}: ${JSON.stringify(start.data)}`);
  const id = start.data.session.id;
  const session = await waitFinal(port, auth, id);
  const evResp = await api(port, 'GET', `/api/job-sessions/${id}/events`, undefined, auth);
  const events = (evResp.data && evResp.data.events) || [];
  const auditResp = await api(port, 'GET', '/api/audit?action=job.safety&limit=300', undefined, auth);
  const audits = ((auditResp.data && auditResp.data.logs) || []).filter((l) => l.detail && l.detail.sessionId === id);
  const safetyEvents = events.filter((e) => e.type === 'safety').map((e) => e.payload || {});
  const result = {
    id, mode, params: params || {},
    status: session.status,
    error: session.error || '',
    contextSafety: (session.context && session.context.safety) || null,
    steps: session.steps.map((s) => ({ seq: s.seq, tool: s.tool, status: s.status, error: s.error || '' })),
    toolCalls: session.toolCalls.map((c) => ({ tool: c.tool, status: c.status })),
    safetyEvents,
    abortEvents: safetyEvents.filter((p) => p.ok === false),
    warningEvents: safetyEvents.filter((p) => p.warning === true),
    abortAudits: audits.filter((a) => a.action === 'job.safety.abort'),
    warningAudits: audits.filter((a) => a.action === 'job.safety.warning'),
    moveBlockedAudits: audits.filter((a) => a.action === 'job.safety.move_blocked'),
    errorEvent: (events.find((e) => e.type === 'error') || {}).payload || null,
    hub: {
      move: hubCommands.filter((c) => c.type === 'move').length,
      stop: hubCommands.filter((c) => c.type === 'stop' || c.type === 'stop-motion').length,
      health: hubCommands.filter((c) => c.type === 'health').length,
      allTypes: hubCommands.map((c) => c.type),
    },
    companionHits: companionHits - baseCompanionHits,
  };
  report.scenarios[name] = result;
  return result;
}

const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

try {
  companionStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/api/sensor' || u.pathname === '/api/safety') {
      companionHits += 1;
      if (companionMode === 'unavailable') { jsonResponse(res, 503, { ok: false, code: 'companion_offline', error: '传感器不可用' }); return; }
      if (companionMode === 'old') {
        if (u.pathname === '/api/safety') { jsonResponse(res, 404, { ok: false, error: 'not found' }); return; }
        jsonResponse(res, 200, { ir: 600, posture: 1, posture_name: '站立' });
        return;
      }
      jsonResponse(res, 200, stateForMode(companionMode));
      return;
    }
    jsonResponse(res, 404, { ok: false, error: `companion stub no route ${u.pathname}` });
  });
  hubStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    const body = await readReqBody(req);
    if (u.pathname.endsWith('/command') && req.method === 'POST') {
      hubCommands.push({ type: String(body.type || ''), payload: body.payload || {} });
      jsonResponse(res, 200, { ok: true, code: 0 });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: `hub stub no route ${u.pathname}` });
  });

  const port = await freePort();
  const admin = { username: 'admin', password: 'SafetyTest@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-job-safety-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port,
    hubUrl: `http://127.0.0.1:${hubStub.port}`, hubToken: 'isolated-safety-test-token',
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion',
    companionPort: companionStub.port, companionToken: '',
    sessionTtlHours: 1, admin,
    robots: [{ sn: 'ISOLATEDSAFETY01', name: '隔离安全测试设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  srv = await startServer(port, cfgPath, tmpDir);
  const auth = await loginAdmin(port, cfg);
  report.isolated = { dataDir: path.basename(tmpDir), port, companionPort: companionStub.port, hubPort: hubStub.port };
  report.checks.serverHealth = true;

  const devResp = await api(port, 'GET', '/api/devices', undefined, auth);
  const device = (devResp.data && devResp.data.devices || [])[0];
  if (!device) throw new Error('seeded device missing');
  const deviceId = device.id;
  report.device = { id: deviceId, sn: device.sn };

  const steps = [
    { seq: 1, kind: 'act', title: '移动 2 步', tool: 'move', args: { dir: 'front', steps: 2 } },
    { seq: 2, kind: 'act', title: '再次移动 2 步', tool: 'move', args: { dir: 'front', steps: 2 } },
  ];
  const jobCreate = await api(port, 'POST', '/api/jobs', {
    code: 'safety_probe', name: '安全护栏测试', role: 'inspector', description: 'Wave2 A7 isolated test',
    manifest: { code: 'safety_probe', name: '安全护栏测试', role: 'inspector', description: '', prompt: '', tools: ['move'], steps },
    prompt: '', tools: ['move'],
    guards: { maxMoveSteps: 20, minIrMm: 0, postureStaleMs: 30000 },
  }, auth);
  if (jobCreate.status !== 200) throw new Error(`job create failed HTTP ${jobCreate.status}: ${JSON.stringify(jobCreate.data)}`);
  report.checks.jobPrepared = true;

  // Additional job manifests for configurable move constraints (mock + non-mock)
  const moveGuardJob = await api(port, 'POST', '/api/jobs', {
    code: 'move_guard_probe', name: '移动约束测试', role: 'inspector', description: '4.25.1 isolated move guard test',
    manifest: {
      code: 'move_guard_probe', name: '移动约束测试', role: 'inspector', description: '', prompt: '', tools: ['say', 'move'],
      steps: [
        { seq: 1, kind: 'act', title: '普通播报', tool: 'say', args: { text: '普通工具不被误杀' } },
        { seq: 2, kind: 'act', title: '受约束移动', tool: 'move', args: { dir: '{{dir}}', steps: '{{steps}}' } },
      ],
    },
    prompt: '', tools: ['say', 'move'],
    guards: { maxMoveSteps: 20, maxTurnSteps: 10, minIrMm: 0, postureStaleMs: 30000, allowedMoveDirs: ['forward', 'backward', 'left', 'right'], denyMove: false },
  }, auth);
  if (moveGuardJob.status !== 200) throw new Error(`move_guard_probe create failed HTTP ${moveGuardJob.status}: ${JSON.stringify(moveGuardJob.data)}`);
  const ordinaryJob = await api(port, 'POST', '/api/jobs', {
    code: 'ordinary_guard_probe', name: '普通工具测试', role: 'inspector', description: '4.25.1 ordinary tool not blocked by move guard',
    manifest: {
      code: 'ordinary_guard_probe', name: '普通工具测试', role: 'inspector', description: '', prompt: '', tools: ['say', 'log'],
      steps: [
        { seq: 1, kind: 'act', title: '普通播报', tool: 'say', args: { text: '普通工具允许执行' } },
        { seq: 2, kind: 'note', title: '普通记录', tool: 'log', args: { event: 'ordinary_guard', payload: {} } },
      ],
    },
    prompt: '', tools: ['say', 'log'],
    guards: { maxMoveSteps: 20, maxTurnSteps: 10, minIrMm: 0, postureStaleMs: 30000 },
  }, auth);
  if (ordinaryJob.status !== 200) throw new Error(`ordinary_guard_probe create failed HTTP ${ordinaryJob.status}: ${JSON.stringify(ordinaryJob.data)}`);
  report.checks.moveGuardJobsPrepared = true;

  // fallDetected=true -> fall_detected abort before move
  const fallTrue = await runScenario(port, auth, deviceId, 'fall_detected_true', 'fall_true', {});
  expect(fallTrue.status === 'failed', `fall_true status=${fallTrue.status}`);
  expect(fallTrue.error.includes('fall_detected'), `fall_true error=${fallTrue.error}`);
  expect(fallTrue.abortEvents.length === 1 && fallTrue.abortEvents[0].code === 'fall_detected' && fallTrue.abortEvents[0].phase === 'pre', 'fall_true abort event');
  expect(fallTrue.abortAudits.length === 1, 'fall_true audit');
  expect(fallTrue.errorEvent && fallTrue.errorEvent.code === 'fall_detected', 'fall_true error event code');
  expect(fallTrue.hub.move === 0 && fallTrue.hub.stop >= 2, `fall_true hub move=${fallTrue.hub.move} stop=${fallTrue.hub.stop}`);
  expect(fallTrue.steps[0].status === 'failed', 'fall_true step failed');
  report.checks.fallDetectedTrue = true;

  // posture 8 (fall enum) with fallDetected=null -> fall_detected
  const fallP8 = await runScenario(port, auth, deviceId, 'fall_posture8', 'fall_posture8', {});
  expect(fallP8.status === 'failed' && fallP8.error.includes('fall_detected'), 'fall_posture8 failed');
  expect(fallP8.abortEvents[0] && fallP8.abortEvents[0].code === 'fall_detected', 'fall_posture8 abort');
  expect(fallP8.abortEvents[0].snapshot.postureCode === 8, 'fall_posture8 snapshot posture 8');
  expect(fallP8.hub.move === 0 && fallP8.hub.stop >= 2, 'fall_posture8 no move + stop');
  report.checks.fallPostureEnum = true;

  // obstacle=true -> obstacle_stop
  const obstacleTrue = await runScenario(port, auth, deviceId, 'obstacle_true', 'obstacle_true', {});
  expect(obstacleTrue.status === 'failed' && obstacleTrue.error.includes('obstacle_stop'), 'obstacle_true failed');
  expect(obstacleTrue.abortEvents[0] && obstacleTrue.abortEvents[0].code === 'obstacle_stop', 'obstacle_true abort');
  expect(obstacleTrue.abortAudits.length === 1, 'obstacle_true audit');
  expect(obstacleTrue.hub.move === 0 && obstacleTrue.hub.stop >= 2, 'obstacle_true no move + stop');
  report.checks.obstacleTrue = true;

  // minIrMm configurable -> obstacle_stop
  const irLow = await runScenario(port, auth, deviceId, 'ir_low_minIrMm', 'ir_low', { minIrMm: 400 });
  expect(irLow.status === 'failed' && irLow.error.includes('obstacle_stop'), 'ir_low failed');
  expect(irLow.abortEvents[0] && irLow.abortEvents[0].code === 'obstacle_stop' && irLow.abortEvents[0].snapshot.irMm === 300, 'ir_low abort snapshot');
  expect(irLow.abortEvents[0].config && irLow.abortEvents[0].config.minIrMm === 400, 'ir_low config');
  expect(irLow.hub.move === 0 && irLow.hub.stop >= 2, 'ir_low no move + stop');
  report.checks.irMinThreshold = true;

  // move budget -> step1 move 2 ok, step2 would exceed 3 -> move_budget_exceeded
  const budget = await runScenario(port, auth, deviceId, 'move_budget', 'normal', { maxMoveSteps: 3 });
  expect(budget.status === 'failed' && budget.error.includes('move_budget_exceeded'), 'move_budget failed');
  expect(budget.abortEvents[0] && budget.abortEvents[0].code === 'move_budget_exceeded', 'move_budget abort');
  expect(budget.abortEvents[0].moveStepsUsed === 2 && budget.abortEvents[0].plannedMoveSteps === 2 && budget.abortEvents[0].maxMoveSteps === 3, 'move_budget details');
  expect(budget.hub.move === 1 && budget.hub.stop >= 2, `move_budget hub move=${budget.hub.move} stop=${budget.hub.stop}`);
  expect(budget.contextSafety && budget.contextSafety.moveStepsUsed === 2, 'move_budget context persisted');
  expect(budget.steps[0].status === 'done' && budget.steps[1].status === 'failed', 'move_budget step status');
  expect(budget.moveBlockedAudits.length === 1 && budget.moveBlockedAudits[0].detail.code === 'move_budget_exceeded' && budget.moveBlockedAudits[0].detail.rule === 'maxMoveSteps', `move_budget audit=${JSON.stringify(budget.moveBlockedAudits)}`);
  report.checks.moveBudget = true;

  // sensor unavailable -> warnings only, no abort, session completes
  const unavailable = await runScenario(port, auth, deviceId, 'sensor_unavailable', 'unavailable', {});
  expect(unavailable.status === 'completed', `unavailable status=${unavailable.status} error=${unavailable.error}`);
  expect(unavailable.abortEvents.length === 0 && unavailable.abortAudits.length === 0, 'unavailable no abort');
  expect(unavailable.warningEvents.length >= 2 && unavailable.warningEvents.every((w) => w.code === 'sensor_unavailable'), 'unavailable warning events');
  expect(unavailable.warningAudits.length === unavailable.warningEvents.length, 'unavailable warning audits');
  expect(unavailable.hub.move === 2 && unavailable.hub.stop === 0, 'unavailable completes moves');
  report.checks.sensorUnavailableWarn = true;

  // old companion compatibility: /api/safety 404 + old sensor fields only -> no false abort/warning
  const oldCompat = await runScenario(port, auth, deviceId, 'old_compat', 'old', {});
  expect(oldCompat.status === 'completed', `old status=${oldCompat.status} error=${oldCompat.error}`);
  expect(oldCompat.abortEvents.length === 0 && oldCompat.warningEvents.length === 0, `old safety events=${JSON.stringify(oldCompat.safetyEvents)}`);
  expect(oldCompat.hub.move === 2 && oldCompat.hub.stop === 0, 'old moves complete');
  expect(oldCompat.companionHits > 0, 'old sensor called');
  report.checks.oldVersionCompatible = true;

  // stale posture 7 without fresh fallDetected -> warning only, no false kill
  const stale = await runScenario(port, auth, deviceId, 'stale_fallen', 'stale_fallen', {});
  expect(stale.status === 'completed', `stale status=${stale.status} error=${stale.error}`);
  expect(stale.abortEvents.length === 0 && stale.warningEvents.length >= 1 && stale.warningEvents.every((w) => w.code === 'posture_stale'), 'stale warning');
  expect(stale.warningAudits.length >= 1, 'stale warning audit');
  expect(stale.hub.move === 2 && stale.hub.stop === 0, 'stale completes moves');
  report.checks.postureStaleNoFalseKill = true;

  // mock session skips environmental safety checks; static move constraints still obey configured limits
  const mock = await runScenario(port, auth, deviceId, 'mock_no_safety', 'normal', { mock: true, maxMoveSteps: 20 });
  expect(mock.status === 'completed', `mock status=${mock.status} error=${mock.error}`);
  expect(mock.companionHits === 0, `mock companion hits=${mock.companionHits}`);
  expect(mock.hub.move === 0 && mock.hub.stop === 0 && mock.hub.allTypes.length === 0, `mock hub calls=${JSON.stringify(mock.hub.allTypes)}`);
  expect(mock.safetyEvents.length === 0, 'mock no safety events');
  expect(mock.contextSafety && mock.contextSafety.moveStepsUsed === 4, `mock static move counters=${JSON.stringify(mock.contextSafety)}`);
  report.checks.mockSkipsSafety = true;

  // 4.25.1 configurable move constraints (mock: static constraints effective; env safety still skipped)
  const dirAllowed = await runScenario(port, auth, deviceId, 'mock_dir_allowed', 'normal', {
    mock: true, allowedMoveDirs: ['forward', 'left'], dir: 'front', steps: 1, maxMoveSteps: 5, maxTurnSteps: 5,
  }, 'move_guard_probe');
  expect(dirAllowed.status === 'completed' && dirAllowed.steps.every((s) => s.status === 'done'), `dir allowed=${dirAllowed.status} ${JSON.stringify(dirAllowed.steps)}`);
  expect(dirAllowed.safetyEvents.length === 0 && dirAllowed.moveBlockedAudits.length === 0, 'dir allowed no safety events/audits');
  expect(dirAllowed.contextSafety && dirAllowed.contextSafety.moveStepsUsed === 1 && dirAllowed.contextSafety.turnStepsUsed === 0, `dir allowed counters=${JSON.stringify(dirAllowed.contextSafety)}`);
  expect(dirAllowed.hub.allTypes.length === 0 && dirAllowed.companionHits === 0, 'dir allowed mock no external calls');
  report.checks.allowedMoveDirection = true;

  const dirDenied = await runScenario(port, auth, deviceId, 'mock_dir_denied', 'normal', {
    mock: true, allowedMoveDirs: ['forward'], dir: 'back', steps: 1,
  }, 'move_guard_probe');
  expect(dirDenied.status === 'failed' && dirDenied.error.includes('move_not_allowed'), `dir denied=${dirDenied.status} ${dirDenied.error}`);
  expect(dirDenied.steps[0].status === 'done' && dirDenied.steps[1].status === 'failed', 'dir denied ordinary say not killed, move failed');
  expect(dirDenied.abortEvents.length === 1 && dirDenied.abortEvents[0].code === 'move_not_allowed' && dirDenied.abortEvents[0].rule === 'allowedMoveDirs' && dirDenied.abortEvents[0].dir === 'backward' && dirDenied.abortEvents[0].tool === 'move', `dir denied event=${JSON.stringify(dirDenied.abortEvents)}`);
  expect(dirDenied.errorEvent && dirDenied.errorEvent.code === 'move_not_allowed', 'dir denied error event');
  expect(dirDenied.moveBlockedAudits.length === 1 && dirDenied.moveBlockedAudits[0].detail.code === 'move_not_allowed' && dirDenied.moveBlockedAudits[0].detail.rule === 'allowedMoveDirs' && dirDenied.moveBlockedAudits[0].detail.dir === 'backward' && dirDenied.moveBlockedAudits[0].detail.mock === true, `dir denied audit=${JSON.stringify(dirDenied.moveBlockedAudits)}`);
  expect(dirDenied.hub.allTypes.length === 0 && dirDenied.companionHits === 0, 'dir denied mock no external calls');
  expect(!dirDenied.contextSafety || (dirDenied.contextSafety.moveStepsUsed === 0 && dirDenied.contextSafety.turnStepsUsed === 0), `dir denied no move counter increment=${JSON.stringify(dirDenied.contextSafety)}`);
  report.checks.deniedMoveDirection = true;

  const denyMove = await runScenario(port, auth, deviceId, 'mock_deny_move', 'normal', {
    mock: true, denyMove: true, dir: 'front', steps: 1,
  }, 'move_guard_probe');
  expect(denyMove.status === 'failed' && denyMove.error.includes('move_not_allowed') && denyMove.abortEvents[0].rule === 'denyMove', `denyMove=${denyMove.status} ${JSON.stringify(denyMove.abortEvents)}`);
  expect(denyMove.steps[0].status === 'done' && denyMove.steps[1].status === 'failed', 'denyMove ordinary tool unaffected');
  expect(denyMove.moveBlockedAudits.length === 1 && denyMove.moveBlockedAudits[0].detail.rule === 'denyMove' && denyMove.moveBlockedAudits[0].detail.denyMove === true, 'denyMove audit');
  expect(denyMove.hub.allTypes.length === 0, 'denyMove mock no hub calls');
  report.checks.denyMoveRule = true;

  const stepCap = await runScenario(port, auth, deviceId, 'mock_step_cap', 'normal', {
    mock: true, maxMoveSteps: 1, dir: 'front', steps: 2,
  }, 'move_guard_probe');
  expect(stepCap.status === 'failed' && stepCap.error.includes('move_budget_exceeded') && stepCap.abortEvents[0].rule === 'maxMoveSteps', `stepCap=${stepCap.status} ${JSON.stringify(stepCap.abortEvents)}`);
  expect(stepCap.abortEvents[0].moveStepsUsed === 0 && stepCap.abortEvents[0].plannedMoveSteps === 2 && stepCap.abortEvents[0].maxMoveSteps === 1 && stepCap.abortEvents[0].dimension === 'maxMoveSteps', `stepCap details=${JSON.stringify(stepCap.abortEvents[0])}`);
  expect(stepCap.steps[0].status === 'done' && stepCap.steps[1].status === 'failed', 'stepCap ordinary tool unaffected');
  expect(stepCap.moveBlockedAudits.length === 1 && stepCap.moveBlockedAudits[0].detail.code === 'move_budget_exceeded' && stepCap.moveBlockedAudits[0].detail.rule === 'maxMoveSteps' && stepCap.moveBlockedAudits[0].detail.mock === true, 'stepCap audit');
  expect(stepCap.hub.allTypes.length === 0, 'stepCap mock no hub calls');
  report.checks.mockMaxMoveSteps = true;

  const turnCap = await runScenario(port, auth, deviceId, 'mock_turn_cap', 'normal', {
    mock: true, maxTurnSteps: 1, allowedMoveDirs: ['left'], dir: 'left', steps: 2,
  }, 'move_guard_probe');
  expect(turnCap.status === 'failed' && turnCap.error.includes('move_budget_exceeded') && turnCap.abortEvents[0].rule === 'maxTurnSteps' && turnCap.abortEvents[0].isTurn === true, `turnCap=${turnCap.status} ${JSON.stringify(turnCap.abortEvents)}`);
  expect(turnCap.abortEvents[0].turnStepsUsed === 0 && turnCap.abortEvents[0].plannedMoveSteps === 2 && turnCap.abortEvents[0].maxTurnSteps === 1 && turnCap.abortEvents[0].dimension === 'maxTurnSteps', `turnCap details=${JSON.stringify(turnCap.abortEvents[0])}`);
  expect(turnCap.moveBlockedAudits.length === 1 && turnCap.moveBlockedAudits[0].detail.rule === 'maxTurnSteps' && turnCap.moveBlockedAudits[0].detail.isTurn === true, 'turnCap audit');
  expect(turnCap.hub.allTypes.length === 0, 'turnCap mock no hub calls');
  report.checks.maxTurnSteps = true;

  const turnAllowed = await runScenario(port, auth, deviceId, 'mock_turn_allowed', 'normal', {
    mock: true, allowedMoveDirs: ['left'], dir: 'left', steps: 2, maxTurnSteps: 5, maxMoveSteps: 5,
  }, 'move_guard_probe');
  expect(turnAllowed.status === 'completed' && turnAllowed.steps.every((s) => s.status === 'done'), `turnAllowed=${turnAllowed.status} ${turnAllowed.error}`);
  expect(turnAllowed.contextSafety && turnAllowed.contextSafety.turnStepsUsed === 2 && turnAllowed.contextSafety.moveStepsUsed === 2, `turnAllowed counters=${JSON.stringify(turnAllowed.contextSafety)}`);
  expect(turnAllowed.safetyEvents.length === 0 && turnAllowed.moveBlockedAudits.length === 0, 'turnAllowed no safety events');
  report.checks.turnStepsCounter = true;

  const ordinary = await runScenario(port, auth, deviceId, 'mock_ordinary_not_blocked', 'normal', {
    mock: true, denyMove: true, allowedMoveDirs: [], maxMoveSteps: 0, maxTurnSteps: 0,
  }, 'ordinary_guard_probe');
  expect(ordinary.status === 'completed' && ordinary.steps.every((s) => s.status === 'done'), `ordinary guard=${ordinary.status} ${ordinary.error}`);
  expect(ordinary.safetyEvents.length === 0 && ordinary.moveBlockedAudits.length === 0 && ordinary.abortEvents.length === 0, 'ordinary tools not blocked');
  expect(ordinary.hub.allTypes.length === 0 && ordinary.companionHits === 0, 'ordinary mock no external calls');
  report.checks.ordinaryToolsNotBlocked = true;

  const nonMockDenied = await runScenario(port, auth, deviceId, 'nonmock_dir_denied', 'normal', {
    allowedMoveDirs: ['forward'], dir: 'back', steps: 1,
  }, 'move_guard_probe');
  expect(nonMockDenied.status === 'failed' && nonMockDenied.error.includes('move_not_allowed') && nonMockDenied.abortEvents[0].rule === 'allowedMoveDirs', `nonMockDenied=${nonMockDenied.status} ${nonMockDenied.error}`);
  expect(nonMockDenied.steps[0].status === 'done' && nonMockDenied.steps[1].status === 'failed', 'nonMockDenied ordinary say done, move blocked');
  expect(nonMockDenied.hub.move === 0 && nonMockDenied.hub.stop >= 2, `nonMockDenied hub move=${nonMockDenied.hub.move} stop=${nonMockDenied.hub.stop}`);
  expect(nonMockDenied.moveBlockedAudits.length === 1 && nonMockDenied.moveBlockedAudits[0].detail.mock === false && nonMockDenied.moveBlockedAudits[0].detail.rule === 'allowedMoveDirs', 'nonMockDenied audit');
  expect(nonMockDenied.companionHits >= 2, `nonMockDenied safety pre-check hits=${nonMockDenied.companionHits}`);
  report.checks.nonMockMoveConstraint = true;

  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.logs = srv && srv.logs ? srv.logs.map((x) => String(x).trim()).filter(Boolean).slice(-30) : [];
} finally {
  const stopped = srv ? await stopServer(srv) : true;
  await Promise.all([closeStub(companionStub && companionStub.server), closeStub(hubStub && hubStub.server)]);
  let tempRemoved = false;
  try {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tempRemoved = !tmpDir || !fs.existsSync(tmpDir);
  } catch { tempRemoved = false; }
  report.cleanup = { serverStopped: stopped, stubsClosed: true, tempDirRemoved: tempRemoved, tempDir: path.basename(tmpDir) };
  if (!stopped || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
