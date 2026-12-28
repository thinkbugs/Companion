#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const db = require(path.join(root, 'server/db.js'));
const { now, randomToken, sha256 } = require(path.join(root, 'server/util.js'));

function argValue(name, fallback = '') {
  const argv = process.argv.slice(2);
  const prefix = `--${name}=`;
  const eq = argv.find((a) => a.startsWith(prefix));
  if (eq !== undefined) return eq.slice(prefix.length);
  const idx = argv.indexOf(`--${name}`);
  return idx >= 0 && argv[idx + 1] !== undefined ? argv[idx + 1] : fallback;
}

const BASE = argValue('base', 'http://127.0.0.1:8801').replace(/\/+$/, '');
const DEVICE_ID = Number(argValue('device', '1')) || 1;
const OUT_FILE = argValue('out', '');
const TIMEOUT_MS = Number(argValue('timeout', '15000')) || 15000;
const POLL_MS = 100;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const parseJson = (text, fallback) => {
  try {
    const v = JSON.parse(text);
    return v === null ? fallback : v;
  } catch {
    return fallback;
  }
};

let adminHeaders = null;
let appHeaders = null;
async function api(method, urlPath, opt = {}) {
  const headers = opt.auth === 'admin' ? adminHeaders : opt.auth === 'app' ? appHeaders : { 'content-type': 'application/json' };
  const res = await fetch(BASE + urlPath, {
    method,
    headers,
    body: opt.body !== undefined ? JSON.stringify(opt.body) : undefined,
    signal: AbortSignal.timeout(Math.max(5000, TIMEOUT_MS)),
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json().catch(() => ({})) : await res.text();
  return { status: res.status, data };
}

function collectPlaceholders(value, at, out) {
  if (typeof value === 'string') {
    const re = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
    let m;
    while ((m = re.exec(value))) out.push({ key: m[1], at });
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => collectPlaceholders(v, `${at}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    for (const k of Object.keys(value)) collectPlaceholders(value[k], `${at}.${k}`, out);
  }
  return out;
}

function renderValue(value, params) {
  if (typeof value === 'string') {
    return value.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (m, key) => {
      const v = params[key];
      return v === undefined || v === null ? '' : String(v);
    });
  }
  if (Array.isArray(value)) return value.map((v) => renderValue(v, params));
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = renderValue(value[k], params);
    return out;
  }
  return value;
}

function findResidual(value, at, out) {
  if (typeof value === 'string') {
    if (value.includes('{{')) out.push({ at, value: value.slice(0, 120) });
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => findResidual(v, `${at}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    for (const k of Object.keys(value)) findResidual(value[k], `${at}.${k}`, out);
  }
  return out;
}

function cleanupSession(sessionId, fallbackApprovalIds, fallbackTickets) {
  const out = { sessionId, deleted: {}, handoffTickets: [], auditLogsDeleted: 0, remaining: {}, ok: false };
  if (!sessionId) {
    out.ok = true;
    return out;
  }
  const approvalIds = [...new Set(db.all('SELECT id FROM job_approvals WHERE session_id = ?', sessionId).map((r) => r.id).concat(fallbackApprovalIds || []))];
  const tickets = new Set(fallbackTickets || []);
  for (const row of db.all("SELECT result_json FROM job_tool_calls WHERE session_id = ? AND tool = 'notify'", sessionId)) {
    const r = parseJson(row.result_json, {});
    const ticket = r && r.data && r.data.messageId;
    if (ticket) tickets.add(ticket);
  }
  out.handoffTickets = [...tickets];
  for (const id of approvalIds) {
    out.auditLogsDeleted += db.run("DELETE FROM audit_logs WHERE target = ? AND action LIKE 'job.approval.%'", id).changes;
  }
  let handoffsDeleted = 0;
  for (const ticket of tickets) handoffsDeleted += db.run('DELETE FROM handoffs WHERE ticket = ?', ticket).changes;
  out.deleted.handoffs = handoffsDeleted;
  for (const table of ['job_events', 'job_observations', 'job_artifacts', 'job_tool_calls', 'job_steps', 'job_approvals']) {
    out.deleted[table] = db.run(`DELETE FROM ${table} WHERE session_id = ?`, sessionId).changes;
  }
  out.deleted.job_sessions = db.run('DELETE FROM job_sessions WHERE id = ?', sessionId).changes;
  out.remaining = {
    job_sessions: db.get('SELECT COUNT(*) c FROM job_sessions WHERE id = ?', sessionId).c,
    job_steps: db.get('SELECT COUNT(*) c FROM job_steps WHERE session_id = ?', sessionId).c,
    job_tool_calls: db.get('SELECT COUNT(*) c FROM job_tool_calls WHERE session_id = ?', sessionId).c,
    job_events: db.get('SELECT COUNT(*) c FROM job_events WHERE session_id = ?', sessionId).c,
    job_observations: db.get('SELECT COUNT(*) c FROM job_observations WHERE session_id = ?', sessionId).c,
    job_artifacts: db.get('SELECT COUNT(*) c FROM job_artifacts WHERE session_id = ?', sessionId).c,
    job_approvals: db.get('SELECT COUNT(*) c FROM job_approvals WHERE session_id = ?', sessionId).c,
    handoffs: [...tickets].filter((t) => db.get('SELECT 1 x FROM handoffs WHERE ticket = ?', t)).length,
    auditLogs: approvalIds.reduce((n, id) => n + db.get("SELECT COUNT(*) c FROM audit_logs WHERE target = ? AND action LIKE 'job.approval.%'", id).c, 0),
  };
  out.ok = Object.values(out.remaining).every((n) => n === 0);
  return out;
}

function staticChecks(job, version, manifest, tools) {
  const checks = {};
  const steps = Array.isArray(manifest && manifest.steps) ? manifest.steps : [];
  const toolMap = new Map(tools.map((t) => [t.name, t]));

  {
    const reasons = [];
    if (!manifest || typeof manifest !== 'object') reasons.push('manifest 缺失或不可解析');
    if (!steps.length) reasons.push('manifest.steps 为空');
    if (manifest && manifest.code && manifest.code !== job.code) reasons.push(`manifest.code=${manifest.code} != job.code=${job.code}`);
    const missingStepTools = steps.filter((s) => !toolMap.has(s.tool)).map((s) => `${s.seq || '?'}:${s.tool}`);
    const disabledStepTools = steps.filter((s) => toolMap.has(s.tool) && Number(toolMap.get(s.tool).enabled) !== 1).map((s) => `${s.seq || '?'}:${s.tool}`);
    const manifestTools = Array.isArray(manifest && manifest.tools) ? manifest.tools : [];
    if (!manifestTools.length) reasons.push('manifest.tools 为空');
    const missingManifestTools = manifestTools.filter((t) => !toolMap.has(t));
    if (missingStepTools.length) reasons.push(`步骤工具未注册: ${missingStepTools.join(', ')}`);
    if (disabledStepTools.length) reasons.push(`步骤工具未启用: ${disabledStepTools.join(', ')}`);
    if (missingManifestTools.length) reasons.push(`manifest.tools 未注册: ${missingManifestTools.join(', ')}`);
    checks.tools_registered = {
      pass: reasons.length === 0,
      reasons,
      stepTools: steps.map((s) => s.tool),
      manifestTools,
      registeredCount: tools.length,
    };
  }

  {
    const reasons = [];
    const schema = manifest && manifest.paramsSchema && typeof manifest.paramsSchema === 'object' ? manifest.paramsSchema : null;
    const props = schema && schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
    const occurrences = collectPlaceholders(steps.map((s) => s.args || {}), 'args', []);
    const keys = [...new Set(occurrences.map((x) => x.key))];
    const missing = keys.filter((key) => {
      const p = props[key];
      return !p || p.default === undefined || p.default === null || String(p.default).trim() === '';
    });
    const defaults = {};
    for (const [k, p] of Object.entries(props)) {
      if (p && p.default !== undefined) defaults[k] = p.default;
    }
    const rendered = steps.map((s) => renderValue(s.args || {}, defaults));
    const residual = findResidual(rendered, 'args', []);
    if (missing.length) reasons.push(`占位符缺少 paramsSchema 默认值: ${missing.join(', ')}`);
    if (residual.length) reasons.push(`渲染后残留 {{: ${residual.map((x) => x.at).join(', ')}`);
    checks.placeholders = {
      pass: reasons.length === 0,
      reasons,
      keys,
      missingDefaults: missing,
      residual: residual.length,
      schemaKeys: Object.keys(props),
    };
  }

  {
    const reasons = [];
    const highRiskToolNames = new Set(tools.filter((t) => Number(t.requires_approval) === 1 || t.risk_level === 'high').map((t) => t.name));
    const highRiskSteps = steps.filter((s) => highRiskToolNames.has(s.tool));
    const approvalSteps = steps.filter((s) => s.kind === 'approval' || s.requiresApproval === true);
    const badHighRiskSteps = highRiskSteps.filter((s) => !(s.requiresApproval === true && s.kind === 'approval'));
    const badApprovalSteps = approvalSteps.filter((s) => !highRiskToolNames.has(s.tool));
    if (!approvalSteps.length) reasons.push('缺少审批步骤（requiresApproval / kind=approval）');
    if (!highRiskSteps.length) reasons.push('未使用任何高风险/需审批工具（无法验证审批门控）');
    if (badHighRiskSteps.length) reasons.push(`高风险工具步骤未显式审批: ${badHighRiskSteps.map((s) => `${s.seq}:${s.tool}`).join(', ')}`);
    if (badApprovalSteps.length) reasons.push(`审批步骤使用非高风险工具: ${badApprovalSteps.map((s) => `${s.seq}:${s.tool}`).join(', ')}`);
    checks.approval_policy = {
      pass: reasons.length === 0,
      reasons,
      highRiskTools: [...highRiskToolNames],
      highRiskSteps: highRiskSteps.map((s) => ({ seq: s.seq, title: s.title, tool: s.tool, requiresApproval: s.requiresApproval === true, kind: s.kind })),
      approvalSteps: approvalSteps.map((s) => ({ seq: s.seq, title: s.title, tool: s.tool })),
    };
  }

  return { checks, steps };
}

function apiJobCheck(job, version, manifest, steps, apiData) {
  const reasons = [];
  const { adminResp, appResp, devResp, publishedCount } = apiData;
  const adminJobs = (adminResp.data && adminResp.data.jobs) || [];
  const appJobs = (appResp.data && appResp.data.jobs) || [];
  const devJobs = (devResp.data && devResp.data.jobs) || [];
  if (adminResp.status !== 200) reasons.push(`Admin /api/jobs HTTP ${adminResp.status}`);
  if (appResp.status !== 200) reasons.push(`App /api/app/v1/jobs HTTP ${appResp.status}`);
  if (devResp.status !== 200) reasons.push(`App develop jobs HTTP ${devResp.status}`);
  if (adminJobs.length !== publishedCount) reasons.push(`Admin jobs 数 ${adminJobs.length} != published ${publishedCount}`);
  if (appJobs.length !== publishedCount) reasons.push(`App jobs 数 ${appJobs.length} != published ${publishedCount}`);
  const adminJob = adminJobs.find((j) => j.code === job.code);
  const appJob = appJobs.find((j) => j.code === job.code);
  const devJob = devJobs.find((j) => j.code === job.code);
  if (!adminJob) reasons.push('Admin jobs 缺少该岗位');
  if (!appJob) reasons.push('App jobs 缺少该岗位');
  if (!devJob) reasons.push('App develop jobs 缺少该岗位');
  if (adminJob) {
    if (adminJob.name !== job.name || adminJob.role !== job.role) reasons.push('Admin 岗位 name/role 与 DB 不一致');
    if (Number(adminJob.current_version || adminJob.version) !== Number(job.current_version || 1)) reasons.push('Admin 岗位版本与 DB 不一致');
    const adminSteps = ((adminJob.currentVersion && adminJob.currentVersion.manifest && adminJob.currentVersion.manifest.steps) || []);
    if (adminSteps.length !== steps.length) reasons.push(`Admin 步骤数 ${adminSteps.length} != manifest ${steps.length}`);
  }
  let appKeys = [];
  let devKeys = [];
  if (appJob) {
    if (appJob.name !== job.name || appJob.role !== job.role) reasons.push('App 岗位 name/role 与 DB 不一致');
    if (Number(appJob.version) !== Number(job.current_version || 1)) reasons.push('App 岗位版本与 DB 不一致');
    if ((appJob.steps || []).length !== steps.length) reasons.push(`App 步骤数 ${(appJob.steps || []).length} != manifest ${steps.length}`);
    const props = (appJob.paramsSchema && appJob.paramsSchema.properties) || {};
    appKeys = Object.keys(props);
    const badKeys = appKeys.filter((k) => ['mock', 'internal', 'develop'].includes(k) || (props[k] && (props[k].internal === true || props[k].internal === 1)));
    if (badKeys.length) reasons.push(`默认 paramsSchema 含内部字段: ${badKeys.join(', ')}`);
    const schemaProps = manifest && manifest.paramsSchema && manifest.paramsSchema.properties ? manifest.paramsSchema.properties : null;
    const expected = schemaProps
      ? Object.keys(schemaProps).filter((k) => !['mock', 'internal', 'develop'].includes(k) && !(schemaProps[k] && (schemaProps[k].internal === true || schemaProps[k].internal === 1)))
      : ['area'];
    const same = expected.length === appKeys.length && expected.every((k) => appKeys.includes(k));
    if (!same) reasons.push(`App paramsSchema keys [${appKeys.join(',')}] != 期望 [${expected.join(',')}]`);
  }
  if (devJob) {
    const props = (devJob.paramsSchema && devJob.paramsSchema.properties) || {};
    devKeys = Object.keys(props);
    if (!devKeys.includes('mock')) reasons.push('develop paramsSchema 缺少 mock');
    if (devKeys.includes('internal')) reasons.push('develop paramsSchema 含 internal');
    const business = devKeys.filter((k) => k !== 'mock');
    const same = business.length === appKeys.length && business.every((k) => appKeys.includes(k));
    if (!same) reasons.push(`develop 业务 keys [${business.join(',')}] 与默认 [${appKeys.join(',')}] 不一致`);
  }
  return {
    pass: reasons.length === 0,
    reasons,
    admin: adminJob ? { code: adminJob.code, name: adminJob.name, role: adminJob.role, version: adminJob.current_version || adminJob.version, steps: ((adminJob.currentVersion && adminJob.currentVersion.manifest && adminJob.currentVersion.manifest.steps) || []).length } : null,
    app: appJob ? { code: appJob.code, name: appJob.name, role: appJob.role, version: appJob.version, steps: (appJob.steps || []).length, paramsKeys: appKeys } : null,
    developParamsKeys: devKeys,
  };
}

async function runtimeEval(job, manifest, steps) {
  const out = {
    pass: false,
    reasons: [],
    sessionId: null,
    goal: null,
    planSteps: 0,
    approvalId: null,
    approvalTitle: null,
    approvalRisk: null,
    statusTrace: [],
    finalStatus: null,
    stepsDone: 0,
    toolCallsDone: 0,
    events: 0,
    eventTypes: {},
    observations: 0,
    handoffTickets: [],
    cleanup: null,
  };
  let sessionId = null;
  let approvalIds = [];
  let tickets = [];
  try {
    const start = await api('POST', '/api/job-sessions', { auth: 'admin', body: { jobCode: job.code, deviceId: DEVICE_ID, params: { mock: true } } });
    if (start.status !== 200 || !start.data.session || !start.data.session.id) {
      out.reasons.push(`启动失败: HTTP ${start.status} ${start.data && (start.data.error || start.data.code) || ''}`.trim());
      return out;
    }
    sessionId = start.data.session.id;
    out.sessionId = sessionId;
    const initial = start.data.session;
    out.goal = initial.goal;
    out.planSteps = ((initial.plan && initial.plan.steps) || []).length;
    if (initial.goal !== job.name) out.reasons.push(`默认 goal=${JSON.stringify(initial.goal)} != job.name=${JSON.stringify(job.name)}`);
    if (out.planSteps !== steps.length) out.reasons.push(`plan 步骤数 ${out.planSteps} != manifest ${steps.length}`);

    let s = initial;
    const trace = new Set();
    const waitDeadline = Date.now() + TIMEOUT_MS;
    while (Date.now() < waitDeadline) {
      const r = await api('GET', `/api/job-sessions/${sessionId}`, { auth: 'admin' });
      s = r.data && r.data.session;
      if (!s) break;
      if (!trace.has(s.status)) {
        trace.add(s.status);
        out.statusTrace.push(s.status);
      }
      if (['waiting_approval', 'completed', 'failed', 'aborted'].includes(s.status)) break;
      await sleep(POLL_MS);
    }
    if (!s || s.status !== 'waiting_approval') {
      out.reasons.push(`未进入 waiting_approval（当前 ${s && s.status || 'unknown'}${s && s.error ? ': ' + s.error : ''}）`);
      return out;
    }

    const pend = await api('GET', '/api/job-approvals?status=pending', { auth: 'admin' });
    const matches = ((pend.data && pend.data.approvals) || []).filter((a) => a.session_id === sessionId);
    if (pend.status !== 200 || matches.length !== 1) {
      out.reasons.push(`pending 审批数=${matches.length}（期望 1，HTTP ${pend.status}）`);
      approvalIds = matches.map((a) => a.id);
      return out;
    }
    const pending = matches[0];
    out.approvalId = pending.id;
    out.approvalTitle = pending.title;
    out.approvalRisk = pending.risk_level;
    approvalIds = [pending.id];
    if (pending.status !== 'pending') out.reasons.push(`审批状态=${pending.status} != pending`);
    if (pending.risk_level !== 'high') out.reasons.push(`审批 risk_level=${pending.risk_level} != high`);

    const decided = await api('POST', `/api/job-approvals/${pending.id}/decide`, { auth: 'admin', body: { decision: 'approved', note: 'job-skill-eval' } });
    if (decided.status !== 200 || !decided.data.approval || decided.data.approval.status !== 'approved') {
      out.reasons.push(`审批同意失败: HTTP ${decided.status} ${(decided.data && decided.data.error) || ''}`.trim());
      return out;
    }

    const doneDeadline = Date.now() + TIMEOUT_MS;
    while (Date.now() < doneDeadline) {
      const r = await api('GET', `/api/job-sessions/${sessionId}`, { auth: 'admin' });
      s = r.data && r.data.session;
      if (!s) break;
      if (!trace.has(s.status)) {
        trace.add(s.status);
        out.statusTrace.push(s.status);
      }
      if (['completed', 'failed', 'aborted'].includes(s.status)) break;
      await sleep(POLL_MS);
    }
    out.finalStatus = s && s.status;
    if (!s || s.status !== 'completed') {
      out.reasons.push(`最终状态 ${s && s.status || 'unknown'}${s && s.error ? ': ' + s.error : ''}`);
    }

    const sessSteps = (s && s.steps) || [];
    const calls = (s && s.toolCalls) || [];
    const approvals = (s && s.approvals) || [];
    out.stepsDone = sessSteps.filter((x) => x.status === 'done').length;
    out.toolCallsDone = calls.filter((x) => x.status === 'done').length;
    if (sessSteps.length !== steps.length) out.reasons.push(`steps 数 ${sessSteps.length} != manifest ${steps.length}`);
    const notDone = sessSteps.filter((x) => x.status !== 'done').map((x) => `${x.seq}:${x.status}`);
    if (notDone.length) out.reasons.push(`未完成步骤: ${notDone.join(', ')}`);
    if (calls.length !== steps.length) out.reasons.push(`tool_calls 数 ${calls.length} != manifest ${steps.length}`);
    const callNotDone = calls.filter((x) => x.status !== 'done').map((x) => `${x.tool}:${x.status}`);
    if (callNotDone.length) out.reasons.push(`未完成工具调用: ${callNotDone.join(', ')}`);
    const residualCalls = calls.filter((x) => String(x.args_json || '').includes('{{')).map((x) => x.tool);
    if (residualCalls.length) out.reasons.push(`工具 args 残留 {{: ${residualCalls.join(', ')}`);
    for (const c of calls) {
      if (c.tool !== 'notify') continue;
      const r = parseJson(c.result_json, {});
      const ticket = r && r.data && r.data.messageId;
      if (ticket) tickets.push(ticket);
    }
    out.handoffTickets = [...new Set(tickets)];
    const approved = approvals.find((a) => a.id === out.approvalId);
    if (!approved || approved.status !== 'approved') out.reasons.push('审批记录未标记 approved');

    const ev = await api('GET', `/api/job-sessions/${sessionId}/events?since=0`, { auth: 'admin' });
    const events = (ev.data && ev.data.events) || [];
    out.events = events.length;
    out.eventTypes = events.reduce((m, e) => {
      m[e.type] = (m[e.type] || 0) + 1;
      return m;
    }, {});
    if (ev.status !== 200 || !events.length) out.reasons.push('events 获取失败或为空');
    if ((out.eventTypes.approval || 0) < 2) out.reasons.push(`approval 事件不足（${out.eventTypes.approval || 0}）`);
    if ((out.eventTypes.step || 0) < steps.length * 2) out.reasons.push(`step 事件不足（${out.eventTypes.step || 0} < ${steps.length * 2}）`);
    if ((out.eventTypes.tool || 0) < steps.length) out.reasons.push(`tool 事件不足（${out.eventTypes.tool || 0} < ${steps.length}）`);

    const dbCounts = {
      session: db.get('SELECT COUNT(*) c FROM job_sessions WHERE id = ?', sessionId).c,
      steps: db.get('SELECT COUNT(*) c FROM job_steps WHERE session_id = ?', sessionId).c,
      toolCalls: db.get('SELECT COUNT(*) c FROM job_tool_calls WHERE session_id = ?', sessionId).c,
      events: db.get('SELECT COUNT(*) c FROM job_events WHERE session_id = ?', sessionId).c,
      observations: db.get('SELECT COUNT(*) c FROM job_observations WHERE session_id = ?', sessionId).c,
      approvals: db.get('SELECT COUNT(*) c FROM job_approvals WHERE session_id = ?', sessionId).c,
    };
    out.observations = dbCounts.observations;
    out.dbCounts = dbCounts;
    if (dbCounts.session !== 1) out.reasons.push('DB job_sessions 记录缺失');
    if (dbCounts.steps !== steps.length) out.reasons.push(`DB job_steps 数 ${dbCounts.steps} != ${steps.length}`);
    if (dbCounts.toolCalls !== steps.length) out.reasons.push(`DB job_tool_calls 数 ${dbCounts.toolCalls} != ${steps.length}`);
    if (dbCounts.events !== events.length) out.reasons.push(`DB job_events 数 ${dbCounts.events} != API events ${events.length}`);
    if (dbCounts.approvals < 1) out.reasons.push('DB job_approvals 记录缺失');
    return out;
  } catch (e) {
    out.reasons.push(`runtime error: ${e.message}`);
    return out;
  } finally {
    out.cleanup = cleanupSession(sessionId, approvalIds, tickets);
    if (!out.cleanup.ok && sessionId) {
      out.reasons.push(`清理残留: ${JSON.stringify(out.cleanup.remaining)}`);
    }
    out.pass = out.reasons.length === 0;
  }
}

async function main() {
  const report = {
    ok: false,
    status: 'FAIL',
    generatedAt: new Date().toISOString(),
    base: BASE,
    deviceId: DEVICE_ID,
    publishedJobs: 0,
    api: null,
    summary: { total: 0, passed: 0, failed: 0 },
    jobs: [],
  };
  let admin = null;
  let appUser = null;
  let adminSidHash = null;
  let appSid = null;
  try {
    let health;
    try {
      const r = await fetch(BASE + '/api/health', { signal: AbortSignal.timeout(5000) });
      health = { status: r.status, ok: r.ok };
    } catch (e) {
      throw new Error(`本地服务不可达（${BASE}）：${e.message}`);
    }
    if (!health.ok) throw new Error(`本地服务健康检查失败：HTTP ${health.status}`);

    admin = db.get("SELECT id, display_name FROM users WHERE status = 'active' ORDER BY CASE role WHEN 'super_admin' THEN 0 ELSE 1 END, id LIMIT 1");
    if (!admin) throw new Error('无可用 active Admin 用户');
    const sid = randomToken(32), csrf = randomToken(24);
    adminSidHash = sha256(sid);
    db.run('INSERT INTO admin_sessions (id,user_id,csrf,ip,ua,created_at,expires_at) VALUES (?,?,?,?,?,?,?)', adminSidHash, admin.id, csrf, '127.0.0.1', 'job-skill-eval', now(), now() + 3600000);
    adminHeaders = { Cookie: `wc_sid=${sid}`, 'x-csrf-token': csrf, 'content-type': 'application/json' };

    appUser = db.get(
      `SELECT u.id FROM app_users u JOIN devices d ON d.org_id = u.org_id
       WHERE d.id = ? AND u.status = 'active' AND u.role = 'staff' AND u.org_id IS NOT NULL
       ORDER BY u.id LIMIT 1`,
      DEVICE_ID
    );
    if (appUser) {
      const token = randomToken(32);
      appSid = token.slice(0, 24);
      db.run('INSERT INTO app_sessions (id,user_id,token_hash,expires_at,ip,ua,created_at,auth_method) VALUES (?,?,?,?,?,?,?,?)', appSid, appUser.id, sha256(token), now() + 3600000, '127.0.0.1', 'job-skill-eval', now(), 'password');
      appHeaders = { 'x-app-token': token, 'content-type': 'application/json' };
    } else {
      appHeaders = null;
    }

    const adminResp = await api('GET', '/api/jobs', { auth: 'admin' });
    const appResp = appHeaders ? await api('GET', '/api/app/v1/jobs', { auth: 'app' }) : { status: 0, data: { jobs: [], error: '无可用 staff App 账号' } };
    const devResp = appHeaders ? await api('GET', '/api/app/v1/jobs?develop=1', { auth: 'app' }) : { status: 0, data: { jobs: [], error: '无可用 staff App 账号' } };

    const tools = db.all('SELECT * FROM job_tools');
    const jobs = db.all("SELECT * FROM job_definitions WHERE status = 'published' ORDER BY id");
    const apiData = { adminResp, appResp, devResp, publishedCount: jobs.length };
    const apiIssues = [];
    if (!appUser) apiIssues.push('无可用 staff App 账号（需 role=staff 且 org_id 与设备同 org），无法验证 App jobs');
    if (adminResp.status !== 200) apiIssues.push(`Admin jobs HTTP ${adminResp.status}`);
    if (appResp.status !== 200) apiIssues.push(`App jobs HTTP ${appResp.status}`);
    if (devResp.status !== 200) apiIssues.push(`App develop jobs HTTP ${devResp.status}`);
    const adminCodes = ((adminResp.data && adminResp.data.jobs) || []).map((j) => j.code);
    const appCodes = ((appResp.data && appResp.data.jobs) || []).map((j) => j.code);
    const devCodes = ((devResp.data && devResp.data.jobs) || []).map((j) => j.code);
    const dbCodes = jobs.map((j) => j.code);
    if (JSON.stringify(adminCodes) !== JSON.stringify(dbCodes)) apiIssues.push(`Admin codes ${JSON.stringify(adminCodes)} != DB ${JSON.stringify(dbCodes)}`);
    if (JSON.stringify(appCodes) !== JSON.stringify(dbCodes)) apiIssues.push(`App codes ${JSON.stringify(appCodes)} != DB ${JSON.stringify(dbCodes)}`);
    if (JSON.stringify(devCodes) !== JSON.stringify(dbCodes)) apiIssues.push(`App develop codes ${JSON.stringify(devCodes)} != DB ${JSON.stringify(dbCodes)}`);
    report.api = {
      ok: apiIssues.length === 0,
      issues: apiIssues,
      adminStatus: adminResp.status,
      appStatus: appResp.status,
      developStatus: devResp.status,
      dbCodes,
      adminCodes,
      appCodes,
      developCodes: devCodes,
    };

    for (const job of jobs) {
      const version = db.get('SELECT * FROM job_versions WHERE job_id = ? AND version = ?', job.id, job.current_version || 1);
      const manifest = parseJson(version && version.manifest_json, {});
      const { checks, steps } = staticChecks(job, version, manifest, tools);
      checks.jobs_api_schema = apiJobCheck(job, version, manifest, steps, apiData);
      const runtime = await runtimeEval(job, manifest, steps);
      checks.runtime_e2e = {
        pass: runtime.pass,
        reasons: runtime.reasons,
        sessionId: runtime.sessionId,
        statusTrace: runtime.statusTrace,
        finalStatus: runtime.finalStatus,
        stepsDone: runtime.stepsDone,
        toolCallsDone: runtime.toolCallsDone,
        events: runtime.events,
        eventTypes: runtime.eventTypes,
        observations: runtime.observations,
        approvalId: runtime.approvalId,
        approvalTitle: runtime.approvalTitle,
        approvalRisk: runtime.approvalRisk,
        handoffTickets: runtime.handoffTickets,
        cleanup: runtime.cleanup,
      };
      const reasons = [];
      for (const [name, c] of Object.entries(checks)) {
        if (!c.pass) for (const r of c.reasons || []) reasons.push(`${name}: ${r}`);
      }
      const pass = reasons.length === 0;
      report.jobs.push({
        code: job.code,
        name: job.name,
        role: job.role,
        version: job.current_version || 1,
        status: pass ? 'PASS' : 'FAIL',
        pass,
        reasons,
        checks,
        runtime: {
          sessionId: runtime.sessionId,
          goal: runtime.goal,
          planSteps: runtime.planSteps,
          approvalId: runtime.approvalId,
          approvalTitle: runtime.approvalTitle,
          approvalRisk: runtime.approvalRisk,
          statusTrace: runtime.statusTrace,
          finalStatus: runtime.finalStatus,
          stepsDone: runtime.stepsDone,
          toolCallsDone: runtime.toolCallsDone,
          events: runtime.events,
          eventTypes: runtime.eventTypes,
          observations: runtime.observations,
          handoffTickets: runtime.handoffTickets,
          cleanup: runtime.cleanup,
        },
      });
    }
    report.publishedJobs = jobs.length;
    report.summary = {
      total: report.jobs.length,
      passed: report.jobs.filter((j) => j.pass).length,
      failed: report.jobs.filter((j) => !j.pass).length,
    };
    report.ok = report.api.ok && report.summary.failed === 0 && report.jobs.every((j) => j.runtime.cleanup && j.runtime.cleanup.ok);
    report.status = report.ok ? 'PASS' : 'FAIL';
  } catch (e) {
    report.ok = false;
    report.status = 'FAIL';
    report.error = e.message;
  } finally {
    if (adminSidHash) db.run('DELETE FROM admin_sessions WHERE id = ?', adminSidHash);
    if (appSid) db.run('DELETE FROM app_sessions WHERE id = ?', appSid);
    report.cleanup = {
      adminSessionsRemaining: adminSidHash ? db.get('SELECT COUNT(*) c FROM admin_sessions WHERE id = ?', adminSidHash).c : 0,
      appSessionsRemaining: appSid ? db.get('SELECT COUNT(*) c FROM app_sessions WHERE id = ?', appSid).c : 0,
    };
  }
  const text = JSON.stringify(report, null, 2);
  if (OUT_FILE) {
    fs.mkdirSync(path.dirname(path.resolve(OUT_FILE)), { recursive: true });
    fs.writeFileSync(path.resolve(OUT_FILE), text + '\n', 'utf8');
  }
  console.log(text);
  if (!report.ok) process.exitCode = 1;
}

main().catch((e) => {
  const report = { ok: false, status: 'FAIL', generatedAt: new Date().toISOString(), error: e.message };
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = 1;
});
