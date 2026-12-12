'use strict';

const crypto = require('crypto');
const db = require('./db');
const { now, parseJson, toJson } = require('./util');

const SCOPES = [
  { value: 'devices:read', label: '读取设备与状态' },
  { value: 'devices:command', label: '下发播报/动作/状态指令' },
  { value: 'events:write', label: '上报感知/语音/设备事件' },
  { value: 'orchestrations:invoke', label: '读取并触发能力编排' },
  { value: 'turns:write', label: '发起 AI 对话轮次' },
];
const ALL_SCOPES = SCOPES.map((s) => s.value);
const RATE_LIMIT = 120;
const rate = new Map();

function hashKey(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function dto(row) {
  if (!row) return null;
  return {
    id: row.id, name: row.name, prefix: row.key_prefix, scopes: parseJson(row.scopes, []),
    deviceIds: parseJson(row.device_ids, []), orgId: row.org_id, status: row.status,
    expiresAt: row.expires_at, lastUsedAt: row.last_used_at, lastUsedIp: row.last_used_ip || '',
    createdBy: row.created_by, createdAt: row.created_at, revokedAt: row.revoked_at,
  };
}

function createKey(input, actor) {
  const secret = `wck_${crypto.randomBytes(24).toString('hex')}`;
  const prefix = secret.slice(0, 16);
  const scopes = (Array.isArray(input.scopes) ? input.scopes : ALL_SCOPES).filter((s) => ALL_SCOPES.includes(s));
  const deviceIds = Array.isArray(input.deviceIds) ? [...new Set(input.deviceIds.map(Number).filter(Boolean))] : [];
  const expiresAt = input.expiresAt ? Number(input.expiresAt) : null;
  const r = db.run(`INSERT INTO api_keys (name, key_prefix, key_hash, scopes, device_ids, org_id, status, expires_at, created_by, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`,
    String(input.name || '未命名密钥').slice(0, 80), prefix, hashKey(secret), toJson(scopes), toJson(deviceIds),
    input.orgId ? Number(input.orgId) : null, 'active', expiresAt, actor || 'system', now());
  return { id: Number(r.lastInsertRowid), secret, key: dto(db.get('SELECT * FROM api_keys WHERE id = ?', Number(r.lastInsertRowid))) };
}

function listKeys() {
  const rows = db.all(`SELECT k.*, (SELECT COUNT(*) FROM api_key_usage u WHERE u.key_id = k.id) AS usage_count
    FROM api_keys k ORDER BY k.created_at DESC`);
  return rows.map((r) => ({ ...dto(r), usageCount: r.usage_count || 0 }));
}

function getKey(id) { return dto(db.get('SELECT * FROM api_keys WHERE id = ?', Number(id))); }

function updateKey(id, input) {
  const row = db.get('SELECT * FROM api_keys WHERE id = ?', Number(id));
  if (!row) return null;
  const scopes = input.scopes !== undefined ? (Array.isArray(input.scopes) ? input.scopes.filter((s) => ALL_SCOPES.includes(s)) : []) : parseJson(row.scopes, []);
  const deviceIds = input.deviceIds !== undefined ? (Array.isArray(input.deviceIds) ? [...new Set(input.deviceIds.map(Number).filter(Boolean))] : []) : parseJson(row.device_ids, []);
  db.run(`UPDATE api_keys SET name=?, scopes=?, device_ids=?, org_id=?, status=?, expires_at=? WHERE id=?`,
    input.name !== undefined ? String(input.name).slice(0, 80) : row.name,
    toJson(scopes), toJson(deviceIds),
    input.orgId !== undefined ? (input.orgId ? Number(input.orgId) : null) : row.org_id,
    input.status !== undefined ? String(input.status) : row.status,
    input.expiresAt !== undefined ? (input.expiresAt ? Number(input.expiresAt) : null) : row.expires_at,
    row.id);
  return getKey(row.id);
}

function revokeKey(id) {
  const row = db.get('SELECT * FROM api_keys WHERE id = ?', Number(id));
  if (!row) return null;
  db.run("UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE id = ?", now(), row.id);
  return getKey(row.id);
}

function removeKey(id) {
  db.run('DELETE FROM api_key_usage WHERE key_id = ?', Number(id));
  db.run('DELETE FROM api_keys WHERE id = ?', Number(id));
}

function extractKey(req) {
  const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  return auth || String(req.headers['x-api-key'] || '').trim();
}

function verify(req) {
  const secret = extractKey(req);
  if (!secret) return { ok: false, status: 401, code: 'api_key_required', error: '缺少 API Key' };
  const row = db.get('SELECT * FROM api_keys WHERE key_hash = ?', hashKey(secret));
  if (!row) return { ok: false, status: 401, code: 'api_key_invalid', error: 'API Key 无效' };
  if (row.status !== 'active') return { ok: false, status: 401, code: 'api_key_revoked', error: 'API Key 已停用或撤销', key: dto(row) };
  if (row.expires_at && row.expires_at < Date.now()) return { ok: false, status: 401, code: 'api_key_expired', error: 'API Key 已过期', key: dto(row) };
  const key = dto(row);
  const ip = String(req.socket && req.socket.remoteAddress || '');
  const nowMs = Date.now();
  const bucket = rate.get(row.id) || { count: 0, reset: nowMs + 60000 };
  if (nowMs > bucket.reset) { bucket.count = 0; bucket.reset = nowMs + 60000; }
  bucket.count += 1;
  rate.set(row.id, bucket);
  if (bucket.count > RATE_LIMIT) return { ok: false, status: 429, code: 'rate_limited', error: '请求过于频繁，请稍后再试', key };
  if (!row.last_used_at || nowMs - row.last_used_at > 30000) {
    db.run('UPDATE api_keys SET last_used_at = ?, last_used_ip = ? WHERE id = ?', nowMs, ip, row.id);
  }
  return { ok: true, key, row };
}

function hasScope(key, scope) {
  return !!key && Array.isArray(key.scopes) && key.scopes.includes(scope);
}

function canAccessDevice(key, device) {
  if (!key || !device) return false;
  const ids = key.deviceIds || [];
  if (ids.length && !ids.includes(Number(device.id))) return false;
  if (key.orgId && Number(device.org_id) !== Number(key.orgId)) return false;
  return true;
}

function recordUsage(keyId, req, status, latencyMs) {
  const path = (() => { try { return new URL(req.url, 'http://local').pathname; } catch { return req.url || ''; } })();
  const ip = String(req.socket && req.socket.remoteAddress || '');
  db.run('INSERT INTO api_key_usage (key_id, method, path, status, ip, latency_ms, created_at) VALUES (?,?,?,?,?,?,?)',
    keyId, req.method || '', path, Number(status) || 0, ip, Number(latencyMs) || 0, now());
  if (Math.random() < 0.05) {
    db.run('DELETE FROM api_key_usage WHERE created_at < ?', now() - 30 * 24 * 3600 * 1000);
  }
}

function usage(keyId, limit) {
  return db.all('SELECT * FROM api_key_usage WHERE key_id = ? ORDER BY created_at DESC LIMIT ?', Number(keyId), Math.min(500, Number(limit) || 100)).map((r) => ({
    id: r.id, method: r.method, path: r.path, status: r.status, ip: r.ip, latencyMs: r.latency_ms, createdAt: r.created_at,
  }));
}

module.exports = {
  SCOPES, ALL_SCOPES, createKey, listKeys, getKey, updateKey, revokeKey, removeKey,
  verify, hasScope, canAccessDevice, recordUsage, usage, hashKey,
};
