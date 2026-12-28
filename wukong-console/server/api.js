'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const auth = require('./auth');
const hub = require('./hub-client');
const kbSearch = require('./search');
const alertSvc = require('./alerts');
const silence = require('./silence');
const backup = require('./backup');
const aicontrol = require('./aicontrol-client');
const aicontrolSync = require('./aicontrol-sync');
const actionImport = require('./action-import');
const personaPrompt = require('./persona-prompt');
const personaPresets = require('./persona-presets');
const orchestrationEngine = require('./orchestration-engine');
const orchestrationSeed = require('./orchestration-seed');
const apiKeys = require('./api-keys');
const capabilities = require('./capabilities');
const emotions = require('./emotions');
const remoteProxy = require('./remote-proxy');
const providerStatus = require('./provider-status');
const appApi = require('./app-api');
const performance = require('./performance');
const performanceEditor = require('./performance-editor');
const serviceDesk = require('./service-desk');
const appointments = require('./appointments');
const mediaLibrary = require('./media-library');
const mediaSync = require('./media-sync');
const peopleMemory = require('./people-memory');
const faceCache = require('./face-cache');
const deviceMode = require('./device-mode');
const jobRuntime = require('./job-runtime');
const jobScheduler = require('./job-scheduler');
const weather = require('./weather');
const jobTools = require('./job-tools');
const jobVision = require('./job-vision');
const jobArtifacts = require('./job-artifacts');
const jobBudget = require('./job-budget');
const visionRegistry = require('./vision-registry');
const skillMarket = require('./skill-market');
const motionPolicy = require('./motion-policy');
const telephonySvc = require('./telephony');
const companionDirect = require('./companion-direct');
const runtime = require('./xiaozhi/runtime');
const scenePresets = require('./scene-presets');
const skillPresets = require('./skill-presets');
const contentCategories = require('./content-categories');
const voiceEnroll = require('./voice-enroll');
const catalog = require('./catalog');
const contentMarket = require('./content-market');
const releases = require('./releases');
const mcp = require('./mcp');
const pkg = require('../package.json');
const { now, parseJson, toJson, hashPassword, randomToken, clampInt, safeEqual } = require('./util');

const routes = [];
function route(method, pattern, perm, handler) {
  routes.push({ method, parts: pattern.split('/').filter(Boolean), perm, handler });
}

function json(res, code, data, headers) {
  const body = JSON.stringify(data === undefined ? null : data);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(headers || {}),
  });
  res.end(body);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
}

function audit(session, req, action, target, detail) {
  db.audit({
    actorId: session ? session.user.id : null,
    actorName: session ? session.user.displayName : 'system',
    action, target, detail,
    ip: clientIp(req), ua: String(req.headers['user-agent'] || '').slice(0, 200),
  });
}

function deviceBySn(sn) {
  return db.get('SELECT * FROM devices WHERE sn = ? AND deleted = 0', sn);
}

function orgScopeIds(user) {
  const def = user && auth.ROLES[user.role];
  if (!def || def.scope === 'global') return null;
  const root = Number(user.orgId);
  if (!root) return [-1];
  if (def.scope === 'org') return [root];
  const rows = db.all('SELECT id, parent_id FROM orgs');
  const children = new Map();
  for (const r of rows) {
    if (!children.has(r.parent_id)) children.set(r.parent_id, []);
    children.get(r.parent_id).push(Number(r.id));
  }
  const out = [];
  const queue = [root];
  const seen = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    for (const child of children.get(id) || []) queue.push(child);
  }
  return out.length ? out : [-1];
}

function orgScopeSql(user, column) {
  const ids = orgScopeIds(user);
  if (!ids) return '';
  return ` AND ${column} IN (${ids.length ? ids.join(',') : '-1'})`;
}

function deviceOrgScopeSql(user, deviceColumn = 'device_id') {
  const ids = orgScopeIds(user);
  if (!ids) return '';
  return ` AND ${deviceColumn} IN (SELECT id FROM devices WHERE org_id IN (${ids.length ? ids.join(',') : '-1'}))`;
}

function inOrgScope(user, orgId) {
  const ids = orgScopeIds(user);
  return !ids || ids.includes(Number(orgId));
}

function deviceScope(user, column = 'd.org_id') {
  return orgScopeSql(user, column);
}

function deviceIdScope(user, column = 'device_id') {
  return deviceOrgScopeSql(user, column);
}

function canUseDevice(user, device) {
  if (!device) return false;
  const ids = orgScopeIds(user);
  if (!ids) return true;
  if (ids.includes(Number(device.org_id))) return true;
  return user.role === 'advisor' && Number(device.advisor_user_id) === Number(user.id);
}

function canManageAppUser(user, row) {
  if (!row) return false;
  const ids = orgScopeIds(user);
  if (!ids) return true;
  return !!db.get(
    `SELECT 1 FROM app_device_members m JOIN devices d ON d.id = m.device_id
     WHERE m.user_id = ? AND d.org_id IN (${ids.join(',')}) AND d.deleted = 0 LIMIT 1`,
    row.id
  );
}

function capsOf(settings) {
  try {
    return capabilities.sanitizeCaps(settings && settings.caps, capabilities.defaults());
  } catch {
    return capabilities.defaults();
  }
}

function getDeviceSettings(device) {
  const stored = parseJson(device && device.settings, {});
  return {
    enabled: true,
    persona: '',
    voice: '',
    greeting: '',
    ...stored,
    caps: capsOf(stored),
  };
}

function updateDeviceSettings(device, patch) {
  const current = getDeviceSettings(device);
  const next = {
    ...current,
    enabled: patch && typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
    persona: patch && typeof patch.persona === 'string' ? patch.persona.slice(0, 2000) : current.persona,
    voice: patch && typeof patch.voice === 'string' ? patch.voice.slice(0, 64) : current.voice,
    greeting: patch && typeof patch.greeting === 'string' ? patch.greeting.slice(0, 200) : current.greeting,
    caps: patch && patch.caps ? patch.caps : current.caps,
  };
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'allowChargingMotion')) {
    if (patch.allowChargingMotion === null) delete next.allowChargingMotion;
    else if (typeof patch.allowChargingMotion === 'boolean') next.allowChargingMotion = patch.allowChargingMotion;
  }
  db.run('UPDATE devices SET settings = ? WHERE id = ?', toJson(next), device.id);
  return next;
}

function motionViewForDevice(dbi, device) {
  const p = motionPolicy.resolveDevicePolicy({ dbi, device });
  return {
    allowChargingMotion: p.allowChargingMotion,
    global: p.global,
    deviceOverride: p.deviceOverride,
    source: p.source,
  };
}

async function reloadCompanionMotionConfig(devices, reason = 'settings') {
  const list = Array.isArray(devices) ? devices.filter(Boolean) : [];
  const results = await Promise.all(list.map(async (d) => {
    if (!d || d.deleted) return null;
    if ((d.protocol || 'mini') === 'aicontrol') {
      return { deviceId: d.id, sn: d.sn, ok: false, skipped: true, code: 'aicontrol_not_companion' };
    }
    let r = null;
    try {
      r = await companionDirect.reloadConfig(d, 4000);
    } catch (e) {
      r = { ok: false, status: 0, data: { ok: false, code: 'companion_offline', error: e.message } };
    }
    const data = (r && r.data) || {};
    const ok = !!(r && r.ok && data.ok !== false);
    const item = { deviceId: d.id, sn: d.sn, ok, status: (r && r.status) || 0, code: ok ? '' : (data.code || 'reload_failed') };
    if (!ok) console.warn(`[motion-config] Companion config reload 未成功 ${d.sn} (${reason}): ${item.code}${data.error ? ` ${data.error}` : ''}`);
    return item;
  }));
  return results.filter(Boolean);
}

function stateOf(id) {
  return db.get('SELECT * FROM device_state WHERE device_id = ?', id) || {};
}

function latestBinding(deviceId) {
  return db.get(
    `SELECT b.*, p.name AS persona_name, p.system_prompt, p.profile, p.tts_voice, p.speech_rate, p.volume, p.greeting,
            p.action_bindings, s.code AS scene_code, s.name AS scene_name, s.feature_flags, s.vision
     FROM bindings b JOIN personas p ON p.id = b.persona_id JOIN scenes s ON s.id = b.scene_id
     WHERE b.device_id = ? ORDER BY b.version DESC LIMIT 1`, deviceId
  );
}

function deviceDto(d) {
  const st = stateOf(d.id);
  const b = latestBinding(d.id);
  const org = d.org_id ? db.get('SELECT id, name, type FROM orgs WHERE id = ?', d.org_id) : null;
  const advisor = d.advisor_user_id ? db.get('SELECT id, display_name FROM users WHERE id = ?', d.advisor_user_id) : null;
  const ownerApp = d.owner_app_user_id ? db.get('SELECT id, nickname FROM app_users WHERE id = ?', d.owner_app_user_id) : null;
  const groups = db.all(
    `SELECT g.id, g.name, g.type, m.role FROM device_group_members m JOIN device_groups g ON g.id = m.group_id
     WHERE m.device_id = ? ORDER BY g.id`, d.id
  );
  const motion = motionViewForDevice(db, d);
  return {
    id: d.id, sn: d.sn, mac: d.mac || '', name: d.name, model: d.model, ip: d.ip, sdkPort: d.sdk_port, protocol: d.protocol || 'mini',
    orgId: d.org_id, orgName: org ? org.name : '', orgType: org ? org.type : '',
    group: d.group_name, groups,
    capability: parseJson(d.capability, {}), notes: d.notes,
    ownerType: d.owner_type || 'none', ownerAppUserId: d.owner_app_user_id || null,
    ownerAppName: ownerApp ? ownerApp.nickname || '' : '', advisorUserId: d.advisor_user_id || null,
    advisorName: advisor ? advisor.display_name : '',
    activationStatus: d.activation_status || 'inactive', activatedAt: d.activated_at || null,
    assetNo: d.asset_no || '', purchaseAt: d.purchase_at || null, warrantyUntil: d.warranty_until || null,
    lostAt: d.lost_at || null, disabledReason: d.disabled_reason || '',
    createdAt: d.created_at, updatedAt: d.updated_at || null, activated: (d.activation_status || 'active') === 'active',
    online: !!st.online, sdkOnline: !!st.sdk_online, companionOnline: !!st.companion_online, battery: st.battery, charging: !!st.charging,
    voicePaused: null, motionAllowed: null, privacy: null, light: null,
    motion,
    firmware: st.firmware || '', statusText: st.status_text || '', lastSeen: st.last_seen || null,
    persona: b ? { id: b.persona_id, name: b.persona_name } : null,
    scene: b ? { id: b.scene_id, name: b.scene_name, code: b.scene_code } : null,
    bindingVersion: b ? b.version : 0,
  };
}

function listDevices() {
  return db.all('SELECT * FROM devices WHERE deleted = 0 ORDER BY id').map(deviceDto);
}

async function hydrateDeviceHealth(devices) {
  await Promise.all((devices || []).map(async (d) => {
    if (!d || d.protocol === 'aicontrol') return;
    try {
      const r = await hub.command(d.sn, 'health', {}, 3000);
      const h = r && r.ok ? (r.data || {}) : null;
      if (!h || h.ok === false) return;
      d.companionOnline = true;
      if (h.battery !== undefined) d.battery = h.battery;
      if (h.charging !== undefined) d.charging = !!h.charging;
      if (h.voicePaused !== undefined) d.voicePaused = !!h.voicePaused;
      if (h.motionAllowed !== undefined) d.motionAllowed = !!h.motionAllowed;
      if (h.privacy !== undefined) d.privacy = h.privacy;
      if (h.light !== undefined) d.light = h.light;
    } catch { /* offline stays cached */ }
  }));
  return devices;
}

async function deviceHealth(d) {
  if (!d || d.protocol === 'aicontrol') return { ok: false, skipped: true };
  try {
    const r = await hub.command(d.sn, 'health', {}, 5000);
    const h = r && r.ok ? (r.data || {}) : {};
    if (!r || !r.ok || h.ok === false) {
      return { ok: false, error: h.message || h.error || (r && r.error) || '无法读取机器人状态' };
    }
    return {
      ok: true, charging: !!h.charging, motionAllowed: h.motionAllowed,
      battery: h.battery, voicePaused: !!h.voicePaused, privacy: h.privacy, light: h.light,
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function deviceState(h) {
  if (!h || !h.ok) return undefined;
  return { charging: h.charging, motionAllowed: h.motionAllowed, battery: h.battery };
}

function motionPreflight(h, label = '动作', device = null) {
  if (!h || h.skipped) return null;
  const state = deviceState(h);
  const blocked = (status, code, message, hint) => ({
    status,
    body: { ok: false, code, message, error: `[code ${code}] ${message}（${hint}）`, hint, detail: hint, retryable: true, deviceState: state },
  });
  if (!h.ok) return blocked(503, 'device_state_unreachable', `无法读取机器人状态，已跳过${label}`, '请检查 Companion 与网络后重试');
  const policy = device ? motionPolicy.resolveDevicePolicy({ dbi: db, device }) : { allowChargingMotion: false };
  if (h.charging && !policy.allowChargingMotion) return blocked(409, 'charging', `机器人正在充电，已跳过${label}`, '请断开充电线，电量≥30% 后重试');
  if (h.motionAllowed === false) return blocked(409, 'motion_blocked', `机器人当前不允许动作，已跳过${label}`, '机器人未站立或处于保护状态：请放在平整地面站立，或先执行复位(009)，清理周围空间后再试');
  if (typeof h.battery === 'number' && h.battery < 30) return blocked(409, 'low_battery', `机器人电量过低（${h.battery}%），已跳过${label}`, '请充电到 30% 以上并断开充电线后重试');
  return null;
}

function deviceFailure(r, fallback = '设备执行失败', extra = {}) {
  const data = r && r.data && typeof r.data === 'object' ? r.data : {};
  const rawCode = data.code !== undefined ? data.code : (r && r.code);
  const message = data.message || data.error || (r && r.error) || fallback;
  let hint = data.hint || '';
  if (!hint) {
    if (/站起失败|未站立/.test(String(message))) hint = '机器人未站立/站起失败：请先把机器人放在平整地面并站立，或先执行复位(009)，清理周围空间后再试';
    else if (rawCode === -1 || rawCode === '-1') hint = '机器人未站立/站起失败：请先把机器人放在平整地面并站立，或先执行复位(009)，清理周围空间后再试';
    else if (/充电|charging/i.test(String(message))) hint = '充电中，请断开充电线后再试';
    else if (rawCode === 'speak_busy' || /busy|正忙|忙碌/i.test(String(message))) hint = '机器人正忙，请稍后再试';
    else if (/超时|timeout|不可达|offline/i.test(String(message))) hint = '请检查 Companion 与网络连接';
    else hint = '请根据提示调整后重试';
  }
  const code = rawCode !== undefined ? rawCode : (extra.code || 'device_error');
  const label = code === undefined || code === '' ? message : `[code ${code}] ${message}`;
  return {
    ok: false,
    code,
    message,
    error: hint ? `${label}（${hint}）` : label,
    hint,
    detail: hint || message,
    sdk_cmd: data.sdk_cmd,
    deviceState: extra.deviceState,
    channel: extra.channel,
    retryable: data.retryable !== undefined ? !!data.retryable : true,
  };
}

function failureHttpStatus(r, code) {
  if (r && (r.status === 503 || r.status === 502)) return 503;
  if (/^(sdk_|hub_|companion_)/.test(String(code || ''))) return 502;
  return 409;
}

function publishedKb() {
  return db.all("SELECT * FROM kb_docs WHERE status = 'published' ORDER BY updated_at DESC");
}

function buildSnapshot() {
  const devices = db.all('SELECT * FROM devices WHERE deleted = 0').map((d) => {
    const b = latestBinding(d.id);
    const memories = db.all(
      'SELECT person_key, kind, text FROM memories WHERE device_id = ? AND revoked = 0 ORDER BY created_at DESC LIMIT 100', d.id
    );
    return {
      sn: d.sn,
      name: d.name,
      group: d.group_name || '',
      persona: b ? {
        name: b.persona_name,
        systemPrompt: personaPrompt.buildPersonaPrompt({ name: b.persona_name, system_prompt: b.system_prompt, profile: parseJson(b.profile, {}) }),
        voice: b.tts_voice, speechRate: b.speech_rate, volume: b.volume, greeting: b.greeting,
        actionBindings: parseJson(b.action_bindings, {}),
      } : null,
      scene: b ? { code: b.scene_code, name: b.scene_name, flags: parseJson(b.feature_flags, {}), vision: parseJson(b.vision, {}) } : null,
      memories,
      motion: { allow_charging: motionPolicy.resolveDevicePolicy({ dbi: db, device: d }).allowChargingMotion },
    };
  });
  const phrases = db.all("SELECT * FROM phrases WHERE status = 'active' ORDER BY priority DESC").map((p) => ({
    id: p.id, category: p.category, keywords: parseJson(p.keywords, []), reply: p.reply, priority: p.priority,
  }));
  const skills = db.all('SELECT * FROM skills WHERE enabled = 1 ORDER BY id').map((s) => ({
    id: s.id, code: s.code, name: s.name, type: s.type, description: s.description,
    inputSchema: parseJson(s.input_schema, { type: 'object', properties: {} }),
    config: parseJson(s.config, {}), expose: !!s.expose,
  }));
  const workflows = db.all('SELECT * FROM workflows WHERE enabled = 1 ORDER BY id').map((w) => ({
    id: w.id, code: w.code, name: w.name, keywords: parseJson(w.trigger_keywords, []), steps: parseJson(w.steps, []),
  }));
  const actions = db.all("SELECT * FROM action_packs WHERE status = 'published' AND source_type <> 'robot_builtin' ORDER BY id").map((a) => ({
    id: a.id, name: a.name, displayName: a.display_name, sha256: a.sha256, bytes: a.bytes, tags: parseJson(a.tags, []),
  }));
  const faceProfiles = db.all("SELECT * FROM face_profiles WHERE status = 'active' ORDER BY id").map((f) => ({
    personKey: f.person_key, displayName: f.display_name, robotFaceName: f.robot_face_name, consented: !!f.consented,
  }));
  return {
    version: Date.now(),
    generatedAt: now(),
    devices,
    kb: publishedKb().map((k) => ({
      id: k.id, title: k.title, body: k.body, sourceDept: k.source_dept,
      publishDate: k.publish_date, region: k.region, expiresAt: k.expires_at,
      category: k.category, tags: parseJson(k.tags, []),
    })),
    phrases,
    skills,
    skillAvailability: skillMarket.deviceAvailability(),
    workflows,
    actions,
    faceProfiles,
  };
}

async function pushAicontrolPersona(d, persona) {
  if (!d || d.protocol !== 'aicontrol' || !persona) return null;
  const settings = {
    enabled: true,
    persona: personaPrompt.buildPersonaPrompt({ ...persona, profile: parseJson(persona.profile, {}) }).slice(0, 6000),
    voice: String(persona.tts_voice || '').slice(0, 64),
    greeting: String(persona.greeting || '').slice(0, 200),
  };
  const r = await aicontrol.request('/admin/api/device/settings', { method: 'POST', body: { mac: d.sn, settings }, timeout: 15000 });
  if (r.ok) updateDeviceSettings(d, settings);
  return r;
}

async function syncHub(session, req, reason, target) {
  const snapshot = buildSnapshot();
  const r = await hub.pushConfig(snapshot);
  audit(session, req, 'hub.push', target || 'snapshot', { reason, ok: r.ok, status: r.status, devices: snapshot.devices.length, kb: snapshot.kb.length });
  return r;
}

async function refreshStates() {
  const r = await hub.status();
  if (!r.ok) return { hubOnline: false, error: r.error, devices: [] };
  for (const item of r.devices || []) {
    const d = deviceBySn(item.sn);
    if (!d) continue;
    db.run(
      `INSERT INTO device_state (device_id, online, sdk_online, companion_online, battery, charging, firmware, status_text, last_seen, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(device_id) DO UPDATE SET online=excluded.online, sdk_online=excluded.sdk_online, companion_online=excluded.companion_online,
         battery=excluded.battery, charging=excluded.charging, firmware=excluded.firmware,
         status_text=excluded.status_text, last_seen=excluded.last_seen, updated_at=excluded.updated_at`,
      d.id, item.online ? 1 : 0, item.sdkOnline ? 1 : 0, item.companionOnline ? 1 : 0,
      item.battery === null || item.battery === undefined ? null : Number(item.battery),
      item.charging ? 1 : 0, item.firmware || '', item.statusText || '', item.lastSeen || now(), now()
    );
    if (item.online) {
      db.run("UPDATE alerts SET status = 'resolved', resolved_at = ? WHERE device_id = ? AND type = 'device_offline' AND status = 'open'", now(), d.id);
    }
    if (item.charging || (item.battery !== null && item.battery !== undefined && Number(item.battery) > 20)) {
      db.run("UPDATE alerts SET status = 'resolved', resolved_at = ? WHERE device_id = ? AND type = 'low_battery' AND status = 'open'", now(), d.id);
    }
  }
  return { hubOnline: true, hub: r.hub || null, devices: r.devices || [] };
}

/* ---------------- Dashboard ---------------- */

route('GET', '/api/health', null, async (req, res) => {
  const h = await hub.health();
  const rt = require('./xiaozhi/config').get().voice.realtime || {};
  const realtimeReady = Boolean(rt.enabled && rt.apiKey && rt.model && rt.url);
  json(res, 200, { ok: true, version: '0.1.0', hub: h, realtimeReady, now: now() });
});

route('GET', '/api/dashboard', 'dashboard:read', async (req, res, params, session) => {
  const rangeHours = clampInt(req.query.get('range'), 1, 168, 24);
  const since = now() - rangeHours * 3600 * 1000;
  const hubState = await refreshStates();
  const orgIds = orgScopeIds(session.user);
  const devices = listDevices().filter((d) => !orgIds || orgIds.includes(Number(d.orgId)));
  const turns = db.all(`SELECT * FROM turns WHERE ts >= ?${deviceIdScope(session.user)} ORDER BY ts DESC`, since);
  const okTurns = turns.filter((t) => !t.error);
  const avg = (key) => {
    const values = okTurns.map((t) => t[key]).filter((v) => typeof v === 'number' && v > 0);
    return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : 0;
  };
  const buckets = [];
  const bucketSize = Math.max(1, Math.ceil(rangeHours / 24));
  const start = Math.floor(since / (bucketSize * 3600 * 1000)) * bucketSize * 3600 * 1000;
  for (let t = start; t <= now(); t += bucketSize * 3600 * 1000) {
    buckets.push({ at: t, turns: 0, kb: 0, errors: 0 });
  }
  for (const t of turns) {
    const idx = Math.min(buckets.length - 1, Math.floor((t.ts - start) / (bucketSize * 3600 * 1000)));
    if (idx < 0) continue;
    buckets[idx].turns += 1;
    if (t.kb_hit) buckets[idx].kb += 1;
    if (t.error) buckets[idx].errors += 1;
  }
  const alerts = db.all(`SELECT * FROM alerts WHERE status = 'open'${deviceIdScope(session.user)} ORDER BY created_at DESC LIMIT 20`);
  json(res, 200, {
    rangeHours,
    devices: {
      total: devices.length,
      online: devices.filter((d) => d.online).length,
      sdkOnline: devices.filter((d) => d.sdkOnline).length,
      lowBattery: devices.filter((d) => typeof d.battery === 'number' && d.battery <= 25).length,
    },
    metrics: {
      turns: turns.length,
      errors: turns.filter((t) => t.error).length,
      kbHits: turns.filter((t) => t.kb_hit).length,
      toolTurns: turns.filter((t) => t.tools && t.tools !== '[]').length,
      failoverTurns: turns.filter((t) => t.failover).length,
      vectorTurns: turns.filter((t) => String(t.rag_mode || '').includes('hybrid') || String(t.rag_mode || '').includes('vector')).length,
      avgAsrMs: avg('asr_ms'),
      avgTtftMs: avg('ttft_ms'),
      avgTotalMs: avg('total_ms'),
    },
    trend: buckets,
    alerts,
    openAlertCount: alerts.length,
    recentTurns: db.all(
      `SELECT t.*, d.name AS device_name, d.sn FROM turns t LEFT JOIN devices d ON d.id = t.device_id
       WHERE 1=1${deviceScope(session.user)} ORDER BY t.ts DESC LIMIT 10`
    ),
    devicesBrief: devices,
    hub: { online: hubState.hubOnline, error: hubState.error || null, info: hubState.hub || null },
    kb: { published: publishedKb().length, total: db.get('SELECT COUNT(*) AS c FROM kb_docs').c },
    phrases: db.get("SELECT COUNT(*) AS c FROM phrases WHERE status = 'active'").c,
    pendingKb: db.get("SELECT COUNT(*) AS c FROM kb_docs WHERE status = 'pending'").c,
    business: (() => {
      const orgIds = orgScopeIds(session.user);
      const leadWhere = orgIds ? ` WHERE org_id IN (${orgIds.join(',')})` : '';
      const devWhere = orgIds ? ` WHERE device_id IN (SELECT id FROM devices WHERE org_id IN (${orgIds.join(',')}))` : '';
      const alertsWhere = orgIds ? ` AND device_id IN (SELECT id FROM devices WHERE org_id IN (${orgIds.join(',')}))` : '';
      return {
        leadsTotal: db.get(`SELECT COUNT(*) AS c FROM leads${leadWhere}`).c,
        leadsNew: db.get(`SELECT COUNT(*) AS c FROM leads${leadWhere ? leadWhere + ' AND' : ' WHERE'} status = 'new'`).c,
        leadsHigh: db.get(`SELECT COUNT(*) AS c FROM leads${leadWhere ? leadWhere + ' AND' : ' WHERE'} intent = 3`).c,
        handoffsPending: db.get(`SELECT COUNT(*) AS c FROM handoffs${devWhere ? devWhere + ' AND' : ' WHERE'} status = 'pending'`).c,
        reviewsPending: db.get(`SELECT COUNT(*) AS c FROM answer_reviews${devWhere ? devWhere + ' AND' : ' WHERE'} status = 'pending'`).c,
        reviewsViolation: db.get(`SELECT COUNT(*) AS c FROM answer_reviews${devWhere ? devWhere + ' AND' : ' WHERE'} status = 'violation'`).c,
        callsTotal: db.get(`SELECT COUNT(*) AS c FROM call_records${devWhere}`).c,
        callsConnected: db.get(`SELECT COUNT(*) AS c FROM call_records${devWhere ? devWhere + ' AND' : ' WHERE'} status = 'connected'`).c,
        callDurationSec: db.get(`SELECT IFNULL(SUM(duration_sec),0) AS s FROM call_records${devWhere}`).s,
        alertsOpen: db.get(`SELECT COUNT(*) AS c FROM alerts WHERE status = 'open'${alertsWhere}`).c,
        deliveriesFailed: orgIds ? 0 : db.get("SELECT COUNT(*) AS c FROM alert_deliveries WHERE status = 'failed' AND created_at > ?", now() - 24 * 3600 * 1000).c,
      };
    })(),
  });
});

/* ---------------- Auth ---------------- */

route('POST', '/api/auth/login', null, async (req, res) => {
  const body = await readBody(req);
  const result = auth.login(String(body.username || ''), String(body.password || ''), clientIp(req), req.headers['user-agent']);
  if (result.error) { json(res, result.code || 401, { error: result.error }); return; }
  let cookie = result.cookie;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https' || (req.socket && req.socket.encrypted)) cookie += '; Secure';
  json(res, 200, { user: result.user, csrf: result.csrf }, { 'Set-Cookie': cookie });
});

route('POST', '/api/auth/logout', null, async (req, res, params, session) => {
  auth.logout(session, clientIp(req), req.headers['user-agent']);
  json(res, 200, { ok: true }, { 'Set-Cookie': auth.clearCookie() });
});

route('GET', '/api/auth/me', null, async (req, res, params, session) => {
  json(res, 200, { user: session.user, csrf: session.csrf, roles: auth.ROLES });
});

route('POST', '/api/auth/password', null, async (req, res, params, session) => {
  const body = await readBody(req);
  const result = auth.changePassword(session.user.id, body.oldPassword, body.newPassword);
  if (result.error) { json(res, result.code || 400, { error: result.error }); return; }
  audit(session, req, 'auth.password', session.user.username, {});
  json(res, 200, { ok: true, relogin: true }, { 'Set-Cookie': auth.clearCookie() });
});

function normalizeMac(value) {
  const raw = String(value || '').trim().toUpperCase();
  if (!raw) return '';
  const hex = raw.replace(/[^0-9A-F]/g, '');
  if (hex.length !== 12) return null;
  return hex.match(/.{2}/g).join(':');
}

function recordLifecycle(device, event, from, to, session, reason, detail) {
  db.run(`INSERT INTO device_lifecycle (device_id, event, from_owner_type, from_org_id, from_app_user_id,
    to_owner_type, to_org_id, to_app_user_id, actor_type, actor_id, actor_name, reason, detail, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  device.id, event, from.ownerType || null, from.orgId || null, from.appUserId || null,
  to.ownerType || null, to.orgId || null, to.appUserId || null,
  'user', session ? String(session.user.id) : '', session ? session.user.displayName : 'system',
  String(reason || '').slice(0, 300), toJson(detail || {}), now());
}

function deviceLifecycleDto(r) {
  return {
    id: r.id, event: r.event, fromOwnerType: r.from_owner_type, fromOrgId: r.from_org_id,
    fromAppUserId: r.from_app_user_id, toOwnerType: r.to_owner_type, toOrgId: r.to_org_id,
    toAppUserId: r.to_app_user_id, actorName: r.actor_name || '', reason: r.reason || '',
    detail: parseJson(r.detail, {}), createdAt: r.created_at,
  };
}

function lifecycleError(device) {
  if (!device) return { status: 404, error: '设备不存在' };
  if (device.activation_status === 'disabled') return { status: 409, error: '设备已禁用，请先启用' };
  if (device.activation_status === 'lost') return { status: 409, error: '设备已报失，请先恢复' };
  if (device.activation_status === 'inactive') return { status: 409, error: '设备尚未激活' };
  return null;
}

route('GET', '/api/devices', 'devices:read', async (req, res, params, session) => {
  const hubState = await refreshStates();
  const orgIds = orgScopeIds(session.user);
  const devices = listDevices().filter((d) => !orgIds || orgIds.includes(Number(d.orgId)));
  await hydrateDeviceHealth(devices);
  json(res, 200, { devices, hub: { online: hubState.hubOnline, error: hubState.error || null } });
});

route('POST', '/api/devices', 'devices:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const sn = String(body.sn || '').trim();
  if (!sn) { json(res, 400, { error: 'SN 不能为空' }); return; }
  if (deviceBySn(sn)) { json(res, 409, { error: '该 SN 已存在' }); return; }
  const mac = normalizeMac(body.mac);
  if (mac === null) { json(res, 400, { error: 'MAC 地址格式不正确（需 12 位十六进制）' }); return; }
  if (mac && db.get('SELECT id FROM devices WHERE mac = ?', mac)) { json(res, 409, { error: '该 MAC 已绑定其他设备' }); return; }
  const orgId = body.orgId ? Number(body.orgId) : (session.user.orgId || null);
  if (orgId && !inOrgScope(session.user, orgId)) { json(res, 403, { error: '无权归属到该机构' }); return; }
  const advisorId = body.advisorUserId ? Number(body.advisorUserId) : null;
  if (advisorId) {
    const advisor = db.get('SELECT * FROM users WHERE id = ?', advisorId);
    if (!advisor || !inOrgScope(session.user, advisor.org_id)) { json(res, 400, { error: '顾问账号不存在或不在管辖范围' }); return; }
  }
  const ownerType = orgId ? 'org' : 'none';
  const r = db.run(`INSERT INTO devices (sn, mac, name, model, ip, sdk_port, org_id, owner_type, advisor_user_id,
    activation_status, asset_no, purchase_at, warranty_until, group_name, capability, notes, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  sn, mac || null, String(body.name || sn), String(body.model || 'Alpha Mini'), String(body.ip || ''),
  clampInt(body.sdkPort, 1, 65535, 8800), orgId, ownerType, advisorId,
  'inactive', String(body.assetNo || ''), body.purchaseAt ? Number(body.purchaseAt) : null,
  body.warrantyUntil ? Number(body.warrantyUntil) : null, String(body.group || ''),
  toJson(body.capability || { servos: 14, camera: true, face: true, sdk: true, shell: true, calls4g: true, touch: false }),
  String(body.notes || ''), now(), now());
  const id = Number(r.lastInsertRowid);
  db.run('INSERT OR IGNORE INTO device_state (device_id, updated_at) VALUES (?, ?)', id, now());
  recordLifecycle({ id }, 'created', {}, { ownerType, orgId, appUserId: null }, session, '后台录入设备', { sn, mac });
  audit(session, req, 'device.create', sn, { id, mac, orgId, advisorId });
  json(res, 200, { ok: true, device: deviceDto(db.get('SELECT * FROM devices WHERE id = ?', id)) });
});

route('GET', '/api/devices/:id', 'devices:read', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  await refreshStates();
  const deviceViewDto = deviceDto(d);
  await hydrateDeviceHealth([deviceViewDto]);
  let xiaozhi = null;
  let settings = getDeviceSettings(d);
  if (d.protocol === 'aicontrol') {
    const [t, xd] = await Promise.all([
      aicontrol.request(`/admin/api/tools?mac=${encodeURIComponent(d.sn)}`, { timeout: 6000 }),
      aicontrol.request(`/admin/api/device?mac=${encodeURIComponent(d.sn)}`, { timeout: 6000 }),
    ]);
    if (xd.ok && xd.data && xd.data.settings) settings = updateDeviceSettings(d, xd.data.settings);
    xiaozhi = {
      tools: (t.ok && t.data && t.data.tools) || [],
      ready: !!(t.ok && t.data && t.data.ready),
      device: (xd.ok && xd.data && xd.data.device) || null,
    };
  }
  json(res, 200, {
    device: deviceViewDto,
    settings,
    motion: motionViewForDevice(db, d),
    binding: d.protocol === 'aicontrol' ? null : latestBinding(d.id),
    turns: db.all('SELECT * FROM turns WHERE device_id = ? ORDER BY ts DESC LIMIT 30', d.id),
    memories: db.all('SELECT * FROM memories WHERE device_id = ? AND revoked = 0 ORDER BY created_at DESC', d.id),
    versions: db.all('SELECT id, version, status, created_by, created_at FROM config_versions WHERE device_id = ? ORDER BY version DESC LIMIT 10', d.id),
    xiaozhi,
  });
});

route('PATCH', '/api/devices/:id', 'devices:write', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const body = await readBody(req);
  const mac = body.mac !== undefined ? normalizeMac(body.mac) : d.mac;
  if (mac === null) { json(res, 400, { error: 'MAC 地址格式不正确' }); return; }
  if (mac && db.get('SELECT id FROM devices WHERE mac = ? AND id <> ?', mac, d.id)) {
    json(res, 409, { error: '该 MAC 已绑定其他设备' });
    return;
  }
  const orgId = body.orgId !== undefined ? (body.orgId ? Number(body.orgId) : null) : d.org_id;
  if (orgId && !inOrgScope(session.user, orgId)) { json(res, 403, { error: '无权归属到该机构' }); return; }
  const advisorId = body.advisorUserId !== undefined ? (body.advisorUserId ? Number(body.advisorUserId) : null) : d.advisor_user_id;
  if (advisorId) {
    const advisor = db.get('SELECT * FROM users WHERE id = ?', advisorId);
    if (!advisor || !inOrgScope(session.user, advisor.org_id)) { json(res, 400, { error: '顾问账号不存在或不在管辖范围' }); return; }
  }
  const patch = {
    name: body.name !== undefined ? String(body.name).slice(0, 60) : d.name,
    ip: body.ip !== undefined ? String(body.ip).slice(0, 60) : d.ip,
    sdk_port: body.sdkPort !== undefined ? clampInt(body.sdkPort, 1, 65535, d.sdk_port) : d.sdk_port,
    group_name: body.group !== undefined ? String(body.group).slice(0, 40) : d.group_name,
    notes: body.notes !== undefined ? String(body.notes).slice(0, 1000) : d.notes,
    asset_no: body.assetNo !== undefined ? String(body.assetNo).slice(0, 80) : d.asset_no,
    purchase_at: body.purchaseAt !== undefined ? (body.purchaseAt ? Number(body.purchaseAt) : null) : d.purchase_at,
    warranty_until: body.warrantyUntil !== undefined ? (body.warrantyUntil ? Number(body.warrantyUntil) : null) : d.warranty_until,
    org_id: orgId,
    advisor_user_id: advisorId,
    owner_type: d.owner_type === 'user' ? 'user' : (orgId ? 'org' : 'none'),
    mac: mac || null,
  };
  db.run(`UPDATE devices SET name=?, ip=?, sdk_port=?, group_name=?, notes=?, asset_no=?, purchase_at=?, warranty_until=?,
    org_id=?, advisor_user_id=?, owner_type=?, mac=?, updated_at=? WHERE id=?`,
  patch.name, patch.ip, patch.sdk_port, patch.group_name, patch.notes, patch.asset_no, patch.purchase_at,
  patch.warranty_until, patch.org_id, patch.advisor_user_id, patch.owner_type, patch.mac, now(), d.id);
  if (Number(d.org_id || 0) !== Number(orgId || 0)) {
    recordLifecycle(d, 'transfer', { ownerType: d.owner_type, orgId: d.org_id, appUserId: d.owner_app_user_id },
      { ownerType: patch.owner_type, orgId: patch.org_id, appUserId: d.owner_app_user_id }, session, '后台调整归属机构', {});
  }
  if (d.protocol === 'aicontrol' && patch.name !== d.name) {
    await aicontrol.request('/admin/api/rename', { method: 'POST', body: { mac: d.sn, name: patch.name }, timeout: 10000 });
  }
  audit(session, req, 'device.update', d.sn, patch);
  json(res, 200, { ok: true, device: deviceDto(db.get('SELECT * FROM devices WHERE id = ?', d.id)) });
});

route('GET', '/api/devices/:id/lifecycle', 'devices:read', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const rows = db.all('SELECT * FROM device_lifecycle WHERE device_id = ? ORDER BY id DESC LIMIT 100', d.id);
  json(res, 200, { events: rows.map(deviceLifecycleDto) });
});

route('POST', '/api/devices/:id/lifecycle', 'devices:write', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const body = await readBody(req);
  const action = String(body.action || '');
  const reason = String(body.reason || '').slice(0, 300);
  const from = { ownerType: d.owner_type, orgId: d.org_id, appUserId: d.owner_app_user_id };
  let to = { ...from };
  let event = action;
  if (action === 'activate') {
    if (d.activation_status === 'active') { json(res, 409, { error: '设备已激活' }); return; }
    const orgId = body.orgId ? Number(body.orgId) : (d.org_id || session.user.orgId || null);
    if (orgId && !inOrgScope(session.user, orgId)) { json(res, 403, { error: '无权归属到该机构' }); return; }
    to = { ownerType: body.ownerType === 'user' ? 'user' : (orgId ? 'org' : 'none'), orgId, appUserId: d.owner_app_user_id };
    db.run(`UPDATE devices SET activation_status='active', activated_at=?, lost_at=NULL, disabled_reason='',
      owner_type=?, org_id=?, updated_at=? WHERE id=?`, now(), to.ownerType, orgId, now(), d.id);
  } else if (action === 'disable' || action === 'report-lost') {
    const status = action === 'disable' ? 'disabled' : 'lost';
    db.run('UPDATE devices SET activation_status=?, disabled_reason=?, lost_at=?, updated_at=? WHERE id=?',
      status, action === 'disable' ? (reason || '后台禁用') : '', action === 'report-lost' ? now() : d.lost_at, now(), d.id);
    try { await hub.command(d.sn, 'stop', {}); } catch { /* best effort */ }
  } else if (action === 'enable' || action === 'recover') {
    db.run("UPDATE devices SET activation_status='active', disabled_reason='', lost_at=NULL, updated_at=? WHERE id=?",
      now(), d.id);
  } else if (action === 'unbind') {
    db.run(`UPDATE devices SET owner_type='none', owner_app_user_id=NULL, activation_status='inactive',
      activated_at=NULL, updated_at=? WHERE id=?`, now(), d.id);
    db.run('DELETE FROM app_device_members WHERE device_id = ?', d.id);
    db.run("UPDATE app_bind_codes SET status='revoked' WHERE device_id = ? AND status='active'", d.id);
    to = { ownerType: 'none', orgId: d.org_id, appUserId: null };
  } else if (action === 'transfer') {
    const ownerType = body.ownerType === 'user' ? 'user' : 'org';
    const orgId = body.orgId ? Number(body.orgId) : d.org_id;
    if (ownerType === 'org' && (!orgId || !inOrgScope(session.user, orgId))) { json(res, 400, { error: '转移目标机构无效' }); return; }
    const appUserId = ownerType === 'user' ? Number(body.ownerAppUserId) : null;
    if (ownerType === 'user') {
      const appUser = appUserId ? db.get('SELECT * FROM app_users WHERE id = ?', appUserId) : null;
      if (!appUser) { json(res, 400, { error: '目标用户不存在' }); return; }
    }
    db.run(`UPDATE devices SET owner_type=?, org_id=?, owner_app_user_id=?, activation_status='active',
      activated_at=COALESCE(activated_at, ?), lost_at=NULL, disabled_reason='', updated_at=? WHERE id=?`,
    ownerType, orgId, appUserId, now(), now(), d.id);
    db.run('DELETE FROM app_device_members WHERE device_id = ?', d.id);
    if (appUserId) {
      db.run('INSERT INTO app_device_members (user_id, device_id, relation, expires_at, created_at) VALUES (?,?,?,?,?)',
        appUserId, d.id, 'owner', null, now());
    }
    to = { ownerType, orgId, appUserId };
  } else {
    json(res, 400, { error: '不支持的设备动作' });
    return;
  }
  recordLifecycle(d, event, from, to, session, reason, body.detail || {});
  audit(session, req, `device.${event}`, d.sn, { reason, to });
  json(res, 200, { ok: true, device: deviceDto(db.get('SELECT * FROM devices WHERE id = ?', d.id)) });
});

route('POST', '/api/devices/:id/activation-code', 'devices:write', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  if (d.activation_status === 'active') {
    json(res, 409, { error: '设备已激活；如需家人/员工使用，请签发邀请码' });
    return;
  }
  const body = await readBody(req);
  const code = appApi.issueCode(d, {
    purpose: 'activation', relation: 'owner', ttlSeconds: body.ttlSeconds,
    note: body.note || '设备首次激活',
  }, {
    id: session.user.id, name: session.user.displayName,
    advisorUserId: d.advisor_user_id || (session.user.role === 'advisor' ? session.user.id : null),
  });
  recordLifecycle(d, 'activation_code', { ownerType: d.owner_type, orgId: d.org_id, appUserId: d.owner_app_user_id },
    { ownerType: d.owner_type, orgId: d.org_id, appUserId: d.owner_app_user_id }, session, '签发激活码', { codeId: code.id });
  audit(session, req, 'device.activation_code', d.sn, { codeId: code.id });
  json(res, 200, { ok: true, code });
});

route('DELETE', '/api/devices/:id', 'devices:write', async (req, res, params, session) => {
  if (session.user.role !== 'super_admin') { json(res, 403, { error: '仅超级管理员可删除设备' }); return; }
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d) { json(res, 404, { error: '设备不存在' }); return; }
  if (d.protocol === 'aicontrol') {
    await aicontrol.request(`/admin/api/device?mac=${encodeURIComponent(d.sn)}`, { method: 'DELETE', timeout: 10000 });
  }
  db.run('UPDATE devices SET deleted = 1 WHERE id = ?', d.id);
  audit(session, req, 'device.delete', d.sn, { protocol: d.protocol });
  json(res, 200, { ok: true });
});

route('POST', '/api/devices/:id/settings', 'devices:write', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const body = await readBody(req);
  const rawSettings = body && body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : {};
  const hasSettingMotion = Object.prototype.hasOwnProperty.call(rawSettings, 'allowChargingMotion');
  const hasTopMotion = Object.prototype.hasOwnProperty.call(body || {}, 'allowChargingMotion');
  const overrideProvided = hasSettingMotion || hasTopMotion;
  const overrideValue = hasSettingMotion ? rawSettings.allowChargingMotion : (hasTopMotion ? body.allowChargingMotion : undefined);
  if (overrideProvided && overrideValue !== null && typeof overrideValue !== 'boolean') {
    json(res, 400, { ok: false, code: 'invalid_allow_charging_motion', error: 'allowChargingMotion 必须为布尔值或 null（null 清除设备覆盖）' });
    return;
  }
  const patch = Object.assign({}, rawSettings);
  if (overrideProvided) patch.allowChargingMotion = overrideValue;
  const settings = updateDeviceSettings(d, patch);
  if (d.protocol === 'aicontrol') {
    const r = await aicontrol.request('/admin/api/device/settings', { method: 'POST', body: { mac: d.sn, settings }, timeout: 15000 });
    if (!r.ok) { json(res, r.status || 502, r.data || { error: 'AIControl 设置失败' }); return; }
  } else {
    const s = runtime.getSession(d.sn);
    if (s) s.applyDeviceSettings(settings);
  }
  const fresh = db.get('SELECT * FROM devices WHERE id = ?', d.id);
  const reloads = await reloadCompanionMotionConfig([fresh], 'device.settings');
  const motion = motionViewForDevice(db, fresh);
  audit(session, req, 'device.settings', d.sn, {
    protocol: d.protocol, enabled: settings.enabled,
    ...(overrideProvided ? { allowChargingMotion: overrideValue } : {}),
    motion, reloads,
  });
  json(res, 200, { ok: true, settings, motion, reload: reloads[0] || null, reloads });
});

route('POST', '/api/devices/:id/capabilities', 'devices:write', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const body = await readBody(req);
  const current = getDeviceSettings(d);
  let caps;
  try {
    caps = capabilities.sanitizeCaps(body && body.caps, current.caps);
  } catch (e) {
    json(res, 400, { ok: false, error: e.message });
    return;
  }
  const settings = updateDeviceSettings(d, { ...current, caps });
  const fresh = db.get('SELECT * FROM devices WHERE id = ?', d.id);
  const reloads = await reloadCompanionMotionConfig([fresh], 'device.capabilities');
  audit(session, req, 'device.capabilities', d.sn, {
    wake: caps.wake.enabled,
    wakeWords: caps.wake.words,
    aec: caps.audio.aec,
    idleChat: caps.idleChat.enabled,
    reloads,
  });
  json(res, 200, { ok: true, settings, reload: reloads[0] || null, reloads });
});

route('GET', '/api/devices/:id/emotions', 'devices:read', async (req, res, params) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d) { json(res, 404, { error: '设备不存在' }); return; }
  json(res, 200, { ok: true, emotions: emotions.list(d.id) });
});

route('POST', '/api/devices/:id/emotions', 'devices:write', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const body = await readBody(req);
  try {
    const emotion = emotions.create(d.id, body.name, body.expressionId, session.user.username);
    audit(session, req, 'device.emotion.create', d.sn, { name: emotion.name, expressionId: emotion.expressionId });
    json(res, 200, { ok: true, emotion, emotions: emotions.list(d.id) });
  } catch (e) {
    json(res, 400, { ok: false, error: e.message });
  }
});

route('DELETE', '/api/devices/:id/emotions/:emotionId', 'devices:write', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const ok = emotions.remove(d.id, params.emotionId);
  if (!ok) { json(res, 404, { error: '表情不存在' }); return; }
  audit(session, req, 'device.emotion.delete', d.sn, { id: params.emotionId });
  json(res, 200, { ok: true, emotions: emotions.list(d.id) });
});

const remoteAuditAt = new Map();
function auditRemoteMove(session, req, device, dir) {
  const key = `${device.id}:${dir}`;
  const now = Date.now();
  if (now - (remoteAuditAt.get(key) || 0) < 3000) return;
  remoteAuditAt.set(key, now);
  audit(session, req, 'device.remote.move', device.sn, { dir });
}

route('GET', '/api/devices/:id/remote/stream', 'devices:command', async (req, res, params) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  console.log(`[remote] stream route hit id=${params.id} found=${!!d} ip=${d && d.ip}`);
  if (!d) { json(res, 404, { error: '设备不存在' }); return; }
  remoteProxy.stream(d, req, res);
});

route('POST', '/api/devices/:id/remote/move', 'devices:command', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const body = await readBody(req);
  const dir = String(body.dir || '');
  const step = Math.min(5, Math.max(1, Number(body.step) || 2));
  if (!['left', 'right', 'forward', 'backward'].includes(dir)) { json(res, 400, { ok: false, error: '方向无效' }); return; }
  const health = await deviceHealth(d);
  const pre = motionPreflight(health, '移动', d);
  if (pre) { json(res, pre.status, pre.body); return; }
  const healthState = deviceState(health);
  try {
    const r = await remoteProxy.request(d, `/api/move?dir=${encodeURIComponent(dir)}&step=${step}`);
    const ok = r.status === 200 && r.data && r.data.ok;
    if (ok) {
      auditRemoteMove(session, req, d, dir);
      json(res, 200, { ok: true, message: '移动指令已下发', deviceState: healthState });
    } else {
      const failure = deviceFailure({ status: r.status, data: r.data, error: String(r.text || '').slice(0, 200) }, '移动失败', { deviceState: healthState });
      json(res, failureHttpStatus({ status: r.status }, failure.code), failure);
    }
  } catch (e) {
    json(res, 502, { ok: false, code: 'device_unreachable', error: e.message, message: e.message, hint: '请检查机器人网络与 Companion 在线状态', retryable: true, deviceState: healthState });
  }
});

route('POST', '/api/devices/:id/remote/stop', 'devices:command', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  try {
    const r = await remoteProxy.request(d, '/api/stop');
    const ok = r.status === 200 && r.data && r.data.ok;
    const detail = (r.data && (r.data.detail || r.data.error)) || String(r.text || '').slice(0, 200) || '停止失败';
    if (ok) audit(session, req, 'device.remote.stop', d.sn, {});
    json(res, ok ? 200 : 409, { ok, error: ok ? undefined : detail, detail });
  } catch (e) {
    json(res, 502, { ok: false, error: e.message });
  }
});

route('GET', '/api/devices/:id/remote/status', 'devices:read', async (req, res, params) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d) { json(res, 404, { error: '设备不存在' }); return; }
  try {
    const r = await remoteProxy.request(d, '/api/status');
    json(res, r.status === 200 ? 200 : 502, r.data || { ok: false, error: 'status unavailable' });
  } catch (e) {
    json(res, 502, { ok: false, error: e.message });
  }
});

route('GET', '/api/devices/:id/custom-actions', 'devices:read', async (req, res, params) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d) { json(res, 404, { error: '设备不存在' }); return; }
  try {
    const r = await remoteProxy.request(d, '/api/custom-actions');
    json(res, r.status === 200 ? 200 : 502, r.data || { ok: false, error: '设备无响应' });
  } catch (e) {
    json(res, 502, { ok: false, error: e.message });
  }
});

route('POST', '/api/devices/:id/custom-action', 'devices:command', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const body = await readBody(req);
  const name = String(body.name || '').trim();
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) { json(res, 400, { ok: false, error: '动作名称无效' }); return; }
  const dry = body.dry === true || body.dry === 1;
  const health = await deviceHealth(d);
  const pre = motionPreflight(health, '自定义动作', d);
  if (pre) { json(res, pre.status, pre.body); return; }
  const healthState = deviceState(health);
  try {
    const r = await remoteProxy.request(d, `/api/custom-action?name=${encodeURIComponent(name)}${dry ? '&dry=1' : ''}`, { timeoutMs: 25000 });
    const data = r.data || { ok: false, error: String(r.text || '').slice(0, 200) };
    if (r.status === 200 && data.ok) {
      audit(session, req, 'device.custom_action', d.sn, { name, dry });
      json(res, 200, Object.assign({}, data, { deviceState: healthState }));
      return;
    }
    const failure = deviceFailure({ status: r.status, data }, '自定义动作执行失败', { deviceState: healthState });
    json(res, failureHttpStatus({ status: r.status }, failure.code), failure);
  } catch (e) {
    json(res, 502, { ok: false, code: 'device_unreachable', error: e.message, message: e.message, hint: '请检查机器人网络与 Companion 在线状态', retryable: true, deviceState: healthState });
  }
});

route('POST', '/api/devices/:id/remote/mic', 'devices:command', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const body = await readBody(req);
  const src = [0, 1, 6, 7].includes(Number(body.src)) ? Number(body.src) : 0;
  try {
    const r = await remoteProxy.request(d, `/api/mic?src=${src}`);
    if (r.status === 200 && r.data && r.data.ok) {
      audit(session, req, 'device.remote.mic', d.sn, { src });
    }
    json(res, r.status === 200 ? 200 : 502, r.data || { ok: false, error: '设备无响应' });
  } catch (e) {
    json(res, 502, { ok: false, error: e.message });
  }
});

route('GET', '/api/devices/:id/health', 'devices:read', async (req, res, params) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d) { json(res, 404, { error: '设备不存在' }); return; }
  let app = null;
  let appError = '';
  try {
    const r = await remoteProxy.request(d, '/api/health', { timeoutMs: 5000 });
    if (r.status === 200 && r.data) app = r.data;
    else appError = (r.data && r.data.error) || `HTTP ${r.status}`;
  } catch (e) {
    appError = e.message;
  }
  const state = db.get('SELECT online, battery, charging, last_seen FROM device_state WHERE device_id = ?', d.id) || {};
  json(res, 200, {
    ok: true,
    device: { id: d.id, sn: d.sn, name: d.name, ip: d.ip },
    app,
    appError,
    state,
    provider: providerStatus.get(),
  });
});

route('POST', '/api/devices/:id/activation', 'devices:write', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const body = await readBody(req);
  if (d.protocol === 'aicontrol') {
    const r = await aicontrol.request('/admin/api/device/activation', { method: 'POST', body: { mac: d.sn, activated: !!body.activated }, timeout: 10000 });
    audit(session, req, 'device.activation', d.sn, { activated: !!body.activated, ok: r.ok });
    json(res, r.ok ? 200 : (r.status || 502), r.data || { ok: r.ok });
    return;
  }
  db.run('UPDATE devices SET activation_status = ?, activated_at = COALESCE(activated_at, ?) WHERE id = ?',
    body.activated ? 'active' : 'inactive', body.activated ? now() : null, d.id);
  audit(session, req, 'device.activation', d.sn, { activated: !!body.activated });
  json(res, 200, { ok: true, activated: !!body.activated });
});

route('POST', '/api/devices/:id/command', 'devices:command', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const blocked = lifecycleError(d);
  if (blocked) { json(res, blocked.status, { error: blocked.error }); return; }
  const body = await readBody(req);
  const type = String(body.type || 'status');
  const payload = body.payload && typeof body.payload === 'object' ? body.payload : {};
  const started = Date.now();
  if (d.protocol === 'aicontrol') {
    let r;
    if (type === 'say') {
      r = await aicontrol.request('/admin/api/say', { method: 'POST', body: { mac: d.sn, text: String(payload.text || '').slice(0, 500) }, timeout: 30000 });
    } else if (type === 'tool') {
      r = await aicontrol.request('/admin/api/tool-call', { method: 'POST', body: { mac: d.sn, name: payload.name, arguments: payload.arguments || {} }, timeout: 30000 });
    } else if (type === 'status') {
      const st = await aicontrol.request('/admin/api/state', { timeout: 8000 });
      const one = st.ok && st.data && st.data.devices ? st.data.devices.find((x) => x.mac === d.sn) : null;
      r = { ok: !!one, status: 200, data: { ok: !!one, device: one } };
    } else {
      json(res, 400, { error: `AIControl 设备不支持指令：${type}` });
      return;
    }
    audit(session, req, 'device.command', d.sn, { type, ok: r.ok, status: r.status, latencyMs: Date.now() - started });
    if (!r.ok) { json(res, r.status || 502, r.data || { error: 'AIControl 指令失败' }); return; }
    json(res, 200, r.data || { ok: true });
    return;
  }
  if (type === 'say' || type === 'volume' || type === 'stop') {
    let target;
    if (type === 'say') target = '/api/say?text=' + encodeURIComponent(String(payload.text || '').slice(0, 500));
    else if (type === 'volume') target = '/api/volume?value=' + encodeURIComponent(String(payload.value == null ? 0.6 : payload.value));
    else target = '/api/stop';
    try {
      const rr = await remoteProxy.request(d, target, { timeoutMs: 20000 });
      const data = rr.data || { ok: false, error: String(rr.text || '').slice(0, 200) };
      const ok = rr.status === 200 && data.ok;
      audit(session, req, 'device.command', d.sn, { type, ok, status: rr.status, latencyMs: Date.now() - started });
      json(res, ok ? 200 : 502, data);
    } catch (e) {
      audit(session, req, 'device.command', d.sn, { type, ok: false, error: e.message, latencyMs: Date.now() - started });
      json(res, 502, { ok: false, error: e.message });
    }
    return;
  }
  const motionTypes = ['action', 'custom-action', 'expression', 'behavior', 'move'];
  if (type === 'action' && payload.name && !/^[A-Za-z0-9_-]{1,40}$/.test(String(payload.name))) {
    json(res, 400, { ok: false, code: 'invalid_action_id', error: '动作执行必须使用 action_id（例如 017），不能直接发送中文名称', message: '动作执行必须使用 action_id（例如 017），不能直接发送中文名称', hint: '请在动作库中选择动作后重试', retryable: false });
    return;
  }
  let healthState;
  if (motionTypes.includes(type)) {
    const health = await deviceHealth(d);
    const pre = motionPreflight(health, type === 'move' ? '移动' : '动作', d);
    if (pre) { json(res, pre.status, pre.body); return; }
    healthState = deviceState(health);
  }
  const r = await hub.command(d.sn, type, payload);
  const data = (r && r.data && typeof r.data === 'object') ? r.data : {};
  const ok = r.ok && data.ok !== false;
  audit(session, req, 'device.command', d.sn, { type, ok, status: r.status, latencyMs: Date.now() - started });
  if (!ok) {
    const failure = deviceFailure(r, '设备指令失败', { deviceState: healthState });
    json(res, failureHttpStatus(r, failure.code), failure);
    return;
  }
  await refreshStates();
  json(res, 200, Object.assign({}, data, { deviceState: healthState || undefined }));
});

route('POST', '/api/devices/:id/sync', 'devices:write', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  if (d.protocol === 'aicontrol') {
    await aicontrolSync.syncOnce();
    audit(session, req, 'device.sync', d.sn, { ok: true, runtime: 'aicontrol' });
    json(res, 200, { ok: true });
    return;
  }
  const r = await hub.command(d.sn, 'status', {});
  audit(session, req, 'device.sync', d.sn, { ok: r.ok });
  await refreshStates();
  json(res, r.ok ? 200 : 502, r.ok ? { ok: true, result: r.data } : r.data);
});

route('POST', '/api/devices/:id/publish', 'bindings:write', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const b = latestBinding(d.id);
  if (!b) { json(res, 400, { error: '设备尚未绑定场景与角色' }); return; }
  const version = (b.version || 0) + 1;
  db.run('INSERT INTO bindings (device_id, scene_id, persona_id, version, published_by, published_at) VALUES (?,?,?,?,?,?)',
    d.id, b.scene_id, b.persona_id, version, session.user.displayName, now());
  db.run('INSERT INTO config_versions (device_id, version, snapshot, status, created_by, created_at) VALUES (?,?,?,?,?,?)',
    d.id, version, toJson({ personaId: b.persona_id, sceneId: b.scene_id }), 'published', session.user.displayName, now());
  audit(session, req, 'device.publish', d.sn, { version });
  if (d.protocol === 'aicontrol') {
    const persona = db.get('SELECT * FROM personas WHERE id = ?', b.persona_id);
    await pushAicontrolPersona(d, persona);
  }
  const r = await syncHub(session, req, 'device.publish', d.sn);
  json(res, r.ok ? 200 : 502, { ok: r.ok, version, hub: r.data || r });
});

route('POST', '/api/devices/:id/turn', 'hub:test', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const blocked = lifecycleError(d);
  if (blocked) { json(res, blocked.status, { error: blocked.error }); return; }
  const body = await readBody(req);
  const text = String(body.text || '').slice(0, 500);
  if (!text) { json(res, 400, { error: '请输入要试跑的问题' }); return; }
  if (d.protocol === 'aicontrol') {
    const t0 = Date.now();
    const r = await aicontrol.request('/admin/api/test-chat', { method: 'POST', body: { text, mac: d.sn }, timeout: 90000 });
    const d0 = (r.data || {});
    audit(session, req, 'device.turn', d.sn, { text: text.slice(0, 60), ok: r.ok, runtime: 'aicontrol' });
    json(res, r.ok ? 200 : (r.status || 502), {
      reply: d0.reply || '', sources: d0.sources || [], model: d0.model || 'aicontrol',
      error: d0.error || '', spoken: false, audioUrl: '',
      metrics: { ttftMs: 0, totalMs: d0.latencyMs || (Date.now() - t0), ttsMs: 0 },
      runtime: 'aicontrol',
    });
    return;
  }
  const r = await hub.turn(d.sn, text, { speak: !!body.speak });
  audit(session, req, 'device.turn', d.sn, { text: text.slice(0, 60), ok: r.ok });
  json(res, r.ok ? 200 : (r.status || 502), r.data);
});

route('GET', '/api/service-windows', 'devices:read', async (req, res, params, session) => {
  json(res, 200, { ok: true, windows: appointments.listWindows({ orgIds: orgScopeIds(session.user) }) });
});

route('POST', '/api/service-windows', 'devices:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const orgId = body.orgId ? Number(body.orgId) : (session.user.orgId || null);
  if (orgId && !inOrgScope(session.user, orgId)) { json(res, 403, { error: '无权在该机构创建窗口' }); return; }
  const out = appointments.createWindow({ orgId, name: body.name, serviceTypes: body.serviceTypes });
  if (out.error) { json(res, 400, { error: out.error }); return; }
  audit(session, req, 'service.window.create', String(out.window.id), out.window);
  json(res, 200, { ok: true, window: out.window });
});

route('PATCH', '/api/service-windows/:id', 'devices:write', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM service_windows WHERE id = ?', Number(params.id));
  if (!row || !inOrgScope(session.user, row.org_id)) { json(res, 404, { error: '窗口不存在' }); return; }
  const out = appointments.updateWindow(row.id, await readBody(req));
  audit(session, req, 'service.window.update', String(row.id), { enabled: out.window.enabled });
  json(res, 200, { ok: true, window: out.window });
});

route('DELETE', '/api/service-windows/:id', 'devices:write', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM service_windows WHERE id = ?', Number(params.id));
  if (!row || !inOrgScope(session.user, row.org_id)) { json(res, 404, { error: '窗口不存在' }); return; }
  appointments.deleteWindow(row.id);
  audit(session, req, 'service.window.delete', String(row.id), {});
  json(res, 200, { ok: true });
});

route('GET', '/api/service-appointments', 'devices:read', async (req, res, params, session) => {
  const url = new URL(req.url, 'http://local');
  const date = String(url.searchParams.get('date') || new Date().toISOString().slice(0, 10));
  const deviceId = Number(url.searchParams.get('deviceId') || 0);
  json(res, 200, {
    ok: true, date,
    appointments: appointments.listAppointments({ orgIds: orgScopeIds(session.user), date, deviceId }),
    summary: appointments.summary({ orgIds: orgScopeIds(session.user), date }),
  });
});

route('GET', '/api/service-tickets', 'devices:read', async (req, res, params, session) => {
  const url = new URL(req.url, 'http://local');
  const deviceId = Number(url.searchParams.get('deviceId') || 0);
  const status = String(url.searchParams.get('status') || '');
  if (deviceId) {
    const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', deviceId);
    if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  }
  const orgIds = orgScopeIds(session.user);
  json(res, 200, {
    ok: true,
    tickets: serviceDesk.listTickets({ orgIds, deviceId, status, limit: 200 }),
    stats: serviceDesk.ticketStats({ orgIds, deviceId }),
  });
});

route('GET', '/api/service-reviews', 'devices:read', async (req, res, params, session) => {
  const url = new URL(req.url, 'http://local');
  const deviceId = Number(url.searchParams.get('deviceId') || 0);
  const days = Number(url.searchParams.get('days') || 30);
  json(res, 200, { ok: true, ...serviceDesk.reviewStats({ orgIds: orgScopeIds(session.user), deviceId, days }) });
});

route('GET', '/api/service-journey', 'devices:read', async (req, res, params, session) => {
  const url = new URL(req.url, 'http://local');
  const deviceId = Number(url.searchParams.get('deviceId') || 0);
  const days = Number(url.searchParams.get('days') || 7);
  json(res, 200, { ok: true, ...serviceDesk.journey({ orgIds: orgScopeIds(session.user), deviceId, days }) });
});

route('POST', '/api/service-tickets/:id/:action', 'devices:command', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM service_tickets WHERE id = ?', Number(params.id));
  const d = row ? db.get('SELECT * FROM devices WHERE id = ?', row.device_id) : null;
  if (!row || !d || !canUseDevice(session.user, d)) { json(res, 404, { error: '工单不存在' }); return; }
  const action = String(params.action || '');
  if (action === 'call') {
    const body = await readBody(req);
    const out = await serviceDesk.callTicket(row.id, { counter: body.counter, announce: body.announce === true, device: d });
    audit(session, req, 'service.ticket.call', d.sn, { ticketId: row.id, announced: body.announce === true });
    json(res, 200, { ok: true, ticket: out.ticket, announcement: out.announcement });
    return;
  }
  const status = action === 'serve' ? 'serving' : action === 'done' ? 'done' : action === 'miss' ? 'missed' : '';
  if (!status) { json(res, 400, { error: '不支持的操作' }); return; }
  const out = serviceDesk.setTicketStatus(row.id, status);
  audit(session, req, `service.ticket.${action}`, d.sn, { ticketId: row.id });
  json(res, 200, { ok: true, ticket: out });
});

route('GET', '/api/content-packages', 'content:read', async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const list = contentMarket.listPackages({
    status: url.searchParams.get('status') || '',
    orgId: Number(url.searchParams.get('orgId') || 0),
    q: url.searchParams.get('q') || '',
  });
  json(res, 200, { ok: true, packages: list });
});

route('GET', '/api/content-packages/:id', 'content:read', async (req, res, params) => {
  const p = contentMarket.getPackage(params.id);
  if (!p) { json(res, 404, { ok: false, error: '内容包不存在' }); return; }
  json(res, 200, { ok: true, package: p });
});

route('POST', '/api/content-packages', 'content:write', async (req, res, params, session) => {
  const out = contentMarket.createPackage(await readBody(req), session.user.displayName);
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, 'content.package.create', out.package.code, { title: out.package.title, version: out.package.version });
  json(res, 200, { ok: true, package: out.package });
});

route('PUT', '/api/content-packages/:id', 'content:write', async (req, res, params, session) => {
  const out = contentMarket.updatePackage(params.id, await readBody(req), session.user.displayName);
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, 'content.package.update', out.package.code, { title: out.package.title, version: out.package.version });
  json(res, 200, { ok: true, package: out.package });
});

route('POST', '/api/content-packages/:id/submit', 'content:write', async (req, res, params, session) => {
  const out = contentMarket.submitPackage(params.id);
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, 'content.package.submit', out.package.code, { version: out.package.version });
  json(res, 200, { ok: true, package: out.package });
});

route('POST', '/api/content-packages/:id/review', 'content:review', async (req, res, params, session) => {
  const body = await readBody(req);
  const out = contentMarket.reviewPackage(params.id, { approve: body.approve === true, note: body.note }, session.user.displayName);
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, body.approve ? 'content.package.approve' : 'content.package.reject', out.package.code, { note: body.note || '' });
  json(res, 200, { ok: true, package: out.package });
});

route('POST', '/api/content-packages/:id/offline', 'content:write', async (req, res, params, session) => {
  const out = contentMarket.offlinePackage(params.id);
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, 'content.package.offline', out.package.code, {});
  json(res, 200, { ok: true, package: out.package });
});

route('POST', '/api/content-packages/:id/claim', 'content:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const out = contentMarket.claimPackage(params.id, Number(body.orgId), session.user.displayName);
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, 'content.package.claim', out.package.code, { orgId: Number(body.orgId) });
  json(res, 200, { ok: true, ...out });
});

route('GET', '/api/content-entitlements', 'content:read', async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const list = contentMarket.listEntitlements({
    orgId: Number(url.searchParams.get('orgId') || 0),
    packageId: Number(url.searchParams.get('packageId') || 0),
  });
  json(res, 200, { ok: true, entitlements: list });
});

route('POST', '/api/content-entitlements/:id/revoke', 'content:write', async (req, res, params, session) => {
  const out = contentMarket.revokeEntitlement(params.id, session.user.displayName);
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, 'content.entitlement.revoke', String(params.id), {});
  json(res, 200, { ok: true });
});

route('GET', '/api/performances', 'orchestrations:read', async (req, res, params, session) => {
  const url = new URL(req.url, 'http://local');
  const deviceId = Number(url.searchParams.get('deviceId') || 0);
  let device = null;
  if (deviceId) {
    const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', deviceId);
    if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
    device = d;
  }
  if (device) { try { await performance.refreshAudioAvailability(device); } catch { /* best effort */ } }
  const programs = performance.listPrograms({ status: '' }).map((p) => Object.assign({}, p, {
    eligibility: device ? performance.eligibility(p, device) : null,
  }));
  json(res, 200, { ok: true, programs });
});

route('POST', '/api/performances/programs', 'orchestrations:write', async (req, res, params, session) => {
  const out = performanceEditor.createProgram(await readBody(req), session.user.displayName);
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, 'performance.program.create', out.program.code, { version: out.program.version, steps: out.program.stepCount });
  json(res, 200, { ok: true, program: out.program, warnings: out.warnings || [] });
});

route('PUT', '/api/performances/programs/:id', 'orchestrations:write', async (req, res, params, session) => {
  const out = performanceEditor.saveProgram(params.id, await readBody(req), session.user.displayName);
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, 'performance.program.update', out.program.code, { version: out.program.version, status: out.program.status, steps: out.program.stepCount });
  json(res, 200, { ok: true, program: out.program, warnings: out.warnings || [] });
});

route('GET', '/api/performances/programs/:id', 'orchestrations:read', async (req, res, params) => {
  const row = db.get('SELECT id, code FROM performance_programs WHERE id = ?', Number(params.id));
  if (!row) { json(res, 404, { ok: false, error: '节目不存在' }); return; }
  const program = performance.getProgram(row.code);
  json(res, 200, { ok: true, program, versions: performanceEditor.listVersions(row.id) || [] });
});

route('DELETE', '/api/performances/programs/:id', 'orchestrations:write', async (req, res, params, session) => {
  const out = performanceEditor.deleteProgram(params.id);
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, 'performance.program.delete', out.code, {});
  json(res, 200, { ok: true });
});

route('POST', '/api/performances/programs/:id/duplicate', 'orchestrations:write', async (req, res, params, session) => {
  const out = performanceEditor.duplicateProgram(params.id, session.user.displayName);
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, 'performance.program.duplicate', out.program.code, { from: Number(params.id) });
  json(res, 200, { ok: true, program: out.program });
});

route('POST', '/api/performances/programs/:id/validate', 'orchestrations:read', async (req, res, params) => {
  const row = db.get('SELECT code FROM performance_programs WHERE id = ?', Number(params.id));
  if (!row) { json(res, 404, { ok: false, error: '节目不存在' }); return; }
  const body = await readBody(req);
  const existing = performance.getProgram(row.code);
  const v = performanceEditor.validate(body, existing);
  json(res, 200, { ok: v.errors.length === 0, errors: v.errors, warnings: v.warnings, data: v.data });
});

route('GET', '/api/performances/programs/:id/versions', 'orchestrations:read', async (req, res, params) => {
  const versions = performanceEditor.listVersions(params.id);
  if (!versions) { json(res, 404, { ok: false, error: '节目不存在' }); return; }
  json(res, 200, { ok: true, versions });
});

route('POST', '/api/performances/programs/:id/rollback', 'orchestrations:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const out = performanceEditor.rollbackProgram(params.id, body.versionId, session.user.displayName);
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, 'performance.program.rollback', out.program.code, { versionId: body.versionId, version: out.program.version });
  json(res, 200, { ok: true, program: out.program });
});

route('PATCH', '/api/performances/:id', 'orchestrations:write', async (req, res, params, session) => {  const row = db.get('SELECT * FROM performance_programs WHERE id = ?', Number(params.id));
  if (!row) { json(res, 404, { error: '节目不存在' }); return; }
  const body = await readBody(req);
  const program = performance.updateProgram(row.id, body);
  audit(session, req, 'performance.update', row.code, { status: program.status, minBattery: program.minBattery });
  json(res, 200, { ok: true, program });
});

route('POST', '/api/performances/:code/run', 'orchestrations:write', async (req, res, params, session) => {
  const program = performance.getProgram(params.code);
  if (!program) { json(res, 404, { error: '节目不存在' }); return; }
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const actor = { name: session.user.displayName };
  const vars = body.name ? { name: String(body.name).slice(0, 20) } : {};
  let healthState;
  if (!body.preview) {
    const health = await deviceHealth(d);
    const pre = motionPreflight(health, '节目试播', d);
    if (pre) { json(res, pre.status, Object.assign({}, pre.body, { program: program.code })); return; }
    healthState = deviceState(health);
  }
  if (!body.preview) { try { await performance.refreshAudioAvailability(d); } catch { /* best effort */ } }
  const out = body.preview
    ? { run: performance.preview(program, d, actor, { vars }) }
    : performance.start(program, d, actor, { vars });
  if (out.error) {
    const eb = out.error.body || {};
    const message = eb.message || eb.error || '节目试播失败';
    const hint = eb.hint || (eb.code === 'charging' ? '断开充电线后重试' : '');
    json(res, out.error.status, Object.assign({}, eb, { ok: false, message, error: hint ? `${message}（${hint}）` : message, hint, deviceState: healthState, program: program.code }));
    return;
  }
  audit(session, req, body.preview ? 'performance.preview' : 'performance.run', d.sn, { program: program.code, runId: out.run.id });
  json(res, 200, { ok: true, run: out.run });
});

route('GET', '/api/performance-schedules', 'orchestrations:read', async (req, res, params, session) => {
  const url = new URL(req.url, 'http://local');
  const deviceId = Number(url.searchParams.get('deviceId') || 0);
  const orgIds = orgScopeIds(session.user);
  const schedules = performance.listSchedules({ deviceId, orgIds });
  json(res, 200, { ok: true, schedules });
});

route('POST', '/api/performance-schedules', 'orchestrations:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const out = performance.createSchedule(body, { name: session.user.displayName });
  if (out.error) { json(res, 400, { error: out.error }); return; }
  audit(session, req, 'performance.schedule.create', String(d.id), out.schedule);
  json(res, 200, { ok: true, schedule: out.schedule });
});

route('PATCH', '/api/performance-schedules/:id', 'orchestrations:write', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM performance_schedules WHERE id = ?', Number(params.id));
  if (!row) { json(res, 404, { error: '排期不存在' }); return; }
  const d = db.get('SELECT * FROM devices WHERE id = ?', row.device_id);
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const out = performance.updateSchedule(row.id, await readBody(req));
  if (out && out.error) { json(res, 400, { error: out.error }); return; }
  audit(session, req, 'performance.schedule.update', String(row.id), { enabled: out.schedule.enabled });
  json(res, 200, { ok: true, schedule: out.schedule });
});

route('DELETE', '/api/performance-schedules/:id', 'orchestrations:write', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM performance_schedules WHERE id = ?', Number(params.id));
  if (!row) { json(res, 404, { error: '排期不存在' }); return; }
  const d = db.get('SELECT * FROM devices WHERE id = ?', row.device_id);
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  performance.deleteSchedule(row.id);
  audit(session, req, 'performance.schedule.delete', String(row.id), {});
  json(res, 200, { ok: true });
});

route('POST', '/api/performance-schedules/:id/run', 'orchestrations:write', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM performance_schedules WHERE id = ?', Number(params.id));
  if (!row) { json(res, 404, { error: '排期不存在' }); return; }
  const d = db.get('SELECT * FROM devices WHERE id = ?', row.device_id);
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const out = performance.runSchedule(row.id, { name: session.user.displayName }, { manual: true });
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, 'performance.schedule.run', d.sn, { scheduleId: row.id, blocked: !!out.blocked, runId: out.run ? out.run.id : 0 });
  json(res, out.blocked ? 409 : 200, { ok: !out.blocked, blocked: !!out.blocked, run: out.run, reason: out.reason || '' });
});

route('POST', '/api/performance-groups/run', 'orchestrations:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const program = performance.getProgram(body.programCode);
  if (!program || program.status !== 'published') { json(res, 404, { error: '节目不存在或未上架' }); return; }
  const ids = [...new Set((body.deviceIds || []).map(Number).filter(Boolean))].slice(0, 8);
  if (!ids.length) { json(res, 400, { error: '请选择至少一台设备' }); return; }
  const devices = [];
  for (const id of ids) {
    const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', id);
    if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: `设备不存在：${id}` }); return; }
    devices.push(d);
  }
  await Promise.all(devices.map((d) => performance.refreshAudioAvailability(d).catch(() => {})));
  const out = performance.startGroup(program, devices, { name: session.user.displayName }, { leadMs: body.leadMs });
  if (out.error) { json(res, out.error.status, out.error.body); return; }
  audit(session, req, 'performance.group.run', program.code, { groupKey: out.group.groupKey, devices: ids.length, skipped: out.skipped.length });
  json(res, 200, { ok: true, group: out.group, runs: out.runs, skipped: out.skipped, startAt: out.startAt });
});

route('GET', '/api/performance-groups/:key', 'orchestrations:read', async (req, res, params) => {
  const group = performance.groupDto(params.key);
  if (!group) { json(res, 404, { error: '多机演出不存在' }); return; }
  json(res, 200, { ok: true, group });
});

route('POST', '/api/performance-runs/:id/stop', 'orchestrations:write', async (req, res, params, session) => {
  const run = performance.getRun(params.id);
  if (!run) { json(res, 404, { error: '演出不存在' }); return; }
  const d = db.get('SELECT * FROM devices WHERE id = ?', run.deviceId);
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const out = performance.stop(d);
  audit(session, req, 'performance.run.stop', d.sn, { runId: run.id });
  json(res, 200, { ok: true, run: out });
});

route('POST', '/api/performance-groups/:key/stop', 'orchestrations:write', async (req, res, params, session) => {
  const group = performance.groupDto(params.key);
  if (!group) { json(res, 404, { error: '多机演出不存在' }); return; }
  for (const run of group.runs) {
    if (run.status !== 'running') continue;
    const d = db.get('SELECT * FROM devices WHERE id = ?', run.deviceId);
    if (d && canUseDevice(session.user, d)) performance.stop(d);
  }
  audit(session, req, 'performance.group.stop', group.groupKey, { runs: group.runs.length });
  json(res, 200, { ok: true, group: performance.groupDto(group.groupKey) });
});

route('GET', '/api/performance-runs', 'orchestrations:read', async (req, res, params, session) => {
  const url = new URL(req.url, 'http://local');
  const deviceId = Number(url.searchParams.get('deviceId') || 0);
  const runs = performance.recentRuns({ deviceId, limit: Number(url.searchParams.get('limit') || 30) });
  json(res, 200, { ok: true, runs, active: deviceId ? performance.activeRun(deviceId) : null });
});

route('POST', '/api/devices/discover', 'devices:write', async (req, res, params, session) => {
  const r = await hub.discover();
  audit(session, req, 'device.discover', 'mdns', { ok: r.ok });
  json(res, r.ok ? 200 : 502, r.data);
});

/* ---------------- Device groups ---------------- */

function groupDto(g, withMembers) {
  const org = g.org_id ? db.get('SELECT id, name FROM orgs WHERE id = ?', g.org_id) : null;
  const members = db.all(
    `SELECT m.*, d.sn, d.name, d.activation_status FROM device_group_members m JOIN devices d ON d.id = m.device_id
     WHERE m.group_id = ? AND d.deleted = 0 ORDER BY m.sort_order, m.id`, g.id
  );
  return {
    id: g.id, code: g.code, name: g.name, orgId: g.org_id, orgName: org ? org.name : '',
    type: g.type, description: g.description || '', status: g.status,
    memberCount: members.length,
    members: withMembers ? members.map((m) => ({
      id: m.id, deviceId: m.device_id, sn: m.sn, name: m.name, role: m.role,
      sortOrder: m.sort_order, activationStatus: m.activation_status,
    })) : undefined,
    createdAt: g.created_at, updatedAt: g.updated_at || null,
  };
}

route('GET', '/api/device-groups', 'devices:read', async (req, res, params, session) => {
  const type = req.query.get('type');
  const ids = orgScopeIds(session.user);
  let sql = 'SELECT * FROM device_groups WHERE 1=1';
  const args = [];
  if (ids) { sql += ` AND org_id IN (${ids.join(',')})`; }
  if (type) { sql += ' AND type = ?'; args.push(String(type)); }
  sql += ' ORDER BY id DESC';
  json(res, 200, { groups: db.all(sql, ...args).map((g) => groupDto(g, false)) });
});

route('GET', '/api/device-groups/:id', 'devices:read', async (req, res, params, session) => {
  const g = db.get('SELECT * FROM device_groups WHERE id = ?', Number(params.id));
  if (!g || !inOrgScope(session.user, g.org_id)) { json(res, 404, { error: '设备组不存在' }); return; }
  json(res, 200, { group: groupDto(g, true) });
});

route('POST', '/api/device-groups', 'devices:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const name = String(body.name || '').trim();
  if (!name) { json(res, 400, { error: '设备组名称必填' }); return; }
  const orgId = body.orgId ? Number(body.orgId) : (session.user.orgId || null);
  if (orgId && !inOrgScope(session.user, orgId)) { json(res, 403, { error: '无权在该机构下建设备组' }); return; }
  let code = String(body.code || '').trim().toUpperCase();
  if (code && !/^[A-Z0-9_-]{2,40}$/.test(code)) { json(res, 400, { error: '设备组编码格式不正确' }); return; }
  if (!code) code = `GRP-${Date.now().toString(36).toUpperCase()}`;
  if (db.get('SELECT id FROM device_groups WHERE code = ?', code)) { json(res, 409, { error: '设备组编码已存在' }); return; }
  const type = ['station', 'performance', 'display', 'test', 'custom'].includes(body.type) ? body.type : 'station';
  const r = db.run('INSERT INTO device_groups (code, name, org_id, type, description, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
    code, name, orgId, type, String(body.description || '').slice(0, 500), 'active', now(), now());
  audit(session, req, 'device_group.create', name, { id: Number(r.lastInsertRowid), orgId, type });
  const g = db.get('SELECT * FROM device_groups WHERE id = ?', Number(r.lastInsertRowid));
  json(res, 200, { ok: true, group: groupDto(g, true) });
});

route('PATCH', '/api/device-groups/:id', 'devices:write', async (req, res, params, session) => {
  const g = db.get('SELECT * FROM device_groups WHERE id = ?', Number(params.id));
  if (!g || !inOrgScope(session.user, g.org_id)) { json(res, 404, { error: '设备组不存在' }); return; }
  const body = await readBody(req);
  db.run('UPDATE device_groups SET name=?, type=?, description=?, status=?, updated_at=? WHERE id=?',
    body.name !== undefined ? String(body.name).trim() : g.name,
    body.type !== undefined && ['station', 'performance', 'display', 'test', 'custom'].includes(body.type) ? body.type : g.type,
    body.description !== undefined ? String(body.description).slice(0, 500) : g.description,
    body.status !== undefined ? (body.status === 'disabled' ? 'disabled' : 'active') : g.status,
    now(), g.id);
  audit(session, req, 'device_group.update', g.name, body);
  json(res, 200, { ok: true, group: groupDto(db.get('SELECT * FROM device_groups WHERE id = ?', g.id), true) });
});

route('DELETE', '/api/device-groups/:id', 'devices:write', async (req, res, params, session) => {
  const g = db.get('SELECT * FROM device_groups WHERE id = ?', Number(params.id));
  if (!g || !inOrgScope(session.user, g.org_id)) { json(res, 404, { error: '设备组不存在' }); return; }
  const used = db.get("SELECT COUNT(*) AS c FROM orchestrations WHERE target_type = 'group' AND target_config LIKE ?", `%${g.id}%`).c;
  if (used) { json(res, 409, { error: `该设备组被 ${used} 个能力编排引用，不能删除` }); return; }
  db.run('DELETE FROM device_groups WHERE id = ?', g.id);
  audit(session, req, 'device_group.delete', g.name, {});
  json(res, 200, { ok: true });
});

route('POST', '/api/device-groups/:id/members', 'devices:write', async (req, res, params, session) => {
  const g = db.get('SELECT * FROM device_groups WHERE id = ?', Number(params.id));
  if (!g || !inOrgScope(session.user, g.org_id)) { json(res, 404, { error: '设备组不存在' }); return; }
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const role = ['leader', 'member', 'backup'].includes(body.role) ? body.role : 'member';
  db.run(`INSERT INTO device_group_members (group_id, device_id, role, sort_order, created_at) VALUES (?,?,?,?,?)
    ON CONFLICT(group_id, device_id) DO UPDATE SET role = excluded.role, sort_order = excluded.sort_order`,
  g.id, d.id, role, clampInt(body.sortOrder, 0, 9999, 0), now());
  audit(session, req, 'device_group.member_add', g.name, { deviceId: d.id, role });
  json(res, 200, { ok: true, group: groupDto(g, true) });
});

route('DELETE', '/api/device-groups/:id/members/:deviceId', 'devices:write', async (req, res, params, session) => {
  const g = db.get('SELECT * FROM device_groups WHERE id = ?', Number(params.id));
  if (!g || !inOrgScope(session.user, g.org_id)) { json(res, 404, { error: '设备组不存在' }); return; }
  db.run('DELETE FROM device_group_members WHERE group_id = ? AND device_id = ?', g.id, Number(params.deviceId));
  audit(session, req, 'device_group.member_remove', g.name, { deviceId: Number(params.deviceId) });
  json(res, 200, { ok: true, group: groupDto(g, true) });
});

route('GET', '/api/app-users', 'devices:read', async (req, res, params, session) => {
  const q = String(new URL(req.url, 'http://local').searchParams.get('q') || '');
  const deviceId = Number(new URL(req.url, 'http://local').searchParams.get('deviceId') || 0);
  const orgIds = orgScopeIds(session.user);
  json(res, 200, { ok: true, users: appApi.listAppUsers({ q, deviceId, orgIds }) });
});

route('GET', '/api/app-users/:id', 'devices:read', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM app_users WHERE id = ?', Number(params.id));
  if (!canManageAppUser(session.user, row)) { json(res, 404, { error: '用户不存在' }); return; }
  const detail = appApi.appUserDetail(row.id);
  if (!detail) { json(res, 404, { error: '用户不存在' }); return; }
  json(res, 200, { ok: true, ...detail });
});

route('PATCH', '/api/app-users/:id', 'users:write', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM app_users WHERE id = ?', Number(params.id));
  if (!canManageAppUser(session.user, row)) { json(res, 404, { error: '用户不存在' }); return; }
  const body = await readBody(req);
  const actor = session.user.username || session.user.name || 'admin';
  const user = appApi.updateAppUser(row.id, {
    role: body.role, status: body.status, orgId: body.orgId, nickname: body.nickname,
    statusReason: body.statusReason, clearDeletionRequest: body.clearDeletionRequest,
  }, actor);
  audit(session, req, 'app.user.update', String(row.id), {
    role: user && user.role, status: user && user.status,
    statusReason: body.statusReason || '', clearDeletionRequest: !!body.clearDeletionRequest,
  });
  json(res, 200, { ok: true, user });
});

route('POST', '/api/app-users/:id/reset-password', 'users:write', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM app_users WHERE id = ?', Number(params.id));
  if (!canManageAppUser(session.user, row)) { json(res, 404, { error: '用户不存在' }); return; }
  const actor = session.user.username || session.user.name || 'admin';
  const out = appApi.adminResetPassword(row.id, actor);
  if (out.error) { json(res, 400, { error: out.error }); return; }
  audit(session, req, 'app.user.reset_password', String(row.id), {
    loginName: out.loginName, revokedSessions: out.revokedSessions,
  });
  json(res, 200, { ok: true, ...out });
});

route('POST', '/api/app-users/:id/logout-sessions', 'users:write', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM app_users WHERE id = ?', Number(params.id));
  if (!canManageAppUser(session.user, row)) { json(res, 404, { error: '用户不存在' }); return; }
  const out = db.run('DELETE FROM app_sessions WHERE user_id = ?', row.id);
  audit(session, req, 'app.user.logout_sessions', String(row.id), { removed: Number(out.changes) });
  json(res, 200, { ok: true, removed: Number(out.changes) });
});

route('GET', '/api/app-codes', 'devices:read', async (req, res, params, session) => {
  const url = new URL(req.url, 'http://local');
  const deviceId = Number(url.searchParams.get('deviceId') || 0);
  const d = deviceId ? db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', deviceId) : null;
  if (deviceId && (!d || !canUseDevice(session.user, d))) { json(res, 404, { error: '设备不存在' }); return; }
  let codes = appApi.listCodes({ deviceId });
  const orgIds = orgScopeIds(session.user);
  if (orgIds) {
    const allowed = new Set(db.all(`SELECT id FROM devices WHERE org_id IN (${orgIds.join(',')}) AND deleted = 0`).map((x) => x.id));
    codes = codes.filter((c) => allowed.has(c.deviceId));
  }
  json(res, 200, { ok: true, codes });
});

route('POST', '/api/devices/:id/app-code', 'devices:write', async (req, res, params, session) => {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.id));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const body = await readBody(req);
  const relation = ['owner', 'family', 'visitor'].includes(body.relation) ? body.relation : 'owner';
  const purpose = body.purpose === 'activation' ? 'activation' : 'invite';
  if (purpose === 'activation' && d.activation_status === 'active') {
    json(res, 409, { error: '设备已激活，邀请码请选择普通邀请用途' });
    return;
  }
  if (purpose === 'invite' && d.activation_status !== 'active') {
    json(res, 409, { error: '设备尚未激活，请先签发激活码' });
    return;
  }
  const issued = appApi.issueCode(d, {
    relation, purpose, ttlSeconds: body.ttlSeconds, note: body.note,
  }, {
    id: session.user.id, name: session.user.displayName,
    advisorUserId: d.advisor_user_id || (session.user.role === 'advisor' ? session.user.id : null),
  });
  audit(session, req, 'app.code.issue', d.sn, { relation, purpose, codeId: issued.id, ttl: issued.ttlSeconds });
  json(res, 200, { ok: true, code: issued });
});

route('DELETE', '/api/app-codes/:id', 'devices:write', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM app_bind_codes WHERE id = ?', Number(params.id));
  if (!row) { json(res, 404, { error: '绑定码不存在' }); return; }
  const d = db.get('SELECT * FROM devices WHERE id = ?', row.device_id);
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  appApi.revokeCode(row.id);
  audit(session, req, 'app.code.revoke', d.sn, { codeId: row.id });
  json(res, 200, { ok: true });
});

route('GET', '/api/media/:name', 'devices:read', async (req, res, params) => {
  const r = await hub.request(`/media/${encodeURIComponent(params.name)}`, { raw: true, timeout: 20000 });
  if (!r.ok || !r.res) { res.writeHead(r.status || 502); res.end('media unavailable'); return; }
  const buf = Buffer.from(await r.res.arrayBuffer());
  res.writeHead(200, {
    'Content-Type': r.res.headers.get('content-type') || 'audio/wav',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
  });
  res.end(buf);
});

route('POST', '/api/bindings', 'bindings:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  const scene = db.get('SELECT * FROM scenes WHERE id = ?', Number(body.sceneId));
  const persona = db.get('SELECT * FROM personas WHERE id = ?', Number(body.personaId));
  if (!d || !scene || !persona || !canUseDevice(session.user, d)) { json(res, 400, { error: '设备、场景或角色不存在' }); return; }
  const cur = latestBinding(d.id);
  const version = cur ? cur.version + 1 : 1;
  db.run('INSERT INTO bindings (device_id, scene_id, persona_id, version, published_by, published_at) VALUES (?,?,?,?,?,?)',
    d.id, scene.id, persona.id, version, session.user.displayName, now());
  db.run('INSERT INTO config_versions (device_id, version, snapshot, status, created_by, created_at) VALUES (?,?,?,?,?,?)',
    d.id, version, toJson({ sceneId: scene.id, personaId: persona.id }), 'published', session.user.displayName, now());
  if (d.protocol === 'aicontrol') await pushAicontrolPersona(d, persona);
  audit(session, req, 'binding.publish', d.sn, { version, sceneId: scene.id, personaId: persona.id });
  const r = await syncHub(session, req, 'binding.publish', d.sn);
  json(res, r.ok ? 200 : 502, { ok: r.ok, version, hub: r.data || r });
});

/* ---------------- Scenes & personas ---------------- */

const SCENE_CATEGORIES = ['service', 'home', 'exhibition', 'performance', 'education', 'health', 'custom'];
const SCENE_CATEGORY_LABELS = {
  service: '服务站', home: '家庭', exhibition: '展厅接待', performance: '演艺活动',
  education: '教育宣讲', health: '健康关怀', custom: '自定义',
};

function sceneDto(s) {
  const pkg = parseJson(s.package, {});
  const persona = pkg.personaId ? db.get('SELECT id, name FROM personas WHERE id = ? AND deleted = 0', Number(pkg.personaId)) : null;
  const skillNames = (pkg.skillCodes || []).map((code) => {
    const row = db.get('SELECT name FROM skills WHERE code = ?', code);
    return { code, name: row ? row.name : code };
  });
  const orchNames = (pkg.orchestrationCodes || []).map((code) => {
    const row = db.get('SELECT name FROM orchestrations WHERE code = ?', code);
    return { code, name: row ? row.name : code };
  });
  return {
    ...s,
    feature_flags: parseJson(s.feature_flags, {}), vision: parseJson(s.vision, {}),
    tags: parseJson(s.tags, []),
    categoryLabel: SCENE_CATEGORY_LABELS[s.category] || s.category || '自定义',
    package: {
      personaId: pkg.personaId || null, personaName: persona ? persona.name : '',
      skillCodes: pkg.skillCodes || [], skills: skillNames,
      orchestrationCodes: pkg.orchestrationCodes || [], orchestrations: orchNames,
      deviceGroupType: pkg.deviceGroupType || '', checklist: pkg.checklist || [],
      highRisk: !!pkg.highRisk, acceptanceNotes: pkg.acceptanceNotes || '',
    },
    version: s.version || 1,
  };
}

function validateScenePackage(session, pkg) {
  const out = {
    personaId: pkg.personaId ? Number(pkg.personaId) : null,
    skillCodes: Array.isArray(pkg.skillCodes) ? [...new Set(pkg.skillCodes.map(String).filter(Boolean))].slice(0, 50) : [],
    orchestrationCodes: Array.isArray(pkg.orchestrationCodes) ? [...new Set(pkg.orchestrationCodes.map(String).filter(Boolean))].slice(0, 50) : [],
    deviceGroupType: String(pkg.deviceGroupType || '').slice(0, 40),
    checklist: Array.isArray(pkg.checklist) ? pkg.checklist.map((x) => String(x).slice(0, 200)).filter(Boolean).slice(0, 30) : [],
    highRisk: !!pkg.highRisk,
    acceptanceNotes: String(pkg.acceptanceNotes || '').slice(0, 1000),
  };
  if (out.personaId) {
    const p = db.get('SELECT id FROM personas WHERE id = ? AND deleted = 0', out.personaId);
    if (!p) throw new Error('默认人设不存在');
  }
  for (const code of out.skillCodes) if (!db.get('SELECT id FROM skills WHERE code = ?', code)) throw new Error(`工作技能不存在：${code}`);
  for (const code of out.orchestrationCodes) if (!db.get('SELECT id FROM orchestrations WHERE code = ?', code)) throw new Error(`能力编排不存在：${code}`);
  return out;
}

route('GET', '/api/scenes', 'scenes:read', async (req, res, params, session) => {
  const category = req.query.get('category');
  const scopeIds = orgScopeIds(session.user);
  let sql = 'SELECT * FROM scenes WHERE 1=1';
  if (scopeIds) sql += ` AND (org_id IS NULL OR org_id IN (${scopeIds.join(',')}))`;
  const args = [];
  if (category) { sql += ' AND category = ?'; args.push(String(category)); }
  sql += ' ORDER BY id';
  json(res, 200, {
    scenes: db.all(sql, ...args).map(sceneDto),
    categories: SCENE_CATEGORIES.map((value) => ({ value, label: SCENE_CATEGORY_LABELS[value] })),
  });
});

route('POST', '/api/scenes', 'scenes:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const code = String(body.code || '').trim();
  if (!code || !body.name) { json(res, 400, { error: '场景编码和名称必填' }); return; }
  if (!/^[a-z0-9_:-]{2,60}$/i.test(code)) { json(res, 400, { error: '场景编码仅支持字母数字下划线冒号短横线' }); return; }
  let pkg;
  try { pkg = validateScenePackage(session, body.package || {}); } catch (e) { json(res, 400, { error: e.message }); return; }
  const orgId = body.orgId ? Number(body.orgId) : null;
  if (orgId && !inOrgScope(session.user, orgId)) { json(res, 403, { error: '无权归到该机构' }); return; }
  const category = SCENE_CATEGORIES.includes(body.category) ? body.category : 'service';
  const status = ['draft', 'published', 'active', 'disabled'].includes(body.status) ? body.status : 'draft';
  try {
    const r = db.run(`INSERT INTO scenes (code, name, description, category, tags, package, org_id, version,
      published_at, published_by, feature_flags, vision, status, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    code, String(body.name), String(body.description || ''), category,
    toJson(Array.isArray(body.tags) ? body.tags.map(String).slice(0, 20) : []), toJson(pkg), orgId, 1,
    status === 'published' || status === 'active' ? now() : null, status === 'published' || status === 'active' ? session.user.displayName : null,
    toJson(body.featureFlags || {}), toJson(body.vision || {}), status, now(), now());
    audit(session, req, 'scene.create', code, { id: Number(r.lastInsertRowid), category });
    const s = db.get('SELECT * FROM scenes WHERE id = ?', Number(r.lastInsertRowid));
    json(res, 200, { ok: true, id: s.id, scene: sceneDto(s) });
  } catch {
    json(res, 409, { error: '场景编码已存在' });
  }
});

route('PATCH', '/api/scenes/:id', 'scenes:write', async (req, res, params, session) => {
  const s = db.get('SELECT * FROM scenes WHERE id = ?', Number(params.id));
  if (!s) { json(res, 404, { error: '场景不存在' }); return; }
  const body = await readBody(req);
  let pkg = parseJson(s.package, {});
  if (body.package !== undefined) {
    try { pkg = validateScenePackage(session, body.package || {}); } catch (e) { json(res, 400, { error: e.message }); return; }
  }
  db.run(`UPDATE scenes SET name=?, description=?, category=?, tags=?, package=?, feature_flags=?, vision=?, status=?, updated_at=? WHERE id=?`,
    body.name !== undefined ? String(body.name) : s.name,
    body.description !== undefined ? String(body.description) : s.description,
    body.category !== undefined && SCENE_CATEGORIES.includes(body.category) ? body.category : s.category,
    body.tags !== undefined ? toJson(Array.isArray(body.tags) ? body.tags.map(String).slice(0, 20) : []) : s.tags,
    toJson(pkg),
    body.featureFlags !== undefined ? toJson(body.featureFlags) : s.feature_flags,
    body.vision !== undefined ? toJson(body.vision) : s.vision,
    body.status !== undefined ? String(body.status) : s.status, now(), s.id);
  audit(session, req, 'scene.update', s.code, body);
  json(res, 200, { ok: true, scene: sceneDto(db.get('SELECT * FROM scenes WHERE id = ?', s.id)) });
});

route('POST', '/api/scenes/import-presets', 'scenes:write', async (req, res, params, session) => {
  const r = scenePresets.importPresets(session.user.displayName);
  audit(session, req, 'scene.import_presets', 'presets', r);
  json(res, 200, r);
});

route('POST', '/api/scenes/:id/publish', 'scenes:write', async (req, res, params, session) => {
  const s = db.get('SELECT * FROM scenes WHERE id = ?', Number(params.id));
  if (!s) { json(res, 404, { error: '场景不存在' }); return; }
  db.run("UPDATE scenes SET status='published', version=version+1, published_at=?, published_by=?, updated_at=? WHERE id=?",
    now(), session.user.displayName, now(), s.id);
  audit(session, req, 'scene.publish', s.code, { version: (s.version || 1) + 1 });
  json(res, 200, { ok: true, scene: sceneDto(db.get('SELECT * FROM scenes WHERE id = ?', s.id)) });
});

route('POST', '/api/scenes/:id/clone', 'scenes:write', async (req, res, params, session) => {
  const s = db.get('SELECT * FROM scenes WHERE id = ?', Number(params.id));
  if (!s) { json(res, 404, { error: '场景不存在' }); return; }
  const body = await readBody(req);
  let code = String(body.code || `${s.code}_copy_${Date.now().toString(36)}`).trim();
  if (!/^[a-z0-9_:-]{2,60}$/i.test(code)) { json(res, 400, { error: '克隆编码格式不正确' }); return; }
  let n = 1;
  while (db.get('SELECT id FROM scenes WHERE code = ?', code)) code = `${s.code}_copy_${Date.now().toString(36)}_${n++}`;
  const r = db.run(`INSERT INTO scenes (code, name, description, category, tags, package, org_id, version,
    feature_flags, vision, status, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  code, String(body.name || `${s.name}（副本）`).slice(0, 60), s.description, s.category, s.tags, s.package, s.org_id, 1,
  s.feature_flags, s.vision, 'draft', now(), now());
  audit(session, req, 'scene.clone', s.code, { newCode: code });
  json(res, 200, { ok: true, id: Number(r.lastInsertRowid), scene: sceneDto(db.get('SELECT * FROM scenes WHERE id = ?', Number(r.lastInsertRowid))) });
});

route('POST', '/api/scenes/:id/apply', 'bindings:write', async (req, res, params, session) => {
  const s = db.get('SELECT * FROM scenes WHERE id = ?', Number(params.id));
  if (!s) { json(res, 404, { error: '场景不存在' }); return; }
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const pkg = parseJson(s.package, {});
  if (!pkg.personaId) { json(res, 400, { error: '该场景包未配置默认人设，不能直接部署' }); return; }
  const persona = db.get('SELECT * FROM personas WHERE id = ? AND deleted = 0', Number(pkg.personaId));
  if (!persona) { json(res, 400, { error: '场景默认人设已失效' }); return; }
  const current = latestBinding(d.id);
  const version = ((current && current.version) || 0) + 1;
  db.run('INSERT INTO bindings (device_id, scene_id, persona_id, version, published_by, published_at) VALUES (?,?,?,?,?,?)',
    d.id, s.id, persona.id, version, session.user.displayName, now());
  db.run('INSERT INTO config_versions (device_id, version, snapshot, status, created_by, created_at) VALUES (?,?,?,?,?,?)',
    d.id, version, toJson({ sceneId: s.id, personaId: persona.id, scenePackage: pkg }), 'published', session.user.displayName, now());
  audit(session, req, 'scene.apply', s.code, { device: d.sn, version });
  const r = await syncHub(session, req, 'scene.apply', d.sn);
  json(res, r.ok ? 200 : 502, { ok: r.ok, version, device: deviceDto(db.get('SELECT * FROM devices WHERE id = ?', d.id)), hub: r.data || r });
});

route('DELETE', '/api/scenes/:id', 'scenes:write', async (req, res, params, session) => {
  const s = db.get('SELECT * FROM scenes WHERE id = ?', Number(params.id));
  if (!s) { json(res, 404, { error: '场景不存在' }); return; }
  const used = db.get('SELECT COUNT(*) AS c FROM bindings WHERE scene_id = ?', s.id).c;
  if (used) { json(res, 409, { error: `该场景已被 ${used} 个绑定使用，不能删除` }); return; }
  db.run('DELETE FROM scenes WHERE id = ?', s.id);
  audit(session, req, 'scene.delete', s.code, {});
  json(res, 200, { ok: true });
});

route('GET', '/api/voices', 'personas:read', async (req, res) => {
  json(res, 200, { voices: voiceEnroll.list(), defaults: voiceEnroll.defaults(), endpoint: voiceEnroll.endpoint() });
});

route('POST', '/api/voices/enroll', 'personas:write', async (req, res, params, session) => {
  const body = await readBody(req, 32 * 1024 * 1024);
  const audio = body.audioBase64 || body.audio || '';
  if (!audio) { json(res, 400, { error: '缺少 WAV 音频（audioBase64 或 data URL）' }); return; }
  try {
    const profile = await voiceEnroll.enroll({
      name: body.name, audio, mime: body.mime || 'audio/wav',
      createRealtime: body.createRealtime !== false, createdBy: session.user.displayName,
    });
    audit(session, req, 'voice.enroll', profile.voiceId, { id: profile.id, durationMs: profile.durationMs, status: profile.status });
    json(res, 200, { ok: true, voice: profile, realtime: !!profile.realtimeVoiceId });
  } catch (e) {
    json(res, 502, { error: e.message });
  }
});

route('POST', '/api/voices/:id/audition', 'hub:test', async (req, res, params, session) => {
  const body = await readBody(req);
  try {
    const r = await voiceEnroll.audition(params.id, body.text);
    audit(session, req, 'voice.audition', String(params.id), { bytes: r.bytes, latencyMs: r.latencyMs });
    json(res, 200, { ok: true, ...r });
  } catch (e) {
    const code = e.code || 'tts_error';
    json(res, 502, { ok: false, code, message: e.message, error: `[code ${code}] ${e.message}`, hint: '请检查 TTS 提供方配置、额度与音色状态', detail: e.message });
  }
});

route('POST', '/api/voices/:id/publish', 'personas:write', async (req, res, params, session) => {
  const body = await readBody(req);
  try {
    const r = voiceEnroll.publish(params.id, { personaId: body.personaId, deviceId: body.deviceId });
    audit(session, req, 'voice.publish', r.voiceId, r);
    const hubResult = await syncHub(session, req, 'voice.publish', `persona:${r.personaId}`);
    json(res, hubResult.ok ? 200 : 502, { ok: hubResult.ok, ...r, hub: hubResult.data || hubResult });
  } catch (e) {
    json(res, 400, { error: e.message });
  }
});

route('POST', '/api/voices/:id/fallback', 'personas:write', async (req, res, params, session) => {
  const body = await readBody(req);
  try {
    const r = voiceEnroll.fallback(params.id === 'default' ? 0 : params.id, { personaId: body.personaId, deviceId: body.deviceId });
    audit(session, req, 'voice.fallback', String(r.personaId), r);
    const hubResult = await syncHub(session, req, 'voice.fallback', `persona:${r.personaId}`);
    json(res, hubResult.ok ? 200 : 502, { ok: hubResult.ok, ...r, hub: hubResult.data || hubResult });
  } catch (e) {
    json(res, 400, { error: e.message });
  }
});

route('POST', '/api/voices/fallback', 'personas:write', async (req, res, params, session) => {
  const body = await readBody(req);
  try {
    const r = voiceEnroll.fallback(0, { personaId: body.personaId, deviceId: body.deviceId });
    audit(session, req, 'voice.fallback', String(r.personaId), r);
    const hubResult = await syncHub(session, req, 'voice.fallback', `persona:${r.personaId}`);
    json(res, hubResult.ok ? 200 : 502, { ok: hubResult.ok, ...r, hub: hubResult.data || hubResult });
  } catch (e) {
    json(res, 400, { error: e.message });
  }
});

route('DELETE', '/api/voices/:id', 'personas:write', async (req, res, params, session) => {
  const p = voiceEnroll.get(params.id);
  if (!p) { json(res, 404, { error: '音色不存在' }); return; }
  db.run('UPDATE voice_profiles SET deleted = 1, updated_at = ? WHERE id = ?', now(), Number(params.id));
  audit(session, req, 'voice.delete', p.voiceId, {});
  json(res, 200, { ok: true });
});

function personaDto(p) {
  const profile = personaPrompt.normalizeProfile(parseJson(p.profile, {}));
  const prompt = personaPrompt.buildPersonaPrompt({ name: p.name, system_prompt: p.system_prompt, profile });
  return {
    ...p, profile, action_bindings: parseJson(p.action_bindings, {}),
    realtimeVoice: p.realtime_voice || '', voiceProfileId: p.voice_profile_id || null,
    prompt_effective: prompt, prompt_length: prompt.length,
  };
}

function presetDto(p) {
  const profile = personaPrompt.normalizeProfile(p.profile);
  const prompt = personaPrompt.buildPersonaPrompt({ name: p.name, system_prompt: p.systemPrompt || '', profile });
  return { ...p, profile, prompt_effective: prompt, prompt_length: prompt.length };
}

route('GET', '/api/persona-presets', 'personas:read', async (req, res) => {
  json(res, 200, { presets: personaPresets.presets.map(presetDto) });
});

route('POST', '/api/persona-presets/:code/clone', 'personas:write', async (req, res, params, session) => {
  const preset = personaPresets.presets.find((p) => p.code === params.code);
  if (!preset) { json(res, 404, { error: '角色模板不存在' }); return; }
  const body = await readBody(req);
  const profile = personaPrompt.normalizeProfile(preset.profile);
  const name = String(body.name || preset.name).slice(0, 60);
  const sceneId = body.sceneId ? Number(body.sceneId) : null;
  const r = db.run('INSERT INTO personas (name, scene_id, system_prompt, tts_voice, speech_rate, volume, greeting, action_bindings, profile, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    name, sceneId, String(preset.systemPrompt || ''), preset.voice, preset.speechRate, preset.volume,
    preset.greeting, '{}', toJson(profile), 'active', now(), now());
  const id = Number(r.lastInsertRowid);
  let version = null;
  let target = null;
  if (body.deviceId) {
    const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
    if (d && canUseDevice(session.user, d)) {
      const cur = latestBinding(d.id);
      version = cur ? cur.version + 1 : 1;
      db.run('INSERT INTO bindings (device_id, scene_id, persona_id, version, published_by, published_at) VALUES (?,?,?,?,?,?)',
        d.id, sceneId || (cur && cur.scene_id) || 1, id, version, session.user.displayName, now());
      db.run('INSERT INTO config_versions (device_id, version, snapshot, status, created_by, created_at) VALUES (?,?,?,?,?,?)',
        d.id, version, toJson({ personaId: id, sceneId }), 'published', session.user.displayName, now());
      const fresh = db.get('SELECT * FROM personas WHERE id = ?', id);
      if (d.protocol === 'aicontrol') await pushAicontrolPersona(d, fresh);
      await syncHub(session, req, 'persona.clone.bind', d.sn);
      target = { id: d.id, name: d.name, sn: d.sn, version };
    }
  }
  audit(session, req, 'persona.clone', preset.code, { id, name, deviceId: body.deviceId || null, version });
  json(res, 200, { ok: true, id, name, device: target });
});

route('GET', '/api/personas', 'personas:read', async (req, res) => {
  json(res, 200, { personas: db.all('SELECT * FROM personas WHERE deleted = 0 ORDER BY id').map(personaDto) });
});

route('POST', '/api/personas/preview', 'personas:write', async (req, res) => {
  const body = await readBody(req);
  const profile = personaPrompt.normalizeProfile(body.profile || {});
  const prompt = personaPrompt.buildPersonaPrompt({ name: body.name || '未命名角色', system_prompt: body.systemPrompt || '', profile });
  json(res, 200, { ok: true, prompt, length: prompt.length, profile });
});

route('POST', '/api/personas', 'personas:write', async (req, res, params, session) => {
  const body = await readBody(req);
  if (!body.name) { json(res, 400, { error: '角色名称必填' }); return; }
  const profile = personaPrompt.normalizeProfile(body.profile || {});
  const r = db.run('INSERT INTO personas (name, scene_id, system_prompt, tts_voice, speech_rate, volume, greeting, action_bindings, profile, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    String(body.name), body.sceneId ? Number(body.sceneId) : null, String(body.systemPrompt || ''),
    String(body.ttsVoice || 'longanhuan_v3.1'), Number(body.speechRate) || 1, Number(body.volume) || 0.6,
    String(body.greeting || ''), toJson(body.actionBindings || {}), toJson(profile), 'active', now(), now());
  audit(session, req, 'persona.create', String(body.name), { id: Number(r.lastInsertRowid) });
  json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
});

route('PATCH', '/api/personas/:id', 'personas:write', async (req, res, params, session) => {
  const p = db.get('SELECT * FROM personas WHERE id = ?', Number(params.id));
  if (!p) { json(res, 404, { error: '角色不存在' }); return; }
  const body = await readBody(req);
  const profile = body.profile !== undefined ? personaPrompt.normalizeProfile(body.profile) : personaPrompt.normalizeProfile(parseJson(p.profile, {}));
  db.run(`UPDATE personas SET name=?, scene_id=?, system_prompt=?, tts_voice=?, speech_rate=?, volume=?, greeting=?,
    action_bindings=?, profile=?, status=?, updated_at=? WHERE id=?`,
    body.name !== undefined ? String(body.name) : p.name,
    body.sceneId !== undefined ? (body.sceneId ? Number(body.sceneId) : null) : p.scene_id,
    body.systemPrompt !== undefined ? String(body.systemPrompt) : p.system_prompt,
    body.ttsVoice !== undefined ? String(body.ttsVoice) : p.tts_voice,
    body.speechRate !== undefined ? Number(body.speechRate) : p.speech_rate,
    body.volume !== undefined ? Number(body.volume) : p.volume,
    body.greeting !== undefined ? String(body.greeting) : p.greeting,
    body.actionBindings !== undefined ? toJson(body.actionBindings) : p.action_bindings,
    toJson(profile),
    body.status !== undefined ? String(body.status) : p.status, now(), p.id);
  audit(session, req, 'persona.update', p.name, { id: p.id });
  const fresh = db.get('SELECT * FROM personas WHERE id = ?', p.id);
  const bound = db.all(
    `SELECT d.* FROM devices d WHERE d.deleted = 0 AND (
       SELECT b.persona_id FROM bindings b WHERE b.device_id = d.id ORDER BY b.version DESC LIMIT 1
     ) = ?`, p.id
  );
  let pushed = 0;
  for (const dev of bound) {
    if (dev.protocol === 'aicontrol') {
      const r = await pushAicontrolPersona(dev, fresh);
      if (r && r.ok) pushed += 1;
    }
  }
  if (bound.length) await syncHub(session, req, 'persona.update', p.name);
  json(res, 200, { ok: true, devices: bound.length, pushed });
});

route('DELETE', '/api/personas/:id', 'personas:write', async (req, res, params, session) => {
  const p = db.get('SELECT * FROM personas WHERE id = ?', Number(params.id));
  if (!p) { json(res, 404, { error: '角色不存在' }); return; }
  const used = db.get(
    `SELECT COUNT(*) AS c FROM devices d WHERE d.deleted = 0 AND (
       SELECT b.persona_id FROM bindings b WHERE b.device_id = d.id ORDER BY b.version DESC LIMIT 1
     ) = ?`, p.id
  ).c;
  if (used) { json(res, 409, { error: `该角色当前仍被 ${used} 台设备使用，不能删除` }); return; }
  db.run('UPDATE personas SET deleted = 1, status = ?, updated_at = ? WHERE id = ?', 'disabled', now(), p.id);
  audit(session, req, 'persona.delete', p.name, {});
  json(res, 200, { ok: true });
});

/* ---------------- Knowledge ---------------- */

function kbDto(k, withBody) {
  return {
    id: k.id, title: k.title, body: withBody ? k.body : undefined,
    excerpt: String(k.body || '').slice(0, 100),
    sourceDept: k.source_dept, publishDate: k.publish_date, region: k.region, expiresAt: k.expires_at,
    category: k.category, tags: parseJson(k.tags, []), status: k.status,
    createdBy: k.created_by, reviewedBy: k.reviewed_by, createdAt: k.created_at, updatedAt: k.updated_at,
    xaDocId: k.xa_doc_id || '', aicontrolSynced: !!k.xa_doc_id,
    expired: !!(k.expires_at && k.expires_at < new Date().toISOString().slice(0, 10)),
  };
}

route('GET', '/api/kb', 'kb:read', async (req, res) => {
  const status = req.query.get('status') || '';
  const category = req.query.get('category') || '';
  const q = String(req.query.get('q') || '').trim();
  const page = clampInt(req.query.get('page'), 1, 100000, 1);
  const pageSize = clampInt(req.query.get('pageSize'), 1, 100, 20);
  const where = [];
  const args = [];
  if (status) { where.push('status = ?'); args.push(status); }
  if (category === '__none__') where.push("(category IS NULL OR category = '')");
  else if (category) { where.push('category = ?'); args.push(category); }
  if (q) {
    where.push('(title LIKE ? OR body LIKE ? OR source_dept LIKE ? OR category LIKE ? OR tags LIKE ?)');
    for (let i = 0; i < 5; i++) args.push(`%${q}%`);
  }
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const total = db.get(`SELECT COUNT(*) AS c FROM kb_docs${clause}`, ...args).c;
  const rows = db.all(`SELECT * FROM kb_docs${clause} ORDER BY updated_at DESC LIMIT ? OFFSET ?`, ...args, pageSize, (page - 1) * pageSize);
  json(res, 200, { docs: rows.map((k) => kbDto(k, false)), total, page, pageSize });
});

route('GET', '/api/content-categories', 'kb:read', async (req, res) => {
  const scope = req.query.get('scope') === 'phrase' ? 'phrase' : 'kb';
  contentCategories.ensureScope(scope);
  json(res, 200, { ...contentCategories.counts(scope), scope });
});

route('POST', '/api/content-categories', null, async (req, res, params, session) => {
  if (!auth.can(session.user, 'kb:write') && !auth.can(session.user, 'phrases:write')) { json(res, 403, { error: '没有分类管理权限' }); return; }
  const body = await readBody(req);
  const scope = body.scope === 'phrase' ? 'phrase' : 'kb';
  try {
    const row = contentCategories.create(scope, body);
    audit(session, req, 'content_category.create', `${scope}:${row.name}`, row);
    json(res, 200, { ok: true, category: row });
  } catch (e) { json(res, 400, { error: e.message }); }
});

route('PATCH', '/api/content-categories/:id', null, async (req, res, params, session) => {
  if (!auth.can(session.user, 'kb:write') && !auth.can(session.user, 'phrases:write')) { json(res, 403, { error: '没有分类管理权限' }); return; }
  const body = await readBody(req);
  try {
    const row = contentCategories.update(Number(params.id), body);
    audit(session, req, 'content_category.update', String(row.id), row);
    json(res, 200, { ok: true, category: row });
  } catch (e) { json(res, 400, { error: e.message }); }
});

route('DELETE', '/api/content-categories/:id', null, async (req, res, params, session) => {
  if (!auth.can(session.user, 'kb:write') && !auth.can(session.user, 'phrases:write')) { json(res, 403, { error: '没有分类管理权限' }); return; }
  try {
    contentCategories.remove(Number(params.id));
    audit(session, req, 'content_category.delete', String(params.id), {});
    json(res, 200, { ok: true });
  } catch (e) { json(res, 400, { error: e.message }); }
});

route('POST', '/api/content/sync', null, async (req, res, params, session) => {
  const body = await readBody(req);
  const type = body.type === 'phrase' ? 'phrase' : 'kb';
  if (type === 'kb' && !auth.can(session.user, 'kb:publish')) { json(res, 403, { error: '没有资料同步权限' }); return; }
  if (type === 'phrase' && !auth.can(session.user, 'phrases:write')) { json(res, 403, { error: '没有话术同步权限' }); return; }
  const r = await syncHub(session, req, `content.sync.${type}`, type);
  let aicontrol = null;
  if (type === 'kb' && config.get().controlMode !== 'companion') {
    const docs = publishedKb();
    let synced = 0;
    for (const doc of docs) {
      const one = await syncKbToAicontrol(doc);
      if (one.ok) synced += 1;
    }
    aicontrol = { ok: synced === docs.length, docs: docs.length, synced };
  }
  const snapshot = buildSnapshot();
  json(res, r.ok ? 200 : 502, { ok: r.ok, type, devices: snapshot.devices.length, docs: type === 'kb' ? snapshot.kb.length : snapshot.phrases.length, aicontrol });
});

route('POST', '/api/kb', 'kb:write', async (req, res, params, session) => {
  const body = await readBody(req, 4 * 1024 * 1024);
  const title = String(body.title || '').trim();
  const text = String(body.body || '').trim();
  const dept = String(body.sourceDept || '').trim();
  if (!title || !text || !dept) { json(res, 400, { error: '标题、正文、来源部门必填' }); return; }
  const r = db.run('INSERT INTO kb_docs (title, body, source_dept, publish_date, region, expires_at, category, tags, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    title, text, dept, String(body.publishDate || ''), String(body.region || ''), String(body.expiresAt || ''),
    String(body.category || ''), toJson(body.tags || []), 'draft', session.user.displayName, now(), now());
  audit(session, req, 'kb.create', title, { id: Number(r.lastInsertRowid) });
  json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
});

route('GET', '/api/kb/:id', 'kb:read', async (req, res, params) => {
  const k = db.get('SELECT * FROM kb_docs WHERE id = ?', Number(params.id));
  if (!k) { json(res, 404, { error: '资料不存在' }); return; }
  json(res, 200, { doc: kbDto(k, true) });
});

route('PATCH', '/api/kb/:id', 'kb:write', async (req, res, params, session) => {
  const k = db.get('SELECT * FROM kb_docs WHERE id = ?', Number(params.id));
  if (!k) { json(res, 404, { error: '资料不存在' }); return; }
  const body = await readBody(req, 4 * 1024 * 1024);
  const nextBody = body.body !== undefined ? String(body.body) : k.body;
  let status = body.status !== undefined ? String(body.status) : k.status;
  if (body.body !== undefined && body.body !== k.body && status === 'published') status = 'pending';
  db.run('UPDATE kb_docs SET title=?, body=?, source_dept=?, publish_date=?, region=?, expires_at=?, category=?, tags=?, status=?, updated_at=? WHERE id=?',
    body.title !== undefined ? String(body.title) : k.title, nextBody,
    body.sourceDept !== undefined ? String(body.sourceDept) : k.source_dept,
    body.publishDate !== undefined ? String(body.publishDate) : k.publish_date,
    body.region !== undefined ? String(body.region) : k.region,
    body.expiresAt !== undefined ? String(body.expiresAt) : k.expires_at,
    body.category !== undefined ? String(body.category) : k.category,
    body.tags !== undefined ? toJson(body.tags) : k.tags,
    status, now(), k.id);
  audit(session, req, 'kb.update', k.title, { status });
  json(res, 200, { ok: true, status });
});

route('POST', '/api/kb/:id/status', 'kb:submit', async (req, res, params, session) => {
  const k = db.get('SELECT * FROM kb_docs WHERE id = ?', Number(params.id));
  if (!k) { json(res, 404, { error: '资料不存在' }); return; }
  const body = await readBody(req);
  const target = String(body.status || '');
  if (!['draft', 'pending', 'published', 'archived'].includes(target)) { json(res, 400, { error: '非法状态' }); return; }
  if (target === 'published' && !auth.can(session.user, 'kb:publish')) { json(res, 403, { error: '没有发布权限' }); return; }
  db.run('UPDATE kb_docs SET status = ?, reviewed_by = ?, updated_at = ? WHERE id = ?',
    target, target === 'published' ? session.user.displayName : k.reviewed_by, now(), k.id);
  const auditAction = { published: 'kb.publish', archived: 'kb.archive', pending: 'kb.submit', draft: 'kb.draft' }[target] || `kb.${target}`;
  audit(session, req, auditAction, k.title, { from: k.status, to: target });
  if (target === 'published' || target === 'archived') await syncHub(session, req, `kb.${target}`, k.title);
  let aicontrolSync = null;
  const fresh = db.get('SELECT * FROM kb_docs WHERE id = ?', k.id);
  if (target === 'published') aicontrolSync = await syncKbToAicontrol(fresh);
  else if (target === 'archived') aicontrolSync = await removeKbFromAicontrol(fresh);
  json(res, 200, { ok: true, status: target, aicontrol: aicontrolSync });
});

route('DELETE', '/api/kb/:id', 'kb:delete', async (req, res, params, session) => {
  const k = db.get('SELECT * FROM kb_docs WHERE id = ?', Number(params.id));
  if (!k) { json(res, 404, { error: '资料不存在' }); return; }
  if (k.status === 'published' && session.user.role !== 'super_admin') { json(res, 403, { error: '已发布资料仅超级管理员可删除' }); return; }
  db.run('DELETE FROM kb_docs WHERE id = ?', k.id);
  audit(session, req, 'kb.delete', k.title, { status: k.status });
  if (k.status === 'published') await syncHub(session, req, 'kb.delete', k.title);
  if (k.xa_doc_id) await removeKbFromAicontrol(k);
  json(res, 200, { ok: true });
});

route('POST', '/api/kb/search', 'kb:read', async (req, res) => {
  const body = await readBody(req);
  const q = String(body.q || '');
  const topK = body.topK || 5;
  const remote = await hub.request('/kb/search', { method: 'POST', body: { q, topK }, timeout: 20000 });
  if (remote.ok) { json(res, 200, remote.data); return; }
  const docs = publishedKb().filter((k) => !k.expires_at || k.expires_at >= new Date().toISOString().slice(0, 10));
  json(res, 200, { mode: 'lexical', fallback: remote.data && remote.data.error, hits: kbSearch.search(docs, q, topK) });
});

route('POST', '/api/kb/sync-robot', 'kb:publish', async (req, res, params, session) => {
  const r = await syncHub(session, req, 'kb.sync.robot', 'kb');
  json(res, r.ok ? 200 : 502, { ok: r.ok, devices: buildSnapshot().devices.length, docs: buildSnapshot().kb.length });
});

route('POST', '/api/kb/sync-aicontrol', 'kb:publish', async (req, res, params, session) => {
  const docs = publishedKb();
  let ok = 0;
  let failed = 0;
  for (const doc of docs) {
    const r = await syncKbToAicontrol(doc);
    if (r.ok) ok += 1; else failed += 1;
  }
  audit(session, req, 'kb.sync.aicontrol', 'runtime', { docs: docs.length, ok, failed });
  json(res, 200, { ok: true, docs: docs.length, synced: ok, failed });
});

/* ---------------- Conversations ---------------- */

route('GET', '/api/turns', 'conversations:read', async (req, res, params, session) => {
  const limit = clampInt(req.query.get('limit'), 1, 500, 100);
  const offset = clampInt(req.query.get('offset'), 0, 1000000, 0);
  const deviceId = req.query.get('deviceId');
  const q = req.query.get('q');
  const args = [];
  let sql = `SELECT t.*, d.name AS device_name, d.sn FROM turns t LEFT JOIN devices d ON d.id = t.device_id WHERE 1=1`;
  if (deviceId) { sql += ' AND t.device_id = ?'; args.push(Number(deviceId)); }
  if (q) { sql += ' AND (t.user_text LIKE ? OR t.assistant_text LIKE ?)'; args.push(`%${q}%`, `%${q}%`); }
  sql += deviceScope(session.user);
  sql += ' ORDER BY t.ts DESC LIMIT ? OFFSET ?';
  args.push(limit, offset);
  json(res, 200, { turns: db.all(sql, ...args).map((t) => ({ ...t, kb_sources: parseJson(t.kb_sources, []) })) });
});

route('GET', '/api/turns/export', 'conversations:read', async (req, res, params, session) => {
  const deviceId = req.query.get('deviceId');
  const scope = deviceIdScope(session.user);
  const rows = deviceId
    ? db.all(`SELECT * FROM turns WHERE device_id = ?${scope} ORDER BY ts`, Number(deviceId))
    : db.all(`SELECT * FROM turns WHERE 1=1${scope} ORDER BY ts`);
  audit(session, req, 'turns.export', deviceId ? `device:${deviceId}` : 'all', { rows: rows.length });
  const name = `turns-${new Date().toISOString().slice(0, 10)}.jsonl`;
  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Content-Disposition': `attachment; filename="${name}"`,
  });
  res.end(rows.map((r) => JSON.stringify({ ...r, kb_sources: parseJson(r.kb_sources, []) })).join('\n') + '\n');
});

route('DELETE', '/api/turns', 'conversations:delete', async (req, res, params, session) => {
  const deviceId = req.query.get('deviceId');
  if (deviceId) {
    const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(deviceId));
    if (d && d.protocol === 'aicontrol') {
      await aicontrol.request(`/admin/api/conversations?mac=${encodeURIComponent(d.sn)}`, { method: 'DELETE', timeout: 10000 });
    }
  }
  const scope = deviceIdScope(session.user);
  if (scope) {
    if (deviceId) db.run(`DELETE FROM turns WHERE device_id = ?${scope}`, Number(deviceId));
    else db.run(`DELETE FROM turns WHERE 1=1${scope}`);
  } else if (deviceId) {
    db.run('DELETE FROM turns WHERE device_id = ?', Number(deviceId));
  } else {
    if (session.user.role !== 'super_admin') { json(res, 403, { error: '清空全部对话仅超级管理员可操作' }); return; }
    db.run('DELETE FROM turns');
  }
  audit(session, req, 'turns.delete', deviceId ? `device:${deviceId}` : 'all', {});
  json(res, 200, { ok: true });
});

/* ---------------- People & long-term memory ---------------- */

function adminPersonAccess(session, person) {
  if (!person) return false;
  if (!person.device_id) return session.user.role === 'super_admin';
  const device = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', person.device_id);
  return canUseDevice(session.user, device);
}

function adminPersonDto(p) {
  return {
    id: p.id,
    name: p.name,
    relation: p.relation || '',
    faceId: p.face_id || '',
    deviceId: p.device_id || null,
    deviceName: p.device_name || '',
    sn: p.sn || '',
    ownerAppUserId: p.owner_app_user_id || null,
    memoryCount: Number(p.memory_count) || 0,
    memoryEnabled: Number(p.memory_enabled) !== 0,
    consentAt: p.consent_at || null,
    lastSeenAt: p.last_seen_at || p.updated_at || p.created_at,
    createdAt: p.created_at,
    updatedAt: p.updated_at || p.created_at,
  };
}

route('GET', '/api/people', 'memories:read', async (req, res, params, session) => {
  const q = String(req.query.get('q') || '').trim().toLowerCase();
  const deviceId = Number(req.query.get('deviceId') || 0);
  const args = [];
  let sql = `SELECT p.*, d.name AS device_name, d.sn,
      (SELECT COUNT(*) FROM memory_items m WHERE m.person_id = p.id AND m.valid_to IS NULL) AS memory_count,
      (SELECT MAX(s.started_at) FROM sessions s WHERE s.person_id = p.id) AS last_seen_at
    FROM people p LEFT JOIN devices d ON d.id = p.device_id WHERE 1=1`;
  if (deviceId) { sql += ' AND p.device_id = ?'; args.push(deviceId); }
  if (q) { sql += ' AND (LOWER(p.name) LIKE ? OR LOWER(p.id) LIKE ? OR LOWER(p.relation) LIKE ?)'; args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  sql += orgScopeSql(session.user, 'd.org_id');
  sql += ' ORDER BY COALESCE(p.updated_at, p.created_at) DESC LIMIT 500';
  json(res, 200, { ok: true, people: db.all(sql, ...args).map(adminPersonDto), memoryEnabledToggle: true });
});

route('GET', '/api/people/:id', 'memories:read', async (req, res, params, session) => {
  const person = peopleMemory.getPerson(decodeURIComponent(params.id));
  if (!person || !adminPersonAccess(session, person)) { json(res, 404, { error: '人物不存在' }); return; }
  const device = person.device_id ? db.get('SELECT id, name, sn FROM devices WHERE id = ?', person.device_id) : null;
  const includeDeleted = req.query.get('includeDeleted') === '1';
  json(res, 200, {
    ok: true,
    person: Object.assign(peopleMemory.personView(person), { deviceName: device ? device.name : '', sn: device ? device.sn : '' }),
    memories: peopleMemory.listMemory(person.id, { limit: 200, includeDeleted }),
    memoryEnabledToggle: true,
  });
});

route('PATCH', '/api/people/:id', 'memories:write', async (req, res, params, session) => {
  const person = peopleMemory.getPerson(decodeURIComponent(params.id));
  if (!person || !adminPersonAccess(session, person)) { json(res, 404, { error: '人物不存在' }); return; }
  const body = await readBody(req);
  try {
    const updated = peopleMemory.updatePerson({
      id: person.id,
      name: body.name,
      relation: body.relation,
      memoryEnabled: body.memoryEnabled,
    });
    audit(session, req, 'people.update', person.id, {
      name: updated.name, relation: updated.relation, memoryEnabled: updated.memoryEnabled,
    });
    json(res, 200, { ok: true, person: peopleMemory.personView(updated), memoryEnabledToggle: true });
  } catch (e) {
    json(res, 400, { error: e.message });
  }
});

route('POST', '/api/people/:id/memory', 'memories:write', async (req, res, params, session) => {
  const person = peopleMemory.getPerson(decodeURIComponent(params.id));
  if (!person || !adminPersonAccess(session, person)) { json(res, 404, { error: '人物不存在' }); return; }
  const body = await readBody(req);
  try {
    const out = peopleMemory.addMemory({
      personId: person.id,
      type: body.type,
      content: body.content,
      confidence: body.confidence,
      sourceSession: 'admin_manual',
      deviceId: person.device_id,
    });
    audit(session, req, 'people.memory.create', person.id, {
      memoryId: out.memory && out.memory.id, type: out.memory && out.memory.type,
      content: String(body.content || '').slice(0, 80), duplicate: !!out.duplicate,
    });
    json(res, 200, { ok: true, duplicate: !!out.duplicate, memory: out.memory });
  } catch (e) {
    json(res, 400, { error: e.message });
  }
});

route('PATCH', '/api/people/:id/memory/:mid', 'memories:write', async (req, res, params, session) => {
  const person = peopleMemory.getPerson(decodeURIComponent(params.id));
  if (!person || !adminPersonAccess(session, person)) { json(res, 404, { error: '人物不存在' }); return; }
  const body = await readBody(req);
  try {
    const updated = peopleMemory.updateMemory({
      personId: person.id, id: decodeURIComponent(params.mid),
      content: body.content, type: body.type, confidence: body.confidence,
    });
    if (!updated) { json(res, 404, { error: '记忆不存在或已删除' }); return; }
    audit(session, req, 'people.memory.update', person.id, { memoryId: updated.id, type: updated.type, content: updated.content.slice(0, 80) });
    json(res, 200, { ok: true, memory: updated });
  } catch (e) {
    json(res, 400, { error: e.message });
  }
});

route('DELETE', '/api/people/:id/memory/:mid', 'memories:write', async (req, res, params, session) => {
  const person = peopleMemory.getPerson(decodeURIComponent(params.id));
  if (!person || !adminPersonAccess(session, person)) { json(res, 404, { error: '人物不存在' }); return; }
  const deleted = peopleMemory.deleteMemory({ personId: person.id, id: decodeURIComponent(params.mid) });
  if (!deleted) { json(res, 404, { error: '记忆不存在' }); return; }
  audit(session, req, 'people.memory.delete', person.id, { memoryId: deleted.id, soft: true });
  json(res, 200, { ok: true, memory: deleted });
});

/* ---------------- Memories ---------------- */

route('GET', '/api/memories', 'memories:read', async (req, res, params, session) => {
  const deviceId = req.query.get('deviceId');
  const person = req.query.get('person');
  const args = [];
  let sql = 'SELECT m.*, d.name AS device_name, d.sn FROM memories m JOIN devices d ON d.id = m.device_id WHERE m.revoked = 0';
  sql += orgScopeSql(session.user, 'd.org_id');
  if (deviceId) { sql += ' AND m.device_id = ?'; args.push(Number(deviceId)); }
  if (person) { sql += ' AND m.person_key = ?'; args.push(String(person)); }
  sql += ' ORDER BY m.created_at DESC LIMIT 500';
  json(res, 200, { memories: db.all(sql, ...args) });
});

route('POST', '/api/memories', 'memories:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const text = String(body.text || '').trim().slice(0, 500);
  const person = String(body.personKey || '').trim().slice(0, 60);
  if (!text || !person) { json(res, 400, { error: '称呼/标识与记忆内容必填' }); return; }
  if (d.protocol === 'aicontrol') {
    const r = await aicontrol.request('/admin/api/memories', { method: 'POST', body: { mac: d.sn, text }, timeout: 10000 });
    if (!r.ok) { json(res, r.status || 502, r.data || { error: 'AIControl 记忆写入失败' }); return; }
    await aicontrolSync.syncMemories();
    audit(session, req, 'memory.create', `${d.sn}/${person}`, { text: text.slice(0, 60), runtime: 'aicontrol' });
    json(res, 200, { ok: true, memories: db.all('SELECT * FROM memories WHERE device_id = ? AND revoked = 0 ORDER BY created_at DESC', d.id) });
    return;
  }
  const r = db.run('INSERT INTO memories (device_id, person_key, kind, text, source, consented, revoked, created_at) VALUES (?,?,?,?,?,?,?,?)',
    d.id, person, String(body.kind || 'episodic'), text, 'admin', body.consented ? 1 : 0, 0, now());
  audit(session, req, 'memory.create', `${d.sn}/${person}`, { text: text.slice(0, 60), consented: !!body.consented });
  await syncHub(session, req, 'memory.create', d.sn);
  json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
});

route('DELETE', '/api/memories/:id', 'memories:write', async (req, res, params, session) => {
  const m = db.get('SELECT * FROM memories WHERE id = ?', Number(params.id));
  const md = m ? db.get('SELECT * FROM devices WHERE id = ?', m.device_id) : null;
  if (!m || !canUseDevice(session.user, md)) { json(res, 404, { error: '记忆不存在' }); return; }
  if (md && md.protocol === 'aicontrol' && m.external_id) {
    await aicontrol.request('/admin/api/memories', { method: 'DELETE', body: { mac: md.sn, id: m.external_id }, timeout: 10000 });
  }
  db.run('UPDATE memories SET revoked = 1 WHERE id = ?', m.id);
  const d = db.get('SELECT * FROM devices WHERE id = ?', m.device_id);
  audit(session, req, 'memory.revoke', `${d ? d.sn : ''}/${m.person_key}`, { id: m.id });
  await syncHub(session, req, 'memory.revoke', d ? d.sn : '');
  json(res, 200, { ok: true });
});

route('POST', '/api/memories/forget', 'memories:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const person = String(body.personKey || '').trim();
  if (!person) { json(res, 400, { error: '缺少 personKey' }); return; }
  if (d.protocol === 'aicontrol') {
    await aicontrol.request('/admin/api/memories/clear', { method: 'POST', body: { mac: d.sn }, timeout: 10000 });
  }
  const n = db.run('UPDATE memories SET revoked = 1 WHERE device_id = ? AND person_key = ? AND revoked = 0', d.id, person).changes;
  audit(session, req, 'memory.forget', `${d.sn}/${person}`, { revoked: n });
  await syncHub(session, req, 'memory.forget', d.sn);
  json(res, 200, { ok: true, revoked: n });
});

/* ---------------- Phrases ---------------- */

route('GET', '/api/phrases', 'phrases:read', async (req, res) => {
  const category = req.query.get('category') || '';
  const status = req.query.get('status') || '';
  const q = String(req.query.get('q') || '').trim();
  const page = clampInt(req.query.get('page'), 1, 100000, 1);
  const pageSize = clampInt(req.query.get('pageSize'), 1, 100, 20);
  const where = [];
  const args = [];
  if (status) { where.push('status = ?'); args.push(status); }
  if (category === '__none__') where.push("(category IS NULL OR category = '')");
  else if (category) { where.push('category = ?'); args.push(category); }
  if (q) {
    where.push('(reply LIKE ? OR keywords LIKE ? OR category LIKE ?)');
    for (let i = 0; i < 3; i++) args.push(`%${q}%`);
  }
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const total = db.get(`SELECT COUNT(*) AS c FROM phrases${clause}`, ...args).c;
  const rows = db.all(`SELECT * FROM phrases${clause} ORDER BY priority DESC, id DESC LIMIT ? OFFSET ?`, ...args, pageSize, (page - 1) * pageSize);
  json(res, 200, {
    phrases: rows.map((p) => ({ ...p, keywords: parseJson(p.keywords, []) })),
    total, page, pageSize,
  });
});

route('POST', '/api/phrases/sync-robot', 'phrases:write', async (req, res, params, session) => {
  const r = await syncHub(session, req, 'phrases.sync.robot', 'phrases');
  json(res, r.ok ? 200 : 502, { ok: r.ok, devices: buildSnapshot().devices.length, phrases: buildSnapshot().phrases.length });
});

route('POST', '/api/phrases', 'phrases:write', async (req, res, params, session) => {
  const body = await readBody(req);
  if (!body.reply) { json(res, 400, { error: '回复内容必填' }); return; }
  const r = db.run('INSERT INTO phrases (category, keywords, reply, status, priority, created_at) VALUES (?,?,?,?,?,?)',
    String(body.category || ''), toJson(body.keywords || []), String(body.reply), String(body.status || 'active'), Number(body.priority) || 0, now());
  audit(session, req, 'phrase.create', String(body.category || ''), { id: Number(r.lastInsertRowid) });
  await syncHub(session, req, 'phrase.create', 'phrases');
  json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
});

route('PATCH', '/api/phrases/:id', 'phrases:write', async (req, res, params, session) => {
  const p = db.get('SELECT * FROM phrases WHERE id = ?', Number(params.id));
  if (!p) { json(res, 404, { error: '话术不存在' }); return; }
  const body = await readBody(req);
  db.run('UPDATE phrases SET category=?, keywords=?, reply=?, status=?, priority=? WHERE id=?',
    body.category !== undefined ? String(body.category) : p.category,
    body.keywords !== undefined ? toJson(body.keywords) : p.keywords,
    body.reply !== undefined ? String(body.reply) : p.reply,
    body.status !== undefined ? String(body.status) : p.status,
    body.priority !== undefined ? Number(body.priority) : p.priority, p.id);
  audit(session, req, 'phrase.update', String(p.id), body);
  await syncHub(session, req, 'phrase.update', 'phrases');
  json(res, 200, { ok: true });
});

route('DELETE', '/api/phrases/:id', 'phrases:write', async (req, res, params, session) => {
  const p = db.get('SELECT * FROM phrases WHERE id = ?', Number(params.id));
  if (!p) { json(res, 404, { error: '话术不存在' }); return; }
  db.run('DELETE FROM phrases WHERE id = ?', p.id);
  audit(session, req, 'phrase.delete', String(p.id), {});
  await syncHub(session, req, 'phrase.delete', 'phrases');
  json(res, 200, { ok: true });
});

async function syncKbToAicontrol(doc) {
  if (!doc || !config.get().aicontrolToken) return { ok: false, error: 'AIControl 未配置' };
  try {
    if (doc.xa_doc_id) {
      await aicontrol.request('/admin/api/knowledge', { method: 'DELETE', body: { id: doc.xa_doc_id }, timeout: 10000 });
      db.run('UPDATE kb_docs SET xa_doc_id = NULL WHERE id = ?', doc.id);
    }
    const r = await aicontrol.request('/admin/api/knowledge', {
      method: 'POST', timeout: 30000,
      body: { title: doc.title, tags: parseJson(doc.tags, []), text: doc.body },
    });
    if (r.ok && r.data && r.data.doc && r.data.doc.id) {
      db.run('UPDATE kb_docs SET xa_doc_id = ? WHERE id = ?', r.data.doc.id, doc.id);
      return { ok: true, id: r.data.doc.id };
    }
    return { ok: false, error: (r.data && r.data.error) || `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function removeKbFromAicontrol(doc) {
  if (!doc || !doc.xa_doc_id) return { ok: true, skipped: true };
  const r = await aicontrol.request('/admin/api/knowledge', { method: 'DELETE', body: { id: doc.xa_doc_id }, timeout: 10000 });
  db.run('UPDATE kb_docs SET xa_doc_id = NULL WHERE id = ?', doc.id);
  return { ok: r.ok, error: r.ok ? '' : (r.data && r.data.error) };
}

function skillDto(s) {
  return {
    id: s.id, code: s.code, name: s.name, type: s.type, description: s.description,
    category: s.category || '未分类', groupName: s.group_name || '', tags: parseJson(s.tags, []),
    riskLevel: s.risk_level || 'low', examples: parseJson(s.examples, []), sortOrder: s.sort_order || 0,
    inputSchema: parseJson(s.input_schema, {}), config: parseJson(s.config, {}),
    expose: !!s.expose, enabled: !!s.enabled, createdAt: s.created_at, updatedAt: s.updated_at,
  };
}

function workflowDto(w) {
  return {
    id: w.id, code: w.code, name: w.name, category: w.category || '未分类', tags: parseJson(w.tags, []),
    keywords: parseJson(w.trigger_keywords, []), steps: parseJson(w.steps, []),
    enabled: !!w.enabled, createdAt: w.created_at, updatedAt: w.updated_at,
  };
}

function actionDto(a) {
  return {
    id: a.id, name: a.name, displayName: a.display_name, fileName: a.file_name,
    sha256: a.sha256, bytes: a.bytes, tags: parseJson(a.tags, []), status: a.status,
    category: a.category || '', groupName: a.group_name || '', sourceType: a.source_type || 'ubx',
    actionId: a.action_id || '', description: a.description || '', durationMs: a.duration_ms || 0,
    frames: a.frames || 0, sortOrder: a.sort_order || 0, aliases: parseJson(a.aliases, []),
    createdBy: a.created_by, createdAt: a.created_at,
  };
}

function faceDto(f) {
  return {
    id: f.id, personKey: f.person_key, displayName: f.display_name,
    robotFaceName: f.robot_face_name, consented: !!f.consented, status: f.status,
    notes: f.notes, createdAt: f.created_at,
  };
}

function handoffDto(h) {
  return {
    id: h.id, deviceId: h.device_id, personKey: h.person_key, reason: h.reason,
    summary: h.summary, status: h.status, createdAt: h.created_at,
    deviceName: h.device_name || null,
  };
}

/* ---------------- Skills & workflows ---------------- */

route('GET', '/api/skills', 'skills:read', async (req, res) => {
  const rows = db.all('SELECT * FROM skills ORDER BY sort_order, id').map(skillDto);
  const byCategory = new Map();
  for (const s of rows) byCategory.set(s.category, (byCategory.get(s.category) || 0) + 1);
  json(res, 200, { skills: rows, categories: [...byCategory.entries()].map(([name, count]) => ({ name, count })) });
});

route('POST', '/api/skills/import-presets', 'skills:write', async (req, res, params, session) => {
  const r = skillPresets.importPresets(session.user.displayName);
  audit(session, req, 'skill.import_presets', 'presets', r);
  json(res, 200, r);
});

route('POST', '/api/skills', 'skills:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const code = String(body.code || '').trim();
  if (!/^[a-z0-9_]{2,40}$/.test(code)) { json(res, 400, { error: '技能编码需为 2-40 位小写字母/数字/下划线' }); return; }
  try {
    const r = db.run(`INSERT INTO skills (code, name, type, description, category, group_name, tags, risk_level,
      examples, sort_order, input_schema, config, expose, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    code, String(body.name || code), String(body.type || 'builtin'), String(body.description || ''),
    String(body.category || '未分类'), String(body.groupName || ''), toJson(body.tags || []),
    String(body.riskLevel || 'low'), toJson(body.examples || []), Number(body.sortOrder) || 0,
    toJson(body.inputSchema || { type: 'object', properties: {} }), toJson(body.config || {}),
    body.expose === false ? 0 : 1, body.enabled === false ? 0 : 1, now(), now());
    audit(session, req, 'skill.create', code, { type: body.type, category: body.category });
    await syncHub(session, req, 'skill.create', code);
    json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
  } catch {
    json(res, 409, { error: '技能编码已存在' });
  }
});

route('PATCH', '/api/skills/:id', 'skills:write', async (req, res, params, session) => {
  const s = db.get('SELECT * FROM skills WHERE id = ?', Number(params.id));
  if (!s) { json(res, 404, { error: '技能不存在' }); return; }
  const body = await readBody(req);
  db.run(`UPDATE skills SET name=?, type=?, description=?, category=?, group_name=?, tags=?, risk_level=?,
    examples=?, sort_order=?, input_schema=?, config=?, expose=?, enabled=?, updated_at=? WHERE id=?`,
  body.name !== undefined ? String(body.name) : s.name,
  body.type !== undefined ? String(body.type) : s.type,
  body.description !== undefined ? String(body.description) : s.description,
  body.category !== undefined ? String(body.category) : s.category,
  body.groupName !== undefined ? String(body.groupName) : s.group_name,
  body.tags !== undefined ? toJson(body.tags) : s.tags,
  body.riskLevel !== undefined ? String(body.riskLevel) : s.risk_level,
  body.examples !== undefined ? toJson(body.examples) : s.examples,
  body.sortOrder !== undefined ? Number(body.sortOrder) : s.sort_order,
  body.inputSchema !== undefined ? toJson(body.inputSchema) : s.input_schema,
  body.config !== undefined ? toJson(body.config) : s.config,
  body.expose !== undefined ? (body.expose ? 1 : 0) : s.expose,
  body.enabled !== undefined ? (body.enabled ? 1 : 0) : s.enabled,
  now(), s.id);
  audit(session, req, 'skill.update', s.code, body);
  await syncHub(session, req, 'skill.update', s.code);
  json(res, 200, { ok: true });
});

route('DELETE', '/api/skills/:id', 'skills:write', async (req, res, params, session) => {
  const s = db.get('SELECT * FROM skills WHERE id = ?', Number(params.id));
  if (!s) { json(res, 404, { error: '技能不存在' }); return; }
  db.run('DELETE FROM skills WHERE id = ?', s.id);
  audit(session, req, 'skill.delete', s.code, {});
  await syncHub(session, req, 'skill.delete', s.code);
  json(res, 200, { ok: true });
});

route('POST', '/api/skills/:id/test', 'hub:test', async (req, res, params, session) => {
  const s = db.get('SELECT * FROM skills WHERE id = ?', Number(params.id));
  if (!s) { json(res, 404, { error: '技能不存在' }); return; }
  const body = await readBody(req);
  const device = body.deviceId ? db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId)) : null;
  const started = Date.now();
  const r = await hub.request('/skill/run', {
    method: 'POST', timeout: 30000,
    body: { code: s.code, args: body.args || {}, deviceSn: device ? device.sn : '', personKey: body.personKey || '' },
  });
  const latency = Date.now() - started;
  const ok = r.ok && r.data && r.data.ok !== false;
  db.run('INSERT INTO skill_runs (skill_code, device_id, input, output, status, latency_ms, error, ts) VALUES (?,?,?,?,?,?,?,?)',
    s.code, device ? device.id : null, toJson(body.args || {}), toJson(r.data || {}), ok ? 'ok' : 'error', latency, ok ? '' : (r.data && r.data.error) || '', now());
  audit(session, req, 'skill.test', s.code, { ok, latency });
  json(res, ok ? 200 : (r.status || 502), r.data);
});

route('GET', '/api/skill-runs', 'skills:read', async (req, res) => {
  const rows = db.all('SELECT * FROM skill_runs ORDER BY ts DESC LIMIT 100').map((r) => ({
    ...r, input: parseJson(r.input, {}), output: parseJson(r.output, {}),
  }));
  json(res, 200, { runs: rows });
});

route('GET', '/api/skill-market/catalog', 'skills:read', async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const rawDeviceId = url.searchParams.get('deviceId');
  let deviceId = null;
  if (rawDeviceId !== null && rawDeviceId !== '') {
    deviceId = Number(rawDeviceId);
    if (!Number.isInteger(deviceId) || deviceId <= 0) { json(res, 400, { ok: false, code: 'invalid_device', error: 'deviceId 非法' }); return; }
    const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', deviceId);
    if (!d) { json(res, 404, { ok: false, code: 'device_not_found', error: '设备不存在' }); return; }
  }
  const out = skillMarket.catalog(deviceId);
  json(res, 200, { ok: true, deviceId, ...out });
});

route('PATCH', '/api/skill-market/catalog/:skillKey', 'skills:write', async (req, res, params, session) => {
  const body = await readBody(req);
  try {
    const item = skillMarket.updateCatalogMeta(params.skillKey, body, session.user.username || String(session.user.id));
    audit(session, req, 'skill.market.update', params.skillKey, { version: item.version, changelog: item.changelog, compatibility: item.compatibility, icon: item.icon, category: item.category });
    json(res, 200, { ok: true, item });
  } catch (e) {
    json(res, e.status || 400, { ok: false, code: e.code || 'update_failed', error: e.message });
  }
});

route('GET', '/api/skill-market/catalog/:skillKey/versions', 'skills:read', async (req, res, params) => {
  try {
    const out = skillMarket.listVersions(params.skillKey);
    json(res, 200, { ok: true, ...out });
  } catch (e) {
    json(res, e.status || 400, { ok: false, code: e.code || 'versions_failed', error: e.message });
  }
});

route('POST', '/api/skill-market/catalog/:skillKey/rollback', 'skills:write', async (req, res, params, session) => {
  const body = await readBody(req);
  try {
    const actor = session.user.username || String(session.user.id);
    const out = skillMarket.rollbackCatalogMeta(params.skillKey, body.version, actor);
    audit(session, req, 'skill.market.rollback', params.skillKey, {
      from: out.rollback.from, to: out.rollback.to, version: out.item.version,
      changelog: out.item.changelog, compatibility: out.item.compatibility,
      icon: out.item.icon, category: out.item.category,
      restoredVersionId: out.rollback.restoredVersionId, historyRecordId: out.rollback.historyRecordId,
    });
    json(res, 200, { ok: true, ...out });
  } catch (e) {
    json(res, e.status || 400, { ok: false, code: e.code || 'rollback_failed', error: e.message });
  }
});

route('GET', '/api/skill-market/ratings', 'skills:read', async (req, res) => {
  const url = new URL(req.url, 'http://local');
  try {
    const out = skillMarket.listRatings({
      skillKey: url.searchParams.get('skillKey') || '',
      deviceId: url.searchParams.get('deviceId'),
      status: url.searchParams.get('status') || '',
    });
    json(res, 200, { ok: true, ...out });
  } catch (e) {
    json(res, e.status || 400, { ok: false, code: e.code || 'ratings_failed', error: e.message });
  }
});

route('POST', '/api/skill-market/ratings/:id/:action', 'skills:write', async (req, res, params, session) => {
  try {
    const actor = session.user.username || String(session.user.id);
    const out = skillMarket.moderateRating(params.id, params.action, actor);
    audit(session, req, `skill.market.rating.${out.action}`, String(out.rating.id), {
      skillKey: out.rating.skillKey, deviceId: out.rating.deviceId, appUserId: out.rating.appUserId,
      rating: out.rating.rating, changed: out.changed, deleted: out.deleted,
      status: out.deleted ? 'deleted' : out.rating.status,
      aggregate: out.aggregate, deviceAggregate: out.deviceAggregate,
    });
    json(res, 200, { ok: true, ...out });
  } catch (e) {
    json(res, e.status || 400, { ok: false, code: e.code || 'rating_moderation_failed', error: e.message });
  }
});

route('POST', '/api/skill-market/devices/:deviceId/skills/:skillKey/:action', 'skills:write', async (req, res, params, session) => {
  const device = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(params.deviceId));
  if (!device) { json(res, 404, { ok: false, code: 'device_not_found', error: '设备不存在' }); return; }
  try {
    const result = skillMarket.applyDeviceAction(device.id, params.skillKey, params.action);
    audit(session, req, `skill.market.${result.action}`, device.sn, {
      skillKey: result.skillKey, deviceId: device.id, changed: result.changed,
      installed: result.state.installed, enabled: result.state.enabled,
    });
    let hubSync = { ok: false };
    try {
      const r = await syncHub(session, req, `skill.market.${result.action}`, device.sn);
      hubSync = { ok: !!r.ok, status: r.status || 0 };
    } catch (e) { hubSync = { ok: false, error: e.message }; }
    json(res, 200, { ok: true, ...result, hubSync });
  } catch (e) {
    json(res, e.status || 400, { ok: false, code: e.code || 'skill_market_failed', error: e.message });
  }
});

route('GET', '/api/workflows', 'workflows:read', async (req, res) => {
  json(res, 200, { workflows: db.all('SELECT * FROM workflows ORDER BY id').map(workflowDto) });
});

route('POST', '/api/workflows', 'workflows:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const code = String(body.code || '').trim();
  if (!/^[a-z0-9_]{2,40}$/.test(code)) { json(res, 400, { error: '编排编码需为 2-40 位小写字母/数字/下划线' }); return; }
  try {
    const r = db.run('INSERT INTO workflows (code, name, category, tags, trigger_keywords, steps, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      code, String(body.name || code), String(body.category || '未分类'), toJson(body.tags || []),
      toJson(Array.isArray(body.keywords) ? body.keywords : []),
      toJson(Array.isArray(body.steps) ? body.steps : []), body.enabled === false ? 0 : 1, now(), now());
    audit(session, req, 'workflow.create', code, {});
    await syncHub(session, req, 'workflow.create', code);
    json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
  } catch {
    json(res, 409, { error: '编排编码已存在' });
  }
});

route('PATCH', '/api/workflows/:id', 'workflows:write', async (req, res, params, session) => {
  const w = db.get('SELECT * FROM workflows WHERE id = ?', Number(params.id));
  if (!w) { json(res, 404, { error: '编排不存在' }); return; }
  const body = await readBody(req);
  db.run('UPDATE workflows SET name=?, category=?, tags=?, trigger_keywords=?, steps=?, enabled=?, updated_at=? WHERE id=?',
    body.name !== undefined ? String(body.name) : w.name,
    body.category !== undefined ? String(body.category) : w.category,
    body.tags !== undefined ? toJson(body.tags) : w.tags,
    body.keywords !== undefined ? toJson(body.keywords) : w.trigger_keywords,
    body.steps !== undefined ? toJson(body.steps) : w.steps,
    body.enabled !== undefined ? (body.enabled ? 1 : 0) : w.enabled,
    now(), w.id);
  audit(session, req, 'workflow.update', w.code, body);
  await syncHub(session, req, 'workflow.update', w.code);
  json(res, 200, { ok: true });
});

route('DELETE', '/api/workflows/:id', 'workflows:write', async (req, res, params, session) => {
  const w = db.get('SELECT * FROM workflows WHERE id = ?', Number(params.id));
  if (!w) { json(res, 404, { error: '编排不存在' }); return; }
  db.run('DELETE FROM workflows WHERE id = ?', w.id);
  audit(session, req, 'workflow.delete', w.code, {});
  await syncHub(session, req, 'workflow.delete', w.code);
  json(res, 200, { ok: true });
});

route('POST', '/api/workflows/:id/test', 'hub:test', async (req, res, params, session) => {
  const w = db.get('SELECT * FROM workflows WHERE id = ?', Number(params.id));
  if (!w) { json(res, 404, { error: '编排不存在' }); return; }
  const body = await readBody(req);
  const device = body.deviceId ? db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId)) : null;
  const r = await hub.request('/workflow/run', {
    method: 'POST', timeout: 30000,
    body: { code: w.code, text: String(body.text || ''), deviceSn: device ? device.sn : '', personKey: body.personKey || '' },
  });
  audit(session, req, 'workflow.test', w.code, { ok: r.ok });
  json(res, r.ok ? 200 : (r.status || 502), r.data);
});

route('GET', '/api/handoffs', 'handoffs:read', async (req, res, params, session) => {
  const status = req.query.get('status');
  const scope = deviceOrgScopeSql(session.user, 'h.device_id');
  const rows = status
    ? db.all(`SELECT h.*, d.name AS device_name FROM handoffs h LEFT JOIN devices d ON d.id = h.device_id WHERE h.status = ?${scope} ORDER BY h.created_at DESC LIMIT 200`, status)
    : db.all(`SELECT h.*, d.name AS device_name FROM handoffs h LEFT JOIN devices d ON d.id = h.device_id WHERE 1=1${scope} ORDER BY h.created_at DESC LIMIT 200`);
  json(res, 200, { handoffs: rows.map(handoffDto) });
});

route('PATCH', '/api/handoffs/:id', 'handoffs:write', async (req, res, params, session) => {
  const h = db.get('SELECT * FROM handoffs WHERE id = ?', Number(params.id));
  const hd = h && h.device_id ? db.get('SELECT * FROM devices WHERE id = ?', h.device_id) : null;
  if (!h || !canUseDevice(session.user, hd)) { json(res, 404, { error: '工单不存在' }); return; }
  const body = await readBody(req);
  db.run('UPDATE handoffs SET status = ? WHERE id = ?', String(body.status || 'resolved'), h.id);
  audit(session, req, 'handoff.update', String(h.id), { status: body.status });
  json(res, 200, { ok: true });
});

/* ---------------- Capability orchestrations ---------------- */

function orchestrationFields(body, existing) {
  const pick = (key, fallback) => body[key] !== undefined ? body[key] : fallback;
  return {
    code: String(pick('code', existing && existing.code) || '').trim(),
    name: String(pick('name', existing && existing.name) || '').trim(),
    category: String(pick('category', existing && existing.category) || '未分类').trim(),
    type: String(pick('type', existing && existing.type) || 'flow'),
    description: String(pick('description', existing && existing.description) || ''),
    sourceDoc: String(pick('sourceDoc', existing && existing.sourceDoc) || ''),
    triggerType: String(pick('triggerType', existing && existing.triggerType) || 'manual'),
    triggerConfig: pick('triggerConfig', existing && existing.triggerConfig) || {},
    conditions: pick('conditions', existing && existing.conditions) || {},
    steps: pick('steps', existing && existing.steps) || [],
    timeline: pick('timeline', existing && existing.timeline) || {},
    guardrails: String(pick('guardrails', existing && existing.guardrails) || ''),
    prompt: String(pick('prompt', existing && existing.prompt) || ''),
    personaId: pick('personaId', existing && existing.personaId) || null,
    sceneId: pick('sceneId', existing && existing.sceneId) || null,
    targetType: ['device', 'group'].includes(pick('targetType', existing && existing.targetType)) ? pick('targetType', existing && existing.targetType) : 'device',
    targetConfig: pick('targetConfig', existing && existing.targetConfig) || {},
    priority: Number(pick('priority', existing && existing.priority) || 50),
    cooldownSec: Number(pick('cooldownSec', existing && existing.cooldownSec) || 0),
    tags: Array.isArray(pick('tags', existing && existing.tags)) ? pick('tags', existing && existing.tags) : [],
  };
}

route('GET', '/api/orchestrations', 'orchestrations:read', async (req, res) => {
  const rows = orchestrationEngine.listAll();
  const runs = db.all(`SELECT o.code, COUNT(*) AS c, MAX(r.created_at) AS last
    FROM orchestration_runs r JOIN orchestrations o ON o.id = r.orchestration_id GROUP BY o.code`);
  const byCode = new Map(runs.map((r) => [r.code, r]));
  json(res, 200, { orchestrations: rows.map((o) => ({ ...o, runCount: (byCode.get(o.code) || {}).c || 0, lastRunAt: (byCode.get(o.code) || {}).last || null })) });
});

route('GET', '/api/orchestration-runs', 'orchestrations:read', async (req, res) => {
  const rows = db.all(`SELECT r.*, o.name AS orchestration_name, o.code AS orchestration_code, d.name AS device_name
    FROM orchestration_runs r LEFT JOIN orchestrations o ON o.id = r.orchestration_id
    LEFT JOIN devices d ON d.id = r.device_id ORDER BY r.created_at DESC LIMIT 100`);
  json(res, 200, {
    runs: rows.map((r) => ({
      id: r.id, orchestrationId: r.orchestration_id, name: r.orchestration_name, code: r.orchestration_code,
      version: r.version, device: r.device_name, triggerType: r.trigger_type, input: parseJson(r.input, {}),
      status: r.status, trace: parseJson(r.trace, []), error: r.error || '', latencyMs: r.latency_ms, createdAt: r.created_at,
    })),
  });
});

route('POST', '/api/orchestrations/import-presets', 'orchestrations:write', async (req, res, params, session) => {
  const r = orchestrationSeed.importPresets(session.user.displayName);
  audit(session, req, 'orchestration.import', 'presets', r);
  json(res, 200, { ok: true, ...r });
});

route('POST', '/api/orchestrations/trigger', 'orchestrations:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const event = body.event ? { ...body.event } : { ...body };
  delete event.deviceId;
  const matches = orchestrationEngine.matchEvent(event, d);
  if (!matches.length) { json(res, 200, { matched: false, matches: [] }); return; }
  const top = matches[0];
  const r = await orchestrationEngine.execute(top, { device: d, event, triggerType: event.type || 'manual', dryRun: !!body.dryRun, recordCooldown: true });
  audit(session, req, 'orchestration.trigger', top.code, { device: d.sn, trigger: event.type, priority: top.priority, status: r.status });
  json(res, 200, { matched: true, orchestration: { id: top.id, code: top.code, name: top.name, priority: top.priority }, matches: matches.map((m) => ({ code: m.code, name: m.name, priority: m.priority })), result: r });
});

route('POST', '/api/orchestrations', 'orchestrations:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const f = orchestrationFields(body, null);
  if (!f.code || !f.name) { json(res, 400, { error: '编排编码和名称必填' }); return; }
  try {
    const r = db.run(`INSERT INTO orchestrations
      (code, name, category, type, description, source_doc, trigger_type, trigger_config, conditions, steps, timeline,
       guardrails, prompt, persona_id, scene_id, target_type, target_config, priority, cooldown_sec, tags, status, version, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      f.code, f.name, f.category, f.type, f.description, f.sourceDoc, f.triggerType, toJson(f.triggerConfig), toJson(f.conditions),
      toJson(f.steps), toJson(f.timeline), f.guardrails, f.prompt, f.personaId, f.sceneId, f.targetType, toJson(f.targetConfig),
      f.priority, f.cooldownSec, toJson(f.tags), 'draft', 0, session.user.displayName, now(), now());
    audit(session, req, 'orchestration.create', f.code, { id: Number(r.lastInsertRowid) });
    json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
  } catch {
    json(res, 409, { error: '编排编码已存在' });
  }
});

route('GET', '/api/orchestrations/:id', 'orchestrations:read', async (req, res, params) => {
  const o = orchestrationEngine.getById(params.id);
  if (!o) { json(res, 404, { error: '编排不存在' }); return; }
  const versions = db.all('SELECT version, created_by, created_at FROM orchestration_versions WHERE orchestration_id = ? ORDER BY version DESC LIMIT 20', o.id);
  json(res, 200, { orchestration: o, versions });
});

route('PATCH', '/api/orchestrations/:id', 'orchestrations:write', async (req, res, params, session) => {
  const o = orchestrationEngine.getById(params.id);
  if (!o) { json(res, 404, { error: '编排不存在' }); return; }
  const body = await readBody(req);
  if (body.status === 'disabled') {
    db.run("UPDATE orchestrations SET status = 'disabled', updated_at = ? WHERE id = ?", now(), o.id);
    audit(session, req, 'orchestration.disable', o.code, {});
    json(res, 200, { ok: true, status: 'disabled' });
    return;
  }
  const f = orchestrationFields(body, o);
  if (!f.code || !f.name) { json(res, 400, { error: '编排编码和名称必填' }); return; }
  db.run(`UPDATE orchestrations SET code=?, name=?, category=?, type=?, description=?, source_doc=?, trigger_type=?,
    trigger_config=?, conditions=?, steps=?, timeline=?, guardrails=?, prompt=?, persona_id=?, scene_id=?, target_type=?,
    target_config=?, priority=?, cooldown_sec=?, tags=?, status=?, updated_at=? WHERE id=?`,
    f.code, f.name, f.category, f.type, f.description, f.sourceDoc, f.triggerType, toJson(f.triggerConfig), toJson(f.conditions),
    toJson(f.steps), toJson(f.timeline), f.guardrails, f.prompt, f.personaId, f.sceneId, f.targetType, toJson(f.targetConfig),
    f.priority, f.cooldownSec, toJson(f.tags), 'draft', now(), o.id);
  audit(session, req, 'orchestration.update', o.code, { id: o.id });
  json(res, 200, { ok: true, status: 'draft' });
});

route('POST', '/api/orchestrations/:id/publish', 'orchestrations:write', async (req, res, params, session) => {
  const o = orchestrationEngine.getById(params.id);
  if (!o) { json(res, 404, { error: '编排不存在' }); return; }
  const version = (o.version || 0) + 1;
  const snapshot = { ...o, version, publishedBy: session.user.displayName, publishedAt: now() };
  db.run('INSERT INTO orchestration_versions (orchestration_id, version, snapshot, created_by, created_at) VALUES (?,?,?,?,?)',
    o.id, version, toJson(snapshot), session.user.displayName, now());
  db.run("UPDATE orchestrations SET status = 'published', version = ?, published_at = ?, updated_at = ? WHERE id = ?",
    version, now(), now(), o.id);
  audit(session, req, 'orchestration.publish', o.code, { version });
  json(res, 200, { ok: true, version });
});

route('DELETE', '/api/orchestrations/:id', 'orchestrations:write', async (req, res, params, session) => {
  const o = orchestrationEngine.getById(params.id);
  if (!o) { json(res, 404, { error: '编排不存在' }); return; }
  db.run('DELETE FROM orchestration_versions WHERE orchestration_id = ?', o.id);
  db.run('DELETE FROM orchestration_runs WHERE orchestration_id = ?', o.id);
  db.run('DELETE FROM orchestration_cooldowns WHERE orchestration_code = ?', o.code);
  db.run('DELETE FROM orchestrations WHERE id = ?', o.id);
  audit(session, req, 'orchestration.delete', o.code, {});
  json(res, 200, { ok: true });
});

route('POST', '/api/orchestrations/:id/run', 'orchestrations:write', async (req, res, params, session) => {
  const o = orchestrationEngine.getById(params.id);
  if (!o) { json(res, 404, { error: '编排不存在' }); return; }
  const body = await readBody(req);
  const targetGroupId = Number(body.groupId || (o.targetType === 'group' ? (o.targetConfig || {}).groupId : 0)) || 0;
  let devices = [];
  if (targetGroupId) {
    const g = db.get('SELECT * FROM device_groups WHERE id = ?', targetGroupId);
    if (!g || !inOrgScope(session.user, g.org_id)) { json(res, 404, { error: '设备组不存在' }); return; }
    devices = db.all(
      `SELECT d.* FROM device_group_members m JOIN devices d ON d.id = m.device_id
       WHERE m.group_id = ? AND d.deleted = 0 ORDER BY m.sort_order, m.id`, g.id
    ).filter((d) => canUseDevice(session.user, d) && !['disabled', 'lost'].includes(d.activation_status));
  } else if (Array.isArray(body.deviceIds) && body.deviceIds.length) {
    devices = body.deviceIds.map((id) => db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(id)))
      .filter((d) => d && canUseDevice(session.user, d) && !['disabled', 'lost'].includes(d.activation_status));
  } else {
    const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
    if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
    devices = [d];
  }
  if (!devices.length) { json(res, 400, { error: '没有可执行的设备（检查设备组、激活状态与权限）' }); return; }
  if (devices.length > 20) { json(res, 400, { error: '单次最多对 20 台设备执行' }); return; }
  const results = [];
  const runOne = async (device) => {
    const r = await orchestrationEngine.execute(o, {
      device, event: body.event || { type: 'manual' }, dryRun: !!body.dryRun,
      allowDraft: true, triggerType: 'manual', recordCooldown: false,
    });
    return { deviceId: device.id, sn: device.sn, name: device.name, ...r };
  };
  if (devices.length === 1) {
    results.push(await runOne(devices[0]));
  } else {
    results.push(...await Promise.all(devices.map(runOne)));
  }
  audit(session, req, 'orchestration.run', o.code, { devices: devices.map((d) => d.sn), dryRun: !!body.dryRun, groupId: targetGroupId || null });
  if (devices.length === 1 && !targetGroupId) {
    const one = results[0];
    json(res, 200, { ...one, deviceId: undefined, sn: undefined, name: undefined });
    return;
  }
  const success = results.filter((r) => r.ok).length;
  json(res, 200, {
    ok: success === results.length, status: success === results.length ? 'success' : (success ? 'partial' : 'error'),
    total: results.length, success, results,
  });
});

/* ---------------- API keys ---------------- */

route('GET', '/api/api-keys', 'apikeys:read', async (req, res) => {
  json(res, 200, { keys: apiKeys.listKeys(), scopes: apiKeys.SCOPES });
});

route('POST', '/api/api-keys', 'apikeys:write', async (req, res, params, session) => {
  const body = await readBody(req);
  if (!body.name) { json(res, 400, { error: '密钥名称必填' }); return; }
  const expiresAt = body.expiresAt ? Number(body.expiresAt) : (body.expiresInDays ? now() + Number(body.expiresInDays) * 24 * 3600 * 1000 : null);
  const r = apiKeys.createKey({
    name: body.name, scopes: body.scopes, deviceIds: body.deviceIds, orgId: body.orgId, expiresAt,
  }, session.user.displayName);
  audit(session, req, 'apikey.create', r.key.name, { id: r.id, scopes: r.key.scopes, deviceIds: r.key.deviceIds, expiresAt });
  json(res, 200, { ok: true, id: r.id, secret: r.secret, key: r.key });
});

route('PATCH', '/api/api-keys/:id', 'apikeys:write', async (req, res, params, session) => {
  const key = apiKeys.getKey(params.id);
  if (!key) { json(res, 404, { error: 'API Key 不存在' }); return; }
  const body = await readBody(req);
  const updated = apiKeys.updateKey(params.id, body);
  audit(session, req, 'apikey.update', key.name, { id: key.id, scopes: updated.scopes, deviceIds: updated.deviceIds, status: updated.status });
  json(res, 200, { ok: true, key: updated });
});

route('POST', '/api/api-keys/:id/revoke', 'apikeys:write', async (req, res, params, session) => {
  const key = apiKeys.revokeKey(params.id);
  if (!key) { json(res, 404, { error: 'API Key 不存在' }); return; }
  audit(session, req, 'apikey.revoke', key.name, { id: key.id });
  json(res, 200, { ok: true, key });
});

route('POST', '/api/api-keys/:id/rotate', 'apikeys:write', async (req, res, params, session) => {
  const key = apiKeys.getKey(params.id);
  if (!key) { json(res, 404, { error: 'API Key 不存在' }); return; }
  if (key.status === 'revoked') { json(res, 400, { error: '已撤销的密钥不能轮换' }); return; }
  const r = apiKeys.createKey({
    name: key.name, scopes: key.scopes, deviceIds: key.deviceIds, orgId: key.orgId, expiresAt: key.expiresAt,
  }, session.user.displayName);
  apiKeys.revokeKey(key.id);
  audit(session, req, 'apikey.rotate', key.name, { oldId: key.id, newId: r.id });
  json(res, 200, { ok: true, id: r.id, secret: r.secret, key: r.key });
});

route('DELETE', '/api/api-keys/:id', 'apikeys:write', async (req, res, params, session) => {
  const key = apiKeys.getKey(params.id);
  if (!key) { json(res, 404, { error: 'API Key 不存在' }); return; }
  apiKeys.removeKey(key.id);
  audit(session, req, 'apikey.delete', key.name, { id: key.id });
  json(res, 200, { ok: true });
});

route('GET', '/api/api-keys/:id/usage', 'apikeys:read', async (req, res, params) => {
  const key = apiKeys.getKey(params.id);
  if (!key) { json(res, 404, { error: 'API Key 不存在' }); return; }
  json(res, 200, { key, usage: apiKeys.usage(key.id, 100) });
});

/* ---------------- Media library: expressions & audio ---------------- */

function mediaHeader(req, key) {
  try { return decodeURIComponent(String(req.headers[key] || '')); } catch { return String(req.headers[key] || ''); }
}

route('GET', '/api/expressions', 'media:read', async (req, res) => {
  json(res, 200, { expressions: db.all('SELECT * FROM expressions ORDER BY sort_order, id').map(mediaLibrary.expressionDto) });
});

route('POST', '/api/expressions/import-builtin', 'media:write', async (req, res, params, session) => {
  const r = mediaLibrary.importExpressions(session.user.displayName);
  audit(session, req, 'expression.import', 'robot', r);
  json(res, 200, { ok: true, ...r });
});

route('POST', '/api/expressions/sync-companion', 'media:write', async (req, res, params, session) => {
  try {
    const r = await mediaLibrary.syncCompanionExpressions(session.user.displayName);
    audit(session, req, 'expression.sync.companion', 'companion', r);
    json(res, r.ok ? 200 : 502, r);
  } catch (e) {
    json(res, 502, { ok: false, error: e.message });
  }
});

route('POST', '/api/expressions', 'media:write', async (req, res, params, session) => {
  const safeName = path.basename(mediaHeader(req, 'x-filename') || 'expression.png').replace(/[^0-9a-zA-Z._-]/g, '_');
  const ext = path.extname(safeName).toLowerCase();
  if (!['.png', '.jpg', '.jpeg', '.gif', '.webp', '.json'].includes(ext)) { json(res, 400, { error: '仅支持 png/jpg/gif/webp/Lottie json' }); return; }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) { json(res, 413, { error: '表情文件不能超过 8MB' }); return; }
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (!bytes.length) { json(res, 400, { error: '文件为空' }); return; }
  const code = `expr_${Date.now().toString(36)}`;
  const fileName = `${code}_${safeName}`;
  fs.writeFileSync(path.join(mediaLibrary.EXPRESSION_DIR, fileName), bytes);
  const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.json': 'application/json' }[ext];
  const r = db.run(`INSERT INTO expressions (code, name, expression_key, category, mood, tags, description, asset_type, file_name, mime, bytes, status, created_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    code, mediaHeader(req, 'x-name') || path.basename(safeName, ext), mediaHeader(req, 'x-key') || '',
    mediaHeader(req, 'x-category') || '自定义表情', mediaHeader(req, 'x-mood') || 'neutral',
    toJson(String(mediaHeader(req, 'x-tags') || '').split(',').map((x) => x.trim()).filter(Boolean)),
    mediaHeader(req, 'x-description') || '', 'custom', fileName, mime, bytes.length, 'published',
    session.user.displayName, now(), now());
  audit(session, req, 'expression.create', code, { bytes: bytes.length, key: mediaHeader(req, 'x-key') });
  json(res, 200, { ok: true, id: Number(r.lastInsertRowid), code });
});

route('PATCH', '/api/expressions/:id', 'media:write', async (req, res, params, session) => {
  const e = db.get('SELECT * FROM expressions WHERE id = ?', Number(params.id));
  if (!e) { json(res, 404, { error: '表情不存在' }); return; }
  const body = await readBody(req);
  db.run(`UPDATE expressions SET name=?, expression_key=?, category=?, mood=?, tags=?, description=?, status=?, updated_at=? WHERE id=?`,
    body.name !== undefined ? String(body.name) : e.name,
    body.expressionKey !== undefined ? String(body.expressionKey) : e.expression_key,
    body.category !== undefined ? String(body.category) : e.category,
    body.mood !== undefined ? String(body.mood) : e.mood,
    body.tags !== undefined ? toJson(body.tags) : e.tags,
    body.description !== undefined ? String(body.description) : e.description,
    body.status !== undefined ? String(body.status) : e.status, now(), e.id);
  audit(session, req, 'expression.update', e.code, {});
  json(res, 200, { ok: true });
});

route('DELETE', '/api/expressions/:id', 'media:write', async (req, res, params, session) => {
  const e = db.get('SELECT * FROM expressions WHERE id = ?', Number(params.id));
  if (!e) { json(res, 404, { error: '表情不存在' }); return; }
  if (e.asset_type === 'robot_builtin') { json(res, 409, { error: '机器人内置表情不可删除' }); return; }
  if (e.file_name) { try { fs.unlinkSync(path.join(mediaLibrary.EXPRESSION_DIR, e.file_name)); } catch { /* ignore */ } }
  db.run('DELETE FROM expressions WHERE id = ?', e.id);
  audit(session, req, 'expression.delete', e.code, {});
  json(res, 200, { ok: true });
});

route('POST', '/api/expressions/:id/test', 'media:write', async (req, res, params, session) => {
  const e = db.get('SELECT * FROM expressions WHERE id = ?', Number(params.id));
  if (!e) { json(res, 404, { error: '表情不存在' }); return; }
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d) { json(res, 404, { error: '设备不存在' }); return; }
  if (d.protocol === 'aicontrol') { json(res, 400, { ok: false, error: 'AIControl 暂不支持内置表情指令，请在 Mini SDK 通道测试' }); return; }
  if (!e.expression_key) { json(res, 400, { ok: false, error: '该自定义表情没有绑定机器人表情 key，无法在 Mini 上播放' }); return; }
  const health = await deviceHealth(d);
  const pre = motionPreflight(health, '表情试播', d);
  if (pre) { json(res, pre.status, pre.body); return; }
  const healthState = deviceState(health);
  try {
    const r = await hub.command(d.sn, 'expression', { name: e.expression_key });
    const data = r.data || {};
    if (!r.ok || data.ok === false) {
      const failure = deviceFailure(r, '表情执行失败', { deviceState: healthState });
      audit(session, req, 'expression.test', e.code, { device: d.sn, ok: false, code: failure.code });
      json(res, failureHttpStatus(r, failure.code), failure);
      return;
    }
    audit(session, req, 'expression.test', e.code, { device: d.sn, ok: true });
    json(res, 200, { ok: true, expression: e.name, key: e.expression_key, result: data });
  } catch (err) {
    const code = err.code || 'expression_error';
    audit(session, req, 'expression.test', e.code, { device: d.sn, ok: false, code });
    json(res, 409, { ok: false, code, error: err.message });
  }
});

route('GET', '/api/expression-assets/:name', 'media:read', async (req, res, params) => {
  const name = path.basename(params.name);
  if (name !== params.name) { res.writeHead(400); res.end('bad request'); return; }
  const file = path.join(mediaLibrary.EXPRESSION_DIR, name);
  if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  const e = db.get('SELECT mime FROM expressions WHERE file_name = ?', name);
  res.writeHead(200, { 'Content-Type': e?.mime || 'application/octet-stream', 'Cache-Control': 'private, max-age=3600' });
  fs.createReadStream(file).pipe(res);
});

route('GET', '/api/audio-assets', 'media:read', async (req, res) => {
  json(res, 200, { assets: db.all('SELECT * FROM audio_assets ORDER BY sort_order, id').map(mediaLibrary.audioDto) });
});

route('POST', '/api/audio-assets', 'media:write', async (req, res, params, session) => {
  const safeName = path.basename(mediaHeader(req, 'x-filename') || 'audio.mp3').replace(/[^0-9a-zA-Z._-]/g, '_');
  const ext = path.extname(safeName).toLowerCase();
  if (!['.mp3', '.wav', '.ogg', '.m4a'].includes(ext)) { json(res, 400, { error: '仅支持 mp3/wav/ogg/m4a' }); return; }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 20 * 1024 * 1024) { json(res, 413, { error: '音频文件不能超过 20MB' }); return; }
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (!bytes.length) { json(res, 400, { error: '文件为空' }); return; }
  const fileName = `audio_${Date.now().toString(36)}_${safeName}`;
  const file = path.join(mediaLibrary.AUDIO_DIR, fileName);
  fs.writeFileSync(file, bytes);
  const durationMs = await mediaLibrary.probeDuration(file);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const mime = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4' }[ext];
  const r = db.run(`INSERT INTO audio_assets (title, category, tags, file_name, mime, bytes, duration_ms, sha256, source, license, status, created_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    mediaHeader(req, 'x-title') || path.basename(safeName, ext), mediaHeader(req, 'x-category') || '未分类',
    toJson(String(mediaHeader(req, 'x-tags') || '').split(',').map((x) => x.trim()).filter(Boolean)),
    fileName, mime, bytes.length, durationMs, sha256,
    mediaHeader(req, 'x-source') || '上传', mediaHeader(req, 'x-license') || '', 'published',
    session.user.displayName, now(), now());
  audit(session, req, 'audio.create', fileName, { bytes: bytes.length, durationMs });
  json(res, 200, { ok: true, id: Number(r.lastInsertRowid), durationMs });
});

route('PATCH', '/api/audio-assets/:id', 'media:write', async (req, res, params, session) => {
  const a = db.get('SELECT * FROM audio_assets WHERE id = ?', Number(params.id));
  if (!a) { json(res, 404, { error: '音频不存在' }); return; }
  const body = await readBody(req);
  db.run(`UPDATE audio_assets SET title=?, category=?, tags=?, source=?, license=?, status=?, updated_at=? WHERE id=?`,
    body.title !== undefined ? String(body.title) : a.title,
    body.category !== undefined ? String(body.category) : a.category,
    body.tags !== undefined ? toJson(body.tags) : a.tags,
    body.source !== undefined ? String(body.source) : a.source,
    body.license !== undefined ? String(body.license) : a.license,
    body.status !== undefined ? String(body.status) : a.status, now(), a.id);
  audit(session, req, 'audio.update', String(a.id), {});
  json(res, 200, { ok: true });
});

route('DELETE', '/api/audio-assets/:id', 'media:write', async (req, res, params, session) => {
  const a = db.get('SELECT * FROM audio_assets WHERE id = ?', Number(params.id));
  if (!a) { json(res, 404, { error: '音频不存在' }); return; }
  try { fs.unlinkSync(path.join(mediaLibrary.AUDIO_DIR, a.file_name)); } catch { /* ignore */ }
  db.run('DELETE FROM audio_assets WHERE id = ?', a.id);
  audit(session, req, 'audio.delete', a.file_name, {});
  json(res, 200, { ok: true });
});

route('POST', '/api/audio-assets/:id/test', 'media:write', async (req, res, params, session) => {
  const a = db.get('SELECT * FROM audio_assets WHERE id = ?', Number(params.id));
  if (!a) { json(res, 404, { error: '音频不存在' }); return; }
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d) { json(res, 404, { error: '设备不存在' }); return; }
  if (d.protocol === 'aicontrol') { json(res, 400, { ok: false, error: 'AIControl 暂不支持音频播放，请在 Mini SDK 通道测试' }); return; }
  try {
    const r = await hub.command(d.sn, 'play-audio', { file: a.file_name, volume: body.volume || 0.7 });
    const data = r.data || {};
    if (!r.ok || data.ok === false) {
      const failure = deviceFailure(r, '音频播放失败');
      audit(session, req, 'audio.test', a.file_name, { device: d.sn, ok: false, code: failure.code });
      json(res, failureHttpStatus(r, failure.code), failure);
      return;
    }
    audit(session, req, 'audio.test', a.file_name, { device: d.sn, ok: true });
    json(res, 200, { ok: true, audio: a.title, result: data });
  } catch (err) {
    audit(session, req, 'audio.test', a.file_name, { device: d.sn, ok: false, code: err.code || 'audio_error' });
    json(res, 409, { ok: false, code: err.code || 'audio_error', error: err.message });
  }
});

route('GET', '/api/audio-assets/:id/file', 'media:read', async (req, res, params) => {
  const a = db.get('SELECT * FROM audio_assets WHERE id = ?', Number(params.id));
  if (!a) { res.writeHead(404); res.end('not found'); return; }
  const file = path.join(mediaLibrary.AUDIO_DIR, a.file_name);
  if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': a.mime || 'application/octet-stream', 'Cache-Control': 'private, max-age=3600' });
  fs.createReadStream(file).pipe(res);
});

/* ---------------- Media library: audio & music ---------------- */

route('GET', '/api/media/catalog/categories', 'media:read', async (req, res) => {
  json(res, 200, {
    audio: mediaLibrary.AUDIO_CATEGORIES,
    music: mediaLibrary.MUSIC_CATEGORIES,
  });
});

route('GET', '/api/media/catalog/robot-library', 'media:read', async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(url.searchParams.get('deviceId') || 0));
  if (!d) { json(res, 404, { error: '设备不存在' }); return; }
  if (d.protocol === 'aicontrol') { json(res, 400, { ok: false, error: 'AIControl 不支持 Companion 音乐库' }); return; }
  try {
    const r = await hub.command(d.sn, 'music-list', {}, 8000);
    const raw = (r && (r.music || (r.data && r.data.music))) || [];
    if (!r || !r.ok || (r.data && r.data.ok === false)) {
      json(res, 502, { ok: false, error: (r && r.data && (r.data.detail || r.data.error)) || r.error || '机器人音乐库不可读' });
      return;
    }
    const names = [...new Set((Array.isArray(raw) ? raw : []).map((x) => {
      const name = typeof x === 'string' ? x : (x && (x.name || x.file)) || '';
      return String(name).replace(/\.mp3$/i, '');
    }).filter(Boolean))];
    json(res, 200, { ok: true, device: { id: d.id, sn: d.sn, name: d.name }, names, at: now() });
  } catch (e) {
    json(res, 502, { ok: false, error: e.message });
  }
});

route('GET', '/api/media/internal/music/:id', null, async (req, res, params) => {
  const url = new URL(req.url, 'http://local');
  const exp = url.searchParams.get('exp');
  const sig = url.searchParams.get('sig');
  if (!mediaSync.verifyMusicFileSignature(params.id, exp, sig)) { json(res, 403, { error: '下载链接无效或已过期' }); return; }
  const m = db.get('SELECT * FROM music_tracks WHERE id = ?', Number(params.id));
  if (!m) { res.writeHead(404); res.end('not found'); return; }
  const file = path.join(mediaLibrary.MUSIC_DIR, m.file_name);
  if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': m.mime || 'audio/mpeg', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});

route('GET', '/api/media/internal/audio/:id', null, async (req, res, params) => {
  const url = new URL(req.url, 'http://local');
  const exp = url.searchParams.get('exp');
  const sig = url.searchParams.get('sig');
  if (!mediaSync.verifyAudioFileSignature(params.id, exp, sig)) { json(res, 403, { error: '音频链接无效或已过期' }); return; }
  const a = db.get('SELECT * FROM audio_assets WHERE id = ?', Number(params.id));
  if (!a) { res.writeHead(404); res.end('not found'); return; }
  const file = path.join(mediaLibrary.AUDIO_DIR, a.file_name);
  if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': a.mime || 'application/octet-stream', 'Cache-Control': 'private, max-age=300' });
  fs.createReadStream(file).pipe(res);
});

route('POST', '/api/internal/media/sync', null, async (req, res) => {
  const c = config.get().mediaSync || {};
  if (!c.token || !safeEqual(req.headers['x-media-sync-token'] || '', c.token)) { json(res, 401, { ok: false, error: 'unauthorized' }); return; }
  try {
    const body = await readBody(req, 1024 * 1024);
    const fileUrl = String(body.fileUrl || '');
    const fileName = path.basename(String(body.fileName || ''));
    const base = String(c.publicBase || '').replace(/\/+$/, '');
    if (!base || !fileUrl.startsWith(`${base}/api/media/internal/music/`)) { json(res, 400, { ok: false, error: 'fileUrl 不在允许范围' }); return; }
    if (!/^[A-Za-z0-9._-]+\.(mp3|wav|ogg|m4a)$/i.test(fileName)) { json(res, 400, { ok: false, error: 'fileName 不合法' }); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    let bytes;
    try {
      const r = await fetch(fileUrl, { signal: controller.signal });
      if (!r.ok) throw new Error(`下载音乐失败 HTTP ${r.status}`);
      bytes = Buffer.from(await r.arrayBuffer());
    } finally {
      clearTimeout(timer);
    }
    if (!bytes.length || bytes.length > 45 * 1024 * 1024) throw new Error('音乐文件大小异常');
    const dir = mediaSync.ensureSyncDir();
    const tmp = path.join(dir, `${Date.now()}_${fileName}`);
    fs.writeFileSync(tmp, bytes);
    try {
      const out = await mediaSync.pushLocalFile(tmp, fileName, { config: c });
      json(res, 200, { ok: true, ...out, bytes: bytes.length });
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
  } catch (e) {
    json(res, 502, { ok: false, error: e.message });
  }
});

route('GET', '/api/music-tracks', 'media:read', async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
  const category = String(url.searchParams.get('category') || '').trim();
  const status = String(url.searchParams.get('status') || '').trim();
  let rows = db.all('SELECT * FROM music_tracks ORDER BY sort_order, id');
  if (status) rows = rows.filter((m) => m.status === status);
  if (category) rows = rows.filter((m) => (m.category || '') === category);
  if (q) rows = rows.filter((m) => [m.title, m.artist, m.album, m.category, m.language, m.mood, m.source, m.license, ...parseJson(m.tags, [])].join(' ').toLowerCase().includes(q));
  json(res, 200, { tracks: rows.map(mediaLibrary.musicDto), index: mediaSync.getMusicIndexState() });
});

route('GET', '/api/music-index', 'media:read', async (req, res) => {
  json(res, 200, { ok: true, index: mediaSync.getMusicIndexState() });
});

route('POST', '/api/music-index/sync', 'media:write', async (req, res, params, session) => {
  const index = await mediaSync.pushMusicIndex({});
  audit(session, req, 'music.index.sync', 'robot', index);
  json(res, 200, { ok: !!index.ok, index });
});

route('POST', '/api/music-tracks', 'media:write', async (req, res, params, session) => {
  const safeName = path.basename(mediaHeader(req, 'x-filename') || 'music.mp3').replace(/[^0-9a-zA-Z._-]/g, '_');
  const ext = path.extname(safeName).toLowerCase();
  if (!['.mp3', '.wav', '.ogg', '.m4a'].includes(ext)) { json(res, 400, { error: '仅支持 mp3/wav/ogg/m4a' }); return; }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 40 * 1024 * 1024) { json(res, 413, { error: '音乐文件不能超过 40MB' }); return; }
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (!bytes.length) { json(res, 400, { error: '文件为空' }); return; }
  const fileName = `music_${Date.now().toString(36)}_${safeName}`;
  const file = path.join(mediaLibrary.MUSIC_DIR, fileName);
  fs.writeFileSync(file, bytes);
  const durationMs = await mediaLibrary.probeDuration(file);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const mime = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4' }[ext];
  const r = db.run(`INSERT INTO music_tracks
    (title, artist, album, category, tags, language, mood, bpm, file_name, mime, bytes, duration_ms, sha256, lyrics, source, license, status, sort_order, created_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    mediaHeader(req, 'x-title') || path.basename(safeName, ext),
    mediaHeader(req, 'x-artist') || '', mediaHeader(req, 'x-album') || '',
    mediaHeader(req, 'x-category') || '其他',
    toJson(String(mediaHeader(req, 'x-tags') || '').split(',').map((x) => x.trim()).filter(Boolean)),
    mediaHeader(req, 'x-language') || '', mediaHeader(req, 'x-mood') || '',
    Number(mediaHeader(req, 'x-bpm')) || 0, fileName, mime, bytes.length, durationMs, sha256,
    mediaHeader(req, 'x-lyrics') || '', mediaHeader(req, 'x-source') || '上传',
    mediaHeader(req, 'x-license') || '', mediaHeader(req, 'x-status') || 'published',
    Number(mediaHeader(req, 'x-sort-order')) || 0, session.user.displayName, now(), now());
  const id = Number(r.lastInsertRowid);
  let sync = { ok: false, error: '未同步' };
  try {
    sync = await mediaSync.syncTrack(id, {});
  } catch (e) {
    sync = { ok: false, error: e.message };
  }
  audit(session, req, 'music.create', fileName, { bytes: bytes.length, durationMs, synced: !!sync.ok });
  json(res, 200, { ok: true, id, durationMs, sync, index: (sync && sync.index) || mediaSync.getMusicIndexState(), track: mediaLibrary.musicDto(db.get('SELECT * FROM music_tracks WHERE id = ?', id)) });
});

route('POST', '/api/music-tracks/:id/sync', 'media:write', async (req, res, params, session) => {
  const m = db.get('SELECT * FROM music_tracks WHERE id = ?', Number(params.id));
  if (!m) { json(res, 404, { error: '音乐不存在' }); return; }
  const body = await readBody(req);
  try {
    const out = await mediaSync.syncTrack(m.id, { deviceSn: body.deviceSn });
    audit(session, req, 'music.sync', m.file_name, { ok: true, mode: out.mode || 'remote', index: out.index && out.index.ok });
    json(res, 200, { ok: true, sync: out, index: out.index || mediaSync.getMusicIndexState(), track: mediaLibrary.musicDto(db.get('SELECT * FROM music_tracks WHERE id = ?', m.id)) });
  } catch (e) {
    audit(session, req, 'music.sync', m.file_name, { ok: false, error: e.message });
    json(res, 409, { ok: false, error: e.message });
  }
});

route('PATCH', '/api/music-tracks/:id', 'media:write', async (req, res, params, session) => {
  const m = db.get('SELECT * FROM music_tracks WHERE id = ?', Number(params.id));
  if (!m) { json(res, 404, { error: '音乐不存在' }); return; }
  const body = await readBody(req);
  db.run(`UPDATE music_tracks SET title=?, artist=?, album=?, category=?, tags=?, language=?, mood=?, bpm=?, lyrics=?, source=?, license=?, status=?, sort_order=?, updated_at=? WHERE id=?`,
    body.title !== undefined ? String(body.title) : m.title,
    body.artist !== undefined ? String(body.artist) : m.artist,
    body.album !== undefined ? String(body.album) : m.album,
    body.category !== undefined ? String(body.category) : m.category,
    body.tags !== undefined ? toJson(body.tags) : m.tags,
    body.language !== undefined ? String(body.language) : m.language,
    body.mood !== undefined ? String(body.mood) : m.mood,
    body.bpm !== undefined ? Number(body.bpm) || 0 : m.bpm,
    body.lyrics !== undefined ? String(body.lyrics) : m.lyrics,
    body.source !== undefined ? String(body.source) : m.source,
    body.license !== undefined ? String(body.license) : m.license,
    body.status !== undefined ? String(body.status) : m.status,
    body.sortOrder !== undefined ? Number(body.sortOrder) || 0 : m.sort_order,
    now(), m.id);
  audit(session, req, 'music.update', String(m.id), { status: body.status });
  let index = mediaSync.getMusicIndexState();
  try { index = await mediaSync.pushMusicIndex({}); } catch (e) { index = { ok: false, error: e.message }; }
  json(res, 200, { ok: true, index, track: mediaLibrary.musicDto(db.get('SELECT * FROM music_tracks WHERE id = ?', m.id)) });
});

route('DELETE', '/api/music-tracks/:id', 'media:write', async (req, res, params, session) => {
  const m = db.get('SELECT * FROM music_tracks WHERE id = ?', Number(params.id));
  if (!m) { json(res, 404, { error: '音乐不存在' }); return; }
  try { fs.unlinkSync(path.join(mediaLibrary.MUSIC_DIR, m.file_name)); } catch { /* ignore */ }
  db.run('DELETE FROM music_tracks WHERE id = ?', m.id);
  audit(session, req, 'music.delete', m.file_name, {});
  let index = mediaSync.getMusicIndexState();
  try { index = await mediaSync.pushMusicIndex({}); } catch (e) { index = { ok: false, error: e.message }; }
  json(res, 200, { ok: true, index });
});

route('GET', '/api/music-tracks/:id/file', 'media:read', async (req, res, params) => {
  const m = db.get('SELECT * FROM music_tracks WHERE id = ?', Number(params.id));
  if (!m) { res.writeHead(404); res.end('not found'); return; }
  const file = path.join(mediaLibrary.MUSIC_DIR, m.file_name);
  if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': m.mime || 'application/octet-stream', 'Cache-Control': 'private, max-age=3600' });
  fs.createReadStream(file).pipe(res);
});

route('POST', '/api/music-tracks/:id/test', 'media:write', async (req, res, params, session) => {
  const m = db.get('SELECT * FROM music_tracks WHERE id = ?', Number(params.id));
  if (!m) { json(res, 404, { error: '音乐不存在' }); return; }
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d) { json(res, 404, { error: '设备不存在' }); return; }
  if (d.protocol === 'aicontrol') { json(res, 400, { ok: false, error: 'AIControl 不支持音乐播放，请在 Companion 通道测试' }); return; }
  try {
    const r = await hub.command(d.sn, 'play-audio', { file: m.file_name, volume: body.volume || 0.7 });
    const data = r.data || {};
    if (!r.ok || data.ok === false) {
      const failure = deviceFailure(r, '音乐播放失败');
      audit(session, req, 'music.test', m.file_name, { device: d.sn, ok: false, code: failure.code });
      json(res, failureHttpStatus(r, failure.code), failure);
      return;
    }
    audit(session, req, 'music.test', m.file_name, { device: d.sn, ok: true });
    json(res, 200, { ok: true, music: m.title, result: data });
  } catch (err) {
    audit(session, req, 'music.test', m.file_name, { device: d.sn, ok: false, code: err.code || 'music_error' });
    json(res, 409, { ok: false, code: err.code || 'music_error', error: err.message });
  }
});

/* ---------------- Action packs ---------------- */

const ACTION_DIR = path.join(config.DATA_DIR, 'actions');
fs.mkdirSync(ACTION_DIR, { recursive: true });

route('GET', '/api/catalog', 'actions:read', async (req, res) => {
  const kind = catalog.KINDS.includes(req.query.get('kind')) ? req.query.get('kind') : 'action';
  const data = catalog.list(kind, {
    q: req.query.get('q') || '', source: req.query.get('source') || '',
    danger: req.query.get('danger') || '', executable: req.query.get('executable') || '',
    page: req.query.get('page'), pageSize: req.query.get('pageSize'),
  });
  json(res, 200, { kind, reference: catalog.REFERENCE[kind], ...data });
});

route('GET', '/api/catalog/diff', 'actions:read', async (req, res) => {
  json(res, 200, catalog.diff());
});

route('POST', '/api/catalog/sync', 'actions:write', async (req, res, params, session) => {
  try {
    const r = await catalog.syncCompanion();
    audit(session, req, 'catalog.sync', 'companion', r.counts);
    json(res, 200, r);
  } catch (e) {
    json(res, 502, { error: e.message });
  }
});

route('POST', '/api/catalog/test', 'hub:test', async (req, res, params, session) => {
  const body = await readBody(req);
  const kind = catalog.KINDS.includes(body.kind) ? body.kind : '';
  if (!kind || !body.id) { json(res, 400, { error: 'kind 与 id 必填' }); return; }
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId || 1));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const health = await deviceHealth(d);
  const pre = motionPreflight(health, kind === 'expression' ? '表情试播' : '动作试播', d);
  if (pre) { json(res, pre.status, Object.assign({}, pre.body, { kind, id: body.id })); return; }
  const healthState = deviceState(health);
  const r = await catalog.test(kind, body.id, d);
  const ok = !!(r && r.ok);
  audit(session, req, 'catalog.test', `${kind}:${body.id}`, { ok, latency: r && r.latencyMs, error: r && r.error });
  if (ok) { json(res, 200, Object.assign({}, r, { deviceState: healthState })); return; }
  const failure = deviceFailure({ data: r || {} }, `${kind}试播失败`, { deviceState: healthState });
  json(res, 409, Object.assign({ kind, id: body.id }, failure));
});

route('GET', '/api/actions', 'actions:read', async (req, res) => {
  json(res, 200, { actions: db.all('SELECT * FROM action_packs ORDER BY sort_order, id').map(actionDto) });
});

route('POST', '/api/actions/import-builtin', 'actions:write', async (req, res, params, session) => {
  const r = actionImport.importBuiltins(session.user.displayName);
  audit(session, req, 'action.import.builtin', 'robot', r);
  json(res, 200, { ok: true, ...r });
});

route('POST', '/api/actions', 'actions:write', async (req, res, params, session) => {
  const decodeHeader = (value) => {
    try { return decodeURIComponent(String(value || '')); } catch { return String(value || ''); }
  };
  const rawName = decodeHeader(req.headers['x-filename']) || 'action.ubx';
  const safe = path.basename(rawName).replace(/[^0-9a-zA-Z._-]/g, '_');
  const name = safe.replace(/\.ubx$/i, '').slice(0, 60);
  if (!name) { json(res, 400, { error: '文件名不合法' }); return; }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) { json(res, 413, { error: '动作包不能超过 4MB' }); return; }
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (!bytes.length) { json(res, 400, { error: '文件为空' }); return; }
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const file = path.join(ACTION_DIR, `${sha256.slice(0, 12)}_${safe}`);
  fs.writeFileSync(file, bytes);
  try {
    const r = db.run(`INSERT INTO action_packs
      (name, display_name, file_name, sha256, bytes, tags, category, group_name, description, source_type, action_id, status, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      name, decodeHeader(req.headers['x-display-name']) || name, path.basename(file), sha256, bytes.length,
      toJson(decodeHeader(req.headers['x-tags']).split(',').map((x) => x.trim()).filter(Boolean)),
      decodeHeader(req.headers['x-category']) || '未分类', decodeHeader(req.headers['x-group']) || '未分组',
      decodeHeader(req.headers['x-description']) || '', 'ubx', '', 'draft', session.user.displayName, now());
    audit(session, req, 'action.upload', name, { sha256, bytes: bytes.length });
    json(res, 200, { ok: true, id: Number(r.lastInsertRowid), sha256, bytes: bytes.length });
  } catch {
    json(res, 409, { error: '同名动作包已存在' });
  }
});

route('PATCH', '/api/actions/:id', 'actions:write', async (req, res, params, session) => {
  const a = db.get('SELECT * FROM action_packs WHERE id = ?', Number(params.id));
  if (!a) { json(res, 404, { error: '动作包不存在' }); return; }
  const body = await readBody(req);
  const isBuiltin = a.source_type === 'robot_builtin';
  const status = isBuiltin ? 'published' : (body.status === 'published' ? 'published' : 'draft');
  db.run(`UPDATE action_packs SET status=?, display_name=?, category=?, group_name=?, description=?, tags=?, aliases=? WHERE id=?`,
    status,
    body.displayName !== undefined ? String(body.displayName) : a.display_name,
    body.category !== undefined ? String(body.category) : a.category,
    body.groupName !== undefined ? String(body.groupName) : a.group_name,
    body.description !== undefined ? String(body.description) : a.description,
    body.tags !== undefined ? toJson(body.tags) : a.tags,
    body.aliases !== undefined ? toJson(body.aliases) : a.aliases,
    a.id);
  audit(session, req, status === 'published' ? 'action.publish' : 'action.unpublish', a.name, {});
  if (!isBuiltin) await syncHub(session, req, 'action.status', a.name);
  json(res, 200, { ok: true, status });
});

route('DELETE', '/api/actions/:id', 'actions:write', async (req, res, params, session) => {
  const a = db.get('SELECT * FROM action_packs WHERE id = ?', Number(params.id));
  if (!a) { json(res, 404, { error: '动作包不存在' }); return; }
  if (a.source_type === 'robot_builtin') { json(res, 409, { error: '机器人内置动作不可删除，可停用编排引用' }); return; }
  db.run('DELETE FROM action_packs WHERE id = ?', a.id);
  try { fs.unlinkSync(path.join(ACTION_DIR, a.file_name)); } catch { /* ignore */ }
  audit(session, req, 'action.delete', a.name, { sha256: a.sha256 });
  await syncHub(session, req, 'action.delete', a.name);
  json(res, 200, { ok: true });
});

route('POST', '/api/actions/:id/test', 'actions:write', async (req, res, params, session) => {
  const a = db.get('SELECT * FROM action_packs WHERE id = ?', Number(params.id));
  if (!a) { json(res, 404, { error: '动作包不存在' }); return; }
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId || 1));
  if (!d) { json(res, 404, { error: '设备不存在' }); return; }
  const builtin = a.source_type === 'robot_builtin';
  if (builtin && !/^[A-Za-z0-9_-]{1,40}$/.test(String(a.action_id || ''))) {
    json(res, 400, { ok: false, code: 'invalid_action_id', error: '内置动作缺少有效 action_id，不能用中文名称执行', hint: '请重新导入内置动作库后重试', deviceState: undefined });
    return;
  }
  const health = await deviceHealth(d);
  const pre = motionPreflight(health, '动作试播', d);
  if (pre) { json(res, pre.status, pre.body); return; }
  const healthState = deviceState(health);
  let target = d;
  let channel = 'sdk';
  let fallback = null;
  let r;
  if (builtin) {
    if (d.protocol === 'aicontrol') {
      channel = 'mcp';
      r = await aicontrol.request('/admin/api/tool-call', {
        method: 'POST', timeout: 30000,
        body: { mac: d.sn, name: 'self_play_action', arguments: { actionId: a.action_id } },
      });
    } else {
      r = await hub.command(d.sn, 'action', { name: a.action_id });
      const rd0 = r.data && typeof r.data === 'object' ? r.data : {};
      if (!r.ok || rd0.ok === false) {
        if (/^sdk_/.test(String(rd0.code || r.code || ''))) {
          const alt = listDevices().find((x) => x.protocol === 'aicontrol' && (!d.org_id || x.orgId === d.org_id));
          if (alt) {
            const fr = await aicontrol.request('/admin/api/tool-call', {
              method: 'POST', timeout: 30000,
              body: { mac: alt.sn, name: 'self_play_action', arguments: { actionId: a.action_id } },
            });
            if (fr.ok) {
              fallback = { from: d.sn, to: alt.sn, toName: alt.name, reason: rd0.error || r.error || 'Mini SDK 不可用' };
              target = alt;
              channel = 'mcp';
              r = fr;
            } else {
              fallback = { from: d.sn, to: alt.sn, toName: alt.name, failed: true, error: fr.data && fr.data.error || 'AIControl 试播失败' };
            }
          }
        }
      }
    }
  } else if (d.protocol === 'aicontrol') {
    const payload = {
      ok: false, code: 'ubx_requires_sdk',
      error: 'AIControl 运行时只支持机器人内置动作',
      hint: 'UBX 自定义动作需要 Mini SDK 通道。请在机器人 PC 启动助手/伴侣服务，或改用内置动作在 AIControl 上试播。',
      device: { id: d.id, name: d.name, protocol: d.protocol }, channel: 'sdk',
    };
    audit(session, req, 'action.test', a.name, { ok: false, device: d.sn, source: a.source_type, code: payload.code });
    json(res, 400, payload);
    return;
  } else {
    r = await hub.command(d.sn, 'custom-action', { name: a.name });
  }
  const data = r.data && typeof r.data === 'object' ? r.data : {};
  const businessOk = r.ok && data.ok !== false;
  const failure = businessOk ? null : deviceFailure(r, '动作试播失败', { deviceState: healthState, channel });
  if (failure && /^sdk_/.test(String(failure.code))) {
    failure.hint = builtin
      ? (fallback
        ? 'Mini SDK 不可用，AIControl 通道试播也未成功。请确认机器人语音服务在线，或启动 PC 助手/伴侣服务。'
        : 'Mini SDK 未连接，且未配置可用的 AIControl 设备。请确认设备在线，或启动 PC 助手/伴侣服务。')
      : 'UBX 自定义动作需要 Mini SDK 在线。请在机器人 PC 启动助手/伴侣服务后再试；内置动作可切换 AIControl 设备试播。';
    failure.error = `[code ${failure.code}] ${failure.message}（${failure.hint}）`;
    failure.detail = failure.hint;
  }
  const code = businessOk ? '' : failure.code;
  const payload = {
    ok: businessOk, code,
    error: businessOk ? '' : failure.error,
    message: businessOk ? '' : failure.message,
    hint: businessOk ? '' : failure.hint,
    detail: businessOk ? '' : failure.detail,
    deviceState: healthState,
    sdk_cmd: businessOk ? data.sdk_cmd : failure.sdk_cmd,
    device: { id: target.id, name: target.name, protocol: target.protocol },
    channel, fallback,
    result: businessOk ? (data.result !== undefined ? data.result : data) : undefined,
    latencyMs: data.latencyMs,
  };
  audit(session, req, 'action.test', a.name, { ok: businessOk, device: d.sn, via: target.sn, source: a.source_type, code, fallback: !!fallback });
  json(res, businessOk ? 200 : failureHttpStatus(r, code), payload);
});

/* ---------------- Jobs / P0 agent ---------------- */

function jobDto(row) {
  if (!row) return null;
  return Object.assign({}, row, { config: parseJson(row.config_json, {}) });
}

function jobVersionDto(row) {
  if (!row) return null;
  return Object.assign({}, row, {
    manifest: parseJson(row.manifest_json, {}), tools: parseJson(row.tools_json, []),
    guards: parseJson(row.guards_json, {}),
  });
}

route('GET', '/api/jobs', 'jobs:read', async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const status = url.searchParams.get('status') || '';
  const role = url.searchParams.get('role') || '';
  let rows = db.all('SELECT * FROM job_definitions ORDER BY id');
  if (status) rows = rows.filter((x) => x.status === status);
  if (role) rows = rows.filter((x) => x.role === role);
  json(res, 200, {
    ok: true,
    jobs: rows.map((x) => Object.assign(jobDto(x), {
      currentVersion: jobVersionDto(db.get('SELECT * FROM job_versions WHERE job_id = ? AND version = ?', x.id, x.current_version || 1)),
      sessions: db.get('SELECT COUNT(*) n FROM job_sessions WHERE job_id = ?', x.id).n,
    })),
  });
});

route('POST', '/api/jobs', 'jobs:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const code = String(body.code || '').trim();
  const name = String(body.name || '').trim();
  if (!/^[a-z0-9_\-]{2,40}$/.test(code) || !name) { json(res, 400, { ok: false, error: 'code（小写字母数字下划线）与 name 必填' }); return; }
  if (db.get('SELECT id FROM job_definitions WHERE code = ?', code)) { json(res, 409, { ok: false, error: '岗位编码已存在' }); return; }
  const ts = now();
  const r = db.run('INSERT INTO job_definitions (code,name,role,description,status,current_version,config_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    code, name, String(body.role || 'receptionist'), String(body.description || ''), 'draft', 1, toJson(body.config || {}), ts, ts);
  const id = Number(r.lastInsertRowid);
  const manifestJson = body.manifest || {};
  db.run('INSERT INTO job_versions (job_id,version,manifest_json,prompt,tools_json,guards_json,changelog,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id, 1, toJson(manifestJson), String(body.prompt || ''), toJson(body.tools || []), toJson(body.guards || {}), 'created', session.user.displayName || 'admin', ts);
  audit(session, req, 'job.create', code, { id });
  json(res, 200, { ok: true, job: jobDto(db.get('SELECT * FROM job_definitions WHERE id = ?', id)) });
});

route('GET', '/api/jobs/:id', 'jobs:read', async (req, res, params) => {
  const j = db.get('SELECT * FROM job_definitions WHERE id = ?', Number(params.id));
  if (!j) { json(res, 404, { ok: false, error: '岗位不存在' }); return; }
  json(res, 200, {
    ok: true, job: jobDto(j),
    versions: db.all('SELECT * FROM job_versions WHERE job_id = ? ORDER BY version DESC', j.id).map(jobVersionDto),
    currentVersion: jobVersionDto(db.get('SELECT * FROM job_versions WHERE job_id = ? AND version = ?', j.id, j.current_version || 1)),
    sessions: db.all('SELECT * FROM job_sessions WHERE job_id = ? ORDER BY started_at DESC LIMIT 20', j.id).map((s) => jobRuntime.sessionView(s)),
  });
});

route('PATCH', '/api/jobs/:id', 'jobs:write', async (req, res, params, session) => {
  const j = db.get('SELECT * FROM job_definitions WHERE id = ?', Number(params.id));
  if (!j) { json(res, 404, { ok: false, error: '岗位不存在' }); return; }
  const body = await readBody(req);
  db.run('UPDATE job_definitions SET name=?, role=?, description=?, status=?, config_json=?, updated_at=? WHERE id=?',
    body.name !== undefined ? String(body.name).slice(0, 80) : j.name,
    body.role !== undefined ? String(body.role).slice(0, 30) : j.role,
    body.description !== undefined ? String(body.description).slice(0, 1000) : j.description,
    body.status !== undefined ? String(body.status) : j.status,
    body.config !== undefined ? toJson(body.config) : j.config_json,
    now(), j.id);
  audit(session, req, 'job.update', j.code, { status: body.status });
  json(res, 200, { ok: true, job: jobDto(db.get('SELECT * FROM job_definitions WHERE id = ?', j.id)) });
});

route('DELETE', '/api/jobs/:id', 'jobs:write', async (req, res, params, session) => {
  const j = db.get('SELECT * FROM job_definitions WHERE id = ?', Number(params.id));
  if (!j) { json(res, 404, { ok: false, error: '岗位不存在' }); return; }
  db.run("UPDATE job_definitions SET status='offline', updated_at=? WHERE id=?", now(), j.id);
  audit(session, req, 'job.offline', j.code, {});
  json(res, 200, { ok: true });
});

route('POST', '/api/jobs/:id/publish', 'jobs:write', async (req, res, params, session) => {
  const j = db.get('SELECT * FROM job_definitions WHERE id = ?', Number(params.id));
  if (!j) { json(res, 404, { ok: false, error: '岗位不存在' }); return; }
  const body = await readBody(req);
  const latest = db.get('SELECT * FROM job_versions WHERE job_id = ? ORDER BY version DESC LIMIT 1', j.id);
  const version = latest ? latest.version + 1 : 1;
  const manifest = body.manifest || (latest ? parseJson(latest.manifest_json, {}) : {});
  const ts = now();
  db.run('INSERT INTO job_versions (job_id,version,manifest_json,prompt,tools_json,guards_json,changelog,created_by,created_at,published_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    j.id, version, toJson(manifest), String(body.prompt || (latest && latest.prompt) || ''), toJson(body.tools || (latest ? parseJson(latest.tools_json, []) : [])),
    toJson(body.guards || (latest ? parseJson(latest.guards_json, {}) : {})), String(body.changelog || 'publish'), session.user.displayName || 'admin', ts, ts);
  db.run("UPDATE job_definitions SET status='published', current_version=?, updated_at=? WHERE id=?", version, ts, j.id);
  audit(session, req, 'job.publish', j.code, { version });
  json(res, 200, { ok: true, version });
});

route('GET', '/api/jobs/:id/versions', 'jobs:read', async (req, res, params) => {
  const j = db.get('SELECT * FROM job_definitions WHERE id = ?', Number(params.id));
  if (!j) { json(res, 404, { ok: false, error: '岗位不存在' }); return; }
  json(res, 200, { ok: true, versions: db.all('SELECT * FROM job_versions WHERE job_id = ? ORDER BY version DESC', j.id).map(jobVersionDto) });
});

route('POST', '/api/jobs/:id/rollback', 'jobs:write', async (req, res, params, session) => {
  const j = db.get('SELECT * FROM job_definitions WHERE id = ?', Number(params.id));
  if (!j) { json(res, 404, { ok: false, error: '岗位不存在' }); return; }
  const body = await readBody(req);
  const v = db.get('SELECT * FROM job_versions WHERE job_id = ? AND version = ?', j.id, Number(body.version));
  if (!v) { json(res, 404, { ok: false, error: '版本不存在' }); return; }
  db.run('UPDATE job_definitions SET current_version=?, updated_at=? WHERE id=?', v.version, now(), j.id);
  audit(session, req, 'job.rollback', j.code, { version: v.version });
  json(res, 200, { ok: true, version: v.version });
});

route('GET', '/api/job-tools', 'jobs:read', async (req, res) => {
  json(res, 200, { ok: true, tools: db.all('SELECT * FROM job_tools ORDER BY id') });
});

route('POST', '/api/job-tools', 'jobs:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const name = String(body.name || '').trim();
  if (!/^[a-z0-9_]{2,40}$/.test(name)) { json(res, 400, { ok: false, error: '工具名必须为小写字母数字下划线' }); return; }
  const ts = now();
  const cur = db.get('SELECT * FROM job_tools WHERE name = ?', name);
  if (cur) {
    db.run('UPDATE job_tools SET kind=?,description=?,input_schema=?,output_schema=?,risk_level=?,requires_approval=?,timeout_ms=?,endpoint=?,enabled=?,updated_at=? WHERE id=?',
      String(body.kind || cur.kind), String(body.description || cur.description), toJson(body.inputSchema || {}), toJson(body.outputSchema || {}),
      String(body.riskLevel || cur.risk_level), body.requiresApproval ? 1 : 0, Number(body.timeoutMs) || cur.timeout_ms, String(body.endpoint || cur.endpoint), body.enabled === false ? 0 : 1, ts, cur.id);
    audit(session, req, 'job.tool.update', name, {});
    json(res, 200, { ok: true, tool: db.get('SELECT * FROM job_tools WHERE id = ?', cur.id) });
    return;
  }
  const r = db.run('INSERT INTO job_tools (name,kind,description,input_schema,output_schema,risk_level,requires_approval,timeout_ms,idempotent,endpoint,enabled,version,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    name, String(body.kind || 'backend'), String(body.description || ''), toJson(body.inputSchema || {}), toJson(body.outputSchema || {}),
    String(body.riskLevel || 'low'), body.requiresApproval ? 1 : 0, Number(body.timeoutMs) || 15000, 1, String(body.endpoint || ''), 1, 1, ts, ts);
  audit(session, req, 'job.tool.create', name, {});
  json(res, 200, { ok: true, tool: db.get('SELECT * FROM job_tools WHERE id = ?', Number(r.lastInsertRowid)) });
});

route('PATCH', '/api/job-tools/:id', 'jobs:write', async (req, res, params, session) => {
  const t = db.get('SELECT * FROM job_tools WHERE id = ?', Number(params.id));
  if (!t) { json(res, 404, { ok: false, error: '工具不存在' }); return; }
  const body = await readBody(req);
  db.run('UPDATE job_tools SET enabled=?, risk_level=?, requires_approval=?, timeout_ms=?, description=?, updated_at=? WHERE id=?',
    body.enabled === undefined ? t.enabled : (body.enabled ? 1 : 0),
    body.riskLevel !== undefined ? String(body.riskLevel) : t.risk_level,
    body.requiresApproval === undefined ? t.requires_approval : (body.requiresApproval ? 1 : 0),
    body.timeoutMs !== undefined ? Number(body.timeoutMs) : t.timeout_ms,
    body.description !== undefined ? String(body.description) : t.description, now(), t.id);
  audit(session, req, 'job.tool.patch', t.name, {});
  json(res, 200, { ok: true, tool: db.get('SELECT * FROM job_tools WHERE id = ?', t.id) });
});

route('POST', '/api/job-sessions', 'jobs:run', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { ok: false, error: '设备不存在' }); return; }
  try {
    const id = jobRuntime.createSession({ jobCode: body.jobCode || 'receptionist', deviceId: d.id, appUserId: body.appUserId || null, params: body.params || {}, goal: body.goal || '' });
    audit(session, req, 'job.session.start', d.sn, { sessionId: id, jobCode: body.jobCode || 'receptionist', mock: !!(body.params && body.params.mock) });
    json(res, 200, { ok: true, session: jobRuntime.sessionView(db.get('SELECT * FROM job_sessions WHERE id = ?', id)) });
  } catch (e) {
    json(res, e.code === 'job_not_found' || e.code === 'device_not_found' ? 404 : 500, { ok: false, code: e.code || 'job_start_failed', error: e.message });
  }
});

route('GET', '/api/job-sessions', 'jobs:read', async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const deviceId = Number(url.searchParams.get('deviceId') || 0);
  const status = url.searchParams.get('status') || '';
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
  let rows = db.all('SELECT * FROM job_sessions ORDER BY started_at DESC LIMIT ?', limit);
  if (deviceId) rows = rows.filter((x) => Number(x.device_id) === deviceId);
  if (status) rows = rows.filter((x) => x.status === status);
  json(res, 200, { ok: true, sessions: rows.map((s) => jobRuntime.sessionView(s)) });
});

route('GET', '/api/job-sessions/:id', 'jobs:read', async (req, res, params) => {
  const s = db.get('SELECT * FROM job_sessions WHERE id = ?', params.id);
  if (!s) { json(res, 404, { ok: false, error: '会话不存在' }); return; }
  json(res, 200, { ok: true, session: jobRuntime.sessionView(s) });
});

route('POST', '/api/job-sessions/:id/pause', 'jobs:run', async (req, res, params, session) => {
  try { json(res, 200, { ok: true, session: jobRuntime.pause(params.id) }); }
  catch (e) { json(res, 409, { ok: false, code: e.code || 'pause_failed', error: e.message }); }
});
route('POST', '/api/job-sessions/:id/resume', 'jobs:run', async (req, res, params, session) => {
  try { json(res, 200, { ok: true, session: jobRuntime.resume(params.id) }); }
  catch (e) { json(res, 409, { ok: false, code: e.code || 'resume_failed', error: e.message }); }
});
route('POST', '/api/job-sessions/:id/cancel', 'jobs:run', async (req, res, params, session) => {
  try { json(res, 200, { ok: true, session: jobRuntime.cancel(params.id) }); }
  catch (e) { json(res, 409, { ok: false, code: e.code || 'cancel_failed', error: e.message }); }
});

route('GET', '/api/job-sessions/:id/events', 'jobs:read', async (req, res, params) => {
  const url = new URL(req.url, 'http://local');
  const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
  json(res, 200, { ok: true, events: db.all('SELECT * FROM job_events WHERE session_id = ? AND seq > ? ORDER BY seq', params.id, since).map((e) => Object.assign({}, e, { payload: parseJson(e.payload_json, {}) })) });
});

route('GET', '/api/job-sessions/:id/artifacts', 'jobs:read', async (req, res, params) => {
  json(res, 200, { ok: true, artifacts: db.all('SELECT * FROM job_artifacts WHERE session_id = ? ORDER BY created_at DESC', params.id) });
});

route('GET', '/api/job-artifacts/:id/raw', 'jobs:read', async (req, res, params) => {
  let hit;
  try { hit = jobArtifacts.locate(params.id); }
  catch { hit = null; }
  if (!hit) { json(res, 404, { ok: false, code: 'artifact_not_found', error: '产物不存在或文件缺失' }); return; }
  res.writeHead(200, {
    'Content-Type': hit.mime,
    'Content-Length': hit.buffer.length,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `inline; filename="${hit.fileName}"`,
  });
  res.end(hit.buffer);
});

route('GET', '/api/job-budget', 'jobs:read', async (req, res) => {
  const raw = db.kvGet('job.budget', {});
  json(res, 200, { ok: true, settings: jobBudget.mergeBudgetConfig(raw), raw });
});

route('PUT', '/api/job-budget', 'jobs:write', async (req, res, params, session) => {
  const b = await readBody(req);
  try {
    const raw = jobBudget.normalizeBudgetObject(b, { strict: true });
    db.kvSet('job.budget', raw);
    const settings = jobBudget.mergeBudgetConfig(raw);
    audit(session, req, 'job.budget.settings', 'defaults', { maxToolCalls: settings.maxToolCalls, maxDurationMs: settings.maxDurationMs, maxCostUnits: settings.maxCostUnits, failureThreshold: settings.failureThreshold, failurePolicy: settings.failurePolicy, visionCostUnits: settings.visionCostUnits });
    json(res, 200, { ok: true, settings, raw });
  } catch (e) {
    json(res, 400, { ok: false, code: e.code || 'invalid_budget', error: e.message });
  }
});

route('GET', '/api/job-metrics', 'jobs:read', async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const from = Number(url.searchParams.get('from')) || (now() - 24 * 3600 * 1000);
  const to = Number(url.searchParams.get('to')) || now();
  const sessions = db.all('SELECT status, COUNT(*) n FROM job_sessions WHERE started_at BETWEEN ? AND ? GROUP BY status', from, to);
  const tools = db.all('SELECT tool, status, COUNT(*) n, AVG(latency_ms) avgMs FROM job_tool_calls WHERE created_at BETWEEN ? AND ? GROUP BY tool, status', from, to);
  const pendingApprovals = db.get("SELECT COUNT(*) n FROM job_approvals WHERE status='pending'").n;
  const round4 = (v) => Math.round((Number(v) || 0) * 10000) / 10000;
  const pct = (v) => Math.round((Number(v) || 0) * 1000) / 10;

  const jobRows = db.all('SELECT job_id, status, COUNT(*) n FROM job_sessions WHERE started_at BETWEEN ? AND ? GROUP BY job_id, status', from, to);
  const byJobMap = new Map();
  for (const j of db.all('SELECT id, code, name FROM job_definitions ORDER BY id')) {
    byJobMap.set(j.id, { jobId: j.id, code: j.code, name: j.name, sessions: 0, completed: 0, failed: 0 });
  }
  for (const row of jobRows) {
    let item = byJobMap.get(row.job_id);
    if (!item) {
      item = { jobId: row.job_id, code: `job_${row.job_id}`, name: `岗位#${row.job_id}`, sessions: 0, completed: 0, failed: 0 };
      byJobMap.set(row.job_id, item);
    }
    item.sessions += row.n;
    if (row.status === 'completed') item.completed += row.n;
    else if (row.status === 'failed') item.failed += row.n;
  }
  const byJob = [...byJobMap.values()].map((x) => {
    const rate = x.sessions ? round4(x.completed / x.sessions) : 0;
    return Object.assign({}, x, { completionRate: rate, completionRatePct: pct(rate) });
  });
  const totalSessions = byJob.reduce((n, x) => n + x.sessions, 0);
  const totalCompleted = byJob.reduce((n, x) => n + x.completed, 0);
  const totalFailed = byJob.reduce((n, x) => n + x.failed, 0);
  const completionRate = totalSessions ? round4(totalCompleted / totalSessions) : 0;
  const totals = {
    sessions: totalSessions,
    completed: totalCompleted,
    failed: totalFailed,
    completionRate,
    completionRatePct: pct(completionRate),
  };

  const sessionDurations = db.all(
    "SELECT started_at, ended_at FROM job_sessions WHERE started_at BETWEEN ? AND ? AND status = 'completed' AND started_at IS NOT NULL AND ended_at IS NOT NULL AND ended_at >= started_at",
    from, to
  );
  const avgSessionDurationMs = sessionDurations.length
    ? Math.round(sessionDurations.reduce((s, r) => s + (r.ended_at - r.started_at), 0) / sessionDurations.length)
    : null;

  const approvalRows = db.all('SELECT status, COUNT(*) n FROM job_approvals WHERE requested_at BETWEEN ? AND ? GROUP BY status', from, to);
  const approvalCounts = { total: 0, approved: 0, rejected: 0, expired: 0, pending: 0, cancelled: 0, other: 0 };
  for (const row of approvalRows) {
    approvalCounts.total += row.n;
    if (Object.prototype.hasOwnProperty.call(approvalCounts, row.status)) approvalCounts[row.status] += row.n;
    else approvalCounts.other += row.n;
  }
  const approvalDecided = approvalCounts.approved + approvalCounts.rejected + approvalCounts.expired;
  const approvalRate = approvalDecided ? round4(approvalCounts.approved / approvalDecided) : 0;
  const approvalWaits = db.all(
    'SELECT requested_at, decided_at FROM job_approvals WHERE requested_at BETWEEN ? AND ? AND decided_at IS NOT NULL AND requested_at IS NOT NULL AND decided_at >= requested_at',
    from, to
  );
  const approvalAvgWaitMs = approvalWaits.length
    ? Math.round(approvalWaits.reduce((s, r) => s + (r.decided_at - r.requested_at), 0) / approvalWaits.length)
    : null;
  const approvalStats = Object.assign({}, approvalCounts, {
    decided: approvalDecided,
    avgWaitMs: approvalAvgWaitMs,
    rate: approvalRate,
    ratePct: pct(approvalRate),
  });

  const toolStats = new Map();
  for (const row of tools) {
    let item = toolStats.get(row.tool);
    if (!item) {
      item = { tool: row.tool, total: 0, done: 0, failed: 0, denied: 0, other: 0 };
      toolStats.set(row.tool, item);
    }
    item.total += row.n;
    if (row.status === 'done') item.done += row.n;
    else if (row.status === 'failed') item.failed += row.n;
    else if (row.status === 'denied') item.denied += row.n;
    else item.other += row.n;
  }
  const toolErrors = [...toolStats.values()].map((x) => {
    const rate = x.total ? round4(x.failed / x.total) : 0;
    return Object.assign({}, x, { errorRate: rate, errorRatePct: pct(rate) });
  }).sort((a, b) => b.total - a.total || a.tool.localeCompare(b.tool));

  const toDate = new Date(to);
  const endDay = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate());
  const startDay = new Date(endDay.getFullYear(), endDay.getMonth(), endDay.getDate() - 6);
  const dayKey = (ms) => {
    const d = new Date(Number(ms));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const trendMap = new Map();
  const trend = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + i);
    const key = dayKey(d.getTime());
    const item = { date: key, sessions: 0, completed: 0 };
    trend.push(item);
    trendMap.set(key, item);
  }
  const trendEnd = new Date(endDay.getFullYear(), endDay.getMonth(), endDay.getDate() + 1).getTime();
  const trendRows = db.all('SELECT started_at, status FROM job_sessions WHERE started_at >= ? AND started_at < ?', startDay.getTime(), trendEnd);
  for (const row of trendRows) {
    const item = trendMap.get(dayKey(row.started_at));
    if (!item) continue;
    item.sessions += 1;
    if (row.status === 'completed') item.completed += 1;
  }

  const budgetSessions = db.all(
    `SELECT s.id, s.status, s.started_at, s.ended_at, s.context_json, s.job_id, j.code AS job_code, j.name AS job_name
     FROM job_sessions s LEFT JOIN job_definitions j ON j.id = s.job_id
     WHERE s.started_at BETWEEN ? AND ? ORDER BY s.started_at DESC LIMIT 500`,
    from, to
  );
  const budgetRangeIds = new Set(budgetSessions.map((s) => s.id));
  const budgetToolRows = db.all(
    'SELECT session_id, tool, status, COUNT(*) n FROM job_tool_calls WHERE created_at BETWEEN ? AND ? GROUP BY session_id, tool, status',
    from, to
  );
  const budgetToolAgg = new Map();
  const sessionCallCount = new Map();
  for (const row of budgetToolRows) {
    if (!budgetRangeIds.has(row.session_id)) continue;
    sessionCallCount.set(row.session_id, (sessionCallCount.get(row.session_id) || 0) + row.n);
    let ti = budgetToolAgg.get(row.tool);
    if (!ti) {
      ti = { tool: row.tool, calls: 0, failed: 0, estimatedCostUnits: null, costCalls: 0 };
      budgetToolAgg.set(row.tool, ti);
    }
    ti.calls += row.n;
    if (row.status === 'failed') ti.failed += row.n;
  }
  const budgetTotals = {
    sessions: budgetSessions.length,
    sessionsWithBudget: 0,
    toolCalls: 0,
    costUnits: null,
    costKnownSessions: 0,
    avgCostUnits: null,
    budgetExceeded: 0,
    durationExceeded: 0,
    circuitBreakerTrips: 0,
    avgToolCallUtilization: null,
    avgCostUtilization: null,
    avgDurationUtilization: null,
    avgWallDurationMs: null,
    avgActiveDurationMs: null,
  };
  const utilTool = [];
  const utilCost = [];
  const utilDuration = [];
  const wallDurations = [];
  const activeDurations = [];
  let costSum = 0;
  const budgetBySession = [];
  const utilOf = (used, limit) => {
    if (used === null || used === undefined || limit === null || limit === undefined) return null;
    const u = Number(used); const l = Number(limit);
    if (!Number.isFinite(u) || !Number.isFinite(l) || l <= 0) return null;
    return round4(u / l);
  };
  for (const s of budgetSessions) {
    const ctx = parseJson(s.context_json, {});
    const b = ctx.budget && typeof ctx.budget === 'object' ? ctx.budget : null;
    const cfg = b && b.config && typeof b.config === 'object' ? b.config : null;
    const actualCalls = sessionCallCount.get(s.id) || 0;
    const toolCalls = b && Number.isFinite(Number(b.toolCallsUsed)) ? Number(b.toolCallsUsed) : actualCalls;
    const costUnits = b && b.costUnitsUsed !== undefined && Number.isFinite(Number(b.costUnitsUsed)) ? Number(b.costUnitsUsed) : null;
    const maxToolCalls = cfg && Number.isFinite(Number(cfg.maxToolCalls)) ? Number(cfg.maxToolCalls) : null;
    const maxCostUnits = cfg && Number.isFinite(Number(cfg.maxCostUnits)) ? Number(cfg.maxCostUnits) : null;
    const maxDurationMs = cfg && Number.isFinite(Number(cfg.maxDurationMs)) ? Number(cfg.maxDurationMs) : null;
    const started = Number(s.started_at) || null;
    const ended = Number(s.ended_at) || null;
    const wallDurationMs = started ? Math.max(0, (ended || now()) - started) : null;
    const timing = ctx.timing && typeof ctx.timing === 'object' ? ctx.timing : null;
    let activeDurationMs = wallDurationMs;
    if (timing && (Number.isFinite(Number(timing.activeMs)) || Number(timing.activeStartedAt) > 0)) {
      const base = Math.max(0, Number(timing.activeMs) || 0);
      const startedAtNum = Number(timing.activeStartedAt);
      const openAt = Number.isFinite(startedAtNum) && startedAtNum > 0 ? startedAtNum : null;
      const endAt = ended || now();
      activeDurationMs = Math.round((base + (openAt ? Math.max(0, endAt - openAt) : 0)) * 1000) / 1000;
    }
    const item = {
      sessionId: s.id,
      jobId: s.job_id,
      jobCode: s.job_code || '',
      jobName: s.job_name || '',
      status: s.status,
      toolCalls,
      actualToolCalls: actualCalls,
      maxToolCalls,
      toolCallUtilization: utilOf(toolCalls, maxToolCalls),
      costUnits,
      maxCostUnits,
      costUtilization: utilOf(costUnits, maxCostUnits),
      durationMs: wallDurationMs,
      wallDurationMs,
      activeDurationMs,
      maxDurationMs,
      durationUtilization: utilOf(activeDurationMs, maxDurationMs),
      wallDurationUtilization: utilOf(wallDurationMs, maxDurationMs),
      consecutiveFailures: b ? Number(b.consecutiveFailures) || 0 : 0,
      totalFailures: b ? Number(b.totalFailures) || 0 : 0,
      circuitBreakerTrips: b ? Number(b.circuitBreakerTrips) || 0 : 0,
      circuitOpen: !!(b && b.circuit && b.circuit.open),
      budgetExceeded: !!(b && b.exceeded === 'budget_exceeded'),
      durationExceeded: !!(b && b.exceeded === 'duration_exceeded'),
      failureThreshold: cfg && Number.isFinite(Number(cfg.failureThreshold)) ? Number(cfg.failureThreshold) : null,
      failurePolicy: cfg ? cfg.failurePolicy : null,
    };
    budgetBySession.push(item);
    budgetTotals.toolCalls += toolCalls;
    if (b) budgetTotals.sessionsWithBudget += 1;
    if (costUnits !== null) { costSum += costUnits; budgetTotals.costKnownSessions += 1; }
    if (item.budgetExceeded) budgetTotals.budgetExceeded += 1;
    if (item.durationExceeded) budgetTotals.durationExceeded += 1;
    budgetTotals.circuitBreakerTrips += item.circuitBreakerTrips;
    if (item.toolCallUtilization !== null) utilTool.push(item.toolCallUtilization);
    if (item.costUtilization !== null) utilCost.push(item.costUtilization);
    if (item.durationUtilization !== null) utilDuration.push(item.durationUtilization);
    if (wallDurationMs !== null) wallDurations.push(wallDurationMs);
    if (activeDurationMs !== null) activeDurations.push(activeDurationMs);
    if (b && b.costByTool && typeof b.costByTool === 'object') {
      for (const [toolName, tc] of Object.entries(b.costByTool)) {
        let ti = budgetToolAgg.get(toolName);
        if (!ti) { ti = { tool: toolName, calls: 0, failed: 0, estimatedCostUnits: null, costCalls: 0 }; budgetToolAgg.set(toolName, ti); }
        const tcCost = Number(tc && tc.costUnits) || 0;
        const tcCalls = Number(tc && tc.calls) || 0;
        ti.estimatedCostUnits = (ti.estimatedCostUnits === null ? 0 : ti.estimatedCostUnits) + tcCost;
        ti.costCalls += tcCalls;
      }
    }
  }
  const avgOf = (arr) => (arr.length ? round4(arr.reduce((a, b) => a + b, 0) / arr.length) : null);
  if (budgetTotals.costKnownSessions > 0) {
    budgetTotals.costUnits = Math.round(costSum * 1000) / 1000;
    budgetTotals.avgCostUnits = round4(costSum / budgetTotals.costKnownSessions);
  }
  budgetTotals.avgToolCallUtilization = avgOf(utilTool);
  budgetTotals.avgCostUtilization = avgOf(utilCost);
  budgetTotals.avgDurationUtilization = avgOf(utilDuration);
  budgetTotals.avgWallDurationMs = wallDurations.length ? Math.round(wallDurations.reduce((a, b) => a + b, 0) / wallDurations.length) : null;
  budgetTotals.avgActiveDurationMs = activeDurations.length ? Math.round(activeDurations.reduce((a, b) => a + b, 0) / activeDurations.length) : null;
  const budgetByTool = [...budgetToolAgg.values()].map((t) => ({
    tool: t.tool, calls: t.calls, failed: t.failed,
    estimatedCostUnits: t.estimatedCostUnits,
    avgCostUnitsPerCall: t.estimatedCostUnits !== null && t.costCalls > 0 ? Math.round((t.estimatedCostUnits / t.costCalls) * 1000) / 1000 : null,
  })).sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool));
  const budget = { totals: budgetTotals, bySession: budgetBySession, byTool: budgetByTool };

  json(res, 200, {
    ok: true, from, to, sessions, tools, pendingApprovals,
    totals, byJob, avgSessionDurationMs,
    approvalStats, approvalAvgWaitMs, approvalRate, approvalRatePct: pct(approvalRate),
    toolErrors, trend, budget,
  });
});

route('GET', '/api/job-approvals', 'approvals:read', async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const status = url.searchParams.get('status') || '';
  let rows = db.all('SELECT * FROM job_approvals ORDER BY requested_at DESC LIMIT 200');
  if (status) rows = rows.filter((x) => x.status === status);
  json(res, 200, { ok: true, approvals: rows });
});

route('POST', '/api/job-approvals/:id/decide', 'approvals:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const decision = String(body.decision || '');
  if (!['approved', 'rejected'].includes(decision)) { json(res, 400, { ok: false, error: 'decision 必须为 approved/rejected' }); return; }
  try {
    const row = jobRuntime.decideApproval(params.id, decision, body.note || '', `admin:${session.user.id}`);
    audit(session, req, `job.approval.${decision}`, params.id, { note: body.note || '' });
    json(res, 200, { ok: true, approval: row });
  } catch (e) {
    json(res, 409, { ok: false, code: e.code || 'approval_failed', error: e.message });
  }
});

route('GET', '/api/job-zones', 'jobs:read', async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const deviceId = Number(url.searchParams.get('deviceId') || 0);
  let rows = db.all('SELECT * FROM job_zones ORDER BY id');
  if (deviceId) rows = rows.filter((x) => Number(x.device_id) === deviceId);
  json(res, 200, { ok: true, zones: rows.map((z) => Object.assign({}, z, { polygon: parseJson(z.polygon_json, {}), config: parseJson(z.config_json, {}) })) });
});

route('POST', '/api/job-zones', 'jobs:write', async (req, res, params, session) => {
  const b = await readBody(req);
  if (!String(b.name || '').trim()) { json(res, 400, { ok: false, error: 'name 必填' }); return; }
  const id = crypto.randomUUID();
  const ts = now();
  db.run('INSERT INTO job_zones (id,device_id,name,kind,polygon_json,config_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    id, b.deviceId ? Number(b.deviceId) : null, String(b.name).slice(0, 80), String(b.kind || 'station'), toJson(b.polygon || {}), toJson(b.config || {}), ts, ts);
  audit(session, req, 'job.zone.create', id, { name: b.name });
  json(res, 200, { ok: true, id });
});

route('PATCH', '/api/job-zones/:id', 'jobs:write', async (req, res, params, session) => {
  const z = db.get('SELECT * FROM job_zones WHERE id = ?', params.id);
  if (!z) { json(res, 404, { ok: false, error: '区域不存在' }); return; }
  const b = await readBody(req);
  db.run('UPDATE job_zones SET name=?, kind=?, polygon_json=?, config_json=?, updated_at=? WHERE id=?',
    b.name !== undefined ? String(b.name) : z.name, b.kind !== undefined ? String(b.kind) : z.kind,
    b.polygon !== undefined ? toJson(b.polygon) : z.polygon_json, b.config !== undefined ? toJson(b.config) : z.config_json, now(), z.id);
  audit(session, req, 'job.zone.update', z.id, {});
  json(res, 200, { ok: true });
});

route('DELETE', '/api/job-zones/:id', 'jobs:write', async (req, res, params, session) => {
  db.run('DELETE FROM job_waypoints WHERE zone_id = ?', params.id);
  const n = db.run('DELETE FROM job_zones WHERE id = ?', params.id).changes;
  audit(session, req, 'job.zone.delete', params.id, { changes: n });
  json(res, 200, { ok: true, deleted: n });
});

route('GET', '/api/job-waypoints', 'jobs:read', async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const zoneId = url.searchParams.get('zoneId') || '';
  const rows = zoneId ? db.all('SELECT * FROM job_waypoints WHERE zone_id = ? ORDER BY order_no', zoneId) : db.all('SELECT * FROM job_waypoints ORDER BY zone_id, order_no');
  json(res, 200, { ok: true, waypoints: rows.map((w) => Object.assign({}, w, { meta: parseJson(w.meta_json, {}) })) });
});

route('POST', '/api/job-waypoints', 'jobs:write', async (req, res, params, session) => {
  const b = await readBody(req);
  if (!String(b.name || '').trim()) { json(res, 400, { ok: false, error: 'name 必填' }); return; }
  const id = crypto.randomUUID();
  db.run('INSERT INTO job_waypoints (id,zone_id,name,order_no,x,y,heading,marker,meta_json) VALUES (?,?,?,?,?,?,?,?,?)',
    id, b.zoneId || null, String(b.name).slice(0, 80), Number(b.orderNo) || 0, Number(b.x) || 0, Number(b.y) || 0, Number(b.heading) || 0, String(b.marker || ''), toJson(b.meta || {}));
  audit(session, req, 'job.waypoint.create', id, { name: b.name });
  json(res, 200, { ok: true, id });
});

route('PATCH', '/api/job-waypoints/:id', 'jobs:write', async (req, res, params, session) => {
  const w = db.get('SELECT * FROM job_waypoints WHERE id = ?', params.id);
  if (!w) { json(res, 404, { ok: false, error: '点位不存在' }); return; }
  const b = await readBody(req);
  db.run('UPDATE job_waypoints SET name=?, order_no=?, x=?, y=?, heading=?, marker=?, meta_json=? WHERE id=?',
    b.name !== undefined ? String(b.name) : w.name, b.orderNo !== undefined ? Number(b.orderNo) : w.order_no,
    b.x !== undefined ? Number(b.x) : w.x, b.y !== undefined ? Number(b.y) : w.y, b.heading !== undefined ? Number(b.heading) : w.heading,
    b.marker !== undefined ? String(b.marker) : w.marker, b.meta !== undefined ? toJson(b.meta) : w.meta_json, w.id);
  audit(session, req, 'job.waypoint.update', w.id, {});
  json(res, 200, { ok: true });
});

route('DELETE', '/api/job-waypoints/:id', 'jobs:write', async (req, res, params, session) => {
  const n = db.run('DELETE FROM job_waypoints WHERE id = ?', params.id).changes;
  audit(session, req, 'job.waypoint.delete', params.id, { changes: n });
  json(res, 200, { ok: true, deleted: n });
});

function shiftRotationInput(b) {
  if (!b || typeof b !== 'object') return null;
  if (b.rotation === null) return { clear: true };
  const out = {};
  let touched = false;
  if (b.rotation && typeof b.rotation === 'object') {
    if (b.rotation.jobCodes !== undefined) { out.jobCodes = b.rotation.jobCodes; touched = true; }
    if (b.rotation.mode !== undefined) { out.mode = b.rotation.mode; touched = true; }
  }
  if (b.rotationJobCodes !== undefined) { out.jobCodes = b.rotationJobCodes; touched = true; }
  if (b.rotationMode !== undefined) { out.mode = b.rotationMode; touched = true; }
  return touched ? out : null;
}

function applyShiftRotation(shiftId, input) {
  if (!input) return null;
  if (input.clear) return jobScheduler.setShiftRotation(shiftId, { jobCodes: [] });
  if (input.jobCodes !== undefined && (!Array.isArray(input.jobCodes) || input.jobCodes.some((x) => typeof x !== 'string'))) {
    throw Object.assign(new Error('rotationJobCodes 必须为字符串数组'), { code: 'invalid_rotation' });
  }
  if (input.mode !== undefined && !['sequence', 'date'].includes(input.mode)) {
    throw Object.assign(new Error('rotationMode 必须为 sequence 或 date'), { code: 'invalid_rotation' });
  }
  const cur = jobScheduler.getShiftRotation(shiftId);
  return jobScheduler.setShiftRotation(shiftId, {
    jobCodes: input.jobCodes !== undefined ? input.jobCodes : cur.jobCodes,
    mode: input.mode !== undefined ? input.mode : cur.mode,
  });
}

route('GET', '/api/job-shifts', 'jobs:read', async (req, res) => {
  json(res, 200, {
    ok: true,
    shifts: db.all('SELECT * FROM job_shifts ORDER BY created_at DESC').map((s) => Object.assign({}, s, {
      params: parseJson(s.params_json, {}), rotation: jobScheduler.getShiftRotation(s.id),
    })),
  });
});

route('POST', '/api/job-shifts', 'shifts:write', async (req, res, params, session) => {
  const b = await readBody(req);
  const job = db.get('SELECT * FROM job_definitions WHERE id = ?', Number(b.jobId));
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(b.deviceId));
  if (!job || !d) { json(res, 404, { ok: false, error: '岗位或设备不存在' }); return; }
  const id = crypto.randomUUID();
  const ts = now();
  db.run('INSERT INTO job_shifts (id,job_id,device_id,name,cron,timezone,enabled,params_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    id, job.id, d.id, String(b.name || '班次').slice(0, 80), String(b.cron || ''), String(b.timezone || 'Asia/Shanghai'), b.enabled ? 1 : 0, toJson(b.params || {}), ts, ts);
  let rotation = null;
  try {
    rotation = applyShiftRotation(id, shiftRotationInput(b));
  } catch (e) {
    db.run('DELETE FROM job_shifts WHERE id = ?', id);
    json(res, 400, { ok: false, code: e.code || 'invalid_rotation', error: e.message });
    return;
  }
  try { jobScheduler.recomputeShift(id, ts); } catch { /* scheduler must not break CRUD */ }
  audit(session, req, 'job.shift.create', id, { job: job.code, device: d.sn, rotation: rotation || undefined });
  json(res, 200, { ok: true, id, rotation });
});

route('PATCH', '/api/job-shifts/:id', 'shifts:write', async (req, res, params, session) => {
  const s = db.get('SELECT * FROM job_shifts WHERE id = ?', params.id);
  if (!s) { json(res, 404, { ok: false, error: '班次不存在' }); return; }
  const b = await readBody(req);
  db.run('UPDATE job_shifts SET name=?, cron=?, timezone=?, enabled=?, params_json=?, updated_at=? WHERE id=?',
    b.name !== undefined ? String(b.name) : s.name, b.cron !== undefined ? String(b.cron) : s.cron,
    b.timezone !== undefined ? String(b.timezone) : s.timezone, b.enabled === undefined ? s.enabled : (b.enabled ? 1 : 0),
    b.params !== undefined ? toJson(b.params) : s.params_json, now(), s.id);
  let rotation = null;
  try {
    rotation = applyShiftRotation(s.id, shiftRotationInput(b));
  } catch (e) {
    json(res, 400, { ok: false, code: e.code || 'invalid_rotation', error: e.message });
    return;
  }
  if (b.enabled !== undefined || b.cron !== undefined || b.timezone !== undefined) {
    try { jobScheduler.recomputeShift(s.id, now()); } catch { /* scheduler must not break CRUD */ }
  }
  audit(session, req, 'job.shift.update', s.id, { enabled: b.enabled, rotation: rotation || undefined });
  json(res, 200, { ok: true, rotation: rotation || jobScheduler.getShiftRotation(s.id) });
});

route('DELETE', '/api/job-shifts/:id', 'shifts:write', async (req, res, params, session) => {
  const n = db.run('DELETE FROM job_shifts WHERE id = ?', params.id).changes;
  db.run('DELETE FROM job_shift_rotations WHERE shift_id = ?', params.id);
  audit(session, req, 'job.shift.delete', params.id, { changes: n });
  json(res, 200, { ok: true, deleted: n });
});

route('GET', '/api/job-calendar', 'jobs:read', async (req, res) => {
  const items = jobScheduler.listBlockedDates();
  json(res, 200, { ok: true, blockedDates: items.map((x) => x.date), items });
});

route('PUT', '/api/job-calendar', 'shifts:write', async (req, res, params, session) => {
  const b = await readBody(req);
  const input = b.items !== undefined ? b.items : (b.dates !== undefined ? b.dates : (b.blockedDates !== undefined ? b.blockedDates : []));
  if (!Array.isArray(input)) { json(res, 400, { ok: false, code: 'invalid_date', error: 'dates/items 必须为数组' }); return; }
  let items;
  try { items = jobScheduler.replaceBlockedDates(input); }
  catch (e) { json(res, 400, { ok: false, code: e.code || 'invalid_date', error: e.message }); return; }
  audit(session, req, 'job.calendar.update', 'blocked_dates', { dates: items.map((x) => x.date) });
  json(res, 200, { ok: true, blockedDates: items.map((x) => x.date), items });
});

route('GET', '/api/job-event-triggers', 'jobs:read', async (req, res) => {
  json(res, 200, { ok: true, triggers: jobScheduler.listEventTriggers() });
});

route('POST', '/api/job-event-triggers', 'shifts:write', async (req, res, params, session) => {
  const b = await readBody(req);
  try {
    let jobId = b.jobId;
    if (b.jobCode && jobId === undefined) {
      const job = db.get('SELECT id FROM job_definitions WHERE code = ?', String(b.jobCode));
      if (!job) { json(res, 400, { ok: false, code: 'job_not_found', error: '岗位不存在' }); return; }
      jobId = job.id;
    }
    const rule = jobScheduler.createEventTrigger({
      name: b.name, eventCode: b.eventCode || b.event, jobId,
      deviceId: b.deviceId, deviceSn: b.deviceSn,
      params: b.params, cooldownMs: b.cooldownMs, enabled: b.enabled,
    });
    audit(session, req, 'job.event_trigger.create', rule.id, { eventCode: rule.event_code, jobCode: rule.jobCode, deviceId: rule.device_id, cooldownMs: rule.cooldown_ms });
    json(res, 200, { ok: true, trigger: rule });
  } catch (e) {
    json(res, e.code === 'job_not_found' || e.code === 'device_not_found' ? 404 : 400, { ok: false, code: e.code || 'create_failed', error: e.message });
  }
});

route('PATCH', '/api/job-event-triggers/:id', 'shifts:write', async (req, res, params, session) => {
  const b = await readBody(req);
  try {
    const patch = {};
    for (const k of ['name', 'eventCode', 'jobId', 'jobCode', 'deviceId', 'deviceSn', 'params', 'cooldownMs', 'enabled']) {
      if (b[k] !== undefined) patch[k] = b[k];
    }
    const rule = jobScheduler.updateEventTrigger(params.id, patch);
    if (!rule) { json(res, 404, { ok: false, code: 'trigger_not_found', error: '事件触发规则不存在' }); return; }
    audit(session, req, 'job.event_trigger.update', rule.id, { eventCode: rule.event_code, enabled: rule.enabled, cooldownMs: rule.cooldown_ms });
    json(res, 200, { ok: true, trigger: rule });
  } catch (e) {
    json(res, e.code === 'job_not_found' || e.code === 'device_not_found' ? 404 : 400, { ok: false, code: e.code || 'update_failed', error: e.message });
  }
});

route('DELETE', '/api/job-event-triggers/:id', 'shifts:write', async (req, res, params, session) => {
  const n = jobScheduler.deleteEventTrigger(params.id);
  audit(session, req, 'job.event_trigger.delete', params.id, { changes: n });
  json(res, 200, { ok: true, deleted: n });
});

route('POST', '/api/job-events/trigger', 'jobs:run', async (req, res, params, session) => {
  const b = await readBody(req);
  const result = jobScheduler.triggerEvent({
    eventCode: b.eventCode || b.event || b.code,
    deviceId: b.deviceId, deviceSn: b.deviceSn, payload: b.payload || {},
    at: b.at, source: b.source ? `admin:${b.source}` : 'admin',
  });
  audit(session, req, 'job.event_trigger.api', result.eventCode || '', {
    matched: result.matched, triggered: result.triggered.length, skipped: result.skipped.length, errors: result.errors.length,
  });
  json(res, result.ok ? 200 : 400, result);
});

route('GET', '/api/vision/path-health', 'vision:read', async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const device = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(url.searchParams.get('deviceId') || 1))
    || db.get('SELECT * FROM devices WHERE deleted = 0 ORDER BY id LIMIT 1');
  const [visionHealth, hubHealth] = await Promise.all([
    jobVision.health(db).catch((e) => ({ ok: false, error: e.message })),
    hub.health().catch((e) => ({ ok: false, error: e.message })),
  ]);
  let companion = { ok: false, error: '设备不存在' };
  if (device) {
    const r = await companionDirect.call(device, '/api/health', {}, 5000).catch((e) => ({ ok: false, data: { error: e.message } }));
    const d = (r && r.data) || {};
    companion = r && r.ok && d.ok !== false
      ? {
          ok: true, via: 'companion-http',
          charging: !!d.charging, battery: d.battery, motionAllowed: d.motionAllowed,
          privacy: d.privacy, voicePaused: !!d.voicePaused, speaking: !!d.speaking,
          frameEndpointExpected: '/api/vision/frame',
        }
      : { ok: false, error: d.message || d.error || 'Companion 不可达' };
  }
  const notes = [];
  if (!visionHealth.ok) notes.push('视觉服务不可用：检查 vision endpoint 与 yunbanzhang-vision.service');
  if (!companion.ok) notes.push('Companion 8081 不可达：检查公网 127.0.0.1:8081 反向隧道（frp/ssh -R）');
  if (!hubHealth.ok) notes.push('Hub 8802 不可达');
  json(res, 200, {
    ok: !!(visionHealth.ok && companion.ok && hubHealth.ok),
    deviceId: device ? device.id : null,
    vision: { ok: !!visionHealth.ok, endpoint: jobVision.endpoint(db), status: visionHealth.status || '', error: visionHealth.error || '' },
    companion,
    hub: { ok: !!hubHealth.ok, error: hubHealth.error || '' },
    notes,
  });
});

function visionSettingsView(raw) {
  const v = raw && typeof raw === 'object' ? raw : {};
  const labels = Array.isArray(v.labels)
    ? [...new Set(v.labels.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 64)))].slice(0, 64)
    : [];
  const confNum = Number(v.conf);
  const conf = Number.isFinite(confNum) ? Math.max(0.05, Math.min(0.95, confNum)) : 0.35;
  const hfovNum = Number(v.hfovDeg);
  const hfovDeg = Number.isFinite(hfovNum) ? Math.max(1, Math.min(180, hfovNum)) : 60;
  const trackIouNum = Number(v.trackIouThreshold);
  const trackIouThreshold = Number.isFinite(trackIouNum) ? Math.max(0, Math.min(1, trackIouNum)) : 0.3;
  const trackTtlNum = Number(v.trackTtlMs);
  const trackTtlMs = Number.isFinite(trackTtlNum) ? Math.round(Math.max(100, Math.min(600000, trackTtlNum))) : 30000;
  const cameraWidthNum = Number(v.cameraWidth);
  const cameraWidth = Number.isFinite(cameraWidthNum) ? Math.round(Math.max(160, Math.min(8192, cameraWidthNum))) : 640;
  const cameraHeightNum = Number(v.cameraHeight);
  const cameraHeight = Number.isFinite(cameraHeightNum) ? Math.round(Math.max(120, Math.min(8192, cameraHeightNum))) : 480;
  const focalNum = Number(v.focalLengthPx);
  const focalLengthPx = Number.isFinite(focalNum) ? Math.max(0, Math.min(20000, focalNum)) : 0;
  const activeModelId = v.activeModelId !== undefined && v.activeModelId !== null && Number.isFinite(Number(v.activeModelId)) ? Number(v.activeModelId) : null;
  return {
    endpoint: String(v.endpoint || '').trim().replace(/\/+$/, ''),
    conf, labels, hfovDeg, trackIouThreshold, trackTtlMs,
    cameraWidth, cameraHeight, focalLengthPx,
    activeModelId,
    activeModelName: String(v.activeModelName || ''),
    activeModelVersion: String(v.activeModelVersion || ''),
    modelPath: String(v.modelPath || ''),
    classesFile: String(v.classesFile || ''),
  };
}

route('GET', '/api/vision/settings', 'vision:read', async (req, res) => {
  json(res, 200, { ok: true, settings: visionSettingsView(db.kvGet('vision', {})), health: await jobVision.health(db) });
});

route('POST', '/api/vision/settings', 'vision:read', async (req, res, params, session) => {
  const b = await readBody(req);
  const rawCur = db.kvGet('vision', {}) || {};
  const cur = visionSettingsView(rawCur);
  const endpoint = b.endpoint !== undefined ? String(b.endpoint || '').trim().replace(/\/+$/, '') : cur.endpoint;
  if (endpoint && !/^https?:\/\//.test(endpoint)) { json(res, 400, { ok: false, error: 'endpoint 必须以 http(s):// 开头' }); return; }
  let conf = cur.conf;
  if (b.conf !== undefined) {
    const n = Number(b.conf);
    if (!Number.isFinite(n)) { json(res, 400, { ok: false, error: 'conf 必须为数字' }); return; }
    conf = Math.max(0.05, Math.min(0.95, n));
  }
  let labels = cur.labels;
  if (b.labels !== undefined) {
    if (!Array.isArray(b.labels) || b.labels.some((x) => typeof x !== 'string')) {
      json(res, 400, { ok: false, error: 'labels 必须为字符串数组' });
      return;
    }
    const cleaned = [...new Set(b.labels.map((x) => x.trim()).filter(Boolean).map((x) => x.slice(0, 64)))];
    if (cleaned.length > 64) { json(res, 400, { ok: false, error: 'labels 最多 64 个' }); return; }
    labels = cleaned;
  }
  let hfovDeg = cur.hfovDeg;
  if (b.hfovDeg !== undefined) {
    const n = Number(b.hfovDeg);
    if (!Number.isFinite(n) || n < 1 || n > 180) { json(res, 400, { ok: false, error: 'hfovDeg 必须为 1–180 的数字' }); return; }
    hfovDeg = n;
  }
  let trackIouThreshold = cur.trackIouThreshold;
  if (b.trackIouThreshold !== undefined) {
    const n = Number(b.trackIouThreshold);
    if (!Number.isFinite(n) || n < 0 || n > 1) { json(res, 400, { ok: false, error: 'trackIouThreshold 必须为 0–1 的数字' }); return; }
    trackIouThreshold = n;
  }
  let trackTtlMs = cur.trackTtlMs;
  if (b.trackTtlMs !== undefined) {
    const n = Number(b.trackTtlMs);
    if (!Number.isFinite(n) || n < 100 || n > 600000) { json(res, 400, { ok: false, error: 'trackTtlMs 必须为 100–600000 的毫秒数' }); return; }
    trackTtlMs = Math.round(n);
  }
  let cameraWidth = cur.cameraWidth;
  if (b.cameraWidth !== undefined) {
    const n = Number(b.cameraWidth);
    if (!Number.isFinite(n) || n < 160 || n > 8192) { json(res, 400, { ok: false, error: 'cameraWidth 必须为 160–8192 的数值' }); return; }
    cameraWidth = Math.round(n);
  }
  let cameraHeight = cur.cameraHeight;
  if (b.cameraHeight !== undefined) {
    const n = Number(b.cameraHeight);
    if (!Number.isFinite(n) || n < 120 || n > 8192) { json(res, 400, { ok: false, error: 'cameraHeight 必须为 120–8192 的数值' }); return; }
    cameraHeight = Math.round(n);
  }
  let focalLengthPx = cur.focalLengthPx;
  if (b.focalLengthPx !== undefined) {
    const n = Number(b.focalLengthPx);
    if (!Number.isFinite(n) || n < 0 || n > 20000) { json(res, 400, { ok: false, error: 'focalLengthPx 必须为 0–20000 的数值' }); return; }
    focalLengthPx = Math.round(n * 100) / 100;
  }
  const settings = Object.assign({}, rawCur, {
    endpoint, conf, labels, hfovDeg, trackIouThreshold, trackTtlMs,
    cameraWidth, cameraHeight, focalLengthPx,
  });
  db.kvSet('vision', settings);
  const ts = now();
  const defaultRow = visionRegistry.ensureDefaultModel(db, settings);
  const activeRow = settings.activeModelId ? db.get('SELECT * FROM vision_models WHERE id = ?', Number(settings.activeModelId)) : null;
  const target = activeRow || defaultRow;
  db.run('UPDATE vision_models SET status=?, updated_at=? WHERE id <> ?', 'disabled', ts, target.id);
  db.run('UPDATE vision_models SET endpoint=?, status=?, updated_at=? WHERE id=?', endpoint, endpoint ? 'active' : 'disabled', ts, target.id);
  audit(session, req, 'vision.settings', endpoint || 'disabled', {
    conf: settings.conf, labels: settings.labels,
    hfovDeg: settings.hfovDeg, trackIouThreshold: settings.trackIouThreshold, trackTtlMs: settings.trackTtlMs,
    cameraWidth: settings.cameraWidth, cameraHeight: settings.cameraHeight, focalLengthPx: settings.focalLengthPx,
    activeModelId: target.id,
  });
  json(res, 200, { ok: true, settings: visionSettingsView(settings), health: await jobVision.health(db) });
});

route('GET', '/api/vision/models', 'vision:read', async (req, res) => {
  const settingsRaw = db.kvGet('vision', {});
  const settings = visionSettingsView(settingsRaw);
  visionRegistry.ensureDefaultModel(db, settings);
  const models = db.all('SELECT * FROM vision_models ORDER BY id').map(visionRegistry.modelView);
  const active = models.find((m) => settings.activeModelId && m.id === settings.activeModelId)
    || models.find((m) => m.status === 'active') || null;
  json(res, 200, {
    ok: true, models, activeModel: active, activeModelId: active ? active.id : null,
    endpoint: settings.endpoint || jobVision.endpoint(db), health: await jobVision.health(db),
  });
});

route('POST', '/api/vision/models', 'vision:read', async (req, res, params, session) => {
  const b = await readBody(req);
  try {
    const name = String(b.name || '').trim();
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) { json(res, 400, { ok: false, code: 'invalid_name', error: 'name 必须为 1–64 位字母数字._-' }); return; }
    if (db.get('SELECT id FROM vision_models WHERE name = ?', name)) { json(res, 409, { ok: false, code: 'model_exists', error: '模型名称已存在' }); return; }
    const modelAbs = visionRegistry.resolveLocalFile(b.modelPath !== undefined ? b.modelPath : b.model_path, ['.onnx'], '模型');
    const classesFileRaw = b.classesFile !== undefined ? b.classesFile : b.classes_file;
    let classesAbs = '';
    let classes = null;
    if (classesFileRaw !== undefined && String(classesFileRaw || '').trim()) {
      classesAbs = visionRegistry.resolveLocalFile(classesFileRaw, ['.json'], 'classes');
      classes = visionRegistry.parseClassesFile(classesAbs);
    } else if (b.classes !== undefined) {
      classes = visionRegistry.normalizeClasses(b.classes);
    } else {
      json(res, 400, { ok: false, code: 'classes_required', error: '必须提供 classesFile 或 classes' });
      return;
    }
    const settings = visionSettingsView(db.kvGet('vision', {}));
    let endpoint = b.endpoint !== undefined ? String(b.endpoint || '').trim().replace(/\/+$/, '') : settings.endpoint;
    if (endpoint && !/^https?:\/\//.test(endpoint)) { json(res, 400, { ok: false, code: 'invalid_endpoint', error: 'endpoint 必须以 http(s):// 开头' }); return; }
    const ts = now();
    const r = db.run(
      'INSERT INTO vision_models (name,version,classes_json,endpoint,status,model_path,classes_file,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      name, String(b.version || '').slice(0, 32), toJson(classes), endpoint, 'disabled', modelAbs, classesAbs, ts, ts
    );
    const row = db.get('SELECT * FROM vision_models WHERE id = ?', Number(r.lastInsertRowid));
    audit(session, req, 'vision.model.register', String(row.id), { name, version: row.version, modelPath: modelAbs, classesFile: classesAbs, classesCount: classes.length });
    json(res, 200, { ok: true, model: visionRegistry.modelView(row) });
  } catch (e) {
    json(res, e.code === 'invalid_classes' || e.code === 'invalid_path' ? 400 : (e.code === 'file_not_found' || e.code === 'invalid_extension' ? 400 : 500), { ok: false, code: e.code || 'register_failed', error: e.message });
  }
});

route('POST', '/api/vision/models/:id/activate', 'vision:read', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM vision_models WHERE id = ?', Number(params.id));
  if (!row) { json(res, 404, { ok: false, code: 'model_not_found', error: '模型不存在' }); return; }
  const settingsRaw = db.kvGet('vision', {}) || {};
  const settings = visionSettingsView(settingsRaw);
  const endpoint = String(row.endpoint || settings.endpoint || '').trim().replace(/\/+$/, '');
  if (!endpoint) { json(res, 400, { ok: false, code: 'vision_endpoint_missing', error: '视觉服务 endpoint 未配置' }); return; }
  let modelAbs = '';
  let classesAbs = '';
  let classes = [];
  try {
    const rawModel = row.model_path || (row.name === 'yolov8n' ? visionRegistry.DEFAULT_MODEL_PATH : '');
    modelAbs = visionRegistry.resolveLocalFile(rawModel, ['.onnx'], '模型');
    classes = visionRegistry.parseClassesJson(row.classes_json || '[]');
    if (row.classes_file) {
      classesAbs = visionRegistry.resolveLocalFile(row.classes_file, ['.json'], 'classes');
      classes = visionRegistry.parseClassesFile(classesAbs);
    }
    if (!classes.length) throw Object.assign(new Error('模型 classes 为空'), { code: 'invalid_classes' });
  } catch (e) {
    audit(session, req, 'vision.model.activate', String(row.id), { ok: false, code: e.code || 'invalid_model', error: e.message });
    json(res, 400, { ok: false, code: e.code || 'invalid_model', error: e.message });
    return;
  }
  const payload = Object.assign({ modelPath: modelAbs }, classesAbs ? { classesFile: classesAbs, classes } : { classes });
  let switchRes = null;
  let switchData = null;
  try {
    const r = await fetch(`${endpoint}/model/switch`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(20000),
    });
    switchRes = r;
    switchData = await r.json().catch(() => null);
    if (!r.ok || !switchData || switchData.ok === false) {
      const code = (switchData && switchData.code) || (r.ok ? 'model_switch_failed' : `vision_http_${r.status}`);
      const error = (switchData && switchData.error) || `视觉服务切换失败 HTTP ${r.status}`;
      audit(session, req, 'vision.model.activate', String(row.id), { ok: false, name: row.name, code, error, modelPath: modelAbs });
      json(res, 400, { ok: false, code, error, rollback: true, serviceActive: switchData && switchData.active ? switchData.active : null });
      return;
    }
  } catch (e) {
    const code = e.name === 'AbortError' ? 'vision_switch_timeout' : 'vision_service_unreachable';
    audit(session, req, 'vision.model.activate', String(row.id), { ok: false, name: row.name, code, error: e.message, modelPath: modelAbs });
    json(res, 502, { ok: false, code, error: `视觉服务切换失败：${e.message}`, rollback: true });
    return;
  }
  const ts = now();
  const nextRaw = Object.assign({}, settingsRaw, {
    endpoint,
    activeModelId: row.id, activeModelName: row.name, activeModelVersion: row.version || '',
    modelPath: modelAbs, classesFile: classesAbs,
  });
  db.kvSet('vision', nextRaw);
  db.run('UPDATE vision_models SET status=?, updated_at=? WHERE id <> ?', 'disabled', ts, row.id);
  db.run('UPDATE vision_models SET endpoint=?, status=?, updated_at=? WHERE id=?', endpoint, 'active', ts, row.id);
  const updated = db.get('SELECT * FROM vision_models WHERE id = ?', row.id);
  audit(session, req, 'vision.model.activate', String(row.id), {
    ok: true, name: row.name, version: row.version || '', modelPath: modelAbs, classesFile: classesAbs,
    classesCount: classes.length, classesSource: switchData.model && switchData.model.classesSource,
    previous: switchData.previous || null, switchedAt: switchData.model && switchData.model.switchedAt,
  });
  json(res, 200, {
    ok: true, model: visionRegistry.modelView(updated),
    settings: visionSettingsView(nextRaw),
    service: switchData.model || null,
    health: await jobVision.health(db),
  });
});

route('POST', '/api/vision/models/:id/disable', 'vision:read', async (req, res, params, session) => {
  const idRaw = String(params.id || '');
  if (!/^[1-9]\d*$/.test(idRaw)) { json(res, 400, { ok: false, code: 'invalid_model_id', error: '模型 id 必须为正整数' }); return; }
  const row = db.get('SELECT * FROM vision_models WHERE id = ?', Number(idRaw));
  if (!row) { json(res, 404, { ok: false, code: 'model_not_found', error: '模型不存在' }); return; }
  if (row.name === 'yolov8n') {
    audit(session, req, 'vision.model.disable', String(row.id), { ok: false, name: row.name, code: 'default_model_protected' });
    json(res, 409, { ok: false, code: 'default_model_protected', error: '默认模型 yolov8n 不可停用' });
    return;
  }
  const settings = visionSettingsView(db.kvGet('vision', {}));
  if (row.status === 'active' || Number(settings.activeModelId) === row.id) {
    audit(session, req, 'vision.model.disable', String(row.id), { ok: false, name: row.name, code: 'model_active' });
    json(res, 409, { ok: false, code: 'model_active', error: '当前激活模型不可停用，请先切回默认模型或其他模型' });
    return;
  }
  const changed = row.status !== 'disabled' || row.endpoint;
  const ts = now();
  db.run("UPDATE vision_models SET status='disabled', endpoint='', updated_at=? WHERE id=?", ts, row.id);
  const updated = db.get('SELECT * FROM vision_models WHERE id = ?', row.id);
  audit(session, req, 'vision.model.disable', String(row.id), { ok: true, name: row.name, version: row.version || '', modelPath: row.model_path || '', classesCount: visionRegistry.modelView(row).classesCount, changed: !!changed });
  json(res, 200, { ok: true, changed: !!changed, model: visionRegistry.modelView(updated), fileKept: true });
});

route('DELETE', '/api/vision/models/:id', 'vision:read', async (req, res, params, session) => {
  const idRaw = String(params.id || '');
  if (!/^[1-9]\d*$/.test(idRaw)) { json(res, 400, { ok: false, code: 'invalid_model_id', error: '模型 id 必须为正整数' }); return; }
  const row = db.get('SELECT * FROM vision_models WHERE id = ?', Number(idRaw));
  if (!row) { json(res, 404, { ok: false, code: 'model_not_found', error: '模型不存在' }); return; }
  if (row.name === 'yolov8n') {
    audit(session, req, 'vision.model.delete', String(row.id), { ok: false, name: row.name, code: 'default_model_protected' });
    json(res, 409, { ok: false, code: 'default_model_protected', error: '默认模型 yolov8n 不可删除' });
    return;
  }
  const settings = visionSettingsView(db.kvGet('vision', {}));
  if (row.status === 'active' || Number(settings.activeModelId) === row.id) {
    audit(session, req, 'vision.model.delete', String(row.id), { ok: false, name: row.name, code: 'model_active' });
    json(res, 409, { ok: false, code: 'model_active', error: '当前激活模型不可删除，请先切回默认模型或其他模型' });
    return;
  }
  const deleted = db.run('DELETE FROM vision_models WHERE id = ?', row.id);
  audit(session, req, 'vision.model.delete', String(row.id), {
    ok: true, name: row.name, version: row.version || '', modelPath: row.model_path || '', classesFile: row.classes_file || '',
    classesCount: visionRegistry.modelView(row).classesCount, fileKept: true,
  });
  json(res, 200, { ok: true, deleted: Number(deleted.changes), modelId: row.id, name: row.name, fileKept: true, modelPath: row.model_path || '' });
});

route('POST', '/api/vision/detect', 'vision:read', async (req, res, params, session) => {
  const b = await readBody(req);
  try {
    const out = await jobVision.detect(db, { imageBase64: b.imageBase64, labels: b.labels, conf: b.conf });
    audit(session, req, 'vision.detect', 'manual', { detections: (out.detections || []).length });
    json(res, 200, Object.assign({ ok: true }, out));
  } catch (e) {
    json(res, 503, { ok: false, code: e.code || 'vision_unavailable', error: e.message });
  }
});

/* ---------------- Face profiles ---------------- */

route('GET', '/api/faces', 'faces:read', async (req, res) => {
  json(res, 200, { faces: db.all('SELECT * FROM face_profiles ORDER BY id').map(faceDto) });
});

route('POST', '/api/faces', 'faces:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const person = String(body.personKey || '').trim();
  if (!person) { json(res, 400, { error: '当事人标识必填' }); return; }
  try {
    const r = db.run('INSERT INTO face_profiles (person_key, display_name, robot_face_name, consented, status, notes, created_at) VALUES (?,?,?,?,?,?,?)',
      person, String(body.displayName || person), String(body.robotFaceName || '').trim(),
      body.consented ? 1 : 0, String(body.status || 'active'), String(body.notes || ''), now());
    audit(session, req, 'face.create', person, { consented: !!body.consented });
    await syncHub(session, req, 'face.create', person);
    faceCache.invalidate();
    json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
  } catch {
    json(res, 409, { error: '当事人标识已存在' });
  }
});

route('PATCH', '/api/faces/:id', 'faces:write', async (req, res, params, session) => {
  const f = db.get('SELECT * FROM face_profiles WHERE id = ?', Number(params.id));
  if (!f) { json(res, 404, { error: '人脸档案不存在' }); return; }
  const body = await readBody(req);
  db.run('UPDATE face_profiles SET display_name=?, robot_face_name=?, consented=?, status=?, notes=? WHERE id=?',
    body.displayName !== undefined ? String(body.displayName) : f.display_name,
    body.robotFaceName !== undefined ? String(body.robotFaceName) : f.robot_face_name,
    body.consented !== undefined ? (body.consented ? 1 : 0) : f.consented,
    body.status !== undefined ? String(body.status) : f.status,
    body.notes !== undefined ? String(body.notes) : f.notes, f.id);
  audit(session, req, 'face.update', f.person_key, body);
  await syncHub(session, req, 'face.update', f.person_key);
  faceCache.invalidate();
  json(res, 200, { ok: true });
});

route('DELETE', '/api/faces/:id', 'faces:write', async (req, res, params, session) => {
  const f = db.get('SELECT * FROM face_profiles WHERE id = ?', Number(params.id));
  if (!f) { json(res, 404, { error: '人脸档案不存在' }); return; }
  db.run('DELETE FROM face_profiles WHERE id = ?', f.id);
  audit(session, req, 'face.delete', f.person_key, {});
  await syncHub(session, req, 'face.delete', f.person_key);
  faceCache.invalidate();
  json(res, 200, { ok: true });
});

route('POST', '/api/faces/recognise', 'faces:read', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId || 1));
  if (!d) { json(res, 404, { error: '设备不存在' }); return; }
  const r = await hub.command(d.sn, 'face-recognise', { timeoutMs: body.timeoutMs || 5000 });
  audit(session, req, 'face.recognise', d.sn, { ok: r.ok });
  json(res, r.ok ? 200 : (r.status || 502), r.data);
});

/* ---------------- CRM leads & reviews ---------------- */

function leadDto(l) {
  return {
    id: l.id, ticket: l.ticket, deviceId: l.device_id, deviceName: l.device_name || null, orgId: l.org_id,
    personKey: l.person_key, name: l.name, phone: l.phone, topic: l.topic, intent: l.intent,
    source: l.source, status: l.status, owner: l.owner, notes: l.notes,
    consented: !!l.consented, createdAt: l.created_at, updatedAt: l.updated_at,
  };
}

function reviewDto(r) {
  return {
    id: r.id, turnId: r.turn_id, deviceId: r.device_id, deviceName: r.device_name || null,
    question: r.question, answer: r.answer, status: r.status, reason: r.reason,
    reviewer: r.reviewer, createdAt: r.created_at, reviewedAt: r.reviewed_at,
  };
}

route('GET', '/api/leads', 'leads:read', async (req, res, params, session) => {
  const args = [];
  let sql = 'SELECT l.*, d.name AS device_name FROM leads l LEFT JOIN devices d ON d.id = l.device_id WHERE 1=1';
  sql += orgScopeSql(session.user, 'l.org_id');
  const status = req.query.get('status');
  const intent = req.query.get('intent');
  const q = req.query.get('q');
  if (status) { sql += ' AND l.status = ?'; args.push(status); }
  if (intent) { sql += ' AND l.intent = ?'; args.push(Number(intent)); }
  if (q) { sql += ' AND (l.name LIKE ? OR l.phone LIKE ? OR l.topic LIKE ?)'; args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  sql += ' ORDER BY l.created_at DESC LIMIT 300';
  json(res, 200, { leads: db.all(sql, ...args).map(leadDto) });
});

route('POST', '/api/leads', 'leads:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = body.deviceId ? db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId)) : null;
  const topic = String(body.topic || '').trim();
  if (!topic && !body.name) { json(res, 400, { error: '主题或称呼至少填写一项' }); return; }
  const ticket = `L-${Date.now().toString(36).toUpperCase()}`;
  const consented = !!body.consented;
  const phone = consented ? String(body.phone || '').trim().slice(0, 30) : '';
  const orgId = d ? d.org_id : (session.user.orgId || null);
  const r = db.run('INSERT INTO leads (ticket, device_id, org_id, person_key, name, phone, topic, intent, source, status, owner, notes, consented, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ticket, d ? d.id : null, orgId, String(body.personKey || '').slice(0, 60), String(body.name || '').slice(0, 60),
    phone, topic.slice(0, 200), clampInt(body.intent, 1, 3, 1), String(body.source || 'manual'),
    String(body.status || 'new'), String(body.owner || ''), String(body.notes || '').slice(0, 1000), consented ? 1 : 0, now(), now());
  audit(session, req, 'lead.create', ticket, { topic, intent: body.intent, consented });
  json(res, 200, { ok: true, id: Number(r.lastInsertRowid), ticket });
});

route('PATCH', '/api/leads/:id', 'leads:write', async (req, res, params, session) => {
  const l = db.get('SELECT * FROM leads WHERE id = ?', Number(params.id));
  if (!l || !inOrgScope(session.user, l.org_id)) { json(res, 404, { error: '线索不存在' }); return; }
  const body = await readBody(req);
  const consented = body.consented !== undefined ? !!body.consented : !!l.consented;
  const phone = body.phone !== undefined ? (consented ? String(body.phone).trim().slice(0, 30) : '') : l.phone;
  db.run('UPDATE leads SET name=?, phone=?, topic=?, intent=?, status=?, owner=?, notes=?, consented=?, updated_at=? WHERE id=?',
    body.name !== undefined ? String(body.name) : l.name,
    phone,
    body.topic !== undefined ? String(body.topic) : l.topic,
    body.intent !== undefined ? clampInt(body.intent, 1, 3, l.intent) : l.intent,
    body.status !== undefined ? String(body.status) : l.status,
    body.owner !== undefined ? String(body.owner) : l.owner,
    body.notes !== undefined ? String(body.notes).slice(0, 1000) : l.notes,
    consented ? 1 : 0, now(), l.id);
  audit(session, req, 'lead.update', l.ticket || String(l.id), body);
  json(res, 200, { ok: true });
});

route('DELETE', '/api/leads/:id', 'leads:write', async (req, res, params, session) => {
  const l = db.get('SELECT * FROM leads WHERE id = ?', Number(params.id));
  if (!l || !inOrgScope(session.user, l.org_id)) { json(res, 404, { error: '线索不存在' }); return; }
  db.run('DELETE FROM leads WHERE id = ?', l.id);
  audit(session, req, 'lead.delete', l.ticket || String(l.id), {});
  json(res, 200, { ok: true });
});

route('GET', '/api/leads/stats', 'leads:read', async (req, res, params, session) => {
  const orgIds = orgScopeIds(session.user);
  const where = orgIds ? ` WHERE org_id IN (${orgIds.join(',')})` : '';
  const rows = db.all('SELECT status, COUNT(*) AS c FROM leads' + where + ' GROUP BY status');
  const byStatus = {};
  for (const r of rows) byStatus[r.status] = r.c;
  const total = rows.reduce((a, b) => a + b.c, 0);
  const high = orgIds
    ? db.get(`SELECT COUNT(*) AS c FROM leads WHERE intent = 3 AND org_id IN (${orgIds.join(',')})`).c
    : db.get('SELECT COUNT(*) AS c FROM leads WHERE intent = 3').c;
  json(res, 200, { total, byStatus, highIntent: high, handoff: byStatus.handoff || 0, newLeads: byStatus.new || 0 });
});

route('GET', '/api/reviews', 'reviews:read', async (req, res, params, session) => {
  const status = req.query.get('status');
  const scope = deviceOrgScopeSql(session.user, 'r.device_id');
  const rows = status
    ? db.all(`SELECT r.*, d.name AS device_name FROM answer_reviews r LEFT JOIN devices d ON d.id = r.device_id WHERE r.status = ?${scope} ORDER BY r.created_at DESC LIMIT 300`, status)
    : db.all(`SELECT r.*, d.name AS device_name FROM answer_reviews r LEFT JOIN devices d ON d.id = r.device_id WHERE 1=1${scope} ORDER BY r.created_at DESC LIMIT 300`);
  json(res, 200, { reviews: rows.map(reviewDto) });
});

route('POST', '/api/reviews/sample', 'reviews:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const limit = clampInt(body.limit, 1, 50, 10);
  const deviceId = body.deviceId ? Number(body.deviceId) : null;
  if (deviceId) {
    const d = db.get('SELECT * FROM devices WHERE id = ?', deviceId);
    if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  }
  const params2 = [];
  let sql = `SELECT t.id, t.device_id, t.user_text, t.assistant_text, t.ts
             FROM turns t LEFT JOIN answer_reviews r ON r.turn_id = t.id
             WHERE r.id IS NULL AND t.error = '' AND t.assistant_text <> ''`;
  if (deviceId) { sql += ' AND t.device_id = ?'; params2.push(deviceId); }
  sql += deviceOrgScopeSql(session.user, 't.device_id');
  sql += ' ORDER BY t.ts DESC LIMIT ?';
  params2.push(limit);
  const turns = db.all(sql, ...params2);
  for (const t of turns) {
    db.run('INSERT OR IGNORE INTO answer_reviews (turn_id, device_id, question, answer, status, created_at) VALUES (?,?,?,?,?,?)',
      t.id, t.device_id, t.user_text, t.assistant_text, 'pending', now());
  }
  audit(session, req, 'review.sample', deviceId ? `device:${deviceId}` : 'all', { count: turns.length });
  json(res, 200, { ok: true, sampled: turns.length });
});

route('PATCH', '/api/reviews/:id', 'reviews:write', async (req, res, params, session) => {
  const r = db.get('SELECT * FROM answer_reviews WHERE id = ?', Number(params.id));
  const rDevice = r && r.device_id ? db.get('SELECT * FROM devices WHERE id = ?', r.device_id) : null;
  if (!r || !rDevice || !canUseDevice(session.user, rDevice)) { json(res, 404, { error: '抽检记录不存在' }); return; }
  const body = await readBody(req);
  const status = body.status === 'violation' ? 'violation' : 'ok';
  const reason = String(body.reason || '').trim();
  if (status === 'violation' && !reason) { json(res, 400, { error: '判定违规必须填写原因' }); return; }
  db.run('UPDATE answer_reviews SET status=?, reason=?, reviewer=?, reviewed_at=? WHERE id=?',
    status, reason.slice(0, 500), session.user.displayName, now(), r.id);
  audit(session, req, `review.${status}`, String(r.id), { reason, turnId: r.turn_id });
  json(res, 200, { ok: true });
});

route('GET', '/api/reviews/stats', 'reviews:read', async (req, res, params, session) => {
  const orgIds = orgScopeIds(session.user);
  const where = orgIds ? ` WHERE device_id IN (SELECT id FROM devices WHERE org_id IN (${orgIds.join(',')}))` : '';
  const rows = db.all('SELECT status, COUNT(*) AS c FROM answer_reviews' + where + ' GROUP BY status');
  const byStatus = {};
  for (const r of rows) byStatus[r.status] = r.c;
  const total = rows.reduce((a, b) => a + b.c, 0);
  const reviewed = (byStatus.ok || 0) + (byStatus.violation || 0);
  json(res, 200, {
    total, byStatus, pending: byStatus.pending || 0, ok: byStatus.ok || 0,
    violation: byStatus.violation || 0,
    violationRate: reviewed ? Math.round(((byStatus.violation || 0) / reviewed) * 1000) / 10 : 0,
  });
});

/* ---------------- Communication ---------------- */

function callRuleDto(r) {
  const rawContacts = parseJson(r.emergency_contacts, []);
  const normalized = telephonySvc.normalizeEmergencyContacts(Array.isArray(rawContacts) ? rawContacts : []);
  const emergencyContacts = normalized.ok ? normalized.contacts : (Array.isArray(rawContacts) ? rawContacts : []);
  return {
    deviceId: r.device_id, deviceName: r.device_name || null,
    emergencyContacts,
    whitelist: parseJson(r.whitelist, []), blacklist: parseJson(r.blacklist, []),
    autoAnswer: !!r.auto_answer, silenceMinutes: r.silence_minutes,
    silenceEnabled: !!r.silence_enabled, updatedAt: r.updated_at,
  };
}

function callDto(c) {
  return {
    id: c.id, deviceId: c.device_id, deviceName: c.device_name || null,
    direction: c.direction, peerNumber: c.peer_number, peerName: c.peer_name,
    type: c.type, status: c.status, durationSec: c.duration_sec, mos: c.mos,
    packetLoss: c.packet_loss, jitterMs: c.jitter_ms,
    startedAt: c.started_at, endedAt: c.ended_at, source: c.source, callId: c.call_id, createdAt: c.created_at,
    mode: c.mode || 'human', trigger: c.trigger || null, emergency: !!c.emergency,
    summary: c.summary || '', aiSpoken: !!c.ai_spoken, alertId: c.alert_id || null,
    contactPriority: c.contact_priority || 0,
  };
}

route('GET', '/api/call-rules', 'calls:read', async (req, res, params, session) => {
  const deviceId = req.query.get('deviceId');
  const scope = orgScopeSql(session.user, 'd.org_id');
  const rows = deviceId
    ? db.all(`SELECT r.*, d.name AS device_name FROM call_rules r JOIN devices d ON d.id = r.device_id WHERE r.device_id = ?${scope}`, Number(deviceId))
    : db.all(`SELECT r.*, d.name AS device_name FROM call_rules r JOIN devices d ON d.id = r.device_id WHERE d.deleted = 0${scope}`);
  json(res, 200, { rules: rows.map(callRuleDto), telephony: telephonySvc.safeSettings(), agentStatus: telephonySvc.getAgentStatus(), emergencySettings: telephonySvc.emergencySettings() });
});

route('POST', '/api/call-rules', 'calls:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const cur = db.get('SELECT * FROM call_rules WHERE device_id = ?', d.id);
  let contacts = parseJson(cur && cur.emergency_contacts, []);
  if (body.emergencyContacts !== undefined) {
    const norm = telephonySvc.normalizeEmergencyContacts(body.emergencyContacts);
    if (!norm.ok) { json(res, norm.status || 400, { ok: false, code: norm.code, error: norm.error }); return; }
    contacts = norm.contacts;
  }
  const whitelist = Array.isArray(body.whitelist) ? body.whitelist : parseJson(cur && cur.whitelist, []);
  const blacklist = Array.isArray(body.blacklist) ? body.blacklist : parseJson(cur && cur.blacklist, []);
  db.run(`INSERT INTO call_rules (device_id, emergency_contacts, whitelist, blacklist, auto_answer, silence_minutes, silence_enabled, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?)
          ON CONFLICT(device_id) DO UPDATE SET emergency_contacts=excluded.emergency_contacts, whitelist=excluded.whitelist,
          blacklist=excluded.blacklist, auto_answer=excluded.auto_answer, silence_minutes=excluded.silence_minutes,
          silence_enabled=excluded.silence_enabled, updated_at=excluded.updated_at`,
    d.id, toJson(contacts), toJson(whitelist), toJson(blacklist),
    body.autoAnswer === false ? 0 : 1, clampInt(body.silenceMinutes, 0, 1440, 0),
    body.silenceEnabled ? 1 : 0, now(), now());
  audit(session, req, 'call.rules.update', d.sn, { contacts: contacts.length, whitelist: whitelist.length, blacklist: blacklist.length, silenceMinutes: body.silenceMinutes });
  json(res, 200, { ok: true, emergencyContacts: contacts });
});

route('GET', '/api/calls/emergency-contacts', 'calls:read', async (req, res, params, session) => {
  const deviceId = Number(req.query.get('deviceId') || 0);
  if (!deviceId) { json(res, 400, { ok: false, code: 'device_required', error: 'deviceId 必填' }); return; }
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', deviceId);
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { ok: false, code: 'device_not_found', error: '设备不存在' }); return; }
  const contacts = telephonySvc.emergencyContacts(deviceId, { enabledOnly: false });
  json(res, 200, { ok: true, deviceId, contacts });
});

route('PUT', '/api/calls/emergency-contacts', 'calls:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { ok: false, code: 'device_not_found', error: '设备不存在' }); return; }
  const out = telephonySvc.saveEmergencyContacts(d.id, body.contacts);
  if (!out.ok) { json(res, out.status || 400, { ok: false, code: out.code, error: out.error }); return; }
  audit(session, req, 'call.emergency_contacts.update', d.sn, {
    count: out.contacts.length,
    contacts: out.contacts.map((c) => ({ name: c.name, priority: c.priority, enabled: c.enabled })),
  });
  json(res, 200, { ok: true, deviceId: d.id, contacts: out.contacts });
});

route('GET', '/api/calls/emergency-settings', 'calls:read', async (req, res) => {
  json(res, 200, { ok: true, settings: telephonySvc.emergencySettings(), defaults: telephonySvc.EMERGENCY_DEFAULTS });
});

route('PUT', '/api/calls/emergency-settings', 'calls:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const patch = body && body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : body;
  const before = telephonySvc.emergencySettings();
  const out = telephonySvc.updateEmergencySettings(patch);
  if (!out.ok) { json(res, out.status || 400, { ok: false, code: out.code, error: out.error }); return; }
  audit(session, req, 'call.emergency_settings.update', 'call.emergency', { before, after: out.settings, changed: out.changed });
  json(res, 200, { ok: true, settings: out.settings, changed: out.changed });
});

route('GET', '/api/call-contacts', 'calls:read', async (req, res, params, session) => {
  const url = new URL(req.url, 'http://local');
  const deviceId = Number(url.searchParams.get('deviceId') || 0);
  if (deviceId) {
    const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', deviceId);
    if (!d || !canUseDevice(session.user, d)) { json(res, 404, { ok: false, error: '设备不存在' }); return; }
    json(res, 200, { ok: true, contacts: telephonySvc.listContacts(deviceId) });
    return;
  }
  const devices = db.all('SELECT * FROM devices WHERE deleted = 0').filter((d) => canUseDevice(session.user, d));
  const contacts = devices.flatMap((d) => telephonySvc.listContacts(d.id).map((c) => ({ ...c, deviceName: d.name })));
  json(res, 200, { ok: true, contacts });
});

route('POST', '/api/call-contacts', 'calls:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { ok: false, code: 'device_not_found', error: '设备不存在' }); return; }
  const out = telephonySvc.createContact(d.id, body || {});
  if (!out.ok) { json(res, out.status || 400, { ok: false, code: out.code, error: out.error }); return; }
  audit(session, req, 'call.contact.create', d.sn, { id: out.contact.id, name: out.contact.name, number: out.contact.number, relation: out.contact.relation, enabled: out.contact.enabled });
  json(res, 200, { ok: true, contact: out.contact });
});

route('POST', '/api/call-contacts/import', 'calls:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { ok: false, code: 'device_not_found', error: '设备不存在' }); return; }
  const out = telephonySvc.importContactsFromRules(d.id);
  if (!out.ok) { json(res, out.status || 400, { ok: false, code: out.code, error: out.error }); return; }
  audit(session, req, 'call.contacts.import', d.sn, { imported: out.imported, skipped: out.skipped, total: out.total });
  json(res, 200, { ok: true, imported: out.imported, skipped: out.skipped, total: out.total, contacts: out.contacts });
});

route('PATCH', '/api/call-contacts/:id', 'calls:write', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM call_contacts WHERE id = ?', Number(params.id));
  if (!row) { json(res, 404, { ok: false, code: 'contact_not_found', error: '联系人不存在' }); return; }
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', row.device_id);
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { ok: false, code: 'contact_not_found', error: '联系人不存在' }); return; }
  const body = await readBody(req);
  const out = telephonySvc.updateContact(row.id, body || {});
  if (!out.ok) { json(res, out.status || 400, { ok: false, code: out.code, error: out.error }); return; }
  audit(session, req, 'call.contact.update', d.sn, { id: out.contact.id, name: out.contact.name, number: out.contact.number, relation: out.contact.relation, enabled: out.contact.enabled });
  json(res, 200, { ok: true, contact: out.contact });
});

route('DELETE', '/api/call-contacts/:id', 'calls:write', async (req, res, params, session) => {
  const row = db.get('SELECT * FROM call_contacts WHERE id = ?', Number(params.id));
  if (!row) { json(res, 404, { ok: false, code: 'contact_not_found', error: '联系人不存在' }); return; }
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', row.device_id);
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { ok: false, code: 'contact_not_found', error: '联系人不存在' }); return; }
  const out = telephonySvc.deleteContact(row.id);
  if (!out.ok) { json(res, out.status || 400, { ok: false, code: out.code, error: out.error }); return; }
  audit(session, req, 'call.contact.delete', d.sn, { id: row.id, name: row.name, number: row.number });
  json(res, 200, { ok: true });
});

route('GET', '/api/calls', 'calls:read', async (req, res, params, session) => {
  const deviceId = req.query.get('deviceId');
  const limit = clampInt(req.query.get('limit'), 1, 500, 100);
  const scope = deviceOrgScopeSql(session.user, 'c.device_id');
  const rows = deviceId
    ? db.all(`SELECT c.*, d.name AS device_name FROM call_records c LEFT JOIN devices d ON d.id = c.device_id WHERE c.device_id = ?${scope} ORDER BY c.created_at DESC LIMIT ?`, Number(deviceId), limit)
    : db.all(`SELECT c.*, d.name AS device_name FROM call_records c LEFT JOIN devices d ON d.id = c.device_id WHERE 1=1${scope} ORDER BY c.created_at DESC LIMIT ?`, limit);
  json(res, 200, { calls: rows.map(callDto) });
});

route('GET', '/api/calls/stats', 'calls:read', async (req, res, params, session) => {
  const orgIds = orgScopeIds(session.user);
  const scope = orgIds ? ` WHERE device_id IN (SELECT id FROM devices WHERE org_id IN (${orgIds.join(',')}))` : '';
  const total = db.get('SELECT COUNT(*) AS c FROM call_records' + scope).c;
  const connected = db.get(`SELECT COUNT(*) AS c FROM call_records WHERE status = 'connected'${orgIds ? ` AND device_id IN (SELECT id FROM devices WHERE org_id IN (${orgIds.join(',')}))` : ''}`).c;
  const duration = db.get('SELECT IFNULL(SUM(duration_sec),0) AS s FROM call_records' + scope).s;
  const mos = db.get('SELECT AVG(mos) AS v FROM call_records WHERE mos IS NOT NULL' + (orgIds ? ` AND device_id IN (SELECT id FROM devices WHERE org_id IN (${orgIds.join(',')}))` : '')).v;
  json(res, 200, { total, connected, durationSec: duration, avgMos: mos ? Math.round(mos * 100) / 100 : null });
});

route('POST', '/api/calls', 'calls:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = body.deviceId ? db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId)) : null;
  if (d && !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const r = db.run(`INSERT INTO call_records (device_id, direction, peer_number, peer_name, type, status, duration_sec, mos, packet_loss, jitter_ms, started_at, ended_at, source, call_id, created_at)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    d ? d.id : null, String(body.direction || 'outbound'), String(body.peerNumber || '').slice(0, 30),
    String(body.peerName || '').slice(0, 60), String(body.type || '4g'), String(body.status || 'connected'),
    clampInt(body.durationSec, 0, 86400, 0), body.mos !== undefined ? Number(body.mos) : null,
    body.packetLoss !== undefined ? Number(body.packetLoss) : null,
    body.jitterMs !== undefined ? Number(body.jitterMs) : null,
    body.startedAt || now(), body.endedAt || now(), String(body.source || 'manual'), String(body.callId || ''), now());
  audit(session, req, 'call.create', d ? d.sn : '', { status: body.status, type: body.type, durationSec: body.durationSec });
  json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
});

function agentAuthFail(res, auth) {
  json(res, 401, { ok: false, error: 'unauthorized', code: (auth && auth.code) || 'unauthorized' });
}

function auditDetailText(v) {
  if (v === undefined || v === null) return '';
  return String(typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 300);
}

route('POST', '/api/telephony-agent/heartbeat', null, async (req, res) => {
  const auth = telephonySvc.verifyAgent(req);
  if (!auth.ok) { agentAuthFail(res, auth); return; }
  const body = await readBody(req);
  const out = telephonySvc.heartbeat(body || {});
  if (!out.ok) { json(res, out.status || 400, { ok: false, code: out.code, error: out.error }); return; }
  json(res, 200, { ok: true, serverTime: out.serverTime, pendingJobs: out.pendingJobs });
});

route('POST', '/api/telephony-agent/claim', null, async (req, res) => {
  const auth = telephonySvc.verifyAgent(req);
  if (!auth.ok) { agentAuthFail(res, auth); return; }
  const body = await readBody(req);
  const out = telephonySvc.claimJobs(body && body.agentId, body && body.limit === undefined ? 1 : body.limit);
  if (!out.ok) { json(res, out.status || 400, { ok: false, code: out.code, error: out.error }); return; }
  json(res, 200, { ok: true, jobs: out.jobs, ...(out.reclaimed ? { reclaimed: out.reclaimed } : {}) });
});

route('POST', '/api/telephony-agent/events', null, async (req, res) => {
  const auth = telephonySvc.verifyAgent(req);
  if (!auth.ok) { agentAuthFail(res, auth); return; }
  const body = await readBody(req);
  const out = telephonySvc.recordAgentEvent(body || {});
  if (!out.ok) { json(res, out.status || 400, { ok: false, code: out.code, error: out.error }); return; }
  audit(null, req, 'call.agent.event', out.callId, {
    id: out.id, agentId: out.agentId, event: out.event, status: out.status,
    durationSec: out.durationSec, mos: out.mos, packetLoss: out.packetLoss, jitterMs: out.jitterMs,
    detail: auditDetailText(body && body.detail),
  });
  json(res, 200, { ok: true, callId: out.callId, id: out.id, event: out.event, status: out.status, durationSec: out.durationSec, mos: out.mos });
});

route('GET', '/api/calls/agent-status', 'calls:read', async (req, res) => {
  const agent = telephonySvc.getAgentStatus();
  json(res, 200, { ok: true, telephony: telephonySvc.safeSettings(), agent, pendingJobs: agent.pendingJobs });
});

route('POST', '/api/calls/dial', 'calls:dial', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const number = String(body.number || '').trim();
  if (!/^[0-9+\-\s]{3,24}$/.test(number)) { json(res, 400, { error: '号码格式不合法' }); return; }
  const type = body.type === 'voip' ? 'voip' : '4g';
  const policy = telephonySvc.callPolicy(d.id, number);
  if (!policy.allowed) { json(res, 403, { error: policy.reason, code: policy.code }); return; }
  if (type === 'voip') {
    audit(session, req, 'call.dial.blocked', d.sn, { type, reason: 'voip_unavailable' });
    json(res, 501, { error: 'VoIP 媒体服务未接入', code: 'voip_unavailable', hint: '当前 M3 只做配置与记录；接入媒体服务后再开放 VoIP 拨号。' });
    return;
  }
  const telephony = telephonySvc.rawSettings();
  if (!telephony || telephony.mode === 'none') {
    audit(session, req, 'call.dial.blocked', d.sn, { type, reason: 'telephony_unavailable' });
    json(res, 501, { error: '4G 电话网关未配置', code: 'telephony_unavailable', hint: '请在系统设置选择电话网关（gateway）或本地电话 Agent（agent）并配置后重试。' });
    return;
  }
  const callId = `C-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  if (telephony.mode === 'agent') {
    const agent = telephonySvc.getAgentStatus();
    const warning = !telephony.agentToken ? 'agent_token_missing' : (!agent.online ? 'telephony_agent_offline' : '');
    const hint = warning === 'agent_token_missing'
      ? '请先在通信与告警页面生成 Agent Token 并启动本地电话 Agent'
      : (warning === 'telephony_agent_offline' ? '电话 Agent 当前离线，任务已入队，待 Agent 上线后自动领取执行' : '');
    const r = db.run(
      'INSERT INTO call_records (device_id, direction, peer_number, type, status, source, call_id, started_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      d.id, 'outbound', number, type, 'queued', 'agent', callId, now(), now()
    );
    const id = Number(r.lastInsertRowid);
    const job = telephonySvc.enqueueJob({ callId, deviceId: d.id, action: 'dial', number });
    audit(session, req, 'call.dial', d.sn, {
      number, type, callId, mode: 'agent', queued: true, jobId: job.id,
      agentOnline: agent.online, agentId: agent.agentId || '', warning: warning || '',
    });
    json(res, 200, {
      ok: true, callId, id, mode: 'agent', queued: true, status: 'queued',
      jobId: job.id, agentOnline: agent.online,
      ...(warning ? { warning, hint } : {}),
    });
    return;
  }
  if (telephony.mode !== 'gateway' || !telephony.gatewayUrl) {
    audit(session, req, 'call.dial.blocked', d.sn, { type, reason: 'telephony_unavailable' });
    json(res, 501, { error: '4G 电话网关未配置', code: 'telephony_unavailable', hint: '请在系统设置选择电话网关（gateway）或本地电话 Agent（agent）并配置后重试。' });
    return;
  }
  try {
    const gw = await fetch(telephony.gatewayUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(telephony.token ? { Authorization: `Bearer ${telephony.token}` } : {}) },
      body: JSON.stringify({ deviceSn: d.sn, number, type, callId }),
      signal: AbortSignal.timeout(8000),
    });
    const text = await gw.text().catch(() => '');
    if (!gw.ok) throw new Error(`网关 HTTP ${gw.status}: ${text.slice(0, 160)}`);
    const r = db.run('INSERT INTO call_records (device_id, direction, peer_number, type, status, source, call_id, started_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      d.id, 'outbound', number, type, 'dialing', 'gateway', callId, now(), now());
    audit(session, req, 'call.dial', d.sn, { number, type, callId, mode: 'gateway', gateway: telephony.gatewayUrl });
    json(res, 200, { ok: true, callId, id: Number(r.lastInsertRowid), mode: 'gateway', gateway: text.slice(0, 200) });
  } catch (e) {
    audit(session, req, 'call.dial.failed', d.sn, { number, type, error: e.message });
    json(res, 502, { error: `电话网关调用失败：${e.message}` });
  }
});

route('POST', '/api/calls/:id/hangup', 'calls:dial', async (req, res, params, session) => {
  const call = telephonySvc.findCall(params.id);
  if (!call) { json(res, 404, { ok: false, code: 'call_not_found', error: '通话记录不存在' }); return; }
  if (call.device_id) {
    const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', call.device_id);
    if (d && !canUseDevice(session.user, d)) { json(res, 404, { ok: false, code: 'call_not_found', error: '通话记录不存在' }); return; }
  }
  const callId = call.call_id || String(call.id);
  const telephony = telephonySvc.rawSettings();
  if (['ended', 'failed', 'rejected', 'cancelled'].includes(String(call.status || ''))) {
    audit(session, req, 'call.hangup', callId, { id: call.id, mode: telephony.mode, alreadyEnded: true, status: call.status });
    json(res, 200, { ok: true, callId, id: call.id, mode: telephony.mode, queued: false, alreadyEnded: true, status: call.status });
    return;
  }
  if (telephony.mode === 'agent') {
    db.run("UPDATE call_records SET status='ending' WHERE id = ? AND status NOT IN ('ended','failed','rejected')", call.id);
    const job = telephonySvc.enqueueJob({ callId, deviceId: call.device_id, action: 'hangup', number: call.peer_number || '' });
    const agent = telephonySvc.getAgentStatus();
    const warning = !telephony.agentToken ? 'agent_token_missing' : (!agent.online ? 'telephony_agent_offline' : '');
    const hint = warning === 'agent_token_missing'
      ? '请先生成 Agent Token 并启动本地电话 Agent'
      : (warning === 'telephony_agent_offline' ? '电话 Agent 当前离线，挂断任务已入队，待 Agent 上线后执行' : '');
    audit(session, req, 'call.hangup', callId, {
      id: call.id, mode: 'agent', queued: true, jobId: job.id,
      agentOnline: agent.online, warning: warning || '',
    });
    json(res, 200, {
      ok: true, callId, id: call.id, mode: 'agent', queued: true, jobId: job.id,
      status: 'ending', agentOnline: agent.online, ...(warning ? { warning, hint } : {}),
    });
    return;
  }
  if (telephony.mode === 'gateway') {
    db.run("UPDATE call_records SET status='ended', ended_at=? WHERE id = ?", now(), call.id);
    audit(session, req, 'call.hangup', callId, { id: call.id, mode: 'gateway', markedEnded: true });
    json(res, 200, { ok: true, callId, id: call.id, mode: 'gateway', queued: false, status: 'ended', ended: true });
    return;
  }
  audit(session, req, 'call.hangup.blocked', callId, { id: call.id, reason: 'telephony_unavailable' });
  json(res, 501, { ok: false, error: '4G 电话网关未配置', code: 'telephony_unavailable', hint: '请先配置电话网关或本地电话 Agent。' });
});

route('POST', '/api/calls/:id/gateway-event', null, async (req, res, params) => {
  const auth = telephonySvc.verifyGateway(req);
  if (!auth.ok) { agentAuthFail(res, auth); return; }
  const body = await readBody(req);
  const out = telephonySvc.recordGatewayEvent(params.id, body || {});
  if (!out.ok) { json(res, out.status || 400, { ok: false, code: out.code, error: out.error }); return; }
  audit(null, req, 'call.gateway_event', out.callId, {
    id: out.id, event: out.event, status: out.status,
    durationSec: out.durationSec, mos: out.mos, packetLoss: out.packetLoss, jitterMs: out.jitterMs,
    detail: auditDetailText(body && body.detail),
  });
  json(res, 200, { ok: true, callId: out.callId, id: out.id, event: out.event, status: out.status, durationSec: out.durationSec, mos: out.mos });
});

route('POST', '/api/calls/silence-check', 'calls:read', async (req, res, params, session) => {
  const body = await readBody(req);
  const orgIds = orgScopeIds(session.user);
  let deviceId = body.deviceId ? Number(body.deviceId) : null;
  if (orgIds) {
    if (!deviceId) {
      const own = db.get(`SELECT id FROM devices WHERE org_id IN (${orgIds.join(',')}) AND deleted = 0 ORDER BY id LIMIT 1`);
      deviceId = own ? own.id : null;
    }
    const d = deviceId ? db.get('SELECT * FROM devices WHERE id = ?', deviceId) : null;
    if (!d || !canUseDevice(session.user, d)) { json(res, 403, { error: '无权检查该设备' }); return; }
  }
  const result = silence.check({
    deviceId,
    now: body.now ? Number(body.now) : undefined,
    lastTurnAt: body.lastTurnAt !== undefined ? Number(body.lastTurnAt) : undefined,
    force: !!body.force,
  });
  audit(session, req, 'silence.check', body.deviceId ? `device:${body.deviceId}` : 'all', result);
  json(res, 200, { ok: true, ...result });
});

/* ---------------- Alert channels ---------------- */

function channelDto(c) {
  return { id: c.id, name: c.name, type: c.type, url: c.url, secretSet: !!c.secret, enabled: !!c.enabled, createdAt: c.created_at };
}

route('GET', '/api/alert-channels', 'alerts:read', async (req, res) => {
  json(res, 200, { channels: db.all('SELECT * FROM alert_channels ORDER BY id').map(channelDto) });
});

route('POST', '/api/alert-channels', 'alerts:write', async (req, res, params, session) => {
  const body = await readBody(req);
  if (!body.name || !body.url) { json(res, 400, { error: '名称与 URL 必填' }); return; }
  const r = db.run('INSERT INTO alert_channels (name, type, url, secret, enabled, created_at) VALUES (?,?,?,?,?,?)',
    String(body.name), body.type === 'wecom' ? 'wecom' : 'webhook', String(body.url),
    String(body.secret || ''), body.enabled === false ? 0 : 1, now());
  audit(session, req, 'alert_channel.create', String(body.name), { type: body.type, url: body.url });
  json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
});

route('PATCH', '/api/alert-channels/:id', 'alerts:write', async (req, res, params, session) => {
  const c = db.get('SELECT * FROM alert_channels WHERE id = ?', Number(params.id));
  if (!c) { json(res, 404, { error: '通道不存在' }); return; }
  const body = await readBody(req);
  const secret = body.secret !== undefined && body.secret !== '' ? String(body.secret) : c.secret;
  db.run('UPDATE alert_channels SET name=?, type=?, url=?, secret=?, enabled=? WHERE id=?',
    body.name !== undefined ? String(body.name) : c.name,
    body.type !== undefined ? (body.type === 'wecom' ? 'wecom' : 'webhook') : c.type,
    body.url !== undefined ? String(body.url) : c.url,
    secret, body.enabled !== undefined ? (body.enabled ? 1 : 0) : c.enabled, c.id);
  audit(session, req, 'alert_channel.update', c.name, { enabled: body.enabled, url: body.url });
  json(res, 200, { ok: true });
});

route('DELETE', '/api/alert-channels/:id', 'alerts:write', async (req, res, params, session) => {
  const c = db.get('SELECT * FROM alert_channels WHERE id = ?', Number(params.id));
  if (!c) { json(res, 404, { error: '通道不存在' }); return; }
  db.run('DELETE FROM alert_channels WHERE id = ?', c.id);
  audit(session, req, 'alert_channel.delete', c.name, {});
  json(res, 200, { ok: true });
});

route('POST', '/api/alert-channels/:id/test', 'alerts:write', async (req, res, params, session) => {
  const c = db.get('SELECT * FROM alert_channels WHERE id = ?', Number(params.id));
  if (!c) { json(res, 404, { error: '通道不存在' }); return; }
  const result = await alertSvc.testChannel(c);
  audit(session, req, 'alert_channel.test', c.name, { ok: result.ok, status: result.status });
  json(res, result.ok ? 200 : 502, result);
});

route('GET', '/api/alert-deliveries', 'alerts:read', async (req, res) => {
  const rows = db.all('SELECT d.*, c.name AS channel_name FROM alert_deliveries d LEFT JOIN alert_channels c ON c.id = d.channel_id ORDER BY d.created_at DESC LIMIT 200');
  json(res, 200, {
    deliveries: rows.map((d) => ({
      id: d.id, channelId: d.channel_id, channelName: d.channel_name, alertId: d.alert_id,
      status: d.status, httpStatus: d.http_status, response: d.response, createdAt: d.created_at,
    })),
  });
});

/* ---------------- Multi-robot speak lease ---------------- */

function acquireLease(group, sn, ttlSec) {
  const ttl = clampInt(ttlSec, 2, 60, 8);
  const g = String(group || 'default').slice(0, 60);
  const d = String(sn || 'unknown').slice(0, 80);
  db.run('DELETE FROM speak_leases WHERE expires_at <= ?', now());
  const active = db.get('SELECT * FROM speak_leases WHERE group_name = ? ORDER BY id DESC LIMIT 1', g);
  if (active && active.device_sn !== d) {
    return { ok: false, code: 'speak_busy', group: g, holder: active.device_sn, expiresAt: active.expires_at };
  }
  const token = `st-${randomToken(12)}`;
  const expiresAt = now() + ttl * 1000;
  if (active) db.run('UPDATE speak_leases SET token = ?, expires_at = ? WHERE id = ?', token, expiresAt, active.id);
  else db.run('INSERT INTO speak_leases (group_name, device_sn, token, expires_at, created_at) VALUES (?,?,?,?,?)', g, d, token, expiresAt, now());
  return { ok: true, token, group: g, deviceSn: d, expiresAt, ttlSec: ttl };
}

function releaseLease(token) {
  return db.run('DELETE FROM speak_leases WHERE token = ?', String(token || '')).changes;
}

route('POST', '/api/cluster/token', 'devices:command', async (req, res) => {
  const body = await readBody(req);
  const result = acquireLease(body.group || 'default', body.sn || 'admin-test', body.ttlSec);
  json(res, result.ok ? 200 : 409, result);
});

route('POST', '/api/cluster/release', 'devices:command', async (req, res) => {
  const body = await readBody(req);
  json(res, 200, { ok: true, released: releaseLease(body.token) });
});

route('GET', '/api/cluster/leases', 'devices:read', async (req, res) => {
  db.run('DELETE FROM speak_leases WHERE expires_at <= ?', now());
  json(res, 200, { leases: db.all('SELECT * FROM speak_leases ORDER BY id DESC') });
});

route('POST', '/api/cluster/clear', 'devices:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const group = String(body.group || '');
  const n = group
    ? db.run('DELETE FROM speak_leases WHERE group_name = ?', group).changes
    : db.run('DELETE FROM speak_leases').changes;
  audit(session, req, 'cluster.clear', group || 'all', { removed: n });
  json(res, 200, { ok: true, removed: n });
});

route('POST', '/api/internal/speak-token', null, async (req, res) => {
  if (!safeEqual(req.headers['x-hub-token'] || '', config.get().hubToken)) { json(res, 401, { error: 'unauthorized' }); return; }
  const body = await readBody(req);
  const result = acquireLease(body.group || 'default', body.sn || 'unknown', body.ttlSec);
  json(res, result.ok ? 200 : 409, result);
});

route('POST', '/api/internal/speak-token/release', null, async (req, res) => {
  if (!safeEqual(req.headers['x-hub-token'] || '', config.get().hubToken)) { json(res, 401, { error: 'unauthorized' }); return; }
  const body = await readBody(req);
  json(res, 200, { ok: true, released: releaseLease(body.token) });
});

/* ---------------- Orgs ---------------- */

const ORG_TYPES = ['headquarters', 'city_center', 'county_center', 'service_station', 'partner'];
const ORG_TYPE_LABELS = {
  headquarters: '总部', city_center: '城市运营中心', county_center: '县/区中心',
  service_station: '服务站', partner: '合作机构',
};

function orgSubtreeIds(org) {
  if (!org) return [];
  const base = org.path || `/${org.id}/`;
  return db.all('SELECT id FROM orgs WHERE path LIKE ?', `${base}%`).map((r) => r.id);
}

function orgDto(o) {
  const ids = orgSubtreeIds(o);
  const inIds = ids.length ? ids.join(',') : String(o.id);
  return {
    id: o.id, name: o.name, code: o.code || '', type: o.type || 'service_station',
    typeLabel: ORG_TYPE_LABELS[o.type] || o.type,
    parentId: o.parent_id || null, level: o.level || 1, path: o.path || `/${o.id}/`,
    region: o.region || '', contactName: o.contact_name || '', contactPhone: o.contact_phone || '',
    status: o.status || 'active', sortOrder: o.sort_order || 0,
    createdAt: o.created_at, updatedAt: o.updated_at || null,
    users: db.get(`SELECT COUNT(*) AS c FROM users WHERE org_id IN (${inIds})`).c,
    devices: db.get(`SELECT COUNT(*) AS c FROM devices WHERE org_id IN (${inIds}) AND deleted = 0`).c,
    leads: db.get(`SELECT COUNT(*) AS c FROM leads WHERE org_id IN (${inIds})`).c,
    childCount: db.get('SELECT COUNT(*) AS c FROM orgs WHERE parent_id = ?', o.id).c,
    directUsers: db.get('SELECT COUNT(*) AS c FROM users WHERE org_id = ?', o.id).c,
    directDevices: db.get('SELECT COUNT(*) AS c FROM devices WHERE org_id = ? AND deleted = 0', o.id).c,
  };
}

route('GET', '/api/orgs', 'orgs:read', async (req, res, params, session) => {
  const ids = orgScopeIds(session.user);
  const rows = ids
    ? db.all(`SELECT * FROM orgs WHERE id IN (${ids.join(',')}) ORDER BY level, sort_order, id`)
    : db.all('SELECT * FROM orgs ORDER BY level, sort_order, id');
  const orgs = rows.map(orgDto);
  const byParent = new Map();
  for (const o of orgs) {
    const key = o.parentId || 0;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(o);
  }
  const build = (parentId) => (byParent.get(parentId) || []).map((o) => ({ ...o, children: build(o.id) }));
  const rootIds = new Set(orgs.map((o) => o.id));
  const tree = orgs
    .filter((o) => !o.parentId || !rootIds.has(o.parentId))
    .map((o) => ({ ...o, children: build(o.id) }));
  json(res, 200, { orgs, tree, typeLabels: ORG_TYPE_LABELS });
});

route('POST', '/api/orgs', 'orgs:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const name = String(body.name || '').trim();
  if (!name) { json(res, 400, { error: '机构名称必填' }); return; }
  const type = ORG_TYPES.includes(body.type) ? body.type : 'service_station';
  const parentId = body.parentId ? Number(body.parentId) : null;
  if (parentId) {
    const parent = db.get('SELECT * FROM orgs WHERE id = ?', parentId);
    if (!parent) { json(res, 400, { error: '上级机构不存在' }); return; }
    if (!inOrgScope(session.user, parent.id)) { json(res, 403, { error: '无权在该机构下新建' }); return; }
  } else if (orgScopeIds(session.user)) {
    json(res, 403, { error: '只有总部可以创建顶级机构' });
    return;
  }
  let code = String(body.code || '').trim().toUpperCase();
  if (code && !/^[A-Z0-9_-]{2,40}$/.test(code)) { json(res, 400, { error: '机构编码仅支持字母数字下划线短横线' }); return; }
  if (!code) code = `ORG-${Date.now().toString(36).toUpperCase()}`;
  if (db.get('SELECT id FROM orgs WHERE code = ?', code)) { json(res, 409, { error: '机构编码已存在' }); return; }
  const r = db.run(`INSERT INTO orgs (name, code, type, parent_id, region, contact_name, contact_phone, status, sort_order, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  name, code, type, parentId, String(body.region || ''), String(body.contactName || ''), String(body.contactPhone || ''),
  body.status === 'disabled' ? 'disabled' : 'active', clampInt(body.sortOrder, 0, 9999, 0), now(), now());
  const id = Number(r.lastInsertRowid);
  if (!String(body.code || '').trim()) db.run('UPDATE orgs SET code = ? WHERE id = ?', `ORG-${id}`, id);
  db.refreshOrgTree();
  audit(session, req, 'org.create', name, { id, parentId, type });
  const created = db.get('SELECT * FROM orgs WHERE id = ?', id);
  json(res, 200, { ok: true, id, org: orgDto(created) });
});

route('PATCH', '/api/orgs/:id', 'orgs:write', async (req, res, params, session) => {
  const o = db.get('SELECT * FROM orgs WHERE id = ?', Number(params.id));
  if (!o || !inOrgScope(session.user, o.id)) { json(res, 404, { error: '机构不存在' }); return; }
  const body = await readBody(req);
  const parentId = body.parentId !== undefined ? (body.parentId ? Number(body.parentId) : null) : o.parent_id;
  if (parentId === o.id) { json(res, 400, { error: '上级机构不能是自己' }); return; }
  if (parentId) {
    const parent = db.get('SELECT * FROM orgs WHERE id = ?', parentId);
    if (!parent) { json(res, 400, { error: '上级机构不存在' }); return; }
    if (String(parent.path || '').includes(`/${o.id}/`)) { json(res, 400, { error: '不能把机构挂到自己的下级' }); return; }
    if (!inOrgScope(session.user, parent.id)) { json(res, 403, { error: '无权移动到该上级机构' }); return; }
  }
  const code = body.code !== undefined ? String(body.code || '').trim().toUpperCase() : o.code;
  if (code && !/^[A-Z0-9_-]{2,40}$/.test(code)) { json(res, 400, { error: '机构编码格式不正确' }); return; }
  const dup = code ? db.get('SELECT id FROM orgs WHERE code = ? AND id <> ?', code, o.id) : null;
  if (dup) { json(res, 409, { error: '机构编码已存在' }); return; }
  const type = body.type !== undefined && ORG_TYPES.includes(body.type) ? body.type : o.type;
  db.run(`UPDATE orgs SET name=?, code=?, type=?, parent_id=?, region=?, contact_name=?, contact_phone=?, status=?, sort_order=?, updated_at=? WHERE id=?`,
    body.name !== undefined ? String(body.name).trim() : o.name, code, type, parentId,
    body.region !== undefined ? String(body.region) : o.region,
    body.contactName !== undefined ? String(body.contactName) : o.contact_name,
    body.contactPhone !== undefined ? String(body.contactPhone) : o.contact_phone,
    body.status !== undefined ? (body.status === 'disabled' ? 'disabled' : 'active') : o.status,
    body.sortOrder !== undefined ? clampInt(body.sortOrder, 0, 9999, o.sort_order) : o.sort_order,
    now(), o.id);
  db.refreshOrgTree();
  audit(session, req, 'org.update', o.name, { name: body.name, parentId, code });
  json(res, 200, { ok: true, org: orgDto(db.get('SELECT * FROM orgs WHERE id = ?', o.id)) });
});

route('DELETE', '/api/orgs/:id', 'orgs:write', async (req, res, params, session) => {
  const o = db.get('SELECT * FROM orgs WHERE id = ?', Number(params.id));
  if (!o || !inOrgScope(session.user, o.id)) { json(res, 404, { error: '机构不存在' }); return; }
  const users = db.get('SELECT COUNT(*) AS c FROM users WHERE org_id = ?', o.id).c;
  const devices = db.get('SELECT COUNT(*) AS c FROM devices WHERE org_id = ? AND deleted = 0', o.id).c;
  const leads = db.get('SELECT COUNT(*) AS c FROM leads WHERE org_id = ?', o.id).c;
  const children = db.get('SELECT COUNT(*) AS c FROM orgs WHERE parent_id = ?', o.id).c;
  if (users || devices || leads || children) {
    json(res, 409, { error: `机构下仍有 ${children} 个下级 / ${users} 个账号 / ${devices} 台设备 / ${leads} 条线索，不能删除；可先停用` });
    return;
  }
  db.run('DELETE FROM orgs WHERE id = ?', o.id);
  audit(session, req, 'org.delete', o.name, {});
  json(res, 200, { ok: true });
});

/* ---------------- Users, roles, audit, alerts ---------------- */

const ROLE_RANK = {
  super_admin: 100, hq_admin: 90, ops_admin: 80, city_manager: 70,
  station_manager: 60, advisor: 50, kb_editor: 40, auditor: 20,
};

function canAssignRole(actor, role) {
  if (!auth.ROLES[role]) return false;
  if (role === 'super_admin' && actor.role !== 'super_admin') return false;
  if (actor.role === 'super_admin') return true;
  return ROLE_RANK[role] <= ROLE_RANK[actor.role];
}

route('GET', '/api/users', 'users:read', async (req, res, params, session) => {
  const ids = orgScopeIds(session.user);
  const rows = ids
    ? db.all(`SELECT id, username, display_name, role, org_id, status, must_change, created_at, last_login FROM users WHERE org_id IN (${ids.join(',')}) ORDER BY id`)
    : db.all('SELECT id, username, display_name, role, org_id, status, must_change, created_at, last_login FROM users ORDER BY id');
  const orgNames = new Map(db.all('SELECT id, name FROM orgs').map((o) => [o.id, o.name]));
  json(res, 200, {
    users: rows.map((u) => {
      const def = auth.ROLES[u.role] || {};
      return {
        ...u, roleLabel: def.label || u.role, dataScope: def.scope || 'global',
        orgName: orgNames.get(u.org_id) || '',
      };
    }),
  });
});

route('POST', '/api/users', 'users:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!/^[a-zA-Z0-9_-]{3,32}$/.test(username)) { json(res, 400, { error: '用户名 3-32 位字母数字下划线' }); return; }
  if (password.length < 8) { json(res, 400, { error: '密码至少 8 位' }); return; }
  if (!canAssignRole(session.user, body.role)) { json(res, 403, { error: '无权分配该角色' }); return; }
  const org = body.orgId
    ? db.get('SELECT id FROM orgs WHERE id = ?', Number(body.orgId))
    : (session.user.orgId ? { id: session.user.orgId } : db.get('SELECT id FROM orgs LIMIT 1'));
  if (org && !inOrgScope(session.user, org.id)) { json(res, 403, { error: '无权在该机构下创建账号' }); return; }
  try {
    const r = db.run('INSERT INTO users (username, password, display_name, role, org_id, status, must_change, created_at) VALUES (?,?,?,?,?,?,?,?)',
      username, hashPassword(password), String(body.displayName || username), String(body.role), org ? org.id : null, 'active', 1, now());
    audit(session, req, 'user.create', username, { role: body.role, orgId: org ? org.id : null });
    json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
  } catch {
    json(res, 409, { error: '用户名已存在' });
  }
});

route('PATCH', '/api/users/:id', 'users:write', async (req, res, params, session) => {
  const u = db.get('SELECT * FROM users WHERE id = ?', Number(params.id));
  if (!u || !inOrgScope(session.user, u.org_id)) { json(res, 404, { error: '用户不存在' }); return; }
  const body = await readBody(req);
  if (u.id === session.user.id && body.role && body.role !== u.role) { json(res, 400, { error: '不能修改自己的角色' }); return; }
  if (body.role && !canAssignRole(session.user, body.role)) { json(res, 403, { error: '无权分配该角色' }); return; }
  const targetOrg = body.orgId !== undefined ? (body.orgId ? Number(body.orgId) : null) : u.org_id;
  if (targetOrg && !inOrgScope(session.user, targetOrg)) { json(res, 403, { error: '无权把账号移到该机构' }); return; }
  db.run('UPDATE users SET display_name=?, role=?, org_id=?, status=? WHERE id=?',
    body.displayName !== undefined ? String(body.displayName) : u.display_name,
    body.role !== undefined ? String(body.role) : u.role,
    targetOrg,
    body.status !== undefined ? String(body.status) : u.status, u.id);
  if (body.status === 'disabled') db.run('DELETE FROM admin_sessions WHERE user_id = ?', u.id);
  audit(session, req, 'user.update', u.username, body);
  json(res, 200, { ok: true });
});

route('POST', '/api/users/:id/password', 'users:write', async (req, res, params, session) => {
  const u = db.get('SELECT * FROM users WHERE id = ?', Number(params.id));
  if (!u || !inOrgScope(session.user, u.org_id)) { json(res, 404, { error: '用户不存在' }); return; }
  const body = await readBody(req);
  if (String(body.password || '').length < 8) { json(res, 400, { error: '密码至少 8 位' }); return; }
  db.run('UPDATE users SET password = ?, must_change = 1 WHERE id = ?', hashPassword(body.password), u.id);
  db.run('DELETE FROM admin_sessions WHERE user_id = ?', u.id);
  auth.resetAttempts(u.username);
  audit(session, req, 'user.reset_password', u.username, {});
  json(res, 200, { ok: true });
});

route('DELETE', '/api/users/:id', 'users:write', async (req, res, params, session) => {
  const u = db.get('SELECT * FROM users WHERE id = ?', Number(params.id));
  if (!u || !inOrgScope(session.user, u.org_id)) { json(res, 404, { error: '用户不存在' }); return; }
  if (u.id === session.user.id) { json(res, 400, { error: '不能删除自己' }); return; }
  if (ROLE_RANK[u.role] > ROLE_RANK[session.user.role]) { json(res, 403, { error: '不能删除权限更高的账号' }); return; }
  if (u.role === 'super_admin') {
    const supers = db.get("SELECT COUNT(*) AS c FROM users WHERE role = 'super_admin' AND status = 'active'").c;
    if (supers <= 1) { json(res, 400, { error: '至少保留一个超级管理员' }); return; }
  }
  db.run('DELETE FROM users WHERE id = ?', u.id);
  audit(session, req, 'user.delete', u.username, {});
  json(res, 200, { ok: true });
});

route('GET', '/api/roles', 'users:read', async (req, res) => {
  json(res, 200, { roles: Object.entries(auth.ROLES).map(([code, def]) => ({ code, ...def })) });
});

route('GET', '/api/audit', 'audit:read', async (req, res) => {
  const limit = clampInt(req.query.get('limit'), 1, 500, 100);
  const actor = req.query.get('actor');
  const action = req.query.get('action');
  const params = [];
  let sql = 'SELECT * FROM audit_logs WHERE 1=1';
  if (actor) { sql += ' AND (actor_name LIKE ? OR action LIKE ?)'; params.push(`%${actor}%`, `%${actor}%`); }
  if (action) { sql += ' AND action LIKE ?'; params.push(`%${action}%`); }
  sql += ' ORDER BY ts DESC LIMIT ?';
  params.push(limit);
  json(res, 200, { logs: db.all(sql, ...params).map((l) => ({ ...l, detail: parseJson(l.detail, {}) })) });
});

route('GET', '/api/audit/export', 'audit:read', async (req, res) => {
  const actor = req.query.get('actor');
  const action = req.query.get('action');
  const from = Number(req.query.get('from') || 0);
  const to = Number(req.query.get('to') || 0);
  const args = [];
  let sql = 'SELECT ts, actor_name, action, target, detail, ip, ua, app_user_id FROM audit_logs WHERE 1=1';
  if (actor) { sql += ' AND (actor_name LIKE ? OR action LIKE ?)'; args.push(`%${actor}%`, `%${actor}%`); }
  if (action) { sql += ' AND action LIKE ?'; args.push(`%${action}%`); }
  if (from) { sql += ' AND ts >= ?'; args.push(from); }
  if (to) { sql += ' AND ts <= ?'; args.push(to); }
  sql += ' ORDER BY ts DESC LIMIT 10000';
  const rows = db.all(sql, ...args);
  const esc = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const lines = ['ts,time,actor,action,target,app_user_id,ip,detail'];
  for (const row of rows) {
    lines.push([
      row.ts,
      new Date(row.ts).toISOString(),
      esc(row.actor_name),
      esc(row.action),
      esc(row.target),
      row.app_user_id || '',
      esc(row.ip),
      esc(row.detail),
    ].join(','));
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="audit-${stamp}.csv"`,
    'Cache-Control': 'no-store',
  });
  res.end('\uFEFF' + lines.join('\n'));
});

route('GET', '/api/metrics', 'dashboard:read', async (req, res) => {
  const since24h = now() - 24 * 3600 * 1000;
  const counts = {
    devices: Number(db.get('SELECT COUNT(*) AS c FROM devices WHERE deleted = 0').c) || 0,
    devicesOnline: Number(db.get('SELECT COUNT(*) AS c FROM device_state WHERE online = 1').c) || 0,
    appUsers: Number(db.get('SELECT COUNT(*) AS c FROM app_users WHERE status = ?', 'active').c) || 0,
    people: Number(db.get('SELECT COUNT(*) AS c FROM people').c) || 0,
    memoriesActive: Number(db.get('SELECT COUNT(*) AS c FROM memory_items WHERE valid_to IS NULL').c) || 0,
    performancesRunning: Number(db.get("SELECT COUNT(*) AS c FROM performance_runs WHERE status = 'running'").c) || 0,
    musicTracks: Number(db.get('SELECT COUNT(*) AS c FROM music_tracks').c) || 0,
    audioAssets: Number(db.get('SELECT COUNT(*) AS c FROM audio_assets').c) || 0,
    commands24h: Number(db.get("SELECT COUNT(*) AS c FROM audit_logs WHERE ts >= ? AND (action LIKE 'app.%' OR action LIKE 'device.%' OR action = 'agent.tool')", since24h).c) || 0,
    errors24h: Number(db.get("SELECT COUNT(*) AS c FROM turns WHERE ts >= ? AND error <> ''", since24h).c) || 0,
  };
  json(res, 200, { ok: true, at: now(), counts, uptimeSec: Math.round(process.uptime()) });
});

route('GET', '/api/alerts', 'alerts:read', async (req, res, params, session) => {
  const status = req.query.get('status') || 'open';
  const scope = deviceOrgScopeSql(session.user, 'device_id');
  const rows = status === 'all'
    ? db.all(`SELECT * FROM alerts WHERE 1=1${scope} ORDER BY created_at DESC LIMIT 200`)
    : db.all(`SELECT * FROM alerts WHERE status = ?${scope} ORDER BY created_at DESC LIMIT 200`, status);
  json(res, 200, { alerts: rows.map((a) => ({ ...a, payload: parseJson(a.payload, {}) })) });
});

route('PATCH', '/api/alerts/:id', 'alerts:write', async (req, res, params, session) => {
  const a = db.get('SELECT * FROM alerts WHERE id = ?', Number(params.id));
  const ad = a && a.device_id ? db.get('SELECT * FROM devices WHERE id = ?', a.device_id) : null;
  if (!a || !canUseDevice(session.user, ad)) { json(res, 404, { error: '告警不存在' }); return; }
  const body = await readBody(req);
  const status = body.status === 'resolved' ? 'resolved' : 'open';
  db.run('UPDATE alerts SET status = ?, resolved_at = ? WHERE id = ?', status, status === 'resolved' ? now() : null, a.id);
  audit(session, req, 'alert.update', String(a.id), { status });
  json(res, 200, { ok: true });
});

/* ---------------- Version & backups ---------------- */

route('GET', '/api/runtime/mode', 'settings:read', async (req, res) => {
  json(res, 200, await deviceMode.mode());
});

route('POST', '/api/runtime/switch-companion', 'settings:write', async (req, res, params, session) => {
  const r = await deviceMode.switchToCompanion(session.user.displayName);
  audit(session, req, 'runtime.switch.companion', 'device', { ok: r.ok, error: r.error || '' });
  json(res, r.ok ? 200 : 400, r);
});

route('GET', '/api/version', 'dashboard:read', async (req, res) => {
  json(res, 200, {
    appVersion: pkg.version,
    schemaVersion: db.kvGet('schemaVersion', 4),
    node: process.version,
    uptimeSec: Math.round(process.uptime()),
    counts: backup.list().length,
  });
});

route('GET', '/api/mcp/tools', 'settings:read', async (req, res) => {
  json(res, 200, { tools: mcp.list() });
});

route('POST', '/api/mcp/tools/sync', 'settings:write', async (req, res, params, session) => {
  const r = mcp.seedDefaults();
  audit(session, req, 'mcp.sync_defaults', 'mcp', r);
  json(res, 200, r);
});

route('POST', '/api/mcp/tools', 'settings:write', async (req, res, params, session) => {
  const body = await readBody(req);
  try {
    const t = mcp.createTool(body);
    audit(session, req, 'mcp.tool.create', t.name, { kind: t.kind, scopes: t.scopes });
    json(res, 200, { ok: true, tool: t });
  } catch (e) { json(res, 400, { error: e.message }); }
});

route('PATCH', '/api/mcp/tools/:id', 'settings:write', async (req, res, params, session) => {
  const body = await readBody(req);
  try {
    const t = mcp.updateTool(params.id, body);
    audit(session, req, 'mcp.tool.update', t.name, { enabled: t.enabled, scopes: t.scopes });
    json(res, 200, { ok: true, tool: t });
  } catch (e) { json(res, 400, { error: e.message }); }
});

route('GET', '/api/releases', 'settings:read', async (req, res) => {
  json(res, 200, { releases: releases.list() });
});

route('POST', '/api/releases/register', 'settings:write', async (req, res, params, session) => {
  const body = await readBody(req, 128 * 1024 * 1024);
  try {
    const r = await releases.register({
      versionCode: body.versionCode, versionName: body.versionName, channel: body.channel,
      sourcePath: body.sourcePath, apkBase64: body.apkBase64, fileName: body.fileName,
      signerSha256: body.signerSha256, changelog: body.changelog, gray: body.gray, createdBy: session.user.displayName,
    });
    audit(session, req, 'release.register', `${r.versionName}(${r.versionCode})`, { sha256: r.sha256, bytes: r.bytes });
    json(res, 200, { ok: true, release: r });
  } catch (e) { json(res, 400, { error: e.message }); }
});

route('POST', '/api/releases/:id/publish', 'settings:write', async (req, res, params, session) => {
  const body = await readBody(req);
  try {
    const r = releases.publish(params.id, { gray: body.gray, channel: body.channel });
    audit(session, req, 'release.publish', `${r.versionName}(${r.versionCode})`, { gray: r.gray, status: r.status });
    json(res, 200, { ok: true, release: r, manifest: `/robot/v1/update/manifest?channel=${encodeURIComponent(r.channel)}` });
  } catch (e) { json(res, 400, { error: e.message }); }
});

route('POST', '/api/releases/:id/rollback', 'settings:write', async (req, res, params, session) => {
  const body = await readBody(req);
  try {
    const r = releases.rollback(params.id, body.reason);
    audit(session, req, 'release.rollback', `${r.versionName}(${r.versionCode})`, { reason: r.rollbackReason });
    json(res, 200, { ok: true, release: r });
  } catch (e) { json(res, 400, { error: e.message }); }
});

route('GET', '/api/backups', 'settings:write', async (req, res) => {
  json(res, 200, { backups: backup.list(), dir: backup.DIR });
});

route('POST', '/api/backups', 'settings:write', async (req, res, params, session) => {
  try {
    const manifest = backup.create(session.user.displayName);
    audit(session, req, 'backup.create', manifest.name, { bytes: manifest.bytes, sha256: manifest.sha256.slice(0, 16) });
    json(res, 200, { ok: true, backup: manifest });
  } catch (e) {
    json(res, 500, { error: e.message });
  }
});

route('GET', '/api/backups/:name', 'settings:write', async (req, res, params) => {
  const file = backup.filePath(params.name);
  if (!file) { json(res, 404, { error: '备份不存在' }); return; }
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${path.basename(file)}"`,
    'Content-Length': fs.statSync(file).size,
  });
  fs.createReadStream(file).pipe(res);
});

route('POST', '/api/backups/restore', 'settings:write', async (req, res, params, session) => {
  const body = await readBody(req);
  if (body.confirm !== 'RESTORE') { json(res, 400, { error: '需要 confirm=RESTORE' }); return; }
  const result = backup.restore(String(body.name || ''), session.user.displayName);
  audit(session, req, 'backup.restore', String(body.name || ''), { ok: result.ok, restartRequired: !!result.restartRequired });
  json(res, result.ok ? 200 : 400, result);
});

/* ---------------- Settings / hub ---------------- */

route('GET', '/api/settings', 'settings:read', async (req, res) => {
  const r = await hub.request('/settings', { timeout: 4000 });
  const hubCfg = r.ok ? r.data : null;
  const telephonySafe = telephonySvc.safeSettings();
  const telephonyAgent = telephonySvc.getAgentStatus();
  const motion = motionPolicy.settingsView(db, db.all('SELECT * FROM devices WHERE deleted = 0'));
  json(res, 200, {
    config: {
      hubUrl: config.get().hubUrl, port: config.get().port,
      mediaBase: config.get().mediaBase || (hubCfg && hubCfg.mediaBase) || '',
      robots: config.get().robots,
    },
    telephony: telephonySafe,
    telephonyAgent,
    callEmergency: telephonySvc.emergencySettings(),
    alerts: { allowHosts: db.kvGet('alerts.allowHosts', ['127.0.0.1', 'localhost']) },
    jobBudget: jobBudget.mergeBudgetConfig(db.kvGet('job.budget', {})),
    motion,
    allowChargingMotion: motion.allowChargingMotion,
    hub: hubCfg || { error: r.data && r.data.error },
  });
});

async function saveSettings(req, res, params, session) {
  const body = await readBody(req);
  let motionProvided = false;
  let motionValue;
  if (body && Object.prototype.hasOwnProperty.call(body, 'motion') && body.motion !== undefined) {
    if (!body.motion || typeof body.motion !== 'object' || Array.isArray(body.motion)) {
      json(res, 400, { ok: false, code: 'invalid_allow_charging_motion', error: 'motion 必须为对象，如 {"motion":{"allowChargingMotion":true}}' });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(body.motion, 'allowChargingMotion')) {
      motionProvided = true;
      motionValue = body.motion.allowChargingMotion;
    }
  }
  if (!motionProvided && body && Object.prototype.hasOwnProperty.call(body, 'allowChargingMotion')) {
    motionProvided = true;
    motionValue = body.allowChargingMotion;
  }
  if (motionProvided && typeof motionValue !== 'boolean') {
    json(res, 400, { ok: false, code: 'invalid_allow_charging_motion', error: 'allowChargingMotion 必须为布尔值' });
    return;
  }
  if (body.mediaBase !== undefined || body.robots !== undefined) {
    config.update({ mediaBase: body.mediaBase, robots: body.robots });
  }
  const hubPayload = {};
  if (body.providers) hubPayload.providers = body.providers;
  if (body.mediaBase !== undefined) hubPayload.mediaBase = body.mediaBase;
  if (body.robots !== undefined) hubPayload.robots = body.robots;
  if (body.routing) hubPayload.routing = body.routing;
  if (body.skills) hubPayload.skills = body.skills;
  if (body.cluster) hubPayload.cluster = body.cluster;
  if (body.telephony) {
    const tr = telephonySvc.updateSettings(body.telephony);
    if (!tr.ok) {
      json(res, 400, { ok: false, code: tr.code || 'invalid_telephony_settings', error: tr.error || '电话配置不合法' });
      return;
    }
    audit(session, req, 'settings.telephony.update', 'telephony', {
      mode: tr.safe.mode, gatewayUrl: tr.safe.gatewayUrl,
      tokenSet: tr.safe.tokenSet, agentTokenSet: tr.safe.agentTokenSet,
      ...tr.changed,
    });
  }
  if (body.alerts && Array.isArray(body.alerts.allowHosts)) {
    db.kvSet('alerts.allowHosts', body.alerts.allowHosts.map(String).map((x) => x.trim()).filter(Boolean));
  }
  if (body.callEmergency !== undefined) {
    const beforeEmergency = telephonySvc.emergencySettings();
    const er = telephonySvc.updateEmergencySettings(body.callEmergency);
    if (!er.ok) {
      json(res, er.status || 400, { ok: false, code: er.code || 'invalid_emergency_settings', error: er.error || '紧急呼叫配置不合法' });
      return;
    }
    audit(session, req, 'call.emergency_settings.update', 'call.emergency', { before: beforeEmergency, after: er.settings, changed: er.changed, source: 'settings' });
  }
  if (body.jobBudget !== undefined) {
    try {
      const raw = jobBudget.normalizeBudgetObject(body.jobBudget, { strict: true });
      db.kvSet('job.budget', raw);
    } catch (e) {
      json(res, 400, { ok: false, code: e.code || 'invalid_budget', error: e.message });
      return;
    }
  }
  let reloads = null;
  if (motionProvided) {
    const before = motionPolicy.normalizeGlobal(db).allowChargingMotion;
    motionPolicy.setGlobal(db, motionValue);
    const after = motionPolicy.normalizeGlobal(db);
    const devices = db.all('SELECT * FROM devices WHERE deleted = 0');
    reloads = await reloadCompanionMotionConfig(devices, 'settings.motion');
    audit(session, req, 'settings.motion.update', 'global', {
      oldValue: before, newValue: motionValue, explicit: after.explicit, reloads,
    });
  }
  if (Object.keys(hubPayload).length) {
    const r = await hub.request('/settings', { method: 'POST', body: hubPayload, timeout: 15000 });
    audit(session, req, 'settings.update', 'hub', { ok: r.ok, parts: Object.keys(hubPayload) });
    if (!r.ok) { json(res, 502, r.data); return; }
  } else if (motionProvided) {
    audit(session, req, 'settings.update', 'console', { telephony: !!body.telephony, alerts: !!body.alerts, jobBudget: body.jobBudget !== undefined, motion: true });
  } else {
    audit(session, req, 'settings.update', 'console', { telephony: !!body.telephony, alerts: !!body.alerts });
  }
  const motion = motionPolicy.settingsView(db, db.all('SELECT * FROM devices WHERE deleted = 0'));
  json(res, 200, { ok: true, allowChargingMotion: motion.allowChargingMotion, motion, telephony: telephonySvc.safeSettings(), callEmergency: telephonySvc.emergencySettings(), ...(reloads ? { reloads } : {}) });
}

route('PUT', '/api/settings', 'settings:write', saveSettings);
route('POST', '/api/settings', 'settings:write', saveSettings);

route('POST', '/api/settings/telephony/agent-token', 'settings:write', async (req, res, params, session) => {
  const before = telephonySvc.safeSettings();
  const out = telephonySvc.generateAgentToken();
  audit(session, req, 'settings.telephony.agent_token', 'agent', { rotated: !!before.agentTokenSet, agentTokenSet: true });
  json(res, 200, { ok: true, agentToken: out.token, telephony: out.safe });
});

route('POST', '/api/settings/test', 'hub:test', async (req, res, params, session) => {
  const body = await readBody(req);
  const kind = String(body.kind || 'llm');
  const r = await hub.testProvider(kind, Number(body.index) || 0);
  audit(session, req, 'settings.test', `${kind}#${Number(body.index) || 0}`, { ok: r.ok });
  json(res, r.ok ? 200 : 502, r.data);
});

/* ---------------- Internal ingest (hub -> admin) ---------------- */

route('POST', '/api/internal/alert', null, async (req, res) => {
  if (!safeEqual(req.headers['x-hub-token'] || '', config.get().hubToken)) { json(res, 401, { error: 'unauthorized' }); return; }
  const body = await readBody(req);
  const d = body.deviceSn ? deviceBySn(body.deviceSn) : null;
  const result = alertSvc.raise({
    type: body.type || 'device', severity: body.severity || 'medium',
    deviceId: d ? d.id : null, message: body.message || '', payload: body.payload || {},
  });
  json(res, 200, { ok: true, deduped: result.deduped, alertId: result.alert && result.alert.id });
});

route('POST', '/api/internal/weather', null, async (req, res) => {
  if (!safeEqual(req.headers['x-hub-token'] || '', config.get().hubToken)) { json(res, 401, { error: 'unauthorized' }); return; }
  const body = await readBody(req);
  const device = deviceBySn(String(body.sn || ''));
  if (!device) { json(res, 404, { ok: false, code: 'device_not_found', error: '设备不存在' }); return; }
  const date = body.date === 'tomorrow' ? 'tomorrow' : 'today';
  const out = await weather.getForDevice(device, '', { date });
  try {
    db.audit({
      actorName: 'hub-skill',
      action: 'agent.tool',
      target: device.sn,
      detail: {
        tool: 'get_weather', args: { date }, ok: !!out.ok,
        code: out.code || '', error: out.error || '', stale: !!out.stale,
        result: out.ok ? String(out.text || '').slice(0, 500) : '',
      },
    });
  } catch { /* audit must not break weather */ }
  json(res, 200, out);
});

route('POST', '/api/internal/vision/see', null, async (req, res) => {
  if (!safeEqual(req.headers['x-hub-token'] || '', config.get().hubToken)) { json(res, 401, { ok: false, error: 'unauthorized' }); return; }
  const body = await readBody(req, 4 * 1024 * 1024);
  const device = deviceBySn(String(body.sn || '').trim());
  if (!device) { json(res, 404, { ok: false, code: 'device_not_found', error: '设备不存在' }); return; }
  const isFind = body.tool === 'find' || body.label !== undefined || body.target !== undefined;
  const tool = isFind ? 'find' : 'see';
  try {
    const seeArgs = { labels: body.labels, conf: body.conf, max: body.max };
    if (isFind) seeArgs.label = body.label !== undefined ? body.label : (body.target !== undefined ? body.target : (body.query !== undefined ? body.query : ''));
    const out = await jobVision.seeForChat(device, seeArgs, {
      dbi: db, sessionId: `chat:${device.id}`,
      imageBase64: body.imageBase64 || '', imageSource: body.imageSource || '',
    });
    try {
      db.audit({
        actorName: 'hub-skill',
        action: 'agent.tool',
        target: device.sn,
        detail: {
          tool, args: { label: body.label || body.target || '', conf: out.model ? body.conf : undefined },
          ok: true, frameSource: out.frameSource, detections: out.totalDetections,
          labels: (out.detections || []).slice(0, 10).map((d) => d.label),
          supported: out.supported, found: out.found,
          model: out.model, classesSource: out.classesSource,
          result: String(out.text || '').slice(0, 500),
        },
      });
    } catch { /* audit must not break vision */ }
    json(res, 200, out);
  } catch (e) {
    const code = e.code || 'vision_unavailable';
    const status = e.status || (code === 'vision_privacy_mode' ? 403 : 503);
    try {
      db.audit({
        actorName: 'hub-skill', action: 'agent.tool', target: device.sn,
        detail: { tool, ok: false, code, error: String(e.message || '').slice(0, 300) },
      });
    } catch { /* ignore */ }
    json(res, status, { ok: false, code, error: e.message || '视觉识别失败' });
  }
});

route('POST', '/api/internal/events/trigger', null, async (req, res) => {
  if (!safeEqual(req.headers['x-hub-token'] || '', config.get().hubToken)) { json(res, 401, { error: 'unauthorized' }); return; }
  const body = await readBody(req);
  const result = jobScheduler.triggerEvent({
    eventCode: body.eventCode || body.event || body.code,
    deviceId: body.deviceId, deviceSn: body.deviceSn,
    payload: body.payload || {}, at: body.at, source: 'internal',
  });
  json(res, result.ok ? 200 : 400, result);
});

route('POST', '/api/internal/ingest', null, async (req, res) => {
  if (!safeEqual(req.headers['x-hub-token'] || '', config.get().hubToken)) { json(res, 401, { error: 'unauthorized' }); return; }
  const body = await readBody(req, 4 * 1024 * 1024);
  let inserted = 0;
  for (const t of body.turns || []) {
    const d = t.deviceSn ? deviceBySn(t.deviceSn) : null;
    db.run('INSERT INTO turns (device_id, session_id, user_text, assistant_text, model, kb_hit, kb_sources, asr_ms, ttft_ms, total_ms, error, tools, provider, failover, rag_mode, ts) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      d ? d.id : null, t.sessionId || '', t.userText || '', t.assistantText || '', t.model || '',
      t.kbHit ? 1 : 0, toJson(t.kbSources || []), t.asrMs || 0, t.ttftMs || 0, t.totalMs || 0, t.error || '',
      toJson(t.tools || []), t.provider || '', t.failover ? 1 : 0, t.ragMode || '', t.ts || now());
    inserted += 1;
  }
  for (const r of body.skillRuns || []) {
    const d = r.deviceSn ? deviceBySn(r.deviceSn) : null;
    db.run('INSERT INTO skill_runs (skill_code, device_id, input, output, status, latency_ms, error, ts) VALUES (?,?,?,?,?,?,?,?)',
      r.skillCode || '', d ? d.id : null, toJson(r.input || {}), toJson(r.output || {}),
      r.status || 'ok', r.latencyMs || 0, r.error || '', r.ts || now());
  }
  for (const h of body.handoffs || []) {
    const d = h.deviceSn ? deviceBySn(h.deviceSn) : null;
    const ticket = h.ticket || `H-${Date.now().toString(36).toUpperCase()}`;
    db.run('INSERT INTO handoffs (device_id, person_key, reason, summary, status, created_at, ticket) VALUES (?,?,?,?,?,?,?)',
      d ? d.id : null, h.personKey || '', h.reason || '', h.summary || '', 'pending', h.ts || now(), ticket);
    const exists = db.get('SELECT id FROM leads WHERE ticket = ?', ticket);
    if (!exists) {
      db.run('INSERT INTO leads (ticket, device_id, org_id, person_key, name, topic, intent, source, status, notes, consented, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        ticket, d ? d.id : null, d ? d.org_id : null, h.personKey || '', h.personKey || '', h.reason || '转人工',
        2, 'handoff', 'handoff', h.summary || '', 0, now(), now());
    }
  }
  for (const l of body.leads || []) {
    const d = l.deviceSn ? deviceBySn(l.deviceSn) : null;
    const ticket = l.ticket || `L-${Date.now().toString(36).toUpperCase()}`;
    if (db.get('SELECT id FROM leads WHERE ticket = ?', ticket)) continue;
    db.run('INSERT INTO leads (ticket, device_id, org_id, person_key, name, phone, topic, intent, source, status, notes, consented, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ticket, d ? d.id : null, d ? d.org_id : null, l.personKey || '', l.name || '', l.consented ? (l.phone || '') : '',
      l.topic || '', clampInt(l.intent, 1, 3, 1), l.source || 'device', 'new', l.notes || '',
      l.consented ? 1 : 0, now(), now());
  }
  for (const c of body.calls || []) {
    const d = c.deviceSn ? deviceBySn(c.deviceSn) : null;
    db.run(`INSERT INTO call_records (device_id, direction, peer_number, peer_name, type, status, duration_sec, mos, packet_loss, jitter_ms, started_at, ended_at, source, call_id, created_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      d ? d.id : null, c.direction || 'inbound', c.peerNumber || '', c.peerName || '', c.type || '4g',
      c.status || 'connected', clampInt(c.durationSec, 0, 86400, 0),
      c.mos !== undefined ? Number(c.mos) : null, c.packetLoss !== undefined ? Number(c.packetLoss) : null,
      c.jitterMs !== undefined ? Number(c.jitterMs) : null, c.startedAt || now(), c.endedAt || now(),
      c.source || 'device', c.callId || '', now());
  }
  for (const s of body.states || []) {
    const d = s.sn ? deviceBySn(s.sn) : null;
    if (!d) continue;
    db.run(`INSERT INTO device_state (device_id, online, sdk_online, companion_online, battery, charging, firmware, status_text, last_seen, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET online=excluded.online, sdk_online=excluded.sdk_online, companion_online=excluded.companion_online,
      battery=excluded.battery, charging=excluded.charging, firmware=excluded.firmware,
      status_text=excluded.status_text, last_seen=excluded.last_seen, updated_at=excluded.updated_at`,
      d.id, s.online ? 1 : 0, s.sdkOnline ? 1 : 0, s.companionOnline ? 1 : 0,
      s.battery === null || s.battery === undefined ? null : Number(s.battery),
      s.charging ? 1 : 0, s.firmware || '', s.statusText || '', s.lastSeen || now(), now());
  }
  for (const a of body.alerts || []) {
    const d = a.sn ? deviceBySn(a.sn) : null;
    alertSvc.raise({
      type: a.type || 'device', severity: a.severity || 'medium', deviceId: d ? d.id : null,
      message: a.message || '', payload: a.payload || {},
    });
  }
  json(res, 200, { ok: true, inserted });
});

route('POST', '/api/internal/robot-call', null, async (req, res) => {
  if (!safeEqual(req.headers['x-hub-token'] || '', config.get().hubToken)) { json(res, 401, { error: 'unauthorized' }); return; }
  const body = await readBody(req);
  const sn = String(body.sn || '').trim();
  const d = db.get('SELECT * FROM devices WHERE sn = ? AND deleted = 0', sn);
  if (!d) { json(res, 404, { ok: false, code: 'device_not_found', error: '设备不存在' }); return; }
  const target = telephonySvc.resolveCallTarget(d.id, { name: body.name, number: body.number });
  if (!target.ok) {
    json(res, target.status || 400, { ok: false, code: target.code, error: target.error, message: target.error, matches: target.matches || [] });
    return;
  }
  const policy = telephonySvc.callPolicy(d.id, target.number);
  if (!policy.allowed) {
    audit(null, req, 'call.robot.blocked', d.sn, { name: target.name, number: target.number, code: policy.code, reason: policy.reason });
    json(res, 403, { ok: false, code: policy.code, error: policy.reason, message: policy.reason, name: target.name, number: target.number });
    return;
  }
  const displayName = target.name || target.number;
  const message = `正在给${displayName}拨打…`;
  const callId = `C-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  let native = null;
  try {
    native = await companionDirect.dial(d, { callId, number: target.number, name: target.name || '', deviceSn: d.sn, source: 'robot' }, 4000);
  } catch (e) {
    native = { ok: false, status: 503, data: { ok: false, code: 'companion_offline', error: e.message } };
  }
  const nativeOk = !!(native && native.ok && native.data && native.data.ok !== false);
  if (nativeOk) {
    const nativeCallId = String((native.data && (native.data.callId || native.data.call_id)) || callId).slice(0, 120);
    const r = db.run(
      'INSERT INTO call_records (device_id,direction,peer_number,peer_name,type,status,source,call_id,started_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      d.id, 'outbound', target.number, target.name || '', '4g', 'dialing', 'robot', nativeCallId, now(), now()
    );
    const id = Number(r.lastInsertRowid);
    audit(null, req, 'call.robot.dial', d.sn, { mode: 'native', callId: nativeCallId, id, name: target.name, number: target.number, contactId: target.contactId || null });
    const data = { mode: 'native', callId: nativeCallId, id, name: target.name, number: target.number, queued: false, message };
    json(res, 200, { ok: true, ...data, data });
    return;
  }
  const nativeCode = String((native && native.data && (native.data.code || native.data.error)) || (native && native.status === 404 ? 'native_unavailable' : 'native_failed')).slice(0, 120);
  const telephony = telephonySvc.rawSettings();
  if (telephony.mode === 'agent') {
    const agent = telephonySvc.getAgentStatus();
    const warning = !telephony.agentToken ? 'agent_token_missing' : (!agent.online ? 'telephony_agent_offline' : '');
    const hint = warning === 'agent_token_missing'
      ? '请先在通信与告警页面生成 Agent Token 并启动本地电话 Agent'
      : (warning === 'telephony_agent_offline' ? '电话 Agent 当前离线，任务已入队，待 Agent 上线后自动领取执行' : '');
    const r = db.run(
      'INSERT INTO call_records (device_id,direction,peer_number,peer_name,type,status,source,call_id,started_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      d.id, 'outbound', target.number, target.name || '', '4g', 'queued', 'agent', callId, now(), now()
    );
    const id = Number(r.lastInsertRowid);
    const job = telephonySvc.enqueueJob({ callId, deviceId: d.id, action: 'dial', number: target.number });
    audit(null, req, 'call.robot.dial', d.sn, {
      mode: 'agent', fallback: 'native', nativeStatus: (native && native.status) || 0, nativeCode,
      callId, id, jobId: job.id, name: target.name, number: target.number, agentOnline: agent.online, warning,
    });
    const data = {
      mode: 'agent', queued: true, status: 'queued', callId, id, jobId: job.id,
      agentOnline: agent.online, name: target.name, number: target.number, message,
      ...(warning ? { warning, hint } : {}),
    };
    json(res, 200, { ok: true, ...data, data });
    return;
  }
  if (telephony.mode === 'gateway' && telephony.gatewayUrl) {
    try {
      const gw = await fetch(telephony.gatewayUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(telephony.token ? { Authorization: `Bearer ${telephony.token}` } : {}) },
        body: JSON.stringify({ deviceSn: d.sn, number: target.number, type: '4g', callId }),
        signal: AbortSignal.timeout(8000),
      });
      const text = await gw.text().catch(() => '');
      if (!gw.ok) throw new Error(`网关 HTTP ${gw.status}: ${text.slice(0, 120)}`);
      const r = db.run(
        'INSERT INTO call_records (device_id,direction,peer_number,peer_name,type,status,source,call_id,started_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        d.id, 'outbound', target.number, target.name || '', '4g', 'dialing', 'gateway', callId, now(), now()
      );
      const id = Number(r.lastInsertRowid);
      audit(null, req, 'call.robot.dial', d.sn, {
        mode: 'gateway', fallback: 'native', nativeCode, callId, id,
        name: target.name, number: target.number, gateway: telephony.gatewayUrl,
      });
      const data = { mode: 'gateway', callId, id, queued: false, name: target.name, number: target.number, message, gateway: text.slice(0, 200) };
      json(res, 200, { ok: true, ...data, data });
      return;
    } catch (e) {
      audit(null, req, 'call.robot.failed', d.sn, { name: target.name, number: target.number, error: e.message, nativeCode });
      json(res, 502, { ok: false, code: 'gateway_failed', error: `电话网关调用失败：${e.message}`, message: `给${displayName}拨打失败：电话网关不可用` });
      return;
    }
  }
  audit(null, req, 'call.robot.blocked', d.sn, { name: target.name, number: target.number, code: 'telephony_unavailable', nativeCode });
  json(res, 501, {
    ok: false, code: 'telephony_unavailable',
    error: '机器人原生拨号不可用，且电话网关未配置',
    message: '当前无法拨号：机器人原生电话未就绪，手机电话 Agent 也未启用。',
    nativeCode,
  });
});

require('./aicontrol-routes')({ route, json, readBody, audit, clampInt, aicontrol });

/* ---------------- Dispatcher ---------------- */

function matchRoute(method, pathname) {
  const parts = pathname.split('/').filter(Boolean);
  for (const r of routes) {
    if (r.method !== method || r.parts.length !== parts.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < r.parts.length; i++) {
      const p = r.parts[i];
      if (p.startsWith(':')) params[p.slice(1)] = decodeURIComponent(parts[i]);
      else if (p !== parts[i]) { ok = false; break; }
    }
    if (ok) return { route: r, params };
  }
  return null;
}

const PUBLIC_ROUTES = new Set(['GET /api/health', 'POST /api/auth/login', 'POST /api/internal/ingest', 'POST /api/internal/alert', 'POST /api/internal/weather', 'POST /api/internal/vision/see', 'POST /api/internal/events/trigger', 'POST /api/internal/robot-call', 'POST /api/internal/speak-token', 'POST /api/internal/speak-token/release', 'POST /api/internal/media/sync', 'POST /api/telephony-agent/heartbeat', 'POST /api/telephony-agent/claim', 'POST /api/telephony-agent/events']);

async function handle(req, res, url) {
  const pathname = url.pathname;
  req.query = url.searchParams;
  const found = matchRoute(req.method, pathname);
  if (!found) { json(res, 404, { error: 'not found' }); return true; }
  const { route: r, params } = found;
  const isPublic = PUBLIC_ROUTES.has(`${req.method} ${pathname}`)
    || (req.method === 'GET' && /^\/api\/media\/internal\/(music|audio)\/[^/]+$/.test(pathname))
    || (req.method === 'POST' && /^\/api\/calls\/[^/]+\/gateway-event$/.test(pathname));
  let session = null;
  if (!isPublic) {
    session = auth.currentSession(req);
    if (!session) { json(res, 401, { error: '未登录或会话已过期' }); return true; }
    if (!auth.csrfOk(req, session)) { json(res, 403, { error: 'CSRF 校验失败，请刷新页面' }); return true; }
    if (r.perm && !auth.can(session.user, r.perm)) {
      db.audit({ actorId: session.user.id, actorName: session.user.displayName, action: 'auth.denied', target: pathname, detail: { perm: r.perm }, ip: clientIp(req), ua: req.headers['user-agent'] });
      json(res, 403, { error: '没有权限执行该操作' });
      return true;
    }
  }
  try {
    await r.handler(req, res, params, session);
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: e.message });
    else try { res.end(); } catch { /* ignore */ }
  }
  return true;
}

module.exports = { handle, buildSnapshot };
