'use strict';

const db = require('./db');
const alerts = require('./alerts');

function check(opts = {}) {
  const now = Number(opts.now) || Date.now();
  const onlyDevice = opts.deviceId ? Number(opts.deviceId) : null;
  const rows = onlyDevice
    ? db.all('SELECT r.*, d.name, d.sn, d.created_at AS device_created FROM call_rules r JOIN devices d ON d.id = r.device_id WHERE r.device_id = ? AND d.deleted = 0', onlyDevice)
    : db.all('SELECT r.*, d.name, d.sn, d.created_at AS device_created FROM call_rules r JOIN devices d ON d.id = r.device_id WHERE d.deleted = 0');
  const triggered = [];
  for (const rule of rows) {
    if (!rule.silence_enabled || !rule.silence_minutes) continue;
    const lastTurn = db.get('SELECT MAX(ts) AS ts FROM turns WHERE device_id = ?', rule.device_id);
    const state = db.get('SELECT last_seen FROM device_state WHERE device_id = ?', rule.device_id);
    const last = opts.lastTurnAt !== undefined
      ? Number(opts.lastTurnAt)
      : (lastTurn && lastTurn.ts) || (state && state.last_seen) || rule.device_created;
    const idleMs = now - last;
    if (idleMs < rule.silence_minutes * 60 * 1000) continue;
    const result = alerts.raise({
      type: 'silence', severity: 'medium', deviceId: rule.device_id,
      message: `${rule.name || rule.sn} 静默超过 ${rule.silence_minutes} 分钟`,
      payload: { lastTurnAt: last, minutes: rule.silence_minutes, idleMs },
      dedupeMs: opts.force ? 0 : undefined,
    });
    if (!result.deduped) triggered.push(result.alert.id);
  }
  return { checked: rows.length, triggered };
}

module.exports = { check };
