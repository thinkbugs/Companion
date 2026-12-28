'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const config = require('./config');
const hub = require('./hub-client');
const performance = require('./performance');
const mediaLibrary = require('./media-library');
const mediaSync = require('./media-sync');
const serviceDesk = require('./service-desk');
const family = require('./family');
const familyVoice = require('./family-voice');
const contentMarket = require('./content-market');
const appointments = require('./appointments');
const anniversaries = require('./anniversaries');
const remoteProxy = require('./remote-proxy');
const companionDirect = require('./companion-direct');
const jobRuntime = require('./job-runtime');
const jobArtifacts = require('./job-artifacts');
const jobScheduler = require('./job-scheduler');
const skillMarket = require('./skill-market');
const wifi = require('./wifi');
const { now, sha256, randomToken, parseJson, toJson, clampInt } = require('./util');

const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;
const CODE_TTL_DEFAULT = 600;
const RITUAL_CODES = new Set(['good_morning', 'lullaby_breath', 'story_time', 'goodnight_story', 'medicine_ritual', 'personal_morning']);

function json(res, status, obj) {
  if (res.headersSent) return;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization,content-type',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
  });
  res.end(JSON.stringify(obj));
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('JSON 格式不合法')); }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
}

function auditApp(user, action, target, detail, req) {
  db.audit({
    actorId: null,
    actorName: user ? `app:${user.nickname || user.id}` : 'app:anonymous',
    action, target, detail,
    ip: clientIp(req), ua: String(req.headers['user-agent'] || '').slice(0, 200),
    appUserId: user ? user.id : null,
  });
}

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    nickname: row.nickname || '微信用户',
    avatar: row.avatar || '',
    role: row.role,
    roleLabel: row.role === 'staff' ? '服务站员工' : '用户',
    orgId: row.org_id,
    status: row.status,
    phone: row.phone ? row.phone.replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') : '',
    loginName: row.login_name || '',
    hasPassword: !!row.password_hash,
    mustChangePassword: !!row.must_change_password,
    statusReason: row.status_reason || '',
    statusChangedBy: row.status_changed_by || '',
    statusChangedAt: row.status_changed_at || null,
    deletionRequestedAt: row.deletion_requested_at || null,
    deletionReason: row.deletion_reason || '',
    consent: !!row.consent_at,
    createdAt: row.created_at,
  };
}

function tokenFrom(req) {
  const header = String(req.headers.authorization || '');
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return String(req.headers['x-app-token'] || '').trim();
}

function currentUser(req) {
  const token = tokenFrom(req);
  if (!token) return null;
  const hash = sha256(token);
  const row = db.get(
    `SELECT s.id AS sid, s.auth_method, s.expires_at, u.* FROM app_sessions s JOIN app_users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`, hash, now()
  );
  if (!row || row.status !== 'active') return null;
  return row;
}

function normalizeLoginName(value) {
  return String(value || '').trim().toLowerCase();
}

function validLoginName(name) {
  return /^[a-z0-9_.-]{4,24}$/.test(name);
}

function passwordProblem(password) {
  const p = String(password || '');
  if (p.length < 8) return '密码至少 8 位';
  if (p.length > 64) return '密码最多 64 位';
  if (!/[a-z]/i.test(p) || !/\d/.test(p)) return '密码需同时包含字母和数字';
  return '';
}

function passwordHash(password, salt) {
  return crypto.scryptSync(String(password), String(salt), 64).toString('hex');
}

function passwordMatches(row, password) {
  if (!row || !row.password_hash || !row.password_salt) return false;
  try {
    const got = Buffer.from(passwordHash(password, row.password_salt), 'hex');
    const expected = Buffer.from(row.password_hash, 'hex');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  } catch { return false; }
}

function issueSession(user, req, method = 'wechat') {
  const token = randomToken(32);
  const expiresAt = now() + TOKEN_TTL_MS;
  db.run('INSERT INTO app_sessions (id, user_id, token_hash, expires_at, ip, ua, created_at, auth_method) VALUES (?,?,?,?,?,?,?,?)',
    token.slice(0, 24), user.id, sha256(token), expiresAt, clientIp(req), String(req.headers['user-agent'] || '').slice(0, 200), now(), method);
  db.run('UPDATE app_users SET last_login = ? WHERE id = ?', now(), user.id);
  db.run('DELETE FROM app_sessions WHERE expires_at < ?', now());
  return { token, expiresAt };
}

function sessionView(row, currentId) {
  const ua = String(row.ua || '');
  return {
    id: row.id,
    ip: row.ip || '',
    ua: ua.slice(0, 180),
    device: /wechatdevtools/i.test(ua) ? '微信开发者工具' : /android/i.test(ua) ? 'Android' : /iphone|ipad|ios/i.test(ua) ? 'iPhone / iPad' : '浏览器',
    authMethod: row.auth_method || 'wechat',
    authMethodLabel: row.auth_method === 'password' ? '账号密码' : '微信',
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    current: row.id === currentId,
  };
}

function latestBinding(deviceId) {
  return db.get(
    `SELECT b.*, p.name AS persona_name, s.code AS scene_code, s.name AS scene_name
     FROM bindings b JOIN personas p ON p.id = b.persona_id JOIN scenes s ON s.id = b.scene_id
     WHERE b.device_id = ? ORDER BY b.version DESC LIMIT 1`, deviceId
  );
}

function deviceState(deviceId) {
  return db.get('SELECT * FROM device_state WHERE device_id = ?', deviceId) || {};
}

function alertVisible(alert, state) {
  const st = state || {};
  if (!alert) return false;
  if (alert.type === 'low_battery' && (st.charging || Number(st.battery) > 20)) return false;
  if (alert.type === 'device_offline' && st.online) return false;
  return true;
}

function maskSn(sn) {
  const s = String(sn || '');
  if (s.length <= 8) return s;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function deviceView(d, relation) {
  const st = deviceState(d.id);
  const b = latestBinding(d.id);
  return {
    id: d.id,
    sn: maskSn(d.sn),
    name: d.name,
    model: d.model || 'Alpha Mini',
    protocol: d.protocol || 'mini',
    relation: relation || '',
    virtualRole: relation === 'staff' ? '服务站' : relation === 'visitor' ? '访客' : relation === 'family' ? '家人' : '主人',
    activationStatus: d.activation_status || 'active',
    ownerType: d.owner_type || 'none',
    disabledReason: d.disabled_reason || '',
    lostAt: d.lost_at || null,
    online: !!st.online,
    sdkOnline: !!st.sdk_online,
    companionOnline: !!st.companion_online,
    battery: st.battery === null || st.battery === undefined ? null : Number(st.battery),
    charging: !!st.charging,
    firmware: st.firmware || '',
    statusText: st.online ? (st.companion_online ? '伴侣在线' : (st.status_text || '在线')) : (st.status_text || '离线'),
    lastSeen: st.last_seen || null,
    persona: b ? { name: b.persona_name } : null,
    scene: b ? { code: b.scene_code, name: b.scene_name } : null,
    bindingVersion: b ? b.version : 0,
    wifi: wifi.summary(d.id),
  };
}

function memberRow(userId, deviceId) {
  const row = db.get('SELECT * FROM app_device_members WHERE user_id = ? AND device_id = ?', userId, deviceId);
  if (!row) return null;
  if (row.expires_at && row.expires_at <= now()) return null;
  return row;
}

function isStaffUser(user, deviceOrRelation) {
  if (!user || user.role !== 'staff' || !user.org_id) return false;
  if (deviceOrRelation === undefined || deviceOrRelation === null) return true;
  if (typeof deviceOrRelation === 'string') return deviceOrRelation === 'staff';
  const relation = deviceOrRelation.relation || (deviceOrRelation.access && deviceOrRelation.access.relation) || '';
  if (relation && relation !== 'staff') return false;
  const device = deviceOrRelation.device || deviceOrRelation;
  if (device && device.org_id !== undefined && device.org_id !== null) return Number(device.org_id) === Number(user.org_id);
  return relation === 'staff';
}

const STAFF_ONLY_BODY = { ok: false, code: 'staff_only', error: '仅服务站顾问可使用此功能' };
function staffOnly(res) { json(res, 403, Object.assign({}, STAFF_ONLY_BODY)); }
const WIFI_PERMISSION_DENIED_BODY = { ok: false, code: 'wifi_permission_denied', error: '仅设备主人或服务站顾问可配置网络' };
function wifiPermissionDenied(res) { json(res, 403, Object.assign({}, WIFI_PERMISSION_DENIED_BODY)); }
function canConfigureWifi(user, device, access) {
  if (!device || !access) return false;
  if (access.relation === 'owner') return true;
  return isStaffUser(user, { device, relation: access.relation });
}
function wifiCompanionError(r, label) {
  const d = (r && r.data) || {};
  const up = Number(r && r.status) || 0;
  const dc = String(d.code || '');
  const msg = String(d.error || d.message || `${label}失败`).slice(0, 300);
  if (dc === 'companion_timeout' || up === 504) return { status: 504, code: 'wifi_timeout', error: `${label}超时，请稍后重试` };
  if (dc === 'companion_offline' || (!r.ok && up === 0)) return { status: 503, code: 'companion_unreachable', error: '机器人伴侣通道不可达，请稍后重试' };
  if (r && r.ok && d.ok === false) return { status: 409, code: dc || 'wifi_failed', error: msg };
  if (r && !r.ok && up >= 400 && up < 500) return { status: up, code: dc && dc !== 'companion_http' ? dc : 'wifi_failed', error: msg };
  if (r && !r.ok && up === 503 && dc !== 'companion_http') return { status: 503, code: 'companion_unreachable', error: '机器人伴侣通道不可达，请稍后重试' };
  return { status: 502, code: dc || 'wifi_failed', error: msg };
}
function isStaffConsolePath(pathname) {
  const p = String(pathname || '');
  return p === '/api/app/v1/jobs' || p.startsWith('/api/app/v1/jobs/')
    || p === '/api/app/v1/job-sessions' || p.startsWith('/api/app/v1/job-sessions/')
    || p === '/api/app/v1/job-approvals' || p.startsWith('/api/app/v1/job-approvals/')
    || p === '/api/app/v1/job-artifacts' || p.startsWith('/api/app/v1/job-artifacts/')
    || p === '/api/app/v1/job-shifts' || p.startsWith('/api/app/v1/job-shifts/')
    || p === '/api/app/v1/skill-market' || p.startsWith('/api/app/v1/skill-market/')
    || p === '/api/app/v1/handoffs' || p.startsWith('/api/app/v1/handoffs/')
    || p === '/api/app/v1/staff' || p.startsWith('/api/app/v1/staff/');
}

function accessOf(user, device) {
  if (!device || device.deleted) return null;
  if (isStaffUser(user, device)) return { relation: 'staff', expiresAt: null };
  const m = memberRow(user.id, device.id);
  if (m) return { relation: m.relation, expiresAt: m.expires_at || null };
  return null;
}

function visibleDevices(user) {
  const map = new Map();
  const memberships = db.all(
    `SELECT m.relation, m.expires_at, d.* FROM app_device_members m JOIN devices d ON d.id = m.device_id
     WHERE m.user_id = ? AND d.deleted = 0 AND (m.expires_at IS NULL OR m.expires_at > ?)
     ORDER BY d.id`, user.id, now()
  );
  for (const row of memberships) map.set(row.id, { device: row, relation: row.relation, expiresAt: row.expires_at || null });
  if (isStaffUser(user)) {
    const rows = db.all('SELECT * FROM devices WHERE deleted = 0 AND org_id = ? ORDER BY id', user.org_id);
    for (const d of rows) map.set(d.id, { device: d, relation: 'staff', expiresAt: null });
  }
  return [...map.values()];
}

function deviceById(user, id) {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(id));
  if (!d) return { error: { status: 404, body: { ok: false, error: '设备不存在' } } };
  const access = accessOf(user, d);
  if (!access) return { error: { status: 403, body: { ok: false, error: '未绑定该设备' } } };
  return { device: d, access };
}

const limits = new Map();
function rateLimit(key, max, windowMs) {
  const t = now();
  let item = limits.get(key);
  if (!item || t - item.start > windowMs) {
    item = { start: t, count: 0 };
    limits.set(key, item);
  }
  item.count += 1;
  return item.count <= max;
}

function cleanLimits() {
  const t = now();
  for (const [key, item] of limits) if (t - item.start > 10 * 60 * 1000) limits.delete(key);
}

function newCodeValue() {
  for (let i = 0; i < 20; i += 1) {
    const code = String(Math.floor(Math.random() * 1000000)).padStart(6, '0');
    const exists = db.get('SELECT id FROM app_bind_codes WHERE code = ?', code);
    if (!exists) return code;
  }
  throw new Error('绑定码生成失败，请重试');
}

function issueCode(device, opts = {}, actor = {}) {
  const relation = ['owner', 'family', 'visitor'].includes(opts.relation) ? opts.relation : 'owner';
  const purpose = opts.purpose === 'activation' ? 'activation' : 'invite';
  const ttl = clampInt(opts.ttlSeconds, 60, 7 * 24 * 3600, CODE_TTL_DEFAULT);
  const code = newCodeValue();
  const expiresAt = now() + ttl * 1000;
  const r = db.run(
    `INSERT INTO app_bind_codes (code, device_id, org_id, purpose, created_by, created_by_name, advisor_user_id, relation, ttl_seconds, expires_at, note, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    code, device.id, device.org_id || null, purpose, String(actor.id || ''), String(actor.name || '系统'),
    actor.advisorUserId ? Number(actor.advisorUserId) : null, relation, ttl, expiresAt, String(opts.note || '').slice(0, 120), now()
  );
  return {
    id: Number(r.lastInsertRowid), code, purpose, relation, ttlSeconds: ttl, expiresAt,
    deviceId: device.id, deviceName: device.name,
  };
}

function appUserById(id) {
  return db.get('SELECT * FROM app_users WHERE id = ?', Number(id));
}

function listAppUsers({ q = '', deviceId = 0, orgId = null, orgIds = null } = {}) {
  const like = `%${String(q).trim()}%`;
  const org = orgId ? Number(orgId) : null;
  const ids = Array.isArray(orgIds) && orgIds.length ? orgIds.map(Number) : null;
  const orgFilter = ids
    ? `EXISTS (
         SELECT 1 FROM app_device_members m JOIN devices d ON d.id = m.device_id
         WHERE m.user_id = u.id AND d.org_id IN (${ids.join(',')}) AND d.deleted = 0
       )`
    : '1=1';
  const rows = db.all(
    `SELECT u.*,
       (SELECT COUNT(*) FROM app_device_members m WHERE m.user_id = u.id AND (m.expires_at IS NULL OR m.expires_at > ?)) AS device_count,
       (SELECT COUNT(*) FROM app_sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS session_count
     FROM app_users u
     WHERE (? = '' OR u.nickname LIKE ? OR u.openid LIKE ? OR u.phone LIKE ? OR u.login_name LIKE ?)
       AND (${orgFilter})
       AND (? IS NULL OR EXISTS (
         SELECT 1 FROM app_device_members m JOIN devices d ON d.id = m.device_id
         WHERE m.user_id = u.id AND d.org_id = ? AND d.deleted = 0
       ))
     ORDER BY u.id DESC LIMIT 200`,
    now(), now(), String(q || ''), like, like, like, like, org, org
  );
  return rows.map((u) => ({
    ...publicUser(u),
    deviceCount: u.device_count,
    sessionCount: u.session_count,
    lastLogin: u.last_login || null,
    openidTail: String(u.openid || '').slice(-6),
    devices: deviceId ? db.all(
      `SELECT d.id, d.name, m.relation, m.expires_at FROM app_device_members m JOIN devices d ON d.id = m.device_id
       WHERE m.user_id = ? AND m.device_id = ?`, u.id, Number(deviceId)
    ) : undefined,
  }));
}

function updateAppUser(id, patch = {}, actor = 'admin') {
  const row = appUserById(id);
  if (!row) return null;
  const role = ['owner', 'staff'].includes(patch.role) ? patch.role : row.role;
  const status = ['active', 'disabled'].includes(patch.status) ? patch.status : row.status;
  const orgId = patch.orgId === undefined ? row.org_id : (patch.orgId ? Number(patch.orgId) : null);
  const nickname = patch.nickname === undefined ? row.nickname : String(patch.nickname).slice(0, 40);
  const statusChanged = status !== row.status;
  const reason = patch.statusReason === undefined ? (row.status_reason || '') : String(patch.statusReason || '').slice(0, 200);
  const changedBy = statusChanged ? String(actor || 'admin').slice(0, 80) : (row.status_changed_by || '');
  const changedAt = statusChanged ? now() : (row.status_changed_at || null);
  db.run('UPDATE app_users SET role = ?, status = ?, org_id = ?, nickname = ?, status_reason = ?, status_changed_by = ?, status_changed_at = ? WHERE id = ?',
    role, status, orgId, nickname, reason, changedBy, changedAt, row.id);
  if (patch.clearDeletionRequest) {
    db.run("UPDATE app_users SET deletion_requested_at = NULL, deletion_reason = '' WHERE id = ?", row.id);
  }
  if (status === 'disabled') db.run('DELETE FROM app_sessions WHERE user_id = ?', row.id);
  return publicUser(appUserById(row.id));
}

function appUserDetail(id) {
  const row = appUserById(id);
  if (!row) return null;
  const sessions = db.all(
    'SELECT id, ip, ua, auth_method, created_at, expires_at FROM app_sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC',
    row.id, now()
  ).map((s) => ({
    id: s.id, ip: s.ip || '', ua: String(s.ua || '').slice(0, 180),
    authMethod: s.auth_method || 'wechat',
    authMethodLabel: s.auth_method === 'password' ? '账号密码' : '微信',
    createdAt: s.created_at, expiresAt: s.expires_at,
  }));
  const devices = db.all(
    `SELECT d.id, d.name, d.sn, m.relation, m.expires_at, m.created_at,
       ds.online, ds.updated_at AS state_updated_at
     FROM app_device_members m JOIN devices d ON d.id = m.device_id
     LEFT JOIN device_state ds ON ds.device_id = d.id
     WHERE m.user_id = ? AND d.deleted = 0 ORDER BY m.id`,
    row.id
  );
  const codes = db.all(
    `SELECT c.*, d.name AS device_name FROM app_bind_codes c LEFT JOIN devices d ON d.id = c.device_id
     WHERE c.used_by = ? OR c.created_by = ? ORDER BY c.id DESC LIMIT 50`,
    row.id, String(row.id)
  ).map((c) => ({
    id: c.id, code: c.status === 'active' && c.expires_at > now() ? c.code : '******',
    relation: c.relation, purpose: c.purpose, status: c.status, deviceName: c.device_name || `#${c.device_id}`,
    createdAt: c.created_at, expiresAt: c.expires_at, usedAt: c.used_at || null, createdByName: c.created_by_name || '',
  }));
  const audit = db.all(
    `SELECT id, actor_name, action, target, detail, ip, ts, app_user_id FROM audit_logs
     WHERE app_user_id = ? OR target = ? OR (actor_name = ? AND action LIKE 'app.%')
     ORDER BY id DESC LIMIT 30`,
    row.id, String(row.id), `app:${row.nickname || row.id}`
  ).map((a) => ({
    id: a.id, actorName: a.actor_name, action: a.action, target: a.target,
    detail: parseJson(a.detail, {}), ip: a.ip || '', ts: a.ts,
  }));
  const events = db.all(
    'SELECT id, type, payload, created_at FROM app_events WHERE app_user_id = ? ORDER BY id DESC LIMIT 20',
    row.id
  ).map((e) => ({ id: e.id, type: e.type, payload: parseJson(e.payload, {}), createdAt: e.created_at }));
  return {
    user: Object.assign({}, publicUser(row), {
      deviceCount: devices.length, sessionCount: sessions.length, lastLogin: row.last_login || null,
      openidTail: String(row.openid || '').slice(-6),
    }),
    sessions, devices, codes, audit, events,
  };
}

