'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const { now, toJson, parseJson } = require('./util');

const ROOT = path.join(config.DATA_DIR, 'job-artifacts');

function safeSessionId(sessionId) {
  const s = String(sessionId || '');
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(s) || s === '.' || s === '..') return '';
  return s;
}

function sessionDir(sessionId) {
  const safe = safeSessionId(sessionId);
  if (!safe) throw Object.assign(new Error('非法会话 ID'), { code: 'invalid_session_id' });
  const dir = path.join(ROOT, safe);
  if (path.dirname(dir) !== ROOT) throw Object.assign(new Error('非法产物路径'), { code: 'invalid_artifact_path' });
  return dir;
}

function save({ sessionId, stepId = '', kind, buffer, ext = 'bin', mime = 'application/octet-stream', meta = {} }) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw Object.assign(new Error('产物内容为空'), { code: 'empty_artifact' });
  const safe = safeSessionId(sessionId);
  if (!safe) throw Object.assign(new Error('缺少合法会话 ID，无法保存产物'), { code: 'invalid_session_id' });
  const safeExt = String(ext || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin';
  const id = crypto.randomUUID();
  const fileName = `${id}.${safeExt}`;
  const dir = sessionDir(safe);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, fileName), buffer);
  const fullMeta = Object.assign({}, meta || {}, { file: fileName, mime });
  const url = `/api/job-artifacts/${id}/raw`;
  const ts = now();
  db.run('INSERT INTO job_artifacts (id,session_id,step_id,kind,url,meta_json,created_at) VALUES (?,?,?,?,?,?,?)',
    id, safe, String(stepId || ''), String(kind || 'json'), url, toJson(fullMeta), ts);
  return { id, sessionId: safe, stepId: String(stepId || ''), kind: String(kind || 'json'), url, meta: fullMeta, bytes: buffer.length, createdAt: ts };
}

function locate(id) {
  const row = db.get('SELECT * FROM job_artifacts WHERE id = ?', String(id || ''));
  if (!row) return null;
  const meta = parseJson(row.meta_json, {});
  const fileName = path.basename(String(meta.file || ''));
  if (!fileName || fileName !== String(meta.file || '')) return null;
  const dir = sessionDir(row.session_id);
  const filePath = path.join(dir, fileName);
  if (path.dirname(filePath) !== dir) return null;
  if (!fs.existsSync(filePath)) return null;
  const buffer = fs.readFileSync(filePath);
  const mime = String(meta.mime || (row.kind === 'image' ? 'image/jpeg' : row.kind === 'transcript' ? 'application/json' : row.kind === 'audio' ? 'audio/wav' : 'application/octet-stream'));
  return { row, meta, buffer, mime, fileName, filePath };
}

function removeSession(sessionId) {
  const safe = safeSessionId(sessionId);
  if (!safe) return 0;
  const dir = sessionDir(safe);
  fs.rmSync(dir, { recursive: true, force: true });
  return Number(db.run('DELETE FROM job_artifacts WHERE session_id = ?', safe).changes || 0);
}

module.exports = { ROOT, save, locate, removeSession, safeSessionId, sessionDir };
