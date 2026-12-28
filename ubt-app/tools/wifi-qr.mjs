// Verify the 0.23.0 WiFi page in the shell: bind a dev owner, open pages/wifi,
// generate a local WiFi QR on <canvas>, and compare drawn pixels with qrMatrix.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9337;
const BASE = 'http://127.0.0.1:8801';
const CODE = process.env.BIND_CODE || '';
const URL = 'file:///' + path.resolve(ROOT, 'www/index.html').replace(/\\/g, '/');
const OUT = path.resolve(ROOT, 'screens/tour23');

const profile = path.join(process.env.TEMP || '.', 'ubt-wifi-' + Date.now());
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
  if (r.result && r.result.exceptionDetails) return { __error: r.result.exceptionDetails.text + ' ' + JSON.stringify(r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) };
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

// login
await evalJs(`document.querySelector('.wx-login-alt').click()`);
await sleep(3000);
const user = await evalJs(`JSON.stringify(wx.getStorageSync('appUser'))`);
console.log('USER', user);

// bind
await evalJs(`wx.navigateTo({url:'/pages/bind/index'})`);
await sleep(1400);
await evalJs(`(function(){var inp=document.querySelector('.code-input');var set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(inp,${JSON.stringify(CODE)});inp.dispatchEvent(new Event('input',{bubbles:true}));return inp.value;})()`);
await sleep(400);
await evalJs(`(function(){var b=document.querySelectorAll('button');for(var i=0;i<b.length;i++){if((b[i].innerText||'').indexOf('确认绑定')>=0){b[i].click();return 1;}}return 0;})()`);
await sleep(3200);
console.log('after bind', await evalJs(`(function(){var a=getCurrentPages();return a.length?a[a.length-1].route:'';})()`));

// open wifi page
await evalJs(`wx.navigateTo({url:'/pages/wifi/index'})`);
await sleep(2600);
const text0 = await evalJs(`(function(){var p=document.querySelector('.page-scope');return p?p.innerText.slice(0,400):'';})()`);
console.log('WIFI PAGE', String(text0).replace(/\n/g, ' ').slice(0, 260));

// fill SSID + password with special characters (escaping test)
const ssid = 'QA;Net,1';
const pwd = 'p@ss;word:1"x';
const fill = await evalJs(`(function(){
  var set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
  function put(sel,val){ var el=document.querySelector(sel); if(!el) return false; set.call(el,val); el.dispatchEvent(new Event('input',{bubbles:true})); return true; }
  var a=put('#wifi-ssid-input',${JSON.stringify(ssid)});
  var b=put('#wifi-password-input',${JSON.stringify(pwd)});
  return a+'/'+b;
})()`);
console.log('fill', fill);
await sleep(500);
console.log('btn', await evalJs(`(function(){var b=document.querySelector('#wifi-qr-generate');return b?JSON.stringify({disabled:b.disabled,text:b.innerText}):'none';})()`));
await evalJs(`document.querySelector('#wifi-qr-generate').click()`);
await sleep(1200);
await evalJs(`(function(){var el=document.querySelector('#wifi-qr-canvas'); if(el && el.scrollIntoView) el.scrollIntoView({block:'center'}); return el?el.getBoundingClientRect().top:0;})()`);
await sleep(500);
await shot('wifi-qr');

const check = await evalJs(`(function(){
  var page = getCurrentPages()[getCurrentPages().length-1];
  var d = page.data || {};
  var c = document.querySelector('#wifi-qr-canvas');
  if (!c) return JSON.stringify({ error: 'no-canvas', visible: !!d.qrVisible, qrError: d.qrError });
  var ctx = c.getContext('2d');
  var m = d.qrMatrix || [];
  var n = m.length;
  var side = 240, dpr = window.devicePixelRatio || 2, quiet = 3;
  var cell = side / (n + quiet * 2);
  var mism = 0, dark = 0, light = 0;
  if (n) {
    for (var r = 0; r < n; r++) {
      for (var col = 0; col < n; col++) {
        var px = Math.floor(((col + quiet) + 0.5) * cell * dpr);
        var py = Math.floor(((r + quiet) + 0.5) * cell * dpr);
        var px2 = Math.min(c.width - 1, px), py2 = Math.min(c.height - 1, py);
        var px0 = Math.max(0, px2), py0 = Math.max(0, py2);
        var v = ctx.getImageData(px0, py0, 1, 1).data;
        var isDark = (v[0] + v[1] + v[2]) < 300;
        if (isDark) dark++; else light++;
        if (isDark !== (!!m[r][col])) mism++;
      }
    }
  }
  return JSON.stringify({ visible: !!d.qrVisible, n: n, cw: c.width, ch: c.height, dark: dark, light: light, mism: mism,
    ssidText: d.qrSsidText, remain: d.qrRemainText, err: d.qrError || '', payloadLen: (page._qrPayload || '').length,
    payloadShape: String(page._qrPayload || '').replace(/P:[^;]*/, 'P:***') });
})()`);
console.log('CANVAS CHECK', check);

await sleep(2200);
const remain2 = await evalJs(`(function(){var p=getCurrentPages()[getCurrentPages().length-1];return p.data.qrRemainText;})()`);
console.log('remain after 2.2s', remain2);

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
