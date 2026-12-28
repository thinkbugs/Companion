#!/usr/bin/env node
// 岗位改动回归：tabBar 五页 + 音乐/人物记忆/消息，打开冒烟。
// 不截图（避免 devtools 截图后卡顿），读取页面数据判定是否加载成功。
const fs = require('fs');
const path = require('path');
const automator = require('miniprogram-automator');

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

function check(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

async function login() {
  const res = await fetch(BASE + '/api/app/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid: 'miniapp_jobs_owner', nickname: '岗位联调', consent: true }),
  });
  const body = await res.json();
  if (!res.ok || !body.token) throw new Error('dev login HTTP ' + res.status);
  const d = await (await fetch(BASE + '/api/app/v1/devices', { headers: { Authorization: 'Bearer ' + body.token } })).json();
  return { token: body.token, user: body.user, devices: d.devices || [] };
}

async function main() {
  const auth = await login();
  if (!auth.devices.length) throw new Error('测试账号未绑定设备');
  const mini = await automator.connect({ wsEndpoint: WS });
  await mini.callWxMethod('setStorageSync', 'apiBase', BASE);
  await mini.callWxMethod('setStorageSync', 'appToken', auth.token);
  await mini.callWxMethod('setStorageSync', 'appUser', auth.user || null);
  await mini.callWxMethod('setStorageSync', 'deviceId', auth.devices[0].id);

  async function open(url, wait) {
    await mini.reLaunch('/pages/home/index');
    await sleep(900);
    await mini.reLaunch(url);
    await sleep(wait);
    const page = await mini.currentPage();
    const data = (typeof page.data === 'function' ? await page.data() : page.data) || {};
    return { route: page.path, data };
  }

  let r = await open('/pages/home/index', 3200);
  check('首页', r.route === 'pages/home/index' && r.data.loading === false && !!r.data.user, `jobsReady=${r.data.jobsReady}`);

  r = await open('/pages/chat/index', 3000);
  check('对话', r.route === 'pages/chat/index' && r.data.loading === false, `messages=${(r.data.messages || []).length}`);

  r = await open('/pages/control/index', 3200);
  check('遥控', r.route === 'pages/control/index' && r.data.loading === false && !!r.data.device,
    r.data.device ? r.data.device.name : 'no-device');

  r = await open('/pages/shows/index', 3200);
  check('表演', r.route === 'pages/shows/index' && r.data.loading === false, `programs=${(r.data.programs || []).length}`);

  r = await open('/pages/mine/index', 3600);
  check('我的', r.route === 'pages/mine/index' && r.data.loading === false && !!r.data.user,
    `jobsReady=${r.data.jobsReady}`);

  r = await open('/pages/music/index', 3800);
  check('音乐', r.route === 'pages/music/index' && r.data.loading === false && !r.data.error,
    `songs=${(r.data.music || []).length} audio=${(r.data.audio || []).length}`);

  r = await open('/pages/people/index', 3600);
  check('人物记忆', r.route === 'pages/people/index' && r.data.loading === false && !r.data.error,
    `people=${(r.data.people || []).length} demo=${!!r.data.demo}`);

  r = await open('/pages/messages/index', 3000);
  check('消息', r.route === 'pages/messages/index' && r.data.loading === false,
    `device=${r.data.device ? r.data.device.name : 'none'} messages=${(r.data.messages || []).length}`);

  await mini.disconnect();

  const evidence = {
    at: new Date().toISOString(),
    deviceId: auth.devices[0].id,
    results,
  };
  fs.writeFileSync(path.join(ROOT, 'screenshots', 'jobs-regression.json'), JSON.stringify(evidence, null, 2));
  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('regression error:', e && e.message ? e.message : e); process.exit(2); });