function adminResetPassword(id, actor = 'admin') {
  const row = appUserById(id);
  if (!row) return { error: '用户不存在' };
  let loginName = row.login_name || '';
  if (!loginName) {
    for (let i = 0; i < 20; i += 1) {
      const candidate = `yb_${row.id}_${crypto.randomBytes(2).toString('hex')}`;
      if (!db.get('SELECT id FROM app_users WHERE login_name = ?', candidate)) { loginName = candidate; break; }
    }
  }
  if (!loginName) return { error: '无法生成登录账号' };
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const chars = letters + digits;
  let temp = '';
  for (let i = 0; i < 8; i += 1) temp += chars[crypto.randomInt(0, chars.length)];
  temp = letters[crypto.randomInt(0, letters.length)] + temp + digits[crypto.randomInt(0, digits.length)];
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(temp, salt, 64).toString('hex');
  db.run('UPDATE app_users SET login_name = ?, password_hash = ?, password_salt = ?, password_updated_at = ?, must_change_password = 1 WHERE id = ?',
    loginName, hash, salt, now(), row.id);
  const removed = db.run('DELETE FROM app_sessions WHERE user_id = ?', row.id);
  return { user: publicUser(appUserById(row.id)), loginName, tempPassword: temp, revokedSessions: Number(removed.changes), actor };
}

function codeView(row) {
  return {
    id: row.id,
    code: row.status === 'active' && row.expires_at > now() ? row.code : '******',
    purpose: row.purpose || 'invite',
    relation: row.relation,
    status: row.status,
    expiresAt: row.expires_at,
    ttlSeconds: row.ttl_seconds,
    deviceId: row.device_id,
    deviceName: row.device_name || '',
    createdByName: row.created_by_name || '',
    usedAt: row.used_at || null,
    note: row.note || '',
    createdAt: row.created_at,
  };
}

function listCodes({ deviceId = 0, limit = 50 } = {}) {
  const rows = db.all(
    `SELECT c.*, d.name AS device_name FROM app_bind_codes c LEFT JOIN devices d ON d.id = c.device_id
     WHERE (? = 0 OR c.device_id = ?) ORDER BY c.id DESC LIMIT ?`,
    Number(deviceId) || 0, Number(deviceId) || 0, clampInt(limit, 1, 200, 50)
  );
  return rows.map(codeView);
}

function revokeCode(id) {
  const row = db.get('SELECT * FROM app_bind_codes WHERE id = ?', Number(id));
  if (!row) return false;
  if (row.status === 'active') db.run("UPDATE app_bind_codes SET status = 'revoked' WHERE id = ?", row.id);
  return true;
}

async function wxCode2Session(code) {
  const appid = process.env.WX_APPID || db.kvGet('wxAppId', '');
  const secret = process.env.WX_SECRET || '';
  if (!appid || !secret) return { dev: true };
  if (process.env.ALLOW_DEV_LOGIN === '1') return { dev: true };
  const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
  url.searchParams.set('appid', appid);
  url.searchParams.set('secret', secret);
  url.searchParams.set('js_code', code);
  url.searchParams.set('grant_type', 'authorization_code');
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  const data = await res.json();
  if (data.errcode) throw new Error(`微信登录失败：${data.errmsg || data.errcode}`);
  return { dev: false, openid: data.openid, unionid: data.unionid || '' };
}

function wxConfigured() {
  const appid = process.env.WX_APPID || db.kvGet('wxAppId', '');
  const secret = process.env.WX_SECRET || '';
  return !!(appid && secret) && process.env.ALLOW_DEV_LOGIN !== '1';
}

async function login(req, res) {
  const body = await readBody(req);
  const code = String(body.code || '').trim();
  const devOpenid = String(body.devOpenid || '').trim();
  let openid = '';
  let unionid = '';
  let devMode = false;
  if (devOpenid) {
    if (wxConfigured()) {
      json(res, 401, { ok: false, error: '请使用微信登录' });
      return;
    }
    devMode = true;
    openid = `dev_${sha256(devOpenid).slice(0, 24)}`;
  } else if (code) {
    const session = await wxCode2Session(code);
    devMode = !!session.dev;
    openid = session.dev ? `dev_${sha256(code).slice(0, 24)}` : session.openid;
    unionid = session.unionid || '';
  } else {
    json(res, 400, { ok: false, error: '缺少登录凭证 code' });
    return;
  }
  if (!openid) { json(res, 401, { ok: false, error: '微信登录未返回 openid' }); return; }

  let user = db.get('SELECT * FROM app_users WHERE openid = ?', openid);
  if (!user) {
    const nickname = String(body.nickname || '').trim().slice(0, 40) || '微信用户';
    const r = db.run(
      'INSERT INTO app_users (openid, unionid, nickname, avatar, role, status, consent_at, created_at) VALUES (?,?,?,?,?,?,?,?)',
      openid, unionid, nickname, String(body.avatar || '').slice(0, 500), 'owner', 'active',
      body.consent ? now() : null, now()
    );
    user = appUserById(Number(r.lastInsertRowid));
  } else {
    const nickname = String(body.nickname || '').trim().slice(0, 40);
    const avatar = String(body.avatar || '').slice(0, 500);
    if (nickname || avatar || body.consent) {
      db.run('UPDATE app_users SET nickname = ?, avatar = ?, consent_at = COALESCE(consent_at, ?) WHERE id = ?',
        nickname || user.nickname, avatar || user.avatar, body.consent ? now() : null, user.id);
    }
  }
  if (user.status !== 'active') { json(res, 403, { ok: false, error: '账号已停用，请联系服务站' }); return; }

  const session = issueSession(user, req, 'wechat');
  const token = session.token;
  const expiresAt = session.expiresAt;
  const fresh = appUserById(user.id);
  auditApp(fresh, 'app.login', openid.slice(-8), { devMode }, req);
  json(res, 200, {
    ok: true,
    token,
    expiresAt,
    devMode,
    user: publicUser(fresh),
    devices: visibleDevices(fresh).map((x) => deviceView(x.device, x.relation)),
  });
}

const previewCache = new Map();
async function previewableFor(device) {
  const cached = previewCache.get(device.id);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.set;
  const set = new Set();
  try {
    const cfg = config.get();
    const port = Number(cfg.companionPort) || 8081;
    const token = cfg.companionToken || '';
    const url = `http://${device.ip}:${port}/api/library?type=express&t=${encodeURIComponent(token)}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (r.ok) {
      const list = await r.json();
      for (const x of list || []) {
        const p = String(x.file_path || '').toLowerCase();
        if (p.endsWith('.gif') || p.endsWith('.png')) {
          const id = String(x.express_id || x.expression_id || x.id || '');
          if (id) set.add(id);
        }
      }
    }
  } catch { /* offline: no previews */ }
  previewCache.set(device.id, { at: Date.now(), set });
  return set;
}

const EXPR_DIR = path.join(config.DATA_DIR, 'expressions');
try { fs.mkdirSync(EXPR_DIR, { recursive: true }); } catch { /* ignore */ }

async function serveExpressionAsset(req, res, url) {
  const m = /^\/api\/app\/v1\/expression-assets\/([A-Za-z0-9_.-]{1,80})$/.exec(url.pathname);
  if (!m) { json(res, 404, { ok: false, error: 'not found' }); return; }
  const id = decodeURIComponent(m[1]);
  const deviceId = Number(url.searchParams.get('deviceId') || 0);
  const device = deviceId
    ? db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', deviceId)
    : db.get('SELECT * FROM devices WHERE deleted = 0 ORDER BY id LIMIT 1');
  if (!device) { json(res, 404, { ok: false, error: '设备不存在' }); return; }
  const base = path.join(EXPR_DIR, `${device.id}-${id}`);
  for (const ext of ['gif', 'png']) {
    const file = `${base}.${ext}`;
    if (fs.existsSync(file)) {
      const data = fs.readFileSync(file);
      res.writeHead(200, { 'Content-Type': ext === 'png' ? 'image/png' : 'image/gif', 'Cache-Control': 'public, max-age=86400', 'Access-Control-Allow-Origin': '*' });
      res.end(data);
      return;
    }
  }
  const cfg = config.get();
  const port = Number(cfg.companionPort) || 8081;
  const token = cfg.companionToken || '';
  const target = `http://${device.ip}:${port}/api/library/file?id=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`;
  try {
    const r = await fetch(target, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) { json(res, 404, { ok: false, error: '资源不可用' }); return; }
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length) { json(res, 404, { ok: false, error: '资源为空' }); return; }
    let ext = '';
    if (buf.length > 6 && buf.slice(0, 3).toString('ascii') === 'GIF') ext = 'gif';
    else if (buf.length > 8 && buf.slice(1, 4).toString('ascii') === 'PNG') ext = 'png';
    if (!ext) { json(res, 404, { ok: false, error: '暂无位图预览' }); return; }
    const file = `${base}.${ext}`;
    try { fs.writeFileSync(file, buf); } catch { /* ignore cache error */ }
    res.writeHead(200, { 'Content-Type': ext === 'png' ? 'image/png' : 'image/gif', 'Cache-Control': 'public, max-age=86400', 'Access-Control-Allow-Origin': '*' });
    res.end(buf);
  } catch (e) {
    json(res, 404, { ok: false, error: e.message });
  }
}

async function appProgramList(user, device) {
  const orgId = device && device.org_id ? device.org_id : 0;
  const all = performance.listPrograms().filter((p) => contentMarket.canUseProgram(p.code, orgId));
  const visible = isStaffUser(user) ? all : all.filter((p) => (p.audiences || []).includes('c'));
  const downloads = device ? performance.listDownloads(user.id, device.id) : [];
  const allowedDownloads = downloads.filter((p) => (isStaffUser(user) || (p.audiences || []).includes('c'))
    && contentMarket.canUseProgram(p.code, orgId));
  const byCode = new Map(visible.map((p) => [p.code, p]));
  const downloadedCodes = new Set(allowedDownloads.map((p) => p.code));
  for (const p of allowedDownloads) {
    if (!byCode.has(p.code)) byCode.set(p.code, p);
  }
  if (device) { try { await performance.refreshAudioAvailability(device); } catch { /* best effort */ } }
  const programs = Array.from(byCode.values()).map((p) => Object.assign({}, p, {
    eligibility: device ? performance.eligibility(p, device) : null,
    downloaded: downloadedCodes.has(p.code),
  }));
  return { programs, downloads: allowedDownloads, downloadedCodes: Array.from(downloadedCodes) };
}

function localDateStr(d = new Date()) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

function daysUntilAnniversary(item) {
  const today = new Date();
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  let next = new Date(base.getFullYear(), Number(item.month) - 1, Number(item.day));
  if (next < base) next = new Date(base.getFullYear() + 1, Number(item.month) - 1, Number(item.day));
  const days = Math.round((next - base) / 86400000);
  return Object.assign({}, item, {
    days,
    daysText: days === 0 ? '今天' : days === 1 ? '明天' : `${days} 天后`,
    dateText: `${item.month} 月 ${item.day} 日`,
  });
}

function overviewOf(user, device, relation, devices) {
  const deviceIds = devices.map((x) => x.device.id);
  const canManageMembers = relation === 'owner' || relation === 'staff' || isStaffUser(user);
  const members = device && canManageMembers ? db.all(
    `SELECT m.relation, u.id, u.nickname, u.avatar FROM app_device_members m
     JOIN app_users u ON u.id = m.user_id
     WHERE m.device_id = ? AND m.user_id <> ? AND (m.expires_at IS NULL OR m.expires_at > ?)
     ORDER BY CASE m.relation WHEN 'owner' THEN 0 WHEN 'family' THEN 1 WHEN 'visitor' THEN 2 ELSE 3 END, m.id`,
    device.id, user.id, now()
  ) : [];
  const today = localDateStr();
  const appointments = db.all(
    "SELECT * FROM service_appointments WHERE app_user_id = ? AND status IN ('booked','confirmed') AND date >= ? ORDER BY date, slot",
    user.id, today
  ).filter((a) => deviceIds.includes(a.device_id));
  const appointmentRows = appointments.slice(0, 3).map((a) => {
    const win = a.window_id ? db.get('SELECT name FROM service_windows WHERE id = ?', a.window_id) : null;
    const dev = devices.find((x) => x.device.id === a.device_id);
    const type = serviceDesk.TYPES[a.service_type] || serviceDesk.TYPES.other;
    return {
      id: a.id, code: a.code, date: a.date, slot: a.slot, status: a.status,
      serviceType: a.service_type, serviceLabel: type.label, windowName: win ? win.name : '',
      deviceId: a.device_id, deviceName: dev ? dev.device.name : `#${a.device_id}`,
    };
  });
  const activeTicketRow = device ? serviceDesk.activeFor(device.id, user.id) : null;
  const activeTicket = activeTicketRow ? serviceDesk.ticketDto(activeTicketRow) : null;
  const doneRow = device ? db.get(
    "SELECT * FROM service_tickets WHERE device_id = ? AND app_user_id = ? AND status = 'done' ORDER BY done_at DESC LIMIT 1",
    device.id, user.id
  ) : null;
  const lastService = doneRow ? serviceDesk.ticketDto(doneRow) : null;
  const lastReview = doneRow ? db.get('SELECT * FROM service_reviews WHERE ticket_id = ? AND app_user_id = ? ORDER BY id DESC LIMIT 1', doneRow.id, user.id) : null;
  if (lastService) {
    lastService.reviewed = !!lastReview;
    lastService.review = lastReview ? {
      rating: lastReview.rating, tags: parseJson(lastReview.tags, []), comment: lastReview.comment || '', createdAt: lastReview.created_at,
    } : null;
  }

  const messages = device ? family.listMessages(device.id, 20) : [];
  const messageCount = device ? db.get('SELECT COUNT(*) AS c FROM family_messages WHERE device_id = ?', device.id).c : 0;
  const pendingMessages = device ? db.get(
    "SELECT COUNT(*) AS c FROM family_messages WHERE device_id = ? AND status = 'pending'", device.id
  ).c : 0;
  const anniversaryList = device ? anniversaries.list(device.id).map(daysUntilAnniversary).sort((a, b) => a.days - b.days) : [];
  const rituals = device ? performance.listSchedules({ deviceId: device.id }).filter((x) => RITUAL_CODES.has(x.programCode)) : [];
  const nextRitual = rituals.filter((x) => x.enabled).sort((a, b) => String(a.timeOfDay).localeCompare(String(b.timeOfDay)))[0] || null;
  const downloads = device ? performance.listDownloads(user.id, device.id) : [];
  const memories = deviceIds.length
    ? Number(db.get(
      `SELECT COUNT(*) AS c FROM memory_items WHERE valid_to IS NULL AND device_id IN (${deviceIds.map(() => '?').join(',')})`,
      ...deviceIds
    ).c) || 0
    : 0;
  const reviews = db.get('SELECT COUNT(*) AS c FROM service_reviews WHERE app_user_id = ?', user.id).c;
  const alerts = deviceIds.length ? db.all(
    'SELECT type, device_id FROM alerts WHERE status = ? AND device_id IN (' + deviceIds.map(() => '?').join(',') + ')',
    'open', ...deviceIds
  ).filter((a) => alertVisible(a, deviceState(a.device_id))).length : 0;

  let staff = null;
  if (isStaffUser(user)) {
    const org = db.get('SELECT id, name FROM orgs WHERE id = ?', user.org_id);
    const orgDevices = db.all('SELECT id, name FROM devices WHERE deleted = 0 AND org_id = ?', user.org_id);
    const ids = orgDevices.map((x) => x.id);
    const marks = ids.map(() => '?').join(',') || 'NULL';
    const waitingTickets = ids.length ? db.get(
      `SELECT COUNT(*) AS c FROM service_tickets WHERE status IN ('waiting','called','serving') AND device_id IN (${marks})`, ...ids
    ).c : 0;
    const openAlerts = ids.length ? db.all(
      `SELECT type, device_id FROM alerts WHERE status = 'open' AND device_id IN (${marks})`, ...ids
    ).filter((a) => alertVisible(a, deviceState(a.device_id))).length : 0;
    const pendingHandoffs = ids.length ? db.get(
      `SELECT COUNT(*) AS c FROM handoffs WHERE status = 'pending' AND device_id IN (${marks})`, ...ids
    ).c : 0;
    staff = {
      orgName: org ? org.name : '服务站',
      totalDevices: orgDevices.length,
      onlineDevices: orgDevices.filter((d) => !!deviceState(d.id).online).length,
      waitingTickets, openAlerts, pendingHandoffs,
    };
  }

  const familyMessages = messages.slice(0, 3).map((m) => ({
    id: m.id, fromName: m.fromName, text: m.text || (m.hasAudio ? '[语音留言]' : ''), createdAt: m.createdAt,
    hasAudio: m.hasAudio, parentName: m.parentName || '', status: m.status,
  }));
  const downloadRows = downloads.slice(0, 3).map((p) => ({
    code: p.code, name: p.name, category: p.category, durationMs: p.durationMs,
  }));

  return {
    user: Object.assign({}, publicUser(user), { memberSince: user.created_at, lastLogin: user.last_login || null }),
    devices: devices.map((x) => deviceView(x.device, x.relation)),
    current: device ? deviceView(device, relation) : null,
    relation,
    capabilities: {
      canControl: relation !== 'visitor',
      canFamily: ['owner', 'family'].includes(relation),
      canInvite: canManageMembers,
      isStaff: isStaffUser(user),
      canStaffConsole: isStaffUser(user),
    },
    stats: {
      devices: devices.length,
      family: members.length,
      memories,
      alerts,
      appointments: appointments.length,
      activeTickets: activeTicket ? 1 : 0,
      messages: messageCount,
      pendingMessages,
      downloads: downloads.length,
      anniversaries: anniversaryList.length,
      rituals: rituals.filter((x) => x.enabled).length,
      reviews,
    },
    service: {
      appointments: appointmentRows,
      nextAppointment: appointmentRows[0] || null,
      activeTicket,
      lastService,
    },
    family: {
      members: members.slice(0, 5),
      messages: familyMessages,
      nextAnniversary: anniversaryList[0] || null,
      nextRitual,
      downloads: downloadRows,
    },
    staff,
  };
}

function jobSessionAccess(user, id, write = false) {
  if (!isStaffUser(user)) return { status: 403, body: Object.assign({}, STAFF_ONLY_BODY) };
  const session = db.get('SELECT * FROM job_sessions WHERE id = ?', String(id || ''));
  if (!session) return { status: 404, body: { ok: false, code: 'session_not_found', error: '会话不存在' } };
  const resolved = deviceById(user, session.device_id);
  if (resolved.error) {
    if (resolved.error.status === 403) return { status: 403, body: Object.assign({}, STAFF_ONLY_BODY) };
    return resolved.error;
  }
  if (!isStaffUser(user, { device: resolved.device, relation: resolved.access && resolved.access.relation })) {
    return { status: 403, body: Object.assign({}, STAFF_ONLY_BODY) };
  }
  return { session, resolved };
}

