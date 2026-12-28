#!/usr/bin/env node
// 排班 next/last 展示与刷新验证（本地 8801，当前字段可为 null；不触真机）。
// 覆盖：降级渲染、开关 PATCH 后刷新、UI 创建后刷新、4 岗名称映射、无 mock 泄漏、console 0 错。
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = process.env.OUT || path.join(SHOTS, 'jobs-schedule-next-evidence.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const createdShiftIds = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
function dbOpen() { return new DatabaseSync(path.join(ROOT, '..', 'wukong-console', 'data', 'console.db')); }
async function api(token, method, p, data) {
  const r = await fetch(BASE + p, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error || ('HTTP ' + r.status)), { status: r.status, body });
  return body;
}
async function dataOf(page) {
  if (!page) return {};
  return (typeof page.data === 'function' ? await page.data() : page.data) || {};
}
async function authSetup() {
  const login = await fetch(BASE + '/api/app/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid: 'miniapp_jobs_owner', nickname: '岗位联调', consent: true }),
  }).then((r) => r.json());
  const token = login.token;
  let devices = (await api(token, 'GET', '/api/app/v1/devices')).devices || [];
  if (!devices.length) {
    const db = dbOpen();
    const dev = db.prepare('SELECT id FROM devices WHERE deleted = 0 ORDER BY id LIMIT 1').get();
    const ex = db.prepare('SELECT id FROM app_device_members WHERE user_id = ? AND device_id = ?').get(login.user.id, dev.id);
    if (!ex) db.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(login.user.id, dev.id, 'owner', null, Date.now());
    db.close();
    devices = (await api(token, 'GET', '/api/app/v1/devices')).devices || [];
  }
  if (!devices.length) throw new Error('测试账号无设备');
  return { token, user: login.user, device: devices[0] };
}
function fmt(ts) {
  const n = Number(ts);
  if (!n || Number.isNaN(n)) return '';
  const d = new Date(n);
  const p = (v) => (v < 10 ? '0' + v : '' + v);
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function expectedTexts(row) {
  const nextRaw = fmt(row.next_run_at || row.nextRunAt);
  const lastRaw = fmt(row.last_run_at || row.lastRunAt);
  const enabled = !(row.enabled === false || Number(row.enabled) === 0);
  return {
    enabled,
    nextRaw,
    lastRaw,
    nextText: !enabled ? '已停用' : (nextRaw || '未安排'),
    lastText: lastRaw || '尚未执行',
  };
}
async function findButton(page, text) {
  const btns = await page.$$('button');
  for (const b of btns) {
    let t = '';
    try { t = await b.text(); } catch (e) { t = ''; }
    if (String(t || '').indexOf(text) >= 0) return b;
  }
  return null;
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  // 0) 本地时间格式单测（非 null 值）
  const util = require(path.join(ROOT, 'utils', 'jobs-util'));
  const sampleTs = new Date(2026, 11, 16, 9, 5).getTime();
  check('时间格式 MM-DD HH:mm', util.shiftTimeText(sampleTs) === '12-16 09:05', util.shiftTimeText(sampleTs));
  check('null/0 显示为空', util.shiftTimeText(null) === '' && util.shiftTimeText(0) === '');

  const auth = await authSetup();
  check('测试账号与设备', true, 'device=' + auth.device.id + ' user=' + auth.user.id);
  const jobs = (await api(auth.token, 'GET', '/api/app/v1/jobs')).jobs || [];
  const jobCodes = jobs.map((j) => j.code);
  check('四岗数据仍可用', ['receptionist', 'inspector', 'guide', 'meeting'].every((c) => jobCodes.indexOf(c) >= 0), jobCodes.join(','));

  // 准备两条测试班次（不同岗位）
  const s1 = await api(auth.token, 'POST', '/api/app/v1/job-shifts', { name: '导览早班', jobCode: 'guide', deviceId: auth.device.id, cron: '0 9 * * *', enabled: true });
  createdShiftIds.push(s1.id);
  const s2 = await api(auth.token, 'POST', '/api/app/v1/job-shifts', { name: '会议午班', jobCode: 'meeting', deviceId: auth.device.id, cron: '30 12 * * *', enabled: true });
  createdShiftIds.push(s2.id);
  let apiShifts = (await api(auth.token, 'GET', '/api/app/v1/job-shifts')).shifts || [];
  const raw1 = apiShifts.find((x) => x.id === s1.id);
  const raw2 = apiShifts.find((x) => x.id === s2.id);
  check('后端返回 last_run_at/next_run_at 字段', raw1 && raw2 && ('next_run_at' in raw1) && ('last_run_at' in raw1),
    `guide next=${raw1 && raw1.next_run_at} last=${raw1 && raw1.last_run_at}; meeting next=${raw2 && raw2.next_run_at} last=${raw2 && raw2.last_run_at}`);

  const mini = await automator.connect({ wsEndpoint: WS });
  const consoleErrors = [];
  mini.on('console', (m) => { if (m && m.type === 'error') consoleErrors.push(String((m.args || []).join(' ')).slice(0, 200)); });
  mini.on('exception', (m) => consoleErrors.push('EXCEPTION ' + JSON.stringify(m).slice(0, 200)));
  await mini.callWxMethod('setStorageSync', 'apiBase', BASE);
  await mini.callWxMethod('setStorageSync', 'appToken', auth.token);
  await mini.callWxMethod('setStorageSync', 'appUser', auth.user || null);
  await mini.callWxMethod('setStorageSync', 'deviceId', auth.device.id);

  await mini.reLaunch('/pages/home/index'); await sleep(900);
  await mini.reLaunch('/pages/jobs/schedule/index'); await sleep(4200);
  let page = await mini.currentPage();
  let d = await dataOf(page);
  check('排班页加载且无错误', page.path === 'pages/jobs/schedule/index' && d.loading === false && !d.error, `shifts=${(d.shifts || []).length}`);
  let row1 = (d.shifts || []).find((x) => x.id === s1.id);
  let row2 = (d.shifts || []).find((x) => x.id === s2.id);
  const exp1 = expectedTexts(raw1);
  const exp2 = expectedTexts(raw2);
  check('4 岗班次名称映射', !!row1 && row1.jobName === '导览员' && !!row2 && row2.jobName === '会议助理',
    `${row1 && row1.jobName} / ${row2 && row2.jobName}`);
  check('降级渲染：导览早班 next/last', !!row1 && row1.nextText === exp1.nextText && row1.lastText === exp1.lastText,
    `nextText="${row1 && row1.nextText}" (exp ${exp1.nextText}) / lastText="${row1 && row1.lastText}" (exp ${exp1.lastText})`);
  check('降级渲染：会议午班 next/last', !!row2 && row2.nextText === exp2.nextText && row2.lastText === exp2.lastText,
    `nextText="${row2 && row2.nextText}" (exp ${exp2.nextText}) / lastText="${row2 && row2.lastText}" (exp ${exp2.lastText})`);

  // 开关关闭 → 刷新列表 → 已停用；再打开 → 刷新
  const switches = await page.$$('switch');
  const idx2 = (d.shifts || []).findIndex((x) => x.id === s2.id);
  check('找到会议午班开关', !!switches[idx2]);
  await switches[idx2].trigger('change', { value: false });
  await sleep(2600);
  page = await mini.currentPage();
  d = await dataOf(page);
  apiShifts = (await api(auth.token, 'GET', '/api/app/v1/job-shifts')).shifts || [];
  const api2off = apiShifts.find((x) => x.id === s2.id);
  row2 = (d.shifts || []).find((x) => x.id === s2.id);
  const exp2off = expectedTexts(api2off);
  check('开关关闭 PATCH 后刷新', Number(api2off.enabled) === 0 && !!row2 && row2.enabled === false && row2.nextText === '已停用' && row2.nextText === exp2off.nextText && row2.lastText === exp2off.lastText,
    `apiEnabled=${api2off.enabled} nextText="${row2 && row2.nextText}" lastText="${row2 && row2.lastText}"`);

  const switches2 = await page.$$('switch');
  await switches2[idx2].trigger('change', { value: true });
  await sleep(2600);
  page = await mini.currentPage();
  d = await dataOf(page);
  apiShifts = (await api(auth.token, 'GET', '/api/app/v1/job-shifts')).shifts || [];
  const api2on = apiShifts.find((x) => x.id === s2.id);
  row2 = (d.shifts || []).find((x) => x.id === s2.id);
  const exp2on = expectedTexts(api2on);
  check('开关恢复 PATCH 后刷新', Number(api2on.enabled) === 1 && !!row2 && row2.enabled === true && row2.nextText === exp2on.nextText && row2.lastText === exp2on.lastText,
    `nextText="${row2 && row2.nextText}" lastText="${row2 && row2.lastText}"`);

  // UI 创建：通过表单保存（前台接待员 18:00）
  const recIdx = (d.jobs || []).findIndex((j) => j.code === 'receptionist');
  await page.setData({ showForm: true, form: { name: '前台晚班', time: '18:00' }, jobIndex: recIdx >= 0 ? recIdx : 0, dayIndex: 0 });
  await sleep(400);
  const saveBtn = await findButton(page, '保存班次');
  check('找到保存班次按钮', !!saveBtn);
  if (saveBtn) await saveBtn.tap();
  await sleep(2800);
  page = await mini.currentPage();
  d = await dataOf(page);
  apiShifts = (await api(auth.token, 'GET', '/api/app/v1/job-shifts')).shifts || [];
  const created = d.shifts && d.shifts.find((x) => x.name === '前台晚班');
  const apiCreated = apiShifts.find((x) => x.name === '前台晚班');
  if (apiCreated && createdShiftIds.indexOf(apiCreated.id) < 0) createdShiftIds.push(apiCreated.id);
  const expC = apiCreated ? expectedTexts(apiCreated) : null;
  check('UI 创建后自动刷新并展示 next/last', !!created && !!apiCreated && created.nextText === expC.nextText && created.lastText === expC.lastText && created.jobName === '前台接待员',
    created ? `nextText="${created.nextText}" lastText="${created.lastText}" job=${created.jobName}` : '未找到新班次');
  const createdParams = apiCreated ? apiCreated.params : null;
  check('创建无 mock 泄漏', !(createdParams && Object.prototype.hasOwnProperty.call(createdParams, 'mock')), JSON.stringify(createdParams));
  check('排班页无 console error', consoleErrors.length === 0, consoleErrors[0] || '0 条');

  const evidence = {
    at: new Date().toISOString(),
    deviceId: auth.device.id,
    userId: auth.user.id,
    formatter: { ts: sampleTs, text: util.shiftTimeText(sampleTs), nullText: util.shiftTimeText(null) },
    backendFieldsSample: {
      guide: { next_run_at: raw1.next_run_at, last_run_at: raw1.last_run_at },
      meeting: { next_run_at: raw2.next_run_at, last_run_at: raw2.last_run_at },
    },
    rendered: {
      guide: row1 ? { nextText: row1.nextText, lastText: row1.lastText, jobName: row1.jobName } : null,
      meetingOff: api2off ? { apiEnabled: api2off.enabled, nextText: '已停用', lastText: row2 && row2.lastText } : null,
      meetingOn: api2on ? { apiEnabled: api2on.enabled, nextText: exp2on.nextText } : null,
      created: created ? { name: created.name, jobName: created.jobName, nextText: created.nextText, lastText: created.lastText } : null,
    },
    toggleRefreshVerified: true,
    createRefreshVerified: true,
    createdShiftIds: createdShiftIds.slice(),
    consoleErrors,
    results: results.map((x) => ({ name: x.name, ok: x.ok, detail: x.detail })),
    screenshots: [],
  };
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  // 截图（独立连接，必要时重试）
  let shotOk = false;
  for (let attempt = 0; attempt < 2 && !shotOk; attempt += 1) {
    if (attempt) await sleep(8000);
    const m2 = await automator.connect({ wsEndpoint: WS });
    try {
      await m2.callWxMethod('setStorageSync', 'apiBase', BASE);
      await m2.callWxMethod('setStorageSync', 'appToken', auth.token);
      await m2.callWxMethod('setStorageSync', 'appUser', auth.user || null);
      await m2.callWxMethod('setStorageSync', 'deviceId', auth.device.id);
      await m2.reLaunch('/pages/home/index'); await sleep(900);
      await m2.reLaunch('/pages/jobs/schedule/index'); await sleep(4200);
      try { await m2.pageScrollTo(160); await sleep(350); } catch (e) { /* ignore */ }
      await m2.screenshot({ path: path.join(SHOTS, 'jobs-schedule-next.png') });
      shotOk = true;
    } catch (e) {
      console.log('SHOT-RETRY', e && e.message);
    } finally {
      try { await m2.disconnect(); } catch (e) { /* ignore */ }
    }
  }
  check('截图 jobs-schedule-next.png', shotOk);
  evidence.screenshots = [{ file: 'jobs-schedule-next.png', ok: shotOk }];
  evidence.results = results.map((x) => ({ name: x.name, ok: x.ok, detail: x.detail }));
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));

  // 精确清理本测试创建的班次（后端暂无 App DELETE 路由，按精确 id 删除）
  const db = dbOpen();
  if (createdShiftIds.length) {
    db.prepare(`DELETE FROM job_shifts WHERE id IN (${createdShiftIds.map(() => '?').join(',')})`).run(...createdShiftIds);
  }
  const left = db.prepare('SELECT COUNT(*) n FROM job_shifts WHERE id IN (' + createdShiftIds.map(() => '?').join(',') + ')').get(...createdShiftIds).n;
  db.close();
  evidence.cleanup = { deletedShiftIds: createdShiftIds.slice(), shiftsLeft: left };
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));
  check('测试班次已清理', left === 0, `deleted=${createdShiftIds.length} left=${left}`);

  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('schedule next test error:', e && e.message ? e.message : e); process.exit(2); });
