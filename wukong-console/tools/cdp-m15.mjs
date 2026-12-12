import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8801';
const USER = process.env.ADMIN_USER || 'admin';
const PASS = process.env.ADMIN_PASS || process.env.WC_ADMIN_PASSWORD || 'change-me';
const OUT = process.env.OUT || path.join(process.cwd(), 'data', 'shots');
const PORT = 9227;
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS }),
});
if (!login.ok) throw new Error(`login ${login.status}`);
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

const profile = path.join(OUT, 'chrome-m15');
fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
  '--window-size=1440,1000', 'about:blank',
], { stdio: 'ignore' });

let version;
for (let i = 0; i < 40; i++) {
  try { version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); break; } catch { await sleep(250); }
}
if (!version) throw new Error('chrome devtools not ready');
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
let nextId = 1;
const pending = new Map();
const errors = [];
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  } else if (msg.method === 'Runtime.exceptionThrown') {
    errors.push(`exception: ${msg.params.exceptionDetails.text} ${msg.params.exceptionDetails.exception?.description || ''}`);
  } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
    errors.push(`log: ${msg.params.entry.text}`);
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
await send('Network.setCookie', { name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }, sessionId);
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);

async function shot(name, hash, wait = 2200) {
  await send('Page.navigate', { url: `${BASE}/#/${hash}` }, sessionId);
  await sleep(wait);
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, `m15-${name}.png`), Buffer.from(data, 'base64'));
  const { result } = await send('Runtime.evaluate', { expression: 'document.body.innerText.slice(0, 500)', returnByValue: true }, sessionId);
  const text = String(result.value || '').replace(/\n+/g, ' | ');
  console.log(`== ${name} ==\n${text.slice(0, 420)}`);
}

await shot('orgs', 'orgs');
await shot('device-groups', 'device-groups');
await shot('scenes', 'scenes');
await shot('users', 'users');
await shot('devices', 'devices');
await shot('device-detail', 'devices/1');
await shot('knowledge', 'knowledge');
await send('Page.navigate', { url: `${BASE}/#/knowledge` }, sessionId);
await sleep(1500);
await send('Runtime.evaluate', { expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('话术库'));if(t)t.click();return !!t})()` }, sessionId);
await sleep(1200);
const { data: phraseShot } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
fs.writeFileSync(path.join(OUT, 'm15-phrases.png'), Buffer.from(phraseShot, 'base64'));
await shot('skills', 'skills');
await shot('personas', 'personas');
await send('Page.navigate', { url: `${BASE}/#/personas` }, sessionId);
await sleep(1600);
await send('Runtime.evaluate', { expression: `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('克隆音色'));if(b)b.click();return !!b})()` }, sessionId);
await sleep(1000);
const { data: voiceShot } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
fs.writeFileSync(path.join(OUT, 'm16-voice-enroll.png'), Buffer.from(voiceShot, 'base64'));
await shot('orchestrations', 'orchestrations');
await send('Page.navigate', { url: `${BASE}/#/users` }, sessionId);
await sleep(1500);
await send('Runtime.evaluate', { expression: `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('查看角色权限'));if(b)b.click();return !!b})()` }, sessionId);
await sleep(800);
const { data: rolesShot } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
fs.writeFileSync(path.join(OUT, 'm15-roles.png'), Buffer.from(rolesShot, 'base64'));

console.log(`\nCONSOLE_ERRORS ${errors.length}`);
for (const e of errors.slice(0, 10)) console.log(e);
console.log(`SHOTS ${OUT}`);
process.exit(errors.length ? 2 : 0);
