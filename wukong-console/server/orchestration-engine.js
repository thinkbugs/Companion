'use strict';

const db = require('./db');
const hub = require('./hub-client');
const aicontrol = require('./aicontrol-client');
const { now, parseJson, toJson } = require('./util');

const CRISIS_WORDS = ['不想活', '轻生', '自杀', '死了算了', '活不下去'];

function okOf(r) {
  return !!(r && r.ok && (!r.data || r.data.ok !== false));
}

function errOf(r) {
  return (r && r.data && (r.data.error || (r.data.code ? `code ${r.data.code}` : ''))) || (r && r.error) || '执行失败';
}

function dto(row) {
  if (!row) return null;
  return {
    id: row.id, code: row.code, name: row.name, category: row.category, type: row.type,
    description: row.description || '', sourceDoc: row.source_doc || '',
    triggerType: row.trigger_type, triggerConfig: parseJson(row.trigger_config, {}),
    conditions: parseJson(row.conditions, {}), steps: parseJson(row.steps, []),
    timeline: parseJson(row.timeline, {}), guardrails: row.guardrails || '', prompt: row.prompt || '',
    personaId: row.persona_id, sceneId: row.scene_id,
    targetType: row.target_type || 'device', targetConfig: parseJson(row.target_config, {}),
    priority: row.priority,
    cooldownSec: row.cooldown_sec, tags: parseJson(row.tags, []), status: row.status,
    version: row.version, publishedAt: row.published_at, createdBy: row.created_by,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function getById(id) { return dto(db.get('SELECT * FROM orchestrations WHERE id = ?', Number(id))); }
function getByCode(code) { return dto(db.get('SELECT * FROM orchestrations WHERE code = ?', String(code || ''))); }
function listAll() { return db.all('SELECT * FROM orchestrations ORDER BY priority DESC, id').map(dto); }
function listPublished() { return db.all("SELECT * FROM orchestrations WHERE status = 'published' ORDER BY priority DESC, id").map(dto); }

function parseTime(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || ''));
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function inTimeWindow(conditions) {
  const start = parseTime(conditions.timeStart);
  const end = parseTime(conditions.timeEnd);
  if (start === null || end === null) return true;
  const d = new Date();
  const cur = d.getHours() * 60 + d.getMinutes();
  if (start <= end) return cur >= start && cur <= end;
  return cur >= start || cur <= end;
}

function stateOf(deviceId) {
  return db.get('SELECT * FROM device_state WHERE device_id = ?', deviceId) || {};
}

function cooldownActive(orch, deviceId) {
  const sec = Number(orch.conditions && orch.conditions.cooldownSec !== undefined ? orch.conditions.cooldownSec : orch.cooldownSec) || 0;
  if (!sec) return false;
  const row = db.get('SELECT last_run_at FROM orchestration_cooldowns WHERE device_id = ? AND orchestration_code = ?', deviceId, orch.code);
  return !!row && Date.now() - row.last_run_at < sec * 1000;
}

function markCooldown(orch, deviceId) {
  db.run('INSERT INTO orchestration_cooldowns (device_id, orchestration_code, last_run_at) VALUES (?,?,?) ON CONFLICT(device_id, orchestration_code) DO UPDATE SET last_run_at = excluded.last_run_at',
    deviceId, orch.code, Date.now());
}

function triggerMatches(orch, event) {
  const type = String(event.type || 'manual');
  const cfg = orch.triggerConfig || {};
  if (orch.triggerType === 'manual') return type === 'manual';
  if (orch.triggerType === 'asr_keyword') {
    if (!['asr_keyword', 'wake', 'text'].includes(type)) return false;
    const text = String(event.text || '');
    const words = (cfg.keywords || []).filter(Boolean);
    return words.some((w) => text.includes(w));
  }
  if (orch.triggerType === 'wake') {
    return ['wake', 'asr_keyword', 'text'].includes(type);
  }
  if (orch.triggerType === 'face_presence') {
    if (type !== 'face_presence') return false;
    if (Number(event.confidence || 0) < Number(cfg.minConfidence || 0)) return false;
    if (event.personCount !== undefined && Number(event.personCount) < Number(cfg.personCountMin || 1)) return false;
    if (event.dwellMs !== undefined && Number(event.dwellMs) < Number(cfg.dwellMs || 0)) return false;
    return true;
  }
  if (orch.triggerType === 'schedule') return type === 'schedule' || type === 'timer';
  if (orch.triggerType === 'device_event') return type === 'device_event' && (!cfg.event || cfg.event === event.name);
  return false;
}

function matchEvent(event, device) {
  const matches = [];
  for (const orch of listPublished()) {
    if (orch.type !== 'flow') continue;
    if (!triggerMatches(orch, event)) continue;
    if (!inTimeWindow(orch.conditions || {})) continue;
    if (device && cooldownActive(orch, device.id)) continue;
    const st = device ? stateOf(device.id) : {};
    const minBattery = Number(orch.conditions && orch.conditions.minBattery);
    if (minBattery && st.battery !== null && st.battery !== undefined && Number(st.battery) < minBattery) continue;
    if (orch.conditions && orch.conditions.requireOnline && device && !st.online) continue;
    matches.push(orch);
  }
  return matches;
}

function getPath(obj, path) {
  return String(path || '').split('.').reduce((acc, key) => (acc === null || acc === undefined ? undefined : acc[key]), obj);
}

function compare(fieldValue, op, expected) {
  switch (op) {
    case 'eq': return String(fieldValue) === String(expected);
    case 'ne': return String(fieldValue) !== String(expected);
    case 'gt': return Number(fieldValue) > Number(expected);
    case 'gte': return Number(fieldValue) >= Number(expected);
    case 'lt': return Number(fieldValue) < Number(expected);
    case 'lte': return Number(fieldValue) <= Number(expected);
    case 'contains': return String(fieldValue || '').includes(String(expected || ''));
    case 'not_contains': return !String(fieldValue || '').includes(String(expected || ''));
    case 'exists': return fieldValue !== undefined && fieldValue !== null && fieldValue !== '';
    default: return false;
  }
}

async function sendSay(device, text) {
  if (!text) return { ok: true, skipped: true };
  if (device.protocol === 'aicontrol') {
    return aicontrol.request('/admin/api/say', { method: 'POST', timeout: 30000, body: { mac: device.sn, text: String(text).slice(0, 500) } });
  }
  return hub.command(device.sn, 'say', { text: String(text).slice(0, 500) });
}

async function sendAction(device, step) {
  if (device.protocol === 'aicontrol') {
    if (step.actionType === 'ubx') return { ok: false, status: 400, data: { error: 'AIControl 不支持 UBX 自定义动作' } };
    return aicontrol.request('/admin/api/tool-call', {
      method: 'POST', timeout: 30000,
      body: { mac: device.sn, name: 'self_play_action', arguments: { actionId: step.actionId } },
    });
  }
  if (step.actionType === 'ubx' || step.actionName) {
    return hub.command(device.sn, 'custom-action', { name: step.actionName || step.actionId });
  }
  return hub.command(device.sn, 'action', { name: step.actionId });
}

function fillTemplate(value, ctx) {
  if (typeof value === 'string') {
    return value.replace(/\{\{\s*([^}]+)\s*\}\}/g, (m, path) => {
      const parts = String(path).trim().split('.');
      let cur = ctx;
      for (const part of parts) {
        if (cur === null || cur === undefined) return '';
        cur = cur[part];
      }
      return cur === null || cur === undefined ? '' : (typeof cur === 'object' ? JSON.stringify(cur) : String(cur));
    });
  }
  if (Array.isArray(value)) return value.map((x) => fillTemplate(x, ctx));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = fillTemplate(v, ctx);
    return out;
  }
  return value;
}

