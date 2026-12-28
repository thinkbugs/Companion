#!/usr/bin/env node
// 公网岗位 E2E：岗位列表→启动 Mock→事件轮询→审批→完成。
// 配置只从环境变量读取，不落盘、不打印：
//   JOBS_E2E_BASE      公网地址，如 https://yunbanzhang.tingxin.love
//   JOBS_E2E_TOKEN     app token（仅环境变量；不接受命令行参数，避免泄露到历史/进程列表）
// 可选：
//   JOBS_E2E_DEVICE_ID 指定设备；缺省取账号可见的第一台
//   JOBS_E2E_JOB       岗位 code，缺省 receptionist
//   JOBS_E2E_MOCK      1（默认）传 params.mock=true 走后台 Mock 适配器；0 走真实机器人
//   JOBS_E2E_TIMEOUT_S 总超时秒数，缺省 120
//   JOBS_E2E_OUT       证据 JSON 输出路径（不含 token），缺省 screenshots/jobs-public-e2e-result.json
// 退出码：0 PASS；1 FAIL；3 NOT-RUN（缺少 base/token 配置）。
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
if (args.indexOf('--help') >= 0 || args.indexOf('-h') >= 0) {
  console.log('用法：JOBS_E2E_BASE=https://<host> JOBS_E2E_TOKEN=<app token> node tools/jobs-public-e2e.cjs [--base https://<host>]');
  console.log('token 只支持环境变量 JOBS_E2E_TOKEN；可选 JOBS_E2E_DEVICE_ID / JOBS_E2E_JOB / JOBS_E2E_MOCK / JOBS_E2E_TIMEOUT_S / JOBS_E2E_OUT');
  process.exit(0);
}
if (args.some((a) => a === '--token' || a.indexOf('--token=') === 0)) {
  console.error('拒绝：token 只能通过环境变量 JOBS_E2E_TOKEN 提供，不要放在命令行。');
  process.exit(2);
}
let base = process.env.JOBS_E2E_BASE || '';
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--base' && args[i + 1]) { base = args[i + 1]; i += 1; }
  else if (args[i].indexOf('--base=') === 0) base = args[i].slice(7);
}
base = String(base || '').replace(/\/+$/, '');
const token = String(process.env.JOBS_E2E_TOKEN || '').trim();
const jobCode = process.env.JOBS_E2E_JOB || 'receptionist';
const wantMock = process.env.JOBS_E2E_MOCK !== '0';
const timeoutS = Math.max(10, Number(process.env.JOBS_E2E_TIMEOUT_S) || 120);
const outFile = process.env.JOBS_E2E_OUT || path.join(__dirname, '..', 'screenshots', 'jobs-public-e2e-result.json');

if (!base || !token) {
  console.log('NOT-RUN  公网岗位 E2E：未提供 JOBS_E2E_BASE / JOBS_E2E_TOKEN（脚本就绪，待授权后运行）');
  console.log('用法：JOBS_E2E_BASE=https://<host> JOBS_E2E_TOKEN=<app token> node tools/jobs-public-e2e.cjs');
  process.exit(3);
}
if (!/^https?:\/\//i.test(base)) {
  console.error('FAIL  JOBS_E2E_BASE 必须是 http(s) URL');
  process.exit(1);
}

// 仅内存 storage（不写磁盘）；envVersion 固定 release，模拟生产小程序。
const storage = { apiBase: base, appToken: token };
const appState = {
  globalData: { deviceId: 0, devices: [], user: null },
  setUser(u) { this.globalData.user = u; },
  setDevices(d) { this.globalData.devices = d; },
  setDevice(id) { this.globalData.deviceId = id; },
};
global.wx = {
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release' } }),
  getStorageSync: (k) => storage[k],
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: (k) => { delete storage[k]; },
  request({ url, method = 'GET', data, header = {}, success, fail, timeout }) {
    const controller = new AbortController();
    const timer = timeout ? setTimeout(() => controller.abort(), timeout) : null;
    fetch(url, { method, headers: header, body: data === undefined ? undefined : JSON.stringify(data), signal: controller.signal })
      .then(async (res) => {
        const text = await res.text();
        let body = {};
        try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
        success({ statusCode: res.status, data: body, header: res.headers });
      })
      .catch((e) => fail({ errMsg: e.message }))
      .finally(() => { if (timer) clearTimeout(timer); });
  },
  showToast() {},
  reLaunch() {},
};
global.getApp = () => appState;
global.getCurrentPages = () => [{ route: 'pages/home/index' }];

