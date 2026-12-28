#!/usr/bin/env node
// 岗位中心冒烟：连接已打开的微信开发者工具（9420），注入本地开发登录态，截图岗位中心。
// 不打印 token；仅用于本地联调。
const fs = require('fs');
const path = require('path');
const automator = require('miniprogram-automator');

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');

function log(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) process.exitCode = 1;
}

async function devLogin() {
  const res = await fetch(BASE + '/api/app/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid: 'miniapp_jobs_smoke_' + Date.now(), nickname: '岗位联调', consent: true }),
  });
  const body = await res.json();
  if (!res.ok || !body.token) throw new Error('dev login failed HTTP ' + res.status + (body && body.error ? ' ' + body.error : ''));
  return body;
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  const mini = await automator.connect({ wsEndpoint: WS });
  log('连接开发者工具自动化端口', !!mini);
  const login = await devLogin();
  log('本地开发登录（未打印 token）', !!login.token, login.user ? login.user.nickname : '');

  await mini.callWxMethod('setStorageSync', 'apiBase', BASE);
  await mini.callWxMethod('setStorageSync', 'appToken', login.token);
  await mini.callWxMethod('setStorageSync', 'appUser', login.user || null);
  if (login.devices && login.devices.length) {
    await mini.callWxMethod('setStorageSync', 'deviceId', login.devices[0].id);
  }
  log('注入本地 apiBase 与登录态', true, BASE);

  await mini.reLaunch('/pages/jobs/index');
  await new Promise((r) => setTimeout(r, 3500));
  const page = await mini.currentPage();
  const route = page && page.path;
  log('打开岗位中心', route === 'pages/jobs/index', route || 'unknown');

  const data = (page && (typeof page.data === 'function' ? await page.data() : page.data)) || {};
  log('岗位列表已渲染', Array.isArray(data.jobs) && data.jobs.length > 0, `${(data.jobs || []).length} 个岗位`);
  log('演示/真实模式标识', typeof data.demo === 'boolean', data.demo ? '演示数据' : '真实接口');
  if (data.loading === false && data.error) log('页面错误信息', false, data.error);

  const shot = path.join(SHOTS, 'jobs-center.png');
  await mini.screenshot({ path: shot });
  log('岗位中心截图', fs.existsSync(shot), shot);
  await mini.disconnect();
}

main().catch((e) => { console.error('smoke error:', e && e.message ? e.message : e); process.exit(2); });
