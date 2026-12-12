'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('./config');
const db = require('./db');
const { builtins } = require('./expression-catalog');
const { now, parseJson, toJson } = require('./util');

const EXPRESSION_DIR = path.join(config.DATA_DIR, 'expressions');
const AUDIO_DIR = path.join(config.DATA_DIR, 'audio');
const MUSIC_DIR = path.join(config.DATA_DIR, 'music');
fs.mkdirSync(EXPRESSION_DIR, { recursive: true });
fs.mkdirSync(AUDIO_DIR, { recursive: true });
fs.mkdirSync(MUSIC_DIR, { recursive: true });

const AUDIO_CATEGORIES = ['氛围音乐', '提示音', '舞蹈音乐', '环境音', '转场音效', '系统音频', '设备反馈', '其他'];
const MUSIC_CATEGORIES = ['军旅', '红歌', '民歌', '流行', '轻音乐', '儿童', '节日', '戏曲', '其他'];

function expressionDto(e) {
  return {
    id: e.id, code: e.code, name: e.name, expressionKey: e.expression_key || '',
    category: e.category || '', mood: e.mood || 'neutral', tags: parseJson(e.tags, []),
    description: e.description || '', assetType: e.asset_type || 'robot_builtin',
    fileName: e.file_name || '', mime: e.mime || '', bytes: e.bytes || 0,
    durationMs: e.duration_ms || 0, frames: e.frames || 0,
    assetUrl: e.file_name ? `/api/expression-assets/${encodeURIComponent(e.file_name)}` : '',
    status: e.status, sortOrder: e.sort_order || 0, createdBy: e.created_by, createdAt: e.created_at, updatedAt: e.updated_at,
  };
}

function audioDto(a) {
  return {
    id: a.id, title: a.title, category: a.category || '', tags: parseJson(a.tags, []),
    fileName: a.file_name, mime: a.mime || '', bytes: a.bytes || 0, durationMs: a.duration_ms || 0,
    sha256: a.sha256 || '', source: a.source || '', license: a.license || '',
    status: a.status, sortOrder: a.sort_order || 0, createdBy: a.created_by, createdAt: a.created_at, updatedAt: a.updated_at,
    audioUrl: `/api/audio-assets/${a.id}/file`,
    robotUrl: `/audio/${encodeURIComponent(a.file_name)}`,
  };
}

function musicDto(m) {
  return {
    id: m.id, title: m.title, artist: m.artist || '', album: m.album || '',
    category: m.category || '', tags: parseJson(m.tags, []), language: m.language || '',
    mood: m.mood || '', bpm: Number(m.bpm) || 0, fileName: m.file_name,
    mime: m.mime || '', bytes: m.bytes || 0, durationMs: m.duration_ms || 0,
    sha256: m.sha256 || '', lyrics: m.lyrics || '', source: m.source || '', license: m.license || '',
    status: m.status, sortOrder: m.sort_order || 0, createdBy: m.created_by,
    robotSynced: !!m.robot_synced, robotSyncedAt: m.robot_synced_at || null,
    robotFileName: m.robot_file_name || '',
    createdAt: m.created_at, updatedAt: m.updated_at,
    fileUrl: `/api/music-tracks/${m.id}/file`,
    robotName: String(m.robot_file_name || m.file_name || '').replace(/\.[^.]+$/, ''),
  };
}

