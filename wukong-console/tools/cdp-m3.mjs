import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8801';
const USER = 'admin';
const PASS = process.env.WC_ADMIN_PASSWORD || 'change-me';
const OUT = path.join(process.cwd(), 'data', 'shots');
const PORT = 9223;
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(path.join(OUT, 'chrome-profile'), { recursive: true, force: true });
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(OUT, 'chrome-profile')}`,
  '--no-first-run', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,1000', 'about:blank',
], { stdio: 'ignore' });

let version = null;
for (let i = 0; i < 40 && !version; i++) {
  try { version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); } catch { await sleep(250); }
}
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
let id = 1;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) rej(new Error(msg.error.message)); else res(msg.result);
  }
});
function send(method, params = {}, sessionId) {
  const mid = id++;
  const payload = { id: mid, method, params };
  if (sessionId) payload.sessionId = sessionId;
  ws.send(JSON.stringify(payload));
  return new Promise((res, rej) => pending.set(mid, { res, rej }));
}
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);

async function capture(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
  console.log('shot', name);
}
async function shot(name, hash) {
  await send('Page.navigate', { url: `${BASE}/?t=${Date.now()}#${hash}` }, sessionId);
  await sleep(2200);
  await capture(name);
}

await shot('login', '/login');
await send('Runtime.evaluate', {
  expression: `(()=>{const ins=[...document.querySelectorAll('input')];const set=(e,v)=>{e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}));};if(ins.length<2)return 'no inputs';set(ins[0],${JSON.stringify(USER)});set(ins[1],${JSON.stringify(PASS)});const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='登录');if(b)b.click();return 'ok'})()`,
  returnByValue: true,
}, sessionId);
await sleep(2600);

await shot('dashboard', '/dashboard');
await shot('devices', '/devices');
await shot('device-detail', '/devices/1');
await shot('device-aicontrol', '/devices/5');
await shot('knowledge', '/knowledge');
await shot('conversations', '/conversations');
await shot('skills', '/skills');
await shot('orchestrations', '/orchestrations');
await shot('actions', '/actions');
await shot('media', '/media');
await shot('scenes', '/scenes');
await shot('personas', '/personas');
await shot('memories', '/memories');
await shot('users', '/users');
await shot('audit', '/audit');
await shot('settings', '/settings');
await shot('orgs', '/orgs');
await shot('maintenance', '/maintenance');
await shot('api-keys', '/api-keys');
await shot('crm', '/crm');
await send('Runtime.evaluate', { expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('合规抽检'));if(t)t.click();return !!t})()`, returnByValue: true }, sessionId);
await sleep(700);
await capture('crm-reviews');
await shot('calls', '/calls');
await send('Runtime.evaluate', { expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('通话记录'));if(t)t.click();return !!t})()`, returnByValue: true }, sessionId);
await sleep(700);
await capture('calls-records');
await send('Runtime.evaluate', { expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('告警通道'));if(t)t.click();return !!t})()`, returnByValue: true }, sessionId);
await sleep(700);
await capture('calls-channels');


await send('Runtime.evaluate', { expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('多机协同'));if(t)t.click();return !!t})()`, returnByValue: true }, sessionId);
await sleep(600);
await capture('calls-cluster');

// knowledge hybrid search
await send('Page.navigate', { url: `${BASE}/#/knowledge` }, sessionId);
await sleep(1600);
await send('Runtime.evaluate', { expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('检索测试'));if(t)t.click();return !!t})()`, returnByValue: true }, sessionId);
await sleep(500);
await send('Runtime.evaluate', { expression: `(()=>{const i=[...document.querySelectorAll('input')].find(x=>x.placeholder&&x.placeholder.includes('优待证'));if(!i)return 'no';i.value='退役老兵证件怎么申请';i.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'退役老兵证件怎么申请'}));return 'ok'})()`, returnByValue: true }, sessionId);
await sleep(300);
await send('Runtime.evaluate', { expression: `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='检索'&&x.offsetParent!==null);if(b)b.click();return !!b})()`, returnByValue: true }, sessionId);
await sleep(2000);
await capture('kb-search-hybrid');

// faces tab
await send('Page.navigate', { url: `${BASE}/#/memories` }, sessionId);
await sleep(1600);
await send('Runtime.evaluate', { expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('人脸身份'));if(t)t.click();return !!t})()`, returnByValue: true }, sessionId);
await sleep(600);
await capture('faces');

// workflows tab
await send('Page.navigate', { url: `${BASE}/#/skills` }, sessionId);
await sleep(1600);
await send('Runtime.evaluate', { expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('编排'));if(t)t.click();return !!t})()`, returnByValue: true }, sessionId);
await sleep(600);
await capture('skills-workflows');

ws.close();
chrome.kill();
console.log('done');
