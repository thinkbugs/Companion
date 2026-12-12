'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const config = require('./config');
const { now } = require('./util');

const BASE_DIR = path.join(config.DATA_DIR, 'releases');
const INCOMING = path.join(BASE_DIR, 'incoming');
const FILES = path.join(BASE_DIR, 'files');
fs.mkdirSync(INCOMING, { recursive: true });
fs.mkdirSync(FILES, { recursive: true });

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

function dto(r) {
  return {
    id: r.id, versionCode: r.version_code, versionName: r.version_name, channel: r.channel,
    fileName: r.file_name, bytes: r.bytes, sha256: r.sha256, signerSha256: r.signer_sha256 || '',
    changelog: r.changelog || '', gray: r.gray, status: r.status, createdBy: r.created_by || '',
    createdAt: r.created_at, publishedAt: r.published_at || null,
    rolledBackAt: r.rolled_back_at || null, rollbackReason: r.rollback_reason || '',
    url: `/robot/v1/update/apk/${encodeURIComponent(r.file_name)}`,
  };
}

async function register(input) {
  const versionCode = Number(input.versionCode);
  const versionName = String(input.versionName || '').trim();
  if (!versionCode || !versionName) throw new Error('versionCode / versionName 必填');
  let src;
  let fileName = String(input.fileName || `companion-${versionCode}.apk`).replace(/[^A-Za-z0-9._-]/g, '_');
  if (input.apkBase64) {
    const buf = Buffer.from(String(input.apkBase64).replace(/^data:[^,]+,/, ''), 'base64');
    if (!buf.length) throw new Error('APK 为空');
    src = path.join(INCOMING, `${Date.now()}-${fileName}`);
    fs.writeFileSync(src, buf);
  } else {
    const p = path.resolve(String(input.sourcePath || ''));
    if (!p.startsWith(INCOMING + path.sep)) throw new Error('sourcePath 必须在 data/releases/incoming 下');
    if (!fs.existsSync(p)) throw new Error('APK 文件不存在');
    src = p;
  }
  const bytes = fs.statSync(src).size;
  if (bytes > 120 * 1024 * 1024) throw new Error('APK 超过 120MB');
  const sha256 = await sha256File(src);
  const stored = `${versionCode}-${Date.now().toString(36)}-${fileName}`;
  fs.copyFileSync(src, path.join(FILES, stored));
  const r = db.run(`INSERT INTO app_releases (version_code, version_name, channel, file_name, file_path, bytes, sha256,
    signer_sha256, changelog, gray, status, created_by, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  versionCode, versionName, String(input.channel || 'stable'), stored, path.join(FILES, stored), bytes, sha256,
  String(input.signerSha256 || '').toLowerCase(), String(input.changelog || '').slice(0, 4000),
  Math.max(0, Math.min(100, Number(input.gray) || 100)), 'draft', String(input.createdBy || 'system'), now());
  return dto(db.get('SELECT * FROM app_releases WHERE id = ?', Number(r.lastInsertRowid)));
}

function list() {
  return db.all('SELECT * FROM app_releases ORDER BY version_code DESC, id DESC').map(dto);
}

function publish(id, { gray = 100, channel = '' } = {}) {
  const r = db.get('SELECT * FROM app_releases WHERE id = ?', Number(id));
  if (!r) throw new Error('版本不存在');
  const g = Math.max(0, Math.min(100, Number(gray)));
  const ch = channel || r.channel || 'stable';
  db.run("UPDATE app_releases SET status = 'superseded' WHERE channel = ? AND id <> ? AND status IN ('published','gray')", ch, r.id);
  db.run('UPDATE app_releases SET status = ?, gray = ?, channel = ?, published_at = ?, rolled_back_at = NULL, rollback_reason = NULL WHERE id = ?',
    g < 100 ? 'gray' : 'published', g, ch, now(), r.id);
  return dto(db.get('SELECT * FROM app_releases WHERE id = ?', r.id));
}

function rollback(id, reason) {
  const r = db.get('SELECT * FROM app_releases WHERE id = ?', Number(id));
  if (!r) throw new Error('版本不存在');
  db.run("UPDATE app_releases SET status = 'rolled_back', rolled_back_at = ?, rollback_reason = ? WHERE id = ?",
    now(), String(reason || 'manual rollback').slice(0, 300), r.id);
  const previous = db.get(
    `SELECT * FROM app_releases WHERE channel = ? AND id <> ? AND status = 'superseded'
     ORDER BY published_at DESC, id DESC LIMIT 1`, r.channel, r.id
  );
  if (previous) db.run("UPDATE app_releases SET status = 'published', gray = 100, published_at = ? WHERE id = ?", now(), previous.id);
  return { ...dto(db.get('SELECT * FROM app_releases WHERE id = ?', r.id)), revertedTo: previous ? dto(previous) : null };
}

function bucket(sn, code) {
  const h = crypto.createHash('sha256').update(`${sn}:${code}`).digest();
  return h.readUInt32BE(0) % 100;
}

function latest(channel = 'stable') {
  return db.get(
    `SELECT * FROM app_releases WHERE channel = ? AND status IN ('published','gray')
     ORDER BY published_at DESC, id DESC LIMIT 1`, channel
  );
}

function manifest({ sn = '', channel = 'stable', baseUrl = '' }) {
  const r = latest(channel);
  if (!r) return { versionCode: 0, versionName: 'up_to_date', gray: 0, reason: 'no release' };
  if (r.gray < 100 && sn && bucket(sn, r.version_code) >= r.gray) {
    return { versionCode: 0, versionName: 'up_to_date', gray: 0, reason: 'gray_skip', bucket: bucket(sn, r.version_code) };
  }
  return {
    versionCode: r.version_code, versionName: r.version_name, channel: r.channel,
    url: baseUrl ? `${String(baseUrl).replace(/\/+$/, '')}/robot/v1/update/apk/${encodeURIComponent(r.file_name)}` : `/robot/v1/update/apk/${encodeURIComponent(r.file_name)}`,
    sha256: r.sha256, signerSha256: r.signer_sha256 || '', gray: r.gray,
    changelog: r.changelog || '', publishedAt: r.published_at,
  };
}

function file(name) {
  const r = db.get('SELECT * FROM app_releases WHERE file_name = ?', String(name || ''));
  if (!r) return null;
  const p = r.file_path;
  if (!p.startsWith(FILES + path.sep) || !fs.existsSync(p)) return null;
  return { path: p, name: r.file_name, size: r.bytes, sha256: r.sha256 };
}

function registerFromPath(input, opts = {}) {
  return register({ ...input, sourcePath: input.sourcePath || opts.path });
}

module.exports = { register, registerFromPath, list, publish, rollback, manifest, file, INCOMING, FILES, bucket };
