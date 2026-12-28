#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const db = require(path.join(root, 'server/db.js'));
const apiKeys = require(path.join(root, 'server/api-keys.js'));
const config = require(path.join(root, 'server/config.js'));
const agentTools = require(path.join(root, 'server/agent-tools.js'));

function argValue(name, fallback = '') {
  const argv = process.argv.slice(2);
  const pref = `--${name}=`;
  const eq = argv.find((a) => a.startsWith(pref));
  if (eq !== undefined) return eq.slice(pref.length);
  const idx = argv.indexOf(`--${name}`);
  return idx >= 0 && argv[idx + 1] !== undefined ? argv[idx + 1] : fallback;
}

const BASE = argValue('base', 'http://127.0.0.1:8801').replace(/\/+$/, '');
const OUT = argValue('out', '');
const QUESTION = argValue('question', '今天信阳天气怎么样');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const report = { ok: false, status: 'FAIL', question: QUESTION, checks: {}, cleanup: {} };
  const ts = Date.now();
  let keyId = null;
  const baseTurn = db.get('SELECT COALESCE(MAX(id),0) m FROM turns').m;
  const baseAudit = db.get('SELECT COALESCE(MAX(id),0) m FROM audit_logs').m;
  try {
    const device = db.get('SELECT * FROM devices WHERE deleted = 0 ORDER BY id LIMIT 1');
    if (!device) throw new Error('无可用设备');
    report.device = { id: device.id, sn: device.sn, org_id: device.org_id };
    const skill = db.get("SELECT * FROM skills WHERE code = 'get_weather'");
    report.skillRow = skill ? { code: skill.code, type: skill.type, enabled: skill.enabled, expose: skill.expose } : null;
    report.checks.skillRegistered = !!skill && Number(skill.enabled) === 1 && Number(skill.expose) === 1;

    let snapshotSkill = null;
    try {
      const r = await fetch('http://127.0.0.1:8802/config', { headers: { 'x-hub-token': config.get().hubToken || '' }, signal: AbortSignal.timeout(5000) });
      const snap = await r.json();
      snapshotSkill = (snap.skills || []).find((s) => s.code === 'get_weather') || null;
      report.snapshot = { version: snap.version, skillCount: (snap.skills || []).length, weatherSkill: snapshotSkill ? { code: snapshotSkill.code, expose: snapshotSkill.expose, inputSchema: snapshotSkill.inputSchema } : null };
    } catch (e) {
      report.snapshot = { error: e.message };
    }
    report.checks.snapshotHasWeatherSkill = !!snapshotSkill && snapshotSkill.expose === true;

    const rtNames = agentTools.buildRealtimeTools(device).tools.map((t) => t.function.name);
    report.realtimeTools = rtNames;
    report.checks.realtimeWeatherTool = rtNames.includes('get_weather');

    const key = apiKeys.createKey({ name: `weather-chat-test-${ts}`, deviceIds: [device.id] }, 'verify-robot-chat-weather');
    keyId = key.id;
    const t = Date.now();
    const r = await fetch(`${BASE}/robot/v1/devices/${encodeURIComponent(device.sn)}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.secret}` },
      body: JSON.stringify({ query: QUESTION }),
      signal: AbortSignal.timeout(90000),
    });
    const text = await r.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = null; }
    const content = String((data && data.data && data.data.content) || '');
    report.http = { status: r.status, ms: Date.now() - t, content, model: data && data.data && data.data.model, provider: data && data.data && data.data.provider };
    report.checks.httpOk = r.status === 200 && !!content;
    report.checks.replyRealWeather = /信阳/.test(content) && /(℃|度)/.test(content) && !/查不到|暂不可用|无法查询/.test(content);

    await sleep(1200);
    const newTurns = db.all('SELECT id,device_id,user_text,assistant_text,tools,ts FROM turns WHERE id > ? ORDER BY id', baseTurn)
      .filter((x) => Number(x.device_id) === Number(device.id) && String(x.user_text) === QUESTION);
    const turn = newTurns[newTurns.length - 1] || null;
    let tools = [];
    try { tools = turn ? JSON.parse(turn.tools || '[]') : []; } catch { tools = []; }
    const weatherTool = (tools || []).find((x) => x && x.name === 'get_weather');
    report.turn = turn ? { id: turn.id, device_id: turn.device_id, user_text: turn.user_text, assistant_text: turn.assistant_text, tools } : null;
    report.checks.turnRecorded = !!turn;
    report.checks.toolExecuted = !!weatherTool && weatherTool.ok === true && weatherTool.result && weatherTool.result.ok === true && /信阳/.test(String(weatherTool.result.cityText || '')) && typeof weatherTool.result.temperature === 'number';
    report.checks.toolResultReal = !!(weatherTool && weatherTool.result && weatherTool.result.provider === 'open-meteo' && weatherTool.result.city === '信阳' && Number.isFinite(Number(weatherTool.result.min)) && Number.isFinite(Number(weatherTool.result.max)));

    const audits = db.all("SELECT id,actor_name,target,detail,ts FROM audit_logs WHERE id > ? AND action = 'agent.tool' ORDER BY id", baseAudit)
      .map((a) => ({ id: a.id, actor: a.actor_name, target: a.target, detail: JSON.parse(a.detail || '{}') }));
    const weatherAudit = audits.find((a) => a.target === device.sn && a.detail.tool === 'get_weather' && a.detail.ok === true);
    report.audit = weatherAudit || null;
    report.checks.auditRecorded = !!weatherAudit;

    // Companion 默认走 chatStream：POST /robot/v1/devices/:sn/chat {stream:true} (SSE)
    const tStream = Date.now();
    const sr = await fetch(`${BASE}/robot/v1/devices/${encodeURIComponent(device.sn)}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.secret}`, Accept: 'text/event-stream' },
      body: JSON.stringify({ query: QUESTION, stream: true }),
      signal: AbortSignal.timeout(90000),
    });
    const sse = await sr.text();
    let streamReply = '';
    for (const line of sse.split(/\r?\n/)) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6);
      if (payload === '{}') continue;
      try {
        const j = JSON.parse(payload);
        if (j && typeof j.text === 'string') streamReply += j.text;
      } catch { /* ignore */ }
    }
    report.stream = { status: sr.status, ms: Date.now() - tStream, contentType: sr.headers.get('content-type'), reply: streamReply, sseHasDelta: /event: delta/.test(sse), sseHasDone: /event: done/.test(sse) };
    report.checks.streamHttpOk = sr.status === 200 && report.stream.sseHasDelta && report.stream.sseHasDone && !!streamReply;
    report.checks.streamReplyRealWeather = /信阳/.test(streamReply) && /(℃|度)/.test(streamReply) && !/查不到|暂不可用|无法查询/.test(streamReply);
    await sleep(1200);
    const streamTurns = db.all('SELECT id,device_id,user_text,tools,ts FROM turns WHERE id > ? ORDER BY id', baseTurn)
      .filter((x) => Number(x.device_id) === Number(device.id) && String(x.user_text) === QUESTION);
    const streamTurn = streamTurns[streamTurns.length - 1] || null;
    let streamTools = [];
    try { streamTools = streamTurn ? JSON.parse(streamTurn.tools || '[]') : []; } catch { streamTools = []; }
    const streamWeatherTool = streamTools.find((x) => x && x.name === 'get_weather');
    report.streamTurn = streamTurn ? { id: streamTurn.id, tools: streamTools } : null;
    report.checks.streamToolExecuted = !!streamWeatherTool && streamWeatherTool.ok === true && !!(streamWeatherTool.result && streamWeatherTool.result.ok === true);

    report.ok = Object.values(report.checks).every(Boolean);
    report.status = report.ok ? 'PASS' : 'FAIL';
  } catch (e) {
    report.error = e.stack || e.message;
  } finally {
    if (keyId) {
      try { apiKeys.removeKey(keyId); } catch { /* ignore */ }
    }
    const deletedTurns = db.run('DELETE FROM turns WHERE id > ? AND user_text = ?', baseTurn, QUESTION).changes;
    report.cleanup = {
      tempKeyRemaining: keyId ? db.get('SELECT COUNT(*) c FROM api_keys WHERE id = ?', keyId).c : 0,
      tempKeyUsageRemaining: keyId ? db.get('SELECT COUNT(*) c FROM api_key_usage WHERE key_id = ?', keyId).c : 0,
      testTurnsDeleted: deletedTurns,
      testTurnsRemaining: db.get('SELECT COUNT(*) c FROM turns WHERE id > ? AND user_text = ?', baseTurn, QUESTION).c,
    };
    if (report.cleanup.tempKeyRemaining || report.cleanup.tempKeyUsageRemaining || report.cleanup.testTurnsRemaining) {
      report.ok = false; report.status = 'FAIL'; report.error = (report.error ? report.error + '; ' : '') + 'cleanup incomplete';
    }
  }
  const text = JSON.stringify(report, null, 2);
  if (OUT) {
    fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
    fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
  }
  console.log(text);
  if (!report.ok) process.exitCode = 1;
})();
