#!/usr/bin/env node
// 小程序 API 客户端验证：在 Node 中模拟 wx.request / storage，跑真实 8801 后端。
const path = require('path');

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const results = [];

const storage = {};
const appState = { globalData: { deviceId: 0, devices: [], user: null }, setUser(u) { this.globalData.user = u; }, setDevices(d) { this.globalData.devices = d; }, setDevice(id) { this.globalData.deviceId = id; } };

global.wx = {
  getStorageSync: (k) => storage[k],
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: (k) => { delete storage[k]; },
  request({ url, method = 'GET', data, header = {}, success, fail, timeout }) {
    const controller = new AbortController();
    const timer = timeout ? setTimeout(() => controller.abort(), timeout) : null;
    fetch(url, {
      method, headers: header, body: data === undefined ? undefined : JSON.stringify(data), signal: controller.signal,
    }).then(async (res) => {
      const text = await res.text();
      let body = {};
      try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
      success({ statusCode: res.status, data: body, header: res.headers });
    }).catch((e) => fail({ errMsg: e.message })).finally(() => { if (timer) clearTimeout(timer); });
  },
  showToast() {},
  reLaunch() {},
};
global.getApp = () => appState;
global.getCurrentPages = () => [{ route: 'pages/home/index' }];

const api = require(path.join(__dirname, '..', 'utils', 'api'));
const util = require(path.join(__dirname, '..', 'utils', 'util'));

function record(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

async function adminClient() {
  const login = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const csrf = (await login.json()).csrf;
  return { cookie, csrf };
}

async function main() {
  api.setBase(BASE);
  const cfg = await api.authConfig();
  record('客户端读取登录配置', cfg.ok && typeof cfg.devMode === 'boolean', `devMode=${cfg.devMode}`);

  const dev = 'client_' + Date.now();
  const login = await api.autoLogin({ nickname: '客户端验证', consent: true });
  record('客户端开发登录并保存 token', !!login.token && api.getToken() === login.token);

  const admin = await adminClient();
  const issued = await fetch(BASE + '/api/devices/1/app-code', {
    method: 'POST',
    headers: { Cookie: admin.cookie, 'Content-Type': 'application/json', 'x-csrf-token': admin.csrf },
    body: JSON.stringify({ relation: 'owner', ttlSeconds: 600, note: 'verify-client' }),
  });
  const code = (await issued.json()).code.code;
  const bind = await api.bind(code);
  record('客户端绑定设备', bind.ok && bind.device.id === 1, bind.device && bind.device.name);
  appState.setDevices([bind.device]);
  appState.setDevice(bind.device.id);

  const me = await api.me();
  record('客户端读取资料与设备', me.ok && me.devices.length >= 1);

  const device = await api.device(1);
  record('客户端读取设备详情', device.ok && device.device.id === 1,
    `online=${device.device.online} battery=${device.device.battery}`);

  const actions = await api.actions(1);
  record('客户端读取动作库', actions.ok && actions.actions.length > 0, `${actions.actions.length} 项`);

  const expressions = await api.expressions(1, { pageSize: 6 });
  record('客户端读取表情库', expressions.ok && expressions.expressions.length > 0, `total=${expressions.total}`);

  const reminders = await api.reminders(1);
  record('客户端读取提醒', reminders.ok && Array.isArray(reminders.reminders));

  const sensor = await api.sensor(1);
  record('客户端读取传感器', sensor.ok && !!sensor.sensor, sensor.sensor ? sensor.sensor.posture_name : '');

  const members = await api.members(1);
  record('客户端读取成员', members.ok && Array.isArray(members.members), `${members.members.length} 人`);

  const invite = await api.createMemberCode(1, { relation: 'visitor', ttlSeconds: 1800, note: 'verify-client' });
  record('客户端生成访客码', invite.ok && /^\d{6}$/.test(invite.code.code), invite.code.code);

  const alerts = await api.alerts();
  record('客户端读取告警', alerts.ok && Array.isArray(alerts.alerts));

  const memories = await api.memories();
  record('客户端读取记忆', memories.ok && Array.isArray(memories.memories));

  if (process.env.CHAT === '1') {
    const chat = await api.turn(1, '服务站今天上班吗？', false);
    record('客户端对话链路', chat.ok && !!chat.reply, String(chat.reply || '').slice(0, 20));
  } else {
    console.log('SKIP  客户端对话（设置 CHAT=1 运行）');
  }

  await api.logout();
  record('客户端退出登录并清除 token', !api.getToken());

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
  cleanup();
}

function cleanup() {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(__dirname, '..', '..', 'wukong-console', 'data', 'console.db'));
    const where = "nickname LIKE '客户端验证%' OR nickname LIKE '验证用户%' OR nickname LIKE '对话测试%'";
    db.prepare('DELETE FROM app_device_members WHERE user_id IN (SELECT id FROM app_users WHERE ' + where + ')').run();
    db.prepare('DELETE FROM app_users WHERE ' + where).run();
    db.prepare("DELETE FROM app_bind_codes WHERE note LIKE 'verify%'").run();
    db.close();
    console.log('已清理客户端验证数据');
  } catch (e) {
    console.warn('清理失败：' + e.message);
  }
}

main().catch((e) => { console.error('verify client error:', e); process.exit(2); });
