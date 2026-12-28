#!/usr/bin/env node
// P1-2 多岗位兼容：4 岗列表、guide/meeting/inspector 参数表单、guide/meeting mock 流程（不触真机）。
// 开发者工具 develop + 本地 8801 + 固定测试账号；不打印 token；测试数据由精确 ID 清理。
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = process.env.OUT || path.join(SHOTS, 'jobs-p12-evidence.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let lastCaptureAt = 0;

function check(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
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
function dbOpen() { return new DatabaseSync(path.join(ROOT, '..', 'wukong-console', 'data', 'console.db')); }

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
async function inject(mini, auth) {
  await mini.callWxMethod('setStorageSync', 'apiBase', BASE);
  await mini.callWxMethod('setStorageSync', 'appToken', auth.token);
  await mini.callWxMethod('setStorageSync', 'appUser', auth.user || null);
  await mini.callWxMethod('setStorageSync', 'deviceId', auth.device.id);
}
async function openPage(mini, url, wait) {
  await mini.reLaunch('/pages/home/index');
  await sleep(900);
  await mini.reLaunch(url);
  await sleep(wait);
  const page = await mini.currentPage();
  return { page, data: await dataOf(page) };
}
async function capture(auth, url, wait, scroll, file) {
  let err = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const gap = Date.now() - lastCaptureAt;
    if (lastCaptureAt && gap < 7500) await sleep(7500 - gap);
    const mini = await automator.connect({ wsEndpoint: WS });
    try {
      await inject(mini, auth);
      await mini.reLaunch('/pages/home/index');
      await sleep(900);
      await mini.reLaunch(url);
      await sleep(wait);
      if (scroll) { try { await mini.pageScrollTo(scroll); await sleep(350); } catch (e) { /* ignore */ } }
      await mini.screenshot({ path: path.join(SHOTS, file) });
      lastCaptureAt = Date.now();
      return true;
    } catch (e) {
      err = e;
      console.log('CAPTURE-RETRY', file, e && e.message);
    } finally {
      try { await mini.disconnect(); } catch (e) { /* ignore */ }
    }
    await sleep(7500);
  }
  console.log('CAPTURE-FAIL', file, err && err.message);
  return false;
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  const auth = await authSetup();
  check('测试账号与设备', true, 'device=' + auth.device.id + ' user=' + auth.user.id);

  const db0 = dbOpen();
  const handoffBaseline = Number(db0.prepare('SELECT COALESCE(MAX(id),0) m FROM handoffs').get().m) || 0;
  db0.close();

  const mini = await automator.connect({ wsEndpoint: WS });
  const consoleErrors = [];
  mini.on('console', (m) => { if (m && m.type === 'error') consoleErrors.push(String((m.args || []).join(' ')).slice(0, 200)); });
  mini.on('exception', (m) => consoleErrors.push('EXCEPTION ' + JSON.stringify(m).slice(0, 200)));
  await inject(mini, auth);

  // ---- 1) 岗位中心 4 岗 ----
  let r = await openPage(mini, '/pages/jobs/index', 3200);
  const jobs = r.data.jobs || [];
  const EXPECT = { receptionist: '前台接待员', inspector: '巡检员', guide: '导览员', meeting: '会议助理' };
  const byCode = {};
  jobs.forEach((j) => { byCode[j.code] = j.name; });
  check('岗位中心列出 4 岗', jobs.length === 4, jobs.map((j) => `${j.code}:${j.name}`).join(' · '));
  const namesOk = Object.keys(EXPECT).every((code) => byCode[code] === EXPECT[code]);
  check('4 岗名称正确', namesOk, JSON.stringify(byCode));

  // ---- 2) 详情页参数 schema ----
  const detailExpect = {
    guide: ['area', 'route'],
    meeting: ['meeting', 'topic', 'area'],
    inspector: ['area', 'focus'],
  };
  const detailEvidence = {};
  for (const code of ['guide', 'meeting', 'inspector']) {
    r = await openPage(mini, '/pages/jobs/detail/index?code=' + encodeURIComponent(code), 4300);
    const d = r.data;
    const fields = d.fields || [];
    const names = fields.map((f) => f.name);
    const mockField = fields.find((f) => f.name === 'mock');
    const expected = detailExpect[code];
    const fieldsOk = expected.every((n) => names.indexOf(n) >= 0);
    const mockOk = !!mockField && /仅演示/.test(mockField.label || '');
    check(`${code} 详情参数表单`, !!d.job && fieldsOk, `${d.job ? d.job.name : 'no-job'} · fields=${names.join(',')}`);
    check(`${code} mock 仅演示`, mockOk, mockField ? `label="${mockField.label}"` : '无 mock 字段');
    check(`${code} 默认值渲染`, expected.every((n) => {
      const f = fields.find((x) => x.name === n);
      return f && d.values && d.values[n] !== undefined && d.values[n] !== '';
    }), JSON.stringify(fields.filter((f) => expected.indexOf(f.name) >= 0).map((f) => ({ name: f.name, label: f.label, default: f.default, value: d.values && d.values[f.name] }))));
    detailEvidence[code] = {
      jobName: d.job && d.job.name,
      fields: fields.map((f) => ({ name: f.name, label: f.label, type: f.type, required: f.required, default: f.default })),
      values: d.values,
    };
  }

  // ---- 3) guide / meeting mock 流程（工作台步骤/审批/完成） ----
  const runs = {};
  async function runMockJob(code, params, expectSteps) {
    const st = await api(auth.token, 'POST', `/api/app/v1/jobs/${code}/start`, { deviceId: auth.device.id, params: Object.assign({ mock: true }, params) });
    const sid = st.session && st.session.id;
    const s0 = (await api(auth.token, 'GET', '/api/app/v1/job-sessions/' + sid)).session;
    check(`${code} 以 mock=true 启动`, !!sid && s0.params && s0.params.mock === true, `id=${sid} params=${JSON.stringify(s0.params)}`);
    await mini.reLaunch('/pages/home/index');
    await sleep(900);
    await mini.reLaunch('/pages/jobs/session/index?id=' + encodeURIComponent(sid));
    await sleep(4200);
    let page = await mini.currentPage();
    let pd = await dataOf(page);
    let pending = pd.pendingApproval;
    let pendingTitle = pending ? pending.title : '';
    if (!pending) {
      for (let i = 0; i < 10; i += 1) {
        await sleep(500);
        page = await mini.currentPage();
        pd = await dataOf(page);
        if (pd.pendingApproval) { pending = pd.pendingApproval; pendingTitle = pending.title; break; }
      }
    }
    check(`${code} 工作台显示步骤/待审批`, !!pending && (pd.steps || []).length > 0,
      `title=${(pd.session && pd.session.jobName) || ''} · steps=${(pd.steps || []).length} · pending="${pendingTitle}" · status=${pd.status}`);
    let tapped = false;
    if (pending) {
      const btn = await page.$('.approval-card .btn-primary');
      if (btn) { await btn.tap(); tapped = true; }
    }
    check(`${code} 工作台内点击同意`, tapped);
    let sess = null;
    for (let i = 0; i < 30; i += 1) {
      sess = (await api(auth.token, 'GET', '/api/app/v1/job-sessions/' + sid)).session;
      if (sess.status === 'completed' || sess.status === 'failed') break;
      await sleep(400);
    }
    const doneSteps = (sess.steps || []).filter((s) => s.status === 'done').length;
    check(`${code} 审批后 completed`, sess.status === 'completed' && doneSteps === expectSteps,
      `${sess.status} · ${doneSteps}/${(sess.steps || []).length} 步`);
    const aprs = (await api(auth.token, 'GET', '/api/app/v1/job-approvals?status=approved')).approvals || [];
    const row = aprs.find((a) => a.session_id === sid);
    check(`${code} 审批记录为 app 账号`, !!(row && String(row.decided_by || '').startsWith('app:')),
      row ? `${row.status} · ${row.decided_by}` : 'none');
    for (let i = 0; i < 10; i += 1) {
      page = await mini.currentPage();
      pd = await dataOf(page);
      if (pd.status === 'completed') break;
      await sleep(500);
    }
    check(`${code} 工作台轮询到完成`, pd.status === 'completed', `page=${pd.status} done=${pd.doneCount}/${(pd.steps || []).length}`);
    return {
      sessionId: sid,
      params: s0.params,
      pendingTitle,
      approval: row ? { id: row.id, status: row.status, decided_by: row.decided_by } : null,
      status: sess.status,
      doneSteps,
      totalSteps: (sess.steps || []).length,
      pageStatus: pd.status,
      tools: (sess.toolCalls || []).map((c) => ({ tool: c.tool, status: c.status, latencyMs: c.latency_ms })),
    };
  }

  runs.guide = await runMockJob('guide', { area: '大厅', route: '入口-前台-等候区' }, 10);
  runs.meeting = await runMockJob('meeting', { meeting: '今日会议', topic: '政策宣讲', area: '大厅' }, 9);

  check('岗位中心/工作台无 console error', consoleErrors.length === 0, consoleErrors[0] || '0 条');
  fs.writeFileSync(OUT, JSON.stringify({
    at: new Date().toISOString(),
    deviceId: auth.device.id,
    userId: auth.user.id,
    jobs: jobs.map((j) => ({ code: j.code, name: j.name, role: j.role, version: j.version, params: (j.paramSchema || []).map((f) => f.name) })),
    details: detailEvidence,
    runs,
    consoleErrors,
    results: results.map((x) => ({ name: x.name, ok: x.ok, detail: x.detail })),
  }, null, 2));
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  // ---- 4) 截图（独立连接 + 冷却，避免 devtools 截图后卡顿） ----
  const shots = [
    { file: 'jobs-p12-list.png', url: '/pages/jobs/index', wait: 3200, scroll: 420 },
    { file: 'jobs-p12-guide-detail.png', url: '/pages/jobs/detail/index?code=guide', wait: 4200, scroll: 240 },
    { file: 'jobs-p12-guide.png', url: '/pages/jobs/session/index?id=' + encodeURIComponent(runs.guide.sessionId), wait: 4200, scroll: 0 },
    { file: 'jobs-p12-meeting-detail.png', url: '/pages/jobs/detail/index?code=meeting', wait: 4200, scroll: 300 },
    { file: 'jobs-p12-meeting.png', url: '/pages/jobs/session/index?id=' + encodeURIComponent(runs.meeting.sessionId), wait: 4200, scroll: 0 },
    { file: 'jobs-p12-inspector-detail.png', url: '/pages/jobs/detail/index?code=inspector', wait: 4200, scroll: 240 },
  ];
  const shotResults = [];
  for (const s of shots) {
    const ok = await capture(auth, s.url, s.wait, s.scroll, s.file);
    shotResults.push({ file: s.file, ok });
    check('截图 ' + s.file, ok);
  }

  // 清理本次 notify 产生的 handoff（精确匹配本次默认文案），并记录 id
  const db = dbOpen();
  const createdHandoffs = db.prepare('SELECT id, device_id, reason, summary, ticket FROM handoffs WHERE id > ? ORDER BY id').all(handoffBaseline);
  const mine = createdHandoffs.filter((h) => /导览线路|今日会议/.test(String(h.summary || '')));
  if (mine.length) {
    const marks = mine.map(() => '?').join(',');
    db.prepare(`DELETE FROM handoffs WHERE id IN (${marks})`).run(...mine.map((h) => h.id));
  }
  db.close();
  check('测试 notify handoff 已清理', mine.length > 0, mine.map((h) => `#${h.id}/${h.ticket}`).join(', '));

  const ev = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  ev.screenshots = shotResults;
  ev.notifyHandoffsCleaned = mine.map((h) => ({ id: h.id, ticket: h.ticket, summary: h.summary }));
  ev.handoffBaseline = handoffBaseline;
  fs.writeFileSync(OUT, JSON.stringify(ev, null, 2));

  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('p12 multi error:', e && e.message ? e.message : e); process.exit(2); });
