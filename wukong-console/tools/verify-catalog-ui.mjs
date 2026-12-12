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
const PORT = 9225;
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: admin.username, password: admin.password }),
});
if (!login.ok) throw new Error(`login ${login.status}`);
const cookie = login.headers.get('set-cookie') || '';
const sid = /wc_sid=([^;]+)/.exec(cookie)?.[1];
if (!sid) throw new Error('no session cookie');

const profile = path.join(os.tmpdir(), `wc-catalog-ui-${process.pid}`);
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

try {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Log.enable', {}, sessionId);
  await send('Network.enable', {}, sessionId);
  await send('Network.setCookie', { name: 'wc_sid', value: sid, domain: '127.0.0.1', path: '/' }, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send('Page.navigate', { url: `${BASE}/#/catalog` }, sessionId);
  await sleep(3500);
  const { result } = await send('Runtime.evaluate', {
    expression: `(()=>({text:document.body.innerText.slice(0,1600),url:location.hash,rows:document.querySelectorAll('.el-table__row').length}))()`,
    returnByValue: true,
  }, sessionId);
  const body = String(result.value?.text || '');
  const rows = Number(result.value?.rows || 0);
  const checks = [
    ['title', body.includes('全量目录')],
    ['reference rows', /500/.test(body)],
    ['companion', /401/.test(body)],
    ['unique gap', /32/.test(body)],
    ['executable', body.includes('可执行')],
    ['source tag', body.includes('AIControl')],
    ['table rows', rows > 0],
    ['hash', String(result.value?.url || '').includes('/catalog')],
  ];
  for (const [label, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` :: ${label}`}`);
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, 'catalog.png'), Buffer.from(data, 'base64'));
  console.log(`rows=${rows} errors=${errors.length}`);
  if (errors.length) console.log(errors.slice(0, 5).join(' | '));
  const failed = checks.filter(([, ok]) => !ok).length;
  console.log(`RESULT ${checks.length - failed}/${checks.length} PASS`);
  if (failed || errors.length) process.exitCode = 1;
} finally {
  try { chrome.kill(); } catch {}
  try { ws.close(); } catch {}
  await sleep(500);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
