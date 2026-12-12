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
const PORT = 9226;
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: admin.username, password: admin.password }),
});
if (!login.ok) throw new Error(`login ${login.status}`);
const cookie = login.headers.get('set-cookie') || '';
const sid = /wc_sid=([^;]+)/.exec(cookie)?.[1];
const csrf = (await login.json()).csrf;
const headers = { 'content-type': 'application/json', cookie: `wc_sid=${sid}`, 'x-csrf-token': csrf };
const created = await fetch(`${BASE}/api/performances/programs`, {
  method: 'POST', headers,
  body: JSON.stringify({
    name: 'UI编辑器验收', subtitle: '无头浏览器验收', category: '验收', audiences: ['b'], tags: ['UI验收'],
    durationMs: 12000, minBattery: 20, needSpace: true, status: 'draft',
    steps: [
      { at: 0, type: 'say', text: '欢迎来到服务站，这是编辑器验收节目。' },
      { at: 3000, type: 'action', name: '009' },
      { at: 6000, type: 'expression', name: '001blink' },
      { at: 9000, type: 'family', label: '家人留言' },
      { at: 12000, type: 'policy', query: '优待证申领' },
      { at: 15000, type: 'weather' },
    ],
  }),
});
const createdBody = await created.json();
if (!created.ok) throw new Error(`create ${created.status} ${JSON.stringify(createdBody).slice(0, 200)}`);
const program = createdBody.program;
const cleanup = async () => {
  try { await fetch(`${BASE}/api/performances/programs/${program.id}`, { method: 'DELETE', headers }); } catch { /* ignore */ }
};

const profile = path.join(os.tmpdir(), `wc-editor-ui-${process.pid}`);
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
if (!version) { await cleanup(); throw new Error('chrome devtools not ready'); }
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
  await send('Page.navigate', { url: `${BASE}/#/performances` }, sessionId);
  await sleep(3200);
  const pageText = await evaluate('document.body.innerText.slice(0,2500)', sessionId);
  check('performances page loaded', String(pageText).includes('节目库'), '');
  check('new program button visible', String(pageText).includes('新建节目'), '');
  check('created program listed', String(pageText).includes('UI编辑器验收'), '');

  const clickedMore = await evaluate(`(() => {
    const row = [...document.querySelectorAll('.el-table__row')].find((r) => r.innerText.includes('UI编辑器验收'));
    if (!row) return 'no-row';
    const btn = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '更多');
    if (!btn) return 'no-more';
    btn.click();
    return 'ok';
  })()`, sessionId);
  check('row more menu opened', clickedMore === 'ok', String(clickedMore));
  await sleep(500);
  const clickedEdit = await evaluate(`(() => {
    const item = [...document.querySelectorAll('.el-dropdown-menu__item')].find((x) => x.textContent.includes('编辑节目'));
    if (!item) return 'no-edit';
    item.click();
    return 'ok';
  })()`, sessionId);
  check('edit menu item clicked', clickedEdit === 'ok', String(clickedEdit));
  await sleep(1800);
  const editorText = await evaluate(`(() => { const d = [...document.querySelectorAll('.el-drawer')].find((x) => x.innerText.includes('编辑节目')); return d ? d.innerText.slice(0, 2500) : ''; })()`, sessionId);
  check('editor drawer opened', String(editorText).includes('编辑节目 · UI编辑器验收'), String(editorText).slice(0, 120));
  check('timeline and steps visible', String(editorText).includes('步骤时间轴') && String(editorText).includes('添加步骤'), '');
  check('save/validate actions visible', String(editorText).includes('保存草稿') && String(editorText).includes('保存并发布'), '');
  check('version history entry visible', String(editorText).includes('版本历史'), '');
  check('variable cheat sheet visible', String(editorText).includes('可用变量') && String(editorText).includes('称呼'), '');
  check('family message step rendered', String(editorText).includes('家人留言'), '');
  check('policy step rendered', String(editorText).includes('政策播报'), '');
  check('weather step rendered', String(editorText).includes('天气播报'), '');

  const saved = await evaluate(`(() => {
    const d = [...document.querySelectorAll('.el-drawer')].find((x) => x.innerText.includes('编辑节目'));
    if (!d) return 'no-drawer';
    const input = [...d.querySelectorAll('input')].find((x) => x.offsetParent !== null && x.type !== 'checkbox');
    if (!input) return 'no-input';
    input.value = 'UI编辑器验收 v2';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const btn = [...d.querySelectorAll('button')].find((b) => b.textContent.trim() === '保存草稿');
    if (!btn) return 'no-save';
    btn.click();
    return 'ok';
  })()`, sessionId);
  check('clicked save draft', saved === 'ok', String(saved));
  await sleep(1600);
  const savedText = await evaluate(`(() => { const d = [...document.querySelectorAll('.el-drawer')].find((x) => x.innerText.includes('编辑节目')); return d ? d.innerText.slice(0, 1200) : ''; })()`, sessionId);
  check('save updates editor version', String(savedText).includes('UI编辑器验收 v2') && String(savedText).includes('v2'), String(savedText).slice(0, 100));
  const listAfter = await fetch(`${BASE}/api/performances`, { headers: { cookie: `wc_sid=${sid}` } });
  const listBody = await listAfter.json();
  check('saved name persisted via API', (listBody.programs || []).some((p) => p.id === program.id && p.name === 'UI编辑器验收 v2' && p.version >= 2), '');
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, 'program-editor.png'), Buffer.from(data, 'base64'));
  check('no browser errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} finally {
  await cleanup();
  try { chrome.kill(); } catch {}
  try { ws.close(); } catch {}
  await sleep(500);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
const failed = checks.filter(([, ok]) => !ok).length;
console.log(`RESULT ${checks.length - failed}/${checks.length} PASS`);
if (failed) process.exit(1);
