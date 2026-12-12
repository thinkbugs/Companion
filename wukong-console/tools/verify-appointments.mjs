#!/usr/bin/env node
// B 端预约/窗口验证：时段容量、预约、确认、签到取号、窗口分诊
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import path from 'node:path';

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const DEVICE_ID = Number(process.env.APP_DEVICE_ID || 1);
const results = [];
function record(name, ok, detail = '') { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); }
async function req(pathname, { method = 'GET', token, cookie, csrf, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  const res = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: res.status, data, headers: res.headers };
}
function dateStr(offset) { const d = new Date(Date.now() + offset * 86400000); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

async function main() {
  const admin = await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' } });
  const cookie = (admin.headers.get('set-cookie') || '').split(';')[0];
  const csrf = (await req('/api/auth/me', { cookie })).data.csrf;
  const login = await req('/api/app/v1/auth/login', { method: 'POST', body: { devOpenid: 'appt_' + Date.now(), nickname: '预约验证', consent: true } });
  const token = login.data.token;
  const userId = login.data.user.id;
  const code = (await req(`/api/devices/${DEVICE_ID}/app-code`, { method: 'POST', cookie, csrf, body: { relation: 'owner', ttlSeconds: 600, note: 'appt-verify' } })).data.code.code;
  await req('/api/app/v1/bind', { method: 'POST', token, body: { code } });
  await req(`/api/app-users/${userId}`, { method: 'PATCH', cookie, csrf, body: { role: 'staff', orgId: 1 } });

  const date = dateStr(1);
  const slots = await req(`/api/app/v1/devices/${DEVICE_ID}/appointments/slots?date=${date}&serviceType=policy`, { token });
  record('时段容量可读', slots.status === 200 && slots.data.slots.length === 12 && slots.data.slots[0].capacity === 5, `${slots.data.slots ? slots.data.slots.length : 0} 段`);

  const windows = await req('/api/app/v1/staff/windows', { token });
  record('窗口分诊列表', windows.status === 200 && windows.data.windows.length >= 3, windows.data.windows ? windows.data.windows.map((w) => w.name).join('、') : '');
  const policyWindow = (windows.data.windows || []).find((w) => w.serviceTypes.includes('policy'));
  record('政策咨询映射到窗口', !!policyWindow, policyWindow && policyWindow.name);

  const created = await req(`/api/app/v1/devices/${DEVICE_ID}/appointments`, { method: 'POST', token, body: { date, slot: '09:00', serviceType: 'policy', name: '预约验证' } });
  const appointment = created.data.appointment;
  record('创建预约并分配窗口', created.status === 200 && appointment && appointment.windowId, appointment && `${appointment.date} ${appointment.slot} ${appointment.code}`);
  const dup = await req(`/api/app/v1/devices/${DEVICE_ID}/appointments`, { method: 'POST', token, body: { date, slot: '09:00', serviceType: 'policy' } });
  record('同时段重复预约返回原预约', dup.status === 200 && dup.data.existing === true && dup.data.appointment.id === appointment.id);

  const mine = await req(`/api/app/v1/devices/${DEVICE_ID}/appointments/mine`, { token });
  record('我的预约可查', mine.status === 200 && mine.data.appointments.some((a) => a.id === appointment.id));

  const staffList = await req(`/api/app/v1/staff/appointments?date=${date}`, { token });
  record('员工端今日预约', staffList.status === 200 && staffList.data.appointments.some((a) => a.id === appointment.id));
  const confirm = await req(`/api/app/v1/staff/appointments/${appointment.id}/confirm`, { method: 'POST', token });
  record('员工确认预约', confirm.status === 200 && confirm.data.appointment.status === 'confirmed');
  const checkin = await req(`/api/app/v1/staff/appointments/${appointment.id}/checkin`, { method: 'POST', token });
  record('签到自动生成现场号', checkin.status === 200 && checkin.data.ticket && /^A\d{3}$/.test(checkin.data.ticket.ticketNo), checkin.data.ticket && checkin.data.ticket.ticketNo);
  const done = await req(`/api/app/v1/staff/appointments/${appointment.id}/done`, { method: 'POST', token });
  record('预约办结', done.status === 200 && done.data.appointment.status === 'completed');

  const second = await req(`/api/app/v1/devices/${DEVICE_ID}/appointments`, { method: 'POST', token, body: { date, slot: '10:00', serviceType: 'job' } });
  record('就业预约前缀/窗口', second.status === 200 && !!second.data.appointment);
  const cancel = await req(`/api/app/v1/devices/${DEVICE_ID}/appointments/${second.data.appointment.id}/cancel`, { method: 'POST', token });
  record('取消预约', cancel.status === 200 && cancel.data.ok === true);

  const adminAppts = await req(`/api/service-appointments?date=${date}`, { cookie });
  record('管理端预约列表', adminAppts.status === 200 && adminAppts.data.appointments.length >= 2);
  const adminWindows = await req('/api/service-windows', { cookie });
  record('管理端窗口列表', adminWindows.status === 200 && adminWindows.data.windows.length >= 3);

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
  cleanup(userId);
}
function cleanup(userId) {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(process.cwd(), 'data', 'console.db'));
    db.prepare('DELETE FROM service_appointments WHERE app_user_id = ?').run(userId);
    db.prepare('DELETE FROM service_tickets WHERE app_user_id = ?').run(userId);
    db.prepare('DELETE FROM app_events WHERE app_user_id = ?').run(userId);
    db.prepare('DELETE FROM app_device_members WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM app_users WHERE id = ?').run(userId);
    db.prepare("DELETE FROM app_bind_codes WHERE note = 'appt-verify'").run();
    db.close();
    console.log('已清理预约验证数据');
  } catch (e) { console.warn('清理失败：' + e.message); }
}
main().catch((e) => { console.error('verify appointment error:', e); process.exit(2); });
