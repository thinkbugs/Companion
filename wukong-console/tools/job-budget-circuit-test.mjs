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
      try { await handler(req, res); } catch (e) { try { jsonResponse(res, 500, { ok: false, error: e.message }); } catch { /* ignore */ } }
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
  const m = /wc_sid=([^;]+)/.exec(raw.headers.get('set-cookie') || '');
  if (!m) throw new Error('admin login missing cookie');
  return { cookie: `wc_sid=${m[1]}`, csrf: data.csrf };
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

let srv = null;
let tmpDir = '';
let hubStub = null;
let companionStub = null;
const sayPlans = {};
const sayAttempts = {};
const hubCalls = [];
const baseState = {
  ok: true, irMm: 1200, ir: 1200, posture: 1, posture_name: '站立', postureAgeMs: 100,
  fallDetected: false, lastFallAt: null, obstacle: false, obstacleThresholdMm: 500,
};

try {
  hubStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    const body = await readReqBody(req);
    if (u.pathname.endsWith('/command') && req.method === 'POST') {
      const type = String(body.type || '');
      const text = body.payload && body.payload.text ? String(body.payload.text) : '';
      hubCalls.push({ type, text });
      if (type === 'say') {
        sayAttempts[text] = (sayAttempts[text] || 0) + 1;
        const plan = Array.isArray(sayPlans[text]) ? sayPlans[text] : [];
        const mode = plan[sayAttempts[text] - 1] || 'ok';
        if (mode === 'business') { jsonResponse(res, 200, { ok: false, code: 'say_failed', error: '模拟业务失败' }); return; }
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
    jsonResponse(res, 404, { ok: false, error: `companion stub no route ${u.pathname}` });
  });

  const port = await freePort();
  const admin = { username: 'admin', password: 'BudgetTest@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-job-budget-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port,
    hubUrl: `http://127.0.0.1:${hubStub.port}`, hubToken: 'isolated-budget-test-token',
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion',
    companionPort: companionStub.port, companionToken: '',
    sessionTtlHours: 1, admin,
    robots: [{ sn: 'ISOLATEDBUDGET01', name: '隔离预算测试设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  srv = await startServer(port, cfgPath, tmpDir);
  const auth = await loginAdmin(port, cfg);
  report.isolated = { dataDir: path.basename(tmpDir), port, hubPort: hubStub.port, companionPort: companionStub.port };
  report.checks.serverHealth = true;
  const testStart = Date.now() - 10000;

  const devResp = await api(port, 'GET', '/api/devices', undefined, auth);
  const device = (devResp.data && devResp.data.devices || [])[0];
  if (!device) throw new Error('seeded device missing');
  const deviceId = device.id;
  report.device = { id: deviceId, sn: device.sn };

  async function createJob(code, name, steps, { guards = {}, config = {} } = {}) {
    const tools = [...new Set(steps.map((s) => s.tool))];
    const resp = await api(port, 'POST', '/api/jobs', {
      code, name, role: 'test', description: 'B12 budget isolated test',
      manifest: { code, name, role: 'test', description: '', prompt: '', tools, steps },
      prompt: '', tools, guards, config,
    }, auth);
    if (resp.status !== 200) throw new Error(`create job ${code} failed HTTP ${resp.status}: ${JSON.stringify(resp.data)}`);
    return code;
  }
  async function runSession(name, jobCode, params = {}) {
    const start = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode, params, goal: `预算-${name}` }, auth);
    if (start.status !== 200 || !start.data.session) throw new Error(`${name}: start failed HTTP ${start.status}: ${JSON.stringify(start.data)}`);
    const id = start.data.session.id;
    const session = await waitStatus(port, auth, id, ['completed', 'failed', 'paused', 'aborted']);
    const events = await getEvents(port, auth, id);
    const audit = await api(port, 'GET', '/api/audit?action=job.budget&limit=300', undefined, auth);
    const audits = ((audit.data && audit.data.logs) || []).filter((l) => l.detail && l.detail.sessionId === id);
    const out = {
      id, jobCode, status: session.status, error: session.error || '', session, events, audits,
      steps: session.steps.map((s) => ({ seq: s.seq, status: s.status, error: s.error || '', retry_count: s.retry_count })),
      toolCalls: session.toolCalls.map((c) => ({ id: c.id, tool: c.tool, status: c.status })),
      errorEvent: (events.find((e) => e.type === 'error') || {}).payload || {},
    };
    report.scenarios[name] = {
      id, jobCode, status: out.status, error: out.error,
      budget: (session.context && session.context.budget) ? {
        config: session.context.budget.config, toolCallsUsed: session.context.budget.toolCallsUsed,
        costUnitsUsed: session.context.budget.costUnitsUsed, consecutiveFailures: session.context.budget.consecutiveFailures,
        totalFailures: session.context.budget.totalFailures, circuitBreakerTrips: session.context.budget.circuitBreakerTrips,
        circuit: session.context.budget.circuit, exceeded: session.context.budget.exceeded, exceededDetail: session.context.budget.exceededDetail,
        costByTool: session.context.budget.costByTool,
      } : null,
      steps: session.steps.map((s) => ({ seq: s.seq, status: s.status, error: s.error || '', retry_count: s.retry_count })),
      toolCalls: session.toolCalls.map((c) => ({ tool: c.tool, status: c.status })),
      budgetEvents: events.filter((e) => e.type === 'budget').map((e) => e.payload),
      statusEvents: events.filter((e) => e.type === 'status').map((e) => e.payload),
      errorEvent: (events.find((e) => e.type === 'error') || {}).payload || null,
      audits: audits.map((a) => ({ action: a.action, detail: a.detail })),
    };
    return out;
  }

  await createJob('budget_calls_probe', '预算工具次数', [
    { seq: 1, kind: 'act', title: '调用1', tool: 'say', args: { text: 'bc1' } },
    { seq: 2, kind: 'act', title: '调用2', tool: 'say', args: { text: 'bc2' } },
    { seq: 3, kind: 'act', title: '调用3', tool: 'say', args: { text: 'bc3' } },
  ], { guards: { maxToolCalls: 2 } });
  await createJob('budget_duration_probe', '预算时长', [
    { seq: 1, kind: 'act', title: '等待', tool: 'wait', args: { ms: 450 } },
    { seq: 2, kind: 'act', title: '后续', tool: 'say', args: { text: 'bd2' } },
  ]);
  await createJob('budget_approval_wait_probe', '预算审批等待', [
    { seq: 1, kind: 'approval', title: '等待审批', tool: 'notify', args: { channel: 'staff', text: '审批等待测试' }, requiresApproval: true },
    { seq: 2, kind: 'act', title: '审批后播报', tool: 'say', args: { text: '审批等待完成' } },
  ], { guards: { maxDurationMs: 500 } });
  await createJob('budget_pause_wait_probe', '预算暂停等待', [
    { seq: 1, kind: 'act', title: '运行等待', tool: 'wait', args: { ms: 900 } },
    { seq: 2, kind: 'act', title: '暂停后播报', tool: 'say', args: { text: '暂停后继续' } },
  ], { guards: { maxDurationMs: 500 } });
  await createJob('budget_cost_probe', '预算成本', [
    { seq: 1, kind: 'act', title: '问1', tool: 'ask', args: { question: '问题1' } },
    { seq: 2, kind: 'act', title: '问2', tool: 'ask', args: { question: '问题2' } },
  ], { config: { budget: { maxCostUnits: 3, toolCosts: { ask: 2 } } } });
  await createJob('circuit_fail_probe', '熔断fail', [
    { seq: 1, kind: 'act', title: '失败动作', tool: 'move', args: { dir: 'nosuch' }, retries: 5 },
  ], { guards: { failureThreshold: 2, failurePolicy: 'fail' } });
  await createJob('circuit_pause_probe', '熔断pause', [
    { seq: 1, kind: 'act', title: '脚本播报', tool: 'say', args: { text: 'pause_script' }, retries: 5 },
  ], { guards: { failureThreshold: 2, failurePolicy: 'pause' } });
  await createJob('circuit_reset_probe', '成功重置', [
    { seq: 1, kind: 'act', title: '脚本重置', tool: 'say', args: { text: 'reset_script' }, retries: 1 },
  ], { guards: { failureThreshold: 2, failurePolicy: 'fail' } });
  report.checks.jobsPrepared = true;

  // 1) maxToolCalls exceeded (mock effective)
  const calls = await runSession('budget_tool_calls', 'budget_calls_probe', { mock: true });
  expect(calls.status === 'failed' && calls.error.includes('budget_exceeded'), `calls status=${calls.status} error=${calls.error}`);
  expect(calls.session.context.budget.toolCallsUsed === 2 && calls.session.context.budget.config.maxToolCalls === 2, 'calls budget usage');
  expect(calls.toolCalls.length === 2 && calls.toolCalls.every((c) => c.status === 'done'), `calls executed=${JSON.stringify(calls.toolCalls)}`);
  expect(calls.steps[0].status === 'done' && calls.steps[1].status === 'done' && calls.steps[2].status === 'failed', 'calls step statuses');
  const be1 = calls.events.find((e) => e.type === 'budget' && e.payload && e.payload.kind === 'exceeded');
  expect(be1 && be1.payload.code === 'budget_exceeded' && be1.payload.dimension === 'maxToolCalls' && be1.payload.used === 2 && be1.payload.limit === 2 && be1.payload.planned === 1 && be1.payload.stage === 'pre_tool', `calls budget event=${JSON.stringify(be1)}`);
  expect(calls.audits.some((a) => a.action === 'job.budget.exceeded' && a.detail.dimension === 'maxToolCalls'), 'calls audit');
  expect(calls.errorEvent && calls.errorEvent.code === 'budget_exceeded', 'calls error event code');
  report.checks.toolCallBudgetExceeded = true;

  // 2) maxDurationMs exceeded (params override, mock effective)
  const duration = await runSession('budget_duration', 'budget_duration_probe', { mock: true, maxDurationMs: 200 });
  expect(duration.status === 'failed' && duration.error.includes('duration_exceeded'), `duration status=${duration.status} error=${duration.error}`);
  const be2 = duration.events.find((e) => e.type === 'budget' && e.payload && e.payload.code === 'duration_exceeded');
  expect(be2 && be2.payload.dimension === 'maxDurationMs' && be2.payload.limit === 200 && be2.payload.used >= 200, `duration event=${JSON.stringify(be2)}`);
  expect(duration.audits.some((a) => a.action === 'job.budget.duration_exceeded' && a.detail.limit === 200 && a.detail.activeDurationMs >= 200 && a.detail.wallDurationMs >= a.detail.activeDurationMs), 'duration audit');
  expect(duration.session.context.budget.exceeded === 'duration_exceeded', 'duration context exceeded');
  expect(duration.session.context.budget.exceededDetail && duration.session.context.budget.exceededDetail.wallDurationMs !== undefined && duration.session.context.budget.exceededDetail.activeDurationMs >= 200, 'duration exceededDetail wall/active');
  expect(be2.payload.wallDurationMs >= be2.payload.activeDurationMs && be2.payload.activeDurationMs >= 200, `duration event wall/active=${JSON.stringify(be2.payload)}`);
  expect(duration.steps.length === 1 && duration.steps[0].status === 'done', `duration steps=${JSON.stringify(duration.steps)}`);
  report.checks.durationBudgetExceeded = true;

  // 2b) Approval wait excluded from active duration budget (maxDurationMs=500, wait >800ms in approval)
  {
    const st = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode: 'budget_approval_wait_probe', params: { mock: true }, goal: '预算-审批等待' }, auth);
    expect(st.status === 200 && st.data.session, `approval start=${st.status}`);
    const idA = st.data.session.id;
    const waited = await waitStatus(port, auth, idA, ['waiting_approval']);
    const apA = (waited.approvals || []).find((a) => a.status === 'pending');
    expect(apA, 'approval pending missing');
    await sleep(800);
    const decA = await api(port, 'POST', `/api/job-approvals/${apA.id}/decide`, { decision: 'approved', note: 'budget approval wait test' }, auth);
    expect(decA.status === 200, `approval decide=${decA.status}`);
    const doneA = await waitStatus(port, auth, idA, ['completed', 'failed'], 12000);
    const wallA = Number(doneA.ended_at) - Number(doneA.started_at);
    const activeA = (doneA.context.timing && Number(doneA.context.timing.activeMs)) || 0;
    expect(doneA.status === 'completed', `approval wall-aware status=${doneA.status} error=${doneA.error}`);
    expect(wallA > 700 && activeA < 500 && doneA.context.timing && doneA.context.timing.activeStartedAt === null, `approval wall=${wallA} active=${activeA} timing=${JSON.stringify(doneA.context.timing)}`);
    report.scenarios.budget_approval_wait = { id: idA, status: doneA.status, wallDurationMs: wallA, activeDurationMs: activeA, timing: doneA.context.timing, maxDurationMs: 500, approvalId: apA.id };
    report.checks.approvalWaitExcludedFromDuration = true;
  }

  // 2c) Manual pause wait excluded from active duration (maxDurationMs=500, wait 900ms + 600ms paused)
  {
    const st = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode: 'budget_pause_wait_probe', params: { mock: true }, goal: '预算-暂停等待' }, auth);
    expect(st.status === 200 && st.data.session, `pause start=${st.status}`);
    const idP = st.data.session.id;
    const deadline = Date.now() + 5000;
    let paused = false;
    while (Date.now() < deadline) {
      const r = await api(port, 'GET', `/api/job-sessions/${idP}`, undefined, auth);
      const sess = r.data && r.data.session;
      if (sess && (sess.steps || []).some((s) => s.seq === 1 && s.status === 'running')) {
        const pr = await api(port, 'POST', `/api/job-sessions/${idP}/pause`, {}, auth);
        expect(pr.status === 200 && pr.data.session.status === 'paused', `pause http=${pr.status}`);
        paused = true; break;
      }
      if (sess && ['completed', 'failed'].includes(sess.status)) break;
      await sleep(40);
    }
    expect(paused, 'session step1 never observed running for pause');
    await sleep(600);
    const rr = await api(port, 'POST', `/api/job-sessions/${idP}/resume`, {}, auth);
    expect(rr.status === 200, `pause resume=${rr.status}`);
    const doneP = await waitStatus(port, auth, idP, ['completed', 'failed'], 12000);
    const wallP = Number(doneP.ended_at) - Number(doneP.started_at);
    const activeP = (doneP.context.timing && Number(doneP.context.timing.activeMs)) || 0;
    expect(doneP.status === 'completed', `pause wall-aware status=${doneP.status} error=${doneP.error}`);
    expect(wallP > 900 && activeP < 500 && doneP.context.timing && doneP.context.timing.activeStartedAt === null, `pause wall=${wallP} active=${activeP} timing=${JSON.stringify(doneP.context.timing)}`);
    report.scenarios.budget_pause_wait = { id: idP, status: doneP.status, wallDurationMs: wallP, activeDurationMs: activeP, timing: doneP.context.timing, maxDurationMs: 500 };
    report.checks.pauseWaitExcludedFromDuration = true;
  }

  // 3) maxCostUnits exceeded (job definition config)
  const cost = await runSession('budget_cost', 'budget_cost_probe', { mock: true });
  expect(cost.status === 'failed' && cost.error.includes('budget_exceeded'), `cost status=${cost.status} error=${cost.error}`);
  expect(cost.session.context.budget.costUnitsUsed === 2 && cost.session.context.budget.config.maxCostUnits === 3, 'cost usage');
  const be3 = cost.events.find((e) => e.type === 'budget' && e.payload && e.payload.kind === 'exceeded');
  expect(be3 && be3.payload.code === 'budget_exceeded' && be3.payload.dimension === 'maxCostUnits' && be3.payload.used === 2 && be3.payload.planned === 2 && be3.payload.limit === 3, `cost event=${JSON.stringify(be3)}`);
  expect(cost.audits.some((a) => a.action === 'job.budget.exceeded' && a.detail.dimension === 'maxCostUnits'), 'cost audit');
  expect(cost.toolCalls.length === 1 && cost.toolCalls[0].tool === 'ask' && cost.steps[1].status === 'failed', 'cost only one ask executed');
  report.checks.costBudgetExceeded = true;

  // 4) Circuit breaker threshold=2 policy=fail (mock failure)
  const cFail = await runSession('circuit_fail', 'circuit_fail_probe', { mock: true });
  expect(cFail.status === 'failed' && cFail.error.includes('circuit_breaker_open'), `cfail status=${cFail.status} error=${cFail.error}`);
  expect(cFail.session.context.budget.consecutiveFailures === 2 && cFail.session.context.budget.circuitBreakerTrips === 1 && cFail.session.context.budget.circuit && cFail.session.context.budget.circuit.open === true && cFail.session.context.budget.circuit.policy === 'fail', `cfail budget=${JSON.stringify(cFail.session.context.budget)}`);
  expect(cFail.session.context.budget.toolCallsUsed === 2, `cfail calls=${cFail.session.context.budget.toolCallsUsed}`);
  const ce1 = cFail.events.find((e) => e.type === 'budget' && e.payload && e.payload.kind === 'circuit_open');
  expect(ce1 && ce1.payload.code === 'circuit_breaker_open' && ce1.payload.policy === 'fail' && ce1.payload.failures === 2 && ce1.payload.threshold === 2, `cfail event=${JSON.stringify(ce1)}`);
  expect(cFail.audits.some((a) => a.action === 'job.budget.circuit_open' && a.detail.policy === 'fail'), 'cfail audit');
  expect(cFail.steps[0].status === 'failed' && cFail.steps[0].error.includes('circuit_breaker_open'), 'cfail step error');
  report.checks.circuitFailPolicy = true;

  // 5) Circuit breaker threshold=2 policy=pause (scripted hub: fail,fail,ok); resume -> success resets
  sayPlans['pause_script'] = ['business', 'business', 'ok'];
  sayAttempts['pause_script'] = 0;
  const cPause = await runSession('circuit_pause', 'circuit_pause_probe', {});
  expect(cPause.status === 'paused' && !cPause.error, `cpause status=${cPause.status} error=${cPause.error}`);
  expect(cPause.session.context.budget.consecutiveFailures === 2 && cFail.session.context.budget.circuitBreakerTrips === 1 && cPause.session.context.budget.circuit.open === true && cPause.session.context.budget.circuit.policy === 'pause', 'cpause budget state');
  expect(cPause.steps[0].status === 'pending' && cPause.steps[0].retry_count === 1, `cpause step=${JSON.stringify(cPause.steps[0])}`);
  const ce2 = cPause.events.find((e) => e.type === 'budget' && e.payload && e.payload.kind === 'circuit_open');
  expect(ce2 && ce2.payload.policy === 'pause' && ce2.payload.threshold === 2, 'cpause event');
  expect(cPause.events.some((e) => e.type === 'status' && e.payload && e.payload.status === 'paused' && e.payload.reason === 'circuit_breaker'), 'cpause status event');
  expect(cPause.audits.some((a) => a.action === 'job.budget.circuit_open' && a.detail.policy === 'pause'), 'cpause audit');
  expect(sayAttempts['pause_script'] === 2, `cpause attempts=${sayAttempts['pause_script']}`);
  const pauseResume = await api(port, 'POST', `/api/job-sessions/${cPause.id}/resume`, {}, auth);
  expect(pauseResume.status === 200, 'cpause resume HTTP');
  const cPauseDone = await waitStatus(port, auth, cPause.id, ['completed'], 12000);
  expect(cPauseDone.status === 'completed' && cPauseDone.context.budget.consecutiveFailures === 0 && cPauseDone.context.budget.circuitBreakerTrips === 1 && cPauseDone.context.budget.circuit.open === false && cPauseDone.context.budget.totalFailures === 2, `cpause done budget=${JSON.stringify(cPauseDone.context.budget)}`);
  expect(sayAttempts['pause_script'] === 3 && cPauseDone.toolCalls.length === 1 && cPauseDone.toolCalls[0].status === 'done', `cpause done attempts=${sayAttempts['pause_script']} calls=${cPauseDone.toolCalls.length}`);
  report.scenarios.circuit_pause.completed = { status: cPauseDone.status, attempts: sayAttempts['pause_script'], budget: cPauseDone.context.budget, toolCalls: cPauseDone.toolCalls.length };
  report.checks.circuitPausePolicyAndResume = true;

  // 6) Success resets consecutive failures below threshold (fail then success, retries=1)
  sayPlans['reset_script'] = ['business', 'ok'];
  sayAttempts['reset_script'] = 0;
  const reset = await runSession('circuit_reset', 'circuit_reset_probe', {});
  expect(reset.status === 'completed', `reset status=${reset.status} error=${reset.error}`);
  expect(reset.session.context.budget.consecutiveFailures === 0 && reset.session.context.budget.totalFailures === 1 && reset.session.context.budget.circuitBreakerTrips === 0, `reset budget=${JSON.stringify(reset.session.context.budget)}`);
  expect(reset.session.context.budget.toolCallsUsed === 2 && reset.session.context.budget.costUnitsUsed === 2, 'reset calls/cost');
  expect(sayAttempts['reset_script'] === 2 && reset.toolCalls.length === 1 && reset.toolCalls[0].status === 'done', 'reset single call row done');
  expect(reset.audits.length === 0, 'reset no circuit/budget audit');
  report.checks.successResetsFailureCount = true;

  // 7) Global default settings endpoint + mock budget applies
  const budgetPut = await api(port, 'PUT', '/api/job-budget', { maxToolCalls: 1, maxCostUnits: 100, maxDurationMs: 600000, failureThreshold: 3, failurePolicy: 'fail', visionCostUnits: 2, toolCosts: { say: 3, ask: 2, move: 2 } }, auth);
  expect(budgetPut.status === 200 && budgetPut.data.settings.maxToolCalls === 1 && budgetPut.data.settings.toolCosts.say === 3, `budget put=${budgetPut.status} ${JSON.stringify(budgetPut.data)}`);
  const budgetGet = await api(port, 'GET', '/api/job-budget', undefined, auth);
  expect(budgetGet.status === 200 && budgetGet.data.settings.maxToolCalls === 1 && budgetGet.data.settings.maxCostUnits === 100, 'budget get');
  await createJob('budget_global_probe', '全局预算', [
    { seq: 1, kind: 'act', title: '全局1', tool: 'say', args: { text: 'bg1' } },
    { seq: 2, kind: 'act', title: '全局2', tool: 'say', args: { text: 'bg2' } },
  ]);
  const global = await runSession('budget_global', 'budget_global_probe', { mock: true });
  expect(global.status === 'failed' && global.error.includes('budget_exceeded'), `global status=${global.status} error=${global.error}`);
  expect(global.session.context.budget.config.maxToolCalls === 1 && global.session.context.budget.toolCallsUsed === 1, 'global config applied');
  const budgetReset = await api(port, 'PUT', '/api/job-budget', {}, auth);
  expect(budgetReset.status === 200 && budgetReset.data.settings.maxToolCalls === 50 && budgetReset.data.settings.failureThreshold === 3, 'budget reset defaults');
  const budgetAudits = await api(port, 'GET', '/api/audit?action=job.budget.settings&limit=50', undefined, auth);
  expect(((budgetAudits.data && budgetAudits.data.logs) || []).length >= 2, 'budget settings audit');
  report.scenarios.budget_global = report.scenarios.budget_global || {};
  report.checks.globalBudgetSettingsAndMock = true;

  // 8) Metrics: budget fields, per-session/per-tool, empty range
  const metrics = await api(port, 'GET', `/api/job-metrics?from=${testStart}&to=${Date.now() + 5000}`, undefined, auth);
  expect(metrics.status === 200 && metrics.data && metrics.data.budget, 'metrics budget missing');
  const m = metrics.data.budget;
  const byId = new Map(m.bySession.map((x) => [x.sessionId, x]));
  for (const sid of [calls.id, duration.id, cost.id, cFail.id, cPause.id, reset.id, global.id, report.scenarios.budget_approval_wait.id, report.scenarios.budget_pause_wait.id]) {
    expect(byId.has(sid), `metrics missing session ${sid}`);
  }
  const mCalls = byId.get(calls.id);
  expect(mCalls.toolCalls === 2 && mCalls.maxToolCalls === 2 && mCalls.toolCallUtilization === 1 && mCalls.budgetExceeded === true && mCalls.costUnits === 2 && mCalls.maxCostUnits === 100 && mCalls.costUtilization === 0.02, `metrics calls=${JSON.stringify(mCalls)}`);
  const mCost = byId.get(cost.id);
  expect(mCost.toolCalls === 1 && mCost.costUnits === 2 && mCost.maxCostUnits === 3 && Math.abs(mCost.costUtilization - 0.6667) < 0.0002 && mCost.budgetExceeded === true, `metrics cost=${JSON.stringify(mCost)}`);
  const mDur = byId.get(duration.id);
  expect(mDur.durationExceeded === true && mDur.maxDurationMs === 200 && mDur.durationUtilization !== null && mDur.durationUtilization >= 1 && mDur.activeDurationMs >= 200 && mDur.wallDurationMs >= mDur.activeDurationMs, `metrics duration=${JSON.stringify(mDur)}`);
  const mAppr = byId.get(report.scenarios.budget_approval_wait.id);
  const mPauseM = byId.get(report.scenarios.budget_pause_wait.id);
  expect(mAppr.wallDurationMs > 700 && mAppr.activeDurationMs < 500 && mAppr.maxDurationMs === 500 && mAppr.durationUtilization !== null && mAppr.durationUtilization < 1 && mAppr.wallDurationUtilization > 1 && mAppr.durationExceeded === false, `metrics approval=${JSON.stringify(mAppr)}`);
  expect(mPauseM.wallDurationMs > 900 && mPauseM.activeDurationMs < 500 && mPauseM.maxDurationMs === 500 && mPauseM.durationUtilization !== null && mPauseM.durationUtilization < 1 && mPauseM.wallDurationUtilization > 1 && mPauseM.durationExceeded === false, `metrics pause=${JSON.stringify(mPauseM)}`);
  const mFail = byId.get(cFail.id);
  expect(mFail.circuitBreakerTrips === 1 && mFail.circuitOpen === true && mFail.consecutiveFailures === 2, `metrics circuit=${JSON.stringify(mFail)}`);
  expect(m.totals.sessions >= 7 && m.totals.sessionsWithBudget >= 7 && m.totals.toolCalls >= 12 && m.totals.costUnits !== null && m.totals.costUnits >= 12, `metrics totals=${JSON.stringify(m.totals)}`);
  expect(m.totals.budgetExceeded >= 3 && m.totals.durationExceeded >= 1 && m.totals.circuitBreakerTrips >= 2, `metrics exceeded counts=${JSON.stringify(m.totals)}`);
  expect(m.totals.avgToolCallUtilization !== null && m.totals.avgCostUtilization !== null && m.totals.avgDurationUtilization !== null, 'metrics avg utilizations');
  expect(m.totals.avgWallDurationMs !== null && m.totals.avgActiveDurationMs !== null && m.totals.avgActiveDurationMs < m.totals.avgWallDurationMs, `metrics avg wall/active=${JSON.stringify({ wall: m.totals.avgWallDurationMs, active: m.totals.avgActiveDurationMs })}`);
  const toolNames = m.byTool.map((t) => t.tool);
  expect(toolNames.includes('say') && toolNames.includes('ask') && toolNames.includes('wait') && toolNames.includes('move'), `metrics byTool=${JSON.stringify(toolNames)}`);
  const sayTool = m.byTool.find((t) => t.tool === 'say');
  expect(sayTool.calls >= 4 && sayTool.estimatedCostUnits !== null && sayTool.avgCostUnitsPerCall !== null, `metrics say tool=${JSON.stringify(sayTool)}`);
  const empty = await api(port, 'GET', '/api/job-metrics?from=1000&to=2000', undefined, auth);
  expect(empty.status === 200 && empty.data.budget.totals.sessions === 0 && empty.data.budget.totals.toolCalls === 0 && empty.data.budget.totals.costUnits === null && empty.data.budget.totals.avgCostUtilization === null && empty.data.budget.bySession.length === 0 && empty.data.budget.byTool.length === 0, `metrics empty=${JSON.stringify(empty.data.budget)}`);
  report.scenarios.metrics = { totals: m.totals, byTool: m.byTool, sampleSessions: [mCalls, mCost, mDur, mFail, mAppr, mPauseM], emptyRange: empty.data.budget };
  report.checks.metricsBudgetFields = true;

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
