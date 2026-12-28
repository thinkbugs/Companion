'use strict';

const crypto = require('crypto');
const db = require('./db');
const { now, parseJson, toJson, randomToken, clampInt } = require('./util');

const MODES = ['none', 'gateway', 'agent'];
const AGENT_ONLINE_MS = Number(process.env.TELEPHONY_AGENT_ONLINE_MS) || 15000;
const AGENT_CLAIM_TTL_MS = Number(process.env.TELEPHONY_AGENT_CLAIM_TTL_MS) || 30000;
const CALL_EVENTS = new Set(['dialing', 'ringing', 'connected', 'ended', 'failed', 'rejected', 'hangup']);
const EVENT_STATUS = {
  dialing: 'dialing', ringing: 'ringing', connected: 'connected',
  ended: 'ended', hangup: 'ended', failed: 'failed', rejected: 'rejected',
  cancelled: 'cancelled',
};
const TERMINAL_CALL = new Set(['ended', 'failed', 'rejected', 'cancelled']);
const CALL_MODES = ['human', 'ai', 'emergency'];
const EMERGENCY_TRIGGERS = ['voice', 'fall', 'button', 'admin', 'test'];
const EMERGENCY_EVENTS = new Set(['detected', 'countdown', 'cancelled', 'dialing', 'connected', 'ended', 'failed', 'escalated', 'completed']);
const EMERGENCY_STATUS = {
  detected: 'detected', countdown: 'countdown', cancelled: 'cancelled', dialing: 'dialing',
  connected: 'connected', ended: 'ended', failed: 'failed', escalated: 'escalated', completed: 'completed',
};
const EMERGENCY_CLOSED = new Set(['cancelled', 'completed']);
const EMERGENCY_TRIGGER_LABELS = { voice: '语音求助', fall: '检测到摔倒', button: '紧急按键', admin: '后台触发', test: '测试' };
const EMERGENCY_STATUS_LABELS = {
  detected: '已检测', countdown: '倒计时中', cancelled: '已取消', dialing: '拨号中', connected: '已接通',
  ended: '通话结束', failed: '拨打失败', escalated: '升级下一位联系人', completed: '已完成',
};
const EMERGENCY_DEFAULT_SCRIPT_TITLE = '紧急呼叫通知';
const EMERGENCY_DEFAULT_SCRIPT_BODY = '您好，我是{device}的陪伴机器人。检测到{contactName}可能摔倒或需要紧急帮助，请尽快联系或查看。';
const EMERGENCY_DEFAULTS = {
  enabled: true,
  countdownSec: 10,
  callTimeoutSec: 30,
  maxAttemptsPerContact: 1,
  scriptTitle: EMERGENCY_DEFAULT_SCRIPT_TITLE,
  scriptBody: EMERGENCY_DEFAULT_SCRIPT_BODY,
};

function str(v, max = 200) {
  const s = v === undefined || v === null ? '' : String(v);
  return s.trim().slice(0, max);
}

function normalizeCallMode(v) {
  const m = str(v, 20).toLowerCase();
  return CALL_MODES.includes(m) ? m : '';
}

function normalizeTrigger(v) {
  const t = str(v, 20).toLowerCase();
  if (!t) return '';
  return EMERGENCY_TRIGGERS.includes(t) ? t : '';
}

function parseBool(v, fallback = false) {
  if (v === true || v === 1 || v === '1' || v === 'true') return true;
  if (v === false || v === 0 || v === '0' || v === 'false') return false;
  return fallback;
}

function rawSettings() {
  const r = db.kvGet('telephony', {});
  const src = r && typeof r === 'object' && !Array.isArray(r) ? r : {};
  return {
    mode: MODES.includes(src.mode) ? src.mode : 'none',
    gatewayUrl: str(src.gatewayUrl, 500),
    token: typeof src.token === 'string' ? src.token : '',
    agentToken: typeof src.agentToken === 'string' ? src.agentToken : '',
  };
}

function safeSettings(raw = rawSettings()) {
  return {
    mode: raw.mode,
    gatewayUrl: raw.gatewayUrl,
    tokenSet: !!raw.token,
    agentTokenSet: !!raw.agentToken,
  };
}

function writeOnlyValue(v) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!s || /^\*+$/.test(s)) return '';
  return s.slice(0, 500);
}

function updateSettings(patch = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, code: 'invalid_telephony_settings', error: 'telephony 必须为对象' };
  }
  const cur = rawSettings();
  let mode = cur.mode;
  if (patch.mode !== undefined) {
    const m = String(patch.mode || '').trim();
    if (!MODES.includes(m)) return { ok: false, code: 'invalid_telephony_mode', error: 'telephony.mode 必须为 none、gateway 或 agent' };
    mode = m;
  }
  const gatewayUrl = patch.gatewayUrl !== undefined ? str(patch.gatewayUrl, 500) : cur.gatewayUrl;
  let token = cur.token;
  let agentToken = cur.agentToken;
  const newToken = writeOnlyValue(patch.token);
  if (newToken) token = newToken;
  const newAgentToken = writeOnlyValue(patch.agentToken);
  if (newAgentToken) agentToken = newAgentToken;
  const next = { mode, gatewayUrl, token, agentToken };
  db.kvSet('telephony', next);
  return {
    ok: true,
    safe: safeSettings(next),
    changed: {
      mode: mode !== cur.mode,
      gatewayUrl: gatewayUrl !== cur.gatewayUrl,
      gatewayTokenChanged: token !== cur.token,
      agentTokenChanged: agentToken !== cur.agentToken,
    },
  };
}

function generateAgentToken() {
  const cur = rawSettings();
  const token = 'wcta_' + randomToken(24);
  const next = { ...cur, agentToken: token };
  db.kvSet('telephony', next);
  return { token, safe: safeSettings(next) };
}

function intField(v, min, max, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

function emergencySettings() {
  const stored = db.kvGet('call.emergency', {});
  const src = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const countdownSec = intField(src.countdownSec, 0, 120, EMERGENCY_DEFAULTS.countdownSec);
  const callTimeoutSec = intField(src.callTimeoutSec, 5, 300, EMERGENCY_DEFAULTS.callTimeoutSec);
  const maxAttemptsPerContact = intField(src.maxAttemptsPerContact, 1, 5, EMERGENCY_DEFAULTS.maxAttemptsPerContact);
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : EMERGENCY_DEFAULTS.enabled,
    countdownSec: countdownSec === null ? EMERGENCY_DEFAULTS.countdownSec : countdownSec,
    callTimeoutSec: callTimeoutSec === null ? EMERGENCY_DEFAULTS.callTimeoutSec : callTimeoutSec,
    maxAttemptsPerContact: maxAttemptsPerContact === null ? EMERGENCY_DEFAULTS.maxAttemptsPerContact : maxAttemptsPerContact,
    scriptTitle: str(src.scriptTitle, 80) || EMERGENCY_DEFAULT_SCRIPT_TITLE,
    scriptBody: str(src.scriptBody, 500) || EMERGENCY_DEFAULT_SCRIPT_BODY,
  };
}

