#!/usr/bin/env node
// WiFi 配置页验证：本地 8801 真实登录/设备列表 + 本地契约代理模拟 WiFi API（后端路由未就绪时）。
// 临时设备/owner/staff/family/visitor；不触碰主设备与真实机器人；密码不打印、不写证据；精确清理。
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');
const qrcode = require('../utils/qrcode');
const wifiQr = require('../utils/wifi-qr');

const REAL_BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const PYTHON = process.env.PYTHON_BIN || 'C:\\temp\\vision-venv\\Scripts\\python.exe';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = path.join(SHOTS, 'jobs-wifi-evidence.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const consoleErrors = [];
const wifiCalls = [];
const connectLog = [];
const scanLog = [];
const forgetLog = [];

let tempDeviceId = 0;
let tempDeviceName = 'WiFi临时测试设备';
let tempDeviceSn = '';
let ownerToken = '';
let staffToken = '';
let familyToken = '';
let visitorToken = '';
let expectedConnectPassword = '';
let statusMode = '';
let scanMode = '';
let connectMode = '';
let forgetMode = '';
let statusCallCount = 0;
let unknownPollPending = false;
let unknownPollIndex = 0;
let unknownTargetSsid = '';
let currentWifi = { ssid: 'HomeWiFi', ip: '192.168.1.88', signal: -58, state: 'connected', connected: true, security: 'WPA2' };

function dbOpen() { return new DatabaseSync(path.join(ROOT, '..', 'wukong-console', 'data', 'console.db')); }
function check(name, ok, detail, errs) {
  const list = errs || [];
  results.push({ name, ok, detail: detail || '', consoleErrors: list });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}${list.length ? '  · consoleError=' + list[0] : ''}`);
}
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((resolve, reject) => setTimeout(() => reject(new Error('automator-timeout:' + (label || ''))), ms)),
  ]);
}
async function dataOf(page) {
  if (!page) return {};
  return (typeof page.data === 'function' ? await page.data() : page.data) || {};
}
async function appLogin(devOpenid, nickname) {
  const res = await fetch(REAL_BASE + '/api/app/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid, nickname, consent: true }),
  });
  const body = await res.json();
  if (!body.token || !body.user) throw new Error('dev login failed ' + res.status);
  return { token: body.token, user: body.user };
}
async function realApi(token, method, p, data) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(REAL_BASE + p, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
async function forwardReal(req, res, raw) {
  const headers = {};
  if (req.headers.authorization) headers.Authorization = req.headers.authorization;
  if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
  const fr = await fetch(REAL_BASE + req.url, {
    method: req.method, headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : raw,
  });
  const buf = Buffer.from(await fr.arrayBuffer());
  res.writeHead(fr.status, { 'Content-Type': fr.headers.get('content-type') || 'application/json' });
  res.end(buf);
}

function renderStatusForCurrent() {
  return {
    ok: true, deviceId: tempDeviceId, companionReachable: true, source: 'live', updatedAt: Date.now(),
    wifi: Object.assign({}, currentWifi),
  };
}
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;
    const method = req.method || 'GET';
    const sendJson = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
    try {
      const idPart = String(tempDeviceId);
      if (tempDeviceId && p === `/api/app/v1/devices/${idPart}/wifi/status` && method === 'GET') {
        statusCallCount += 1;
        wifiCalls.push('status:' + (statusMode || 'live'));
        if (statusMode === '403') { sendJson(403, { ok: false, code: 'wifi_permission_denied', error: '仅设备主人或同服务站顾问可配置 WiFi 网络' }); return; }
        if (statusMode === '502') { sendJson(502, { ok: false, code: 'wifi_status_unavailable', error: 'WiFi 状态读取失败（模拟 502）' }); return; }
        if (unknownPollPending) {
          unknownPollIndex += 1;
          if (unknownPollIndex <= 1) {
            sendJson(200, { ok: true, deviceId: tempDeviceId, companionReachable: true, source: 'live', updatedAt: Date.now(), wifi: { ssid: 'OldCached', ip: '10.0.0.5', signal: -70, state: 'disconnected', connected: false, security: 'WPA2' } });
            return;
          }
          unknownPollPending = false;
          currentWifi = { ssid: unknownTargetSsid, ip: '192.168.1.99', signal: -55, state: 'connected', connected: true, security: 'WPA2' };
          sendJson(200, renderStatusForCurrent());
          return;
        }
        if (statusMode === 'reported') {
          sendJson(200, { ok: true, deviceId: tempDeviceId, companionReachable: false, source: 'reported', updatedAt: Date.now() - 60000, wifi: { ssid: 'CachedWiFi', ip: '10.0.0.5', signal: 38, state: 'disconnected', connected: false, security: 'WPA2' } });
          return;
        }
        if (statusMode === 'empty') {
          sendJson(200, { ok: true, deviceId: tempDeviceId, companionReachable: true, source: 'live', updatedAt: Date.now(), wifi: { ssid: '', ip: '', signal: null, state: 'disconnected', connected: false } });
          return;
        }
        sendJson(200, renderStatusForCurrent());
        return;
      }
      if (tempDeviceId && p === `/api/app/v1/devices/${idPart}/wifi/scan` && method === 'POST') {
        scanLog.push(scanMode || 'ok');
        wifiCalls.push('scan:' + (scanMode || 'ok'));
        if (scanMode === '403') { sendJson(403, { ok: false, code: 'wifi_permission_denied', error: '仅设备主人或同服务站顾问可配置 WiFi 网络' }); return; }
        if (scanMode === '502') { sendJson(502, { ok: false, code: 'wifi_scan_failed', error: '扫描失败：机器人暂时不可达（模拟 502）' }); return; }
        sendJson(200, { ok: true, networks: [
          { ssid: 'HomeWiFi', signal: -52, security: 'WPA2' },
          { ssid: '老兵之家;5G', signal: -67, security: 'WPA2' },
          { ssid: 'OpenCafe', signal: -75, security: 'open' },
        ] });
        return;
      }
      if (tempDeviceId && p === `/api/app/v1/devices/${idPart}/wifi/connect` && method === 'POST') {
        let body = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch (e) { body = {}; }
        connectLog.push({
          ssid: body.ssid || '',
          security: body.security || '',
          hidden: body.hidden === true,
          passwordPresent: typeof body.password === 'string' && body.password.length > 0,
          passwordMatched: typeof body.password === 'string' && body.password === expectedConnectPassword,
        });
        wifiCalls.push('connect:' + (connectMode || 'ok'));
        if (connectMode === '403') { sendJson(403, { ok: false, code: 'wifi_permission_denied', error: '仅设备主人或同服务站顾问可配置 WiFi 网络' }); return; }
        if (connectMode === 'fail') { sendJson(400, { ok: false, code: 'wifi_auth_failed', error: '密码错误或认证失败，请检查后重试' }); return; }
        if (connectMode === 'unknown') {
          connectMode = '';
          unknownPollPending = true;
          unknownPollIndex = 0;
          unknownTargetSsid = body.ssid || '';
          sendJson(504, { ok: false, code: 'wifi_result_unknown', error: '连接结果未知，设备可能仍在连接' });
          return;
        }
        currentWifi = { ssid: body.ssid || '', ip: '192.168.2.66', signal: -49, state: 'connected', connected: true, security: body.security || 'WPA2' };
        sendJson(200, { ok: true, connected: true, status: 'connected', ssid: body.ssid || '' });
        return;
      }
      if (tempDeviceId && p === `/api/app/v1/devices/${idPart}/wifi/forget` && method === 'POST') {
        let body = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch (e) { body = {}; }
        forgetLog.push({ ssid: body.ssid || '', mode: forgetMode || 'ok' });
        wifiCalls.push('forget:' + (forgetMode || 'ok'));
        if (forgetMode === '502') { sendJson(502, { ok: false, code: 'wifi_forget_failed', error: '忘记网络失败（模拟 502）' }); return; }
        if (forgetMode === '403') { sendJson(403, { ok: false, code: 'wifi_permission_denied', error: '仅设备主人或同服务站顾问可配置 WiFi 网络' }); return; }
        currentWifi = { ssid: '', ip: '', signal: null, state: 'disconnected', connected: false, security: '' };
        sendJson(200, { ok: true });
        return;
      }
      // 控制页只读 fixture
      if (tempDeviceId && p === `/openapi/v1/devices/${idPart}/status` && method === 'GET') {
        sendJson(200, { ok: true, device: { id: tempDeviceId, sn: tempDeviceSn, name: tempDeviceName, online: true, battery: 80, charging: false, lastSeenAt: Date.now() - 2000, privacy: false, voicePaused: false, motionAllowed: true, companionOnline: true, music: { playing: false, title: '' } } });
        return;
      }
      if (tempDeviceId && p === `/openapi/v1/devices/${idPart}/music` && method === 'GET') { sendJson(200, { ok: true, music: { playing: false, title: '' } }); return; }
      if (tempDeviceId && p === `/api/app/v1/devices/${idPart}/voice` && method === 'GET') { sendJson(200, { ok: true, available: true, deviceId: tempDeviceId, voicePaused: false, speaking: false, muted: false, privacy: false, wake: true, realtime: false, version: 'fixture' }); return; }
      if (tempDeviceId && p === `/api/app/v1/devices/${idPart}/privacy/events` && method === 'GET') { sendJson(200, { ok: true, deviceId: tempDeviceId, privacy: false, count: 0, events: [] }); return; }
      await forwardReal(req, res, raw);
    } catch (e) {
      sendJson(502, { ok: false, error: '代理转发失败：' + e.message });
    }
  });
});

async function waitForData(mini, predicate, timeout, label) {
  const start = Date.now();
  let last = {};
  let lastPage = null;
  while (Date.now() - start < timeout) {
    try {
      const page = await withTimeout(mini.currentPage(), 2500, 'currentPage');
      const data = await withTimeout(dataOf(page), 2500, 'data');
      lastPage = page;
      last = data;
      if (predicate(data, page)) return { page, data };
    } catch (e) { /* transient */ }
    await sleep(260);
  }
  let page = lastPage;
  if (!page) { try { page = await withTimeout(mini.currentPage(), 2000, 'currentPage-end'); } catch (e) { page = null; } }
  return { page, data: last, timedOut: label || '' };
}
async function safeReLaunch(mini, url) {
  for (let i = 0; i < 2; i += 1) {
    try {
      await withTimeout(mini.reLaunch(url), 5000, 'reLaunch');
      await sleep(300);
      return true;
    } catch (e) {
      console.log('RELAUNCH-RETRY', url, e && e.message);
      await sleep(700);
    }
  }
  await sleep(500);
  return false;
}
async function hasEl(page, sel) {
  try { return !!(await withTimeout(page.$(sel), 3000, 'query')); } catch (e) { return false; }
}
async function rootText(mini) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const page = await withTimeout(mini.currentPage(), 1800, 'text-page');
      const el = await withTimeout(page.$('.page'), 1800, 'text-el');
      if (el) { const t = (await withTimeout(el.text(), 3000, 'text')) || ''; if (t) return t; }
    } catch (e) { /* transient */ }
    await sleep(250);
  }
  return '';
}
async function setInput(page, sel, value) {
  const el = await withTimeout(page.$(sel), 3000, 'input-el');
  if (!el) return false;
  if (typeof el.input === 'function') { try { await withTimeout(el.input(value), 3000, 'input'); return true; } catch (e) { /* fallback */ } }
  try { await withTimeout(el.trigger('input', { detail: { value } }), 3000, 'input-trigger'); return true; } catch (e) { return false; }
}
async function findElByText(mini, sel, text) {
  try {
    const page = await mini.currentPage();
    const list = await page.$$(sel);
    for (const el of list) {
      let t = ''; try { t = await el.text(); } catch (e) { t = ''; }
      if (String(t || '').indexOf(text) >= 0) return el;
    }
  } catch (e) { /* ignore */ }
  return null;
}
function parseWifiFields(payload) {
  if (!payload || payload.indexOf('WIFI:') !== 0) return null;
  const fields = {};
  let token = '';
  let i = 5;
  while (i < payload.length) {
    const ch = payload[i];
    if (ch === '\\' && i + 1 < payload.length) { token += payload[i + 1]; i += 2; continue; }
    if (ch === ';') {
      if (token) {
        const idx = token.indexOf(':');
        if (idx > 0) fields[token.slice(0, idx)] = token.slice(idx + 1);
      }
      token = '';
      i += 1;
      continue;
    }
    token += ch;
    i += 1;
  }
  return fields;
}
function decodeMatrixWithCv(matrix, expected) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wifi-qr-'));
  const matrixPath = path.join(tmpDir, 'matrix.json');
  const expectedPath = path.join(tmpDir, 'expected.json');
  const script = [
    'import json,sys,numpy as np,cv2',
    'd=json.load(open(sys.argv[1],encoding="utf-8"))',
    'e=json.load(open(sys.argv[2],encoding="utf-8"))',
    'm=np.array(d["modules"],dtype=np.uint8)',
    'scale=8; border=4; n=m.shape[0]',
    'img=np.ones((n*scale+2*border*scale,n*scale+2*border*scale),dtype=np.uint8)*255',
    'ys,xs=np.where(m==1)',
    'for r,c in zip(ys,xs):',
    '    y=(r+border)*scale; x=(c+border)*scale',
    '    img[y:y+scale,x:x+scale]=0',
    'decoded,pts,_=cv2.QRCodeDetector().detectAndDecode(img)',
    'fields={}; token=""; i=5',
    'if decoded.startswith("WIFI:"):',
    '    while i<len(decoded):',
    '        ch=decoded[i]',
    '        if ch=="\\\\" and i+1<len(decoded):',
    '            token+=decoded[i+1]; i+=2; continue',
    '        if ch==";":',
    '            if token and ":" in token:',
    '                k,v=token.split(":",1); fields[k]=v',
    '            token=""; i+=1; continue',
    '        token+=ch; i+=1',
    'match = bool(decoded) and fields.get("T")==e["type"] and fields.get("S")==e["ssid"] and fields.get("P", "")==e.get("password","") and fields.get("H")=="false"',
    'print(json.dumps({"decoded":bool(decoded),"payloadLength":len(decoded),"fieldsMatch":bool(match),"wifiPrefix":decoded.startswith("WIFI:")}))',
  ].join('\n');
  fs.writeFileSync(matrixPath, JSON.stringify({ modules: matrix }), 'utf8');
  fs.writeFileSync(expectedPath, JSON.stringify(expected), 'utf8');
  const out = spawnSync(PYTHON, ['-c', script, matrixPath, expectedPath], { encoding: 'utf8' });
  let parsed = { decoded: false, payloadLength: 0, fieldsMatch: false, wifiPrefix: false, error: (out.stderr || '').slice(0, 200) };
  try { parsed = JSON.parse(String(out.stdout || '').trim().split('\n').pop()); } catch (e) { /* keep error */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  return parsed;
}

let cleanupContext = null;
function cleanupPrecise() {
  if (!cleanupContext || cleanupContext.done) return null;
  cleanupContext.done = true;
  const { ownerId, staffId, familyId, visitorId, deviceId, baselineSessions, baselineJobSessions } = cleanupContext;
  const cdb = dbOpen();
  const del = (sql, ...args) => Number(cdb.prepare(sql).run(...args).changes || 0);
  const changes = {};
  changes.auditLogs = del('DELETE FROM audit_logs WHERE app_user_id IN (?,?,?,?)', ownerId, staffId, familyId, visitorId);
  changes.members = del('DELETE FROM app_device_members WHERE device_id = ?', deviceId);
  changes.sessions = del('DELETE FROM app_sessions WHERE user_id IN (?,?,?,?)', ownerId, staffId, familyId, visitorId);
  changes.users = del('DELETE FROM app_users WHERE id IN (?,?,?,?)', ownerId, staffId, familyId, visitorId);
  changes.device = del('DELETE FROM devices WHERE id = ?', deviceId);
  const verify = {
    deviceLeft: cdb.prepare('SELECT COUNT(*) n FROM devices WHERE id = ?').get(deviceId).n,
    usersLeft: cdb.prepare('SELECT COUNT(*) n FROM app_users WHERE id IN (?,?,?,?)').get(ownerId, staffId, familyId, visitorId).n,
    membersLeft: cdb.prepare('SELECT COUNT(*) n FROM app_device_members WHERE device_id = ?').get(deviceId).n,
    auditLeft: cdb.prepare('SELECT COUNT(*) n FROM audit_logs WHERE app_user_id IN (?,?,?,?)').get(ownerId, staffId, familyId, visitorId).n,
    sessionsLeft: cdb.prepare('SELECT COUNT(*) n FROM app_sessions WHERE user_id IN (?,?,?,?)').get(ownerId, staffId, familyId, visitorId).n,
    baselineSessions,
    sessionsTotal: cdb.prepare('SELECT COUNT(*) n FROM app_sessions').get().n,
    baselineJobSessions,
    jobSessionsTotal: cdb.prepare('SELECT COUNT(*) n FROM job_sessions').get().n,
    device1Intact: !!cdb.prepare('SELECT id FROM devices WHERE id = 1 AND deleted = 0').get(),
  };
  cdb.close();
  return { changes, verify };
}

function resetMockState() {
  statusMode = ''; scanMode = ''; connectMode = ''; forgetMode = '';
  unknownPollPending = false; unknownPollIndex = 0; unknownTargetSsid = '';
  currentWifi = { ssid: 'HomeWiFi', ip: '192.168.1.88', signal: -58, state: 'connected', connected: true, security: 'WPA2' };
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  // 纯编码器自测（WPA/WEP/nopass + 特殊字符转义），标准 OpenCV 解码
  const encCases = [
    { type: 'WPA', ssid: 'HomeWiFi', password: 'Pass-123456', security: 'WPA2', hidden: false },
    { type: 'WEP', ssid: 'OldRouter', password: 'wep12345', security: 'WEP', hidden: false },
    { type: 'nopass', ssid: 'OpenCafe', password: '', security: '开放', hidden: false },
    { type: 'WPA', ssid: '老兵之家;5G', password: 'p:a,s"s\\w;d', security: 'WPA', hidden: false },
  ];
  const encResults = [];
  for (const c of encCases) {
    const payload = wifiQr.buildWifiQrPayload({ ssid: c.ssid, password: c.password, security: c.security, hidden: c.hidden });
    const enc = qrcode.encode(payload);
    const dec = decodeMatrixWithCv(enc.modules, { type: c.type, ssid: c.ssid, password: c.password });
    encResults.push({ type: c.type, version: enc.version, mask: enc.mask, size: enc.size, bytes: Buffer.byteLength(payload), decoded: dec.decoded, fieldsMatch: dec.fieldsMatch, payloadLength: dec.payloadLength });
  }
  check('QR 编码器自测（WPA/WEP/nopass/特殊字符，OpenCV 反解）',
    encResults.every((x) => x.decoded && x.fieldsMatch) && encResults[3].version >= 4,
    encResults.map((x) => `${x.type}:v${x.version}/${x.decoded}/${x.fieldsMatch}`).join(' '));

  const ts = Date.now();
  tempDeviceSn = 'WIFIMINI-' + ts;
  const db = dbOpen();
  const baselineSessions = db.prepare('SELECT COUNT(*) n FROM app_sessions').get().n;
  const baselineJobSessions = db.prepare('SELECT COUNT(*) n FROM job_sessions').get().n;
  const ins = db.prepare('INSERT INTO devices (sn,name,org_id,deleted,created_at,protocol,settings,owner_type,activation_status) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(tempDeviceSn, tempDeviceName, 1, 0, ts, 'mini', '{}', 'org', 'active');
  tempDeviceId = Number(ins.lastInsertRowid);
  db.close();

  const owner = await appLogin('miniapp_wifi_owner_' + ts, 'WiFi主人');
  const staff = await appLogin('miniapp_wifi_staff_' + ts, 'WiFi顾问');
  const family = await appLogin('miniapp_wifi_family_' + ts, 'WiFi家人');
  const visitor = await appLogin('miniapp_wifi_visitor_' + ts, 'WiFi访客');
  ownerToken = owner.token; staffToken = staff.token; familyToken = family.token; visitorToken = visitor.token;
  const db2 = dbOpen();
  db2.prepare("UPDATE app_users SET role = 'staff', org_id = 1 WHERE id = ?").run(staff.user.id);
  db2.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(owner.user.id, tempDeviceId, 'owner', null, ts);
  db2.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(family.user.id, tempDeviceId, 'family', null, ts);
  db2.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(visitor.user.id, tempDeviceId, 'visitor', null, ts);
  db2.close();
  cleanupContext = { ownerId: owner.user.id, staffId: staff.user.id, familyId: family.user.id, visitorId: visitor.user.id, deviceId: tempDeviceId, baselineSessions, baselineJobSessions, done: false };
  check('setup 临时设备/用户', true, `device=${tempDeviceId} owner=${owner.user.id} staff=${staff.user.id} family=${family.user.id} visitor=${visitor.user.id}`);

  // 真实 8801 WiFi API 权限/只读状态（若本地路由可用）
  const wifiStatusPath = `/api/app/v1/devices/${tempDeviceId}/wifi/status`;
  const realUnauth = await realApi('', 'GET', wifiStatusPath);
  const realOwner = await realApi(owner.token, 'GET', wifiStatusPath);
  const realFamily = await realApi(family.token, 'GET', wifiStatusPath);
  const realVisitor = await realApi(visitor.token, 'GET', wifiStatusPath);
  const realStaff = await realApi(staff.token, 'GET', wifiStatusPath);
  const realApiChecks = {
    unauth: realUnauth.status,
    owner: realOwner.status,
    ownerCompanionReachable: realOwner.body.companionReachable,
    ownerSource: realOwner.body.source || '',
    family: realFamily.status,
    familyCode: realFamily.body.code || '',
    visitor: realVisitor.status,
    visitorCode: realVisitor.body.code || '',
    staff: realStaff.status,
  };
  check('真实 API WiFi status 鉴权/角色（owner/staff 200，family/visitor 403）',
    realUnauth.status === 401 && realOwner.status === 200 && realOwner.body.ok === true && !!realOwner.body.wifi &&
    realStaff.status === 200 && realStaff.body.ok === true &&
    realFamily.status === 403 && realFamily.body.code === 'wifi_permission_denied' &&
    realVisitor.status === 403 && realVisitor.body.code === 'wifi_permission_denied',
    JSON.stringify(realApiChecks));

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const proxyBase = 'http://127.0.0.1:' + port;

  let mini = await automator.connect({ wsEndpoint: WS });
  const bindMini = (m) => {
    m.on('console', (x) => { if (x && x.type === 'error') consoleErrors.push(String((x.args || []).join(' ')).slice(0, 220)); });
    m.on('exception', (x) => consoleErrors.push('EXCEPTION ' + JSON.stringify(x).slice(0, 220)));
  };
  bindMini(mini);
  try { await withTimeout(mini.mockWxMethod('showModal', { confirm: true, cancel: false }), 3000, 'mock'); } catch (e) { /* ignore */ }
  const reconnectMini = async () => {
    try { await withTimeout(mini.disconnect(), 2000, 'disconnect'); } catch (e) { /* ignore */ }
    await sleep(500);
    mini = await automator.connect({ wsEndpoint: WS });
    bindMini(mini);
    try { await withTimeout(mini.mockWxMethod('showModal', { confirm: true, cancel: false }), 3000, 'mock2'); } catch (e) { /* ignore */ }
  };
  const inject = async (token, user) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await withTimeout(mini.callWxMethod('setStorageSync', 'apiBase', proxyBase), 4000, 'base');
        await withTimeout(mini.callWxMethod('setStorageSync', 'appToken', token), 4000, 'token');
        await withTimeout(mini.callWxMethod('setStorageSync', 'appUser', user || null), 4000, 'user');
        await withTimeout(mini.callWxMethod('setStorageSync', 'deviceId', tempDeviceId), 4000, 'device');
        await withTimeout(mini.evaluate(function () {
          const app = getApp();
          app.globalData.user = wx.getStorageSync('appUser') || null;
          app.globalData.deviceId = Number(wx.getStorageSync('deviceId')) || 0;
          return true;
        }), 4000, 'eval');
        return;
      } catch (e) {
        console.log('INJECT-RETRY', e && e.message);
        await reconnectMini();
      }
    }
  };
  const errsSince = (n) => consoleErrors.slice(n);
  const openWifi = async (waitReady) => {
    await safeReLaunch(mini, '/pages/wifi/index'); await sleep(900);
    return waitForData(mini, (x, p) => p && p.path === 'pages/wifi/index' && x.loading === false &&
      (waitReady ? (x.statusLoading === false && (!!x.statusInfo || !!x.statusError || x.forbidden)) : true), 18000, 'wifi-open');
  };
  let mark = consoleErrors.length;

  // ---------- A) owner 实时状态 / 入口 ----------
  resetMockState();
  await inject(owner.token, owner.user);
  // 控制页/我的入口
  await safeReLaunch(mini, '/pages/control/index'); await sleep(800);
  let r = await waitForData(mini, (x, p) => p && p.path === 'pages/control/index' && x.loading === false && !!x.device, 15000, 'owner-control');
  const controlWifiEntry = await hasEl(r.page, '#device-wifi-entry');
  check('owner 控制页显示网络设置入口', r.data.canWifi === true && controlWifiEntry, `canWifi=${r.data.canWifi} entry=${controlWifiEntry}`, errsSince(mark)); mark = consoleErrors.length;
  await safeReLaunch(mini, '/pages/mine/index'); await sleep(700);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/mine/index' && x.loading === false && !!x.user, 15000, 'owner-mine');
  const mineWifiEntry = await hasEl(r.page, '#mine-wifi');
  check('owner 我的页显示网络设置入口', mineWifiEntry && r.data.relation === 'owner', `entry=${mineWifiEntry} relation=${r.data.relation}`, errsSince(mark)); mark = consoleErrors.length;

  r = await openWifi(true);
  let d = r.data; let page = r.page; let txt = await rootText(mini);
  check('owner 当前网络实时状态卡',
    d.canManage === true && !d.forbidden && d.companionReachable === true && d.onlineDisabled === false && d.statusHasNetwork === true &&
    d.statusInfo.ssid === 'HomeWiFi' && d.statusInfo.ip === '192.168.1.88' && d.statusInfo.signalText === '-58 dBm' && d.statusInfo.signalQuality === '良好' &&
    d.statusInfo.stateText === '已连接' && d.statusInfo.stateTone === 'jade' && d.statusInfo.sourceText === '实时' && !!d.statusInfo.updatedText &&
    txt.indexOf('当前网络') >= 0 && txt.indexOf('HomeWiFi') >= 0 && txt.indexOf('192.168.1.88') >= 0 && txt.indexOf('数据来源：实时') >= 0,
    `ssid=${d.statusInfo && d.statusInfo.ssid} ip=${d.statusInfo && d.statusInfo.ip} sig=${d.statusInfo && d.statusInfo.signalText}/${d.statusInfo && d.statusInfo.signalQuality} state=${d.statusInfo && d.statusInfo.stateText} source=${d.statusInfo && d.statusInfo.sourceText}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- B) 扫描 / 选择 / 扫描失败重试 ----------
  let scanBtn = await page.$('#wifi-scan-btn');
  if (scanBtn) { try { await scanBtn.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.scanning === false && x.scanned === true && (x.networks || []).length === 3, 12000, 'scan-ok');
  d = r.data; page = r.page;
  const nets = d.networks || [];
  check('扫描附近 WiFi + 信号/加密显示',
    nets.length === 3 && nets[0].ssid === 'HomeWiFi' && nets[0].securityLabel === 'WPA2' && nets[0].secured === true &&
    nets[1].ssid === '老兵之家;5G' && nets[2].ssid === 'OpenCafe' && nets[2].securityValue === 'open' && nets[2].secured === false &&
    /dBm/.test(nets[0].signalText || ''),
    nets.map((n) => `${n.ssid}/${n.securityLabel}/${n.signalText}`).join(' | '), errsSince(mark)); mark = consoleErrors.length;
  const netRows = await page.$$('.wifi-net-row');
  if (netRows[1]) { try { await netRows[1].tap(); } catch (e) { /* ignore */ } }
  await sleep(400); d = await dataOf(await mini.currentPage()); page = await mini.currentPage();
  check('点击附近网络回填 SSID 与加密方式',
    d.ssid === '老兵之家;5G' && d.selectedSsid === '老兵之家;5G' && d.securityIndex === 2,
    `ssid="${d.ssid}" selected="${d.selectedSsid}" securityIndex=${d.securityIndex}`, errsSince(mark)); mark = consoleErrors.length;
  scanMode = '502';
  scanBtn = await page.$('#wifi-scan-btn'); if (scanBtn) { try { await scanBtn.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.scanning === false && /模拟 502/.test(x.scanError || ''), 10000, 'scan-502');
  d = r.data; page = r.page; txt = await rootText(mini);
  check('扫描 502 持久错误 + 重试入口',
    /扫描失败：机器人暂时不可达（模拟 502）/.test(d.scanError || '') && /wifi_scan_failed/.test(d.scanError || '') && txt.indexOf('重试') >= 0,
    `scanError="${d.scanError}"`, errsSince(mark)); mark = consoleErrors.length;
  scanMode = '';
  const retryScan = await findElByText(mini, '#wifi-online-card .wifi-retry-link', '重试');
  if (retryScan) { try { await retryScan.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.scanning === false && (x.networks || []).length === 3 && !x.scanError, 12000, 'scan-retry');
  check('扫描重试恢复', (r.data.networks || []).length === 3 && !r.data.scanError && scanLog.indexOf('502') >= 0, `count=${(r.data.networks || []).length} scanLog=${scanLog.join(',')}`, errsSince(mark)); mark = consoleErrors.length;
  page = r.page;

  // ---------- C) 连接成功 / 失败 / 未知态轮询 ----------
  const rows = await page.$$('.wifi-net-row');
  if (rows[0]) { try { await rows[0].tap(); } catch (e) { /* ignore */ } }
  await sleep(400); page = await mini.currentPage();
  await setInput(page, '#wifi-password-input', 'HomePass2026');
  expectedConnectPassword = 'HomePass2026';
  const connectBtn = await page.$('#wifi-connect-btn');
  if (connectBtn) { try { await connectBtn.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.connecting === false && /已连接：HomeWiFi/.test(x.connectNotice || '') && x.password === '' && x.statusInfo && x.statusInfo.ssid === 'HomeWiFi' && x.statusInfo.ip === '192.168.2.66', 15000, 'connect-ok');
  d = r.data; page = r.page; txt = await rootText(mini);
  const cLast = connectLog[connectLog.length - 1] || {};
  check('在线连接成功：载荷正确/密码清空/状态刷新/无泄漏',
    cLast.ssid === 'HomeWiFi' && cLast.security === 'WPA2' && cLast.hidden === false && cLast.passwordPresent === true && cLast.passwordMatched === true &&
    d.password === '' && /已连接：HomeWiFi/.test(d.connectNotice || '') && d.connectError === '' && d.statusInfo && d.statusInfo.ip === '192.168.2.66' &&
    txt.indexOf('HomePass2026') < 0 && JSON.stringify(d).indexOf('HomePass2026') < 0,
    `body=${JSON.stringify({ ssid: cLast.ssid, security: cLast.security, hidden: cLast.hidden, passwordPresent: cLast.passwordPresent, passwordMatched: cLast.passwordMatched })} notice="${d.connectNotice}" passwordLenAfter=${(d.password || '').length}`, errsSince(mark)); mark = consoleErrors.length;

  connectMode = 'fail';
  await setInput(page, '#wifi-password-input', 'WrongPass123');
  expectedConnectPassword = 'WrongPass123';
  const connectBtn2 = await page.$('#wifi-connect-btn'); if (connectBtn2) { try { await connectBtn2.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.connecting === false && /密码错误或认证失败/.test(x.connectError || '') && x.password === '', 12000, 'connect-fail');
  d = r.data; txt = await rootText(mini);
  check('在线连接失败：显示后端中文原因 + 密码清空',
    /密码错误或认证失败，请检查后重试/.test(d.connectError || '') && /wifi_auth_failed/.test(d.connectError || '') && d.password === '' &&
    txt.indexOf('密码错误或认证失败') >= 0 && txt.indexOf('WrongPass123') < 0 && JSON.stringify(d).indexOf('WrongPass123') < 0,
    `error="${d.connectError}" passwordLenAfter=${(d.password || '').length}`, errsSince(mark)); mark = consoleErrors.length;
  connectMode = '';

  statusCallCount = 0;
  connectMode = 'unknown';
  page = await mini.currentPage();
  await setInput(page, '#wifi-password-input', 'UnknownPass123');
  expectedConnectPassword = 'UnknownPass123';
  const connectBtn3 = await page.$('#wifi-connect-btn'); if (connectBtn3) { try { await connectBtn3.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.connectUnknown === true, 8000, 'connect-unknown');
  check('连接超时 wifi_result_unknown 进入轮询提示', r.data.connectUnknown === true && /连接结果未知/.test(r.data.connectNotice || '') && r.data.password === '',
    `unknown=${r.data.connectUnknown} notice="${r.data.connectNotice}"`, errsSince(mark)); mark = consoleErrors.length;
  r = await waitForData(mini, (x) => x.connectUnknown === false && /已连接：HomeWiFi/.test(x.connectNotice || '') && x.statusInfo && x.statusInfo.ssid === 'HomeWiFi' && x.statusInfo.ip === '192.168.1.99' && x.password === '', 15000, 'connect-unknown-result');
  d = r.data;
  check('wifi_result_unknown 轮询 status 后成功',
    d.connectUnknown === false && /已连接：HomeWiFi/.test(d.connectNotice || '') && d.statusInfo.ssid === 'HomeWiFi' && d.statusInfo.ip === '192.168.1.99' &&
    statusCallCount >= 2 && d.password === '',
    `statusCalls=${statusCallCount} notice="${d.connectNotice}" ip=${d.statusInfo && d.statusInfo.ip}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- D) 忘记网络失败重试 / 成功 ----------
  page = r.page;
  forgetMode = '502';
  const forgetLink = await page.$('#wifi-forget-link'); if (forgetLink) { try { await forgetLink.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.forgetting === false && /忘记网络失败/.test(x.forgetError || ''), 10000, 'forget-502');
  d = r.data; txt = await rootText(mini);
  check('忘记网络 502 持久错误 + 重试',
    /忘记网络失败（模拟 502）/.test(d.forgetError || '') && /wifi_forget_failed/.test(d.forgetError || '') && d.forgetRetrySsid === 'HomeWiFi' && txt.indexOf('重试') >= 0,
    `forgetError="${d.forgetError}" retrySsid=${d.forgetRetrySsid}`, errsSince(mark)); mark = consoleErrors.length;
  forgetMode = '';
  const forgetRetry = await findElByText(mini, '#wifi-status-card .wifi-retry-link', '重试');
  if (forgetRetry) { try { await forgetRetry.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.forgetting === false && !x.forgetError && /已忘记网络：HomeWiFi/.test(x.connectNotice || '') && x.statusHasNetwork === false, 12000, 'forget-retry');
  check('忘记网络重试成功', r.data.statusHasNetwork === false && !r.data.forgetError && /已忘记网络：HomeWiFi/.test(r.data.connectNotice || '') && forgetLog.some((x) => x.mode === 'ok' && x.ssid === 'HomeWiFi'),
    `forgetLog=${forgetLog.map((x) => x.mode + ':' + x.ssid).join(',')}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- E) 缓存态 / 空态 / 状态错误重试 ----------
  resetMockState();
  statusMode = 'reported';
  page = await mini.currentPage();
  let statusRefresh = await page.$('#wifi-status-card .wifi-link'); if (statusRefresh) { try { await statusRefresh.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.statusLoading === false && x.statusInfo && x.statusInfo.ssid === 'CachedWiFi' && x.companionReachable === false, 12000, 'status-reported');
  d = r.data; txt = await rootText(mini);
  const scanDisabled = await (async () => { try { const b = await r.page.$('#wifi-scan-btn'); return b ? await b.property('disabled') : null; } catch (e) { return null; } })();
  check('companionReachable=false 缓存态提示 + 在线配置禁用',
    d.statusInfo.ssid === 'CachedWiFi' && d.companionReachable === false && d.onlineDisabled === true && d.statusInfo.sourceText === '最近上报' &&
    d.statusInfo.stateText === '未连接' && d.statusInfo.ip === '10.0.0.5' &&
    txt.indexOf('机器人当前不可直连，以下为最近上报') >= 0 && txt.indexOf('数据来源：最近上报') >= 0 &&
    (scanDisabled === true || scanDisabled === 'true') && (await hasEl(r.page, '#wifi-qr-generate')),
    `source=${d.statusInfo && d.statusInfo.sourceText} companion=${d.companionReachable} onlineDisabled=${d.onlineDisabled} scanDisabled=${scanDisabled}`, errsSince(mark)); mark = consoleErrors.length;

  statusMode = 'empty';
  page = await mini.currentPage();
  statusRefresh = await page.$('#wifi-status-card .wifi-link'); if (statusRefresh) { try { await statusRefresh.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.statusLoading === false && x.statusInfo && x.statusHasNetwork === false, 12000, 'status-empty');
  txt = await rootText(mini);
  check('当前网络空态', r.data.statusHasNetwork === false && txt.indexOf('机器人尚未连接 Wi-Fi') >= 0 && r.data.statusError === '',
    `hasNetwork=${r.data.statusHasNetwork} emptyText=${txt.indexOf('机器人尚未连接 Wi-Fi') >= 0}`, errsSince(mark)); mark = consoleErrors.length;

  statusMode = '502';
  page = await mini.currentPage();
  statusRefresh = await page.$('#wifi-status-card .wifi-link'); if (statusRefresh) { try { await statusRefresh.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.statusLoading === false && /模拟 502/.test(x.statusError || ''), 12000, 'status-502');
  txt = await rootText(mini);
  check('状态读取 502 错误 + 重试', /WiFi 状态读取失败（模拟 502）/.test(r.data.statusError || '') && /wifi_status_unavailable/.test(r.data.statusError || '') && txt.indexOf('重试') >= 0,
    `statusError="${r.data.statusError}"`, errsSince(mark)); mark = consoleErrors.length;
  statusMode = '';
  const statusRetry = await findElByText(mini, '#wifi-status-card .wifi-error .wifi-retry-link', '重试');
  if (statusRetry) { try { await statusRetry.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.statusLoading === false && x.statusInfo && x.statusInfo.ssid === 'HomeWiFi' && !x.statusError, 12000, 'status-retry');
  check('状态 502 重试恢复', r.data.statusInfo.ssid === 'HomeWiFi' && !r.data.statusError, `ssid=${r.data.statusInfo && r.data.statusInfo.ssid}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- F) 无屏扫码二维码：生成/标准解码/倒计时/过期/成功关闭/onHide ----------
  page = r.page;
  const qrSsid = '老兵之家;5G';
  const qrPassword = 'p:a,s"s\\w;d';
  await setInput(page, '#wifi-ssid-input', qrSsid);
  await setInput(page, '#wifi-password-input', qrPassword);
  await sleep(300);
  page = await mini.currentPage();
  const qrBtn = await page.$('#wifi-qr-generate'); if (qrBtn) { try { await qrBtn.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.qrVisible === true && (x.qrMatrix || []).length > 0 && x.qrSize > 0 && !x.qrError, 12000, 'qr-gen');
  d = r.data; page = r.page; txt = await rootText(mini);
  const qrDec = decodeMatrixWithCv(d.qrMatrix, { type: 'WPA', ssid: qrSsid, password: qrPassword });
  const qrModuleOk = Array.isArray(d.qrMatrix) && d.qrMatrix.length === d.qrSize && d.qrMatrix.every((row) => Array.isArray(row) && row.length === d.qrSize && row.every((v) => v === 0 || v === 1));
  check('无屏扫码二维码生成 + OpenCV 标准反解 SSID/密码 + 转义',
    d.qrVisible === true && qrModuleOk && d.qrSsidText === qrSsid && (d.qrSecurityText === 'WPA2' || d.qrSecurityText === '自动判断') && d.qrRemainText === '02:00' &&
    qrDec.decoded === true && qrDec.fieldsMatch === true && qrDec.wifiPrefix === true &&
    txt.indexOf('请把手机屏幕对着机器人摄像头') >= 0 && txt.indexOf('云班长，配网/扫二维码') >= 0 &&
    txt.indexOf('二维码临时有效，成功后自动关闭') >= 0 && txt.indexOf(qrPassword) < 0,
    `size=${d.qrSize} modules=${d.qrMatrix && d.qrMatrix.length} visible=${d.qrVisible} moduleOk=${qrModuleOk} ssidText=${d.qrSsidText} secText=${d.qrSecurityText} remain=${d.qrRemainText} decoded=${qrDec.decoded} fieldsMatch=${qrDec.fieldsMatch} prefix=${qrDec.wifiPrefix} tip1=${txt.indexOf('请把手机屏幕对着机器人摄像头') >= 0} tip2=${txt.indexOf('云班长，配网/扫二维码') >= 0} tip3=${txt.indexOf('二维码临时有效，成功后自动关闭') >= 0} textLeak=${txt.indexOf(qrPassword) >= 0} rowIsArray=${Array.isArray((d.qrMatrix || [])[0])}`, errsSince(mark)); mark = consoleErrors.length;

  await sleep(1300);
  d = await dataOf(await mini.currentPage());
  const remainNum = Number(d.qrRemain);
  check('二维码 2 分钟倒计时递减', d.qrVisible === true && remainNum < 120 && remainNum >= 115 && /^01:\d\d$/.test(d.qrRemainText || ''),
    `remain=${d.qrRemain} text=${d.qrRemainText}`, errsSince(mark)); mark = consoleErrors.length;

  // 过期：模拟到期时间
  await withTimeout(mini.evaluate(function () {
    const pages = getCurrentPages();
    const cur = pages[pages.length - 1];
    cur._qrExpireAt = Date.now() - 100;
    return true;
  }), 3000, 'qr-expire-set');
  r = await waitForData(mini, (x) => x.qrVisible === false && /二维码已过期/.test(x.qrExpiredNotice || '') && x.password === '', 5000, 'qr-expire');
  check('二维码超时自动失效并清空密码', r.data.qrVisible === false && /二维码已过期/.test(r.data.qrExpiredNotice || '') && r.data.password === '' && (r.data.qrMatrix || []).length === 0,
    `visible=${r.data.qrVisible} notice="${r.data.qrExpiredNotice}" matrixLen=${(r.data.qrMatrix || []).length}`, errsSince(mark)); mark = consoleErrors.length;

  // 重新生成后在线连接成功 -> 二维码自动关闭
  page = await mini.currentPage();
  await setInput(page, '#wifi-ssid-input', 'HomeWiFi');
  await setInput(page, '#wifi-password-input', 'HomePass2026');
  expectedConnectPassword = 'HomePass2026';
  await sleep(300); page = await mini.currentPage();
  const qrBtn2 = await page.$('#wifi-qr-generate'); if (qrBtn2) { try { await qrBtn2.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.qrVisible === true && (x.qrMatrix || []).length > 0, 10000, 'qr-gen2');
  page = r.page;
  const connectBtn4 = await page.$('#wifi-connect-btn'); if (connectBtn4) { try { await connectBtn4.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.connecting === false && /已连接：HomeWiFi/.test(x.connectNotice || '') && x.qrVisible === false && x.qrMatrix.length === 0 && x.password === '', 15000, 'qr-close-connect');
  check('在线连接成功后二维码自动关闭并清空密码',
    r.data.qrVisible === false && (r.data.qrMatrix || []).length === 0 && r.data.password === '' && /已连接：HomeWiFi/.test(r.data.connectNotice || ''),
    `qrVisible=${r.data.qrVisible} passwordLen=${(r.data.password || '').length} notice="${r.data.connectNotice}"`, errsSince(mark)); mark = consoleErrors.length;

  // 已连接，刷新状态按钮
  page = await mini.currentPage();
  await setInput(page, '#wifi-ssid-input', 'HomeWiFi');
  await setInput(page, '#wifi-password-input', 'HomePass2026');
  await sleep(300); page = await mini.currentPage();
  const qrBtn3 = await page.$('#wifi-qr-generate'); if (qrBtn3) { try { await qrBtn3.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.qrVisible === true && (x.qrMatrix || []).length > 0, 10000, 'qr-gen3');
  const checkBtn = await findElByText(mini, 'button', '已连接，刷新状态');
  if (checkBtn) { try { await checkBtn.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.qrVisible === false && /已连接：HomeWiFi/.test(x.connectNotice || '') && x.qrChecking === false && x.password === '', 12000, 'qr-check-connected');
  check('二维码“已连接，刷新状态”检测成功并关闭', r.data.qrVisible === false && /已连接：HomeWiFi/.test(r.data.connectNotice || '') && r.data.password === '',
    `qrVisible=${r.data.qrVisible} notice="${r.data.connectNotice}"`, errsSince(mark)); mark = consoleErrors.length;

  // 重新生成后 onHide 自动清除
  page = await mini.currentPage();
  await setInput(page, '#wifi-ssid-input', 'HomeWiFi');
  await setInput(page, '#wifi-password-input', 'HomePass2026');
  await sleep(300); page = await mini.currentPage();
  const qrBtn4 = await page.$('#wifi-qr-generate'); if (qrBtn4) { try { await qrBtn4.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.qrVisible === true && (x.qrMatrix || []).length > 0, 10000, 'qr-gen4');
  const hideState = await withTimeout(mini.evaluate(function () {
    const pages = getCurrentPages();
    const cur = pages[pages.length - 1];
    if (cur && typeof cur.onHide === 'function') cur.onHide();
    return { qrVisible: !!(cur && cur.data && cur.data.qrVisible), qrMatrixLen: (cur && cur.data && cur.data.qrMatrix || []).length, passwordLen: ((cur && cur.data && cur.data.password) || '').length };
  }), 4000, 'qr-hide');
  check('onHide 自动失效二维码并清空密码', hideState.qrVisible === false && hideState.qrMatrixLen === 0 && hideState.passwordLen === 0,
    `qrVisible=${hideState.qrVisible} matrixLen=${hideState.qrMatrixLen} passwordLen=${hideState.passwordLen}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- G) 后端 403 无权限 ----------
  statusMode = '403';
  await openWifi(true);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/wifi/index' && x.forbidden === true && /wifi_permission_denied|仅设备主人/.test(x.forbiddenText || ''), 15000, 'owner-403');
  txt = await rootText(mini);
  check('后端 403 wifi_permission_denied 显示无权限说明',
    r.data.forbidden === true && /仅设备主人或同服务站顾问/.test(r.data.forbiddenText || '') && txt.indexOf('无权限配置网络') >= 0,
    `forbidden=${r.data.forbidden} text="${r.data.forbiddenText}"`, errsSince(mark)); mark = consoleErrors.length;
  resetMockState();

  // ---------- H) family 无权限 + 入口隐藏 ----------
  await reconnectMini();
  await inject(family.token, family.user);
  const familyCallsBefore = wifiCalls.length;
  r = await openWifi(false);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/wifi/index' && x.loading === false && x.forbidden === true, 15000, 'family-wifi');
  txt = await rootText(mini);
  check('family 进入配网页显示无权限且零 WiFi API 请求',
    r.data.forbidden === true && r.data.canManage === false && /仅设备主人或同服务站顾问可配置 WiFi 网络/.test(r.data.forbiddenText || '') &&
    txt.indexOf('无权限配置网络') >= 0 && wifiCalls.length === familyCallsBefore,
    `forbidden=${r.data.forbidden} callsDelta=${wifiCalls.length - familyCallsBefore} text="${r.data.forbiddenText}"`, errsSince(mark)); mark = consoleErrors.length;
  await safeReLaunch(mini, '/pages/control/index'); await sleep(700);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/control/index' && x.loading === false && !!x.device, 15000, 'family-control');
  check('family 控制页隐藏网络设置入口', r.data.canWifi === false && !(await hasEl(r.page, '#device-wifi-entry')), `canWifi=${r.data.canWifi}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- I) staff 同 org 可用 + 入口 ----------
  await inject(staff.token, staff.user);
  r = await openWifi(true);
  d = r.data; page = r.page; txt = await rootText(mini);
  check('staff 同 org 设备可进入网络设置并读取真实/契约状态',
    d.relation === 'staff' && d.canManage === true && !d.forbidden && d.statusInfo && d.statusInfo.ssid === 'HomeWiFi' &&
    txt.indexOf('服务站顾问') >= 0 && txt.indexOf('当前网络') >= 0,
    `relation=${d.relation} canManage=${d.canManage} ssid=${d.statusInfo && d.statusInfo.ssid}`, errsSince(mark)); mark = consoleErrors.length;
  scanBtn = await page.$('#wifi-scan-btn'); if (scanBtn) { try { await scanBtn.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.scanning === false && (x.networks || []).length === 3, 12000, 'staff-scan');
  check('staff 可扫描附近 WiFi', (r.data.networks || []).length === 3 && !r.data.scanError, `networks=${(r.data.networks || []).length}`, errsSince(mark)); mark = consoleErrors.length;
  await safeReLaunch(mini, '/pages/control/index'); await sleep(700);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/control/index' && x.loading === false && !!x.device, 15000, 'staff-control');
  check('staff 控制页显示网络设置入口', r.data.canWifi === true && (await hasEl(r.page, '#device-wifi-entry')), `canWifi=${r.data.canWifi}`, errsSince(mark)); mark = consoleErrors.length;

  check('全流程 console error 0', consoleErrors.length === 0, `total=${consoleErrors.length}${consoleErrors[0] ? ' first=' + consoleErrors[0] : ''}`);

  const evidence = {
    at: new Date().toISOString(),
    tempDevice: { id: tempDeviceId, sn: tempDeviceSn, name: tempDeviceName },
    users: { owner: owner.user.id, staff: staff.user.id, family: family.user.id, visitor: visitor.user.id },
    proxyPort: port,
    note: '本地后端 WiFi 路由未就绪时，由本地契约代理模拟 GET status / POST scan|connect|forget；设备列表/登录走真实 8801。密码不写入证据/日志，连接日志仅记录是否匹配与长度。',
    encoderSelfTest: encResults,
    qrUiDecode: { decoded: qrDec.decoded, payloadLength: qrDec.payloadLength, fieldsMatch: qrDec.fieldsMatch, wifiPrefix: qrDec.wifiPrefix },
    realApiChecks,
    wifiCalls,
    connectLog,
    scanLog,
    forgetLog,
    results,
    consoleErrors,
    screenshots: [],
    cleanup: null,
  };
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  // ---------- J) 截图（独立连接 + 冷却） ----------
  resetMockState();
  const shots = [
    { file: 'wifi-config-status.png', who: 'owner', scrollSel: '#wifi-status-card' },
    { file: 'wifi-config-scan.png', who: 'owner', scrollSel: '.wifi-net-list', doScan: true },
    { file: 'wifi-config-qr.png', who: 'owner', scrollSel: '.wifi-qr-panel', doQr: true },
    { file: 'wifi-config-forbidden.png', who: 'family', scrollSel: '' },
  ];
  const shotResults = [];
  let lastShot = 0;
  for (const s of shots) {
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt += 1) {
      const gap = Date.now() - lastShot;
      if (lastShot && gap < 8500) await sleep(8500 - gap);
      if (attempt) await sleep(8500);
      resetMockState();
      const who = s.who === 'family' ? family : owner;
      const m2 = await automator.connect({ wsEndpoint: WS });
      m2.on('console', (x) => { if (x && x.type === 'error') consoleErrors.push('SHOT ' + String((x.args || []).join(' ')).slice(0, 180)); });
      try {
        await m2.callWxMethod('setStorageSync', 'apiBase', proxyBase);
        await m2.callWxMethod('setStorageSync', 'appToken', who.token);
        await m2.callWxMethod('setStorageSync', 'appUser', who.user || null);
        await m2.callWxMethod('setStorageSync', 'deviceId', tempDeviceId);
        await m2.evaluate(function () {
          const app = getApp();
          app.globalData.user = wx.getStorageSync('appUser') || null;
          app.globalData.deviceId = Number(wx.getStorageSync('deviceId')) || 0;
          return true;
        });
        await m2.reLaunch('/pages/wifi/index');
        await waitForData(m2, (x, p) => p && p.path === 'pages/wifi/index' && x.loading === false &&
          (s.who === 'family' ? x.forbidden === true : (x.statusLoading === false && !!x.statusInfo && !x.forbidden)), 18000, 'shot-wifi');
        const pg = await m2.currentPage();
        if (s.doScan) {
          const b = await pg.$('#wifi-scan-btn');
          if (b) { try { await b.tap(); } catch (e) { /* ignore */ } }
          await waitForData(m2, (x) => x.scanning === false && (x.networks || []).length === 3, 12000, 'shot-scan');
        }
        if (s.doQr) {
          await setInput(pg, '#wifi-ssid-input', 'HomeWiFi');
          await setInput(pg, '#wifi-password-input', 'HomePass2026');
          await sleep(300);
          const b = await m2.currentPage();
          const g = await b.$('#wifi-qr-generate');
          if (g) { try { await g.tap(); } catch (e) { /* ignore */ } }
          await waitForData(m2, (x) => x.qrVisible === true && (x.qrMatrix || []).length > 0, 12000, 'shot-qr');
          await sleep(600);
        }
        if (s.scrollSel) {
          try { await m2.callWxMethod('pageScrollTo', { selector: s.scrollSel, duration: 0 }); await sleep(700); } catch (e) { /* ignore */ }
        } else {
          try { await m2.callWxMethod('pageScrollTo', { scrollTop: 0, duration: 0 }); await sleep(300); } catch (e) { /* ignore */ }
        }
        await m2.screenshot({ path: path.join(SHOTS, s.file) });
        ok = true;
        lastShot = Date.now();
      } catch (e) {
        console.log('SHOT-RETRY', s.file, e && e.message);
      } finally {
        try { await m2.disconnect(); } catch (e) { /* ignore */ }
      }
    }
    shotResults.push({ file: s.file, ok });
    results.push({ name: '截图 ' + s.file, ok, detail: s.file, consoleErrors: [] });
    console.log(`${ok ? 'PASS' : 'FAIL'}  截图 ${s.file}`);
  }
  evidence.screenshots = shotResults;
  evidence.results = results;
  evidence.consoleErrors = consoleErrors;
  try { server.close(); } catch (e) { /* ignore */ }
  evidence.cleanup = cleanupPrecise();
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));

  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  console.log('清理复核', JSON.stringify(evidence.cleanup && evidence.cleanup.verify));
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error('wifi test error:', e && e.message ? e.message : e);
  try { server.close(); } catch (x) { /* ignore */ }
  try { cleanupPrecise(); } catch (x) { /* ignore */ }
  process.exit(2);
});
