import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8801';
const USER = process.env.ADMIN_USER || 'admin';
const PASS = process.env.ADMIN_PASS || process.env.WC_ADMIN_PASSWORD || 'change-me';
const OUT = process.env.OUT || path.join(process.cwd(), 'data', 'shots');
const PORT = 9223;

fs.mkdirSync(OUT, { recursive: true });

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function login() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  if (!res.ok) throw new Error(`login failed ${res.status}`);
  const cookie = res.headers.get('set-cookie') || '';
  const sid = cookie.split(';')[0];
  return { sid: sid.split('=')[1], csrf: (await res.json()).csrf, cookie };
}

async function main() {
  const { sid, csrf } = await login();
  const profile = path.join(OUT, 'chrome-profile');
  fs.rmSync(profile, { recursive: true, force: true });
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1440,1000', 'about:blank',
  ], { stdio: 'ignore' });

  let version = null;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      version = await r.json();
      break;
    } catch { await sleep(250); }
  }
  if (!version) throw new Error('chrome devtools not ready');

  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  let nextId = 1;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} ${JSON.stringify(msg.error.data || '')}`));
      else resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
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
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);

  async function shot(name, url, wait = 1800) {
    await send('Page.navigate', { url }, sessionId);
    await sleep(wait);
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
    const { result } = await send('Runtime.evaluate', { expression: 'document.body.innerText.slice(0, 400)', returnByValue: true }, sessionId);
    console.log(`== ${name} ==`);
    console.log(String(result.value || '').replace(/\n+/g, ' | ').slice(0, 300));
  }

  await shot('login', `${BASE}/#/login`);
  const loginEval = await send('Runtime.evaluate', {
    expression: `(()=>{
      const ins=[...document.querySelectorAll('input')];
      if(ins.length<2) return 'no inputs';
      const set=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));};
      set(ins[0], ${JSON.stringify(USER)}); set(ins[1], ${JSON.stringify(PASS)});
      const btn=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='登录');
      if(btn) btn.click();
      return btn?'clicked':'no button';
    })()`,
    returnByValue: true,
  }, sessionId);
  console.log('ui login:', loginEval.result.value);
  await sleep(2600);
  await shot('dashboard', `${BASE}/#/dashboard`, 2600);
  await shot('devices', `${BASE}/#/devices`, 2600);
  await shot('device-detail', `${BASE}/#/devices/1`, 2600);
  await shot('knowledge', `${BASE}/#/knowledge`, 2000);
  await shot('conversations', `${BASE}/#/conversations`, 2000);
  await shot('skills', `${BASE}/#/skills`, 2000);
  await shot('actions', `${BASE}/#/actions`, 2000);
  await shot('scenes', `${BASE}/#/scenes`, 1800);
  await shot('personas', `${BASE}/#/personas`, 1800);
  await shot('memories', `${BASE}/#/memories`, 1800);
  await shot('audit', `${BASE}/#/audit`, 1800);
  await shot('settings', `${BASE}/#/settings`, 2600);
  await shot('users', `${BASE}/#/users`, 1600);
  await shot('crm', `${BASE}/#/crm`, 2200);
  await shot('calls', `${BASE}/#/calls`, 2200);
  await send('Page.navigate', { url: `${BASE}/#/crm` }, sessionId);
  await sleep(1800);
  await send('Runtime.evaluate', { expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('合规抽检'));if(t)t.click();return !!t})()`, returnByValue: true }, sessionId);
  await sleep(600);
  const { data: dcr } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, 'crm-reviews.png'), Buffer.from(dcr, 'base64'));

  await send('Page.navigate', { url: `${BASE}/#/calls` }, sessionId);
  await sleep(1800);
  await send('Runtime.evaluate', { expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('通话记录'));if(t)t.click();return !!t})()`, returnByValue: true }, sessionId);
  await sleep(600);
  const { data: dcd } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, 'calls-records.png'), Buffer.from(dcd, 'base64'));
  await send('Runtime.evaluate', { expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('告警通道'));if(t)t.click();return !!t})()`, returnByValue: true }, sessionId);
  await sleep(600);
  const { data: dcc } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, 'calls-channels.png'), Buffer.from(dcc, 'base64'));

  // M2：混合检索
  await send('Page.navigate', { url: `${BASE}/#/knowledge` }, sessionId);
  await sleep(1800);
  await send('Runtime.evaluate', {
    expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('检索测试'));if(t)t.click();return !!t})()`,
    returnByValue: true,
  }, sessionId);
  await sleep(500);
  await send('Runtime.evaluate', {
    expression: `(()=>{const inp=[...document.querySelectorAll('input')].find(x=>x.placeholder&&x.placeholder.includes('优待证'));if(!inp)return 'no input';inp.value='退役老兵证件怎么申请';inp.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'退役老兵证件怎么申请'}));return 'typed'})()`,
    returnByValue: true,
  }, sessionId);
  await sleep(300);
  await send('Runtime.evaluate', {
    expression: `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='检索'&&x.offsetParent!==null);if(b)b.click();return !!b})()`,
    returnByValue: true,
  }, sessionId);
  await sleep(2500);
  const { data: dk } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, 'kb-search-hybrid.png'), Buffer.from(dk, 'base64'));

  // M2：编排 tab 与真实测试
  await send('Page.navigate', { url: `${BASE}/#/skills` }, sessionId);
  await sleep(1800);
  await send('Runtime.evaluate', {
    expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('编排'));if(t)t.click();return !!t})()`,
    returnByValue: true,
  }, sessionId);
  await sleep(700);
  const { data: dw } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, 'skills-workflows.png'), Buffer.from(dw, 'base64'));
  await send('Runtime.evaluate', {
    expression: `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='测试'&&x.offsetParent!==null);if(b)b.click();return !!b})()`,
    returnByValue: true,
  }, sessionId);
  await sleep(800);
  await send('Runtime.evaluate', {
    expression: `(()=>{const inp=document.querySelector('input[placeholder="我要转人工"]');if(!inp)return 'no input';inp.value='我要转人工';inp.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'我要转人工'}));return 'typed'})()`,
    returnByValue: true,
  }, sessionId);
  await sleep(300);
  await send('Runtime.evaluate', {
    expression: `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='执行'&&x.offsetParent!==null);if(b)b.click();return !!b})()`,
    returnByValue: true,
  }, sessionId);
  await sleep(2500);
  const { data: dwt } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, 'workflow-test.png'), Buffer.from(dwt, 'base64'));

  // M2：人脸身份 tab
  await send('Page.navigate', { url: `${BASE}/#/memories` }, sessionId);
  await sleep(1800);
  await send('Runtime.evaluate', {
    expression: `(()=>{const t=[...document.querySelectorAll('.el-tabs__item')].find(x=>x.textContent.includes('人脸身份'));if(t)t.click();return !!t})()`,
    returnByValue: true,
  }, sessionId);
  await sleep(600);
  const { data: df } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, 'faces.png'), Buffer.from(df, 'base64'));

  // 交互：设备详情内点“AI 试跑”页签、输入问题并试跑
  await send('Page.navigate', { url: `${BASE}/#/devices/1` }, sessionId);
  await sleep(2200);
  await send('Runtime.evaluate', {
    expression: `(()=>{const tabs=[...document.querySelectorAll('.el-tabs__item')];const t=tabs.find(x=>x.textContent.includes('AI 试跑'));if(t)t.click();return !!t})()`,
    returnByValue: true,
  }, sessionId);
  await sleep(800);
  await send('Runtime.evaluate', {
    expression: `(()=>{const ta=[...document.querySelectorAll('textarea')].find(t=>t.offsetParent!==null);if(!ta)return 'no textarea';ta.focus();ta.value='服务站什么时候开门？';ta.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'服务站什么时候开门？'}));return 'typed:'+(ta.offsetParent!==null)})()`,
    returnByValue: true,
  }, sessionId);
  await sleep(600);
  const clickTrial = await send('Runtime.evaluate', {
    expression: `(()=>{const btn=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('开始试跑'));if(btn)btn.click();return btn?'clicked':'no button'})()`,
    returnByValue: true,
  }, sessionId);
  console.log('trial click:', clickTrial.result.value);
  await sleep(12000);
  const { data: d2 } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(path.join(OUT, 'device-turn-tab.png'), Buffer.from(d2, 'base64'));
  const trialText = await send('Runtime.evaluate', { expression: `document.querySelector('.chat-a')?.textContent || ''`, returnByValue: true }, sessionId);
  console.log('== trial result ==');
  console.log(String(trialText.result.value || '').slice(0, 200));

  const errors = events.filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Log.entryAdded' && e.params.entry.level === 'error'));
  console.log(`console errors: ${errors.length}`);
  for (const e of errors.slice(0, 8)) {
    console.log(JSON.stringify(e.params.exceptionDetails ? e.params.exceptionDetails.text : e.params.entry).slice(0, 400));
  }
  ws.close();
  chrome.kill();
  console.log(`shots -> ${OUT}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
