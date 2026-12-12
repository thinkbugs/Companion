import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const config = require('../server/config');
const admin = config.get().admin;
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8801';
const OUT = path.join(process.cwd(), 'data', 'shots');
const PORT = 9227;
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: admin.username, password: admin.password }),
});
if (!login.ok) throw new Error(`login ${login.status}`);
const cookie = login.headers.get('set-cookie') || '';
const sid = /wc_sid=([^;]+)/.exec(cookie)?.[1];

const profile = path.join(os.tmpdir(), `wc-content-ui-${process.pid}`);
fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
  '--window-size=1440,1000', 'about:blank',
], { stdio: 'ignore' });
let version = null;
for (let i = 0; i < 40; i++) {
  try { version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); break; } catch { await sleep(250); }
}
if (!version) throw new Error('chrome devtools not ready');
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
let nextId = 1;
const pending = new Map();
const errors = [];
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id); pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
  } else if (msg.method === 'Runtime.exceptionThrown') {
    errors.push(msg.params?.exceptionDetails?.text || 'exception');
  } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
    errors.push(msg.params.entry.text);
  }
});
function send(method, params = {}, sessionId) {
  const id = nextId++;
  const payload = { id, method, params };
  if (sessionId) payload.sessionId = sessionId;
  ws.send(JSON.stringify(payload));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
async function evaluate(expression, sessionId) {
  const { result } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  return result?.value;
}
const checks = [];
function check(label, ok, detail = '') {
  checks.push([label, ok]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` :: ${detail}`}`);
}

try {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Log.enable', {}, sessionId);
  await send('Network.enable', {}, sessionId);
  await send('Network.setCookie', { name: 'wc_sid', value: sid, domain: '127.0.0.1', path: '/' }, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send('Page.navigate', { url: `${BASE}/#/content-market` }, sessionId);
  await sleep(3200);
  const pageText = await evaluate('document.body.innerText.slice(0,2600)', sessionId);
  check('content market page loaded', String(pageText).includes('内容市场'), '');
  check('new package button visible', String(pageText).includes('新建内容包'), '');
  check('license/pay honesty visible', String(pageText).includes('支付未接入') || String(pageText).includes('授权 / 免费'), '');
  check('tabs visible', String(pageText).includes('内容包') && String(pageText).includes('待审核') && String(pageText).includes('机构授权'), '');
  const { data: pageShot } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, 'content-market.png'), Buffer.from(pageShot, 'base64'));

  const clicked = await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '新建内容包'); if (!b) return 'no-btn'; b.click(); return 'ok'; })()`, sessionId);
  check('create package clicked', clicked === 'ok', String(clicked));
  await sleep(700);
  const drawerText = await evaluate(`(() => { const d = [...document.querySelectorAll('.el-drawer')].find((x) => x.innerText.includes('新建内容包')); return d ? d.innerText : ''; })()`, sessionId);
  check('editor drawer opened', String(drawerText).includes('新建内容包'), String(drawerText).slice(0, 100));
  check('license and items fields visible', String(drawerText).includes('授权/版权名称') && String(drawerText).includes('节目 / 音频条目'), '');
  const priceCopy = await evaluate(`(() => { const d = [...document.querySelectorAll('.el-drawer')].find((x) => x.innerText.includes('新建内容包')); if (!d) return ''; const input = [...d.querySelectorAll('input')].find((x) => String(x.value || '').includes('支付未接入')); return input ? input.value : ''; })()`, sessionId);
  check('paid disabled copy visible', String(priceCopy).includes('支付未接入'), String(priceCopy));
  const { data: drawerShot } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, 'content-market-editor.png'), Buffer.from(drawerShot, 'base64'));
  check('no browser errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} finally {
  try { chrome.kill(); } catch {}
  try { ws.close(); } catch {}
  await sleep(500);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
const failed = checks.filter(([, ok]) => !ok).length;
console.log(`RESULT ${checks.length - failed}/${checks.length} PASS`);
if (failed) process.exit(1);
