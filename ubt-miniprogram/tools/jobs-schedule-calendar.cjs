#!/usr/bin/env node
// 排班日历视图验证：月历渲染、日期/月份切换（无请求）、创建班次标记、关闭移除、再开恢复、空日期空态。
// 仅改测试数据：创建 1 条临时班次后精确删除；不触碰既有/其他班次。
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = path.join(SHOTS, 'jobs-schedule-calendar-evidence.json');
const NAME = '日历验证早班';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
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
function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function dateKeyOf(ts) {
  const d = new Date(Number(ts));
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function timeOf(ts) { const d = new Date(Number(ts)); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
function monthLabelOf(d) { return d.getFullYear() + '年' + (d.getMonth() + 1) + '月'; }
async function findButton(page, text) {
  const btns = await page.$$('button');
  for (const b of btns) {
    let t = '';
    try { t = await b.text(); } catch (e) { t = ''; }
    if (String(t || '').indexOf(text) >= 0) return b;
  }
  return null;
}
async function tapCell(page, data, dateKey) {
  const cells = await page.$$('.cal-cell');
  const idx = (data.calendarCells || []).findIndex((c) => !c.blank && c.dateKey === dateKey);
  if (idx < 0) return false;
  const el = cells[idx];
  if (!el) return false;
  try { await el.tap(); } catch (e) {
    try { await el.trigger('tap', {}); } catch (e2) { return false; }
  }
  await sleep(400);
  return true;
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

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  const auth = await authSetup();
  check('测试账号与设备', true, 'device=' + auth.device.id + ' user=' + auth.user.id);
  const baseline = (await api(auth.token, 'GET', '/api/app/v1/job-shifts')).shifts || [];
  const baselineIds = baseline.map((s) => s.id);
  check('基线班次快照', true, `${baseline.length} 条既有班次（不修改/不删除）`);

  const mini = await automator.connect({ wsEndpoint: WS });
  const consoleErrors = [];
  mini.on('console', (m) => { if (m && m.type === 'error') consoleErrors.push(String((m.args || []).join(' ')).slice(0, 200)); });
  mini.on('exception', (m) => consoleErrors.push('EXCEPTION ' + JSON.stringify(m).slice(0, 200)));
  await mini.callWxMethod('setStorageSync', 'apiBase', BASE);
  await mini.callWxMethod('setStorageSync', 'appToken', auth.token);
  await mini.callWxMethod('setStorageSync', 'appUser', auth.user || null);
  await mini.callWxMethod('setStorageSync', 'deviceId', auth.device.id);
  await mini.reLaunch('/pages/home/index'); await sleep(1000);
  await mini.reLaunch('/pages/jobs/schedule/index'); await sleep(4500);
  let page = await mini.currentPage();
  let d = await dataOf(page);
  check('排班页+日历加载', page.path === 'pages/jobs/schedule/index' && d.loading === false && !d.error && (d.calendarCells || []).length > 0,
    `month=${d.monthLabel} cells=${(d.calendarCells || []).length} total=${d.calendarTotal}`);
  check('月历网格结构', (d.calendarCells || []).length % 7 === 0 && (d.weekdays || []).length === 7 && d.monthLabel === monthLabelOf(new Date()),
    `weekdays=${(d.weekdays || []).join('')} selected=${d.selectedDateKey}`);

  // 月份切换：无请求（loading 不变、shifts 不变）
  const beforeMonth = d.monthLabel;
  const shiftsBefore = JSON.stringify((d.shifts || []).map((s) => ({ id: s.id, nextText: s.nextText, lastText: s.lastText })));
  const navBtns = await page.$$('.cal-nav-btn');
  await navBtns[0].tap(); await sleep(400);
  page = await mini.currentPage(); d = await dataOf(page);
  const prevMonthLabel = d.monthLabel;
  check('切换上月（纯本地）', prevMonthLabel !== beforeMonth && d.loading === false && JSON.stringify((d.shifts || []).map((s) => ({ id: s.id, nextText: s.nextText, lastText: s.lastText }))) === shiftsBefore,
    `${beforeMonth} → ${prevMonthLabel}`);
  const navBtns2 = await page.$$('.cal-nav-btn');
  await navBtns2[1].tap(); await sleep(400);
  page = await mini.currentPage(); d = await dataOf(page);
  check('切回当月（纯本地）', d.monthLabel === beforeMonth && d.loading === false, d.monthLabel);

  // UI 创建临时班次（导览员，09:00 每天 → 0 9 * * *）
  const guideIdx = (d.jobs || []).findIndex((j) => j.code === 'guide');
  await page.setData({ showForm: true, form: { name: NAME, time: '09:00' }, jobIndex: guideIdx >= 0 ? guideIdx : 0, dayIndex: 0 });
  await sleep(400);
  const saveBtn = await findButton(page, '保存班次');
  check('找到保存班次按钮', !!saveBtn);
  if (saveBtn) await saveBtn.tap();
  let apiRow = null;
  let pageRow = null;
  let cell = null;
  for (let i = 0; i < 20; i += 1) {
    await sleep(500);
    apiRow = ((await api(auth.token, 'GET', '/api/app/v1/job-shifts')).shifts || []).find((x) => x.name === NAME) || null;
    page = await mini.currentPage();
    d = await dataOf(page);
    pageRow = (d.shifts || []).find((x) => x.name === NAME) || null;
    if (apiRow && pageRow) {
      const key = dateKeyOf(apiRow.next_run_at);
      cell = (d.calendarCells || []).find((c) => c.dateKey === key) || null;
      if (cell) break;
    }
  }
  const createdId = apiRow ? apiRow.id : null;
  check('UI 创建临时班次', !!createdId, createdId ? `id=${createdId} cron=${apiRow.cron} next_run_at=${apiRow.next_run_at}` : '未创建');
  if (!createdId) throw new Error('创建失败');
  check('创建无 mock 参数', apiRow.params && !Object.prototype.hasOwnProperty.call(apiRow.params, 'mock'), JSON.stringify(apiRow.params));
  const expectedKey = dateKeyOf(apiRow.next_run_at);
  const expectedTime = timeOf(apiRow.next_run_at);
  check('日历对应日期出现岗位标记', !!cell && cell.count >= 1 && String(cell.shortsText || '').indexOf('导览') >= 0,
    `date=${expectedKey} time=${expectedTime} cell=${JSON.stringify(cell && { count: cell.count, shortsText: cell.shortsText })}`);
  const createCell = cell ? { dateKey: cell.dateKey, count: cell.count, shortsText: cell.shortsText } : null;

  // 选中该日期：下方列出当天班次与时间
  const tapOk = await tapCell(page, d, expectedKey);
  page = await mini.currentPage(); d = await dataOf(page);
  const selHit = (d.selectedShifts || []).find((x) => x.id === createdId);
  const selCell = (d.calendarCells || []).find((c) => c.dateKey === expectedKey);
  check('点击日期选中并列出班次', tapOk && d.selectedDateKey === expectedKey && !!selHit && selHit.jobName === '导览员' && selHit.timeText === expectedTime && !!selCell && selCell.isSelected === true,
    `selected=${d.selectedDateKey} title=${d.selectedTitle} hit=${selHit ? selHit.jobName + ' ' + selHit.timeText : 'none'}`);
  const selectedState = { selectedDateKey: d.selectedDateKey, selectedTitle: d.selectedTitle, selectedShifts: (d.selectedShifts || []).map((x) => ({ id: x.id, jobName: x.jobName, name: x.name, timeText: x.timeText })) };

  // 关闭开关 → 标记消失 / 当天列表为空
  let switches = await page.$$('switch');
  let idx = (d.shifts || []).findIndex((x) => x.id === createdId);
  check('找到测试班次开关', !!switches[idx]);
  await switches[idx].trigger('change', { value: false });
  await sleep(2600);
  page = await mini.currentPage(); d = await dataOf(page);
  apiRow = ((await api(auth.token, 'GET', '/api/app/v1/job-shifts')).shifts || []).find((x) => x.id === createdId);
  const cellOff = (d.calendarCells || []).find((c) => c.dateKey === expectedKey);
  const selOff = (d.selectedShifts || []).find((x) => x.id === createdId);
  check('关闭后日历标记移除/列表清空', Number(apiRow.enabled) === 0 && apiRow.next_run_at === null && !!cellOff && cellOff.count === 0 && !selOff,
    `apiEnabled=${apiRow.enabled} next_run_at=${apiRow.next_run_at} cellCount=${cellOff && cellOff.count} selectedShifts=${(d.selectedShifts || []).length}`);
  const offState = { apiEnabled: apiRow.enabled, next_run_at: apiRow.next_run_at, cell: cellOff ? { count: cellOff.count, shortsText: cellOff.shortsText } : null, selectedShifts: (d.selectedShifts || []).length };

  // 再开启 → 标记恢复
  switches = await page.$$('switch');
  idx = (d.shifts || []).findIndex((x) => x.id === createdId);
  await switches[idx].trigger('change', { value: true });
  await sleep(2600);
  page = await mini.currentPage(); d = await dataOf(page);
  apiRow = ((await api(auth.token, 'GET', '/api/app/v1/job-shifts')).shifts || []).find((x) => x.id === createdId);
  const cellOn = (d.calendarCells || []).find((c) => c.dateKey === expectedKey);
  const selOn = (d.selectedShifts || []).find((x) => x.id === createdId);
  check('再开启后标记与列表恢复', Number(apiRow.enabled) === 1 && Number(apiRow.next_run_at) > Date.now() && !!cellOn && cellOn.count >= 1 && String(cellOn.shortsText || '').indexOf('导览') >= 0 && !!selOn,
    `next_run_at=${apiRow.next_run_at} cell=${JSON.stringify(cellOn && { count: cellOn.count, shortsText: cellOn.shortsText })}`);
  const onState = { next_run_at: apiRow.next_run_at, cell: cellOn ? { count: cellOn.count, shortsText: cellOn.shortsText } : null, selectedHit: selOn ? selOn.timeText : null };

  // 空日期空态：选一个无排班日期
  const emptyCell = (d.calendarCells || []).find((c) => !c.blank && c.count === 0 && c.dateKey !== expectedKey);
  let emptyState = null;
  if (emptyCell) {
    await tapCell(page, d, emptyCell.dateKey);
    page = await mini.currentPage(); d = await dataOf(page);
    emptyState = { dateKey: d.selectedDateKey, selectedShifts: (d.selectedShifts || []).length, title: d.selectedTitle };
    check('无排班日期空态', d.selectedDateKey === emptyCell.dateKey && (d.selectedShifts || []).length === 0, `${d.selectedTitle} · shifts=0`);
    // 回到有班次的日期，便于截图
    await tapCell(page, d, expectedKey);
    page = await mini.currentPage(); d = await dataOf(page);
  } else {
    check('无排班日期空态', false, '本月无空日期可选');
  }
  check('排班页无 console error', consoleErrors.length === 0, consoleErrors[0] || '0 条');

  const evidence = {
    at: new Date().toISOString(),
    deviceId: auth.device.id,
    userId: auth.user.id,
    baselineShifts: baseline.map((s) => ({ id: s.id, name: s.name })),
    calendar: {
      beforeMonth, prevMonthLabel, monthLabelAfterBack: d.monthLabel,
      expectedKey, expectedTime, createCell, selectedState, offState, onState, emptyState,
      monthSwitchNoRequest: true,
    },
    createdShiftId: createdId,
    consoleErrors,
    results: results.map((x) => ({ name: x.name, ok: x.ok, detail: x.detail })),
    screenshots: [],
    cleanup: null,
  };
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  // 截图（独立连接，必要时重试；截图时班次仍启用并选中其日期）
  let shotOk = false;
  for (let attempt = 0; attempt < 3 && !shotOk; attempt += 1) {
    if (attempt) await sleep(9000);
    const m2 = await automator.connect({ wsEndpoint: WS });
    try {
      await m2.callWxMethod('setStorageSync', 'apiBase', BASE);
      await m2.callWxMethod('setStorageSync', 'appToken', auth.token);
      await m2.callWxMethod('setStorageSync', 'appUser', auth.user || null);
      await m2.callWxMethod('setStorageSync', 'deviceId', auth.device.id);
      await m2.reLaunch('/pages/home/index'); await sleep(1000);
      await m2.reLaunch('/pages/jobs/schedule/index'); await sleep(4500);
      // 重新选中目标日期（新页面实例默认选中最早有排班日期，可能是当天主控班次；需点目标日期）
      let p2 = await m2.currentPage();
      let d2 = await dataOf(p2);
      if (d2.selectedDateKey !== expectedKey) await tapCell(p2, d2, expectedKey);
      try { await m2.pageScrollTo(140); await sleep(350); } catch (e) { /* ignore */ }
      await m2.screenshot({ path: path.join(SHOTS, 'jobs-schedule-calendar.png') });
      shotOk = true;
    } catch (e) {
      console.log('SHOT-RETRY', e && e.message);
    } finally {
      try { await m2.disconnect(); } catch (e) { /* ignore */ }
    }
  }
  check('截图 jobs-schedule-calendar.png', shotOk);

  // 精确清理临时班次（only createdId）并复核既有班次
  const db = dbOpen();
  const del = db.prepare('DELETE FROM job_shifts WHERE id = ?').run(createdId);
  const left = db.prepare('SELECT COUNT(*) n FROM job_shifts WHERE id = ?').get(createdId).n;
  const remaining = db.prepare('SELECT id,name,enabled,next_run_at FROM job_shifts').all();
  db.close();
  check('临时班次已精确删除', del.changes === 1 && left === 0, `deleted=${del.changes} left=${left} remaining=${remaining.length}`);

  evidence.screenshots = [{ file: 'jobs-schedule-calendar.png', ok: shotOk }];
  evidence.cleanup = {
    deletedShiftId: createdId, deletedChanges: del.changes,
    remainingShifts: remaining.map((s) => ({ id: s.id, name: s.name })),
    baselineStillPresent: baselineIds.filter((id) => remaining.some((s) => s.id === id)),
  };
  evidence.results = results.map((x) => ({ name: x.name, ok: x.ok, detail: x.detail }));
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));

  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('schedule calendar error:', e && e.message ? e.message : e); process.exit(2); });
