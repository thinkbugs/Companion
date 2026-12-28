#!/usr/bin/env node
// 真机在线：工作台急停（设备 stop + cancel）与人工接管（pause + handoff）验证。
// 不打印 token；测试会话/测试 handoff 由清理步骤按精确 ID 删除。
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = process.env.OUT || path.join(SHOTS, 'jobs-real-controls-evidence.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
async function api(token, method, p, data) {
  const r = await fetch(BASE + p, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error || ('HTTP ' + r.status)), { status: r.status, body });
  return body;
}
async function dataOf(page) {
  if (!page) return {};
  return (typeof page.data === 'function' ? await page.data() : page.data) || {};
}
function dbOpen() { return new DatabaseSync(path.join(ROOT, '..', 'wukong-console', 'data', 'console.db')); }
function companionCtx() {
  const db = dbOpen();
  const d = db.prepare('SELECT id, ip, remote_token, remote_token_at FROM devices WHERE id = 1').get();
  db.close();
  const valid = d && d.remote_token && Date.now() - (Number(d.remote_token_at) || 0) < 24 * 3600 * 1000;
  return valid ? { ip: d.ip, rt: d.remote_token } : null;
}
async function companionHealth(ctx) {
  if (!ctx) return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    const r = await fetch(`http://${ctx.ip}:8081/api/health?rt=${encodeURIComponent(ctx.rt)}`, { signal: ctrl.signal });
    clearTimeout(timer);
    return await r.json();
  } catch (e) { return null; }
}
async function ensureAuth() {
  const login = await fetch(BASE + '/api/app/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid: 'miniapp_jobs_owner', nickname: '岗位联调', consent: true }),
  }).then((r) => r.json());
  const token = login.token;
  let devices = (await api(token, 'GET', '/api/app/v1/devices')).devices || [];
  if (!devices.length) {
    const db = dbOpen();
    const dev = db.prepare('SELECT id FROM devices WHERE deleted = 0 ORDER BY id LIMIT 1').get();
    const ex = db.prepare('SELECT id FROM app_device_members WHERE user_id = ? AND device_id = ?').get(login.user.id, dev.id);
    if (!ex) db.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(login.user.id, dev.id, 'owner', null, Date.now());
    db.close();
    devices = (await api(token, 'GET', '/api/app/v1/devices')).devices || [];
  }
  if (!devices.length) throw new Error('测试账号无设备');
  return { token, user: login.user, device: devices[0] };
}
async function openSessionPage(mini, id, wait) {
  await mini.reLaunch('/pages/home/index');
  await sleep(900);
  await mini.reLaunch('/pages/jobs/session/index?id=' + encodeURIComponent(id));
  await sleep(wait || 3800);
  const page = await mini.currentPage();
  return { page, data: await dataOf(page) };
}
async function findButton(page, text) {
  const btns = await page.$$('button');
  for (const b of btns) {
    let t = '';
    try { t = await b.text(); } catch (e) { t = ''; }
    if (String(t || '').indexOf(text) >= 0) return b;
  }
  return null;
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  const auth = await ensureAuth();
  const token = auth.token;
  check('测试账号与设备', true, 'device=' + auth.device.id + ' user=' + auth.user.id);
  const ctx = companionCtx();
  const h0 = await companionHealth(ctx);
  check('Companion 在线', !!(h0 && h0.ok), h0 ? `charging=${!!h0.charging} battery=${h0.battery} speaking=${!!h0.speaking}` : 'health unavailable');

  const mini = await automator.connect({ wsEndpoint: WS });
  const consoleErrors = [];
  mini.on('console', (m) => { if (m && m.type === 'error') consoleErrors.push(String((m.args || []).join(' ')).slice(0, 200)); });
  await mini.callWxMethod('setStorageSync', 'apiBase', BASE);
  await mini.callWxMethod('setStorageSync', 'appToken', token);
  await mini.callWxMethod('setStorageSync', 'appUser', auth.user || null);
  await mini.callWxMethod('setStorageSync', 'deviceId', auth.device.id);
  // 急停/接管都有 wx.showModal 确认；用 automator mock 自动确认，验证页面真实点击路径
  let modalMocked = false;
  try { await mini.mockWxMethod('showModal', { confirm: true, cancel: false }); modalMocked = true; } catch (e) { modalMocked = false; }
  check('showModal 自动确认（自动化工装）', modalMocked, modalMocked ? 'confirm=true' : 'mockWxMethod 不可用');

  // ================= A. 急停（真实会话，播报中） =================
  const startE = Date.now();
  const sE = (await api(token, 'POST', '/api/app/v1/jobs/receptionist/start', { deviceId: auth.device.id, params: { area: '大厅' } })).session;
  const eId = sE.id;
  check('急停会话启动（真实，无 mock）', !!eId, `id=${eId} params=${JSON.stringify(sE.params)}`);
  let r = await openSessionPage(mini, eId, 3800);
  check('工作台加载（急停会话）', r.data.status === 'running' && r.data.readOnly === false, `status=${r.data.status} readOnly=${r.data.readOnly}`);
  await sleep(4500); // 给 see/who 步骤留时间，页面进入轮询

  // 等机器人真正开始播报（greeting/ask），再点急停
  let preSpeaking = null;
  const waitStart = Date.now();
  while (Date.now() - waitStart < 70000) {
    const h = await companionHealth(ctx);
    if (h && h.ok && h.speaking) { preSpeaking = Date.now(); break; }
    await sleep(100);
  }
  check('急停前机器人正在播报', !!preSpeaking, preSpeaking ? `speaking=true at +${preSpeaking - startE}ms` : '70s 内未捕捉到 speaking=true（见交接）');
  let page = await mini.currentPage();
  let d = await dataOf(page);
  const beforeStatus = d.status;
  const beforeApi = (await api(token, 'GET', '/api/app/v1/job-sessions/' + eId)).session;
  let eStopMs = null;
  let postSpeakingFalse = false;
  let emergencyTapped = false;
  if (preSpeaking) {
    const eBtn = await page.$('.emergency-btn');
    if (eBtn) {
      await eBtn.tap();
      emergencyTapped = true;
      const tapAt = Date.now();
      for (let i = 0; i < 60; i += 1) {
        const h = await companionHealth(ctx);
        if (h && h.ok && !h.speaking) { postSpeakingFalse = true; eStopMs = Date.now() - tapAt; break; }
        await sleep(100);
      }
    }
  }
  check('工作台急停按钮点击', emergencyTapped);
  check('急停后机器人停止播报', postSpeakingFalse, postSpeakingFalse ? `speaking=false after ${eStopMs}ms` : 'still speaking or unavailable');
  let sessE = null;
  let eAborted = false;
  for (let i = 0; i < 24; i += 1) {
    sessE = (await api(token, 'GET', '/api/app/v1/job-sessions/' + eId)).session;
    if (sessE.status === 'aborted') { eAborted = true; break; }
    await sleep(250);
  }
  check('急停后会话 aborted', eAborted, sessE ? sessE.status : '');
  await sleep(700);
  page = await mini.currentPage();
  d = await dataOf(page);
  check('工作台急停后显示已结束', d.status === 'aborted' && d.readOnly === true, `status=${d.status} readOnly=${d.readOnly}`);
  const emergencyEvidence = {
    sessionId: eId,
    params: sE.params,
    before: { pageStatus: beforeStatus, apiStatus: beforeApi.status, speaking: !!preSpeaking, speakingAtMs: preSpeaking ? preSpeaking - startE : null },
    after: {
      apiStatus: sessE.status, pageStatus: d.status, readOnly: d.readOnly,
      speakingFalseAfterMs: eStopMs,
      error: sessE.error || '',
    },
  };

  // ================= B. 人工接管（mock 会话，waiting_approval；handoff 真实落库） =================
  const sT = (await api(token, 'POST', '/api/app/v1/jobs/receptionist/start', { deviceId: auth.device.id, params: { mock: true } })).session;
  const tId = sT.id;
  await sleep(900);
  r = await openSessionPage(mini, tId, 4200);
  check('接管会话工作台加载', r.data.status === 'waiting_approval' && !!r.data.pendingApproval,
    `status=${r.data.status} pending=${r.data.pendingApproval ? 'yes' : 'no'}`);
  page = await mini.currentPage();
  const takeoverBtn = await findButton(page, '人工接管');
  check('找到“人工接管”按钮', !!takeoverBtn);
  const handoffDb0 = dbOpen();
  const maxHandoffBefore = Number(handoffDb0.prepare('SELECT COALESCE(MAX(id),0) m FROM handoffs').get().m) || 0;
  handoffDb0.close();
  let takeoverTapped = false;
  let tapT = 0;
  if (takeoverBtn) {
    await takeoverBtn.tap();
    takeoverTapped = true;
    tapT = Date.now();
  }
  let sessT = null;
  let tPaused = false;
  let pausedAt = 0;
  for (let i = 0; i < 30; i += 1) {
    sessT = (await api(token, 'GET', '/api/app/v1/job-sessions/' + tId)).session;
    if (sessT.status === 'paused') { tPaused = true; pausedAt = Date.now(); break; }
    await sleep(250);
  }
  check('接管后会话 paused', takeoverTapped && tPaused, sessT ? `status=${sessT.status}` : '');
  await sleep(700);
  page = await mini.currentPage();
  d = await dataOf(page);
  check('工作台显示已暂停', d.status === 'paused', `status=${d.status}`);
  let handoffRow = null;
  for (let i = 0; i < 12 && !handoffRow; i += 1) {
    const db = dbOpen();
    handoffRow = db.prepare('SELECT id,device_id,person_key,reason,summary,status,created_at FROM handoffs WHERE id > ? ORDER BY id DESC LIMIT 1').get(maxHandoffBefore) || null;
    db.close();
    if (!handoffRow) await sleep(250);
  }
  check('handoff 记录已创建', !!(handoffRow && handoffRow.reason === 'job_takeover' && String(handoffRow.summary || '').indexOf(tId) >= 0),
    handoffRow ? `id=${handoffRow.id} reason=${handoffRow.reason} status=${handoffRow.status} summary="${handoffRow.summary}"` : '未找到 handoff 行');
  const hAfter = await companionHealth(ctx);
  const takeoverEvidence = {
    sessionId: tId,
    params: sT.params,
    before: { pageStatus: 'waiting_approval', pendingApproval: true, speaking: false },
    after: {
      apiStatus: sessT.status, pageStatus: d.status,
      pausedAfterMs: pausedAt && tapT ? pausedAt - tapT : null,
      robotSpeaking: hAfter ? !!hAfter.speaking : null,
      handoff: handoffRow || null,
    },
  };

  // 收尾：截图（pause 态），然后取消测试会话，避免审批超时遗留
  try {
    await Promise.race([
      (async () => {
        try { await mini.screenshot({ path: path.join(SHOTS, 'jobs-real-controls-takeover-paused.png') }); } catch (e) { /* ignore */ }
      })(),
      sleep(12000),
    ]);
  } catch (e) { /* ignore */ }
  let cancelStatus = '';
  try {
    const c = await api(token, 'POST', `/api/app/v1/job-sessions/${tId}/cancel`);
    cancelStatus = (c.session && c.session.status) || 'cancelled';
  } catch (e) { cancelStatus = 'cancel-error:' + e.message; }
  check('测试接管会话已取消清理', cancelStatus === 'aborted' || cancelStatus === 'cancelled', `status=${cancelStatus}`);

  const evidence = {
    at: new Date().toISOString(),
    deviceId: auth.device.id,
    userId: auth.user.id,
    modalMocked,
    emergency: emergencyEvidence,
    takeover: takeoverEvidence,
    consoleErrors,
    screenshot: path.join(SHOTS, 'jobs-real-controls-takeover-paused.png'),
    results: results.map((x) => ({ name: x.name, ok: x.ok, detail: x.detail })),
  };
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));
  try { await mini.disconnect(); } catch (e) { /* ignore */ }
  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('real controls error:', e && e.message ? e.message : e); process.exit(2); });
