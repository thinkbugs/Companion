// Headless Chrome smoke test for the compiled shell (mobile viewport).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9333;
const URL = 'file:///' + path.resolve(ROOT, 'www/index.html').replace(/\\/g, '/');
const OUT = path.resolve(ROOT, 'screens');

const profile = path.join(process.env.TEMP || '.', 'ubt-app-chrome-' + Date.now());
const chrome = spawn(CHROME, [
  '--headless=new',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', '--hide-scrollbars',
  '--allow-file-access-from-files',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getWs() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch (e) {}
    await sleep(150);
  }
  throw new Error('chrome devtools not reachable');
}

const wsUrl = await getWs();
const ws = new WebSocket(wsUrl);
let seq = 0;
const pending = new Map();
const events = [];
ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  else if (msg.method) events.push(msg);
});
await new Promise((r) => ws.addEventListener('open', r));

function cmd(method, params) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params: params || {} }));
  return new Promise((resolve) => pending.set(id, resolve));
}

const evalJs = async (expr) => {
  const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result && r.result.exceptionDetails) return { error: r.result.exceptionDetails.text };
  return r.result && r.result.result ? r.result.result.value : undefined;
};

await cmd('Page.enable');
await cmd('Runtime.enable');
await cmd('Log.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await cmd('Page.navigate', { url: URL });
await sleep(4000);

const info = await evalJs(`(function(){
  var ls = document.querySelectorAll('.page-scope');
  return {
    route: (window.__router && getCurrentPages().length) ? getCurrentPages()[getCurrentPages().length-1].route : '',
    pageText: (ls[0] ? ls[0].innerText : document.body.innerText).slice(0, 900),
    nodes: document.querySelectorAll('*').length,
    version: window.__APP_CFG && window.__APP_CFG.version,
    cssVar: getComputedStyle(document.documentElement).getPropertyValue('--rpx'),
  };
})()`);

const errors = events
  .filter((e) => e.method === 'Runtime.exceptionThrown' || e.method === 'Log.entryAdded' || e.method === 'Runtime.consoleAPICalled')
  .map((e) => {
    if (e.method === 'Runtime.exceptionThrown') return 'EXC ' + (e.params.exceptionDetails && (e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description || e.params.exceptionDetails.text));
    if (e.method === 'Log.entryAdded') return 'LOG ' + e.params.entry.level + ' ' + e.params.entry.text;
    const args = (e.params.args || []).map((a) => a.value || a.description || '').join(' ');
    return 'CON ' + e.params.type + ' ' + args;
  })
  .filter((s) => !/favicon|net::ERR_|Failed to load resource|Access-Control|CORS/i.test(s));

fs.mkdirSync(OUT, { recursive: true });
const shot = await cmd('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(path.join(OUT, 'login.png'), Buffer.from(shot.result.data, 'base64'));
await sleep(100);
const shot2 = await cmd('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(path.join(OUT, 'login2.png'), Buffer.from(shot2.result.data, 'base64'));

console.log(JSON.stringify({ info, errors: errors.slice(0, 20) }, null, 2));
ws.close();
chrome.kill();
