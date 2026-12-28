#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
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
function runChildAsync(args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: opts.cwd || root, env: opts.env || process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, opts.timeout || 20000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ status: code, stdout, stderr }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ status: -1, stdout, stderr: stderr + String(e.message || e) }); });
  });
}
const report = {
  ok: false, status: 'FAIL', generatedAt: new Date().toISOString(),
  feature: '4.37 真实 4G 电话网关 + 机器人语音拨号：本地 Agent 长轮询 + gateway 异步回调 + 挂断 + 联系人簿 + 设备事件/策略 + call_contact',
  mode: 'isolated server + gateway/hub/companion stubs + dry-run local agent + headless Chrome Admin UI; no real phone calls executed',
  checks: {}, scenarios: {}, apiContract: {}, ui: {}, cleanup: {},
  limitations: [
    '隔离环境不执行真实 ADB 拨号/挂断；phone-gateway-agent.mjs 仅以 --dry-run --once 与隔离 server 联调协议，真实 OnePlus PHONE（2c0813eb）拨号由主控执行。',
    'Companion 原生拨号 POST /api/call/dial 与 gateway 回调均只用本地 stub 验证；真实设备/网关未拨号。gateway mode 的挂断采用标记 ended（不调用外部网关 hangup URL）。',
    'Agent 在线判定为心跳 15s 内；claim 超时回收默认 30s（隔离测试使用 TELEPHONY_AGENT_CLAIM_TTL_MS=1200 验证重领）。',
    'agentToken 仅生成/重置时返回一次，GET 设置/审计不包含明文；仅修改 wukong-console，未公网部署，未改 App/小程序/P0_TODO。',
    '联系人簿启用的号码与白名单/紧急联系人共同作为允许拨号集合（黑名单始终优先）；语音 call_contact 按用户明确请求直接拨号并在返回文案“正在给X拨打…”，未增加二次确认步骤。',
    'Hub call_contact 技能已加入 skill presets 并在服务启动时 ensure；已有本地 DB 重启后新增该技能（快照技能数 26→27），若 App/Hub 未重启则暂不生效。',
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
async function api(port, method, pathname, body, auth, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (auth && auth.cookie) headers.Cookie = auth.cookie;
  if (auth && auth.csrf && opts.csrf !== false && !['GET', 'HEAD'].includes(method)) headers['x-csrf-token'] = auth.csrf;
  if (auth && auth.apiKey) headers['x-api-key'] = auth.apiKey;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(opts.timeout || 20000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data, headers: res.headers };
}
async function loginAdmin(port, user) {
  const raw = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user.username, password: user.password }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await raw.json().catch(() => null);
  if (raw.status !== 200 || !data) throw new Error(`login failed HTTP ${raw.status}`);
  const m = /wc_sid=([^;]+)/.exec(raw.headers.get('set-cookie') || '');
  if (!m) throw new Error('login missing cookie');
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
      TELEPHONY_AGENT_CLAIM_TTL_MS: '1200',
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
let gatewayStub = null;
let companionStub = null;
let gatewayMode = 'ok';
let companionMode = 'fail';
let expectedGatewayToken = '';
const gatewayRequests = [];
const companionRequests = [];

function dbRead(sql, ...params) {
  const d = new DatabaseSync(path.join(tmpDir, 'console.db'));
  try {
    d.exec('PRAGMA busy_timeout = 3000');
    const stmt = d.prepare(sql);
    if (/^\s*select/i.test(sql)) {
      const rows = stmt.all(...params);
      return /limit\s+1\s*$/i.test(sql) ? rows[0] || null : rows;
    }
    return stmt.run(...params);
  } finally {
    try { d.close(); } catch { /* ignore */ }
  }
}
function dbGet(sql, ...params) {
  const rows = dbRead(sql, ...params);
  return Array.isArray(rows) ? (rows[0] || null) : rows;
}

async function agentCall(port, pathname, body, token) {
  return api(port, 'POST', pathname, body, undefined, { headers: token !== undefined ? { Authorization: `Bearer ${token}` } : {} });
}
async function gatewayCall(port, idOrCallId, body, token, opts = {}) {
  const headers = {};
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  return api(port, 'POST', `/api/calls/${encodeURIComponent(idOrCallId)}/gateway-event`, body, undefined, { headers, ...opts });
}

async function runUiChecks({ port, admin, deviceId, numberForUi }) {
  const out = { ok: false, steps: {}, screenshots: {}, consoleErrors: [], failedResources: [], expectedAuth401: 0 };
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  if (!fs.existsSync(CHROME)) throw new Error(`Chrome not found: ${CHROME}`);
  const debugPort = await freePort();
  const profile = path.join(tmpDir, 'chrome-profile-calls');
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

    await navigate(`http://127.0.0.1:${port}/#/calls`, 2200);
    const agentCard = await evaluate(`(() => {
      const card=document.querySelector('#telephony-agent-card');
      const bodyText=document.body.innerText;
      const tokenBtn=[...document.querySelectorAll('button')].find(b=>/Agent Token/.test(b.textContent));
      return { hasCard:!!card, cardText: card ? card.innerText : '', hasAgentOption: bodyText.includes('本地电话 Agent') || [...document.querySelectorAll('input')].some(i=>String(i.value||'').includes('本地电话 Agent')), tokenBtn: tokenBtn ? tokenBtn.innerText.trim() : '', hasDialInput: !!(document.querySelector('#dial-number') || document.querySelector('input[placeholder="号码"]')) };
    })()`);
    out.steps.agentCard = agentCard;
    await screenshot('telephony-calls-agent.png');

    // switch to records tab
    await evaluate(`(() => { const tab=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('通话记录')); if(tab) tab.click(); return !!tab; })()`);
    await sleep(500);
    const dialFill = await evaluate(`(() => {
      const inp=document.querySelector('#dial-number') || document.querySelector('input[placeholder="号码"]');
      if(!inp) return {ok:false,error:'no dial input'};
      const set=(el,v)=>{const d=Object.getOwnPropertyDescriptor(el.__proto__,'value'); if(d&&d.set) d.set.call(el,v); else el.value=v; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));};
      set(inp, ${JSON.stringify(numberForUi)});
      const btn=document.querySelector('#dial-btn') || [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='拨号');
      if(!btn) return {ok:false,error:'no dial btn'};
      btn.click();
      return {ok:true};
    })()`);
    out.steps.dialFill = dialFill;
    expect(dialFill && dialFill.ok, `ui dial fill failed: ${JSON.stringify(dialFill)}`);
    await sleep(1400);
    const afterDialUi = await evaluate(`(() => {
      const pre=document.querySelector('#call-dial-card pre');
      const rows=[...document.querySelectorAll('#calls-table tbody tr, .el-table__body tbody tr')].map(r=>r.innerText.replace(/\\s+/g,' ').trim());
      return { dialText: pre ? pre.innerText : '', firstRow: rows[0] || '', rows: rows.slice(0,4) };
    })()`);
    out.steps.afterDialUi = afterDialUi;
    // identify the latest active call via admin API
    const callsAfterUiDial = await api(port, 'GET', '/api/calls?limit=20', undefined, await loginAdmin(port, admin));
    const uiCall = (callsAfterUiDial.data && callsAfterUiDial.data.calls || []).find((c) => c.peerNumber === numberForUi && ['queued', 'dialing', 'ringing', 'connected', 'ending'].includes(c.status));
    expect(uiCall, `UI dial call not found: ${JSON.stringify((callsAfterUiDial.data && callsAfterUiDial.data.calls || []).slice(0, 3))}`);
    const uiToken = (await api(port, 'GET', '/api/settings', undefined, await loginAdmin(port, admin))).data; // not exposing token; token read from test closure file
    out.steps.uiCall = { id: uiCall.id, callId: uiCall.callId, status: uiCall.status, source: uiCall.source };
    expect(afterDialUi.dialText.includes('"mode": "agent"') && afterDialUi.dialText.includes('"queued": true'), `ui dial result text=${afterDialUi.dialText}`);

    // claim UI call job and post connected
    const agentTok = JSON.parse(fs.readFileSync(path.join(tmpDir, 'agent-token.local.json'), 'utf8')).token;
    const claimUi = await agentCall(port, '/api/telephony-agent/claim', { agentId: 'ui-stub-agent', limit: 1 }, agentTok);
    expect(claimUi.status === 200 && claimUi.data && claimUi.data.jobs && claimUi.data.jobs.length === 1 && claimUi.data.jobs[0].callId === uiCall.callId, `ui claim=${JSON.stringify(claimUi.data)}`);
    await agentCall(port, '/api/telephony-agent/events', { agentId: 'ui-stub-agent', callId: uiCall.callId, event: 'dialing' }, agentTok);
    await agentCall(port, '/api/telephony-agent/events', { agentId: 'ui-stub-agent', callId: uiCall.callId, event: 'connected' }, agentTok);
    // refresh UI
    await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='刷新'); if(b) b.click(); return !!b; })()`);
    await sleep(900);
    const activeUi = await evaluate(`(() => {
      const rows=[...document.querySelectorAll('#calls-table tbody tr, .el-table__body tbody tr')].map(r=>({ text:r.innerText.replace(/\\s+/g,' ').trim(), hasHangup:!![...r.querySelectorAll('button')].find(b=>b.textContent.includes('挂断')) }));
      return { rows: rows.slice(0,5), hasConnected: rows.some(r=>r.text.includes('已接通') && r.hasHangup), hasHangup: rows.some(r=>r.hasHangup) };
    })()`);
    out.steps.activeUi = activeUi;
    expect(activeUi.hasConnected && activeUi.hasHangup, `ui active row=${JSON.stringify(activeUi)}`);
    await screenshot('telephony-calls-active.png');

    // click hangup on the connected row
    const hangupClick = await evaluate(`(() => {
      const rows=[...document.querySelectorAll('#calls-table tbody tr, .el-table__body tbody tr')];
      const row=rows.find(r=>r.innerText.includes('已接通') && r.innerText.includes(${JSON.stringify(numberForUi)}));
      if(!row) return {ok:false,error:'no connected row'};
      const btn=[...row.querySelectorAll('button')].find(b=>b.textContent.includes('挂断'));
      if(!btn) return {ok:false,error:'no hangup button'};
      btn.click();
      return {ok:true};
    })()`);
    out.steps.hangupClick = hangupClick;
    expect(hangupClick && hangupClick.ok, `ui hangup click=${JSON.stringify(hangupClick)}`);
    await sleep(800);
    const afterHangupApi = await api(port, 'GET', '/api/calls?limit=20', undefined, await loginAdmin(port, admin));
    const hungCall = (afterHangupApi.data && afterHangupApi.data.calls || []).find((c) => c.id === uiCall.id);
    expect(hungCall && hungCall.status === 'ending', `hangup API status=${JSON.stringify(hungCall)}`);
    const claimHang = await agentCall(port, '/api/telephony-agent/claim', { agentId: 'ui-stub-agent', limit: 1 }, agentTok);
    expect(claimHang.status === 200 && claimHang.data && claimHang.data.jobs && claimHang.data.jobs.length === 1 && claimHang.data.jobs[0].action === 'hangup' && claimHang.data.jobs[0].callId === uiCall.callId, `ui hangup claim=${JSON.stringify(claimHang.data)}`);
    await agentCall(port, '/api/telephony-agent/events', { agentId: 'ui-stub-agent', callId: uiCall.callId, event: 'ended', durationSec: 12, mos: 4.1 }, agentTok);
    await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='刷新'); if(b) b.click(); return !!b; })()`);
    await sleep(900);
    const endedUi = await evaluate(`(() => {
      const rows=[...document.querySelectorAll('#calls-table tbody tr, .el-table__body tbody tr')].map(r=>r.innerText.replace(/\\s+/g,' ').trim());
      return { firstRow: rows[0] || '', hasEnded: rows.some(t=>t.includes(${JSON.stringify(numberForUi)}) && t.includes('已结束') && t.includes('12s') && t.includes('MOS 4.1')) };
    })()`);
    out.steps.endedUi = endedUi;
    expect(endedUi.hasEnded, `ui ended row=${JSON.stringify(endedUi)}`);
    await screenshot('telephony-calls-ended.png');

    // contacts tab: DOM + add contact via UI
    await evaluate(`(() => { const tab=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('联系人与电话簿')); if(tab) tab.click(); return !!tab; })()`);
    await sleep(600);
    const contactsBefore = await evaluate(`(() => {
      const card=document.querySelector('#contacts-card');
      const rowTexts=[...document.querySelectorAll('#contacts-table tbody tr, .el-table__body tbody tr')].map(r=>r.innerText);
      const set=(el,v)=>{const d=Object.getOwnPropertyDescriptor(el.__proto__,'value'); if(d&&d.set) d.set.call(el,v); else el.value=v; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));};
      const name=document.querySelector('#contact-name') || document.querySelector('input[placeholder="姓名/称呼"]');
      const num=document.querySelector('#contact-number') || [...document.querySelectorAll('input')].find(i=>String(i.placeholder||'').includes('号码，如'));
      const rel=document.querySelector('#contact-relation') || [...document.querySelectorAll('input')].find(i=>String(i.placeholder||'').includes('备注/关系'));
      if(name && num && rel) { set(name,'王阿姨'); set(num,'13800000009'); set(rel,'邻居'); }
      const btn=document.querySelector('#contact-save-btn') || [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='添加联系人');
      if(btn) btn.click();
      return { hasCard:!!card, cardText: card ? card.innerText : '', tableText: rowTexts.join(' | ').slice(0, 800), filled: !!(name && num && rel && btn) };
    })()`);
    await sleep(1000);
    const contactsAfter = await evaluate(`(() => {
      const card=document.querySelector('#contacts-card');
      const rowTexts=[...document.querySelectorAll('#contacts-table tbody tr, .el-table__body tbody tr')].map(r=>r.innerText.replace(/\\s+/g,' ').trim());
      return { hasCard:!!card, hasNew: rowTexts.some(t=>t.includes('王阿姨') && t.includes('13800000009') && t.includes('邻居')), rows: rowTexts.slice(0,8), cardText: card ? card.innerText.slice(0, 500) : '' };
    })()`);
    out.steps.contactsBefore = contactsBefore;
    out.steps.contactsAfter = contactsAfter;
    expect(contactsBefore.hasCard && contactsBefore.filled, `contacts UI fill=${JSON.stringify(contactsBefore).slice(0, 400)}`);
    expect(contactsAfter.hasNew, `contacts UI new row=${JSON.stringify(contactsAfter).slice(0, 500)}`);
    await screenshot('telephony-calls-contacts.png');

    out.ok = !!(agentCard.hasCard && agentCard.cardText.includes('电话 Agent 状态') && agentCard.cardText.includes('在线')
      && agentCard.cardText.includes('2c0813eb') && agentCard.cardText.includes('CHINA UNICOM')
      && agentCard.cardText.includes('已注册 (IN_SERVICE)') && agentCard.hasAgentOption
      && /Token/.test(agentCard.tokenBtn) && agentCard.hasDialInput
      && afterDialUi.dialText.includes('"mode": "agent"') && afterDialUi.dialText.includes('"queued": true')
      && activeUi.hasConnected && activeUi.hasHangup
      && hangupClick.ok && hungCall.status === 'ending' && endedUi.hasEnded
      && contactsBefore.hasCard && contactsBefore.cardText.includes('联系人 / 电话簿') && contactsAfter.hasNew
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
    const body = await readReqBody(req);
    if (u.pathname === '/api/call/dial' && req.method === 'POST') {
      companionRequests.push({ number: body.number, name: body.name || '', callId: body.callId || '' });
      if (companionMode === 'ok') {
        jsonResponse(res, 200, { ok: true, callId: `NATIVE-${Date.now().toString(36).toUpperCase()}`, number: body.number });
        return;
      }
      jsonResponse(res, 501, { ok: false, code: 'call_not_implemented', error: 'native call not implemented' });
      return;
    }
    if (u.pathname === '/api/config/reload') { jsonResponse(res, 200, { ok: true }); return; }
    jsonResponse(res, 404, { ok: false, error: `companion stub no route ${u.pathname}` });
  });
  hubStub = await startStub(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    await readReqBody(req);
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
    if (u.pathname === '/devices' && req.method === 'GET') { jsonResponse(res, 200, { ok: true, devices: [] }); return; }
    jsonResponse(res, 404, { ok: false, error: `hub stub no route ${u.pathname}` });
  });
  gatewayStub = await startStub(async (req, res) => {
    const body = await readReqBody(req);
    gatewayRequests.push({
      method: req.method, pathname: req.url || '',
      authOk: String(req.headers.authorization || '') === `Bearer ${expectedGatewayToken}`,
      number: body.number, callId: body.callId, deviceSn: body.deviceSn,
    });
    if (gatewayMode === 'fail') { jsonResponse(res, 500, { ok: false, error: 'gateway unavailable' }); return; }
    jsonResponse(res, 200, { ok: true, received: true, callId: body.callId, number: body.number });
  });

  // 2) Isolated server
  const port = await freePort();
  const admin = { username: 'admin', password: 'TelTest@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-telephony-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port,
    hubUrl: `http://127.0.0.1:${hubStub.port}`, hubToken: 'isolated-telephony-test-token',
    aicontrolUrl: `http://127.0.0.1:${port}`, controlMode: 'companion',
    companionPort: companionStub.port, companionToken: '',
    sessionTtlHours: 1, admin,
    robots: [{ sn: 'ISOLATEDTEL01', name: '隔离电话测试设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  srv = await startServer(port, cfgPath, tmpDir);
  const auth = await loginAdmin(port, admin);
  report.isolated = { dataDir: path.basename(tmpDir), port, hubPort: hubStub.port, gatewayPort: gatewayStub.port };
  report.apiContract = {
    agentAuth: 'Authorization: Bearer <telephony.agentToken>; constant-time compare; agentToken 仅生成/重置时返回一次，GET/审计不回显',
    heartbeat: 'POST /api/telephony-agent/heartbeat {agentId, adbSerial, adbOk, operator, voiceRegistered, callState, currentCallId, version} -> {ok, serverTime, pendingJobs}',
    claim: 'POST /api/telephony-agent/claim {agentId, limit?} -> {ok, jobs:[{id, callId, deviceSn, action:"dial"|"hangup", number, attempts}]} (atomic, 超时 claimed 可回收重领)',
    events: 'POST /api/telephony-agent/events {agentId, callId, event:"dialing"|"ringing"|"connected"|"ended"|"failed"|"rejected"|"hangup", durationSec?, mos?, packetLoss?, jitterMs?, detail?} -> {ok, callId, id, event, status, durationSec, mos}',
    agentStatus: 'GET /api/calls/agent-status (calls:read) -> {ok, telephony:{mode,gatewayUrl,tokenSet,agentTokenSet}, agent:{online,lastSeen,ageMs,agentId,adbSerial,adbOk,operator,voiceRegistered,callState,currentCallId,version,pendingJobs,claimedJobs}, pendingJobs}',
    tokenApi: 'POST /api/settings/telephony/agent-token (settings:write) -> {ok, agentToken, telephony:{mode,gatewayUrl,tokenSet,agentTokenSet}}; 仅此次返回明文，审计 settings.telephony.agent_token 不含 token',
    settings: 'POST/PUT /api/settings {telephony:{mode:"none"|"gateway"|"agent", gatewayUrl?, token?, agentToken?}} -> safe telephony; 400 invalid_telephony_mode；审计 settings.telephony.update；GET /api/settings telephony 仅 tokenSet/agentTokenSet',
    dialAgent: 'POST /api/calls/dial (calls:dial) mode=agent -> 200 {ok:true,callId,id,mode:"agent",queued:true,status:"queued",jobId,agentOnline,warning?:"telephony_agent_offline"|"agent_token_missing",hint?}',
    dialGateway: 'POST /api/calls/dial mode=gateway -> 200 {ok:true,callId,id,mode:"gateway",gateway}; 目标非2xx -> 502；无模式/URL -> 501 telephony_unavailable',
    gatewayCallback: 'POST /api/calls/:id/gateway-event (Authorization: Bearer <telephony.token>, public) body {event|status, durationSec?, mos?, packetLoss?, jitterMs?, detail?} -> {ok, callId, id, event, status, durationSec, mos}',
    hangup: 'POST /api/calls/:id/hangup (calls:dial) mode=agent -> 200 {ok:true,callId,id,mode:"agent",queued:true,jobId,status:"ending",agentOnline,warning?}; gateway -> 标记 ended; 已结束幂等 200 alreadyEnded:true',
    dialValidation: '保持 none 501 telephony_unavailable、voip 501 voip_unavailable、黑名单/白名单 403；session/CSRF 规则不变',
    contactsAdmin: 'GET /api/call-contacts?deviceId= (calls:read) -> {ok,contacts:[{id,deviceId,name,number,relation,tag,enabled,createdAt,updatedAt}]}; POST /api/call-contacts (calls:write) {deviceId,name,number,relation|tag?,enabled?}; PATCH /api/call-contacts/:id; DELETE /api/call-contacts/:id; POST /api/call-contacts/import {deviceId} 从紧急联系人/白名单幂等导入; 400 invalid_phone_number/invalid_contact_name, 409 contact_exists; 审计 call.contact.* / call.contacts.import',
    deviceContacts: 'GET /robot/v1/devices/:sn/contacts?q=<name|number> 或 /contacts/resolve?query= (device API Key) -> {ok, contacts:[{name,number,tag}], data:{contacts}}；仅启用联系人，姓名包含/号码匹配，无结果 []',
    devicePolicy: 'GET /robot/v1/devices/:sn/call-policy?number= (device API Key) -> {ok, allowed, code, reason, number, data}；code: allowed|blacklisted|not_whitelisted|invalid_number；白名单非空时允许集合=白名单+紧急联系人+启用联系人簿，黑名单优先',
    deviceEvents: 'POST /robot/v1/devices/:sn/calls/events (device API Key) {callId?,number,name?,event:dialing|ringing|connected|ended|failed,durationSec?,mos?,packetLoss?,jitterMs?,source?:robot|agent|gateway,detail?} -> 创建/更新 call_records（默认 source=robot），审计 call.robot.event；返回 {ok,callId,id,event,status,durationSec,mos,source,data}',
    robotCallInternal: 'POST /api/internal/robot-call (x-hub-token) {sn,name?|number?} -> 联系人解析 + 黑白名单；优先 Companion POST /api/call/dial JSON {callId,number,name,deviceSn,source:"robot"}（device.ip:companionPort?t=token），失败回落 telephony.mode=agent 入队或 gateway HTTP；返回 {ok,mode:"native"|"agent"|"gateway",callId,id,queued,name,number,message:"正在给X拨打…",warning?,data}；403 blacklisted/not_whitelisted，404 contact_not_found，409 contact_ambiguous',
    hubCallContactSkill: 'Hub builtin skill call_contact (args {name?,number?}) -> POST /api/internal/robot-call；返回 {ok,text:"正在给X拨打…",mode,callId,...}；已加入 skill presets 并在启动时 ensure',
  };

  report.checks.serverHealth = true;
  const devResp = await api(port, 'GET', '/api/devices', undefined, auth);
  const device = (devResp.data && devResp.data.devices || [])[0];
  if (!device) throw new Error('seeded device missing');
  const deviceId = device.id;
  const sn = device.sn;
  report.device = { id: deviceId, sn };

  const allowedNumber = '13800000000';
  const secondNumber = '13900000000';

  // 3) Call rules + default none checks
  const ruleSave = await api(port, 'POST', '/api/call-rules', {
    deviceId, emergencyContacts: [], whitelist: [allowedNumber, secondNumber], blacklist: ['4000000000'],
    autoAnswer: true, silenceEnabled: false, silenceMinutes: 0,
  }, auth);
  expect(ruleSave.status === 200, `call rules save=${ruleSave.status}`);
  const black = await api(port, 'POST', '/api/calls/dial', { deviceId, number: '4000000000', type: '4g' }, auth);
  const notWhite = await api(port, 'POST', '/api/calls/dial', { deviceId, number: '13711111111', type: '4g' }, auth);
  expect(black.status === 403 && notWhite.status === 403, `rules black=${black.status} white=${notWhite.status}`);
  const noneDial = await api(port, 'POST', '/api/calls/dial', { deviceId, number: allowedNumber, type: '4g' }, auth);
  expect(noneDial.status === 501 && noneDial.data && noneDial.data.code === 'telephony_unavailable', `none dial=${noneDial.status} ${JSON.stringify(noneDial.data)}`);
  const voipDial = await api(port, 'POST', '/api/calls/dial', { deviceId, number: allowedNumber, type: 'voip' }, auth);
  expect(voipDial.status === 501 && voipDial.data && voipDial.data.code === 'voip_unavailable', `voip dial=${voipDial.status}`);
  report.checks.defaultNone501 = true;
  report.checks.blackWhitelistEnforced = true;
  report.checks.voipUnavailable501 = true;

  // 4) Settings safe view + telephony mode validation + token generate/reset/secret safety
  const s0 = await api(port, 'GET', '/api/settings', undefined, auth);
  const r0 = await api(port, 'GET', `/api/call-rules?deviceId=${deviceId}`, undefined, auth);
  expect(s0.status === 200 && s0.data.telephony && s0.data.telephony.mode === 'none' && s0.data.telephony.tokenSet === false && s0.data.telephony.agentTokenSet === false, `settings telephony=${JSON.stringify(s0.data.telephony)}`);
  expect(!('token' in s0.data.telephony) && !('agentToken' in s0.data.telephony), 'settings telephony must not echo tokens');
  expect(r0.status === 200 && r0.data.telephony && !('token' in r0.data.telephony) && !('agentToken' in r0.data.telephony), `call-rules telephony safe=${JSON.stringify(r0.data.telephony)}`);
  const badMode = await api(port, 'POST', '/api/settings', { telephony: { mode: 'bogus' } }, auth);
  expect(badMode.status === 400 && badMode.data.code === 'invalid_telephony_mode', `bad mode=${badMode.status} ${JSON.stringify(badMode.data)}`);

  const anonToken = await api(port, 'POST', '/api/settings/telephony/agent-token', {});
  expect(anonToken.status === 401, `anon token=${anonToken.status}`);
  const lowUser = { username: 'tel_operator', password: 'TelView@2026' };
  const mkLow = await api(port, 'POST', '/api/users', { username: lowUser.username, password: lowUser.password, role: 'station_manager', displayName: '通信受限账号' }, auth);
  expect(mkLow.status === 200, `create low user=${mkLow.status} ${JSON.stringify(mkLow.data)}`);
  const lowAuth = await loginAdmin(port, lowUser);
  const lowToken = await api(port, 'POST', '/api/settings/telephony/agent-token', {}, lowAuth);
  expect(lowToken.status === 403, `low token=${lowToken.status}`);

  const gen1 = await api(port, 'POST', '/api/settings/telephony/agent-token', {}, auth);
  expect(gen1.status === 200 && gen1.data.ok === true && typeof gen1.data.agentToken === 'string' && gen1.data.agentToken.startsWith('wcta_') && gen1.data.telephony.agentTokenSet === true, `gen1=${gen1.status} ${JSON.stringify(gen1.data).slice(0, 120)}`);
  const oldToken = gen1.data.agentToken;
  const gen2 = await api(port, 'POST', '/api/settings/telephony/agent-token', {}, auth);
  expect(gen2.status === 200 && gen2.data.agentToken && gen2.data.agentToken !== oldToken, 'token reset must rotate');
  const agentToken = gen2.data.agentToken;
  // write token only to temp local test file for UI/dry-run use; never to report/log
  fs.writeFileSync(path.join(tmpDir, 'agent-token.local.json'), JSON.stringify({ token: agentToken }), 'utf8');
  const sAfterToken = await api(port, 'GET', '/api/settings', undefined, auth);
  expect(sAfterToken.data.telephony.agentTokenSet === true && !JSON.stringify(sAfterToken.data).includes(agentToken), 'GET settings must not leak agentToken');
  const auditToken = await api(port, 'GET', '/api/audit?action=settings.telephony&limit=50', undefined, auth);
  const auditTokenText = JSON.stringify(auditToken.data);
  expect(auditTokenText.includes('settings.telephony.agent_token') && !auditTokenText.includes(agentToken) && !auditTokenText.includes(oldToken), 'audit must not contain agentToken');
  report.checks.agentTokenGenerateResetAndNoEcho = true;
  report.checks.agentTokenPermissions = true;

  // configure mode agent + separate gateway token (preserve agent token)
  const gwToken = 'gw-secret-test-123';
  expectedGatewayToken = gwToken;
  const setGwCfg = await api(port, 'POST', '/api/settings', { telephony: { mode: 'gateway', gatewayUrl: `http://127.0.0.1:${gatewayStub.port}/dial`, token: gwToken } }, auth);
  expect(setGwCfg.status === 200 && setGwCfg.data.telephony && setGwCfg.data.telephony.mode === 'gateway' && setGwCfg.data.telephony.tokenSet === true && setGwCfg.data.telephony.agentTokenSet === true, `set gw cfg=${JSON.stringify(setGwCfg.data)}`);
  const setAgentMode = await api(port, 'POST', '/api/settings', { telephony: { mode: 'agent' } }, auth);
  expect(setAgentMode.status === 200 && setAgentMode.data.telephony && setAgentMode.data.telephony.mode === 'agent' && setAgentMode.data.telephony.agentTokenSet === true && setAgentMode.data.telephony.tokenSet === true, `set agent mode=${JSON.stringify(setAgentMode.data)}`);
  const auditCfg = await api(port, 'GET', '/api/audit?action=settings.telephony&limit=50', undefined, auth);
  const auditCfgText = JSON.stringify(auditCfg.data);
  expect(auditCfgText.includes('settings.telephony.update') && !auditCfgText.includes(gwToken) && !auditCfgText.includes(agentToken), 'telephony settings audit safe');
  report.checks.telephonySettingsPersistAuditAndSafe = true;

  // 5) Offline hint + heartbeat token auth/status
  const status0 = await api(port, 'GET', '/api/calls/agent-status', undefined, auth);
  expect(status0.status === 200 && status0.data.agent && status0.data.agent.online === false, `status0=${JSON.stringify(status0.data)}`);
  const offDial = await api(port, 'POST', '/api/calls/dial', { deviceId, number: allowedNumber, type: '4g' }, auth);
  expect(offDial.status === 200 && offDial.data.ok === true && offDial.data.mode === 'agent' && offDial.data.queued === true && offDial.data.agentOnline === false && offDial.data.warning === 'telephony_agent_offline' && offDial.data.hint, `offline dial=${offDial.status} ${JSON.stringify(offDial.data)}`);
  const offlineCallId = offDial.data.callId;
  const offlineCallIdPk = offDial.data.id;
  const recOff = dbGet("SELECT * FROM call_records WHERE call_id = ?", offlineCallId);
  expect(recOff && recOff.status === 'queued' && recOff.source === 'agent', `offline record=${JSON.stringify(recOff)}`);
  const jobsOff = dbRead("SELECT * FROM telephony_agent_jobs WHERE call_id = ?", offlineCallId);
  expect(jobsOff.length === 1 && jobsOff[0].action === 'dial' && jobsOff[0].status === 'queued', `offline jobs=${JSON.stringify(jobsOff)}`);
  report.checks.agentOfflineQueuesWithHint = true;

  const hbNoAuth = await agentCall(port, '/api/telephony-agent/heartbeat', { agentId: 'stub-agent', adbSerial: '2c0813eb', adbOk: true, operator: 'CHINA UNICOM', voiceRegistered: true, callState: 'IDLE', currentCallId: '', version: 'test-1' });
  const hbWrong = await agentCall(port, '/api/telephony-agent/heartbeat', { agentId: 'stub-agent' }, 'wrong-token');
  const hbOld = await agentCall(port, '/api/telephony-agent/heartbeat', { agentId: 'stub-agent' }, oldToken);
  expect(hbNoAuth.status === 401 && hbWrong.status === 401 && hbOld.status === 401, `heartbeat auth statuses ${hbNoAuth.status}/${hbWrong.status}/${hbOld.status}`);
  const hb = await agentCall(port, '/api/telephony-agent/heartbeat', {
    agentId: 'stub-agent', adbSerial: '2c0813eb', adbOk: true, operator: 'CHINA UNICOM', voiceRegistered: true,
    callState: 'IDLE', currentCallId: '', version: 'test-1',
  }, agentToken);
  expect(hb.status === 200 && hb.data.ok === true && typeof hb.data.serverTime === 'number' && Number(hb.data.pendingJobs) >= 1, `heartbeat=${hb.status} ${JSON.stringify(hb.data)}`);
  const status1 = await api(port, 'GET', '/api/calls/agent-status', undefined, auth);
  expect(status1.status === 200 && status1.data.agent.online === true && status1.data.agent.agentId === 'stub-agent' && status1.data.agent.adbSerial === '2c0813eb' && status1.data.agent.adbOk === true && status1.data.agent.operator === 'CHINA UNICOM' && status1.data.agent.voiceRegistered === true && status1.data.agent.callState === 'IDLE' && status1.data.agent.version === 'test-1' && status1.data.agent.lastSeen > 0 && Number(status1.data.agent.pendingJobs) >= 1, `status1=${JSON.stringify(status1.data.agent)}`);
  report.checks.heartbeatAuthAndStatus = true;

  const onDial = await api(port, 'POST', '/api/calls/dial', { deviceId, number: secondNumber, type: '4g' }, auth);
  expect(onDial.status === 200 && onDial.data.ok === true && onDial.data.mode === 'agent' && onDial.data.queued === true && onDial.data.agentOnline === true && !onDial.data.warning, `online dial=${JSON.stringify(onDial.data)}`);
  const onlineCallId = onDial.data.callId;
  const onlineCallPk = onDial.data.id;
  report.checks.agentOnlineDialQueued = true;

  // 6) Claim idempotency + stale reclaim
  const claimWrong = await agentCall(port, '/api/telephony-agent/claim', { agentId: 'stub-agent' }, 'wrong-token');
  expect(claimWrong.status === 401, `claim wrong=${claimWrong.status}`);
  const claim1 = await agentCall(port, '/api/telephony-agent/claim', { agentId: 'stub-agent', limit: 1 }, agentToken);
  expect(claim1.status === 200 && claim1.data.jobs && claim1.data.jobs.length === 1, `claim1=${JSON.stringify(claim1.data)}`);
  const job1 = claim1.data.jobs[0];
  expect(job1.action === 'dial' && job1.callId === offlineCallId && job1.number === allowedNumber && job1.deviceSn === sn && job1.attempts === 1 && job1.id, `job1=${JSON.stringify(job1)}`);
  const claim2 = await agentCall(port, '/api/telephony-agent/claim', { agentId: 'stub-agent', limit: 1 }, agentToken);
  expect(claim2.status === 200 && claim2.data.jobs && claim2.data.jobs.length === 1 && claim2.data.jobs[0].callId === onlineCallId && claim2.data.jobs[0].id !== job1.id && claim2.data.jobs[0].action === 'dial', `claim2=${JSON.stringify(claim2.data)}`);
  const onlineJob = claim2.data.jobs[0];
  const claimNoDup = await agentCall(port, '/api/telephony-agent/claim', { agentId: 'stub-agent', limit: 1 }, agentToken);
  expect(claimNoDup.status === 200 && claimNoDup.data.jobs && claimNoDup.data.jobs.length === 0, `claim no duplicate=${JSON.stringify(claimNoDup.data)}`);
  report.checks.claimAtomicNoDuplicate = true;

  // wait beyond TTL (1200ms) -> claimed job recycled and reclaimable (oldest id first)
  await sleep(1450);
  const claimReclaim = await agentCall(port, '/api/telephony-agent/claim', { agentId: 'stub-agent', limit: 1 }, agentToken);
  expect(claimReclaim.status === 200 && claimReclaim.data.jobs && claimReclaim.data.jobs.length === 1 && claimReclaim.data.jobs[0].id === job1.id && claimReclaim.data.jobs[0].attempts === 2 && Number(claimReclaim.data.reclaimed) >= 2, `claimReclaim=${JSON.stringify(claimReclaim.data)}`);
  report.checks.claimTimeoutReclaim = true;

  // failed event on onlineCall (clears its queued/reclaimed job to error)
  const evFailed = await agentCall(port, '/api/telephony-agent/events', { agentId: 'stub-agent', callId: onlineCallId, event: 'failed', detail: 'no carrier' }, agentToken);
  expect(evFailed.status === 200 && evFailed.data.status === 'failed', `evFailed=${JSON.stringify(evFailed.data)}`);
  const recFailed = dbGet('SELECT * FROM call_records WHERE call_id = ?', onlineCallId);
  expect(recFailed && recFailed.status === 'failed' && recFailed.ended_at > 0, `recFailed=${JSON.stringify(recFailed)}`);
  const jobFailed = dbGet('SELECT * FROM telephony_agent_jobs WHERE id = ?', onlineJob.id);
  expect(jobFailed && jobFailed.status === 'error', `jobFailed=${JSON.stringify(jobFailed)}`);
  report.checks.eventsFailedPath = true;

  // 7) Events state machine: dialing -> connected -> ended with metrics
  const evDialing = await agentCall(port, '/api/telephony-agent/events', { agentId: 'stub-agent', callId: offlineCallId, event: 'dialing' }, agentToken);
  expect(evDialing.status === 200 && evDialing.data.ok === true && evDialing.data.status === 'dialing', `evDialing=${JSON.stringify(evDialing.data)}`);
  const evConnected = await agentCall(port, '/api/telephony-agent/events', { agentId: 'stub-agent', callId: offlineCallId, event: 'connected' }, agentToken);
  expect(evConnected.status === 200 && evConnected.data.status === 'connected', `evConnected=${JSON.stringify(evConnected.data)}`);
  const evEnded = await agentCall(port, '/api/telephony-agent/events', { agentId: 'stub-agent', callId: offlineCallId, event: 'ended', durationSec: 42, mos: 4.3, packetLoss: 1.2, jitterMs: 18, detail: 'normal end' }, agentToken);
  expect(evEnded.status === 200 && evEnded.data.status === 'ended' && evEnded.data.durationSec === 42 && evEnded.data.mos === 4.3, `evEnded=${JSON.stringify(evEnded.data)}`);
  const callsAfterEnd = await api(port, 'GET', '/api/calls?limit=50', undefined, auth);
  const recEnd = (callsAfterEnd.data.calls || []).find((c) => c.callId === offlineCallId);
  expect(recEnd && recEnd.status === 'ended' && recEnd.durationSec === 42 && recEnd.mos === 4.3 && recEnd.packetLoss === 1.2 && recEnd.jitterMs === 18 && recEnd.endedAt > 0, `recEnd=${JSON.stringify(recEnd)}`);
  const jobEnded = dbGet('SELECT * FROM telephony_agent_jobs WHERE id = ?', job1.id);
  expect(jobEnded && jobEnded.status === 'done' && jobEnded.completed_at > 0 && String(jobEnded.result_json).includes('ended'), `jobEnded=${JSON.stringify(jobEnded)}`);
  const statsEnd = await api(port, 'GET', '/api/calls/stats', undefined, auth);
  expect(statsEnd.status === 200 && statsEnd.data.total >= 2 && statsEnd.data.durationSec >= 42 && statsEnd.data.avgMos > 0, `statsEnd=${JSON.stringify(statsEnd.data)}`);
  const evAudit = await api(port, 'GET', '/api/audit?action=call.agent.event&limit=100', undefined, auth);
  const evAuditRows = ((evAudit.data && evAudit.data.logs) || []).filter((l) => l.target === offlineCallId);
  expect(evAuditRows.length >= 3 && evAuditRows.some((l) => l.detail.event === 'ended' && l.detail.durationSec === 42 && l.detail.mos === 4.3), `agent event audits=${JSON.stringify(evAuditRows.slice(0, 4))}`);
  report.scenarios.endedCall = { callId: offlineCallId, record: recEnd, job: jobEnded, stats: statsEnd.data };
  report.checks.eventsStateMachineEndedMetrics = true;

  // invalid event / unknown call
  const evBad = await agentCall(port, '/api/telephony-agent/events', { agentId: 'stub-agent', callId: offlineCallId, event: 'bogus' }, agentToken);
  const evMissing = await agentCall(port, '/api/telephony-agent/events', { agentId: 'stub-agent', callId: 'C-NOT-EXIST', event: 'dialing' }, agentToken);
  expect(evBad.status === 400 && evMissing.status === 404, `event bad/missing=${evBad.status}/${evMissing.status}`);

  // 8) Hangup API agent path + event hangup + idempotent ended
  const dialHang = await api(port, 'POST', '/api/calls/dial', { deviceId, number: secondNumber, type: '4g' }, auth);
  expect(dialHang.status === 200 && dialHang.data.queued === true, `dialHang=${JSON.stringify(dialHang.data)}`);
  const hangCallId = dialHang.data.callId;
  const hangCallPk = dialHang.data.id;
  const claimHangDial = await agentCall(port, '/api/telephony-agent/claim', { agentId: 'stub-agent', limit: 1 }, agentToken);
  expect(claimHangDial.status === 200 && claimHangDial.data.jobs && claimHangDial.data.jobs.length === 1 && claimHangDial.data.jobs[0].action === 'dial' && claimHangDial.data.jobs[0].callId === hangCallId, `claim hang dial=${JSON.stringify(claimHangDial.data)}`);
  await agentCall(port, '/api/telephony-agent/events', { agentId: 'stub-agent', callId: hangCallId, event: 'dialing' }, agentToken);
  await agentCall(port, '/api/telephony-agent/events', { agentId: 'stub-agent', callId: hangCallId, event: 'connected' }, agentToken);
  const lowHang = await api(port, 'POST', `/api/calls/${hangCallPk}/hangup`, {}, lowAuth);
  expect(lowHang.status === 403, `low hangup=${lowHang.status}`);
  const hangResp = await api(port, 'POST', `/api/calls/${hangCallPk}/hangup`, {}, auth);
  expect(hangResp.status === 200 && hangResp.data.ok === true && hangResp.data.mode === 'agent' && hangResp.data.queued === true && hangResp.data.status === 'ending' && hangResp.data.jobId, `hangResp=${JSON.stringify(hangResp.data)}`);
  const recEnding = dbGet('SELECT * FROM call_records WHERE call_id = ?', hangCallId);
  expect(recEnding && recEnding.status === 'ending', `recEnding=${JSON.stringify(recEnding)}`);
  const hangJobRow = dbGet('SELECT * FROM telephony_agent_jobs WHERE call_id = ? AND action = ?', hangCallId, 'hangup');
  expect(hangJobRow && hangJobRow.status === 'queued', `hang job=${JSON.stringify(hangJobRow)}`);
  const claimHangJob = await agentCall(port, '/api/telephony-agent/claim', { agentId: 'stub-agent', limit: 1 }, agentToken);
  expect(claimHangJob.status === 200 && claimHangJob.data.jobs && claimHangJob.data.jobs.length === 1 && claimHangJob.data.jobs[0].action === 'hangup' && claimHangJob.data.jobs[0].callId === hangCallId && claimHangJob.data.jobs[0].number === secondNumber, `claim hang job=${JSON.stringify(claimHangJob.data)}`);
  const evHang = await agentCall(port, '/api/telephony-agent/events', { agentId: 'stub-agent', callId: hangCallId, event: 'hangup', durationSec: 12, mos: 4.0 }, agentToken);
  expect(evHang.status === 200 && evHang.data.status === 'ended' && evHang.data.durationSec === 12, `evHang=${JSON.stringify(evHang.data)}`);
  const recHung = dbGet('SELECT * FROM call_records WHERE call_id = ?', hangCallId);
  expect(recHung && recHung.status === 'ended' && recHung.duration_sec === 12 && recHung.mos === 4.0, `recHung=${JSON.stringify(recHung)}`);
  const hangJobDone = dbGet('SELECT * FROM telephony_agent_jobs WHERE id = ?', hangJobRow.id);
  expect(hangJobDone && hangJobDone.status === 'done', `hang job done=${JSON.stringify(hangJobDone)}`);
  const hangAgain = await api(port, 'POST', `/api/calls/${hangCallPk}/hangup`, {}, auth);
  expect(hangAgain.status === 200 && hangAgain.data.alreadyEnded === true && hangAgain.data.queued === false, `hangAgain=${JSON.stringify(hangAgain.data)}`);
  report.checks.hangupAgentEnqueueAndEnded = true;
  report.checks.hangupAlreadyEndedIdempotent = true;

  // 9) Gateway mode: dial success/non-2xx + callback auth/state/metrics + gateway hangup
  const setGateway = await api(port, 'POST', '/api/settings', { telephony: { mode: 'gateway', gatewayUrl: `http://127.0.0.1:${gatewayStub.port}/dial`, token: gwToken } }, auth);
  expect(setGateway.status === 200 && setGateway.data.telephony.mode === 'gateway', `set gateway=${JSON.stringify(setGateway.data)}`);
  gatewayMode = 'ok';
  gatewayRequests.length = 0;
  const gwDial = await api(port, 'POST', '/api/calls/dial', { deviceId, number: allowedNumber, type: '4g' }, auth);
  expect(gwDial.status === 200 && gwDial.data.ok === true && gwDial.data.callId && gwDial.data.mode === 'gateway' && /received/.test(gwDial.data.gateway || ''), `gwDial=${gwDial.status} ${JSON.stringify(gwDial.data)}`);
  expect(gatewayRequests.length === 1 && gatewayRequests[0].authOk === true && gatewayRequests[0].callId === gwDial.data.callId && gatewayRequests[0].number === allowedNumber, `gateway req=${JSON.stringify(gatewayRequests)}`);
  const gwCallId = gwDial.data.callId;
  const gwCallPk = gwDial.data.id;
  gatewayMode = 'fail';
  const gwFailCountBefore = dbRead('SELECT COUNT(*) AS c FROM call_records')[0].c;
  const gwDialFail = await api(port, 'POST', '/api/calls/dial', { deviceId, number: allowedNumber, type: '4g' }, auth);
  expect(gwDialFail.status === 502 && /电话网关调用失败|网关 HTTP 500/.test(JSON.stringify(gwDialFail.data)), `gw dial fail=${gwDialFail.status} ${JSON.stringify(gwDialFail.data)}`);
  expect(dbRead('SELECT COUNT(*) AS c FROM call_records')[0].c === gwFailCountBefore, 'failed gateway dial must not insert call record');
  report.checks.gatewayDialAndNon2xxFail = true;

  const gcbNoAuth = await gatewayCall(port, gwCallPk, { event: 'connected' });
  const gcbWrong = await gatewayCall(port, gwCallPk, { event: 'connected' }, 'wrong-token');
  const gcbAgentToken = await gatewayCall(port, gwCallPk, { event: 'connected' }, agentToken);
  expect(gcbNoAuth.status === 401 && gcbWrong.status === 401 && gcbAgentToken.status === 401, `gateway callback auth=${gcbNoAuth.status}/${gcbWrong.status}/${gcbAgentToken.status}`);
  const gcbConn = await gatewayCall(port, gwCallPk, { event: 'connected', mos: 4.5, packetLoss: 0.8, jitterMs: 10 }, gwToken);
  expect(gcbConn.status === 200 && gcbConn.data.status === 'connected' && gcbConn.data.mos === 4.5, `gcb conn=${JSON.stringify(gcbConn.data)}`);
  const gcbEnd = await gatewayCall(port, gwCallId, { status: 'ended', durationSec: 30, mos: 4.1, detail: 'gateway end' }, gwToken);
  expect(gcbEnd.status === 200 && gcbEnd.data.status === 'ended' && gcbEnd.data.durationSec === 30 && gcbEnd.data.mos === 4.1, `gcb end=${JSON.stringify(gcbEnd.data)}`);
  const gwRec = dbGet('SELECT * FROM call_records WHERE call_id = ?', gwCallId);
  expect(gwRec && gwRec.status === 'ended' && gwRec.duration_sec === 30 && gwRec.mos === 4.1 && gwRec.ended_at > 0, `gwRec=${JSON.stringify(gwRec)}`);
  const gwAudit = await api(port, 'GET', '/api/audit?action=call.gateway_event&limit=50', undefined, auth);
  expect(((gwAudit.data && gwAudit.data.logs) || []).some((l) => l.target === gwCallId && l.detail.event === 'ended'), 'gateway event audit missing');

  // gateway hangup marks ended
  gatewayMode = 'ok';
  const gwDial2 = await api(port, 'POST', '/api/calls/dial', { deviceId, number: allowedNumber, type: '4g' }, auth);
  expect(gwDial2.status === 200 && gwDial2.data.callId, `gwDial2=${gwDial2.status}`);
  const gwHang = await api(port, 'POST', `/api/calls/${gwDial2.data.id}/hangup`, {}, auth);
  expect(gwHang.status === 200 && gwHang.data.ok === true && gwHang.data.mode === 'gateway' && gwHang.data.status === 'ended' && gwHang.data.ended === true, `gwHang=${JSON.stringify(gwHang.data)}`);
  const gwHangRec = dbGet('SELECT * FROM call_records WHERE call_id = ?', gwDial2.data.callId);
  expect(gwHangRec && gwHangRec.status === 'ended' && gwHangRec.ended_at > 0, `gwHangRec=${JSON.stringify(gwHangRec)}`);
  // empty gatewayUrl -> 501
  await api(port, 'POST', '/api/settings', { telephony: { mode: 'gateway', gatewayUrl: '' } }, auth);
  const gwNoUrl = await api(port, 'POST', '/api/calls/dial', { deviceId, number: allowedNumber, type: '4g' }, auth);
  expect(gwNoUrl.status === 501 && gwNoUrl.data.code === 'telephony_unavailable', `gw no url=${gwNoUrl.status} ${JSON.stringify(gwNoUrl.data)}`);
  report.checks.gatewayCallbackAuthAndStateMetrics = true;
  report.checks.gatewayHangupMarksEnded = true;

  // 10) Permissions/CSRF checks on dial/settings/agent-status
  const lowStatus = await api(port, 'GET', '/api/calls/agent-status', undefined, lowAuth);
  expect(lowStatus.status === 200, `low agent-status=${lowStatus.status}`);
  const lowDial = await api(port, 'POST', '/api/calls/dial', { deviceId, number: allowedNumber, type: '4g' }, lowAuth);
  const lowSettings = await api(port, 'POST', '/api/settings', { telephony: { mode: 'agent' } }, lowAuth);
  expect(lowDial.status === 403 && lowSettings.status === 403, `low dial/settings=${lowDial.status}/${lowSettings.status}`);
  const anonDial = await api(port, 'POST', '/api/calls/dial', { deviceId, number: allowedNumber, type: '4g' });
  const anonStatus = await api(port, 'GET', '/api/calls/agent-status');
  expect(anonDial.status === 401 && anonStatus.status === 401, `anon dial/status=${anonDial.status}/${anonStatus.status}`);
  const noCsrfDial = await api(port, 'POST', '/api/calls/dial', { deviceId, number: allowedNumber, type: '4g' }, auth, { csrf: false });
  const noCsrfToken = await api(port, 'POST', '/api/settings/telephony/agent-token', {}, auth, { csrf: false });
  expect(noCsrfDial.status === 403 && noCsrfToken.status === 403, `csrf dial/token=${noCsrfDial.status}/${noCsrfToken.status}`);
  report.checks.permissionsAndCsrfEnforced = true;

  // 11) Dry-run local agent script against isolated server
  const setAgent2 = await api(port, 'POST', '/api/settings', { telephony: { mode: 'agent' } }, auth);
  expect(setAgent2.status === 200 && setAgent2.data.telephony.mode === 'agent' && setAgent2.data.telephony.agentTokenSet === true, 'set agent for dry run');
  // drain any leftover queued jobs? all previous jobs done/error; assert
  const pend0 = dbRead("SELECT COUNT(*) AS c FROM telephony_agent_jobs WHERE status = 'queued'")[0].c;
  expect(Number(pend0) === 0, `queued jobs before dry-run=${pend0}`);
  const dryDial = await api(port, 'POST', '/api/calls/dial', { deviceId, number: allowedNumber, type: '4g' }, auth);
  expect(dryDial.status === 200 && dryDial.data.queued === true && dryDial.data.callId, `dry dial=${dryDial.status}`);
  const dryCallId = dryDial.data.callId;
  const agentTokForDry = JSON.parse(fs.readFileSync(path.join(tmpDir, 'agent-token.local.json'), 'utf8')).token;
  const dryRun = spawnSync(process.execPath, [
    path.join(root, 'tools', 'phone-gateway-agent.mjs'),
    '--base', `http://127.0.0.1:${port}`,
    '--token', agentTokForDry,
    '--adb', 'C:/nonexistent/adb.exe',
    '--serial', '2c0813eb',
    '--agent-id', 'dry-run-agent',
    '--dry-run', '--once',
  ], { cwd: root, encoding: 'utf8', timeout: 30000 });
  const dryOut = String(dryRun.stdout || '');
  const dryErr = String(dryRun.stderr || '');
  expect(dryRun.status === 0, `dry-run agent exit=${dryRun.status} err=${dryErr.slice(0, 500)}`);
  expect(!dryOut.includes(agentTokForDry) && !dryErr.includes(agentTokForDry), 'dry-run agent must not print token');
  expect(dryOut.includes('[dry-run]') && dryOut.includes('heartbeat ok') && dryOut.includes('dial lifecycl'), `dry-run output=${dryOut.slice(0, 500)}`);
  const dryRec = dbGet('SELECT * FROM call_records WHERE call_id = ?', dryCallId);
  expect(dryRec && dryRec.status === 'ended' && dryRec.duration_sec === 1, `dry record=${JSON.stringify(dryRec)}`);
  const dryJob = dbGet('SELECT * FROM telephony_agent_jobs WHERE call_id = ?', dryCallId);
  expect(dryJob && dryJob.status === 'done' && dryJob.agent_id === 'dry-run-agent', `dry job=${JSON.stringify(dryJob)}`);
  const dryStatus = await api(port, 'GET', '/api/calls/agent-status', undefined, auth);
  expect(dryStatus.data.agent && dryStatus.data.agent.agentId === 'dry-run-agent' && dryStatus.data.agent.adbSerial === '2c0813eb' && dryStatus.data.agent.adbOk === false && dryStatus.data.agent.operator === 'DRY-RUN' && dryStatus.data.agent.online === true, `dry status=${JSON.stringify(dryStatus.data.agent)}`);
  const dryEventsAudit = await api(port, 'GET', '/api/audit?action=call.agent.event&limit=100', undefined, auth);
  const dryAudits = ((dryEventsAudit.data && dryEventsAudit.data.logs) || []).filter((l) => l.target === dryCallId);
  expect(dryAudits.some((l) => l.detail.event === 'dialing') && dryAudits.some((l) => l.detail.event === 'connected') && dryAudits.some((l) => l.detail.event === 'ended'), `dry audits=${JSON.stringify(dryAudits.map((x) => x.detail.event))}`);
  report.scenarios.dryRun = {
    exitCode: dryRun.status, stdoutTail: dryOut.split(/\r?\n/).filter(Boolean).slice(-8).map((x) => x.replace(/2c0813eb/g, '2c0813eb')),
    callId: dryCallId, record: dryRec, job: dryJob, status: dryStatus.data.agent,
  };
  report.checks.dryRunAgentProtocol = true;

  // 11b) Contacts CRUD/import/policy + device API + voice call_contact native/agent
  const contacts0 = await api(port, 'GET', `/api/call-contacts?deviceId=${deviceId}`, undefined, auth);
  expect(contacts0.status === 200 && Array.isArray(contacts0.data.contacts) && contacts0.data.contacts.length === 0, `contacts initial=${JSON.stringify(contacts0.data)}`);
  const c1 = await api(port, 'POST', '/api/call-contacts', { deviceId, name: '张班长', number: '13800000001', relation: '家属', enabled: true }, auth);
  expect(c1.status === 200 && c1.data.contact && c1.data.contact.tag === '家属' && c1.data.contact.enabled === true, `contact create=${JSON.stringify(c1.data)}`);
  const contact1Id = c1.data.contact.id;
  const cBadNum = await api(port, 'POST', '/api/call-contacts', { deviceId, name: '坏号码', number: 'abc', relation: '' }, auth);
  expect(cBadNum.status === 400 && cBadNum.data.code === 'invalid_phone_number', `bad contact number=${cBadNum.status}`);
  const cDup = await api(port, 'POST', '/api/call-contacts', { deviceId, name: '重复', number: '13800000001', relation: '' }, auth);
  expect(cDup.status === 409 && cDup.data.code === 'contact_exists', `dup contact=${cDup.status}`);
  const c2 = await api(port, 'POST', '/api/call-contacts', { deviceId, name: '李战友', number: '13800000002', tag: '战友', enabled: true }, auth);
  expect(c2.status === 200 && c2.data.contact && c2.data.contact.relation === '战友', `contact2=${JSON.stringify(c2.data)}`);
  const contact2Id = c2.data.contact.id;
  const c2patch = await api(port, 'PATCH', `/api/call-contacts/${contact2Id}`, { enabled: false, relation: '战友（停用）' }, auth);
  expect(c2patch.status === 200 && c2patch.data.contact.enabled === false && c2patch.data.contact.relation === '战友（停用）', `contact patch=${JSON.stringify(c2patch.data)}`);
  const c1patch = await api(port, 'PATCH', `/api/call-contacts/${contact1Id}`, { name: '张班长', number: '13800000001', relation: '家属（常用）', enabled: true }, auth);
  expect(c1patch.status === 200 && c1patch.data.contact.relation === '家属（常用）', `contact1 patch=${JSON.stringify(c1patch.data)}`);
  const lowContactsGet = await api(port, 'GET', `/api/call-contacts?deviceId=${deviceId}`, undefined, lowAuth);
  const lowContactsPost = await api(port, 'POST', '/api/call-contacts', { deviceId, name: '无权', number: '13800000006' }, lowAuth);
  expect(lowContactsGet.status === 200 && lowContactsPost.status === 403, `low contacts perms=${lowContactsGet.status}/${lowContactsPost.status}`);
  const contactAudit = await api(port, 'GET', '/api/audit?action=call.contact&limit=100', undefined, auth);
  const contactAuditText = JSON.stringify(contactAudit.data);
  expect(contactAuditText.includes('call.contact.create') && contactAuditText.includes('call.contact.update'), 'contact audit actions');

  const ruleSave2 = await api(port, 'POST', '/api/call-rules', {
    deviceId, emergencyContacts: [{ name: '紧急家属', number: '13800000003' }],
    whitelist: [allowedNumber, secondNumber, '13800000004'], blacklist: ['4000000000'],
    autoAnswer: true, silenceEnabled: false, silenceMinutes: 0,
  }, auth);
  expect(ruleSave2.status === 200, 'rules save2');
  const imp1 = await api(port, 'POST', '/api/call-contacts/import', { deviceId }, auth);
  expect(imp1.status === 200 && imp1.data.imported === 4 && imp1.data.skipped === 0, `import1=${JSON.stringify(imp1.data)}`);
  const imp2 = await api(port, 'POST', '/api/call-contacts/import', { deviceId }, auth);
  expect(imp2.status === 200 && imp2.data.imported === 0 && imp2.data.skipped === 4, `import2=${JSON.stringify(imp2.data)}`);
  const listAfterImport = await api(port, 'GET', `/api/call-contacts?deviceId=${deviceId}`, undefined, auth);
  const byNum = new Map((listAfterImport.data.contacts || []).map((c) => [c.number, c]));
  expect(byNum.get('13800000003') && byNum.get('13800000003').name === '紧急家属' && byNum.get('13800000003').tag === '紧急联系人', 'import emergency contact');
  expect(byNum.get('13800000004') && byNum.get('13800000004').tag === '白名单', 'import whitelist contact');
  const importAudit = await api(port, 'GET', '/api/audit?action=call.contacts.import&limit=20', undefined, auth);
  expect(((importAudit.data && importAudit.data.logs) || []).some((l) => l.detail && l.detail.imported === 4), 'import audit');
  report.checks.contactsCrudImportPermissionsAudit = true;

  const devKeyResp = await api(port, 'POST', '/api/api-keys', { name: 'telephony-device-key', scopes: ['devices:read', 'events:write'] }, auth);
  expect(devKeyResp.status === 200 && devKeyResp.data && devKeyResp.data.secret, `device api key=${devKeyResp.status}`);
  const devApiKey = devKeyResp.data.secret;
  const dContacts = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/contacts?q=${encodeURIComponent('张')}`, undefined, { apiKey: devApiKey });
  expect(dContacts.status === 200 && dContacts.data && Array.isArray(dContacts.data.contacts) && dContacts.data.contacts.some((c) => c.name === '张班长' && c.number === '13800000001' && c.tag === '家属（常用）'), `device contacts=${dContacts.status} ${JSON.stringify(dContacts.data)}`);
  const dResolve = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/contacts/resolve?query=13800000003`, undefined, { apiKey: devApiKey });
  expect(dResolve.status === 200 && dResolve.data.contacts.length === 1 && dResolve.data.contacts[0].name === '紧急家属', `device resolve=${JSON.stringify(dResolve.data)}`);
  const dNone = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/contacts?q=${encodeURIComponent('不存在的人')}`, undefined, { apiKey: devApiKey });
  expect(dNone.status === 200 && dNone.data.contacts.length === 0, `device contacts none=${JSON.stringify(dNone.data)}`);
  const dContactsNoKey = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/contacts?q=${encodeURIComponent('张')}`);
  expect(dContactsNoKey.status === 401, `device contacts no key=${dContactsNoKey.status}`);
  const polAllow = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/call-policy?number=${allowedNumber}`, undefined, { apiKey: devApiKey });
  const polBook = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/call-policy?number=13800000001`, undefined, { apiKey: devApiKey });
  const polBlack = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/call-policy?number=4000000000`, undefined, { apiKey: devApiKey });
  const polNotWhite = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/call-policy?number=13711111111`, undefined, { apiKey: devApiKey });
  const polDisabledBook = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/call-policy?number=13800000002`, undefined, { apiKey: devApiKey });
  const polBad = await api(port, 'GET', `/robot/v1/devices/${encodeURIComponent(sn)}/call-policy?number=abc`, undefined, { apiKey: devApiKey });
  expect(polAllow.status === 200 && polAllow.data.allowed === true && polAllow.data.code === 'allowed', `policy allow=${JSON.stringify(polAllow.data)}`);
  expect(polBook.status === 200 && polBook.data.allowed === true, `policy book=${JSON.stringify(polBook.data)}`);
  expect(polBlack.status === 200 && polBlack.data.allowed === false && polBlack.data.code === 'blacklisted', `policy black=${JSON.stringify(polBlack.data)}`);
  expect(polNotWhite.status === 200 && polNotWhite.data.allowed === false && polNotWhite.data.code === 'not_whitelisted', `policy notWhite=${JSON.stringify(polNotWhite.data)}`);
  expect(polDisabledBook.status === 200 && polDisabledBook.data.allowed === false && polDisabledBook.data.code === 'not_whitelisted', `policy disabled book=${JSON.stringify(polDisabledBook.data)}`);
  expect(polBad.status === 200 && polBad.data.allowed === false && polBad.data.code === 'invalid_number', `policy bad=${JSON.stringify(polBad.data)}`);
  report.checks.deviceContactsResolveAndPolicy = true;

  const devEvBad = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/events`, { number: '13800000001', event: 'bogus' }, { apiKey: devApiKey });
  expect(devEvBad.status === 400, `device event bad=${devEvBad.status}`);
  const devEvNoAuth = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/events`, { number: '13800000001', event: 'dialing' });
  expect(devEvNoAuth.status === 401, `device event no auth=${devEvNoAuth.status}`);
  const nativeEvtCallId = 'NATIVE-EVT-1';
  const devEv1 = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/events`, { callId: nativeEvtCallId, number: '13800000001', name: '张班长', event: 'dialing', source: 'robot' }, { apiKey: devApiKey });
  expect(devEv1.status === 200 && devEv1.data.ok === true && devEv1.data.status === 'dialing' && devEv1.data.callId === nativeEvtCallId, `device ev1=${JSON.stringify(devEv1.data)}`);
  const devEv2 = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/events`, { callId: nativeEvtCallId, number: '13800000001', name: '张班长', event: 'connected', source: 'robot' }, { apiKey: devApiKey });
  expect(devEv2.status === 200 && devEv2.data.status === 'connected', `device ev2=${JSON.stringify(devEv2.data)}`);
  const devEv3 = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/events`, { callId: nativeEvtCallId, number: '13800000001', name: '张班长', event: 'ended', durationSec: 25, mos: 4.2, packetLoss: 0.5, jitterMs: 9, source: 'robot', detail: 'native ended' }, { apiKey: devApiKey });
  expect(devEv3.status === 200 && devEv3.data.status === 'ended' && devEv3.data.durationSec === 25 && devEv3.data.mos === 4.2, `device ev3=${JSON.stringify(devEv3.data)}`);
  const nativeRec = dbGet('SELECT * FROM call_records WHERE call_id = ?', nativeEvtCallId);
  expect(nativeRec && nativeRec.source === 'robot' && nativeRec.status === 'ended' && nativeRec.duration_sec === 25 && nativeRec.mos === 4.2 && nativeRec.packet_loss === 0.5 && nativeRec.jitter_ms === 9 && nativeRec.ended_at > 0, `native record=${JSON.stringify(nativeRec)}`);
  const autoEvt = await api(port, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/calls/events`, { number: '13800000003', name: '紧急家属', event: 'failed', source: 'robot', detail: 'auto callId failed' }, { apiKey: devApiKey });
  expect(autoEvt.status === 200 && autoEvt.data.ok === true && autoEvt.data.callId && autoEvt.data.status === 'failed', `auto event=${JSON.stringify(autoEvt.data)}`);
  const autoRec = dbGet('SELECT * FROM call_records WHERE call_id = ?', autoEvt.data.callId);
  expect(autoRec && autoRec.status === 'failed' && autoRec.source === 'robot', `auto rec=${JSON.stringify(autoRec)}`);
  const devEvAudit = await api(port, 'GET', '/api/audit?action=call.robot.event&limit=100', undefined, auth);
  expect(((devEvAudit.data && devEvAudit.data.logs) || []).some((l) => l.detail && l.detail.callId === nativeEvtCallId && l.detail.event === 'ended'), 'device event audit');
  report.checks.deviceCallsEventsStateMachineAudit = true;

  const internalBad = await api(port, 'POST', '/api/internal/robot-call', { sn, name: '张班长' });
  expect(internalBad.status === 401, `internal no auth=${internalBad.status}`);
  const hubAuthToken = 'isolated-telephony-test-token';
  await api(port, 'POST', '/api/settings', { telephony: { mode: 'agent' } }, auth);
  companionMode = 'ok';
  companionRequests.length = 0;
  const rcNative = await api(port, 'POST', '/api/internal/robot-call', { sn, name: '张班长' }, undefined, { headers: { 'x-hub-token': hubAuthToken } });
  expect(rcNative.status === 200 && rcNative.data.ok === true && rcNative.data.mode === 'native' && rcNative.data.name === '张班长' && rcNative.data.number === '13800000001' && rcNative.data.message === '正在给张班长拨打…' && rcNative.data.callId, `robot-call native=${rcNative.status} ${JSON.stringify(rcNative.data)}`);
  expect(companionRequests.length === 1 && companionRequests[0].number === '13800000001' && companionRequests[0].name === '张班长', `companion native req=${JSON.stringify(companionRequests)}`);
  const rcNativeRec = dbGet('SELECT * FROM call_records WHERE call_id = ?', rcNative.data.callId);
  expect(rcNativeRec && rcNativeRec.source === 'robot' && rcNativeRec.status === 'dialing' && rcNativeRec.peer_name === '张班长', `rc native rec=${JSON.stringify(rcNativeRec)}`);
  const rcNativeAudit = await api(port, 'GET', '/api/audit?action=call.robot.dial&limit=50', undefined, auth);
  expect(((rcNativeAudit.data && rcNativeAudit.data.logs) || []).some((l) => l.detail && l.detail.callId === rcNative.data.callId && l.detail.mode === 'native'), 'robot native dial audit');

  companionMode = 'fail';
  const rcFallback = await api(port, 'POST', '/api/internal/robot-call', { sn, name: '张班长' }, undefined, { headers: { 'x-hub-token': hubAuthToken } });
  expect(rcFallback.status === 200 && rcFallback.data.ok === true && rcFallback.data.mode === 'agent' && rcFallback.data.queued === true && rcFallback.data.name === '张班长' && rcFallback.data.number === '13800000001' && rcFallback.data.message === '正在给张班长拨打…', `robot-call fallback=${rcFallback.status} ${JSON.stringify(rcFallback.data)}`);
  const rcFallbackRec = dbGet('SELECT * FROM call_records WHERE call_id = ?', rcFallback.data.callId);
  expect(rcFallbackRec && rcFallbackRec.source === 'agent' && rcFallbackRec.status === 'queued', `rc fallback rec=${JSON.stringify(rcFallbackRec)}`);
  const rcFallbackJob = dbGet('SELECT * FROM telephony_agent_jobs WHERE call_id = ?', rcFallback.data.callId);
  expect(rcFallbackJob && rcFallbackJob.action === 'dial' && rcFallbackJob.number === '13800000001' && rcFallbackJob.status === 'queued', `rc fallback job=${JSON.stringify(rcFallbackJob)}`);
  const claimFallback = await agentCall(port, '/api/telephony-agent/claim', { agentId: 'stub-agent', limit: 1 }, agentTokForDry);
  expect(claimFallback.status === 200 && claimFallback.data.jobs && claimFallback.data.jobs[0].callId === rcFallback.data.callId, `claim fallback=${JSON.stringify(claimFallback.data)}`);
  await agentCall(port, '/api/telephony-agent/events', { agentId: 'stub-agent', callId: rcFallback.data.callId, event: 'failed', detail: 'native fallback test done' }, agentTokForDry);
  const rcBlack = await api(port, 'POST', '/api/internal/robot-call', { sn, number: '4000000000' }, undefined, { headers: { 'x-hub-token': hubAuthToken } });
  const rcNotWhite = await api(port, 'POST', '/api/internal/robot-call', { sn, number: '13711111111' }, undefined, { headers: { 'x-hub-token': hubAuthToken } });
  const rcMissing = await api(port, 'POST', '/api/internal/robot-call', { sn, name: '不存在的人' }, undefined, { headers: { 'x-hub-token': hubAuthToken } });
  expect(rcBlack.status === 403 && rcBlack.data.code === 'blacklisted', `robot call black=${rcBlack.status} ${JSON.stringify(rcBlack.data)}`);
  expect(rcNotWhite.status === 403 && rcNotWhite.data.code === 'not_whitelisted', `robot call notwhite=${rcNotWhite.status}`);
  expect(rcMissing.status === 404 && rcMissing.data.code === 'contact_not_found', `robot call missing=${rcMissing.status}`);
  report.checks.robotCallNativeAgentFallbackAndPolicy = true;

  companionMode = 'ok';
  const hubSkillCfg = path.join(tmpDir, 'hub-skill.config.json');
  fs.writeFileSync(hubSkillCfg, JSON.stringify({ adminUrl: `http://127.0.0.1:${port}`, token: hubAuthToken, host: '127.0.0.1', port: 0 }, null, 2), 'utf8');
  const hubSkillCode = `
    const hs = require(${JSON.stringify(path.join(root, 'hub', 'skills.js'))});
    const fakeHub = { getSnapshot: () => ({ skills: [{ code: 'call_contact', name: '语音拨号联系人', type: 'builtin', expose: true, enabled: true, config: {} }] }) };
    hs.run(fakeHub, ${JSON.stringify(sn)}, 'call_contact', { name: '张班长' }, {}).then((r) => { process.stdout.write(JSON.stringify(r)); }).catch((e) => { process.stdout.write(JSON.stringify({ ok: false, error: e.message })); });
  `;
  const hubSkillRun = await runChildAsync(['-e', hubSkillCode], {
    cwd: root, timeout: 20000,
    env: { ...process.env, HUB_DATA_DIR: path.join(tmpDir, 'hubskill'), HUB_CONFIG_FILE: hubSkillCfg, WC_CONFIG_FILE: cfgPath },
  });
  expect(hubSkillRun.status === 0, `hub skill child exit=${hubSkillRun.status} err=${String(hubSkillRun.stderr || '').slice(0, 300)}`);
  const hubSkillResult = JSON.parse(String(hubSkillRun.stdout || '{}'));
  expect(hubSkillResult.ok === true && hubSkillResult.mode === 'native' && hubSkillResult.name === '张班长' && /正在给张班长拨打/.test(hubSkillResult.text || ''), `hub skill result=${JSON.stringify(hubSkillResult).slice(0, 400)}`);
  report.scenarios.hubSkill = { ok: hubSkillResult.ok, mode: hubSkillResult.mode, callId: hubSkillResult.callId, name: hubSkillResult.name, number: hubSkillResult.number, text: hubSkillResult.text };
  report.checks.hubCallContactSkillNative = true;

  // 12) Build check + headless UI test
  const assetsDir = path.join(root, 'web', 'dist', 'assets');
  const assetFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
  const callsAsset = assetFiles.find((f) => f.startsWith('Calls-'));
  expect(callsAsset, 'built Calls asset missing');
  const callsJs = fs.readFileSync(path.join(assetsDir, callsAsset), 'utf8');
  expect(callsJs.includes('本地电话 Agent') && callsJs.includes('电话 Agent 状态') && callsJs.includes('生成 Agent Token') && callsJs.includes('挂断') && callsJs.includes('联系人 / 电话簿') && callsJs.includes('从紧急联系人/白名单导入'), 'Calls built strings missing');
  report.scenarios.webBuild = { callsAsset, bytes: callsJs.length };
  report.checks.webBuildContainsTelephonyUi = true;

  // Prepare agent online status for UI screenshot
  const uiHb = await agentCall(port, '/api/telephony-agent/heartbeat', {
    agentId: 'ui-agent', adbSerial: '2c0813eb', adbOk: true, operator: 'CHINA UNICOM', voiceRegistered: true,
    callState: 'IDLE', currentCallId: '', version: 'ui-test-1',
  }, agentTokForDry);
  expect(uiHb.status === 200, `ui heartbeat=${uiHb.status}`);
  const ui = await runUiChecks({ port, admin, deviceId, numberForUi: allowedNumber });
  report.ui = ui;
  expect(ui.ok, `UI checks failed: ${JSON.stringify({ steps: ui.steps, errors: ui.consoleErrors, failed: ui.failedResources })}`);
  report.checks.adminCallsUiAgentStatusDialHangup = true;
  report.checks.adminCallsUiNoConsoleErrors = ui.consoleErrors.length === 0;

  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.ok = false;
  report.status = 'FAIL';
} finally {
  const stopped = srv ? await stopServer(srv) : true;
  await Promise.all([closeStub(hubStub && hubStub.server), closeStub(gatewayStub && gatewayStub.server), closeStub(companionStub && companionStub.server)]);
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
