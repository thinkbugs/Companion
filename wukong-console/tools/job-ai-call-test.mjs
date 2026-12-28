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
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = (() => {
  const argv = process.argv.slice(2);
  const idx = argv.indexOf('--out');
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  const eq = argv.find((a) => a.startsWith('--out='));
  return eq ? eq.slice(6) : '';
})();
const SHOT_DIR = path.join(root, 'docs', 'p0');
const report = {
  ok: false,
  status: 'FAIL',
  generatedAt: new Date().toISOString(),
  feature: '4.39 统一通话后台：紧急联系人与紧急自动呼叫告警/通知（设备 API + 配置 + Admin UI）',
  mode: 'isolated server + Hub stub + owner/family/staff/other-org App identities + device API key + headless Chrome Admin UI; no real phone calls executed',
  checks: {},
  scenarios: {},
  deviceConfig: {},
  notifications: {},
  audit: {},
  ui: {},
  cleanup: {},
  apiContract: {},
  limitations: [
    '隔离测试不执行真实电话拨号/ADB/运营商呼叫；紧急事件由测试模拟设备上报，/calls/dial mode 仅验证 Agent 队列记录与数据库字段。',
    '紧急事件升级由 Companion/App 侧按 config.call.emergency.contacts 顺序执行并把事件上报到 emergency-events；服务端负责持久化状态、告警、记录、通知与状态机校验。',
    '站内通知写入 app_notifications（新增 App 读取接口 /api/app/v1/notifications 及已读接口），并同步写入一条 family_messages（status=done，避免被机器人当作待播放留言）供现有 /devices/:id/messages 页面读取；未接短信/微信。',
    'cancelled 只关闭本次 emergency_call 告警（resolved），不自动关闭其他告警；completed/ended 保留告警 open 供人工确认处理。',
    '空紧急联系人时 config.call.emergency.autoDial=false，服务端不伪造联系人、不自动生成拨号记录。',
    '仅修改 wukong-console，未公网部署，未改 App/小程序/P0_TODO；本地仅重启 8801。',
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
function startStub(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(async (req, res) => {
      try { await handler(req, res); } catch (e) { jsonResponse(res, 500, { ok: false, error: e.message }); }
    });
    s.listen(0, '127.0.0.1', () => resolve({ server: s, port: s.address().port }));
  });
}
function closeStub(s) {
  return new Promise((resolve) => {
    if (!s) return resolve();
    try { s.closeAllConnections && s.closeAllConnections(); } catch { /* ignore */ }
    s.close(() => resolve());
    setTimeout(resolve, 1000).unref();
  });
}
async function api(port, method, pathname, body, auth = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth.cookie) headers.Cookie = auth.cookie;
  if (auth.csrf && !['GET', 'HEAD'].includes(method)) headers['x-csrf-token'] = auth.csrf;
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  if (auth.apiKey) headers['x-api-key'] = auth.apiKey;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data, headers: res.headers, text };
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
    if (child && child.exitCode !== null) throw new Error(`isolated server exited code=${child.exitCode}: ${logs.join('').slice(-1200)}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (r.status === 200) return true;
    } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error(`isolated health timeout: ${logs.join('').slice(-1200)}`);
}
async function startServer(port, cfgPath, dataDir) {
  const logs = [];
  const child = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: {
      ...process.env, WC_DATA_DIR: dataDir, WC_CONFIG_FILE: cfgPath,
      WC_DISABLE_HUB_SYNC: '1', WC_DISABLE_AICONTROL_SYNC: '1',
      WC_PORT: String(port), WC_HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (c) => { logs.push(String(c)); if (logs.length > 400) logs.shift(); });
  child.stderr.on('data', (c) => { logs.push(String(c)); if (logs.length > 400) logs.shift(); });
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
let dbFile = '';
function dbRun(sql, ...params) {
  const d = new DatabaseSync(dbFile);
  try { d.exec('PRAGMA busy_timeout = 3000'); return d.prepare(sql).run(...params); } finally { try { d.close(); } catch { /* ignore */ } }
}
function dbGet(sql, ...params) {
  const d = new DatabaseSync(dbFile);
  try { d.exec('PRAGMA busy_timeout = 3000'); return d.prepare(sql).get(...params) || null; } finally { try { d.close(); } catch { /* ignore */ } }
}
function dbAll(sql, ...params) {
  const d = new DatabaseSync(dbFile);
  try { d.exec('PRAGMA busy_timeout = 3000'); return d.prepare(sql).all(...params); } finally { try { d.close(); } catch { /* ignore */ } }
}

const tracked = {
  users: [], emergencyIds: [], alertIds: [], callIds: [], callContactIds: [], familyMessageIds: [],
  apiKeyId: 0, orgB: 0, membershipIds: [], bindCodeIds: [], auditBefore: null,
};
let baselineRules = null;
let baselineKvTelephony = null;
let baselineKvEmergency = null;

async function runUiChecks({ port, admin, deviceId }) {
  const out = { ok: false, steps: {}, screenshots: {}, consoleErrors: [], failedResources: [], expectedAuth401: 0 };
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  if (!fs.existsSync(CHROME)) throw new Error(`Chrome not found: ${CHROME}`);
  const debugPort = await freePort();
  const profile = path.join(tmpDir, 'chrome-profile-emergency');
  fs.rmSync(profile, { recursive: true, force: true });
  const child = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1440,1200', 'about:blank',
  ], { stdio: 'ignore' });
  let ws = null;
  try {
    let version = null;
    for (let i = 0; i < 60; i++) {
      try { version = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json(); break; } catch { await sleep(200); }
    }
    if (!version) throw new Error('chrome devtools not ready');
    ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
    let nextId = 1;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} ${JSON.stringify(msg.error.data || '')}`));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        out.consoleErrors.push(String(msg.params && msg.params.exceptionDetails && msg.params.exceptionDetails.text || 'exception'));
      } else if (msg.method === 'Log.entryAdded') {
        const e = msg.params && msg.params.entry;
        if (e && e.level === 'error') {
          const entryUrl = String(e.url || '');
          if (String(e.text || '').includes('401') && /\/api\/auth\/me/.test(entryUrl)) out.expectedAuth401 += 1;
          else out.consoleErrors.push(`${String(e.text || '').slice(0, 300)} ${entryUrl}`.trim());
        }
      } else if (msg.method === 'Network.responseReceived') {
        const resp = msg.params && msg.params.response;
        if (resp && resp.status >= 400) {
          if (resp.status === 401 && /\/api\/auth\/me/.test(String(resp.url || ''))) { /* expected pre-login */ }
          else out.failedResources.push({ status: resp.status, url: resp.url });
        }
      }
    });
    function send(method, params = {}, sessionId) {
      const id = nextId++;
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      ws.send(JSON.stringify(payload));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    }
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Log.enable', {}, sessionId);
    await send('Network.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1200, deviceScaleFactor: 1, mobile: false }, sessionId);
    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
      if (exceptionDetails) throw new Error(`ui eval failed: ${exceptionDetails.text || JSON.stringify(exceptionDetails)}`);
      return result && result.value;
    };
    const navigate = async (url, wait = 1800) => { await send('Page.navigate', { url }, sessionId); await sleep(wait); };
    const screenshot = async (name) => {
      const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
      const file = path.join(SHOT_DIR, name);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      out.screenshots[name] = file;
    };
    await navigate(`http://127.0.0.1:${port}/#/login`, 1500);
    await evaluate(`(() => {
      const ins=[...document.querySelectorAll('input')];
      if(ins.length<2) return 'no inputs';
      const set=(el,v)=>{const d=Object.getOwnPropertyDescriptor(el.__proto__,'value'); if(d&&d.set) d.set.call(el,v); else el.value=v; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));};
      set(ins[0], ${JSON.stringify(admin.username)}); set(ins[1], ${JSON.stringify(admin.password)});
      const btn=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='登录');
      if(btn) btn.click();
      return !!btn;
    })()`);
    await sleep(2200);
    out.steps.loggedHash = await evaluate('location.hash');

    await navigate(`http://127.0.0.1:${port}/#/calls`, 2400);
    const emergencyCard = await evaluate(`(() => {
      const card=document.querySelector('#emergency-config-card');
      const rows=[...document.querySelectorAll('#emergency-contacts-list .emergency-contact-row')];
      const rowData=rows.map(r=>({
        priority:(r.querySelector('.el-tag')?r.querySelector('.el-tag').innerText:'').trim(),
        text:r.innerText.replace(/\\s+/g,' ').trim(),
        inputs:[...r.querySelectorAll('input')].map(i=>i.value)
      }));
      const titleInput=document.querySelector('#emergency-script-title');
      return {
        hasCard:!!card, cardText:card?card.innerText.slice(0,1200):'',
        rows:rowData,
        hasSaveSettings:!!document.querySelector('#emergency-save-settings'),
        hasSaveContacts:!!document.querySelector('#emergency-save-contacts'),
        hasAdd:!!document.querySelector('#emergency-contact-add'),
        scriptTitle:titleInput?titleInput.value:'',
        hasImport:!!document.querySelector('#emergency-import-contacts')
      };
    })()`);
    out.steps.emergencyCard = emergencyCard;
    await screenshot('telephony-emergency-config.png');

    // UI save settings: change countdown to 9 and click save, verify via API
    const saveClick = await evaluate(`(() => {
      const card=document.querySelector('#emergency-config-card');
      if(!card) return {ok:false,error:'no card'};
      const nums=[...card.querySelectorAll('.el-input-number input')];
      const countdown=nums[1];
      if(!countdown) return {ok:false,error:'no countdown input'};
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
      countdown.focus(); setter.call(countdown,'9'); countdown.dispatchEvent(new Event('input',{bubbles:true})); countdown.dispatchEvent(new Event('change',{bubbles:true})); countdown.blur();
      const btn=document.querySelector('#emergency-save-settings');
      if(!btn) return {ok:false,error:'no save button'};
      btn.click();
      return {ok:true, nums:nums.map(x=>x.value)};
    })()`);
    out.steps.saveClick = saveClick;
    await sleep(900);
    const adminAuth2 = out.adminAuth || null;
    // verify via outer test later? do fetch with current page cookie via evaluate
    const savedSettings = await evaluate(`(async()=>{ const r=await fetch('/api/calls/emergency-settings',{credentials:'include'}); return await r.json(); })()`);
    out.steps.savedSettings = savedSettings && savedSettings.settings ? savedSettings.settings : null;
    expect(emergencyCard.hasCard && emergencyCard.cardText.includes('紧急联系人与紧急呼叫'), `emergency card missing: ${JSON.stringify(emergencyCard).slice(0,400)}`);
    expect(emergencyCard.hasSaveSettings && emergencyCard.hasSaveContacts && emergencyCard.hasAdd && emergencyCard.hasImport, 'emergency buttons missing');
    expect(emergencyCard.rows.length >= 3 && emergencyCard.rows[0].priority.includes('1') && emergencyCard.rows[0].inputs[0] === '李主任' && emergencyCard.rows[0].inputs[1] === '13800000002' && emergencyCard.rows[1].inputs[0] === '张班长' && emergencyCard.rows[1].inputs[1] === '13800000001' && emergencyCard.rows[2].inputs[0] === '停用联系人', `emergency contact rows=${JSON.stringify(emergencyCard.rows)}`);
    expect(emergencyCard.scriptTitle === '测试紧急通知', `script title ui=${emergencyCard.scriptTitle}`);
    expect(saveClick && saveClick.ok, `save click=${JSON.stringify(saveClick)}`);
    expect(savedSettings && savedSettings.ok && savedSettings.settings && savedSettings.settings.countdownSec === 9, `ui saved settings=${JSON.stringify(savedSettings)}`);

    await evaluate(`(() => { const tab=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('通话记录')); if(tab) tab.click(); return !!tab; })()`);
    await sleep(900);
    const recordsUi = await evaluate(`(() => {
      const rows=[...document.querySelectorAll('#calls-table tbody tr, .el-table__body tbody tr')].map(r=>r.innerText.replace(/\\s+/g,' ').trim());
      const text=rows.join(' | ');
      return { rowCount:rows.length, rows:rows.slice(0,10), hasEmergencyTag:text.includes('紧急'), hasTrigger:text.includes('摔倒')||text.includes('按键')||text.includes('语音'), hasSummary:text.includes('AI 播报后家属接听')||text.includes('升级后接通'), hasModes:text.includes('人工')||text.includes('AI') };
    })()`);
    out.steps.recordsUi = recordsUi;
    expect(recordsUi.hasEmergencyTag && recordsUi.hasTrigger && recordsUi.hasSummary, `records ui=${JSON.stringify(recordsUi).slice(0,900)}`);
    await screenshot('telephony-emergency-records.png');

    await navigate(`http://127.0.0.1:${port}/#/dashboard`, 2200);
    const dashUi = await evaluate(`(() => {
      const text=document.body.innerText;
      return { hasEmergency: text.includes('紧急呼叫'), hasAlert: /紧急呼叫：/.test(text), hasUrgentTag: text.includes('紧急') };
    })()`);
    out.steps.dashUi = dashUi;
    expect(dashUi.hasEmergency && dashUi.hasAlert, `dashboard ui=${JSON.stringify(dashUi)}`);
    await screenshot('telephony-emergency-dashboard.png');

    out.ok = !!(emergencyCard.hasCard && emergencyCard.rows.length >= 3 && savedSettings && savedSettings.settings && savedSettings.settings.countdownSec === 9
      && recordsUi.hasEmergencyTag && recordsUi.hasSummary && dashUi.hasAlert && out.consoleErrors.length === 0);
    return out;
  } finally {
    try { if (ws) ws.close(); } catch { /* ignore */ }
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
}

