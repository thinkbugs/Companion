#!/usr/bin/env node
// C6 设备运维项核查：本地拦截代理（转发/模拟真实结构）+ 开发者工具 develop；
// 不改机器人真实隐私/音量/静音/急停状态，所有控制返回均来自代理 fixture。
const fs = require('fs');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');

const REAL_BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = path.join(SHOTS, 'jobs-device-ops-evidence.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(cat, name, ok, detail, consoleErrs) {
  const errs = consoleErrs || [];
  results.push({ cat, name, ok, detail: detail || '', consoleErrors: errs });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${cat}] ${name}${detail ? '  — ' + detail : ''}${errs.length ? '  · consoleError=' + errs[0] : ''}`);
}
function dbOpen() { return new DatabaseSync(path.join(ROOT, '..', 'wukong-console', 'data', 'console.db')); }
async function dataOf(page) {
  if (!page) return {};
  return (typeof page.data === 'function' ? await page.data() : page.data) || {};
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

// ---------------- 代理 fixture ----------------
let devState = { online: true, companionOnline: true, battery: 62, charging: true, voicePaused: false, privacy: false, lastSeenAt: Date.now() - 5000 };
let failStatus = false;
let cameraFail = false;
let privacyFail = false;
let volumeFail = false;
let stopFail = false;
let stopAllFail = false;
let commandsLog = [];
let appCommandsLog = [];
let remoteStopCalls = 0;
let jpegBytes = null;
try { jpegBytes = fs.readFileSync(path.join(SHOTS, 'jobs-report-fixture-frame.jpg')); } catch (e) { jpegBytes = null; }

function deviceFixtures() {
  return [{
    id: 1, name: '云班长01', sn: 'EAA008DEMO0001', firmware: '0.9.143',
    online: devState.online, battery: devState.battery, charging: devState.charging, relation: 'owner',
  }];
}
const server = http.createServer((req, res) => {
  const rawChunks = [];
  req.on('data', (c) => rawChunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(rawChunks).toString('utf8');
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;
    const method = req.method || 'GET';
    const sendJson = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch (e) { body = {}; }

    if (p === '/api/app/v1/devices' && method === 'GET') { sendJson(200, { ok: true, devices: deviceFixtures() }); return; }
    if (p === '/openapi/v1/devices/1/status' && method === 'GET') {
      if (failStatus) { sendJson(502, { ok: false, error: '设备状态不可用（模拟 502）' }); return; }
      const snap = Object.assign({ id: 1, sn: 'EAA008DEMO0001', name: '云班长01', music: { playing: false, title: '' }, motionAllowed: !devState.charging, healthError: '' }, devState);
      sendJson(200, { ok: true, device: snap, health: { battery: devState.battery, charging: devState.charging, speaking: false, privacy: devState.privacy, voicePaused: devState.voicePaused, motionAllowed: !devState.charging }, status: {} });
      return;
    }
    if (p === '/openapi/v1/devices/1/music' && method === 'GET') {
      if (failStatus) { sendJson(502, { ok: false, error: '设备状态不可用（模拟 502）' }); return; }
      sendJson(200, { ok: true, music: { playing: false, title: '' } });
      return;
    }
    if (p === '/api/app/v1/devices/1/remote/status' && method === 'GET') {
      if (failStatus) { sendJson(502, { ok: false, error: '设备状态不可用（模拟 502）' }); return; }
      sendJson(200, { ok: true, online: devState.online, battery: devState.battery, charging: devState.charging });
      return;
    }
    if (p === '/api/app/v1/devices/1/vision/snapshot' && method === 'GET') {
      if (cameraFail) { sendJson(503, { ok: false, error: '摄像头暂未出帧，请确认未被占用或遮挡' }); return; }
      if (devState.privacy) { sendJson(403, { ok: false, code: 'privacy_mode', error: '隐私模式已开启，禁止取帧' }); return; }
      if (!jpegBytes) { sendJson(502, { ok: false, error: 'fixture image missing' }); return; }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': jpegBytes.length, 'Cache-Control': 'no-store' });
      res.end(jpegBytes);
      return;
    }
    if (p === '/openapi/v1/devices/1/command' && method === 'POST') {
      commandsLog.push({ type: body.type || '', body, ts: Date.now() });
      if (body.type === 'privacy') {
        if (privacyFail) { sendJson(403, { ok: false, code: 'forbidden', error: '当前关系无权修改隐私模式' }); return; }
        devState.privacy = !!body.on;
        sendJson(200, { ok: true, type: 'privacy', result: { ok: true, privacy: devState.privacy } });
        return;
      }
      if (body.type === 'stop') {
        const parts = stopAllFail
          ? [{ part: 'stop', ok: true }, { part: 'motion', ok: false, error: '动作停止失败（模拟）' }, { part: 'music', ok: true }]
          : [{ part: 'stop', ok: true }, { part: 'motion', ok: true }, { part: 'music', ok: true }];
        sendJson(200, { ok: true, type: 'stop', result: parts });
        return;
      }
      sendJson(200, { ok: true, type: body.type || '', result: { ok: true } });
      return;
    }
    if (p === '/api/app/v1/devices/1/command' && method === 'POST') {
      appCommandsLog.push(body);
      if (body.type === 'volume' && volumeFail) { sendJson(502, { ok: false, error: '音量设置失败（设备忙碌）' }); return; }
      sendJson(200, { ok: true, type: body.type || '' });
      return;
    }
    if (p === '/api/app/v1/devices/1/remote/stop' && method === 'POST') {
      remoteStopCalls += 1;
      if (stopFail) { sendJson(502, { ok: false, error: '停止失败（模拟 502）' }); return; }
      sendJson(200, { ok: true });
      return;
    }
    sendJson(404, { ok: false, error: 'proxy fixture: not found ' + method + ' ' + p });
  });
});

async function authSetup() {
  const login = await fetch(REAL_BASE + '/api/app/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid: 'miniapp_jobs_owner', nickname: '岗位联调', consent: true }),
  }).then((r) => r.json());
  const db = dbOpen();
  const dev = db.prepare('SELECT id FROM devices WHERE deleted = 0 ORDER BY id LIMIT 1').get();
  const ex = db.prepare('SELECT id FROM app_device_members WHERE user_id = ? AND device_id = ?').get(login.user.id, dev.id);
  if (!ex) db.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(login.user.id, dev.id, 'owner', null, Date.now());
  db.close();
  return { token: login.token, user: login.user, deviceId: dev.id };
}

function resetDev() {
  devState = { online: true, companionOnline: true, battery: 62, charging: true, voicePaused: false, privacy: false, lastSeenAt: Date.now() - 5000 };
  failStatus = false; cameraFail = false; privacyFail = false; volumeFail = false; stopFail = false; stopAllFail = false;
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const proxyBase = 'http://127.0.0.1:' + port;
  const auth = await authSetup();
  check('setup', '测试账号与代理', true, `user=${auth.user.id} proxyPort=${port}`);

  const mini = await automator.connect({ wsEndpoint: WS });
  const consoleErrors = [];
  mini.on('console', (m) => { if (m && m.type === 'error') consoleErrors.push(String((m.args || []).join(' ')).slice(0, 200)); });
  mini.on('exception', (m) => consoleErrors.push('EXCEPTION ' + JSON.stringify(m).slice(0, 200)));
  await mini.callWxMethod('setStorageSync', 'apiBase', proxyBase);
  await mini.callWxMethod('setStorageSync', 'appToken', auth.token);
  await mini.callWxMethod('setStorageSync', 'appUser', auth.user || null);
  await mini.callWxMethod('setStorageSync', 'deviceId', auth.deviceId);
  try { await mini.mockWxMethod('showModal', { confirm: true, cancel: false }); } catch (e) { /* ignore */ }
  const openControl = async () => {
    await mini.reLaunch('/pages/home/index'); await sleep(750);
    await mini.reLaunch('/pages/control/index'); await sleep(4500);
    const page = await mini.currentPage();
    return { page, data: await dataOf(page) };
  };
  const errsSince = (n) => consoleErrors.slice(n);
  let mark = consoleErrors.length;

  // ---------- 1) 状态 / 电量 / 充电 / 网络 / 心跳 ----------
  resetDev();
  let r = await openControl();
  check('状态/连接', '在线状态/电量/充电/网络/心跳', r.data.device && r.data.device.battery === 62 && r.data.device.charging === true && r.data.device.online === true &&
    r.data.connectionText === '在线 · 伴侣已连接' && r.data.lastSeenText === '刚刚' && r.data.voiceStateText === '正常' && r.data.motionStateText === '受限' && r.data.privacyText === '已关闭',
    `battery=${r.data.device && r.data.device.battery} charging=${r.data.device && r.data.device.charging} conn="${r.data.connectionText}" lastSeen="${r.data.lastSeenText}" voice=${r.data.voiceStateText} motion=${r.data.motionStateText} privacy=${r.data.privacyText}`, errsSince(mark)); mark = consoleErrors.length;

  // 离线状态
  Object.assign(devState, { online: false, companionOnline: false, battery: null, charging: false, lastSeenAt: Date.now() - 600000 });
  let refBtn = await r.page.$('.device-refresh');
  if (refBtn) await refBtn.tap();
  await sleep(1200);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('状态/连接', '离线状态如实展示', r.data.device && r.data.device.online === false && r.data.device.battery === null && r.data.connectionText === '离线' && /分钟前/.test(r.data.lastSeenText || ''),
    `online=${r.data.device && r.data.device.online} battery=${r.data.device && r.data.device.battery} conn="${r.data.connectionText}" lastSeen="${r.data.lastSeenText}"`, errsSince(mark)); mark = consoleErrors.length;
  resetDev();
  refBtn = await r.page.$('.device-refresh'); if (refBtn) await refBtn.tap();
  await sleep(1200);

  // 状态接口失败 + 重试
  failStatus = true;
  refBtn = await r.page.$('.device-refresh'); if (refBtn) await refBtn.tap();
  await sleep(1500);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('接口失败', '状态读取 502 错误提示', /设备状态不可用（模拟 502）/.test(r.data.deviceStatusError || ''), `deviceStatusError="${r.data.deviceStatusError}"`, errsSince(mark)); mark = consoleErrors.length;
  failStatus = false;
  const retryLink = await r.page.$('.device-error .retry-link');
  if (retryLink) await retryLink.tap();
  await sleep(1600);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('接口失败', '状态失败可重试恢复', !r.data.deviceStatusError && r.data.device && r.data.device.battery === 62,
    `deviceStatusError="${r.data.deviceStatusError}" battery=${r.data.device && r.data.device.battery}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- 2) 摄像头画面（成功/关闭/失败提示） ----------
  cameraFail = false;
  if (r.data.videoOn) {
    const closeV = await r.page.$('.video-close'); if (closeV) await closeV.tap(); await sleep(400);
  }
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('摄像头', '默认关闭不占用摄像头', r.data.videoOn === false && !r.data.framePath, `videoOn=${r.data.videoOn}`, errsSince(mark)); mark = consoleErrors.length;
  let startV = await findButton(r.page, '查看画面');
  if (startV) await startV.tap();
  await sleep(2000);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('摄像头', '开启后取帧成功', r.data.videoOn === true && !!r.data.framePath && !r.data.frameError,
    `videoOn=${r.data.videoOn} framePath=${r.data.framePath ? '有' : '无'} error="${r.data.frameError}"`, errsSince(mark)); mark = consoleErrors.length;
  let closeV = await r.page.$('.video-close');
  if (closeV) await closeV.tap();
  await sleep(400);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('摄像头', '关闭画面停止拉取', r.data.videoOn === false, `videoOn=${r.data.videoOn}`, errsSince(mark)); mark = consoleErrors.length;

  // 摄像头失败（503 遮挡/未出帧真实文案）
  cameraFail = true;
  r = await openControl();
  startV = await findButton(r.page, '查看画面');
  if (startV) await startV.tap();
  await sleep(1500);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('摄像头', '503 摄像头未出帧错误提示', r.data.videoOn === true && !r.data.framePath && r.data.frameError === '摄像头暂未出帧，请确认未被占用或遮挡',
    `frameOn=${r.data.videoOn} framePath=${!!r.data.framePath} frameError="${r.data.frameError}"`, errsSince(mark)); mark = consoleErrors.length;
  cameraFail = false;
  closeV = await r.page.$('.video-close'); if (closeV) await closeV.tap(); await sleep(300);

  // ---------- 3) 隐私模式开关 + 403 + 审计表现 ----------
  commandsLog = [];
  r = await openControl();
  let sw = await r.page.$('switch');
  if (sw) await sw.trigger('change', { value: true });
  await sleep(1300);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('隐私模式', '开启隐私成功', r.data.privacyOn === true && r.data.privacyText === '已开启' && commandsLog.some((c) => c.type === 'privacy' && c.body.on === true),
    `privacyOn=${r.data.privacyOn} privacyText=${r.data.privacyText} cmdOn=${commandsLog.some((c) => c.type === 'privacy' && c.body.on === true)}`, errsSince(mark)); mark = consoleErrors.length;
  startV = await findButton(r.page, '查看画面');
  if (startV) await startV.tap();
  await sleep(1500);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('隐私模式', '隐私开启后取帧 403 提示', r.data.frameError === '隐私模式已开启，禁止取帧' && !r.data.framePath,
    `framePath=${!!r.data.framePath} frameError="${r.data.frameError}"`, errsSince(mark)); mark = consoleErrors.length;
  closeV = await r.page.$('.video-close'); if (closeV) await closeV.tap(); await sleep(300);
  // 关闭隐私失败 403 并还原
  privacyFail = true;
  sw = await r.page.$('switch');
  if (sw) await sw.trigger('change', { value: false });
  await sleep(1300);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('隐私模式', '修改被拒 403 提示并还原开关', r.data.privacyOn === true && r.data.privacyText === '已开启' && /当前关系无权修改隐私模式/.test(r.data.controlError || ''),
    `privacyOn=${r.data.privacyOn} controlError="${r.data.controlError}"`, errsSince(mark)); mark = consoleErrors.length;
  privacyFail = false;
  sw = await r.page.$('switch');
  if (sw) await sw.trigger('change', { value: false });
  await sleep(1300);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('隐私模式', '恢复关闭隐私成功', r.data.privacyOn === false && r.data.privacyText === '已关闭' && !r.data.controlError,
    `privacyOn=${r.data.privacyOn} privacyText=${r.data.privacyText} controlError="${r.data.controlError}"`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- 4) 音量调节 ----------
  appCommandsLog = [];
  let sl = await r.page.$('slider');
  if (sl) await sl.trigger('change', { value: 45 });
  await sleep(1000);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  const volCmd = appCommandsLog.filter((c) => c.type === 'volume').slice(-1)[0];
  check('音量', '音量下发成功（0–100%，后端换算 0–1）', r.data.volume === 45 && !!volCmd && volCmd.payload && Number(volCmd.payload.value) === 45 && !r.data.controlError,
    `volume=${r.data.volume} payload=${volCmd && JSON.stringify(volCmd.payload)}`, errsSince(mark)); mark = consoleErrors.length;
  volumeFail = true;
  sl = await r.page.$('slider'); if (sl) await sl.trigger('change', { value: 60 });
  await sleep(1000);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('音量', '音量失败错误提示（可重试）', /音量设置失败（设备忙碌）/.test(r.data.controlError || '') && r.data.volume === 60,
    `controlError="${r.data.controlError}" volume=${r.data.volume}`, errsSince(mark)); mark = consoleErrors.length;
  volumeFail = false;
  sl = await r.page.$('slider'); if (sl) await sl.trigger('change', { value: 60 });
  await sleep(1000);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('音量', '音量重试成功清除错误', !r.data.controlError, `controlError="${r.data.controlError}"`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- 5) 语音状态 / 停止 / 全停 / N/A 运维项 ----------
  devState.voicePaused = true;
  refBtn = await r.page.$('.device-refresh'); if (refBtn) await refBtn.tap();
  await sleep(1300);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('语音/静音', '语音状态只读真实反映', r.data.voiceStateText === '已暂停', `voiceStateText=${r.data.voiceStateText}`, errsSince(mark)); mark = consoleErrors.length;
  devState.voicePaused = false;
  refBtn = await r.page.$('.device-refresh'); if (refBtn) await refBtn.tap(); await sleep(1100);

  remoteStopCalls = 0;
  let stopBtn = await findButton(r.page, '停止当前语音');
  if (stopBtn) await stopBtn.tap();
  await sleep(800);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('停止/急停', '停止当前语音/动作成功', remoteStopCalls === 1 && !r.data.controlError, `calls=${remoteStopCalls} controlError="${r.data.controlError}"`, errsSince(mark)); mark = consoleErrors.length;
  stopFail = true;
  stopBtn = await findButton(r.page, '停止当前语音');
  if (stopBtn) await stopBtn.tap();
  await sleep(800);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('停止/急停', '停止失败错误提示（可重试）', remoteStopCalls === 2 && /停止失败（模拟 502）/.test(r.data.controlError || ''), `controlError="${r.data.controlError}"`, errsSince(mark)); mark = consoleErrors.length;
  stopFail = false;
  stopBtn = await findButton(r.page, '停止当前语音');
  if (stopBtn) await stopBtn.tap();
  await sleep(800);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('停止/急停', '停止重试成功', remoteStopCalls === 3 && !r.data.controlError, `calls=${remoteStopCalls} controlError="${r.data.controlError}"`, errsSince(mark)); mark = consoleErrors.length;

  commandsLog = [];
  stopAllFail = true;
  let allBtn = await findButton(r.page, '一键全停');
  if (allBtn) await allBtn.tap();
  await sleep(1500);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('停止/急停', '一键全停部分失败提示', /部分停止失败/.test(r.data.controlError || '') && /动作停止失败（模拟）/.test(r.data.controlError || '') && commandsLog.some((c) => c.type === 'stop'),
    `controlError="${r.data.controlError}"`, errsSince(mark)); mark = consoleErrors.length;
  stopAllFail = false;
  allBtn = await findButton(r.page, '一键全停');
  if (allBtn) await allBtn.tap();
  await sleep(1500);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('停止/急停', '一键全停重试成功', !r.data.controlError && commandsLog.filter((c) => c.type === 'stop').length >= 2,
    `controlError="${r.data.controlError}" stopCmds=${commandsLog.filter((c) => c.type === 'stop').length}`, errsSince(mark)); mark = consoleErrors.length;

  const opsEl = await r.page.$('#device-ops');
  let opsText = '';
  try { opsText = opsEl ? await opsEl.text() : ''; } catch (e) { opsText = ''; }
  try { if (opsEl) opsText += ' ' + (await opsEl.wxml()); } catch (e) { /* ignore */ }
  const hasRestartBtn = await findButton(r.page, '重启');
  check('N/A 项', '静音/重启如实标 N/A 并给替代', /语音状态 \/ 静音（silence）/.test(opsText) && /重启设备/.test(opsText) && /N\/A/.test(opsText) && /替代/.test(opsText) && !hasRestartBtn,
    `opsText含N/A=${/N\/A/.test(opsText)} 含替代=${/替代/.test(opsText)} 重启按钮=${!!hasRestartBtn}`, errsSince(mark)); mark = consoleErrors.length;

  check('console', '全流程 console error 0', consoleErrors.length === 0, `total=${consoleErrors.length}${consoleErrors[0] ? ' first=' + consoleErrors[0] : ''}`);

  const evidence = {
    at: new Date().toISOString(),
    proxyPort: port,
    note: '所有控制/状态响应均由本地拦截代理模拟（真实字段结构），未改变机器人真实隐私/音量/静音/急停状态；重启不执行，标 N/A。',
    commands: { openapi: commandsLog, app: appCommandsLog, remoteStopCalls },
    results,
    consoleErrors,
    screenshots: [],
    cleanup: null,
  };
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  // ---------- 截图（独立连接 + 冷却） ----------
  const shots = [
    { file: 'jobs-device-status.png', setup: () => { resetDev(); }, url: '/pages/control/index', wait: 4500, sel: '', action: '' },
    { file: 'jobs-device-privacy-403.png', setup: () => { resetDev(); devState.privacy = true; }, url: '/pages/control/index', wait: 4500, sel: '#device-video', action: 'startVideo' },
    { file: 'jobs-device-ops.png', setup: () => { resetDev(); }, url: '/pages/control/index', wait: 4500, sel: '#device-ops', action: '' },
  ];
  const shotResults = [];
  let lastShot = 0;
  for (const s of shots) {
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt += 1) {
      const gap = Date.now() - lastShot;
      if (lastShot && gap < 8500) await sleep(8500 - gap);
      if (attempt) await sleep(8500);
      s.setup();
      const m2 = await automator.connect({ wsEndpoint: WS });
      try {
        await m2.callWxMethod('setStorageSync', 'apiBase', proxyBase);
        await m2.callWxMethod('setStorageSync', 'appToken', auth.token);
        await m2.callWxMethod('setStorageSync', 'appUser', auth.user || null);
        await m2.callWxMethod('setStorageSync', 'deviceId', auth.deviceId);
        await m2.reLaunch('/pages/home/index'); await sleep(900);
        await m2.reLaunch(s.url); await sleep(s.wait);
        const pg = await m2.currentPage();
        if (s.action === 'startVideo') {
          const b = await findButton(pg, '查看画面');
          if (b) await b.tap();
          await sleep(1500);
        }
        if (s.sel) { try { await m2.callWxMethod('pageScrollTo', { selector: s.sel, duration: 0 }); await sleep(500); } catch (e) { /* ignore */ } }
        await m2.screenshot({ path: path.join(SHOTS, s.file) });
        ok = true;
        lastShot = Date.now();
      } catch (e) {
        console.log('SHOT-RETRY', s.file, e && e.message);
      } finally {
        try { await m2.disconnect(); } catch (e) { /* ignore */ }
      }
    }
    shotResults.push({ file: s.file, ok });
    results.push({ cat: '截图', name: '截图 ' + s.file, ok, detail: s.file, consoleErrors: [] });
    console.log(`${ok ? 'PASS' : 'FAIL'}  截图 ${s.file}`);
  }
  evidence.screenshots = shotResults;
  evidence.results = results;
  try { server.close(); } catch (e) { /* ignore */ }
  const db = dbOpen();
  const sessionsLeft = db.prepare('SELECT COUNT(*) n FROM job_sessions WHERE app_user_id = ?').get(auth.user.id).n;
  db.close();
  evidence.cleanup = { userId: auth.user.id, realSessionsCreated: sessionsLeft };
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));
  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('device ops error:', e && e.message ? e.message : e); try { server.close(); } catch (x) { /* ignore */ } process.exit(2); });
