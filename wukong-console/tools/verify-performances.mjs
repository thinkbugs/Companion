#!/usr/bin/env node
// 节目系统验证：列表、受众、预览、安全闸门、停止、演出记录
// 用法：node tools/verify-performances.mjs
// PERF_REAL=1 允许在电量达标时真实开演（会驱动机器人）
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const DEVICE_ID = Number(process.env.APP_DEVICE_ID || 1);
const REAL = process.env.PERF_REAL === '1';
const results = [];

function record(name, ok, detail = '') {
  results.push({ name, ok });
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

async function main() {
  const adminLogin = await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' } });
  const adminCookie = (adminLogin.headers.get('set-cookie') || '').split(';')[0];
  const csrf = (await req('/api/auth/me', { cookie: adminCookie })).data.csrf;

  const adminPrograms = await req('/api/performances', { cookie: adminCookie });
  record('后台节目库可读取', adminPrograms.status === 200 && adminPrograms.data.programs.length >= 6, `${adminPrograms.data.programs ? adminPrograms.data.programs.length : 0} 个`);

  const devOpenid = 'perf_verify_' + Date.now();
  const login = await req('/api/app/v1/auth/login', { method: 'POST', body: { devOpenid, nickname: '节目验证', consent: true } });
  const token = login.data.token;
  const userId = login.data.user.id;
  const issued = await req(`/api/devices/${DEVICE_ID}/app-code`, {
    method: 'POST', cookie: adminCookie, csrf, body: { relation: 'owner', ttlSeconds: 600, note: 'perf-verify' },
  });
  await req('/api/app/v1/bind', { method: 'POST', token, body: { code: issued.data.code.code } });

  const list = await req(`/api/app/v1/performances?deviceId=${DEVICE_ID}`, { token });
  const codes = (list.data.programs || []).map((p) => p.code);
  record('用户端节目列表', list.status === 200 && codes.length >= 4, codes.join(','));
  record('B 端专属节目对用户隐藏', !codes.includes('welcome_salute') && !codes.includes('jq_full_sequence'));
  record('节目带可演状态', (list.data.programs || []).every((p) => p.eligibility && typeof p.eligibility.eligible === 'boolean'));

  const bOnlyStart = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/welcome_salute/start`, { method: 'POST', token });
  record('普通用户不能直接开演服务站专属节目', bOnlyStart.status === 403, `${bOnlyStart.status} ${bOnlyStart.data.error || ''}`);

  const preview = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/welcome_salute/preview`, { method: 'POST', token });
  record('节目预览返回流程', preview.status === 200 && preview.data.run.status === 'preview' && preview.data.run.trace.length >= 5,
    `${preview.data.run ? preview.data.run.trace.length : 0} 步`);

  const w = list.data.programs.find((p) => p.code === 'jq_showcase');
  const elig = w ? w.eligibility : null;
  if (elig && !elig.eligible) {
    const start = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/jq_showcase/start`, { method: 'POST', token });
    record('不满足条件时开演被拒绝', start.status === 409 && !!start.data.code, `${start.status} ${start.data.code || ''} ${start.data.error || ''}`);
  } else if (REAL) {
    const start = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/jq_showcase/start`, { method: 'POST', token });
    record('电量达标时真实开演', start.status === 200 && start.data.run.status === 'running');
    let run = start.data.run;
    for (let i = 0; i < 20 && run && run.status === 'running'; i += 1) {
      await new Promise((r) => setTimeout(r, 1000));
      const st = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/runs/${run.id}`, { token });
      run = st.data.run;
    }
    const stop = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/stop`, { method: 'POST', token });
    record('演出记录可查询且可停止', !!run && [200, 200].includes(stop.status), `最终 ${run ? run.status : '-'}`);
  } else {
    console.log('SKIP  真实开演（电量需达标；设置 PERF_REAL=1 运行）');
  }

  const promote = await req(`/api/app-users/${userId}`, { method: 'PATCH', cookie: adminCookie, csrf, body: { role: 'staff', orgId: 1 } });
  const staffList = await req(`/api/app/v1/performances?deviceId=${DEVICE_ID}`, { token });
  const staffCodes = (staffList.data.programs || []).map((p) => p.code);
  record('员工可见服务站节目', promote.status === 200 && staffCodes.includes('welcome_salute') && staffCodes.includes('jq_full_sequence'));
  await req(`/api/app-users/${userId}`, { method: 'PATCH', cookie: adminCookie, csrf, body: { role: 'owner', orgId: null } });

  const active = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/active`, { token });
  record('活动演出查询', active.status === 200 && active.data.ok === true);

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
  cleanup();
}

function cleanup() {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const path = require('node:path');
    const db = new DatabaseSync(path.join(process.cwd(), 'data', 'console.db'));
    const where = "nickname = '节目验证'";
    db.prepare('DELETE FROM app_device_members WHERE user_id IN (SELECT id FROM app_users WHERE ' + where + ')').run();
    db.prepare('DELETE FROM app_users WHERE ' + where).run();
    db.prepare("DELETE FROM app_bind_codes WHERE note LIKE 'perf-%'").run();
    db.close();
    console.log('已清理节目验证数据');
  } catch (e) {
    console.warn('清理失败：' + e.message);
  }
}

main().catch((e) => { console.error('verify performance error:', e); process.exit(2); });