async function runStep(step, ctx) {
  const started = Date.now();
  const base = { id: step.id || '', type: step.type, detail: '', status: 'ok' };
  try {
    if (step.type === 'condition') {
      const value = getPath(ctx, step.field);
      const ok = compare(value, step.op, step.value);
      base.detail = `${step.field} ${step.op} ${step.value} → ${ok}`;
      const branch = ok ? (step.then || []) : (step.else || []);
      const nested = await runSteps(branch, ctx);
      return { ...base, nested };
    }
    if (step.type === 'say') {
      const text = fillTemplate(step.text, ctx);
      if (ctx.dryRun) { base.status = 'skipped'; base.detail = `试运行：${text}`; return base; }
      const r = await sendSay(ctx.device, text);
      const ok = okOf(r);
      base.status = ok ? 'ok' : 'error';
      base.detail = ok ? '已下发播报' : errOf(r);
      return base;
    }
    if (step.type === 'action') {
      if (ctx.dryRun) { base.status = 'skipped'; base.detail = `试运行：动作 ${step.actionId}`; return base; }
      const r = await sendAction(ctx.device, step);
      const ok = okOf(r);
      base.status = ok ? 'ok' : 'error';
      base.detail = ok ? `动作 ${step.actionId} 已下发` : errOf(r);
      return base;
    }
    if (step.type === 'expression') {
      if (ctx.dryRun) { base.status = 'skipped'; base.detail = `试运行：表情 ${step.expressionKey || step.name || ''}`; return base; }
      if (ctx.device.protocol === 'aicontrol') { base.status = 'error'; base.detail = 'AIControl 暂不支持内置表情指令'; return base; }
      const key = step.expressionKey || step.name;
      if (!key) { base.status = 'error'; base.detail = '表情 key 为空'; return base; }
      const r = await hub.command(ctx.device.sn, 'expression', { name: key });
      const ok = okOf(r);
      base.status = ok ? 'ok' : 'error';
      base.detail = ok ? `表情 ${key} 已下发` : errOf(r);
      return base;
    }
    if (step.type === 'audio') {
      if (ctx.dryRun) { base.status = 'skipped'; base.detail = `试运行：音频 ${step.title || step.audioId || ''}`; return base; }
      if (ctx.device.protocol === 'aicontrol') { base.status = 'error'; base.detail = 'AIControl 暂不支持音频播放'; return base; }
      const asset = step.audioId ? db.get('SELECT * FROM audio_assets WHERE id = ?', Number(step.audioId)) : null;
      const file = step.fileName || (asset && asset.file_name);
      if (!file) { base.status = 'error'; base.detail = '音频资源不存在'; return base; }
      const r = await hub.command(ctx.device.sn, 'play-audio', { file, volume: step.volume || 0.7 });
      const ok = okOf(r);
      base.status = ok ? 'ok' : 'error';
      base.detail = ok ? `音频 ${asset ? asset.title : file} 已下发` : errOf(r);
      return base;
    }
    if (step.type === 'wait') {
      const ms = Math.max(0, Math.min(5000, Number(step.ms) || 0));
      if (!ctx.dryRun) await new Promise((resolve) => setTimeout(resolve, ms));
      base.detail = `等待 ${ms}ms`;
      return base;
    }
    if (step.type === 'screen') {
      base.status = 'skipped';
      base.detail = `屏幕/灯光：${step.ui || 'ui'} ${step.text || ''}（端侧能力未接入控制面）`;
      return base;
    }
    if (step.type === 'skill') {
      const skillArgs = fillTemplate(step.args || {}, ctx);
      if (ctx.dryRun) { base.status = 'skipped'; base.detail = `试运行：技能 ${step.code}`; return base; }
      if (ctx.device.protocol === 'aicontrol') { base.status = 'skipped'; base.detail = 'AIControl 暂不支持技能执行器'; return base; }
      const r = await hub.request('/skill/run', { method: 'POST', timeout: 30000, body: { deviceSn: ctx.device.sn, code: step.code, args: skillArgs } });
      base.status = r.ok ? 'ok' : 'error';
      base.detail = r.ok ? `技能 ${step.code} 已执行` : (r.data && r.data.error || '技能失败');
      return base;
    }
    if (step.type === 'llm') {
      const prompt = fillTemplate(step.prompt || ctx.event.text || '你好', ctx);
      if (ctx.dryRun) { base.status = 'skipped'; base.detail = `试运行：LLM ${prompt}`; return base; }
      if (ctx.device.protocol === 'aicontrol') {
        const r = await aicontrol.request('/admin/api/test-chat', { method: 'POST', timeout: 90000, body: { mac: ctx.device.sn, text: String(prompt) } });
        base.status = r.ok ? 'ok' : 'error';
        base.detail = r.ok ? `模型回复：${String((r.data && r.data.reply) || '').slice(0, 160)}` : '模型调用失败';
      } else {
        const r = await hub.turn(ctx.device.sn, String(prompt), { speak: false });
        base.status = r.ok ? 'ok' : 'error';
        base.detail = r.ok ? `模型回复：${String((r.data && r.data.reply) || '').slice(0, 160)}` : '模型调用失败';
      }
      return base;
    }
    if (step.type === 'handoff') {
      if (ctx.dryRun) { base.status = 'skipped'; base.detail = `试运行：转人工 ${step.reason || ''}`; return base; }
      const r = db.run('INSERT INTO handoffs (device_id, person_key, reason, summary, status, created_at) VALUES (?,?,?,?,?,?)',
        ctx.device ? ctx.device.id : null, String(ctx.event.personKey || '默认'), String(fillTemplate(step.reason || '能力编排转人工', ctx)).slice(0, 200),
        String(ctx.event.summary || ctx.event.text || '').slice(0, 500), 'pending', now());
      base.detail = `已创建转人工工单 #${Number(r.lastInsertRowid)}`;
      return base;
    }
    if (step.type === 'alarm') {
      if (ctx.dryRun) { base.status = 'skipped'; base.detail = `试运行：告警 ${step.severity || 'warning'} ${step.message || ''}`; return base; }
      const r = db.run('INSERT INTO alerts (type, severity, device_id, message, status, payload, created_at) VALUES (?,?,?,?,?,?,?)',
        'orchestration', String(step.severity || 'warning'), ctx.device ? ctx.device.id : null,
        String(step.message || '能力编排告警').slice(0, 500), 'open', toJson({ orchestration: ctx.orch.code, event: ctx.event }), now());
      base.detail = `已创建告警 #${Number(r.lastInsertRowid)}`;
      return base;
    }
    if (step.type === 'memory') {
      if (!step.consented) { base.status = 'skipped'; base.detail = '记忆写入需要当事人授权'; return base; }
      db.run('INSERT INTO memories (device_id, person_key, kind, text, source, consented, revoked, created_at) VALUES (?,?,?,?,?,?,?,?)',
        ctx.device ? ctx.device.id : null, String(step.personKey || ctx.event.personKey || '默认'), 'episodic',
        String(step.text || '').slice(0, 500), 'orchestration', 1, 0, now());
      base.detail = '已写入授权记忆';
      return base;
    }
    if (step.type === 'end') return { ...base, stop: true };
    base.status = 'skipped';
    base.detail = `未知节点类型 ${step.type}`;
    return base;
  } catch (e) {
    return { ...base, status: 'error', detail: e.message };
  } finally {
    base.latencyMs = Date.now() - started;
  }
}