function updateEmergencySettings(patch = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, status: 400, code: 'invalid_emergency_settings', error: '紧急呼叫配置必须为对象' };
  }
  const cur = emergencySettings();
  const next = { ...cur };
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') return { ok: false, status: 400, code: 'invalid_emergency_enabled', error: 'enabled 必须为布尔值' };
    next.enabled = patch.enabled;
  }
  if (patch.countdownSec !== undefined) {
    const n = intField(patch.countdownSec, 0, 120, null);
    if (n === null) return { ok: false, status: 400, code: 'invalid_countdown_sec', error: 'countdownSec 必须为 0–120 的整数秒' };
    next.countdownSec = n;
  }
  if (patch.callTimeoutSec !== undefined) {
    const n = intField(patch.callTimeoutSec, 5, 300, null);
    if (n === null) return { ok: false, status: 400, code: 'invalid_call_timeout_sec', error: 'callTimeoutSec 必须为 5–300 的整数秒' };
    next.callTimeoutSec = n;
  }
  if (patch.maxAttemptsPerContact !== undefined) {
    const n = intField(patch.maxAttemptsPerContact, 1, 5, null);
    if (n === null) return { ok: false, status: 400, code: 'invalid_max_attempts', error: 'maxAttemptsPerContact 必须为 1–5 的整数' };
    next.maxAttemptsPerContact = n;
  }
  if (patch.scriptTitle !== undefined) {
    const t = str(patch.scriptTitle, 80);
    if (!t) return { ok: false, status: 400, code: 'invalid_script_title', error: 'scriptTitle 必填（1–80 字）' };
    next.scriptTitle = t;
  }
  if (patch.scriptBody !== undefined) {
    const b = str(patch.scriptBody, 500);
    if (!b) return { ok: false, status: 400, code: 'invalid_script_body', error: 'scriptBody 必填（1–500 字）' };
    next.scriptBody = b;
  }
  db.kvSet('call.emergency', next);
  return { ok: true, settings: next, changed: Object.keys(next).filter((k) => next[k] !== cur[k]) };
}

function normalizeEmergencyContacts(input) {
  if (!Array.isArray(input)) {
    return { ok: false, status: 400, code: 'invalid_emergency_contacts', error: '紧急联系人必须为数组' };
  }
  const out = [];
  const numbers = new Set();
  const priorities = new Set();
  for (let i = 0; i < input.length; i += 1) {
    const raw = input[i] && typeof input[i] === 'object' ? input[i] : {};
    const index = i + 1;
    const name = str(raw.name, 40);
    if (!name) return { ok: false, status: 400, code: 'invalid_emergency_name', error: `第 ${index} 个紧急联系人姓名必填（1–40 字）` };
    const number = normalizePhoneNumber(raw.number);
    if (!number) return { ok: false, status: 400, code: 'invalid_emergency_number', error: `第 ${index} 个紧急联系人号码格式不合法（3–24 位数字，可含 + - 空格）` };
    if (numbers.has(number)) return { ok: false, status: 400, code: 'duplicate_emergency_number', error: `紧急联系人号码重复：${number}` };
    numbers.add(number);
    let priority = index;
    if (raw.priority !== undefined && raw.priority !== null && raw.priority !== '') {
      priority = Number(raw.priority);
      if (!Number.isInteger(priority) || priority < 1 || priority > 999) {
        return { ok: false, status: 400, code: 'invalid_emergency_priority', error: `第 ${index} 个紧急联系人优先级必须为 1–999 的整数` };
      }
    }
    if (priorities.has(priority)) {
      return { ok: false, status: 400, code: 'duplicate_emergency_priority', error: `紧急联系人优先级重复：${priority}` };
    }
    priorities.add(priority);
    out.push({
      name,
      number,
      priority,
      relation: str(raw.relation !== undefined ? raw.relation : raw.tag, 60),
      enabled: parseBool(raw.enabled, true),
    });
  }
  out.sort((a, b) => a.priority - b.priority);
  return { ok: true, contacts: out };
}

function emergencyContacts(deviceId, { enabledOnly = false } = {}) {
  const row = db.get('SELECT emergency_contacts FROM call_rules WHERE device_id = ?', Number(deviceId));
  const raw = parseJson(row && row.emergency_contacts, []);
  if (!Array.isArray(raw)) return [];
  const out = [];
  raw.forEach((item, idx) => {
    const c = item && typeof item === 'object' ? item : {};
    const name = str(c.name, 40);
    const number = normalizePhoneNumber(c.number);
    if (!name || !number) return;
    const p = Number(c.priority);
    const priority = Number.isInteger(p) && p >= 1 && p <= 999 ? p : idx + 1;
    const enabled = parseBool(c.enabled, true);
    if (enabledOnly && !enabled) return;
    out.push({ name, number, priority, relation: str(c.relation !== undefined ? c.relation : c.tag, 60), enabled });
  });
  out.sort((a, b) => a.priority - b.priority);
  return out;
}

function saveEmergencyContacts(deviceId, contacts) {
  const did = Number(deviceId);
  if (!did || !db.get('SELECT id FROM devices WHERE id = ? AND deleted = 0', did)) {
    return { ok: false, status: 404, code: 'device_not_found', error: '设备不存在' };
  }
  const norm = normalizeEmergencyContacts(contacts);
  if (!norm.ok) return norm;
  const cur = db.get('SELECT * FROM call_rules WHERE device_id = ?', did);
  const ts = now();
  db.run(
    `INSERT INTO call_rules (device_id, emergency_contacts, whitelist, blacklist, auto_answer, silence_minutes, silence_enabled, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(device_id) DO UPDATE SET emergency_contacts=excluded.emergency_contacts, updated_at=excluded.updated_at`,
    did, toJson(norm.contacts),
    cur ? cur.whitelist : '[]', cur ? cur.blacklist : '[]',
    cur ? cur.auto_answer : 1, cur ? cur.silence_minutes : 0, cur ? cur.silence_enabled : 0,
    cur ? cur.created_at : ts, ts
  );
  return { ok: true, contacts: norm.contacts };
}

function callConfigFor(device) {
  const did = Number(device && device.id);
  const rule = did ? db.get('SELECT * FROM call_rules WHERE device_id = ?', did) : null;
  const whitelist = parseJson(rule && rule.whitelist, []);
  const blacklist = parseJson(rule && rule.blacklist, []);
  const settings = emergencySettings();
  const contacts = did ? emergencyContacts(did, { enabledOnly: true }).map((c) => ({ name: c.name, number: c.number, priority: c.priority, relation: c.relation })) : [];
  const deviceSettings = parseJson(device && device.settings, {});
  return {
    whitelist: Array.isArray(whitelist) ? whitelist : [],
    blacklist: Array.isArray(blacklist) ? blacklist : [],
    fallback_url: str(deviceSettings.fallback_url || deviceSettings.callFallbackUrl, 500),
    contacts,
    emergency: {
      enabled: settings.enabled,
      autoDial: settings.enabled && contacts.length > 0,
      countdownSec: settings.countdownSec,
      callTimeoutSec: settings.callTimeoutSec,
      contacts,
      script: { title: settings.scriptTitle, body: settings.scriptBody },
      scriptTitle: settings.scriptTitle,
      scriptBody: settings.scriptBody,
      retry: { maxAttemptsPerContact: settings.maxAttemptsPerContact },
      maxAttemptsPerContact: settings.maxAttemptsPerContact,
    },
  };
}

