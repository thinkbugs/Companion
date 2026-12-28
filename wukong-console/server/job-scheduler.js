'use strict';

const crypto = require('crypto');
const db = require('./db');
const jobRuntime = require('./job-runtime');
const { now: currentNow, parseJson } = require('./util');

const ACTIVE_SESSION_STATUSES = ['created', 'planning', 'running', 'waiting_approval', 'paused'];
const DEFAULT_TIMEZONE = 'Asia/Shanghai';
let timer = null;

function normalizeNow(input) {
  if (input instanceof Date) {
    const t = input.getTime();
    return Number.isFinite(t) ? t : currentNow();
  }
  if (input === undefined || input === null || input === '') return currentNow();
  const n = Number(input);
  return Number.isFinite(n) ? n : currentNow();
}

function pad2(n) { return String(n).padStart(2, '0'); }
function validDateStr(s) {
  const v = String(s || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00.000Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
function localDateStr(ms, timezone) {
  const offset = timezoneOffsetMinutes(timezone);
  return new Date(normalizeNow(ms) + offset * 60000).toISOString().slice(0, 10);
}
function negativeError(message) {
  return Object.assign(new Error(message), { code: 'invalid_date' });
}
function normalizeBlockedList(input) {
  const arr = Array.isArray(input) ? input : [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const date = String(typeof item === 'string' ? item : (item && item.date) || '').trim();
    if (!validDateStr(date)) throw negativeError(`日期格式非法（需 YYYY-MM-DD）：${date || '(空)'}`);
    if (seen.has(date)) continue;
    seen.add(date);
    out.push({ date, name: String((item && typeof item === 'object' && item.name) || '').slice(0, 80) });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
function normalizeBlockedSet(input) {
  if (input === undefined || input === null) return new Set();
  const list = Array.isArray(input) ? input : (input instanceof Set ? [...input] : []);
  return new Set(list.map((x) => String(typeof x === 'string' ? x : (x && x.date) || '').trim()).filter(Boolean));
}
function getBlockedDates() {
  try {
    return new Set(db.all('SELECT date FROM job_blocked_dates ORDER BY date').map((r) => r.date));
  } catch {
    return new Set();
  }
}
function listBlockedDates() {
  try {
    return db.all('SELECT date, name, created_at, updated_at FROM job_blocked_dates ORDER BY date')
      .map((r) => ({ date: r.date, name: r.name || '', createdAt: r.created_at, updatedAt: r.updated_at }));
  } catch {
    return [];
  }
}
function replaceBlockedDates(input) {
  const list = normalizeBlockedList(input);
  const ts = currentNow();
  db.run('DELETE FROM job_blocked_dates');
  for (const item of list) {
    db.run('INSERT INTO job_blocked_dates (date, name, created_at, updated_at) VALUES (?,?,?,?)', item.date, item.name, ts, ts);
  }
  return listBlockedDates();
}
function positiveMod(n, m) {
  const mm = Math.max(1, Number(m) || 1);
  return ((Math.trunc(Number(n) || 0) % mm) + mm) % mm;
}

function cronError(message) {
  return Object.assign(new Error(message), { code: 'invalid_cron' });
}

function parseField(expr, min, max, opts = {}) {
  const raw = String(expr === undefined || expr === null ? '' : expr).trim();
  if (!raw) throw cronError('cron 字段为空');
  const maxAllowed = opts.allowSeven ? 7 : max;
  const values = new Set();
  for (const part of raw.split(',')) {
    if (!part) throw cronError(`cron 字段非法：${raw}`);
    const pieces = part.split('/');
    if (pieces.length > 2) throw cronError(`cron 步进非法：${part}`);
    const base = pieces[0];
    let step = 1;
    if (pieces.length === 2) {
      if (!/^\d+$/.test(pieces[1])) throw cronError(`cron 步进非法：${part}`);
      step = Number(pieces[1]);
      if (!Number.isInteger(step) || step <= 0) throw cronError(`cron 步进非法：${part}`);
    }
    let start;
    let end;
    if (base === '*') {
      start = min;
      end = max;
    } else if (base.includes('-')) {
      const m = /^(\d+)-(\d+)$/.exec(base);
      if (!m) throw cronError(`cron 范围非法：${part}`);
      start = Number(m[1]);
      end = Number(m[2]);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > maxAllowed || start > end) {
        throw cronError(`cron 范围越界：${part}`);
      }
    } else {
      if (!/^\d+$/.test(base)) throw cronError(`cron 数值非法：${part}`);
      const v = Number(base);
      if (!Number.isInteger(v) || v < min || v > maxAllowed) throw cronError(`cron 数值越界：${part}`);
      start = v;
      end = pieces.length === 2 ? maxAllowed : v;
    }
    for (let v = start; v <= end; v += step) {
      values.add(opts.allowSeven && v === 7 ? 0 : v);
    }
  }
  if (!values.size) throw cronError(`cron 字段无有效值：${raw}`);
  return [...values].sort((a, b) => a - b);
}

function parseCron(cron) {
  const raw = String(cron === undefined || cron === null ? '' : cron).trim();
  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.length !== 5) throw cronError('cron 必须为 5 段（分 时 日 月 周）');
  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = parts;
  return {
    raw: parts.join(' '),
    minute: parseField(minuteRaw, 0, 59),
    hour: parseField(hourRaw, 0, 23),
    dom: parseField(domRaw, 1, 31),
    month: parseField(monthRaw, 1, 12),
    dow: parseField(dowRaw, 0, 6, { allowSeven: true }),
    domRestricted: domRaw !== '*',
    dowRestricted: dowRaw !== '*',
  };
}

const FIXED_ZONES = {
  'Asia/Shanghai': 480,
  'Asia/Chongqing': 480,
  'Asia/Harbin': 480,
  'Asia/Hong_Kong': 480,
  'Asia/Macau': 480,
  'Asia/Taipei': 480,
  'Asia/Singapore': 480,
  'Asia/Kuala_Lumpur': 480,
  'Asia/Manila': 480,
  'Asia/Tokyo': 540,
  'Asia/Seoul': 540,
  'Asia/Kolkata': 330,
  'Asia/Dubai': 240,
  'Asia/Bangkok': 420,
  'Europe/London': 0,
  'Europe/Moscow': 180,
  'UTC': 0,
  'Etc/UTC': 0,
  'GMT': 0,
  'Z': 0,
};

function timezoneOffsetMinutes(timezone) {
  const tz = String(timezone === undefined || timezone === null || timezone === '' ? DEFAULT_TIMEZONE : timezone).trim();
  if (Object.prototype.hasOwnProperty.call(FIXED_ZONES, tz)) return FIXED_ZONES[tz];
  const m = /^(?:UTC|GMT)?\s*([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(tz);
  if (m) {
    const sign = m[1] === '-' ? -1 : 1;
    const hh = Number(m[2]);
    const mm = m[3] === undefined ? 0 : Number(m[3]);
    if (hh <= 14 && mm <= 59) return sign * (hh * 60 + mm);
  }
  return FIXED_ZONES[DEFAULT_TIMEZONE];
}

function minuteKey(ms, timezone) {
  const n = normalizeNow(ms);
  const offset = timezoneOffsetMinutes(timezone);
  return Math.floor((n + offset * 60000) / 60000);
}

function dayMatches(parsed, dayDate) {
  const domMatch = parsed.dom.includes(dayDate.getUTCDate());
  const dowMatch = parsed.dow.includes(dayDate.getUTCDay());
  if (parsed.domRestricted && parsed.dowRestricted) return domMatch || dowMatch;
  if (parsed.domRestricted) return domMatch;
  if (parsed.dowRestricted) return dowMatch;
  return true;
}

function computeNextRun(cron, timezone = DEFAULT_TIMEZONE, afterMs = currentNow(), blockedDates) {
  const parsed = typeof cron === 'object' && cron ? cron : parseCron(cron);
  const offset = timezoneOffsetMinutes(timezone);
  const after = normalizeNow(afterMs);
  const blocked = normalizeBlockedSet(blockedDates);
  const localAfter = after + offset * 60000;
  const startLocal = (Math.floor(localAfter / 60000) + 1) * 60000;
  const startDate = new Date(startLocal);
  const y0 = startDate.getUTCFullYear();
  const m0 = startDate.getUTCMonth();
  const d0 = startDate.getUTCDate();
  const maxDays = 366 * 8;
  for (let dayOffset = 0; dayOffset <= maxDays; dayOffset += 1) {
    const dayDate = new Date(Date.UTC(y0, m0, d0 + dayOffset));
    if (!parsed.month.includes(dayDate.getUTCMonth() + 1)) continue;
    if (!dayMatches(parsed, dayDate)) continue;
    const y = dayDate.getUTCFullYear();
    const mo = dayDate.getUTCMonth();
    const da = dayDate.getUTCDate();
    if (blocked.size && blocked.has(`${y}-${pad2(mo + 1)}-${pad2(da)}`)) continue;
    for (const hh of parsed.hour) {
      for (const mm of parsed.minute) {
        const local = Date.UTC(y, mo, da, hh, mm, 0, 0);
        if (local < startLocal) continue;
        return local - offset * 60000;
      }
    }
  }
  throw cronError('cron 在 8 年内没有可执行时间');
}

function auditShift(shift, detail) {
  try {
    db.audit({
      actorId: null,
      actorName: 'job-scheduler',
      action: 'job.shift.run',
      target: shift.id,
      detail,
      ip: '',
      ua: 'job-scheduler',
    });
  } catch { /* audit must not break scheduler */ }
}

function getShiftRotation(shiftId) {
  let row = null;
  try { row = db.get('SELECT * FROM job_shift_rotations WHERE shift_id = ?', String(shiftId || '')); } catch { row = null; }
  const raw = row ? parseJson(row.job_codes_json, []) : [];
  const jobCodes = Array.isArray(raw) ? raw.map((x) => String(x || '').trim()).filter(Boolean) : [];
  return {
    configured: !!(row && jobCodes.length),
    jobCodes,
    mode: row && row.mode === 'date' ? 'date' : 'sequence',
    position: row ? Math.max(0, Number(row.position) || 0) : 0,
  };
}

function setShiftRotation(shiftId, input = {}) {
  const rawCodes = Array.isArray(input && input.jobCodes) ? input.jobCodes : [];
  const jobCodes = [...new Set(rawCodes.map((x) => String(x || '').trim()).filter(Boolean))];
  if (!jobCodes.length) {
    db.run('DELETE FROM job_shift_rotations WHERE shift_id = ?', String(shiftId));
    return getShiftRotation(shiftId);
  }
  for (const code of jobCodes) {
    if (!db.get('SELECT id FROM job_definitions WHERE code = ?', code)) {
      throw Object.assign(new Error(`轮换岗位不存在：${code}`), { code: 'rotation_job_not_found' });
    }
  }
  const existing = db.get('SELECT * FROM job_shift_rotations WHERE shift_id = ?', String(shiftId));
  const mode = input && input.mode === 'date' ? 'date' : 'sequence';
  let position = input && input.position !== undefined && Number.isFinite(Number(input.position))
    ? Math.trunc(Number(input.position))
    : (existing ? Number(existing.position) || 0 : 0);
  position = positiveMod(position, jobCodes.length);
  db.run(
    `INSERT INTO job_shift_rotations (shift_id, job_codes_json, mode, position, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(shift_id) DO UPDATE SET job_codes_json = excluded.job_codes_json, mode = excluded.mode, position = excluded.position, updated_at = excluded.updated_at`,
    String(shiftId), JSON.stringify(jobCodes), mode, position, currentNow()
  );
  return getShiftRotation(shiftId);
}

function resolveShiftJob(shift, nowMs) {
  const rotation = getShiftRotation(shift.id);
  if (rotation.configured) {
    const timezone = shift.timezone || DEFAULT_TIMEZONE;
    const offset = timezoneOffsetMinutes(timezone);
    const localDay = Math.floor((normalizeNow(nowMs) + offset * 60000) / 86400000);
    const index = rotation.mode === 'date' ? positiveMod(localDay, rotation.jobCodes.length) : positiveMod(rotation.position, rotation.jobCodes.length);
    const code = rotation.jobCodes[index];
    return {
      job: db.get('SELECT * FROM job_definitions WHERE code = ?', code) || null,
      selected: { code, index, jobCodes: rotation.jobCodes, mode: rotation.mode, positionBefore: rotation.position },
    };
  }
  return { job: db.get('SELECT * FROM job_definitions WHERE id = ?', shift.job_id) || null, selected: null };
}

function advanceShiftRotation(shiftId, selected) {
  if (!selected) return null;
  const next = positiveMod(selected.index + 1, selected.jobCodes.length);
  db.run('UPDATE job_shift_rotations SET position = ?, updated_at = ? WHERE shift_id = ?', next, currentNow(), String(shiftId));
  return next;
}

function eventTriggerView(row) {
  if (!row) return null;
  const job = db.get('SELECT id, code, name FROM job_definitions WHERE id = ?', row.job_id);
  const device = row.device_id ? db.get('SELECT id, sn, name FROM devices WHERE id = ?', row.device_id) : null;
  return Object.assign({}, row, {
    params: parseJson(row.params_json, {}),
    jobCode: job ? job.code : '',
    jobName: job ? job.name : '',
    deviceSn: device ? device.sn : '',
    enabled: !!Number(row.enabled),
  });
}

function listEventTriggers() {
  try { return db.all('SELECT * FROM job_event_triggers ORDER BY created_at, id').map(eventTriggerView); }
  catch { return []; }
}

function validEventCode(code) {
  return /^[A-Za-z0-9_.:-]{2,64}$/.test(String(code || '').trim());
}

function createEventTrigger(input = {}) {
  const eventCode = String(input.eventCode || '').trim();
  if (!validEventCode(eventCode)) throw Object.assign(new Error('eventCode 格式非法（2–64 位字母数字._:-）'), { code: 'invalid_event_code' });
  const jobId = Number(input.jobId);
  const job = db.get('SELECT * FROM job_definitions WHERE id = ?', jobId);
  if (!job) throw Object.assign(new Error('岗位不存在'), { code: 'job_not_found' });
  let deviceId = null;
  if (input.deviceId !== undefined && input.deviceId !== null && Number(input.deviceId)) {
    const dev = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(input.deviceId));
    if (!dev) throw Object.assign(new Error('设备不存在'), { code: 'device_not_found' });
    deviceId = dev.id;
  } else if (input.deviceSn) {
    const dev = db.get('SELECT * FROM devices WHERE sn = ? AND deleted = 0', String(input.deviceSn));
    if (!dev) throw Object.assign(new Error('设备不存在'), { code: 'device_not_found' });
    deviceId = dev.id;
  }
  const cooldownRaw = input.cooldownMs === undefined || input.cooldownMs === null || input.cooldownMs === '' ? 60000 : Number(input.cooldownMs);
  if (!Number.isFinite(cooldownRaw) || cooldownRaw < 0 || cooldownRaw > 86400000) {
    throw Object.assign(new Error('cooldownMs 必须为 0–86400000 的毫秒数'), { code: 'invalid_cooldown' });
  }
  const params = input.params && typeof input.params === 'object' && !Array.isArray(input.params) ? input.params : {};
  const id = crypto.randomUUID();
  const ts = currentNow();
  db.run(
    'INSERT INTO job_event_triggers (id,name,event_code,job_id,device_id,params_json,cooldown_ms,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    id, String(input.name || eventCode).slice(0, 80), eventCode, job.id, deviceId, JSON.stringify(params), Math.round(cooldownRaw), input.enabled === false ? 0 : 1, ts, ts
  );
  return eventTriggerView(db.get('SELECT * FROM job_event_triggers WHERE id = ?', id));
}

function updateEventTrigger(id, patch = {}) {
  const cur = db.get('SELECT * FROM job_event_triggers WHERE id = ?', String(id || ''));
  if (!cur) return null;
  const eventCode = patch.eventCode !== undefined ? String(patch.eventCode || '').trim() : cur.event_code;
  if (!validEventCode(eventCode)) throw Object.assign(new Error('eventCode 格式非法（2–64 位字母数字._:-）'), { code: 'invalid_event_code' });
  let jobId = cur.job_id;
  if (patch.jobId !== undefined || patch.jobCode !== undefined) {
    const job = patch.jobId !== undefined
      ? db.get('SELECT * FROM job_definitions WHERE id = ?', Number(patch.jobId))
      : db.get('SELECT * FROM job_definitions WHERE code = ?', String(patch.jobCode || ''));
    if (!job) throw Object.assign(new Error('岗位不存在'), { code: 'job_not_found' });
    jobId = job.id;
  }
  let deviceId = cur.device_id;
  if (patch.deviceId !== undefined) {
    if (patch.deviceId === null || Number(patch.deviceId) === 0) deviceId = null;
    else {
      const dev = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(patch.deviceId));
      if (!dev) throw Object.assign(new Error('设备不存在'), { code: 'device_not_found' });
      deviceId = dev.id;
    }
  } else if (patch.deviceSn !== undefined) {
    if (!patch.deviceSn) deviceId = null;
    else {
      const dev = db.get('SELECT * FROM devices WHERE sn = ? AND deleted = 0', String(patch.deviceSn));
      if (!dev) throw Object.assign(new Error('设备不存在'), { code: 'device_not_found' });
      deviceId = dev.id;
    }
  }
  let cooldownMs = cur.cooldown_ms;
  if (patch.cooldownMs !== undefined) {
    const n = Number(patch.cooldownMs);
    if (!Number.isFinite(n) || n < 0 || n > 86400000) throw Object.assign(new Error('cooldownMs 必须为 0–86400000 的毫秒数'), { code: 'invalid_cooldown' });
    cooldownMs = Math.round(n);
  }
  const paramsJson = patch.params !== undefined
    ? JSON.stringify(patch.params && typeof patch.params === 'object' && !Array.isArray(patch.params) ? patch.params : {})
    : cur.params_json;
  const enabled = patch.enabled === undefined ? cur.enabled : (patch.enabled ? 1 : 0);
  const name = patch.name !== undefined ? String(patch.name || '').slice(0, 80) : cur.name;
  db.run(
    'UPDATE job_event_triggers SET name=?, event_code=?, job_id=?, device_id=?, params_json=?, cooldown_ms=?, enabled=?, updated_at=? WHERE id=?',
    name, eventCode, jobId, deviceId, paramsJson, cooldownMs, enabled, currentNow(), cur.id
  );
  return eventTriggerView(db.get('SELECT * FROM job_event_triggers WHERE id = ?', cur.id));
}

function deleteEventTrigger(id) {
  return Number(db.run('DELETE FROM job_event_triggers WHERE id = ?', String(id || '')).changes || 0);
}

function auditEventTrigger(rule, detail) {
  try {
    db.audit({
      actorId: null, actorName: 'job-scheduler', action: 'job.event.trigger',
      target: rule ? rule.id : '', detail,
      ip: '', ua: 'job-scheduler',
    });
  } catch { /* audit must not break event trigger */ }
}

function triggerEvent(input = {}) {
  const nowMs = normalizeNow(input.at !== undefined ? input.at : input.now);
  const eventCode = String(input.eventCode || input.event || input.code || '').trim();
  const source = String(input.source || 'api');
  const payload = input.payload && typeof input.payload === 'object' ? input.payload : {};
  const report = { ok: true, now: nowMs, eventCode, source, matched: 0, triggered: [], skipped: [], errors: [] };
  if (!validEventCode(eventCode)) {
    report.ok = false;
    report.errors.push({ code: 'invalid_event_code', error: 'eventCode 格式非法（2–64 位字母数字._:-）' });
    return report;
  }
  let rules = [];
  try { rules = db.all('SELECT * FROM job_event_triggers WHERE event_code = ? AND enabled = 1 ORDER BY created_at, id', eventCode); }
  catch (e) {
    report.ok = false;
    report.errors.push({ code: 'trigger_query_failed', error: e.message });
    return report;
  }
  report.matched = rules.length;
  let eventDevice = null;
  try {
    if (input.deviceId !== undefined && input.deviceId !== null && Number(input.deviceId)) {
      eventDevice = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(input.deviceId));
    } else if (input.deviceSn) {
      eventDevice = db.get('SELECT * FROM devices WHERE sn = ? AND deleted = 0', String(input.deviceSn));
    }
  } catch { eventDevice = null; }
  for (const rule of rules) {
    const baseDetail = {
      ruleId: rule.id, ruleName: rule.name, eventCode, triggerAt: nowMs, source,
      cooldownMs: rule.cooldown_ms, payload,
    };
    const skip = (reason, reasonText, extra = {}) => {
      const detail = Object.assign({}, baseDetail, { outcome: 'skipped', reason, skip: reason, reasonText }, extra);
      auditEventTrigger(rule, detail);
      report.skipped.push(Object.assign({ ruleId: rule.id, eventCode, reason, reasonText }, extra));
    };
    let device = null;
    try {
      if (rule.device_id) device = db.get('SELECT * FROM devices WHERE id = ?', rule.device_id);
      else device = eventDevice;
    } catch { device = null; }
    if (!device) { skip('device_required', '规则未绑定设备且事件未携带可用设备'); continue; }
    const deviceExtra = { deviceId: device.id, deviceSn: device.sn };
    if (Number(device.deleted) === 1) { skip('device_unavailable', '设备不存在或已删除', deviceExtra); continue; }
    if (device.activation_status === 'disabled') { skip('device_disabled', '设备已被禁用', deviceExtra); continue; }
    if (device.activation_status === 'lost') { skip('device_lost', '设备已报失', deviceExtra); continue; }
    const lastTriggered = Number(rule.last_triggered_at) || 0;
    const cooldownMs = Math.max(0, Number(rule.cooldown_ms) || 0);
    if (cooldownMs > 0 && lastTriggered > 0 && nowMs - lastTriggered < cooldownMs) {
      skip('cooldown', `冷却中（剩余 ${cooldownMs - (nowMs - lastTriggered)}ms）`, Object.assign({ lastTriggeredAt: lastTriggered, cooldownRemainingMs: cooldownMs - (nowMs - lastTriggered) }, deviceExtra));
      continue;
    }
    const job = db.get('SELECT * FROM job_definitions WHERE id = ?', rule.job_id);
    if (!job) { skip('job_not_found', '岗位不存在', deviceExtra); continue; }
    if (job.status === 'offline') { skip('job_offline', '岗位已下线', Object.assign({ jobCode: job.code }, deviceExtra)); continue; }
    if (job.status !== 'published') { skip('job_unpublished', `岗位状态为 ${job.status || 'unknown'}`, Object.assign({ jobCode: job.code }, deviceExtra)); continue; }
    const busy = db.get(
      `SELECT id, status FROM job_sessions WHERE device_id = ? AND status IN (${ACTIVE_SESSION_STATUSES.map(() => '?').join(',')})
       ORDER BY started_at DESC LIMIT 1`,
      device.id, ...ACTIVE_SESSION_STATUSES
    );
    if (busy) {
      skip('device_busy', '设备已有进行中会话', Object.assign({ jobCode: job.code, activeSessionId: busy.id, activeStatus: busy.status }, deviceExtra));
      continue;
    }
    try {
      const params = parseJson(rule.params_json, {});
      const sessionId = jobRuntime.createSession({
        jobCode: job.code, deviceId: device.id, appUserId: null,
        params: params && typeof params === 'object' && !Array.isArray(params) ? params : {},
        goal: '',
      });
      db.run('UPDATE job_event_triggers SET last_triggered_at = ?, updated_at = ? WHERE id = ?', nowMs, nowMs, rule.id);
      const detail = Object.assign({}, baseDetail, {
        outcome: 'started', jobCode: job.code, sessionId, jobId: job.id,
        deviceId: device.id, deviceSn: device.sn,
      });
      auditEventTrigger(rule, detail);
      report.triggered.push({ ruleId: rule.id, eventCode, jobCode: job.code, jobId: job.id, deviceId: device.id, deviceSn: device.sn, sessionId, triggerAt: nowMs });
    } catch (e) {
      const detail = Object.assign({}, baseDetail, {
        outcome: 'error', jobCode: job.code, deviceId: device.id, deviceSn: device.sn,
        reason: e.code || 'trigger_failed', error: e.message, sessionId: null,
      });
      auditEventTrigger(rule, detail);
      report.errors.push({ ruleId: rule.id, code: e.code || 'trigger_failed', error: e.message });
    }
  }
  return report;
}

function initShifts(nowInput) {
  const nowMs = normalizeNow(nowInput);
  const report = { now: nowMs, updated: [], errors: [] };
  const blocked = getBlockedDates();
  let rows = [];
  try {
    rows = db.all('SELECT * FROM job_shifts WHERE enabled = 1 AND next_run_at IS NULL ORDER BY created_at, id');
  } catch (e) {
    report.errors.push({ shiftId: null, code: e.code || 'init_failed', error: e.message });
    return report;
  }
  for (const shift of rows) {
    try {
      const nextRunAt = computeNextRun(shift.cron, shift.timezone, nowMs, blocked);
      db.run('UPDATE job_shifts SET next_run_at = ? WHERE id = ?', nextRunAt, shift.id);
      report.updated.push({ shiftId: shift.id, nextRunAt });
    } catch (e) {
      report.errors.push({ shiftId: shift.id, code: e.code || 'schedule_failed', error: e.message });
      auditShift(shift, {
        shiftId: shift.id, shiftName: shift.name, jobId: shift.job_id, deviceId: shift.device_id,
        outcome: 'error', reason: e.code || 'schedule_failed', error: e.message, triggerAt: nowMs,
      });
    }
  }
  return report;
}

function recomputeShift(shiftId, nowInput) {
  const nowMs = normalizeNow(nowInput);
  const shift = db.get('SELECT * FROM job_shifts WHERE id = ?', shiftId);
  if (!shift) return { ok: false, shiftId, code: 'shift_not_found', error: '班次不存在' };
  if (!Number(shift.enabled)) {
    db.run('UPDATE job_shifts SET next_run_at = NULL WHERE id = ?', shift.id);
    return { ok: true, shiftId: shift.id, enabled: false, nextRunAt: null };
  }
  try {
    const nextRunAt = computeNextRun(shift.cron, shift.timezone, nowMs, getBlockedDates());
    db.run('UPDATE job_shifts SET next_run_at = ? WHERE id = ?', nextRunAt, shift.id);
    return { ok: true, shiftId: shift.id, enabled: true, nextRunAt };
  } catch (e) {
    db.run('UPDATE job_shifts SET next_run_at = NULL WHERE id = ?', shift.id);
    return { ok: false, shiftId: shift.id, enabled: true, code: e.code || 'invalid_cron', error: e.message, nextRunAt: null };
  }
}

function processDueShift(shift, parsed, dueAt, nowMs, report, blockedDates, ctx) {
  const timezone = shift.timezone || DEFAULT_TIMEZONE;
  const blocked = blockedDates instanceof Set ? blockedDates : normalizeBlockedSet(blockedDates);
  const nextRunAt = computeNextRun(parsed, timezone, nowMs, blocked);
  const lastRunAt = shift.last_run_at === null || shift.last_run_at === undefined ? null : Number(shift.last_run_at);
  const baseDetail = {
    shiftId: shift.id,
    shiftName: shift.name,
    jobId: shift.job_id,
    deviceId: shift.device_id,
    dueAt,
    triggerAt: nowMs,
  };
  if (lastRunAt !== null && minuteKey(lastRunAt, timezone) === minuteKey(nowMs, timezone)) {
    db.run('UPDATE job_shifts SET next_run_at = ? WHERE id = ?', nextRunAt, shift.id);
    const detail = Object.assign({}, baseDetail, {
      outcome: 'skipped', reason: 'duplicate_minute', skip: 'duplicate_minute',
      reasonText: '同一分钟已执行过该班次', lastRunAt, nextRunAt,
    });
    auditShift(shift, detail);
    report.skipped.push({ shiftId: shift.id, reason: 'duplicate_minute', nextRunAt });
    return;
  }
  const dueDate = localDateStr(dueAt, timezone);
  if (blocked.has(dueDate)) {
    db.run('UPDATE job_shifts SET next_run_at = ? WHERE id = ?', nextRunAt, shift.id);
    const detail = Object.assign({}, baseDetail, {
      outcome: 'skipped', reason: 'blocked_date', skip: 'blocked_date',
      reasonText: `节假日/禁排日 ${dueDate}，已顺延`, blockedDate: dueDate, lastRunAt, nextRunAt,
    });
    auditShift(shift, detail);
    report.skipped.push({ shiftId: shift.id, reason: 'blocked_date', reasonText: `节假日/禁排日 ${dueDate}，已顺延`, blockedDate: dueDate, nextRunAt });
    return;
  }
  db.run('UPDATE job_shifts SET last_run_at = ?, next_run_at = ? WHERE id = ?', nowMs, nextRunAt, shift.id);
  const resolved = resolveShiftJob(shift, dueAt);
  const job = resolved.job;
  const selected = resolved.selected;
  const rotationInfo = selected ? {
    mode: selected.mode, index: selected.index, jobCode: selected.code,
    jobCodes: selected.jobCodes, positionBefore: selected.positionBefore,
  } : null;
  const skip = (reason, reasonText, extra = {}) => {
    const detail = Object.assign({}, baseDetail, {
      jobCode: job ? job.code : (selected ? selected.code : ''),
      outcome: 'skipped', reason, skip: reason, reasonText,
      lastRunAt: nowMs, nextRunAt,
      ...(rotationInfo ? { rotation: rotationInfo } : {}),
    }, extra);
    auditShift(shift, detail);
    report.skipped.push(Object.assign({
      shiftId: shift.id, jobCode: job ? job.code : (selected ? selected.code : ''),
      reason, reasonText, nextRunAt,
      ...(rotationInfo ? { rotation: rotationInfo } : {}),
    }, extra));
  };
  if (!job) { skip('job_not_found', '岗位不存在'); return; }
  if (job.status === 'offline') { skip('job_offline', '岗位已下线'); return; }
  if (job.status !== 'published') { skip('job_unpublished', `岗位状态为 ${job.status || 'unknown'}`); return; }
  const device = db.get('SELECT * FROM devices WHERE id = ?', shift.device_id);
  if (!device || Number(device.deleted) === 1) { skip('device_unavailable', '设备不存在或已删除'); return; }
  if (device.activation_status === 'disabled') { skip('device_disabled', '设备已被禁用'); return; }
  if (device.activation_status === 'lost') { skip('device_lost', '设备已报失'); return; }
  if (ctx && ctx.startedDevices && ctx.startedDevices.has(device.id)) {
    const other = ctx.startedDevices.get(device.id);
    skip('conflict', '同一 tick 设备已被其他班次占用，已顺延', {
      conflictingShiftId: other.shiftId,
      activeSessionId: other.sessionId,
      activeStatus: 'created',
    });
    return;
  }
  const busy = db.get(
    `SELECT id, status FROM job_sessions WHERE device_id = ? AND status IN (${ACTIVE_SESSION_STATUSES.map(() => '?').join(',')})
     ORDER BY started_at DESC LIMIT 1`,
    shift.device_id, ...ACTIVE_SESSION_STATUSES
  );
  if (busy) {
    skip('device_busy', '设备已有进行中会话', { activeSessionId: busy.id, activeStatus: busy.status });
    return;
  }
  try {
    const params = parseJson(shift.params_json, {});
    const sessionId = jobRuntime.createSession({
      jobCode: job.code,
      deviceId: device.id,
      appUserId: null,
      params: params && typeof params === 'object' && !Array.isArray(params) ? params : {},
      goal: '',
    });
    const nextPosition = advanceShiftRotation(shift.id, selected);
    if (ctx && ctx.startedDevices) ctx.startedDevices.set(device.id, { shiftId: shift.id, sessionId });
    const rotationDetail = rotationInfo ? Object.assign({}, rotationInfo, { nextPosition }) : null;
    const detail = Object.assign({}, baseDetail, {
      jobCode: job.code, outcome: 'started', sessionId, lastRunAt: nowMs, nextRunAt,
      ...(rotationDetail ? { rotation: rotationDetail } : {}),
    });
    auditShift(shift, detail);
    report.started.push({
      shiftId: shift.id, jobCode: job.code, deviceId: device.id, sessionId, dueAt, lastRunAt: nowMs, nextRunAt,
      ...(rotationDetail ? { rotation: rotationDetail } : {}),
    });
  } catch (e) {
    const detail = Object.assign({}, baseDetail, {
      jobCode: job.code, outcome: 'error', reason: e.code || 'start_failed', error: e.message,
      sessionId: null, lastRunAt: nowMs, nextRunAt,
      ...(rotationInfo ? { rotation: rotationInfo } : {}),
    });
    auditShift(shift, detail);
    report.errors.push({ shiftId: shift.id, jobCode: job.code, code: e.code || 'start_failed', error: e.message });
  }
}

function tick(nowInput) {
  const nowMs = normalizeNow(nowInput);
  const report = { now: nowMs, checked: 0, started: [], skipped: [], errors: [], updated: [] };
  const blocked = getBlockedDates();
  const ctx = { startedDevices: new Map() };
  let shifts = [];
  try {
    shifts = db.all('SELECT * FROM job_shifts WHERE enabled = 1 AND next_run_at IS NOT NULL ORDER BY created_at, id');
  } catch (e) {
    report.errors.push({ shiftId: null, code: e.code || 'tick_query_failed', error: e.message });
    return report;
  }
  report.checked = shifts.length;
  for (const shift of shifts) {
    try {
      const dueRaw = Number(shift.next_run_at);
      if (!Number.isFinite(dueRaw)) continue;
      if (dueRaw > nowMs) continue;
      const parsed = parseCron(shift.cron);
      processDueShift(shift, parsed, dueRaw, nowMs, report, blocked, ctx);
    } catch (e) {
      const item = { shiftId: shift.id, code: e.code || 'shift_tick_failed', error: e.message };
      report.errors.push(item);
      auditShift(shift, {
        shiftId: shift.id, shiftName: shift.name, jobId: shift.job_id, deviceId: shift.device_id,
        outcome: 'error', reason: e.code || 'shift_tick_failed', error: e.message, triggerAt: nowMs,
      });
    }
  }
  return report;
}

function start(intervalMs = 15000) {
  if (timer) return timer;
  const ms = Math.max(1000, Number(intervalMs) || 15000);
  timer = setInterval(() => {
    try {
      const r = tick(Date.now());
      if (r.started.length || r.skipped.length || r.errors.length) {
        console.log(`[job-scheduler] tick started=${r.started.length} skipped=${r.skipped.length} errors=${r.errors.length}`);
      }
    } catch (e) {
      console.log(`[job-scheduler] tick 异常：${e.message}`);
    }
  }, ms);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

function stop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = {
  ACTIVE_SESSION_STATUSES,
  DEFAULT_TIMEZONE,
  normalizeNow,
  parseCron,
  timezoneOffsetMinutes,
  minuteKey,
  localDateStr,
  validDateStr,
  computeNextRun,
  getBlockedDates,
  listBlockedDates,
  replaceBlockedDates,
  getShiftRotation,
  setShiftRotation,
  resolveShiftJob,
  advanceShiftRotation,
  listEventTriggers,
  createEventTrigger,
  updateEventTrigger,
  deleteEventTrigger,
  triggerEvent,
  initShifts,
  recomputeShift,
  tick,
  start,
  stop,
};
