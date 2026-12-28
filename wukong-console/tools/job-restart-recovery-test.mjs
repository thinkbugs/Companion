#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
const report = { ok: false, status: 'FAIL', checks: {}, cleanup: {}, restarts: 0 };

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

async function api(port, method, pathname, body, auth) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && auth.cookie) headers.Cookie = auth.cookie;
  if (auth && auth.csrf && method !== 'GET') headers['x-csrf-token'] = auth.csrf;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data, headers: res.headers };
}

async function login(port, cfg) {
  const r = await api(port, 'POST', '/api/auth/login', { username: cfg.admin.username, password: cfg.admin.password });
  if (r.status !== 200 || !r.data) throw new Error(`admin login failed HTTP ${r.status}`);
  const m = /wc_sid=([^;]+)/.exec(r.headers.get('set-cookie') || '');
  if (!m) throw new Error('admin login missing cookie');
  return { cookie: `wc_sid=${m[1]}`, csrf: r.data.csrf };
}

async function waitHealth(port, child, logs) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`isolated server exited early code=${child.exitCode}: ${logs.join('').slice(-800)}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (r.status === 200) return true;
    } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error(`isolated server health timeout: ${logs.join('').slice(-800)}`);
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
  child.stdout.on('data', (c) => { logs.push(String(c)); if (logs.length > 200) logs.shift(); });
  child.stderr.on('data', (c) => { logs.push(String(c)); if (logs.length > 200) logs.shift(); });
  await waitHealth(port, child, logs);
  return { child, logs };
}

async function stopServer(srv) {
  if (!srv || !srv.child || srv.child.exitCode !== null) return { stopped: true, code: srv && srv.child ? srv.child.exitCode : null };
  const exited = new Promise((resolve) => srv.child.once('exit', (code) => resolve(code)));
  srv.child.kill('SIGTERM');
  const code = await Promise.race([exited, sleep(4000).then(() => 'timeout')]);
  if (code === 'timeout' && srv.child.exitCode === null) {
    srv.child.kill('SIGKILL');
    await Promise.race([exited, sleep(2000)]);
  }
  // wait port down briefly
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${srv.port}/api/health`, { signal: AbortSignal.timeout(400) });
      if (!r) break;
    } catch { break; }
    await sleep(100);
  }
  return { stopped: srv.child.exitCode !== null || srv.child.killed, code: srv.child.exitCode };
}

async function waitSession(port, auth, id, status, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const r = await api(port, 'GET', `/api/job-sessions/${id}`, undefined, auth);
    if (r.status === 200 && r.data && r.data.session) {
      last = r.data.session;
      if (last.status === status) return last;
    }
    await sleep(150);
  }
  throw new Error(`session ${id} did not reach ${status} (last=${last && last.status}, error=${last && last.error})`);
}

