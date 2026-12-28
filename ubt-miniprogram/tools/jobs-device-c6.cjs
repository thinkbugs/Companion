#!/usr/bin/env node
// C6 小程序补齐验证：本地 8801 真实接口核对鉴权/不可用结构 + 临时代理按真实契约驱动设备控制页。
// 仅使用临时测试设备/用户；不触碰主设备 #1，不切换真实机器人静音/隐私；结束后精确清理。
const fs = require('fs');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');

const REAL_BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = path.join(SHOTS, 'jobs-device-c6-evidence.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const consoleErrors = [];

let tempDeviceId = 0;
let visitorToken = '';
let ownerToken = '';
let deviceSn = '';
let deviceName = '';

let voiceState = { voicePaused: false, speaking: false, muted: false, privacy: false, wake: true, realtime: false, version: '0.9.144-c6' };
let eventsFixture = [];
let overrideVoice = '';
let overrideSilence = '';
let overridePrivacy = '';
let silenceLog = [];
let voiceCalls = 0;
let privacyCalls = [];
let privacyLimits = [];

function check(name, ok, detail, errs) {
  const errList = errs || [];
  results.push({ name, ok, detail: detail || '', consoleErrors: errList });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}${errList.length ? '  · consoleError=' + errList[0] : ''}`);
}
function dbOpen() { return new DatabaseSync(path.join(ROOT, '..', 'wukong-console', 'data', 'console.db')); }
async function dataOf(page) {
  if (!page) return {};
  return (typeof page.data === 'function' ? await page.data() : page.data) || {};
}
async function realApi(token, method, p, data, contentType) {
  const headers = { 'Content-Type': contentType || 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(REAL_BASE + p, { method, headers, body: data === undefined ? undefined : (typeof data === 'string' ? data : JSON.stringify(data)) });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
async function appLogin(devOpenid, nickname) {
  const res = await fetch(REAL_BASE + '/api/app/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid, nickname, consent: true }),
  });
  const body = await res.json();
  if (!body.token || !body.user) throw new Error('dev login failed ' + res.status);
  return { token: body.token, user: body.user };
}
function baseEvents() {
  return [
    { ts: 1765800000000, type: 'privacy_denied', path: '/api/ask', sessionId: 'c6-session-1', action: 'ask', token: 'secret-token-should-not-render' },
    { ts: 1765800001000, type: 'privacy_on', path: '/api/privacy', sessionId: 'c6-session-2', source: 'local' },
    { ts: 1765800002000, type: 'privacy_off', path: '/api/privacy', sessionId: 'c6-session-3', source: 'local', secret: 'hidden-secret-value' },
  ];
}
function resetFixtures() {
  voiceState = { voicePaused: false, speaking: false, muted: false, privacy: false, wake: true, realtime: false, version: '0.9.144-c6' };
  eventsFixture = baseEvents();
  overrideVoice = '';
  overrideSilence = '';
  overridePrivacy = '';
  silenceLog = [];
  privacyCalls = [];
  privacyLimits = [];
}

async function forwardReal(req, res, raw) {
  const headers = {};
  if (req.headers.authorization) headers.Authorization = req.headers.authorization;
  if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
  if (req.headers['x-app-token']) headers['x-app-token'] = req.headers['x-app-token'];
  const fr = await fetch(REAL_BASE + req.url, {
    method: req.method, headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : raw,
  });
  const buf = Buffer.from(await fr.arrayBuffer());
  res.writeHead(fr.status, { 'Content-Type': fr.headers.get('content-type') || 'application/json' });
  res.end(buf);
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;
    const method = req.method || 'GET';
    const sendJson = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch (e) { body = {}; }
    try {
      if (!tempDeviceId || p.indexOf('/devices/' + tempDeviceId + '/') < 0) {
        await forwardReal(req, res, raw);
        return;
      }
      const idPart = String(tempDeviceId);
      // 设备状态/音乐 fixture（控制页固定轮询）
      if (p === `/openapi/v1/devices/${idPart}/status` && method === 'GET') {
        sendJson(200, {
          ok: true,
          device: {
            id: tempDeviceId, sn: deviceSn, name: deviceName, online: true,
            battery: 88, charging: false, lastSeenAt: Date.now() - 3000,
            privacy: voiceState.privacy, voicePaused: voiceState.voicePaused,
            motionAllowed: true, companionOnline: true,
            music: { playing: false, title: '' },
          },
          health: { battery: 88, charging: false, speaking: voiceState.speaking, privacy: voiceState.privacy, voicePaused: voiceState.voicePaused, motionAllowed: true },
        });
        return;
      }
      if (p === `/openapi/v1/devices/${idPart}/music` && method === 'GET') {
        sendJson(200, { ok: true, music: { playing: false, title: '' } });
        return;
      }
      if (p === `/api/app/v1/devices/${idPart}/remote/status` && method === 'GET') {
        sendJson(200, { ok: true, online: true, battery: 88, charging: false, voicePaused: voiceState.voicePaused, privacy: voiceState.privacy });
        return;
      }
      if (p === `/api/app/v1/devices/${idPart}/voice` && method === 'GET') {
        voiceCalls += 1;
        if (overrideVoice === '502') {
          sendJson(502, { ok: false, available: false, code: 'companion_unavailable', error: 'Companion 语音状态不可用（模拟 502）' });
          return;
        }
        sendJson(200, {
          ok: true, available: true, deviceId: tempDeviceId,
          voicePaused: voiceState.voicePaused, speaking: voiceState.speaking, muted: voiceState.muted,
          privacy: voiceState.privacy, wake: voiceState.wake, realtime: voiceState.realtime, version: voiceState.version,
        });
        return;
      }
      if (p === `/api/app/v1/devices/${idPart}/voice/silence` && method === 'POST') {
        const auth = String(req.headers.authorization || '');
        if (visitorToken && auth === 'Bearer ' + visitorToken) { await forwardReal(req, res, raw); return; }
        silenceLog.push({ on: body.on, raw: body });
        if (overrideSilence === '409') {
          sendJson(409, { ok: false, code: 'voice_busy', error: '语音正在播放中，稍后重试', retryable: true });
          return;
        }
        if (overrideSilence === '403') {
          sendJson(403, { ok: false, code: 'forbidden', error: '仅主人或家人可切换静音' });
          return;
        }
        if (overrideSilence === '502') {
          sendJson(502, { ok: false, code: 'companion_unavailable', error: '静音指令失败（模拟 502）', retryable: true });
          return;
        }
        const on = !!body.on;
        voiceState.muted = on;
        voiceState.voicePaused = false;
        voiceState.speaking = false;
        sendJson(200, {
          ok: true, available: true, deviceId: tempDeviceId, on,
          muted: voiceState.muted, voicePaused: voiceState.voicePaused, speaking: voiceState.speaking, privacy: voiceState.privacy,
        });
        return;
      }
      if (p === `/api/app/v1/devices/${idPart}/privacy/events` && method === 'GET') {
        const auth = String(req.headers.authorization || '');
        if (visitorToken && auth === 'Bearer ' + visitorToken) { await forwardReal(req, res, raw); return; }
        privacyCalls.push(1);
        const limit = u.searchParams.get('limit') || '';
        privacyLimits.push(limit);
        if (overridePrivacy === '502') {
          sendJson(502, { ok: false, code: 'events_unavailable', error: '隐私审计存储暂不可用（模拟 502）', retryable: true });
          return;
        }
        if (overridePrivacy === '409') {
          sendJson(409, { ok: false, code: 'privacy_busy', error: '隐私事件暂不可用（模拟 409）', retryable: true });
          return;
        }
        if (overridePrivacy === 'empty') {
          sendJson(200, { ok: true, deviceId: tempDeviceId, privacy: false, count: 0, events: [] });
          return;
        }
        sendJson(200, {
          ok: true, deviceId: tempDeviceId, privacy: voiceState.privacy,
          count: eventsFixture.length, events: eventsFixture,
        });
        return;
      }
      await forwardReal(req, res, raw);
    } catch (e) {
      sendJson(502, { ok: false, error: '代理转发失败：' + e.message });
    }
  });
});

async function waitForData(mini, predicate, timeout, label) {
  const start = Date.now();
  let last = {};
  while (Date.now() - start < timeout) {
    const page = await mini.currentPage();
    last = await dataOf(page);
    if (predicate(last)) return { page, data: last };
    await sleep(260);
  }
  return { page: await mini.currentPage(), data: last, timedOut: label || '' };
}

let cleanupContext = null;
function cleanupPrecise() {
  if (!cleanupContext || cleanupContext.done) return null;
  cleanupContext.done = true;
  const { ownerId, visitorId, outsiderId, deviceId, baselineSessions, baselineDevice1 } = cleanupContext;
  const cdb = dbOpen();
  const del = (sql, ...args) => Number(cdb.prepare(sql).run(...args).changes || 0);
  const changes = {};
  changes.auditLogs = del("DELETE FROM audit_logs WHERE app_user_id IN (?,?,?) AND action IN ('app.voice.silence','app.privacy.events.read')", ownerId, visitorId, outsiderId);
  changes.members = del('DELETE FROM app_device_members WHERE device_id = ?', deviceId);
  changes.sessions = del('DELETE FROM app_sessions WHERE user_id IN (?,?,?)', ownerId, visitorId, outsiderId);
  changes.users = del('DELETE FROM app_users WHERE id IN (?,?,?)', ownerId, visitorId, outsiderId);
  changes.device = del('DELETE FROM devices WHERE id = ?', deviceId);
  const verify = {
    deviceLeft: cdb.prepare('SELECT COUNT(*) n FROM devices WHERE id = ?').get(deviceId).n,
    usersLeft: cdb.prepare('SELECT COUNT(*) n FROM app_users WHERE id IN (?,?,?)').get(ownerId, visitorId, outsiderId).n,
    membersLeft: cdb.prepare('SELECT COUNT(*) n FROM app_device_members WHERE device_id = ?').get(deviceId).n,
    auditLeft: cdb.prepare("SELECT COUNT(*) n FROM audit_logs WHERE app_user_id IN (?,?,?) AND action IN ('app.voice.silence','app.privacy.events.read')").get(ownerId, visitorId, outsiderId).n,
    sessionsLeft: cdb.prepare('SELECT COUNT(*) n FROM app_sessions WHERE user_id IN (?,?,?)').get(ownerId, visitorId, outsiderId).n,
    baselineSessions,
    sessionsTotal: cdb.prepare('SELECT COUNT(*) n FROM app_sessions').get().n,
    device1Intact: !!cdb.prepare('SELECT id FROM devices WHERE id = 1 AND deleted = 0').get(),
    device1Name: (cdb.prepare('SELECT name FROM devices WHERE id = 1').get() || {}).name || '',
    baselineDevice1,
  };
  cdb.close();
  return { changes, verify };
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  const ts = Date.now();
  deviceSn = 'C6MINI-' + ts;
  deviceName = 'C6临时测试设备';
  const db = dbOpen();
  const baselineSessions = db.prepare('SELECT COUNT(*) n FROM app_sessions').get().n;
  const dev1 = db.prepare('SELECT name,sn FROM devices WHERE id = 1').get() || {};
  const baselineDevice1 = `${dev1.name || ''}/${dev1.sn || ''}`;
  const ins = db.prepare('INSERT INTO devices (sn,name,org_id,deleted,created_at,protocol,settings,owner_type,activation_status) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(deviceSn, deviceName, 1, 0, ts, 'mini', '{}', 'org', 'active');
  tempDeviceId = Number(ins.lastInsertRowid);
  db.close();

  const owner = await appLogin('miniapp_c6_owner_' + ts, 'C6主人');
  const visitor = await appLogin('miniapp_c6_visitor_' + ts, 'C6访客');
  const outsider = await appLogin('miniapp_c6_outsider_' + ts, 'C6非成员');
  ownerToken = owner.token;
  visitorToken = visitor.token;
  cleanupContext = { ownerId: owner.user.id, visitorId: visitor.user.id, outsiderId: outsider.user.id, deviceId: tempDeviceId, baselineSessions, baselineDevice1, done: false };

  const db2 = dbOpen();
  db2.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(owner.user.id, tempDeviceId, 'owner', null, ts);
  db2.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(visitor.user.id, tempDeviceId, 'visitor', null, ts);
  db2.close();
  check('setup 临时设备/用户', true, `device=${tempDeviceId}(${deviceName}) owner=${owner.user.id} visitor=${visitor.user.id} outsider=${outsider.user.id}`);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const proxyBase = 'http://127.0.0.1:' + port;

  // ---------- A) 本地 8801 真实 API：鉴权/参数/Companion 不可用 ----------
  const unauth = await realApi('', 'GET', `/api/app/v1/devices/${tempDeviceId}/voice`);
  check('真实 API GET voice 未登录 401', unauth.status === 401, `status=${unauth.status}`);
  const outsiderVoice = await realApi(outsider.token, 'GET', `/api/app/v1/devices/${tempDeviceId}/voice`);
  check('真实 API GET voice 非成员 403', outsiderVoice.status === 403, `status=${outsiderVoice.status} code=${outsiderVoice.body.code || ''}`);
  const missingVoice = await realApi(owner.token, 'GET', '/api/app/v1/devices/99999999/voice');
  check('真实 API GET voice 设备不存在 404', missingVoice.status === 404, `status=${missingVoice.status}`);
  const ownerVoice = await realApi(owner.token, 'GET', `/api/app/v1/devices/${tempDeviceId}/voice`);
  const vb = ownerVoice.body || {};
  const voiceFieldTypesOk = ['voicePaused', 'speaking', 'muted', 'privacy', 'wake', 'realtime']
    .every((k) => vb[k] === null || typeof vb[k] === 'boolean');
  const ownerVoiceContractOk = ownerVoice.status === 200
    ? (vb.ok === true && vb.available === true && vb.deviceId === tempDeviceId && voiceFieldTypesOk && (vb.version === null || typeof vb.version === 'string'))
    : (ownerVoice.status === 502 && vb.ok === false && vb.available === false && !!vb.code && !!vb.error);
  check('真实 API GET voice 契约结构（只读真实 Companion）或诚实 502', ownerVoiceContractOk,
    `status=${ownerVoice.status} available=${vb.available} paused=${vb.voicePaused} speaking=${vb.speaking} muted=${vb.muted} privacy=${vb.privacy} version=${vb.version || ''} code=${vb.code || ''} error=${vb.error || ''}`);
  const visitorSilence = await realApi(visitor.token, 'POST', `/api/app/v1/devices/${tempDeviceId}/voice/silence`, { on: true });
  check('真实 API POST silence 访客 403 forbidden', visitorSilence.status === 403 && visitorSilence.body.code === 'forbidden',
    `status=${visitorSilence.status} code=${visitorSilence.body.code || ''} error=${visitorSilence.body.error || ''}`);
  const badSilence = await realApi(owner.token, 'POST', `/api/app/v1/devices/${tempDeviceId}/voice/silence`, { on: 'yes' });
  check('真实 API POST silence 非布尔 400 invalid_on', badSilence.status === 400 && badSilence.body.code === 'invalid_on',
    `status=${badSilence.status} code=${badSilence.body.code || ''}`);
  const visitorEvents = await realApi(visitor.token, 'GET', `/api/app/v1/devices/${tempDeviceId}/privacy/events?limit=50`);
  check('真实 API GET privacy/events 访客 403 forbidden', visitorEvents.status === 403 && visitorEvents.body.code === 'forbidden',
    `status=${visitorEvents.status} code=${visitorEvents.body.code || ''} error=${visitorEvents.body.error || ''}`);

  // ---------- B) 开发者工具 UI（临时代理按真实契约返回） ----------
  resetFixtures();
  const mini = await automator.connect({ wsEndpoint: WS });
  mini.on('console', (m) => { if (m && m.type === 'error') consoleErrors.push(String((m.args || []).join(' ')).slice(0, 220)); });
  mini.on('exception', (m) => consoleErrors.push('EXCEPTION ' + JSON.stringify(m).slice(0, 220)));
  try { await mini.mockWxMethod('showModal', { confirm: true, cancel: false }); } catch (e) { /* ignore */ }
  const inject = async (token, user) => {
    await mini.callWxMethod('setStorageSync', 'apiBase', proxyBase);
    await mini.callWxMethod('setStorageSync', 'appToken', token);
    await mini.callWxMethod('setStorageSync', 'appUser', user || null);
    await mini.callWxMethod('setStorageSync', 'deviceId', tempDeviceId);
  };
  await inject(owner.token, owner.user);
  const openControl = async () => {
    await mini.reLaunch('/pages/home/index'); await sleep(800);
    await mini.reLaunch('/pages/control/index'); await sleep(1200);
    return waitForData(mini, (d) => d.loading === false && !!d.device && d.voiceLoading === false && d.privacyLoading === false, 15000, 'control-load');
  };
  const refreshUi = async (fn, predicate, timeout) => {
    if (fn) await fn();
    const r = await waitForData(mini, predicate || ((d) => d.voiceLoading === false && d.privacyLoading === false), timeout || 9000, 'refresh');
    return r;
  };
  const propBool = async (el, name) => {
    if (!el) return null;
    try {
      const v = await el.property(name);
      if (v === true || v === 'true' || v === 1 || v === '1') return true;
      if (v === false || v === 'false' || v === 0 || v === '0' || v === undefined || v === null) return false;
      return v;
    } catch (e) { return null; }
  };
  const sectionText = async (page, sel) => {
    const el = await page.$(sel);
    if (!el) return '';
    try { return await el.text(); } catch (e) { return ''; }
  };
  let mark = consoleErrors.length;
  let errsSince = (n) => consoleErrors.slice(n);

  // 1) 初始加载：owner，正常状态 + 隐私事件列表
  let r = await openControl();
  let d = r.data;
  let page = r.page;
  let sw = await page.$('#voice-silence-switch');
  let swDisabled = await propBool(sw, 'disabled');
  let swChecked = await propBool(sw, 'checked');
  let voiceSectionText = await sectionText(page, '#device-voice');
  let auditSectionText = await sectionText(page, '#device-privacy-audit');
  let opsText = await sectionText(page, '#device-ops');
  check('UI 语音状态加载（owner/正常/真实字段）',
    d.device && d.relation === 'owner' && d.canOperateVoice === true && d.voiceStatusText === '正常' && d.voiceAvailable === true &&
    d.voicePaused === false && d.speaking === false && d.voiceMuted === false && d.silenceOn === false &&
    d.voiceWake === true && d.voiceRealtime === false && d.voiceVersion === '0.9.144-c6' && !d.voiceError,
    `relation=${d.relation} canOperate=${d.canOperateVoice} voice="${d.voiceStatusText}" paused=${d.voicePaused} speaking=${d.speaking} muted=${d.voiceMuted} wake=${d.voiceWake} realtime=${d.voiceRealtime} version=${d.voiceVersion} err="${d.voiceError}"`, errsSince(mark)); mark = consoleErrors.length;
  check('UI 静音开关存在且 owner 可用', !!sw && swDisabled === false && swChecked === false && voiceSectionText.indexOf('静音开关') >= 0,
    `switch=${!!sw} disabled=${swDisabled} checked=${swChecked}`, errsSince(mark)); mark = consoleErrors.length;
  check('UI 运维核查不再把静音标 N/A',
    /语音状态 \/ 静音（silence）/.test(opsText) && /GET voice/.test(opsText) && /POST voice\/silence/.test(opsText) && !/小程序无 silence/.test(opsText) && !/静音（silence）[\s\S]{0,120}N\/A/.test(opsText),
    `opsHasVoice=${/语音状态 \/ 静音（silence）/.test(opsText)} hasPost=${/POST voice\/silence/.test(opsText)}`, errsSince(mark)); mark = consoleErrors.length;
  check('UI 隐私审计列表加载（字段/顺序/条数）',
    d.privacyLoading === false && !d.privacyError && d.privacyForbidden === false && d.privacyEvents.length === 3 && d.privacyEventCount === 3 &&
    d.privacyEvents[0].typeText === 'privacy_off' && d.privacyEvents[1].typeText === 'privacy_on' && d.privacyEvents[2].typeText === 'privacy_denied' &&
    d.privacyEvents[2].actionText === 'ask' && d.privacyEvents[2].pathText === '/api/ask' && d.privacyEvents[2].sessionText === 'c6-session-1' &&
    /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(d.privacyEvents[0].tsText) && privacyLimits[privacyLimits.length - 1] === '50',
    `events=${d.privacyEvents.length} order=${(d.privacyEvents || []).map((e) => e.typeText).join(',')} firstTs="${d.privacyEvents[0] && d.privacyEvents[0].tsText}" limit=${privacyLimits[privacyLimits.length - 1]}`, errsSince(mark)); mark = consoleErrors.length;
  const leakedInData = /secret-token|hidden-secret/.test(JSON.stringify(d.privacyEvents || []));
  check('UI 隐私事件不渲染敏感字段', !leakedInData && auditSectionText.indexOf('secret-token') < 0 && auditSectionText.indexOf('hidden-secret') < 0 &&
    auditSectionText.indexOf('/api/ask') >= 0 && auditSectionText.indexOf('c6-session-1') >= 0,
    `leakedInData=${leakedInData} hasPath=${auditSectionText.indexOf('/api/ask') >= 0} hasSession=${auditSectionText.indexOf('c6-session-1') >= 0}`, errsSince(mark)); mark = consoleErrors.length;

  // 2) 语音状态刷新：播报中 / 已暂停
  voiceState.speaking = true;
  let refreshEl = await page.$('#voice-refresh');
  r = await refreshUi(async () => { if (refreshEl) await refreshEl.tap(); }, (x) => x.voiceLoading === false && x.voiceStatusText === '播报中');
  d = r.data; page = r.page;
  check('UI 语音状态：播报中', d.voiceStatusText === '播报中' && d.speaking === true && d.voicePaused === false && d.voiceStateText === '播报中' && !d.voiceError,
    `voice="${d.voiceStatusText}" speaking=${d.speaking} paused=${d.voicePaused}`, errsSince(mark)); mark = consoleErrors.length;
  voiceState.speaking = false; voiceState.voicePaused = true;
  refreshEl = await page.$('#voice-refresh'); if (refreshEl) await refreshEl.tap();
  r = await refreshUi(null, (x) => x.voiceLoading === false && x.voiceStatusText === '已暂停');
  d = r.data; page = r.page;
  check('UI 语音状态：已暂停', d.voiceStatusText === '已暂停' && d.voicePaused === true && d.speaking === false,
    `voice="${d.voiceStatusText}" paused=${d.voicePaused}`, errsSince(mark)); mark = consoleErrors.length;
  voiceState.voicePaused = false; voiceState.speaking = true;
  refreshEl = await page.$('#voice-refresh'); if (refreshEl) await refreshEl.tap();
  r = await refreshUi(null, (x) => x.voiceLoading === false && x.voiceStatusText === '播报中');
  d = r.data; page = r.page;

  // 3) 静音开关真实链路（代理按契约记账）：开
  silenceLog = [];
  sw = await page.$('#voice-silence-switch');
  if (sw) await sw.trigger('change', { value: true });
  r = await refreshUi(null, (x) => x.voiceBusy === false && x.silenceOn === true && !x.voiceLoading);
  d = r.data; page = r.page;
  voiceSectionText = await sectionText(page, '#device-voice');
  let lastSilence = silenceLog[silenceLog.length - 1] || {};
  check('UI 静音开启（POST silence {on:true} + 按返回刷新）',
    lastSilence.on === true && d.silenceOn === true && d.voiceMuted === true && d.voiceStatusText === '已静音' && d.voicePaused === false && d.speaking === false &&
    !d.silenceError && /已静音/.test(d.silenceNotice || '') && /已静音/.test(voiceSectionText),
    `sentOn=${lastSilence.on} silenceOn=${d.silenceOn} status="${d.voiceStatusText}" notice="${d.silenceNotice}"`, errsSince(mark)); mark = consoleErrors.length;

  // 4) 409 voice_busy 持久错误 + 重试成功（关闭）
  overrideSilence = '409';
  sw = await page.$('#voice-silence-switch');
  if (sw) await sw.trigger('change', { value: false });
  r = await waitForData(mini, (x) => x.voiceBusy === false && /voice_busy/.test(x.silenceError || ''), 9000, '409');
  d = r.data; page = r.page;
  voiceSectionText = await sectionText(page, '#device-voice');
  const swAfter409 = await propBool(await page.$('#voice-silence-switch'), 'checked');
  check('UI 409 voice_busy 持久错误且开关还原',
    /语音正在播放中，稍后重试/.test(d.silenceError || '') && /\[voice_busy\]/.test(d.silenceError || '') && d.silenceOn === true && d.voiceMuted === true &&
    swAfter409 !== false && voiceSectionText.indexOf('语音正在播放中，稍后重试') >= 0,
    `silenceError="${d.silenceError}" silenceOn=${d.silenceOn} checked=${swAfter409}`, errsSince(mark)); mark = consoleErrors.length;
  overrideSilence = '';
  const retry409 = await page.$('#silence-retry');
  if (retry409) await retry409.tap();
  r = await refreshUi(null, (x) => x.voiceBusy === false && x.silenceOn === false && !x.silenceError);
  d = r.data; page = r.page;
  lastSilence = silenceLog[silenceLog.length - 1] || {};
  check('UI 409 后重试静音关闭成功', lastSilence.on === false && d.silenceOn === false && d.voiceMuted === false && d.voiceStatusText === '正常' &&
    !d.silenceError && /已取消静音/.test(d.silenceNotice || ''),
    `sentOn=${lastSilence.on} silenceOn=${d.silenceOn} status="${d.voiceStatusText}" notice="${d.silenceNotice}"`, errsSince(mark)); mark = consoleErrors.length;

  // 5) 403 forbidden 持久错误 + 重试成功（开启）
  overrideSilence = '403';
  sw = await page.$('#voice-silence-switch');
  if (sw) await sw.trigger('change', { value: true });
  r = await waitForData(mini, (x) => x.voiceBusy === false && /forbidden/.test(x.silenceError || ''), 9000, '403');
  d = r.data; page = r.page;
  check('UI 403 静音权限持久错误且开关还原',
    /仅主人或家人可切换静音/.test(d.silenceError || '') && /\[forbidden\]/.test(d.silenceError || '') && d.silenceOn === false && d.voiceMuted === false,
    `silenceError="${d.silenceError}" silenceOn=${d.silenceOn}`, errsSince(mark)); mark = consoleErrors.length;
  overrideSilence = '';
  const retry403 = await page.$('#silence-retry');
  if (retry403) await retry403.tap();
  r = await refreshUi(null, (x) => x.voiceBusy === false && x.silenceOn === true && !x.silenceError);
  d = r.data; page = r.page;
  lastSilence = silenceLog[silenceLog.length - 1] || {};
  check('UI 403 后重试静音开启成功', lastSilence.on === true && d.silenceOn === true && d.voiceMuted === true && d.voiceStatusText === '已静音' && !d.silenceError,
    `sentOn=${lastSilence.on} silenceOn=${d.silenceOn} status="${d.voiceStatusText}"`, errsSince(mark)); mark = consoleErrors.length;

  // 6) 502 persistent error + retry（关闭），随后再正常关闭
  overrideSilence = '502';
  sw = await page.$('#voice-silence-switch');
  if (sw) await sw.trigger('change', { value: false });
  r = await waitForData(mini, (x) => x.voiceBusy === false && /模拟 502/.test(x.silenceError || ''), 9000, 'silence502');
  d = r.data; page = r.page;
  check('UI 502 静音失败持久错误且开关还原',
    /静音指令失败（模拟 502）/.test(d.silenceError || '') && /\[companion_unavailable\]/.test(d.silenceError || '') && d.silenceOn === true && d.voiceMuted === true,
    `silenceError="${d.silenceError}" silenceOn=${d.silenceOn}`, errsSince(mark)); mark = consoleErrors.length;
  overrideSilence = '';
  const retry502 = await page.$('#silence-retry');
  if (retry502) await retry502.tap();
  r = await refreshUi(null, (x) => x.voiceBusy === false && x.silenceOn === false && !x.silenceError);
  d = r.data; page = r.page;
  lastSilence = silenceLog[silenceLog.length - 1] || {};
  check('UI 502 后重试静音关闭成功', lastSilence.on === false && d.silenceOn === false && d.voiceStatusText === '正常' && !d.silenceError,
    `sentOn=${lastSilence.on} silenceOn=${d.silenceOn} status="${d.voiceStatusText}"`, errsSince(mark)); mark = consoleErrors.length;

  // 7) 语音 GET 502 持久错误 + 重试；以及首载不可用态
  overrideVoice = '502';
  refreshEl = await page.$('#voice-refresh'); if (refreshEl) await refreshEl.tap();
  r = await refreshUi(null, (x) => x.voiceLoading === false && /模拟 502/.test(x.voiceError || ''));
  d = r.data; page = r.page;
  voiceSectionText = await sectionText(page, '#device-voice');
  const swErrDisabled = await propBool(await page.$('#voice-silence-switch'), 'disabled');
  check('UI GET voice 502 持久错误 + 开关禁用 + 重试入口',
    /Companion 语音状态不可用（模拟 502）/.test(d.voiceError || '') && /\[companion_unavailable\]/.test(d.voiceError || '') &&
    d.voiceAvailable === false && swErrDisabled === true && /#?重试/.test(voiceSectionText) && voiceSectionText.indexOf('Companion 语音状态不可用') >= 0,
    `voiceError="${d.voiceError}" available=${d.voiceAvailable} switchDisabled=${swErrDisabled}`, errsSince(mark)); mark = consoleErrors.length;
  overrideVoice = '';
  const voiceRetry = await page.$('#voice-retry'); if (voiceRetry) await voiceRetry.tap();
  r = await refreshUi(null, (x) => x.voiceLoading === false && !x.voiceError && x.voiceAvailable === true);
  d = r.data; page = r.page;
  const swRecoveredDisabled = await propBool(await page.$('#voice-silence-switch'), 'disabled');
  check('UI GET voice 502 重试恢复', !d.voiceError && d.voiceAvailable === true && d.voiceStatusText === '正常' && swRecoveredDisabled === false,
    `voiceError="${d.voiceError}" status="${d.voiceStatusText}" switchDisabled=${swRecoveredDisabled}`, errsSince(mark)); mark = consoleErrors.length;

  // 首载 voice 502：状态不可用、无伪造
  overrideVoice = '502';
  r = await openControl();
  d = r.data; page = r.page;
  const swFirstDisabled = await propBool(await page.$('#voice-silence-switch'), 'disabled');
  check('UI GET voice 首载 502：显示不可用且开关禁用', d.voiceStatusText === '不可用' && d.voiceAvailable === false &&
    /Companion 语音状态不可用（模拟 502）/.test(d.voiceError || '') && swFirstDisabled === true,
    `status="${d.voiceStatusText}" error="${d.voiceError}" switchDisabled=${swFirstDisabled}`, errsSince(mark)); mark = consoleErrors.length;
  overrideVoice = '';
  const voiceRetry2 = await page.$('#voice-retry'); if (voiceRetry2) await voiceRetry2.tap();
  r = await refreshUi(null, (x) => x.voiceLoading === false && !x.voiceError && x.voiceStatusText === '正常');
  d = r.data; page = r.page;
  check('UI GET voice 首载 502 重试恢复', d.voiceStatusText === '正常' && d.voiceAvailable === true && !d.voiceError,
    `status="${d.voiceStatusText}" error="${d.voiceError}"`, errsSince(mark)); mark = consoleErrors.length;

  // 8) 隐私审计刷新 / 空态 / 409 / 502 重试 / privacy 字段映射
  voiceState.privacy = true;
  eventsFixture.push({ ts: Date.now(), type: 'privacy_denied', path: '/api/vision/snapshot', sessionId: 'c6-session-4', action: 'snapshot', note: 'ignored' });
  let privacyRefreshEl = await page.$('#privacy-refresh');
  if (privacyRefreshEl) await privacyRefreshEl.tap();
  r = await refreshUi(null, (x) => x.privacyLoading === false && x.privacyEvents.length === 4);
  d = r.data; page = r.page;
  check('UI 隐私审计刷新（新事件在前 + privacy 字段同步）',
    !d.privacyError && d.privacyEvents.length === 4 && d.privacyEventCount === 4 && d.privacyEvents[0].typeText === 'privacy_denied' &&
    d.privacyEvents[0].pathText === '/api/vision/snapshot' && d.privacyEvents[0].sessionText === 'c6-session-4' &&
    d.privacyOn === true && d.privacyText === '已开启',
    `count=${d.privacyEvents.length} first=${d.privacyEvents[0] && d.privacyEvents[0].typeText} path=${d.privacyEvents[0] && d.privacyEvents[0].pathText} privacy=${d.privacyText}`, errsSince(mark)); mark = consoleErrors.length;
  voiceState.privacy = false;

  // 空态
  overridePrivacy = 'empty';
  privacyRefreshEl = await page.$('#privacy-refresh');
  if (privacyRefreshEl) await privacyRefreshEl.tap();
  r = await refreshUi(null, (x) => x.privacyLoading === false && x.privacyEvents.length === 0 && !x.privacyError);
  d = r.data; page = r.page;
  auditSectionText = await sectionText(page, '#device-privacy-audit');
  check('UI 隐私审计空态', d.privacyEvents.length === 0 && d.privacyEventCount === 0 && !d.privacyError && !d.privacyForbidden && /暂无隐私审计事件/.test(auditSectionText),
    `count=${d.privacyEvents.length} emptyText=${/暂无隐私审计事件/.test(auditSectionText)}`, errsSince(mark)); mark = consoleErrors.length;
  overridePrivacy = '';
  const emptyRefreshBtn = await page.$('#device-privacy-audit button');
  if (emptyRefreshBtn) await emptyRefreshBtn.tap();
  r = await refreshUi(null, (x) => x.privacyLoading === false && x.privacyEvents.length === 4);
  d = r.data; page = r.page;
  check('UI 空态刷新恢复列表', d.privacyEvents.length === 4 && d.privacyEventCount === 4 && !d.privacyError,
    `count=${d.privacyEvents.length} error="${d.privacyError}"`, errsSince(mark)); mark = consoleErrors.length;

  // 409 + 502 持久错误与重试
  overridePrivacy = '409';
  privacyRefreshEl = await page.$('#privacy-refresh');
  if (privacyRefreshEl) await privacyRefreshEl.tap();
  r = await waitForData(mini, (x) => x.privacyLoading === false && /privacy_busy/.test(x.privacyError || ''), 9000, 'privacy409');
  d = r.data; page = r.page;
  auditSectionText = await sectionText(page, '#device-privacy-audit');
  check('UI 隐私审计 409 持久错误且不伪造列表',
    /隐私事件暂不可用（模拟 409）/.test(d.privacyError || '') && /\[privacy_busy\]/.test(d.privacyError || '') && d.privacyEvents.length === 0 &&
    d.privacyEventCount === 0 && auditSectionText.indexOf('隐私事件暂不可用（模拟 409）') >= 0,
    `privacyError="${d.privacyError}" events=${d.privacyEvents.length}`, errsSince(mark)); mark = consoleErrors.length;
  overridePrivacy = '';
  let privacyRetry = await page.$('#privacy-retry'); if (privacyRetry) await privacyRetry.tap();
  r = await refreshUi(null, (x) => x.privacyLoading === false && x.privacyEvents.length === 4 && !x.privacyError);
  d = r.data; page = r.page;
  check('UI 隐私审计 409 后重试恢复', d.privacyEvents.length === 4 && !d.privacyError, `count=${d.privacyEvents.length} error="${d.privacyError}"`, errsSince(mark)); mark = consoleErrors.length;

  overridePrivacy = '502';
  privacyRefreshEl = await page.$('#privacy-refresh');
  if (privacyRefreshEl) await privacyRefreshEl.tap();
  r = await waitForData(mini, (x) => x.privacyLoading === false && /events_unavailable/.test(x.privacyError || ''), 9000, 'privacy502');
  d = r.data; page = r.page;
  auditSectionText = await sectionText(page, '#device-privacy-audit');
  check('UI 隐私审计 502 持久错误 + 重试入口',
    /隐私审计存储暂不可用（模拟 502）/.test(d.privacyError || '') && /\[events_unavailable\]/.test(d.privacyError || '') &&
    d.privacyEvents.length === 0 && d.privacyEventCount === 0 && auditSectionText.indexOf('重试') >= 0,
    `privacyError="${d.privacyError}" events=${d.privacyEvents.length}`, errsSince(mark)); mark = consoleErrors.length;
  overridePrivacy = '';
  privacyRetry = await page.$('#privacy-retry'); if (privacyRetry) await privacyRetry.tap();
  r = await refreshUi(null, (x) => x.privacyLoading === false && x.privacyEvents.length === 4 && !x.privacyError);
  d = r.data; page = r.page;
  check('UI 隐私审计 502 重试恢复', d.privacyEvents.length === 4 && !d.privacyError && d.privacyEventCount === 4,
    `count=${d.privacyEvents.length} error="${d.privacyError}"`, errsSince(mark)); mark = consoleErrors.length;

  // 9) 访客只读：voice 可读、静音开关禁用、隐私审计 403 提示
  await inject(visitor.token, visitor.user);
  r = await openControl();
  d = r.data; page = r.page;
  sw = await page.$('#voice-silence-switch');
  const swVisitorDisabled = await propBool(sw, 'disabled');
  voiceSectionText = await sectionText(page, '#device-voice');
  auditSectionText = await sectionText(page, '#device-privacy-audit');
  const privacyRefreshExists = await page.$('#privacy-refresh');
  check('UI 访客只读：voice 可读 + 静音开关禁用 + 说明',
    d.relation === 'visitor' && d.canOperateVoice === false && /只读/.test(d.voiceReadOnlyText || '') && /访客/.test(d.voiceReadOnlyText || '') &&
    d.voiceStatusText === '正常' && !d.voiceError && swVisitorDisabled === true && /只读/.test(voiceSectionText) && voiceSectionText.indexOf('访客') >= 0,
    `relation=${d.relation} canOperate=${d.canOperateVoice} status="${d.voiceStatusText}" switchDisabled=${swVisitorDisabled} readonly="${d.voiceReadOnlyText}"`, errsSince(mark)); mark = consoleErrors.length;
  check('UI 访客隐私审计 403 只读/无权限提示且不伪造事件',
    d.privacyForbidden === true && /仅主人或家人可查看隐私审计事件/.test(d.privacyError || '') && /\[forbidden\]/.test(d.privacyError || '') &&
    /只读/.test(d.privacyError || '') && d.privacyEvents.length === 0 && d.privacyEventCount === 0 &&
    /只读 \/ 无权限/.test(auditSectionText) && /只读/.test(auditSectionText) && !privacyRefreshExists,
    `forbidden=${d.privacyForbidden} error="${d.privacyError}" events=${d.privacyEvents.length} refreshHidden=${!privacyRefreshExists}`, errsSince(mark)); mark = consoleErrors.length;

  check('全流程 console error 0', consoleErrors.length === 0, `total=${consoleErrors.length}${consoleErrors[0] ? ' first=' + consoleErrors[0] : ''}`);

  const evidence = {
    at: new Date().toISOString(),
    tempDevice: { id: tempDeviceId, sn: deviceSn, name: deviceName },
    users: { owner: owner.user.id, visitor: visitor.user.id, outsider: outsider.user.id },
    proxyPort: port,
    note: '真实 8801 核对鉴权/参数/Companion 离线 502；UI 流程由本地代理按 C6 契约真实结构驱动，未访问/切换主设备 #1 的真实静音或隐私。',
    counts: { voiceCalls, privacyCalls: privacyCalls.length, privacyLimits, silenceCalls: silenceLog.length },
    results,
    consoleErrors,
    screenshots: [],
    cleanup: null,
  };
  try { await mini.disconnect(); } catch (e) { /* ignore */ }
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));

  // ---------- C) 截图（独立连接 + 冷却） ----------
  resetFixtures();
  const shots = [
    { file: 'jobs-device-c6-voice.png', sel: '#device-voice', setup: () => { resetFixtures(); voiceState.speaking = true; } },
    { file: 'jobs-device-c6-privacy-audit.png', sel: '#device-privacy-audit', setup: () => { resetFixtures(); } },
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
        await m2.callWxMethod('setStorageSync', 'appToken', owner.token);
        await m2.callWxMethod('setStorageSync', 'appUser', owner.user || null);
        await m2.callWxMethod('setStorageSync', 'deviceId', tempDeviceId);
        await m2.reLaunch('/pages/home/index'); await sleep(900);
        await m2.reLaunch('/pages/control/index'); await sleep(1200);
        const loaded = await waitForData(m2, (x) => x.loading === false && !!x.device && x.voiceLoading === false && x.privacyLoading === false, 15000, 'shot-load');
        if (loaded.timedOut) throw new Error('page not loaded for shot');
        try { await m2.callWxMethod('pageScrollTo', { selector: s.sel, duration: 0 }); await sleep(700); } catch (e) { /* ignore */ }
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
    results.push({ name: '截图 ' + s.file, ok, detail: s.file, consoleErrors: [] });
    console.log(`${ok ? 'PASS' : 'FAIL'}  截图 ${s.file}`);
  }
  evidence.screenshots = shotResults;
  evidence.results = results;
  try { server.close(); } catch (e) { /* ignore */ }
  evidence.cleanup = cleanupPrecise();
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));

  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  console.log('清理复核', JSON.stringify(evidence.cleanup && evidence.cleanup.verify));
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error('device c6 test error:', e && e.message ? e.message : e);
  try { server.close(); } catch (x) { /* ignore */ }
  try { cleanupPrecise(); } catch (x) { /* ignore */ }
  process.exit(2);
});
