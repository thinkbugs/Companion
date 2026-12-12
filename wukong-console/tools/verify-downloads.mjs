#!/usr/bin/env node
// 节目下载与转向指令校验（不触发真实动作）

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const db = require('../server/db');

const BASE = (process.argv[2] || process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const DEVICE_ID = Number(process.env.APP_DEVICE_ID || 1);
const results = [];
const TEST_CODE = `dl_snapshot_${Date.now().toString(36)}`;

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

async function main() {
  const adminLogin = await req('/api/auth/login', {
    method: 'POST', body: { username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' },
  });
  const adminCookie = (adminLogin.headers.get('set-cookie') || '').split(';')[0];
  const me = await req('/api/auth/me', { cookie: adminCookie });
  const csrf = me.data && me.data.csrf;
  record('管理员登录', adminLogin.status === 200 && !!csrf, `HTTP ${adminLogin.status}`);

  const login = await req('/api/app/v1/auth/login', {
    method: 'POST',
    body: { devOpenid: `dev_dl_${Date.now()}`, nickname: '下载验证用户', consent: true },
  });
  const token = login.data && login.data.token;
  record('小程序临时用户登录', login.status === 200 && !!token, `HTTP ${login.status}`);

  const issued = await req(`/api/devices/${DEVICE_ID}/app-code`, {
    method: 'POST', cookie: adminCookie, csrf,
    body: { relation: 'owner', ttlSeconds: 600, note: 'verify-downloads' },
  });
  const code = issued.data && issued.data.code && issued.data.code.code;
  const bind = await req('/api/app/v1/bind', { method: 'POST', token, body: { code } });
  record('临时用户绑定设备', bind.status === 200, `HTTP ${bind.status}`);

  const list0 = await req(`/api/app/v1/devices/${DEVICE_ID}/performances`, { token });
  const cProgram = (list0.data.programs || []).find((p) => (p.audiences || []).includes('c'));
  record('节目列表包含可下载的家庭节目', !!cProgram && cProgram.downloaded === false,
    cProgram ? `${cProgram.code} downloaded=${cProgram.downloaded}` : 'none');

  const bProgram = (list0.data.programs || []).find((p) => !(p.audiences || []).includes('c'));
  if (bProgram) {
    const deny = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/${bProgram.code}/download`, { method: 'POST', token });
    record('普通用户不能下载仅服务站节目', deny.status === 403, `HTTP ${deny.status}`);
  }

  if (cProgram) {
    const dl = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/${cProgram.code}/download`, { method: 'POST', token });
    record('下载节目成功', dl.status === 200 && dl.data.program && dl.data.program.downloaded === true,
      `HTTP ${dl.status} code=${cProgram.code}`);

    const list1 = await req(`/api/app/v1/devices/${DEVICE_ID}/performances`, { token });
    const got = (list1.data.programs || []).find((p) => p.code === cProgram.code);
    record('列表带出已下载状态', !!got && got.downloaded === true && (list1.data.downloadedCodes || []).includes(cProgram.code),
      `downloadedCodes=${(list1.data.downloadedCodes || []).length}`);

    const repeat = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/${cProgram.code}/download`, { method: 'POST', token });
    record('重复下载幂等', repeat.status === 200, `HTTP ${repeat.status}`);

    const del = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/${cProgram.code}/download`, { method: 'DELETE', token });
    record('删除下载成功', del.status === 200, `HTTP ${del.status}`);

    const list2 = await req(`/api/app/v1/devices/${DEVICE_ID}/performances`, { token });
    const gone = (list2.data.programs || []).find((p) => p.code === cProgram.code);
    record('删除后列表状态恢复', !!gone && gone.downloaded === false && !(list2.data.downloadedCodes || []).includes(cProgram.code));
  }

  const badTurn = await req(`/api/app/v1/devices/${DEVICE_ID}/command`, {
    method: 'POST', token, body: { type: 'turn', payload: { dir: 'up', step: 1 } },
  });
  record('非法转向方向被拒绝', badTurn.status === 400, `HTTP ${badTurn.status}`);

  // 下载快照：节目下架后，仍从“我的下载”可预览，证明不是简单收藏标记。
  db.run(
    `INSERT INTO performance_programs (code, name, subtitle, description, category, audiences, tags, cover, duration_ms, min_battery, need_space, steps, status, sort_order, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    TEST_CODE, '下载快照验证', '仅测试', '', '测试', '["c"]', '[]', 'jade',
    8000, 0, 0, JSON.stringify([{ at: 0, type: 'say', text: '快照测试', label: '测试' }]),
    'published', 999, 'verify', Date.now(), Date.now()
  );
  const testDl = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/${TEST_CODE}/download`, { method: 'POST', token });
  record('测试节目下载', testDl.status === 200, `HTTP ${testDl.status}`);

  db.run('UPDATE performance_programs SET status = ? WHERE code = ?', 'draft', TEST_CODE);
  const afterDraft = await req(`/api/app/v1/devices/${DEVICE_ID}/performances`, { token });
  const pinned = (afterDraft.data.programs || []).find((p) => p.code === TEST_CODE);
  record('节目下架后下载副本仍在', !!pinned && pinned.downloaded === true, pinned ? 'downloaded=true' : 'missing');

  const previewPinned = await req(`/api/app/v1/devices/${DEVICE_ID}/performances/${TEST_CODE}/preview`, { method: 'POST', token, body: {} });
  record('下载副本可预览（快照生效）', previewPinned.status === 200 && previewPinned.data.run && previewPinned.data.run.trace.length > 0,
    `HTTP ${previewPinned.status}`);

  await req(`/api/app/v1/devices/${DEVICE_ID}/performances/${TEST_CODE}/download`, { method: 'DELETE', token });
  const afterRemove = await req(`/api/app/v1/devices/${DEVICE_ID}/performances`, { token });
  record('删除下载后下架节目不再出现', !(afterRemove.data.programs || []).some((p) => p.code === TEST_CODE));
  db.run('DELETE FROM performance_programs WHERE code = ?', TEST_CODE);

  console.log('');
  const failed = results.filter((r) => !r.ok);
  console.log(`${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;

  const uid = login.data && login.data.user && login.data.user.id;
  if (uid) {
    for (const table of ['app_events', 'service_appointments', 'service_tickets', 'service_reviews', 'performance_downloads', 'app_device_members', 'app_sessions']) {
      const col = table === 'app_device_members' || table === 'app_sessions' ? 'user_id' : 'app_user_id';
      db.run(`DELETE FROM ${table} WHERE ${col} = ?`, uid);
    }
    db.run('DELETE FROM app_users WHERE id = ?', uid);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
