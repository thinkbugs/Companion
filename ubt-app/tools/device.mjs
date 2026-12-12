// Drive the WebView running inside the Android shell over CDP.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.resolve(ROOT, 'screens/device');
const PORT = process.env.CDP_PORT || 9222;

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page');
if (!page) throw new Error('no page target');
const ws = new WebSocket(page.webSocketDebuggerUrl);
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await cmd('Runtime.enable');
await cmd('Log.enable');
await cmd('Page.enable');
fs.mkdirSync(OUT, { recursive: true });

async function shot(name) {
  const s = await cmd('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(s.result.data, 'base64'));
}
async function text() {
  return evalJs(`(function(){var p=document.querySelector('.page-scope');return p?p.innerText.slice(0,700):'';})()`);
}
async function route() {
  return evalJs(`(function(){var a=getCurrentPages();return a.length?a[a.length-1].route:'';})()`);
}

const out = { steps: [], errors: [] };
async function step(name, expr, wait) {
  if (expr) await evalJs(expr);
  await sleep(wait || 1500);
  out.steps.push({ name, route: await route(), text: await text() });
  await shot(name);
}

await shot('00-login');
out.steps.push({ name: '00-login', route: await route(), text: await text() });

await step('01-login-tap', `(function(){
  var btns=document.querySelectorAll('button');
  for(var i=0;i<btns.length;i++){ if((btns[i].innerText||'').indexOf('开发模式登录')>=0){btns[i].click();return 'click';} }
  return 'not-found';
})()`, 3200);

await step('02-home', null, 1200);
await step('03-chat', `wx.switchTab({url:'/pages/chat/index'})`, 1800);
await step('04-control', `wx.switchTab({url:'/pages/control/index'})`, 1800);
await step('05-shows', `wx.switchTab({url:'/pages/shows/index'})`, 1800);
await step('06-mine', `wx.switchTab({url:'/pages/mine/index'})`, 1800);

out.errors = logs
  .filter((e) => e.method === 'Runtime.exceptionThrown' || e.method === 'Log.entryAdded' || e.method === 'Runtime.consoleAPICalled')
  .map((e) => {
    if (e.method === 'Runtime.exceptionThrown') return 'EXC ' + (e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description || e.params.exceptionDetails.text);
    if (e.method === 'Log.entryAdded') return 'LOG ' + e.params.entry.level + ' ' + e.params.entry.text;
    const a = (e.params.args || []).map((x) => x.value || x.description || '').join(' ');
    return 'CON ' + e.params.type + ' ' + a;
  })
  .filter((s) => !/favicon|net::ERR_|Failed to load resource|Access-Control|CORS/i.test(s))
  .slice(0, 30);

fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2).slice(0, 4000));
ws.close();
process.exit(0);
