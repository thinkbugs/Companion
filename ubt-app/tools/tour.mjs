// Full-page tour against the local console backend, mobile viewport.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9334;
const BASE = process.env.API_BASE || 'http://127.0.0.1:8801';
const URL = 'file:///' + path.resolve(ROOT, 'www/index.html').replace(/\\/g, '/');
const OUT = path.resolve(ROOT, 'screens/tour');

const profile = path.join(process.env.TEMP || '.', 'ubt-tour-' + Date.now());
const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files',
  '--ignore-certificate-errors',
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
async function shot(name) {
  const s = await cmd('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(s.result.data, 'base64'));
}

async function text() {
  return evalJs(`(function(){var p=document.querySelector('.page-scope');return p?p.innerText.slice(0,600):'';})()`);
}

const result = { steps: [], errors: [] };

async function step(name, expr, wait) {
  if (expr) await evalJs(expr);
  await sleep(wait || 1600);
  const route = await evalJs(`(function(){var a=getCurrentPages();return a.length?a[a.length-1].route:'';})()`);
  const t = await text();
  await shot(name);
  result.steps.push({ name, route, text: t });
}

// login with the dev account
await step('01-login', null, 300);
await evalJs(`(function(){
  var tabs = document.querySelectorAll('.login-tab');
  tabs[0] && tabs[0].click();
  return true;
})()`);
await sleep(300);
await evalJs(`(function(){
  var alt = document.querySelector('.wx-login-alt');
  if (alt) { alt.click(); return true; }
  var btns = document.querySelectorAll('button');
  for (var i=0;i<btns.length;i++){ if ((btns[i].innerText||'').indexOf('开发模式登录')>=0){ btns[i].click(); return true; } }
  return false;
})()`);
await sleep(2600);
await shot('02-home');
result.steps.push({ name: '02-home', route: await evalJs(`(function(){var a=getCurrentPages();return a[a.length-1].route;})()`), text: await text() });

const tabs = [
  ['03-chat', 'pages/chat/index'],
  ['04-control', 'pages/control/index'],
  ['05-shows', 'pages/shows/index'],
  ['06-mine', 'pages/mine/index'],
];
for (const [name, route] of tabs) {
  await step(name, `wx.switchTab({url:'/${route}'})`, 1800);
}

const pages = [
  ['07-account', 'pages/account/index'],
  ['08-music', 'pages/music/index'],
  ['09-messages', 'pages/messages/index'],
  ['10-voice', 'pages/voice/index'],
  ['11-rituals', 'pages/rituals/index'],
  ['12-reminders', 'pages/reminders/index'],
  ['13-faces', 'pages/faces/index'],
  ['14-members', 'pages/members/index'],
  ['15-staff', 'pages/staff/index'],
  ['16-people', 'pages/people/index'],
  ['17-appointment', 'pages/appointment/index'],
  ['18-ticket', 'pages/ticket/index'],
  ['19-market', 'pages/market/index'],
  ['20-guide', 'pages/guide/index'],
  ['21-about', 'pages/about/index'],
  ['22-feedback', 'pages/feedback/index'],
  ['23-contact', 'pages/contact/index'],
  ['24-favorites', 'pages/favorites/index'],
  ['25-bind', 'pages/bind/index'],
  ['26-jobs', 'pages/jobs/index'],
  ['27-jobs-detail', 'pages/jobs/detail/index'],
  ['28-jobs-session', 'pages/jobs/session/index'],
  ['29-jobs-approvals', 'pages/jobs/approvals/index'],
  ['30-jobs-reports', 'pages/jobs/reports/index'],
  ['31-jobs-schedule', 'pages/jobs/schedule/index'],
  ['32-skills-market', 'pages/skills/market/index'],
  ['33-music', 'pages/music/index'],
  ['34-wifi', 'pages/wifi/index'],
  ['35-forbidden', 'pages/forbidden/index'],
];
for (const [name, route] of pages) {
  await step(name, `wx.navigateTo({url:'/${route}'})`, 1400);
  await evalJs(`(function(){ var a=getCurrentPages(); return a.length>1 ? wx.navigateBack({delta:1}) : null; })()`);
  await sleep(500);
}

result.errors = logs
  .filter((e) => e.method === 'Runtime.exceptionThrown' || e.method === 'Log.entryAdded' || e.method === 'Runtime.consoleAPICalled')
  .map((e) => {
    if (e.method === 'Runtime.exceptionThrown') return 'EXC ' + (e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description || e.params.exceptionDetails.text);
    if (e.method === 'Log.entryAdded') return 'LOG ' + e.params.entry.level + ' ' + e.params.entry.text;
    const a = (e.params.args || []).map((x) => x.value || x.description || '').join(' ');
    return 'CON ' + e.params.type + ' ' + a;
  })
  .filter((s) => !/favicon|net::ERR_|Failed to load resource|Access-Control|CORS|GroupMarkerNotSet/i.test(s))
  .slice(0, 40);

fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({
  steps: result.steps.map((s) => ({ name: s.name, route: s.route, head: (s.text || '').replace(/\n/g, ' ').slice(0, 80) })),
  errors: result.errors,
}, null, 2));

ws.close();
try { process.kill(chrome.pid); } catch (e) {}
