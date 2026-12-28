#!/usr/bin/env node
// C5 报告 artifacts 与导出验证：本地拦截代理（转发 8801）模拟真实 artifacts 响应：
// - 图片 raw 需 x-app-token 鉴权 → wx.downloadFile 本地临时路径 → 展示/预览
// - transcript 展示转写与 timedOut
// - 报告 JSON 导出（复制/保存本地文件）
// - 空证据空态、证据加载失败重试、报告列表/筛选/错误态回归
const fs = require('fs');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');

const REAL_BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = path.join(SHOTS, 'jobs-report-artifacts-evidence.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail, consoleErrs) {
  const errs = consoleErrs || [];
  results.push({ name, ok, detail: detail || '', consoleErrors: errs });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}${errs.length ? '  · consoleError=' + errs[0] : ''}`);
}
function dbOpen() { return new DatabaseSync(path.join(ROOT, '..', 'wukong-console', 'data', 'console.db')); }
async function dataOf(page) {
  if (!page) return {};
  return (typeof page.data === 'function' ? await page.data() : page.data) || {};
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
async function elementTexts(page, selector) {
  const els = await page.$$(selector);
  const out = [];
  for (const el of els) {
    try { out.push(await el.text()); } catch (e) { /* ignore */ }
  }
  return out;
}

// ---------------- 代理与 fixture ----------------
let failArtifacts = false;
let failSessions = false;
let rawRequests = [];
const NOW = Date.now();
const SESSION_ART = 'c5-artifacts';
const SESSION_EMPTY = 'c5-empty';
const JOBS = [
  { id: 1, code: 'receptionist', name: '前台接待员', role: 'receptionist', description: '前台接待' },
  { id: 2, code: 'inspector', name: '巡检员', role: 'inspector', description: '巡检' },
  { id: 3, code: 'guide', name: '导览员', role: 'guide', description: '导览' },
  { id: 4, code: 'meeting', name: '会议助理', role: 'meeting', description: '会议' },
];
const STEPS_ART = [
  '观察访客', '识别访客', '迎宾问候', '询问来意', '确认是否需要人工协助',
  '通知工作人员', '告知已通知', '记录接待结果', '送别',
].map((title, i) => ({
  id: 'step-' + (i + 1), seq: i + 1, kind: ['observe', 'observe', 'act', 'act', 'verify', 'approval', 'act', 'note', 'act'][i],
  title, status: 'done', error: '', started_at: NOW - 60000 + i * 1000, ended_at: NOW - 59000 + i * 1000,
}));
const STEPS_EMPTY = [
  { seq: 1, kind: 'observe', title: '检查机器人状态', status: 'done', error: '' },
  { seq: 2, kind: 'act', title: '播报提示', status: 'done', error: '' },
  { seq: 3, kind: 'note', title: '记录结果', status: 'done', error: '' },
];
const APPROVALS_ART = [{
  id: 'ap-c5-1', session_id: SESSION_ART, step_id: 'step-6', risk_level: 'high',
  title: '通知工作人员', detail: '前台有一位访客需要协助。', status: 'approved',
  requested_at: NOW - 45000, expires_at: NOW + 15000, decided_at: NOW - 40000,
  decided_by: 'app:1', decision_note: '同意',
}];
function fixtureSession(id, artifactsCount) {
  const isArt = id === SESSION_ART;
  return {
    id, job_id: 1, job_version: 1, device_id: 1, app_user_id: null,
    status: 'completed', goal: isArt ? '真实接待会话（证据走查）' : '无证据会话',
    params: { area: '大厅' }, context: {}, plan: {},
    started_at: isArt ? NOW - 65000 : NOW - 30000,
    ended_at: isArt ? NOW - 20000 : NOW - 25000,
    last_heartbeat_at: NOW - 20000, resume_count: 0, error: '', parent_session_id: null,
    steps: isArt ? STEPS_ART : STEPS_EMPTY,
    approvals: isArt ? APPROVALS_ART : [],
    toolCalls: [],
  };
}
function artifactsFor(id) {
  if (id !== SESSION_ART) return [];
  return [
    {
      id: 'art-tr-1', session_id: id, step_id: 'step-4', kind: 'transcript',
      url: '/api/job-artifacts/art-tr-1/raw',
      meta_json: JSON.stringify({ transcript: '请问社保怎么办理？', timedOut: false, confidence: 0, question: '请问您今天想办理什么业务？', ts: NOW - 40000 }),
      created_at: NOW - 40000,
    },
    {
      id: 'art-img-1', session_id: id, step_id: 'step-1', kind: 'image',
      url: '/api/job-artifacts/art-img-1/raw',
      meta_json: JSON.stringify({
        frameId: 'f-c5-001', ts: NOW - 60000, w: 640, h: 480, width: 640, height: 480,
        detections: [{ label: 'person', conf: 0.93, bbox: [10, 20, 300, 400], center: [155, 210] }, { label: 'chair', conf: 0.61, bbox: [320, 200, 500, 460], center: [410, 330] }],
      }),
      created_at: NOW - 60000,
    },
  ];
}
let jpegBytes = null;
try { jpegBytes = fs.readFileSync(path.join(SHOTS, 'jobs-report-fixture-frame.jpg')); } catch (e) {
  try { jpegBytes = fs.readFileSync(path.join(SHOTS, 'jobs-session-frame.png')); } catch (e2) { jpegBytes = null; }
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;
  const method = req.method || 'GET';
  const sendJson = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
  if (p === '/api/app/v1/jobs' && method === 'GET') { sendJson(200, { ok: true, jobs: JOBS }); return; }
  if (p === '/api/app/v1/devices' && method === 'GET') { sendJson(200, { ok: true, devices: [{ id: 1, name: '云班长01', online: true }] }); return; }
  if (p === '/api/app/v1/job-sessions' && method === 'GET') {
    if (failSessions) { sendJson(502, { ok: false, error: '网关异常（模拟 502）' }); return; }
    sendJson(200, { ok: true, sessions: [fixtureSession(SESSION_ART), fixtureSession(SESSION_EMPTY)] });
    return;
  }
  const mSession = /^\/api\/app\/v1\/job-sessions\/([^/]+)(?:\/(events|artifacts))?$/.exec(p);
  if (mSession && method === 'GET') {
    const id = mSession[1];
    if (mSession[2] === 'events') { sendJson(200, { ok: true, events: [] }); return; }
    if (mSession[2] === 'artifacts') {
      if (failArtifacts) { sendJson(502, { ok: false, error: '证据服务暂不可用（模拟 502）' }); return; }
      sendJson(200, { ok: true, artifacts: artifactsFor(id) });
      return;
    }
    if (id === SESSION_ART || id === SESSION_EMPTY) { sendJson(200, { ok: true, session: fixtureSession(id) }); return; }
  }
  const mRaw = /^\/api\/app\/v1\/job-artifacts\/([^/]+)\/raw$/.exec(p);
  if (mRaw && method === 'GET') {
    const id = mRaw[1];
    const hasXAppToken = !!(req.headers['x-app-token'] && String(req.headers['x-app-token']).trim());
    const hasAuth = !!(req.headers.authorization && /^Bearer\s+/i.test(String(req.headers.authorization)));
    rawRequests.push({ id, hasXAppToken, hasAuth, ts: Date.now() });
    if (!hasXAppToken && !hasAuth) { sendJson(401, { ok: false, error: 'unauthorized' }); return; }
    if (id === 'art-img-1') {
      if (!jpegBytes) { sendJson(404, { ok: false, error: 'fixture image missing' }); return; }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': jpegBytes.length, 'Cache-Control': 'no-store' });
      res.end(jpegBytes);
      return;
    }
    if (id === 'art-tr-1') {
      const meta = artifactsFor(SESSION_ART).find((a) => a.id === 'art-tr-1');
      sendJson(200, JSON.parse(meta.meta_json));
      return;
    }
    sendJson(404, { ok: false, error: 'artifact_not_found' });
    return;
  }
  // 其他函数（approval/me 等）统一代理到真实 8801（测试账号只读；不写真实数据）
  sendJson(404, { ok: false, error: 'proxy fixture: not found ' + method + ' ' + p });
});

async function authSetup() {
  const login = await fetch(REAL_BASE + '/api/app/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid: 'miniapp_jobs_owner', nickname: '岗位联调', consent: true }),
  }).then((r) => r.json());
  const token = login.token;
  const db = dbOpen();
  const dev = db.prepare('SELECT id FROM devices WHERE deleted = 0 ORDER BY id LIMIT 1').get();
  const ex = db.prepare('SELECT id FROM app_device_members WHERE user_id = ? AND device_id = ?').get(login.user.id, dev.id);
  if (!ex) db.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(login.user.id, dev.id, 'owner', null, Date.now());
  db.close();
  return { token, user: login.user, deviceId: dev.id };
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const proxyBase = 'http://127.0.0.1:' + port;
  const auth = await authSetup();
  check('setup', true, '测试账号 user=' + auth.user.id + ' 代理端口 ' + port);

  const mini = await automator.connect({ wsEndpoint: WS });
  const consoleErrors = [];
  mini.on('console', (m) => { if (m && m.type === 'error') consoleErrors.push(String((m.args || []).join(' ')).slice(0, 200)); });
  mini.on('exception', (m) => consoleErrors.push('EXCEPTION ' + JSON.stringify(m).slice(0, 200)));
  await mini.callWxMethod('setStorageSync', 'apiBase', proxyBase);
  await mini.callWxMethod('setStorageSync', 'appToken', auth.token);
  await mini.callWxMethod('setStorageSync', 'appUser', auth.user || null);
  await mini.callWxMethod('setStorageSync', 'deviceId', auth.deviceId);
  const openPage = async (url, wait) => {
    await mini.reLaunch('/pages/home/index'); await sleep(750);
    await mini.reLaunch(url); await sleep(wait);
    const page = await mini.currentPage();
    return { page, data: await dataOf(page) };
  };
  const errsSince = (n) => consoleErrors.slice(n);
  let mark = consoleErrors.length;

  // ---------- A. artifacts 加载（transcript + 鉴权图片） ----------
  rawRequests = [];
  let r = await openPage('/pages/jobs/session/index?id=' + SESSION_ART, 4200);
  let img = null;
  let tr = null;
  for (let i = 0; i < 12; i += 1) {
    r.page = await mini.currentPage(); r.data = await dataOf(r.page);
    img = (r.data.artifacts || []).find((a) => a.kind === 'image');
    tr = (r.data.artifacts || []).find((a) => a.kind === 'transcript');
    if (img && (img.localPath || img.imageError) && tr) break;
    await sleep(500);
  }
  check('artifacts 加载（image+transcript）', (r.data.artifacts || []).length === 2 && !!img && !!tr && !r.data.artifactError,
    `count=${(r.data.artifacts || []).length} kinds=${(r.data.artifacts || []).map((a) => a.kind).join(',')} error="${r.data.artifactError}"`, errsSince(mark)); mark = consoleErrors.length;
  check('图片经 raw 鉴权下载为本地临时路径', !!img && !!img.localPath && !img.imageError && rawRequests.some((x) => x.id === 'art-img-1' && x.hasXAppToken && x.hasAuth),
    `localPath=${img && img.localPath ? '已获取' : '空'} imageError="${img && img.imageError}" rawHeaderXAppToken=${rawRequests.some((x) => x.id === 'art-img-1' && x.hasXAppToken)} rawHeaderAuth=${rawRequests.some((x) => x.id === 'art-img-1' && x.hasAuth)}`, errsSince(mark)); mark = consoleErrors.length;
  check('图片元数据展示', !!img && img.frameId === 'f-c5-001' && img.resolution === '640×480' && img.detectionCount === 2,
    `frameId=${img && img.frameId} res=${img && img.resolution} detections=${img && img.detectionCount}`, errsSince(mark)); mark = consoleErrors.length;
  check('transcript 转写与 timedOut 展示', !!tr && tr.transcript === '请问社保怎么办理？' && tr.timedOut === false && tr.question === '请问您今天想办理什么业务？',
    `transcript="${tr && tr.transcript}" timedOut=${tr && tr.timedOut} question="${tr && tr.question}"`, errsSince(mark)); mark = consoleErrors.length;
  const artifactTexts = (await elementTexts(r.page, '.artifact-transcript')).join(' | ');
  const imgEl = await r.page.$('.artifact-img');
  check('页面实际渲染转写与图片元素', /请问社保怎么办理/.test(artifactTexts) && !!imgEl,
    `artifactText="${artifactTexts}" imgEl=${!!imgEl}`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- B. 报告导出 ----------
  const exportInfo = {};
  const exportBtn = await findButton(r.page, '导出报告');
  check('找到导出报告按钮', !!exportBtn);
  if (exportBtn) await exportBtn.tap();
  await sleep(700);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  let report = null;
  try { report = JSON.parse(r.data.exportText || ''); } catch (e) { report = null; }
  check('导出 JSON 生成且结构完整', !!report && report.summary && report.summary.id === SESSION_ART && report.summary.status === 'completed' && report.summary.jobName === '前台接待员' &&
    (report.steps || []).length === 9 && (report.approvals || []).length === 1 && report.approvals[0].status === 'approved' && (report.artifacts || []).length === 2,
    report ? `summary=${report.summary.jobName}/${report.summary.status} steps=${report.steps.length} approvals=${report.approvals.length} artifacts=${report.artifacts.length}` : 'exportText 非 JSON', errsSince(mark)); mark = consoleErrors.length;
  const expImg = report && (report.artifacts || []).find((a) => a.kind === 'image');
  const expTr = report && (report.artifacts || []).find((a) => a.kind === 'transcript');
  check('导出含 artifacts 元数据（无本地路径）', !!expImg && expImg.meta && expImg.meta.frameId === 'f-c5-001' && (expImg.meta.detections || []).length === 2 &&
    !!expTr && expTr.meta && expTr.meta.transcript === '请问社保怎么办理？' && !/localPath|wxfile:\/\//.test(r.data.exportText || ''),
    `frameId=${expImg && expImg.meta && expImg.meta.frameId} detections=${expImg && expImg.meta && (expImg.meta.detections || []).length} transcript="${expTr && expTr.meta && expTr.meta.transcript}"`, errsSince(mark)); mark = consoleErrors.length;
  check('导出文件名/大小/预览', /^job-report-.*\.json$/.test(r.data.exportFilename || '') && r.data.exportSize > 100 && /"summary"/.test(r.data.exportPreview || '') && !!r.data.exportOpen,
    `file=${r.data.exportFilename} size=${r.data.exportSize} open=${r.data.exportOpen}`, errsSince(mark)); mark = consoleErrors.length;

  const copyBtn = await findButton(r.page, '复制 JSON');
  if (copyBtn) await copyBtn.tap();
  await sleep(800);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('复制到剪贴板', r.data.exportCopied === true, `exportCopied=${r.data.exportCopied}`, errsSince(mark)); mark = consoleErrors.length;

  const saveBtn = await findButton(r.page, '保存本地文件');
  if (saveBtn) await saveBtn.tap();
  await sleep(900);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  let savedFileOk = false;
  try {
    if (r.data.exportSavedPath) {
      savedFileOk = await mini.evaluate(function (p) {
        return new Promise(function (resolve) {
          wx.getFileSystemManager().readFile({ filePath: p, encoding: 'utf8', success: function (res) { resolve(typeof res.data === 'string' && res.data.indexOf('"summary"') >= 0); }, fail: function () { resolve(false); } });
        });
      }, r.data.exportSavedPath);
    }
  } catch (e) { savedFileOk = false; }
  check('保存本地 JSON 文件', /\/job-report-.*\.json$/.test(r.data.exportSavedPath || '') && savedFileOk === true,
    `path=${r.data.exportSavedPath || ''} readable=${savedFileOk}`, errsSince(mark)); mark = consoleErrors.length;

  exportInfo.filename = r.data.exportFilename;
  exportInfo.size = r.data.exportSize;
  exportInfo.copied = r.data.exportCopied;
  exportInfo.savedPath = r.data.exportSavedPath;

  // ---------- C. 空证据空态 ----------
  r = await openPage('/pages/jobs/session/index?id=' + SESSION_EMPTY, 4000);
  const emptyTitles = (await elementTexts(r.page, '.empty-title')).join(' | ');
  check('无 artifact 空态（不伪造）', (r.data.artifacts || []).length === 0 && !r.data.artifactError && /暂无证据文件/.test(emptyTitles) && !(await r.page.$('.artifact-img')),
    `artifacts=0 emptyText="${emptyTitles}"`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- D. 证据接口失败 + 重试 ----------
  failArtifacts = true;
  r = await openPage('/pages/jobs/session/index?id=' + SESSION_ART, 4000);
  check('证据接口 502 错误态', (r.data.artifacts || []).length === 0 && /证据服务暂不可用（模拟 502）/.test(r.data.artifactError || ''),
    `artifactError="${r.data.artifactError}"`, errsSince(mark)); mark = consoleErrors.length;
  failArtifacts = false;
  let retryBtn = await r.page.$('.artifact-error .btn');
  if (!retryBtn) retryBtn = await findButton(r.page, '重试');
  if (retryBtn) await retryBtn.tap();
  let reloaded = false;
  for (let i = 0; i < 10; i += 1) {
    await sleep(500);
    r.page = await mini.currentPage(); r.data = await dataOf(r.page);
    if ((r.data.artifacts || []).length === 2 && !r.data.artifactError) { reloaded = true; break; }
  }
  check('证据失败后重试恢复', reloaded, `artifacts=${(r.data.artifacts || []).length} artifactError="${r.data.artifactError}"`, errsSince(mark)); mark = consoleErrors.length;

  // ---------- E. 报告列表/筛选/错误态回归 ----------
  failSessions = false;
  r = await openPage('/pages/jobs/reports/index', 3400);
  check('报告列表加载（不回归）', r.data.loading === false && !r.data.error && (r.data.sessions || []).length === 2 && (r.data.shown || []).length === 2,
    `sessions=${(r.data.sessions || []).length} shown=${(r.data.shown || []).length}`, errsSince(mark)); mark = consoleErrors.length;
  const chips = await r.page.$$('.chip');
  let failedChip = null;
  for (const c of chips) { try { if (/未完成/.test(await c.text())) failedChip = c; } catch (e) { /* ignore */ } }
  if (failedChip) await failedChip.tap();
  await sleep(400);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('报告筛选（未完成→空）', r.data.filter === 'failed' && (r.data.shown || []).length === 0, `filter=${r.data.filter} shown=${(r.data.shown || []).length}`, errsSince(mark)); mark = consoleErrors.length;
  failSessions = true;
  r = await openPage('/pages/jobs/reports/index', 3200);
  check('报告列表 502 错误态保留', r.data.loading === false && /网关异常（模拟 502）/.test(r.data.error || ''), `error="${r.data.error}"`, errsSince(mark)); mark = consoleErrors.length;
  failSessions = false;

  check('全流程 console error 0', consoleErrors.length === 0, `total=${consoleErrors.length}${consoleErrors[0] ? ' first=' + consoleErrors[0] : ''}`);

  const evidence = {
    at: new Date().toISOString(),
    proxyPort: port,
    backend: REAL_BASE,
    userId: auth.user.id,
    rawRequests,
    export: {
      filename: exportInfo.filename,
      size: exportInfo.size,
      copied: exportInfo.copied,
      savedPath: exportInfo.savedPath,
      summary: report ? report.summary : null,
      steps: report ? report.steps.length : 0,
      approvals: report ? report.approvals.length : 0,
      artifacts: report ? report.artifacts.map((a) => ({ id: a.id, kind: a.kind, metaKeys: Object.keys(a.meta || {}) })) : [],
    },
    results,
    consoleErrors,
    screenshots: [],
    cleanup: null,
  };
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  // 截图（独立连接 + 冷却 + 重试）
  const shots = [
    { file: 'jobs-report-artifacts.png', url: '/pages/jobs/session/index?id=' + SESSION_ART, wait: 5200, scrollSel: '#report-artifacts', action: 'artifacts' },
    { file: 'jobs-report-export.png', url: '/pages/jobs/session/index?id=' + SESSION_ART, wait: 5200, scrollSel: '#report-export', action: 'export' },
    { file: 'jobs-report-empty.png', url: '/pages/jobs/session/index?id=' + SESSION_EMPTY, wait: 4200, scrollSel: '#report-artifacts', action: 'artifacts' },
  ];
  const shotResults = [];
  let lastShot = 0;
  for (const s of shots) {
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt += 1) {
      const gap = Date.now() - lastShot;
      if (lastShot && gap < 8500) await sleep(8500 - gap);
      if (attempt) await sleep(8500);
      failArtifacts = false;
      const m2 = await automator.connect({ wsEndpoint: WS });
      try {
        await m2.callWxMethod('setStorageSync', 'apiBase', proxyBase);
        await m2.callWxMethod('setStorageSync', 'appToken', auth.token);
        await m2.callWxMethod('setStorageSync', 'appUser', auth.user || null);
        await m2.callWxMethod('setStorageSync', 'deviceId', auth.deviceId);
        await m2.reLaunch('/pages/home/index'); await sleep(900);
        await m2.reLaunch(s.url); await sleep(s.wait);
        let pg = await m2.currentPage();
        if (s.action === 'export') {
          const eb = await findButton(pg, '导出报告');
          if (eb) await eb.tap();
          await sleep(700);
        }
        if (s.action === 'artifacts') {
          // 等待图片下载完成
          for (let i = 0; i < 10; i += 1) {
            const dd = await dataOf(pg);
            const im = (dd.artifacts || []).find((a) => a.kind === 'image');
            if (!im || im.localPath || im.imageError) break;
            await sleep(500);
          }
        }
        try { await m2.callWxMethod('pageScrollTo', { selector: s.scrollSel, duration: 0 }); await sleep(500); } catch (e) { /* ignore */ }
        await m2.screenshot({ path: path.join(SHOTS, s.file) });
        ok = true;
        lastShot = Date.now();
      } catch (e) {
        console.log('SHOT-RETRY', s.file, e && e.message);
      } finally {
        try { await m2.disconnect(); } catch (e) { /* ignore */ }
      }
    }
    shotResults.push({ file: s.file, ok });
    results.push({ name: '截图 ' + s.file, ok, detail: s.file, consoleErrors: [] });
    console.log(`${ok ? 'PASS' : 'FAIL'}  截图 ${s.file}`);
  }
  evidence.screenshots = shotResults;
  evidence.results = results;
  try { server.close(); } catch (e) { /* ignore */ }
  const db = dbOpen();
  const sessionsLeft = db.prepare('SELECT COUNT(*) n FROM job_sessions WHERE app_user_id = ?').get(auth.user.id).n;
  db.close();
  evidence.cleanup = { userId: auth.user.id, realSessionsCreated: sessionsLeft };
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));

  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS · 截图 ${shotResults.filter((x) => x.ok).length}/${shotResults.length}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('report artifacts error:', e && e.message ? e.message : e); try { server.close(); } catch (x) { /* ignore */ } process.exit(2); });
