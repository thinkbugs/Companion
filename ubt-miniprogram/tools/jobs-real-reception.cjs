#!/usr/bin/env node
// 真实前台接待 via 小程序（develop + 本地 8801 + 真机在线，params {area:'大厅'}，不带 mock）。
// 流程：详情页输入区域并启动 → 工作台轮询 → step4 ask 提问播报结束后手机播放访客回答 wav
//      → seq6 在小程序工作台内点“同意” → 等待 completed → 截图。
// 不打印 token；测试会话/账号由 tools/jobs-cleanup.cjs 精确清理。
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');
const hubClient = require(path.join(__dirname, '..', '..', 'wukong-console', 'server', 'hub-client'));

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const ADB = process.env.ADB || 'D:/AndroidSdk/platform-tools/adb.exe';
const PHONE = process.env.PHONE || '2c0813eb';
const WAV = process.env.WAV || 'tts_hello.wav';
const PLAY_MODE = process.env.PLAY_MODE || 'speaking-fall';
const FALL_DELAY = Number(process.env.FALL_DELAY_MS || 250);
const AREA = process.env.AREA || '大厅';
const OUT = process.env.OUT || path.join(SHOTS, 'jobs-real-reception-evidence.json');
const SHOT = process.env.SHOT || path.join(SHOTS, 'jobs-real-reception-completed.png');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

function check(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
function api(token, method, p, data) {
  return fetch(BASE + p, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  }).then(async (r) => {
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(body.error || ('HTTP ' + r.status)), { status: r.status, body });
    return body;
  });
}
async function dataOf(page) {
  if (!page) return {};
  return (typeof page.data === 'function' ? await page.data() : page.data) || {};
}

function companionCtx() {
  const db = new DatabaseSync(path.join(ROOT, '..', 'wukong-console', 'data', 'console.db'));
  const d = db.prepare('SELECT id, sn, ip, remote_token, remote_token_at FROM devices WHERE id = 1').get();
  db.close();
  const valid = d && d.remote_token && Date.now() - (Number(d.remote_token_at) || 0) < 24 * 3600 * 1000;
  return valid ? { sn: d.sn, ip: d.ip, rt: d.remote_token } : null;
}
async function companionHealth(ctx) {
  if (!ctx) return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    const r = await fetch(`http://${ctx.ip}:8081/api/health?rt=${encodeURIComponent(ctx.rt)}`, { signal: ctrl.signal });
    clearTimeout(timer);
    return await r.json();
  } catch (e) { return null; }
}
async function hubHealth(ctx) {
  if (!ctx || !ctx.sn) return null;
  try {
    const r = await hubClient.command(ctx.sn, 'health', {}, 3000);
    return r && r.ok ? (r.data || null) : null;
  } catch (e) { return null; }
}
function playPhone() {
  execFileSync(ADB, ['-s', PHONE, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW',
    '-d', 'file:///sdcard/Download/' + WAV, '-t', 'audio/wav'], { timeout: 8000, stdio: 'ignore' });
}

