#!/usr/bin/env node
// 工作台现场画面 + 事件/审批复核（本地 8801 + 开发者工具 develop）。
// 流程：启动 mock 会话 → 打开工作台（画面默认关）→ 点“查看画面” → 审批同意 → 等出图与完成 → 截图。
// 不打印 token；测试会话由 tools/jobs-cleanup.cjs 精确清理。
const fs = require('fs');
const path = require('path');
const automator = require('miniprogram-automator');

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  const devices = (await (await fetch(BASE + '/api/app/v1/devices', { headers: { Authorization: 'Bearer ' + body.token } })).json()).devices || [];
  return { token: body.token, user: body.user, devices };
}

async function ensureMembership(auth) {
  if (auth.devices.length) return auth.devices[0];
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(ROOT, '..', 'wukong-console', 'data', 'console.db'));
  const d = db.prepare('SELECT id FROM devices WHERE deleted = 0 ORDER BY id LIMIT 1').get();
  if (!d) { db.close(); throw new Error('本地后台无设备'); }
  const ex = db.prepare('SELECT id FROM app_device_members WHERE user_id = ? AND device_id = ?').get(auth.user.id, d.id);
  if (!ex) db.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(auth.user.id, d.id, 'owner', null, Date.now());
  db.close();
  const devices = (await (await fetch(BASE + '/api/app/v1/devices', { headers: { Authorization: 'Bearer ' + auth.token } })).json()).devices || [];
  if (!devices.length) throw new Error('测试账号无设备');
  return devices[0];
}

async function apiJson(token, method, p, data) {
  const res = await fetch(BASE + p, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  return res.json().catch(() => ({}));
}

async function dataOf(page) {
  if (!page) return {};
  return (typeof page.data === 'function' ? await page.data() : page.data) || {};
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  const auth = await login();
  const device = await ensureMembership(auth);
  check('测试账号与设备', !!device.id, 'device=' + device.id);

  const started = await apiJson(auth.token, 'POST', '/api/app/v1/jobs/receptionist/start', { deviceId: device.id, params: { mock: true } });
  const sessionId = started.session && started.session.id;
  check('启动 mock 会话', !!sessionId, sessionId || '');
  await sleep(900);

  const mini = await automator.connect({ wsEndpoint: WS });
  const consoleErrors = [];
  mini.on('console', (m) => {
    if (m && m.type === 'error') consoleErrors.push(String((m.args || []).join(' ')).slice(0, 200));
  });
  mini.on('exception', (m) => { consoleErrors.push('EXCEPTION ' + JSON.stringify(m).slice(0, 200)); });
  await mini.callWxMethod('setStorageSync', 'apiBase', BASE);
  await mini.callWxMethod('setStorageSync', 'appToken', auth.token);
  await mini.callWxMethod('setStorageSync', 'appUser', auth.user || null);
  await mini.callWxMethod('setStorageSync', 'deviceId', device.id);
  await mini.reLaunch('/pages/home/index');
  await sleep(900);
  await mini.reLaunch('/pages/jobs/session/index?id=' + encodeURIComponent(sessionId));
  await sleep(4500);

  let page = await mini.currentPage();
  let data = await dataOf(page);
  check('工作台默认关闭画面（隐私）', data.frameOn === false && !data.framePath, `frameOn=${data.frameOn}`);
  check('事件轮询展示待审批', !!data.pendingApproval, data.pendingApproval ? data.pendingApproval.title : (data.status || ''));
  check('事件轮询展示步骤/工具', (data.steps || []).length > 0 && (data.tools || []).length > 0,
    `steps=${(data.steps || []).length} tools=${(data.tools || []).length}`);

  let btn = await page.$('.frame-empty .btn');
  if (!btn) btn = await page.$('.frame-empty button');
  if (!btn) btn = await page.$('.frame-card button');
  check('找到“查看画面”按钮', !!btn);
  let firstFrameMs = null;
  let firstFrameAttempts = null;
  let firstFrameError = '';
  let completedWaitMs = null;
  if (btn) {
    try { await mini.pageScrollTo(520); } catch (e) { /* ignore */ }
    await sleep(300);
    const tapAt = Date.now();
    await btn.tap();
    while (Date.now() - tapAt < 30000) {
      page = await mini.currentPage();
      data = await dataOf(page);
      if (data.framePath) {
        firstFrameMs = Date.now() - tapAt;
        firstFrameAttempts = data.frameAttempts || 0;
        break;
      }
      if (data.frameError) firstFrameError = data.frameError;
      await sleep(120);
    }
    check('手动开启画面', data.frameOn === true, `frameOn=${data.frameOn}`);
    check('首帧直接出图', !!data.framePath && !data.frameError,
      data.framePath
        ? `firstFrameMs=${firstFrameMs} · 第 ${firstFrameAttempts} 次`
        : `frameError=${firstFrameError || data.frameError || 'none'} · 第 ${data.frameAttempts || 0} 次`);

    // 立即同意审批，避免超时
    const pending = (await apiJson(auth.token, 'GET', '/api/app/v1/job-approvals?status=pending')).approvals || [];
    const ap = pending.find((a) => a.session_id === sessionId);
    if (ap) {
      await apiJson(auth.token, 'POST', '/api/app/v1/job-approvals/' + ap.id + '/decide', { decision: 'approved', note: 'frame-check 同意' });
      check('审批同意已提交', true, 'approval=' + ap.id);
    } else {
      check('审批同意已提交', false, '未找到待审批记录');
    }

    const t0 = Date.now();
    while (Date.now() - t0 < 30000) {
      page = await mini.currentPage();
      data = await dataOf(page);
      if (data.status === 'completed') break;
      await sleep(500);
    }
    completedWaitMs = Date.now() - t0;
    check('审批后工作台轮询到完成', data.status === 'completed' && !data.pendingApproval,
      `status=${data.status} steps=${data.doneCount}/${(data.steps || []).length} · 等待 ${completedWaitMs}ms`);
  }

  check('页面无 console error', consoleErrors.length === 0, consoleErrors.length ? consoleErrors[0] : '0 条');

  try { await mini.pageScrollTo(250); } catch (e) { /* ignore */ }
  await sleep(300);
  await mini.screenshot({ path: path.join(SHOTS, 'jobs-session-frame.png') });

  const evidence = {
    at: new Date().toISOString(),
    sessionId,
    deviceId: device.id,
    frameOnDefault: false,
    framePathReady: !!(data && data.framePath),
    firstFrameMs,
    firstFrameAttempts,
    firstFrameError: firstFrameError || '',
    completedWaitMs,
    frameAttemptsAtEnd: (data && data.frameAttempts) || 0,
    frameErrorAtEnd: (data && data.frameError) || '',
    statusAfterApprove: data && data.status,
    doneSteps: data && data.doneCount,
    consoleErrors,
    results: results.map((r) => ({ name: r.name, ok: r.ok, detail: r.detail })),
  };
  fs.writeFileSync(path.join(SHOTS, 'jobs-frame-evidence.json'), JSON.stringify(evidence, null, 2));
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('frame ui error:', e && e.message ? e.message : e); process.exit(2); });
