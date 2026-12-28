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
function bytesResponse(res, status, contentType, buf, extraHeaders = {}) {
  res.writeHead(status, Object.assign({ 'Content-Type': contentType, 'Content-Length': buf.length }, extraHeaders));
  res.end(buf);
}
function startStub(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(async (req, res) => {
      try { await handler(req, res); } catch (e) { try { jsonResponse(res, 500, { ok: false, error: e.message }); } catch { /* closed */ } }
    });
    s.listen(0, '127.0.0.1', () => resolve({ server: s, port: s.address().port }));
  });
}
function closeStub(s) {
  return new Promise((resolve) => { if (!s) return resolve(); s.close(() => resolve()); setTimeout(resolve, 1000).unref(); });
}

function makeWav(pcmBytes = 3200) {
  const buf = Buffer.alloc(44 + pcmBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + pcmBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(pcmBytes, 40);
  for (let i = 0; i < pcmBytes; i += 2) buf.writeInt16LE((i * 13) % 2000 - 1000, 44 + i);
  return buf;
}
const wavBuf = makeWav(3200);
const evidenceId = 'ask-1700000000000-ab12';
const evidenceUrl = `/api/job/evidence/audio/${evidenceId}.wav`;

async function api(port, method, pathname, body, ctx = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (ctx.cookie) headers.Cookie = ctx.cookie;
  if (ctx.csrf && method !== 'GET') headers['x-csrf-token'] = ctx.csrf;
  if (ctx.token) headers['x-app-token'] = ctx.token;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const contentType = res.headers.get('content-type') || '';
  if (!ctx.raw && contentType.includes('application/json')) {
    const data = await res.json().catch(() => null);
    return { status: res.status, data, headers: res.headers, buf: null, contentType };
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, data: null, headers: res.headers, buf, contentType };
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
async function waitSession(port, auth, id, timeoutMs = 15000) {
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
let askMode = 'no_audio';
const evidenceHits = [];
const baseState = {
  ok: true, irMm: 1200, ir: 1200, posture: 1, posture_name: '站立', postureAgeMs: 100,
  fallDetected: false, lastFallAt: null, obstacle: false, obstacleThresholdMm: 500,
};

try {
  companionStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/api/sensor' || u.pathname === '/api/safety') { jsonResponse(res, 200, baseState); return; }
    if (u.pathname === '/api/ask') {
      const question = u.searchParams.get('question') || '';
      if (askMode === 'no_audio') {
        jsonResponse(res, 200, { ok: true, data: { transcript: '旧版无音频转写', timedOut: false, confidence: 0.88 } });
        return;
      }
      if (askMode === 'unsafe_url') {
        jsonResponse(res, 200, { ok: true, data: { transcript: '非法地址转写', timedOut: false, confidence: 0.8, audioEvidence: { id: 'x', url: 'http://127.0.0.1:1/evil.wav', bytes: 10, durationMs: 10 } } });
        return;
      }
      const transcripts = {
        success: '带音频的转写', download_500: '下载失败转写', download_403: '隐私下载转写',
        download_invalid_wav: '无效音频转写', download_404: '下载缺失转写',
      };
      jsonResponse(res, 200, {
        ok: true,
        data: {
          transcript: transcripts[askMode] || '带音频的转写', timedOut: false, confidence: 0.9,
          audioEvidence: { id: evidenceId, url: evidenceUrl, bytes: wavBuf.length, durationMs: 100 },
        },
      });
      return;
    }
    if (u.pathname.startsWith('/api/job/evidence/audio/')) {
      const tokenOk = u.searchParams.get('t') === 'evtok';
      evidenceHits.push({ path: u.pathname, token: u.searchParams.get('t') || '', tokenOk, mode: askMode });
      if (!tokenOk) { jsonResponse(res, 401, { ok: false, error: 'unauthorized' }); return; }
      if (askMode === 'download_500') { jsonResponse(res, 500, { ok: false, code: 'evidence_read_failed', error: '磁盘错误' }); return; }
      if (askMode === 'download_403') { jsonResponse(res, 403, { ok: false, code: 'privacy_mode', message: '隐私模式已开启' }); return; }
      if (askMode === 'download_404') { jsonResponse(res, 404, { ok: false, code: 'evidence_not_found' }); return; }
      if (askMode === 'download_invalid_wav') { bytesResponse(res, 200, 'audio/wav', Buffer.from('not a wav file')); return; }
      bytesResponse(res, 200, 'audio/wav', wavBuf, { 'Content-Disposition': `inline; filename="${evidenceId}.wav"` });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: `companion stub no route ${u.pathname}` });
  });

  const port = await freePort();
  const admin = { username: 'admin', password: 'AudioTest@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-job-audio-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port,
    hubUrl: 'http://127.0.0.1:1', hubToken: 'isolated-audio-test-token',
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion',
    companionPort: companionStub.port, companionToken: 'evtok',
    sessionTtlHours: 1, admin,
    robots: [{ sn: 'ISOLATEDAUDIO01', name: '隔离音频测试设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  srv = await startServer(port, cfgPath, tmpDir);
  const adminAuth = await loginAdmin(port, cfg);
  report.isolated = { dataDir: path.basename(tmpDir), port, companionPort: companionStub.port };
  report.checks.serverHealth = true;

  const devResp = await api(port, 'GET', '/api/devices', undefined, adminAuth);
  const device = (devResp.data && devResp.data.devices || [])[0];
  if (!device) throw new Error('seeded device missing');
  const deviceId = device.id;
  report.device = { id: deviceId, sn: device.sn };

  // App owner/outsider authorization setup
  const invite = await api(port, 'POST', `/api/devices/${deviceId}/app-code`, { relation: 'owner', purpose: 'invite', ttlSeconds: 600 }, adminAuth);
  if (invite.status !== 200) throw new Error(`app-code failed HTTP ${invite.status}`);
  const ownerLogin = await api(port, 'POST', '/api/app/v1/auth/login', { devOpenid: `audio-owner-${Date.now()}`, nickname: '音频证据主人', consent: true });
  if (ownerLogin.status !== 200 || !ownerLogin.data.token) throw new Error('app owner login failed');
  const ownerToken = ownerLogin.data.token;
  const bind = await api(port, 'POST', '/api/app/v1/bind', { code: invite.data.code.code }, { token: ownerToken });
  if (bind.status !== 200 || bind.data.relation !== 'owner') throw new Error(`app bind failed ${bind.status}`);
  const outsiderLogin = await api(port, 'POST', '/api/app/v1/auth/login', { devOpenid: `audio-outsider-${Date.now()}`, nickname: '非成员', consent: true });
  if (outsiderLogin.status !== 200 || !outsiderLogin.data.token) throw new Error('app outsider login failed');
  const outsiderToken = outsiderLogin.data.token;
  report.checks.appAuthSetup = true;

  // Create/publish ask job via Admin API
  const jobCreate = await api(port, 'POST', '/api/jobs', {
    code: 'ask_audio_probe', name: '音频证据测试岗位', role: 'test',
    manifest: {
      code: 'ask_audio_probe', name: '音频证据测试岗位', role: 'test', tools: ['ask'],
      steps: [{ seq: 1, kind: 'act', title: '询问业务', tool: 'ask', args: { question: '请问您今天想办理什么业务？' } }],
    },
    prompt: '', tools: ['ask'], guards: {},
  }, adminAuth);
  if (jobCreate.status !== 200) throw new Error(`job create failed HTTP ${jobCreate.status}: ${JSON.stringify(jobCreate.data)}`);
  const pub = await api(port, 'POST', `/api/jobs/${jobCreate.data.job.id}/publish`, {}, adminAuth);
  if (pub.status !== 200) throw new Error(`job publish failed HTTP ${pub.status}`);
  report.checks.jobPrepared = true;

  async function runScenario(name, mode, params = {}) {
    askMode = mode;
    evidenceHits.length = 0;
    const start = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode: 'ask_audio_probe', params, goal: `音频证据-${name}` }, adminAuth);
    if (start.status !== 200 || !start.data.session) throw new Error(`${name}: start failed HTTP ${start.status}`);
    const id = start.data.session.id;
    const session = await waitSession(port, adminAuth, id);
    const artResp = await api(port, 'GET', `/api/job-sessions/${id}/artifacts`, undefined, adminAuth);
    const artifacts = (artResp.data && artResp.data.artifacts) || [];
    const askCall = (session.toolCalls || []).find((c) => c.tool === 'ask');
    const result = askCall ? JSON.parse(askCall.result_json || '{}') : {};
    const evResp = await api(port, 'GET', `/api/job-sessions/${id}/events`, undefined, adminAuth);
    const events = (evResp.data && evResp.data.events) || [];
    const auditResp = await api(port, 'GET', '/api/audit?action=job.artifact.warning&limit=200', undefined, adminAuth);
    const audits = ((auditResp.data && auditResp.data.logs) || []).filter((l) => l.detail && l.detail.sessionId === id);
    const sessDir = path.join(tmpDir, 'job-artifacts', id);
    const diskFiles = fs.existsSync(sessDir) ? fs.readdirSync(sessDir).sort() : [];
    const out = { id, mode, status: session.status, error: session.error || '', artifacts, resultData: result.data || result, events, audits, diskFiles, evidenceHits: evidenceHits.map((h) => ({ ...h })) };
    report.scenarios[name] = {
      id, mode, status: out.status, artifacts: artifacts.map((a) => ({ id: a.id, kind: a.kind, meta: JSON.parse(a.meta_json || '{}') })),
      audioEvidence: out.resultData.audioEvidence, audioArtifact: out.resultData.audioArtifact, audioWarning: out.resultData.audioWarning,
      audioWarningCode: out.resultData.audioWarningCode, warningEvents: events.filter((e) => e.type === 'warning').map((e) => e.payload),
      warningAudits: audits.map((a) => ({ action: a.action, detail: a.detail })), diskFiles, evidenceHits: out.evidenceHits,
    };
    return out;
  }

  // 1) Old Companion without audioEvidence -> transcript artifact only, no audio/warning
  const old = await runScenario('old_no_audio', 'no_audio');
  expect(old.status === 'completed', `old status=${old.status}`);
  expect(old.resultData.audioEvidence === null, `old audioEvidence=${JSON.stringify(old.resultData.audioEvidence)}`);
  expect(old.artifacts.length === 1 && old.artifacts[0].kind === 'transcript', `old artifacts=${JSON.stringify(old.artifacts.map((a) => a.kind))}`);
  expect(old.events.filter((e) => e.type === 'warning').length === 0 && old.audits.length === 0, 'old no warning');
  expect(old.evidenceHits.length === 0 && old.diskFiles.filter((f) => f.endsWith('.wav')).length === 0, 'old no download/wav');
  report.checks.oldNoAudioCompatible = true;

  // 2) Success: audioEvidence preserved + WAV artifact saved + lists/raw/permissions
  const ok = await runScenario('audio_success', 'success');
  expect(ok.status === 'completed', `success status=${ok.status} ${ok.error}`);
  expect(ok.resultData.audioEvidence && ok.resultData.audioEvidence.id === evidenceId && ok.resultData.audioEvidence.url === evidenceUrl && ok.resultData.audioEvidence.bytes === wavBuf.length && ok.resultData.audioEvidence.durationMs === 100, `audioEvidence not preserved: ${JSON.stringify(ok.resultData.audioEvidence)}`);
  expect(ok.resultData.audioWarning === undefined, 'success no audioWarning');
  const audioArt = ok.artifacts.find((a) => a.kind === 'audio');
  const trArt = ok.artifacts.find((a) => a.kind === 'transcript');
  expect(audioArt && trArt && ok.artifacts.length === 2, `success artifacts=${JSON.stringify(ok.artifacts.map((a) => a.kind))}`);
  const am = JSON.parse(audioArt.meta_json || '{}');
  expect(am.id === evidenceId && am.url === evidenceUrl && am.bytes === wavBuf.length && am.actualBytes === wavBuf.length && am.durationMs === 100 && am.transcript === '带音频的转写' && am.mime === 'audio/wav', `audio meta=${JSON.stringify(am)}`);
  expect(ok.resultData.audioArtifact && ok.resultData.audioArtifact.kind === 'audio' && ok.resultData.audioArtifact.id === audioArt.id, 'audioArtifact ref');
  expect(ok.evidenceHits.length === 1 && ok.evidenceHits[0].tokenOk === true && ok.evidenceHits[0].token === 'evtok', `token download hits=${JSON.stringify(ok.evidenceHits)}`);
  const wavFiles = ok.diskFiles.filter((f) => f.endsWith('.wav'));
  expect(wavFiles.length === 1 && ok.diskFiles.filter((f) => f.endsWith('.json')).length === 1, `disk files=${JSON.stringify(ok.diskFiles)}`);
  const diskWav = fs.readFileSync(path.join(tmpDir, 'job-artifacts', ok.id, wavFiles[0]));
  expect(diskWav.length === wavBuf.length && diskWav.equals(wavBuf), 'disk WAV equals downloaded WAV');
  expect(ok.events.filter((e) => e.type === 'warning').length === 0 && ok.audits.length === 0, 'success no warning');

  // App artifacts list includes audio kind
  const appArts = await api(port, 'GET', `/api/app/v1/job-sessions/${ok.id}/artifacts`, undefined, { token: ownerToken });
  expect(appArts.status === 200 && (appArts.data.artifacts || []).some((a) => a.kind === 'audio' && a.id === audioArt.id), `app artifacts kind audio=${appArts.status}`);

  // Admin/App raw API audio/wav + 401/403/200/404
  const adminAnon = await api(port, 'GET', `/api/job-artifacts/${audioArt.id}/raw`, undefined, { raw: true });
  expect(adminAnon.status === 401, `admin audio unauth=${adminAnon.status}`);
  const adminRaw = await api(port, 'GET', `/api/job-artifacts/${audioArt.id}/raw`, undefined, { ...adminAuth, raw: true });
  expect(adminRaw.status === 200 && adminRaw.contentType.includes('audio/wav') && adminRaw.buf && adminRaw.buf.equals(wavBuf), `admin audio raw status=${adminRaw.status} type=${adminRaw.contentType}`);
  const adminMissing = await api(port, 'GET', '/api/job-artifacts/00000000-0000-0000-0000-000000000000/raw', undefined, { ...adminAuth, raw: true });
  expect(adminMissing.status === 404, `admin missing=${adminMissing.status}`);
  const appAnon = await api(port, 'GET', `/api/app/v1/job-artifacts/${audioArt.id}/raw`, undefined, { raw: true });
  expect(appAnon.status === 401, `app audio unauth=${appAnon.status}`);
  const appOutsider = await api(port, 'GET', `/api/app/v1/job-artifacts/${audioArt.id}/raw`, undefined, { token: outsiderToken, raw: true });
  expect(appOutsider.status === 403, `app audio outsider=${appOutsider.status}`);
  const appOwner = await api(port, 'GET', `/api/app/v1/job-artifacts/${audioArt.id}/raw`, undefined, { token: ownerToken, raw: true });
  expect(appOwner.status === 200 && appOwner.contentType.includes('audio/wav') && appOwner.buf && appOwner.buf.equals(wavBuf), `app owner audio raw status=${appOwner.status} type=${appOwner.contentType}`);
  report.scenarios.audio_success.raw = {
    adminUnauth: adminAnon.status, admin: { status: adminRaw.status, type: adminRaw.contentType, bytes: adminRaw.buf.length },
    adminMissing: adminMissing.status, appUnauth: appAnon.status, appOutsider: appOutsider.status,
    appOwner: { status: appOwner.status, type: appOwner.contentType, bytes: appOwner.buf.length },
    appListHasAudio: true,
  };
  report.checks.audioEvidencePreserved = true;
  report.checks.audioArtifactSaved = true;
  report.checks.audioRawPermissions = true;
  report.checks.artifactsListAudio = true;

  // 3) Download failure 500 -> transcript kept, warning event/audit/result, no audio fake
  const fail500 = await runScenario('download_500', 'download_500');
  expect(fail500.status === 'completed' && fail500.resultData.audioEvidence && fail500.resultData.audioEvidence.url === evidenceUrl, '500 audioEvidence preserved');
  expect(fail500.artifacts.length === 1 && fail500.artifacts[0].kind === 'transcript', `500 artifacts=${JSON.stringify(fail500.artifacts.map((a) => a.kind))}`);
  expect(typeof fail500.resultData.audioWarning === 'string' && fail500.resultData.audioWarning.includes('音频证据下载失败') && fail500.resultData.audioWarningCode === 'evidence_read_failed', `500 warning=${fail500.resultData.audioWarningCode}`);
  const warn500 = fail500.events.filter((e) => e.type === 'warning');
  expect(warn500.length === 1 && warn500[0].payload.source === 'ask' && warn500[0].payload.code === 'audio_artifact_failed' && warn500[0].payload.reason === 'evidence_read_failed' && warn500[0].payload.status === 500, `500 warning event=${JSON.stringify(warn500)}`);
  expect(fail500.audits.length === 1 && fail500.audits[0].detail.code === 'audio_artifact_failed' && fail500.audits[0].detail.reason === 'evidence_read_failed', '500 warning audit');
  expect(fail500.diskFiles.filter((f) => f.endsWith('.wav')).length === 0 && fail500.evidenceHits.length === 1, '500 no wav');
  report.checks.downloadFailureKeepsTranscript = true;

  // 4) Download 403 privacy -> transcript kept, warning privacy_mode, no audio
  const fail403 = await runScenario('download_403', 'download_403');
  expect(fail403.status === 'completed' && fail403.artifacts.length === 1 && fail403.artifacts[0].kind === 'transcript', '403 transcript kept');
  expect(fail403.resultData.audioWarningCode === 'privacy_mode' && fail403.resultData.audioWarning.includes('隐私模式'), `403 warning=${JSON.stringify(fail403.resultData)}`);
  const warn403 = fail403.events.filter((e) => e.type === 'warning');
  expect(warn403.length === 1 && warn403[0].payload.reason === 'privacy_mode' && warn403[0].payload.status === 403, `403 warning event=${JSON.stringify(warn403)}`);
  expect(fail403.audits.length === 1 && fail403.audits[0].detail.reason === 'privacy_mode', '403 warning audit');
  expect(fail403.diskFiles.filter((f) => f.endsWith('.wav')).length === 0, '403 no wav');
  report.checks.download403KeepsTranscript = true;

  // 5) Invalid WAV payload -> warning, no fake audio
  const invalid = await runScenario('download_invalid_wav', 'download_invalid_wav');
  expect(invalid.status === 'completed' && invalid.artifacts.length === 1 && invalid.artifacts[0].kind === 'transcript', 'invalid wav transcript kept');
  expect(invalid.resultData.audioWarningCode === 'invalid_audio_wav', `invalid wav warning=${invalid.resultData.audioWarningCode}`);
  expect(invalid.events.filter((e) => e.type === 'warning').length === 1 && invalid.diskFiles.filter((f) => f.endsWith('.wav')).length === 0, 'invalid wav warning/no file');
  report.checks.invalidWavRejected = true;

  // 6) Unsafe evidence URL -> no download attempt, warning invalid_audio_url
  const unsafe = await runScenario('unsafe_url', 'unsafe_url');
  expect(unsafe.status === 'completed' && unsafe.artifacts.length === 1 && unsafe.artifacts[0].kind === 'transcript', 'unsafe transcript kept');
  expect(unsafe.resultData.audioWarningCode === 'invalid_audio_url' && unsafe.evidenceHits.length === 0, `unsafe warning=${unsafe.resultData.audioWarningCode} hits=${unsafe.evidenceHits.length}`);
  expect(unsafe.events.filter((e) => e.type === 'warning').length === 1, 'unsafe warning event');
  report.checks.unsafeUrlRejectedNoFetch = true;

  // 7) Mock ask produces no audio/transcript artifacts
  const mock = await runScenario('mock_no_audio', 'success', { mock: true });
  expect(mock.status === 'completed' && mock.artifacts.length === 0 && mock.evidenceHits.length === 0 && mock.diskFiles.length === 0, `mock artifacts=${mock.artifacts.length} hits=${mock.evidenceHits.length}`);
  report.checks.mockNoAudioArtifact = true;

  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.logs = srv && srv.logs ? srv.logs.map((x) => String(x).trim()).filter(Boolean).slice(-30) : [];
} finally {
  const stopped = srv ? await stopServer(srv) : true;
  await closeStub(companionStub && companionStub.server);
  let tempRemoved = false;
  try {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tempRemoved = !tmpDir || !fs.existsSync(tmpDir);
  } catch { tempRemoved = false; }
  report.cleanup = { serverStopped: stopped, stubClosed: true, tempDirRemoved: tempRemoved, tempDir: path.basename(tmpDir) };
  if (!stopped || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