async function ensureDevice(userId) {
  let devices = (await fetch(BASE + '/api/app/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid: 'miniapp_jobs_owner', nickname: '岗位联调', consent: true }),
  }).then((r) => r.json()));
  const token = devices.token;
  let list = (await api(token, 'GET', '/api/app/v1/devices')).devices || [];
  if (!list.length) {
    const db = new DatabaseSync(path.join(ROOT, '..', 'wukong-console', 'data', 'console.db'));
    const dev = db.prepare('SELECT id FROM devices WHERE deleted = 0 ORDER BY id LIMIT 1').get();
    const ex = db.prepare('SELECT id FROM app_device_members WHERE user_id = ? AND device_id = ?').get(userId, dev.id);
    if (!ex) db.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(userId, dev.id, 'owner', null, Date.now());
    db.close();
    list = (await api(token, 'GET', '/api/app/v1/devices')).devices || [];
  }
  if (!list.length) throw new Error('测试账号无设备');
  return { token, user: devices.user, device: list[0] };
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  const login = await fetch(BASE + '/api/app/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid: 'miniapp_jobs_owner', nickname: '岗位联调', consent: true }),
  }).then((r) => r.json());
  const auth = await ensureDevice(login.user.id);
  const token = auth.token;
  check('测试账号与设备', true, 'device=' + auth.device.id + ' user=' + auth.user.id);

  const ctx = companionCtx();
  const h0 = await companionHealth(ctx);
  check('Companion 在线且可收音', !!(h0 && h0.ok && !h0.privacy && !h0.voicePaused && !h0.muted),
    h0 ? `speaking=${!!h0.speaking} charging=${!!h0.charging} battery=${h0.battery} privacy=${!!h0.privacy} voicePaused=${!!h0.voicePaused} muted=${!!h0.muted}` : 'health unavailable');

  const active = (await api(token, 'GET', '/api/app/v1/job-sessions')).sessions || [];
  const running = active.filter((s) => ['created', 'planning', 'running', 'waiting_approval'].includes(s.status));
  check('无其他进行中机器人任务', running.length === 0, `${running.length} 个`);

  const mini = await automator.connect({ wsEndpoint: WS });
  const consoleErrors = [];
  mini.on('console', (m) => { if (m && m.type === 'error') consoleErrors.push(String((m.args || []).join(' ')).slice(0, 200)); });
  await mini.callWxMethod('setStorageSync', 'apiBase', BASE);
  await mini.callWxMethod('setStorageSync', 'appToken', token);
  await mini.callWxMethod('setStorageSync', 'appUser', auth.user || null);
  await mini.callWxMethod('setStorageSync', 'deviceId', auth.device.id);

  await mini.reLaunch('/pages/home/index');
  await sleep(900);
  await mini.reLaunch('/pages/jobs/detail/index?code=receptionist');
  await sleep(4200);
  let page = await mini.currentPage();
  let data = await dataOf(page);
  check('详情页加载（develop）', !!data.job, `fields=${(data.fields || []).map((f) => f.name).join(',')}`);

  // 输入区域，确认 mock 默认关闭
  let inp = await page.$('input');
  if (inp) {
    try { if (typeof inp.input === 'function') await inp.input(AREA); else await inp.trigger('input', { detail: { value: AREA } }); } catch (e) { /* 稍后校验 */ }
  }
  await sleep(400);
  page = await mini.currentPage();
  data = await dataOf(page);
  if (data.values && data.values.area !== AREA) {
    try { inp = await page.$('input'); if (inp) await inp.trigger('input', { detail: { value: AREA } }); } catch (e) { /* ignore */ }
    await sleep(300);
    page = await mini.currentPage();
    data = await dataOf(page);
  }
  if (data.values && data.values.area !== AREA) {
    await page.setData({ values: Object.assign({}, data.values, { area: AREA }) });
    await sleep(200);
    page = await mini.currentPage();
    data = await dataOf(page);
  }
  check('参数：area=' + AREA + '，mock 关闭', data.values && data.values.area === AREA && data.values.mock === false,
    JSON.stringify(data.values));

  // 点击“启动岗位”
  const startAt = Date.now();
  const startBtn = (await page.$('.confirm-card .btn-primary')) || (await page.$('.confirm-card button'));
  let sessionId = null;
  if (startBtn) {
    await startBtn.tap();
    for (let i = 0; i < 30; i += 1) {
      await sleep(250);
      page = await mini.currentPage();
      data = await dataOf(page);
      if (page.path === 'pages/jobs/session/index' && data.id) { sessionId = data.id; break; }
    }
  }
  check('小程序详情页启动并进入工作台', !!sessionId, sessionId ? `id=${sessionId} · ${Date.now() - startAt}ms` : '未跳转到工作台');

  if (!sessionId) {
    // 回退：同账号 API 启动后打开工作台
    const started = await api(token, 'POST', '/api/app/v1/jobs/receptionist/start', { deviceId: auth.device.id, params: { area: AREA } });
    sessionId = started.session && started.session.id;
    await mini.reLaunch('/pages/home/index'); await sleep(900);
    await mini.reLaunch('/pages/jobs/session/index?id=' + encodeURIComponent(sessionId)); await sleep(3500);
    page = await mini.currentPage();
    check('回退 API 启动并打开工作台', !!sessionId, sessionId || '');
  }
  if (!sessionId) throw new Error('未能创建会话');

  let sess = (await api(token, 'GET', '/api/app/v1/job-sessions/' + sessionId)).session;
  check('真实参数不带 mock', sess.params && sess.params.area === AREA && sess.params.mock === undefined,
    JSON.stringify(sess.params));

  // 监控事件 / 播报 / 审批
  let since = 0;
  let status = sess.status;
  const eventsLog = [];
  const stepTimes = {};
  const speakingLog = [];
  const samplingLog = [];
  let askAt = null;
  let playedAt = null;
  let speakingWatcherStarted = false;
  let approvalId = null;
  let approvalAt = null;
  let approvalTappedAt = null;
  let approvalHandled = false;
  let playedCount = 0;
  let phoneOutput = '';
  let phoneCheck = null;
  let phoneShotTemp = '';
  let micLog = [];
  const deadline = Date.now() + 150000;

  const doPlay = () => {
    if (playedAt) return;
    playedAt = Date.now();
    playedCount += 1;
    try {
      playPhone();
      phoneOutput = 'am start issued';
      console.log(`  [${playedAt - startAt}ms] 手机播放 ${WAV}（${PLAY_MODE}）`);
      (async () => {
        const p0 = Date.now();
        while (Date.now() - p0 < 4800) {
          const h = await hubHealth(ctx);
          if (h && h.ok !== false) {
            micLog.push({ ms: Date.now() - p0, micRms: h.micRms === undefined ? null : Math.round(Number(h.micRms) * 10) / 10, speaking: !!h.speaking, sampling: !!h.sampling });
          }
          await sleep(160);
        }
      })();
      setTimeout(() => {
        try {
          const ms = execFileSync(ADB, ['-s', PHONE, 'shell', 'dumpsys', 'media_session'], { timeout: 4000, maxBuffer: 2 * 1024 * 1024 }).toString();
          const states = (ms.match(/state=[^,\n]+/g) || []).slice(0, 6);
          const pkgs = (ms.match(/package=[^\s,]+/g) || []).slice(0, 4);
          const buf = execFileSync(ADB, ['-s', PHONE, 'exec-out', 'screencap', '-p'], { timeout: 6000, maxBuffer: 8 * 1024 * 1024 });
          const shot = path.join(os.tmpdir(), 'jobs-ask-phone-play.png');
          fs.writeFileSync(shot, buf);
          phoneShotTemp = shot;
          phoneCheck = { atMs: Date.now() - startAt, states, packages: pkgs, screenshot: 'screenshots/jobs-ask-phone-play.png' };
        } catch (e) {
          phoneCheck = { atMs: Date.now() - startAt, error: e.message };
        }
      }, 1300);
    } catch (e) {
      phoneOutput = 'adb error: ' + e.message;
      console.log('  phone playback error', e.message);
    }
  };

  const watchSpeaking = async () => {
    if (PLAY_MODE === 'step4-delay') {
      await sleep(Number(process.env.PLAY_DELAY_MS || 1200));
      doPlay();
      return;
    }
    const t0 = Date.now();
    let lastSp = null;
    let lastSamp = null;
    let sawSp = false;
    let speechEndedAt = 0;
    const healthLog = [];
    while (Date.now() - t0 < 18000 && !playedAt) {
      if (PLAY_MODE === 'step4-now') { doPlay(); return; }
      const ht0 = Date.now();
      const h = await hubHealth(ctx);
      const ok = !!(h && h.ok !== false);
      if (healthLog.length < 20) healthLog.push({ relMs: Date.now() - startAt, tookMs: Date.now() - ht0, ok, speaking: h ? !!h.speaking : null, sampling: h ? !!h.sampling : null });
      if (ok) {
        const sp = !!h.speaking;
        const samp = !!h.sampling;
        if (sp !== lastSp) {
          speakingLog.push({ relMs: Date.now() - startAt, speaking: sp });
          console.log(`  [${Date.now() - startAt}ms] speaking ${sp}`);
          lastSp = sp;
        }
        if (samp !== lastSamp) {
          samplingLog.push({ relMs: Date.now() - startAt, sampling: samp });
          console.log(`  [${Date.now() - startAt}ms] sampling ${samp}`);
          lastSamp = samp;
        }
        if (sp) sawSp = true;
        if (sawSp && !sp && !speechEndedAt) speechEndedAt = Date.now();
        if (PLAY_MODE === 'speaking-fall') {
          if (!sawSp && Date.now() - t0 > 8000) { doPlay(); return; }
          if (speechEndedAt && !sp && samp) { await sleep(FALL_DELAY); doPlay(); return; }
          if (speechEndedAt && Date.now() - speechEndedAt > 4500) { doPlay(); return; }
        }
      }
      await sleep(100);
    }
    if (!playedAt) doPlay();
    if (healthLog.length) console.log('  health log:', JSON.stringify(healthLog.slice(0, 6)));
    if (samplingLog.length) console.log('  sampling log:', JSON.stringify(samplingLog));
  };

  while (Date.now() < deadline && !['completed', 'failed', 'aborted'].includes(status)) {
    let events = [];
    try {
      events = (await api(token, 'GET', `/api/app/v1/job-sessions/${sessionId}/events?since=${since}`)).events || [];
    } catch (e) { await sleep(300); continue; }
    for (const e of events) {
      if (e.seq > since) since = e.seq;
      const p = e.payload || {};
      const rel = Date.now() - startAt;
      if (e.type === 'status' && p.status && p.status !== status) {
        status = p.status;
        eventsLog.push({ relMs: rel, type: 'status', value: status });
        console.log(`  [${rel}ms] status → ${status}`);
      } else if (e.type === 'step') {
        const key = `${p.seq}:${p.status || ''}`;
        if (!stepTimes[key]) {
          stepTimes[key] = rel;
          eventsLog.push({ relMs: rel, type: 'step', seq: p.seq, status: p.status, title: p.title || '' });
          console.log(`  [${rel}ms] step ${p.seq} ${p.title || ''} → ${p.status || ''}`);
        }
        if (Number(p.seq) === 4 && p.status === 'running' && !askAt) {
          askAt = Date.now() - startAt;
          if (!speakingWatcherStarted) { speakingWatcherStarted = true; watchSpeaking(); }
        }
      } else if (e.type === 'approval' && p.status === 'pending') {
        approvalId = p.approvalId || p.id || approvalId;
        if (!approvalAt) {
          approvalAt = rel;
          eventsLog.push({ relMs: rel, type: 'approval', value: 'pending', id: approvalId });
          console.log(`  [${rel}ms] approval pending ${approvalId}`);
        }
      } else if (e.type === 'approval' && p.status !== 'pending') {
        eventsLog.push({ relMs: rel, type: 'approval', value: p.status, id: p.approvalId || p.id });
        console.log(`  [${rel}ms] approval ${p.status}`);
      } else if (e.type === 'error') {
        eventsLog.push({ relMs: rel, type: 'error', value: p.error || p.message || '' });
        console.log(`  [${rel}ms] error ${p.error || p.message || ''}`);
      }
    }

    // 小程序工作台内同意
    if (approvalId && !approvalHandled) {
      page = await mini.currentPage();
      data = await dataOf(page);
      if (page.path === 'pages/jobs/session/index' && data.pendingApproval) {
        const btn = await page.$('.approval-card .btn-primary');
        if (btn) {
          await btn.tap();
          approvalHandled = true;
          approvalTappedAt = Date.now() - startAt;
          console.log(`  [${approvalTappedAt}ms] 小程序工作台点击“同意”`);
          eventsLog.push({ relMs: approvalTappedAt, type: 'ui', value: 'approval-approve-tap' });
        }
      }
    }
    await sleep(250);
  }

  const finalAt = Date.now() - startAt;
  if (!playedAt) check('手机访客回答已播放', false, '未能触发播放');
  else check('手机访客回答已播放', playedCount > 0, `${playedAt}ms · ${phoneOutput}`);

  sess = (await api(token, 'GET', '/api/app/v1/job-sessions/' + sessionId)).session;
  const doneSteps = (sess.steps || []).filter((s) => s.status === 'done').length;
  check('会话 completed', sess.status === 'completed', `${sess.status}${sess.error ? ' · ' + sess.error : ''} · ${doneSteps}/${(sess.steps || []).length} 步`);
  check('小程序内完成审批', approvalHandled, approvalHandled ? `点击于 ${approvalTappedAt}ms` : '未点击');

  const calls = (sess.toolCalls || []).slice().sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
  let askResult = null;
  let approvalsList = [];
  try { approvalsList = (await api(token, 'GET', '/api/app/v1/job-approvals?status=approved')).approvals || []; } catch (e) { approvalsList = []; }
  const approvalRow = approvalsList.find((a) => a.session_id === sessionId) || null;
  const askCall = calls.find((c) => c.tool === 'ask') || null;
  if (askCall) {
    let res = null;
    try { res = JSON.parse(askCall.result_json || '{}'); } catch (e) { res = null; }
    const d = (res && res.data) || {};
    askResult = {
      status: askCall.status,
      ok: res ? res.ok : null,
      transcript: d.transcript || '',
      timedOut: d.timedOut === undefined ? null : d.timedOut,
      confidence: d.confidence === undefined ? null : d.confidence,
      latencyMs: askCall.latency_ms,
      error: res ? res.error : null,
    };
  }
  check('ask 获得访客回答', !!(askResult && askResult.transcript && askResult.timedOut === false),
    askResult ? `transcript="${askResult.transcript}" timedOut=${askResult.timedOut} latency=${askResult.latencyMs}ms` : '无 ask 调用');
  check('审批记录为小程序账号批准', !!(approvalRow && String(approvalRow.decided_by || '').startsWith('app:') && approvalRow.status === 'approved'),
    approvalRow ? `status=${approvalRow.status} decidedBy=${approvalRow.decided_by}` : '未找到审批记录');

  // 工作台页面完成态 + 截图
  for (let i = 0; i < 12; i += 1) {
    page = await mini.currentPage();
    data = await dataOf(page);
    if (data.status === 'completed') break;
    await sleep(500);
  }
  check('工作台轮询到 completed', data.status === 'completed', `status=${data.status} done=${data.doneCount}/${(data.steps || []).length}`);
  check('页面无 console error', consoleErrors.length === 0, consoleErrors[0] || '0 条');
  try { await mini.pageScrollTo(0); } catch (e) { /* ignore */ }
  await sleep(300);
  try { await mini.screenshot({ path: SHOT }); } catch (e) { console.log('  screenshot warning:', e && e.message); }
  await sleep(400);

  if (phoneShotTemp && fs.existsSync(phoneShotTemp)) {
    try { fs.copyFileSync(phoneShotTemp, path.join(SHOTS, 'jobs-ask-phone-play.png')); } catch (e) { /* ignore */ }
  }
  const evidence = {
    at: new Date().toISOString(),
    playMode: PLAY_MODE,
    playDelayMs: PLAY_MODE === 'step4-delay' ? Number(process.env.PLAY_DELAY_MS || 1200) : null,
    area: AREA,
    sessionId,
    deviceId: auth.device.id,
    userId: auth.user.id,
    status: sess.status,
    error: sess.error || '',
    doneSteps,
    totalSteps: (sess.steps || []).length,
    totalMs: finalAt,
    stepTimes,
    approval: {
      id: approvalId,
      pendingAtMs: approvalAt,
      tappedAtMs: approvalTappedAt,
      row: approvalRow ? { status: approvalRow.status, decided_by: approvalRow.decided_by, decided_at: approvalRow.decided_at, note: approvalRow.decision_note } : null,
    },
    ask: askResult,
    timing: { askDetectedAtMs: askAt, phonePlayedAtMs: playedAt ? playedAt - startAt : null, speakingLog, samplingLog },
    phoneCheck,
    micSummary: (() => { const v = micLog.map((x) => x.micRms).filter((x) => typeof x === 'number'); return v.length ? { max: Math.max(...v), avg: Math.round(v.reduce((a, b) => a + b, 0) / v.length * 10) / 10, samples: micLog.length } : null; })(),
    micLog: micLog.slice(0, 24),
    tools: calls.map((c) => ({ tool: c.tool, status: c.status, latencyMs: c.latency_ms, error: c.error || '' })),
    events: eventsLog,
    steps: (sess.steps || []).map((s) => ({ seq: s.seq, title: s.title, status: s.status, error: s.error || '' })),
    consoleErrors,
    screenshot: SHOT,
    results: results.map((r) => ({ name: r.name, ok: r.ok, detail: r.detail })),
  };
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('real reception error:', e && e.message ? e.message : e); process.exit(2); });
