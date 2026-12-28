#!/usr/bin/env node
// C9 异常态全量走查：本地代理（转发 8801，可拦截模拟异常）+ 开发者工具 develop。
// 覆盖：接口 502、充电/低电预检拒绝、摄像头 503、审批超时/拒绝/取消、急停/接管只读/暂停、
// 空岗位/空班次/空记录/空审批、详情启动失败；不改后端/机器人真实状态，全部异常由本地代理拦截。
const fs = require('fs');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');

const REAL_BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = path.join(SHOTS, 'jobs-edge-evidence.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const matrix = [];
function check(category, pageName, name, ok, detail, consoleErrs) {
  const errs = consoleErrs || [];
  results.push({ category, page: pageName, name, ok, detail: detail || '', consoleErrors: errs });
  matrix.push({ category, page: pageName, item: name, result: ok ? 'PASS' : 'FAIL', detail: detail || '', consoleError: errs.length });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${category}] ${pageName} · ${name}${detail ? '  — ' + detail : ''}${errs.length ? '  · consoleError=' + errs[0] : ''}`);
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
async function elementTexts(page, selector) {
  const els = await page.$$(selector);
  const out = [];
  for (const el of els) {
    try { out.push(await el.text()); } catch (e) { /* ignore */ }
  }
  return out;
}

// ---------------- 本地拦截代理 ----------------
let mode = 'proxy';
let edgeStage = 1;
let failPoll = false;
let decideCalls = 0;
const fxNow = Date.now();
const EVT = (seq, type, payload) => ({ id: seq, seq, type, payload, created_at: Date.now() });

function baseSession(id, extra) {
  return Object.assign({
    id, job_id: 2, job_version: 1, device_id: 1, app_user_id: null, status: 'running',
    goal: '异常态走查会话', params: { area: '大厅', mock: true },
    started_at: fxNow - 12000, ended_at: null, last_heartbeat_at: fxNow, resume_count: 0,
    error: '', parent_session_id: null, steps: [], approvals: [], toolCalls: [],
  }, extra || {});
}
function approvalRow(id, status, extra) {
  return Object.assign({
    id, session_id: 'edge-approval-session', risk_level: 'high',
    title: { pending: '过期待审批（本地倒计时超时）', approved: '已同意示例', rejected: '被拒绝示例', expired: '超时示例', cancelled: '已取消示例' }[status],
    detail: { pending: '该审批已过期，服务端置过期前前端应禁用操作', approved: '备注：同意', rejected: '备注：拒绝', expired: '审批超时，默认拒绝', cancelled: '会话取消，审批作废' }[status],
    status, requested_at: fxNow - 70000, expires_at: status === 'pending' ? fxNow - 5000 : fxNow - 1000,
    decided_at: status === 'pending' ? null : fxNow - 5000,
    decided_by: { pending: '', approved: 'app:1', rejected: 'app:1', expired: 'auto:timeout', cancelled: '' }[status],
    decision_note: { pending: '', approved: '同意', rejected: '拒绝测试', expired: '审批超时', cancelled: '' }[status],
  }, extra || {});
}
function handledRows() {
  return [
    approvalRow('ap-approved', 'approved'),
    approvalRow('ap-rejected', 'rejected'),
    approvalRow('ap-expired', 'expired'),
    approvalRow('ap-cancelled', 'cancelled'),
  ];
}

function handleEdgeSessionFixture(pathname, method, u) {
  const m = /^\/api\/app\/v1\/job-sessions\/(edge-[^/]+)(?:\/(events))?$/.exec(pathname);
  if (!m) return null;
  const id = m[1];
  const isEvents = m[2] === 'events';
  if (id === 'edge-charge') {
    const stage1 = [
      EVT(1, 'status', { status: 'running' }),
      EVT(2, 'step', { seq: 1, kind: 'observe', title: '检查机器人状态', status: 'done' }),
      EVT(3, 'step', { seq: 4, kind: 'act', title: '移动巡检', status: 'running' }),
      EVT(4, 'error', { tool: 'move', toolCallId: 'tc-charge-1', ok: false, error: '机器人正在充电，已跳过移动', code: 'charging' }),
      EVT(5, 'step', { seq: 4, kind: 'act', title: '移动巡检', status: 'retrying' }),
    ];
    const stage2 = [
      EVT(6, 'step', { seq: 4, kind: 'act', title: '移动巡检', status: 'failed', error: '机器人正在充电，已跳过移动' }),
      EVT(7, 'error', { error: '机器人正在充电，已跳过移动', code: 'charging' }),
    ];
    if (isEvents) {
      const since = Number(u.searchParams.get('since') || 0);
      const all = edgeStage >= 2 ? stage1.concat(stage2) : stage1;
      return { ok: true, events: all.filter((e) => e.seq > since) };
    }
    if (edgeStage >= 2) {
      return { ok: true, session: baseSession(id, {
        status: 'failed', error: '机器人正在充电，已跳过移动', ended_at: fxNow,
        steps: [{ seq: 1, kind: 'observe', title: '检查机器人状态', status: 'done' }, { seq: 4, kind: 'act', title: '移动巡检', status: 'failed', error: '机器人正在充电，已跳过移动' }],
      }) };
    }
    return { ok: true, session: baseSession(id, { steps: [{ seq: 1, kind: 'observe', title: '检查机器人状态', status: 'done' }] }) };
  }
  if (id === 'edge-lowbat') {
    if (isEvents) return { ok: true, events: [] };
    return { ok: true, session: baseSession(id, {
      status: 'failed', error: '电量过低（15%），已跳过移动', ended_at: fxNow,
      steps: [{ seq: 1, kind: 'observe', title: '检查机器人状态', status: 'done' }, { seq: 4, kind: 'act', title: '移动巡检', status: 'failed', error: '电量过低（15%），已跳过移动' }],
    }) };
  }
  if (id === 'edge-camera') {
    if (isEvents) {
      const since = Number(u.searchParams.get('since') || 0);
      const evs = [EVT(1, 'status', { status: 'running' }), EVT(2, 'step', { seq: 1, kind: 'observe', title: '检查机器人状态', status: 'running' })];
      return { ok: true, events: evs.filter((e) => e.seq > since) };
    }
    return { ok: true, session: baseSession(id, { goal: '摄像头异常走查', steps: [] }) };
  }
  if (id === 'edge-timeout') {
    const stage1 = [
      EVT(1, 'status', { status: 'waiting_approval' }),
      EVT(2, 'step', { seq: 6, kind: 'approval', title: '通知工作人员', status: 'running' }),
      EVT(3, 'approval', { approvalId: 'ap-edge-timeout', id: 'ap-edge-timeout', status: 'pending', title: '通知工作人员' }),
    ];
    const stage2 = [
      EVT(4, 'approval', { approvalId: 'ap-edge-timeout', id: 'ap-edge-timeout', status: 'expired' }),
      EVT(5, 'error', { error: '审批超时', code: 'approval_timeout' }),
    ];
    if (isEvents) {
      const since = Number(u.searchParams.get('since') || 0);
      const all = edgeStage >= 2 ? stage1.concat(stage2) : stage1;
      return { ok: true, events: all.filter((e) => e.seq > since) };
    }
    if (edgeStage >= 2) {
      return { ok: true, session: baseSession(id, {
        status: 'failed', error: '审批超时', ended_at: fxNow,
        approvals: [approvalRow('ap-edge-timeout', 'expired')],
        steps: [{ seq: 6, kind: 'approval', title: '通知工作人员', status: 'failed', error: '审批超时' }],
      }) };
    }
    return { ok: true, session: baseSession(id, {
      status: 'waiting_approval',
      approvals: [approvalRow('ap-edge-timeout', 'pending')],
      steps: [{ seq: 6, kind: 'approval', title: '通知工作人员', status: 'running' }],
    }) };
  }
  if (id === 'edge-rejected') {
    if (isEvents) return { ok: true, events: [] };
    return { ok: true, session: baseSession(id, {
      status: 'failed', error: '审批被拒绝', ended_at: fxNow,
      approvals: [approvalRow('ap-edge-rejected', 'rejected')],
      steps: [{ seq: 6, kind: 'approval', title: '通知工作人员', status: 'failed', error: '审批被拒绝' }],
    }) };
  }
  if (id === 'edge-abort') {
    if (isEvents) return { ok: true, events: [] };
    return { ok: true, session: baseSession(id, {
      status: 'aborted', error: '', ended_at: fxNow,
      steps: [{ seq: 1, kind: 'observe', title: '检查机器人状态', status: 'done' }],
    }) };
  }
  if (id === 'edge-paused') {
    if (isEvents) return { ok: true, events: [] };
    return { ok: true, session: baseSession(id, {
      status: 'paused', error: '',
      steps: [{ seq: 1, kind: 'observe', title: '检查机器人状态', status: 'done' }],
    }) };
  }
  if (id === 'edge-poll') {
    if (isEvents) {
      if (failPoll) return { __status: 502, __body: { ok: false, error: '事件服务暂不可用（模拟 502）' } };
      const since = Number(u.searchParams.get('since') || 0);
      return { ok: true, events: since < 1 ? [EVT(1, 'status', { status: 'running' })] : [] };
    }
    return { ok: true, session: baseSession(id, {
      status: 'running', steps: [{ seq: 1, kind: 'observe', title: '检查机器人状态', status: 'running' }],
    }) };
  }
  if (id === 'edge-missing') return { __status: 404, __body: { ok: false, error: '会话不存在或无权访问' } };
  return null;
}

const server = http.createServer((req, res) => {
  const rawChunks = [];
  req.on('data', (c) => rawChunks.push(c));
  req.on('end', async () => {
    const raw = Buffer.concat(rawChunks).toString('utf8');
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;
    const method = req.method || 'GET';
    const sendJson = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };
    try {
      if (p.indexOf('/api/app/v1/') === 0) {
        if (mode === 'offline502') { sendJson(502, { ok: false, error: '网关异常（模拟 502）' }); return; }
        if (mode === 'empty-all') {
          if (p === '/api/app/v1/jobs' && method === 'GET') { sendJson(200, { ok: true, jobs: [] }); return; }
          if (p === '/api/app/v1/job-sessions' && method === 'GET') { sendJson(200, { ok: true, sessions: [] }); return; }
          if (p === '/api/app/v1/job-approvals' && method === 'GET') { sendJson(200, { ok: true, approvals: [] }); return; }
          if (p === '/api/app/v1/job-shifts' && method === 'GET') { sendJson(200, { ok: true, shifts: [] }); return; }
          if (p === '/api/app/v1/devices' && method === 'GET') { sendJson(200, { ok: true, devices: [{ id: 1, name: '云班长01', online: true }] }); return; }
        }
        if (mode === 'approvals-edge') {
          if (p === '/api/app/v1/job-approvals' && method === 'GET') {
            const st = u.searchParams.get('status') || '';
            const rows = st === 'pending' ? [approvalRow('ap-pending-expired', 'pending')]
              : st ? handledRows().filter((r) => r.status === st) : handledRows().concat([approvalRow('ap-pending-expired', 'pending')]);
            sendJson(200, { ok: true, approvals: rows });
            return;
          }
          const dm = /^\/api\/app\/v1\/job-approvals\/([^/]+)\/decide$/.exec(p);
          if (dm && method === 'POST') { decideCalls += 1; sendJson(200, { ok: true, approval: { id: dm[1], status: 'approved' } }); return; }
        }
        if (mode === 'edge-camera' && /\/vision\/snapshot$/.test(p)) {
          sendJson(503, { ok: false, error: '摄像头暂未出帧，请确认未被占用或遮挡' });
          return;
        }
        if (mode === 'fail-start' && /^\/api\/app\/v1\/jobs\/[^/]+\/start$/.test(p) && method === 'POST') {
          sendJson(502, { ok: false, error: '设备离线，无法启动（模拟 502）' });
          return;
        }
        const fx = handleEdgeSessionFixture(p, method, u);
        if (fx) {
          if (fx.__status) { sendJson(fx.__status, fx.__body); return; }
          sendJson(200, fx);
          return;
        }
      }
      // 默认转发到真实 8801（不修改后端数据；仅 GET/既有只读/必要页面调用）
      const headers = {};
      if (req.headers.authorization) headers.Authorization = req.headers.authorization;
      if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
      if (req.headers['x-job-develop']) headers['x-job-develop'] = req.headers['x-job-develop'];
      const fr = await fetch(REAL_BASE + req.url, {
        method, headers,
        body: ['GET', 'HEAD'].includes(method) ? undefined : raw,
      });
      const buf = Buffer.from(await fr.arrayBuffer());
      res.writeHead(fr.status, { 'Content-Type': fr.headers.get('content-type') || 'application/json' });
      res.end(buf);
    } catch (e) {
      sendJson(502, { ok: false, error: '代理转发失败：' + e.message });
    }
  });
});

async function apiReal(token, method, p, data) {
  const r = await fetch(REAL_BASE + p, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  return r.json().catch(() => ({}));
}
async function authSetup() {
  const login = await fetch(REAL_BASE + '/api/app/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid: 'miniapp_jobs_owner', nickname: '岗位联调', consent: true }),
  }).then((r) => r.json());
  const token = login.token;
  let devices = (await apiReal(token, 'GET', '/api/app/v1/devices')).devices || [];
  if (!devices.length) {
    const db = dbOpen();
    const dev = db.prepare('SELECT id FROM devices WHERE deleted = 0 ORDER BY id LIMIT 1').get();
    const ex = db.prepare('SELECT id FROM app_device_members WHERE user_id = ? AND device_id = ?').get(login.user.id, dev.id);
    if (!ex) db.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(login.user.id, dev.id, 'owner', null, Date.now());
    db.close();
    devices = (await apiReal(token, 'GET', '/api/app/v1/devices')).devices || [];
  }
  if (!devices.length) throw new Error('测试账号无设备');
  return { token, user: login.user, device: devices[0] };
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const proxyBase = 'http://127.0.0.1:' + port;
  console.log('proxy', proxyBase, '→', REAL_BASE);
  const auth = await authSetup();
  check('setup', 'setup', '测试账号与代理', true, 'user=' + auth.user.id + ' device=' + auth.device.id + ' proxyPort=' + port);

  const mini = await automator.connect({ wsEndpoint: WS });
  const consoleErrors = [];
  mini.on('console', (m) => { if (m && m.type === 'error') consoleErrors.push(String((m.args || []).join(' ')).slice(0, 200)); });
  mini.on('exception', (m) => consoleErrors.push('EXCEPTION ' + JSON.stringify(m).slice(0, 200)));
  await mini.callWxMethod('setStorageSync', 'apiBase', proxyBase);
  await mini.callWxMethod('setStorageSync', 'appToken', auth.token);
  await mini.callWxMethod('setStorageSync', 'appUser', auth.user || null);
  await mini.callWxMethod('setStorageSync', 'deviceId', auth.device.id);
  const openPage = async (url, wait) => {
    await mini.reLaunch('/pages/home/index'); await sleep(750);
    await mini.reLaunch(url); await sleep(wait);
    const page = await mini.currentPage();
    return { page, data: await dataOf(page) };
  };
  const errsSince = (n) => consoleErrors.slice(n);

  // ---------- ① 接口失败/离线（502） ----------
  mode = 'offline502';
  let mark = consoleErrors.length;
  let r = await openPage('/pages/jobs/index', 3200);
  check('①接口失败', '岗位中心', '502 错误卡 + 重试', r.data.loading === false && !!r.data.error && /模拟 502/.test(r.data.error || ''), `error="${r.data.error}"`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/detail/index?code=receptionist', 3600);
  check('①接口失败', '详情页', '502 错误卡', r.data.loading === false && !!r.data.error && !r.data.job, `error="${r.data.error}"`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/session/index?id=edge-offline', 3400);
  check('①接口失败', '工作台', '会话加载 502 错误卡', r.data.loading === false && !!r.data.error && /模拟 502/.test(r.data.error || ''), `error="${r.data.error}"`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/approvals/index', 3000);
  check('①接口失败', '审批中心', '502 错误卡 + 重试', r.data.loading === false && !!r.data.error && /模拟 502/.test(r.data.error || ''), `error="${r.data.error}"`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/reports/index', 3000);
  check('①接口失败', '执行记录', '502 错误卡 + 重试', r.data.loading === false && !!r.data.error && /模拟 502/.test(r.data.error || ''), `error="${r.data.error}"`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/schedule/index', 3600);
  check('①接口失败', '排班', '502 错误卡 + 重试', r.data.loading === false && !!r.data.error && /模拟 502/.test(r.data.error || ''), `error="${r.data.error}"`, errsSince(mark));

  // ---------- ③ 摄像头 503 ----------
  mode = 'edge-camera'; mark = consoleErrors.length;
  r = await openPage('/pages/jobs/session/index?id=edge-camera', 4200);
  check('③摄像头异常', '工作台', '画面默认关闭', r.data.loading === false && r.data.frameOn === false, `frameOn=${r.data.frameOn}`, errsSince(mark)); mark = consoleErrors.length;
  let frameBtn = await r.page.$('.frame-empty .btn');
  if (!frameBtn) frameBtn = await r.page.$('.frame-empty button');
  if (frameBtn) await frameBtn.tap();
  await sleep(1500);
  let p = await mini.currentPage(); let d = await dataOf(p);
  check('③摄像头异常', '工作台', '503 摄像头遮挡/未出帧文案', d.frameOn === true && !d.framePath && d.frameError === '摄像头暂未出帧，请确认未被占用或遮挡',
    `frameOn=${d.frameOn} framePath=${!!d.framePath} frameError="${d.frameError}"`, errsSince(mark));

  // ---------- ② 充电/低电预检拒绝 ----------
  mode = 'proxy'; edgeStage = 1; mark = consoleErrors.length;
  r = await openPage('/pages/jobs/session/index?id=edge-charge', 4200);
  const step4a = (r.data.steps || []).find((s) => s.seq === 4);
  const toolMoveA = (r.data.tools || []).find((t) => t.tool === 'move');
  check('②充电预检', '工作台', '工具失败+重试中不误判 failed', r.data.status === 'running' && !!step4a && step4a.status === 'retrying' && !!toolMoveA && toolMoveA.status === 'failed' && /机器人正在充电，已跳过移动/.test(toolMoveA.error || ''),
    `status=${r.data.status} step4=${step4a && step4a.status} tool=${toolMoveA && toolMoveA.status}/${toolMoveA && toolMoveA.error}`, errsSince(mark)); mark = consoleErrors.length;
  edgeStage = 2;
  await sleep(3200);
  p = await mini.currentPage(); d = await dataOf(p);
  const step4b = (d.steps || []).find((s) => s.seq === 4);
  check('②充电预检', '工作台', '最终失败原因与步骤错误展示', d.status === 'failed' && d.readOnly === true && /机器人正在充电，已跳过移动/.test((d.session && d.session.error) || '') && !!step4b && step4b.status === 'failed' && /充电/.test(step4b.error || ''),
    `status=${d.status} error="${d.session && d.session.error}" stepError="${step4b && step4b.error}"`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/session/index?id=edge-lowbat', 3600);
  const step4c = (r.data.steps || []).find((s) => s.seq === 4);
  check('②低电预检', '工作台', '低电拒绝文案展示', r.data.status === 'failed' && r.data.readOnly === true && /电量过低（15%），已跳过移动/.test((r.data.session && r.data.session.error) || '') && !!step4c && /电量过低/.test(step4c.error || ''),
    `error="${r.data.session && r.data.session.error}" stepError="${step4c && step4c.error}"`, errsSince(mark));

  // ---------- ④ 审批超时/拒绝/取消 ----------
  mode = 'proxy'; edgeStage = 1; mark = consoleErrors.length;
  r = await openPage('/pages/jobs/session/index?id=edge-timeout', 4200);
  check('④审批超时', '工作台', '待审批展示', r.data.status === 'waiting_approval' && !!r.data.pendingApproval, `status=${r.data.status} pending=${r.data.pendingApproval && r.data.pendingApproval.title}`, errsSince(mark)); mark = consoleErrors.length;
  edgeStage = 2;
  await sleep(3200);
  p = await mini.currentPage(); d = await dataOf(p);
  check('④审批超时', '工作台', '超时后 failed+只读+原因', d.status === 'failed' && d.readOnly === true && !d.pendingApproval && /审批超时/.test((d.session && d.session.error) || ''),
    `status=${d.status} pending=${!!d.pendingApproval} error="${d.session && d.session.error}"`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/session/index?id=edge-rejected', 3600);
  check('④审批被拒绝', '工作台', '拒绝后 failed+原因', r.data.status === 'failed' && /审批被拒绝/.test((r.data.session && r.data.session.error) || ''), `error="${r.data.session && r.data.session.error}"`, errsSince(mark)); mark = consoleErrors.length;
  mode = 'approvals-edge'; decideCalls = 0;
  r = await openPage('/pages/jobs/approvals/index', 3600);
  const pend = (r.data.pending || [])[0];
  check('④审批超时', '审批中心', '本地过期倒计时+禁用操作', !!pend && pend.expired === true && /已超时/.test(pend.remainText || ''),
    `remainText="${pend && pend.remainText}" expired=${pend && pend.expired}`, errsSince(mark)); mark = consoleErrors.length;
  let pbtn = await r.page.$('.approval-card .btn-primary');
  if (pbtn) { try { await pbtn.tap(); } catch (e) { /* disabled */ } }
  await sleep(500);
  check('④审批超时', '审批中心', '过期审批按钮禁用不可提交', decideCalls === 0, `decideCalls=${decideCalls}`, errsSince(mark)); mark = consoleErrors.length;
  const segItems = await r.page.$$('.seg-item');
  if (segItems[1]) await segItems[1].tap();
  await sleep(2600);
  p = await mini.currentPage(); d = await dataOf(p);
  const hs = (d.handled || []).map((x) => x.status);
  const notes = (d.handled || []).map((x) => x.status + ':' + x.statusText);
  check('④审批已处理', '审批中心', '已拒绝/已超时/已取消/已同意记录展示', d.handledUnsupported === false && ['approved', 'rejected', 'expired', 'cancelled'].every((s) => hs.indexOf(s) >= 0) && (d.handled || []).some((x) => /拒绝测试/.test(x.decisionNote || '')),
    notes.join(' | '), errsSince(mark));

  // ---------- ⑤ 急停/接管只读态与暂停提示 ----------
  mode = 'proxy'; mark = consoleErrors.length;
  r = await openPage('/pages/jobs/session/index?id=edge-abort', 3600);
  const bannersAbort = (await elementTexts(r.page, '.banner')).join(' | ');
  check('⑤急停/取消', '工作台', '只读态与已停止提示', r.data.status === 'aborted' && r.data.readOnly === true && /已停止（急停\/取消）/.test(bannersAbort) && !(await r.page.$('.emergency-btn')),
    `status=${r.data.status} banner="${bannersAbort}"`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/session/index?id=edge-paused', 3600);
  const bannersPaused = (await elementTexts(r.page, '.banner')).join(' | ');
  const hasEmergency = !!(await r.page.$('.emergency-btn'));
  check('⑤人工接管/暂停', '工作台', '暂停提示与可恢复/接管按钮', r.data.status === 'paused' && r.data.readOnly === false && /会话已暂停/.test(bannersPaused) && hasEmergency,
    `status=${r.data.status} banner="${bannersPaused}" emergencyBtn=${hasEmergency}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- ① 工作台轮询中断 ----------
  mode = 'proxy'; failPoll = false;
  r = await openPage('/pages/jobs/session/index?id=edge-poll', 3600);
  check('①接口失败', '工作台', '轮询正常基线', r.data.status === 'running' && !r.data.pollError, `status=${r.data.status} pollError="${r.data.pollError}"`, errsSince(mark)); mark = consoleErrors.length;
  failPoll = true;
  await sleep(3300);
  p = await mini.currentPage(); d = await dataOf(p);
  check('①接口失败', '工作台', '轮询 502 显示重试提示且保留状态', /事件服务暂不可用（模拟 502）/.test(d.pollError || '') && d.status === 'running' && (d.steps || []).length > 0,
    `pollError="${d.pollError}" status=${d.status}`, errsSince(mark)); mark = consoleErrors.length;
  failPoll = false;
  await sleep(3200);
  p = await mini.currentPage(); d = await dataOf(p);
  check('①接口失败', '工作台', '轮询恢复后提示清除', !d.pollError && d.status === 'running', `pollError="${d.pollError}"`, errsSince(mark));

  // ---------- 详情启动失败（502） ----------
  mode = 'fail-start'; mark = consoleErrors.length;
  r = await openPage('/pages/jobs/detail/index?code=receptionist', 4200);
  const sBtn = (await r.page.$('.confirm-card .btn-primary')) || (await r.page.$('.confirm-card button'));
  if (sBtn) await sBtn.tap();
  await sleep(1500);
  p = await mini.currentPage(); d = await dataOf(p);
  check('①接口失败', '详情页', '启动失败持久错误提示', /设备离线，无法启动（模拟 502）/.test(d.startError || '') && d.starting === false,
    `startError="${d.startError}" starting=${d.starting}`, errsSince(mark));

  // ---------- ⑥ 空数据 / 无岗位 / 无班次 / 无记录 ----------
  mode = 'empty-all'; mark = consoleErrors.length;
  r = await openPage('/pages/jobs/index', 3400);
  check('⑥空数据', '岗位中心', '无岗位空态（非错误/非演示）', r.data.loading === false && !r.data.error && (r.data.jobs || []).length === 0 && r.data.demo === false,
    `jobs=${(r.data.jobs || []).length} error="${r.data.error}" demo=${r.data.demo}`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/detail/index?code=no_such_job', 3800);
  check('⑥空数据', '详情页', '岗位不存在错误态', r.data.loading === false && !r.data.job && /岗位不存在|已下线/.test(r.data.error || ''), `error="${r.data.error}"`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/session/index', 1200);
  check('⑥空数据', '工作台', '缺少会话编号错误态', r.data.loading === false && /缺少会话编号/.test(r.data.error || ''), `error="${r.data.error}"`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/session/index?id=edge-missing', 3400);
  check('⑥空数据', '工作台', '会话不存在错误态', r.data.loading === false && /会话不存在/.test(r.data.error || ''), `error="${r.data.error}"`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/approvals/index', 3200);
  check('⑥空数据', '审批中心', '无待审批空态', r.data.loading === false && !r.data.error && (r.data.pending || []).length === 0, `pending=${(r.data.pending || []).length}`, errsSince(mark)); mark = consoleErrors.length;
  const segs2 = await r.page.$$('.seg-item');
  if (segs2[1]) await segs2[1].tap();
  await sleep(2400);
  p = await mini.currentPage(); d = await dataOf(p);
  check('⑥空数据', '审批中心', '无处理记录空态', d.handledUnsupported === false && (d.handled || []).length === 0, `handled=${(d.handled || []).length} unsupported=${d.handledUnsupported}`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/reports/index', 3200);
  check('⑥空数据', '执行记录', '无记录空态', r.data.loading === false && !r.data.error && (r.data.sessions || []).length === 0 && (r.data.shown || []).length === 0, `sessions=${(r.data.sessions || []).length}`, errsSince(mark)); mark = consoleErrors.length;
  r = await openPage('/pages/jobs/schedule/index', 3800);
  check('⑥空数据', '排班', '无班次空态（日历+列表）', r.data.loading === false && !r.data.error && (r.data.shifts || []).length === 0 && /还没有已安排的班次/.test(r.data.monthEmptyText || '') && r.data.calendarTotal === 0,
    `shifts=${(r.data.shifts || []).length} monthEmpty="${r.data.monthEmptyText}"`, errsSince(mark));

  // 汇总 console error
  check('汇总', '全部页面', '全流程 console error 0', consoleErrors.length === 0, `total=${consoleErrors.length}${consoleErrors[0] ? ' first=' + consoleErrors[0] : ''}`);

  // 写证据（先写，截图后补 screenshots）
  const evidence = {
    at: new Date().toISOString(),
    proxyBase,
    backend: REAL_BASE,
    userId: auth.user.id,
    note: '异常状态通过本地拦截代理（转发 8801）模拟：502、充电/低电真实文案、摄像头 503、审批 expired/rejected/cancelled、急停/暂停会话 fixture；未修改机器人隐私/音量/后端/App。',
    matrix,
    results,
    consoleErrors,
    screenshots: [],
    cleanup: null,
  };
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  // ---------- 代表性截图（独立连接 + 冷却） ----------
  const shots = [
    { file: 'jobs-edge-offline.png', setup: () => { mode = 'offline502'; }, url: '/pages/jobs/index', wait: 3200, scroll: 0 },
    { file: 'jobs-edge-timeout.png', setup: () => { mode = 'proxy'; edgeStage = 2; }, url: '/pages/jobs/session/index?id=edge-timeout', wait: 4200, scroll: 0 },
    { file: 'jobs-edge-charge.png', setup: () => { mode = 'proxy'; edgeStage = 2; }, url: '/pages/jobs/session/index?id=edge-charge', wait: 4200, scroll: 0 },
    { file: 'jobs-edge-camera.png', setup: () => { mode = 'edge-camera'; }, url: '/pages/jobs/session/index?id=edge-camera', wait: 4200, scroll: 520, action: 'toggleFrame' },
    { file: 'jobs-edge-approvals.png', setup: () => { mode = 'approvals-edge'; }, url: '/pages/jobs/approvals/index', wait: 3400, scroll: 0, action: 'handledTab' },
    { file: 'jobs-edge-empty.png', setup: () => { mode = 'empty-all'; }, url: '/pages/jobs/index', wait: 3400, scroll: 0 },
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
        await m2.callWxMethod('setStorageSync', 'deviceId', auth.device.id);
        await m2.reLaunch('/pages/home/index'); await sleep(900);
        await m2.reLaunch(s.url); await sleep(s.wait);
        const pg = await m2.currentPage();
        if (s.action === 'toggleFrame') {
          let b = await pg.$('.frame-empty .btn');
          if (!b) b = await pg.$('.frame-empty button');
          if (b) await b.tap();
          await sleep(1500);
        } else if (s.action === 'handledTab') {
          const segs = await pg.$$('.seg-item');
          if (segs[1]) await segs[1].tap();
          await sleep(2500);
        }
        if (s.scroll) { try { await m2.pageScrollTo(s.scroll); await sleep(400); } catch (e) { /* ignore */ } }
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
    console.log(`${ok ? 'PASS' : 'FAIL'}  截图 ${s.file}`);
  }
  evidence.screenshots = shotResults;
  const failedShots = shotResults.filter((x) => !x.ok);
  results.push({ category: '截图', page: '代表页面', name: '异常态截图 6 张', ok: failedShots.length === 0, detail: shotResults.map((x) => x.file + ':' + (x.ok ? 'ok' : 'fail')).join(', '), consoleErrors: [] });

  // 清理测试账号（仅真实数据：测试用户/成员；fixture 与拦截全在内存/代理）
  try { server.close(); } catch (e) { /* ignore */ }
  const db = dbOpen();
  const uid = auth.user.id;
  const sessionsLeft = db.prepare('SELECT COUNT(*) n FROM job_sessions WHERE app_user_id = ?').get(uid).n;
  db.close();
  evidence.cleanup = { userId: uid, realSessionsCreated: sessionsLeft };
  evidence.results = results;
  evidence.matrix = matrix;
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));

  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('edge audit error:', e && e.message ? e.message : e); try { server.close(); } catch (x) { /* ignore */ } process.exit(2); });
