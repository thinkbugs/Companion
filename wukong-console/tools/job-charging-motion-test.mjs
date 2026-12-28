#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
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
  ok: false, status: 'FAIL', generatedAt: new Date().toISOString(),
  feature: '4.36 充电时是否允许动作开关（全局 allowChargingMotion 默认 false / 设备级覆盖 / 任务级覆盖）',
  mode: 'isolated server + Hub/Companion stubs + headless Chrome Admin UI + rebuilt web/dist; no real robot state touched',
  checks: {}, scenarios: {}, apiContract: {}, ui: {}, cleanup: {},
  limitations: [
    '隔离环境使用 Hub/Companion stub（不触真实机器人状态）；真实 Companion /api/config/reload 端点由 App 侧提供，本测试验证 POST 调用与离线忽略/记录。',
    '任务级 allowChargingMotion 采用安全优先：同一任务内 config/params/guards 任一显式 false 即为 false；未声明时按设备级 > 全局 > 默认 false。',
    'Admin 页面验证通过隔离服务 + 无头 Chrome DOM 断言与截图完成；真实设备语音/动作未执行。',
    '仅修改 wukong-console（含 web/dist 重建）；未公网部署，未改 App/小程序/P0_TODO。',
    '设备级 override 通过现有 POST /api/devices/:id/settings 的 settings.allowChargingMotion 布尔值写入，null 清除覆盖；全局仅接受严格布尔值。',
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
  return new Promise((resolve) => { if (!s) return resolve(); try { s.closeAllConnections && s.closeAllConnections(); } catch {} s.close(() => resolve()); setTimeout(resolve, 1000).unref(); });
}
async function api(port, method, pathname, body, auth) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && auth.cookie) headers.Cookie = auth.cookie;
  if (auth && auth.csrf && !['GET', 'HEAD'].includes(method)) headers['x-csrf-token'] = auth.csrf;
  if (auth && auth.apiKey) headers['x-api-key'] = auth.apiKey;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data };
}
async function loginAdmin(port, user, csrf = true) {
  const raw = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user.username, password: user.password }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await raw.json().catch(() => null);
  if (raw.status !== 200 || !data) throw new Error(`login failed HTTP ${raw.status}`);
  const m = /wc_sid=([^;]+)/.exec(raw.headers.get('set-cookie') || '');
  if (!m) throw new Error('login missing cookie');
  return { cookie: `wc_sid=${m[1]}`, csrf: csrf ? data.csrf : '' };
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
  child.stdout.on('data', (c) => { logs.push(String(c)); if (logs.length > 300) logs.shift(); });
  child.stderr.on('data', (c) => { logs.push(String(c)); if (logs.length > 300) logs.shift(); });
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
async function waitFinal(port, auth, id, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const r = await api(port, 'GET', `/api/job-sessions/${id}`, undefined, auth);
    if (r.status === 200 && r.data && r.data.session) {
      last = r.data.session;
      if (['completed', 'failed', 'aborted'].includes(last.status)) return { session: last };
    }
    await sleep(100);
  }
  throw new Error(`session ${id} not finished (${last && last.status} ${last && last.error})`);
}

let srv = null;
let tmpDir = '';
let companionStub = null;
let hubStub = null;
let companionSensorMode = 'normal';
let companionSafetyMode = 'normal';
const companionReloads = [];
const hubCommands = [];
const hubHealth = { charging: true, battery: 50 };
const baseCompanion = {
  ok: true, irMm: 1200, ir: 1200, posture: 1, posture_name: '站立', postureAgeMs: 100,
  fallDetected: false, lastFallAt: null, obstacle: false, obstacleThresholdMm: 500,
};

function lastHubMoveCount() { return hubCommands.filter((c) => c.type === 'move').length; }
function lastHubActionCount() { return hubCommands.filter((c) => c.type === 'action').length; }

async function runScenario({ port, auth, deviceId, name, jobCode, params = {} }) {
  hubCommands.length = 0;
  const start = await api(port, 'POST', '/api/job-sessions', { deviceId, jobCode, params, goal: `charging-motion-${name}` }, auth);
  if (start.status !== 200 || !start.data || !start.data.session) throw new Error(`${name}: start failed ${start.status} ${JSON.stringify(start.data)}`);
  const id = start.data.session.id;
  const { session } = await waitFinal(port, auth, id);
  const evResp = await api(port, 'GET', `/api/job-sessions/${id}/events`, undefined, auth);
  const events = (evResp.data && evResp.data.events) || [];
  const result = {
    id, name, jobCode, params, status: session.status, error: session.error || '',
    steps: (session.steps || []).map((s) => ({ seq: s.seq, tool: s.tool, status: s.status, error: s.error || '' })),
    toolCalls: (session.toolCalls || []).map((c) => {
      let parsed = null;
      try { parsed = c.result_json ? JSON.parse(c.result_json) : null; } catch {}
      return { tool: c.tool, status: c.status, code: parsed && parsed.code, error: parsed && parsed.error, ok: parsed && parsed.ok };
    }),
    errorEvent: (events.find((e) => e.type === 'error') || {}).payload || null,
    safetyEvents: events.filter((e) => e.type === 'safety').map((e) => e.payload || {}),
    hubMove: lastHubMoveCount(),
    hubAction: lastHubActionCount(),
    hubTypes: hubCommands.map((c) => c.type),
  };
  report.scenarios[name] = result;
  return result;
}

