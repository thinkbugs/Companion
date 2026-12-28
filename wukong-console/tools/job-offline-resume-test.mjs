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
const require = createRequire(import.meta.url);
const offline = require(path.join(root, 'server', 'job-offline.js'));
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
      try { await handler(req, res); } catch (e) { try { jsonResponse(res, 500, { ok: false, error: e.message }); } catch { /* socket closed */ } }
    });
    s.on('clientError', () => {});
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

async function waitStatus(port, auth, id, expected, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const r = await api(port, 'GET', `/api/job-sessions/${id}`, undefined, auth);
    if (r.status === 200 && r.data && r.data.session) {
      last = r.data.session;
      if (expected.includes(last.status)) return last;
    }
    await sleep(120);
  }
  throw new Error(`session ${id} did not reach ${expected.join('/')} (last=${last && last.status}, error=${last && last.error})`);
}

async function getEvents(port, auth, id) {
  const r = await api(port, 'GET', `/api/job-sessions/${id}/events`, undefined, auth);
  return (r.data && r.data.events) || [];
}

async function getOfflineAudits(port, auth, id) {
  const r = await api(port, 'GET', '/api/audit?action=job.session.offline&limit=300', undefined, auth);
  return ((r.data && r.data.logs) || []).filter((l) => l.detail && l.detail.sessionId === id);
}
function callText(c) {
  try { const a = JSON.parse(c.args_json || '{}'); return a.text || ''; } catch { return ''; }
}

async function createJob(port, auth, code, name, steps) {
  const resp = await api(port, 'POST', '/api/jobs', {
    code, name, role: 'test', description: 'A10 offline isolated test',
    manifest: { code, name, role: 'test', description: '', prompt: '', tools: [...new Set(steps.map((s) => s.tool))], steps },
    prompt: '', tools: [...new Set(steps.map((s) => s.tool))], guards: {},
  }, auth);
  if (resp.status !== 200) throw new Error(`create job ${code} failed HTTP ${resp.status}: ${JSON.stringify(resp.data)}`);
  return code;
}

let srv = null;
let tmpDir = '';
let hubStub = null;
let companionStub = null;
let faceOffline = false;
const hubAttempts = {};
const sayPlans = {};
const hubCalls = [];

const baseState = {
  ok: true, irMm: 1200, ir: 1200, posture: 1, posture_name: '站立', postureAgeMs: 100,
  fallDetected: false, lastFallAt: null, obstacle: false, obstacleThresholdMm: 500,
};

const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

