#!/usr/bin/env node
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const db = require(root + '/server/db');
const config = require(root + '/server/config');
const jobTools = require(root + '/server/job-tools');
const jobRuntime = require(root + '/server/job-runtime');
const { now } = require(root + '/server/util');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = Number(config.get().companionPort) || 8081;
let mode = 'nested';

const stub = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://local');
  const send = (obj) => {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };
  if (u.pathname === '/api/ask') {
    if (mode === 'nested') {
      send({ ok: true, code: 0, data: { transcript: '请帮我办理优待证', timedOut: false, confidence: null, confidenceSource: 'asr_provider_no_score', timeoutMs: 2000 }, error: null });
      return;
    }
    if (mode === 'flat') {
      send({ ok: true, transcript: '我想咨询政策', timedOut: true, confidence: 0.8 });
      return;
    }
    if (mode === 'inner_error') {
      send({ ok: false, code: 'silenced', error: '当前处于静音或隐私模式，未提问；请先恢复语音' });
      return;
    }
  }
  if (u.pathname === '/api/face/who') {
    if (mode === 'who_nested') return send({ ok: true, data: { count: 1, faces: [{ id: 'f1', name: '嵌套访客' }] } });
    if (mode === 'who_flat') return send({ ok: true, faces: [{ id: 'f2', name: '平铺访客' }] });
    if (mode === 'who_error') return send({ ok: false, code: 'face_unavailable', error: '人脸识别不可用' });
  }
  if (u.pathname === '/api/sensor') {
    if (mode === 'sensor_nested') return send({ ok: true, data: { ir: 850, posture: 1, posture_name: '站立', postureName: '站立' } });
    if (mode === 'sensor_flat') return send({ ir: 900, posture: 1, posture_name: '站立' });
    if (mode === 'sensor_error') return send({ ok: false, code: 'sensor_unavailable', error: '传感器不可用' });
  }
  res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ ok: false, error: `stub unknown ${u.pathname} mode=${mode}` }));
});

function cleanupSession(sessionId) {
  if (!sessionId) return {};
  const out = {};
  for (const table of ['job_events', 'job_observations', 'job_artifacts', 'job_tool_calls', 'job_steps', 'job_approvals']) {
    out[table] = db.run(`DELETE FROM ${table} WHERE session_id = ?`, sessionId).changes;
  }
  out.job_sessions = db.run('DELETE FROM job_sessions WHERE id = ?', sessionId).changes;
  return out;
}

async function waitSession(sessionId, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let row = null;
  while (Date.now() < deadline) {
    row = db.get('SELECT * FROM job_sessions WHERE id = ?', sessionId);
    if (row && ['completed', 'failed', 'aborted'].includes(row.status)) break;
    await sleep(50);
  }
  return jobRuntime.sessionView(row);
}

function toolEvent(sessionId, tool) {
  return db.all('SELECT * FROM job_events WHERE session_id = ? ORDER BY seq', sessionId)
    .map((e) => ({ e, payload: JSON.parse(e.payload_json || '{}') }))
    .filter((x) => x.e.type === 'tool' && x.payload.tool === tool)
    .pop();
}

