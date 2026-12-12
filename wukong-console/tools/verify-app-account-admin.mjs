#!/usr/bin/env node
// 后台小程序账号管理：列表字段、重置密码/强制改密、会话退出、停用原因、注销申请

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const db = require('../server/db');

const BASE = 'http://127.0.0.1:8801';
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
const ts = Date.now().toString(36).slice(-6);
let userId = 0;
const newPwd = 'Yunbanzhang789';

try {
  const adminLogin = await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' } });
  const adminCookie = (adminLogin.headers.get('set-cookie') || '').split(';')[0];
  const me = await req('/api/auth/me', { cookie: adminCookie });
  const csrf = me.data && me.data.csrf;
  record('管理员登录', adminLogin.status === 200 && !!csrf);

  const login = await req('/api/app/v1/auth/login', { method: 'POST', body: { devOpenid: `dev_adm_${ts}`, nickname: '后台账号验收', consent: true } });
  userId = login.data.user.id;
  const tokenWechat = login.data.token;
  record('测试用户微信登录', login.status === 200 && !!userId);

  const list = await req(`/api/app-users?q=后台账号验收`, { cookie: adminCookie });
  const row = (list.data.users || []).find((u) => u.id === userId);
  record('后台列表返回登录账号/密码/会话', !!row && Object.prototype.hasOwnProperty.call(row, 'loginName') && Object.prototype.hasOwnProperty.call(row, 'hasPassword') && typeof row.sessionCount === 'number',
    row ? `loginName=${row.loginName || '-'} sessions=${row.sessionCount}` : 'missing');

  const reset = await req(`/api/app-users/${userId}/reset-password`, { method: 'POST', cookie: adminCookie, csrf, body: {} });
  record('后台生成临时密码', reset.status === 200 && !!reset.data.tempPassword && !!reset.data.loginName && reset.data.revokedSessions >= 1,
    `login=${reset.data.loginName} revoked=${reset.data.revokedSessions}`);

  const oldToken = await req('/api/app/v1/me', { token: tokenWechat });
  record('重置密码后旧会话失效', oldToken.status === 401, `HTTP ${oldToken.status}`);

  const pwLogin = await req('/api/app/v1/auth/password/login', { method: 'POST', body: { loginName: reset.data.loginName, password: reset.data.tempPassword } });
  const tokenTemp = pwLogin.data && pwLogin.data.token;
  record('临时密码可登录且标记待改密', pwLogin.status === 200 && pwLogin.data.user.mustChangePassword === true, `HTTP ${pwLogin.status}`);

  const blocked = await req('/api/app/v1/me/overview', { token: tokenTemp });
  record('待改密时业务接口被拦截 428', blocked.status === 428 && blocked.data.code === 'password_change_required', `HTTP ${blocked.status}`);
  const meAllowed = await req('/api/app/v1/me', { token: tokenTemp });
  record('待改密时账号页接口仍可读', meAllowed.status === 200);

  const change = await req('/api/app/v1/auth/password', {
    method: 'POST', token: tokenTemp,
    body: { loginName: reset.data.loginName, currentPassword: reset.data.tempPassword, newPassword: newPwd },
  });
  record('用临时密码改密成功', change.status === 200 && change.data.user.mustChangePassword === false, `HTTP ${change.status}`);
  const unblocked = await req('/api/app/v1/me/overview', { token: tokenTemp });
  record('改密后业务接口恢复', unblocked.status === 200, `HTTP ${unblocked.status}`);

  const delReq = await req('/api/app/v1/auth/deletion-request', { method: 'POST', token: tokenTemp, body: { reason: '后台账号验收注销申请' } });
  record('用户提交注销申请', delReq.status === 200 && !!delReq.data.user.deletionRequestedAt);

  const detail = await req(`/api/app-users/${userId}`, { cookie: adminCookie });
  record('后台详情包含会话/注销申请/审计', detail.status === 200 && Array.isArray(detail.data.sessions) && !!detail.data.user.deletionRequestedAt && Array.isArray(detail.data.audit),
    `sessions=${detail.data.sessions ? detail.data.sessions.length : 0}`);

  const clear = await req(`/api/app-users/${userId}`, { method: 'PATCH', cookie: adminCookie, csrf, body: { clearDeletionRequest: true } });
  record('后台清除注销申请', clear.status === 200 && !clear.data.user.deletionRequestedAt);

  const disable = await req(`/api/app-users/${userId}`, { method: 'PATCH', cookie: adminCookie, csrf, body: { status: 'disabled', statusReason: '后台账号验收停用' } });
  record('后台停用并记录原因/处理人', disable.status === 200 && disable.data.user.status === 'disabled' && disable.data.user.statusReason === '后台账号验收停用' && !!disable.data.user.statusChangedBy);
  const afterDisable = await req('/api/app/v1/me', { token: tokenTemp });
  record('停用后用户会话失效', afterDisable.status === 401, `HTTP ${afterDisable.status}`);

  const enable = await req(`/api/app-users/${userId}`, { method: 'PATCH', cookie: adminCookie, csrf, body: { status: 'active', statusReason: '验收恢复' } });
  record('后台启用账号', enable.status === 200 && enable.data.user.status === 'active');

  const pwLogin2 = await req('/api/app/v1/auth/password/login', { method: 'POST', body: { loginName: reset.data.loginName, password: newPwd } });
  const token2 = pwLogin2.data && pwLogin2.data.token;
  const logout = await req(`/api/app-users/${userId}/logout-sessions`, { method: 'POST', cookie: adminCookie, csrf, body: {} });
  record('后台强制退出全部会话', logout.status === 200 && logout.data.removed >= 1, `removed=${logout.data.removed}`);
  const afterLogout = await req('/api/app/v1/me', { token: token2 });
  record('强制退出后会话失效', afterLogout.status === 401, `HTTP ${afterLogout.status}`);
} finally {
  if (userId) {
    db.run('DELETE FROM app_sessions WHERE user_id = ?', userId);
    db.run('DELETE FROM app_device_members WHERE user_id = ?', userId);
    db.run('DELETE FROM app_user_voices WHERE app_user_id = ?', userId);
    db.run('DELETE FROM app_users WHERE id = ?', userId);
  }
}
console.log('');
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} PASS`);
if (failed.length) process.exitCode = 1;
