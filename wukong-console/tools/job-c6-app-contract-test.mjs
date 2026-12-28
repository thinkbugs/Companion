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
const report = { ok: false, status: 'FAIL', checks: {}, details: {}, cleanup: {} };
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
function closeServer(s) {
  return new Promise((resolve) => { if (!s) return resolve(); s.close(() => resolve()); setTimeout(resolve, 1000).unref(); });
}

async function api(port, method, pathname, body, ctx = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (ctx.cookie) headers.Cookie = ctx.cookie;
  if (ctx.csrf && method !== 'GET') headers['x-csrf-token'] = ctx.csrf;
  if (ctx.token) headers['x-app-token'] = ctx.token;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data, text };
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

let srv = null;
let tmpDir = '';
let stub = null;
const TOKEN_SECRET = 'isolated-c6-companion-token-9f3a';
const stubState = {
  voicePaused: false,
  speaking: true,
  muted: false,
  privacy: false,
  failSilence: null,
  failHealth: null,
  eventsMode: 'list',
  failEvents: null,
  requests: [],
};
const seenTexts = [];

try {
  stub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    const rec = (extra = {}) => stubState.requests.push({
      method: req.method,
      path: u.pathname,
      tokenMatched: u.searchParams.get('t') === TOKEN_SECRET,
      tokenPresent: !!u.searchParams.get('t'),
      body: '',
      ...extra,
    });
    if (u.pathname === '/api/health' && req.method === 'GET') {
      rec();
      if (stubState.failHealth) { jsonResponse(res, stubState.failHealth.status, stubState.failHealth.body); return; }
      jsonResponse(res, 200, {
        ok: true,
        voicePaused: stubState.voicePaused,
        speaking: stubState.speaking,
        muted: stubState.muted,
        privacy: stubState.privacy,
        wake: true,
        realtime: false,
        version: '0.9.144-stub',
      });
      return;
    }
    if (u.pathname === '/api/silence' && req.method === 'POST') {
      const on = u.searchParams.get('on');
      rec({ on });
      if (stubState.failSilence) { jsonResponse(res, stubState.failSilence.status, stubState.failSilence.body); return; }
      stubState.muted = on === '1';
      jsonResponse(res, 200, { ok: true, muted: stubState.muted, privacy: stubState.privacy });
      return;
    }
    if (u.pathname === '/api/privacy/events' && req.method === 'GET') {
      rec({ limit: u.searchParams.get('limit') });
      if (stubState.failEvents) { jsonResponse(res, stubState.failEvents.status, stubState.failEvents.body); return; }
      const events = stubState.eventsMode === 'empty' ? [] : [
        { ts: 1765800000000, type: 'privacy_denied', path: '/api/ask', sessionId: 'c6-session-1', action: 'ask', apiToken: TOKEN_SECRET },
        { ts: 1765800001000, type: 'privacy_on', path: '/api/privacy', sessionId: 'c6-session-2', source: 'local' },
      ];
      jsonResponse(res, 200, { ok: true, privacy: stubState.privacy, count: events.length, events });
      return;
    }
    rec();
    jsonResponse(res, 404, { ok: false, code: 'stub_no_route', error: `stub no route ${u.pathname}` });
  });

  const port = await freePort();
  const admin = { username: 'admin', password: 'C6Contract@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-c6-app-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port,
    hubUrl: 'http://127.0.0.1:1', hubToken: 'isolated-c6-hub-token',
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion',
    companionPort: stub.port, companionToken: TOKEN_SECRET, sessionTtlHours: 1, admin,
    robots: [
      { sn: 'ISOLATEDC6DEV1', name: '隔离C6设备1', ip: '127.0.0.1', sdkPort: 8800 },
      { sn: 'ISOLATEDC6DEV2', name: '隔离C6设备2', ip: '127.0.0.1', sdkPort: 8800 },
    ],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  srv = await startServer(port, cfgPath, tmpDir);
  const auth = await loginAdmin(port, cfg);
  report.isolated = { dataDir: path.basename(tmpDir), port, companionStubPort: stub.port, realRobotTouched: false };
  report.checks.serverHealth = true;

  const devResp = await api(port, 'GET', '/api/devices', undefined, auth);
  const devices = (devResp.data && devResp.data.devices) || [];
  expect(devices.length === 2, `seeded devices=${devices.length}`);
  const dev1 = devices[0];
  report.devices = { dev1: { id: dev1.id, sn: dev1.sn } };

  async function appLogin(label) {
    const r = await api(port, 'POST', '/api/app/v1/auth/login', { devOpenid: `c6-${label}-${Date.now()}`, nickname: `C6-${label}`, consent: true });
    if (r.status !== 200 || !r.data.token) throw new Error(`app login ${label} failed ${r.status}`);
    return r.data;
  }
  const owner = await appLogin('owner');
  const family = await appLogin('family');
  const outsider = await appLogin('outsider');
  for (const [user, relation] of [[owner, 'owner'], [family, 'family']]) {
    const code = await api(port, 'POST', `/api/devices/${dev1.id}/app-code`, { relation, purpose: 'invite', ttlSeconds: 600 }, auth);
    expect(code.status === 200, `app-code ${relation}=${code.status}`);
    const bind = await api(port, 'POST', '/api/app/v1/bind', { code: code.data.code.code }, { token: user.token });
    expect(bind.status === 200 && bind.data.relation === relation, `bind ${relation}=${bind.status}`);
  }
  report.checks.appAuthSetup = true;

  // 1) Voice state: 401/403/404/200, real Companion fields
  const voiceAnon = await api(port, 'GET', `/api/app/v1/devices/${dev1.id}/voice`);
  expect(voiceAnon.status === 401, `voice anon=${voiceAnon.status}`);
  const voiceOutsider = await api(port, 'GET', `/api/app/v1/devices/${dev1.id}/voice`, undefined, { token: outsider.token });
  expect(voiceOutsider.status === 403, `voice outsider=${voiceOutsider.status}`);
  const voiceMissing = await api(port, 'GET', '/api/app/v1/devices/999999/voice', undefined, { token: owner.token });
  expect(voiceMissing.status === 404, `voice missing=${voiceMissing.status}`);
  const voiceOwner = await api(port, 'GET', `/api/app/v1/devices/${dev1.id}/voice`, undefined, { token: owner.token });
  expect(voiceOwner.status === 200 && voiceOwner.data.ok === true && voiceOwner.data.available === true, `voice owner=${voiceOwner.status} ${voiceOwner.text}`);
  expect(voiceOwner.data.voicePaused === false && voiceOwner.data.speaking === true && voiceOwner.data.muted === false && voiceOwner.data.privacy === false, `voice owner fields=${voiceOwner.text}`);
  expect(voiceOwner.data.version === '0.9.144-stub', `voice version=${voiceOwner.data.version}`);
  const voiceFamily = await api(port, 'GET', `/api/app/v1/devices/${dev1.id}/voice`, undefined, { token: family.token });
  expect(voiceFamily.status === 200 && voiceFamily.data.voicePaused === false && voiceFamily.data.speaking === true, `voice family=${voiceFamily.status}`);
  const healthCalls = stubState.requests.filter((r) => r.path === '/api/health');
  expect(healthCalls.length >= 2 && healthCalls.every((r) => r.tokenMatched), `health forwarding=${healthCalls.length}`);
  report.details.voiceState = {
    anon: voiceAnon.status, outsider: voiceOutsider.status, missing: voiceMissing.status,
    owner: { status: voiceOwner.status, voicePaused: voiceOwner.data.voicePaused, speaking: voiceOwner.data.speaking, muted: voiceOwner.data.muted, privacy: voiceOwner.data.privacy, available: voiceOwner.data.available, version: voiceOwner.data.version },
    family: { status: voiceFamily.status, voicePaused: voiceFamily.data.voicePaused, speaking: voiceFamily.data.speaking },
    companionHealthRequests: healthCalls.length,
  };
  report.checks.voiceStatePermissionsAndFields = true;

  // 2) Silence on/off forwarding + permissions + validation
  const silAnon = await api(port, 'POST', `/api/app/v1/devices/${dev1.id}/voice/silence`, { on: true });
  expect(silAnon.status === 401, `silence anon=${silAnon.status}`);
  const silOutsider = await api(port, 'POST', `/api/app/v1/devices/${dev1.id}/voice/silence`, { on: true }, { token: outsider.token });
  expect(silOutsider.status === 403, `silence outsider=${silOutsider.status}`);
  const silMissing = await api(port, 'POST', '/api/app/v1/devices/999999/voice/silence', { on: true }, { token: owner.token });
  expect(silMissing.status === 404, `silence missing=${silMissing.status}`);
  const silBad = await api(port, 'POST', `/api/app/v1/devices/${dev1.id}/voice/silence`, { on: 'yes' }, { token: owner.token });
  expect(silBad.status === 400 && silBad.data.code === 'invalid_on', `silence bad body=${silBad.status} ${silBad.text}`);
  const silOn = await api(port, 'POST', `/api/app/v1/devices/${dev1.id}/voice/silence`, { on: true }, { token: family.token });
  expect(silOn.status === 200 && silOn.data.ok === true && silOn.data.on === true && silOn.data.muted === true && silOn.data.voicePaused === false && silOn.data.privacy === false, `silence on=${silOn.status} ${silOn.text}`);
  const silOff = await api(port, 'POST', `/api/app/v1/devices/${dev1.id}/voice/silence`, { on: false }, { token: owner.token });
  expect(silOff.status === 200 && silOff.data.ok === true && silOff.data.on === false && silOff.data.muted === false && silOff.data.voicePaused === false, `silence off=${silOff.status} ${silOff.text}`);
  const silCalls = stubState.requests.filter((r) => r.path === '/api/silence');
  expect(silCalls.length === 2, `silence forwarded=${silCalls.length}`);
  expect(silCalls[0].method === 'POST' && silCalls[0].on === '1' && silCalls[0].tokenMatched, `silence on forward=${JSON.stringify(silCalls[0])}`);
  expect(silCalls[1].method === 'POST' && silCalls[1].on === '0' && silCalls[1].tokenMatched, `silence off forward=${JSON.stringify(silCalls[1])}`);
  report.details.silenceForward = {
    anon: silAnon.status, outsider: silOutsider.status, missing: silMissing.status, badBody: { status: silBad.status, code: silBad.data.code },
    on: { status: silOn.status, on: silOn.data.on, muted: silOn.data.muted, voicePaused: silOn.data.voicePaused },
    off: { status: silOff.status, on: silOff.data.on, muted: silOff.data.muted },
    forwarded: silCalls.map((r) => ({ method: r.method, path: r.path, on: r.on, tokenMatched: r.tokenMatched })),
  };
  report.checks.silenceForwardOnOff = true;

  // 3) Silence failure passthrough (upstream code/status unchanged)
  stubState.failSilence = { status: 409, body: { ok: false, code: 'voice_busy', error: '语音正在播放中，稍后重试', retryable: true } };
  const silFail = await api(port, 'POST', `/api/app/v1/devices/${dev1.id}/voice/silence`, { on: true }, { token: owner.token });
  expect(silFail.status === 409 && silFail.data.ok === false && silFail.data.code === 'voice_busy' && /语音正在播放中/.test(silFail.data.error), `silence fail passthrough=${silFail.status} ${silFail.text}`);
  expect(silFail.data.retryable === true, `silence fail retryable=${silFail.text}`);
  stubState.failSilence = null;
  report.details.silenceFailure = { status: silFail.status, code: silFail.data.code, error: silFail.data.error, retryable: silFail.data.retryable };
  report.checks.silenceFailurePassthrough = true;

  // 4) Privacy events passthrough, empty, permissions, limit clamp, redaction
  const peAnon = await api(port, 'GET', `/api/app/v1/devices/${dev1.id}/privacy/events`);
  expect(peAnon.status === 401, `privacy anon=${peAnon.status}`);
  const peOutsider = await api(port, 'GET', `/api/app/v1/devices/${dev1.id}/privacy/events`, undefined, { token: outsider.token });
  expect(peOutsider.status === 403, `privacy outsider=${peOutsider.status}`);
  const peMissing = await api(port, 'GET', '/api/app/v1/devices/999999/privacy/events', undefined, { token: owner.token });
  expect(peMissing.status === 404, `privacy missing=${peMissing.status}`);
  stubState.eventsMode = 'list';
  const peOwner = await api(port, 'GET', `/api/app/v1/devices/${dev1.id}/privacy/events`, undefined, { token: owner.token });
  expect(peOwner.status === 200 && peOwner.data.ok === true && Array.isArray(peOwner.data.events) && peOwner.data.events.length === 2 && peOwner.data.privacy === false, `privacy owner=${peOwner.status} ${peOwner.text}`);
  expect(peOwner.data.events[0].type === 'privacy_denied' && peOwner.data.events[0].path === '/api/ask' && peOwner.data.events[0].sessionId === 'c6-session-1' && peOwner.data.events[0].ts === 1765800000000, `privacy event0=${JSON.stringify(peOwner.data.events[0])}`);
  expect(!('apiToken' in peOwner.data.events[0]), `privacy event token field not stripped=${peOwner.text}`);
  expect(peOwner.data.events[1].source === 'local', 'privacy event extra real field preserved');
  const peFamily = await api(port, 'GET', `/api/app/v1/devices/${dev1.id}/privacy/events?limit=500`, undefined, { token: family.token });
  expect(peFamily.status === 200 && peFamily.data.events.length === 2, `privacy family=${peFamily.status}`);
  const peCalls = stubState.requests.filter((r) => r.path === '/api/privacy/events');
  expect(peCalls.length === 2 && peCalls[0].limit === '50' && peCalls[1].limit === '200', `privacy limits=${peCalls.map((r) => r.limit).join(',')}`);
  expect(peCalls.every((r) => r.tokenMatched), 'privacy token forwarding');
  stubState.eventsMode = 'empty';
  const peEmpty = await api(port, 'GET', `/api/app/v1/devices/${dev1.id}/privacy/events?limit=10`, undefined, { token: owner.token });
  expect(peEmpty.status === 200 && peEmpty.data.ok === true && Array.isArray(peEmpty.data.events) && peEmpty.data.events.length === 0 && peEmpty.data.count === 0, `privacy empty=${peEmpty.status} ${peEmpty.text}`);
  stubState.eventsMode = 'list';
  report.details.privacyEvents = {
    anon: peAnon.status, outsider: peOutsider.status, missing: peMissing.status,
    owner: { status: peOwner.status, count: peOwner.data.events.length, event0: peOwner.data.events[0], event1: peOwner.data.events[1] },
    familyClampedLimit: { status: peFamily.status, requested: 500, forwarded: peCalls[1].limit },
    defaultForwardedLimit: peCalls[0].limit,
    empty: { status: peEmpty.status, count: peEmpty.data.events.length, privacy: peEmpty.data.privacy },
  };
  report.checks.privacyEventsPassthroughEmpty = true;

  // 5) Privacy events upstream failure -> honest error (no fake events)
  stubState.failEvents = { status: 503, body: { ok: false, code: 'events_unavailable', error: '隐私审计存储暂不可用' } };
  const peFail = await api(port, 'GET', `/api/app/v1/devices/${dev1.id}/privacy/events`, undefined, { token: owner.token });
  expect(peFail.status === 502 && peFail.data.ok === false && peFail.data.code === 'events_unavailable' && /隐私审计存储暂不可用/.test(peFail.data.error) && !Array.isArray(peFail.data.events), `privacy fail=${peFail.status} ${peFail.text}`);
  stubState.failEvents = null;
  report.details.privacyFailure = { status: peFail.status, code: peFail.data.code, error: peFail.data.error };
  report.checks.privacyFailureHonest = true;

  // 6) Audit records for silence & privacy events (success and failure)
  const auditSil = await api(port, 'GET', '/api/audit?action=app.voice.silence&limit=50', undefined, auth);
  const silLogs = (auditSil.data && auditSil.data.logs) || [];
  expect(silLogs.length >= 3, `audit silence count=${silLogs.length}`);
  expect(silLogs.some((l) => l.target === dev1.sn && l.detail && l.detail.ok === true && l.detail.on === true && l.detail.muted === true), 'audit silence ok on');
  expect(silLogs.some((l) => l.target === dev1.sn && l.detail && l.detail.ok === true && l.detail.on === false && l.detail.muted === false), 'audit silence ok off');
  expect(silLogs.some((l) => l.target === dev1.sn && l.detail && l.detail.ok === false && l.detail.code === 'voice_busy'), 'audit silence failure');
  const auditPe = await api(port, 'GET', '/api/audit?action=app.privacy.events.read&limit=50', undefined, auth);
  const peLogs = (auditPe.data && auditPe.data.logs) || [];
  expect(peLogs.length >= 4, `audit privacy count=${peLogs.length}`);
  expect(peLogs.some((l) => l.target === dev1.sn && l.detail && l.detail.ok === true && l.detail.count === 2), 'audit privacy ok list');
  expect(peLogs.some((l) => l.target === dev1.sn && l.detail && l.detail.ok === true && l.detail.limit === 200), 'audit privacy clamped limit');
  expect(peLogs.some((l) => l.target === dev1.sn && l.detail && l.detail.ok === false && l.detail.code === 'events_unavailable'), 'audit privacy failure');
  const auditText = JSON.stringify(silLogs.concat(peLogs));
  expect(!auditText.includes(TOKEN_SECRET), 'audit logs leak companion token');
  report.details.audit = {
    silenceLogCount: silLogs.length,
    silenceSamples: silLogs.slice(0, 4).map((l) => ({ action: l.action, target: l.target, detail: l.detail })),
    privacyLogCount: peLogs.length,
    privacySamples: peLogs.slice(0, 4).map((l) => ({ action: l.action, target: l.target, detail: l.detail })),
  };
  report.checks.auditWritten = true;

  // 7) Companion unreachable -> 502 honest for all three endpoints
  await closeServer(stub.server);
  stub = null;
  const voiceDown = await api(port, 'GET', `/api/app/v1/devices/${dev1.id}/voice`, undefined, { token: owner.token });
  expect(voiceDown.status === 502 && voiceDown.data.ok === false && voiceDown.data.available === false, `voice down=${voiceDown.status} ${voiceDown.text}`);
  const silDown = await api(port, 'POST', `/api/app/v1/devices/${dev1.id}/voice/silence`, { on: true }, { token: owner.token });
  expect(silDown.status === 502 && silDown.data.ok === false && (silDown.data.code === 'companion_offline' || silDown.data.code === 'companion_timeout'), `silence down=${silDown.status} ${silDown.text}`);
  const peDown = await api(port, 'GET', `/api/app/v1/devices/${dev1.id}/privacy/events`, undefined, { token: owner.token });
  expect(peDown.status === 502 && peDown.data.ok === false && !Array.isArray(peDown.data.events) && /companion_offline|companion_timeout|不可达|超时|Companion/.test(`${peDown.data.code} ${peDown.data.error}`), `privacy down=${peDown.status} ${peDown.text}`);
  report.details.companionUnreachable = {
    voice: { status: voiceDown.status, code: voiceDown.data.code || '', available: voiceDown.data.available },
    silence: { status: silDown.status, code: silDown.data.code || '' },
    privacyEvents: { status: peDown.status, code: peDown.data.code || '' },
  };
  report.checks.companionUnreachableHonest = true;

  // 8) Companion token never leaks into API responses
  const allTexts = [
    ...seenTexts,
    voiceAnon.text, voiceOutsider.text, voiceMissing.text, voiceOwner.text, voiceFamily.text,
    silAnon.text, silOutsider.text, silMissing.text, silBad.text, silOn.text, silOff.text, silFail.text,
    peAnon.text, peOutsider.text, peMissing.text, peOwner.text, peFamily.text, peEmpty.text, peFail.text,
    voiceDown.text, silDown.text, peDown.text, auditText,
  ].join('\n');
  expect(!allTexts.includes(TOKEN_SECRET), 'companion token leaked in API responses/audit');
  report.details.tokenLeak = { configuredTokenPresent: false };
  report.checks.noTokenLeak = true;

  report.ok = true;
  report.status = 'PASS';
  report.limitations = [
    '仅隔离本地实例 + Companion stub 验证；未触碰真实机器人隐私/音量/静音状态。',
    '真实 Companion /api/silence 返回 muted/privacy；voicePaused/speaking 来自随后的 /api/health 真实字段。',
    '成本类指标不在此契约内；外部集成（设备直连/真实机器人）不在本轮执行。',
  ];
} catch (e) {
  report.ok = false;
  report.status = 'FAIL';
  report.error = e && e.stack ? e.stack : String(e);
} finally {
  report.cleanup.serverStopped = await stopServer(srv).catch(() => false);
  report.cleanup.stubStopped = stub ? await closeServer(stub.server).then(() => true).catch(() => false) : true;
  if (tmpDir) {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); report.cleanup.tempDirRemoved = !fs.existsSync(tmpDir); }
    catch (e) { report.cleanup.tempDirRemoved = false; report.cleanup.tempDirError = e.message; }
  }
  const json = JSON.stringify(report, null, 2);
  if (OUT) {
    fs.mkdirSync(path.dirname(outPath(OUT)), { recursive: true });
    fs.writeFileSync(outPath(OUT), json + '\n', 'utf8');
  }
  console.log(json);
  process.exit(report.ok ? 0 : 1);
}

function outPath(p) {
  return path.isAbsolute(p) ? p : path.join(root, p);
}
