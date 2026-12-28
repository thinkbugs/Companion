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
const hubSkills = require(path.join(root, 'hub', 'skills.js'));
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

let srv = null;
let tmpDir = '';
let hubStub = null;
let latestSnapshot = null;
let snapshotPushes = 0;

try {
  hubStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/config' && req.method === 'POST') {
      const body = await readReqBody(req);
      latestSnapshot = body;
      snapshotPushes += 1;
      jsonResponse(res, 200, { ok: true, version: body.version });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: `hub stub no route ${u.pathname}` });
  });
  const port = await freePort();
  const admin = { username: 'admin', password: 'SkillMarket@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-skill-market-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port,
    hubUrl: `http://127.0.0.1:${hubStub.port}`, hubToken: 'isolated-skill-market-token',
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion',
    companionPort: 1, companionToken: '', sessionTtlHours: 1, admin,
    robots: [
      { sn: 'ISOLATEDMARKET1', name: '隔离技能市场设备1', ip: '127.0.0.1', sdkPort: 8800 },
      { sn: 'ISOLATEDMARKET2', name: '隔离技能市场设备2', ip: '127.0.0.1', sdkPort: 8800 },
    ],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  srv = await startServer(port, cfgPath, tmpDir);
  const auth = await loginAdmin(port, cfg);
  report.isolated = { dataDir: path.basename(tmpDir), port, hubPort: hubStub.port };
  report.checks.serverHealth = true;

  const devResp = await api(port, 'GET', '/api/devices', undefined, auth);
  const devices = (devResp.data && devResp.data.devices) || [];
  expect(devices.length === 2, `seeded devices=${devices.length}`);
  const dev1 = devices[0];
  const dev2 = devices[1];
  const sn1 = dev1.sn;
  const sn2 = dev2.sn;
  report.devices = { dev1: { id: dev1.id, sn: sn1 }, dev2: { id: dev2.id, sn: sn2 } };

  // App users: owner(dev1), family(dev1), outsider(no bind)
  async function appLogin(label) {
    const r = await api(port, 'POST', '/api/app/v1/auth/login', { devOpenid: `skill-${label}-${Date.now()}`, nickname: `市场-${label}`, consent: true });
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

  // 1) Default catalog compatibility (Admin/App)
  const adminCatalogAnon = await api(port, 'GET', '/api/skill-market/catalog');
  expect(adminCatalogAnon.status === 401, `admin catalog anon=${adminCatalogAnon.status}`);
  const adminCat0 = await api(port, 'GET', `/api/skill-market/catalog?deviceId=${dev1.id}`, undefined, auth);
  expect(adminCat0.status === 200 && Array.isArray(adminCat0.data.catalog) && adminCat0.data.catalog.length >= 26, `admin catalog=${adminCat0.status} ${adminCat0.data && adminCat0.data.catalog && adminCat0.data.catalog.length}`);
  const weatherAdmin = adminCat0.data.catalog.find((x) => x.skillKey === 'get_weather');
  const policyAdmin = adminCat0.data.catalog.find((x) => x.skillKey === 'policy_lookup');
  expect(weatherAdmin && policyAdmin, 'builtin weather/policy catalog entries missing');
  expect(weatherAdmin.name === '天气查询' && weatherAdmin.version === '1.0.0' && weatherAdmin.source === 'builtin' && weatherAdmin.installed === true && weatherAdmin.enabled === true && weatherAdmin.globalEnabled === true && weatherAdmin.icon && weatherAdmin.iconLetter && Array.isArray(weatherAdmin.applicableDevices) && weatherAdmin.applicableDevices.length === 2, `weather catalog item=${JSON.stringify(weatherAdmin)}`);
  expect(weatherAdmin.rating && weatherAdmin.rating.average === null && weatherAdmin.rating.count === 0 && weatherAdmin.deviceRating && weatherAdmin.deviceRating.count === 0, 'rating initially empty/null');
  expect(weatherAdmin.description.length > 0 && Array.isArray(adminCat0.data.categories) && adminCat0.data.categories.length > 0, 'catalog description/categories');
  const appCatAnon = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${dev1.id}`);
  expect(appCatAnon.status === 401, `app catalog anon=${appCatAnon.status}`);
  const appCatMissing = await api(port, 'GET', '/api/app/v1/skill-market/catalog', undefined, { token: owner.token });
  expect(appCatMissing.status === 400 && appCatMissing.data.code === 'device_required', `app catalog missing device=${appCatMissing.status}`);
  const appCatOutsider = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${dev1.id}`, undefined, { token: outsider.token });
  expect(appCatOutsider.status === 403, `app catalog outsider=${appCatOutsider.status}`);
  const appCatMissingDev = await api(port, 'GET', '/api/app/v1/skill-market/catalog?deviceId=999999', undefined, { token: owner.token });
  expect(appCatMissingDev.status === 404, `app catalog missing device=${appCatMissingDev.status}`);
  const appCat0 = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${dev1.id}`, undefined, { token: owner.token });
  expect(appCat0.status === 200 && appCat0.data.deviceId === dev1.id && appCat0.data.relation === 'owner' && appCat0.data.catalog.length >= 26, `app catalog=${appCat0.status}`);
  const appWeather0 = appCat0.data.catalog.find((x) => x.skillKey === 'get_weather');
  expect(appWeather0 && appWeather0.installed === true && appWeather0.enabled === true && appWeather0.applicableDevices.length === 1 && appWeather0.applicableDevices[0].deviceId === dev1.id, `app catalog device scope=${JSON.stringify(appWeather0)}`);
  report.details.defaultCatalog = {
    adminCount: adminCat0.data.catalog.length,
    weather: { skillKey: weatherAdmin.skillKey, version: weatherAdmin.version, source: weatherAdmin.source, icon: weatherAdmin.icon, installed: weatherAdmin.installed, enabled: weatherAdmin.enabled, applicableDeviceIds: weatherAdmin.applicableDevices.map((d) => d.deviceId) },
    appDevicesInCatalog: appWeather0.applicableDevices,
  };
  report.checks.defaultCatalogCompat = true;

  // 2) Version update + registered skill catalog mapping
  const patchVer = await api(port, 'PATCH', '/api/skill-market/catalog/get_weather', {
    version: '1.2.0', changelog: '增加明日天气与缓存兜底', compatibility: 'Alpha Mini / Companion 0.9.144', icon: '天',
  }, auth);
  expect(patchVer.status === 200 && patchVer.data.item.version === '1.2.0' && patchVer.data.item.changelog.includes('明日天气') && patchVer.data.item.compatibility.includes('Companion') && patchVer.data.item.icon === '天', `version patch=${patchVer.status} ${JSON.stringify(patchVer.data)}`);
  const catVer = await api(port, 'GET', `/api/skill-market/catalog?deviceId=${dev1.id}`, undefined, auth);
  const weatherV = catVer.data.catalog.find((x) => x.skillKey === 'get_weather');
  expect(weatherV.version === '1.2.0' && weatherV.changelog.includes('缓存兜底'), 'version readback');
  const badVer = await api(port, 'PATCH', '/api/skill-market/catalog/get_weather', { version: 'bad version!' }, auth);
  expect(badVer.status === 400 && badVer.data.code === 'invalid_version', `bad version=${badVer.status}`);
  const missingVer = await api(port, 'PATCH', '/api/skill-market/catalog/no_such_skill', { version: '1.0.1' }, auth);
  expect(missingVer.status === 404, `missing update skill=${missingVer.status}`);
  const patchAnon = await api(port, 'PATCH', '/api/skill-market/catalog/get_weather', { version: '9.9.9' });
  expect(patchAnon.status === 401, `patch anon=${patchAnon.status}`);
  const auditVer = await api(port, 'GET', '/api/audit?action=skill.market.update&limit=20', undefined, auth);
  expect(((auditVer.data && auditVer.data.logs) || []).some((l) => l.target === 'get_weather' && l.detail.version === '1.2.0'), 'version audit');
  const custom = await api(port, 'POST', '/api/skills', {
    code: 'market_custom_skill', name: '市场注册技能', type: 'http', description: '用于市场目录测试的注册技能',
    category: '测试分类', expose: true, enabled: true, config: { url: 'http://127.0.0.1:1/skill', method: 'GET' },
  }, auth);
  expect(custom.status === 200, `custom skill create=${custom.status}`);
  const catCustom = await api(port, 'GET', `/api/skill-market/catalog?deviceId=${dev1.id}`, undefined, auth);
  const customItem = catCustom.data.catalog.find((x) => x.skillKey === 'market_custom_skill');
  expect(customItem && customItem.source === 'registered' && customItem.version === '1.0.0' && customItem.category === '测试分类', `custom catalog=${JSON.stringify(customItem)}`);
  report.details.versionAndCustom = { item: { version: weatherV.version, changelog: weatherV.changelog, compatibility: weatherV.compatibility, icon: weatherV.icon }, badVersion: badVer.status, missingSkill: missingVer.status, customItem: { skillKey: customItem.skillKey, source: customItem.source, category: customItem.category } };
  report.checks.versionUpdateAndRegisteredSkill = true;

  // 3) Admin disable/enable idempotent + snapshot/Hub tool filtering
  latestSnapshot = null;
  const dis1 = await api(port, 'POST', `/api/skill-market/devices/${dev1.id}/skills/get_weather/disable`, {}, auth);
  expect(dis1.status === 200 && dis1.data.state.installed === true && dis1.data.state.enabled === false && dis1.data.state.deviceEnabled === false && dis1.data.changed === true, `disable1=${dis1.status} ${JSON.stringify(dis1.data)}`);
  expect(dis1.data.hubSync && dis1.data.hubSync.ok === true && latestSnapshot, 'disable pushed snapshot');
  const snapDis = latestSnapshot;
  expect(snapDis.skillAvailability && snapDis.skillAvailability[sn1] && !snapDis.skillAvailability[sn1].enabled.includes('get_weather'), `snapshot availability disabled=${JSON.stringify(snapDis.skillAvailability && snapDis.skillAvailability[sn1])}`);
  expect(snapDis.skillAvailability[sn1].enabled.includes('welcome_guide') && snapDis.skillAvailability[sn1].enabled.includes('policy_lookup'), 'other skills still enabled');
  expect(snapDis.skillAvailability[sn2].enabled.includes('get_weather'), 'device2 still has get_weather');
  const tools1Dis = hubSkills.toTools(snapDis, sn1).map((t) => t.function.name);
  const tools2 = hubSkills.toTools(snapDis, sn2).map((t) => t.function.name);
  expect(!tools1Dis.includes('get_weather') && tools1Dis.includes('welcome_guide'), `hub tools dev1 disabled=${tools1Dis.length}`);
  expect(tools2.includes('get_weather'), 'hub tools dev2 includes get_weather');
  expect(hubSkills.byCode(snapDis, 'get_weather', sn1) === null && hubSkills.byCode(snapDis, 'get_weather', sn2) !== null, 'hub byCode device scoped');
  const runDis = await hubSkills.run({ getSnapshot: () => snapDis }, sn1, 'get_weather', { date: 'today' }, {});
  expect(runDis.ok === false && /技能不存在或未启用/.test(runDis.error), `hub run disabled=${JSON.stringify(runDis)}`);
  const dis2 = await api(port, 'POST', `/api/skill-market/devices/${dev1.id}/skills/get_weather/disable`, {}, auth);
  expect(dis2.status === 200 && dis2.data.state.enabled === false && dis2.data.changed === false, `disable2 idempotent=${dis2.status} changed=${dis2.data.changed}`);
  const en1 = await api(port, 'POST', `/api/skill-market/devices/${dev1.id}/skills/get_weather/enable`, {}, auth);
  expect(en1.status === 200 && en1.data.state.enabled === true && en1.data.state.deviceEnabled === true && en1.data.changed === true, 'enable1');
  const snapEn = latestSnapshot;
  expect(snapEn.skillAvailability[sn1].enabled.includes('get_weather'), 'snapshot re-enabled');
  const tools1En = hubSkills.toTools(snapEn, sn1).map((t) => t.function.name);
  expect(tools1En.includes('get_weather') && hubSkills.byCode(snapEn, 'get_weather', sn1) !== null, 'hub tools restored');
  const en2 = await api(port, 'POST', `/api/skill-market/devices/${dev1.id}/skills/get_weather/enable`, {}, auth);
  expect(en2.status === 200 && en2.data.state.enabled === true && en2.data.changed === false, 'enable2 idempotent');
  report.details.adminDisableEnable = {
    disable: { status: dis1.status, state: dis1.data.state, hubSync: dis1.data.hubSync, pushCount: snapshotPushes },
    snap1: { enabledCodes: snapDis.skillAvailability[sn1].enabled, toolsHasWeather: tools1Dis.includes('get_weather'), runError: runDis.error },
    disableAgain: { changed: dis2.data.changed },
    enable: { state: en1.data.state, changed: en1.data.changed },
    enableAgain: { changed: en2.data.changed },
    snap2ToolsHasWeather: tools1En.includes('get_weather'),
  };
  report.checks.adminDisableEnableHubTools = true;

  // 4) App uninstall/install idempotent + device dimension + 403/404/401
  const actionAnon = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/disable`);
  expect(actionAnon.status === 401, `app action anon=${actionAnon.status}`);
  const actionOutsider = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/disable`, {}, { token: outsider.token });
  expect(actionOutsider.status === 403, `app action outsider=${actionOutsider.status}`);
  const actionMissingSkill = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/no_such_skill/disable`, {}, { token: owner.token });
  expect(actionMissingSkill.status === 404, `app action missing skill=${actionMissingSkill.status}`);
  const un1 = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/uninstall`, {}, { token: owner.token });
  expect(un1.status === 200 && un1.data.state.installed === false && un1.data.state.enabled === false && un1.data.changed === true && un1.data.hubSync.ok === true, `app uninstall=${un1.status} ${JSON.stringify(un1.data)}`);
  const snapUn = latestSnapshot;
  expect(!snapUn.skillAvailability[sn1].enabled.includes('get_weather') && !snapUn.skillAvailability[sn1].installed.includes('get_weather'), 'snapshot uninstalled');
  expect(!hubSkills.toTools(snapUn, sn1).some((t) => t.function.name === 'get_weather') && hubSkills.byCode(snapUn, 'get_weather', sn1) === null, 'hub tools uninstalled');
  const un2 = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/uninstall`, {}, { token: owner.token });
  expect(un2.status === 200 && un2.data.state.installed === false && un2.data.changed === false, 'app uninstall idempotent');
  const enUn = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/enable`, {}, { token: owner.token });
  expect(enUn.status === 409 && enUn.data.code === 'skill_not_installed', `enable uninstalled=${enUn.status}`);
  const appCatUn = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${dev1.id}`, undefined, { token: owner.token });
  const wUn = appCatUn.data.catalog.find((x) => x.skillKey === 'get_weather');
  expect(wUn.installed === false && wUn.enabled === false, 'app catalog shows uninstalled');
  const appCatDev2 = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${dev2.id}`, undefined, { token: owner.token });
  expect(appCatDev2.status === 403, `owner catalog device2 403=${appCatDev2.status}`);
  const adminCatDev2 = await api(port, 'GET', `/api/skill-market/catalog?deviceId=${dev2.id}`, undefined, auth);
  expect(adminCatDev2.data.catalog.find((x) => x.skillKey === 'get_weather').installed === true, 'device2 unaffected by device1 uninstall');
  const in1 = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/install`, {}, { token: owner.token });
  expect(in1.status === 200 && in1.data.state.installed === true && in1.data.state.enabled === true && in1.data.changed === true && in1.data.hubSync.ok === true, `app install=${in1.status} ${JSON.stringify(in1.data)}`);
  const snapIn = latestSnapshot;
  expect(snapIn.skillAvailability[sn1].enabled.includes('get_weather') && hubSkills.toTools(snapIn, sn1).some((t) => t.function.name === 'get_weather'), 'snapshot restored on install');
  const in2 = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/install`, {}, { token: owner.token });
  expect(in2.status === 200 && in2.data.state.installed === true && in2.data.changed === false, 'app install idempotent');
  const appDis1 = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/disable`, {}, { token: family.token });
  expect(appDis1.status === 200 && appDis1.data.state.enabled === false && appDis1.data.changed === true, 'family disable');
  const appDis2 = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/disable`, {}, { token: family.token });
  expect(appDis2.status === 200 && appDis2.data.changed === false, 'disable idempotent');
  const appEn1 = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/enable`, {}, { token: family.token });
  expect(appEn1.status === 200 && appEn1.data.state.enabled === true && appEn1.data.changed === true, 'family enable');
  const appEn2 = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/enable`, {}, { token: family.token });
  expect(appEn2.status === 200 && appEn2.data.changed === false, 'enable idempotent');
  report.details.appInstall = {
    uninstall: { status: un1.status, state: un1.data.state, changed: un1.data.changed },
    uninstallAgain: { changed: un2.data.changed }, enableUninstalled: enUn.status,
    install: { status: in1.status, state: in1.data.state, changed: in1.data.changed },
    installAgain: { changed: in2.data.changed },
    familyDisable: { changed: appDis1.data.changed, again: appDis2.data.changed },
    familyEnable: { changed: appEn1.data.changed, again: appEn2.data.changed },
  };
  report.checks.appInstallUninstallIdempotent = true;

  // 5) Ratings: only installed, 1-5 validation, aggregate, duplicate update, permissions
  const rateAnon = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/rating`, { rating: 5 });
  expect(rateAnon.status === 401, `rate anon=${rateAnon.status}`);
  const rateOutsider = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/rating`, { rating: 5 }, { token: outsider.token });
  expect(rateOutsider.status === 403, `rate outsider=${rateOutsider.status}`);
  const rateBad = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/rating`, { rating: 6 }, { token: owner.token });
  expect(rateBad.status === 400 && rateBad.data.code === 'invalid_rating', `rate bad=${rateBad.status}`);
  const rateMissingSkill = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/no_such_skill/rating`, { rating: 5 }, { token: owner.token });
  expect(rateMissingSkill.status === 404, `rate missing skill=${rateMissingSkill.status}`);
  // rate on uninstalled skill -> 403
  const customUn = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/market_custom_skill/uninstall`, {}, { token: owner.token });
  expect(customUn.status === 200, 'uninstall custom for rating test');
  const rateUninstalled = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/market_custom_skill/rating`, { rating: 5 }, { token: owner.token });
  expect(rateUninstalled.status === 403 && rateUninstalled.data.code === 'skill_not_installed', `rate uninstalled=${rateUninstalled.status} ${JSON.stringify(rateUninstalled.data)}`);

  const rate1 = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/rating`, { rating: 5, comment: '很好用' }, { token: owner.token });
  expect(rate1.status === 200 && rate1.data.rating.rating === 5 && rate1.data.rating.updated === false && rate1.data.aggregate.count === 1 && rate1.data.aggregate.average === 5 && rate1.data.deviceAggregate.count === 1, `rate1=${rate1.status} ${JSON.stringify(rate1.data)}`);
  const rate2 = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/rating`, { rating: 3, comment: '一般' }, { token: owner.token });
  expect(rate2.status === 200 && rate2.data.rating.rating === 3 && rate2.data.rating.updated === true && rate2.data.rating.comment === '一般' && rate2.data.aggregate.count === 1 && rate2.data.aggregate.average === 3, `rate2 duplicate update=${JSON.stringify(rate2.data)}`);
  const rate3 = await api(port, 'POST', `/api/app/v1/skill-market/devices/${dev1.id}/skills/get_weather/rating`, { rating: 4, comment: '家人评分' }, { token: family.token });
  expect(rate3.status === 200 && rate3.data.rating.rating === 4 && rate3.data.aggregate.count === 2 && rate3.data.aggregate.average === 3.5 && rate3.data.deviceAggregate.count === 2 && rate3.data.deviceAggregate.average === 3.5, `rate3 aggregate=${JSON.stringify(rate3.data)}`);
  const catRated = await api(port, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${dev1.id}`, undefined, { token: owner.token });
  const wRated = catRated.data.catalog.find((x) => x.skillKey === 'get_weather');
  expect(wRated.rating.count === 2 && wRated.rating.average === 3.5 && wRated.deviceRating.count === 2 && wRated.deviceRating.average === 3.5, `catalog rating=${JSON.stringify(wRated.rating)} ${JSON.stringify(wRated.deviceRating)}`);
  const adminRated = await api(port, 'GET', `/api/skill-market/catalog?deviceId=${dev1.id}`, undefined, auth);
  const wAdminRated = adminRated.data.catalog.find((x) => x.skillKey === 'get_weather');
  expect(wAdminRated.rating.count === 2 && wAdminRated.rating.average === 3.5, 'admin catalog aggregate');
  const auditRate = await api(port, 'GET', '/api/audit?action=app.skill_market.rate&limit=20', undefined, auth);
  expect(((auditRate.data && auditRate.data.logs) || []).length >= 3, 'app rating audits');
  report.details.ratings = {
    first: { rating: rate1.data.rating, aggregate: rate1.data.aggregate },
    duplicate: { rating: rate2.data.rating, aggregate: rate2.data.aggregate },
    secondUser: { rating: rate3.data.rating, aggregate: rate3.data.aggregate, deviceAggregate: rate3.data.deviceAggregate },
    uninstalledStatus: rateUninstalled.status, invalidStatus: rateBad.status, outsiderStatus: rateOutsider.status,
  };
  report.checks.ratingsAggregateUpdateAndPermissions = true;

  // 6) Admin permission 401 + apply to device2 independent state
  const adminActionAnon = await api(port, 'POST', `/api/skill-market/devices/${dev1.id}/skills/get_weather/disable`, {});
  expect(adminActionAnon.status === 401, `admin action anon=${adminActionAnon.status}`);
  const adminMissingDev = await api(port, 'POST', '/api/skill-market/devices/999999/skills/get_weather/disable', {}, auth);
  expect(adminMissingDev.status === 404, `admin action missing dev=${adminMissingDev.status}`);
  const disDev2 = await api(port, 'POST', `/api/skill-market/devices/${dev2.id}/skills/policy_lookup/disable`, {}, auth);
  expect(disDev2.status === 200 && disDev2.data.state.enabled === false && latestSnapshot.skillAvailability[sn2].enabled.includes('get_weather') && !latestSnapshot.skillAvailability[sn2].enabled.includes('policy_lookup') && latestSnapshot.skillAvailability[sn1].enabled.includes('policy_lookup'), 'device2 disable isolated');
  report.checks.deviceDimensionIsolation = true;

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
  report.cleanup = { serverStopped: stopped, hubStubClosed: true, tempDirRemoved: tempRemoved, tempDir: path.basename(tmpDir), snapshotPushes };
  if (!stopped || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
