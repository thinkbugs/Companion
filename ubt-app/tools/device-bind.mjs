// Bind a fresh dev user to device 1 on the local backend, then render the
// 0.22.0 pages that need a device and exercise the downloadFile/previewImage shims.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9335;
const BASE = 'http://127.0.0.1:8801';
const CODE = process.env.BIND_CODE || '';
const URL = 'file:///' + path.resolve(ROOT, 'www/index.html').replace(/\\/g, '/');
const OUT = path.resolve(ROOT, 'screens/tour22');

const profile = path.join(process.env.TEMP || '.', 'ubt-tour22-' + Date.now());
const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files',
  'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getWs() {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const p = list.find((t) => t.type === 'page');
      if (p) return p.webSocketDebuggerUrl;
    } catch (e) {}
    await sleep(150);
  }
  throw new Error('no devtools');
}

const ws = new WebSocket(await getWs());
let seq = 0;
const pending = new Map();
const logs = [];
ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  else if (msg.method) logs.push(msg);
});
await new Promise((r) => ws.addEventListener('open', r));
const cmd = (method, params) => {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params: params || {} }));
  return new Promise((r) => pending.set(id, r));
};
const evalJs = async (expr) => {
  const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result && r.result.exceptionDetails) return { __error: r.result.exceptionDetails.text };
  return r.result && r.result.result ? r.result.result.value : undefined;
};
await cmd('Page.enable');
await cmd('Runtime.enable');
await cmd('Log.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `try{localStorage.setItem('wx:apiBase', JSON.stringify(${JSON.stringify(BASE)}));}catch(e){}` });
await cmd('Page.navigate', { url: URL });
await sleep(3500);
fs.mkdirSync(OUT, { recursive: true });
const shot = async (n) => { const s = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, n + '.png'), Buffer.from(s.result.data, 'base64')); };
const step = async (name, expr, wait) => {
  if (expr) await evalJs(expr);
  await sleep(wait || 1800);
  const route = await evalJs(`(function(){var a=getCurrentPages();return a.length?a[a.length-1].route:'';})()`);
  const t = await evalJs(`(function(){var p=document.querySelector('.page-scope');return p?p.innerText.slice(0,900):'';})()`);
  await shot(name);
  console.log(name, route, '|', String(t).replace(/\n/g, ' ').slice(0, 150));
};

await step('01-login', `document.querySelector('.wx-login-alt').click()`, 3000);
const user = await evalJs(`JSON.stringify(wx.getStorageSync('appUser'))`);
console.log('USER', user);

// bind device
await step('02-bind', `wx.navigateTo({url:'/pages/bind/index'})`, 1400);
await evalJs(`(function(){var inp=document.querySelector('.code-input');var set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(inp,${JSON.stringify(CODE)});inp.dispatchEvent(new Event('input',{bubbles:true}));return inp.value;})()`);
await sleep(500);
await evalJs(`(function(){var b=document.querySelectorAll('button');for(var i=0;i<b.length;i++){if((b[i].innerText||'').indexOf('确认绑定')>=0){b[i].click();return 1;}}return 0;})()`);
await sleep(3200);
console.log('after bind', await evalJs(`(function(){var a=getCurrentPages();return a.length?a[a.length-1].route:'';})()`), String(await evalJs(`document.querySelector('.page-scope').innerText`)).slice(0, 160).replace(/\n/g, ' '));
await shot('03-home-bound');

await step('04-control', `wx.switchTab({url:'/pages/control/index'})`, 4200);
await step('05-skills', `wx.navigateTo({url:'/pages/skills/market/index'})`, 3500);
await step('06-jobs', `wx.navigateTo({url:'/pages/jobs/index'})`, 3000);
await step('07-home', `wx.switchTab({url:'/pages/home/index'})`, 2500);

// shim smoke tests: downloadFile + previewImage
const dl = await evalJs(`new Promise(function(resolve){
  wx.downloadFile({ url: ${JSON.stringify(BASE + '/healthz')}, success: function(r){ resolve(JSON.stringify({ statusCode: r.statusCode, temp: r.tempFilePath })); }, fail: function(e){ resolve('FAIL ' + JSON.stringify(e)); } });
})`);
console.log('downloadFile', dl);
await evalJs(`wx.previewImage({ urls: ['/assets/icons/home-jade.png','/assets/icons/drama-jade.png'], current: '/assets/icons/home-jade.png' })`);
await sleep(600);
console.log('preview open', await evalJs(`document.querySelector('.wx-preview') ? document.querySelector('.wx-preview-count').textContent : 'none'`));
await shot('08-preview');
await evalJs(`document.querySelector('.wx-preview').click()`);
await sleep(300);
console.log('preview closed', await evalJs(`!document.querySelector('.wx-preview')`));

const errors = logs
  .filter((e) => e.method === 'Runtime.exceptionThrown' || e.method === 'Log.entryAdded' || e.method === 'Runtime.consoleAPICalled')
  .map((e) => {
    if (e.method === 'Runtime.exceptionThrown') return 'EXC ' + (e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description || e.params.exceptionDetails.text);
    if (e.method === 'Log.entryAdded') return 'LOG ' + e.params.entry.level + ' ' + e.params.entry.text;
    const a = (e.params.args || []).map((x) => x.value || x.description || '').join(' ');
    return 'CON ' + e.params.type + ' ' + a;
  })
  .filter((s) => !/favicon|net::ERR_|Failed to load resource|Access-Control|CORS/i.test(s))
  .slice(0, 30);
console.log('ERRORS', JSON.stringify(errors));
ws.close();
try { process.kill(chrome.pid); } catch (e) {}
process.exit(0);
