#!/usr/bin/env node
// 岗位 P0 真实联调：本地 8801 + 固定开发账号，启动→事件→审批→完成。
// 不打印 token/密码；测试会话与账号在最终收尾时清理。
const fs = require('fs');
const path = require('path');

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const OPENID = 'miniapp_jobs_owner';
const results = [];

const storage = { devOpenid: OPENID };
const appState = {
  globalData: { deviceId: 0, devices: [], user: null },
  setUser(u) { this.globalData.user = u; },
  setDevices(d) { this.globalData.devices = d; },
  setDevice(id) { this.globalData.deviceId = id; },
};
global.wx = {
  getStorageSync: (k) => storage[k],
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: (k) => { delete storage[k]; },
  request({ url, method = 'GET', data, header = {}, success, fail, timeout }) {
    const controller = new AbortController();
    const timer = timeout ? setTimeout(() => controller.abort(), timeout) : null;
    fetch(url, { method, headers: header, body: data === undefined ? undefined : JSON.stringify(data), signal: controller.signal })
      .then(async (res) => {
        const text = await res.text();
        let body = {};
        try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
        success({ statusCode: res.status, data: body, header: res.headers });
      })
      .catch((e) => fail({ errMsg: e.message }))
      .finally(() => { if (timer) clearTimeout(timer); });
  },
  showToast() {},
  reLaunch() {},
};
global.getApp = () => appState;
global.getCurrentPages = () => [{ route: 'pages/home/index' }];

const api = require(path.join(__dirname, '..', 'utils', 'api'));

function log(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function autoLoginFixed() {
  api.setBase(BASE);
  const login = await api.autoLogin({ nickname: '岗位联调', consent: true });
  if (!login || !login.token || !login.user || !login.user.id) throw new Error('开发登录失败');
  return login.user;
}

async function ensureDevice() {
  const user = await autoLoginFixed();
  let devices = (await api.devices()).devices || [];
  if (!devices.length) {
    // 仅新增测试成员的设备授权；不修改现有账号。清理脚本按 user_id 精确删除。
    const { DatabaseSync } = require('node:sqlite');
    const dbPath = path.join(__dirname, '..', '..', 'wukong-console', 'data', 'console.db');
    const db = new DatabaseSync(dbPath);
    const device = db.prepare('SELECT id FROM devices WHERE deleted = 0 ORDER BY id LIMIT 1').get();
    if (!device) { db.close(); throw new Error('本地后台没有可用设备'); }
    const exists = db.prepare('SELECT id FROM app_device_members WHERE user_id = ? AND device_id = ?').get(user.id, device.id);
    if (!exists) {
      db.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)')
        .run(user.id, device.id, 'owner', null, Date.now());
    }
    db.close();
    devices = (await api.devices()).devices || [];
  }
  if (!devices.length) throw new Error('测试账号仍无设备');
  appState.setDevices(devices);
  appState.setDevice(devices[0].id);
  return devices[0];
}

async function main() {
  const device = await ensureDevice();
  log('开发账号可用并绑定设备', !!device.id, `device=${device.id}`);

  const jobs = (await api.jobs()).jobs || [];
  const job = jobs.find((j) => j.code === 'receptionist');
  log('岗位列表返回前台接待员', !!job, job ? `v${job.version}` : '');

  const started = await api.startJob('receptionist', device.id, { mock: true });
  const sessionId = started.session && started.session.id;
  log('启动岗位创建会话', !!sessionId, sessionId ? 'id=' + sessionId : '');

  let since = 0;
  let status = 'created';
  let steps = [];
  let tools = 0;
  let approvalsSeen = 0;
  let pendingApproval = null;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const events = (await api.jobEvents(sessionId, since)).events || [];
    for (const e of events) {
      if (e.seq > since) since = e.seq;
      const p = e.payload || {};
      if (e.type === 'status' && p.status) status = p.status;
      if (e.type === 'step') steps.push(p);
      if (e.type === 'tool') tools += 1;
      if (e.type === 'approval') {
        if (p.status === 'pending') {
          approvalsSeen += 1;
          status = 'waiting_approval';
          pendingApproval = p.approvalId || p.id || pendingApproval;
        } else {
          pendingApproval = null;
        }
      }
    }
    if (status === 'waiting_approval' && !pendingApproval) {
      const pending = (await api.jobApprovals('pending')).approvals || [];
      const ap = pending.find((a) => a.session_id === sessionId);
      if (ap) pendingApproval = ap.id;
    }
    if (status === 'waiting_approval' && pendingApproval) {
      const r = await api.decideApproval(pendingApproval, 'approved', 'e2e 同意');
      log('审批中心同意高风险动作', r.ok, 'approval=' + pendingApproval);
      fs.writeFileSync(path.join(__dirname, '..', 'screenshots', 'jobs-e2e-approval.json'),
        JSON.stringify({ approvalId: pendingApproval, sessionId }, null, 2));
      pendingApproval = null;
    }
    if (['completed', 'failed', 'aborted'].includes(status)) break;
    await sleep(1000);
  }

  const session = (await api.jobSession(sessionId)).session;
  log('会话到达终态', ['completed', 'failed', 'aborted'].includes(session.status), `${session.status}${session.error ? ' · ' + session.error : ''}`);
  log('步骤事件已持久化', steps.length > 0, `${steps.length} 条步骤事件`);
  log('工具调用已执行', tools > 0, `${tools} 次成功工具事件`);
  log('审批链路已触发', approvalsSeen > 0, `${approvalsSeen} 次待审批`);

  const artifacts = (await api.jobArtifacts(sessionId)).artifacts || [];
  log('证据接口可读', Array.isArray(artifacts), `${artifacts.length} 个证据`);

  const state = {
    sessionId, deviceId: device.id, userId: (storage.appUser && storage.appUser.id) || 0,
    status: session.status, approvalsSeen, tools, steps: steps.length,
    artifactCount: artifacts.length, at: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(__dirname, '..', 'screenshots', 'jobs-e2e-state.json'), JSON.stringify(state, null, 2));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('e2e error:', e && e.message ? e.message : e); process.exit(2); });
