#!/usr/bin/env node
// 小程序用户端 API 验证：登录、绑定码、成员隔离、设备读取、管理端权限
// 用法：node tools/verify-app-api.mjs [baseUrl]
// 可选：CHAT=1 追加一次真实对话（speak=false）

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const BASE = (process.argv[2] || process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WITH_CHAT = process.env.CHAT === '1';
const DEVICE_ID = Number(process.env.APP_DEVICE_ID || 1);
const results = [];

function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

async function req(path, { method = 'GET', token, cookie, csrf, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: res.status, data, headers: res.headers };
}

function cookieFrom(res) {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0];
}

async function main() {
  const devOpenid = `dev_test_${Date.now()}`;

  const anon = await req('/api/app/v1/devices');
  record('匿名访问用户端接口返回 401', anon.status === 401, `HTTP ${anon.status}`);

  const adminLogin = await req('/api/auth/login', {
    method: 'POST', body: { username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' },
  });
  record('管理员登录成功', adminLogin.status === 200 && adminLogin.data && adminLogin.data.user, `HTTP ${adminLogin.status}`);
  const adminCookie = cookieFrom(adminLogin);
  const me = await req('/api/auth/me', { cookie: adminCookie });
  const csrf = me.data && me.data.csrf;
  record('管理员会话可读取 CSRF', !!csrf);

  const appLogin = await req('/api/app/v1/auth/login', {
    method: 'POST', body: { devOpenid, nickname: '验证用户A', consent: true },
  });
  const tokenA = appLogin.data && appLogin.data.token;
  record('小程序开发登录成功', appLogin.status === 200 && !!tokenA && !!appLogin.data.user, `HTTP ${appLogin.status}`);
  record('开发模式标记正确', !!appLogin.data.devMode);

  const appMe = await req('/api/app/v1/me', { token: tokenA });
  record('读取本人资料', appMe.status === 200 && appMe.data.user && appMe.data.user.nickname === '验证用户A');

  const cfg = await req('/api/app/v1/auth/config');
  record('登录配置接口可用', cfg.status === 200 && typeof cfg.data.devMode === 'boolean', `devMode=${cfg.data.devMode}`);

  const appAdminAttempt = await req('/api/app-users', { token: tokenA });
  record('app token 不能访问管理接口', appAdminAttempt.status === 401 || appAdminAttempt.status === 403, `HTTP ${appAdminAttempt.status}`);

  const issued = await req(`/api/devices/${DEVICE_ID}/app-code`, {
    method: 'POST', cookie: adminCookie, csrf,
    body: { relation: 'owner', ttlSeconds: 600, note: 'verify' },
  });
  const code = issued.data && issued.data.code && issued.data.code.code;
  record('管理员生成绑定码', issued.status === 200 && /^\d{6}$/.test(code || ''), `code=${code || '-'} HTTP ${issued.status}`);

  const badBind = await req('/api/app/v1/bind', { method: 'POST', token: tokenA, body: { code: '000000' } });
  record('错误绑定码被拒绝', badBind.status === 401 || badBind.status === 429, `HTTP ${badBind.status}`);

  const bind = await req('/api/app/v1/bind', { method: 'POST', token: tokenA, body: { code } });
  record('用户绑定设备成功', bind.status === 200 && bind.data.device && bind.data.device.id === DEVICE_ID, `HTTP ${bind.status}`);

  const reuse = await req('/api/app/v1/bind', { method: 'POST', token: tokenA, body: { code } });
  record('绑定码一次性（重复使用被拒绝）', reuse.status === 401, `HTTP ${reuse.status}`);

  const devices = await req('/api/app/v1/devices', { token: tokenA });
  record('设备列表包含已绑定设备', devices.status === 200 && devices.data.devices.some((d) => d.id === DEVICE_ID));

  const detail = await req(`/api/app/v1/devices/${DEVICE_ID}`, { token: tokenA });
  record('设备详情可读取', detail.status === 200 && detail.data.device && detail.data.device.relation === 'owner',
    detail.data && detail.data.device ? `online=${detail.data.device.online} battery=${detail.data.device.battery}` : '');

  const actions = await req(`/api/app/v1/devices/${DEVICE_ID}/actions`, { token: tokenA });
  record('动作库可读取', actions.status === 200 && Array.isArray(actions.data.actions) && actions.data.actions.length > 0,
    `${actions.data.actions ? actions.data.actions.length : 0} 项`);

  const expressions = await req(`/api/app/v1/devices/${DEVICE_ID}/expressions?pageSize=5`, { token: tokenA });
  record('表情库可读取', expressions.status === 200 && Array.isArray(expressions.data.expressions) && expressions.data.expressions.length > 0,
    `total=${expressions.data.total}`);

  const reminders = await req(`/api/app/v1/devices/${DEVICE_ID}/reminders`, { token: tokenA });
  record('提醒列表接口结构正确', reminders.status === 200 && Array.isArray(reminders.data.reminders),
    `HTTP ${reminders.status} ${reminders.data.error || ''}`.trim());

  const sensor = await req(`/api/app/v1/devices/${DEVICE_ID}/sensor`, { token: tokenA });
  record('传感器接口可达', sensor.status === 200 || sensor.status === 409 || sensor.status === 502,
    `HTTP ${sensor.status}${sensor.data.error ? ` ${sensor.data.error}` : ''}`);

  const loginB = await req('/api/app/v1/auth/login', {
    method: 'POST', body: { devOpenid: `dev_test_b_${Date.now()}`, nickname: '验证用户B' },
  });
  const tokenB = loginB.data.token;
  const cross = await req(`/api/app/v1/devices/${DEVICE_ID}`, { token: tokenB });
  record('跨用户访问被拒绝', cross.status === 403 || cross.status === 404, `HTTP ${cross.status}`);

  const crossCmd = await req(`/api/app/v1/devices/${DEVICE_ID}/command`, {
    method: 'POST', token: tokenB, body: { type: 'say', payload: { text: '越权测试' } },
  });
  record('跨用户指令被拒绝', crossCmd.status === 403 || crossCmd.status === 404, `HTTP ${crossCmd.status}`);

  const staff = await req('/api/app/v1/staff/overview', { token: tokenA });
  record('非员工访问员工工作台被拒绝', staff.status === 403, `HTTP ${staff.status}`);

  const userIdA = appMe.data.user.id;
  const promote = await req(`/api/app-users/${userIdA}`, {
    method: 'PATCH', cookie: adminCookie, csrf, body: { role: 'staff', orgId: 1 },
  });
  record('管理员可设置员工与机构', promote.status === 200 && promote.data.user.role === 'staff');
  const staffOverview = await req('/api/app/v1/staff/overview', { token: tokenA });
  record('员工工作台返回本站概览', staffOverview.status === 200 && Array.isArray(staffOverview.data.devices),
    `设备 ${staffOverview.data.devices ? staffOverview.data.devices.length : 0}`);
  const handoffs = await req('/api/app/v1/handoffs', { token: tokenA });
  record('员工可读取转人工工单', handoffs.status === 200 && Array.isArray(handoffs.data.handoffs));
  const demote = await req(`/api/app-users/${userIdA}`, {
    method: 'PATCH', cookie: adminCookie, csrf, body: { role: 'owner', orgId: null },
  });
  record('管理员可恢复用户角色', demote.status === 200 && demote.data.user.role === 'owner');

  const familyCode = await req(`/api/app/v1/devices/${DEVICE_ID}/members/code`, {
    method: 'POST', token: tokenA, body: { relation: 'family', ttlSeconds: 600, note: 'verify-family' },
  });
  const fCode = familyCode.data.code && familyCode.data.code.code;
  const bindB = await req('/api/app/v1/bind', { method: 'POST', token: tokenB, body: { code: fCode } });
  record('主人可生成家人邀请码并绑定', familyCode.status === 200 && bindB.status === 200 && bindB.data.relation === 'family');

  const visitorCode = await req(`/api/app/v1/devices/${DEVICE_ID}/members/code`, {
    method: 'POST', token: tokenA, body: { relation: 'visitor', ttlSeconds: 1800, note: 'verify-visitor' },
  });
  const vCode = visitorCode.data.code && visitorCode.data.code.code;
  const loginC = await req('/api/app/v1/auth/login', {
    method: 'POST', body: { devOpenid: `dev_test_c_${Date.now()}`, nickname: '验证用户C' },
  });
  const tokenC = loginC.data.token;
  const bindC = await req('/api/app/v1/bind', { method: 'POST', token: tokenC, body: { code: vCode } });
  record('访客码绑定成功', visitorCode.status === 200 && bindC.status === 200 && bindC.data.relation === 'visitor');
  const visitorMove = await req(`/api/app/v1/devices/${DEVICE_ID}/command`, {
    method: 'POST', token: tokenC, body: { type: 'move', payload: { dir: 'forward', step: 3 } },
  });
  record('访客不能移动机器人', visitorMove.status === 403, `HTTP ${visitorMove.status}`);

  if (WITH_CHAT) {
    const chat = await req(`/api/app/v1/devices/${DEVICE_ID}/turns`, {
      method: 'POST', token: tokenA, body: { text: '优待证怎么申领？', speak: false },
    });
    record('对话链路返回回复', chat.status === 200 && !!chat.data.reply, `HTTP ${chat.status} ${String(chat.data.reply || '').slice(0, 24)}`);
  } else {
    console.log('SKIP  真实对话（设置 CHAT=1 运行）');
  }

  const mem = await req('/api/app/v1/memories', { token: tokenA });
  record('本人记忆接口可取', mem.status === 200 && Array.isArray(mem.data.memories));

  const members = await req(`/api/app/v1/devices/${DEVICE_ID}/members`, { token: tokenA });
  record('成员列表对主人可见', members.status === 200 && Array.isArray(members.data.members));

  const unseenCodes = await req('/api/app-codes', { cookie: adminCookie });
  record('管理端可查看绑定码', unseenCodes.status === 200 && Array.isArray(unseenCodes.data.codes));

  const appUsers = await req('/api/app-users', { cookie: adminCookie });
  record('管理端可查看小程序用户', appUsers.status === 200 && Array.isArray(appUsers.data.users));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS${WITH_CHAT ? '' : '（对话 SKIP）'}`);
  if (failed.length) {
    console.error('失败项：' + failed.map((f) => f.name).join('；'));
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error('verify error:', e); process.exit(2); });
