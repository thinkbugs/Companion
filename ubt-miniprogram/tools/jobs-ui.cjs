#!/usr/bin/env node
// 岗位 P0 UI 验收：真实后台 + 开发者工具，覆盖 6 个页面并截图。
// 开发者工具截图后自动化通道会短暂卡住，因此每张截图独立连接并冷却。
// 不打印 token；测试会话/班次由 cleanup 精确清理。
const fs = require('fs');
const path = require('path');
const automator = require('miniprogram-automator');

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const results = [];
let lastCaptureAt = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function log(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

async function login() {
  const res = await fetch(BASE + '/api/app/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid: 'miniapp_jobs_owner', nickname: '岗位联调', consent: true }),
  });
  const body = await res.json();
  if (!res.ok || !body.token) throw new Error('dev login HTTP ' + res.status);
  const devicesRes = await fetch(BASE + '/api/app/v1/devices', { headers: { Authorization: 'Bearer ' + body.token } });
  const devicesBody = await devicesRes.json();
  return { token: body.token, user: body.user, devices: devicesBody.devices || [] };
}

async function api(token, method, p, data) {
  const res = await fetch(BASE + p, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${p} HTTP ${res.status} ${body.error || ''}`);
  return body;
}

async function dataOf(page) {
  if (!page) return {};
  if (typeof page.data === 'function') return (await page.data()) || {};
  return page.data || {};
}

async function inject(mini, auth, device) {
  await mini.callWxMethod('setStorageSync', 'apiBase', BASE);
  await mini.callWxMethod('setStorageSync', 'appToken', auth.token);
  await mini.callWxMethod('setStorageSync', 'appUser', auth.user || null);
  await mini.callWxMethod('setStorageSync', 'deviceId', device.id);
}

async function goto(mini, url, wait) {
  await mini.reLaunch('/pages/home/index');
  await sleep(900);
  await mini.reLaunch(url);
  await sleep(wait);
  const page = await mini.currentPage();
  return { page, data: await dataOf(page) };
}

async function capture(auth, device, url, wait, file) {
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt) await sleep(7000);
    const gap = Date.now() - lastCaptureAt;
    if (lastCaptureAt && gap < 7000) await sleep(7000 - gap);
    const mini = await automator.connect({ wsEndpoint: WS });
    try {
      await inject(mini, auth, device);
      const { page, data } = await goto(mini, url, wait);
      try {
        if (typeof mini.pageScrollTo === 'function') await mini.pageScrollTo(0);
        await sleep(300);
      } catch (e) { /* 滚动复位失败不影响截图 */ }
      await mini.screenshot({ path: path.join(SHOTS, file) });
      lastCaptureAt = Date.now();
      return { route: page.path, data };
    } catch (e) {
      lastError = e;
      console.log('CAPTURE-RETRY', file, e && e.message);
    } finally {
      try { await mini.disconnect(); } catch (e) { /* ignore */ }
    }
    await sleep(7000);
  }
  throw lastError || new Error('capture failed ' + file);
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  const auth = await login();
  if (!auth.devices.length) throw new Error('测试账号未绑定设备，请先运行 tools/jobs-e2e.cjs');
  const device = auth.devices[0];

  // ---- 数据断言（不截图） ----
  const mini = await automator.connect({ wsEndpoint: WS });
  await inject(mini, auth, device);
  let r = await goto(mini, '/pages/jobs/index', 2500);
  log('岗位中心真实数据', r.data.demo === false && (r.data.jobs || []).length > 0,
    `${(r.data.jobs || []).length} 岗位 · 设备 ${(r.data.devices || []).length}`);
  r = await goto(mini, '/pages/jobs/detail/index?code=receptionist', 4000);
  log('岗位参数页加载', !!r.data.job || (r.data.fields || []).length > 0,
    `${r.route} · 参数 ${(r.data.fields || []).length} 项`);
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  // ---- 启动会话，停在待审批 ----
  const started = await api(auth.token, 'POST', '/api/app/v1/jobs/receptionist/start', { deviceId: device.id, params: { mock: true } });
  const sessionId = started.session && started.session.id;
  log('真实启动会话', !!sessionId, sessionId || '');
  await sleep(800);

  // ---- 截图：工作台待审批 ----
  r = await capture(auth, device, '/pages/jobs/session/index?id=' + encodeURIComponent(sessionId), 4500, 'jobs-session-approval.png');
  log('工作台展示待审批', !!r.data.pendingApproval, r.data.pendingApproval ? r.data.pendingApproval.title : (r.data.status || ''));
  log('工作台步骤与工具轨迹', (r.data.steps || []).length > 0 && (r.data.tools || []).length > 0,
    `${(r.data.steps || []).length} 步 · ${(r.data.tools || []).length} 次工具`);

  // ---- 截图：审批中心 ----
  r = await capture(auth, device, '/pages/jobs/approvals/index', 3200, 'jobs-approvals.png');
  log('审批中心待处理', (r.data.pending || []).length > 0, `${(r.data.pending || []).length} 条`);

  // ---- 同意审批 → 完成 ----
  const pending = await api(auth.token, 'GET', '/api/app/v1/job-approvals?status=pending');
  const ap = (pending.approvals || []).find((a) => a.session_id === sessionId);
  if (!ap) throw new Error('未找到待审批记录（可能已超时）');
  await api(auth.token, 'POST', '/api/app/v1/job-approvals/' + ap.id + '/decide', { decision: 'approved', note: 'UI 验收同意' });
  log('审批通过并恢复执行', true, ap.id);
  await sleep(2500);

  // ---- 截图：工作台完成态 ----
  r = await capture(auth, device, '/pages/jobs/session/index?id=' + encodeURIComponent(sessionId), 4000, 'jobs-session-completed.png');
  log('工作台完成态', r.data.status === 'completed', `${r.data.status} · ${r.data.doneCount || 0} 步完成`);

  // ---- 截图：执行记录 ----
  r = await capture(auth, device, '/pages/jobs/reports/index', 3500, 'jobs-reports.png');
  log('执行记录列表', (r.data.shown || []).length > 0, `${(r.data.sessions || []).length} 条会话`);

  // ---- 创建排班并截图 ----
  const shift = await api(auth.token, 'POST', '/api/app/v1/job-shifts', {
    name: 'UI 验收早班', jobCode: 'receptionist', deviceId: device.id, cron: '0 9 * * *', enabled: true,
  });
  log('创建排班', !!shift.id, shift.id || '');
  r = await capture(auth, device, '/pages/jobs/schedule/index', 3500, 'jobs-schedule.png');
  log('排班列表展示', (r.data.shifts || []).length > 0, `${(r.data.shifts || []).length} 个班次`);
  const mine = (r.data.shifts || []).find((s) => s.id === shift.id);
  log('排班 cron 可读', !!mine && !!mine.scheduleText, mine ? mine.scheduleText : '');

  // ---- 截图：岗位中心 / 参数页 / 我的入口 ----
  r = await capture(auth, device, '/pages/jobs/index', 2500, 'jobs-center.png');
  log('岗位中心截图页', r.route === 'pages/jobs/index', r.route);
  r = await capture(auth, device, '/pages/jobs/detail/index?code=receptionist', 3500, 'jobs-detail.png');
  log('参数页截图页', r.route === 'pages/jobs/detail/index' && (r.data.fields || []).length > 0, `${(r.data.fields || []).length} 参数`);
  r = await capture(auth, device, '/pages/mine/index', 3000, 'jobs-mine-entry.png');
  log('我的页展示岗位入口', r.data.jobsReady === true, `进行中 ${r.data.jobActive || 0} · 待审批 ${r.data.jobPending || 0}`);

  fs.writeFileSync(path.join(SHOTS, 'jobs-ui-state.json'), JSON.stringify({
    sessionId, shiftId: shift.id, deviceId: device.id, userId: (auth.user && auth.user.id) || 0,
    at: new Date().toISOString(), results: results.map((x) => ({ name: x.name, ok: x.ok })),
  }, null, 2));

  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('ui error:', e && e.message ? e.message : e); process.exit(2); });
