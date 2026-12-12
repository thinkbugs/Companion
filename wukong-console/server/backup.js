'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const pkg = require('../package.json');

const DIR = path.join(config.DATA_DIR, 'backups');

function ensureDir() {
  fs.mkdirSync(DIR, { recursive: true });
}

function safeName(name) {
  return /^[A-Za-z0-9._-]+\.db$/.test(String(name || ''));
}

function sqliteFileOk(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(16);
    fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    return buf.toString('utf8').startsWith('SQLite format 3');
  } catch {
    return false;
  }
}

function counts() {
  const tables = ['users', 'devices', 'leads', 'turns', 'kb_docs', 'memories', 'call_records', 'handoffs'];
  const map = {};
  for (const t of tables) {
    try { map[t] = db.get(`SELECT COUNT(*) AS c FROM ${t}${t === 'devices' ? ' WHERE deleted = 0' : ''}`).c; } catch { map[t] = 0; }
  }
  return map;
}

function create(actor) {
  ensureDir();
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const name = `console-${stamp}.db`;
  const file = path.join(DIR, name);
  const sqlPath = file.replace(/\\/g, '/').replace(/'/g, "''");
  db.db.exec(`VACUUM INTO '${sqlPath}'`);
  const bytes = fs.readFileSync(file);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const manifest = {
    name, createdAt: Date.now(), createdBy: actor || 'system',
    bytes: bytes.length, sha256, appVersion: pkg.version,
    schemaVersion: db.kvGet('schemaVersion', 4), counts: counts(),
  };
  fs.writeFileSync(path.join(DIR, `${name}.json`), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

function list() {
  ensureDir();
  const names = fs.readdirSync(DIR).filter((n) => n.endsWith('.db')).sort().reverse();
  return names.map((name) => {
    let manifest = null;
    try {
      const f = path.join(DIR, `${name}.json`);
      if (fs.existsSync(f)) manifest = JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch { /* ignore */ }
    const file = path.join(DIR, name);
    let bytes = 0;
    try { bytes = fs.statSync(file).size; } catch { /* ignore */ }
    return {
      name, bytes,
      createdAt: manifest ? manifest.createdAt : null,
      createdBy: manifest ? manifest.createdBy : '',
      sha256: manifest ? manifest.sha256 : '',
      appVersion: manifest ? manifest.appVersion : '',
      counts: manifest ? manifest.counts : null,
    };
  });
}

function restore(name, actor) {
  ensureDir();
  if (!safeName(name)) return { ok: false, error: '备份文件名不合法' };
  const file = path.join(DIR, name);
  if (!fs.existsSync(file)) return { ok: false, error: '备份不存在' };
  if (!sqliteFileOk(file)) return { ok: false, error: '备份不是有效的 SQLite 文件' };
  const target = path.join(config.DATA_DIR, 'console.restore.db');
  fs.copyFileSync(file, target);
  fs.writeFileSync(path.join(config.DATA_DIR, 'restore-pending.json'), JSON.stringify({
    name, requestedBy: actor || '', requestedAt: Date.now(),
  }, null, 2), 'utf8');
  return { ok: true, restartRequired: true, name };
}

function filePath(name) {
  if (!safeName(name)) return null;
  const file = path.join(DIR, name);
  return fs.existsSync(file) ? file : null;
}

module.exports = { create, list, restore, filePath, DIR };