const api = require(path.join(__dirname, '..', 'utils', 'api'));
const jutil = require(path.join(__dirname, '..', 'utils', 'jobs-util'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
function safeError(e) {
  return (e && (e.message || e.error || e.errMsg)) || 'request failed';
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log(`BASE ${base} · job=${jobCode} · mock=${wantMock ? '1' : '0'} · token=已提供（不打印）`);
  const health = await fetch(base + '/api/health').then((r) => r.json()).catch(() => null);
  check('健康检查', !!(health && health.ok), health ? 'ok' : 'unreachable');
  if (!(health && health.ok)) return finish(null);

  let jobs;
  try {
    jobs = jutil.listOf(await api.jobs(), 'jobs').map(jutil.normalizeJob).filter(Boolean);
  } catch (e) {
    check('读取岗位列表', false, `${e.status || ''} ${safeError(e)}`.trim());
    return finish(null);
  }
  const job = jobs.find((j) => j.code === jobCode);
  check('读取岗位列表', jobs.length > 0, `${jobs.length} 个岗位`);
  check(`岗位 ${jobCode} 存在`, !!job, job ? `v${job.version} · 参数 ${(job.paramSchema || []).map((f) => f.name).join(',') || '无'}` : '');

  let devices = [];
  try {
    devices = (await api.devices()).devices || [];
  } catch (e) {
    check('读取设备列表', false, `${e.status || ''} ${safeError(e)}`.trim());
    return finish(null);
  }
  const wantDevice = Number(process.env.JOBS_E2E_DEVICE_ID) || 0;
  const device = wantDevice ? devices.find((d) => Number(d.id) === wantDevice) : devices[0];
  check('账号可见设备', !!device, device ? `device=${device.id}` : `共 ${devices.length} 台`);
  if (!device || !job) return finish(null);

  const params = {};
  if (wantMock) params.mock = true;
  const started = await api.startJob(jobCode, device.id, params).catch((e) => e);
  const sessionId = started && started.session && started.session.id;
  check('启动岗位创建会话', !!sessionId, sessionId ? 'id=' + sessionId : safeError(started));
  if (!sessionId) return finish(null);

  let since = 0;
  let status = 'created';
  let errorText = '';
  let steps = 0;
  let tools = 0;
  let approvals = 0;
  let pendingId = null;
  const deadline = Date.now() + timeoutS * 1000;
  const t0 = Date.now();
  while (Date.now() < deadline) {
    let events = [];
    try {
      events = jutil.listOf(await api.jobEvents(sessionId, since), 'events').map(jutil.normalizeEvent);
    } catch (e) {
      check('事件轮询', false, `${e.status || ''} ${safeError(e)}`.trim());
      break;
    }
    for (const ev of events) {
      if (ev.seq > since) since = ev.seq;
      const p = ev.payload || {};
      if (ev.type === 'status' && p.status && p.status !== status) {
        status = p.status;
        console.log(`  [${Math.round((Date.now() - t0) / 1000)}s] status → ${status}`);
      } else if (ev.type === 'step') {
        steps += 1;
      } else if (ev.type === 'tool') {
        tools += 1;
      } else if (ev.type === 'error') {
        errorText = p.error || p.message || '执行失败';
        status = 'failed';
        console.log(`  [${Math.round((Date.now() - t0) / 1000)}s] error → ${errorText}`);
      } else if (ev.type === 'approval') {
        if (p.status === 'pending') {
          approvals += 1;
          pendingId = p.approvalId || p.id || pendingId;
          status = 'waiting_approval';
          console.log(`  [${Math.round((Date.now() - t0) / 1000)}s] approval pending`);
        } else {
          if (p.approvalId === pendingId || p.id === pendingId) pendingId = null;
        }
      }
    }

    if (status === 'waiting_approval' && pendingId) {
      const pending = await api.jobApprovals('pending').then((r) => jutil.listOf(r, 'approvals')).catch(() => []);
      const ap = pending.find((a) => String(a.session_id || a.sessionId) === String(sessionId)) || pending.find((a) => a.id === pendingId);
      if (!ap) {
        const all = await api.jobApprovals('').then((r) => jutil.listOf(r, 'approvals')).catch(() => []);
        const mine = all.find((a) => String(a.session_id || a.sessionId) === String(sessionId));
        if (mine && mine.status === 'expired') { status = 'failed'; errorText = '审批超时'; break; }
      } else {
        const decision = await api.decideApproval(ap.id, 'approved', 'public-e2e 同意').catch((e) => e);
        if (decision && decision.ok === false) {
          check('审批同意', false, safeError(decision));
          status = 'failed';
          break;
        }
        check('审批同意高风险动作', true, 'approval=' + ap.id);
        pendingId = null;
        status = 'running';
      }
    }
    if (['completed', 'failed', 'aborted'].includes(status)) break;
    await sleep(1000);
  }

  if (!['completed', 'failed', 'aborted'].includes(status)) {
    errorText = `超时 ${timeoutS}s（最后状态 ${status}${pendingId ? '，审批未处理' : ''}）`;
    status = 'timeout';
    await api.jobSessionAction(sessionId, 'cancel').catch(() => null);
    console.log('  已尝试 cancel 清理超时会话');
  }

  const session = await api.jobSession(sessionId).then((r) => jutil.objOf(r, 'session')).catch(() => null);
  const finalStatus = session ? session.status : status;
  const stepsList = session && Array.isArray(session.steps) ? session.steps : [];
  const toolsList = session && Array.isArray(session.toolCalls) ? session.toolCalls : [];
  check('会话到达终态', finalStatus === 'completed', `${finalStatus}${errorText ? ' · ' + errorText : ''}`);
  check('步骤已持久化', stepsList.length > 0 || steps > 0, `steps=${Math.max(stepsList.length, steps)}`);
  check('工具调用已执行', toolsList.some((c) => c.status === 'done') || tools > 0, `tools=${toolsList.filter((c) => c.status === 'done').length || tools}`);
  check('审批链路已触发', approvals > 0, `approvals=${approvals}`);
  const artifacts = await api.jobArtifacts(sessionId).then((r) => jutil.listOf(r, 'artifacts')).catch(() => []);
  check('证据接口可读', Array.isArray(artifacts), `artifacts=${artifacts.length}`);

  return finish({
    sessionId,
    jobCode,
    deviceId: device.id,
    mock: wantMock,
    status: finalStatus,
    error: errorText || (session && session.error) || '',
    steps: Math.max(stepsList.length, steps),
    tools: toolsList.filter((c) => c.status === 'done').length || tools,
    approvals,
    artifactCount: artifacts.length,
  });
}

function finish(summary) {
  const failed = results.filter((r) => !r.ok);
  const passed = results.length - failed.length;
  console.log(`\n结果：${passed}/${results.length} PASS${failed.length ? ' · FAIL' : ''}`);
  try {
    const dir = path.dirname(outFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify({
      at: new Date().toISOString(),
      base,
      summary,
      results,
    }, null, 2));
    console.log('证据已写入 ' + outFile + '（不含 token）');
  } catch (e) { /* 写证据失败不影响退出码 */ }
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error('public e2e error:', safeError(e));
  process.exit(1);
});