async function getRobotConfig(port, apiKey, sn) {
  const res = await fetch(`http://127.0.0.1:${port}/robot/v1/devices/${encodeURIComponent(sn)}/config`, {
    headers: { 'x-api-key': apiKey },
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

async function runUiChecks({ port, admin, deviceId, sn }) {
  const out = { ok: false, steps: {}, screenshots: {}, consoleErrors: [], failedResources: [], expectedAuth401: 0 };
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  if (!fs.existsSync(CHROME)) throw new Error(`Chrome not found: ${CHROME}`);
  const debugPort = await freePort();
  const profile = path.join(tmpDir, 'chrome-profile');
  fs.rmSync(profile, { recursive: true, force: true });
  const child = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1440,1100', 'about:blank',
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
        if (resp && resp.status >= 400) out.failedResources.push({ status: resp.status, url: resp.url });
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
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false }, sessionId);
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
    // login via UI
    await navigate(`http://127.0.0.1:${port}/#/login`, 1500);
    const loginState = await evaluate(`(() => {
      const ins=[...document.querySelectorAll('input')];
      if(ins.length<2) return {inputs:ins.length};
      const set=(el,v)=>{const d=Object.getOwnPropertyDescriptor(el.__proto__,'value'); if(d&&d.set) d.set.call(el,v); else el.value=v; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));};
      set(ins[0], ${JSON.stringify(admin.username)}); set(ins[1], ${JSON.stringify(admin.password)});
      const btn=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='登录');
      if(btn) btn.click();
      return {inputs:ins.length, clicked:!!btn};
    })()`);
    out.steps.loginState = loginState;
    await sleep(2200);
    const loggedHash = await evaluate(`location.hash`);
    out.steps.loggedHash = loggedHash;

    // Settings page: initial false state, switch, save
    await navigate(`http://127.0.0.1:${port}/#/settings`, 2200);
    const before = await evaluate(`(() => {
      const card=document.querySelector('#motion-charging-card');
      return { hasCard:!!card, text: card ? card.innerText : '', hasSwitch: !!(card && card.querySelector('.el-switch')), globalTag: card && card.querySelector('.el-tag') ? card.querySelector('.el-tag').innerText : '' };
    })()`);
    out.steps.settingsBefore = before;
    await screenshot('job-charging-motion-settings.png');
    const toggleSave = await evaluate(`(async () => {
      const card=document.querySelector('#motion-charging-card');
      if(!card) return {ok:false,error:'no card'};
      const sw=card.querySelector('.el-switch');
      if(!sw) return {ok:false,error:'no switch'};
      if(!sw.classList.contains('is-checked')) sw.click();
      await new Promise(r=>setTimeout(r,300));
      const textAfterToggle=card.innerText;
      const save=[...card.querySelectorAll('button')].find(b=>b.textContent.includes('保存开关'));
      if(!save) return {ok:false,error:'no save button', textAfterToggle};
      save.click();
      await new Promise(r=>setTimeout(r,1600));
      const tag=card.querySelector('.el-tag');
      return {ok:true, textAfterToggle, tagAfterSave: tag ? tag.innerText : '', cardText: card.innerText};
    })()`);
    out.steps.settingsAfter = toggleSave;
    await screenshot('job-charging-motion-settings-enabled.png');
    const afterSaveApi = await api(port, 'GET', '/api/settings', undefined, await loginAdmin(port, admin));
    out.steps.settingsApiAfterUi = { status: afterSaveApi.status, motion: afterSaveApi.data && afterSaveApi.data.motion, allowChargingMotion: afterSaveApi.data && afterSaveApi.data.allowChargingMotion };

    // Device detail page: capability tab, device motion card, deny override save
    await navigate(`http://127.0.0.1:${port}/#/devices/${deviceId}`, 2200);
    const tabClick = await evaluate(`(() => {
      const tab=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('能力设置'));
      if(!tab) return {ok:false, tabs:[...document.querySelectorAll('.el-tabs__item')].map(x=>x.textContent.trim())};
      tab.click();
      return {ok:true};
    })()`);
    await sleep(700);
    const deviceBefore = await evaluate(`(() => {
      const card=document.querySelector('#device-motion-card');
      return { hasCard:!!card, text: card ? card.innerText : '', radios: card ? [...card.querySelectorAll('.el-radio-button')].map(x=>x.innerText.trim()) : [] };
    })()`);
    out.steps.deviceBefore = deviceBefore;
    await screenshot('job-charging-motion-device.png');
    const deviceSave = await evaluate(`(async () => {
      const card=document.querySelector('#device-motion-card');
      if(!card) return {ok:false,error:'no device card'};
      const deny=[...card.querySelectorAll('.el-radio-button')].find(x=>x.textContent.includes('禁止充电时动作'));
      if(!deny) return {ok:false,error:'no deny radio'};
      deny.click();
      await new Promise(r=>setTimeout(r,250));
      const save=[...card.querySelectorAll('button')].find(b=>b.textContent.includes('保存充电动作设置'));
      if(!save) return {ok:false,error:'no device save'};
      save.click();
      await new Promise(r=>setTimeout(r,1200));
      const tag=card.querySelector('.el-tag');
      return {ok:true, tagAfterSave: tag ? tag.innerText : '', cardText: card.innerText};
    })()`);
    out.steps.deviceAfter = deviceSave;
    await screenshot('job-charging-motion-device-denied.png');
    const deviceApi = await api(port, 'GET', `/api/devices/${deviceId}`, undefined, await loginAdmin(port, admin));
    out.steps.deviceApiAfterUi = { status: deviceApi.status, motion: deviceApi.data && deviceApi.data.motion, override: deviceApi.data && deviceApi.data.settings && deviceApi.data.settings.allowChargingMotion };

    out.ok = !!(before.hasCard && before.hasSwitch && before.text.includes('允许充电时执行动作') && before.text.includes('大厅常插电接待') && before.text.includes('表演/展示请关闭并拔电') && before.globalTag.includes('禁止')
      && toggleSave.ok && toggleSave.tagAfterSave.includes('允许') && afterSaveApi.data && afterSaveApi.data.allowChargingMotion === true
      && deviceBefore.hasCard && deviceBefore.text.includes('充电时动作（本设备）') && deviceBefore.text.includes('表演/展示请关闭并拔电')
      && deviceSave.ok && deviceSave.tagAfterSave.includes('禁止') && deviceApi.data && deviceApi.data.motion && deviceApi.data.motion.deviceOverride === false && deviceApi.data.motion.allowChargingMotion === false
      && out.consoleErrors.length === 0);
    return out;
  } finally {
    try { if (ws) ws.close(); } catch {}
    try { child.kill('SIGTERM'); } catch {}
    await sleep(300);
    try { child.kill('SIGKILL'); } catch {}
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}

try {
  // 1) Stubs
  companionStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/api/config/reload') {
      companionReloads.push({ at: Date.now(), method: req.method, pathname: u.pathname, hasToken: u.searchParams.has('t') });
      jsonResponse(res, 200, { ok: true, reloaded: true });
      return;
    }
    if (u.pathname === '/api/status' || u.pathname === '/api/health') {
      jsonResponse(res, 200, { ok: true, versionName: 'isolated-stub', status: 'online' });
      return;
    }
    if (u.pathname === '/api/custom-actions') {
      jsonResponse(res, 200, { ok: true, actions: [] });
      return;
    }
    if (u.pathname === '/api/sensor' || u.pathname === '/api/safety') {
      if (u.pathname === '/api/sensor' && companionSensorMode === 'obstacle') {
        jsonResponse(res, 200, { ...baseCompanion, irMm: 200, ir: 200 });
        return;
      }
      if (u.pathname === '/api/safety' && companionSafetyMode === 'fall') {
        jsonResponse(res, 200, { ...baseCompanion, posture: 7, posture_name: '侧躺', fallDetected: true });
        return;
      }
      jsonResponse(res, 200, { ...baseCompanion });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: `companion stub no route ${u.pathname}` });
  });
  hubStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    const body = await readReqBody(req);
    if (u.pathname === '/health') {
      jsonResponse(res, 200, { ok: true, version: 'stub', devices: 1, online: 1, providers: { llm: { model: 'stub', keySet: false }, tts: { model: 'stub', keySet: false }, asr: { model: 'stub', keySet: false }, embedding: { model: 'stub', docs: 0, chunks: 0, dims: 0, enabled: false } } });
      return;
    }
    if (u.pathname === '/settings' && req.method === 'GET') {
      jsonResponse(res, 200, {
        ok: true,
        providers: {
          llm: { baseUrl: '', model: 'stub', keySet: false, temperature: 0.7, maxTokens: 512, timeoutMs: 60000, backups: [] },
          tts: { url: '', model: 'stub', keySet: false, voice: '', sampleRate: 24000, volume: 60, rate: 1, instruction: '', backups: [] },
          asr: { url: '', model: 'stub', keySet: false },
          embedding: { enabled: false, baseUrl: '', model: 'stub', keySet: false, timeoutMs: 2000 },
        },
        routing: { vectorMinScore: 0.35, vectorWeight: 0.6, lexicalWeight: 0.4 },
        skills: { allowHosts: [] },
      });
      return;
    }
    if (u.pathname === '/devices' && req.method === 'GET') {
      jsonResponse(res, 200, { ok: true, devices: [] });
      return;
    }
    if (u.pathname.endsWith('/command') && req.method === 'POST') {
      const sn = decodeURIComponent((u.pathname.match(/^\/devices\/([^/]+)\/command$/) || [])[1] || '');
      hubCommands.push({ sn, type: String(body.type || ''), payload: body.payload || {}, at: Date.now() });
      if (body.type === 'health') {
        jsonResponse(res, 200, { ok: true, battery: hubHealth.battery, charging: hubHealth.charging, posture: 1, posture_name: '站立', privacy: false, voicePaused: false, volume: 0.7, network: 'stub' });
        return;
      }
      if (['action', 'move', 'stop', 'stop-motion', 'expression', 'behavior'].includes(body.type)) {
        jsonResponse(res, 200, { ok: true, code: 0, resultCode: 0 });
        return;
      }
      jsonResponse(res, 200, { ok: true, code: 0 });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: `hub stub no route ${u.pathname}` });
  });

  // 2) Isolated server
  const port = await freePort();
  const admin = { username: 'admin', password: 'MotionTest@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-charging-motion-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port,
    hubUrl: `http://127.0.0.1:${hubStub.port}`, hubToken: 'isolated-motion-test-token',
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion',
    companionPort: companionStub.port, companionToken: '',
    sessionTtlHours: 1, admin,
    robots: [{ sn: 'ISOLATEDCHG01', name: '隔离充电动作测试设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  srv = await startServer(port, cfgPath, tmpDir);
  const auth = await loginAdmin(port, admin);
  report.isolated = { dataDir: path.basename(tmpDir), port, companionPort: companionStub.port, hubPort: hubStub.port };
  report.apiContract = {
    globalRead: 'GET /api/settings -> { motion: { allowChargingMotion, explicit, devices:[{id,sn,name,protocol,deviceOverride,effective,source}] }, allowChargingMotion } (perm settings:read)',
    globalWrite: 'PUT|POST /api/settings body { motion:{allowChargingMotion:boolean} } or { allowChargingMotion:boolean } -> { ok, allowChargingMotion, motion, reloads } (perm settings:write; strict boolean)',
    deviceOverride: 'POST /api/devices/:id/settings body { settings:{allowChargingMotion:boolean|null} } -> persists device.settings.allowChargingMotion; null clears override; { ok, settings, motion, reload, reloads } (perm devices:write)',
    deviceRead: 'GET /api/devices/:id -> { device, settings, motion:{allowChargingMotion,global,deviceOverride,source} }',
    companionConfig: 'GET /robot/v1/devices/:sn/config (device key, devices:read) -> data.config.motion.allow_charging:boolean',
    companionReload: 'POST /api/config/reload (query t=companionToken if configured); best-effort on global/device settings change, offline ignored and recorded in audit detail.reloads + server log',
    taskOverride: 'job definition config_json / job_versions.guards_json / job_versions.manifest_json params|guards (and session params) allowChargingMotion; any explicit false is safety-first and wins over device/global',
    precedence: 'task (any false wins else true) > device.settings.allowChargingMotion (boolean) > global motion.settings.allowChargingMotion (default false)',
    hubSnapshot: 'snapshot.devices[].motion.allow_charging mirrors effective device/global policy (existing fields unchanged)',
  };
  report.checks.serverHealth = true;

  const devResp = await api(port, 'GET', '/api/devices', undefined, auth);
  const device = (devResp.data && devResp.data.devices || [])[0];
  if (!device) throw new Error('seeded device missing');
  const deviceId = device.id;
  const sn = device.sn;
  report.device = { id: deviceId, sn };

  // API key for robot-compat config read
  const keyResp = await api(port, 'POST', '/api/api-keys', { name: 'motion-config-key', scopes: ['devices:read'] }, auth);
  expect(keyResp.status === 200 && keyResp.data && keyResp.data.secret, `api key create=${keyResp.status}`);
  const apiKey = keyResp.data.secret;

  // second device on 127.0.0.2 to exercise offline reload ignore/log
  const offResp = await api(port, 'POST', '/api/devices', { sn: 'ISOLATEDCHGOFF01', name: '离线设备', ip: '127.0.0.2', sdkPort: 8800 }, auth);
  expect(offResp.status === 200 && offResp.data && offResp.data.device, `offline device create=${offResp.status} ${JSON.stringify(offResp.data)}`);
  const offlineDeviceId = offResp.data.device.id;
  report.devices = { primaryId: deviceId, primarySn: sn, offlineId: offlineDeviceId };

  // 3) Jobs
  const moveStep = { seq: 1, kind: 'act', title: '充电移动测试', tool: 'move', args: { dir: 'front', steps: 1 } };
  const gestureStep = { seq: 1, kind: 'act', title: '充电动作测试', tool: 'gesture', args: { id: '017', name: '017' } };
  const normalGuards = { maxMoveSteps: 20, maxTurnSteps: 10, minIrMm: 0, postureStaleMs: 30000 };
  async function createJob({ code, config, manifest, guards, tools }) {
    const r = await api(port, 'POST', '/api/jobs', {
      code, name: code, role: 'inspector', description: '4.36 charging motion test', config: config || {},
      manifest: manifest || { code, name: code, role: 'inspector', description: '', prompt: '', tools: tools || ['move'], steps: [moveStep] },
      prompt: '', tools: tools || ['move'], guards: guards || normalGuards,
    }, auth);
    expect(r.status === 200, `job create ${code} HTTP ${r.status} ${JSON.stringify(r.data)}`);
  }
  await createJob({ code: 'cm_move', tools: ['move'], manifest: { code: 'cm_move', name: 'cm_move', role: 'inspector', description: '', prompt: '', tools: ['move'], steps: [moveStep] } });
  await createJob({ code: 'cm_gesture', tools: ['gesture'], manifest: { code: 'cm_gesture', name: 'cm_gesture', role: 'inspector', description: '', prompt: '', tools: ['gesture'], steps: [gestureStep] } });
  await createJob({ code: 'cm_task_guard_false_move', tools: ['move'], guards: { ...normalGuards, allowChargingMotion: false }, manifest: { code: 'cm_task_guard_false_move', name: 'cm_task_guard_false_move', role: 'inspector', description: '', prompt: '', tools: ['move'], steps: [moveStep] } });
  await createJob({ code: 'cm_task_config_false_gesture', config: { allowChargingMotion: false }, tools: ['gesture'], manifest: { code: 'cm_task_config_false_gesture', name: 'cm_task_config_false_gesture', role: 'inspector', description: '', prompt: '', tools: ['gesture'], steps: [gestureStep] } });
  await createJob({ code: 'cm_task_params_false_move', tools: ['move'], manifest: { code: 'cm_task_params_false_move', name: 'cm_task_params_false_move', role: 'inspector', description: '', prompt: '', tools: ['move'], params: { allowChargingMotion: false }, steps: [moveStep] } });
  await createJob({ code: 'cm_task_true_both', config: { allowChargingMotion: true }, tools: ['move', 'gesture'], manifest: { code: 'cm_task_true_both', name: 'cm_task_true_both', role: 'inspector', description: '', prompt: '', tools: ['move', 'gesture'], steps: [moveStep, { ...gestureStep, seq: 2, title: '充电动作测试2' }] } });
  report.checks.jobsPrepared = true;

  // 4) Defaults: global false, config false, move/gesture blocked
  hubHealth.charging = true; hubHealth.battery = 50;
  const s0 = await api(port, 'GET', '/api/settings', undefined, auth);
  const d0 = await api(port, 'GET', `/api/devices/${deviceId}`, undefined, auth);
  const cfg0 = await getRobotConfig(port, apiKey, sn);
  report.scenarios.defaultRead = { settings: s0.data && { motion: s0.data.motion, allowChargingMotion: s0.data.allowChargingMotion }, deviceMotion: d0.data && d0.data.motion, configMotion: cfg0.data && cfg0.data.data && cfg0.data.data.config && cfg0.data.data.config.motion };
  expect(s0.status === 200 && s0.data && s0.data.motion && s0.data.motion.allowChargingMotion === false && s0.data.allowChargingMotion === false, 'settings default false');
  expect(d0.status === 200 && d0.data && d0.data.motion && d0.data.motion.allowChargingMotion === false && d0.data.motion.source === 'default', 'device default false');
  expect(cfg0.status === 200 && cfg0.data && cfg0.data.ok === true && cfg0.data.data.config.motion && cfg0.data.data.config.motion.allow_charging === false, 'config default false');
  report.checks.settingsDefaultFalse = true;
  report.checks.configDefaultMotionFalse = true;

  const defMove = await runScenario({ port, auth, deviceId, name: 'default_move_blocked', jobCode: 'cm_move' });
  expect(defMove.status === 'failed' && /充电/.test(defMove.error) && defMove.hubMove === 0, `default move=${JSON.stringify(defMove)}`);
  expect(defMove.steps[0].error.includes('机器人正在充电，已跳过移动'), `default move step=${defMove.steps[0].error}`);
  expect(defMove.toolCalls.some((c) => c.code === 'charging'), 'default move call code charging');
  report.checks.defaultFalseBlocksMove = true;
  const defGesture = await runScenario({ port, auth, deviceId, name: 'default_gesture_blocked', jobCode: 'cm_gesture' });
  expect(defGesture.status === 'failed' && /充电/.test(defGesture.error) && defGesture.hubAction === 0 && defGesture.steps[0].error.includes('机器人正在充电，已跳过动作'), `default gesture=${JSON.stringify(defGesture)}`);
  report.checks.defaultFalseBlocksGesture = true;

  // 5) Global true via PUT; reload stub; readback; audit; offline ignore/log
  const reloadBase = companionReloads.length;
  const putTrue = await api(port, 'PUT', '/api/settings', { motion: { allowChargingMotion: true } }, auth);
  const reloadPrimary = companionReloads.slice(reloadBase).find((x) => x.method === 'POST' && x.pathname === '/api/config/reload');
  expect(putTrue.status === 200 && putTrue.data && putTrue.data.ok === true && putTrue.data.allowChargingMotion === true && putTrue.data.motion && putTrue.data.motion.allowChargingMotion === true, `put true=${putTrue.status} ${JSON.stringify(putTrue.data)}`);
  expect(reloadPrimary, 'companion reload called POST /api/config/reload');
  const primaryReload = (putTrue.data.reloads || []).find((x) => x.deviceId === deviceId);
  const offlineReload = (putTrue.data.reloads || []).find((x) => x.deviceId === offlineDeviceId);
  expect(primaryReload && primaryReload.ok === true, `primary reload=${JSON.stringify(putTrue.data.reloads)}`);
  expect(offlineReload && offlineReload.ok === false && offlineReload.code === 'companion_offline', `offline reload=${JSON.stringify(putTrue.data.reloads)}`);
  await sleep(200);
  const logsNow = srv.logs.join('');
  expect(logsNow.includes('[motion-config]') && logsNow.includes('ISOLATEDCHGOFF01') && logsNow.includes('companion_offline'), 'offline reload warning logged');
  const getTrue = await api(port, 'GET', '/api/settings', undefined, auth);
  expect(getTrue.data && getTrue.data.motion && getTrue.data.motion.allowChargingMotion === true && getTrue.data.allowChargingMotion === true, 'settings readback true');
  const primaryRow = getTrue.data.motion.devices.find((x) => x.id === deviceId);
  expect(primaryRow && primaryRow.effective === true && primaryRow.source === 'global' && primaryRow.deviceOverride === null, `settings device row=${JSON.stringify(primaryRow)}`);
  const cfgTrue = await getRobotConfig(port, apiKey, sn);
  expect(cfgTrue.status === 200 && cfgTrue.data.data.config.motion.allow_charging === true, `config true=${JSON.stringify(cfgTrue.data)}`);
  const audits = await api(port, 'GET', '/api/audit?action=settings.motion&limit=20', undefined, auth);
  const motionAudits = (audits.data && audits.data.logs) || [];
  const lastMotionAudit = motionAudits.find((l) => l.action === 'settings.motion.update' && l.detail && l.detail.newValue === true);
  expect(lastMotionAudit && lastMotionAudit.detail.oldValue === false && Array.isArray(lastMotionAudit.detail.reloads) && lastMotionAudit.detail.reloads.some((x) => x.deviceId === offlineDeviceId && x.ok === false), `motion audit=${JSON.stringify(motionAudits.slice(0, 3))}`);
  report.scenarios.globalTrue = {
    put: putTrue.data, readback: { allowChargingMotion: getTrue.data.allowChargingMotion, motion: getTrue.data.motion }, configMotion: cfgTrue.data.data.config.motion,
    reloads: putTrue.data.reloads, reloadHit: reloadPrimary, audit: lastMotionAudit,
  };
  report.checks.globalPutValidatedAndPersisted = true;
  report.checks.globalReloadCalledStub = true;
  report.checks.globalOfflineDeviceIgnoredLogged = true;
  report.checks.auditSettingsMotion = true;

  // permissions + invalid validation
  const anonGet = await api(port, 'GET', '/api/settings');
  const anonPut = await api(port, 'PUT', '/api/settings', { motion: { allowChargingMotion: false } });
  expect(anonGet.status === 401 && anonPut.status === 401, `anon statuses ${anonGet.status}/${anonPut.status}`);
  const lowUser = { username: 'motion_viewer', password: 'MotionView@2026' };
  const mkUser = await api(port, 'POST', '/api/users', { username: lowUser.username, password: lowUser.password, role: 'city_manager', displayName: '受限账号' }, auth);
  expect(mkUser.status === 200, `create low user=${mkUser.status} ${JSON.stringify(mkUser.data)}`);
  const lowAuth = await loginAdmin(port, lowUser);
  const lowGet = await api(port, 'GET', '/api/settings', undefined, lowAuth);
  const lowPut = await api(port, 'PUT', '/api/settings', { motion: { allowChargingMotion: false } }, lowAuth);
  expect(lowGet.status === 403 && lowPut.status === 403, `low role statuses ${lowGet.status}/${lowPut.status}`);
  const inv1 = await api(port, 'PUT', '/api/settings', { motion: { allowChargingMotion: 'yes' } }, auth);
  const inv2 = await api(port, 'PUT', '/api/settings', { motion: { allowChargingMotion: 1 } }, auth);
  const inv3 = await api(port, 'PUT', '/api/settings', { allowChargingMotion: null }, auth);
  const inv4 = await api(port, 'PUT', '/api/settings', { motion: 'true' }, auth);
  expect(inv1.status === 400 && inv1.data && inv1.data.code === 'invalid_allow_charging_motion', `inv1=${JSON.stringify(inv1.data)}`);
  expect(inv2.status === 400 && inv3.status === 400 && inv4.status === 400, `inv statuses ${inv1.status}/${inv2.status}/${inv3.status}/${inv4.status}`);
  const invDev = await api(port, 'POST', `/api/devices/${deviceId}/settings`, { settings: { allowChargingMotion: 'false' } }, auth);
  expect(invDev.status === 400 && invDev.data && invDev.data.code === 'invalid_allow_charging_motion', `invDev=${JSON.stringify(invDev.data)}`);
  const stillTrue = await api(port, 'GET', '/api/settings', undefined, auth);
  expect(stillTrue.data.allowChargingMotion === true, 'invalid payloads must not change setting');
  report.scenarios.permissions = { anonGet: anonGet.status, anonPut: anonPut.status, lowGet: lowGet.status, lowPut: lowPut.status, invalid: [inv1.status, inv2.status, inv3.status, inv4.status, invDev.status] };
  report.checks.permissionsEnforced = true;
  report.checks.invalidValuesRejected = true;

  // 6) Global true: job move/gesture allowed; low battery/obstacle/safety still enforced
  hubHealth.charging = true; hubHealth.battery = 50; companionSensorMode = 'normal'; companionSafetyMode = 'normal';
  const gMove = await runScenario({ port, auth, deviceId, name: 'global_true_move_allowed', jobCode: 'cm_move' });
  expect(gMove.status === 'completed' && gMove.hubMove === 1 && gMove.steps[0].status === 'done', `global move=${JSON.stringify(gMove)}`);
  const gGesture = await runScenario({ port, auth, deviceId, name: 'global_true_gesture_allowed', jobCode: 'cm_gesture' });
  expect(gGesture.status === 'completed' && gGesture.hubAction === 1 && gGesture.steps[0].status === 'done', `global gesture=${JSON.stringify(gGesture)}`);
  report.checks.globalTrueJobMoveAllowed = true;
  report.checks.globalTrueJobGestureAllowed = true;

  // direct Admin command respects policy too
  hubCommands.length = 0;
  const adminCmd = await api(port, 'POST', `/api/devices/${deviceId}/command`, { type: 'move', payload: { dir: 'forward', step: 1 } }, auth);
  expect(adminCmd.status === 200 && adminCmd.data && adminCmd.data.ok === true && lastHubMoveCount() === 1, `admin command allowed=${adminCmd.status} ${JSON.stringify(adminCmd.data)}`);
  report.checks.adminDirectCommandAllowedWhenChargingAllowed = true;

  // low battery <20 still blocks move/gesture when charging allowed
  hubHealth.charging = true; hubHealth.battery = 15;
  const lowMove = await runScenario({ port, auth, deviceId, name: 'charging_allowed_low_battery_move', jobCode: 'cm_move' });
  expect(lowMove.status === 'failed' && lowMove.steps[0].error.includes('电量过低') && lowMove.toolCalls.some((c) => c.code === 'low_battery') && lowMove.hubMove === 0, `low move=${JSON.stringify(lowMove)}`);
  const lowGesture = await runScenario({ port, auth, deviceId, name: 'charging_allowed_low_battery_gesture', jobCode: 'cm_gesture' });
  expect(lowGesture.status === 'failed' && lowGesture.steps[0].error.includes('电量过低') && lowGesture.toolCalls.some((c) => c.code === 'low_battery') && lowGesture.hubAction === 0, `low gesture=${JSON.stringify(lowGesture)}`);
  report.checks.chargingAllowedLowBatteryStillBlocks = true;

  // obstacle still blocks forward move when charging allowed
  hubHealth.battery = 50; companionSensorMode = 'obstacle'; companionSafetyMode = 'normal';
  const obsMove = await runScenario({ port, auth, deviceId, name: 'charging_allowed_obstacle_move', jobCode: 'cm_move' });
  expect(obsMove.status === 'failed' && (obsMove.steps[0].error.includes('前方障碍过近') || obsMove.steps[0].error.includes('obstacle')) && obsMove.toolCalls.some((c) => c.code === 'obstacle_too_close') && obsMove.hubMove === 0, `obstacle move=${JSON.stringify(obsMove)}`);
  report.checks.chargingAllowedObstacleStillBlocks = true;
  companionSensorMode = 'normal';

  // safety guard (fall) still aborts when charging allowed
  companionSafetyMode = 'fall';
  const fallMove = await runScenario({ port, auth, deviceId, name: 'charging_allowed_safety_fall', jobCode: 'cm_move' });
  expect(fallMove.status === 'failed' && /fall_detected/.test(fallMove.error) && fallMove.hubMove === 0, `fall move=${JSON.stringify(fallMove)}`);
  report.checks.chargingAllowedSafetyFallStillBlocks = true;
  companionSafetyMode = 'normal';

  // 7) Device-level override false overrides global true
  hubHealth.charging = true; hubHealth.battery = 50; companionSensorMode = 'normal'; companionSafetyMode = 'normal';
  const devReloadBase = companionReloads.length;
  const devFalse = await api(port, 'POST', `/api/devices/${deviceId}/settings`, { settings: { allowChargingMotion: false } }, auth);
  expect(devFalse.status === 200 && devFalse.data && devFalse.data.settings && devFalse.data.settings.allowChargingMotion === false && devFalse.data.motion && devFalse.data.motion.deviceOverride === false && devFalse.data.motion.allowChargingMotion === false && devFalse.data.motion.source === 'device' && devFalse.data.reload && devFalse.data.reload.ok === true, `device false=${devFalse.status} ${JSON.stringify(devFalse.data)}`);
  expect(companionReloads.slice(devReloadBase).some((x) => x.method === 'POST' && x.pathname === '/api/config/reload'), 'device reload hit');
  const cfgDevFalse = await getRobotConfig(port, apiKey, sn);
  expect(cfgDevFalse.data.data.config.motion.allow_charging === false, 'config device false');
  const dFalseMove = await runScenario({ port, auth, deviceId, name: 'device_false_over_global_true_move', jobCode: 'cm_move' });
  expect(dFalseMove.status === 'failed' && dFalseMove.steps[0].error.includes('机器人正在充电，已跳过移动') && dFalseMove.hubMove === 0, `device false move=${JSON.stringify(dFalseMove)}`);
  const dFalseGesture = await runScenario({ port, auth, deviceId, name: 'device_false_over_global_true_gesture', jobCode: 'cm_gesture' });
  expect(dFalseGesture.status === 'failed' && dFalseGesture.steps[0].error.includes('机器人正在充电，已跳过动作') && dFalseGesture.hubAction === 0, `device false gesture=${JSON.stringify(dFalseGesture)}`);
  const dFalseAudit = await api(port, 'GET', '/api/audit?action=device.settings&limit=20', undefined, auth);
  const devSettingsAudit = (dFalseAudit.data.logs || []).find((l) => l.target === sn && l.detail && l.detail.motion && l.detail.motion.deviceOverride === false);
  expect(devSettingsAudit && Array.isArray(devSettingsAudit.detail.reloads), 'device settings audit with reloads');
  report.checks.deviceFalseOverridesGlobalTrue = true;
  report.checks.auditDeviceSettings = true;

  // clear override -> follow global true
  const clearReloadBase = companionReloads.length;
  const clear = await api(port, 'POST', `/api/devices/${deviceId}/settings`, { settings: { allowChargingMotion: null } }, auth);
  expect(clear.status === 200 && clear.data.motion && clear.data.motion.deviceOverride === null && clear.data.motion.allowChargingMotion === true && clear.data.motion.source === 'global', `clear override=${JSON.stringify(clear.data)}`);
  expect(Object.prototype.hasOwnProperty.call(clear.data.settings, 'allowChargingMotion') === false, 'cleared override removed from settings');
  expect(companionReloads.slice(clearReloadBase).length >= 1, 'clear override reload hit');
  const cfgClear = await getRobotConfig(port, apiKey, sn);
  expect(cfgClear.data.data.config.motion.allow_charging === true, 'config restored global true');
  report.checks.deviceOverrideClearRestoresGlobal = true;

  // 8) Device-level true overrides global false
  const setGlobalFalse = await api(port, 'PUT', '/api/settings', { motion: { allowChargingMotion: false } }, auth);
  expect(setGlobalFalse.status === 200 && setGlobalFalse.data.allowChargingMotion === false, 'set global false');
  const cfgFalse2 = await getRobotConfig(port, apiKey, sn);
  expect(cfgFalse2.data.data.config.motion.allow_charging === false, 'config global false');
  const devTrue = await api(port, 'POST', `/api/devices/${deviceId}/settings`, { settings: { allowChargingMotion: true } }, auth);
  expect(devTrue.status === 200 && devTrue.data.motion && devTrue.data.motion.deviceOverride === true && devTrue.data.motion.allowChargingMotion === true && devTrue.data.motion.source === 'device', `device true=${JSON.stringify(devTrue.data)}`);
  const cfgTrue2 = await getRobotConfig(port, apiKey, sn);
  expect(cfgTrue2.data.data.config.motion.allow_charging === true, 'config device true over global false');
  const dTrueMove = await runScenario({ port, auth, deviceId, name: 'device_true_over_global_false_move', jobCode: 'cm_move' });
  expect(dTrueMove.status === 'completed' && dTrueMove.hubMove === 1, `device true move=${JSON.stringify(dTrueMove)}`);
  report.checks.deviceTrueOverridesGlobalFalse = true;
  // clear device override back to follow false
  const clear2 = await api(port, 'POST', `/api/devices/${deviceId}/settings`, { settings: { allowChargingMotion: null } }, auth);
  expect(clear2.status === 200 && clear2.data.motion && clear2.data.motion.deviceOverride === null && clear2.data.motion.allowChargingMotion === false && clear2.data.motion.source === 'global', `clear2=${JSON.stringify(clear2.data)}`);

  // 9) Task-level overrides (global true, device override null)
  const setGlobalTrue2 = await api(port, 'PUT', '/api/settings', { motion: { allowChargingMotion: true } }, auth);
  expect(setGlobalTrue2.status === 200 && setGlobalTrue2.data.allowChargingMotion === true, 'global true again');
  hubHealth.charging = true; hubHealth.battery = 50;
  const taskGuard = await runScenario({ port, auth, deviceId, name: 'task_guards_false_over_global_true_move', jobCode: 'cm_task_guard_false_move' });
  expect(taskGuard.status === 'failed' && taskGuard.steps[0].error.includes('机器人正在充电，已跳过移动') && taskGuard.hubMove === 0, `task guard false=${JSON.stringify(taskGuard)}`);
  report.checks.taskGuardsFalseOverridesGlobalTrue = true;
  const taskConfig = await runScenario({ port, auth, deviceId, name: 'task_config_false_over_global_true_gesture', jobCode: 'cm_task_config_false_gesture' });
  expect(taskConfig.status === 'failed' && taskConfig.steps[0].error.includes('机器人正在充电，已跳过动作') && taskConfig.hubAction === 0, `task config false=${JSON.stringify(taskConfig)}`);
  report.checks.taskConfigFalseOverridesGlobalTrue = true;
  const taskParams = await runScenario({ port, auth, deviceId, name: 'task_params_false_over_global_true_move', jobCode: 'cm_task_params_false_move' });
  expect(taskParams.status === 'failed' && taskParams.steps[0].error.includes('机器人正在充电，已跳过移动') && taskParams.hubMove === 0, `task params false=${JSON.stringify(taskParams)}`);
  report.checks.taskParamsFalseOverridesGlobalTrue = true;
  const sessParams = await runScenario({ port, auth, deviceId, name: 'session_params_false_over_global_true_move', jobCode: 'cm_move', params: { allowChargingMotion: false } });
  expect(sessParams.status === 'failed' && sessParams.steps[0].error.includes('机器人正在充电，已跳过移动') && sessParams.hubMove === 0, `session params false=${JSON.stringify(sessParams)}`);
  report.checks.sessionParamsFalseOverridesGlobalTrue = true;

  // task true overrides global false (move + gesture both allowed while charging)
  const setGlobalFalse2 = await api(port, 'PUT', '/api/settings', { motion: { allowChargingMotion: false } }, auth);
  expect(setGlobalFalse2.status === 200 && setGlobalFalse2.data.allowChargingMotion === false, 'global false for task true');
  const taskTrue = await runScenario({ port, auth, deviceId, name: 'task_true_over_global_false_both', jobCode: 'cm_task_true_both' });
  expect(taskTrue.status === 'completed' && taskTrue.hubMove === 1 && taskTrue.hubAction === 1 && taskTrue.steps.every((s) => s.status === 'done'), `task true=${JSON.stringify(taskTrue)}`);
  report.checks.taskTrueOverridesGlobalFalse = true;

  // 10) Snapshot carries motion field without breaking existing fields
  const snapProbe = execFileSync(process.execPath, ['-e', `
    const api=require(${JSON.stringify(path.join(root,'server','api.js'))});
    const s=api.buildSnapshot();
    const d=s.devices[0];
    process.stdout.write(JSON.stringify({sn:d.sn, hasPersona:!!d.persona, hasScene:!!d.scene, motion:d.motion, kb:s.kb.length, phrases:s.phrases.length}));
  `], {
    env: { ...process.env, WC_DATA_DIR: tmpDir, WC_CONFIG_FILE: cfgPath, WC_DISABLE_HUB_SYNC: '1', WC_DISABLE_AICONTROL_SYNC: '1' },
    encoding: 'utf8', timeout: 15000,
  });
  const snapData = JSON.parse(snapProbe.trim().split(/\r?\n/).pop());
  expect(snapData.motion && typeof snapData.motion.allow_charging === 'boolean' && snapData.hasPersona && snapData.hasScene && snapData.kb >= 0, `snapshot probe=${snapProbe}`);
  report.scenarios.snapshot = snapData;
  report.checks.snapshotCarriesMotionPolicy = true;

  // 11) Admin dist contains switch labels
  const assetsDir = path.join(root, 'web', 'dist', 'assets');
  const assetFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
  const settingsAsset = assetFiles.find((f) => f.startsWith('Settings-'));
  const deviceAsset = assetFiles.find((f) => f.startsWith('DeviceDetail-'));
  expect(settingsAsset && deviceAsset, 'built Settings/DeviceDetail assets missing');
  const settingsJs = fs.readFileSync(path.join(assetsDir, settingsAsset), 'utf8');
  const deviceJs = fs.readFileSync(path.join(assetsDir, deviceAsset), 'utf8');
  expect(settingsJs.includes('允许充电时执行动作') && settingsJs.includes('大厅常插电接待可开启') && settingsJs.includes('表演/展示请关闭并拔电'), 'settings built strings missing');
  expect(deviceJs.includes('充电时动作（本设备）') && deviceJs.includes('跟随全局') && deviceJs.includes('保存充电动作设置'), 'device built strings missing');
  report.scenarios.webBuild = { settingsAsset, deviceAsset, settingsBytes: settingsJs.length, deviceBytes: deviceJs.length };
  report.checks.webBuildContainsSwitches = true;

  // 12) UI: reset state to global false + no device override, then run headless Chrome checks
  await api(port, 'PUT', '/api/settings', { motion: { allowChargingMotion: false } }, auth);
  await api(port, 'POST', `/api/devices/${deviceId}/settings`, { settings: { allowChargingMotion: null } }, auth);
  hubHealth.charging = true; hubHealth.battery = 50;
  const ui = await runUiChecks({ port, admin, deviceId, sn });
  report.ui = ui;
  expect(ui.ok, `UI checks failed: ${JSON.stringify({ steps: ui.steps, errors: ui.consoleErrors })}`);
  report.checks.adminUiSwitchAndDeviceOverrideDom = true;
  report.checks.adminUiToggleSavePersists = !!(ui.steps.settingsApiAfterUi && ui.steps.settingsApiAfterUi.allowChargingMotion === true && ui.steps.deviceApiAfterUi && ui.steps.deviceApiAfterUi.motion && ui.steps.deviceApiAfterUi.motion.deviceOverride === false);
  report.checks.adminUiNoConsoleErrors = ui.consoleErrors.length === 0;

  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
  report.apiContractSummary = report.apiContract;
} catch (e) {
  report.error = e.stack || e.message;
  report.ok = false;
  report.status = 'FAIL';
} finally {
  const stopped = srv ? await stopServer(srv) : true;
  await Promise.all([closeStub(companionStub && companionStub.server), closeStub(hubStub && hubStub.server)]);
  let tempRemoved = false;
  try { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); tempRemoved = !tmpDir || !fs.existsSync(tmpDir); } catch { tempRemoved = false; }
  report.cleanup = { serverStopped: stopped, stubsClosed: true, tempDirRemoved: tempRemoved, tempDir: tmpDir ? path.basename(tmpDir) : '', screenshots: report.ui && report.ui.screenshots };
  if (!stopped || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