try {
  hubStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    await readReqBody(req);
    if (u.pathname === '/config' && req.method === 'POST') { jsonResponse(res, 200, { ok: true, version: Date.now() }); return; }
    if (u.pathname === '/health') { jsonResponse(res, 200, { ok: true, version: 'stub', devices: 1, online: 0 }); return; }
    jsonResponse(res, 404, { ok: false, error: `hub stub no route ${u.pathname}` });
  });
  const port = await freePort();
  const admin = { username: 'admin', password: 'AiCall@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-ai-call-'));
  dbFile = path.join(tmpDir, 'console.db');
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port,
    hubUrl: `http://127.0.0.1:${hubStub.port}`, hubToken: 'isolated-ai-call-hub-token',
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion',
    companionPort: 1, companionToken: '', sessionTtlHours: 1, admin,
    robots: [{ sn: 'ISOLATEDEMG01', name: '隔离紧急呼叫设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  srv = await startServer(port, cfgPath, tmpDir);
  const auth = await loginAdmin(port, admin);
  report.isolated = { dataDir: path.basename(tmpDir), port, hubPort: hubStub.port };
  report.checks.serverHealth = true;

  // baseline snapshots for exact restore
  baselineRules = dbGet('SELECT * FROM call_rules WHERE device_id = (SELECT id FROM devices WHERE sn = ?)', cfg.robots[0].sn) || null;
  baselineKvTelephony = dbGet("SELECT value FROM settings WHERE key = 'telephony'");
  baselineKvEmergency = dbGet("SELECT value FROM settings WHERE key = 'call.emergency'");

  const devResp = await api(port, 'GET', '/api/devices', undefined, auth);
  const device = (devResp.data && devResp.data.devices || [])[0];
  if (!device) throw new Error('seeded device missing');
  const deviceId = Number(device.id);
  const sn = device.sn;
  const orgId = Number(device.orgId || 1);
  report.fixture = { deviceId, sn, orgId, hubStub: true };

  // app identities
  async function appLogin(label) {
    const r = await api(port, 'POST', '/api/app/v1/auth/login', { devOpenid: `aicall-${label}-${Date.now()}`, nickname: `通话测试-${label}`, consent: true });
    expect(r.status === 200 && r.data && r.data.token && r.data.user, `app login ${label}=${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
    tracked.users.push(Number(r.data.user.id));
    return { token: r.data.token, userId: Number(r.data.user.id), label };
  }
  const owner = await appLogin('owner');
  const family = await appLogin('family');
  const staffA = await appLogin('staffA');
  const staffB = await appLogin('staffB');
  const promoteA = await api(port, 'PATCH', `/api/app-users/${staffA.userId}`, { role: 'staff', orgId }, auth);
  expect(promoteA.status === 200 && promoteA.data.user.role === 'staff' && Number(promoteA.data.user.orgId) === orgId, `promote staffA=${promoteA.status}`);
  const orgBResp = await api(port, 'POST', '/api/orgs', { name: '隔离其他机构B', code: `EMGB${Date.now().toString().slice(-7)}` }, auth);
  expect(orgBResp.status === 200 && orgBResp.data && orgBResp.data.id, `create orgB=${orgBResp.status}`);
  tracked.orgB = Number(orgBResp.data.id);
  const promoteB = await api(port, 'PATCH', `/api/app-users/${staffB.userId}`, { role: 'staff', orgId: tracked.orgB }, auth);
  expect(promoteB.status === 200 && promoteB.data.user.role === 'staff', `promote staffB=${promoteB.status}`);
  async function bind(user, relation) {
    const iss = await api(port, 'POST', `/api/devices/${deviceId}/app-code`, { relation, ttlSeconds: 600, note: `aicall-${relation}` }, auth);
    expect(iss.status === 200 && iss.data && iss.data.code && iss.data.code.code, `issue ${relation} code=${iss.status} ${JSON.stringify(iss.data).slice(0, 200)}`);
    tracked.bindCodeIds.push(Number(iss.data.code.id));
    const b = await api(port, 'POST', '/api/app/v1/bind', { code: iss.data.code.code }, { token: user.token });
    expect(b.status === 200 && b.data && b.data.ok === true && b.data.relation === relation, `bind ${relation}=${b.status} ${JSON.stringify(b.data).slice(0, 200)}`);
  }
  await bind(owner, 'owner');
  await bind(family, 'family');
  const memRows = dbAll('SELECT id FROM app_device_members WHERE device_id = ? AND user_id IN (?,?)', deviceId, owner.userId, family.userId);
  tracked.membershipIds = memRows.map((x) => x.id);
  const keyResp = await api(port, 'POST', '/api/api-keys', { name: 'aicall-device-key', scopes: ['devices:read', 'events:write'] }, auth);
  expect(keyResp.status === 200 && keyResp.data && keyResp.data.secret && keyResp.data.id, `api key=${keyResp.status} ${JSON.stringify(keyResp.data).slice(0, 200)}`);
  const devApiKey = keyResp.data.secret;
  tracked.apiKeyId = Number(keyResp.data.id);
  report.fixture.identities = { owner: owner.userId, family: family.userId, staffA: staffA.userId, staffB: staffB.userId };
  report.checks.fixturesPrepared = true;

  // ---------- 1) emergency settings defaults/validation/audit ----------
  const esGet = await api(port, 'GET', '/api/calls/emergency-settings', undefined, auth);
  expect(esGet.status === 200 && esGet.data.ok && esGet.data.settings, `emergency settings get=${esGet.status} ${JSON.stringify(esGet.data).slice(0, 250)}`);
  const dflt = esGet.data.settings;
  expect(dflt.enabled === true && dflt.countdownSec === 10 && dflt.callTimeoutSec === 30 && dflt.maxAttemptsPerContact === 1
    && dflt.scriptTitle === '紧急呼叫通知'
    && dflt.scriptBody === '您好，我是{device}的陪伴机器人。检测到{contactName}可能摔倒或需要紧急帮助，请尽快联系或查看。', `defaults mismatch=${JSON.stringify(dflt)}`);
  report.scenarios.defaultSettings = dflt;

  const badSettings = [
    [{ enabled: 'yes' }, 'invalid_emergency_enabled'],
    [{ countdownSec: -1 }, 'invalid_countdown_sec'],
    [{ callTimeoutSec: 2 }, 'invalid_call_timeout_sec'],
    [{ maxAttemptsPerContact: 9 }, 'invalid_max_attempts'],
    [{ scriptTitle: '' }, 'invalid_script_title'],
    [{ scriptBody: '' }, 'invalid_script_body'],
  ];
  for (const [patch, code] of badSettings) {
    const r = await api(port, 'PUT', '/api/calls/emergency-settings', { settings: patch }, auth);
    expect(r.status === 400 && r.data && r.data.ok === false && r.data.code === code && /[\u4e00-\u9fa5]/.test(r.data.error || ''), `bad settings ${code} got ${r.status} ${JSON.stringify(r.data)}`);
  }
  const goodSettings = { enabled: true, countdownSec: 8, callTimeoutSec: 20, maxAttemptsPerContact: 2, scriptTitle: '测试紧急通知', scriptBody: '{device} 检测到 {contactName} 需要帮助（{trigger}），请尽快查看。' };
  const esPut = await api(port, 'PUT', '/api/calls/emergency-settings', { settings: goodSettings }, auth);
  expect(esPut.status === 200 && esPut.data.ok && esPut.data.settings.countdownSec === 8 && esPut.data.settings.maxAttemptsPerContact === 2, `settings put=${esPut.status} ${JSON.stringify(esPut.data)}`);
  const settingsGet2 = await api(port, 'GET', '/api/settings', undefined, auth);
  expect(settingsGet2.status === 200 && settingsGet2.data.callEmergency && settingsGet2.data.callEmergency.scriptTitle === '测试紧急通知' && settingsGet2.data.callEmergency.countdownSec === 8, `settings payload=${JSON.stringify(settingsGet2.data.callEmergency)}`);
  // also /api/settings callEmergency update path
  const setViaSettings = await api(port, 'POST', '/api/settings', { callEmergency: { countdownSec: 7 } }, auth);
  expect(setViaSettings.status === 200 && setViaSettings.data.callEmergency && setViaSettings.data.callEmergency.countdownSec === 7 && setViaSettings.data.callEmergency.scriptTitle === '测试紧急通知', `settings callEmergency=${setViaSettings.status} ${JSON.stringify(setViaSettings.data.callEmergency)}`);
  await api(port, 'PUT', '/api/calls/emergency-settings', { settings: { countdownSec: 8 } }, auth);
  report.scenarios.emergencySettings = goodSettings;
  report.checks.emergencySettingsDefaultsValidationUpdate = true;

  // ---------- 2) emergency contacts CRUD/order/validation/legacy ----------
  const contactsNoAuth = await api(port, 'GET', `/api/calls/emergency-contacts?deviceId=${deviceId}`);
  expect(contactsNoAuth.status === 401, `contacts no auth=${contactsNoAuth.status}`);
  const contactsNoDevice = await api(port, 'GET', '/api/calls/emergency-contacts', undefined, auth);
  expect(contactsNoDevice.status === 400 && contactsNoDevice.data.code === 'device_required', `contacts no device=${contactsNoDevice.status}`);
  const contactsNotFound = await api(port, 'GET', '/api/calls/emergency-contacts?deviceId=999999', undefined, auth);
  expect(contactsNotFound.status === 404, `contacts bad device=${contactsNotFound.status}`);
  const badContacts = [
    [{ deviceId, contacts: 'not-array' }, 'invalid_emergency_contacts'],
    [{ deviceId, contacts: [{ number: '13800000001' }] }, 'invalid_emergency_name'],
    [{ deviceId, contacts: [{ name: '甲', number: 'abc' }] }, 'invalid_emergency_number'],
    [{ deviceId, contacts: [{ name: '甲', number: '13800000001' }, { name: '乙', number: '13800000001' }] }, 'duplicate_emergency_number'],
    [{ deviceId, contacts: [{ name: '甲', number: '13800000001', priority: 1 }, { name: '乙', number: '13800000002', priority: 1 }] }, 'duplicate_emergency_priority'],
    [{ deviceId, contacts: [{ name: '甲', number: '13800000001', priority: 0 }] }, 'invalid_emergency_priority'],
  ];
  for (const [body, code] of badContacts) {
    const r = await api(port, 'PUT', '/api/calls/emergency-contacts', body, auth);
    expect(r.status === 400 && r.data && r.data.code === code && /[\u4e00-\u9fa5]/.test(r.data.error || ''), `bad contacts ${code} got ${r.status} ${JSON.stringify(r.data)}`);
  }
  const emptyPut = await api(port, 'PUT', '/api/calls/emergency-contacts', { deviceId, contacts: [] }, auth);
  expect(emptyPut.status === 200 && emptyPut.data.contacts.length === 0, `empty contacts put=${emptyPut.status}`);

  // empty contacts -> config autoDial false, device endpoint []
  const cfgEmpty = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/config`, undefined, { apiKey: devApiKey });
  expect(cfgEmpty.status === 200 && cfgEmpty.data && cfgEmpty.data.data && cfgEmpty.data.data.config && cfgEmpty.data.data.config.call, `config empty=${cfgEmpty.status} ${JSON.stringify(cfgEmpty.data).slice(0, 250)}`);
  const callCfgEmpty = cfgEmpty.data.data.config.call;
  expect(callCfgEmpty.emergency && callCfgEmpty.emergency.enabled === true && callCfgEmpty.emergency.contacts.length === 0 && callCfgEmpty.emergency.autoDial === false && Array.isArray(callCfgEmpty.contacts) && callCfgEmpty.contacts.length === 0, `empty config emergency=${JSON.stringify(callCfgEmpty.emergency)}`);
  expect('whitelist' in callCfgEmpty && 'blacklist' in callCfgEmpty && 'fallback_url' in callCfgEmpty && 'contacts' in callCfgEmpty, `call config compat keys missing ${JSON.stringify(Object.keys(callCfgEmpty))}`);
  const ecEmpty = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/emergency-contacts`, undefined, { apiKey: devApiKey });
  expect(ecEmpty.status === 200 && ecEmpty.data.ok === true && Array.isArray(ecEmpty.data.contacts) && ecEmpty.data.contacts.length === 0 && ecEmpty.data.data && ecEmpty.data.data.contacts.length === 0, `device emergency contacts empty=${JSON.stringify(ecEmpty.data)}`);
  report.scenarios.emptyContactsNoAutoDial = { enabled: callCfgEmpty.emergency.enabled, autoDial: callCfgEmpty.emergency.autoDial, contacts: callCfgEmpty.emergency.contacts };

  // legacy call-rules emergencyContacts [{name,number}] -> priorities by order
  const legacyRules = await api(port, 'POST', '/api/call-rules', { deviceId, emergencyContacts: [{ name: '旧甲', number: '13800000011' }, { name: '旧乙', number: '13800000012' }] }, auth);
  expect(legacyRules.status === 200 && legacyRules.data.ok === true && legacyRules.data.emergencyContacts.length === 2 && legacyRules.data.emergencyContacts[0].priority === 1 && legacyRules.data.emergencyContacts[1].priority === 2, `legacy rules=${legacyRules.status} ${JSON.stringify(legacyRules.data)}`);
  const ecLegacy = await api(port, 'GET', `/api/calls/emergency-contacts?deviceId=${deviceId}`, undefined, auth);
  expect(ecLegacy.status === 200 && ecLegacy.data.contacts.length === 2 && ecLegacy.data.contacts[0].name === '旧甲' && ecLegacy.data.contacts[0].priority === 1 && ecLegacy.data.contacts[1].name === '旧乙' && ecLegacy.data.contacts[1].priority === 2, `legacy normalized=${JSON.stringify(ecLegacy.data.contacts)}`);
  const badRule = await api(port, 'POST', '/api/call-rules', { deviceId, emergencyContacts: [{ name: '', number: '13800000001' }] }, auth);
  expect(badRule.status === 400 && badRule.data.code === 'invalid_emergency_name', `bad rule=${badRule.status} ${JSON.stringify(badRule.data)}`);

  // final ordered contacts with priorities out of array order + disabled
  const finalContactsInput = [
    { name: '张班长', number: '13800000001', priority: 2, relation: '家属', enabled: true },
    { name: '李主任', number: '13800000002', priority: 1, relation: '同事', enabled: true },
    { name: '停用联系人', number: '13800000003', priority: 3, relation: '邻居', enabled: false },
  ];
  const contactsPut = await api(port, 'PUT', '/api/calls/emergency-contacts', { deviceId, contacts: finalContactsInput }, auth);
  expect(contactsPut.status === 200 && contactsPut.data.contacts.length === 3 && contactsPut.data.contacts[0].name === '李主任' && contactsPut.data.contacts[0].priority === 1 && contactsPut.data.contacts[1].name === '张班长' && contactsPut.data.contacts[2].enabled === false, `contacts put=${contactsPut.status} ${JSON.stringify(contactsPut.data)}`);
  const contactsGet = await api(port, 'GET', `/api/calls/emergency-contacts?deviceId=${deviceId}`, undefined, auth);
  expect(contactsGet.status === 200 && contactsGet.data.contacts.map((c) => c.name).join(',') === '李主任,张班长,停用联系人', `contacts get order=${JSON.stringify(contactsGet.data.contacts)}`);
  report.checks.emergencyContactsValidationOrderLegacy = true;

  // ---------- 3) device emergency-contacts & config ----------
  const ecNoKey = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/emergency-contacts`);
  expect(ecNoKey.status === 401, `emergency contacts no key=${ecNoKey.status}`);
  const ecBadKey = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/emergency-contacts`, undefined, { apiKey: 'wrong-key' });
  expect(ecBadKey.status === 401, `emergency contacts bad key=${ecBadKey.status}`);
  const ecDev = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/emergency-contacts`, undefined, { apiKey: devApiKey });
  expect(ecDev.status === 200 && ecDev.data.contacts.length === 2 && ecDev.data.contacts[0].name === '李主任' && ecDev.data.contacts[0].priority === 1 && ecDev.data.contacts[1].name === '张班长' && ecDev.data.contacts[1].priority === 2 && !ecDev.data.contacts.some((c) => c.name === '停用联系人') && ecDev.data.data.contacts.length === 2, `device emergency contacts=${JSON.stringify(ecDev.data)}`);
  const cfgFull = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/config`, undefined, { apiKey: devApiKey });
  const callCfg = cfgFull.data.data.config.call;
  expect(callCfg.emergency.enabled === true && callCfg.emergency.autoDial === true && callCfg.emergency.countdownSec === 8 && callCfg.emergency.callTimeoutSec === 20 && callCfg.emergency.maxAttemptsPerContact === 2 && callCfg.emergency.retry && callCfg.emergency.retry.maxAttemptsPerContact === 2, `config emergency=${JSON.stringify(callCfg.emergency)}`);
  expect(callCfg.emergency.contacts.length === 2 && callCfg.emergency.contacts[0].name === '李主任' && callCfg.emergency.contacts[0].priority === 1, `config contacts=${JSON.stringify(callCfg.emergency.contacts)}`);
  expect(callCfg.emergency.script && callCfg.emergency.script.title === '测试紧急通知' && callCfg.emergency.script.body.includes('{contactName}') && callCfg.contacts.length === 2, `config script=${JSON.stringify(callCfg.emergency.script)}`);
  report.deviceConfig = { emergency: callCfg.emergency, compatKeys: Object.keys(callCfg) };
  report.checks.deviceEmergencyContactsOrderedAuthAndConfig = true;

  // ---------- 4) emergency-events full state machines ----------
  async function emergencyEvent(body, opts = {}) {
    return api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/emergency-events`, body, opts.apiKey === false ? {} : { apiKey: devApiKey });
  }
  const emgNoAuth = await emergencyEvent({ event: 'detected', trigger: 'fall' }, { apiKey: false });
  expect(emgNoAuth.status === 401, `emergency events no auth=${emgNoAuth.status}`);
  for (const [body, code] of [
    [{ event: 'bogus' }, 'invalid_event'],
    [{ event: 'detected', trigger: 'bogus' }, 'invalid_trigger'],
    [{ event: 'detected', mode: 'emergency' }, 'invalid_mode'],
    [{ event: 'detected', contact: { name: '甲', number: 'bad' } }, 'invalid_phone_number'],
    [{ event: 'connected', callId: 'NO-SUCH-EMG' }, 'emergency_not_found'],
  ]) {
    const r = await emergencyEvent(body);
    expect(r.status === 400 || (code === 'emergency_not_found' && r.status === 404), `emergency error ${code} got ${r.status} ${JSON.stringify(r.data)}`);
    expect(r.data && r.data.code === code && /[\u4e00-\u9fa5]/.test(r.data.error || ''), `emergency error body ${code}=${JSON.stringify(r.data)}`);
  }

  // Scenario A: detected -> dialing -> connected -> ended -> completed
  const a0 = await emergencyEvent({ event: 'detected', trigger: 'fall', mode: 'ai', contact: { name: '李主任', number: '13800000002', priority: 1 }, message: '检测到摔倒' });
  expect(a0.status === 200 && a0.data.ok && a0.data.alertId && a0.data.emergencyId && a0.data.status === 'detected', `A detected=${a0.status} ${JSON.stringify(a0.data).slice(0, 300)}`);
  const emgA = Number(a0.data.emergencyId);
  const alertA = Number(a0.data.alertId);
  tracked.emergencyIds.push(emgA);
  tracked.alertIds.push(alertA);
  const alertRowA = dbGet('SELECT * FROM alerts WHERE id = ?', alertA);
  expect(alertRowA && alertRowA.type === 'emergency_call' && alertRowA.severity === 'critical' && alertRowA.status === 'open' && alertRowA.device_id === deviceId && JSON.parse(alertRowA.payload).emergencyId === emgA, `alertA=${JSON.stringify(alertRowA)}`);
  const emgRowA0 = dbGet('SELECT * FROM emergency_calls WHERE id = ?', emgA);
  expect(emgRowA0 && emgRowA0.status === 'detected' && emgRowA0.trigger === 'fall' && emgRowA0.mode === 'ai' && emgRowA0.org_id === orgId, `emgRowA0=${JSON.stringify(emgRowA0)}`);
  const fmA = Number(a0.data.data.familyMessageId);
  if (fmA) tracked.familyMessageIds.push(fmA);
  const notifyRowsA = dbAll("SELECT * FROM app_notifications WHERE type = 'emergency_call' AND related_id = ?", emgA);
  expect(notifyRowsA.length === 3 && notifyRowsA.some((n) => n.app_user_id === owner.userId) && notifyRowsA.some((n) => n.app_user_id === family.userId) && notifyRowsA.some((n) => n.app_user_id === staffA.userId) && !notifyRowsA.some((n) => n.app_user_id === staffB.userId), `notifications A=${JSON.stringify(notifyRowsA.map((n) => ({ user: n.app_user_id, title: n.title })))}`);
  const famMsg = dbGet('SELECT * FROM family_messages WHERE id = ?', fmA);
  expect(famMsg && famMsg.from_name === '紧急呼叫' && famMsg.status === 'done' && famMsg.device_id === deviceId && /紧急呼叫/.test(famMsg.text || ''), `family message=${JSON.stringify(famMsg)}`);

  const a1 = await emergencyEvent({ event: 'dialing', emergencyId: emgA, callId: 'EMG-A-1', contact: { name: '李主任', number: '13800000002', priority: 1 } });
  expect(a1.status === 200 && a1.data.status === 'dialing' && a1.data.callId === 'EMG-A-1' && a1.data.alertId === alertA, `A dialing=${JSON.stringify(a1.data).slice(0, 300)}`);
  tracked.callIds.push('EMG-A-1');
  const recA1 = dbGet('SELECT * FROM call_records WHERE call_id = ?', 'EMG-A-1');
  expect(recA1 && recA1.mode === 'emergency' && recA1.emergency === 1 && recA1.trigger === 'fall' && recA1.status === 'dialing' && recA1.peer_number === '13800000002' && recA1.contact_priority === 1 && recA1.alert_id === alertA && recA1.source === 'robot', `recA1=${JSON.stringify(recA1)}`);
  const a2 = await emergencyEvent({ event: 'connected', emergencyId: emgA, callId: 'EMG-A-1' });
  expect(a2.status === 200 && a2.data.status === 'connected' && dbGet('SELECT status FROM call_records WHERE call_id = ?', 'EMG-A-1').status === 'connected', `A connected=${JSON.stringify(a2.data).slice(0, 220)}`);
  const a3 = await emergencyEvent({ event: 'ended', emergencyId: emgA, callId: 'EMG-A-1', durationSec: 12, aiSpoken: true, summary: 'AI 播报后家属接听' });
  expect(a3.status === 200 && a3.data.status === 'ended' && a3.data.data.emergency.durationSec === 12 && a3.data.data.emergency.aiSpoken === true && a3.data.data.emergency.summary === 'AI 播报后家属接听', `A ended=${JSON.stringify(a3.data).slice(0, 400)}`);
  const recAEnded = dbGet('SELECT * FROM call_records WHERE call_id = ?', 'EMG-A-1');
  expect(recAEnded.status === 'ended' && recAEnded.duration_sec === 12 && recAEnded.ai_spoken === 1 && recAEnded.summary === 'AI 播报后家属接听' && recAEnded.ended_at > 0, `recAEnded=${JSON.stringify(recAEnded)}`);
  const a4 = await emergencyEvent({ event: 'completed', emergencyId: emgA, callId: 'EMG-A-1', summary: 'AI 播报后家属接听', durationSec: 12 });
  expect(a4.status === 200 && a4.data.status === 'completed' && a4.data.data.emergency.summary === 'AI 播报后家属接听', `A completed=${JSON.stringify(a4.data).slice(0, 300)}`);
  const alertAfterA = dbGet('SELECT * FROM alerts WHERE id = ?', alertA);
  expect(alertAfterA && alertAfterA.status === 'open' && alertAfterA.resolved_at === null && JSON.parse(alertAfterA.payload).status === 'completed', `alert after completed should stay open=${JSON.stringify(alertAfterA)}`);
  const closedTry = await emergencyEvent({ event: 'dialing', emergencyId: emgA, callId: 'EMG-A-1' });
  expect(closedTry.status === 409 && closedTry.data.code === 'emergency_closed' && /[\u4e00-\u9fa5]/.test(closedTry.data.error || ''), `closed emergency update=${closedTry.status} ${JSON.stringify(closedTry.data)}`);
  report.scenarios.scenarioA = { emergencyId: emgA, alertId: alertA, finalStatus: a4.data.status, callRecordId: recAEnded.id };

  // Scenario B: failed -> escalated -> next contact -> completed
  const b0 = await emergencyEvent({ event: 'detected', trigger: 'button', mode: 'ai' });
  expect(b0.status === 200 && b0.data.emergencyId && b0.data.emergencyId !== emgA, `B detected=${JSON.stringify(b0.data).slice(0, 200)}`);
  const emgB = Number(b0.data.emergencyId);
  const alertB = Number(b0.data.alertId);
  tracked.emergencyIds.push(emgB);
  tracked.alertIds.push(alertB);
  const b1 = await emergencyEvent({ event: 'dialing', emergencyId: emgB, callId: 'EMG-B-1', contact: { name: '李主任', number: '13800000002', priority: 1 } });
  expect(b1.status === 200 && b1.data.status === 'dialing', `B dialing=${JSON.stringify(b1.data).slice(0, 200)}`);
  tracked.callIds.push('EMG-B-1');
  const b2 = await emergencyEvent({ event: 'failed', emergencyId: emgB, callId: 'EMG-B-1', summary: '首位未接' });
  expect(b2.status === 200 && b2.data.status === 'failed' && dbGet('SELECT status FROM call_records WHERE call_id = ?', 'EMG-B-1').status === 'failed', `B failed=${JSON.stringify(b2.data).slice(0, 250)}`);
  const b3 = await emergencyEvent({ event: 'escalated', emergencyId: emgB, callId: 'EMG-B-1', contact: { name: '张班长', number: '13800000001', priority: 2 } });
  expect(b3.status === 200 && b3.data.status === 'escalated' && b3.data.data.emergency.contactsTried.length === 2 && b3.data.data.emergency.contactsTried.some((c) => c.number === '13800000001'), `B escalated=${JSON.stringify(b3.data.emergency || b3.data.data.emergency).slice(0, 350)}`);
  const b4 = await emergencyEvent({ event: 'dialing', emergencyId: emgB, callId: 'EMG-B-2', contact: { name: '张班长', number: '13800000001', priority: 2 } });
  expect(b4.status === 200 && b4.data.status === 'dialing' && b4.data.callId === 'EMG-B-2', `B dialing2=${JSON.stringify(b4.data).slice(0, 250)}`);
  tracked.callIds.push('EMG-B-2');
  const emgBAfterDial2 = b4.data.data.emergency;
  expect(emgBAfterDial2.attempt === 2 && emgBAfterDial2.callId === 'EMG-B-2', `B attempt/callId=${JSON.stringify({ attempt: emgBAfterDial2.attempt, callId: emgBAfterDial2.callId })}`);
  const recB1Stay = dbGet('SELECT status FROM call_records WHERE call_id = ?', 'EMG-B-1');
  expect(recB1Stay.status === 'failed', `recB1 must stay failed got ${recB1Stay.status}`);
  const b5 = await emergencyEvent({ event: 'connected', emergencyId: emgB, callId: 'EMG-B-2' });
  expect(b5.status === 200 && b5.data.status === 'connected', `B connected=${JSON.stringify(b5.data).slice(0, 200)}`);
  const b6 = await emergencyEvent({ event: 'ended', emergencyId: emgB, callId: 'EMG-B-2', durationSec: 5 });
  expect(b6.status === 200 && b6.data.status === 'ended', `B ended=${JSON.stringify(b6.data).slice(0, 200)}`);
  const b7 = await emergencyEvent({ event: 'completed', emergencyId: emgB, callId: 'EMG-B-2', durationSec: 5, summary: '升级后接通' });
  expect(b7.status === 200 && b7.data.status === 'completed' && b7.data.data.emergency.summary === '升级后接通' && b7.data.data.emergency.attempt === 2 && b7.data.data.emergency.contactsTried.length === 2, `B completed=${JSON.stringify(b7.data).slice(0, 500)}`);
  const recB2 = dbGet('SELECT * FROM call_records WHERE call_id = ?', 'EMG-B-2');
  expect(recB2 && recB2.status === 'ended' && recB2.duration_sec === 5 && recB2.summary === '升级后接通' && recB2.emergency === 1, `recB2=${JSON.stringify(recB2)}`);
  report.scenarios.scenarioB = { emergencyId: emgB, alertId: alertB, finalStatus: b7.data.status, attempt: b7.data.data.emergency.attempt, contactsTried: b7.data.data.emergency.contactsTried.length };

  // Scenario C: detected -> countdown -> cancelled closes its alert only
  const c0 = await emergencyEvent({ event: 'detected', trigger: 'voice', mode: 'human' });
  expect(c0.status === 200 && c0.data.status === 'detected', `C detected=${JSON.stringify(c0.data).slice(0, 200)}`);
  const emgC = Number(c0.data.emergencyId);
  const alertC = Number(c0.data.alertId);
  tracked.emergencyIds.push(emgC);
  tracked.alertIds.push(alertC);
  const c1 = await emergencyEvent({ event: 'countdown', emergencyId: emgC });
  expect(c1.status === 200 && c1.data.status === 'countdown', `C countdown=${JSON.stringify(c1.data).slice(0, 200)}`);
  const c2 = await emergencyEvent({ event: 'cancelled', emergencyId: emgC, reason: '用户已取消' });
  expect(c2.status === 200 && c2.data.status === 'cancelled' && c2.data.data.emergency.reason === '用户已取消', `C cancelled=${JSON.stringify(c2.data).slice(0, 300)}`);
  const alertCAfter = dbGet('SELECT * FROM alerts WHERE id = ?', alertC);
  expect(alertCAfter && alertCAfter.status === 'resolved' && alertCAfter.resolved_at > 0, `alertC should resolve=${JSON.stringify(alertCAfter)}`);
  const alertAAfterC = dbGet('SELECT status FROM alerts WHERE id = ?', alertA);
  const alertBAfterC = dbGet('SELECT status FROM alerts WHERE id = ?', alertB);
  expect(alertAAfterC.status === 'open' && alertBAfterC.status === 'open', `cancel must not resolve other alerts A=${alertAAfterC.status} B=${alertBAfterC.status}`);
  report.scenarios.scenarioC = { emergencyId: emgC, alertId: alertC, finalStatus: c2.data.status, alertStatus: alertCAfter.status };
  report.checks.emergencyEventsStateMachinesAlertAndAudit = true;

  // ---------- 5) notification visibility / existing messages ----------
  const notifOwner = await api(port, 'GET', '/api/app/v1/notifications?limit=20', undefined, { token: owner.token });
  expect(notifOwner.status === 200 && notifOwner.data.ok && notifOwner.data.notifications.length >= 3, `owner notifications=${notifOwner.status} ${JSON.stringify(notifOwner.data).slice(0, 250)}`);
  const ownerNotifA = notifOwner.data.notifications.find((n) => n.type === 'emergency_call' && n.relatedId === emgA);
  expect(ownerNotifA && ownerNotifA.title.includes('紧急呼叫') && ownerNotifA.payload && ownerNotifA.payload.emergencyId === emgA && ownerNotifA.payload.status === 'completed' && ownerNotifA.deviceName === '隔离紧急呼叫设备' && notifOwner.data.unreadCount >= 3, `owner notifA=${JSON.stringify(ownerNotifA)}`);
  const notifFamily = await api(port, 'GET', '/api/app/v1/notifications', undefined, { token: family.token });
  expect(notifFamily.status === 200 && notifFamily.data.notifications.some((n) => n.relatedId === emgA && n.payload && n.payload.status === 'completed'), `family notifications=${JSON.stringify({ emgA, list: (notifFamily.data.notifications || []).map((n) => ({ id: n.id, relatedId: n.relatedId, payloadStatus: n.payload && n.payload.status, body: n.body })) })}`);
  const notifStaffA = await api(port, 'GET', '/api/app/v1/notifications', undefined, { token: staffA.token });
  expect(notifStaffA.status === 200 && notifStaffA.data.notifications.some((n) => n.relatedId === emgA), `staffA notifications=${JSON.stringify(notifStaffA.data).slice(0, 250)}`);
  const notifStaffB = await api(port, 'GET', '/api/app/v1/notifications', undefined, { token: staffB.token });
  expect(notifStaffB.status === 200 && notifStaffB.data.notifications.length === 0 && notifStaffB.data.unreadCount === 0, `staffB must not see org A notifications=${JSON.stringify(notifStaffB.data)}`);
  const readOne = await api(port, 'POST', `/api/app/v1/notifications/${ownerNotifA.id}/read`, {}, { token: owner.token });
  expect(readOne.status === 200 && readOne.data.ok && readOne.data.notification.read === true && readOne.data.unreadCount === notifOwner.data.unreadCount - 1, `read one=${JSON.stringify(readOne.data).slice(0, 250)}`);
  const readOther = await api(port, 'POST', `/api/app/v1/notifications/${ownerNotifA.id}/read`, {}, { token: family.token });
  expect(readOther.status === 404, `other user's notification read should 404 got ${readOther.status}`);
  const readAll = await api(port, 'POST', '/api/app/v1/notifications/read-all', {}, { token: owner.token });
  expect(readAll.status === 200 && readAll.data.ok && readAll.data.unreadCount === 0, `read all=${JSON.stringify(readAll.data)}`);
  const msgsOwner = await api(port, 'GET', `/api/app/v1/devices/${deviceId}/messages`, undefined, { token: owner.token });
  expect(msgsOwner.status === 200 && msgsOwner.data.ok && msgsOwner.data.messages.some((m) => m.fromName === '紧急呼叫' && /完成|紧急呼叫/.test(m.text || '') && m.status === 'done'), `owner messages=${JSON.stringify(msgsOwner.data).slice(0, 400)}`);
  const msgsFamily = await api(port, 'GET', `/api/app/v1/devices/${deviceId}/messages`, undefined, { token: family.token });
  expect(msgsFamily.status === 200 && msgsFamily.data.messages.some((m) => m.fromName === '紧急呼叫'), `family messages missing`);
  const msgsStaff = await api(port, 'GET', `/api/app/v1/devices/${deviceId}/messages`, undefined, { token: staffA.token });
  expect(msgsStaff.status === 403, `staff messages existing endpoint remains 403 got ${msgsStaff.status}`);
  report.notifications = { ownerUnreadBeforeRead: notifOwner.data.unreadCount, ownerNotifications: notifOwner.data.notifications.length, staffANotifications: notifStaffA.data.notifications.length, staffBNotifications: notifStaffB.data.notifications.length, familyMessageId: fmA };
  report.checks.notificationsVisibilityReadAndExistingMessages = true;

  // ---------- 6) calls/events mode fields & non-regression / calls/dial mode ----------
  const mix1 = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/events`, { callId: 'MIX-1', number: '13800000001', name: '张班长', event: 'dialing', mode: 'ai', trigger: 'voice', aiSpoken: true, summary: 'AI 外呼测试', contactPriority: 2, source: 'robot' }, { apiKey: devApiKey });
  expect(mix1.status === 200 && mix1.data.ok && mix1.data.callId === 'MIX-1' && mix1.data.status === 'dialing' && mix1.data.mode === 'ai' && mix1.data.emergency === false && mix1.data.trigger === 'voice' && mix1.data.aiSpoken === true && mix1.data.summary === 'AI 外呼测试' && mix1.data.contactPriority === 2, `mix1=${JSON.stringify(mix1.data).slice(0, 350)}`);
  tracked.callIds.push('MIX-1');
  const mixRec = dbGet('SELECT * FROM call_records WHERE call_id = ?', 'MIX-1');
  expect(mixRec.mode === 'ai' && mixRec.emergency === 0 && mixRec.trigger === 'voice' && mixRec.ai_spoken === 1 && mixRec.summary === 'AI 外呼测试' && mixRec.contact_priority === 2 && mixRec.status === 'dialing', `mixRec=${JSON.stringify(mixRec)}`);
  const mix2 = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/events`, { callId: 'MIX-1', event: 'connected', mode: 'ai' }, { apiKey: devApiKey });
  expect(mix2.status === 200 && mix2.data.status === 'connected', `mix2=${JSON.stringify(mix2.data).slice(0, 200)}`);
  const mix3 = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/events`, { callId: 'MIX-1', event: 'ended', durationSec: 7, mode: 'ai' }, { apiKey: devApiKey });
  expect(mix3.status === 200 && mix3.data.status === 'ended' && mix3.data.durationSec === 7, `mix3=${JSON.stringify(mix3.data).slice(0, 200)}`);
  const mix4 = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/events`, { callId: 'MIX-1', event: 'dialing', mode: 'human' }, { apiKey: devApiKey });
  expect(mix4.status === 200 && mix4.data.status === 'ended', `non-regression ended<-dialing=${JSON.stringify(mix4.data).slice(0, 250)}`);
  expect(dbGet('SELECT status FROM call_records WHERE call_id = ?', 'MIX-1').status === 'ended', 'MIX-1 status regressed');
  const mixBadMode = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/events`, { callId: 'MIX-BAD', event: 'dialing', mode: 'bogus' }, { apiKey: devApiKey });
  expect(mixBadMode.status === 400 && mixBadMode.data.code === 'invalid_mode', `mix bad mode=${mixBadMode.status} ${JSON.stringify(mixBadMode.data)}`);
  const mixBadTrig = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/events`, { callId: 'MIX-BAD', event: 'dialing', trigger: 'bogus' }, { apiKey: devApiKey });
  expect(mixBadTrig.status === 400 && mixBadTrig.data.code === 'invalid_trigger', `mix bad trigger=${mixBadTrig.status}`);

  // calls/dial mode recording via agent queue (no real phone call)
  const teleSet = await api(port, 'POST', '/api/settings', { telephony: { mode: 'agent' } }, auth);
  expect(teleSet.status === 200, `telephony mode set=${teleSet.status}`);
  const dialBad = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/dial`, { number: '13800000001', name: '张班长', mode: 'bogus' }, { apiKey: devApiKey });
  expect(dialBad.status === 400 && dialBad.data.code === 'invalid_mode', `dial bad mode=${dialBad.status} ${JSON.stringify(dialBad.data)}`);
  const dialEmg = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/dial`, { number: '13800000001', name: '张班长', mode: 'emergency' }, { apiKey: devApiKey });
  expect(dialEmg.status === 200 && dialEmg.data.ok && dialEmg.data.queued === true && dialEmg.data.callId && dialEmg.data.status === 'queued', `dial emergency=${dialEmg.status} ${JSON.stringify(dialEmg.data).slice(0, 300)}`);
  tracked.callIds.push(dialEmg.data.callId);
  const dialRec = dbGet('SELECT * FROM call_records WHERE call_id = ?', dialEmg.data.callId);
  expect(dialRec && dialRec.mode === 'emergency' && dialRec.emergency === 1 && dialRec.trigger === 'voice' && dialRec.status === 'queued' && dialRec.source === 'agent', `dial record=${JSON.stringify(dialRec)}`);
  report.scenarios.callsEvents = { mix1: { mode: mixRec.mode, trigger: mixRec.trigger, emergency: !!mixRec.emergency, status: mix4.data.status }, dialEmergency: { callId: dialEmg.data.callId, mode: dialRec.mode, emergency: !!dialRec.emergency, status: dialRec.status } };
  report.checks.callsEventsModeFieldsNoRegressionAndDialMode = true;

  // ---------- 7) audit ----------
  async function auditHas(action) {
    const r = await api(port, 'GET', `/api/audit?action=${encodeURIComponent(action)}&limit=200`, undefined, auth);
    return (r.data && r.data.logs) || [];
  }
  const auditActions = ['call.emergency_settings.update', 'call.emergency_contacts.update', 'call.emergency.detected', 'call.emergency.countdown', 'call.emergency.dialing', 'call.emergency.connected', 'call.emergency.ended', 'call.emergency.failed', 'call.emergency.escalated', 'call.emergency.completed', 'call.emergency.cancelled', 'call.robot.event', 'call.robot.dial'];
  const auditCounts = {};
  for (const action of auditActions) {
    const logs = await auditHas(action);
    auditCounts[action] = logs.length;
    expect(logs.length > 0, `audit missing ${action}`);
  }
  const robotEvLogs = await auditHas('call.robot.event');
  expect(robotEvLogs.some((l) => l.detail && l.detail.callId === 'MIX-1' && l.detail.mode === 'ai' && l.detail.trigger === 'voice' && l.detail.aiSpoken === true && l.detail.summary === 'AI 外呼测试'), 'call.robot.event audit lacks new mode fields');
  report.audit = auditCounts;
  report.checks.auditTrail = true;

  // ---------- 8) UI (Calls emergency card, records badges, Dashboard alert) ----------
  const ui = await runUiChecks({ port, admin, deviceId });
  report.ui = ui;
  // restore countdown to 8 after UI save test for consistency
  await api(port, 'PUT', '/api/calls/emergency-settings', { settings: { countdownSec: 8 } }, auth);
  expect(ui.ok, `UI checks failed: ${JSON.stringify({ steps: ui.steps, errors: ui.consoleErrors, failed: ui.failedResources }).slice(0, 1400)}`);
  report.checks.adminUiEmergencyConfigRecordsDashboardNoConsoleErrors = ui.consoleErrors.length === 0;

  // ---------- 9) exact-ID cleanup ----------
  const cleanup = {};
  try {
    const emgPlace = tracked.emergencyIds.length ? tracked.emergencyIds.map(() => '?').join(',') : '0';
    const alertPlace = tracked.alertIds.length ? tracked.alertIds.map(() => '?').join(',') : '0';
    const recRows = dbAll('SELECT id, call_id, alert_id FROM call_records WHERE call_id IN (SELECT call_id FROM call_records WHERE call_id IN (' + (tracked.callIds.length ? tracked.callIds.map(() => '?').join(',') : "''") + '))', ...tracked.callIds);
    const recIds = [...new Set(recRows.map((r) => Number(r.id)))];
    // also include call records linked to emergency alerts/ids
    const linkedRecs = tracked.alertIds.length ? dbAll(`SELECT id FROM call_records WHERE alert_id IN (${alertPlace})`, ...tracked.alertIds) : [];
    for (const r of linkedRecs) if (!recIds.includes(Number(r.id))) recIds.push(Number(r.id));
    const notifRows = tracked.emergencyIds.length ? dbAll(`SELECT id FROM app_notifications WHERE related_id IN (${emgPlace}) AND type = 'emergency_call'`, ...tracked.emergencyIds) : [];
    const notifIds = notifRows.map((r) => Number(r.id));
    const contactRows = dbAll('SELECT id FROM call_contacts WHERE device_id = ?', deviceId);
    // call_contacts were not created by this test; do not delete preexisting ones (record baseline count)
    const fmRows = tracked.familyMessageIds.length ? dbAll(`SELECT id FROM family_messages WHERE id IN (${tracked.familyMessageIds.map(() => '?').join(',')})`, ...tracked.familyMessageIds) : [];
    const fmIds = [...new Set([...fmRows.map((r) => Number(r.id)), ...(tracked.emergencyIds.length ? dbAll(`SELECT id FROM family_messages WHERE device_id = ? AND from_name = '紧急呼叫'`, deviceId).map((r) => Number(r.id)) : [])])];
    if (tracked.callIds.length) {
      dbRun(`DELETE FROM telephony_agent_jobs WHERE call_id IN (${tracked.callIds.map(() => '?').join(',')})`, ...tracked.callIds);
    }
    for (const id of recIds) dbRun('DELETE FROM call_records WHERE id = ?', id);
    for (const id of alertPlace === '0' ? [] : notifIds) dbRun('DELETE FROM app_notifications WHERE id = ?', id);
    for (const id of fmIds) dbRun('DELETE FROM family_messages WHERE id = ?', id);
    for (const id of tracked.emergencyIds) dbRun('DELETE FROM emergency_calls WHERE id = ?', id);
    for (const id of tracked.alertIds) dbRun('DELETE FROM alerts WHERE id = ?', id);
    if (tracked.apiKeyId) dbRun('DELETE FROM api_keys WHERE id = ?', tracked.apiKeyId);
    if (tracked.orgB) {
      for (const uid of tracked.users) { try { dbRun('DELETE FROM audit_logs WHERE app_user_id = ?', uid); } catch { /* ignore */ } }
      for (const uid of tracked.users) {
        for (const table of ['app_sessions', 'app_device_members', 'app_events', 'user_favorites']) {
          try { dbRun(`DELETE FROM ${table} WHERE ${table === 'app_sessions' || table === 'app_device_members' || table === 'user_favorites' ? 'user_id' : 'app_user_id'} = ?`, uid); } catch { /* ignore */ }
        }
      }
      for (const uid of tracked.users) {
        for (const table of ['app_notifications']) { try { dbRun(`DELETE FROM ${table} WHERE app_user_id = ?`, uid); } catch { /* ignore */ } }
        try { dbRun('DELETE FROM app_users WHERE id = ?', uid); } catch { /* ignore */ }
      }
      try { dbRun('DELETE FROM orgs WHERE id = ?', tracked.orgB); } catch { /* ignore */ }
    }
    // restore baseline call_rules + settings KVs (exact)
    if (baselineRules) {
      dbRun('UPDATE call_rules SET emergency_contacts=?, whitelist=?, blacklist=?, auto_answer=?, silence_minutes=?, silence_enabled=?, updated_at=? WHERE device_id=?',
        baselineRules.emergency_contacts, baselineRules.whitelist, baselineRules.blacklist, baselineRules.auto_answer, baselineRules.silence_minutes, baselineRules.silence_enabled, baselineRules.updated_at, deviceId);
    } else {
      dbRun('DELETE FROM call_rules WHERE device_id = ?', deviceId);
    }
    if (baselineKvTelephony) dbRun("UPDATE settings SET value = ? WHERE key = 'telephony'", baselineKvTelephony.value);
    else dbRun("DELETE FROM settings WHERE key = 'telephony'");
    if (baselineKvEmergency) dbRun("UPDATE settings SET value = ? WHERE key = 'call.emergency'", baselineKvEmergency.value);
    else dbRun("DELETE FROM settings WHERE key = 'call.emergency'");

    const countIn = (table, col, list) => list.length ? dbGet(`SELECT COUNT(*) AS c FROM ${table} WHERE ${col} IN (${list.map(() => '?').join(',')})`, ...list).c : 0;
    cleanup.emergencyRemaining = countIn('emergency_calls', 'id', tracked.emergencyIds);
    cleanup.alertsRemaining = countIn('alerts', 'id', tracked.alertIds);
    cleanup.callRecordsRemaining = countIn('call_records', 'id', recIds);
    cleanup.notificationsRemaining = countIn('app_notifications', 'id', notifIds);
    cleanup.familyMessagesRemaining = countIn('family_messages', 'id', fmIds);
    cleanup.usersRemaining = countIn('app_users', 'id', tracked.users);
    cleanup.apiKeysRemaining = tracked.apiKeyId ? dbGet('SELECT COUNT(*) AS c FROM api_keys WHERE id = ?', tracked.apiKeyId).c : 0;
    cleanup.orgBRemaining = tracked.orgB ? dbGet('SELECT COUNT(*) AS c FROM orgs WHERE id = ?', tracked.orgB).c : 0;
    cleanup.agentJobsRemaining = tracked.callIds.length ? dbGet(`SELECT COUNT(*) AS c FROM telephony_agent_jobs WHERE call_id IN (${tracked.callIds.map(() => '?').join(',')})`, ...tracked.callIds).c : 0;
    cleanup.baselineContactsRestored = true;
  } catch (e) {
    cleanup.error = e.stack || e.message;
  }
  report.cleanup.details = cleanup;
  report.checks.exactIdCleanup = !cleanup.error && Object.entries(cleanup).filter(([k]) => k !== 'baselineContactsRestored').every(([, v]) => v === 0);

  report.apiContract = {
    adminEmergencyContacts: 'GET /api/calls/emergency-contacts?deviceId= -> {ok, deviceId, contacts:[{name,number,priority,relation,enabled}]} (ordered by priority); PUT /api/calls/emergency-contacts {deviceId, contacts:[{name,number,priority?,relation?,enabled?}]} -> validate name/number/unique number/priority/order, audit call.emergency_contacts.update',
    adminEmergencySettings: 'GET/PUT /api/calls/emergency-settings {settings:{enabled,countdownSec,callTimeoutSec,maxAttemptsPerContact,scriptTitle,scriptBody}}; also GET/POST /api/settings callEmergency; audit call.emergency_settings.update',
    adminCallRules: 'POST /api/call-rules emergencyContacts validated & normalized (old [{name,number}] -> priority 1..n); GET /api/call-rules returns normalized ordered contacts + emergencySettings',
    deviceEmergencyContacts: "GET /robot/v1/devices/:sn/emergency-contacts (device API Key) -> {ok:true, contacts:[{name,number,priority,relation}], data:{contacts}} only enabled sorted; [] when none",
    deviceEmergencyEvents: "POST /robot/v1/devices/:sn/emergency-events (device API Key) {event:'detected'|'countdown'|'cancelled'|'dialing'|'connected'|'ended'|'failed'|'escalated'|'completed', trigger:'fall'|'voice'|'button'|'admin'|'test', mode:'ai'|'human', emergencyId?, callId?, contact?:{name,number,priority?}, message?, detail?, summary?, durationSec?, aiSpoken?, attempt?, contactsTried?, reason?} -> {ok:true, alertId, emergencyId, callId, status, data:{emergency,alert,callRecord,notificationCount,familyMessageId}}",
    deviceConfig: 'GET /robot/v1/devices/:sn/config -> data.config.call = {whitelist, blacklist, fallback_url, contacts(有序启用紧急联系人), emergency:{enabled,autoDial,countdownSec,callTimeoutSec,contacts,script:{title,body},scriptTitle,scriptBody,retry:{maxAttemptsPerContact},maxAttemptsPerContact}}',
    deviceCallsEvents: 'POST /robot/v1/devices/:sn/calls/events 扩展可选 mode(human|ai|emergency)/trigger/emergency/aiSpoken/summary/contactPriority；原字段与状态机兼容，ended/failed/rejected/cancelled 不被 dialing 覆盖',
    deviceCallsDial: 'POST /robot/v1/devices/:sn/calls/dial 可选 mode(human|ai|emergency，默认 human)，写入 call_records.mode/emergency/trigger(emergency 时 voice)',
    appNotifications: 'GET /api/app/v1/notifications?limit=&unread=1 -> {ok, unreadCount, notifications:[{id,type,title,body,deviceId,deviceName,orgId,relatedType,relatedId,payload,read,readAt,createdAt}]}; POST /api/app/v1/notifications/:id/read; POST /api/app/v1/notifications/read-all',
    existingMessages: 'emergency notifications also insert family_messages(from_name="紧急呼叫", status="done"), readable by owner/family via GET /api/app/v1/devices/:id/messages',
    defaults: { enabled: true, countdownSec: 10, callTimeoutSec: 30, maxAttemptsPerContact: 1, scriptTitle: '紧急呼叫通知', scriptBody: '您好，我是{device}的陪伴机器人。检测到{contactName}可能摔倒或需要紧急帮助，请尽快联系或查看。' },
  };

  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.ok = false;
  report.status = 'FAIL';
} finally {
  const stopped = srv ? await stopServer(srv) : true;
  await Promise.all([closeStub(hubStub && hubStub.server)]);
  let tempRemoved = false;
  try { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); tempRemoved = !tmpDir || !fs.existsSync(tmpDir); } catch { tempRemoved = false; }
  report.cleanup = Object.assign({ serverStopped: stopped, stubsClosed: true, tempDirRemoved: tempRemoved, tempDir: tmpDir ? path.basename(tmpDir) : '', screenshots: report.ui && report.ui.screenshots }, report.cleanup);
  if (!stopped || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