async function runSteps(steps, ctx) {
  const trace = [];
  for (const step of steps || []) {
    const r = await runStep(step, ctx);
    trace.push(r);
    if (r.stop) break;
  }
  return trace;
}

async function runTimeline(orch, ctx) {
  const cues = [...((orch.timeline && orch.timeline.cues) || [])].sort((a, b) => Number(a.t) - Number(b.t));
  const trace = [];
  let last = 0;
  for (const cue of cues) {
    const delta = Math.max(0, Math.min(5000, Number(cue.t) - last));
    if (!ctx.dryRun && delta) await new Promise((resolve) => setTimeout(resolve, delta));
    last = Number(cue.t);
    const step = cue.type === 'action'
      ? { type: 'action', actionId: cue.actionId, actionType: 'builtin' }
      : { type: cue.type, text: cue.text, ui: cue.type };
    const r = await runStep(step, ctx);
    r.t = cue.t;
    r.group = cue.group;
    trace.push(r);
    if (ctx.dryRun && trace.length > 50) break;
  }
  return trace;
}

async function execute(orch, opts) {
  const device = opts.device;
  const event = opts.event || {};
  const dryRun = !!opts.dryRun;
  if (!orch) return { ok: false, error: '编排不存在' };
  if (orch.status !== 'published' && !opts.allowDraft) return { ok: false, error: '编排尚未发布' };
  if (!device) return { ok: false, error: '设备不存在' };
  const started = Date.now();
  const ctx = {
    orch, device, event, dryRun,
    input: { ...event, crisis: event.crisis !== undefined ? event.crisis : CRISIS_WORDS.some((w) => String(event.text || '').includes(w)) },
    now: new Date().toISOString(),
    deviceState: stateOf(device.id),
  };
  const trace = orch.type === 'timeline' ? await runTimeline(orch, ctx) : await runSteps(orch.steps, ctx);
  const flat = [];
  const flatten = (list) => {
    for (const item of list || []) {
      flat.push(item);
      if (item.nested) flatten(item.nested);
    }
  };
  flatten(trace);
  const errors = flat.filter((x) => x.status === 'error');
  const status = errors.length ? (flat.some((x) => x.status === 'ok') ? 'partial' : 'error') : 'success';
  const latencyMs = Date.now() - started;
  const r = db.run('INSERT INTO orchestration_runs (orchestration_id, version, device_id, trigger_type, input, status, trace, error, latency_ms, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    orch.id, orch.version, device.id, opts.triggerType || event.type || 'manual', toJson(event), status, toJson(trace),
    errors.map((e) => e.detail).join('; ').slice(0, 500), latencyMs, now());
  if (!dryRun && opts.recordCooldown !== false) markCooldown(orch, device.id);
  return { ok: status !== 'error', status, runId: Number(r.lastInsertRowid), trace, latencyMs, error: errors[0] && errors[0].detail };
}

module.exports = {
  dto, getById, getByCode, listAll, listPublished, matchEvent, triggerMatches,
  inTimeWindow, cooldownActive, markCooldown, execute, compare, CRISIS_WORDS,
};
