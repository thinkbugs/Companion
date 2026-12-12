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
const deviceMode = require('./device-mode');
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
  db.run('UPDATE devices SET settings = ? WHERE id = ?', toJson(next), device.id);
  return next;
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
    firmware: st.firmware || '', statusText: st.status_text || '', lastSeen: st.last_seen || null,
    persona: b ? { id: b.persona_id, name: b.persona_name } : null,
    scene: b ? { id: b.scene_id, name: b.scene_name, code: b.scene_code } : null,
    bindingVersion: b ? b.version : 0,
  };
}

function listDevices() {
  return db.all('SELECT * FROM devices WHERE deleted = 0 ORDER BY id').map(deviceDto);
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
    device: deviceDto(d),
    settings,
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
  const settings = updateDeviceSettings(d, body.settings || {});
  if (d.protocol === 'aicontrol') {
    const r = await aicontrol.request('/admin/api/device/settings', { method: 'POST', body: { mac: d.sn, settings }, timeout: 15000 });
    if (!r.ok) { json(res, r.status || 502, r.data || { error: 'AIControl 设置失败' }); return; }
  } else {
    const s = runtime.getSession(d.sn);
    if (s) s.applyDeviceSettings(settings);
  }
  audit(session, req, 'device.settings', d.sn, { protocol: d.protocol, enabled: settings.enabled });
  json(res, 200, { ok: true, settings });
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
  audit(session, req, 'device.capabilities', d.sn, {
    wake: caps.wake.enabled,
    wakeWords: caps.wake.words,
    aec: caps.audio.aec,
    idleChat: caps.idleChat.enabled,
  });
  json(res, 200, { ok: true, settings });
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
  try {
    const r = await remoteProxy.request(d, `/api/move?dir=${encodeURIComponent(dir)}&step=${step}`);
    const ok = r.status === 200 && r.data && r.data.ok;
    const detail = (r.data && (r.data.detail || r.data.error)) || String(r.text || '').slice(0, 200) || '移动失败';
    if (ok) auditRemoteMove(session, req, d, dir);
    json(res, ok ? 200 : (detail && r.status < 500 ? 409 : 502), {
      ok,
      error: ok ? undefined : detail,
      detail,
    });
  } catch (e) {
    json(res, 502, { ok: false, error: e.message });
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
  try {
    const r = await remoteProxy.request(d, `/api/custom-action?name=${encodeURIComponent(name)}${dry ? '&dry=1' : ''}`, { timeoutMs: 25000 });
    const data = r.data || { ok: false, error: String(r.text || '').slice(0, 200) };
    if (r.status === 200 && data.ok) {
      audit(session, req, 'device.custom_action', d.sn, { name, dry });
    }
    json(res, r.status === 200 && data.ok ? 200 : 409, data);
  } catch (e) {
    json(res, 502, { ok: false, error: e.message });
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
  const r = await hub.command(d.sn, type, payload);
  audit(session, req, 'device.command', d.sn, { type, ok: r.ok, status: r.status, latencyMs: Date.now() - started });
  if (!r.ok) { json(res, r.status || 502, r.data); return; }
  await refreshStates();
  json(res, 200, r.data);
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
  if (!body.preview) { try { await performance.refreshAudioAvailability(d); } catch { /* best effort */ } }
  const out = body.preview
    ? { run: performance.preview(program, d, actor, { vars }) }
    : performance.start(program, d, actor, { vars });
  if (out.error) { json(res, out.error.status, out.error.body); return; }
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
    json(res, 502, { error: e.message });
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
  try {
    const r = await hub.command(d.sn, 'expression', { name: e.expression_key });
    const data = r.data || {};
    if (!r.ok || data.ok === false) { audit(session, req, 'expression.test', e.code, { device: d.sn, ok: false, code: data.code || r.code }); json(res, 409, { ok: false, code: data.code || r.code || 'expression_error', error: data.error || r.error || '表情执行失败' }); return; }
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
    if (!r.ok || data.ok === false) { audit(session, req, 'audio.test', a.file_name, { device: d.sn, ok: false, code: data.code || r.code }); json(res, 409, { ok: false, code: data.code || r.code || 'audio_error', error: data.error || r.error || '音频播放失败' }); return; }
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
      audit(session, req, 'music.test', m.file_name, { device: d.sn, ok: false, code: data.code || r.code });
      json(res, 409, { ok: false, code: data.code || r.code || 'music_error', error: data.detail || data.error || r.error || '音乐播放失败' });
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
  const r = await catalog.test(kind, body.id, d);
  audit(session, req, 'catalog.test', `${kind}:${body.id}`, { ok: r.ok, latency: r.latencyMs, error: r.error });
  json(res, r.ok ? 200 : 502, r);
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
  const code = data.code || r.code || (businessOk ? '' : 'action_failed');
  const error = data.error || r.error || (businessOk ? '' : '动作试播失败');
  let hint = '';
  if (!businessOk) {
    if (/^sdk_/.test(code)) {
      hint = builtin
        ? (fallback
          ? 'Mini SDK 不可用，AIControl 通道试播也未成功。请确认机器人语音服务在线，或启动 PC 助手/伴侣服务。'
          : 'Mini SDK 未连接，且未配置可用的 AIControl 设备。请确认设备在线，或启动 PC 助手/伴侣服务。')
        : 'UBX 自定义动作需要 Mini SDK 在线。请在机器人 PC 启动助手/伴侣服务后再试；内置动作可切换 AIControl 设备试播。';
    } else if (code === 'speak_busy') {
      hint = '机器人正在播报或执行其他动作，请稍后再试。';
    } else {
      hint = error;
    }
  }
  const payload = {
    ok: businessOk, code, error: businessOk ? '' : error, hint,
    device: { id: target.id, name: target.name, protocol: target.protocol },
    channel, fallback,
    result: businessOk ? (data.result !== undefined ? data.result : data) : undefined,
    latencyMs: data.latencyMs,
  };
  audit(session, req, 'action.test', a.name, { ok: businessOk, device: d.sn, via: target.sn, source: a.source_type, code, fallback: !!fallback });
  json(res, businessOk ? 200 : (r.status && r.status >= 400 ? r.status : 502), payload);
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
  json(res, 200, { ok: true });
});

route('DELETE', '/api/faces/:id', 'faces:write', async (req, res, params, session) => {
  const f = db.get('SELECT * FROM face_profiles WHERE id = ?', Number(params.id));
  if (!f) { json(res, 404, { error: '人脸档案不存在' }); return; }
  db.run('DELETE FROM face_profiles WHERE id = ?', f.id);
  audit(session, req, 'face.delete', f.person_key, {});
  await syncHub(session, req, 'face.delete', f.person_key);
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
  return {
    deviceId: r.device_id, deviceName: r.device_name || null,
    emergencyContacts: parseJson(r.emergency_contacts, []),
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
  };
}

route('GET', '/api/call-rules', 'calls:read', async (req, res, params, session) => {
  const deviceId = req.query.get('deviceId');
  const scope = orgScopeSql(session.user, 'd.org_id');
  const rows = deviceId
    ? db.all(`SELECT r.*, d.name AS device_name FROM call_rules r JOIN devices d ON d.id = r.device_id WHERE r.device_id = ?${scope}`, Number(deviceId))
    : db.all(`SELECT r.*, d.name AS device_name FROM call_rules r JOIN devices d ON d.id = r.device_id WHERE d.deleted = 0${scope}`);
  json(res, 200, { rules: rows.map(callRuleDto), telephony: db.kvGet('telephony', { mode: 'none', gatewayUrl: '', token: '' }) });
});

route('POST', '/api/call-rules', 'calls:write', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const cur = db.get('SELECT * FROM call_rules WHERE device_id = ?', d.id);
  const contacts = Array.isArray(body.emergencyContacts) ? body.emergencyContacts : parseJson(cur && cur.emergency_contacts, []);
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

route('POST', '/api/calls/dial', 'calls:dial', async (req, res, params, session) => {
  const body = await readBody(req);
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(body.deviceId));
  if (!d || !canUseDevice(session.user, d)) { json(res, 404, { error: '设备不存在' }); return; }
  const number = String(body.number || '').trim();
  if (!/^[0-9+\-\s]{3,24}$/.test(number)) { json(res, 400, { error: '号码格式不合法' }); return; }
  const type = body.type === 'voip' ? 'voip' : '4g';
  const rule = db.get('SELECT * FROM call_rules WHERE device_id = ?', d.id);
  const blacklist = parseJson(rule && rule.blacklist, []);
  const whitelist = parseJson(rule && rule.whitelist, []);
  const contacts = parseJson(rule && rule.emergency_contacts, []).map((c) => c.number).filter(Boolean);
  if (blacklist.includes(number)) { json(res, 403, { error: '号码在黑名单中，已拒绝' }); return; }
  const allowed = new Set([...whitelist, ...contacts]);
  if (allowed.size && !allowed.has(number)) { json(res, 403, { error: '号码不在白名单/紧急联系人中，已拒绝' }); return; }
  if (type === 'voip') {
    audit(session, req, 'call.dial.blocked', d.sn, { type, reason: 'voip_unavailable' });
    json(res, 501, { error: 'VoIP 媒体服务未接入', code: 'voip_unavailable', hint: '当前 M3 只做配置与记录；接入媒体服务后再开放 VoIP 拨号。' });
    return;
  }
  const telephony = db.kvGet('telephony', { mode: 'none', gatewayUrl: '', token: '' });
  if (!telephony || telephony.mode !== 'gateway' || !telephony.gatewayUrl) {
    audit(session, req, 'call.dial.blocked', d.sn, { type, reason: 'telephony_unavailable' });
    json(res, 501, { error: '4G 电话网关未配置', code: 'telephony_unavailable', hint: 'Alpha Mini SDK 未暴露电话栈；请在系统设置配置电话网关后重试。' });
    return;
  }
  const callId = `C-${Date.now().toString(36).toUpperCase()}`;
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
    audit(session, req, 'call.dial', d.sn, { number, type, callId, gateway: telephony.gatewayUrl });
    json(res, 200, { ok: true, callId, id: Number(r.lastInsertRowid), gateway: text.slice(0, 200) });
  } catch (e) {
    audit(session, req, 'call.dial.failed', d.sn, { number, type, error: e.message });
    json(res, 502, { error: `电话网关调用失败：${e.message}` });
  }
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
  const telephony = db.kvGet('telephony', { mode: 'none', gatewayUrl: '', token: '' });
  json(res, 200, {
    config: {
      hubUrl: config.get().hubUrl, port: config.get().port,
      mediaBase: config.get().mediaBase || (hubCfg && hubCfg.mediaBase) || '',
      robots: config.get().robots,
    },
    telephony: { mode: telephony.mode || 'none', gatewayUrl: telephony.gatewayUrl || '', tokenSet: !!telephony.token },
    alerts: { allowHosts: db.kvGet('alerts.allowHosts', ['127.0.0.1', 'localhost']) },
    hub: hubCfg || { error: r.data && r.data.error },
  });
});

route('POST', '/api/settings', 'settings:write', async (req, res, params, session) => {
  const body = await readBody(req);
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
    const cur = db.kvGet('telephony', { mode: 'none', gatewayUrl: '', token: '' });
    const token = body.telephony.token && !/^\*+/.test(String(body.telephony.token)) ? String(body.telephony.token) : cur.token || '';
    db.kvSet('telephony', {
      mode: body.telephony.mode === 'gateway' ? 'gateway' : 'none',
      gatewayUrl: String(body.telephony.gatewayUrl || '').trim(),
      token,
    });
  }
  if (body.alerts && Array.isArray(body.alerts.allowHosts)) {
    db.kvSet('alerts.allowHosts', body.alerts.allowHosts.map(String).map((x) => x.trim()).filter(Boolean));
  }
  if (Object.keys(hubPayload).length) {
    const r = await hub.request('/settings', { method: 'POST', body: hubPayload, timeout: 15000 });
    audit(session, req, 'settings.update', 'hub', { ok: r.ok, parts: Object.keys(hubPayload) });
    if (!r.ok) { json(res, 502, r.data); return; }
  } else {
    audit(session, req, 'settings.update', 'console', { telephony: !!body.telephony, alerts: !!body.alerts });
  }
  json(res, 200, { ok: true });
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

const PUBLIC_ROUTES = new Set(['GET /api/health', 'POST /api/auth/login', 'POST /api/internal/ingest', 'POST /api/internal/alert', 'POST /api/internal/speak-token', 'POST /api/internal/speak-token/release', 'POST /api/internal/media/sync']);

async function handle(req, res, url) {
  const pathname = url.pathname;
  req.query = url.searchParams;
  const found = matchRoute(req.method, pathname);
  if (!found) { json(res, 404, { error: 'not found' }); return true; }
  const { route: r, params } = found;
  const isPublic = PUBLIC_ROUTES.has(`${req.method} ${pathname}`) || (req.method === 'GET' && /^\/api\/media\/internal\/(music|audio)\/[^/]+$/.test(pathname));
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
