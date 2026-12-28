#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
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
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data, text };
}
async function loginAdmin(port, user) {
  const raw = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user.username, password: user.password }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await raw.json().catch(() => null);
  if (raw.status !== 200 || !data) throw new Error(`admin login failed ${user.username} HTTP ${raw.status}`);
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
let hubStub = null;
let snapshotPushes = 0;

try {
  hubStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/config' && req.method === 'POST') {
      const body = await readReqBody(req);
      snapshotPushes += 1;
      jsonResponse(res, 200, { ok: true, version: body.version });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: `hub stub no route ${u.pathname}` });
  });
  const port = await freePort();
  const admin = { username: 'admin', password: 'SkillMarketV2@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-skill-market-v2-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port,
    hubUrl: `http://127.0.0.1:${hubStub.port}`, hubToken: 'isolated-skill-market-v2-token',
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion',
    companionPort: 1, companionToken: '', sessionTtlHours: 1, admin,
    robots: [
      { sn: 'ISOLATEDMKT2A', name: '隔离技能V2设备1', ip: '127.0.0.1', sdkPort: 8800 },
      { sn: 'ISOLATEDMKT2B', name: '隔离技能V2设备2', ip: '127.0.0.1', sdkPort: 8800 },
    ],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  srv = await startServer(port, cfgPath, tmpDir);
  const auth = await loginAdmin(port, admin);
  report.isolated = { dataDir: path.basename(tmpDir), port, hubPort: hubStub.port };
  report.checks.serverHealth = true;

  const devResp = await api(port, 'GET', '/api/devices', undefined, auth);
  const devices = (devResp.data && devResp.data.devices) || [];
  expect(devices.length === 2, `seeded devices=${devices.length}`);
  const dev1 = devices[0];
  const dev2 = devices[1];
  report.devices = { dev1: { id: dev1.id, sn: dev1.sn }, dev2: { id: dev2.id, sn: dev2.sn } };

  // Create a read-only-lower role account (city_manager has skills:read but not skills:write)
  const mgrName = `skill_mgr_${crypto.randomBytes(3).toString('hex')}`;
  const mgrPass = 'Manager@2026';
  const createMgr = await api(port, 'POST', '/api/users', { username: mgrName, password: mgrPass, role: 'city_manager', displayName: '技能只读运营' }, auth);
  expect(createMgr.status === 200 && createMgr.data.ok === true, `create city_manager=${createMgr.status} ${JSON.stringify(createMgr.data)}`);
  const mgr = await loginAdmin(port, { username: mgrName, password: mgrPass });

  async function appLogin(label) {
    const r = await api(port, 'POST', '/api/app/v1/auth/login', { devOpenid: `mktv2-${label}-${Date.now()}`, nickname: `市场V2-${label}`, consent: true });
    if (r.status !== 200 || !r.data.token) throw new Error(`app login ${label} failed ${r.status}`);
    return r.data;
  }
  const owner = await appLogin('owner');
  const family = await appLogin('family');
  const outsider = await appLogin('outsider');
  const staffA = await appLogin('staffA');
  const staffB = await appLogin('staffB');
  const staffOrgId = dev1.orgId || 1;
  for (const st of [staffA, staffB]) {
    const pr = await api(port, 'PATCH', `/api/app-users/${st.user.id}`, { role: 'staff', orgId: staffOrgId }, auth);
    expect(pr.status === 200 && pr.data.user && pr.data.user.role === 'staff', `promote ${st.user.nickname}=${pr.status}`);
  }
  for (const [user, relation] of [[owner, 'owner'], [family, 'family']]) {
    const code = await api(port, 'POST', `/api/devices/${dev1.id}/app-code`, { relation, purpose: 'invite', ttlSeconds: 600 }, auth);
    expect(code.status === 200, `app-code ${relation}=${code.status}`);
    const bind = await api(port, 'POST', '/api/app/v1/bind', { code: code.data.code.code }, { token: user.token });
    expect(bind.status === 200 && bind.data.relation === relation, `bind ${relation}=${bind.status}`);
  }
  report.checks.appAuthSetup = true;

  // 1) Default compatibility + baseline version history
  const cat0 = await api(port, 'GET', `/api/skill-market/catalog?deviceId=${dev1.id}`, undefined, auth);
  expect(cat0.status === 200 && cat0.data.catalog.length >= 26, `admin catalog=${cat0.status}`);
  const weather0 = cat0.data.catalog.find((x) => x.skillKey === 'get_weather');
  const policy0 = cat0.data.catalog.find((x) => x.skillKey === 'policy_lookup');
  expect(weather0 && policy0 && weather0.installed === true && weather0.enabled === true && weather0.version === '1.0.0', 'default catalog compatibility');
  const baseline = {
    version: weather0.version, changelog: weather0.changelog || '', compatibility: weather0.compatibility || '',
    category: weather0.category || '', icon: weather0.icon || '',
  };
  const versionsAnon = await api(port, 'GET', '/api/skill-market/catalog/get_weather/versions');
  expect(versionsAnon.status === 401, `versions anon=${versionsAnon.status}`);
  const versions0 = await api(port, 'GET', '/api/skill-market/catalog/get_weather/versions', undefined, auth);
  expect(versions0.status === 200 && versions0.data.ok === true && Array.isArray(versions0.data.versions) && versions0.data.versions.length >= 1, `versions0=${versions0.status} ${JSON.stringify(versions0.data).slice(0, 300)}`);
  expect(versions0.data.versions.some((v) => v.version === '1.0.0' && v.action === 'seed'), `baseline version seed=${JSON.stringify(versions0.data.versions.slice(0, 2))}`);
  const versionsMissingSkill = await api(port, 'GET', '/api/skill-market/catalog/no_such_skill/versions', undefined, auth);
  expect(versionsMissingSkill.status === 404 && versionsMissingSkill.data.code === 'skill_not_found', `versions missing skill=${versionsMissingSkill.status}`);
  const appCat0 = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${dev1.id}`, undefined, { token: staffA.token });
  const appWeather0 = appCat0.data.catalog.find((x) => x.skillKey === 'get_weather');
  expect(appWeather0 && appWeather0.version === baseline.version && appWeather0.changelog === baseline.changelog && appWeather0.compatibility === baseline.compatibility, 'app catalog baseline version fields');
  report.details.baseline = { catalogCount: cat0.data.catalog.length, weather: { ...baseline, rating: weather0.rating }, initialVersions: versions0.data.versions.map((v) => ({ id: v.id, version: v.version, action: v.action, createdBy: v.createdBy })) };
  report.checks.defaultAndBaselineHistory = true;

  // 2) PATCH writes version history + App sees latest version/changelog
  const patch1 = await api(port, 'PATCH', '/api/skill-market/catalog/get_weather', {
    version: '2.0.0', changelog: '增加逐小时天气', compatibility: 'Alpha Mini / Companion 0.9.146', icon: '天', category: '气象服务',
  }, auth);
  expect(patch1.status === 200 && patch1.data.item.version === '2.0.0' && patch1.data.item.changelog === '增加逐小时天气' && patch1.data.item.compatibility.includes('0.9.146') && patch1.data.item.icon === '天' && patch1.data.item.category === '气象服务', `patch1=${patch1.status} ${JSON.stringify(patch1.data)}`);
  const patch2 = await api(port, 'PATCH', '/api/skill-market/catalog/get_weather', {
    version: '2.1.0', changelog: '增加台风预警说明', compatibility: 'Alpha Mini / Companion 0.9.147',
  }, auth);
  expect(patch2.status === 200 && patch2.data.item.version === '2.1.0' && patch2.data.item.changelog === '增加台风预警说明', `patch2=${patch2.status}`);
  const versions1 = await api(port, 'GET', '/api/skill-market/catalog/get_weather/versions', undefined, auth);
  const vlist1 = versions1.data.versions;
  expect(vlist1.length === versions0.data.versions.length + 2, `versions after 2 patches=${vlist1.length} base=${versions0.data.versions.length}`);
  expect(vlist1[0].version === '2.1.0' && vlist1[0].action === 'update' && vlist1[0].createdBy === 'admin' && vlist1[0].changelog === '增加台风预警说明', `newest version=${JSON.stringify(vlist1[0])}`);
  expect(vlist1.some((v) => v.version === '2.0.0' && v.action === 'update' && v.compatibility.includes('0.9.146')), 'history contains 2.0.0');
  expect(vlist1.some((v) => v.version === '1.0.0' && v.action === 'seed'), 'history retains baseline');
  const appCat1 = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${dev1.id}`, undefined, { token: staffA.token });
  const appWeather1 = appCat1.data.catalog.find((x) => x.skillKey === 'get_weather');
  expect(appWeather1.version === '2.1.0' && appWeather1.changelog === '增加台风预警说明' && appWeather1.compatibility.includes('0.9.147') && appWeather1.icon === '天' && appWeather1.category === '气象服务', `app latest fields=${JSON.stringify(appWeather1 && { version: appWeather1.version, changelog: appWeather1.changelog, compatibility: appWeather1.compatibility })}`);
  const appVersions = await api(port, 'GET', `/api/app/v1/skill-market/catalog/get_weather/versions?deviceId=${dev1.id}`, undefined, { token: staffA.token });
  expect(appVersions.status === 200 && appVersions.data.ok === true && appVersions.data.versions.some((v) => v.version === '2.0.0') && appVersions.data.current.version === '2.1.0', `app versions=${appVersions.status}`);
  const appVersionsOutsider = await api(port, 'GET', `/api/app/v1/skill-market/catalog/get_weather/versions?deviceId=${dev1.id}`, undefined, { token: outsider.token });
  expect(appVersionsOutsider.status === 403, `app versions outsider=${appVersionsOutsider.status}`);
  const appVersionsMissingDevice = await api(port, 'GET', '/api/app/v1/skill-market/catalog/get_weather/versions', undefined, { token: staffA.token });
  expect(appVersionsMissingDevice.status === 400 && appVersionsMissingDevice.data.code === 'device_required', `app versions missing device=${appVersionsMissingDevice.status}`);
  const auditUpdate = await api(port, 'GET', '/api/audit?action=skill.market.update&limit=20', undefined, auth);
  const updateLogs = (auditUpdate.data && auditUpdate.data.logs) || [];
  expect(updateLogs.some((l) => l.target === 'get_weather' && l.detail && l.detail.version === '2.0.0'), 'audit update 2.0.0');
  expect(updateLogs.some((l) => l.target === 'get_weather' && l.detail && l.detail.version === '2.1.0'), 'audit update 2.1.0');
  report.details.versionUpdates = {
    patch1: { version: patch1.data.item.version, changelog: patch1.data.item.changelog, compatibility: patch1.data.item.compatibility, icon: patch1.data.item.icon, category: patch1.data.item.category },
    patch2: { version: patch2.data.item.version, changelog: patch2.data.item.changelog, compatibility: patch2.data.item.compatibility },
    versionCount: vlist1.length,
    newest: { version: vlist1[0].version, action: vlist1[0].action, createdBy: vlist1[0].createdBy, createdByType: typeof vlist1[0].createdBy },
    appCatalog: { version: appWeather1.version, changelog: appWeather1.changelog, compatibility: appWeather1.compatibility },
    appVersionsStatus: appVersions.status, appVersionsOutsider: appVersionsOutsider.status, appVersionsMissingDevice: appVersionsMissingDevice.status,
    auditUpdateCount: updateLogs.length,
  };
  report.checks.patchWritesHistoryAndAppVisible = true;

  // 3) Rollback validation + rollback metadata restore + history + audit
  const rbAnon = await api(port, 'POST', '/api/skill-market/catalog/get_weather/rollback', { version: '1.0.0' });
  expect(rbAnon.status === 401, `rollback anon=${rbAnon.status}`);
  const rb403 = await api(port, 'POST', '/api/skill-market/catalog/get_weather/rollback', { version: '1.0.0' }, mgr);
  expect(rb403.status === 403, `rollback city_manager=${rb403.status}`);
  const rbMissingSkill = await api(port, 'POST', '/api/skill-market/catalog/no_such_skill/rollback', { version: '1.0.0' }, auth);
  expect(rbMissingSkill.status === 404 && rbMissingSkill.data.code === 'skill_not_found', `rollback missing skill=${rbMissingSkill.status}`);
  const rbNoBody = await api(port, 'POST', '/api/skill-market/catalog/get_weather/rollback', {}, auth);
  expect(rbNoBody.status === 400 && rbNoBody.data.code === 'invalid_version', `rollback missing version=${rbNoBody.status} ${JSON.stringify(rbNoBody.data)}`);
  const rbBadVersion = await api(port, 'POST', '/api/skill-market/catalog/get_weather/rollback', { version: 'bad version!' }, auth);
  expect(rbBadVersion.status === 400 && rbBadVersion.data.code === 'invalid_version', `rollback bad version=${rbBadVersion.status}`);
  const rbNotHistory = await api(port, 'POST', '/api/skill-market/catalog/get_weather/rollback', { version: '9.9.9' }, auth);
  expect(rbNotHistory.status === 404 && rbNotHistory.data.code === 'version_not_found', `rollback unknown history=${rbNotHistory.status} ${JSON.stringify(rbNotHistory.data)}`);
  const rbCurrent = await api(port, 'POST', '/api/skill-market/catalog/get_weather/rollback', { version: '2.1.0' }, auth);
  expect(rbCurrent.status === 409 && rbCurrent.data.code === 'already_current', `rollback current=${rbCurrent.status} ${JSON.stringify(rbCurrent.data)}`);
  const rbToBaseline = await api(port, 'POST', '/api/skill-market/catalog/get_weather/rollback', { version: '1.0.0' }, auth);
  expect(rbToBaseline.status === 200 && rbToBaseline.data.ok === true && rbToBaseline.data.item.version === '1.0.0' && rbToBaseline.data.rollback.from === '2.1.0' && rbToBaseline.data.rollback.to === '1.0.0', `rollback baseline=${rbToBaseline.status} ${JSON.stringify(rbToBaseline.data).slice(0, 500)}`);
  expect(rbToBaseline.data.item.changelog === baseline.changelog && rbToBaseline.data.item.compatibility === baseline.compatibility && rbToBaseline.data.item.category === baseline.category && rbToBaseline.data.item.icon === baseline.icon, `rollback metadata restore=${JSON.stringify({ got: rbToBaseline.data.item, baseline })}`);
  const versions2 = await api(port, 'GET', '/api/skill-market/catalog/get_weather/versions', undefined, auth);
  expect(versions2.data.versions[0].version === '1.0.0' && versions2.data.versions[0].action === 'rollback' && versions2.data.versions[0].createdBy === 'admin' && versions2.data.versions[0].snapshot.rollbackFrom === '2.1.0', `rollback history row=${JSON.stringify(versions2.data.versions[0])}`);
  const appCat2 = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${dev1.id}`, undefined, { token: staffA.token });
  const appWeather2 = appCat2.data.catalog.find((x) => x.skillKey === 'get_weather');
  expect(appWeather2.version === '1.0.0' && appWeather2.changelog === baseline.changelog && appWeather2.compatibility === baseline.compatibility && appWeather2.category === baseline.category && appWeather2.icon === baseline.icon, 'app catalog after rollback restore');
  const rbAgain = await api(port, 'POST', '/api/skill-market/catalog/get_weather/rollback', { version: '1.0.0' }, auth);
  expect(rbAgain.status === 409 && rbAgain.data.code === 'already_current', `rollback again current=${rbAgain.status}`);
  const rbTo2 = await api(port, 'POST', '/api/skill-market/catalog/get_weather/rollback', { version: '2.0.0' }, auth);
  expect(rbTo2.status === 200 && rbTo2.data.item.version === '2.0.0' && rbTo2.data.item.changelog === '增加逐小时天气' && rbTo2.data.item.compatibility.includes('0.9.146') && rbTo2.data.rollback.from === '1.0.0', `rollback 2.0.0=${rbTo2.status} ${JSON.stringify(rbTo2.data).slice(0, 400)}`);
  const appCat3 = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${dev1.id}`, undefined, { token: staffA.token });
  const appWeather3 = appCat3.data.catalog.find((x) => x.skillKey === 'get_weather');
  expect(appWeather3.version === '2.0.0' && appWeather3.changelog === '增加逐小时天气', 'app catalog after rollback 2.0.0');
  const auditRb = await api(port, 'GET', '/api/audit?action=skill.market.rollback&limit=20', undefined, auth);
  const rbLogs = (auditRb.data && auditRb.data.logs) || [];
  expect(rbLogs.length >= 2 && rbLogs.some((l) => l.target === 'get_weather' && l.detail && l.detail.from === '2.1.0' && l.detail.to === '1.0.0') && rbLogs.some((l) => l.target === 'get_weather' && l.detail && l.detail.from === '1.0.0' && l.detail.to === '2.0.0'), `audit rollback logs=${JSON.stringify(rbLogs.slice(0, 3).map((l) => l.detail))}`);
  report.details.rollback = {
    statuses: { anon: rbAnon.status, cityManager: rb403.status, missingSkill: rbMissingSkill.status, missingVersion: rbNoBody.status, badVersion: rbBadVersion.status, notHistory: rbNotHistory.status, current: rbCurrent.status, againCurrent: rbAgain.status },
    toBaseline: { status: rbToBaseline.status, item: { version: rbToBaseline.data.item.version, changelog: rbToBaseline.data.item.changelog, compatibility: rbToBaseline.data.item.compatibility, icon: rbToBaseline.data.item.icon, category: rbToBaseline.data.item.category }, rollback: rbToBaseline.data.rollback },
    historyNewest: { version: versions2.data.versions[0].version, action: versions2.data.versions[0].action, createdBy: versions2.data.versions[0].createdBy, snapshotRollbackFrom: versions2.data.versions[0].snapshot.rollbackFrom },
    appAfterBaseline: { version: appWeather2.version, changelog: appWeather2.changelog, compatibility: appWeather2.compatibility },
    to200: { status: rbTo2.status, version: rbTo2.data.item.version, changelog: rbTo2.data.item.changelog, rollback: rbTo2.data.rollback },
    appAfter200: { version: appWeather3.version, changelog: appWeather3.changelog },
    auditRollbackCount: rbLogs.length,
  };
  report.checks.rollbackValidationHistoryAndAudit = true;

  // 4) Ratings: create via App, aggregate visible, Admin list filters/validation
  const rateOwner = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/rating`, { rating: 5, comment: '准确及时' }, { token: staffA.token });
  expect(rateOwner.status === 200 && rateOwner.data.aggregate.count === 1 && rateOwner.data.aggregate.average === 5, `rate owner=${rateOwner.status} ${JSON.stringify(rateOwner.data)}`);
  const rateFamily = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/rating`, { rating: 3, comment: '一般' }, { token: staffB.token });
  expect(rateFamily.status === 200 && rateFamily.data.aggregate.count === 2 && rateFamily.data.aggregate.average === 4 && rateFamily.data.deviceAggregate.count === 2, `rate family=${rateFamily.status}`);
  const ratings0 = await api(port, 'GET', `/api/skill-market/ratings?skillKey=get_weather&deviceId=${dev1.id}`, undefined, auth);
  expect(ratings0.status === 200 && ratings0.data.ok === true && ratings0.data.ratings.length === 2 && ratings0.data.counts.visible === 2 && ratings0.data.counts.hidden === 0 && ratings0.data.counts.total === 2 && ratings0.data.aggregate.average === 4 && ratings0.data.aggregate.count === 2 && ratings0.data.deviceAggregate.count === 2, `ratings list=${ratings0.status} ${JSON.stringify(ratings0.data).slice(0, 600)}`);
  expect(ratings0.data.ratings.every((r) => r.status === 'visible' && r.hidden === false && r.skillKey === 'get_weather' && r.deviceId === dev1.id && r.appUserName && r.deviceName), 'ratings view fields');
  const ownerRow = ratings0.data.ratings.find((r) => r.rating === 5);
  const familyRow = ratings0.data.ratings.find((r) => r.rating === 3);
  expect(ownerRow && familyRow, 'ratings rows found');
  const ratingsAnon = await api(port, 'GET', '/api/skill-market/ratings?skillKey=get_weather');
  expect(ratingsAnon.status === 401, `ratings anon=${ratingsAnon.status}`);
  const ratingsBadStatus = await api(port, 'GET', '/api/skill-market/ratings?skillKey=get_weather&status=pending', undefined, auth);
  expect(ratingsBadStatus.status === 400 && ratingsBadStatus.data.code === 'invalid_status', `ratings bad status=${ratingsBadStatus.status}`);
  const ratingsBadDevice = await api(port, 'GET', '/api/skill-market/ratings?deviceId=abc', undefined, auth);
  expect(ratingsBadDevice.status === 400 && ratingsBadDevice.data.code === 'invalid_device', `ratings bad device=${ratingsBadDevice.status}`);
  const ratingsMissingDevice = await api(port, 'GET', '/api/skill-market/ratings?deviceId=999999', undefined, auth);
  expect(ratingsMissingDevice.status === 404 && ratingsMissingDevice.data.code === 'device_not_found', `ratings missing device=${ratingsMissingDevice.status}`);
  const ratingsMissingSkill = await api(port, 'GET', '/api/skill-market/ratings?skillKey=no_such_skill', undefined, auth);
  expect(ratingsMissingSkill.status === 404 && ratingsMissingSkill.data.code === 'skill_not_found', `ratings missing skill=${ratingsMissingSkill.status}`);
  const ratingsStatusAll = await api(port, 'GET', `/api/skill-market/ratings?skillKey=get_weather&status=all`, undefined, auth);
  expect(ratingsStatusAll.status === 200 && ratingsStatusAll.data.ratings.length === 2, 'ratings status=all');
  report.details.ratingsInitial = { count: ratings0.data.ratings.length, counts: ratings0.data.counts, aggregate: ratings0.data.aggregate, deviceAggregate: ratings0.data.deviceAggregate, ownerRatingId: ownerRow.id, familyRatingId: familyRow.id };
  report.checks.ratingsListAndValidation = true;

  // 5) Hide/restore/delete moderation changes aggregates + permissions + audit
  const hide403 = await api(port, 'POST', `/api/skill-market/ratings/${ownerRow.id}/hide`, {}, mgr);
  expect(hide403.status === 403, `hide city_manager=${hide403.status}`);
  const hideAnon = await api(port, 'POST', `/api/skill-market/ratings/${ownerRow.id}/hide`, {});
  expect(hideAnon.status === 401, `hide anon=${hideAnon.status}`);
  const hideBadId = await api(port, 'POST', '/api/skill-market/ratings/abc/hide', {}, auth);
  expect(hideBadId.status === 400 && hideBadId.data.code === 'invalid_rating_id', `hide bad id=${hideBadId.status}`);
  const hideMissing = await api(port, 'POST', '/api/skill-market/ratings/999999/hide', {}, auth);
  expect(hideMissing.status === 404 && hideMissing.data.code === 'rating_not_found', `hide missing=${hideMissing.status}`);
  const badAction = await api(port, 'POST', `/api/skill-market/ratings/${ownerRow.id}/promote`, {}, auth);
  expect(badAction.status === 400 && badAction.data.code === 'invalid_action', `bad action=${badAction.status}`);
  const hide1 = await api(port, 'POST', `/api/skill-market/ratings/${ownerRow.id}/hide`, {}, auth);
  expect(hide1.status === 200 && hide1.data.ok === true && hide1.data.changed === true && hide1.data.rating.status === 'hidden' && hide1.data.rating.hidden === true && hide1.data.rating.moderatedBy === 'admin' && hide1.data.aggregate.count === 1 && hide1.data.aggregate.average === 3 && hide1.data.deviceAggregate.count === 1, `hide1=${hide1.status} ${JSON.stringify(hide1.data)}`);
  const hideAgain = await api(port, 'POST', `/api/skill-market/ratings/${ownerRow.id}/hide`, {}, auth);
  expect(hideAgain.status === 200 && hideAgain.data.changed === false && hideAgain.data.aggregate.count === 1 && hideAgain.data.aggregate.average === 3, `hide idempotent=${hideAgain.status}`);
  const hiddenList = await api(port, 'GET', `/api/skill-market/ratings?skillKey=get_weather&status=hidden`, undefined, auth);
  expect(hiddenList.status === 200 && hiddenList.data.ratings.length === 1 && hiddenList.data.ratings[0].id === ownerRow.id && hiddenList.data.counts.hidden === 1 && hiddenList.data.counts.visible === 1, 'hidden status filter');
  const visibleList = await api(port, 'GET', `/api/skill-market/ratings?skillKey=get_weather&status=visible`, undefined, auth);
  expect(visibleList.status === 200 && visibleList.data.ratings.length === 1 && visibleList.data.ratings[0].id === familyRow.id, 'visible status filter');
  const appCatHidden = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${dev1.id}`, undefined, { token: staffA.token });
  const appWeathHidden = appCatHidden.data.catalog.find((x) => x.skillKey === 'get_weather');
  expect(appWeathHidden.rating.count === 1 && appWeathHidden.rating.average === 3 && appWeathHidden.deviceRating.count === 1 && appWeathHidden.deviceRating.average === 3, `app rating after hide=${JSON.stringify({ r: appWeathHidden.rating, d: appWeathHidden.deviceRating })}`);
  const adminCatHidden = await api(port, 'GET', `/api/skill-market/catalog?deviceId=${dev1.id}`, undefined, auth);
  const adminWeathHidden = adminCatHidden.data.catalog.find((x) => x.skillKey === 'get_weather');
  expect(adminWeathHidden.rating.count === 1 && adminWeathHidden.rating.average === 3, 'admin catalog rating after hide');

  // App update after hide is compatible -> resets hidden and becomes visible again
  const rateOwnerUpdate = await api(port, 'PUT', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/rating`, { rating: 4, comment: '更新评分' }, { token: staffA.token });
  expect(rateOwnerUpdate.status === 200 && rateOwnerUpdate.data.rating.updated === true && rateOwnerUpdate.data.rating.rating === 4 && rateOwnerUpdate.data.rating.status === 'visible' && rateOwnerUpdate.data.rating.hidden === false && rateOwnerUpdate.data.aggregate.count === 2 && rateOwnerUpdate.data.aggregate.average === 3.5 && rateOwnerUpdate.data.deviceAggregate.count === 2, `owner update after hide=${rateOwnerUpdate.status} ${JSON.stringify(rateOwnerUpdate.data)}`);

  // Hide family then restore
  const hideFamily = await api(port, 'POST', `/api/skill-market/ratings/${familyRow.id}/hide`, {}, auth);
  expect(hideFamily.status === 200 && hideFamily.data.changed === true && hideFamily.data.aggregate.count === 1 && hideFamily.data.aggregate.average === 4, `hide family=${hideFamily.status} ${JSON.stringify(hideFamily.data)}`);
  const restoreFamily = await api(port, 'POST', `/api/skill-market/ratings/${familyRow.id}/restore`, {}, auth);
  expect(restoreFamily.status === 200 && restoreFamily.data.changed === true && restoreFamily.data.rating.status === 'visible' && restoreFamily.data.rating.hidden === false && restoreFamily.data.aggregate.count === 2 && restoreFamily.data.aggregate.average === 3.5, `restore family=${restoreFamily.status} ${JSON.stringify(restoreFamily.data)}`);
  const restoreAgain = await api(port, 'POST', `/api/skill-market/ratings/${familyRow.id}/restore`, {}, auth);
  expect(restoreAgain.status === 200 && restoreAgain.data.changed === false && restoreAgain.data.aggregate.count === 2 && restoreAgain.data.aggregate.average === 3.5, 'restore idempotent');
  const appCatRestored = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${dev1.id}`, undefined, { token: staffA.token });
  const appWeathRestored = appCatRestored.data.catalog.find((x) => x.skillKey === 'get_weather');
  expect(appWeathRestored.rating.count === 2 && appWeathRestored.rating.average === 3.5, 'app rating after restore');

  // Delete family rating -> aggregate changes; repeat delete 404; restore deleted 404
  const delFamily = await api(port, 'POST', `/api/skill-market/ratings/${familyRow.id}/delete`, {}, auth);
  expect(delFamily.status === 200 && delFamily.data.deleted === true && delFamily.data.changed === true && delFamily.data.aggregate.count === 1 && delFamily.data.aggregate.average === 4 && delFamily.data.deviceAggregate.count === 1, `delete family=${delFamily.status} ${JSON.stringify(delFamily.data)}`);
  const delAgain = await api(port, 'POST', `/api/skill-market/ratings/${familyRow.id}/delete`, {}, auth);
  expect(delAgain.status === 404 && delAgain.data.code === 'rating_not_found', `delete again=${delAgain.status}`);
  const restoreDeleted = await api(port, 'POST', `/api/skill-market/ratings/${familyRow.id}/restore`, {}, auth);
  expect(restoreDeleted.status === 404 && restoreDeleted.data.code === 'rating_not_found', `restore deleted=${restoreDeleted.status}`);
  const appCatDeleted = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${dev1.id}`, undefined, { token: staffA.token });
  const appWeathDeleted = appCatDeleted.data.catalog.find((x) => x.skillKey === 'get_weather');
  expect(appWeathDeleted.rating.count === 1 && appWeathDeleted.rating.average === 4, 'app rating after delete');
  const ratingsFinal = await api(port, 'GET', `/api/skill-market/ratings?skillKey=get_weather&deviceId=${dev1.id}`, undefined, auth);
  expect(ratingsFinal.data.ratings.length === 1 && ratingsFinal.data.ratings[0].id === ownerRow.id && ratingsFinal.data.counts.total === 1 && ratingsFinal.data.aggregate.count === 1 && ratingsFinal.data.aggregate.average === 4, 'ratings final list');
  const auditHide = await api(port, 'GET', '/api/audit?action=skill.market.rating.hide&limit=20', undefined, auth);
  const auditRestore = await api(port, 'GET', '/api/audit?action=skill.market.rating.restore&limit=20', undefined, auth);
  const auditDelete = await api(port, 'GET', '/api/audit?action=skill.market.rating.delete&limit=20', undefined, auth);
  const hideLogs = (auditHide.data && auditHide.data.logs) || [];
  const restoreLogs = (auditRestore.data && auditRestore.data.logs) || [];
  const deleteLogs = (auditDelete.data && auditDelete.data.logs) || [];
  expect(hideLogs.some((l) => l.target === String(ownerRow.id) && l.detail && l.detail.skillKey === 'get_weather' && l.detail.changed === true), 'audit hide');
  expect(restoreLogs.some((l) => l.target === String(familyRow.id) && l.detail && l.detail.status === 'visible'), 'audit restore');
  expect(deleteLogs.some((l) => l.target === String(familyRow.id) && l.detail && l.detail.deleted === true), 'audit delete');
  report.details.ratingsModeration = {
    permissions: { hideAnon: hideAnon.status, hideCityManager: hide403.status, badId: hideBadId.status, missing: hideMissing.status, badAction: badAction.status },
    hide: { status: hide1.status, changed: hide1.data.changed, ratingStatus: hide1.data.rating.status, moderatedBy: hide1.data.rating.moderatedBy, aggregate: hide1.data.aggregate, deviceAggregate: hide1.data.deviceAggregate },
    hideAgain: { status: hideAgain.status, changed: hideAgain.data.changed },
    filters: { hiddenCount: hiddenList.data.ratings.length, visibleCount: visibleList.data.ratings.length, hiddenCounts: hiddenList.data.counts },
    appCatalogHidden: { rating: appWeathHidden.rating, deviceRating: appWeathHidden.deviceRating },
    appUpdateAfterHide: { status: rateOwnerUpdate.status, rating: rateOwnerUpdate.data.rating, aggregate: rateOwnerUpdate.data.aggregate },
    hideFamily: { changed: hideFamily.data.changed, aggregate: hideFamily.data.aggregate },
    restoreFamily: { changed: restoreFamily.data.changed, ratingStatus: restoreFamily.data.rating.status, aggregate: restoreFamily.data.aggregate },
    restoreAgain: { changed: restoreAgain.data.changed },
    deleteFamily: { deleted: delFamily.data.deleted, aggregate: delFamily.data.aggregate, deviceAggregate: delFamily.data.deviceAggregate },
    deleteAgain: delAgain.status, restoreDeleted: restoreDeleted.status,
    appCatalogAfterDelete: { rating: appWeathDeleted.rating },
    auditCounts: { hide: hideLogs.length, restore: restoreLogs.length, delete: deleteLogs.length },
  };
  report.checks.ratingsModerationAggregateAndAudit = true;

  // 6) Non-destructive defaults: catalog intact, default skills remain installed/enabled
  const catFinal = await api(port, 'GET', `/api/skill-market/catalog?deviceId=${dev1.id}`, undefined, auth);
  const weatherFinal = catFinal.data.catalog.find((x) => x.skillKey === 'get_weather');
  const policyFinal = catFinal.data.catalog.find((x) => x.skillKey === 'policy_lookup');
  expect(catFinal.status === 200 && catFinal.data.catalog.length >= 26 && weatherFinal && policyFinal, 'catalog final intact');
  expect(weatherFinal.installed === true && weatherFinal.enabled === true && policyFinal.installed === true && policyFinal.enabled === true, 'default skill states unchanged');
  expect(weatherFinal.version === '2.0.0' && weatherFinal.changelog === '增加逐小时天气', 'weather final metadata');
  report.details.nonDestructive = {
    catalogCount: catFinal.data.catalog.length,
    getWeather: { version: weatherFinal.version, changelog: weatherFinal.changelog, installed: weatherFinal.installed, enabled: weatherFinal.enabled, rating: weatherFinal.rating },
    policyLookup: { installed: policyFinal.installed, enabled: policyFinal.enabled },
    binarySkillInstall: 'N/A by design: skills are built-in/declarative service capabilities; no arbitrary binary/executable package installation API provided',
  };
  report.checks.nonDestructiveDefaultsAndBinaryBoundary = true;

  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.logs = srv && srv.logs ? srv.logs.map((x) => String(x).trim()).filter(Boolean).slice(-30) : [];
} finally {
  const stopped = srv ? await stopServer(srv) : true;
  await closeStub(hubStub && hubStub.server);
  let tempRemoved = false;
  try {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tempRemoved = !tmpDir || !fs.existsSync(tmpDir);
  } catch { tempRemoved = false; }
  report.cleanup = { serverStopped: stopped, hubStubClosed: true, tempDirRemoved: tempRemoved, tempDir: tmpDir ? path.basename(tmpDir) : '', snapshotPushes };
  if (!stopped || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
