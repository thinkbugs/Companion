#!/usr/bin/env node
// 紧急呼叫通知验证：本地 8801 真实通知接口 + 临时 owner/staff/outsider + 精确插入通知与家庭留言。
// 临时代理仅模拟空列表/502/读取失败；不触碰主设备与真实通知数据；结束后精确清理。
const fs = require('fs');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');

const REAL_BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = path.join(SHOTS, 'jobs-notifications-evidence.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const consoleErrors = [];
const notifProxyCalls = [];

let tempDeviceId = 0;
let tempDeviceName = '通知临时测试设备';
let tempDeviceSn = '';
let ownerToken = '';
let staffToken = '';
let outsiderToken = '';
let notifOverride = '';
let readOverride = '';
let readAllOverride = '';
let ids = {};

function dbOpen() { return new DatabaseSync(path.join(ROOT, '..', 'wukong-console', 'data', 'console.db')); }
function check(name, ok, detail, errs) {
  const list = errs || [];
  results.push({ name, ok, detail: detail || '', consoleErrors: list });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}${list.length ? '  · consoleError=' + list[0] : ''}`);
}
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((resolve, reject) => setTimeout(() => reject(new Error('automator-timeout:' + (label || ''))), ms)),
  ]);
}
async function dataOf(page) {
  if (!page) return {};
  return (typeof page.data === 'function' ? await page.data() : page.data) || {};
}
async function realApi(token, method, p, data) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(REAL_BASE + p, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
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
async function forwardReal(req, res, raw) {
  const headers = {};
  if (req.headers.authorization) headers.Authorization = req.headers.authorization;
  if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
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
    try {
      if (p === '/api/app/v1/notifications' && method === 'GET') {
        notifProxyCalls.push('list:' + (notifOverride || 'real') + ':' + u.search);
        if (notifOverride === 'empty') { sendJson(200, { ok: true, unreadCount: 0, notifications: [] }); return; }
        if (notifOverride === '502') { sendJson(502, { ok: false, code: 'notifications_unavailable', error: '通知服务暂不可用（模拟 502）' }); return; }
      }
      const mRead = /^\/api\/app\/v1\/notifications\/(\d+)\/read$/.exec(p);
      if (mRead && method === 'POST') {
        notifProxyCalls.push('read:' + mRead[1] + ':' + (readOverride || 'real'));
        if (readOverride === '502') { sendJson(502, { ok: false, code: 'read_failed', error: '标记已读失败（模拟 502）' }); return; }
      }
      if (p === '/api/app/v1/notifications/read-all' && method === 'POST') {
        notifProxyCalls.push('readAll:' + (readAllOverride || 'real'));
        if (readAllOverride === '502') { sendJson(502, { ok: false, code: 'read_all_failed', error: '全部已读失败（模拟 502）' }); return; }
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
  let lastPage = null;
  while (Date.now() - start < timeout) {
    try {
      const page = await withTimeout(mini.currentPage(), 2500, 'currentPage');
      const data = await withTimeout(dataOf(page), 2500, 'data');
      lastPage = page;
      last = data;
      if (predicate(data, page)) return { page, data };
    } catch (e) { /* transient */ }
    await sleep(260);
  }
  let page = lastPage;
  if (!page) { try { page = await withTimeout(mini.currentPage(), 2000, 'currentPage-end'); } catch (e) { page = null; } }
  return { page, data: last, timedOut: label || '' };
}
async function safeReLaunch(mini, url) {
  for (let i = 0; i < 2; i += 1) {
    try {
      await withTimeout(mini.reLaunch(url), 5000, 'reLaunch');
      await sleep(300);
      return true;
    } catch (e) {
      console.log('RELAUNCH-RETRY', url, e && e.message);
      await sleep(700);
    }
  }
  await sleep(500);
  return false;
}
async function hasEl(page, sel) {
  try { return !!(await withTimeout(page.$(sel), 3000, 'query')); } catch (e) { return false; }
}
async function rootText(mini) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const page = await withTimeout(mini.currentPage(), 1800, 'text-page');
      const el = await withTimeout(page.$('.page'), 1800, 'text-el');
      if (el) {
        const t = (await withTimeout(el.text(), 3000, 'text')) || '';
        if (t) return t;
      }
    } catch (e) { /* transient */ }
    await sleep(250);
  }
  return '';
}
async function findElByText(mini, sel, text) {
  try {
    const page = await mini.currentPage();
    const list = await page.$$(sel);
    for (const el of list) {
      let t = ''; try { t = await el.text(); } catch (e) { t = ''; }
      if (String(t || '').indexOf(text) >= 0) return el;
    }
  } catch (e) { /* ignore */ }
  return null;
}

let cleanupContext = null;
function cleanupPrecise() {
  if (!cleanupContext || cleanupContext.done) return null;
  cleanupContext.done = true;
  const { ownerId, staffId, outsiderId, deviceId, familyMessageId, notifIds, baselineNotifications, baselineFamilyMessages, baselineSessions, baselineJobSessions } = cleanupContext;
  const cdb = dbOpen();
  const del = (sql, ...args) => Number(cdb.prepare(sql).run(...args).changes || 0);
  const changes = {};
  changes.notifications = del(`DELETE FROM app_notifications WHERE id IN (${notifIds.map(() => '?').join(',')})`, ...notifIds);
  changes.notificationsByUsers = del('DELETE FROM app_notifications WHERE app_user_id IN (?,?,?)', ownerId, staffId, outsiderId);
  changes.familyMessages = del('DELETE FROM family_messages WHERE id = ?', familyMessageId);
  changes.auditLogs = del('DELETE FROM audit_logs WHERE app_user_id IN (?,?,?)', ownerId, staffId, outsiderId);
  changes.members = del('DELETE FROM app_device_members WHERE device_id = ?', deviceId);
  changes.sessions = del('DELETE FROM app_sessions WHERE user_id IN (?,?,?)', ownerId, staffId, outsiderId);
  changes.users = del('DELETE FROM app_users WHERE id IN (?,?,?)', ownerId, staffId, outsiderId);
  changes.device = del('DELETE FROM devices WHERE id = ?', deviceId);
  const verify = {
    notifLeft: cdb.prepare(`SELECT COUNT(*) n FROM app_notifications WHERE id IN (${notifIds.map(() => '?').join(',')})`).get(...notifIds).n,
    notifByUsersLeft: cdb.prepare('SELECT COUNT(*) n FROM app_notifications WHERE app_user_id IN (?,?,?)').get(ownerId, staffId, outsiderId).n,
    familyMessageLeft: cdb.prepare('SELECT COUNT(*) n FROM family_messages WHERE id = ?').get(familyMessageId).n,
    deviceLeft: cdb.prepare('SELECT COUNT(*) n FROM devices WHERE id = ?').get(deviceId).n,
    usersLeft: cdb.prepare('SELECT COUNT(*) n FROM app_users WHERE id IN (?,?,?)').get(ownerId, staffId, outsiderId).n,
    membersLeft: cdb.prepare('SELECT COUNT(*) n FROM app_device_members WHERE device_id = ?').get(deviceId).n,
    sessionsLeft: cdb.prepare('SELECT COUNT(*) n FROM app_sessions WHERE user_id IN (?,?,?)').get(ownerId, staffId, outsiderId).n,
    auditLeft: cdb.prepare('SELECT COUNT(*) n FROM audit_logs WHERE app_user_id IN (?,?,?)').get(ownerId, staffId, outsiderId).n,
    baselineSessions,
    sessionsTotal: cdb.prepare('SELECT COUNT(*) n FROM app_sessions').get().n,
    baselineJobSessions,
    jobSessionsTotal: cdb.prepare('SELECT COUNT(*) n FROM job_sessions').get().n,
    baselineNotifications,
    notificationsTotal: cdb.prepare('SELECT COUNT(*) n FROM app_notifications').get().n,
    baselineFamilyMessages,
    familyMessagesTotal: cdb.prepare('SELECT COUNT(*) n FROM family_messages').get().n,
    device1Intact: !!cdb.prepare('SELECT id FROM devices WHERE id = 1 AND deleted = 0').get(),
  };
  cdb.close();
  return { changes, verify };
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  const ts = Date.now();
  tempDeviceSn = 'NOTIFMINI-' + ts;
  const db = dbOpen();
  const baselineSessions = db.prepare('SELECT COUNT(*) n FROM app_sessions').get().n;
  const baselineJobSessions = db.prepare('SELECT COUNT(*) n FROM job_sessions').get().n;
  const baselineNotifications = db.prepare('SELECT COUNT(*) n FROM app_notifications').get().n;
  const baselineFamilyMessages = db.prepare('SELECT COUNT(*) n FROM family_messages').get().n;
  const ins = db.prepare('INSERT INTO devices (sn,name,org_id,deleted,created_at,protocol,settings,owner_type,activation_status) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(tempDeviceSn, tempDeviceName, 1, 0, ts, 'mini', '{}', 'org', 'active');
  tempDeviceId = Number(ins.lastInsertRowid);
  db.close();

  const owner = await appLogin('miniapp_notif_owner_' + ts, '通知主人');
  const staff = await appLogin('miniapp_notif_staff_' + ts, '通知顾问');
  const outsider = await appLogin('miniapp_notif_outsider_' + ts, '通知外部');
  ownerToken = owner.token;
  staffToken = staff.token;
  outsiderToken = outsider.token;

  const db2 = dbOpen();
  db2.prepare("UPDATE app_users SET role = 'staff', org_id = 1 WHERE id = ?").run(staff.user.id);
  db2.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(owner.user.id, tempDeviceId, 'owner', null, ts);
  const fm = db2.prepare(`INSERT INTO family_messages (device_id, org_id, from_user_id, from_name, to_name, text, audio_file, audio_format, status, parent_id, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(tempDeviceId, 1, null, '家人', '', '通知测试留言保留', '', '', 'played', null, ts);
  const familyMessageId = Number(fm.lastInsertRowid);
  const notifStmt = db2.prepare(`INSERT INTO app_notifications (app_user_id, device_id, org_id, type, title, body, payload, related_type, related_id, read_at, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  const addNotif = (userId, opts) => Number(notifStmt.run(
    userId, tempDeviceId, 1, 'emergency_call', opts.title, opts.body, JSON.stringify(opts.payload || {}),
    'emergency_call', opts.relatedId || 9001, opts.readAt || null, opts.createdAt
  ).lastInsertRowid);
  const now = Date.now();
  const baseTitle = '紧急呼叫：' + tempDeviceName;
  const ownerA = addNotif(owner.user.id, {
    title: baseTitle,
    body: '跌倒检测触发，AI 语音模式，状态：进行中，联系人：张班长',
    payload: { emergencyId: 9001, alertId: 911, trigger: 'fall', mode: 'ai', status: 'running', contactName: '张班长', contactNumber: '13800001234', attempt: 1, durationSec: 0, summary: '检测到跌倒', reason: '' },
    createdAt: now - 60000,
  });
  const ownerB = addNotif(owner.user.id, {
    title: baseTitle,
    body: '按键触发，人工模式，状态：已接通，联系人：李主任',
    payload: { emergencyId: 9001, alertId: 911, trigger: 'button', mode: 'human', status: 'connected', contactName: '李主任', contactNumber: '+86 13900005678', attempt: 2, durationSec: 12, summary: '已接通联系人', reason: '' },
    createdAt: now - 120000,
  });
  const ownerG = addNotif(owner.user.id, {
    title: baseTitle,
    body: '语音呼救触发，AI 语音模式，状态：已结束，联系人：王阿姨',
    payload: { emergencyId: 9002, alertId: 912, trigger: 'voice', mode: 'ai', status: 'ended', contactName: '王阿姨', contactNumber: '13600007777', attempt: 1, durationSec: 25, summary: '通话已结束', reason: '' },
    createdAt: now - 180000,
  });
  const ownerC = addNotif(owner.user.id, {
    title: baseTitle,
    body: '语音呼救触发，AI 语音模式，状态：已完成，联系人：赵师傅',
    payload: { emergencyId: 9003, alertId: 913, trigger: 'voice', mode: 'ai', status: 'completed', contactName: '赵师傅', contactNumber: '13700001111', attempt: 1, durationSec: 42, summary: '已完成通知', reason: '' },
    readAt: now - 200000, createdAt: now - 300000,
  });
  const staffD = addNotif(staff.user.id, {
    title: baseTitle,
    body: '跌倒检测触发，AI 语音模式，状态：呼叫失败，联系人：孙医生',
    payload: { emergencyId: 9004, alertId: 914, trigger: 'fall', mode: 'ai', status: 'failed', contactName: '孙医生', contactNumber: '13500002222', attempt: 2, durationSec: 0, summary: '', reason: '无人接听' },
    createdAt: now - 90000,
  });
  const staffE = addNotif(staff.user.id, {
    title: baseTitle,
    body: '按键触发，人工模式，状态：已取消，联系人：周护士',
    payload: { emergencyId: 9005, alertId: 915, trigger: 'button', mode: 'human', status: 'cancelled', contactName: '周护士', contactNumber: '13400003333', attempt: 1, durationSec: 0, summary: '', reason: '用户取消' },
    createdAt: now - 200000,
  });
  const outsiderF = addNotif(outsider.user.id, {
    title: '外部人员紧急通知',
    body: '此通知不应被其他用户看到',
    payload: { emergencyId: 9006, alertId: 916, trigger: 'test', mode: 'ai', status: 'running', contactName: '外部用户', contactNumber: '13300004444', attempt: 1, durationSec: 0, summary: '', reason: '' },
    createdAt: now - 50000,
  });
  db2.close();
  ids = { ownerA, ownerB, ownerG, ownerC, staffD, staffE, outsiderF, familyMessageId };
  cleanupContext = { ownerId: owner.user.id, staffId: staff.user.id, outsiderId: outsider.user.id, deviceId: tempDeviceId, familyMessageId, notifIds: [ownerA, ownerB, ownerG, ownerC, staffD, staffE, outsiderF], baselineNotifications, baselineFamilyMessages, baselineSessions, baselineJobSessions, done: false };
  check('setup 临时设备/用户/通知', true, `device=${tempDeviceId} owner=${owner.user.id} staff=${staff.user.id} outsider=${outsider.user.id} notifIds=${Object.values(ids).join(',')}`);

  // ---------- A) 真实 API 权限/隔离/未读过滤 ----------
  const unauth = await realApi('', 'GET', '/api/app/v1/notifications');
  check('真实 API 未登录 401', unauth.status === 401, `status=${unauth.status}`);
  const ownerList = await realApi(owner.token, 'GET', '/api/app/v1/notifications?limit=50');
  const ownerIds = (ownerList.body.notifications || []).map((n) => n.id);
  check('真实 API owner 仅看自己的通知（4 条，未读 3）',
    ownerList.status === 200 && ownerList.body.unreadCount === 3 && ownerIds.length === 4 &&
    [ownerA, ownerB, ownerG, ownerC].every((id) => ownerIds.indexOf(id) >= 0) &&
    [staffD, staffE, outsiderF].every((id) => ownerIds.indexOf(id) < 0),
    `status=${ownerList.status} unread=${ownerList.body.unreadCount} ids=${ownerIds.join(',')}`);
  const ownerUnread = await realApi(owner.token, 'GET', '/api/app/v1/notifications?limit=50&unread=1');
  check('真实 API unread=1 仅未读 3 条',
    ownerUnread.status === 200 && ownerUnread.body.unreadCount === 3 && (ownerUnread.body.notifications || []).length === 3 &&
    (ownerUnread.body.notifications || []).every((n) => n.read === false),
    `count=${(ownerUnread.body.notifications || []).length} unread=${ownerUnread.body.unreadCount}`);
  const staffList = await realApi(staff.token, 'GET', '/api/app/v1/notifications?limit=50');
  const staffIds = (staffList.body.notifications || []).map((n) => n.id);
  check('真实 API staff 仅看自己的 2 条通知',
    staffList.status === 200 && staffList.body.unreadCount === 2 && staffIds.length === 2 &&
    staffIds.indexOf(staffD) >= 0 && staffIds.indexOf(staffE) >= 0 &&
    staffIds.indexOf(ownerA) < 0 && staffIds.indexOf(outsiderF) < 0,
    `status=${staffList.status} unread=${staffList.body.unreadCount} ids=${staffIds.join(',')}`);
  const ownerReadOther = await realApi(owner.token, 'POST', `/api/app/v1/notifications/${outsiderF}/read`);
  const staffReadOwner = await realApi(staff.token, 'POST', `/api/app/v1/notifications/${ownerA}/read`);
  check('真实 API 不能读他人通知（404 notification_not_found）',
    ownerReadOther.status === 404 && ownerReadOther.body.code === 'notification_not_found' &&
    staffReadOwner.status === 404 && staffReadOwner.body.code === 'notification_not_found',
    `owner->outsider=${ownerReadOther.status}/${ownerReadOther.body.code || ''} staff->owner=${staffReadOwner.status}/${staffReadOwner.body.code || ''}`);
  const ownerMissing = await realApi(owner.token, 'POST', '/api/app/v1/notifications/99999999/read');
  check('真实 API 不存在通知 404', ownerMissing.status === 404 && ownerMissing.body.code === 'notification_not_found',
    `status=${ownerMissing.status} code=${ownerMissing.body.code || ''}`);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const proxyBase = 'http://127.0.0.1:' + port;

  // ---------- B) 开发者工具 UI ----------
  let mini = await automator.connect({ wsEndpoint: WS });
  const bindMini = (m) => {
    m.on('console', (x) => { if (x && x.type === 'error') consoleErrors.push(String((x.args || []).join(' ')).slice(0, 220)); });
    m.on('exception', (x) => consoleErrors.push('EXCEPTION ' + JSON.stringify(x).slice(0, 220)));
  };
  bindMini(mini);
  try { await withTimeout(mini.mockWxMethod('showModal', { confirm: true, cancel: false }), 3000, 'mock'); } catch (e) { /* ignore */ }
  const reconnectMini = async () => {
    try { await withTimeout(mini.disconnect(), 2000, 'disconnect'); } catch (e) { /* ignore */ }
    await sleep(500);
    mini = await automator.connect({ wsEndpoint: WS });
    bindMini(mini);
    try { await withTimeout(mini.mockWxMethod('showModal', { confirm: true, cancel: false }), 3000, 'mock2'); } catch (e) { /* ignore */ }
  };
  const inject = async (token, user) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await withTimeout(mini.callWxMethod('setStorageSync', 'apiBase', proxyBase), 4000, 'base');
        await withTimeout(mini.callWxMethod('setStorageSync', 'appToken', token), 4000, 'token');
        await withTimeout(mini.callWxMethod('setStorageSync', 'appUser', user || null), 4000, 'user');
        await withTimeout(mini.callWxMethod('setStorageSync', 'deviceId', tempDeviceId), 4000, 'device');
        await withTimeout(mini.evaluate(function () {
          const app = getApp();
          app.globalData.user = wx.getStorageSync('appUser') || null;
          app.globalData.deviceId = Number(wx.getStorageSync('deviceId')) || 0;
          return true;
        }), 4000, 'eval');
        return;
      } catch (e) {
        console.log('INJECT-RETRY', e && e.message);
        await reconnectMini();
      }
    }
  };
  const errsSince = (n) => consoleErrors.slice(n);
  let mark = consoleErrors.length;

  // 1) 普通用户首页未读角标
  await inject(owner.token, owner.user);
  await safeReLaunch(mini, '/pages/home/index'); await sleep(800);
  let r = await waitForData(mini, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && Number(x.unreadNotifications) === 3, 18000, 'owner-home');
  let d = r.data; let txt = await rootText(mini);
  const homeAlert = await findElByText(mini, '.notif-home-alert', '紧急呼叫通知');
  let homeAlertText = '';
  if (homeAlert) { try { homeAlertText = await homeAlert.text(); } catch (e) { homeAlertText = ''; } }
  check('普通用户首页未读通知角标（3 条）',
    r.page && r.page.path === 'pages/home/index' && Number(d.unreadNotifications) === 3 && !!homeAlert && homeAlertText.indexOf('3 条未读') >= 0,
    `unread=${d.unreadNotifications} alert="${homeAlertText}"`, errsSince(mark)); mark = consoleErrors.length;

  // 2) 普通用户消息页通知列表 + 家庭留言保留
  await safeReLaunch(mini, '/pages/messages/index'); await sleep(900);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/messages/index' && x.loading === false && x.notifLoading === false && Array.isArray(x.notifications), 18000, 'owner-messages');
  d = r.data; let page = r.page; txt = await rootText(mini);
  const notifs = d.notifications || [];
  const nA = notifs.find((n) => Number(n.id) === ownerA) || {};
  const nB = notifs.find((n) => Number(n.id) === ownerB) || {};
  const nG = notifs.find((n) => Number(n.id) === ownerG) || {};
  const nC = notifs.find((n) => Number(n.id) === ownerC) || {};
  const unreadCards = await (async () => { try { return (await page.$$('.notif-unread')).length; } catch (e) { return 0; } })();
  const rawPhones = /13800001234|13900005678|13700001111|13500002222|13400003333|13300004444/;
  check('普通用户消息页通知列表/未读高亮/状态/脱敏',
    d.isStaff === false && d.unreadCount === 3 && notifs.length === 4 &&
    notifs[0].id === ownerA && notifs[1].id === ownerB && notifs[2].id === ownerG && notifs[3].id === ownerC &&
    nA.statusText === '进行中' && nA.statusTone === 'danger' && nA.contactName === '张班长' && nA.contactNumber === '138****1234' && nA.attempt === 1 &&
    nB.statusText === '已接通' && nB.contactName === '李主任' && nB.contactNumber === '+86****5678' && nB.attempt === 2 && nB.durationText === '12 秒' &&
    nG.statusText === '已结束' && nG.contactNumber === '136****7777' && nC.statusText === '已完成' && nC.read === true && nA.read === false &&
    unreadCards === 3 && !rawPhones.test(JSON.stringify(notifs)) && !rawPhones.test(txt) &&
    txt.indexOf('紧急呼叫通知') >= 0 && txt.indexOf('张班长') >= 0 && txt.indexOf('138****1234') >= 0 && txt.indexOf('李主任') >= 0 && txt.indexOf('尝试 2 次') >= 0,
    `unread=${d.unreadCount} count=${notifs.length} first=${nA.statusText}/${nA.contactNumber} unreadCards=${unreadCards} rawLeak=${rawPhones.test(txt)}`, errsSince(mark)); mark = consoleErrors.length;
  check('普通用户消息页保留家庭留言列表/播报入口',
    txt.indexOf('通知测试留言保留') >= 0 && txt.indexOf('写一句想说的话') >= 0 && txt.indexOf('录一段声音') >= 0 && txt.indexOf('发送') >= 0 && txt.indexOf('最近留言') >= 0,
    `hasMsg=${txt.indexOf('通知测试留言保留') >= 0} hasComposer=${txt.indexOf('写一句想说的话') >= 0}`, errsSince(mark)); mark = consoleErrors.length;

  // 3) 点击打开未读通知 A -> 详情 + read 接口
  const cardA = await page.$(`#notif-${ownerA}`);
  if (cardA) { try { await cardA.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => {
    const it = (x.notifications || []).find((n) => Number(n.id) === ownerA);
    return !!it && it.read === true && it.expanded === true && x.unreadCount === 2 && x.notifBusyId === 0;
  }, 10000, 'read-A');
  d = r.data; txt = await rootText(mini);
  const aRead = (d.notifications || []).find((n) => Number(n.id) === ownerA) || {};
  check('点击未读通知：展开详情并调用 read（未读 3→2）',
    !!cardA && aRead.read === true && aRead.expanded === true && d.unreadCount === 2 &&
    txt.indexOf('触发：跌倒检测') >= 0 && txt.indexOf('模式：AI 语音') >= 0 && txt.indexOf('摘要：检测到跌倒') >= 0,
    `read=${aRead.read} expanded=${aRead.expanded} unread=${d.unreadCount} detail=${txt.indexOf('触发：跌倒检测') >= 0}`, errsSince(mark)); mark = consoleErrors.length;
  const apiAfterA = await realApi(owner.token, 'GET', '/api/app/v1/notifications?limit=50');
  check('真实 API 回读 A 已读（unreadCount=2）', apiAfterA.status === 200 && apiAfterA.body.unreadCount === 2 &&
    (apiAfterA.body.notifications || []).some((n) => n.id === ownerA && n.read === true), `unread=${apiAfterA.body.unreadCount}`, []);
  await mini.disconnect();
  await reconnectMini();
  await inject(owner.token, owner.user);
  await safeReLaunch(mini, '/pages/messages/index'); await sleep(900);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/messages/index' && x.loading === false && x.notifLoading === false && (x.notifications || []).length === 4 && x.unreadCount === 2, 18000, 'owner-messages-2');
  page = r.page; d = r.data;

  // 4) 读取失败 502 -> 持久错误+重试（B 仍保持未读）
  readOverride = '502';
  const cardB = await page.$(`#notif-${ownerB}`);
  if (cardB) { try { await cardB.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => {
    const it = (x.notifications || []).find((n) => Number(n.id) === ownerB);
    return !!it && !it.read && it.expanded === true && x.notifBusyId === 0 && /标记已读失败/.test(x.notifActionError || '');
  }, 10000, 'read-502');
  d = r.data; txt = await rootText(mini);
  const bErr = (d.notifications || []).find((n) => Number(n.id) === ownerB) || {};
  check('读取 502 持久错误 + 重试入口（保持未读）',
    /标记已读失败（模拟 502）/.test(d.notifActionError || '') && /read_failed/.test(d.notifActionError || '') &&
    bErr.read === false && d.unreadCount === 2 && d.notifActionRetry && d.notifActionRetry.action === 'read' && Number(d.notifActionRetry.id) === ownerB &&
    txt.indexOf('标记已读失败') >= 0 && txt.indexOf('重试') >= 0,
    `error="${d.notifActionError}" read=${bErr.read} unread=${d.unreadCount} retry=${JSON.stringify(d.notifActionRetry)}`, errsSince(mark)); mark = consoleErrors.length;
  readOverride = '';
  const retryLink = await findElByText(mini, '.notif-error-banner .notif-retry-link', '重试');
  if (retryLink) { try { await retryLink.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => {
    const it = (x.notifications || []).find((n) => Number(n.id) === ownerB);
    return !!it && it.read === true && x.unreadCount === 1 && !x.notifActionError && x.notifBusyId === 0;
  }, 10000, 'read-retry');
  d = r.data;
  const bAfter = (d.notifications || []).find((n) => Number(n.id) === ownerB) || {};
  check('读取失败重试成功（B 已读，未读 2→1）',
    !!retryLink && bAfter.read === true && d.unreadCount === 1 && !d.notifActionError,
    `read=${bAfter.read} unread=${d.unreadCount} error="${d.notifActionError}"`, errsSince(mark)); mark = consoleErrors.length;

  // 5) 一键全部已读（G 1→0）
  const readAllEl = await findElByText(mini, '.notif-readall', '全部已读');
  if (readAllEl) { try { await readAllEl.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.unreadCount === 0 && (x.notifications || []).length === 4 && (x.notifications || []).every((n) => n.read === true) && x.notifActionNotice === '已全部标为已读' && !x.notifReadAllBusy, 10000, 'read-all');
  d = r.data; txt = await rootText(mini);
  const unreadAfterAll = await (async () => { try { return (await (await mini.currentPage()).$$('.notif-unread')).length; } catch (e) { return -1; } })();
  const apiAfterAll = await realApi(owner.token, 'GET', '/api/app/v1/notifications?limit=50');
  check('一键全部已读（未读 0，无未读高亮）',
    !!readAllEl && d.unreadCount === 0 && (d.notifications || []).every((n) => n.read === true) && d.notifActionNotice === '已全部标为已读' &&
    unreadAfterAll === 0 && txt.indexOf('已全部标为已读') >= 0 && apiAfterAll.status === 200 && apiAfterAll.body.unreadCount === 0,
    `unread=${d.unreadCount} unreadCards=${unreadAfterAll} apiUnread=${apiAfterAll.body.unreadCount}`, errsSince(mark)); mark = consoleErrors.length;

  // 6) 空态 + 恢复
  notifOverride = 'empty';
  const refreshEl = await findElByText(mini, '.notif-refresh', '刷新');
  if (refreshEl) { try { await refreshEl.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.notifLoading === false && (x.notifications || []).length === 0 && x.unreadCount === 0 && !x.notifError, 10000, 'notif-empty');
  d = r.data; txt = await rootText(mini);
  check('通知空态', notifOverride === 'empty' && d.notifications.length === 0 && d.unreadCount === 0 && !d.notifError &&
    txt.indexOf('暂无紧急呼叫通知') >= 0, `count=${d.notifications.length} emptyText=${txt.indexOf('暂无紧急呼叫通知') >= 0}`, errsSince(mark)); mark = consoleErrors.length;
  notifOverride = '';
  const refreshEl2 = await findElByText(mini, '.notif-refresh', '刷新');
  if (refreshEl2) { try { await refreshEl2.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.notifLoading === false && (x.notifications || []).length === 4 && !x.notifError, 10000, 'notif-restore');
  check('空态刷新恢复 4 条', r.data.notifications.length === 4 && !r.data.notifError, `count=${r.data.notifications.length}`, errsSince(mark)); mark = consoleErrors.length;

  // 7) 列表 502 -> 错误卡 + 重试恢复
  notifOverride = '502';
  const refreshEl3 = await findElByText(mini, '.notif-refresh', '刷新');
  if (refreshEl3) { try { await refreshEl3.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.notifLoading === false && /通知服务暂不可用（模拟 502）/.test(x.notifError || ''), 10000, 'notif-502');
  d = r.data; txt = await rootText(mini);
  check('通知列表 502 错误卡 + 重新加载',
    /通知服务暂不可用（模拟 502）/.test(d.notifError || '') && /notifications_unavailable/.test(d.notifError || '') &&
    txt.indexOf('通知暂不可用') >= 0 && txt.indexOf('重新加载') >= 0,
    `error="${d.notifError}" card=${txt.indexOf('通知暂不可用') >= 0}`, errsSince(mark)); mark = consoleErrors.length;
  notifOverride = '';
  const reloadBtn = await findElByText(mini, 'button', '重新加载');
  if (reloadBtn) { try { await reloadBtn.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.notifLoading === false && (x.notifications || []).length === 4 && !x.notifError, 10000, 'notif-error-retry');
  check('通知 502 重试恢复', (r.data.notifications || []).length === 4 && !r.data.notifError, `count=${(r.data.notifications || []).length} error="${r.data.notifError}"`, errsSince(mark)); mark = consoleErrors.length;

  // 8) staff：首页消息入口 + 消息页仅看 staff 通知
  await reconnectMini();
  await inject(staff.token, staff.user);
  await safeReLaunch(mini, '/pages/home/index'); await sleep(900);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && x.mode === 'staff' && x.staffHomeLoading === false && !!x.staff && Number(x.unreadNotifications) === 2, 20000, 'staff-home-notif');
  d = r.data; txt = await rootText(mini);
  const staffEntry = await findElByText(mini, '.staff-notice-entry', '消息通知');
  check('staff 首页消息通知入口 + 2 条未读角标',
    d.isStaff === true && Number(d.unreadNotifications) === 2 && !!staffEntry && txt.indexOf('消息通知') >= 0 && txt.indexOf('2 条未读紧急通知') >= 0,
    `unread=${d.unreadNotifications} entry=${!!staffEntry}`, errsSince(mark)); mark = consoleErrors.length;

  await safeReLaunch(mini, '/pages/messages/index'); await sleep(900);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/messages/index' && x.loading === false && x.notifLoading === false && (x.notifications || []).length === 2, 18000, 'staff-messages');
  d = r.data; page = r.page; txt = await rootText(mini);
  const sD = (d.notifications || []).find((n) => Number(n.id) === staffD) || {};
  const sE = (d.notifications || []).find((n) => Number(n.id) === staffE) || {};
  const staffUnreadCards = await (async () => { try { return (await page.$$('.notif-unread')).length; } catch (e) { return 0; } })();
  check('staff 消息页：仅 staff 通知/状态/脱敏/隐藏家人留言',
    d.isStaff === true && d.unreadCount === 2 && d.notifications.length === 2 &&
    sD.statusText === '呼叫失败' && sD.contactNumber === '135****2222' && sD.attempt === 2 && sD.reason === '无人接听' &&
    sE.statusText === '已取消' && sE.contactNumber === '134****3333' && sE.reason === '用户取消' &&
    staffUnreadCards === 2 && !rawPhones.test(JSON.stringify(d.notifications)) && !rawPhones.test(txt) &&
    txt.indexOf('消息通知') >= 0 && txt.indexOf('紧急呼叫与站内通知') >= 0 &&
    txt.indexOf('写一句想说的话') < 0 && txt.indexOf('通知测试留言保留') < 0,
    `isStaff=${d.isStaff} unread=${d.unreadCount} ids=${(d.notifications || []).map((n) => n.id).join(',')} unreadCards=${staffUnreadCards} hasComposer=${txt.indexOf('写一句想说的话') >= 0}`, errsSince(mark)); mark = consoleErrors.length;
  // staff 点击未读 D 标记已读 + 全部已读
  const cardD = await page.$(`#notif-${staffD}`);
  if (cardD) { try { await cardD.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => {
    const it = (x.notifications || []).find((n) => Number(n.id) === staffD);
    return !!it && it.read === true && x.unreadCount === 1 && x.notifBusyId === 0;
  }, 10000, 'staff-read');
  d = r.data;
  const staffReadAll = await findElByText(mini, '.notif-readall', '全部已读');
  if (staffReadAll) { try { await staffReadAll.tap(); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x) => x.unreadCount === 0 && (x.notifications || []).every((n) => n.read === true) && x.notifActionNotice === '已全部标为已读', 10000, 'staff-read-all');
  const staffApi = await realApi(staff.token, 'GET', '/api/app/v1/notifications?limit=50');
  check('staff 通知点击已读 + 全部已读（API 回读未读 0）',
    r.data.unreadCount === 0 && (r.data.notifications || []).every((n) => n.read === true) && staffApi.status === 200 && staffApi.body.unreadCount === 0,
    `uiUnread=${r.data.unreadCount} apiUnread=${staffApi.body.unreadCount}`, errsSince(mark)); mark = consoleErrors.length;

  check('全流程 console error 0', consoleErrors.length === 0, `total=${consoleErrors.length}${consoleErrors[0] ? ' first=' + consoleErrors[0] : ''}`);

  const evidence = {
    at: new Date().toISOString(),
    tempDevice: { id: tempDeviceId, sn: tempDeviceSn, name: tempDeviceName },
    users: { owner: owner.user.id, staff: staff.user.id, outsider: outsider.user.id },
    notificationIds: ids,
    proxyPort: port,
    note: '真实 8801 验证通知鉴权/仅本人可见/未读过滤/404；UI 列表/未读/已读/全部已读/家庭留言走真实接口，空态/列表502/读取502由临时代理模拟；临时通知与家庭留言精确 ID 清理。',
    apiChecks: {
      unauth: unauth.status,
      ownerList: { status: ownerList.status, unreadCount: ownerList.body.unreadCount, ids: ownerIds },
      ownerUnread: { status: ownerUnread.status, unreadCount: ownerUnread.body.unreadCount, count: (ownerUnread.body.notifications || []).length },
      staffList: { status: staffList.status, unreadCount: staffList.body.unreadCount, ids: staffIds },
      crossUserRead: { ownerToOutsider: ownerReadOther.status, staffToOwner: staffReadOwner.status },
      missingRead: ownerMissing.status,
    },
    notifProxyCalls,
    results,
    consoleErrors,
    screenshots: [],
    cleanup: null,
  };
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  // ---------- C) 截图（独立连接 + 冷却） ----------
  // 重置 owner 通知为未读用于截图（测试数据，稍后全部清理）
  const rdb = dbOpen();
  rdb.prepare('UPDATE app_notifications SET read_at = NULL WHERE id IN (?,?,?)').run(ownerA, ownerB, ownerG);
  rdb.prepare('UPDATE app_notifications SET read_at = ? WHERE id = ?').run(now - 200000, ownerC);
  rdb.close();
  const shots = [
    { file: 'jobs-notifications-emergency.png', who: 'owner', empty: false, scrollSel: '#msg-notifications' },
    { file: 'jobs-notifications-empty.png', who: 'owner', empty: true, scrollSel: '#msg-notifications' },
  ];
  const shotResults = [];
  let lastShot = 0;
  for (const s of shots) {
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt += 1) {
      const gap = Date.now() - lastShot;
      if (lastShot && gap < 8500) await sleep(8500 - gap);
      if (attempt) await sleep(8500);
      notifOverride = s.empty ? 'empty' : '';
      const m2 = await automator.connect({ wsEndpoint: WS });
      m2.on('console', (x) => { if (x && x.type === 'error') consoleErrors.push('SHOT ' + String((x.args || []).join(' ')).slice(0, 180)); });
      try {
        await m2.callWxMethod('setStorageSync', 'apiBase', proxyBase);
        await m2.callWxMethod('setStorageSync', 'appToken', owner.token);
        await m2.callWxMethod('setStorageSync', 'appUser', owner.user || null);
        await m2.callWxMethod('setStorageSync', 'deviceId', tempDeviceId);
        await m2.evaluate(function () {
          const app = getApp();
          app.globalData.user = wx.getStorageSync('appUser') || null;
          app.globalData.deviceId = Number(wx.getStorageSync('deviceId')) || 0;
          return true;
        });
        await m2.reLaunch('/pages/messages/index');
        await waitForData(m2, (x, p) => p && p.path === 'pages/messages/index' && x.loading === false && x.notifLoading === false &&
          (s.empty ? (x.notifications || []).length === 0 : (x.notifications || []).length === 4), 18000, 'shot-notif');
        await sleep(500);
        try { await m2.callWxMethod('pageScrollTo', { selector: s.scrollSel, duration: 0 }); await sleep(600); } catch (e) { /* ignore */ }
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
  notifOverride = '';
  evidence.screenshots = shotResults;
  evidence.results = results;
  evidence.consoleErrors = consoleErrors;
  try { server.close(); } catch (e) { /* ignore */ }
  evidence.cleanup = cleanupPrecise();
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));

  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  console.log('清理复核', JSON.stringify(evidence.cleanup && evidence.cleanup.verify));
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error('notifications test error:', e && e.message ? e.message : e);
  try { server.close(); } catch (x) { /* ignore */ }
  try { cleanupPrecise(); } catch (x) { /* ignore */ }
  process.exit(2);
});