let srv = null;
let tmpDir = '';
const exitCodes = [];
try {
  const port = await freePort();
  const admin = { username: 'admin', password: 'RestartTest@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-job-restart-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1',
    port,
    hubUrl: 'http://127.0.0.1:1',
    hubToken: 'isolated-restart-test-token',
    aicontrolUrl: `http://127.0.0.1:${port}`,
    controlMode: 'companion',
    companionPort: 1,
    companionToken: '',
    sessionTtlHours: 1,
    admin,
    robots: [{ sn: 'ISOLATEDRESTART01', name: '隔离重启测试设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  report.isolated = { dataDir: path.basename(tmpDir), port, config: 'temp' };

  srv = await startServer(port, cfgPath, tmpDir);
  srv.port = port;
  let auth = await login(port, cfg);
  report.checks.firstStartHealth = true;

  const devices = await api(port, 'GET', '/api/devices', undefined, auth);
  const devList = (devices.data && devices.data.devices) || [];
  if (devices.status !== 200 || !devList.length) throw new Error(`no seeded device: HTTP ${devices.status}`);
  const deviceId = devList[0].id;
  report.device = { id: deviceId, sn: devList[0].sn };

  // Session W: remain in waiting_approval across restart
  const startW = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode: 'meeting', params: { mock: true }, goal: '重启恢复-waiting' }, auth);
  if (startW.status !== 200 || !startW.data.session) throw new Error(`start W failed HTTP ${startW.status}: ${JSON.stringify(startW.data)}`);
  const idW = startW.data.session.id;
  const wBefore = await waitSession(port, auth, idW, 'waiting_approval');
  const apW = (wBefore.approvals || []).find((a) => a.status === 'pending');
  if (!apW) throw new Error('session W missing pending approval');
  report.waitingSession = { id: idW, beforeRestart: wBefore.status, approvalId: apW.id, stepsDone: wBefore.steps.filter((s) => s.status === 'done').length };

  // Session P: paused (at approval boundary) across restart
  const startP = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode: 'meeting', params: { mock: true }, goal: '重启恢复-paused' }, auth);
  if (startP.status !== 200 || !startP.data.session) throw new Error(`start P failed HTTP ${startP.status}: ${JSON.stringify(startP.data)}`);
  const idP = startP.data.session.id;
  const pWait = await waitSession(port, auth, idP, 'waiting_approval');
  const apP = (pWait.approvals || []).find((a) => a.status === 'pending');
  if (!apP) throw new Error('session P missing pending approval');
  const pauseP = await api(port, 'POST', `/api/job-sessions/${idP}/pause`, {}, auth);
  if (pauseP.status !== 200 || !pauseP.data.session || pauseP.data.session.status !== 'paused') throw new Error(`pause P failed HTTP ${pauseP.status}`);
  report.pausedSession = { id: idP, beforeRestart: pauseP.data.session.status, approvalId: apP.id, stepsDone: pauseP.data.session.steps.filter((s) => s.status === 'done').length };

  // Restart #1: stop and start same isolated data dir/config
  const stop1 = await stopServer(srv);
  exitCodes.push(stop1.code);
  srv = await startServer(port, cfgPath, tmpDir);
  srv.port = port;
  report.restarts += 1;
  auth = await login(port, cfg);
  report.checks.restartHealth = true;

  const wAfter = await api(port, 'GET', `/api/job-sessions/${idW}`, undefined, auth);
  const pAfter = await api(port, 'GET', `/api/job-sessions/${idP}`, undefined, auth);
  const wState = wAfter.data && wAfter.data.session;
  const pState = pAfter.data && pAfter.data.session;
  report.afterRestart = {
    waiting: { id: idW, status: wState && wState.status, approvalStatus: wState && (wState.approvals.find((a) => a.id === apW.id) || {}).status },
    paused: { id: idP, status: pState && pState.status, approvalStatus: pState && (pState.approvals.find((a) => a.id === apP.id) || {}).status },
  };
  if (!wState || wState.status !== 'waiting_approval') throw new Error(`waiting session status after restart=${wState && wState.status}`);
  if (!pState || pState.status !== 'paused') throw new Error(`paused session status after restart=${pState && pState.status}`);
  report.checks.waitingApprovalSurvivesRestart = true;
  report.checks.pausedSurvivesRestart = true;

  // Approve waiting_approval session -> completed
  const decideW = await api(port, 'POST', `/api/job-approvals/${apW.id}/decide`, { decision: 'approved', note: 'restart test approve waiting' }, auth);
  if (decideW.status !== 200) throw new Error(`approve W failed HTTP ${decideW.status}: ${JSON.stringify(decideW.data)}`);
  const wDone = await waitSession(port, auth, idW, 'completed');
  const wStepsDone = wDone.steps.filter((s) => s.status === 'done').length;
  const wEvents = await api(port, 'GET', `/api/job-sessions/${idW}/events`, undefined, auth);
  if (wDone.status !== 'completed' || wStepsDone !== wDone.steps.length || wDone.steps.length < 9) throw new Error(`waiting session not completed correctly: ${wDone.status} steps ${wStepsDone}/${wDone.steps.length}`);
  report.waitingRecovered = { id: idW, finalStatus: wDone.status, stepsDone: wStepsDone, stepsTotal: wDone.steps.length, events: (wEvents.data.events || []).length };
  report.checks.waitingSessionCompleted = true;

  // Resume paused session -> waiting_approval -> approve -> completed
  const resumeP = await api(port, 'POST', `/api/job-sessions/${idP}/resume`, {}, auth);
  if (resumeP.status !== 200 || !resumeP.data.session) throw new Error(`resume P failed HTTP ${resumeP.status}: ${JSON.stringify(resumeP.data)}`);
  const pReached = await waitSession(port, auth, idP, 'waiting_approval');
  const apP2 = (pReached.approvals || []).find((a) => a.status === 'pending');
  if (!apP2) throw new Error('resumed paused session missing pending approval');
  const decideP = await api(port, 'POST', `/api/job-approvals/${apP2.id}/decide`, { decision: 'approved', note: 'restart test approve paused' }, auth);
  if (decideP.status !== 200) throw new Error(`approve P failed HTTP ${decideP.status}: ${JSON.stringify(decideP.data)}`);
  const pDone = await waitSession(port, auth, idP, 'completed');
  const pStepsDone = pDone.steps.filter((s) => s.status === 'done').length;
  if (pDone.status !== 'completed' || pStepsDone !== pDone.steps.length) throw new Error(`paused session not completed correctly: ${pDone.status} steps ${pStepsDone}/${pDone.steps.length}`);
  report.pausedRecovered = { id: idP, finalStatus: pDone.status, resumeCount: pDone.resume_count, stepsDone: pStepsDone, stepsTotal: pDone.steps.length };
  report.checks.pausedSessionCompleted = true;

  // Restart #2 to verify completed sessions stay completed and no duplicate work
  const stop2 = await stopServer(srv);
  exitCodes.push(stop2.code);
  srv = await startServer(port, cfgPath, tmpDir);
  srv.port = port;
  report.restarts += 1;
  auth = await login(port, cfg);
  const wFinal = await api(port, 'GET', `/api/job-sessions/${idW}`, undefined, auth);
  const pFinal = await api(port, 'GET', `/api/job-sessions/${idP}`, undefined, auth);
  if (!wFinal.data || wFinal.data.session.status !== 'completed' || !pFinal.data || pFinal.data.session.status !== 'completed') {
    throw new Error('completed sessions changed after second restart');
  }
  report.checks.completedStableAfterSecondRestart = true;
  report.checks.secondRestartHealth = true;

  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.logs = srv && srv.logs ? srv.logs.map((x) => String(x).trim()).filter(Boolean).slice(-25) : [];
} finally {
  const stop = srv ? await stopServer(srv) : { stopped: true };
  if (srv && srv.child && srv.child.exitCode !== null) exitCodes.push(srv.child.exitCode);
  let tempRemoved = false;
  try {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tempRemoved = !tmpDir || !fs.existsSync(tmpDir);
  } catch { tempRemoved = false; }
  report.cleanup = { serverStopped: stop.stopped, exitCodes, tempDirRemoved: tempRemoved, tempDir: path.basename(tmpDir) };
  if (!tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
