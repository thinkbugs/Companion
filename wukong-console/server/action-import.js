'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const { builtins } = require('./action-catalog');
const { now, parseJson, toJson } = require('./util');

const ACTION_DIR = path.join(config.DATA_DIR, 'actions');

function upsert(row) {
  const existing = db.get('SELECT * FROM action_packs WHERE name = ?', row.name);
  const common = [
    row.displayName, row.category, row.groupName, row.description || '', row.duration_ms || 0,
    row.frames || 0, row.sortOrder || 0, toJson(row.tags || []), toJson(row.aliases || []),
  ];
  if (existing) {
    db.run(`UPDATE action_packs SET display_name=?, category=?, group_name=?, description=?, duration_ms=?,
      frames=?, sort_order=?, tags=?, aliases=?, source_type=?, action_id=?, file_name=COALESCE(?, file_name),
      sha256=COALESCE(?, sha256), bytes=COALESCE(?, bytes), status=? WHERE id=?`,
      ...common, row.sourceType, row.actionId || '', row.fileName || null, row.sha256 || null,
      row.bytes === undefined ? null : row.bytes, row.status || existing.status, existing.id);
    return { id: existing.id, inserted: false };
  }
  const r = db.run(`INSERT INTO action_packs
    (name, display_name, category, group_name, description, duration_ms, frames, sort_order, tags, aliases,
     source_type, action_id, file_name, sha256, bytes, status, created_by, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    row.name, ...common, row.sourceType, row.actionId || '', row.fileName || null, row.sha256 || null,
    row.bytes === undefined ? 0 : row.bytes, row.status || 'draft', row.createdBy || 'system', now());
  return { id: Number(r.lastInsertRowid), inserted: true };
}

function importBuiltins(actor) {
  let inserted = 0;
  let updated = 0;
  db.db.exec('BEGIN');
  try {
    for (const item of builtins) {
      const r = upsert({
        ...item,
        fileName: null,
        sha256: null,
        bytes: undefined,
        status: 'published',
        createdBy: actor || 'system',
      });
      if (r.inserted) inserted += 1; else updated += 1;
    }
    db.db.exec('COMMIT');
  } catch (e) {
    db.db.exec('ROLLBACK');
    throw e;
  }
  return { inserted, updated, total: builtins.length };
}

const EXTRA_UBX = {
  'jq_03_slow': { title: '马步横打（慢速分解）', category: '军体拳', groupName: '训练变体', tags: ['军体拳', '慢速', '分解'], status: 'draft', durationMs: 12400, frames: 5 },
  arm_l_test: { title: '左臂测试', category: '调试与模板', groupName: '调试片段', tags: ['调试', '试验'], status: 'draft', durationMs: 4200, frames: 3 },
  arm_r_test: { title: '右臂测试', category: '调试与模板', groupName: '调试片段', tags: ['调试', '试验'], status: 'draft', durationMs: 4200, frames: 3 },
  chop_stand: { title: '站立劈掌（试验）', category: '军体拳', groupName: '训练变体', tags: ['军体拳', '试验'], status: 'draft', durationMs: 3900, frames: 3 },
  horse_chop: { title: '马步劈掌（试验）', category: '军体拳', groupName: '训练变体', tags: ['军体拳', '试验'], status: 'draft', durationMs: 5300, frames: 4 },
  horse_soft: { title: '马步柔练（试验）', category: '军体拳', groupName: '训练变体', tags: ['军体拳', '柔练'], status: 'draft', durationMs: 4000, frames: 3 },
  juntaiquan_test: { title: '军体拳第一套（测试合并）', category: '军体拳', groupName: '测试合并', tags: ['军体拳', '测试'], status: 'draft', durationMs: 4600, frames: 4 },
  template_011: { title: '11 号动作模板', category: '调试与模板', groupName: '模板', tags: ['模板', '调试'], status: 'draft', durationMs: 1400, frames: 4 },
  aging: { title: '老化测试', category: '维护诊断', groupName: '整机测试', tags: ['维护', '诊断', '老化'], status: 'draft', durationMs: 62600, frames: 107 },
  balance: { title: '平衡测试', category: '维护诊断', groupName: '整机测试', tags: ['维护', '诊断', '平衡'], status: 'draft', durationMs: 51000, frames: 83 },
  current: { title: '电流校准', category: '维护诊断', groupName: '舵机校准', tags: ['维护', '校准', '电流'], status: 'draft', durationMs: 50100, frames: 49 },
  jointcheck: { title: '关节检测', category: '维护诊断', groupName: '舵机校准', tags: ['维护', '检测', '关节'], status: 'draft', durationMs: 33000, frames: 34 },
  cer_wave_upload: { title: '挥手（设备上传）', category: '仪式动作', groupName: '军营礼仪', tags: ['仪式', '设备上传'], status: 'draft', durationMs: 11400, frames: 8 },
};

function readManifests(root) {
  const map = new Map();
  for (const rel of ['ceremony/manifest.json', 'juntaiquan/manifest.json']) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) continue;
    try {
      const list = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const item of list) {
        map.set(item.name, {
          title: item.title,
          frames: Number(item.frames || 0),
          duration_ms: Number(item.ms || 0),
          category: rel.startsWith('ceremony') ? '仪式动作' : '军体拳',
          groupName: rel.startsWith('ceremony') ? '军营礼仪'
            : (item.name === 'juntaiquan_1' ? '完整套路' : (item.name.endsWith('_start') || item.name.endsWith('_end') ? '起势收势' : '第一套分解')),
          tags: rel.startsWith('ceremony') ? ['仪式', '礼仪'] : ['军体拳', '第一套'],
          status: 'published',
        });
      }
    } catch { /* ignore malformed manifest */ }
  }
  return map;
}

function walkUbx(dir, base, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    const rel = path.relative(base, full).replace(/\\/g, '/');
    if (ent.isDirectory()) walkUbx(full, base, out);
    else if (/\.ubx$/i.test(ent.name)) out.push({ full, rel, baseName: ent.name.replace(/\.ubx$/i, '') });
  }
  return out;
}

function importUbxLibrary(sourceDir, actor) {
  if (!sourceDir || !fs.existsSync(sourceDir)) return { ok: false, error: '动作目录不存在', inserted: 0, updated: 0 };
  fs.mkdirSync(ACTION_DIR, { recursive: true });
  const manifests = readManifests(sourceDir);
  let inserted = 0;
  let updated = 0;
  let deduped = 0;
  const files = walkUbx(sourceDir, sourceDir);
  db.db.exec('BEGIN');
  try {
    for (const item of files) {
      const bytes = fs.readFileSync(item.full);
      const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      const safe = path.basename(item.full).replace(/[^0-9a-zA-Z._-]/g, '_');
      const fileName = `${sha256.slice(0, 12)}_${safe}`;
      fs.writeFileSync(path.join(ACTION_DIR, fileName), bytes);
      const manifest = manifests.get(item.baseName) || {};
      const isTemplate = item.rel.startsWith('templates/');
      const name = isTemplate ? 'template_011' : item.baseName;
      const known = EXTRA_UBX[name] || (isTemplate ? EXTRA_UBX.template_011 : null);
      const row = {
        name,
        displayName: known ? known.title : (manifest.title || item.baseName),
        category: known ? known.category : (manifest.category || (item.rel.startsWith('ceremony') ? '仪式动作' : item.rel.startsWith('juntaiquan') ? '军体拳' : '调试与模板')),
        groupName: known ? known.groupName : (manifest.groupName || (item.rel.startsWith('ceremony') ? '军营礼仪' : '未分类')),
        description: `UBX 动作包：${known ? known.title : (manifest.title || item.baseName)}`,
        tags: known ? known.tags : (manifest.tags || ['UBX']),
        aliases: [],
        duration_ms: known ? (known.durationMs || 0) : (manifest.duration_ms || 0),
        frames: known ? (known.frames || 0) : (manifest.frames || 0),
        sortOrder: 1000 + files.indexOf(item),
        sourceType: 'ubx',
        actionId: '',
        fileName,
        sha256,
        bytes: bytes.length,
        status: known ? known.status : (manifest.status || 'draft'),
        createdBy: actor || 'system',
      };
      const r = upsert(row);
      if (r.inserted) inserted += 1; else updated += 1;
    }
    for (const group of db.all("SELECT sha256, COUNT(*) AS c FROM action_packs WHERE source_type='ubx' AND sha256 IS NOT NULL GROUP BY sha256 HAVING c > 1")) {
      const rows = db.all("SELECT * FROM action_packs WHERE sha256 = ? ORDER BY CASE WHEN status='published' THEN 0 ELSE 1 END, sort_order, id", group.sha256);
      const keep = rows[0];
      const aliases = new Set(parseJson(keep.aliases, []));
      for (const other of rows.slice(1)) {
        aliases.add(other.name);
        if (other.display_name) aliases.add(other.display_name);
      }
      db.run('UPDATE action_packs SET aliases = ? WHERE id = ?', toJson([...aliases]), keep.id);
      for (const other of rows.slice(1)) {
        db.run('DELETE FROM action_packs WHERE id = ?', other.id);
        if (other.file_name && other.file_name !== keep.file_name) {
          try { fs.unlinkSync(path.join(ACTION_DIR, other.file_name)); } catch { /* ignore */ }
        }
        deduped += 1;
      }
    }
    db.db.exec('COMMIT');
  } catch (e) {
    db.db.exec('ROLLBACK');
    throw e;
  }
  return { ok: true, inserted, updated, deduped, total: files.length };
}

module.exports = { ACTION_DIR, importBuiltins, importUbxLibrary };