function tokenMatches(provided, expected) {
  if (!expected || !provided) return false;
  const a = crypto.createHash('sha256').update(String(provided), 'utf8').digest();
  const b = crypto.createHash('sha256').update(String(expected), 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function bearer(req) {
  const h = String((req && req.headers && req.headers.authorization) || '');
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : '';
}

function verifyAgent(req) {
  const raw = rawSettings();
  if (!raw.agentToken) return { ok: false, code: 'agent_token_not_configured' };
  const provided = bearer(req) || str(req && req.headers && req.headers['x-agent-token'], 500);
  if (!provided || !tokenMatches(provided, raw.agentToken)) return { ok: false, code: 'unauthorized' };
  return { ok: true };
}

function verifyGateway(req) {
  const raw = rawSettings();
  if (!raw.token) return { ok: false, code: 'gateway_token_not_configured' };
  const provided = bearer(req) || str(req && req.headers && req.headers['x-gateway-token'], 500);
  if (!provided || !tokenMatches(provided, raw.token)) return { ok: false, code: 'unauthorized' };
  return { ok: true };
}

function storedAgentStatus() {
  const s = db.kvGet('agent_status', null);
  return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
}

function reclaimStaleJobs() {
  const cutoff = now() - AGENT_CLAIM_TTL_MS;
  const r = db.run(
    "UPDATE telephony_agent_jobs SET status='queued', agent_id=NULL, claimed_at=NULL WHERE status='claimed' AND claimed_at IS NOT NULL AND claimed_at <= ?",
    cutoff
  );
  return Number(r.changes) || 0;
}

function countJobs(status) {
  try {
    const row = db.get('SELECT COUNT(*) AS c FROM telephony_agent_jobs WHERE status = ?', status);
    return Number(row && row.c) || 0;
  } catch {
    return 0;
  }
}

function getAgentStatus() {
  reclaimStaleJobs();
  const s = storedAgentStatus();
  const lastSeen = Number(s.lastSeen) || null;
  const ts = now();
  const online = !!lastSeen && ts - lastSeen <= AGENT_ONLINE_MS;
  return {
    online,
    lastSeen,
    ageMs: lastSeen ? Math.max(0, ts - lastSeen) : null,
    onlineTimeoutMs: AGENT_ONLINE_MS,
    agentId: str(s.agentId, 100),
    adbSerial: str(s.adbSerial, 100),
    adbOk: s.adbOk === true,
    operator: str(s.operator, 100),
    voiceRegistered: s.voiceRegistered === true,
    callState: str(s.callState, 60),
    currentCallId: str(s.currentCallId, 120),
    version: str(s.version, 60),
    pendingJobs: countJobs('queued'),
    claimedJobs: countJobs('claimed'),
  };
}

function heartbeat(body = {}) {
  const agentId = str(body.agentId, 100);
  if (!agentId) return { ok: false, status: 400, code: 'bad_request', error: 'agentId 必填' };
  const ts = now();
  db.kvSet('agent_status', {
    agentId,
    adbSerial: str(body.adbSerial, 100),
    adbOk: body.adbOk === true,
    operator: str(body.operator, 100),
    voiceRegistered: body.voiceRegistered === true,
    callState: str(body.callState, 60),
    currentCallId: str(body.currentCallId, 120),
    version: str(body.version, 60),
    lastSeen: ts,
  });
  reclaimStaleJobs();
  return { ok: true, serverTime: ts, pendingJobs: countJobs('queued') };
}

function claimJobs(agentId, limit = 1) {
  const aid = str(agentId, 100);
  if (!aid) return { ok: false, status: 400, code: 'bad_request', error: 'agentId 必填' };
  const reclaimed = reclaimStaleJobs();
  const n = clampInt(limit, 1, 10, 1);
  const selected = [];
  const ts = now();
  const sqlite = db.db;
  try { if (sqlite && typeof sqlite.exec === 'function') sqlite.exec('BEGIN IMMEDIATE'); } catch { /* best effort */ }
  try {
    const rows = db.all(
      "SELECT j.*, d.sn AS device_sn FROM telephony_agent_jobs j LEFT JOIN devices d ON d.id = j.device_id WHERE j.status = 'queued' ORDER BY j.id ASC LIMIT ?",
      n
    );
    for (const row of rows) {
      const ch = db.run(
        "UPDATE telephony_agent_jobs SET status='claimed', agent_id=?, claimed_at=?, attempts=attempts+1 WHERE id=? AND status='queued'",
        aid, ts, row.id
      );
      if (!Number(ch.changes)) continue;
      selected.push({
        id: row.id,
        callId: row.call_id,
        deviceSn: row.device_sn || '',
        action: row.action,
        number: row.number || '',
        attempts: (Number(row.attempts) || 0) + 1,
      });
    }
    try { if (sqlite && typeof sqlite.exec === 'function') sqlite.exec('COMMIT'); } catch { /* ignore */ }
  } catch (e) {
    try { if (sqlite && typeof sqlite.exec === 'function') sqlite.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
  return { ok: true, jobs: selected, reclaimed };
}

function normalizeEvent(body = {}) {
  const raw = body && (body.event !== undefined ? body.event : body.status);
  const e = str(raw, 40).toLowerCase();
  return CALL_EVENTS.has(e) ? e : '';
}

function numberOf(v, min, max) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

function findCall(idOrCallId) {
  const key = str(idOrCallId, 200);
  if (!key) return null;
  if (/^\d+$/.test(key)) {
    const byId = db.get('SELECT * FROM call_records WHERE id = ?', Number(key));
    if (byId) return byId;
  }
  return db.get('SELECT * FROM call_records WHERE call_id = ? ORDER BY id DESC LIMIT 1', key) || null;
}

function applyCallEvent(call, event, payload = {}) {
  const ts = now();
  const eventStatus = EVENT_STATUS[event] || call.status;
  if (TERMINAL_CALL.has(String(call.status || '')) && !TERMINAL_CALL.has(eventStatus)) return call;
  let targetStatus = eventStatus;
  if (TERMINAL_CALL.has(String(call.status || '')) && !TERMINAL_CALL.has(targetStatus)) targetStatus = call.status;
  if (call.status === 'ending' && ['dialing', 'ringing', 'connected'].includes(event)) targetStatus = 'ending';
  const sets = ['status=?'];
  const vals = [targetStatus];
  if (['dialing', 'ringing', 'connected'].includes(event)) {
    sets.push('started_at=COALESCE(started_at, ?)');
    vals.push(ts);
  }
  const dur = numberOf(payload.durationSec, 0, 86400);
  if (dur !== null) { sets.push('duration_sec=?'); vals.push(Math.round(dur)); }
  const mos = numberOf(payload.mos, 0, 5);
  if (mos !== null) { sets.push('mos=?'); vals.push(Math.round(mos * 100) / 100); }
  const loss = numberOf(payload.packetLoss, 0, 100);
  if (loss !== null) { sets.push('packet_loss=?'); vals.push(Math.round(loss * 100) / 100); }
  const jitter = numberOf(payload.jitterMs, 0, 60000);
  if (jitter !== null) { sets.push('jitter_ms=?'); vals.push(Math.round(jitter)); }
  if (['ended', 'hangup', 'failed', 'rejected', 'cancelled'].includes(event)) {
    sets.push('ended_at=?');
    vals.push(ts);
  }
  const mode = normalizeCallMode(payload.mode);
  if (mode) {
    sets.push('mode=?');
    vals.push(mode);
  }
  const trig = payload.trigger !== undefined && payload.trigger !== null && String(payload.trigger).trim() !== ''
    ? normalizeTrigger(payload.trigger) : '';
  if (trig) { sets.push('trigger=?'); vals.push(trig); }
  let em = null;
  if (payload.emergency !== undefined) em = parseBool(payload.emergency, false) ? 1 : 0;
  else if (mode) em = mode === 'emergency' ? 1 : 0;
  if (em !== null) { sets.push('emergency=?'); vals.push(em); }
  if (payload.aiSpoken !== undefined || payload.ai_spoken !== undefined) {
    sets.push('ai_spoken=?');
    vals.push(parseBool(payload.aiSpoken !== undefined ? payload.aiSpoken : payload.ai_spoken, false) ? 1 : 0);
  }
  if (payload.summary !== undefined) { sets.push('summary=?'); vals.push(str(payload.summary, 500)); }
  if (payload.alertId !== undefined && payload.alertId !== null && payload.alertId !== '') {
    const aid = Number(payload.alertId);
    if (Number.isFinite(aid) && aid > 0) { sets.push('alert_id=?'); vals.push(Math.round(aid)); }
  }
  if (payload.contactPriority !== undefined && payload.contactPriority !== null && payload.contactPriority !== '') {
    const cp = numberOf(payload.contactPriority, 0, 999);
    if (cp !== null) { sets.push('contact_priority=?'); vals.push(Math.round(cp)); }
  }
  vals.push(call.id);
  db.run(`UPDATE call_records SET ${sets.join(', ')} WHERE id = ?`, ...vals);
  return db.get('SELECT * FROM call_records WHERE id = ?', call.id);
}

function markJobsForCallEvent(callId, event, payload = {}) {
  const rows = db.all("SELECT * FROM telephony_agent_jobs WHERE call_id = ? AND status IN ('queued','claimed','done') ORDER BY id", callId);
  const ts = now();
  for (const row of rows) {
    let next = row.status;
    if (row.action === 'dial') {
      if (['failed', 'rejected'].includes(event)) next = row.status === 'done' ? 'done' : 'error';
      else if (['dialing', 'ringing', 'connected', 'ended', 'hangup'].includes(event)) next = 'done';
    } else if (row.action === 'hangup') {
      if (event === 'failed') next = row.status === 'done' ? 'done' : 'error';
      else if (['hangup', 'ended'].includes(event)) next = 'done';
    }
    if (next === row.status && next === 'queued') continue;
    if (row.status === 'done' && next === 'done' && !['connected', 'ended', 'hangup', 'failed', 'rejected'].includes(event)) continue;
    const result = {
      event,
      at: ts,
      ...(payload.durationSec !== undefined ? { durationSec: payload.durationSec } : {}),
      ...(payload.mos !== undefined ? { mos: payload.mos } : {}),
      ...(payload.detail !== undefined ? { detail: str(typeof payload.detail === 'string' ? payload.detail : JSON.stringify(payload.detail), 300) } : {}),
    };
    db.run('UPDATE telephony_agent_jobs SET status=?, completed_at=COALESCE(completed_at, ?), result_json=? WHERE id=?', next, ts, toJson(result), row.id);
  }
}

function recordAgentEvent(body = {}) {
  const agentId = str(body.agentId, 100);
  if (!agentId) return { ok: false, status: 400, code: 'bad_request', error: 'agentId 必填' };
  const callId = str(body.callId, 120);
  if (!callId) return { ok: false, status: 400, code: 'bad_request', error: 'callId 必填' };
  const event = normalizeEvent(body);
  if (!event) return { ok: false, status: 400, code: 'invalid_event', error: 'event 不合法' };
  const call = findCall(callId);
  if (!call) return { ok: false, status: 404, code: 'call_not_found', error: '通话记录不存在' };
  const updated = applyCallEvent(call, event, body);
  markJobsForCallEvent(call.call_id || callId, event, body);
  return {
    ok: true, callId: call.call_id || callId, id: call.id, event,
    status: updated.status, durationSec: updated.duration_sec, mos: updated.mos,
    packetLoss: updated.packet_loss, jitterMs: updated.jitter_ms, endedAt: updated.ended_at,
    agentId, call: updated,
  };
}

function recordGatewayEvent(idOrCallId, body = {}) {
  const event = normalizeEvent(body);
  if (!event) return { ok: false, status: 400, code: 'invalid_event', error: 'event 不合法' };
  const call = findCall(idOrCallId) || (body.callId ? findCall(body.callId) : null);
  if (!call) return { ok: false, status: 404, code: 'call_not_found', error: '通话记录不存在' };
  const updated = applyCallEvent(call, event, body);
  return {
    ok: true, callId: call.call_id || str(idOrCallId, 120), id: call.id, event,
    status: updated.status, durationSec: updated.duration_sec, mos: updated.mos,
    packetLoss: updated.packet_loss, jitterMs: updated.jitter_ms, endedAt: updated.ended_at,
    call: updated,
  };
}

function enqueueJob({ callId, deviceId, action, number }) {
  const existing = db.get('SELECT * FROM telephony_agent_jobs WHERE call_id = ? AND action = ?', callId, action);
  if (existing) {
    if (existing.status === 'error') {
      db.run("UPDATE telephony_agent_jobs SET status='queued', agent_id=NULL, claimed_at=NULL, completed_at=NULL, result_json='{}' WHERE id=?", existing.id);
      return { id: existing.id, existing: true, requeued: true, status: 'queued' };
    }
    return { id: existing.id, existing: true, requeued: false, status: existing.status };
  }
  const r = db.run(
    'INSERT INTO telephony_agent_jobs (call_id, device_id, action, number, status, created_at) VALUES (?,?,?,?,?,?)',
    callId, deviceId || null, action, number || '', 'queued', now()
  );
  return { id: Number(r.lastInsertRowid), existing: false, requeued: false, status: 'queued' };
}

function getJob(jobId) {
  return db.get('SELECT * FROM telephony_agent_jobs WHERE id = ?', Number(jobId)) || null;
}

function normalizePhoneNumber(v) {
  const s = str(v, 24).replace(/\s+/g, ' ');
  return /^[0-9+\-\s]{3,24}$/.test(s) ? s : '';
}

function contactDto(row) {
  if (!row) return null;
  return {
    id: row.id, deviceId: row.device_id, name: row.name, number: row.number,
    relation: row.relation || '', tag: row.relation || '', enabled: !!row.enabled,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function listContacts(deviceId) {
  return db.all('SELECT * FROM call_contacts WHERE device_id = ? ORDER BY enabled DESC, name COLLATE NOCASE, id', Number(deviceId)).map(contactDto);
}

function resolveContacts(deviceId, query = '') {
  const rows = db.all('SELECT * FROM call_contacts WHERE device_id = ? AND enabled = 1 ORDER BY name COLLATE NOCASE, id', Number(deviceId));
  const q = str(query, 60);
  const digits = q.replace(/[^\d+]/g, '');
  const filtered = q
    ? rows.filter((r) => r.name.toLowerCase().includes(q.toLowerCase()) || String(r.number).includes(q) || (digits && String(r.number).replace(/[^\d+]/g, '').includes(digits)))
    : rows;
  return filtered.slice(0, 100).map((r) => ({ name: r.name, number: r.number, tag: r.relation || '' }));
}

function createContact(deviceId, input = {}) {
  const did = Number(deviceId);
  if (!did || !db.get('SELECT id FROM devices WHERE id = ? AND deleted = 0', did)) {
    return { ok: false, status: 404, code: 'device_not_found', error: '设备不存在' };
  }
  const name = str(input.name, 40);
  const number = normalizePhoneNumber(input.number);
  if (!name) return { ok: false, status: 400, code: 'invalid_contact_name', error: '联系人名称必填（1–40 字）' };
  if (!number) return { ok: false, status: 400, code: 'invalid_phone_number', error: '手机号格式不合法（3–24 位数字，可含 + - 空格）' };
  const existing = db.get('SELECT * FROM call_contacts WHERE device_id = ? AND number = ?', did, number);
  if (existing) return { ok: false, status: 409, code: 'contact_exists', error: '该设备已存在相同号码的联系人' };
  const ts = now();
  const relation = str(input.relation !== undefined ? input.relation : input.tag, 60);
  const enabled = input.enabled === false ? 0 : 1;
  const r = db.run('INSERT INTO call_contacts (device_id,name,number,relation,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    did, name, number, relation, enabled, ts, ts);
  return { ok: true, contact: contactDto(db.get('SELECT * FROM call_contacts WHERE id = ?', Number(r.lastInsertRowid))) };
}

function updateContact(id, input = {}) {
  const row = db.get('SELECT * FROM call_contacts WHERE id = ?', Number(id));
  if (!row) return { ok: false, status: 404, code: 'contact_not_found', error: '联系人不存在' };
  const name = input.name !== undefined ? str(input.name, 40) : row.name;
  if (!name) return { ok: false, status: 400, code: 'invalid_contact_name', error: '联系人名称必填（1–40 字）' };
  let number = row.number;
  if (input.number !== undefined) {
    number = normalizePhoneNumber(input.number);
    if (!number) return { ok: false, status: 400, code: 'invalid_phone_number', error: '手机号格式不合法（3–24 位数字，可含 + - 空格）' };
    if (number !== row.number) {
      const dup = db.get('SELECT id FROM call_contacts WHERE device_id = ? AND number = ? AND id <> ?', row.device_id, number, row.id);
      if (dup) return { ok: false, status: 409, code: 'contact_exists', error: '该设备已存在相同号码的联系人' };
    }
  }
  const relation = (input.relation !== undefined || input.tag !== undefined) ? str(input.relation !== undefined ? input.relation : input.tag, 60) : (row.relation || '');
  const enabled = input.enabled !== undefined ? (input.enabled ? 1 : 0) : row.enabled;
  db.run('UPDATE call_contacts SET name=?, number=?, relation=?, enabled=?, updated_at=? WHERE id=?', name, number, relation, enabled, now(), row.id);
  return { ok: true, contact: contactDto(db.get('SELECT * FROM call_contacts WHERE id = ?', row.id)) };
}

function deleteContact(id) {
  const row = db.get('SELECT * FROM call_contacts WHERE id = ?', Number(id));
  if (!row) return { ok: false, status: 404, code: 'contact_not_found', error: '联系人不存在' };
  db.run('DELETE FROM call_contacts WHERE id = ?', row.id);
  return { ok: true, contact: contactDto(row) };
}

function importContactsFromRules(deviceId) {
  const did = Number(deviceId);
  const device = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', did);
  if (!device) return { ok: false, status: 404, code: 'device_not_found', error: '设备不存在' };
  const rule = db.get('SELECT * FROM call_rules WHERE device_id = ?', did);
  const emergency = parseJson(rule && rule.emergency_contacts, []);
  const whitelist = parseJson(rule && rule.whitelist, []);
  const items = [];
  const seen = new Set();
  if (Array.isArray(emergency)) {
    for (const c of emergency) {
      const number = normalizePhoneNumber(c && c.number);
      if (!number || seen.has(number)) continue;
      seen.add(number);
      items.push({ name: str(c && c.name, 40) || number, number, relation: '紧急联系人' });
    }
  }
  if (Array.isArray(whitelist)) {
    for (const raw of whitelist) {
      const number = normalizePhoneNumber(raw);
      if (!number || seen.has(number)) continue;
      seen.add(number);
      items.push({ name: number, number, relation: '白名单' });
    }
  }
  let imported = 0;
  let skipped = 0;
  const ts = now();
  for (const item of items) {
    const exists = db.get('SELECT * FROM call_contacts WHERE device_id = ? AND number = ?', did, item.number);
    if (exists) { skipped += 1; continue; }
    db.run('INSERT INTO call_contacts (device_id,name,number,relation,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      did, item.name, item.number, item.relation, 1, ts, ts);
    imported += 1;
  }
  return { ok: true, imported, skipped, total: items.length, contacts: listContacts(did) };
}

function contactByNumber(deviceId, number) {
  const n = normalizePhoneNumber(number);
  if (!n) return null;
  return db.get('SELECT * FROM call_contacts WHERE device_id = ? AND number = ?', Number(deviceId), n) || null;
}

function callPolicy(deviceId, number) {
  const num = str(number, 24).replace(/\s+/g, ' ').trim();
  if (!normalizePhoneNumber(num)) {
    return { allowed: false, code: 'invalid_number', reason: '号码格式不合法', number: num };
  }
  const rule = db.get('SELECT * FROM call_rules WHERE device_id = ?', Number(deviceId));
  const blacklist = parseJson(rule && rule.blacklist, []);
  if (blacklist.includes(num)) {
    return { allowed: false, code: 'blacklisted', reason: '号码在黑名单中，已拒绝', number: num };
  }
  const whitelist = parseJson(rule && rule.whitelist, []);
  const contacts = parseJson(rule && rule.emergency_contacts, []).map((c) => c && c.number).filter(Boolean);
  const book = db.all('SELECT number FROM call_contacts WHERE device_id = ? AND enabled = 1', Number(deviceId)).map((x) => x.number);
  const allowed = new Set([...whitelist, ...contacts, ...book]);
  if (allowed.size && !allowed.has(num)) {
    return { allowed: false, code: 'not_whitelisted', reason: '号码不在白名单/紧急联系人/联系人簿中，已拒绝', number: num };
  }
  return { allowed: true, code: 'allowed', reason: '允许拨号', number: num };
}

function resolveCallTarget(deviceId, input = {}) {
  const rawNumber = input.number !== undefined && input.number !== null ? String(input.number).trim() : '';
  if (rawNumber) {
    const number = normalizePhoneNumber(rawNumber);
    if (!number) return { ok: false, status: 400, code: 'invalid_phone_number', error: '号码格式不合法' };
    const c = contactByNumber(deviceId, number);
    return { ok: true, name: c ? c.name : '', number, tag: c ? (c.relation || '') : '', contactId: c ? c.id : null, source: c ? 'contact' : 'number' };
  }
  const q = str(input.name !== undefined ? input.name : input.query, 60);
  if (!q) return { ok: false, status: 400, code: 'bad_request', error: 'name 或 number 至少提供一项' };
  const rows = db.all('SELECT * FROM call_contacts WHERE device_id = ? AND enabled = 1 ORDER BY id', Number(deviceId));
  const lower = q.toLowerCase();
  const exact = rows.find((r) => r.name.toLowerCase() === lower);
  if (exact) return { ok: true, name: exact.name, number: exact.number, tag: exact.relation || '', contactId: exact.id, source: 'contact' };
  const partial = rows.filter((r) => r.name.toLowerCase().includes(lower));
  if (partial.length === 1) return { ok: true, name: partial[0].name, number: partial[0].number, tag: partial[0].relation || '', contactId: partial[0].id, source: 'contact' };
  if (partial.length > 1) {
    return {
      ok: false, status: 409, code: 'contact_ambiguous', error: '匹配到多个联系人，请说全名或号码',
      matches: partial.slice(0, 5).map((r) => ({ name: r.name, number: r.number, tag: r.relation || '' })),
    };
  }
  return { ok: false, status: 404, code: 'contact_not_found', error: `联系人中没有找到“${q}”` };
}

function recordRobotEvent(device, body = {}) {
  const deviceId = device ? Number(device.id) : 0;
  if (!deviceId) return { ok: false, status: 404, code: 'device_not_found', error: '设备不存在' };
  const event = normalizeEvent(body);
  if (!event) return { ok: false, status: 400, code: 'invalid_event', error: 'event 不合法' };
  let modeProvided = '';
  if (body.mode !== undefined && body.mode !== null && String(body.mode).trim() !== '') {
    modeProvided = normalizeCallMode(body.mode);
    if (!modeProvided) return { ok: false, status: 400, code: 'invalid_mode', error: 'mode 必须为 human、ai 或 emergency' };
  }
  let triggerProvided = '';
  if (body.trigger !== undefined && body.trigger !== null && String(body.trigger).trim() !== '') {
    triggerProvided = normalizeTrigger(body.trigger);
    if (!triggerProvided) return { ok: false, status: 400, code: 'invalid_trigger', error: 'trigger 必须为 voice、fall、button、admin 或 test' };
  }
  const number = str(body.number, 24).replace(/\s+/g, ' ').trim();
  const name = str(body.name, 60);
  const sourceRaw = str(body.source, 20).toLowerCase();
  const source = ['robot', 'agent', 'gateway'].includes(sourceRaw) ? sourceRaw : 'robot';
  let callId = str(body.callId || body.call_id, 120);
  let call = callId ? findCall(callId) : null;
  if (!call) {
    callId = callId || `R-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const ts = now();
    const mode = modeProvided || 'human';
    const emergency = body.emergency !== undefined ? (parseBool(body.emergency, false) ? 1 : 0) : (mode === 'emergency' ? 1 : 0);
    const aiSpoken = parseBool(body.aiSpoken !== undefined ? body.aiSpoken : body.ai_spoken, false) ? 1 : 0;
    const cp = numberOf(body.contactPriority !== undefined ? body.contactPriority : body.contact_priority, 0, 999);
    db.run(
      `INSERT INTO call_records (device_id,direction,peer_number,peer_name,type,status,source,call_id,started_at,created_at,mode,trigger,emergency,summary,ai_spoken,contact_priority)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      deviceId, 'outbound', number, name, '4g', EVENT_STATUS[event] || 'dialing', source, callId, ts, ts,
      mode, triggerProvided || null, emergency, str(body.summary, 500), aiSpoken, cp === null ? 0 : Math.round(cp)
    );
    call = findCall(callId);
  }
  const payload = Object.assign({}, body || {});
  if (modeProvided) payload.mode = modeProvided;
  if (triggerProvided) payload.trigger = triggerProvided;
  if (body.emergency !== undefined) payload.emergency = parseBool(body.emergency, false);
  const updated = applyCallEvent(call, event, payload);
  markJobsForCallEvent(call.call_id || callId, event, body || {});
  return {
    ok: true, callId: call.call_id || callId, id: call.id, event,
    status: updated.status, durationSec: updated.duration_sec, mos: updated.mos,
    packetLoss: updated.packet_loss, jitterMs: updated.jitter_ms, endedAt: updated.ended_at,
    source: call.source || source, name: updated.peer_name || name, number: updated.peer_number || number,
    mode: updated.mode || 'human', trigger: updated.trigger || null, emergency: !!updated.emergency,
    aiSpoken: !!updated.ai_spoken, summary: updated.summary || '', contactPriority: updated.contact_priority || 0,
    call: updated,
  };
}

function emergencyDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    deviceId: row.device_id,
    orgId: row.org_id || null,
    trigger: row.trigger,
    mode: row.mode,
    status: row.status,
    contact: row.contact_name || row.contact_number ? {
      name: row.contact_name || '', number: row.contact_number || '', priority: row.contact_priority || 0,
    } : null,
    callId: row.call_id || '',
    callRecordId: row.call_record_id || null,
    alertId: row.alert_id || null,
    familyMessageId: row.family_message_id || null,
    attempt: row.attempt || 0,
    contactsTried: parseJson(row.contacts_tried, []),
    durationSec: row.duration_sec || 0,
    summary: row.summary || '',
    reason: row.reason || '',
    aiSpoken: !!row.ai_spoken,
    detail: parseJson(row.detail_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at || null,
  };
}

function emergencyRecipients(device) {
  const map = new Map();
  const members = db.all(
    `SELECT m.user_id, m.relation FROM app_device_members m JOIN app_users u ON u.id = m.user_id
     WHERE m.device_id = ? AND m.relation IN ('owner','family') AND (m.expires_at IS NULL OR m.expires_at > ?) AND u.status = 'active'
     ORDER BY m.id`, device.id, now()
  );
  for (const m of members) if (!map.has(Number(m.user_id))) map.set(Number(m.user_id), m.relation);
  if (device.owner_app_user_id) {
    const owner = db.get("SELECT id FROM app_users WHERE id = ? AND status = 'active'", Number(device.owner_app_user_id));
    if (owner && !map.has(Number(owner.id))) map.set(Number(owner.id), 'owner');
  }
  if (device.org_id) {
    const staff = db.all("SELECT id FROM app_users WHERE role = 'staff' AND org_id = ? AND status = 'active' ORDER BY id", Number(device.org_id));
    for (const s of staff) if (!map.has(Number(s.id))) map.set(Number(s.id), 'staff');
  }
  return [...map.entries()].map(([userId, relation]) => ({ userId, relation }));
}

function emergencySummaryText(row) {
  const parts = [
    EMERGENCY_TRIGGER_LABELS[row.trigger] || row.trigger,
    row.mode === 'human' ? '人工模式' : 'AI 语音模式',
    EMERGENCY_STATUS_LABELS[row.status] || row.status,
  ];
  if (row.contact_name || row.contact_number) parts.push(`联系人 ${row.contact_name || row.contact_number}`);
  if (row.attempt) parts.push(`尝试 ${row.attempt} 次`);
  if (row.duration_sec) parts.push(`通话 ${row.duration_sec} 秒`);
  if (row.reason) parts.push(`原因：${row.reason}`);
  return parts.join('，').slice(0, 500);
}

function syncEmergencyAlert(device, row, event) {
  const label = EMERGENCY_TRIGGER_LABELS[row.trigger] || row.trigger;
  const statusLabel = EMERGENCY_STATUS_LABELS[row.status] || row.status;
  const contactLabel = row.contact_name || row.contact_number ? ` · ${row.contact_name || row.contact_number}` : '';
  const message = `紧急呼叫：${device.name} ${label}（${row.mode === 'human' ? '人工' : 'AI'}）· ${statusLabel}${contactLabel}${row.summary ? ` · ${row.summary}` : ''}`.slice(0, 500);
  const payload = {
    emergencyId: row.id, trigger: row.trigger, mode: row.mode, status: row.status,
    contactName: row.contact_name || '', contactNumber: row.contact_number || '',
    contactPriority: row.contact_priority || 0, callId: row.call_id || '',
    attempt: row.attempt || 0, contactsTried: parseJson(row.contacts_tried, []),
    durationSec: row.duration_sec || 0, summary: row.summary || '', reason: row.reason || '',
    triggerLabel: label, statusLabel,
  };
  const ts = now();
  if (!row.alert_id) {
    const r = db.run(
      'INSERT INTO alerts (type, severity, device_id, message, status, payload, created_at) VALUES (?,?,?,?,?,?,?)',
      'emergency_call', 'critical', device.id, message, 'open', toJson(payload), ts
    );
    return Number(r.lastInsertRowid);
  }
  if (event === 'cancelled') {
    db.run("UPDATE alerts SET status = 'resolved', resolved_at = COALESCE(resolved_at, ?), message = ?, payload = ? WHERE id = ?",
      ts, message, toJson(payload), row.alert_id);
  } else {
    db.run('UPDATE alerts SET message = ?, payload = ? WHERE id = ?', message, toJson(payload), row.alert_id);
  }
  return row.alert_id;
}

function syncEmergencyNotifications(device, emergencyId, alertId) {
  const row = db.get('SELECT * FROM emergency_calls WHERE id = ?', emergencyId);
  if (!row) return { created: 0, familyMessageId: null };
  const title = `紧急呼叫：${device.name}`;
  const label = EMERGENCY_TRIGGER_LABELS[row.trigger] || row.trigger;
  const statusLabel = EMERGENCY_STATUS_LABELS[row.status] || row.status;
  const contactLabel = row.contact_name || row.contact_number ? `，联系人：${row.contact_name || row.contact_number}` : '';
  const bodyText = `${label}触发，${row.mode === 'human' ? '人工' : 'AI 语音'}模式，状态：${statusLabel}${contactLabel}${row.summary ? `。${row.summary}` : ''}`.slice(0, 500);
  const payload = {
    emergencyId: row.id, alertId: alertId || row.alert_id || null, trigger: row.trigger, mode: row.mode,
    status: row.status, contactName: row.contact_name || '', contactNumber: row.contact_number || '',
    attempt: row.attempt || 0, durationSec: row.duration_sec || 0, summary: row.summary || '', reason: row.reason || '',
  };
  const existing = db.all("SELECT id FROM app_notifications WHERE type = 'emergency_call' AND related_type = 'emergency_call' AND related_id = ?", row.id);
  let created = 0;
  const ts = now();
  if (!existing.length) {
    for (const r of emergencyRecipients(device)) {
      db.run(
        'INSERT INTO app_notifications (app_user_id, device_id, org_id, type, title, body, payload, related_type, related_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        r.userId, device.id, device.org_id || null, 'emergency_call', title, bodyText, toJson(payload), 'emergency_call', row.id, ts
      );
      created += 1;
    }
  } else {
    db.run("UPDATE app_notifications SET title = ?, body = ?, payload = ? WHERE type = 'emergency_call' AND related_type = 'emergency_call' AND related_id = ?",
      title, bodyText, toJson(payload), row.id);
  }
  let familyMessageId = row.family_message_id || 0;
  const familyText = `${title}：${bodyText}`.slice(0, 500);
  if (!familyMessageId) {
    const fm = db.run(
      `INSERT INTO family_messages (device_id, org_id, from_user_id, from_name, to_name, text, audio_file, audio_format, status, parent_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      device.id, device.org_id || null, null, '紧急呼叫', '', familyText, '', '', 'done', null, ts
    );
    familyMessageId = Number(fm.lastInsertRowid);
    db.run('UPDATE emergency_calls SET family_message_id = ? WHERE id = ?', familyMessageId, row.id);
  } else {
    db.run('UPDATE family_messages SET text = ? WHERE id = ?', familyText, familyMessageId);
  }
  db.run('INSERT INTO app_events (app_user_id, device_id, org_id, type, payload, created_at) VALUES (?,?,?,?,?,?)',
    null, device.id, device.org_id || null, 'call.emergency', toJson(payload), ts);
  return { created, familyMessageId };
}

function recordEmergencyEvent(device, body = {}) {
  const deviceId = device ? Number(device.id) : 0;
  if (!deviceId) return { ok: false, status: 404, code: 'device_not_found', error: '设备不存在' };
  const rawEvent = str(body.event, 40).toLowerCase();
  if (!EMERGENCY_EVENTS.has(rawEvent)) {
    return { ok: false, status: 400, code: 'invalid_event', error: 'event 必须为 detected/countdown/cancelled/dialing/connected/ended/failed/escalated/completed' };
  }
  let trigger = '';
  if (body.trigger !== undefined && body.trigger !== null && String(body.trigger).trim() !== '') {
    trigger = normalizeTrigger(body.trigger);
    if (!trigger) return { ok: false, status: 400, code: 'invalid_trigger', error: 'trigger 必须为 fall、voice、button、admin 或 test' };
  }
  let mode = '';
  if (body.mode !== undefined && body.mode !== null && String(body.mode).trim() !== '') {
    mode = str(body.mode, 20).toLowerCase();
    if (!['ai', 'human'].includes(mode)) return { ok: false, status: 400, code: 'invalid_mode', error: 'mode 必须为 ai 或 human' };
  }
  let contact = null;
  if (body.contact !== undefined && body.contact !== null) {
    if (typeof body.contact !== 'object' || Array.isArray(body.contact)) {
      return { ok: false, status: 400, code: 'invalid_contact', error: 'contact 必须为对象' };
    }
    const cName = str(body.contact.name, 40);
    const rawNumber = body.contact.number !== undefined ? body.contact.number : body.contact.phone;
    let cNumber = '';
    if (rawNumber !== undefined && rawNumber !== null && String(rawNumber).trim() !== '') {
      cNumber = normalizePhoneNumber(rawNumber);
      if (!cNumber) return { ok: false, status: 400, code: 'invalid_phone_number', error: '联系人号码格式不合法（3–24 位数字，可含 + - 空格）' };
    }
    let cPriority = 0;
    if (body.contact.priority !== undefined && body.contact.priority !== null && body.contact.priority !== '') {
      const p = Number(body.contact.priority);
      if (!Number.isInteger(p) || p < 1 || p > 999) return { ok: false, status: 400, code: 'invalid_priority', error: '联系人优先级必须为 1–999 的整数' };
      cPriority = p;
    }
    if (cName || cNumber) contact = { name: cName, number: cNumber, priority: cPriority };
  }
  const callIdRaw = str(body.callId || body.call_id, 120);
  const contactsTriedInput = Array.isArray(body.contactsTried) ? body.contactsTried : null;
  const attemptInput = body.attempt !== undefined ? body.attempt : body.attempts;
  let durationInput = null;
  if (body.durationSec !== undefined && body.durationSec !== null && body.durationSec !== '') {
    const d = Number(body.durationSec);
    if (!Number.isFinite(d) || d < 0 || d > 86400) return { ok: false, status: 400, code: 'invalid_duration', error: 'durationSec 必须为 0–86400 的秒数' };
    durationInput = Math.round(d);
  }

  let row = null;
  if (body.emergencyId !== undefined && body.emergencyId !== null && body.emergencyId !== '') {
    row = db.get('SELECT * FROM emergency_calls WHERE id = ? AND device_id = ?', Number(body.emergencyId), deviceId);
    if (!row) return { ok: false, status: 404, code: 'emergency_not_found', error: '紧急事件不存在' };
  } else if (body.alertId !== undefined && body.alertId !== null && body.alertId !== '') {
    row = db.get('SELECT * FROM emergency_calls WHERE alert_id = ? AND device_id = ? ORDER BY id DESC LIMIT 1', Number(body.alertId), deviceId);
    if (!row) return { ok: false, status: 404, code: 'emergency_not_found', error: '紧急事件不存在' };
  } else if (rawEvent !== 'detected') {
    if (callIdRaw) row = db.get('SELECT * FROM emergency_calls WHERE device_id = ? AND call_id = ? ORDER BY id DESC LIMIT 1', deviceId, callIdRaw);
    if (!row) row = db.get("SELECT * FROM emergency_calls WHERE device_id = ? AND status NOT IN ('cancelled','completed') ORDER BY id DESC LIMIT 1", deviceId);
    if (!row && rawEvent !== 'dialing') return { ok: false, status: 404, code: 'emergency_not_found', error: '紧急事件不存在，请先上报 detected' };
  }
  if (row && EMERGENCY_CLOSED.has(row.status) && rawEvent !== row.status) {
    return { ok: false, status: 409, code: 'emergency_closed', error: '紧急事件已结束，不能再更新' };
  }
  const ts = now();
  const status = EMERGENCY_STATUS[rawEvent];
  if (!row) {
    const initialTrigger = trigger || 'fall';
    const initialMode = mode || 'ai';
    const r = db.run(
      `INSERT INTO emergency_calls (device_id, org_id, trigger, mode, status, contact_name, contact_number, contact_priority, call_id, attempt, contacts_tried, duration_sec, summary, detail_json, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      deviceId, device.org_id || null, initialTrigger, initialMode, status,
      contact ? contact.name : '', contact ? contact.number : '', contact ? contact.priority : 0,
      callIdRaw, 0, '[]', 0, str(body.summary, 500), toJson(body.detail !== undefined ? { detail: body.detail, message: body.message || '' } : (body.message ? { message: body.message } : {})), ts, ts
    );
    row = db.get('SELECT * FROM emergency_calls WHERE id = ?', Number(r.lastInsertRowid));
  }
  const next = { ...row };
  if (trigger) next.trigger = trigger;
  if (mode) next.mode = mode;
  next.status = status;
  if (contact) {
    if (contact.name) next.contact_name = contact.name;
    if (contact.number) next.contact_number = contact.number;
    if (contact.priority) next.contact_priority = contact.priority;
  }
  const prevCallId = row.call_id || '';
  let callIdKey = callIdRaw || prevCallId;
  if (rawEvent === 'dialing' && !callIdKey) {
    callIdKey = `E-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  }
  if (callIdRaw) next.call_id = callIdRaw;
  else if (rawEvent === 'dialing' && callIdKey) next.call_id = callIdKey;
  const newAttemptCall = rawEvent === 'dialing' && (!callIdRaw || callIdRaw !== prevCallId || (contact && contact.number && contact.number !== row.contact_number) || !row.attempt);
  if (attemptInput !== undefined && attemptInput !== null && attemptInput !== '') {
    const a = Number(attemptInput);
    if (!Number.isInteger(a) || a < 0 || a > 999) return { ok: false, status: 400, code: 'invalid_attempt', error: 'attempt 必须为 0–999 的整数' };
    next.attempt = a;
  } else if (newAttemptCall) {
    next.attempt = (Number(row.attempt) || 0) + 1;
  }
  let tried = parseJson(row.contacts_tried, []);
  if (!Array.isArray(tried)) tried = [];
  if (contactsTriedInput) {
    tried = contactsTriedInput.slice(0, 50).map((c) => ({
      name: str(c && c.name, 40), number: normalizePhoneNumber(c && c.number) || str(c && c.number, 24),
      priority: Number(c && c.priority) > 0 ? Number(c.priority) : 0,
    })).filter((c) => c.name || c.number);
  } else if (contact && contact.number && ['dialing', 'failed', 'escalated'].includes(rawEvent)) {
    const idx = tried.findIndex((c) => c && c.number === contact.number);
    const item = { name: contact.name || '', number: contact.number, priority: contact.priority || next.contact_priority || 0 };
    if (idx >= 0) tried[idx] = item; else tried.push(item);
  }
  next.contacts_tried = toJson(tried.slice(-50));
  if (durationInput !== null) next.duration_sec = durationInput;
  if (body.aiSpoken !== undefined || body.ai_spoken !== undefined) {
    next.ai_spoken = parseBool(body.aiSpoken !== undefined ? body.aiSpoken : body.ai_spoken, false) ? 1 : 0;
  }
  if (body.reason !== undefined) next.reason = str(body.reason, 300);
  if (body.detail !== undefined || body.message !== undefined) {
    next.detail_json = toJson({ detail: body.detail !== undefined ? body.detail : parseJson(row.detail_json, {}).detail, message: str(body.message, 500) });
  }
  if (['completed', 'ended', 'cancelled'].includes(rawEvent)) next.ended_at = ts;
  const summaryProvided = body.summary !== undefined && body.summary !== null && String(body.summary).trim() !== '';
  if (summaryProvided) next.summary = str(body.summary, 500);
  else if (['completed', 'ended', 'cancelled', 'escalated', 'failed'].includes(rawEvent)) next.summary = emergencySummaryText(next);
  db.run(
    `UPDATE emergency_calls SET trigger=?, mode=?, status=?, contact_name=?, contact_number=?, contact_priority=?, call_id=?,
     attempt=?, contacts_tried=?, duration_sec=?, summary=?, reason=?, detail_json=?, ai_spoken=?, updated_at=?, ended_at=? WHERE id=?`,
    next.trigger, next.mode, next.status, next.contact_name || '', next.contact_number || '', next.contact_priority || 0,
    next.call_id || '', next.attempt || 0, next.contacts_tried, next.duration_sec || 0, next.summary || '',
    next.reason || '', next.detail_json || '{}', next.ai_spoken || 0, ts, next.ended_at || null, row.id
  );
  row = db.get('SELECT * FROM emergency_calls WHERE id = ?', row.id);
  const alertId = syncEmergencyAlert(device, row, rawEvent);
  if (!row.alert_id) {
    db.run('UPDATE emergency_calls SET alert_id = ? WHERE id = ?', alertId, row.id);
    row = db.get('SELECT * FROM emergency_calls WHERE id = ?', row.id);
  }
  const notify = syncEmergencyNotifications(device, row.id, alertId);

  // Sync call_records for dial attempts / call outcomes.
  let callRecord = null;
  const callEvent = { dialing: 'dialing', connected: 'connected', ended: 'ended', completed: 'ended', failed: 'failed', escalated: 'failed', cancelled: 'cancelled' }[rawEvent] || '';
  const effNumber = (contact && contact.number) || row.contact_number || '';
  const effName = (contact && contact.name) || row.contact_name || '';
  const effectiveCallId = callIdKey || row.call_id || '';
  if (callEvent && (callIdRaw || (rawEvent === 'dialing' && effectiveCallId) || (callEvent !== 'cancelled' && (effNumber || row.call_id)))) {
    const cid = effectiveCallId || `E-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    let call = findCall(cid);
    const cp = (contact && contact.priority) || next.contact_priority || 0;
    const enriched = {
      ...body,
      mode: 'emergency',
      trigger: row.trigger,
      emergency: true,
      summary: row.summary || '',
      aiSpoken: !!row.ai_spoken,
      alertId: row.alert_id,
      contactPriority: cp,
      ...(durationInput !== null ? { durationSec: durationInput } : {}),
    };
    if (!call) {
      const ts2 = now();
      const r = db.run(
        `INSERT INTO call_records (device_id,direction,peer_number,peer_name,type,status,source,call_id,started_at,created_at,mode,trigger,emergency,summary,ai_spoken,alert_id,contact_priority)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        deviceId, 'outbound', effNumber, effName, '4g', 'dialing', 'robot', cid, ts2, ts2,
        'emergency', row.trigger, 1, row.summary || '', row.ai_spoken ? 1 : 0, row.alert_id || null, Math.round(cp)
      );
      call = findCall(cid) || db.get('SELECT * FROM call_records WHERE id = ?', Number(r.lastInsertRowid));
    }
    callRecord = applyCallEvent(call, callEvent, enriched);
    db.run('UPDATE emergency_calls SET call_id = ?, call_record_id = ? WHERE id = ?', cid, callRecord.id, row.id);
    row = db.get('SELECT * FROM emergency_calls WHERE id = ?', row.id);
  }
  const alert = row.alert_id ? db.get('SELECT * FROM alerts WHERE id = ?', row.alert_id) : null;
  if (alert) alert.payload = parseJson(alert.payload, {});
  return {
    ok: true,
    event: rawEvent,
    alertId: row.alert_id,
    emergencyId: row.id,
    callId: row.call_id || callIdRaw || '',
    status: row.status,
    data: {
      alertId: row.alert_id,
      emergencyId: row.id,
      callId: row.call_id || callIdRaw || '',
      status: row.status,
      emergency: emergencyDto(row),
      alert,
      callRecord: callRecord || (row.call_record_id ? db.get('SELECT * FROM call_records WHERE id = ?', row.call_record_id) : null),
      notificationsCreated: notify.created,
      notificationCount: db.get("SELECT COUNT(*) AS c FROM app_notifications WHERE type = 'emergency_call' AND related_type = 'emergency_call' AND related_id = ?", row.id).c,
      familyMessageId: notify.familyMessageId,
    },
  };
}

module.exports = {
  MODES, CALL_EVENTS, AGENT_ONLINE_MS, AGENT_CLAIM_TTL_MS,
  EMERGENCY_TRIGGERS, EMERGENCY_EVENTS, EMERGENCY_DEFAULTS, CALL_MODES,
  rawSettings, safeSettings, updateSettings, generateAgentToken,
  emergencySettings, updateEmergencySettings, normalizeEmergencyContacts,
  emergencyContacts, saveEmergencyContacts, callConfigFor,
  verifyAgent, verifyGateway,
  getAgentStatus, heartbeat, claimJobs, reclaimStaleJobs,
  findCall, applyCallEvent, recordAgentEvent, recordGatewayEvent,
  enqueueJob, getJob, normalizeEvent,
  normalizePhoneNumber, contactDto, listContacts, resolveContacts,
  createContact, updateContact, deleteContact, importContactsFromRules,
  contactByNumber, callPolicy, resolveCallTarget, recordRobotEvent,
  emergencyDto, recordEmergencyEvent,
};
