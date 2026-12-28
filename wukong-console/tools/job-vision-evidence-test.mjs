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
const report = { ok: false, status: 'FAIL', checks: {}, cleanup: {} };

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

const jpeg = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
  0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b,
  0x0b, 0x0c, 0x19, 0x12, 0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d,
  0x1a, 0x1c, 0x1c, 0x20, 0x24, 0x2e, 0x27, 0x20, 0x22, 0x2c, 0x23, 0x1c,
  0x1c, 0x28, 0x37, 0x29, 0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27,
  0x39, 0x3d, 0x38, 0x32, 0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xd9,
]);

let companionHits = 0;
let hubHits = 0;
let visionDetectHits = 0;
let frameTs = 1700000000000;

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
  const r = await api(port, 'POST', '/api/auth/login', { username: cfg.admin.username, password: cfg.admin.password });
  if (r.status !== 200 || !r.data) throw new Error(`admin login failed HTTP ${r.status}`);
  const m = /wc_sid=([^;]+)/.exec(r.headers.get('set-cookie') || '');
  if (!m) throw new Error('admin login missing cookie');
  return { cookie: `wc_sid=${m[1]}`, csrf: r.data.csrf };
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

async function waitSession(port, auth, id, status, timeoutMs = 15000) {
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

function near(a, b, eps = 0.02) { return typeof a === 'number' && Math.abs(a - b) <= eps; }

let srv = null;
let tmpDir = '';
let companionStub = null;
let hubStub = null;
let visionStub = null;
try {
  companionStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/api/vision/frame') {
      companionHits += 1;
      frameTs += 1000;
      res.writeHead(200, {
        'Content-Type': 'image/jpeg', 'Content-Length': jpeg.length,
        'x-frame-id': 'ev-frame-1', 'x-ts': String(frameTs), 'x-width': '640', 'x-height': '480',
      });
      res.end(jpeg);
      return;
    }
    if (u.pathname === '/api/sensor') {
      jsonResponse(res, 200, { ok: true, irMm: 850, posture: 'standing', postureName: '站立' });
      return;
    }
    if (u.pathname === '/api/face/who') {
      jsonResponse(res, 200, { ok: true, count: 1, faces: [{ name: '测试访客', confidence: 0.95, bbox: [130, 90, 300, 400] }] });
      return;
    }
    if (u.pathname === '/api/ask') {
      jsonResponse(res, 200, { ok: true, data: { transcript: '我想咨询优待证办理', confidence: 0.91, timedOut: false } });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: `stub no route ${u.pathname}` });
  });
  hubStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    await readReqBody(req);
    if (u.pathname.endsWith('/command') && req.method === 'POST') {
      hubHits += 1;
      jsonResponse(res, 200, { ok: true, code: 0 });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: `hub stub no route ${u.pathname}` });
  });
  visionStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/health') { jsonResponse(res, 200, { ok: true, status: 'ready' }); return; }
    if (u.pathname === '/detect' && req.method === 'POST') {
      const body = await readReqBody(req);
      visionDetectHits += 1;
      if (!body.imageBase64) { jsonResponse(res, 400, { ok: false, error: 'imageBase64 required' }); return; }
      jsonResponse(res, 200, {
        ok: true, ts: frameTs, frameId: 'ev-frame-1', width: 640, height: 480,
        detections: [{ label: 'person', conf: 0.93, bbox: [120, 80, 300, 420], center: [210, 250] }],
      });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: `vision stub no route ${u.pathname}` });
  });

  const port = await freePort();
  const admin = { username: 'admin', password: 'EvidenceTest@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-job-evidence-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port,
    hubUrl: `http://127.0.0.1:${hubStub.port}`, hubToken: 'isolated-evidence-test-token',
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion',
    companionPort: companionStub.port, companionToken: '',
    sessionTtlHours: 1, admin,
    robots: [{ sn: 'ISOLATEDEV0001', name: '隔离证据测试设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  report.isolated = { dataDir: path.basename(tmpDir), port, companionPort: companionStub.port, hubPort: hubStub.port, visionPort: visionStub.port };

  srv = await startServer(port, cfgPath, tmpDir);
  const adminAuth = await loginAdmin(port, cfg);
  report.checks.serverHealth = true;

  const devResp = await api(port, 'GET', '/api/devices', undefined, adminAuth);
  const device = (devResp.data && devResp.data.devices || [])[0];
  if (!device) throw new Error('seeded device missing');
  const deviceId = device.id;
  report.device = { id: deviceId, sn: device.sn };

  // Vision settings hfov/tracking persisted through Admin API
  const setVision = await api(port, 'POST', '/api/vision/settings', {
    endpoint: `http://127.0.0.1:${visionStub.port}`, conf: 0.35, labels: [],
    hfovDeg: 60, trackIouThreshold: 0.3, trackTtlMs: 30000,
  }, adminAuth);
  if (setVision.status !== 200) throw new Error(`vision settings save failed ${setVision.status}`);
  const getVision = await api(port, 'GET', '/api/vision/settings', undefined, adminAuth);
  const vs = getVision.data && getVision.data.settings;
  report.visionSettings = vs;
  if (!vs || vs.hfovDeg !== 60 || vs.trackIouThreshold !== 0.3 || vs.trackTtlMs !== 30000) throw new Error(`vision settings readback mismatch: ${JSON.stringify(vs)}`);
  const badVision = await api(port, 'POST', '/api/vision/settings', { hfovDeg: 500 }, adminAuth);
  if (badVision.status !== 400) throw new Error(`invalid hfovDeg should be 400, got ${badVision.status}`);
  report.checks.visionSettingsHfovTracking = true;

  // App users: owner bound to device, non-member not bound
  const invite = await api(port, 'POST', `/api/devices/${deviceId}/app-code`, { relation: 'owner', purpose: 'invite', ttlSeconds: 600 }, adminAuth);
  if (invite.status !== 200) throw new Error(`app-code failed HTTP ${invite.status}: ${JSON.stringify(invite.data)}`);
  const inviteCode = invite.data.code && invite.data.code.code;
  if (!inviteCode) throw new Error('app-code missing code');
  const ownerLogin = await api(port, 'POST', '/api/app/v1/auth/login', { devOpenid: `evidence-owner-${Date.now()}`, nickname: '证据测试主人', consent: true });
  if (ownerLogin.status !== 200 || !ownerLogin.data.token) throw new Error(`app owner login failed ${ownerLogin.status}`);
  const ownerToken = ownerLogin.data.token;
  const bind = await api(port, 'POST', '/api/app/v1/bind', { code: inviteCode }, { token: ownerToken });
  if (bind.status !== 200 || bind.data.relation !== 'owner') throw new Error(`app bind failed ${bind.status}: ${JSON.stringify(bind.data)}`);
  const outsiderLogin = await api(port, 'POST', '/api/app/v1/auth/login', { devOpenid: `evidence-outsider-${Date.now()}`, nickname: '非成员', consent: true });
  if (outsiderLogin.status !== 200 || !outsiderLogin.data.token) throw new Error(`app outsider login failed ${outsiderLogin.status}`);
  const outsiderToken = outsiderLogin.data.token;
  report.checks.appAuthSetup = true;

  // Real receptionist session via stubs: see + ask produce artifacts, then pending approval
  const startReal = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode: 'receptionist', params: {}, goal: '媒体证据真实链路' }, adminAuth);
  if (startReal.status !== 200 || !startReal.data.session) throw new Error(`start real session failed HTTP ${startReal.status}: ${JSON.stringify(startReal.data)}`);
  const realId = startReal.data.session.id;
  const waiting = await waitSession(port, adminAuth, realId, 'waiting_approval');
  const pendingAp = (waiting.approvals || []).find((a) => a.status === 'pending');
  if (!pendingAp) throw new Error('real session missing pending approval');

  const artList = await api(port, 'GET', `/api/job-sessions/${realId}/artifacts`, undefined, adminAuth);
  const arts = (artList.data && artList.data.artifacts) || [];
  const imageArt = arts.find((a) => a.kind === 'image');
  const transcriptArt = arts.find((a) => a.kind === 'transcript');
  if (!imageArt || !transcriptArt) throw new Error(`artifacts missing image=${!!imageArt} transcript=${!!transcriptArt}; got=${JSON.stringify(arts.map((a) => a.kind))}`);
  const imageMeta = JSON.parse(imageArt.meta_json || '{}');
  const transcriptMeta = JSON.parse(transcriptArt.meta_json || '{}');
  report.artifacts = {
    total: arts.length,
    image: {
      id: imageArt.id, url: imageArt.url, meta: imageMeta,
      metaChecks: {
        frameId: imageMeta.frameId === 'ev-frame-1',
        ts: imageMeta.ts === frameTs,
        w: imageMeta.w === 640 && imageMeta.width === 640,
        h: imageMeta.h === 480 && imageMeta.height === 480,
        detections: Array.isArray(imageMeta.detections) && imageMeta.detections.length === 1 && imageMeta.detections[0].label === 'person',
      },
    },
    transcript: {
      id: transcriptArt.id, url: transcriptArt.url, meta: transcriptMeta,
      metaChecks: {
        transcript: transcriptMeta.transcript === '我想咨询优待证办理',
        timedOut: transcriptMeta.timedOut === false,
        confidence: transcriptMeta.confidence === 0.91,
      },
    },
  };
  if (!Object.values(report.artifacts.image.metaChecks).every(Boolean)) throw new Error(`image meta mismatch: ${JSON.stringify(imageMeta)}`);
  if (!Object.values(report.artifacts.transcript.metaChecks).every(Boolean)) throw new Error(`transcript meta mismatch: ${JSON.stringify(transcriptMeta)}`);

  const sessionDir = path.join(tmpDir, 'job-artifacts', realId);
  const filesOnDisk = fs.existsSync(sessionDir) ? fs.readdirSync(sessionDir).sort() : [];
  const diskJpg = filesOnDisk.filter((f) => f.endsWith('.jpg'));
  const diskJson = filesOnDisk.filter((f) => f.endsWith('.json'));
  report.storage = { dir: `data/job-artifacts/${realId}`, files: filesOnDisk };
  if (diskJpg.length !== 1 || diskJson.length !== 1) throw new Error(`disk artifact files mismatch: ${JSON.stringify(filesOnDisk)}`);
  const diskJpgBuf = fs.readFileSync(path.join(sessionDir, diskJpg[0]));
  const diskJsonObj = JSON.parse(fs.readFileSync(path.join(sessionDir, diskJson[0]), 'utf8'));
  if (!(diskJpgBuf[0] === 0xff && diskJpgBuf[1] === 0xd8) || diskJpgBuf.length !== jpeg.length) throw new Error('disk jpg is not the real frame bytes');
  if (diskJsonObj.transcript !== '我想咨询优待证办理' || diskJsonObj.timedOut !== false || diskJsonObj.confidence !== 0.91) throw new Error('disk transcript evidence mismatch');
  report.checks.realSeeSavedImage = true;
  report.checks.realAskSavedTranscript = true;

  // Observation payload retains frameId/ts/w/h/trackId/bearing/distance
  const eventsResp = await api(port, 'GET', `/api/job-sessions/${realId}/events`, undefined, adminAuth);
  const events = (eventsResp.data && eventsResp.data.events) || [];
  const obs = events.find((e) => e.type === 'observation' && e.payload && e.payload.source === 'see');
  if (!obs) throw new Error('missing see observation event');
  const od = obs.payload.data || {};
  const det = (od.detections || [])[0] || {};
  report.observation = {
    frameId: od.frameId, ts: od.ts, w: od.w, h: od.h, width: od.width, height: od.height,
    detection: det,
  };
  const obsChecks = {
    frameId: od.frameId === 'ev-frame-1',
    ts: typeof od.ts === 'number' && od.ts > 0,
    w: od.w === 640 && od.width === 640,
    h: od.h === 480 && od.height === 480,
    trackId: typeof det.trackId === 'string' && det.trackId.startsWith('trk_'),
    bearing: near(det.bearingDeg, -10.31) && det.bearingSource === 'bbox_center_fov',
    distance: det.distanceMm === 850 && det.distanceSource === 'ir',
    topDistance: od.distanceMm === 850 && od.distanceSource === 'ir',
  };
  report.observation.checks = obsChecks;
  if (!Object.values(obsChecks).every(Boolean)) throw new Error(`observation payload mismatch: ${JSON.stringify(obsChecks)}`);
  report.checks.observationGeometryTrackDistance = true;

  // Tool calls include artifact refs
  const seeCall = (waiting.toolCalls || []).find((c) => c.tool === 'see');
  const askCall = (waiting.toolCalls || []).find((c) => c.tool === 'ask');
  const seeResult = seeCall ? JSON.parse(seeCall.result_json || '{}') : {};
  const askResult = askCall ? JSON.parse(askCall.result_json || '{}') : {};
  report.toolArtifactRefs = { see: seeResult.data && seeResult.data.artifact, ask: askResult.data && askResult.data.artifact };
  if (!(seeResult.data && seeResult.data.artifact && seeResult.data.artifact.kind === 'image')) throw new Error('see result missing artifact ref');
  if (!(askResult.data && askResult.data.artifact && askResult.data.artifact.kind === 'transcript')) throw new Error('ask result missing artifact ref');
  report.checks.toolResultsArtifactRefs = true;

  // Admin raw API auth & content
  const adminRaw = { ...adminAuth, raw: true };
  const adminNoAuth = await api(port, 'GET', `/api/job-artifacts/${imageArt.id}/raw`, undefined, { raw: true });
  if (adminNoAuth.status !== 401) throw new Error(`admin raw unauth expected 401 got ${adminNoAuth.status}`);
  const adminImg = await api(port, 'GET', `/api/job-artifacts/${imageArt.id}/raw`, undefined, adminRaw);
  if (adminImg.status !== 200 || !adminImg.contentType.includes('image/jpeg') || !adminImg.buf || adminImg.buf.length !== jpeg.length || adminImg.buf[0] !== 0xff || adminImg.buf[1] !== 0xd8) {
    throw new Error(`admin image raw mismatch status=${adminImg.status} type=${adminImg.contentType} len=${adminImg.buf && adminImg.buf.length}`);
  }
  const adminTr = await api(port, 'GET', `/api/job-artifacts/${transcriptArt.id}/raw`, undefined, adminRaw);
  const adminTrJson = adminTr.buf ? JSON.parse(adminTr.buf.toString('utf8')) : null;
  if (adminTr.status !== 200 || !adminTr.contentType.includes('application/json') || !adminTrJson || adminTrJson.transcript !== '我想咨询优待证办理') throw new Error('admin transcript raw mismatch');
  const adminMissing = await api(port, 'GET', '/api/job-artifacts/00000000-0000-0000-0000-000000000000/raw', undefined, adminRaw);
  if (adminMissing.status !== 404) throw new Error(`admin missing artifact expected 404 got ${adminMissing.status}`);
  report.adminRaw = { unauth: adminNoAuth.status, image: { status: adminImg.status, type: adminImg.contentType, bytes: adminImg.buf.length }, transcript: { status: adminTr.status, type: adminTr.contentType }, missing: adminMissing.status };
  report.checks.adminRawProtected = true;

  // App raw API auth: owner 200, outsider 403, unauth 401
  const appNoAuth = await api(port, 'GET', `/api/app/v1/job-artifacts/${imageArt.id}/raw`, undefined, { raw: true });
  if (appNoAuth.status !== 401) throw new Error(`app raw unauth expected 401 got ${appNoAuth.status}`);
  const appOutsider = await api(port, 'GET', `/api/app/v1/job-artifacts/${imageArt.id}/raw`, undefined, { token: outsiderToken, raw: true });
  if (appOutsider.status !== 403) throw new Error(`app raw outsider expected 403 got ${appOutsider.status}`);
  const appOwnerImg = await api(port, 'GET', `/api/app/v1/job-artifacts/${imageArt.id}/raw`, undefined, { token: ownerToken, raw: true });
  if (appOwnerImg.status !== 200 || !appOwnerImg.contentType.includes('image/jpeg') || !appOwnerImg.buf || appOwnerImg.buf.length !== jpeg.length || appOwnerImg.buf[0] !== 0xff || appOwnerImg.buf[1] !== 0xd8) {
    throw new Error(`app owner raw mismatch status=${appOwnerImg.status}`);
  }
  const appOwnerTr = await api(port, 'GET', `/api/app/v1/job-artifacts/${transcriptArt.id}/raw`, undefined, { token: ownerToken, raw: true });
  const appOwnerTrJson = appOwnerTr.buf ? JSON.parse(appOwnerTr.buf.toString('utf8')) : null;
  if (appOwnerTr.status !== 200 || !appOwnerTr.contentType.includes('application/json') || !appOwnerTrJson || appOwnerTrJson.transcript !== '我想咨询优待证办理') throw new Error('app owner transcript raw mismatch');
  report.appRaw = { unauth: appNoAuth.status, outsider: appOutsider.status, ownerImage: { status: appOwnerImg.status, type: appOwnerImg.contentType, bytes: appOwnerImg.buf.length }, ownerTranscript: { status: appOwnerTr.status, type: appOwnerTr.contentType } };
  report.checks.appRawProtected = true;

  // Approve real session -> completed, artifacts intact
  const approve = await api(port, 'POST', `/api/job-approvals/${pendingAp.id}/decide`, { decision: 'approved', note: 'evidence test complete' }, adminAuth);
  if (approve.status !== 200) throw new Error(`approve real session failed HTTP ${approve.status}`);
  const realDone = await waitSession(port, adminAuth, realId, 'completed');
  const artAfter = await api(port, 'GET', `/api/job-sessions/${realId}/artifacts`, undefined, adminAuth);
  if ((artAfter.data.artifacts || []).length !== 2) throw new Error('artifacts changed after completion');
  report.realSession = { id: realId, finalStatus: realDone.status, stepsDone: realDone.steps.filter((s) => s.status === 'done').length, artifacts: artAfter.data.artifacts.length };
  report.checks.realSessionCompleted = true;

  // Mock session must not fabricate image/transcript artifacts
  const startMock = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode: 'receptionist', params: { mock: true }, goal: 'mock 不伪造产物' }, adminAuth);
  if (startMock.status !== 200 || !startMock.data.session) throw new Error(`start mock session failed HTTP ${startMock.status}`);
  const mockId = startMock.data.session.id;
  const mockState = await waitSession(port, adminAuth, mockId, 'waiting_approval');
  const mockArts = await api(port, 'GET', `/api/job-sessions/${mockId}/artifacts`, undefined, adminAuth);
  const mockRows = (mockArts.data && mockArts.data.artifacts) || [];
  const mockDirExists = fs.existsSync(path.join(tmpDir, 'job-artifacts', mockId));
  if (mockRows.length !== 0 || mockDirExists) throw new Error(`mock session produced artifacts: rows=${mockRows.length} dir=${mockDirExists}`);
  await api(port, 'POST', `/api/job-sessions/${mockId}/cancel`, {}, adminAuth);
  report.mockSession = { id: mockId, statusBeforeCancel: mockState.status, artifacts: mockRows.length, artifactDirExists: mockDirExists };
  report.checks.mockNoFakeArtifacts = true;

  report.stubs = { companionHits, hubHits, visionDetectHits };
  report.checks.stubPathUsed = companionHits > 0 && hubHits > 0 && visionDetectHits > 0;
  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.logs = srv && srv.logs ? srv.logs.map((x) => String(x).trim()).filter(Boolean).slice(-30) : [];
} finally {
  const stopped = srv ? await stopServer(srv) : true;
  await Promise.all([closeStub(companionStub && companionStub.server), closeStub(hubStub && hubStub.server), closeStub(visionStub && visionStub.server)]);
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
