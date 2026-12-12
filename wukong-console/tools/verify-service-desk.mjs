#!/usr/bin/env node
// B 端服务台验证：取号/叫号/办结/评价/旅程/员工视图
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import path from 'node:path';

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const DEVICE_ID = Number(process.env.APP_DEVICE_ID || 1);
const results = [];

function record(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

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

async function main() {
  const admin = await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' } });
  const cookie = (admin.headers.get('set-cookie') || '').split(';')[0];
  const csrf = (await req('/api/auth/me', { cookie })).data.csrf;

  const dev = 'svc_' + Date.now();
  const login = await req('/api/app/v1/auth/login', { method: 'POST', body: { devOpenid: dev, nickname: '服务台验证', consent: true } });
  const token = login.data.token;
  const userId = login.data.user.id;
  const code = (await req(`/api/devices/${DEVICE_ID}/app-code`, { method: 'POST', cookie, csrf, body: { relation: 'owner', ttlSeconds: 600, note: 'svc-verify' } })).data.code.code;
  await req('/api/app/v1/bind', { method: 'POST', token, body: { code } });
  await req(`/api/app-users/${userId}`, { method: 'PATCH', cookie, csrf, body: { role: 'staff', orgId: 1 } });

  const take = await req(`/api/app/v1/devices/${DEVICE_ID}/tickets`, { method: 'POST', token, body: { serviceType: 'policy', name: '服务台验证' } });
  const ticket = take.data.ticket;
  record('取号成功', take.status === 200 && /^A\d{3}$/.test(ticket.ticketNo), ticket && `${ticket.ticketNo} ${ticket.serviceLabel}`);
  const again = await req(`/api/app/v1/devices/${DEVICE_ID}/tickets`, { method: 'POST', token, body: { serviceType: 'policy' } });
  record('重复取号返回当前号', again.status === 200 && again.data.existing === true && again.data.ticket.id === ticket.id);
  const current = await req(`/api/app/v1/devices/${DEVICE_ID}/tickets/current`, { token });
  record('查询当前号与排队位', current.status === 200 && current.data.ticket.id === ticket.id && current.data.ticket.waiting >= 1, `前面 ${current.data.ticket.position} 位`);

  const staffList = await req('/api/app/v1/staff/tickets', { token });
  record('员工端看到排队', staffList.status === 200 && staffList.data.tickets.some((t) => t.id === ticket.id), `${staffList.data.tickets.length} 单`);

  const call = await req(`/api/app/v1/staff/tickets/${ticket.id}/call`, { method: 'POST', token, body: { counter: '1号窗口', announce: false } });
  record('叫号成功（不触发语音）', call.status === 200 && call.data.ticket.status === 'called' && call.data.ticket.counter === '1号窗口');
  const called = await req(`/api/app/v1/devices/${DEVICE_ID}/tickets/current`, { token });
  record('用户端同步看到叫号', called.status === 200 && called.data.ticket.status === 'called' && called.data.ticket.counter === '1号窗口');

  const done = await req(`/api/app/v1/staff/tickets/${ticket.id}/done`, { method: 'POST', token });
  record('办结工单', done.status === 200 && done.data.ticket.status === 'done');
  const afterDone = await req(`/api/app/v1/devices/${DEVICE_ID}/tickets/current`, { token });
  record('办结后当前号清空', afterDone.status === 200 && afterDone.data.ticket === null);

  const review = await req(`/api/app/v1/devices/${DEVICE_ID}/reviews`, { method: 'POST', token, body: { ticketId: ticket.id, rating: 5, tags: ['态度好', '讲解清楚'], comment: '服务很好' } });
  record('提交满意度评价', review.status === 200 && review.data.review.rating === 5);
  const dup = await req(`/api/app/v1/devices/${DEVICE_ID}/reviews`, { method: 'POST', token, body: { ticketId: ticket.id, rating: 4 } });
  record('同一工单不能重复评价', dup.status === 400);

  const stats = await req('/api/app/v1/staff/reviews?days=7', { token });
  record('员工端评价统计', stats.status === 200 && stats.data.count >= 1 && stats.data.avg === 5, `${stats.data.count} 条 / ${stats.data.avg} 分`);

  const journey = await req('/api/app/v1/staff/journey?days=7', { token });
  record('员工端服务旅程', journey.status === 200 && journey.data.funnel.tickets >= 1 && journey.data.funnel.completed >= 1 && journey.data.funnel.reviewed >= 1,
    `取号 ${journey.data.funnel.tickets} / 办结 ${journey.data.funnel.completed} / 评价 ${journey.data.funnel.reviewed}`);
  const adminTickets = await req('/api/service-tickets', { cookie });
  record('管理端服务工单', adminTickets.status === 200 && adminTickets.data.tickets.some((t) => t.id === ticket.id));
  const adminJourney = await req('/api/service-journey?days=7', { cookie });
  record('管理端服务旅程', adminJourney.status === 200 && adminJourney.data.funnel.tickets >= 1);

  const second = await req(`/api/app/v1/devices/${DEVICE_ID}/tickets`, { method: 'POST', token, body: { serviceType: 'benefit' } });
  record('优待证取号前缀 B', second.status === 200 && /^B\d{3}$/.test(second.data.ticket.ticketNo), second.data.ticket && second.data.ticket.ticketNo);
  const cancel = await req(`/api/app/v1/devices/${DEVICE_ID}/tickets/${second.data.ticket.id}/cancel`, { method: 'POST', token });
  record('用户可取消等待中的号', cancel.status === 200 && cancel.data.ok === true);

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
  cleanup();
}

function cleanup() {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(process.cwd(), 'data', 'console.db'));
    const ids = db.prepare("SELECT id FROM app_users WHERE nickname = '服务台验证'").all().map((r) => r.id);
    for (const id of ids) {
      db.prepare('DELETE FROM service_reviews WHERE app_user_id = ?').run(id);
      db.prepare('DELETE FROM service_tickets WHERE app_user_id = ?').run(id);
      db.prepare('DELETE FROM app_events WHERE app_user_id = ?').run(id);
      db.prepare('DELETE FROM app_device_members WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM app_users WHERE id = ?').run(id);
    }
    db.prepare("DELETE FROM app_bind_codes WHERE note LIKE 'svc-%'").run();
    db.close();
    console.log(`已清理服务台验证数据：${ids.length} 用户`);
  } catch (e) {
    console.warn('清理失败：' + e.message);
  }
}

main().catch((e) => { console.error('verify service desk error:', e); process.exit(2); });
