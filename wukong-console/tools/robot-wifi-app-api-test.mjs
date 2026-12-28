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
const SECRET_REPORT = 'ReportSecret#1234';
const SECRET_CONNECT = 'ConnectSecret#5678';
const SECRET_FAIL = 'WrongSecret#9012';
const SECRET_TIMEOUT = 'TimeoutSecret#3456';
const ALL_SECRETS = [SECRET_REPORT, SECRET_CONNECT, SECRET_FAIL, SECRET_TIMEOUT];
const report = {
  ok: false, status: 'FAIL', generatedAt: new Date().toISOString(),
  feature: '4.44 后台 Wi-Fi 在线配置 API + 设备状态上报（方案①，给小程序）',
  mode: 'isolated server + Companion Wi-Fi stub + 5 App identities + device API key; no real robot Wi-Fi switched',
  checks: {}, deviceReport: {}, status: {}, scan: {}, connect: {}, forget: {}, permissions: {}, secretChecks: {}, cleanup: {}, apiContract: {},
  limitations: [
    '隔离测试使用 Companion Wi-Fi stub，不切换真实机器人网络；真实 Companion 0.9.175/0.9.176 需主控真机验收。',
    '密码只在后端转发请求体中出现，不写入日志/审计/响应/DB；Companion 失败若回显密码会被响应替换为 [redacted]。',
    'App API 经现有 HTTPS 域名访问后台，后台通过现有 companion-direct/隧道 HTTP 访问 Companion；后台不直接扫码。',
    '仅修改 wukong-console，未公网部署，未改 App/小程序/P0_TODO。',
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
function startHttp(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(async (req, res) => { try { await handler(req, res); } catch (e) { try { jsonResponse(res, 500, { ok: false, error: e.message }); } catch { /* ignore */ } } });
    s.listen(0, '127.0.0.1', () => resolve({ server: s, port: s.address().port }));
  });
}
function closeStub(s) {
  return new Promise((resolve) => { if (!s) return resolve(); try { s.closeAllConnections && s.closeAllConnections(); } catch { /* ignore */ } s.close(() => resolve()); setTimeout(resolve, 800).unref(); });
}
async function api(port, method, pathname, body, auth = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth.cookie) headers.Cookie = auth.cookie;
  if (auth.csrf && !['GET', 'HEAD'].includes(method)) headers['x-csrf-token'] = auth.csrf;
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  if (auth.apiKey) headers['x-api-key'] = auth.apiKey;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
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
  if (raw.status !== 200 || !data) throw new Error(`admin login failed HTTP ${raw.status}`);
  const m = /wc_sid=([^;]+)/.exec(raw.headers.get('set-cookie') || '');
  if (!m) throw new Error('admin login missing cookie');
  return { cookie: `wc_sid=${m[1]}`, csrf: data.csrf };
}
async function waitHealth(port, child, logs) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`server exited code=${child.exitCode}: ${logs.join('').slice(-1200)}`);
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) }); if (r.status === 200) return; } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error(`health timeout: ${logs.join('').slice(-1200)}`);
}
async function stopChild(child) {
  if (!child || child.exitCode !== null) return true;
  const exited = new Promise((resolve) => child.once('exit', () => resolve(true)));
  try { child.kill('SIGTERM'); } catch { /* ignore */ }
  const done = await Promise.race([exited, sleep(3500).then(() => false)]);
  if (!done && child.exitCode === null) { try { child.kill('SIGKILL'); } catch { /* ignore */ } await Promise.race([exited, sleep(1500)]); }
  return child.exitCode !== null || child.killed;
}

let srv = null, companionStub = null, tmpDir = '', dbFile = '';
let statusMode = 'ok';
let scanMode = 'ok';
let connectMode = 'ok';
let forgetMode = 'ok';
const companionCalls = [];
const statusPayload = { ssid: 'LiveWiFi', ip: '10.0.0.2', connected: true, rssi: -40, linkSpeed: 866, frequency: 5180 };

function dbGet(sql, ...params) {
  const d = new DatabaseSync(dbFile);
  try { d.exec('PRAGMA busy_timeout = 3000'); return d.prepare(sql).get(...params) || null; } finally { try { d.close(); } catch { /* ignore */ } }
}
function dbRun(sql, ...params) {
  const d = new DatabaseSync(dbFile);
  try { d.exec('PRAGMA busy_timeout = 3000'); return d.prepare(sql).run(...params); } finally { try { d.close(); } catch { /* ignore */ } }
}

