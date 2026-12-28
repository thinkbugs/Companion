#!/usr/bin/env node
// 角色 IA 重构验证：普通用户隐藏 staff 入口并拦截 staff-only 页面；staff 进入服务站顾问工作台。
// 临时设备 + 临时 owner/staff 用户；只读访问真实 8801；代理按新契约对普通用户返回 403 staff_only。
// 不触碰主设备 #1，不修改真实数据；结束后精确清理。
const fs = require('fs');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');

const REAL_BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = path.join(SHOTS, 'jobs-ia-role-evidence.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const consoleErrors = [];
const ordinaryStaffRequests = [];
const staffRequests = [];
const staffHomeCalls = [];
const scheduleRunCalls = [];

let tempDeviceId = 0;
let tempDeviceName = 'IA临时测试设备';
let tempDeviceSn = '';
let ownerToken = '';
let staffToken = '';
let staffHomeOverride = '';
let runScheduleOverride = '';

function emptyStaffHomePayload() {
  return {
    ok: true, org: { id: 1, name: '空数据服务站' }, staff: { id: 0, nickname: '测试顾问', role: 'staff', orgId: 1 },
    date: '2026-12-17', greeting: '下午好', devices: [],
    kpis: {
      devicesTotal: 0, online: 0, waitingTickets: 0, calledTickets: 0, servingTickets: 0,
      todayAppointments: 0, pendingApprovals: 0, activeJobSessions: 0, openAlerts: 0, pendingHandoffs: 0,
      todayTurns: 0, todayCompleted: 0, avgRating: null, reviewCount: 0, activeBindCodes: 0,
    },
    lists: { todaySchedules: [], activeSessions: [], pendingApprovals: [], tickets: [], alerts: [], handoffs: [], todayAppointments: [], recentReviews: [] },
  };
}
function richStaffHomePayload() {
  const now = Date.now();
  return {
    ok: true,
    org: { id: 1, name: '浉河服务站（测试）' },
    staff: { id: 0, nickname: '测试顾问', role: 'staff', orgId: 1 },
    date: '2026-12-17', greeting: '下午好',
    devices: [
      { id: tempDeviceId, name: tempDeviceName, sn: tempDeviceSn, online: true, battery: 88, charging: false, relation: 'staff', currentSession: { id: 'sess-ia-1', jobName: '前台接待员', status: 'running', currentStep: 2, totalSteps: 5 } },
      { id: 1, name: '云班长01', sn: 'EAA000UBT00000000', online: false, battery: null, charging: false, relation: 'staff' },
    ],
    kpis: {
      devicesTotal: 2, online: 1, waitingTickets: 2, calledTickets: 1, servingTickets: 1,
      todayAppointments: 2, pendingApprovals: 2, activeJobSessions: 2, openAlerts: 2, pendingHandoffs: 1,
      todayTurns: 12, todayCompleted: 5, avgRating: 4.5, reviewCount: 8, activeBindCodes: 1,
    },
    lists: {
      todaySchedules: [
        { id: 9001, timeOfDay: '09:30', programName: '迎宾接待', deviceName: tempDeviceName, deviceId: tempDeviceId, statusText: '待执行', lastStatus: '' },
      ],
      activeSessions: [
        { id: 'sess-ia-1', jobCode: 'receptionist', jobName: '前台接待员', deviceId: tempDeviceId, deviceName: tempDeviceName, status: 'running', currentStep: 2, totalSteps: 5, startedAt: now - 60000 },
        { id: 'sess-ia-2', jobCode: 'guide', jobName: '大厅导览员', deviceId: 1, deviceName: '云班长01', status: 'waiting_approval', currentStep: 1, totalSteps: 4, startedAt: now - 30000 },
      ],
      pendingApprovals: [
        { id: 'appr-ia-1', title: '机器人移动至大厅', risk: 'medium', riskLevel: 'medium', sessionId: 'sess-ia-2', jobName: '大厅导览员', jobCode: 'guide', deviceName: '云班长01', createdAt: now - 20000 },
        { id: 'appr-ia-2', title: '播报政策内容', risk: 'high', riskLevel: 'high', sessionId: 'sess-ia-1', jobName: '前台接待员', jobCode: 'receptionist', deviceName: tempDeviceName, createdAt: now - 10000 },
      ],
      tickets: [
        { id: 901, ticketNo: 'A001', serviceLabel: '政策咨询', status: 'waiting', deviceName: tempDeviceName, position: 1, createdAt: now - 5000 },
        { id: 902, ticketNo: 'B002', serviceLabel: '优待证办理', status: 'called', deviceName: tempDeviceName, position: 0, createdAt: now - 4000 },
        { id: 903, ticketNo: 'C003', serviceLabel: '就业服务', status: 'serving', deviceName: tempDeviceName, position: 0, createdAt: now - 3000 },
      ],
      alerts: [
        { id: 911, type: 'battery', severity: 'high', message: '设备电量偏低', deviceName: '云班长01', createdAt: now - 15000 },
        { id: 912, type: 'offline', severity: 'medium', message: '设备短暂离线', deviceName: tempDeviceName, createdAt: now - 8000 },
      ],
      handoffs: [
        { id: 921, ticket: 'H-IA-1', reason: '用户请求人工协助', summary: '政策细节', deviceName: tempDeviceName, createdAt: now - 12000 },
      ],
      todayAppointments: [
        { id: 931, code: '123456', deviceId: tempDeviceId, deviceName: tempDeviceName, name: '张先生', phone: '13800001234', serviceType: 'policy', serviceLabel: '政策咨询', date: '2026-12-17', slot: '10:00', time: '10:00', status: 'confirmed' },
        { id: 932, deviceId: tempDeviceId, deviceName: tempDeviceName, name: '李女士', phone: '13900005678', serviceType: 'benefit', serviceLabel: '优待证办理', slot: '11:00', status: 'booked' },
      ],
      recentReviews: [
        { id: 941, rating: 5, comment: '服务很耐心，电话13800001234联系我', serviceLabel: '政策咨询', createdAt: now - 3600000 },
        { id: 942, rating: 4, comment: '讲解清楚', serviceLabel: '优待证办理', createdAt: now - 7200000 },
      ],
    },
  };
}

const STAFF_ONLY_PREFIXES = ['/api/app/v1/job-', '/api/app/v1/skill-market', '/api/app/v1/staff'];
function isStaffOnlyPath(p) {
  return p === '/api/app/v1/jobs' || p.startsWith('/api/app/v1/jobs/')
    || p.startsWith('/api/app/v1/job-')
    || p.startsWith('/api/app/v1/skill-market')
    || p.startsWith('/api/app/v1/staff');
}

function check(name, ok, detail, errs) {
  const list = errs || [];
  results.push({ name, ok, detail: detail || '', consoleErrors: list });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}${list.length ? '  · consoleError=' + list[0] : ''}`);
}
function dbOpen() { return new DatabaseSync(path.join(ROOT, '..', 'wukong-console', 'data', 'console.db')); }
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
async function forwardReal(req, res, raw, logPath) {
  const headers = {};
  if (req.headers.authorization) headers.Authorization = req.headers.authorization;
  if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
  if (req.headers['x-app-token']) headers['x-app-token'] = req.headers['x-app-token'];
  const fr = await fetch(REAL_BASE + req.url, {
    method: req.method, headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : raw,
  });
  const buf = Buffer.from(await fr.arrayBuffer());
  if (logPath) staffRequests.push({ method: req.method, path: logPath, status: fr.status });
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
    const auth = String(req.headers.authorization || '');
    try {
      if (p === '/api/app/v1/staff/home' && method === 'GET' && auth && auth === 'Bearer ' + staffToken) {
        staffHomeCalls.push(staffHomeOverride || 'real');
        if (staffHomeOverride === 'rich') { sendJson(200, richStaffHomePayload()); return; }
        if (staffHomeOverride === 'empty') { sendJson(200, emptyStaffHomePayload()); return; }
        if (staffHomeOverride === '502') { sendJson(502, { ok: false, error: '顾问工作台服务暂不可用（模拟 502）', retryable: true }); return; }
        if (staffHomeOverride === '404') { sendJson(404, { ok: false, code: 'not_found', error: '接口尚未就绪' }); return; }
      }
      const mRun = /^\/api\/app\/v1\/staff\/schedules\/(\d+)\/run$/.exec(p);
      if (mRun && method === 'POST' && auth && auth === 'Bearer ' + staffToken) {
        scheduleRunCalls.push({ id: Number(mRun[1]) });
        if (runScheduleOverride === '502') { sendJson(502, { ok: false, error: '开演失败（模拟 502）', retryable: true }); return; }
        sendJson(200, { ok: true, blocked: false, run: { id: 1, status: 'running' }, reason: '' });
        return;
      }
      if (isStaffOnlyPath(p)) {
        if (auth && auth === 'Bearer ' + ownerToken) {
          ordinaryStaffRequests.push({ method, path: p, query: u.search || '', status: 403, code: 'staff_only' });
          sendJson(403, { ok: false, code: 'staff_only', error: '仅服务站顾问可用' });
          return;
        }
        if (auth && auth === 'Bearer ' + staffToken) {
          await forwardReal(req, res, raw, p);
          return;
        }
      }
      // 普通用户控制页（C6）所需只读 fixture，避免访问真实机器人
      if (tempDeviceId && p === `/openapi/v1/devices/${tempDeviceId}/status` && method === 'GET') {
        sendJson(200, {
          ok: true,
          device: {
            id: tempDeviceId, sn: tempDeviceSn, name: tempDeviceName, online: true,
            battery: 80, charging: false, lastSeenAt: Date.now() - 2000,
            privacy: false, voicePaused: false, motionAllowed: true, companionOnline: true,
            music: { playing: false, title: '' },
          },
        });
        return;
      }
      if (tempDeviceId && p === `/openapi/v1/devices/${tempDeviceId}/music` && method === 'GET') {
        sendJson(200, { ok: true, music: { playing: false, title: '' } });
        return;
      }
      if (tempDeviceId && p === `/api/app/v1/devices/${tempDeviceId}/voice` && method === 'GET') {
        sendJson(200, { ok: true, available: true, deviceId: tempDeviceId, voicePaused: false, speaking: false, muted: false, privacy: false, wake: true, realtime: false, version: 'c6-fixture' });
        return;
      }
      if (tempDeviceId && p === `/api/app/v1/devices/${tempDeviceId}/privacy/events` && method === 'GET') {
        sendJson(200, { ok: true, deviceId: tempDeviceId, privacy: false, count: 0, events: [] });
        return;
      }
      await forwardReal(req, res, raw, '');
    } catch (e) {
      sendJson(502, { ok: false, error: '代理转发失败：' + e.message });
    }
  });
});

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((resolve, reject) => setTimeout(() => reject(new Error('automator-timeout:' + (label || ''))), ms)),
  ]);
}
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
    } catch (e) { /* transient automator timeout; retry */ }
    await sleep(300);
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
async function fireNavigate(mini, url) {
  try {
    await withTimeout(mini.evaluate(function (u) {
      setTimeout(function () { wx.navigateTo({ url: u }); }, 20);
      return true;
    }, url), 3000, 'navigate');
    await sleep(450);
  } catch (e) { console.log('NAV-FIRE', url, e && e.message); }
}
async function rootText(mini) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const page = await withTimeout(mini.currentPage(), 1800, 'text-page');
      const el = await withTimeout(page.$('.page'), 1800, 'text-el');
      if (el) {
        const t = (await withTimeout(el.text(), 1800, 'text')) || '';
        if (t) return t;
      }
    } catch (e) { /* transient automator timeout; retry */ }
    await sleep(250);
  }
  return '';
}

let cleanupContext = null;
function cleanupPrecise() {
  if (!cleanupContext || cleanupContext.done) return null;
  cleanupContext.done = true;
  const { ownerId, staffId, deviceId, baselineSessions, baselineJobSessions } = cleanupContext;
  const cdb = dbOpen();
  const del = (sql, ...args) => Number(cdb.prepare(sql).run(...args).changes || 0);
  const changes = {};
  changes.auditLogs = del('DELETE FROM audit_logs WHERE app_user_id IN (?,?)', ownerId, staffId);
  changes.members = del('DELETE FROM app_device_members WHERE device_id = ?', deviceId);
  changes.sessions = del('DELETE FROM app_sessions WHERE user_id IN (?,?)', ownerId, staffId);
  changes.users = del('DELETE FROM app_users WHERE id IN (?,?)', ownerId, staffId);
  changes.device = del('DELETE FROM devices WHERE id = ?', deviceId);
  const verify = {
    deviceLeft: cdb.prepare('SELECT COUNT(*) n FROM devices WHERE id = ?').get(deviceId).n,
    usersLeft: cdb.prepare('SELECT COUNT(*) n FROM app_users WHERE id IN (?,?)').get(ownerId, staffId).n,
    membersLeft: cdb.prepare('SELECT COUNT(*) n FROM app_device_members WHERE device_id = ?').get(deviceId).n,
    auditLeft: cdb.prepare('SELECT COUNT(*) n FROM audit_logs WHERE app_user_id IN (?,?)').get(ownerId, staffId).n,
    sessionsLeft: cdb.prepare('SELECT COUNT(*) n FROM app_sessions WHERE user_id IN (?,?)').get(ownerId, staffId).n,
    baselineSessions,
    sessionsTotal: cdb.prepare('SELECT COUNT(*) n FROM app_sessions').get().n,
    baselineJobSessions,
    jobSessionsTotal: cdb.prepare('SELECT COUNT(*) n FROM job_sessions').get().n,
    device1Intact: !!cdb.prepare('SELECT id FROM devices WHERE id = 1 AND deleted = 0').get(),
  };
  cdb.close();
  return { changes, verify };
}

const AUDIT_MATRIX = [
  {
    group: 'staff-only（服务站顾问）',
    pages: ['pages/jobs/index', 'pages/jobs/detail/index', 'pages/jobs/session/index', 'pages/jobs/approvals/index', 'pages/jobs/reports/index', 'pages/jobs/schedule/index', 'pages/skills/market/index', 'pages/staff/index'],
    entry: '仅 staff 首页/我的工作台快捷入口；普通用户无入口',
    guard: 'onLoad: utils/role.guardStaffPage(this) 置 forbidden=true/loading=false → 页内 .guard-overlay “仅服务站顾问可用/当前账号无权访问此页面/返回首页”；onShow/下拉再次 isStaffNow；无权限不发 staff API',
    backend: '普通用户调用返回 403 staff_only（本地代理按新契约模拟；staff 转发真实 200）',
  },
  {
    group: '普通用户（个人服务与陪伴）',
    pages: ['pages/home/index', 'pages/control/index', 'pages/shows/index', 'pages/market/index', 'pages/ticket/index', 'pages/appointment/index', 'pages/messages/index', 'pages/voice/index', 'pages/rituals/index', 'pages/reminders/index', 'pages/faces/index', 'pages/members/index', 'pages/mine/index 个人服务/家庭与设备', 'pages/favorites/index', 'pages/music/index', 'pages/people/index', 'pages/people/detail/index', 'pages/bind/index', 'pages/contact/index', 'pages/feedback/index', 'pages/guide/index'],
    entry: '首页取号/预约/内容市场/家人照护等；我的账号资料/我的服务/家庭与设备/我的内容（不含岗位/技能）',
    guard: 'home/mine 按 me.user.role + overview.capabilities.isStaff 分流；隐藏 #home-jobs、#mine-jobs-quick、#mine-jobs、#mine-skills、服务瓦片岗位中心；控制页移除岗位工作台文案',
  },
  {
    group: '共享',
    pages: ['pages/login/index', 'pages/account/index', 'pages/chat/index', 'pages/forbidden/index', 'pages/about/index'],
    entry: '登录、账号与安全、对话、无权访问提示、关于',
    guard: '不加 staff 限定；forbidden 页仅提示“仅服务站顾问可用/当前账号无权访问”并提供返回首页',
  },
];

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  const ts = Date.now();
  tempDeviceSn = 'IAMINI-' + ts;
  const db = dbOpen();
  const baselineSessions = db.prepare('SELECT COUNT(*) n FROM app_sessions').get().n;
  const baselineJobSessions = db.prepare('SELECT COUNT(*) n FROM job_sessions').get().n;
  const ins = db.prepare('INSERT INTO devices (sn,name,org_id,deleted,created_at,protocol,settings,owner_type,activation_status) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(tempDeviceSn, tempDeviceName, 1, 0, ts, 'mini', '{}', 'org', 'active');
  tempDeviceId = Number(ins.lastInsertRowid);
  db.close();

  const owner = await appLogin('miniapp_ia_owner_' + ts, 'IA普通用户');
  const staff = await appLogin('miniapp_ia_staff_' + ts, 'IA服务站顾问');
  ownerToken = owner.token;
  staffToken = staff.token;
  const db2 = dbOpen();
  db2.prepare("UPDATE app_users SET role = 'staff', org_id = 1 WHERE id = ?").run(staff.user.id);
  db2.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(owner.user.id, tempDeviceId, 'owner', null, ts);
  db2.close();
  cleanupContext = { ownerId: owner.user.id, staffId: staff.user.id, deviceId: tempDeviceId, baselineSessions, baselineJobSessions, done: false };
  const ownerMe = await realApi(owner.token, 'GET', '/api/app/v1/me');
  const staffMe = await realApi(staff.token, 'GET', '/api/app/v1/me');
  check('setup 临时设备/用户角色', ownerMe.status === 200 && staffMe.status === 200 && ownerMe.body.user.role === 'owner' && staffMe.body.user.role === 'staff' && staffMe.body.user.orgId === 1,
    `device=${tempDeviceId}(${tempDeviceName}) owner=${owner.user.id}/${ownerMe.body.user.role} staff=${staff.user.id}/${staffMe.body.user.role}/org${staffMe.body.user.orgId}`);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const proxyBase = 'http://127.0.0.1:' + port;

  // ---------- A) 代理新契约：普通用户调用 staff-only API 返回 403 staff_only ----------
  const staffPaths = [
    ['GET', '/api/app/v1/jobs'],
    ['GET', '/api/app/v1/job-sessions?limit=1'],
    ['GET', '/api/app/v1/job-approvals?status=pending'],
    ['GET', '/api/app/v1/job-shifts'],
    ['GET', `/api/app/v1/skill-market/catalog?deviceId=${tempDeviceId}`],
    ['GET', '/api/app/v1/staff/overview'],
    ['GET', '/api/app/v1/staff/home'],
  ];
  const proxy403 = [];
  for (const [m, p] of staffPaths) {
    const r = await fetch(proxyBase + p, { method: m, headers: { Authorization: 'Bearer ' + owner.token } });
    const b = await r.json().catch(() => ({}));
    proxy403.push({ path: p, status: r.status, code: b.code || '' });
  }
  check('代理新契约：普通用户 staff-only API 全部 403 staff_only',
    proxy403.length === staffPaths.length && proxy403.every((x) => x.status === 403 && x.code === 'staff_only'),
    proxy403.map((x) => `${x.status}/${x.code}`).join(' '));

  let mini = await automator.connect({ wsEndpoint: WS });
  const bindMini = (m) => {
    m.on('console', (x) => { if (x && x.type === 'error') consoleErrors.push(String((x.args || []).join(' ')).slice(0, 220)); });
    m.on('exception', (x) => consoleErrors.push('EXCEPTION ' + JSON.stringify(x).slice(0, 220)));
  };
  bindMini(mini);
  try { await withTimeout(mini.mockWxMethod('showModal', { confirm: true, cancel: false }), 3000, 'mock'); } catch (e) { /* ignore */ }
  const reconnectMini = async () => {
    try { await withTimeout(mini.disconnect(), 2000, 'disconnect'); } catch (e) { /* ignore */ }
    await sleep(600);
    mini = await automator.connect({ wsEndpoint: WS });
    bindMini(mini);
    try { await withTimeout(mini.mockWxMethod('showModal', { confirm: true, cancel: false }), 3000, 'mock2'); } catch (e) { /* ignore */ }
  };
  const inject = async (token, user) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await withTimeout(mini.callWxMethod('setStorageSync', 'apiBase', proxyBase), 4000, 'inject-base');
        await withTimeout(mini.callWxMethod('setStorageSync', 'appToken', token), 4000, 'inject-token');
        await withTimeout(mini.callWxMethod('setStorageSync', 'appUser', user || null), 4000, 'inject-user');
        await withTimeout(mini.callWxMethod('setStorageSync', 'deviceId', tempDeviceId), 4000, 'inject-device');
        await withTimeout(mini.evaluate(function () {
          const app = getApp();
          app.globalData.user = wx.getStorageSync('appUser') || null;
          app.globalData.deviceId = Number(wx.getStorageSync('deviceId')) || 0;
          return true;
        }), 4000, 'inject-eval');
        return;
      } catch (e) {
        console.log('INJECT-RETRY', e && e.message);
        await reconnectMini();
      }
    }
  };
  const errsSince = (n) => consoleErrors.slice(n);
  let mark = consoleErrors.length;

  // ---------- B) 普通用户首页 ----------
  await inject(owner.token, owner.user);
  ordinaryStaffRequests.length = 0;
  await safeReLaunch(mini, '/pages/home/index'); await sleep(1000);
  let r = await waitForData(mini, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && !!x.user && x.mode !== 'staff', 15000, 'owner-home');
  let d = r.data; let page = r.page;
  let txt = await rootText(mini);
  const homeForbiddenWords = /岗位中心|审批中心|岗位排班|执行记录|技能市场|服务站顾问工作台|服务站工作台|机器人上岗|员工视角|服务站员工/;
  let absentHomeJobs = !(await hasEl(page, '#home-jobs'));
  let absentHomeQuick = !(await hasEl(page, '#home-staff-quick'));
  check('普通用户首页：非 staff 模式 + 无 staff 入口/运营文案',
    d.isStaff === false && d.mode !== 'staff' && absentHomeJobs && absentHomeQuick && !homeForbiddenWords.test(txt) &&
    txt.indexOf('现场取号') >= 0 && txt.indexOf('预约服务') >= 0 && txt.indexOf('内容市场') >= 0 && txt.indexOf('家人共同照护') >= 0,
    `mode=${d.mode} isStaff=${d.isStaff} hasHomeJobs=${!absentHomeJobs} hasStaffQuick=${!absentHomeQuick} forbidden=${homeForbiddenWords.test(txt)}`, errsSince(mark)); mark = consoleErrors.length;
  check('普通用户首页加载未调用 staff-only API', ordinaryStaffRequests.length === 0, `staffApiCalls=${ordinaryStaffRequests.length}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- C) 普通用户我的 ----------
  await safeReLaunch(mini, '/pages/mine/index'); await sleep(800);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/mine/index' && x.loading === false && !!x.user, 15000, 'owner-mine');
  d = r.data; page = r.page; txt = await rootText(mini);
  const noMineJobsQuick = !(await hasEl(page, '#mine-jobs-quick'));
  const noMineJobs = !(await hasEl(page, '#mine-jobs'));
  const noMineSkills = !(await hasEl(page, '#mine-skills'));
  check('普通用户我的：隐藏岗位卡/岗位列表/技能市场入口 + 无运营文案',
    d.isStaff === false && d.identityLabel !== '服务站顾问' && noMineJobsQuick && noMineJobs && noMineSkills && !homeForbiddenWords.test(txt) &&
    txt.indexOf('账号资料') >= 0 && txt.indexOf('我的服务') >= 0 && txt.indexOf('家庭与设备') >= 0,
    `isStaff=${d.isStaff} identity="${d.identityLabel}" jobsQuick=${!noMineJobsQuick} mineJobs=${!noMineJobs} mineSkills=${!noMineSkills} forbidden=${homeForbiddenWords.test(txt)}`, errsSince(mark)); mark = consoleErrors.length;
  check('普通用户我的加载未调用 staff-only API', ordinaryStaffRequests.length === 0, `staffApiCalls=${ordinaryStaffRequests.length}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- D) 普通用户我的 -> 控制页运营文案清理 ----------
  await safeReLaunch(mini, '/pages/control/index'); await sleep(1000);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/control/index' && x.loading === false && !!x.device, 15000, 'owner-control');
  d = r.data; txt = await rootText(mini);
  check('普通用户控制页无“岗位工作台”等运营文案',
    txt.indexOf('岗位工作台') < 0 && !/岗位中心|审批中心|技能市场|服务站顾问工作台/.test(txt) && txt.indexOf('设备运维核查') >= 0,
    `hasJobWorkbench=${txt.indexOf('岗位工作台') >= 0} opsCard=${txt.indexOf('设备运维核查') >= 0}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- E) 普通用户直接 navigateTo staff-only 页面被拦截 ----------
  const guardedPages = [
    '/pages/jobs/index',
    '/pages/jobs/detail/index?code=receptionist',
    '/pages/jobs/session/index?id=demo_ia',
    '/pages/jobs/approvals/index',
    '/pages/jobs/reports/index',
    '/pages/jobs/schedule/index',
    '/pages/skills/market/index',
    '/pages/staff/index',
  ];
  ordinaryStaffRequests.length = 0;
  const guardResults = [];
  const directNavPages = ['/pages/jobs/index', '/pages/skills/market/index', '/pages/staff/index'];
  for (const url of guardedPages) {
    const expectedPath = url.split('?')[0].replace(/^\//, '');
    if (directNavPages.indexOf(url) >= 0) {
      await safeReLaunch(mini, '/pages/home/index');
      await waitForData(mini, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && !!x.user, 15000, 'home-before-guard');
      await fireNavigate(mini, url);
    } else {
      // 深链直接 reLaunch 到 staff-only 页面，验证 onLoad 守卫
      await safeReLaunch(mini, url);
    }
    const g = await waitForData(mini, (x, p) => p && p.path === expectedPath && x.forbidden === true, 9000, 'forbidden');
    const gtxt = await rootText(mini);
    const gpath = g.page && g.page.path || '';
    const ok = gpath === expectedPath && !!g.data && g.data.forbidden === true &&
      gtxt.indexOf('仅服务站顾问可用') >= 0 && gtxt.indexOf('当前账号无权访问此页面') >= 0;
    guardResults.push({ url, ok, path: gpath, textHas: ok, forbiddenData: !!(g.data && g.data.forbidden), mode: directNavPages.indexOf(url) >= 0 ? 'navigateTo' : 'reLaunch-deeplink' });
    check(`拦截 ${url}`, ok, `path=${gpath} forbidden=${g.data && g.data.forbidden} text="${gtxt.replace(/\s+/g, ' ').slice(0, 60)}"`, errsSince(mark)); mark = consoleErrors.length;
  }
  check('所有 staff-only 页面拦截前零 staff API 请求', ordinaryStaffRequests.length === 0,
    `staffApiCalls=${ordinaryStaffRequests.length}`, errsSince(mark)); mark = consoleErrors.length;
  // 返回首页按钮
  const backBtn = await (async () => {
    const p = await mini.currentPage();
    const btns = await p.$$('button');
    for (const b of btns) { try { if ((await b.text()).indexOf('返回首页') >= 0) return b; } catch (e) { /* ignore */ } }
    return null;
  })();
  if (backBtn) { try { await withTimeout(backBtn.tap(), 4000, 'back-tap'); } catch (e) { /* ignore */ } }
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/home/index', 7000, 'back-home');
  const backPage = r.page;
  check('禁止访问页“返回首页”可用', !!backPage && backPage.path === 'pages/home/index', `path=${backPage && backPage.path}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- F) 普通用户 API 403 不崩（模拟缓存角色过期导致页面绕过守卫但后端 403） ----------
  await reconnectMini();
  await inject(owner.token, owner.user);
  await safeReLaunch(mini, '/pages/home/index');
  await waitForData(mini, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && !!x.user, 15000, 'home-before-403');
  await withTimeout(mini.evaluate(function () {
    const app = getApp();
    app.globalData.user = Object.assign({}, app.globalData.user || {}, { role: 'staff' });
    return true;
  }), 4000, 'fake-staff');
  await safeReLaunch(mini, '/pages/jobs/index');
  await sleep(1500);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/jobs/index' && (x.loading === false || !!x.error), 15000, 'jobs-403');
  d = r.data;
  check('普通用户 API 403 不崩（显示错误态）',
    r.page && r.page.path === 'pages/jobs/index' && d.loading === false && /仅服务站顾问可用|staff_only/.test(d.error || ''),
    `path=${r.page && r.page.path} loading=${d.loading} error="${d.error || ''}"`, errsSince(mark)); mark = consoleErrors.length;
  // 恢复普通用户身份
  await inject(owner.token, owner.user);
  await safeReLaunch(mini, '/pages/home/index');
  await waitForData(mini, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && !!x.user && x.mode !== 'staff', 15000, 'owner-home-restore');

  // ---------- G) staff 首页/顾问工作台（真实 /staff/home） ----------
  await reconnectMini();
  staffHomeOverride = '';
  await inject(staff.token, staff.user);
  await safeReLaunch(mini, '/pages/home/index'); await sleep(1000);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && x.mode === 'staff' && x.staffHomeLoading === false && !!x.staff && !x.staffHomeError, 20000, 'staff-home');
  d = r.data; page = r.page; txt = await rootText(mini);
  const quickSel = await hasEl(page, '#home-staff-quick');
  const staffModuleWords = ['岗位中心', '审批中心', '排班管理', '执行记录', '技能市场', '服务台', '取号叫号', '预约窗口', '评价看板', '设备运维', '发放绑定码', '家人访客'];
  const staffKpiKeys = (d.staffKpis || []).map((k) => k.key).join(',');
  const staffSectionWords = ['工作台概览', '功能模块', '今日待办 · 实时', '进行中岗位', '待审批', '取号叫号', '告警与转人工', '今日预约', '今日节目单', '本站设备', '最近评价'];
  check('staff 首页：真实 staff/home + Hero/设备状态 + 8 KPI + 12 模块 + 完整分区',
    d.isStaff === true && d.mode === 'staff' && d.staffHomeSource === 'staff/home' && !!d.staff && !!quickSel &&
    d.staffOrgName && (d.staffKpis || []).length === 8 && staffKpiKeys === 'online,waiting,serving,appointments,approvals,alerts,handoffs,turns' &&
    (d.staffDevices || []).length >= 1 && !!d.staffCurrentDevice &&
    txt.indexOf('服务站顾问工作台') >= 0 && txt.indexOf('服务站顾问') >= 0 &&
    staffModuleWords.every((w) => txt.indexOf(w) >= 0) && staffSectionWords.every((w) => txt.indexOf(w) >= 0) &&
    txt.indexOf('服务站员工') < 0,
    `source=${d.staffHomeSource} org="${d.staffOrgName}" kpiKeys=${staffKpiKeys} devices=${(d.staffDevices || []).length} current=${d.staffCurrentDevice && d.staffCurrentDevice.name}/${d.staffCurrentDevice && d.staffCurrentDevice.dutyText} missingModules=${staffModuleWords.filter((w) => txt.indexOf(w) < 0).join(',')} missingSections=${staffSectionWords.filter((w) => txt.indexOf(w) < 0).join(',')}`, errsSince(mark)); mark = consoleErrors.length;
  // 多设备切换（真实设备列表）
  let switchOk = false;
  let switchDetail = 'single-device';
  if ((d.staffDevices || []).length > 1) {
    const target = d.staffDevices.find((x) => Number(x.id) !== Number(d.staffSelectedDeviceId));
    const chips = await page.$$('.staff-device-chip');
    let tapped = false;
    for (const chip of chips) {
      let ctext = ''; try { ctext = await chip.text(); } catch (e) { ctext = ''; }
      if (target && ctext.indexOf(target.name) >= 0) { try { await chip.tap(); } catch (e) { /* ignore */ } tapped = true; break; }
    }
    await sleep(500);
    const dd = await dataOf(await mini.currentPage());
    switchOk = tapped && target && Number(dd.staffSelectedDeviceId) === Number(target.id) && dd.staffCurrentDevice && Number(dd.staffCurrentDevice.id) === Number(target.id);
    switchDetail = `target=${target && target.name} selected=${dd.staffSelectedDeviceId} current=${dd.staffCurrentDevice && dd.staffCurrentDevice.name}`;
  } else if ((d.staffDevices || []).length === 1) {
    switchOk = true; switchDetail = 'only one device; hero shows it';
  }
  check('staff Hero 多设备切换', switchOk, switchDetail, errsSince(mark)); mark = consoleErrors.length;
  // 切回临时设备，后续 staff 子页面均作用于临时设备（避免读取主设备数据）
  if ((d.staffDevices || []).length > 1) {
    const orig = d.staffDevices.find((x) => Number(x.id) === Number(d.staffSelectedDeviceId));
    if (orig) {
      const chips2 = await page.$$('.staff-device-chip');
      for (const chip of chips2) {
        let ct = ''; try { ct = await chip.text(); } catch (e) { ct = ''; }
        if (ct.indexOf(orig.name) >= 0) { try { await chip.tap(); } catch (e) { /* ignore */ } break; }
      }
      await sleep(400);
    }
  }
  check('staff 真实 /staff/home API 200', staffHomeCalls.indexOf('real') >= 0 && staffRequests.some((x) => x.path === '/api/app/v1/staff/home' && x.status === 200),
    `staffHomeCalls=${staffHomeCalls.join(',')}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- H) staff 通过快捷入口打开各 staff 页面 ----------
  const openViaQuick = async (label, pathExpect, ready) => {
    await safeReLaunch(mini, '/pages/home/index');
    await waitForData(mini, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && x.mode === 'staff' && x.staffHomeLoading === false && !!x.staff && !x.staffHomeError, 20000, 'staff-home-for-' + label);
    const pg = await mini.currentPage();
    const tiles = await pg.$$('#home-staff-quick .service');
    let tapped = false;
    for (const t of tiles) {
      let ttext = ''; try { ttext = await t.text(); } catch (e) { ttext = ''; }
      if (ttext.indexOf(label) >= 0) {
        try { await t.tap(); } catch (e) { console.log('TILE-TAP-RETRY', label, e && e.message); }
        tapped = true;
        break;
      }
    }
    if (!tapped) return { page: pg, data: {}, tapped: false };
    await sleep(700);
    const rr = await waitForData(mini, (x, p) => p && p.path === pathExpect && ready(x, p), 16000, 'staff-page-' + label);
    return { page: rr.page, data: rr.data, tapped: true };
  };

  let res = await openViaQuick('岗位中心', 'pages/jobs/index', (x) => x.loading === false);
  check('staff 快捷入口打开岗位中心（API 200）',
    res.tapped && res.page && res.page.path === 'pages/jobs/index' && res.data.loading === false && !res.data.error && (res.data.jobs || []).length > 0 &&
    staffRequests.some((x) => x.path === '/api/app/v1/jobs' && x.status === 200),
    `path=${res.page && res.page.path} jobs=${(res.data.jobs || []).length} error="${res.data.error || ''}"`, errsSince(mark)); mark = consoleErrors.length;

  res = await openViaQuick('审批中心', 'pages/jobs/approvals/index', (x) => x.loading === false);
  check('staff 快捷入口打开审批中心（API 200）',
    res.tapped && res.page && res.page.path === 'pages/jobs/approvals/index' && res.data.loading === false && !res.data.error &&
    staffRequests.some((x) => x.path === '/api/app/v1/job-approvals' && x.status === 200),
    `path=${res.page && res.page.path} pending=${(res.data.pending || []).length} error="${res.data.error || ''}"`, errsSince(mark)); mark = consoleErrors.length;

  res = await openViaQuick('排班管理', 'pages/jobs/schedule/index', (x) => x.loading === false);
  check('staff 快捷入口打开岗位排班（API 200）',
    res.tapped && res.page && res.page.path === 'pages/jobs/schedule/index' && res.data.loading === false && !res.data.error &&
    staffRequests.some((x) => x.path === '/api/app/v1/job-shifts' && x.status === 200),
    `path=${res.page && res.page.path} shifts=${(res.data.shifts || []).length} error="${res.data.error || ''}"`, errsSince(mark)); mark = consoleErrors.length;

  res = await openViaQuick('执行记录', 'pages/jobs/reports/index', (x) => x.loading === false);
  check('staff 快捷入口打开执行记录（API 200）',
    res.tapped && res.page && res.page.path === 'pages/jobs/reports/index' && res.data.loading === false && !res.data.error &&
    staffRequests.some((x) => x.path === '/api/app/v1/job-sessions' && x.status === 200),
    `path=${res.page && res.page.path} sessions=${(res.data.sessions || []).length} error="${res.data.error || ''}"`, errsSince(mark)); mark = consoleErrors.length;

  res = await openViaQuick('技能市场', 'pages/skills/market/index', (x) => x.loading === false);
  check('staff 快捷入口打开技能市场（API 200）',
    res.tapped && res.page && res.page.path === 'pages/skills/market/index' && res.data.loading === false && !res.data.error && (res.data.catalog || []).length > 0 &&
    staffRequests.some((x) => x.path === '/api/app/v1/skill-market/catalog' && x.status === 200),
    `path=${res.page && res.page.path} catalog=${(res.data.catalog || []).length} error="${res.data.error || ''}"`, errsSince(mark)); mark = consoleErrors.length;

  res = await openViaQuick('服务台', 'pages/staff/index', (x) => x.loading === false && !!x.overview);
  check('staff 快捷入口打开服务台（API 200）',
    res.tapped && res.page && res.page.path === 'pages/staff/index' && res.data.loading === false && !res.data.denied && !!res.data.overview &&
    staffRequests.some((x) => x.path === '/api/app/v1/staff/overview' && x.status === 200),
    `path=${res.page && res.page.path} denied=${res.data.denied} org=${res.data.overview && res.data.overview.org && res.data.overview.org.name}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- H2) staff 首页完整工作台（rich 契约数据 / 立即开演 / 空态 / 502 / 404 降级） ----------
  await reconnectMini();
  staffHomeOverride = 'rich';
  runScheduleOverride = '';
  await inject(staff.token, staff.user);
  await safeReLaunch(mini, '/pages/home/index'); await sleep(800);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && x.mode === 'staff' && x.staffHomeLoading === false && !!x.staff && !x.staffHomeError, 20000, 'staff-home-rich');
  d = r.data; page = r.page; txt = await rootText(mini);
  const km = {};
  (d.staffKpis || []).forEach((k) => { km[k.key] = k.value; });
  check('顾问首页 rich KPI（8 项真实映射）',
    km.online === '1/2' && km.waiting === '2' && km.serving === '1' && km.appointments === '2' &&
    km.approvals === '2' && km.alerts === '2' && km.handoffs === '1' && km.turns === '12/5',
    JSON.stringify(km), errsSince(mark)); mark = consoleErrors.length;
  check('顾问首页 rich Hero（在岗/电量/充电/服务站/多设备）',
    d.staffOrgName === '浉河服务站（测试）' && (d.staffDevices || []).length === 2 && !!d.staffCurrentDevice &&
    d.staffCurrentDevice.dutyText === '在岗' && d.staffCurrentDevice.batteryText === '88%' && d.staffCurrentDevice.charging === false &&
    txt.indexOf('服务站顾问工作台') >= 0 && txt.indexOf('服务站顾问') >= 0 && d.staffCurrentDevice.onlineText === '在线',
    `org="${d.staffOrgName}" devices=${(d.staffDevices || []).length} current=${d.staffCurrentDevice && d.staffCurrentDevice.name}/${d.staffCurrentDevice && d.staffCurrentDevice.dutyText}/${d.staffCurrentDevice && d.staffCurrentDevice.batteryText}`, errsSince(mark)); mark = consoleErrors.length;
  check('顾问首页 rich 待办区（会话/审批/叫号/告警/转人工/预约）',
    txt.indexOf('前台接待员') >= 0 && txt.indexOf('2/5') >= 0 && txt.indexOf('大厅导览员') >= 0 && txt.indexOf('1/4') >= 0 &&
    txt.indexOf('机器人移动至大厅') >= 0 && txt.indexOf('播报政策内容') >= 0 &&
    txt.indexOf('A001') >= 0 && txt.indexOf('B002') >= 0 && txt.indexOf('C003') >= 0 &&
    txt.indexOf('设备电量偏低') >= 0 && txt.indexOf('用户请求人工协助') >= 0 &&
    txt.indexOf('张先生') >= 0 && txt.indexOf('10:00') >= 0 && txt.indexOf('李女士') >= 0,
    `hasSession=${txt.indexOf('前台接待员') >= 0} approvals=${txt.indexOf('机器人移动至大厅') >= 0} tickets=${txt.indexOf('A001') >= 0} alerts=${txt.indexOf('设备电量偏低') >= 0} handoff=${txt.indexOf('用户请求人工协助') >= 0} appts=${txt.indexOf('张先生') >= 0}`, errsSince(mark)); mark = consoleErrors.length;
  check('顾问首页 rich 节目单/设备/最近评价且敏感信息脱敏',
    txt.indexOf('迎宾接待') >= 0 && txt.indexOf('立即开演') >= 0 && txt.indexOf('云班长01') >= 0 &&
    txt.indexOf('4.5 分') >= 0 && txt.indexOf('8 条评价') >= 0 && txt.indexOf('138****1234') >= 0 &&
    txt.indexOf('13800001234') < 0 && txt.indexOf('13900005678') < 0 &&
    !/13800001234|13900005678/.test(JSON.stringify({ a: d.staffAppointments, r: d.staffRecentReviews })),
    `review=${txt.indexOf('4.5 分') >= 0}/${txt.indexOf('8 条评价') >= 0} masked=${txt.indexOf('138****1234') >= 0} rawLeak=${/13800001234|13900005678/.test(txt)}`, errsSince(mark)); mark = consoleErrors.length;
  // 立即开演成功
  const runBtn = await (async () => {
    const btns = await page.$$('button');
    for (const b of btns) { try { if ((await b.text()).indexOf('立即开演') >= 0) return b; } catch (e) { /* ignore */ } }
    return null;
  })();
  if (runBtn) await runBtn.tap();
  r = await waitForData(mini, (x) => x.staffRunBusy === 0 && x.staffActionNotice === '已提交开演' && scheduleRunCalls.length >= 1, 12000, 'staff-run-ok');
  check('顾问首页 立即开演成功（POST staff/schedules/:id/run）',
    !!runBtn && scheduleRunCalls.length >= 1 && scheduleRunCalls[0].id === 9001 && r.data.staffActionNotice === '已提交开演' && !r.data.staffActionError,
    `calls=${JSON.stringify(scheduleRunCalls)} notice="${r.data.staffActionNotice}" error="${r.data.staffActionError}"`, errsSince(mark)); mark = consoleErrors.length;
  // 立即开演失败 + 重试
  runScheduleOverride = '502';
  page = r.page;
  const runBtn2 = await (async () => {
    const btns = await page.$$('button');
    for (const b of btns) { try { if ((await b.text()).indexOf('立即开演') >= 0) return b; } catch (e) { /* ignore */ } }
    return null;
  })();
  if (runBtn2) await runBtn2.tap();
  r = await waitForData(mini, (x) => x.staffRunBusy === 0 && /开演失败（模拟 502）/.test(x.staffActionError || ''), 12000, 'staff-run-502');
  check('顾问首页 立即开演失败持久错误 + 重试入口',
    /开演失败（模拟 502）/.test(r.data.staffActionError || '') && /可重试/.test(r.data.staffActionError || '') && Number(r.data.staffRetryRunId) === 9001,
    `error="${r.data.staffActionError}" retryId=${r.data.staffRetryRunId}`, errsSince(mark)); mark = consoleErrors.length;
  runScheduleOverride = '';
  const retryAction = await (async () => {
    const p = await mini.currentPage();
    const links = await p.$$('.action-error .action-link');
    for (const l of links) { try { if ((await l.text()).indexOf('重试') >= 0) return l; } catch (e) { /* ignore */ } }
    return null;
  })();
  if (retryAction) await retryAction.tap();
  r = await waitForData(mini, (x) => x.staffRunBusy === 0 && x.staffActionNotice === '已提交开演' && !x.staffActionError && scheduleRunCalls.length >= 3, 12000, 'staff-run-retry');
  check('顾问首页 立即开演重试成功', scheduleRunCalls.length >= 3 && r.data.staffActionNotice === '已提交开演' && !r.data.staffActionError,
    `calls=${scheduleRunCalls.length} notice="${r.data.staffActionNotice}" error="${r.data.staffActionError}"`, errsSince(mark)); mark = consoleErrors.length;

  // 空态
  staffHomeOverride = 'empty';
  await safeReLaunch(mini, '/pages/home/index'); await sleep(800);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && x.mode === 'staff' && x.staffHomeLoading === false && !!x.staff && !x.staffHomeError, 20000, 'staff-home-empty');
  d = r.data; txt = await rootText(mini);
  const ke = {};
  (d.staffKpis || []).forEach((k) => { ke[k.key] = k.value; });
  check('顾问首页 空数据态（0/—，不伪造）',
    d.staffHomeSource === 'staff/home' && (d.staffDevices || []).length === 0 && d.staffSessions.length === 0 && d.staffApprovals.length === 0 &&
    d.staffTickets.length === 0 && d.staffAlerts.length === 0 && d.staffHandoffs.length === 0 && d.staffAppointments.length === 0 &&
    d.staffSchedules.length === 0 && d.staffRecentReviews.length === 0 &&
    ke.online === '0/0' && ke.waiting === '0' && ke.serving === '0' && ke.approvals === '0' && ke.turns === '0/0' &&
    d.staffReviewSummary.avgText === '暂无评分' &&
    ['当前没有进行中的岗位会话', '暂无待审批动作', '当前无人排队', '暂无待处理告警', '暂无待转人工工单', '今天还没有预约', '今天还没有排期', '本站还没有设备', '近 7 天暂无评价']
      .every((w) => txt.indexOf(w) >= 0),
    `kpis=${JSON.stringify(ke)} devices=${d.staffDevices.length} review="${d.staffReviewSummary.avgText}"`, errsSince(mark)); mark = consoleErrors.length;

  // 502 错误态 + 重试
  staffHomeOverride = '502';
  await safeReLaunch(mini, '/pages/home/index'); await sleep(800);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && x.mode === 'staff' && x.staffHomeLoading === false && !!x.staffHomeError && !x.staff, 20000, 'staff-home-502');
  txt = await rootText(mini);
  check('顾问首页 /staff/home 502 错误卡 + 重试入口',
    /顾问工作台服务暂不可用（模拟 502）/.test(r.data.staffHomeError || '') && txt.indexOf('顾问工作台暂不可用') >= 0 && txt.indexOf('重新加载') >= 0,
    `error="${r.data.staffHomeError}" errCard=${txt.indexOf('顾问工作台暂不可用') >= 0}`, errsSince(mark)); mark = consoleErrors.length;
  staffHomeOverride = '';
  const reloadBtn = await (async () => {
    const p = await mini.currentPage();
    const btns = await p.$$('button');
    for (const b of btns) { try { if ((await b.text()).indexOf('重新加载') >= 0) return b; } catch (e) { /* ignore */ } }
    return null;
  })();
  if (reloadBtn) await reloadBtn.tap();
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/home/index' && x.staffHomeLoading === false && !!x.staff && !x.staffHomeError, 20000, 'staff-home-retry');
  txt = await rootText(mini);
  check('顾问首页错误卡重试恢复', !r.data.staffHomeError && !!r.data.staff && txt.indexOf('服务站顾问工作台') >= 0 && txt.indexOf('工作台概览') >= 0,
    `error="${r.data.staffHomeError}" source=${r.data.staffHomeSource}`, errsSince(mark)); mark = consoleErrors.length;

  // 404 降级组合
  staffHomeOverride = '404';
  await safeReLaunch(mini, '/pages/home/index'); await sleep(800);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && x.mode === 'staff' && x.staffHomeLoading === false && !!x.staff && !x.staffHomeError, 22000, 'staff-home-fallback');
  d = r.data; txt = await rootText(mini);
  check('顾问首页 /staff/home 404 降级为现有接口组合（真实 200）',
    d.staffHomeSource === 'fallback' && (d.staffKpis || []).length === 8 && d.staffDevices.length >= 1 && typeof d.staffOrgName === 'string' && !!d.staffOrgName &&
    txt.indexOf('服务站顾问工作台') >= 0 && txt.indexOf('工作台概览') >= 0 &&
    staffRequests.some((x) => x.path === '/api/app/v1/staff/overview' && x.status === 200) &&
    staffRequests.some((x) => x.path === '/api/app/v1/jobs' && x.status === 200),
    `source=${d.staffHomeSource} kpis=${(d.staffKpis || []).length} devices=${(d.staffDevices || []).length} org="${d.staffOrgName}" calls=${staffRequests.map((x) => x.path + ':' + x.status).join(',')}`, errsSince(mark)); mark = consoleErrors.length;
  staffHomeOverride = '';

  // ---------- I) staff 我的 ----------
  await safeReLaunch(mini, '/pages/mine/index'); await sleep(900);
  r = await waitForData(mini, (x, p) => p && p.path === 'pages/mine/index' && x.loading === false && !!x.user, 18000, 'staff-mine');
  d = r.data; page = r.page; txt = await rootText(mini);
  const hasJobsQuick = await hasEl(page, '#mine-jobs-quick');
  const hasMineJobs = await hasEl(page, '#mine-jobs');
  const hasMineSkills = await hasEl(page, '#mine-skills');
  check('staff 我的：服务站顾问工作台概览 + 快捷入口 + 身份标签',
    d.isStaff === true && d.identityLabel === '服务站顾问' && /服务站顾问工作台/.test(d.roleSub || '') && d.profileRole === '服务站顾问' &&
    hasJobsQuick && hasMineJobs && hasMineSkills &&
    txt.indexOf('服务站顾问工作台') >= 0 && !/员工视角|服务站员工/.test(txt) &&
    ['岗位中心', '审批中心', '岗位排班', '执行记录', '技能市场', '服务台'].every((w) => txt.indexOf(w) >= 0),
    `isStaff=${d.isStaff} identity="${d.identityLabel}" roleSub="${d.roleSub}" jobsQuick=${hasJobsQuick} mineJobs=${hasMineJobs} mineSkills=${hasMineSkills}`, errsSince(mark)); mark = consoleErrors.length;

  check('staff API 全程 200（关键 endpoint 均命中）',
    ['/api/app/v1/jobs', '/api/app/v1/job-approvals', '/api/app/v1/job-shifts', '/api/app/v1/job-sessions', '/api/app/v1/skill-market/catalog', '/api/app/v1/staff/overview']
      .every((p) => staffRequests.some((x) => x.path === p && x.status === 200)),
    staffRequests.map((x) => `${x.path}:${x.status}`).slice(-12).join(' '));
  check('全流程 console error 0', consoleErrors.length === 0, `total=${consoleErrors.length}${consoleErrors[0] ? ' first=' + consoleErrors[0] : ''}`);

  const evidence = {
    at: new Date().toISOString(),
    tempDevice: { id: tempDeviceId, sn: tempDeviceSn, name: tempDeviceName },
    users: { owner: owner.user.id, staff: staff.user.id, staffOrgId: 1 },
    proxyPort: port,
    note: '本地代理按新契约：普通用户 token 访问 jobs/job-*/skill-market/staff 返回 403 staff_only；staff token 转发真实 8801 返回 200。UI 全部使用临时设备，未触碰主设备 #1，未写入任何真实业务数据。',
    auditMatrix: AUDIT_MATRIX,
    entryInventory: [
      { id: '#home-jobs', before: '普通用户 mode!==visitor 可见', after: '普通用户移除；仅 staff 首页 #home-staff-quick 岗位中心入口' },
      { id: '#mine-jobs-quick', before: 'relation!==visitor 可见', after: '仅 staff 我的工作台快捷入口可见' },
      { id: '#mine-jobs', before: '“我的内容”始终可见', after: '仅 staff 可见' },
      { id: '#mine-skills', before: '“我的内容”始终可见', after: '仅 staff 可见' },
      { id: '我的服务瓦片“岗位中心”', before: 'relation!==visitor 可见', after: '移除（staff 由工作台快捷入口替代）' },
      { id: '控制页“岗位工作台另有急停”', before: '普通用户可见', after: '改为“停止当前语音/动作、一键全停（语音/动作/音乐）”' },
      { id: 'services staff-only 页面守卫', before: '无守卫', after: 'onLoad guardStaffPage(this) 页内 .guard-overlay（仅服务站顾问可用/无权访问/返回首页）；onShow/下拉 isStaffNow' },
      { id: 'staff 首页快捷入口', before: '无岗位快捷入口/仅基础概览', after: '#home-staff-quick 12 模块：岗位中心/审批中心/排班管理/执行记录/技能市场/服务台/取号叫号/预约窗口/评价看板/设备运维/发放绑定码/家人访客' },
      { id: 'staff 首页工作台', before: '仅基础概览/节目单/设备', after: 'Hero（服务站/顾问/设备状态/多设备切换）+ 8 KPI + 12 模块 + 今日待办实时（岗位会话/审批/叫号/告警/转人工/预约）+ 今日节目单（立即开演）+ 本站设备 + 最近评价（脱敏）；staff/home 404 降级组合；15s 静默刷新；加载骨架/空态/错误卡+重试' },
      { id: 'staff 我的', before: '员工视角概览在资料下方', after: '首屏服务站顾问工作台概览+快捷入口，标题/身份“服务站顾问”' },
    ],
    staffHomeContract: {
      endpoint: 'GET /api/app/v1/staff/home',
      fallback: '404/405/501 → staffOverview + staffAppointments + staffReviews + jobs + jobSessions + jobApprovals',
      kpis: ['在线设备', '待取号/排队', '进行中服务', '今日预约', '待审批', '待处理告警', '转人工', '今日对话/办结'],
      modules: ['岗位中心', '审批中心', '排班管理', '执行记录', '技能市场', '服务台', '取号叫号', '预约窗口', '评价看板', '设备运维', '发放绑定码', '家人访客'],
      staffHomeCalls,
      scheduleRunCalls,
    },
    api403Response: proxy403,
    guardResults,
    ordinaryStaffRequests,
    staffRequests,
    results,
    consoleErrors,
    screenshots: [],
    cleanup: null,
  };
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  // ---------- J) 截图（独立连接 + 冷却） ----------
  const shots = [
    { file: 'jobs-ia-ordinary-home.png', who: 'owner', page: '/pages/home/index' },
    { file: 'jobs-ia-ordinary-mine.png', who: 'owner', page: '/pages/mine/index' },
    { file: 'jobs-ia-forbidden.png', who: 'owner', page: '/pages/home/index', forbidden: true },
    { file: 'jobs-ia-staff-console.png', who: 'staff', page: '/pages/home/index', rich: false },
    { file: 'jobs-staff-home.png', who: 'staff', page: '/pages/home/index', rich: true },
    { file: 'jobs-staff-home-todos.png', who: 'staff', page: '/pages/home/index', rich: true, scrollSel: '#home-staff-todos' },
  ];
  const shotResults = [];
  let lastShot = 0;
  for (const s of shots) {
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt += 1) {
      const gap = Date.now() - lastShot;
      if (lastShot && gap < 8500) await sleep(8500 - gap);
      if (attempt) await sleep(8500);
      staffHomeOverride = s.rich ? 'rich' : '';
      runScheduleOverride = '';
      const who = s.who === 'staff' ? staff : owner;
      const m2 = await automator.connect({ wsEndpoint: WS });
      m2.on('console', (m) => { if (m && m.type === 'error') consoleErrors.push('SHOT ' + String((m.args || []).join(' ')).slice(0, 180)); });
      try {
        await m2.callWxMethod('setStorageSync', 'apiBase', proxyBase);
        await m2.callWxMethod('setStorageSync', 'appToken', who.token);
        await m2.callWxMethod('setStorageSync', 'appUser', who.user || null);
        await m2.callWxMethod('setStorageSync', 'deviceId', tempDeviceId);
        await m2.evaluate(function () {
          const app = getApp();
          app.globalData.user = wx.getStorageSync('appUser') || null;
          app.globalData.deviceId = Number(wx.getStorageSync('deviceId')) || 0;
          return true;
        });
        await m2.reLaunch(s.page);
        if (s.forbidden) {
          await waitForData(m2, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && !!x.user, 16000, 'shot-home');
          await fireNavigate(m2, '/pages/jobs/index');
          await waitForData(m2, (x, p) => p && p.path === 'pages/jobs/index' && x.forbidden === true, 10000, 'shot-forbidden');
          await sleep(500);
        } else if (who === staff) {
          await waitForData(m2, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && x.mode === 'staff' && x.staffHomeLoading === false && !!x.staff && !x.staffHomeError, 20000, 'shot-staff');
          await sleep(600);
        } else if (s.page === '/pages/mine/index') {
          await waitForData(m2, (x, p) => p && p.path === 'pages/mine/index' && x.loading === false && !!x.user, 16000, 'shot-owner-mine');
          await sleep(600);
        } else {
          await waitForData(m2, (x, p) => p && p.path === 'pages/home/index' && x.loading === false && !!x.user, 16000, 'shot-owner-home');
          await sleep(600);
        }
        if (s.scrollSel) {
          try { await m2.callWxMethod('pageScrollTo', { selector: s.scrollSel, duration: 0 }); await sleep(700); } catch (e) { /* ignore */ }
        } else {
          try { await m2.callWxMethod('pageScrollTo', { scrollTop: 0, duration: 0 }); await sleep(300); } catch (e) { /* ignore */ }
        }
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
  staffHomeOverride = '';
  runScheduleOverride = '';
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
  console.error('ia role test error:', e && e.message ? e.message : e);
  try { server.close(); } catch (x) { /* ignore */ }
  try { cleanupPrecise(); } catch (x) { /* ignore */ }
  process.exit(2);
});
