'use strict';

const db = require('./db');
const { now } = require('./util');

const DEFAULTS = {
  kb: [
    ['yufu', '优抚优待', '#2f7d62'], ['anzhi', '安置落户', '#3f6f9f'], ['jiuye', '就业创业', '#a56a2f'],
    ['yiliao', '医疗养老', '#8a4f7d'], ['falv', '法律援助', '#6b5b95'], ['banshi', '办事指南', '#4f7d7a'],
    ['fangzha', '防诈安全', '#a8423a'], ['zhengce', '政策口径', '#5c6b3f'], ['shili', '示例资料', '#7a7a7a'],
  ],
  phrase: [
    ['welcome', '迎宾接待', '#2f7d62'], ['policy', '政策答复', '#3f6f9f'], ['guide', '办事引导', '#4f7d7a'],
    ['job', '就业服务', '#a56a2f'], ['care', '情绪安抚', '#8a4f7d'], ['fraud', '防诈提醒', '#a8423a'],
    ['handoff', '转人工', '#6b5b95'], ['closing', '结束语', '#7a7a7a'],
  ],
};

function ensureScope(scope) {
  for (let i = 0; i < (DEFAULTS[scope] || []).length; i++) {
    const [code, name, color] = DEFAULTS[scope][i];
    db.run(`INSERT OR IGNORE INTO content_categories (scope, code, name, color, sort_order, status, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?)`, scope, code, name, color, i * 10, 'active', now(), now());
  }
  const column = scope === 'phrase' ? 'phrases' : 'kb_docs';
  const rows = db.all(`SELECT DISTINCT category FROM ${column} WHERE category IS NOT NULL AND category <> ''`);
  let i = (DEFAULTS[scope] || []).length;
  for (const r of rows) {
    const exists = db.get('SELECT id FROM content_categories WHERE scope = ? AND name = ?', scope, r.category);
    if (!exists) {
      const code = String(r.category).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '_').slice(0, 40) || `cat_${Date.now()}`;
      db.run(`INSERT OR IGNORE INTO content_categories (scope, code, name, color, sort_order, status, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?)`, scope, code, r.category, '#7a7a7a', i * 10, 'active', now(), now());
    }
    i += 1;
  }
}

function ensureAll() {
  ensureScope('kb');
  ensureScope('phrase');
}

function counts(scope) {
  const column = scope === 'phrase' ? 'phrases' : 'kb_docs';
  const rows = db.all(`SELECT category, COUNT(*) AS c FROM ${column} WHERE category IS NOT NULL AND category <> '' GROUP BY category`);
  const map = new Map(rows.map((r) => [r.category, r.c]));
  const uncategorized = db.get(`SELECT COUNT(*) AS c FROM ${column} WHERE category IS NULL OR category = ''`).c;
  const categories = db.all(
    'SELECT * FROM content_categories WHERE scope = ? ORDER BY sort_order, id', scope
  ).map((c) => ({
    id: c.id, scope: c.scope, code: c.code, name: c.name, color: c.color || '',
    description: c.description || '', sortOrder: c.sort_order, status: c.status,
    count: map.get(c.name) || 0,
  })).sort((a, b) => (b.count - a.count) || (a.sortOrder - b.sortOrder) || (a.id - b.id));
  return { categories, uncategorized, total: categories.reduce((n, c) => n + c.count, 0) + uncategorized };
}

function create(scope, input) {
  const name = String(input.name || '').trim();
  if (!name) throw new Error('分类名称必填');
  let code = String(input.code || '').trim().toUpperCase();
  if (!code) code = `CAT_${Date.now().toString(36).toUpperCase()}`;
  if (!/^[A-Z0-9_-]{2,40}$/.test(code)) throw new Error('分类编码格式不正确');
  if (db.get('SELECT id FROM content_categories WHERE scope = ? AND (code = ? OR name = ?)', scope, code, name)) {
    throw new Error('分类编码或名称已存在');
  }
  const max = db.get('SELECT MAX(sort_order) AS m FROM content_categories WHERE scope = ?', scope).m || 0;
  const r = db.run(`INSERT INTO content_categories (scope, code, name, color, description, sort_order, status, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`, scope, code, name, String(input.color || ''), String(input.description || ''),
  max + 10, 'active', now(), now());
  return db.get('SELECT * FROM content_categories WHERE id = ?', Number(r.lastInsertRowid));
}

function update(id, input) {
  const row = db.get('SELECT * FROM content_categories WHERE id = ?', Number(id));
  if (!row) throw new Error('分类不存在');
  const name = input.name !== undefined ? String(input.name).trim() : row.name;
  if (!name) throw new Error('分类名称必填');
  const dup = db.get('SELECT id FROM content_categories WHERE scope = ? AND name = ? AND id <> ?', row.scope, name, row.id);
  if (dup) throw new Error('分类名称已存在');
  db.run(`UPDATE content_categories SET name=?, color=?, description=?, sort_order=?, status=?, updated_at=? WHERE id=?`,
    name, input.color !== undefined ? String(input.color) : row.color,
    input.description !== undefined ? String(input.description) : row.description,
    input.sortOrder !== undefined ? Number(input.sortOrder) : row.sort_order,
    input.status !== undefined ? (input.status === 'disabled' ? 'disabled' : 'active') : row.status,
    now(), row.id);
  if (name !== row.name) {
    const column = row.scope === 'phrase' ? 'phrases' : 'kb_docs';
    db.run(`UPDATE ${column} SET category = ? WHERE category = ?`, name, row.name);
  }
  return db.get('SELECT * FROM content_categories WHERE id = ?', row.id);
}

function remove(id) {
  const row = db.get('SELECT * FROM content_categories WHERE id = ?', Number(id));
  if (!row) throw new Error('分类不存在');
  const column = row.scope === 'phrase' ? 'phrases' : 'kb_docs';
  const used = db.get(`SELECT COUNT(*) AS c FROM ${column} WHERE category = ?`, row.name).c;
  if (used) throw new Error(`分类下仍有 ${used} 条内容，不能删除`);
  db.run('DELETE FROM content_categories WHERE id = ?', row.id);
}

module.exports = { DEFAULTS, ensureAll, ensureScope, counts, create, update, remove };