try {
  companionStub = await startHttp(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    const body = await readReqBody(req);
    if (u.pathname === '/api/health') { jsonResponse(res, 200, { ok: true, privacy: false, battery: 50, charging: false }); return; }
    if (u.pathname === '/api/wifi/status') {
      companionCalls.push({ action: 'status', mode: statusMode, at: Date.now() });
      if (statusMode === 'offline') { try { req.socket.destroy(); } catch { /* ignore */ } return; }
      if (statusMode === 'http500') { jsonResponse(res, 500, { ok: false, code: 'status_failed', error: 'status upstream failed' }); return; }
      jsonResponse(res, 200, { ok: true, ...statusPayload, password: SECRET_REPORT });
      return;
    }
    if (u.pathname === '/api/wifi/scan' && req.method === 'POST') {
      companionCalls.push({ action: 'scan', mode: scanMode, at: Date.now() });
      if (scanMode === 'permission') { jsonResponse(res, 403, { ok: false, code: 'wifi_permission_denied', error: '系统定位权限不足，无法扫描网络' }); return; }
      if (scanMode === 'timeout') { await sleep(2200); try { jsonResponse(res, 200, { ok: true, networks: [] }); } catch { /* ignore */ } return; }
      jsonResponse(res, 200, { ok: true, networks: [
        { ssid: 'HomeWiFi', signal: -48, security: 'WPA2', frequency: 2437, password: 'stub-leak' },
        { ssid: 'Station-5G', rssi: -65, security: 'WPA3', frequency: 5180 },
      ] });
      return;
    }
    if (u.pathname === '/api/wifi/connect' && req.method === 'POST') {
      companionCalls.push({
        action: 'connect', mode: connectMode, ssid: String(body.ssid || ''),
        hasPassword: typeof body.password === 'string' && body.password.length > 0,
        security: String(body.security || ''), hidden: body.hidden === true, at: Date.now(),
      });
      if (connectMode === 'timeout') { await sleep(2400); try { jsonResponse(res, 200, { ok: true, ssid: body.ssid, connected: true, ip: '192.168.9.9' }); } catch { /* ignore */ } return; }
      if (connectMode === 'wrong_password') {
        jsonResponse(res, 200, { ok: false, code: 'wrong_password', error: `密码错误（回显 ${body.password || ''}）` });
        return;
      }
      jsonResponse(res, 200, { ok: true, ssid: body.ssid, ip: '192.168.1.50', connected: true, rssi: -52, linkSpeed: 433, frequency: 2437, password: body.password || '' });
      return;
    }
    if (u.pathname === '/api/wifi/forget' && req.method === 'POST') {
      companionCalls.push({ action: 'forget', mode: forgetMode, ssid: String(body.ssid || ''), at: Date.now() });
      if (forgetMode === 'timeout') { await sleep(2200); try { jsonResponse(res, 200, { ok: true }); } catch { /* ignore */ } return; }
      if (forgetMode === 'fail') { jsonResponse(res, 409, { ok: false, code: 'forget_failed', error: '忘记网络失败，请稍后重试' }); return; }
      jsonResponse(res, 200, { ok: true, forgotten: true, message: '已忘记网络' });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: 'companion stub no route' });
  });

  const port = await freePort();
  const admin = { username: 'admin', password: 'WifiApi@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-wifi-api-'));
  dbFile = path.join(tmpDir, 'console.db');
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port,
    hubUrl: 'http://127.0.0.1:1', hubToken: 'wifi-test-hub-token',
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion',
    companionPort: companionStub.port, companionToken: '', sessionTtlHours: 1, admin,
    robots: [{ sn: 'ISOLATEDWIFI01', name: '隔离WiFi设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  const srvLogs = [];
  srv = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: {
      ...process.env, WC_DATA_DIR: tmpDir, WC_CONFIG_FILE: cfgPath,
      WC_DISABLE_HUB_SYNC: '1', WC_DISABLE_AICONTROL_SYNC: '1',
      WIFI_STATUS_TIMEOUT_MS: '1200', WIFI_SCAN_TIMEOUT_MS: '1200',
      WIFI_CONNECT_TIMEOUT_MS: '1400', WIFI_FORGET_TIMEOUT_MS: '1200',
      WC_PORT: String(port), WC_HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout.on('data', (c) => { srvLogs.push(String(c)); if (srvLogs.length > 500) srvLogs.shift(); });
  srv.stderr.on('data', (c) => { srvLogs.push(String(c)); if (srvLogs.length > 500) srvLogs.shift(); });
  await waitHealth(port, srv, srvLogs);
  const auth = await loginAdmin(port, admin);
  report.isolated = { port, companionPort: companionStub.port, dataDir: path.basename(tmpDir) };
  report.checks.setup = true;

  const devResp = await api(port, 'GET', '/api/devices', undefined, auth);
  const device = (devResp.data && devResp.data.devices || [])[0];
  if (!device) throw new Error('seeded device missing');
  const deviceId = Number(device.id);
  const orgId = Number(device.orgId || 1);
  const sn = device.sn;
  report.device = { id: deviceId, sn, orgId };

  // org B + identities
  const orgBResp = await api(port, 'POST', '/api/orgs', { name: 'WiFi隔离机构B', code: `WIFIB${Date.now().toString().slice(-7)}` }, auth);
  expect(orgBResp.status === 200 && orgBResp.data.id, `orgB=${orgBResp.status}`);
  const orgB = Number(orgBResp.data.id);
  async function appLogin(label) {
    const r = await api(port, 'POST', '/api/app/v1/auth/login', { devOpenid: `wifi-${label}-${Date.now()}`, nickname: `WiFi测试-${label}`, consent: true });
    expect(r.status === 200 && r.data.token && r.data.user, `app login ${label}=${r.status}`);
    return { token: r.data.token, userId: Number(r.data.user.id), label };
  }
  const owner = await appLogin('owner');
  const family = await appLogin('family');
  const visitor = await appLogin('visitor');
  const staffA = await appLogin('staffA');
  const staffB = await appLogin('staffB');
  const upA = await api(port, 'PATCH', `/api/app-users/${staffA.userId}`, { role: 'staff', orgId }, auth);
  expect(upA.status === 200 && upA.data.user.role === 'staff', `promote staffA=${upA.status}`);
  const upB = await api(port, 'PATCH', `/api/app-users/${staffB.userId}`, { role: 'staff', orgId: orgB }, auth);
  expect(upB.status === 200 && upB.data.user.role === 'staff', `promote staffB=${upB.status}`);
  async function bind(user, relation) {
    const iss = await api(port, 'POST', `/api/devices/${deviceId}/app-code`, { relation, ttlSeconds: 600, note: `wifi-${relation}` }, auth);
    expect(iss.status === 200 && iss.data.code && iss.data.code.code, `issue ${relation}=${iss.status}`);
    const b = await api(port, 'POST', '/api/app/v1/bind', { code: iss.data.code.code }, { token: user.token });
    expect(b.status === 200 && b.data.ok === true, `bind ${relation}=${b.status} ${JSON.stringify(b.data)}`);
  }
  await bind(owner, 'owner');
  await bind(family, 'family');
  await bind(visitor, 'visitor');

  const keyResp = await api(port, 'POST', '/api/api-keys', { name: 'wifi-report-device-key', scopes: ['devices:read', 'events:write'] }, auth);
  expect(keyResp.status === 200 && keyResp.data.secret, `api key=${keyResp.status}`);
  const devKey = keyResp.data.secret;
  const reportPath = `/robot/v1/devices/${encodeURIComponent(sn)}/wifi/report`;

  // ---------- device report ----------
  const noAuth = await api(port, 'POST', reportPath, { ssid: 'x', ip: '', connected: true });
  expect(noAuth.status === 401, `report no auth=${noAuth.status}`);
  const badConn = await api(port, 'POST', reportPath, { ssid: 'x', ip: '', connected: 'maybe' }, { apiKey: devKey });
  expect(badConn.status === 400 && badConn.data.code === 'invalid_connected', `bad connected=${badConn.status} ${JSON.stringify(badConn.data)}`);
  const badSrc = await api(port, 'POST', reportPath, { ssid: 'x', ip: '', connected: true, source: 'bogus' }, { apiKey: devKey });
  expect(badSrc.status === 400 && badSrc.data.code === 'invalid_source', `bad source=${badSrc.status}`);
  const badRssi = await api(port, 'POST', reportPath, { ssid: 'x', ip: '', connected: true, rssi: 'good' }, { apiKey: devKey });
  expect(badRssi.status === 400 && badRssi.data.code === 'invalid_rssi', `bad rssi=${badRssi.status}`);
  // device offline: report still stored
  dbRun('UPDATE device_state SET online = 0 WHERE device_id = ?', deviceId);
  const reportAt = 1797000000000;
  const reportResp = await api(port, 'POST', reportPath, {
    ssid: 'SiteWiFi', ip: '192.168.1.20', connected: true, rssi: -55, linkSpeed: 433,
    frequency: 2437, source: 'qr', at: reportAt, password: SECRET_REPORT,
  }, { apiKey: devKey });
  expect(reportResp.status === 200 && reportResp.data.ok === true && reportResp.data.reportedAt === reportAt && reportResp.data.wifi && reportResp.data.wifi.ssid === 'SiteWiFi' && reportResp.data.wifi.connected === true && reportResp.data.wifi.rssi === -55 && reportResp.data.wifi.linkSpeed === 433 && reportResp.data.wifi.frequency === 2437 && reportResp.data.wifi.source === 'qr' && !('password' in reportResp.data.wifi), `report=${reportResp.status} ${JSON.stringify(reportResp.data).slice(0, 400)}`);
  const dbRow = dbGet('SELECT * FROM device_wifi_state WHERE device_id = ?', deviceId);
  expect(dbRow && dbRow.ssid === 'SiteWiFi' && dbRow.ip === '192.168.1.20' && dbRow.connected === 1 && dbRow.rssi === -55 && dbRow.reported_at === reportAt && !('password' in dbRow), `db wifi row=${JSON.stringify(dbRow)}`);
  const reportAudit = await api(port, 'GET', '/api/audit?action=wifi.report&limit=20', undefined, auth);
  const raLogs = (reportAudit.data && reportAudit.data.logs) || [];
  expect(raLogs.some((l) => l.target === sn && l.detail && l.detail.ssid === 'SiteWiFi' && l.detail.connected === true && l.detail.source === 'qr'), 'wifi.report audit missing');
  const devList = await api(port, 'GET', '/api/app/v1/devices', undefined, { token: owner.token });
  const dv = (devList.data.devices || []).find((d) => d.id === deviceId);
  expect(dv && dv.wifi && dv.wifi.ssid === 'SiteWiFi' && dv.wifi.ip === '192.168.1.20' && dv.wifi.connected === true && dv.wifi.reportedAt === reportAt, `device dto wifi=${JSON.stringify(dv && dv.wifi)}`);
  report.deviceReport = { status: reportResp.status, stored: { ssid: dbRow.ssid, ip: dbRow.ip, connected: !!dbRow.connected, rssi: dbRow.rssi, linkSpeed: dbRow.link_speed, frequency: dbRow.frequency, source: dbRow.source, reportedAt: dbRow.reported_at }, offlineStored: true, auditLogs: raLogs.length, deviceDtoWifi: dv.wifi };
  report.checks.deviceReportAuthValidationStorageAudit = true;

  // ---------- permissions matrix ----------
  const wifiPaths = [
    ['GET', `/api/app/v1/devices/${deviceId}/wifi/status`],
    ['POST', `/api/app/v1/devices/${deviceId}/wifi/scan`, {}],
    ['POST', `/api/app/v1/devices/${deviceId}/wifi/connect`, { ssid: 'NoPerm', password: SECRET_FAIL }],
    ['POST', `/api/app/v1/devices/${deviceId}/wifi/forget`, { ssid: 'NoPerm' }],
  ];
  for (const [label, ident] of [['family', family], ['visitor', visitor]]) {
    for (const [method, p, b] of wifiPaths) {
      const r = await api(port, method, p, b, { token: ident.token });
      expect(r.status === 403 && r.data && r.data.ok === false && r.data.code === 'wifi_permission_denied' && r.data.error === '仅设备主人或服务站顾问可配置网络', `${label} ${method} ${p}=${r.status} ${JSON.stringify(r.data)}`);
      report.permissions[`${label}:${method}:${p.split('/').pop()}`] = { status: r.status, code: r.data.code, error: r.data.error };
    }
  }
  for (const [method, p, b] of wifiPaths) {
    const r = await api(port, method, p, b, { token: staffB.token });
    expect(r.status === 403, `cross-org staff ${method} ${p}=${r.status} ${JSON.stringify(r.data)}`);
    report.permissions[`staffB:${method}:${p.split('/').pop()}`] = { status: r.status, code: r.data && r.data.code, error: r.data && r.data.error };
  }
  // owner/staff allowed (status/scan at least; connect/forget tested below)
  const ownerStatus = await api(port, 'GET', `/api/app/v1/devices/${deviceId}/wifi/status`, undefined, { token: owner.token });
  expect(ownerStatus.status === 200, `owner status=${ownerStatus.status}`);
  const staffStatus = await api(port, 'GET', `/api/app/v1/devices/${deviceId}/wifi/status`, undefined, { token: staffA.token });
  expect(staffStatus.status === 200, `staff status=${staffStatus.status}`);
  report.permissions.ownerStatus = ownerStatus.status;
  report.permissions.staffAStatus = staffStatus.status;
  report.checks.permissionMatrix = true;

  // ---------- status live / fallback / empty ----------
  statusMode = 'ok';
  const stLive = await api(port, 'GET', `/api/app/v1/devices/${deviceId}/wifi/status`, undefined, { token: owner.token });
  expect(stLive.status === 200 && stLive.data.ok === true && stLive.data.companionReachable === true && stLive.data.source === 'live' && stLive.data.ssid === 'LiveWiFi' && stLive.data.wifi && stLive.data.wifi.ssid === 'LiveWiFi' && stLive.data.wifi.ip === '10.0.0.2' && stLive.data.wifi.connected === true && stLive.data.wifi.rssi === -40 && stLive.data.wifi.linkSpeed === 866 && stLive.data.wifi.frequency === 5180, `status live=${stLive.status} ${JSON.stringify(stLive.data).slice(0, 400)}`);
  statusMode = 'offline';
  const stFallback = await api(port, 'GET', `/api/app/v1/devices/${deviceId}/wifi/status`, undefined, { token: owner.token });
  expect(stFallback.status === 200 && stFallback.data.ok === true && stFallback.data.companionReachable === false && stFallback.data.source === 'reported' && stFallback.data.ssid === 'SiteWiFi' && stFallback.data.ip === '192.168.1.20' && stFallback.data.connected === true && stFallback.data.rssi === -55 && stFallback.data.reportedAt === reportAt && stFallback.data.wifi && stFallback.data.wifi.source === 'reported' && stFallback.data.wifi.reportedAt === reportAt, `status fallback=${stFallback.status} ${JSON.stringify(stFallback.data).slice(0, 400)}`);
  statusMode = 'ok';
  report.status = { live: { companionReachable: stLive.data.companionReachable, source: stLive.data.source, ssid: stLive.data.ssid, ip: stLive.data.ip, rssi: stLive.data.rssi }, fallback: { companionReachable: stFallback.data.companionReachable, source: stFallback.data.source, ssid: stFallback.data.ssid, ip: stFallback.data.ip, rssi: stFallback.data.rssi, reportedAt: stFallback.data.reportedAt } };
  report.checks.statusLiveAndReportedFallback = true;

  // ---------- scan proxy ----------
  scanMode = 'ok';
  const scanOk = await api(port, 'POST', `/api/app/v1/devices/${deviceId}/wifi/scan`, {}, { token: owner.token });
  expect(scanOk.status === 200 && scanOk.data.ok === true && scanOk.data.companionReachable === true && Array.isArray(scanOk.data.networks) && scanOk.data.networks.length === 2 && scanOk.data.networks[0].ssid === 'HomeWiFi' && scanOk.data.networks[0].rssi === -48 && scanOk.data.networks[0].security === 'WPA2' && scanOk.data.networks[1].ssid === 'Station-5G' && scanOk.data.networks[1].rssi === -65 && !JSON.stringify(scanOk.data).includes('stub-leak'), `scan ok=${scanOk.status} ${JSON.stringify(scanOk.data).slice(0, 400)}`);
  scanMode = 'permission';
  const scanPerm = await api(port, 'POST', `/api/app/v1/devices/${deviceId}/wifi/scan`, {}, { token: owner.token });
  expect(scanPerm.status === 403 && scanPerm.data.ok === false && scanPerm.data.code === 'wifi_permission_denied' && /权限/.test(scanPerm.data.error || ''), `scan permission=${scanPerm.status} ${JSON.stringify(scanPerm.data)}`);
  scanMode = 'timeout';
  const scanTimeout = await api(port, 'POST', `/api/app/v1/devices/${deviceId}/wifi/scan`, {}, { token: owner.token });
  expect(scanTimeout.status === 504 && scanTimeout.data.ok === false && scanTimeout.data.code === 'wifi_timeout' && /超时/.test(scanTimeout.data.error || ''), `scan timeout=${scanTimeout.status} ${JSON.stringify(scanTimeout.data)}`);
  scanMode = 'ok';
  const scanStaff = await api(port, 'POST', `/api/app/v1/devices/${deviceId}/wifi/scan`, {}, { token: staffA.token });
  expect(scanStaff.status === 200 && scanStaff.data.networks.length === 2, `scan staff=${scanStaff.status}`);
  report.scan = { ok: { status: scanOk.status, count: scanOk.data.count, networks: scanOk.data.networks }, permission: { status: scanPerm.status, code: scanPerm.data.code, error: scanPerm.data.error }, timeout: { status: scanTimeout.status, code: scanTimeout.data.code, error: scanTimeout.data.error }, staffStatus: scanStaff.status };
  report.checks.scanProxyAndErrorMapping = true;

  // ---------- connect proxy ----------
  connectMode = 'ok';
  const connectOk = await api(port, 'POST', `/api/app/v1/devices/${deviceId}/wifi/connect`, { ssid: 'NewWiFi', password: SECRET_CONNECT, security: 'WPA2', hidden: false }, { token: owner.token });
  expect(connectOk.status === 200 && connectOk.data.ok === true && connectOk.data.connected === true && connectOk.data.ssid === 'NewWiFi' && connectOk.data.ip === '192.168.1.50' && connectOk.data.wifi && connectOk.data.wifi.ssid === 'NewWiFi', `connect ok=${connectOk.status} ${JSON.stringify(connectOk.data).slice(0, 400)}`);
  expect(!connectOk.text.includes(SECRET_CONNECT), 'connect response leaked password');
  const lastConnectCall = [...companionCalls].reverse().find((c) => c.action === 'connect');
  expect(lastConnectCall && lastConnectCall.ssid === 'NewWiFi' && lastConnectCall.hasPassword === true && lastConnectCall.security === 'WPA2' && lastConnectCall.hidden === false, `companion connect args=${JSON.stringify({ ...lastConnectCall, password: undefined })}`);
  const cachedAfterConnect = dbGet('SELECT * FROM device_wifi_state WHERE device_id = ?', deviceId);
  expect(cachedAfterConnect && cachedAfterConnect.ssid === 'NewWiFi' && cachedAfterConnect.ip === '192.168.1.50' && cachedAfterConnect.connected === 1, `cache after connect=${JSON.stringify(cachedAfterConnect)}`);

  connectMode = 'wrong_password';
  const connectWrong = await api(port, 'POST', `/api/app/v1/devices/${deviceId}/wifi/connect`, { ssid: 'BadWiFi', password: SECRET_FAIL }, { token: owner.token });
  expect(connectWrong.status === 409 && connectWrong.data.ok === false && connectWrong.data.code === 'wrong_password' && /密码错误/.test(connectWrong.data.error || '') && !connectWrong.text.includes(SECRET_FAIL) && connectWrong.text.includes('[redacted]'), `connect wrong=${connectWrong.status} ${JSON.stringify(connectWrong.data)}`);
  const cachedAfterFail = dbGet('SELECT * FROM device_wifi_state WHERE device_id = ?', deviceId);
  expect(cachedAfterFail && cachedAfterFail.ssid === 'NewWiFi', 'failed connect must not overwrite cache');

  connectMode = 'timeout';
  const connectTimeout = await api(port, 'POST', `/api/app/v1/devices/${deviceId}/wifi/connect`, { ssid: 'SlowWiFi', password: SECRET_TIMEOUT }, { token: owner.token });
  expect(connectTimeout.status === 504 && connectTimeout.data.ok === false && connectTimeout.data.code === 'wifi_result_unknown' && connectTimeout.data.error === '连接结果暂未确认，请稍后刷新网络状态' && connectTimeout.data.retryable === true && String(connectTimeout.data.poll || '').endsWith('/wifi/status') && !connectTimeout.text.includes(SECRET_TIMEOUT), `connect timeout=${connectTimeout.status} ${JSON.stringify(connectTimeout.data)}`);
  const cachedAfterTimeout = dbGet('SELECT * FROM device_wifi_state WHERE device_id = ?', deviceId);
  expect(cachedAfterTimeout && cachedAfterTimeout.ssid === 'NewWiFi', 'timeout connect must not overwrite cache');
  connectMode = 'ok';
  const connectStaff = await api(port, 'POST', `/api/app/v1/devices/${deviceId}/wifi/connect`, { ssid: 'StaffWiFi', password: SECRET_CONNECT }, { token: staffA.token });
  expect(connectStaff.status === 200 && connectStaff.data.ssid === 'StaffWiFi', `connect staff=${connectStaff.status} ${JSON.stringify(connectStaff.data).slice(0, 200)}`);
  report.connect = {
    ok: { status: connectOk.status, ssid: connectOk.data.ssid, ip: connectOk.data.ip, cacheUpdated: true },
    wrongPassword: { status: connectWrong.status, code: connectWrong.data.code, error: connectWrong.data.error, redacted: connectWrong.text.includes('[redacted]') },
    timeoutUnknown: { status: connectTimeout.status, code: connectTimeout.data.code, error: connectTimeout.data.error, retryable: true, poll: connectTimeout.data.poll },
    staffStatus: connectStaff.status,
  };
  report.checks.connectProxyPasswordRedactionAndTimeoutUnknown = true;

  // ---------- forget proxy ----------
  const badForget = await api(port, 'POST', `/api/app/v1/devices/${deviceId}/wifi/forget`, { ssid: 123 }, { token: owner.token });
  expect(badForget.status === 400 && badForget.data.code === 'invalid_ssid', `forget invalid=${badForget.status}`);
  const forgetOk = await api(port, 'POST', `/api/app/v1/devices/${deviceId}/wifi/forget`, { ssid: 'NewWiFi' }, { token: owner.token });
  expect(forgetOk.status === 200 && forgetOk.data.ok === true && forgetOk.data.forgotten === true && forgetOk.data.companionReachable === true && forgetOk.data.ssid === 'NewWiFi', `forget ok=${forgetOk.status} ${JSON.stringify(forgetOk.data)}`);
  const clearedRow = dbGet('SELECT * FROM device_wifi_state WHERE device_id = ?', deviceId);
  expect(!clearedRow, 'forget success must clear report cache');
  statusMode = 'offline';
  const stEmpty = await api(port, 'GET', `/api/app/v1/devices/${deviceId}/wifi/status`, undefined, { token: owner.token });
  expect(stEmpty.status === 200 && stEmpty.data.ok === true && stEmpty.data.companionReachable === false && stEmpty.data.ssid === '' && stEmpty.data.ip === '' && stEmpty.data.connected === false && stEmpty.data.reportedAt === null && stEmpty.data.source === 'none', `empty status=${stEmpty.status} ${JSON.stringify(stEmpty.data)}`);
  statusMode = 'ok';
  forgetMode = 'fail';
  const forgetFail = await api(port, 'POST', `/api/app/v1/devices/${deviceId}/wifi/forget`, { ssid: 'NewWiFi' }, { token: owner.token });
  expect(forgetFail.status === 409 && forgetFail.data.ok === false && forgetFail.data.code === 'forget_failed' && /忘记网络失败/.test(forgetFail.data.error || ''), `forget fail=${forgetFail.status} ${JSON.stringify(forgetFail.data)}`);
  forgetMode = 'ok';
  report.forget = { ok: { status: forgetOk.status, forgotten: forgetOk.data.forgotten, cacheCleared: true }, emptyStatus: { companionReachable: stEmpty.data.companionReachable, ssid: stEmpty.data.ssid, connected: stEmpty.data.connected, reportedAt: stEmpty.data.reportedAt }, fail: { status: forgetFail.status, code: forgetFail.data.code } };
  report.checks.forgetProxyEmptyStateAndCacheClear = true;

  // ---------- password never in logs / audit / DB / responses ----------
  const auditAll = await api(port, 'GET', '/api/audit?limit=500', undefined, auth);
  const auditText = JSON.stringify((auditAll.data && auditAll.data.logs) || []);
  const dbBytes = fs.readFileSync(dbFile);
  const dbText = dbBytes.toString('utf8');
  const serverLogText = srvLogs.join('');
  const leaks = {};
  for (const secret of ALL_SECRETS) {
    leaks[secret.slice(0, 6)] = {
      audit: auditText.includes(secret),
      db: dbText.includes(secret),
      logs: serverLogText.includes(secret),
    };
    expect(!auditText.includes(secret), `secret leaked in audit: ${secret.slice(0, 6)}`);
    expect(!dbText.includes(secret), `secret leaked in DB file: ${secret.slice(0, 6)}`);
    expect(!serverLogText.includes(secret), `secret leaked in server logs: ${secret.slice(0, 6)}`);
  }
  const colNames = (() => { const d = new DatabaseSync(dbFile); try { return d.prepare('PRAGMA table_info(device_wifi_state)').all().map((x) => x.name); } finally { d.close(); } })();
  expect(!colNames.some((c) => /pass|secret|pwd/i.test(c)), `wifi state table has password-like column: ${colNames}`);
  report.secretChecks = { secretsChecked: 4, leaks, deviceWifiStateColumns: colNames, auditEntriesScanned: ((auditAll.data && auditAll.data.logs) || []).length };
  report.checks.secretsNeverLoggedStoredOrReturned = true;

  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.ok = false;
  report.status = 'FAIL';
} finally {
  const stopped = await stopChild(srv);
  await closeStub(companionStub && companionStub.server);
  let tempRemoved = false;
  try { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); tempRemoved = !tmpDir || !fs.existsSync(tmpDir); } catch { tempRemoved = false; }
  report.cleanup = { serverStopped: stopped, stubsClosed: true, tempDirRemoved: tempRemoved, tempDir: tmpDir ? path.basename(tmpDir) : '' };
  if (!stopped || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
report.apiContract = {
  deviceReport: 'POST /robot/v1/devices/:sn/wifi/report (device API Key) body {ssid, ip, connected, rssi?, linkSpeed?, frequency?, source?:qr|local|remote, at?} -> {ok:true, wifi:{ssid,ip,connected,rssi,linkSpeed,frequency,source,reportedAt,updatedAt}, reportedAt}；存 device_wifi_state（schema v27，无密码列），离线也存，审计 wifi.report（无密码）',
  status: 'GET /api/app/v1/devices/:id/wifi/status (owner / 同 org staff) -> 200 {ok:true, companionReachable:true, source:"live", wifi:{ssid,ip,connected,rssi,linkSpeed,frequency,security,hidden,source:"live",reportedAt:null}, ssid, ip, connected, rssi, linkSpeed, frequency}；不可达回退 {ok:true,companionReachable:false,source:"reported",wifi:{...,source:"reported",reportedAt}, ssid,ip,connected,rssi,linkSpeed,frequency,reportedAt}；无缓存 source:"none" 空状态',
  scan: 'POST /api/app/v1/devices/:id/wifi/scan -> 200 {ok:true,companionReachable:true,networks:[{ssid,bssid,security,rssi?,frequency?,hidden,connected?}],count}；Companion 权限错误透传 403 中文；超时 504 wifi_timeout；不可达 503 companion_unreachable',
  connect: 'POST /api/app/v1/devices/:id/wifi/connect {ssid,password?,security?,hidden?} -> 200 {ok:true,connected:true,companionReachable:true,ssid,ip,wifi:{...},message:"网络已连接"}；Companion 失败透传 409/4xx/5xx + 中文 error（回显密码脱敏 [redacted]）；超时/切换中无响应 504 {ok:false,code:"wifi_result_unknown",error:"连接结果暂未确认，请稍后刷新网络状态",retryable:true,poll:"/api/app/v1/devices/:id/wifi/status"}',
  forget: 'POST /api/app/v1/devices/:id/wifi/forget {ssid?} -> 200 {ok:true,companionReachable:true,forgotten:true,ssid,message?}；成功清除 report 缓存；失败透传中文错误',
  permission: '仅设备 owner 或同 org staff；family/visitor -> 403 {ok:false,code:"wifi_permission_denied",error:"仅设备主人或服务站顾问可配置网络"}；跨 org staff 经 deviceById 返回 403 未绑定该设备',
  deviceSummary: 'GET /api/app/v1/devices 与设备详情 device dto 增 wifi:{ssid,ip,connected,reportedAt}（来自最近 report/connect 缓存）',
  configTimeouts: { statusMs: 1200, scanMs: 1200, connectMs: 1400, forgetMs: 1200, note: '测试用 env 缩短；生产默认 status 5000/scan 15000/connect 25000/forget 10000' },
};
const text = JSON.stringify(report, null, 2);
if (OUT) { fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true }); fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8'); }
console.log(text);
if (!report.ok) process.exitCode = 1;