function importExpressions(actor) {
  let inserted = 0;
  let skipped = 0;
  for (const e of builtins) {
    const existing = db.get('SELECT id FROM expressions WHERE code = ?', e.code);
    if (existing) { skipped += 1; continue; }
    db.run(`INSERT INTO expressions (code, name, expression_key, category, mood, tags, description, asset_type, status, sort_order, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      e.code, e.name, e.expressionKey, e.category, e.mood, toJson(e.tags), e.description, 'robot_builtin',
      'published', e.sortOrder, actor || 'system', now(), now());
    inserted += 1;
  }
  return { inserted, skipped, total: builtins.length };
}

function probeDuration(file) {
  return new Promise((resolve) => {
    execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { timeout: 10000 }, (err, stdout) => {
      if (err) return resolve(0);
      const sec = Number(String(stdout || '').trim());
      resolve(Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : 0);
    });
  });
}

function inferExpressionCategory(id) {
  const key = String(id || '');
  if (/^(emo_|emt|custom|face|gongxi|starstory|thinking|listening|speaking)/i.test(key)) return '情绪表达';
  if (/^(codemao|001|w_|action|dance|TFBOY|healthsong|rap|\d)/i.test(key)) return '组合与表演';
  if (/^(boot|reboot|charge|low-power|sleepmode|wakeup|awake|poweron|shuttingdown|OTA|fristboot|normal|dark|mainService|clock|ring)/i.test(key)) return '系统状态';
  if (/^(Drive|volume|Surveillance|photograph|read|store|streaming)/i.test(key)) return '设备反馈';
  return '其他';
}

function inferMood(id) {
  const key = String(id || '');
  if (/happy|smile|congrat|gongxi|love|heart|kiss|welcome|hello|hi/i.test(key)) return 'happy';
  if (/sad|cry|tear|pain|hurt|miss/i.test(key)) return 'sad';
  if (/angry|rage|mad/i.test(key)) return 'angry';
  if (/surprise|shock|wow/i.test(key)) return 'surprised';
  if (/sleep|tired|yawn/i.test(key)) return 'sleepy';
  if (/shy|blush/i.test(key)) return 'shy';
  if (/play|funny|wink|joke/i.test(key)) return 'playful';
  return 'neutral';
}

async function syncCompanionExpressions(actor) {
  const cfg = config.get();
  const robot = (cfg.robots || [])[0];
  if (!robot || !robot.ip) return { ok: false, error: '未配置机器人 IP' };
  if (!cfg.companionToken) return { ok: false, error: '未配置 Companion WebConsole token' };
  const url = new URL(`http://${robot.ip}:${Number(cfg.companionPort) || 8081}/api/library`);
  url.searchParams.set('type', 'express');
  url.searchParams.set('t', cfg.companionToken);
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) return { ok: false, error: `Companion HTTP ${res.status}` };
  const items = await res.json();
  if (!Array.isArray(items)) return { ok: false, error: 'Companion 表情库返回格式不正确' };
  const known = new Map(builtins.map((e) => [e.expressionKey, e]));
  let inserted = 0;
  let updated = 0;
  db.db.exec('BEGIN');
  try {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const id = String(item.express_id || item._id || '').trim();
      if (!id) continue;
      const k = known.get(id);
      const name = k ? k.name : (item.express_desc && item.express_desc !== id ? item.express_desc : id);
      const category = k ? k.category : inferExpressionCategory(id);
      const mood = k ? k.mood : inferMood(id);
      const tags = k ? k.tags : [category];
      const existing = db.get('SELECT * FROM expressions WHERE code = ?', id);
      if (existing) {
        if (existing.asset_type !== 'robot_builtin') continue;
        db.run(`UPDATE expressions SET name=?, expression_key=?, category=?, mood=?, tags=?, description=?, duration_ms=?, frames=?, sort_order=?, updated_at=? WHERE id=?`,
          name, id, category, mood, toJson(tags), `Companion 表情资源 ${id}`, Number(item.duration) || 0,
          Number(item.frames) || 0, 1000 + i, now(), existing.id);
        updated += 1;
      } else {
        db.run(`INSERT INTO expressions (code, name, expression_key, category, mood, tags, description, asset_type, duration_ms, frames, status, sort_order, created_by, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          id, name, id, category, mood, toJson(tags), `Companion 表情资源 ${id}`, 'robot_builtin',
          Number(item.duration) || 0, Number(item.frames) || 0, 'published', 1000 + i, actor || 'companion', now(), now());
        inserted += 1;
      }
    }
    db.db.exec('COMMIT');
  } catch (e) {
    db.db.exec('ROLLBACK');
    throw e;
  }
  return { ok: true, inserted, updated, total: items.length };
}

module.exports = {
  EXPRESSION_DIR, AUDIO_DIR, MUSIC_DIR, AUDIO_CATEGORIES, MUSIC_CATEGORIES,
  expressionDto, audioDto, musicDto, importExpressions, probeDuration, syncCompanionExpressions,
};