function maskReviewComment(text) {
  return String(text || '')
    .replace(/(?:\+?86[- ]?)?1[3-9]\d{9}/g, (m) => {
      const digits = m.replace(/\D/g, '').slice(-11);
      return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
    })
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function staffHomePayload(user) {
  const orgId = user.org_id ? Number(user.org_id) : 0;
  const orgRow = orgId ? db.get('SELECT id, name FROM orgs WHERE id = ?', orgId) : null;
  const nowDate = new Date();
  const pad2 = (n) => String(n).padStart(2, '0');
  const date = `${nowDate.getFullYear()}-${pad2(nowDate.getMonth() + 1)}-${pad2(nowDate.getDate())}`;
  const hour = nowDate.getHours();
  const greeting = hour < 11 ? '早上好' : hour < 18 ? '下午好' : '晚上好';
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const deviceRows = orgId ? db.all('SELECT * FROM devices WHERE deleted = 0 AND org_id = ? ORDER BY id', orgId) : [];
  const ids = deviceRows.map((d) => d.id);
  const deviceSet = new Set(ids);
  const ph = ids.length ? ids.map(() => '?').join(',') : '0';

  const openSessionRows = ids.length ? db.all(
    `SELECT s.*, j.code AS job_code, j.name AS job_name, d.name AS device_name
     FROM job_sessions s LEFT JOIN job_definitions j ON j.id = s.job_id LEFT JOIN devices d ON d.id = s.device_id
     WHERE s.device_id IN (${ph}) AND s.status IN ('created','planning','running','waiting_approval','paused')
     ORDER BY COALESCE(s.last_heartbeat_at, s.started_at) DESC, s.started_at DESC`, ...ids
  ) : [];
  const activeSessions = openSessionRows.map((row) => {
    const steps = db.all('SELECT seq, status FROM job_steps WHERE session_id = ? ORDER BY seq', row.id);
    const plan = parseJson(row.plan_json, {});
    const planSteps = Array.isArray(plan.steps) ? plan.steps.length : 0;
    const totalSteps = Math.max(planSteps, steps.length);
    const done = steps.filter((s) => s.status === 'done').length;
    const running = steps.find((s) => s.status === 'running');
    const currentStep = totalSteps
      ? Math.min(totalSteps, running ? (Number(running.seq) || done + 1) : Math.min(totalSteps, done + 1))
      : 0;
    return {
      id: row.id,
      jobCode: row.job_code || '',
      jobName: row.job_name || '',
      deviceId: row.device_id,
      deviceName: row.device_name || '',
      status: row.status,
      currentStep,
      totalSteps,
      startedAt: row.started_at || null,
      updatedAt: row.last_heartbeat_at || row.started_at || null,
    };
  });
  const currentByDevice = new Map();
  for (const s of activeSessions) {
    if (!currentByDevice.has(s.deviceId)) {
      currentByDevice.set(s.deviceId, {
        id: s.id, jobCode: s.jobCode, jobName: s.jobName, status: s.status,
        currentStep: s.currentStep, totalSteps: s.totalSteps,
      });
    }
  }

  const devices = deviceRows.map((d) => {
    const v = deviceView(d, 'staff');
    const currentSession = currentByDevice.get(d.id);
    return Object.assign({
      id: v.id, name: v.name, sn: v.sn, online: v.online,
      battery: v.battery, charging: v.charging, relation: 'staff',
    }, currentSession ? { currentSession } : {});
  });

  const queueAll = orgId
    ? serviceDesk.listTickets({ orgIds: [orgId], limit: 200 }).filter((t) => deviceSet.has(t.deviceId) && ['waiting', 'called', 'serving'].includes(t.status))
    : [];
  const tickets = queueAll.map((t) => ({
    id: t.id, ticketNo: t.ticketNo, serviceLabel: t.serviceLabel, status: t.status,
    deviceName: t.deviceName, position: t.position, createdAt: t.createdAt,
  }));

  const apptRows = orgId ? appointments.listAppointments({ orgIds: [orgId], date }) : [];
  const windowNames = new Map();
  for (const w of (orgId ? appointments.listWindows({ orgIds: [orgId] }) : [])) windowNames.set(w.id, w.name);
  const todayAppointments = apptRows.filter((a) => deviceSet.has(a.deviceId)).map((a) => ({
    id: a.id, code: a.code, deviceId: a.deviceId, deviceName: a.deviceName,
    name: a.name, phone: a.phone, serviceType: a.serviceType, serviceLabel: a.serviceLabel,
    date: a.date, slot: a.slot, time: a.slot, status: a.status,
    windowId: a.windowId, windowName: windowNames.get(a.windowId) || '',
    ticketId: a.ticketId, createdAt: a.createdAt, updatedAt: a.updatedAt,
  }));

  const alertRows = ids.length ? db.all(
    `SELECT a.*, d.name AS device_name FROM alerts a LEFT JOIN devices d ON d.id = a.device_id
     WHERE a.status = 'open' AND a.device_id IN (${ph}) ORDER BY a.created_at DESC`, ...ids
  ) : [];
  const openAlerts = alertRows.filter((a) => alertVisible(a, deviceState(a.device_id)));

  const handoffRows = ids.length ? db.all(
    `SELECT h.*, d.name AS device_name FROM handoffs h LEFT JOIN devices d ON d.id = h.device_id
     WHERE h.status = 'pending' AND h.device_id IN (${ph}) ORDER BY h.created_at DESC`, ...ids
  ) : [];

  const approvalRows = ids.length ? db.all(
    `SELECT a.*, s.device_id, j.name AS job_name, j.code AS job_code, d.name AS device_name
     FROM job_approvals a JOIN job_sessions s ON s.id = a.session_id
     LEFT JOIN job_definitions j ON j.id = s.job_id LEFT JOIN devices d ON d.id = s.device_id
     WHERE a.status = 'pending' AND s.device_id IN (${ph}) ORDER BY a.requested_at DESC`, ...ids
  ) : [];

  const reviewStat = orgId ? serviceDesk.reviewStats({ orgIds: [orgId], days: 7 }) : { count: 0, avg: 0, recent: [] };
  const recentReviews = (reviewStat.recent || []).filter((r) => deviceSet.has(r.deviceId)).slice(0, 5).map((r) => {
    const ticket = r.ticketId ? db.get('SELECT service_type FROM service_tickets WHERE id = ?', r.ticketId) : null;
    const serviceLabel = ticket ? ((serviceDesk.TYPES[ticket.service_type] || serviceDesk.TYPES.other).label) : '';
    return { id: r.id, rating: r.rating, comment: maskReviewComment(r.comment), serviceLabel, createdAt: r.createdAt };
  });

  const todaySchedules = orgId ? performance.listSchedules({ orgId, today: true }).filter((x) => deviceSet.has(x.deviceId)).map((x) => Object.assign({}, x, {
    statusText: { running: '演出中', blocked: '未开演', blocked_by_battery: '电量不足', error: '失败' }[x.lastStatus] || (x.lastStatus || '待执行'),
    timeText: x.timeOfDay,
  })) : [];

  const todayTurns = ids.length
    ? Number(db.get(`SELECT COUNT(*) AS c FROM turns WHERE ts >= ? AND device_id IN (${ph})`, todayStart.getTime(), ...ids).c) || 0
    : 0;
  const todayCompleted = ids.length
    ? Number(db.get(`SELECT COUNT(*) AS c FROM service_tickets WHERE status = 'done' AND created_at >= ? AND device_id IN (${ph})`, todayStart.getTime(), ...ids).c) || 0
    : 0;
  const activeBindCodes = ids.length
    ? Number(db.get(`SELECT COUNT(*) AS c FROM app_bind_codes WHERE status = 'active' AND expires_at > ? AND device_id IN (${ph})`, now(), ...ids).c) || 0
    : 0;

  return {
    org: orgRow ? { id: orgRow.id, name: orgRow.name } : null,
    staff: { id: user.id, nickname: user.nickname || '', role: 'staff', orgId: user.org_id || null },
    date,
    greeting,
    devices,
    kpis: {
      devicesTotal: devices.length,
      online: devices.filter((d) => d.online).length,
      waitingTickets: queueAll.filter((t) => t.status === 'waiting').length,
      calledTickets: queueAll.filter((t) => t.status === 'called').length,
      servingTickets: queueAll.filter((t) => t.status === 'serving').length,
      todayAppointments: todayAppointments.length,
      pendingApprovals: approvalRows.length,
      activeJobSessions: activeSessions.length,
      openAlerts: openAlerts.length,
      pendingHandoffs: handoffRows.length,
      todayTurns,
      todayCompleted,
      avgRating: reviewStat.count ? reviewStat.avg : null,
      reviewCount: reviewStat.count || 0,
      activeBindCodes,
    },
    lists: {
      todaySchedules,
      activeSessions,
      pendingApprovals: approvalRows.slice(0, 5).map((a) => ({
        id: a.id, title: a.title || '', risk: a.risk_level, riskLevel: a.risk_level,
        sessionId: a.session_id, jobName: a.job_name || '', jobCode: a.job_code || '',
        deviceName: a.device_name || '', createdAt: a.requested_at,
      })),
      tickets,
      alerts: openAlerts.slice(0, 5).map((a) => ({
        id: a.id, type: a.type, severity: a.severity, message: a.message,
        deviceName: a.device_name || '', createdAt: a.created_at,
      })),
      handoffs: handoffRows.slice(0, 5).map((h) => ({
        id: h.id, ticket: h.ticket || '', reason: h.reason || '', summary: h.summary || '',
        deviceName: h.device_name || '', createdAt: h.created_at,
      })),
      todayAppointments,
      recentReviews,
    },
  };
}

async function route(req, res, url, user) {
  const pathname = url.pathname.replace(/\/+$/, '') || '/api/app/v1';
  const method = req.method;

  if (pathname === '/api/app/v1/auth/login' && method === 'POST') return login(req, res);

  if (pathname === '/api/app/v1/auth/password/login' && method === 'POST') {
    const body = await readBody(req);
    const loginName = normalizeLoginName(body.loginName);
    const password = String(body.password || '');
    if (!validLoginName(loginName) || !password) {
      json(res, 400, { ok: false, error: '请输入登录账号和密码' });
      return;
    }
    if (!rateLimit(`pwlogin:${clientIp(req)}`, 20, 5 * 60 * 1000) || !rateLimit(`pwlogin:${loginName}`, 8, 5 * 60 * 1000)) {
      json(res, 429, { ok: false, error: '登录尝试过于频繁，请稍后再试' });
      return;
    }
    const account = db.get("SELECT * FROM app_users WHERE login_name = ? AND status = 'active'", loginName);
    if (!account || !passwordMatches(account, password)) {
      json(res, 401, { ok: false, error: '登录账号或密码不正确' });
      return;
    }
    const session = issueSession(account, req, 'password');
    auditApp(account, 'app.login.password', loginName, {}, req);
    json(res, 200, {
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt,
      method: 'password',
      user: publicUser(appUserById(account.id)),
      devices: visibleDevices(account).map((x) => deviceView(x.device, x.relation)),
    });
    return;
  }

  if (pathname === '/api/app/v1/auth/logout' && method === 'POST') {
    const token = tokenFrom(req);
    if (token) db.run('DELETE FROM app_sessions WHERE token_hash = ?', sha256(token));
    json(res, 200, { ok: true });
    return;
  }

  if (!user) { json(res, 401, { ok: false, error: '未登录或登录已过期' }); return; }

  if (isStaffConsolePath(pathname) && !isStaffUser(user)) {
    auditApp(user, 'app.staff_only.denied', pathname, { method }, req);
    staffOnly(res);
    return;
  }

  if (user.must_change_password) {
    const allowed = (pathname === '/api/app/v1/me' && method === 'GET')
      || (pathname === '/api/app/v1/auth/password' && method === 'POST')
      || (pathname === '/api/app/v1/auth/password/reset' && method === 'POST')
      || (pathname === '/api/app/v1/auth/sessions' && method === 'GET')
      || (pathname === '/api/app/v1/auth/sessions/logout-others' && method === 'POST')
      || (pathname === '/api/app/v1/auth/deletion-request' && method === 'POST')
      || /^\/api\/app\/v1\/auth\/sessions\/[A-Za-z0-9]{1,64}\/revoke$/.test(pathname);
    if (!allowed) {
      json(res, 428, { ok: false, code: 'password_change_required', error: '管理员已重置密码，请先设置新密码' });
      return;
    }
  }

  if (pathname === '/api/app/v1/auth/deletion-request' && method === 'POST') {
    const body = await readBody(req);
    const reason = String(body.reason || '').slice(0, 200);
    db.run('UPDATE app_users SET deletion_requested_at = ?, deletion_reason = ? WHERE id = ?', now(), reason, user.id);
    auditApp(user, 'app.deletion.request', String(user.id), { reason }, req);
    json(res, 200, { ok: true, user: publicUser(appUserById(user.id)) });
    return;
  }

  if (pathname === '/api/app/v1/auth/password' && method === 'POST') {
    const body = await readBody(req);
    const loginName = normalizeLoginName(body.loginName);
    const newPassword = String(body.newPassword || '');
    const currentPassword = String(body.currentPassword || '');
    if (!validLoginName(loginName)) { json(res, 400, { ok: false, error: '登录账号需为 4–24 位字母、数字、下划线或短横线' }); return; }
    const problem = passwordProblem(newPassword);
    if (problem) { json(res, 400, { ok: false, error: problem }); return; }
    if (user.password_hash && !passwordMatches(user, currentPassword)) {
      json(res, 400, { ok: false, error: '当前密码不正确' });
      return;
    }
    const conflict = db.get('SELECT id FROM app_users WHERE login_name = ? AND id <> ?', loginName, user.id);
    if (conflict) { json(res, 409, { ok: false, error: '该登录账号已被使用' }); return; }
    const salt = crypto.randomBytes(16).toString('hex');
    try {
      db.run('UPDATE app_users SET login_name = ?, password_hash = ?, password_salt = ?, password_updated_at = ?, must_change_password = 0 WHERE id = ?',
        loginName, passwordHash(newPassword, salt), salt, now(), user.id);
    } catch (e) {
      json(res, 409, { ok: false, error: '该登录账号已被使用' });
      return;
    }
    const revoked = db.run('DELETE FROM app_sessions WHERE user_id = ? AND id <> ?', user.id, user.sid);
    auditApp(user, 'app.password.set', loginName, { hadPassword: !!user.password_hash, revoked: Number(revoked.changes) }, req);
    json(res, 200, { ok: true, user: publicUser(appUserById(user.id)), revokedSessions: Number(revoked.changes) });
    return;
  }

  if (pathname === '/api/app/v1/auth/password/reset' && method === 'POST') {
    if (user.auth_method !== 'wechat') {
      json(res, 403, { ok: false, error: '请先用微信登录后再重置密码' });
      return;
    }
    const body = await readBody(req);
    const newPassword = String(body.newPassword || '');
    const loginName = normalizeLoginName(body.loginName || user.login_name);
    const problem = passwordProblem(newPassword);
    if (problem) { json(res, 400, { ok: false, error: problem }); return; }
    if (!validLoginName(loginName)) { json(res, 400, { ok: false, error: '登录账号需为 4–24 位字母、数字、下划线或短横线' }); return; }
    const conflict = db.get('SELECT id FROM app_users WHERE login_name = ? AND id <> ?', loginName, user.id);
    if (conflict) { json(res, 409, { ok: false, error: '该登录账号已被使用' }); return; }
    const salt = crypto.randomBytes(16).toString('hex');
    try {
      db.run('UPDATE app_users SET login_name = ?, password_hash = ?, password_salt = ?, password_updated_at = ?, must_change_password = 0 WHERE id = ?',
        loginName, passwordHash(newPassword, salt), salt, now(), user.id);
    } catch (e) {
      json(res, 409, { ok: false, error: '该登录账号已被使用' });
      return;
    }
    const revoked = db.run('DELETE FROM app_sessions WHERE user_id = ? AND id <> ?', user.id, user.sid);
    auditApp(user, 'app.password.reset', loginName, { via: 'wechat', revoked: Number(revoked.changes) }, req);
    json(res, 200, { ok: true, user: publicUser(appUserById(user.id)), revokedSessions: Number(revoked.changes) });
    return;
  }

  if (pathname === '/api/app/v1/auth/sessions' && method === 'GET') {
    const rows = db.all(
      'SELECT id, ip, ua, auth_method, created_at, expires_at FROM app_sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC',
      user.id, now()
    );
    json(res, 200, { ok: true, currentId: user.sid, sessions: rows.map((s) => sessionView(s, user.sid)) });
    return;
  }

  if (pathname === '/api/app/v1/auth/sessions/logout-others' && method === 'POST') {
    const r = db.run('DELETE FROM app_sessions WHERE user_id = ? AND id <> ?', user.id, user.sid);
    auditApp(user, 'app.sessions.logoutOthers', String(user.id), { removed: Number(r.changes) }, req);
    json(res, 200, { ok: true, removed: Number(r.changes) });
    return;
  }

  const sessionRevoke = /^\/api\/app\/v1\/auth\/sessions\/([A-Za-z0-9]{1,64})\/revoke$/.exec(pathname);
  if (sessionRevoke && method === 'POST') {
    const target = db.get('SELECT id FROM app_sessions WHERE id = ? AND user_id = ?', sessionRevoke[1], user.id);
    if (!target) { json(res, 404, { ok: false, error: '登录会话不存在' }); return; }
    db.run('DELETE FROM app_sessions WHERE id = ?', target.id);
    auditApp(user, 'app.session.revoke', target.id, { current: target.id === user.sid }, req);
    json(res, 200, { ok: true, current: target.id === user.sid });
    return;
  }

  if (pathname === '/api/app/v1/me' && method === 'GET') {
    const devices = visibleDevices(user);
    json(res, 200, {
      ok: true,
      user: publicUser(user),
      devices: devices.map((x) => deviceView(x.device, x.relation)),
      stats: {
        memories: devices.length
          ? Number(db.get(
            `SELECT COUNT(*) AS c FROM memory_items WHERE valid_to IS NULL AND device_id IN (${devices.map(() => '?').join(',')})`,
            ...devices.map((x) => x.device.id)
          ).c) || 0
          : 0,
        alerts: devices.length ? db.all(
          `SELECT a.type, a.device_id FROM alerts a WHERE a.status = 'open' AND a.device_id IN (${devices.map(() => '?').join(',')})`,
          ...devices.map((x) => x.device.id)
        ).filter((a) => alertVisible(a, deviceState(a.device_id))).length : 0,
      },
    });
    return;
  }

  if (pathname === '/api/app/v1/me/overview' && method === 'GET') {
    const visible = visibleDevices(user);
    const requested = Number(url.searchParams.get('deviceId') || 0);
    let device = null;
    let relation = '';
    if (requested) {
      const resolved = deviceById(user, requested);
      if (resolved.error) { json(res, resolved.error.status, resolved.error.body); return; }
      device = resolved.device;
      relation = resolved.access.relation;
    } else if (visible.length) {
      device = visible[0].device;
      relation = visible[0].relation;
    }
    const base = Object.assign({ ok: true }, overviewOf(user, device, relation, visible));
    const ids = visible.map((x) => x.device.id);
    base.activeJobs = ids.length ? Number(db.get(
      `SELECT COUNT(*) n FROM job_sessions WHERE device_id IN (${ids.map(() => '?').join(',')}) AND status IN ('created','planning','running','waiting_approval','paused')`,
      ...ids).n) || 0 : 0;
    base.pendingApprovals = ids.length ? Number(db.get(
      `SELECT COUNT(*) n FROM job_approvals a JOIN job_sessions s ON s.id = a.session_id WHERE a.status='pending' AND s.device_id IN (${ids.map(() => '?').join(',')})`,
      ...ids).n) || 0 : 0;
    json(res, 200, base);
    return;
  }

  if (pathname === '/api/app/v1/jobs' && method === 'GET') {
    const develop = String(req.headers['x-job-develop'] || req.headers['x-app-develop'] || '') === '1'
      || url.searchParams.get('develop') === '1';
    const jobs = db.all("SELECT * FROM job_definitions WHERE status = 'published' ORDER BY id").map((j) => {
      const v = db.get('SELECT * FROM job_versions WHERE job_id = ? AND version = ?', j.id, j.current_version || 1);
      const manifest = parseJson(v && v.manifest_json, {});
      const config = parseJson(j.config_json, {});
      const schema = manifest.paramsSchema || config.paramsSchema || {
        type: 'object',
        properties: { area: { type: 'string', description: '接待区域/固定点位（可选）' } },
      };
      const properties = {};
      for (const [name, prop] of Object.entries((schema && schema.properties) || {})) {
        if (['mock', 'internal', 'develop'].includes(name)) continue;
        if (prop && (prop.internal === true || prop.internal === 1)) continue;
        const clean = Object.assign({}, prop);
        delete clean.internal;
        properties[name] = clean;
      }
      if (develop) properties.mock = { type: 'boolean', description: '仅开发联调：使用模拟设备数据' };
      delete config.mock;
      delete config.mockAllowed;
      delete config.internal;
      delete config.develop;
      return {
        id: j.id, code: j.code, name: j.name, role: j.role, description: j.description,
        version: j.current_version || 1,
        config,
        paramsSchema: { type: 'object', properties },
        steps: (manifest.steps || []).map((s) => ({ seq: s.seq, title: s.title, tool: s.tool })),
      };
    });
    json(res, 200, { ok: true, jobs });
    return;
  }

  const appJobStart = /^\/api\/app\/v1\/jobs\/([^/]+)\/start$/.exec(pathname);
  if (appJobStart && method === 'POST') {
    const body = await readBody(req);
    const d = deviceById(user, Number(body.deviceId));
    if (d.error) { if (d.error.status === 403) { staffOnly(res); return; } json(res, d.error.status, d.error.body); return; }
    if (!isStaffUser(user, { device: d.device, relation: d.access.relation })) { staffOnly(res); return; }
    try {
      const id = jobRuntime.createSession({ jobCode: decodeURIComponent(appJobStart[1]), deviceId: d.device.id, appUserId: user.id, params: body.params || {}, goal: body.goal || '' });
      auditApp(user, 'app.job.start', d.device.sn, { sessionId: id, jobCode: appJobStart[1] }, req);
      json(res, 200, { ok: true, session: jobRuntime.sessionView(db.get('SELECT * FROM job_sessions WHERE id = ?', id)) });
    } catch (e) {
      json(res, e.code === 'job_not_found' ? 404 : 409, { ok: false, code: e.code || 'job_start_failed', error: e.message });
    }
    return;
  }

  if (pathname === '/api/app/v1/job-sessions' && method === 'GET') {
    const ids = visibleDevices(user).filter((x) => isStaffUser(user, { device: x.device, relation: x.relation })).map((x) => x.device.id);
    if (!ids.length) { json(res, 200, { ok: true, sessions: [] }); return; }
    const status = url.searchParams.get('status') || '';
    const deviceId = Number(url.searchParams.get('deviceId') || 0);
    let rows = db.all(`SELECT * FROM job_sessions WHERE device_id IN (${ids.map(() => '?').join(',')}) ORDER BY started_at DESC LIMIT 50`, ...ids);
    if (deviceId) rows = rows.filter((s) => Number(s.device_id) === deviceId);
    if (status) rows = rows.filter((s) => s.status === status);
    json(res, 200, { ok: true, sessions: rows.map((s) => jobRuntime.sessionView(s)) });
    return;
  }

  const appJobSession = /^\/api\/app\/v1\/job-sessions\/([^/]+)$/.exec(pathname);
  if (appJobSession && method === 'GET') {
    const acc = jobSessionAccess(user, appJobSession[1]);
    if (acc.status) { json(res, acc.status, acc.body); return; }
    json(res, 200, { ok: true, session: jobRuntime.sessionView(acc.session) });
    return;
  }

  const appJobAction = /^\/api\/app\/v1\/job-sessions\/([^/]+)\/(pause|resume|cancel|events|artifacts)$/.exec(pathname);
  if (appJobAction) {
    const acc = jobSessionAccess(user, appJobAction[1], appJobAction[2] !== 'events' && appJobAction[2] !== 'artifacts');
    if (acc.status) { json(res, acc.status, acc.body); return; }
    const action = appJobAction[2];
    if (action === 'events' && method === 'GET') {
      const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
      json(res, 200, { ok: true, events: db.all('SELECT * FROM job_events WHERE session_id = ? AND seq > ? ORDER BY seq', acc.session.id, since).map((e) => Object.assign({}, e, { payload: parseJson(e.payload_json, {}) })) });
      return;
    }
    if (action === 'artifacts' && method === 'GET') {
      json(res, 200, { ok: true, artifacts: db.all('SELECT * FROM job_artifacts WHERE session_id = ? ORDER BY created_at DESC', acc.session.id) });
      return;
    }
    if (method !== 'POST') { json(res, 405, { ok: false, error: 'method not allowed' }); return; }
    try {
      const session = action === 'pause' ? jobRuntime.pause(acc.session.id) : action === 'resume' ? jobRuntime.resume(acc.session.id) : jobRuntime.cancel(acc.session.id);
      auditApp(user, `app.job.${action}`, acc.resolved.device.sn, { sessionId: acc.session.id }, req);
      json(res, 200, { ok: true, session });
    } catch (e) {
      json(res, 409, { ok: false, code: e.code || 'job_action_failed', error: e.message });
    }
    return;
  }

  if (pathname === '/api/app/v1/job-approvals' && method === 'GET') {
    const ids = visibleDevices(user).filter((x) => isStaffUser(user, { device: x.device, relation: x.relation })).map((x) => x.device.id);
    if (!ids.length) { json(res, 200, { ok: true, approvals: [] }); return; }
    const status = url.searchParams.get('status') || '';
    let rows = db.all(`SELECT a.* FROM job_approvals a JOIN job_sessions s ON s.id = a.session_id WHERE s.device_id IN (${ids.map(() => '?').join(',')}) ORDER BY a.requested_at DESC LIMIT 100`, ...ids);
    if (status) rows = rows.filter((a) => a.status === status);
    json(res, 200, { ok: true, approvals: rows });
    return;
  }

  const appArtifactRaw = /^\/api\/app\/v1\/job-artifacts\/([^/]+)\/raw$/.exec(pathname);
  if (appArtifactRaw) {
    if (method !== 'GET') { json(res, 405, { ok: false, error: 'method not allowed' }); return; }
    let hit = null;
    try { hit = jobArtifacts.locate(appArtifactRaw[1]); } catch { hit = null; }
    if (!hit) { json(res, 404, { ok: false, code: 'artifact_not_found', error: '产物不存在或文件缺失' }); return; }
    const acc = jobSessionAccess(user, hit.row.session_id, false);
    if (acc.status) { json(res, acc.status, acc.body); return; }
    res.writeHead(200, {
      'Content-Type': hit.mime,
      'Content-Length': hit.buffer.length,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `inline; filename="${hit.fileName}"`,
      'Access-Control-Allow-Origin': '*',
    });
    res.end(hit.buffer);
    return;
  }

  const appApproval = /^\/api\/app\/v1\/job-approvals\/([^/]+)\/decide$/.exec(pathname);
  if (appApproval && method === 'POST') {
    const a = db.get('SELECT * FROM job_approvals WHERE id = ?', appApproval[1]);
    if (!a) { json(res, 404, { ok: false, code: 'approval_not_found', error: '审批不存在' }); return; }
    const acc = jobSessionAccess(user, a.session_id, true);
    if (acc.status) { json(res, acc.status, acc.body); return; }
    const body = await readBody(req);
    if (!['approved', 'rejected'].includes(body.decision)) { json(res, 400, { ok: false, error: 'decision 必须为 approved/rejected' }); return; }
    try {
      const row = jobRuntime.decideApproval(a.id, body.decision, body.note || '', `app:${user.id}`);
      auditApp(user, `app.job.approval.${body.decision}`, acc.resolved.device.sn, { approvalId: a.id }, req);
      json(res, 200, { ok: true, approval: row });
    } catch (e) {
      json(res, 409, { ok: false, code: e.code || 'approval_failed', error: e.message });
    }
    return;
  }

  if (pathname === '/api/app/v1/job-shifts' && method === 'GET') {
    const ids = visibleDevices(user).filter((x) => isStaffUser(user, { device: x.device, relation: x.relation })).map((x) => x.device.id);
    const rows = ids.length ? db.all(`SELECT * FROM job_shifts WHERE device_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at DESC`, ...ids) : [];
    json(res, 200, {
      ok: true,
      shifts: rows.map((s) => Object.assign({}, s, { params: parseJson(s.params_json, {}), rotation: jobScheduler.getShiftRotation(s.id) })),
    });
    return;
  }

  if (pathname === '/api/app/v1/job-shifts' && method === 'POST') {
    const body = await readBody(req);
    const d = deviceById(user, Number(body.deviceId));
    if (d.error) { if (d.error.status === 403) { staffOnly(res); return; } json(res, d.error.status, d.error.body); return; }
    if (!isStaffUser(user, { device: d.device, relation: d.access.relation })) { staffOnly(res); return; }
    const job = db.get("SELECT * FROM job_definitions WHERE code = ?", String(body.jobCode || 'receptionist'));
    if (!job) { json(res, 404, { ok: false, error: '岗位不存在' }); return; }
    const id = crypto.randomUUID();
    const ts = now();
    db.run('INSERT INTO job_shifts (id,job_id,device_id,name,cron,timezone,enabled,params_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, job.id, d.device.id, String(body.name || '班次').slice(0, 80), String(body.cron || ''), String(body.timezone || 'Asia/Shanghai'), body.enabled ? 1 : 0, toJson(body.params || {}), ts, ts);
    try { jobScheduler.recomputeShift(id, ts); } catch { /* scheduler must not break CRUD */ }
    auditApp(user, 'app.job.shift.create', d.device.sn, { shiftId: id, jobCode: job.code }, req);
    json(res, 200, { ok: true, id });
    return;
  }

  const appShift = /^\/api\/app\/v1\/job-shifts\/([^/]+)$/.exec(pathname);
  if (appShift && method === 'PATCH') {
    const shift = db.get('SELECT * FROM job_shifts WHERE id = ?', appShift[1]);
    if (!shift) { json(res, 404, { ok: false, code: 'shift_not_found', error: '班次不存在' }); return; }
    const acc = deviceById(user, shift.device_id);
    if (acc.error) { staffOnly(res); return; }
    if (!isStaffUser(user, { device: acc.device, relation: acc.access.relation })) { staffOnly(res); return; }
    const body = await readBody(req);
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') { json(res, 400, { ok: false, error: 'enabled 必须为布尔值' }); return; }
    if (body.params !== undefined && (!body.params || typeof body.params !== 'object' || Array.isArray(body.params))) { json(res, 400, { ok: false, error: 'params 必须为对象' }); return; }
    db.run('UPDATE job_shifts SET name=?, cron=?, enabled=?, params_json=?, updated_at=? WHERE id=?',
      body.name !== undefined ? String(body.name).trim().slice(0, 80) : shift.name,
      body.cron !== undefined ? String(body.cron).slice(0, 120) : shift.cron,
      body.enabled === undefined ? shift.enabled : (body.enabled ? 1 : 0),
      body.params !== undefined ? toJson(body.params) : shift.params_json,
      now(), shift.id);
    if (body.enabled !== undefined || body.cron !== undefined) {
      try { jobScheduler.recomputeShift(shift.id, now()); } catch { /* scheduler must not break CRUD */ }
    }
    auditApp(user, 'app.job.shift.update', acc.device.sn, { shiftId: shift.id, enabled: body.enabled }, req);
    const updated = db.get('SELECT * FROM job_shifts WHERE id = ?', shift.id);
    json(res, 200, { ok: true, shift: Object.assign({}, updated, { params: parseJson(updated.params_json, {}) }) });
    return;
  }

  if (pathname === '/api/app/v1/skill-market/catalog' && method === 'GET') {
    const didRaw = Number(url.searchParams.get('deviceId') || 0);
    if (!didRaw) { json(res, 400, { ok: false, code: 'device_required', error: 'deviceId 必填' }); return; }
    const d = deviceById(user, didRaw);
    if (d.error) { if (d.error.status === 403) { staffOnly(res); return; } json(res, d.error.status, d.error.body); return; }
    if (!isStaffUser(user, { device: d.device, relation: d.access.relation })) { staffOnly(res); return; }
    const out = skillMarket.catalog(d.device.id, { onlyDevice: true });
    json(res, 200, {
      ok: true, deviceId: d.device.id, deviceName: d.device.name,
      relation: d.access.relation, ...out,
    });
    return;
  }

  const appSkillVersions = /^\/api\/app\/v1\/skill-market\/catalog\/([^/]+)\/versions$/.exec(pathname);
  if (appSkillVersions && method === 'GET') {
    const didRaw = Number(url.searchParams.get('deviceId') || 0);
    if (!didRaw) { json(res, 400, { ok: false, code: 'device_required', error: 'deviceId 必填' }); return; }
    const d = deviceById(user, didRaw);
    if (d.error) { if (d.error.status === 403) { staffOnly(res); return; } json(res, d.error.status, d.error.body); return; }
    if (!isStaffUser(user, { device: d.device, relation: d.access.relation })) { staffOnly(res); return; }
    const skillKey = decodeURIComponent(appSkillVersions[1]);
    try {
      const out = skillMarket.listVersions(skillKey);
      json(res, 200, { ok: true, deviceId: d.device.id, deviceName: d.device.name, ...out });
    } catch (e) {
      json(res, e.status || 400, { ok: false, code: e.code || 'versions_failed', error: e.message });
    }
    return;
  }

  const appSkillAction = /^\/api\/app\/v1\/skill-market\/devices\/(\d+)\/skills\/([^/]+)\/(install|uninstall|enable|disable)$/.exec(pathname);
  if (appSkillAction && method === 'POST') {
    const d = deviceById(user, Number(appSkillAction[1]));
    if (d.error) { if (d.error.status === 403) { staffOnly(res); return; } json(res, d.error.status, d.error.body); return; }
    if (!isStaffUser(user, { device: d.device, relation: d.access.relation })) { staffOnly(res); return; }
    const skillKey = decodeURIComponent(appSkillAction[2]);
    const action = appSkillAction[3];
    try {
      const result = skillMarket.applyDeviceAction(d.device.id, skillKey, action);
      auditApp(user, `app.skill_market.${action}`, d.device.sn, {
        deviceId: d.device.id, skillKey: result.skillKey, changed: result.changed,
        installed: result.state.installed, enabled: result.state.enabled,
      }, req);
      let hubSync = { ok: false };
      try {
        const apiModule = require('./api');
        const snapshot = apiModule.buildSnapshot();
        const r = await hub.pushConfig(snapshot);
        hubSync = { ok: !!r.ok, status: r.status || 0, version: snapshot.version };
      } catch (e) { hubSync = { ok: false, error: e.message }; }
      json(res, 200, { ok: true, ...result, hubSync });
    } catch (e) {
      json(res, e.status || 400, { ok: false, code: e.code || 'skill_market_failed', error: e.message });
    }
    return;
  }

  const appSkillRating = /^\/api\/app\/v1\/skill-market\/devices\/(\d+)\/skills\/([^/]+)\/rating$/.exec(pathname);
  if (appSkillRating && (method === 'POST' || method === 'PUT')) {
    const d = deviceById(user, Number(appSkillRating[1]));
    if (d.error) { if (d.error.status === 403) { staffOnly(res); return; } json(res, d.error.status, d.error.body); return; }
    if (!isStaffUser(user, { device: d.device, relation: d.access.relation })) { staffOnly(res); return; }
    const skillKey = decodeURIComponent(appSkillRating[2]);
    const body = await readBody(req);
    try {
      const result = skillMarket.rateDevice({
        deviceId: d.device.id, skillKey, appUserId: user.id,
        rating: body.rating, comment: body.comment,
      });
      auditApp(user, 'app.skill_market.rate', d.device.sn, {
        deviceId: d.device.id, skillKey, rating: result.rating.rating, updated: result.rating.updated,
        aggregate: result.aggregate, deviceAggregate: result.deviceAggregate,
      }, req);
      json(res, 200, { ok: true, ...result });
    } catch (e) {
      json(res, e.status || 400, { ok: false, code: e.code || 'rating_failed', error: e.message });
    }
    return;
  }

  if (pathname === '/api/app/v1/me' && method === 'PATCH') {
    readBody(req).then((body) => {
      const nickname = body.nickname === undefined ? user.nickname : String(body.nickname).trim().slice(0, 40);
      const phone = body.phone === undefined ? user.phone : String(body.phone).replace(/[^\d+]/g, '').slice(0, 20);
      const consentAt = body.consent ? (user.consent_at || now()) : user.consent_at;
      db.run('UPDATE app_users SET nickname = ?, phone = ?, consent_at = ? WHERE id = ?', nickname, phone, consentAt, user.id);
      auditApp(user, 'app.profile', String(user.id), { nickname, phoneSet: !!phone, consent: !!body.consent }, req);
      json(res, 200, { ok: true, user: publicUser(appUserById(user.id)) });
    }).catch((e) => json(res, 400, { ok: false, error: e.message }));
    return;
  }

  if (pathname === '/api/app/v1/family-voice' && method === 'GET') {
    json(res, 200, { ok: true, voice: familyVoice.get(user.id) });
    return;
  }

  if (pathname === '/api/app/v1/family-voice' && method === 'POST') {
    const allowed = visibleDevices(user).some((x) => ['owner', 'family'].includes(x.relation));
    if (!allowed) { json(res, 403, { ok: false, error: '仅设备主人或家人可复刻家人音色' }); return; }
    if (!rateLimit(`fv:${user.id}`, 3, 60 * 1000)) { json(res, 429, { ok: false, error: '复刻太频繁，请稍后再试' }); return; }
    readBody(req, 9 * 1024 * 1024).then((body) => {
      const out = familyVoice.startEnroll({
        user, audioBase64: body.audioBase64, audioFormat: body.audioFormat || 'wav',
        consent: body.consent === true, name: body.name,
      });
      if (out.error) { json(res, out.status === 'enrolling' ? 409 : 400, { ok: false, error: out.error, status: out.status || '' }); return; }
      auditApp(user, 'app.family_voice.enroll', String(user.id), { status: out.status }, req);
      json(res, 202, { ok: true, status: out.status, message: out.message, voice: familyVoice.get(user.id) });
    }).catch((e) => json(res, 400, { ok: false, error: e.message }));
    return;
  }

  if (pathname === '/api/app/v1/family-voice/preview' && method === 'POST') {
    if (!rateLimit(`fvprev:${user.id}`, 6, 60 * 1000)) { json(res, 429, { ok: false, error: '试听太频繁，请稍后再试' }); return; }
    readBody(req).then(async (body) => {
      const text = String(body.text || '').trim().slice(0, 60);
      if (!text) { json(res, 400, { ok: false, error: '请写一句话再试听' }); return; }
      try {
        const out = await familyVoice.preview(user.id, text);
        auditApp(user, 'app.family_voice.preview', String(user.id), { chars: text.length }, req);
        const { voiceId, ...safe } = out;
        json(res, 200, { ok: true, ...safe });
      } catch (e) {
        json(res, 400, { ok: false, error: e.message });
      }
    }).catch((e) => json(res, 400, { ok: false, error: e.message }));
    return;
  }

  if (pathname === '/api/app/v1/family-voice' && method === 'DELETE') {
    const out = familyVoice.remove(user.id);
    auditApp(user, 'app.family_voice.delete', String(user.id), {}, req);
    json(res, 200, { ok: true, ...out });
    return;
  }

  if (pathname === '/api/app/v1/performances' && method === 'GET') {
    const qDeviceId = Number(url.searchParams.get('deviceId') || 0);
    let device = null;
    if (qDeviceId) {
      const resolved = deviceById(user, qDeviceId);
      if (resolved.error) { json(res, resolved.error.status, resolved.error.body); return; }
      device = resolved.device;
    } else {
      const first = visibleDevices(user)[0];
      if (first) device = first.device;
    }
    const list = await appProgramList(user, device);
    json(res, 200, {
      ok: true,
      device: device ? deviceView(device, accessOf(user, device) ? accessOf(user, device).relation : 'owner') : null,
      programs: list.programs,
      downloads: list.downloads,
      downloadedCodes: list.downloadedCodes,
      activeRun: device ? performance.activeRun(device.id) : null,
    });
    return;
  }

  if (pathname === '/api/app/v1/market/packages' && method === 'GET') {
    const qDeviceId = Number(url.searchParams.get('deviceId') || 0);
    let device = null;
    if (qDeviceId) {
      const resolved = deviceById(user, qDeviceId);
      if (resolved.error) { json(res, resolved.error.status, resolved.error.body); return; }
      device = resolved.device;
    } else {
      const first = visibleDevices(user)[0];
      if (first) device = first.device;
    }
    json(res, 200, {
      ok: true,
      device: device ? deviceView(device, accessOf(user, device) ? accessOf(user, device).relation : 'owner') : null,
      packages: contentMarket.packagesForDevice(device),
    });
    return;
  }

  const marketPkg = /^\/api\/app\/v1\/market\/packages\/(\d+)$/.exec(pathname);
  if (marketPkg && method === 'GET') {
    const resolved = deviceById(user, Number(url.searchParams.get('deviceId') || 0) || (visibleDevices(user)[0] || {}).device?.id);
    if (resolved.error) { json(res, resolved.error.status, resolved.error.body); return; }
    const list = contentMarket.packagesForDevice(resolved.device);
    const p = list.find((x) => x.id === Number(marketPkg[1]));
    if (!p) { json(res, 404, { ok: false, error: '内容包不存在或未开放给当前机构' }); return; }
    json(res, 200, { ok: true, package: p });
    return;
  }

  const marketClaim = /^\/api\/app\/v1\/market\/packages\/(\d+)\/claim$/.exec(pathname);
  if (marketClaim && method === 'POST') {
    const body = await readBody(req);
    const resolved = deviceById(user, Number(body.deviceId || 0) || (visibleDevices(user)[0] || {}).device?.id);
    if (resolved.error) { json(res, resolved.error.status, resolved.error.body); return; }
    if (!['owner', 'staff'].includes(resolved.access.relation)) {
      json(res, 403, { ok: false, error: '仅设备主人或服务站员工可领取内容包' });
      return;
    }
    const out = contentMarket.claimForDevice(Number(marketClaim[1]), resolved.device, `${user.nickname || 'user'}#${user.id}`);
    if (out.error) { json(res, out.error.status, out.error.body); return; }
    auditApp(user, 'app.market.claim', resolved.device.sn, { packageId: Number(marketClaim[1]) }, req);
    json(res, 200, { ok: true, devices: contentMarket.packagesForDevice(resolved.device) });
    return;
  }

  if (pathname === '/api/app/v1/market/claimed' && method === 'GET') {
    const qDeviceId = Number(url.searchParams.get('deviceId') || 0);
    let device = null;
    if (qDeviceId) {
      const resolved = deviceById(user, qDeviceId);
      if (resolved.error) { json(res, resolved.error.status, resolved.error.body); return; }
      device = resolved.device;
    } else {
      const first = visibleDevices(user)[0];
      if (first) device = first.device;
    }
    const orgId = device && device.org_id ? device.org_id : 0;
    json(res, 200, { ok: true, entitlements: orgId ? contentMarket.listEntitlements({ orgId }) : [] });
    return;
  }

  if (pathname === '/api/app/v1/media' && method === 'GET') {
    if (!user) { json(res, 401, { ok: false, error: '请先登录 App 账号' }); return; }
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    const category = String(url.searchParams.get('category') || '').trim();
    let audios = db.all("SELECT * FROM audio_assets WHERE status = 'published' ORDER BY sort_order, id");
    let tracks = db.all("SELECT * FROM music_tracks WHERE status = 'published' ORDER BY sort_order, id");
    if (category) {
      audios = audios.filter((a) => (a.category || '') === category);
      tracks = tracks.filter((m) => (m.category || '') === category);
    }
    if (q) {
      audios = audios.filter((a) => [a.title, a.category, a.source, ...parseJson(a.tags, [])].join(' ').toLowerCase().includes(q));
      tracks = tracks.filter((m) => [m.title, m.artist, m.album, m.category, m.language, m.mood, ...parseJson(m.tags, [])].join(' ').toLowerCase().includes(q));
    }
    const signed = (fn, fallback) => {
      try { return fn(); } catch { return fallback; }
    };
    const streamTtl = 30 * 60 * 1000;
    const shortTtl = 5 * 60 * 1000;
    const audio = audios.map((a) => {
      const dto = mediaLibrary.audioDto(a);
      dto.audioUrl = signed(() => mediaSync.signAudioFileUrl(a.id, streamTtl), dto.audioUrl);
      dto.streamUrl = signed(() => mediaSync.signAppMediaStreamUrl('audio', a.id, shortTtl), '');
      return dto;
    });
    const music = tracks.map((m) => {
      const dto = mediaLibrary.musicDto(m);
      dto.fileUrl = signed(() => mediaSync.signMusicFileUrl(m.id, streamTtl), dto.fileUrl);
      dto.streamUrl = signed(() => mediaSync.signAppMediaStreamUrl('music', m.id, shortTtl), '');
      return dto;
    });
    json(res, 200, {
      ok: true,
      categories: { audio: mediaLibrary.AUDIO_CATEGORIES, music: mediaLibrary.MUSIC_CATEGORIES },
      audio,
      music,
    });
    return;
  }

  if (pathname === '/api/app/v1/devices' && method === 'GET') {
    json(res, 200, {
      ok: true,
      devices: visibleDevices(user).map((x) => ({ ...deviceView(x.device, x.relation), expiresAt: x.expiresAt })),
    });
    return;
  }

  if (pathname === '/api/app/v1/bind' && method === 'POST') {
    if (!rateLimit(`bind:${user.id}`, 10, 60 * 1000)) {
      json(res, 429, { ok: false, error: '尝试过于频繁，请稍后再试' });
      return;
    }
    readBody(req).then((body) => {
      const code = String(body.code || '').trim();
      if (!/^\d{6}$/.test(code)) { json(res, 400, { ok: false, error: '请输入 6 位绑定码' }); return; }
      const row = db.get('SELECT * FROM app_bind_codes WHERE code = ?', code);
      if (!row || row.status !== 'active' || row.expires_at <= now() || row.attempts >= 10) {
        if (row && row.status === 'active') {
          db.run('UPDATE app_bind_codes SET attempts = attempts + 1 WHERE id = ?', row.id);
        }
        json(res, 401, { ok: false, error: '绑定码无效或已过期' });
        return;
      }
      const device = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', row.device_id);
      if (!device) { json(res, 404, { ok: false, error: '设备不存在' }); return; }
      const purpose = row.purpose || 'invite';
      if (purpose === 'activation') {
        if (device.activation_status === 'active') {
          json(res, 409, { ok: false, error: '设备已被激活，如需使用请让主人发送邀请码' });
          return;
        }
        if (device.activation_status === 'disabled') {
          json(res, 409, { ok: false, error: '设备已禁用，请联系服务站' });
          return;
        }
        const targetOrg = row.org_id || user.org_id || device.org_id || null;
        db.run(`UPDATE devices SET owner_type='user', owner_app_user_id=?, org_id=?, activation_status='active',
          activated_at=?, lost_at=NULL, disabled_reason='', updated_at=? WHERE id=?`,
        user.id, targetOrg, now(), now(), device.id);
        db.run(`INSERT INTO device_lifecycle (device_id, event, from_owner_type, from_org_id, from_app_user_id,
          to_owner_type, to_org_id, to_app_user_id, actor_type, actor_id, actor_name, reason, detail, created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        device.id, 'activate', device.owner_type, device.org_id, device.owner_app_user_id,
        'user', targetOrg, user.id, 'app_user', String(user.id), user.nickname || '小程序用户', '激活码认领设备', toJson({ codeId: row.id }), now());
        db.run('DELETE FROM app_device_members WHERE device_id = ?', device.id);
        db.run('INSERT INTO app_device_members (user_id, device_id, relation, expires_at, created_at) VALUES (?,?,?,?,?)',
          user.id, device.id, 'owner', null, now());
        db.run("UPDATE app_bind_codes SET status = 'used', used_by = ?, used_at = ? WHERE id = ?", user.id, now(), row.id);
        auditApp(user, 'app.activate', device.sn, { codeId: row.id, orgId: targetOrg }, req);
        const fresh = db.get('SELECT * FROM devices WHERE id = ?', device.id);
        json(res, 200, { ok: true, relation: 'owner', purpose, device: deviceView(fresh, 'owner') });
        return;
      }
      if (device.activation_status !== 'active') {
        json(res, 409, { ok: false, error: '设备尚未激活，请使用顾问提供的激活码' });
        return;
      }
      const ttl = Math.max(60, Math.floor((row.expires_at - now()) / 1000));
      const expiresAt = row.relation === 'visitor' ? now() + Math.min(ttl, row.ttl_seconds) * 1000 : null;
      const existing = db.get('SELECT * FROM app_device_members WHERE user_id = ? AND device_id = ?', user.id, device.id);
      if (existing) {
        db.run('UPDATE app_device_members SET relation = ?, expires_at = ? WHERE id = ?', row.relation, expiresAt, existing.id);
      } else {
        db.run('INSERT INTO app_device_members (user_id, device_id, relation, expires_at, created_at) VALUES (?,?,?,?,?)',
          user.id, device.id, row.relation, expiresAt, now());
      }
      db.run("UPDATE app_bind_codes SET status = 'used', used_by = ?, used_at = ? WHERE id = ?", user.id, now(), row.id);
      auditApp(user, 'app.bind', device.sn, { relation: row.relation, codeId: row.id, purpose }, req);
      serviceDesk.event({ appUserId: user.id, deviceId: device.id, orgId: device.org_id, type: 'app.bind', payload: { relation: row.relation } });
      json(res, 200, { ok: true, relation: row.relation, purpose, device: deviceView(device, row.relation) });
    }).catch((e) => json(res, 400, { ok: false, error: e.message }));
    return;
  }

  const devMatch = /^\/api\/app\/v1\/devices\/(\d+)(?:\/(.+))?$/.exec(pathname);
  if (devMatch) {
    const resolved = deviceById(user, devMatch[1]);
    if (resolved.error) { json(res, resolved.error.status, resolved.error.body); return; }
    const { device, access } = resolved;
    const sub = devMatch[2] || '';
    if (method !== 'GET' && sub !== 'members/me' && ['disabled', 'lost'].includes(device.activation_status)) {
      json(res, 409, { ok: false, error: device.activation_status === 'lost' ? '设备已报失，远程控制已停用' : '设备已被禁用' });
      return;
    }

    if (sub === '' && method === 'GET') {
      const members = access.relation === 'owner' || access.relation === 'staff'
        ? db.all(
          `SELECT m.relation, m.expires_at, m.created_at, u.id, u.nickname, u.avatar
           FROM app_device_members m JOIN app_users u ON u.id = m.user_id
           WHERE m.device_id = ? AND (m.expires_at IS NULL OR m.expires_at > ?) ORDER BY m.id`,
          device.id, now()
        )
        : undefined;
      json(res, 200, {
        ok: true,
        access: { relation: access.relation, expiresAt: access.expiresAt },
        device: deviceView(device, access.relation),
        members,
        memberCount: db.get('SELECT COUNT(*) AS c FROM app_device_members WHERE device_id = ? AND (expires_at IS NULL OR expires_at > ?)', device.id, now()).c,
        alerts: db.all("SELECT id, type, severity, message, status, created_at FROM alerts WHERE device_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 5", device.id)
          .filter((a) => alertVisible(a, deviceState(device.id))),
      });
      return;
    }

    if (sub === 'command' && method === 'POST') {
      if (!rateLimit(`cmd:${user.id}`, 30, 60 * 1000)) { json(res, 429, { ok: false, error: '操作太频繁，请稍后再试' }); return; }
      readBody(req).then(async (body) => {
        const type = String(body.type || '');
        const payload = body.payload && typeof body.payload === 'object' ? { ...body.payload } : {};
        const visitorTypes = new Set(['say', 'screen', 'stop']);
        if (access.relation === 'visitor' && !visitorTypes.has(type)) {
          json(res, 403, { ok: false, error: '访客仅可使用播报、字幕和停止' });
          return;
        }
        if (type === 'say') {
          payload.text = String(payload.text || '').slice(0, 200);
          if (!payload.text) { json(res, 400, { ok: false, error: '播报内容不能为空' }); return; }
        } else if (type === 'screen') {
          payload.text = String(payload.text || '').slice(0, 40);
        } else if (type === 'volume') {
          payload.value = Math.max(0, Math.min(100, Number(payload.value))) / 100;
        } else if (type === 'move') {
          payload.dir = ['forward', 'backward', 'left', 'right'].includes(payload.dir) ? payload.dir : '';
          payload.step = clampInt(payload.step, 1, 9, 3);
        } else if (type === 'turn') {
          payload.dir = ['left', 'right'].includes(payload.dir) ? payload.dir : '';
          if (!payload.dir) { json(res, 400, { ok: false, error: '转向方向不正确' }); return; }
          payload.step = clampInt(payload.step, 1, 2, 1);
        } else if (type === 'reminder-add') {
          payload.text = String(payload.text || '').slice(0, 120);
          payload.at = Number(payload.at) || 0;
          payload.repeat = ['none', 'daily', 'weekdays'].includes(payload.repeat) ? payload.repeat : 'none';
        } else if (type === 'face-register') {
          payload.name = String(payload.name || '').trim().slice(0, 20);
          if (!payload.name) { json(res, 400, { ok: false, error: '请填写称呼' }); return; }
        } else if (['action', 'custom-action', 'behavior', 'expression'].includes(type)) {
          payload.name = String(payload.name || '').slice(0, 80);
          if (!payload.name) { json(res, 400, { ok: false, error: '缺少动作/表情标识' }); return; }
        } else if (!['behavior', 'stop', 'reminder-list', 'reminder-delete', 'face-list', 'face-forget', 'sensor', 'vision-state', 'music-list', 'music-play', 'music-stop'].includes(type)) {
          json(res, 400, { ok: false, error: `不支持的指令：${type}` });
          return;
        }
        const r = await hub.command(device.sn, type === 'turn' ? 'move' : type, payload);
        auditApp(user, 'app.command', device.sn, { type, ok: r.ok, status: r.status }, req);
        const data = r.data || {};
        json(res, r.ok ? 200 : (r.status || 502), {
          ok: r.ok && data.ok !== false,
          type,
          via: data.via || '',
          result: data,
          error: r.ok && data.ok !== false ? '' : (data.error || `设备指令失败（HTTP ${r.status}）`),
        });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    if (sub === 'wifi/status' && method === 'GET') {
      if (!canConfigureWifi(user, device, access)) { wifiPermissionDenied(res); return; }
      const r = await wifi.companionWifi(device, 'status', { method: 'GET', timeout: wifi.statusTimeout() });
      const d = (r && r.data) || {};
      const reachable = !!(r && r.ok && d.ok !== false);
      if (reachable) {
        const live = wifi.normalizeLive(d);
        auditApp(user, 'app.wifi.status', device.sn, { ok: true, companionReachable: true, source: 'live', ssid: live.ssid }, req);
        json(res, 200, Object.assign({ ok: true, companionReachable: true, source: 'live', wifi: live }, live));
        return;
      }
      const cached = wifi.fallbackWifi(device.id);
      auditApp(user, 'app.wifi.status', device.sn, {
        ok: true, companionReachable: false, source: cached.source, hasReport: cached.hasReport,
        code: String(d.code || 'companion_unavailable'),
      }, req);
      json(res, 200, Object.assign({
        ok: true, companionReachable: false, source: cached.source, wifi: cached,
        companionCode: String(d.code || 'companion_unavailable'),
        companionError: String(d.error || d.message || '机器人伴侣通道不可达').slice(0, 200),
      }, cached));
      return;
    }

    if (sub === 'wifi/scan' && method === 'POST') {
      if (!canConfigureWifi(user, device, access)) { wifiPermissionDenied(res); return; }
      const r = await wifi.companionWifi(device, 'scan', { method: 'POST', body: {}, timeout: wifi.scanTimeout() });
      const d = (r && r.data) || {};
      if (!r || !r.ok || d.ok === false) {
        const fail = wifiCompanionError(r, '扫描网络');
        auditApp(user, 'app.wifi.scan', device.sn, { ok: false, code: fail.code, status: fail.status }, req);
        json(res, fail.status, { ok: false, code: fail.code, error: fail.error });
        return;
      }
      const networks = wifi.normalizeNetworks(d);
      auditApp(user, 'app.wifi.scan', device.sn, { ok: true, count: networks.length }, req);
      json(res, 200, { ok: true, companionReachable: true, networks, count: networks.length });
      return;
    }

    if (sub === 'wifi/connect' && method === 'POST') {
      if (!canConfigureWifi(user, device, access)) { wifiPermissionDenied(res); return; }
      const body = await readBody(req);
      if (typeof body.ssid !== 'string' || !body.ssid.trim() || body.ssid.length > 64) {
        json(res, 400, { ok: false, code: 'invalid_ssid', error: 'ssid 必填且不超过 64 个字符' });
        return;
      }
      const ssid = body.ssid.trim();
      let password;
      if (body.password !== undefined && body.password !== null) {
        if (typeof body.password !== 'string' || body.password.length > 128) {
          json(res, 400, { ok: false, code: 'invalid_password', error: 'password 必须为不超过 128 个字符的字符串' });
          return;
        }
        password = body.password;
      }
      let security;
      if (body.security !== undefined && body.security !== null && body.security !== '') {
        if (typeof body.security !== 'string' || body.security.length > 32) {
          json(res, 400, { ok: false, code: 'invalid_security', error: 'security 必须为不超过 32 个字符的字符串' });
          return;
        }
        security = body.security.trim();
      }
      let hidden;
      if (body.hidden !== undefined) {
        if (typeof body.hidden !== 'boolean') { json(res, 400, { ok: false, code: 'invalid_hidden', error: 'hidden 必须为布尔值' }); return; }
        hidden = body.hidden;
      }
      const payload = { ssid };
      if (password !== undefined) payload.password = password;
      if (security) payload.security = security;
      if (hidden !== undefined) payload.hidden = hidden;
      const r = await wifi.companionWifi(device, 'connect', { method: 'POST', body: payload, timeout: wifi.connectTimeout() });
      const d = (r && r.data) || {};
      const dc = String(d.code || '');
      if (dc === 'companion_timeout' || (r && !r.ok && Number(r.status) === 504)) {
        auditApp(user, 'app.wifi.connect', device.sn, { ssid, ok: false, code: 'wifi_result_unknown' }, req);
        json(res, 504, {
          ok: false, code: 'wifi_result_unknown', error: '连接结果暂未确认，请稍后刷新网络状态', retryable: true,
          poll: `/api/app/v1/devices/${device.id}/wifi/status`,
        });
        return;
      }
      if (!r || !r.ok || d.ok === false) {
        const fail = wifiCompanionError(r, '连接网络');
        const errorText = wifi.scrubSecret(fail.error, password);
        auditApp(user, 'app.wifi.connect', device.sn, { ssid, ok: false, code: fail.code, status: fail.status }, req);
        json(res, fail.status, { ok: false, code: fail.code, error: errorText });
        return;
      }
      const rawObj = (d.data && typeof d.data === 'object' && !Array.isArray(d.data)) ? d.data : d;
      const wobj = rawObj.wifi && typeof rawObj.wifi === 'object' && !Array.isArray(rawObj.wifi) ? rawObj.wifi : rawObj;
      const explicitFalse = wobj.connected === false || wobj.connected === 0 || wobj.connected === '0' || wobj.connected === 'false';
      if (explicitFalse) {
        auditApp(user, 'app.wifi.connect', device.sn, { ssid, ok: false, code: 'wifi_connect_failed' }, req);
        json(res, 409, { ok: false, code: 'wifi_connect_failed', error: '连接未成功，请检查密码或信号后重试' });
        return;
      }
      const live = wifi.normalizeLive(d);
      const saved = wifi.saveReport(device.id, {
        ssid: live.ssid || ssid, ip: live.ip || '', connected: true,
        rssi: live.rssi, linkSpeed: live.linkSpeed, frequency: live.frequency,
        source: 'remote', reportedAt: Date.now(),
      });
      auditApp(user, 'app.wifi.connect', device.sn, { ssid: saved.ssid, ip: saved.ip, ok: true }, req);
      json(res, 200, Object.assign({
        ok: true, companionReachable: true, connected: true, ssid: saved.ssid, ip: saved.ip,
        wifi: saved, message: '网络已连接',
      }, saved));
      return;
    }

    if (sub === 'wifi/forget' && method === 'POST') {
      if (!canConfigureWifi(user, device, access)) { wifiPermissionDenied(res); return; }
      const body = await readBody(req);
      let ssid = '';
      if (body.ssid !== undefined && body.ssid !== null && body.ssid !== '') {
        if (typeof body.ssid !== 'string' || body.ssid.length > 64) {
          json(res, 400, { ok: false, code: 'invalid_ssid', error: 'ssid 必须为不超过 64 个字符的字符串' });
          return;
        }
        ssid = body.ssid.trim();
      }
      const r = await wifi.companionWifi(device, 'forget', {
        method: 'POST', body: ssid ? { ssid } : {}, timeout: wifi.forgetTimeout(),
      });
      const d = (r && r.data) || {};
      if (!r || !r.ok || d.ok === false) {
        const fail = wifiCompanionError(r, '忘记网络');
        auditApp(user, 'app.wifi.forget', device.sn, { ssid, ok: false, code: fail.code, status: fail.status }, req);
        json(res, fail.status, { ok: false, code: fail.code, error: fail.error });
        return;
      }
      wifi.clearReport(device.id);
      auditApp(user, 'app.wifi.forget', device.sn, { ssid, ok: true }, req);
      const out = { ok: true, companionReachable: true, forgotten: true, ssid };
      if (typeof d.message === 'string' && d.message.trim()) out.message = d.message.trim().slice(0, 120);
      json(res, 200, out);
      return;
    }

    if (sub === 'voice' && method === 'GET') {
      const r = await companionDirect.call(device, '/api/health', {}, 5000);
      const d = (r && r.data) || {};
      if (!r || !r.ok || d.ok === false) {
        json(res, 502, {
          ok: false,
          available: false,
          code: d.code || 'companion_unavailable',
          error: d.error || d.message || 'Companion 语音状态不可用',
        });
        return;
      }
      const pickBool = (v) => (v === undefined || v === null ? null : !!v);
      json(res, 200, {
        ok: true,
        available: true,
        deviceId: device.id,
        voicePaused: pickBool(d.voicePaused),
        speaking: pickBool(d.speaking),
        muted: pickBool(d.muted),
        privacy: pickBool(d.privacy),
        wake: pickBool(d.wake),
        realtime: pickBool(d.realtime),
        version: typeof d.version === 'string' ? d.version : null,
      });
      return;
    }

    if (sub === 'voice/silence' && method === 'POST') {
      if (!['owner', 'family'].includes(access.relation)) {
        json(res, 403, { ok: false, code: 'forbidden', error: '仅主人或家人可切换静音' });
        return;
      }
      const body = await readBody(req);
      if (typeof body.on !== 'boolean') {
        json(res, 400, { ok: false, code: 'invalid_on', error: 'on 必须为布尔值 true 或 false' });
        return;
      }
      const on = body.on;
      const r = await companionDirect.silence(device, on);
      const d = (r && r.data) || {};
      if (!r || !r.ok || d.ok === false) {
        const upstream = Number(r && r.status);
        const outStatus = r && r.ok ? 409 : (upstream >= 400 && upstream < 500 ? upstream : 502);
        auditApp(user, 'app.voice.silence', device.sn, { on, ok: false, status: outStatus, code: d.code || '' }, req);
        json(res, outStatus, {
          ok: false,
          code: d.code || (r && r.ok ? 'silence_failed' : 'companion_unavailable'),
          error: d.error || d.message || '静音指令失败',
          ...(d.retryable !== undefined ? { retryable: !!d.retryable } : {}),
        });
        return;
      }
      let health = null;
      try {
        const hr = await companionDirect.call(device, '/api/health', {}, 5000);
        if (hr && hr.ok && hr.data && hr.data.ok !== false) health = hr.data;
      } catch { health = null; }
      const pickBool = (v) => (v === undefined || v === null ? null : !!v);
      const out = {
        ok: true,
        available: true,
        deviceId: device.id,
        on,
        muted: pickBool(d.muted),
        voicePaused: health ? pickBool(health.voicePaused) : null,
        speaking: health ? pickBool(health.speaking) : null,
        privacy: d.privacy !== undefined ? !!d.privacy : (health ? pickBool(health.privacy) : null),
      };
      auditApp(user, 'app.voice.silence', device.sn, { on, ok: true, muted: out.muted, voicePaused: out.voicePaused }, req);
      json(res, 200, out);
      return;
    }

    if (sub === 'privacy/events' && method === 'GET') {
      if (!['owner', 'family'].includes(access.relation)) {
        json(res, 403, { ok: false, code: 'forbidden', error: '仅主人或家人可查看隐私审计事件' });
        return;
      }
      const limitParam = url.searchParams.get('limit');
      const limit = limitParam === null || limitParam === '' ? 50 : clampInt(limitParam, 1, 200, 50);
      const r = await companionDirect.privacyEvents(device, limit);
      const d = (r && r.data) || {};
      if (!r || !r.ok || d.ok === false) {
        const upstream = Number(r && r.status);
        const outStatus = r && r.ok ? 409 : (upstream >= 400 && upstream < 500 ? upstream : 502);
        auditApp(user, 'app.privacy.events.read', device.sn, { limit, ok: false, status: outStatus, code: d.code || '' }, req);
        json(res, outStatus, {
          ok: false,
          code: d.code || (r && r.ok ? 'privacy_events_failed' : 'companion_unavailable'),
          error: d.error || d.message || '隐私审计事件读取失败',
          retryable: outStatus >= 500,
        });
        return;
      }
      const rawEvents = Array.isArray(d.events) ? d.events : [];
      const events = rawEvents.slice(-limit).map((ev) => {
        if (!ev || typeof ev !== 'object') return null;
        const item = {};
        for (const [k, v] of Object.entries(ev)) {
          if (/token|secret|password|authorization|cookie/i.test(k)) continue;
          if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) item[k] = v;
        }
        return item;
      }).filter(Boolean);
      const out = {
        ok: true,
        deviceId: device.id,
        privacy: d.privacy !== undefined ? !!d.privacy : null,
        count: events.length,
        events,
      };
      auditApp(user, 'app.privacy.events.read', device.sn, { limit, ok: true, count: events.length }, req);
      json(res, 200, out);
      return;
    }

    if (sub === 'vision/snapshot' && method === 'GET') {
      if (!['owner', 'family', 'staff'].includes(access.relation)) {
        json(res, 403, { ok: false, error: '访客不可查看机器人画面' });
        return;
      }
      if (!rateLimit(`vision:${user.id}`, 40, 60 * 1000)) { json(res, 429, { ok: false, error: '画面刷新太频繁' }); return; }
      try {
        const frame = await remoteProxy.snapshot(device);
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': frame.length,
          'Cache-Control': 'no-store',
        });
        res.end(frame);
      } catch (e) {
        const status = Number(e && e.status);
        json(res, status >= 400 && status < 600 ? status : 502, { ok: false, error: e.message });
      }
      return;
    }

    if (sub === 'remote/move' && method === 'POST') {
      if (!['owner', 'family', 'staff'].includes(access.relation)) { json(res, 403, { ok: false, error: '没有遥控权限' }); return; }
      if (!rateLimit(`rmove:${user.id}`, 150, 60 * 1000)) { json(res, 429, { ok: false, error: '遥控操作太频繁' }); return; }
      const body = await readBody(req);
      const dir = String(body.dir || '');
      const step = Math.min(5, Math.max(1, Number(body.step) || 2));
      if (!['left', 'right', 'forward', 'backward'].includes(dir)) { json(res, 400, { ok: false, error: '方向无效' }); return; }
      try {
        const r = await remoteProxy.request(device, `/api/move?dir=${encodeURIComponent(dir)}&step=${step}`);
        const ok = r.status === 200 && r.data && r.data.ok;
        if (ok) auditApp(user, 'app.remote.move', device.sn, { dir }, req);
        json(res, ok ? 200 : 502, {
          ok,
          detail: (r.data && r.data.detail) || String(r.text || '').slice(0, 200),
        });
      } catch (e) {
        json(res, 502, { ok: false, error: e.message });
      }
      return;
    }

    if (sub === 'remote/stop' && method === 'POST') {
      if (!['owner', 'family', 'staff'].includes(access.relation)) { json(res, 403, { ok: false, error: '没有遥控权限' }); return; }
      if (!rateLimit(`rstop:${user.id}`, 60, 60 * 1000)) { json(res, 429, { ok: false, error: '操作太频繁' }); return; }
      try {
        const r = await remoteProxy.request(device, '/api/stop');
        const ok = r.status === 200 && r.data && r.data.ok;
        if (ok) auditApp(user, 'app.remote.stop', device.sn, {}, req);
        json(res, ok ? 200 : 502, { ok, detail: r.data || {} });
      } catch (e) {
        json(res, 502, { ok: false, error: e.message });
      }
      return;
    }

    if (sub === 'remote/status' && method === 'GET') {
      try {
        const r = await remoteProxy.request(device, '/api/status');
        json(res, r.status === 200 ? 200 : 502, r.data || { ok: false, error: 'status unavailable' });
      } catch (e) {
        json(res, 502, { ok: false, error: e.message });
      }
      return;
    }

    if (sub === 'turns' && method === 'POST') {
      if (!rateLimit(`turn:${user.id}`, 15, 60 * 1000)) { json(res, 429, { ok: false, error: '对话太频繁，请稍后再试' }); return; }
      readBody(req).then(async (body) => {
        const text = String(body.text || '').trim().slice(0, 500);
        if (!text) { json(res, 400, { ok: false, error: '请输入内容' }); return; }
        const speak = !!body.speak && ['owner', 'family', 'staff'].includes(access.relation);
        const r = await hub.turn(device.sn, text, { speak, personKey: `appu_${user.id}`, historyKey: `appu_${user.id}` });
        auditApp(user, 'app.turn', device.sn, { text: text.slice(0, 60), ok: r.ok, speak }, req);
        if (r.ok) serviceDesk.event({ appUserId: user.id, deviceId: device.id, orgId: device.org_id, type: 'app.turn', payload: { text: text.slice(0, 40) } });
        const data = r.data || {};
        json(res, r.ok ? 200 : (r.status || 502), {
          ok: r.ok,
          reply: data.reply || data.content || '',
          sources: data.sources || [],
          model: data.model || '',
          provider: data.provider || '',
          spoken: !!data.spoken,
          metrics: data.metrics || null,
          error: r.ok ? '' : (data.error || '对话失败'),
        });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    if (sub === 'turns' && method === 'GET') {
      const rows = db.all(
        `SELECT id, user_text, assistant_text, model, kb_sources, total_ms, error, ts
         FROM turns WHERE device_id = ? ORDER BY ts DESC LIMIT 30`, device.id
      );
      json(res, 200, {
        ok: true,
        turns: rows.map((t) => ({
          id: t.id, user: t.user_text, assistant: t.assistant_text, model: t.model,
          sources: parseJson(t.kb_sources, []), totalMs: t.total_ms || 0, error: t.error || '', ts: t.ts,
        })),
      });
      return;
    }

    if (sub === 'actions' && method === 'GET') {
      const rows = db.all(
        "SELECT id, name, display_name, category, group_name, tags, duration_ms, source_type, aliases FROM action_packs WHERE status = 'published' ORDER BY sort_order, id"
      );
      json(res, 200, {
        ok: true,
        actions: rows.map((a) => ({
          id: a.id, name: a.name, displayName: a.display_name || a.name, category: a.category || '',
          group: a.group_name || '', tags: parseJson(a.tags, []), durationMs: a.duration_ms || 0,
          sourceType: a.source_type || 'ubx', aliases: parseJson(a.aliases, []),
        })),
      });
      return;
    }

    if (sub === 'expressions' && method === 'GET') {
      const q = String(url.searchParams.get('q') || '').trim();
      const category = String(url.searchParams.get('category') || '').trim();
      const page = clampInt(url.searchParams.get('page'), 1, 1000, 1);
      const pageSize = clampInt(url.searchParams.get('pageSize'), 1, 60, 24);
      const where = ["status = 'published'"]; const args = [];
      if (q) { where.push('(name LIKE ? OR code LIKE ? OR expression_key LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
      if (category) { where.push('category = ?'); args.push(category); }
      const base = `FROM expressions WHERE ${where.join(' AND ')}`;
      const previewable = await previewableFor(device);
      const all = db.all(
        `SELECT id, code, name, expression_key, category, mood, duration_ms, frames, sort_order ${base} ORDER BY sort_order, id`,
        ...args
      ).map((e) => {
        const key = e.expression_key || e.code;
        const hasPreview = previewable.has(key);
        return {
          id: e.id, code: e.code, name: e.name, key,
          category: e.category || '未分类', mood: e.mood || '', durationMs: e.duration_ms || 0, frames: e.frames || 0,
          hasPreview, sortOrder: e.sort_order || 0,
          imageUrl: hasPreview ? '/api/app/v1/expression-assets/' + encodeURIComponent(key) + '?deviceId=' + device.id : '',
        };
      });
      all.sort((a, b) => (Number(b.hasPreview) - Number(a.hasPreview)) || (a.sortOrder - b.sortOrder) || (a.id - b.id));
      const total = all.length;
      const rows = all.slice((page - 1) * pageSize, page * pageSize);
      json(res, 200, {
        ok: true, total, page, pageSize,
        expressions: rows,
        categories: db.all("SELECT category, COUNT(*) AS c FROM expressions WHERE status = 'published' GROUP BY category ORDER BY c DESC").map((x) => ({ name: x.category, count: x.c })),
      });
      return;
    }

    if (sub === 'reminders' && method === 'GET') {
      hub.command(device.sn, 'reminder-list', {}).then((r) => {
        const data = r.data || {};
        json(res, r.ok ? 200 : (r.status || 502), {
          ok: r.ok && data.ok !== false,
          reminders: Array.isArray(data.reminders) ? data.reminders : (Array.isArray(data) ? data : []),
          error: r.ok ? '' : (data.error || '读取提醒失败'),
        });
      });
      return;
    }

    if (sub === 'reminders' && method === 'POST') {
      readBody(req).then((body) => {
        const at = Number(body.at);
        const text = String(body.text || '').trim().slice(0, 120);
        const repeat = ['none', 'daily', 'weekdays'].includes(body.repeat) ? body.repeat : 'none';
        if (!text || !Number.isFinite(at) || at < now() + 5000) {
          json(res, 400, { ok: false, error: '请填写提醒内容和未来时间' });
          return;
        }
        hub.command(device.sn, 'reminder-add', { at, text, repeat }).then((r) => {
          const data = r.data || {};
          auditApp(user, 'app.reminder.add', device.sn, { text, at, repeat, ok: r.ok }, req);
          json(res, r.ok && data.ok !== false ? 200 : (r.status || 502), {
            ok: r.ok && data.ok !== false, id: data.id || 0, error: r.ok ? '' : (data.error || '新增提醒失败'),
          });
        });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    const reminderMatch = /^reminders\/(\d+)$/.exec(sub);
    if (reminderMatch && method === 'DELETE') {
      hub.command(device.sn, 'reminder-delete', { id: Number(reminderMatch[1]) }).then((r) => {
        const data = r.data || {};
        auditApp(user, 'app.reminder.delete', device.sn, { id: reminderMatch[1], ok: r.ok }, req);
        json(res, r.ok && data.ok !== false ? 200 : (r.status || 502), { ok: r.ok && data.ok !== false, error: r.ok ? '' : (data.error || '删除失败') });
      });
      return;
    }

    if (sub === 'faces' && method === 'GET') {
      hub.command(device.sn, 'face-list', {}).then((r) => {
        const data = r.data || {};
        json(res, r.ok ? 200 : (r.status || 502), {
          ok: r.ok && data.ok !== false,
          faces: Array.isArray(data.faces) ? data.faces : [],
          error: r.ok ? '' : (data.error || '读取人脸库失败'),
        });
      });
      return;
    }

    if (sub === 'faces/register' && method === 'POST') {
      readBody(req).then((body) => {
        const name = String(body.name || '').trim().slice(0, 20);
        if (!name) { json(res, 400, { ok: false, error: '请填写称呼' }); return; }
        hub.command(device.sn, 'face-register', { name }).then((r) => {
          const data = r.data || {};
          auditApp(user, 'app.face.register', device.sn, { name, ok: r.ok }, req);
          json(res, r.ok && data.ok !== false ? 200 : (r.status || 502), {
            ok: r.ok && data.ok !== false,
            id: data.id || '', detail: data.detail || '', error: r.ok ? '' : (data.error || '人脸注册失败'),
          });
        });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    const faceMatch = /^faces\/([^/]+)$/.exec(sub);
    if (faceMatch && method === 'DELETE') {
      hub.command(device.sn, 'face-forget', { id: decodeURIComponent(faceMatch[1]) }).then((r) => {
        const data = r.data || {};
        auditApp(user, 'app.face.forget', device.sn, { id: faceMatch[1], ok: r.ok }, req);
        json(res, r.ok && data.ok !== false ? 200 : (r.status || 502), { ok: r.ok && data.ok !== false, error: r.ok ? '' : (data.error || '删除失败') });
      });
      return;
    }

    if (sub === 'sensor' && method === 'GET') {
      hub.command(device.sn, 'sensor', {}).then((r) => {
        const data = r.data || {};
        json(res, r.ok ? 200 : (r.status || 502), {
          ok: r.ok && data.ok !== false,
          sensor: data.sensor || data,
          error: r.ok ? '' : (data.error || '读取传感器失败'),
        });
      });
      return;
    }

    if (sub === 'handoff' && method === 'POST') {
      readBody(req).then((body) => {
        const reason = String(body.reason || '用户请求人工协助').slice(0, 200);
        const summary = String(body.summary || '').slice(0, 500);
        const r = db.run('INSERT INTO handoffs (device_id, person_key, reason, summary, status, created_at) VALUES (?,?,?,?,?,?)',
          device.id, `appu_${user.id}`, reason, summary, 'pending', now());
        auditApp(user, 'app.handoff', device.sn, { handoffId: Number(r.lastInsertRowid), reason }, req);
        serviceDesk.event({ appUserId: user.id, deviceId: device.id, orgId: device.org_id, type: 'handoff.create', payload: { handoffId: Number(r.lastInsertRowid), reason } });
        json(res, 200, { ok: true, handoffId: Number(r.lastInsertRowid) });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    if (sub === 'tickets' && method === 'POST') {
      if (!rateLimit(`ticket:${user.id}`, 6, 60 * 1000)) { json(res, 429, { ok: false, error: '取号太频繁，请稍后再试' }); return; }
      readBody(req).then((body) => {
        const out = serviceDesk.createTicket({
          device, user, serviceType: body.serviceType, name: body.name, phone: body.phone,
        });
        auditApp(user, 'app.ticket.create', device.sn, { ticketId: out.ticket.id, ticketNo: out.ticket.ticketNo }, req);
        json(res, 200, { ok: true, existing: !!out.existing, ticket: out.ticket });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    if (sub === 'tickets/current' && method === 'GET') {
      const row = serviceDesk.activeFor(device.id, user.id);
      const last = db.get(
        "SELECT * FROM service_tickets WHERE device_id = ? AND app_user_id = ? AND status = 'done' AND done_at >= ? ORDER BY done_at DESC LIMIT 1",
        device.id, user.id, now() - 7 * 86400000
      );
      json(res, 200, {
        ok: true,
        ticket: row ? serviceDesk.ticketDto(row) : null,
        lastDone: last ? serviceDesk.ticketDto(last) : null,
      });
      return;
    }

    const ticketCancel = /^tickets\/(\d+)\/cancel$/.exec(sub);
    if (ticketCancel && method === 'POST') {
      const ok = serviceDesk.cancelTicket(device.id, user.id, Number(ticketCancel[1]));
      auditApp(user, 'app.ticket.cancel', device.sn, { ticketId: Number(ticketCancel[1]), ok }, req);
      json(res, ok ? 200 : 409, { ok, error: ok ? '' : '当前号不可取消' });
      return;
    }

    if (sub === 'reviews' && method === 'POST') {
      if (!rateLimit(`review:${user.id}`, 6, 60 * 1000)) { json(res, 429, { ok: false, error: '提交太频繁' }); return; }
      readBody(req).then((body) => {
        const out = serviceDesk.createReview({
          device, user, ticketId: body.ticketId, rating: body.rating, tags: body.tags, comment: body.comment,
        });
        if (out.error) { json(res, 400, { ok: false, error: out.error }); return; }
        auditApp(user, 'app.review', device.sn, { reviewId: out.review.id, rating: out.review.rating }, req);
        json(res, 200, { ok: true, review: { id: out.review.id, rating: out.review.rating } });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    if (sub === 'reviews/mine' && method === 'GET') {
      const ticketId = Number(url.searchParams.get('ticketId') || 0);
      const row = serviceDesk.myReview(device.id, user.id, ticketId);
      json(res, 200, { ok: true, review: row ? { id: row.id, rating: row.rating, tags: parseJson(row.tags, []), comment: row.comment || '', createdAt: row.created_at } : null });
      return;
    }

    if (sub === 'appointments/slots' && method === 'GET') {
      const date = String(url.searchParams.get('date') || new Date().toISOString().slice(0, 10));
      const serviceType = String(url.searchParams.get('serviceType') || 'other');
      json(res, 200, { ok: true, date, serviceType, capacity: appointments.CAPACITY, slots: appointments.slotStats(device, date, serviceType) });
      return;
    }

    if (sub === 'appointments' && method === 'POST') {
      if (!rateLimit(`appt:${user.id}`, 8, 60 * 1000)) { json(res, 429, { ok: false, error: '预约太频繁' }); return; }
      readBody(req).then((body) => {
        const out = appointments.createAppointment({
          device, user, date: body.date, slot: body.slot, serviceType: body.serviceType,
          name: body.name, phone: body.phone,
        });
        if (out.error) { json(res, 400, { ok: false, error: out.error }); return; }
        auditApp(user, 'app.appointment.create', device.sn, { id: out.appointment.id, date: out.appointment.date, slot: out.appointment.slot }, req);
        json(res, 200, { ok: true, existing: !!out.existing, appointment: out.appointment });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    if (sub === 'appointments/mine' && method === 'GET') {
      json(res, 200, { ok: true, appointments: appointments.listMine(device.id, user.id) });
      return;
    }

    const apptMatch = /^appointments\/(\d+)\/(cancel|checkin)$/.exec(sub);
    if (apptMatch && method === 'POST') {
      if (apptMatch[2] === 'cancel') {
        const ok = appointments.cancelAppointment(device.id, user.id, Number(apptMatch[1]));
        auditApp(user, 'app.appointment.cancel', device.sn, { id: Number(apptMatch[1]), ok }, req);
        json(res, ok ? 200 : 409, { ok, error: ok ? '' : '当前预约不可取消' });
        return;
      }
      const row = db.get('SELECT * FROM service_appointments WHERE id = ? AND device_id = ? AND app_user_id = ?', Number(apptMatch[1]), device.id, user.id);
      if (!row) { json(res, 404, { ok: false, error: '预约不存在' }); return; }
      const out = appointments.checkinAppointment(row, device, user);
      if (out.error) { json(res, 409, { ok: false, error: out.error }); return; }
      auditApp(user, 'app.appointment.checkin', device.sn, { id: row.id, ticketId: out.ticket.id }, req);
      json(res, 200, { ok: true, appointment: out.appointment, ticket: out.ticket });
      return;
    }

    if (sub === 'anniversaries' && method === 'GET') {
      if (!['owner', 'family'].includes(access.relation)) { json(res, 403, { ok: false, error: '仅主人或家人可查看' }); return; }
      json(res, 200, { ok: true, anniversaries: anniversaries.list(device.id) });
      return;
    }

    if (sub === 'anniversaries' && method === 'POST') {
      if (!['owner', 'family'].includes(access.relation)) { json(res, 403, { ok: false, error: '仅主人或家人可设置' }); return; }
      readBody(req).then((body) => {
        const out = anniversaries.create({ device, user, title: body.title, personName: body.personName, kind: body.kind, month: body.month, day: body.day, year: body.year, programCode: body.programCode });
        if (out.error) { json(res, 400, { ok: false, error: out.error }); return; }
        auditApp(user, 'app.anniversary.create', device.sn, { id: out.anniversary.id, title: out.anniversary.title }, req);
        serviceDesk.event({ appUserId: user.id, deviceId: device.id, orgId: device.org_id, type: 'anniversary.create', payload: { id: out.anniversary.id } });
        json(res, 200, { ok: true, anniversary: out.anniversary });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    const annivMatch = /^anniversaries\/(\d+)$/.exec(sub);
    if (annivMatch && method === 'DELETE') {
      if (!['owner', 'family'].includes(access.relation)) { json(res, 403, { ok: false, error: '仅主人或家人可删除' }); return; }
      const ok = anniversaries.remove(device.id, Number(annivMatch[1]));
      auditApp(user, 'app.anniversary.delete', device.sn, { id: Number(annivMatch[1]), ok }, req);
      json(res, ok ? 200 : 404, { ok });
      return;
    }

    const annivToggle = /^anniversaries\/(\d+)\/toggle$/.exec(sub);
    if (annivToggle && method === 'POST') {
      if (!['owner', 'family'].includes(access.relation)) { json(res, 403, { ok: false, error: '仅主人或家人可修改' }); return; }
      readBody(req).then((body) => {
        const out = anniversaries.toggle(device.id, Number(annivToggle[1]), !!body.enabled);
        if (!out) { json(res, 404, { ok: false, error: '纪念日不存在' }); return; }
        json(res, 200, { ok: true, anniversary: out });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    if (sub === 'messages' && method === 'POST') {
      if (!['owner', 'family'].includes(access.relation)) { json(res, 403, { ok: false, error: '仅主人或家人可留言' }); return; }
      if (!rateLimit(`msg:${user.id}`, 10, 60 * 1000)) { json(res, 429, { ok: false, error: '发送太频繁' }); return; }
      readBody(req, 4 * 1024 * 1024).then(async (body) => {
        const out = family.createMessage({
          device, user, text: body.text, audioBase64: body.audioBase64, audioFormat: body.audioFormat,
          toName: body.toName, parentId: body.parentId, playNow: body.playNow !== false,
        });
        if (out.error) { json(res, 400, { ok: false, error: out.error }); return; }
        const delivered = await out.deliver;
        auditApp(user, 'app.family.message', device.sn, { messageId: out.message.id, hasAudio: out.message.hasAudio, played: delivered.ok }, req);
        serviceDesk.event({ appUserId: user.id, deviceId: device.id, orgId: device.org_id, type: 'family.message', payload: { messageId: out.message.id, hasAudio: out.message.hasAudio } });
        json(res, 200, { ok: true, message: delivered.message, delivered: delivered.ok, deliveryError: delivered.error || '', voiceUsed: delivered.voice || '' });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    if (sub === 'messages' && method === 'GET') {
      if (!['owner', 'family'].includes(access.relation)) { json(res, 403, { ok: false, error: '仅主人或家人可查看' }); return; }
      json(res, 200, { ok: true, messages: family.listMessages(device.id, Number(url.searchParams.get('limit') || 30)) });
      return;
    }

    const msgPlay = /^messages\/(\d+)\/play$/.exec(sub);
    if (msgPlay && method === 'POST') {
      if (!['owner', 'family'].includes(access.relation)) { json(res, 403, { ok: false, error: '仅主人或家人可播放' }); return; }
      family.playMessage(device, Number(msgPlay[1])).then((out) => {
        if (out.error) { json(res, 404, { ok: false, error: out.error }); return; }
        auditApp(user, 'app.family.play', device.sn, { messageId: Number(msgPlay[1]), played: out.ok }, req);
        json(res, 200, { ok: true, message: out.message, delivered: out.ok, deliveryError: out.error || '', voiceUsed: out.voice || '' });
      });
      return;
    }

    if (sub === 'rituals' && method === 'GET') {
      if (!['owner', 'family'].includes(access.relation)) { json(res, 403, { ok: false, error: '仅主人或家人可查看' }); return; }
      const list = performance.listSchedules({ deviceId: device.id }).filter((x) => RITUAL_CODES.has(x.programCode));
      json(res, 200, { ok: true, rituals: list });
      return;
    }

    if (sub === 'rituals' && method === 'POST') {
      if (!['owner', 'family'].includes(access.relation)) { json(res, 403, { ok: false, error: '仅主人或家人可设置' }); return; }
      readBody(req).then((body) => {
        if (!RITUAL_CODES.has(String(body.programCode || ''))) { json(res, 400, { ok: false, error: '该节目不能作为家庭仪式' }); return; }
        const out = performance.createSchedule({
          deviceId: device.id, programCode: body.programCode, timeOfDay: body.timeOfDay || body.time,
          weekdays: body.weekdays, name: body.name || '家庭仪式',
        }, { name: user.nickname || '家人' });
        if (out.error) { json(res, 400, { ok: false, error: out.error }); return; }
        auditApp(user, 'app.ritual.create', device.sn, { scheduleId: out.schedule.id, program: body.programCode }, req);
        json(res, 200, { ok: true, ritual: out.schedule });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    const ritualMatch = /^rituals\/(\d+)$/.exec(sub);
    if (ritualMatch && method === 'DELETE') {
      if (!['owner', 'family'].includes(access.relation)) { json(res, 403, { ok: false, error: '仅主人或家人可删除' }); return; }
      const row = db.get('SELECT * FROM performance_schedules WHERE id = ?', Number(ritualMatch[1]));
      if (!row || row.device_id !== device.id) { json(res, 404, { ok: false, error: '仪式不存在' }); return; }
      performance.deleteSchedule(row.id);
      auditApp(user, 'app.ritual.delete', device.sn, { scheduleId: row.id }, req);
      json(res, 200, { ok: true });
      return;
    }

    const ritualToggle = /^rituals\/(\d+)\/toggle$/.exec(sub);
    if (ritualToggle && method === 'POST') {
      if (!['owner', 'family'].includes(access.relation)) { json(res, 403, { ok: false, error: '仅主人或家人可修改' }); return; }
      readBody(req).then((body) => {
        const row = db.get('SELECT * FROM performance_schedules WHERE id = ?', Number(ritualToggle[1]));
        if (!row || row.device_id !== device.id) { json(res, 404, { ok: false, error: '仪式不存在' }); return; }
        const out = performance.updateSchedule(row.id, { enabled: !!body.enabled });
        if (out && out.error) { json(res, 400, { ok: false, error: out.error }); return; }
        auditApp(user, 'app.ritual.toggle', device.sn, { scheduleId: row.id, enabled: !!body.enabled }, req);
        json(res, 200, { ok: true, ritual: out.schedule });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    if (sub === 'members' && method === 'GET') {
      if (access.relation !== 'owner' && access.relation !== 'staff') {
        json(res, 403, { ok: false, error: '仅主人或服务站员工可查看成员' });
        return;
      }
      const members = db.all(
        `SELECT m.relation, m.expires_at, m.created_at, u.id AS userId, u.nickname, u.avatar
         FROM app_device_members m JOIN app_users u ON u.id = m.user_id
         WHERE m.device_id = ? AND (m.expires_at IS NULL OR m.expires_at > ?) ORDER BY m.id`,
        device.id, now()
      );
      json(res, 200, {
        ok: true,
        members: members.map((m) => ({
          userId: m.userId, nickname: m.nickname, avatar: m.avatar, relation: m.relation,
          expiresAt: m.expires_at || null, isSelf: m.userId === user.id,
        })),
        codes: listCodes({ deviceId: device.id, limit: 20 }).filter((c) => c.status === 'active'),
      });
      return;
    }

    if (sub === 'members/code' && method === 'POST') {
      if (access.relation !== 'owner' && access.relation !== 'staff') {
        json(res, 403, { ok: false, error: '仅主人或服务站员工可生成邀请码' });
        return;
      }
      readBody(req).then((body) => {
        const relation = ['family', 'visitor'].includes(body.relation) ? body.relation : 'family';
        if (relation === 'owner' && !isStaffUser(user)) { json(res, 403, { ok: false, error: '仅服务站员工可授权主人' }); return; }
        const issued = issueCode(device, {
          relation, ttlSeconds: body.ttlSeconds, note: body.note,
        }, { id: user.id, name: user.nickname });
        auditApp(user, 'app.member.code', device.sn, { relation, codeId: issued.id }, req);
        json(res, 200, { ok: true, code: issued });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }

    const memberMatch = /^members\/(\d+)$/.exec(sub);
    if (memberMatch && method === 'DELETE') {
      if (access.relation !== 'owner' && access.relation !== 'staff') {
        json(res, 403, { ok: false, error: '仅主人或服务站员工可移除成员' });
        return;
      }
      const targetId = Number(memberMatch[1]);
      const target = memberRow(targetId, device.id);
      if (!target) { json(res, 404, { ok: false, error: '成员不存在' }); return; }
      if (targetId === user.id) { json(res, 400, { ok: false, error: '请在“我的-解绑设备”中退出该设备' }); return; }
      db.run('DELETE FROM app_device_members WHERE user_id = ? AND device_id = ?', targetId, device.id);
      auditApp(user, 'app.member.remove', device.sn, { targetId }, req);
      json(res, 200, { ok: true });
      return;
    }

    if (sub === 'performances' && method === 'GET') {
      const list = await appProgramList(user, device);
      json(res, 200, {
        ok: true,
        programs: list.programs,
        downloads: list.downloads,
        downloadedCodes: list.downloadedCodes,
        activeRun: performance.activeRun(device.id),
      });
      return;
    }

    const downloadMatch = /^performances\/([a-z0-9_]+)\/download$/.exec(sub);
    if (downloadMatch && (method === 'POST' || method === 'DELETE')) {
      if (access.relation === 'visitor') { json(res, 403, { ok: false, error: '访客不能管理下载' }); return; }
      const program = performance.getProgram(downloadMatch[1]);
      if (!program) { json(res, 404, { ok: false, error: '节目不存在' }); return; }
      if (!contentMarket.canUseProgram(program.code, device.org_id)) {
        json(res, 403, { ok: false, error: '该节目需在内容市场领取/授权后使用' });
        return;
      }
      if (!isStaffUser(user) && !(program.audiences || []).includes('c')) {
        json(res, 403, { ok: false, error: '该节目仅服务站可用' });
        return;
      }
      if (method === 'POST') {
        const saved = performance.saveDownload(user.id, device.id, program);
        auditApp(user, 'app.perf.download', device.sn, { program: program.code }, req);
        serviceDesk.event({ appUserId: user.id, deviceId: device.id, orgId: device.org_id, type: 'perf.download', payload: { program: program.code } });
        json(res, 200, { ok: true, program: Object.assign({}, saved, { eligibility: performance.eligibility(saved, device) }) });
        return;
      }
      performance.removeDownload(user.id, device.id, program.code);
      auditApp(user, 'app.perf.undownload', device.sn, { program: program.code }, req);
      serviceDesk.event({ appUserId: user.id, deviceId: device.id, orgId: device.org_id, type: 'perf.download.remove', payload: { program: program.code } });
      json(res, 200, { ok: true });
      return;
    }

    const perfMatch = /^performances\/([a-z0-9_]+)\/(preview|start)$/.exec(sub);
    if (perfMatch && method === 'POST') {
      let program = performance.getProgram(perfMatch[1]);
      if (!program || program.status !== 'published') {
        program = performance.getDownload(user.id, device.id, perfMatch[1]);
      }
      if (!program) { json(res, 404, { ok: false, error: '节目不存在或未上架' }); return; }
      if (!contentMarket.canUseProgram(program.code, device.org_id)) {
        json(res, 403, { ok: false, error: '该节目需在内容市场领取/授权后使用' });
        return;
      }
      if (perfMatch[2] === 'start') {
        if (!isStaffUser(user) && !(program.audiences || []).includes('c')) {
          json(res, 403, { ok: false, error: '该节目仅服务站可用' });
          return;
        }
        if (access.relation === 'visitor') { json(res, 403, { ok: false, error: '访客不能启动表演' }); return; }
        if (!['owner', 'family', 'staff', 'advisor'].includes(access.relation)) { json(res, 403, { ok: false, error: '当前身份不能启动表演' }); return; }
        if (!rateLimit(`show:${user.id}`, 6, 60 * 1000)) { json(res, 429, { ok: false, error: '开演太频繁，请稍后再试' }); return; }
      }
      const actor = { appUserId: user.id, name: user.nickname || String(user.id) };
      const nowDate = new Date();
      const vars = {
        viewer: user.nickname && user.nickname !== '微信用户' ? user.nickname : '',
        date: `${nowDate.getMonth() + 1}月${nowDate.getDate()}日`,
        greeting: nowDate.getHours() < 11 ? '早上好' : nowDate.getHours() < 18 ? '下午好' : '晚上好',
      };
      if (perfMatch[2] !== 'preview') { try { await performance.refreshAudioAvailability(device); } catch { /* best effort */ } }
      const out = perfMatch[2] === 'preview'
        ? { run: performance.preview(program, device, actor, { vars }) }
        : performance.start(program, device, actor, { vars });
      if (out.error) { json(res, out.error.status, out.error.body); return; }
      auditApp(user, `app.perf.${perfMatch[2]}`, device.sn, { program: program.code, runId: out.run.id }, req);
      if (perfMatch[2] === 'start') serviceDesk.event({ appUserId: user.id, deviceId: device.id, orgId: device.org_id, type: 'perf.start', payload: { program: program.code } });
      json(res, 200, { ok: true, run: out.run });
      return;
    }

    if (sub === 'performances/active' && method === 'GET') {
      json(res, 200, { ok: true, run: performance.activeRun(device.id) });
      return;
    }

    if (sub === 'performances/stop' && method === 'POST') {
      if (access.relation === 'visitor') { json(res, 403, { ok: false, error: '访客不能停止表演' }); return; }
      const run = performance.stop(device);
      auditApp(user, 'app.perf.stop', device.sn, { runId: run ? run.id : 0 }, req);
      json(res, 200, { ok: true, run });
      return;
    }

    const perfRunMatch = /^performances\/runs\/(\d+)$/.exec(sub);
    if (perfRunMatch && method === 'GET') {
      const run = performance.getRun(Number(perfRunMatch[1]));
      if (!run || run.deviceId !== device.id) { json(res, 404, { ok: false, error: '演出记录不存在' }); return; }
      json(res, 200, { ok: true, run });
      return;
    }

    if (sub === 'members/me' && method === 'DELETE') {
      if (access.relation === 'staff') { json(res, 400, { ok: false, error: '员工无需解绑，请联系管理员调整机构' }); return; }
      db.run('DELETE FROM app_device_members WHERE user_id = ? AND device_id = ?', user.id, device.id);
      auditApp(user, 'app.unbind', device.sn, {}, req);
      json(res, 200, { ok: true });
      return;
    }

    json(res, 404, { ok: false, error: '接口不存在' });
    return;
  }

  if (pathname === '/api/app/v1/notifications' && method === 'GET') {
    const limitRaw = url.searchParams.get('limit');
    const limit = limitRaw === null || limitRaw === '' ? 50 : clampInt(limitRaw, 1, 100, 50);
    const unreadOnly = ['1', 'true'].includes(String(url.searchParams.get('unread') || '').toLowerCase());
    const rows = db.all(
      `SELECT n.*, d.name AS device_name FROM app_notifications n LEFT JOIN devices d ON d.id = n.device_id
       WHERE n.app_user_id = ? ${unreadOnly ? 'AND n.read_at IS NULL' : ''}
       ORDER BY n.created_at DESC, n.id DESC LIMIT ?`, user.id, limit
    );
    const unreadCount = Number(db.get('SELECT COUNT(*) AS c FROM app_notifications WHERE app_user_id = ? AND read_at IS NULL', user.id).c) || 0;
    json(res, 200, {
      ok: true,
      unreadCount,
      notifications: rows.map((n) => ({
        id: n.id, type: n.type, title: n.title || '', body: n.body || '',
        deviceId: n.device_id || null, deviceName: n.device_name || '', orgId: n.org_id || null,
        relatedType: n.related_type || '', relatedId: n.related_id || null,
        payload: parseJson(n.payload, {}), read: !!n.read_at, readAt: n.read_at || null, createdAt: n.created_at,
      })),
    });
    return;
  }

  const notifRead = /^\/api\/app\/v1\/notifications\/(\d+)\/read$/.exec(pathname);
  if (notifRead && method === 'POST') {
    const row = db.get('SELECT * FROM app_notifications WHERE id = ? AND app_user_id = ?', Number(notifRead[1]), user.id);
    if (!row) { json(res, 404, { ok: false, code: 'notification_not_found', error: '通知不存在' }); return; }
    if (!row.read_at) db.run('UPDATE app_notifications SET read_at = ? WHERE id = ?', now(), row.id);
    const fresh = db.get('SELECT n.*, d.name AS device_name FROM app_notifications n LEFT JOIN devices d ON d.id = n.device_id WHERE n.id = ?', row.id);
    const unreadCount = Number(db.get('SELECT COUNT(*) AS c FROM app_notifications WHERE app_user_id = ? AND read_at IS NULL', user.id).c) || 0;
    json(res, 200, {
      ok: true,
      unreadCount,
      notification: {
        id: fresh.id, type: fresh.type, title: fresh.title || '', body: fresh.body || '',
        deviceId: fresh.device_id || null, deviceName: fresh.device_name || '', orgId: fresh.org_id || null,
        relatedType: fresh.related_type || '', relatedId: fresh.related_id || null,
        payload: parseJson(fresh.payload, {}), read: !!fresh.read_at, readAt: fresh.read_at || null, createdAt: fresh.created_at,
      },
    });
    return;
  }

  if (pathname === '/api/app/v1/notifications/read-all' && method === 'POST') {
    const r = db.run('UPDATE app_notifications SET read_at = ? WHERE app_user_id = ? AND read_at IS NULL', now(), user.id);
    json(res, 200, { ok: true, updated: Number(r.changes) || 0, unreadCount: 0 });
    return;
  }

  if (pathname === '/api/app/v1/alerts' && method === 'GET') {
    const devices = visibleDevices(user);
    if (!devices.length) { json(res, 200, { ok: true, alerts: [] }); return; }
    const ids = devices.map((x) => x.device.id);
    const status = url.searchParams.get('status') === 'all' ? null : 'open';
    const rows = db.all(
      `SELECT a.*, d.name AS device_name FROM alerts a LEFT JOIN devices d ON d.id = a.device_id
       WHERE a.device_id IN (${ids.map(() => '?').join(',')}) ${status ? 'AND a.status = ?' : ''}
       ORDER BY a.created_at DESC LIMIT 50`,
      ...ids, ...(status ? [status] : [])
    );
    json(res, 200, {
      ok: true,
      alerts: rows.filter((a) => alertVisible(a, deviceState(a.device_id))).map((a) => ({
        id: a.id, type: a.type, severity: a.severity, message: a.message, status: a.status,
        deviceId: a.device_id, deviceName: a.device_name, createdAt: a.created_at, resolvedAt: a.resolved_at || null,
      })),
    });
    return;
  }

  if (pathname === '/api/app/v1/handoffs' && method === 'GET') {
    if (!isStaffUser(user)) { staffOnly(res); return; }
    const rows = db.all(
      `SELECT h.*, d.name AS device_name FROM handoffs h LEFT JOIN devices d ON d.id = h.device_id
       WHERE (? IS NULL OR d.org_id = ?) ORDER BY h.created_at DESC LIMIT 50`,
      user.org_id || null, user.org_id || null
    );
    json(res, 200, {
      ok: true,
      handoffs: rows.map((h) => ({
        id: h.id, ticket: h.ticket || '', deviceId: h.device_id, deviceName: h.device_name || '',
        personKey: h.person_key || '', reason: h.reason || '', summary: h.summary || '',
        status: h.status, createdAt: h.created_at,
      })),
    });
    return;
  }

  if (pathname === '/api/app/v1/staff/home' && method === 'GET') {
    if (!isStaffUser(user)) { staffOnly(res); return; }
    json(res, 200, Object.assign({ ok: true }, staffHomePayload(user)));
    return;
  }

  if (pathname === '/api/app/v1/staff/overview' && method === 'GET') {
    if (!isStaffUser(user)) { staffOnly(res); return; }
    const devices = visibleDevices(user).filter((x) => isStaffUser(user, { device: x.device, relation: x.relation }));
    const ids = devices.map((x) => x.device.id);
    const placeholders = ids.length ? ids.map(() => '?').join(',') : '0';
    const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
    const openAlertRows = ids.length ? db.all(
      `SELECT a.*, d.name AS device_name FROM alerts a LEFT JOIN devices d ON d.id = a.device_id
       WHERE a.status = 'open' AND a.device_id IN (${placeholders}) ORDER BY a.created_at DESC LIMIT 50`, ...ids
    ) : [];
    const openAlerts = openAlertRows.filter((a) => alertVisible(a, deviceState(a.device_id)));
    const service = user.org_id ? serviceDesk.summary({ orgIds: [user.org_id] }) : null;
    const waitingTickets = user.org_id ? serviceDesk.listTickets({ orgIds: [user.org_id], limit: 20 }) : [];
    const schedules = user.org_id ? performance.listSchedules({ orgId: user.org_id, today: true }).map((x) => Object.assign({}, x, {
      statusText: { running: '演出中', blocked: '未开演', blocked_by_battery: '电量不足', error: '失败' }[x.lastStatus] || (x.lastStatus || '待执行'),
      timeText: x.timeOfDay,
    })) : [];
    json(res, 200, {
      ok: true,
      org: user.org_id ? db.get('SELECT id, name FROM orgs WHERE id = ?', user.org_id) : null,
      devices: devices.map((x) => ({ ...deviceView(x.device, x.relation), expiresAt: x.expiresAt })),
      stats: {
        online: devices.filter((x) => deviceView(x.device, x.relation).online).length,
        openAlerts: openAlerts.length,
        pendingHandoffs: ids.length ? db.get(`SELECT COUNT(*) AS c FROM handoffs WHERE status = 'pending' AND device_id IN (${placeholders})`, ...ids).c : 0,
        todayTurns: ids.length ? db.get(`SELECT COUNT(*) AS c FROM turns WHERE ts >= ? AND device_id IN (${placeholders})`, todayStart.getTime(), ...ids).c : 0,
        activeCodes: ids.length ? db.get(`SELECT COUNT(*) AS c FROM app_bind_codes WHERE status = 'active' AND expires_at > ? AND device_id IN (${placeholders})`, now(), ...ids).c : 0,
      },
      alerts: openAlerts.slice(0, 10).map((a) => ({ id: a.id, type: a.type, severity: a.severity, message: a.message, deviceName: a.device_name, createdAt: a.created_at })),
      schedules,
      service,
      tickets: waitingTickets,
      handoffs: ids.length ? db.all(
        `SELECT h.*, d.name AS device_name FROM handoffs h LEFT JOIN devices d ON d.id = h.device_id
         WHERE h.status = 'pending' AND h.device_id IN (${placeholders}) ORDER BY h.created_at DESC LIMIT 10`, ...ids
      ).map((h) => ({ id: h.id, ticket: h.ticket || '', reason: h.reason || '', summary: h.summary || '', deviceName: h.device_name, createdAt: h.created_at })) : [],
    });
    return;
  }

  const schedRun = /^\/api\/app\/v1\/staff\/schedules\/(\d+)\/run$/.exec(pathname);
  if (schedRun && method === 'POST') {
    if (!isStaffUser(user)) { staffOnly(res); return; }
    const row = db.get('SELECT * FROM performance_schedules WHERE id = ?', Number(schedRun[1]));
    if (!row) { json(res, 404, { ok: false, error: '排期不存在' }); return; }
    const device = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', row.device_id);
    if (!device || !user.org_id || Number(device.org_id) !== Number(user.org_id)) { json(res, 403, { ok: false, error: '无权操作该设备' }); return; }
    if (!rateLimit(`schedrun:${user.id}`, 10, 60 * 1000)) { json(res, 429, { ok: false, error: '操作太频繁' }); return; }
    const out = performance.runSchedule(row.id, { appUserId: user.id, name: user.nickname || '服务站员工' }, { manual: true });
    if (out.error) { json(res, out.error.status, out.error.body); return; }
    auditApp(user, 'app.schedule.run', device.sn, { scheduleId: row.id, blocked: !!out.blocked, runId: out.run ? out.run.id : 0 }, req);
    json(res, out.blocked ? 409 : 200, { ok: !out.blocked, blocked: !!out.blocked, run: out.run, reason: out.reason || '' });
    return;
  }

  const handoffResolve = /^\/api\/app\/v1\/staff\/handoffs\/(\d+)\/resolve$/.exec(pathname);
  if (handoffResolve && method === 'POST') {
    if (!isStaffUser(user)) { staffOnly(res); return; }
    const h = db.get('SELECT * FROM handoffs WHERE id = ?', Number(handoffResolve[1]));
    const device = h && h.device_id ? db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', h.device_id) : null;
    if (!h || !user.org_id || !device || Number(device.org_id) !== Number(user.org_id)) { json(res, 404, { ok: false, error: '工单不存在' }); return; }
    db.run("UPDATE handoffs SET status = 'resolved' WHERE id = ?", h.id);
    auditApp(user, 'app.staff.handoff', device.sn, { handoffId: h.id, status: 'resolved' }, req);
    json(res, 200, { ok: true, handoffId: h.id, status: 'resolved' });
    return;
  }

  const alertResolve = /^\/api\/app\/v1\/staff\/alerts\/(\d+)\/resolve$/.exec(pathname);
  if (alertResolve && method === 'POST') {
    if (!isStaffUser(user)) { staffOnly(res); return; }
    const a = db.get('SELECT * FROM alerts WHERE id = ?', Number(alertResolve[1]));
    const device = a && a.device_id ? db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', a.device_id) : null;
    if (!a || !user.org_id || !device || Number(device.org_id) !== Number(user.org_id)) { json(res, 404, { ok: false, error: '告警不存在' }); return; }
    db.run("UPDATE alerts SET status = 'resolved', resolved_at = ? WHERE id = ?", now(), a.id);
    auditApp(user, 'app.staff.alert', device.sn, { alertId: a.id }, req);
    json(res, 200, { ok: true, alertId: a.id, status: 'resolved' });
    return;
  }

  if (pathname === '/api/app/v1/staff/tickets' && method === 'GET') {
    if (!isStaffUser(user)) { staffOnly(res); return; }
    const deviceId = Number(url.searchParams.get('deviceId') || 0);
    const status = String(url.searchParams.get('status') || '');
    if (deviceId) {
      const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', deviceId);
      if (!d || !user.org_id || Number(d.org_id) !== Number(user.org_id)) { json(res, 404, { ok: false, error: '设备不存在' }); return; }
    }
    json(res, 200, { ok: true, tickets: serviceDesk.listTickets({ orgIds: user.org_id ? [user.org_id] : [], deviceId, status, limit: 100 }), stats: serviceDesk.ticketStats({ orgIds: user.org_id ? [user.org_id] : [], deviceId }) });
    return;
  }

  const staffTicketAction = /^\/api\/app\/v1\/staff\/tickets\/(\d+)\/(call|serve|done|miss)$/.exec(pathname);
  if (staffTicketAction && method === 'POST') {
    if (!isStaffUser(user)) { staffOnly(res); return; }
    const row = db.get('SELECT * FROM service_tickets WHERE id = ?', Number(staffTicketAction[1]));
    const d = row ? db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', row.device_id) : null;
    if (!row || !d || !user.org_id || Number(d.org_id) !== Number(user.org_id)) { json(res, 404, { ok: false, error: '工单不存在' }); return; }
    const action = staffTicketAction[2];
    if (action === 'call') {
      readBody(req).then(async (body) => {
        const out = await serviceDesk.callTicket(row.id, { counter: body.counter, announce: body.announce === true, device: d });
        auditApp(user, 'app.staff.ticket.call', d.sn, { ticketId: row.id, counter: body.counter, announced: body.announce === true }, req);
        json(res, 200, { ok: true, ticket: out.ticket, announcement: out.announcement });
      }).catch((e) => json(res, 400, { ok: false, error: e.message }));
      return;
    }
    const status = action === 'serve' ? 'serving' : action === 'done' ? 'done' : 'missed';
    const out = serviceDesk.setTicketStatus(row.id, status);
    auditApp(user, `app.staff.ticket.${action}`, d.sn, { ticketId: row.id }, req);
    json(res, 200, { ok: true, ticket: out });
    return;
  }

  if (pathname === '/api/app/v1/staff/reviews' && method === 'GET') {
    if (!isStaffUser(user)) { staffOnly(res); return; }
    const deviceId = Number(url.searchParams.get('deviceId') || 0);
    const days = Number(url.searchParams.get('days') || 7);
    json(res, 200, { ok: true, ...serviceDesk.reviewStats({ orgIds: user.org_id ? [user.org_id] : [], deviceId, days }) });
    return;
  }

  if (pathname === '/api/app/v1/staff/journey' && method === 'GET') {
    if (!isStaffUser(user)) { staffOnly(res); return; }
    const days = Number(url.searchParams.get('days') || 7);
    json(res, 200, { ok: true, ...serviceDesk.journey({ orgIds: user.org_id ? [user.org_id] : [], days }) });
    return;
  }

  if (pathname === '/api/app/v1/staff/windows' && method === 'GET') {
    if (!isStaffUser(user)) { staffOnly(res); return; }
    json(res, 200, { ok: true, windows: appointments.listWindows({ orgIds: user.org_id ? [user.org_id] : [], enabledOnly: true }) });
    return;
  }

  if (pathname === '/api/app/v1/staff/appointments' && method === 'GET') {
    if (!isStaffUser(user)) { staffOnly(res); return; }
    const date = String(url.searchParams.get('date') || new Date().toISOString().slice(0, 10));
    const deviceId = Number(url.searchParams.get('deviceId') || 0);
    json(res, 200, {
      ok: true, date,
      appointments: appointments.listAppointments({ orgIds: user.org_id ? [user.org_id] : [], date, deviceId }),
      summary: appointments.summary({ orgIds: user.org_id ? [user.org_id] : [], date }),
    });
    return;
  }

  const staffAppt = /^\/api\/app\/v1\/staff\/appointments\/(\d+)\/(confirm|cancel|checkin|done)$/.exec(pathname);
  if (staffAppt && method === 'POST') {
    if (!isStaffUser(user)) { staffOnly(res); return; }
    const row = db.get('SELECT * FROM service_appointments WHERE id = ?', Number(staffAppt[1]));
    const d = row ? db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', row.device_id) : null;
    if (!row || !d || !user.org_id || Number(d.org_id) !== Number(user.org_id)) { json(res, 404, { ok: false, error: '预约不存在' }); return; }
    const action = staffAppt[2];
    if (action === 'checkin') {
      const appUser = row.app_user_id ? appUserById(row.app_user_id) : null;
      if (!appUser) { json(res, 409, { ok: false, error: '预约用户不存在' }); return; }
      const out = appointments.checkinAppointment(row, d, appUser);
      if (out.error) { json(res, 409, { ok: false, error: out.error }); return; }
      auditApp(user, 'app.staff.appointment.checkin', d.sn, { id: row.id, ticketId: out.ticket.id }, req);
      json(res, 200, { ok: true, appointment: out.appointment, ticket: out.ticket });
      return;
    }
    const status = action === 'confirm' ? 'confirmed' : action === 'cancel' ? 'cancelled' : 'completed';
    const out = appointments.setAppointmentStatus(row.id, status);
    auditApp(user, `app.staff.appointment.${action}`, d.sn, { id: row.id }, req);
    json(res, 200, { ok: true, appointment: out });
    return;
  }

  if (pathname === '/api/app/v1/favorites' && method === 'GET') {
    const kind = String(url.searchParams.get('kind') || '').trim();
    const rows = kind
      ? db.all('SELECT * FROM user_favorites WHERE user_id = ? AND kind = ? ORDER BY created_at DESC', user.id, kind)
      : db.all('SELECT * FROM user_favorites WHERE user_id = ? ORDER BY created_at DESC', user.id);
    json(res, 200, {
      ok: true,
      favorites: rows.map((f) => ({ id: f.id, kind: f.kind, refId: f.ref_id, label: f.label || '', createdAt: f.created_at })),
    });
    return;
  }

  if (pathname === '/api/app/v1/favorites' && method === 'POST') {
    const body = await readBody(req);
    const kind = String(body.kind || '').trim();
    const refId = String(body.refId || '').trim().slice(0, 80);
    const label = String(body.label || '').trim().slice(0, 60);
    if (!['program', 'expression', 'action'].includes(kind)) { json(res, 400, { ok: false, error: '收藏类型不支持' }); return; }
    if (!refId) { json(res, 400, { ok: false, error: '收藏对象不能为空' }); return; }
    db.run(
      `INSERT INTO user_favorites (user_id, kind, ref_id, label, created_at) VALUES (?,?,?,?,?)
       ON CONFLICT(user_id, kind, ref_id) DO UPDATE SET label = excluded.label`,
      user.id, kind, refId, label, Date.now()
    );
    const row = db.get('SELECT * FROM user_favorites WHERE user_id = ? AND kind = ? AND ref_id = ?', user.id, kind, refId);
    auditApp(user, 'app.favorite.add', '', { kind, refId }, req);
    json(res, 200, { ok: true, favorite: { id: row.id, kind: row.kind, refId: row.ref_id, label: row.label || '', createdAt: row.created_at } });
    return;
  }

  const favMatch = /^\/api\/app\/v1\/favorites\/(\d+)$/.exec(pathname);
  if (favMatch && method === 'DELETE') {
    const row = db.get('SELECT * FROM user_favorites WHERE id = ? AND user_id = ?', Number(favMatch[1]), user.id);
    if (!row) { json(res, 404, { ok: false, error: '收藏不存在' }); return; }
    db.run('DELETE FROM user_favorites WHERE id = ?', row.id);
    auditApp(user, 'app.favorite.remove', '', { kind: row.kind, refId: row.ref_id }, req);
    json(res, 200, { ok: true });
    return;
  }

  if (pathname === '/api/app/v1/memories' && method === 'GET') {
    const rows = db.all(
      `SELECT m.*, d.name AS device_name FROM memories m LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.person_key = ? AND m.revoked = 0 ORDER BY m.created_at DESC LIMIT 100`, `appu_${user.id}`
    );
    json(res, 200, {
      ok: true,
      memories: rows.map((m) => ({
        id: m.id, deviceId: m.device_id, deviceName: m.device_name || '', kind: m.kind,
        text: m.text, consented: !!m.consented, createdAt: m.created_at,
      })),
    });
    return;
  }

  const memMatch = /^\/api\/app\/v1\/memories\/(\d+)$/.exec(pathname);
  if (memMatch && method === 'DELETE') {
    const row = db.get('SELECT * FROM memories WHERE id = ?', Number(memMatch[1]));
    if (!row || row.person_key !== `appu_${user.id}`) { json(res, 404, { ok: false, error: '记忆不存在' }); return; }
    db.run("UPDATE memories SET revoked = 1, text = '[已按本人要求删除]' WHERE id = ?", row.id);
    auditApp(user, 'app.memory.revoke', String(row.device_id), { id: row.id }, req);
    json(res, 200, { ok: true });
    return;
  }

  json(res, 404, { ok: false, error: '接口不存在' });
}

async function serveAppMediaStream(req, res, url) {
  const m = /^\/api\/app\/v1\/media\/(music|audio)\/(\d+)\/stream$/.exec(url.pathname);
  if (!m) { json(res, 404, { ok: false, error: 'not found' }); return; }
  const type = m[1];
  const id = Number(m[2]);
  const exp = url.searchParams.get('exp');
  const sig = url.searchParams.get('sig');
  const signed = !!exp && !!sig && mediaSync.verifyAppMediaStreamSignature(type, id, exp, sig);
  if (!signed && !currentUser(req)) {
    json(res, 401, { ok: false, code: 'app_login_required', message: '请先登录 App 账号', error: '请先登录 App 账号', hint: '请重新登录后再试', retryable: false });
    return;
  }
  if (!signed && exp && sig) {
    json(res, 403, { ok: false, code: 'stream_link_expired', message: '试听链接已过期，请刷新媒体列表', error: '试听链接已过期，请刷新媒体列表', hint: '重新进入试听页', retryable: true });
    return;
  }
  const row = type === 'music'
    ? db.get("SELECT * FROM music_tracks WHERE id = ? AND status = 'published'", id)
    : db.get("SELECT * FROM audio_assets WHERE id = ? AND status = 'published'", id);
  if (!row) { json(res, 404, { ok: false, code: 'media_not_found', message: '媒体不存在', error: '媒体不存在', retryable: false }); return; }
  const file = path.join(type === 'music' ? mediaLibrary.MUSIC_DIR : mediaLibrary.AUDIO_DIR, row.file_name);
  if (!fs.existsSync(file)) { json(res, 404, { ok: false, code: 'media_file_missing', message: '媒体文件不存在', error: '媒体文件不存在', retryable: false }); return; }
  let stat;
  try { stat = fs.statSync(file); } catch (e) { json(res, 500, { ok: false, code: 'media_read_failed', message: e.message }); return; }
  const total = stat.size;
  const range = String(req.headers.range || '');
  let start = 0;
  let end = total - 1;
  let status = 200;
  if (range) {
    const hit = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!hit) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}`, 'Accept-Ranges': 'bytes' });
      res.end();
      return;
    }
    if (hit[1] === '' && hit[2] !== '') {
      const suffix = Math.max(1, Math.min(total, Number(hit[2]) || 1));
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = Math.max(0, Number(hit[1]) || 0);
      end = hit[2] === '' ? total - 1 : Math.min(total - 1, Number(hit[2]) || 0);
    }
    if (start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}`, 'Accept-Ranges': 'bytes' });
      res.end();
      return;
    }
    status = 206;
  }
  const headers = {
    'Content-Type': row.mime || (type === 'music' ? 'audio/mpeg' : 'application/octet-stream'),
    'Content-Length': end - start + 1,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=300',
    'Access-Control-Allow-Origin': '*',
  };
  if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
  res.writeHead(status, headers);
  fs.createReadStream(file, { start, end }).pipe(res);
}

async function handle(req, res, url) {
  if (req.method === 'OPTIONS') { json(res, 204, {}); return; }
  try {
    const pathname = url.pathname;
    if (pathname === '/api/app/v1/auth/config' && req.method === 'GET') {
      json(res, 200, { ok: true, devMode: !wxConfigured() });
      return;
    }
    if (pathname === '/api/app/v1/auth/login' && req.method === 'POST') {
      await login(req, res);
      return;
    }
    if (pathname.startsWith('/api/app/v1/expression-assets/')) {
      await serveExpressionAsset(req, res, url);
      return;
    }
    if (/^\/api\/app\/v1\/media\/(music|audio)\/\d+\/stream$/.test(pathname) && req.method === 'GET') {
      await serveAppMediaStream(req, res, url);
      return;
    }
    const user = currentUser(req);
    await route(req, res, url, user);
  } catch (e) {
    json(res, 400, { ok: false, error: e.message });
  }
}

setInterval(cleanLimits, 5 * 60 * 1000).unref();

module.exports = {
  handle,
  issueCode,
  listCodes,
  revokeCode,
  listAppUsers,
  updateAppUser,
  appUserDetail,
  adminResetPassword,
  publicUser,
  currentUser,
  deviceById,
  visibleDevices,
};