(async () => {
  const ts = Date.now();
  const tempCode = `askverify_${ts}`;
  const tempSn = `ASKSTUB-${ts}`;
  let tempDeviceId = null;
  let tempJobId = null;
  const sessionIds = [];
  const report = { ok: false, status: 'FAIL', checks: {}, other_tools: {}, cleanup: {} };
  let tempDevice = null;
  try {
    await new Promise((resolve, reject) => {
      stub.once('error', reject);
      stub.listen(port, '127.0.0.1', resolve);
    });
    const dr = db.run(
      'INSERT INTO devices (sn,name,ip,org_id,deleted,activation_status,owner_type,protocol,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      tempSn, 'Ask解包验证设备', '127.0.0.1', 1, 0, 'active', 'org', 'companion', now(), now()
    );
    tempDeviceId = Number(dr.lastInsertRowid);
    tempDevice = db.get('SELECT * FROM devices WHERE id = ?', tempDeviceId);
    const jr = db.run(
      'INSERT INTO job_definitions (code,name,role,description,status,current_version,config_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      tempCode, 'Ask解包验证岗位', 'test', '本脚本临时岗位，仅用于验证 ask 解包落库', 'published', 1, '{}', now(), now()
    );
    tempJobId = Number(jr.lastInsertRowid);
    const manifest = {
      code: tempCode,
      name: 'Ask解包验证岗位',
      role: 'test',
      tools: ['ask'],
      steps: [{ seq: 1, kind: 'act', title: '提问解包验证', tool: 'ask', args: { question: '请回答测试问题', timeoutMs: 2000 } }],
    };
    db.run(
      'INSERT INTO job_versions (job_id,version,manifest_json,prompt,tools_json,guards_json,changelog,created_by,created_at,published_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      tempJobId, 1, JSON.stringify(manifest), '', JSON.stringify(['ask']), '{}', 'ask-unwrap-verify', 'verify-job-ask-unwrap', now(), now()
    );

    async function runAskMode(name) {
      mode = name;
      const sid = jobRuntime.createSession({ jobCode: tempCode, deviceId: tempDeviceId, params: {} });
      sessionIds.push(sid);
      const s = await waitSession(sid);
      const call = (s.toolCalls || []).find((c) => c.tool === 'ask');
      const result = call ? JSON.parse(call.result_json || '{}') : null;
      const ev = toolEvent(sid, 'ask');
      return { sid, session: s, call, result, ev };
    }

    {
      const r = await runAskMode('nested');
      assert.equal(r.session.status, 'completed', 'nested session completed');
      assert.equal(r.call.status, 'done', 'nested tool call done');
      assert.equal(r.result.ok, true, 'nested result ok');
      assert.equal(r.result.data.transcript, '请帮我办理优待证', 'nested transcript');
      assert.equal(r.result.data.timedOut, false, 'nested timedOut');
      assert.equal(r.result.data.confidence, 0, 'nested confidence null -> 0');
      assert.ok(r.ev, 'nested tool event exists');
      assert.equal(r.ev.payload.data.transcript, '请帮我办理优待证', 'nested transcript persisted in job_events');
      assert.equal(r.ev.payload.data.timedOut, false, 'nested timedOut persisted in job_events');
      report.checks.ask_nested = { pass: true, sessionId: r.sid, result: r.result.data, eventPayload: r.ev.payload.data };
    }

    {
      const r = await runAskMode('flat');
      assert.equal(r.session.status, 'completed', 'flat session completed');
      assert.equal(r.result.ok, true, 'flat result ok');
      assert.equal(r.result.data.transcript, '我想咨询政策', 'flat transcript');
      assert.equal(r.result.data.timedOut, true, 'flat timedOut');
      assert.equal(r.result.data.confidence, 0.8, 'flat confidence');
      assert.ok(r.ev, 'flat tool event exists');
      assert.equal(r.ev.payload.data.transcript, '我想咨询政策', 'flat transcript persisted in job_events');
      assert.equal(r.ev.payload.data.timedOut, true, 'flat timedOut persisted in job_events');
      report.checks.ask_flat = { pass: true, sessionId: r.sid, result: r.result.data, eventPayload: r.ev.payload.data };
    }

    {
      const r = await runAskMode('inner_error');
      assert.equal(r.session.status, 'failed', 'inner_error session failed');
      assert.ok(String(r.session.error).includes('静音或隐私模式'), 'inner_error honest error propagated');
      assert.equal(r.call.status, 'failed', 'inner_error tool call failed');
      assert.equal(r.result.ok, false, 'inner_error result not ok');
      assert.equal(r.result.code, 'silenced', 'inner_error code silenced');
      assert.ok(String(r.result.error).includes('静音或隐私模式'), 'inner_error error text');
      report.checks.ask_inner_error = { pass: true, sessionId: r.sid, sessionError: r.session.error, resultCode: r.result.code, resultError: r.result.error };
    }

    async function execTool(name, args = {}) {
      return jobTools.execute({ dbi: db, device: tempDevice, name, args, sessionId: '', stepId: '' });
    }

    {
      mode = 'who_nested';
      const r = await execTool('who_is_there');
      assert.equal(r.ok, true);
      assert.equal(r.data.count, 1);
      assert.equal(r.data.faces[0].name, '嵌套访客');
      const prev = r.data;
      mode = 'who_flat';
      const f = await execTool('who_is_there');
      assert.equal(f.ok, true);
      assert.equal(f.data.faces[0].name, '平铺访客');
      mode = 'who_error';
      const e = await execTool('who_is_there');
      assert.equal(e.ok, false);
      assert.equal(e.code, 'face_unavailable');
      report.other_tools.who_is_there = { pass: true, nested: prev, flat: f.data, innerError: { ok: e.ok, code: e.code, error: e.error } };
    }

    {
      mode = 'sensor_nested';
      const r = await execTool('distance');
      assert.equal(r.ok, true);
      assert.equal(r.data.irMm, 850);
      assert.equal(r.data.postureName, '站立');
      mode = 'sensor_flat';
      const f = await execTool('distance');
      assert.equal(f.ok, true);
      assert.equal(f.data.irMm, 900);
      assert.equal(f.data.postureName, '站立');
      mode = 'sensor_error';
      const e = await execTool('distance');
      assert.equal(e.ok, false);
      assert.equal(e.code, 'sensor_unavailable');
      report.other_tools.distance = { pass: true, nested: r.data, flat: f.data, innerError: { ok: e.ok, code: e.code, error: e.error } };
    }

    report.ok = true;
    report.status = 'PASS';
  } catch (e) {
    report.error = e.message;
  } finally {
    for (const sid of sessionIds) cleanupSession(sid);
    if (tempJobId) {
      db.run('DELETE FROM job_versions WHERE job_id = ?', tempJobId);
      db.run('DELETE FROM job_definitions WHERE id = ?', tempJobId);
    }
    if (tempDeviceId) db.run('DELETE FROM devices WHERE id = ?', tempDeviceId);
    await new Promise((resolve) => stub.close(resolve));
    report.cleanup = {
      sessionsRemaining: sessionIds.reduce((n, sid) => n + db.get('SELECT COUNT(*) c FROM job_sessions WHERE id = ?', sid).c, 0),
      eventsRemaining: sessionIds.reduce((n, sid) => n + db.get('SELECT COUNT(*) c FROM job_events WHERE session_id = ?', sid).c, 0),
      toolCallsRemaining: sessionIds.reduce((n, sid) => n + db.get('SELECT COUNT(*) c FROM job_tool_calls WHERE session_id = ?', sid).c, 0),
      tempJobRemaining: tempJobId ? db.get('SELECT COUNT(*) c FROM job_definitions WHERE id = ?', tempJobId).c : 0,
      tempDeviceRemaining: tempDeviceId ? db.get('SELECT COUNT(*) c FROM devices WHERE id = ?', tempDeviceId).c : 0,
    };
    if (Object.values(report.cleanup).some((n) => n !== 0)) {
      report.ok = false;
      report.status = 'FAIL';
      report.error = (report.error ? report.error + '; ' : '') + 'cleanup incomplete';
    }
  }
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
})();
