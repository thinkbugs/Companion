#!/usr/bin/env node
// “我的”页聚合概览：身份、设备、服务待办、家庭数据与角色能力

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const db = require('../server/db');

const BASE = (process.argv[2] || process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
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

function tomorrow() {
  const d = new Date(Date.now() + 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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
    method: 'POST', body: { devOpenid: `dev_mine_${Date.now()}`, nickname: '我的页验证用户', consent: true },
  });
  const token = login.data && login.data.token;
  record('小程序临时用户登录', login.status === 200 && !!token, `HTTP ${login.status}`);

  const issued = await req(`/api/devices/${DEVICE_ID}/app-code`, {
    method: 'POST', cookie: adminCookie, csrf, body: { relation: 'owner', ttlSeconds: 600, note: 'verify-mine' },
  });
  const code = issued.data && issued.data.code && issued.data.code.code;
  const bind = await req('/api/app/v1/bind', { method: 'POST', token, body: { code } });
  record('绑定设备', bind.status === 200, `HTTP ${bind.status}`);

  const ov1 = await req('/api/app/v1/me/overview', { token });
  const o1 = ov1.data || {};
  if (!o1.ok) console.log('overview error:', JSON.stringify(ov1.data));
  record('概览接口可用', ov1.status === 200 && o1.ok === true, `HTTP ${ov1.status}`);
  record('身份卡数据完整', !!o1.user && !!o1.user.nickname && !!o1.user.memberSince && typeof o1.user.consent === 'boolean');
  record('当前设备与关系', !!o1.current && o1.current.id === DEVICE_ID && o1.relation === 'owner', `relation=${o1.relation}`);
  record('角色能力正确', o1.capabilities && o1.capabilities.canFamily === true && o1.capabilities.canControl === true && o1.capabilities.isStaff === false);
  record('统计结构完整', !!o1.stats && o1.stats.devices === 1 && typeof o1.stats.memories === 'number' && typeof o1.stats.downloads === 'number');
  record('服务与家庭结构完整', !!o1.service && Array.isArray(o1.service.appointments) && !!o1.family && Array.isArray(o1.family.members));

  const date = tomorrow();
  const ap = await req(`/api/app/v1/devices/${DEVICE_ID}/appointments`, {
    method: 'POST', token, body: { date, slot: '09:00', serviceType: 'policy', name: '我的页验证用户' },
  });
  record('创建明日预约', ap.status === 200 && ap.data.ok === true, `HTTP ${ap.status}`);

  const ov2 = await req('/api/app/v1/me/overview', { token });
  const o2 = ov2.data || {};
  record('概览带出待赴约', o2.stats && o2.stats.appointments >= 1 && o2.service && !!o2.service.nextAppointment,
    o2.service && o2.service.nextAppointment ? `${o2.service.nextAppointment.date} ${o2.service.nextAppointment.slot}` : 'missing');
  record('预约展示窗口与业务', !!(o2.service && o2.service.nextAppointment && o2.service.nextAppointment.windowName && o2.service.nextAppointment.serviceLabel));

  if (ap.data && ap.data.appointment) {
    await req(`/api/app/v1/devices/${DEVICE_ID}/appointments/${ap.data.appointment.id}/cancel`, { method: 'POST', token });
  }

  const tk = await req(`/api/app/v1/devices/${DEVICE_ID}/tickets`, {
    method: 'POST', token, body: { serviceType: 'other', name: '我的页验证用户' },
  });
  record('创建测试取号', tk.status === 200 && !!tk.data.ticket, `HTTP ${tk.status}`);
  const ov3 = await req('/api/app/v1/me/overview', { token });
  const o3 = ov3.data || {};
  record('概览带出进行中排队', !!o3.service && !!o3.service.activeTicket && o3.stats.activeTickets === 1,
    o3.service && o3.service.activeTicket ? o3.service.activeTicket.ticketNo : 'missing');
  if (tk.data && tk.data.ticket) {
    await req(`/api/app/v1/devices/${DEVICE_ID}/tickets/${tk.data.ticket.id}/cancel`, { method: 'POST', token });
  }

  const ov4 = await req('/api/app/v1/me/overview', { token });
  const o4 = ov4.data || {};
  record('取消后待办清零', o4.stats && o4.stats.activeTickets === 0 && o4.stats.appointments === 0);

  const uid = login.data && login.data.user && login.data.user.id;
  const up = await req(`/api/app-users/${uid}`, {
    method: 'PATCH', cookie: adminCookie, csrf, body: { role: 'staff', orgId: 1 },
  });
  const ov5 = await req('/api/app/v1/me/overview', { token });
  const o5 = ov5.data || {};
  record('员工身份可切换工作台概览', up.status === 200 && o5.capabilities && o5.capabilities.isStaff === true && !!o5.staff,
    o5.staff ? o5.staff.orgName : 'missing');

  if (uid) {
    for (const table of ['app_events', 'service_appointments', 'service_tickets', 'service_reviews', 'performance_downloads', 'app_device_members', 'app_sessions']) {
      const col = table === 'app_device_members' || table === 'app_sessions' ? 'user_id' : 'app_user_id';
      db.run(`DELETE FROM ${table} WHERE ${col} = ?`, uid);
    }
    db.run('DELETE FROM app_users WHERE id = ?', uid);
  }

  console.log('');
  const failed = results.filter((r) => !r.ok);
  console.log(`${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
