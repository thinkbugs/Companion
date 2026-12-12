'use strict';

const db = require('./db');

function forDevice(deviceId, limit = 8) {
  return db.all(
    `SELECT person_key, kind, text, created_at FROM memories
     WHERE device_id = ? AND consented = 1 AND revoked = 0
     ORDER BY created_at DESC LIMIT ?`,
    deviceId, limit
  );
}

function block(rows) {
  if (!rows || !rows.length) return '';
  const lines = rows.map((m) => `- [${m.kind || 'episodic'}] ${String(m.text || '').slice(0, 120)}`);
  return [
    '以下是本设备访客授权保存的记忆。仅在对方主动提到相关内容时自然使用，不要主动复述隐私，也不要声称记得未授权信息：',
    ...lines,
  ].join('\n');
}

module.exports = { forDevice, block };
