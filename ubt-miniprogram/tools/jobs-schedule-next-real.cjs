#!/usr/bin/env node
// 班次调度器真实字段 UI 复验：从排班页创建临时班次 → next_run_at 非空 → 页面显示真实下次执行
// → 关闭显示已停用 → 再开恢复真实时间；结束后精确删除临时班次与测试账号。
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = path.join(SHOTS, 'jobs-schedule-next-real-evidence.json');
const NAME = '真实下次执行验证';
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
function fmt(ts) {
  const n = Number(ts);
  if (!n || Number.isNaN(n)) return '';
  const d = new Date(n);
  const p = (v) => (v < 10 ? '0' + v : '' + v);
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
const TIME_RE = /^\d{2}-\d{2} \d{2}:\d{2}$/;
async function findButton(page, text) {
  const btns = await page.$$('button');
  for (const b of btns) {
    let t = '';
    try { t = await b.text(); } catch (e) { t = ''; }
    if (String(t || '').indexOf(text) >= 0) return b;
  }
  return null;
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
  const beforeShifts = ((await api(auth.token, 'GET', '/api/app/v1/job-shifts')).shifts || []).map((s) => ({ id: s.id, name: s.name, enabled: s.enabled, next_run_at: s.next_run_at, last_run_at: s.last_run_at }));
  check('基线班次快照', true, `${beforeShifts.length} 条既有班次（不会修改/删除）`);

  const mini = await automator.connect({ wsEndpoint: WS });
  const consoleErrors = [];
  mini.on('console', (m) => { if (m && m.type === 'error') consoleErrors.push(String((m.args || []).join(' ')).slice(0, 200)); });
  mini.on('exception', (m) => consoleErrors.push('EXCEPTION ' + JSON.stringify(m).slice(0, 200)));
  await mini.callWxMethod('setStorageSync', 'apiBase', BASE);
  await mini.callWxMethod('setStorageSync', 'appToken', auth.token);
  await mini.callWxMethod('setStorageSync', 'appUser', auth.user || null);
  await mini.callWxMethod('setStorageSync', 'deviceId', auth.device.id);
  await mini.reLaunch('/pages/home/index'); await sleep(1000);
  await mini.reLaunch('/pages/jobs/schedule/index'); await sleep(4200);
  let page = await mini.currentPage();
  let d = await dataOf(page);
  check('排班页加载', page.path === 'pages/jobs/schedule/index' && d.loading === false && !d.error, `shifts=${(d.shifts || []).length}`);

  // UI 表单创建（前台接待员 09:00 每天，无 mock）
  const recIdx = (d.jobs || []).findIndex((j) => j.code === 'receptionist');
  await page.setData({ showForm: true, form: { name: NAME, time: '09:00' }, jobIndex: recIdx >= 0 ? recIdx : 0, dayIndex: 0 });
  await sleep(400);
  const saveBtn = await findButton(page, '保存班次');
  check('找到保存班次按钮', !!saveBtn);
  if (saveBtn) await saveBtn.tap();
  let createdId = null;
  let apiRow = null;
  let pageRow = null;
  for (let i = 0; i < 16; i += 1) {
    await sleep(500);
    const list = (await api(auth.token, 'GET', '/api/app/v1/job-shifts')).shifts || [];
    apiRow = list.find((x) => x.name === NAME) || null;
    page = await mini.currentPage();
    d = await dataOf(page);
    pageRow = (d.shifts || []).find((x) => x.name === NAME) || null;
    if (apiRow && pageRow) break;
  }
  createdId = apiRow ? apiRow.id : null;
  check('UI 创建临时班次', !!createdId, createdId ? `id=${createdId} cron=${apiRow.cron} enabled=${apiRow.enabled}` : '未创建');
  if (!createdId) {
    fs.writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), results, consoleErrors }, null, 2));
    throw new Error('创建失败，终止');
  }
  check('创建班次无 mock 参数', apiRow.params && !Object.prototype.hasOwnProperty.call(apiRow.params, 'mock'), JSON.stringify(apiRow.params));
  check('后端 next_run_at 非空 epoch ms', Number(apiRow.next_run_at) > Date.now(), `next_run_at=${apiRow.next_run_at} (${new Date(apiRow.next_run_at).toISOString()})`);
  const expNext1 = fmt(apiRow.next_run_at);
  check('页面显示真实下次执行时间', !!pageRow && pageRow.nextText === expNext1 && TIME_RE.test(pageRow.nextText) && pageRow.nextText !== '未安排',
    `nextText="${pageRow && pageRow.nextText}" (exp ${expNext1})`);
  check('last_run_at 为 null → 尚未执行', apiRow.last_run_at === null && !!pageRow && pageRow.lastText === '尚未执行',
    `last_run_at=${apiRow.last_run_at} lastText="${pageRow && pageRow.lastText}"`);
  const createState = { id: createdId, cron: apiRow.cron, enabled: apiRow.enabled, next_run_at: apiRow.next_run_at, last_run_at: apiRow.last_run_at, pageNextText: pageRow.nextText, pageLastText: pageRow.lastText };

  // 关闭开关 → 已停用（并刷新）
  let switches = await page.$$('switch');
  let idx = (d.shifts || []).findIndex((x) => x.id === createdId);
  check('找到测试班次开关', !!switches[idx]);
  await switches[idx].trigger('change', { value: false });
  await sleep(2600);
  page = await mini.currentPage();
  d = await dataOf(page);
  apiRow = ((await api(auth.token, 'GET', '/api/app/v1/job-shifts')).shifts || []).find((x) => x.id === createdId);
  pageRow = (d.shifts || []).find((x) => x.id === createdId);
  check('关闭后页面显示已停用', !!apiRow && Number(apiRow.enabled) === 0 && !!pageRow && pageRow.enabled === false && pageRow.nextText === '已停用' && pageRow.lastText === '尚未执行',
    `apiEnabled=${apiRow && apiRow.enabled} next_run_at=${apiRow && apiRow.next_run_at} nextText="${pageRow && pageRow.nextText}" lastText="${pageRow && pageRow.lastText}"`);
  const offState = { apiEnabled: apiRow.enabled, next_run_at: apiRow.next_run_at, last_run_at: apiRow.last_run_at, pageNextText: pageRow.nextText, pageLastText: pageRow.lastText };

  // 再开启 → next_run_at 非空并恢复真实时间
  switches = await page.$$('switch');
  idx = (d.shifts || []).findIndex((x) => x.id === createdId);
  await switches[idx].trigger('change', { value: true });
  await sleep(2600);
  page = await mini.currentPage();
  d = await dataOf(page);
  apiRow = ((await api(auth.token, 'GET', '/api/app/v1/job-shifts')).shifts || []).find((x) => x.id === createdId);
  pageRow = (d.shifts || []).find((x) => x.id === createdId);
  const expNext2 = apiRow ? fmt(apiRow.next_run_at) : '';
  check('重新开启后恢复真实下次执行时间', !!apiRow && Number(apiRow.enabled) === 1 && Number(apiRow.next_run_at) > Date.now() && !!pageRow && pageRow.enabled === true && pageRow.nextText === expNext2 && TIME_RE.test(pageRow.nextText) && pageRow.nextText !== '未安排',
    `next_run_at=${apiRow && apiRow.next_run_at} (${expNext2}) pageNextText="${pageRow && pageRow.nextText}"`);
  const onState = { apiEnabled: apiRow.enabled, next_run_at: apiRow.next_run_at, last_run_at: apiRow.last_run_at, pageNextText: pageRow.nextText, pageLastText: pageRow.lastText };
  check('排班页无 console error', consoleErrors.length === 0, consoleErrors[0] || '0 条');

  // 证据（截图前写入，避免截图卡顿影响结果）
  const evidence = {
    at: new Date().toISOString(),
    backend: BASE,
    deviceId: auth.device.id,
    userId: auth.user.id,
    baselineOtherShifts: beforeShifts,
    createState,
    offState,
    onState,
    lastRunNonEmpty: apiRow.last_run_at !== null,
    lastRunNote: apiRow.last_run_at === null
      ? '当前无触发（未等待 cron 触发真实任务），last_run_at 保持 null，页面按“尚未执行”降级显示；非空 last_run_at 渲染由格式单测与 §12 降级规则覆盖'
      : 'last_run_at 非空并由页面显示',
    consoleErrors,
    results: results.map((x) => ({ name: x.name, ok: x.ok, detail: x.detail })),
    screenshots: [],
    cleanup: null,
  };
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  // 截图：独立连接，必要时重试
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
      try { await m2.pageScrollTo(120); await sleep(350); } catch (e) { /* ignore */ }
      await m2.screenshot({ path: path.join(SHOTS, 'jobs-schedule-next-real.png') });
      shotOk = true;
    } catch (e) {
      console.log('SHOT-RETRY', e && e.message);
    } finally {
      try { await m2.disconnect(); } catch (e) { /* ignore */ }
    }
  }
  check('截图 jobs-schedule-next-real.png', shotOk);

  // 精确删除临时班次（仅 createdId）并清理测试账号
  const db = dbOpen();
  const del = db.prepare('DELETE FROM job_shifts WHERE id = ?').run(createdId);
  const left = db.prepare('SELECT COUNT(*) n FROM job_shifts WHERE id = ?').get(createdId).n;
  const afterShifts = db.prepare('SELECT id,name,enabled,next_run_at,last_run_at FROM job_shifts ORDER BY created_at DESC').all();
  db.close();
  check('临时班次已精确删除', del.changes === 1 && left === 0, `deleted=${del.changes} left=${left} remainingShifts=${afterShifts.length}`);

  evidence.screenshots = [{ file: 'jobs-schedule-next-real.png', ok: shotOk }];
  evidence.cleanup = { deletedShiftId: createdId, deletedChanges: del.changes, remainingShifts: afterShifts.map((s) => ({ id: s.id, name: s.name })) };
  evidence.results = results.map((x) => ({ name: x.name, ok: x.ok, detail: x.detail }));
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));

  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('schedule next real error:', e && e.message ? e.message : e); process.exit(2); });
