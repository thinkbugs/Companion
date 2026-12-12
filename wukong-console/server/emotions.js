'use strict';

const db = require('./db');

function list(deviceId) {
  return db.all(
    'SELECT id, name, expression_id, enabled, created_at FROM device_emotions WHERE device_id = ? AND enabled = 1 ORDER BY id',
    deviceId
  ).map((r) => ({ id: r.id, name: r.name, expressionId: r.expression_id, createdAt: r.created_at }));
}

function create(deviceId, name, expressionId, createdBy) {
  const n = String(name || '').trim();
  const e = String(expressionId || '').trim();
  if (!n || n.length > 12) throw new Error('表情名称需为 1–12 个字符');
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(e)) throw new Error('表情标识只能包含字母、数字、下划线或短横线');
  const count = db.get('SELECT COUNT(*) AS c FROM device_emotions WHERE device_id = ?', deviceId).c;
  if (count >= 50) throw new Error('每台设备最多 50 个自定义表情');
  db.run(
    `INSERT INTO device_emotions (device_id, name, expression_id, enabled, created_by, created_at)
     VALUES (?,?,?,1,?,?)
     ON CONFLICT(device_id, name) DO UPDATE SET expression_id = excluded.expression_id, enabled = 1`,
    deviceId, n, e, String(createdBy || ''), Date.now()
  );
  const row = db.get('SELECT * FROM device_emotions WHERE device_id = ? AND name = ?', deviceId, n);
  return { id: row.id, name: row.name, expressionId: row.expression_id, createdAt: row.created_at };
}

function remove(deviceId, id) {
  const row = db.get('SELECT * FROM device_emotions WHERE id = ? AND device_id = ?', Number(id), deviceId);
  if (!row) return false;
  db.run('DELETE FROM device_emotions WHERE id = ?', row.id);
  return true;
}

module.exports = { list, create, remove };