try {
  // 0) Pure offline classifier
  const trueCases = [
    { ok: false, code: 'hub_unreachable', error: 'Hub 不可达：fetch failed' },
    { ok: false, code: 'hub_timeout', error: 'Hub 请求超时（20000ms）' },
    { ok: false, code: 'companion_offline', error: '伴侣 HTTP 不可达：socket hang up' },
    { ok: false, code: 'companion_timeout', error: '伴侣 HTTP 超时' },
    { ok: false, code: 'device_unreachable', error: '设备不可达' },
    { ok: false, code: 'device_state_unreachable', error: '无法读取机器人状态' },
    { ok: false, code: 'companion_http', error: 'HTTP 503' },
    { ok: false, code: 'say_failed', error: 'Hub 不可达：connect ECONNREFUSED' },
  ];
  const falseCases = [
    { ok: false, code: 'say_failed', error: '临时业务失败' },
    { ok: false, code: 'charging', error: '机器人正在充电' },
    { ok: false, code: 'low_battery', error: '电量过低' },
    { ok: false, code: 'obstacle_too_close', error: '前方障碍过近' },
    { ok: false, code: 'approval_rejected', error: '审批被拒绝' },
    { ok: false, code: 'tool_not_supported', error: '暂不支持' },
    { ok: false, code: 'companion_http', error: 'HTTP 404' },
    { ok: true, code: 0, data: {} },
  ];
  expect(trueCases.every((x) => offline.isOfflineFailure(x)), 'classifier should match offline cases');
  expect(falseCases.every((x) => !offline.isOfflineFailure(x)), 'classifier should not match business cases');
  report.classifier = { trueCount: trueCases.length, falseCount: falseCases.length, codes: offline.OFFLINE_CODES };
  report.checks.classifier = true;

  hubStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    const body = await readReqBody(req);
    if (u.pathname.endsWith('/command') && req.method === 'POST') {
      const type = String(body.type || '');
      const text = body.payload && body.payload.text ? String(body.payload.text) : '';
      hubCalls.push({ type, text });
      if (type === 'say') {
        hubAttempts[text] = (hubAttempts[text] || 0) + 1;
        const plan = Array.isArray(sayPlans[text]) ? sayPlans[text] : [];
        const mode = plan[hubAttempts[text] - 1] || 'ok';
        if (mode === 'offline_network') { req.socket.destroy(); return; }
        if (mode === 'business') { jsonResponse(res, 200, { ok: false, code: 'say_failed', error: '临时业务失败' }); return; }
        if (mode === 'offline_503') { jsonResponse(res, 503, { ok: false, code: 'hub_unreachable', error: 'Hub 不可达：模拟503' }); return; }
        jsonResponse(res, 200, { ok: true, code: 0 });
        return;
      }
      jsonResponse(res, 200, { ok: true, code: 0 });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: `hub stub no route ${u.pathname}` });
  });
  companionStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/api/sensor' || u.pathname === '/api/safety') { jsonResponse(res, 200, baseState); return; }
    if (u.pathname === '/api/face/who') {
      if (faceOffline) { req.socket.destroy(); return; }
      jsonResponse(res, 200, { ok: true, count: 0, faces: [] });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: `companion stub no route ${u.pathname}` });
  });

  const port = await freePort();
  const admin = { username: 'admin', password: 'OfflineTest@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-job-offline-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port,
    hubUrl: `http://127.0.0.1:${hubStub.port}`, hubToken: 'isolated-offline-test-token',
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion',
    companionPort: companionStub.port, companionToken: '',
    sessionTtlHours: 1, admin,
    robots: [{ sn: 'ISOLATEDOFFLINE1', name: '隔离离线测试设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  srv = await startServer(port, cfgPath, tmpDir);
  let auth = await loginAdmin(port, cfg);
  report.isolated = { dataDir: path.basename(tmpDir), port, hubPort: hubStub.port, companionPort: companionStub.port };
  report.checks.serverHealth = true;

  const devResp = await api(port, 'GET', '/api/devices', undefined, auth);
  const device = (devResp.data && devResp.data.devices || [])[0];
  if (!device) throw new Error('seeded device missing');
  const deviceId = device.id;
  report.device = { id: deviceId, sn: device.sn };

  await createJob(port, auth, 'offline_probe', '离线挂起测试', [
    { seq: 1, kind: 'act', title: '第一步', tool: 'say', args: { text: '第一步' } },
    { seq: 2, kind: 'act', title: '第二步', tool: 'say', args: { text: '第二步' } },
  ]);
  await createJob(port, auth, 'offline_retry_probe', '离线重试保留测试', [
    { seq: 1, kind: 'act', title: '重试步骤', tool: 'say', args: { text: '重试步骤' }, retries: 1 },
  ]);
  await createJob(port, auth, 'offline_companion_probe', 'Companion 离线测试', [
    { seq: 1, kind: 'observe', title: '识别访客', tool: 'who_is_there', args: {} },
  ]);
  report.checks.jobsPrepared = true;

  // 1) Hub offline -> pause -> resume still offline -> pause again -> recover -> resume -> completed
  sayPlans['第一步'] = ['ok'];
  sayPlans['第二步'] = ['offline_network', 'offline_network', 'ok'];
  hubAttempts['第一步'] = 0; hubAttempts['第二步'] = 0;
  const start1 = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode: 'offline_probe', params: {}, goal: '离线恢复' }, auth);
  expect(start1.status === 200 && start1.data.session, `start1 failed ${start1.status}`);
  const id1 = start1.data.session.id;
  const p1 = await waitStatus(port, auth, id1, ['paused']);
  const ctx1 = p1.context || {};
  const step2a = p1.steps.find((s) => s.seq === 2);
  const call2a = p1.toolCalls.find((c) => callText(c) === '第二步');
  expect(p1.status === 'paused' && ctx1.offline === true && ctx1.reason === 'hub_unreachable', `pause ctx=${JSON.stringify(ctx1)}`);
  expect(ctx1.offlineStepSeq === 2 && ctx1.offlineTool === 'say' && ctx1.offlineRetryCount === 0, 'pause context step/tool/retry');
  expect(step2a && step2a.status === 'pending' && step2a.retry_count === 0 && !step2a.error, `step2 state=${JSON.stringify(step2a)}`);
  expect(p1.steps.find((s) => s.seq === 1).status === 'done', 'step1 done');
  expect(p1.toolCalls.length === 2, `toolCalls=${p1.toolCalls.length}`);
  expect(call2a && call2a.status === 'pending', `call2 status=${call2a && call2a.status}`);
  let ev1 = await getEvents(port, auth, id1);
  const offlineEv1 = ev1.filter((e) => e.type === 'offline');
  const statusPauses1 = ev1.filter((e) => e.type === 'status' && e.payload && e.payload.status === 'paused' && e.payload.reason === 'offline');
  expect(offlineEv1.length === 1 && offlineEv1[0].payload.code === 'hub_unreachable' && offlineEv1[0].payload.seq === 2, `offline event=${JSON.stringify(offlineEv1)}`);
  expect(statusPauses1.length === 1, 'status paused offline event');
  const audits1a = await getOfflineAudits(port, auth, id1);
  expect(audits1a.length === 1 && audits1a[0].detail.code === 'hub_unreachable' && audits1a[0].detail.sessionId === id1, 'offline audit');
  expect(hubAttempts['第一步'] === 1 && hubAttempts['第二步'] === 1, 'attempts after first pause');

  // resume while still offline -> pauses again, same call row/idempotency key, step1 not replayed
  const resStill = await api(port, 'POST', `/api/job-sessions/${id1}/resume`, {}, auth);
  expect(resStill.status === 200, `resume still offline HTTP ${resStill.status}`);
  const p2 = await waitStatus(port, auth, id1, ['paused']);
  const call2b = p2.toolCalls.find((c) => callText(c) === '第二步');
  const step2b = p2.steps.find((s) => s.seq === 2);
  expect(p2.context && p2.context.offline === true && p2.context.reason === 'hub_unreachable', 'pause2 ctx');
  expect(step2b.status === 'pending' && step2b.retry_count === 0, 'pause2 step pending');
  expect(p2.toolCalls.length === 2 && call2b && call2b.id === call2a.id && call2b.status === 'pending', 'pause2 same tool call row');
  expect(hubAttempts['第一步'] === 1 && hubAttempts['第二步'] === 2, `attempts after second pause: ${JSON.stringify(hubAttempts)}`);
  ev1 = await getEvents(port, auth, id1);
  expect(ev1.filter((e) => e.type === 'offline').length === 2, 'two offline events');
  expect((await getOfflineAudits(port, auth, id1)).length === 2, 'two offline audits');
  report.scenarios.hub_offline_twice = {
    id: id1, firstPause: { status: p1.status, context: ctx1, step2: step2a, call2Id: call2a && call2a.id },
    secondPause: { status: p2.status, call2Id: call2b && call2b.id, step2: step2b, attempts: { ...hubAttempts } },
    events: { offline: 2, statusPaused: ev1.filter((e) => e.type === 'status' && e.payload && e.payload.reason === 'offline').length },
  };

  // recover then resume -> completed, step1 executed once only, step2 completed with same call row
  const resOk = await api(port, 'POST', `/api/job-sessions/${id1}/resume`, {}, auth);
  expect(resOk.status === 200, `resume ok HTTP ${resOk.status}`);
  const done1 = await waitStatus(port, auth, id1, ['completed'], 12000);
  const call2c = done1.toolCalls.find((c) => callText(c) === '第二步');
  expect(call2c && call2c.id === call2a.id && call2c.status === 'done', 'completed same call row done');
  expect(done1.toolCalls.length === 2 && done1.toolCalls.every((c) => c.status === 'done'), 'two tool calls done');
  expect(done1.steps.every((s) => s.status === 'done'), 'all steps done');
  expect(hubAttempts['第一步'] === 1 && hubAttempts['第二步'] === 3, `idempotent attempts: ${JSON.stringify(hubAttempts)}`);
  expect(done1.context && done1.context.offline === false && done1.context.resumedFromOffline === true && done1.context.lastOfflineReason === 'hub_unreachable', `completed ctx=${JSON.stringify(done1.context)}`);
  expect(done1.resume_count === 2, `resume_count=${done1.resume_count}`);
  ev1 = await getEvents(port, auth, id1);
  const completedStatusEvents = ev1.filter((e) => e.type === 'status' && e.payload && e.payload.status === 'completed');
  expect(completedStatusEvents.length === 1, 'completed status event');
  report.scenarios.hub_offline_twice.completed = {
    status: done1.status, resumeCount: done1.resume_count, attempts: { ...hubAttempts },
    toolCalls: done1.toolCalls.map((c) => ({ id: c.id, tool: c.tool, status: c.status })),
    context: done1.context,
  };
  report.checks.offlineTwiceThenCompleted = true;

  // 2) Service restart keeps offline-paused session resumable
  sayPlans['重启步骤'] = ['offline_network', 'ok'];
  hubAttempts['重启步骤'] = 0;
  await createJob(port, auth, 'offline_restart_probe', '离线重启测试', [
    { seq: 1, kind: 'act', title: '重启步骤', tool: 'say', args: { text: '重启步骤' } },
  ]);
  const startR = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode: 'offline_restart_probe', params: {}, goal: '离线重启恢复' }, auth);
  expect(startR.status === 200 && startR.data.session, 'start restart probe');
  const idR = startR.data.session.id;
  const pausedR = await waitStatus(port, auth, idR, ['paused']);
  expect(pausedR.context && pausedR.context.offline === true && pausedR.context.reason === 'hub_unreachable', 'restart probe paused offline');

  const stop1 = await stopServer(srv);
  srv = await startServer(port, cfgPath, tmpDir);
  auth = await loginAdmin(port, cfg);
  expect(stop1 === true, 'first isolated server stopped');
  const afterRestart = await api(port, 'GET', `/api/job-sessions/${idR}`, undefined, auth);
  const arSess = afterRestart.data && afterRestart.data.session;
  expect(arSess && arSess.status === 'paused' && arSess.context && arSess.context.offline === true && arSess.context.reason === 'hub_unreachable', 'offline state survived restart');
  expect(arSess.steps[0].status === 'pending' && arSess.toolCalls.length === 1 && arSess.toolCalls[0].status === 'pending', 'restart pending step/call');
  const rr = await api(port, 'POST', `/api/job-sessions/${idR}/resume`, {}, auth);
  expect(rr.status === 200, 'resume after restart HTTP');
  const doneR = await waitStatus(port, auth, idR, ['completed'], 12000);
  expect(doneR.status === 'completed' && doneR.steps.every((s) => s.status === 'done'), 'restart probe completed');
  expect(hubAttempts['重启步骤'] === 2, `restart attempts=${hubAttempts['重启步骤']}`);
  report.scenarios.restart = {
    id: idR, afterRestart: { status: arSess.status, context: arSess.context, step: arSess.steps[0], callStatus: arSess.toolCalls[0].status },
    resumed: { status: doneR.status, attempts: hubAttempts['重启步骤'] },
  };
  report.checks.restartPreservesOfflineResumable = true;

  // 3) Cancel offline-paused session -> aborted, resume rejected, no extra side effects
  sayPlans['取消步骤'] = ['offline_network', 'ok'];
  hubAttempts['取消步骤'] = 0;
  await createJob(port, auth, 'offline_cancel_probe', '离线取消测试', [
    { seq: 1, kind: 'act', title: '取消步骤', tool: 'say', args: { text: '取消步骤' } },
  ]);
  const startC = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode: 'offline_cancel_probe', params: {}, goal: '离线取消' }, auth);
  expect(startC.status === 200 && startC.data.session, 'start cancel probe');
  const idC = startC.data.session.id;
  await waitStatus(port, auth, idC, ['paused']);
  const cancel = await api(port, 'POST', `/api/job-sessions/${idC}/cancel`, {}, auth);
  expect(cancel.status === 200 && cancel.data.session && cancel.data.session.status === 'aborted', 'cancel offline session');
  const resumeCancelled = await api(port, 'POST', `/api/job-sessions/${idC}/resume`, {}, auth);
  expect(resumeCancelled.status === 409, `resume cancelled expected 409 got ${resumeCancelled.status}`);
  await sleep(250);
  const finalC = (await api(port, 'GET', `/api/job-sessions/${idC}`, undefined, auth)).data.session;
  expect(finalC.status === 'aborted' && hubAttempts['取消步骤'] === 1, `cancel final status=${finalC.status} attempts=${hubAttempts['取消步骤']}`);
  report.scenarios.cancel = { id: idC, status: finalC.status, resumeStatus: resumeCancelled.status, attempts: hubAttempts['取消步骤'] };
  report.checks.cancelOfflineSession = true;

  // 4) Business failure retries and preserves retry_count; offline then suspends; resume completes
  sayPlans['重试步骤'] = ['business', 'offline_network', 'ok'];
  hubAttempts['重试步骤'] = 0;
  const startT = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode: 'offline_retry_probe', params: {}, goal: '离线重试保留' }, auth);
  expect(startT.status === 200 && startT.data.session, 'start retry probe');
  const idT = startT.data.session.id;
  const pausedT = await waitStatus(port, auth, idT, ['paused']);
  const stepT = pausedT.steps[0];
  expect(pausedT.context && pausedT.context.offline === true && pausedT.context.reason === 'hub_unreachable', 'retry probe offline ctx');
  expect(stepT.status === 'pending' && stepT.retry_count === 1, `retry_count preserved: ${JSON.stringify(stepT)}`);
  expect(pausedT.context.offlineRetryCount === 1, 'offlineRetryCount=1');
  expect(pausedT.toolCalls.length === 1 && pausedT.toolCalls[0].status === 'pending', `retry single call row: ${JSON.stringify(pausedT.toolCalls.map((c) => c.status))}`);
  expect(hubAttempts['重试步骤'] === 2, `retry attempts=${hubAttempts['重试步骤']}`);
  const evT = await getEvents(port, auth, idT);
  expect(evT.some((e) => e.type === 'error' && e.payload && e.payload.code === 'say_failed'), 'business failure error event');
  expect(evT.some((e) => e.type === 'offline' && e.payload && e.payload.code === 'hub_unreachable'), 'offline event after retry');
  const resT = await api(port, 'POST', `/api/job-sessions/${idT}/resume`, {}, auth);
  expect(resT.status === 200, 'resume retry probe');
  const doneT = await waitStatus(port, auth, idT, ['completed'], 12000);
  expect(doneT.status === 'completed' && doneT.steps[0].status === 'done' && doneT.steps[0].retry_count === 1, 'retry probe completed retry_count 1');
  expect(doneT.toolCalls.length === 1 && doneT.toolCalls[0].status === 'done' && hubAttempts['重试步骤'] === 3, 'retry probe idempotent call row');
  report.scenarios.retry_preserved = {
    id: idT, pausedStep: stepT, pausedCtx: pausedT.context, attemptsBefore: 2,
    completed: { status: doneT.status, step: doneT.steps[0], toolCalls: doneT.toolCalls.length, attempts: hubAttempts['重试步骤'] },
  };
  report.checks.retryPreservedAndBusinessNotOffline = true;

  // 5) Companion offline -> suspend; recover -> resume completed
  faceOffline = true;
  const startP = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode: 'offline_companion_probe', params: {}, goal: 'Companion 离线恢复' }, auth);
  expect(startP.status === 200 && startP.data.session, 'start companion probe');
  const idP = startP.data.session.id;
  const pausedP = await waitStatus(port, auth, idP, ['paused']);
  expect(pausedP.context && pausedP.context.offline === true && pausedP.context.reason === 'companion_offline', `companion pause reason=${pausedP.context && pausedP.context.reason}`);
  expect(pausedP.steps[0].status === 'pending', 'companion step pending');
  faceOffline = false;
  const resP = await api(port, 'POST', `/api/job-sessions/${idP}/resume`, {}, auth);
  expect(resP.status === 200, 'resume companion probe');
  const doneP = await waitStatus(port, auth, idP, ['completed'], 12000);
  expect(doneP.status === 'completed' && doneP.steps.every((s) => s.status === 'done'), 'companion probe completed');
  report.scenarios.companion_offline = {
    id: idP, paused: { context: pausedP.context, step: pausedP.steps[0] },
    completed: { status: doneP.status, steps: doneP.steps.map((s) => s.status) },
  };
  report.checks.companionOfflineResume = true;

  report.hubCallsCount = hubCalls.length;
  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.logs = srv && srv.logs ? srv.logs.map((x) => String(x).trim()).filter(Boolean).slice(-30) : [];
} finally {
  const stopped = srv ? await stopServer(srv) : true;
  await Promise.all([closeStub(hubStub && hubStub.server), closeStub(companionStub && companionStub.server)]);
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
