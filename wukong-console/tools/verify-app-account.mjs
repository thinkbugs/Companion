#!/usr/bin/env node
// 小程序账号体系：账号密码登录、设置/修改/微信重置密码、会话管理

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const db = require('../server/db');

const BASE = (process.argv[2] || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}
async function req(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: res.status, data };
}

const ts = Date.now().toString(36).slice(-6);
const openid = `dev_account_${ts}`;
const loginName = `zh_${ts}`;
const pwd1 = 'Yunbanzhang123';
const pwd2 = 'Yunbanzhang456';
let userId = 0;

try {
  const loginA = await req('/api/app/v1/auth/login', { method: 'POST', body: { devOpenid: openid, nickname: '账号验收用户', consent: true } });
  const tokenA = loginA.data && loginA.data.token;
  userId = loginA.data && loginA.data.user && loginA.data.user.id;
  record('微信/开发登录', loginA.status === 200 && !!tokenA, `HTTP ${loginA.status}`);
  record('初始未设置密码', loginA.data.user.hasPassword === false && !loginA.data.user.loginName);

  const set = await req('/api/app/v1/auth/password', { method: 'POST', token: tokenA, body: { loginName, newPassword: pwd1 } });
  record('首次设置登录账号与密码', set.status === 200 && set.data.user.loginName === loginName && set.data.user.hasPassword === true, `HTTP ${set.status}`);

  const dup = await req('/api/app/v1/auth/password', { method: 'POST', token: tokenA, body: { loginName, newPassword: pwd1, currentPassword: pwd1 } });
  record('重复设置同一账号成功', dup.status === 200, `HTTP ${dup.status}`);

  const badPwd = await req('/api/app/v1/auth/password/login', { method: 'POST', body: { loginName, password: 'WrongPass123' } });
  record('错误密码被拒绝', badPwd.status === 401, `HTTP ${badPwd.status}`);

  const loginB = await req('/api/app/v1/auth/password/login', { method: 'POST', body: { loginName, password: pwd1 } });
  const tokenB = loginB.data && loginB.data.token;
  record('账号密码登录成功', loginB.status === 200 && !!tokenB && loginB.data.method === 'password', `HTTP ${loginB.status}`);

  const sessionsB = await req('/api/app/v1/auth/sessions', { token: tokenB });
  const current = sessionsB.data.sessions.find((s) => s.current);
  record('会话列表含微信与密码会话', sessionsB.status === 200 && sessionsB.data.sessions.length >= 2 && current.authMethod === 'password',
    `sessions=${sessionsB.data.sessions.length}`);

  const noCurrent = await req('/api/app/v1/auth/password', { method: 'POST', token: tokenB, body: { loginName, newPassword: pwd2 } });
  record('已设密码修改必须验证当前密码', noCurrent.status === 400, `HTTP ${noCurrent.status}`);

  const change = await req('/api/app/v1/auth/password', { method: 'POST', token: tokenB, body: { loginName, currentPassword: pwd1, newPassword: pwd2 } });
  record('修改密码成功并退出其他会话', change.status === 200 && change.data.revokedSessions >= 1, `revoked=${change.data.revokedSessions}`);
  const oldSession = await req('/api/app/v1/me', { token: tokenA });
  record('修改密码后旧会失效', oldSession.status === 401, `HTTP ${oldSession.status}`);

  const resetDenied = await req('/api/app/v1/auth/password/reset', { method: 'POST', token: tokenB, body: { loginName, newPassword: pwd1 } });
  record('密码会话不能绕过当前密码重置', resetDenied.status === 403, `HTTP ${resetDenied.status}`);

  const loginC = await req('/api/app/v1/auth/login', { method: 'POST', body: { devOpenid: openid, nickname: '账号验收用户', consent: true } });
  const tokenC = loginC.data && loginC.data.token;
  const reset = await req('/api/app/v1/auth/password/reset', { method: 'POST', token: tokenC, body: { loginName, newPassword: pwd1 } });
  record('微信会话可重置密码', reset.status === 200 && reset.data.user.hasPassword === true, `HTTP ${reset.status}`);

  const loginOld = await req('/api/app/v1/auth/password/login', { method: 'POST', body: { loginName, password: pwd2 } });
  record('被重置的旧密码失效', loginOld.status === 401, `HTTP ${loginOld.status}`);
  const loginNew = await req('/api/app/v1/auth/password/login', { method: 'POST', body: { loginName, password: pwd1 } });
  record('重置后的新密码可登录', loginNew.status === 200 && !!loginNew.data.token, `HTTP ${loginNew.status}`);

  const tokenD = loginNew.data.token;
  const logoutOthers = await req('/api/app/v1/auth/sessions/logout-others', { method: 'POST', token: tokenD });
  record('一键退出其他设备', logoutOthers.status === 200 && logoutOthers.data.removed >= 1, `removed=${logoutOthers.data.removed}`);
  const sessionsD = await req('/api/app/v1/auth/sessions', { token: tokenD });
  record('退出其他设备后仅当前会话', sessionsD.status === 200 && sessionsD.data.sessions.length === 1 && sessionsD.data.sessions[0].current);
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
