'use strict';

const db = require('./db');
const performance = require('./performance');
const { now } = require('./util');

const KINDS = {
  birthday: '生日',
  enlistment: '入伍纪念',
  marriage: '结婚纪念',
  memorial: '缅怀纪念',
  festival: '家庭节日',
  memory: '家庭纪念',
};
const PROGRAMS = new Set(['birthday_wish', 'anniversary_memory', 'festival_blessing']);

function dto(row) {
  const device = db.get('SELECT id, name FROM devices WHERE id = ?', row.device_id);
  return {
    id: row.id,
    deviceId: row.device_id,
    deviceName: device ? device.name : `#${row.device_id}`,
    title: row.title,
    personName: row.person_name || '',
    kind: row.kind,
    kindLabel: KINDS[row.kind] || row.kind,
    month: row.month,
    day: row.day,
    year: row.year || null,
    programCode: row.program_code,
    enabled: !!row.enabled,
    lastRunDate: row.last_run_date || '',
    lastRunStatus: row.last_run_status || '',
    createdAt: row.created_at,
  };
}

function list(deviceId) {
  return db.all('SELECT * FROM family_anniversaries WHERE device_id = ? ORDER BY month, day, id', deviceId).map(dto);
}

function create({ device, user, title, personName, kind, month, day, year, programCode }) {
  const t = String(title || '').trim().slice(0, 60);
  const m = Number(month); const d = Number(day);
  if (!t) return { error: '请填写纪念日名称' };
  if (!(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return { error: '日期不合法' };
  const k = KINDS[kind] ? kind : 'memory';
  const p = PROGRAMS.has(programCode) ? programCode : 'birthday_wish';
  const r = db.run(
    `INSERT INTO family_anniversaries (device_id, org_id, app_user_id, title, person_name, kind, month, day, year, program_code, enabled, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    device.id, device.org_id || null, user.id, t, String(personName || '').slice(0, 40),
    k, m, d, year ? Number(year) : null, p, 1, now()
  );
  return { anniversary: dto(db.get('SELECT * FROM family_anniversaries WHERE id = ?', Number(r.lastInsertRowid))) };
}

function remove(deviceId, id) {
  const row = db.get('SELECT * FROM family_anniversaries WHERE id = ? AND device_id = ?', Number(id), deviceId);
  if (!row) return false;
  db.run('DELETE FROM family_anniversaries WHERE id = ?', row.id);
  return true;
}

function toggle(deviceId, id, enabled) {
  const row = db.get('SELECT * FROM family_anniversaries WHERE id = ? AND device_id = ?', Number(id), deviceId);
  if (!row) return null;
  db.run('UPDATE family_anniversaries SET enabled = ? WHERE id = ?', enabled ? 1 : 0, row.id);
  return dto(db.get('SELECT * FROM family_anniversaries WHERE id = ?', row.id));
}

function dueFor(date) {
  const d = new Date(`${date}T00:00:00`);
  if (Number.isNaN(d.getTime())) return [];
  const month = d.getMonth() + 1;
  const day = d.getDate();
  return db.all(
    'SELECT * FROM family_anniversaries WHERE enabled = 1 AND month = ? AND day = ? AND (last_run_date IS NULL OR last_run_date <> ?)',
    month, day, date
  ).map(dto);
}

function tick(date) {
  const today = date || (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const fired = [];
  for (const item of dueFor(today)) {
    const device = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', item.deviceId);
    const program = performance.getProgram(item.programCode);
    if (!device || !program) {
      db.run('UPDATE family_anniversaries SET last_run_date = ?, last_run_status = ? WHERE id = ?', today, 'invalid', item.id);
      continue;
    }
    const years = item.year ? Math.max(0, new Date(today).getFullYear() - Number(item.year)) : 0;
    const out = performance.start(program, device, { name: '纪念日' }, {
      triggerSource: 'anniversary',
      vars: { name: item.personName || '老班长', title: item.title, years: years ? `${years} 周年` : '' },
    });
    const status = out.error ? 'blocked' : 'started';
    db.run('UPDATE family_anniversaries SET last_run_date = ?, last_run_status = ? WHERE id = ?', today, status, item.id);
    fired.push({ id: item.id, title: item.title, status, error: out.error ? out.error.body.error : '' });
  }
  return fired;
}

try {
  setInterval(() => { try { tick(); } catch (e) { console.log('纪念日检查失败：' + e.message); } }, 60000).unref();
} catch { /* ignore */ }

module.exports = { KINDS, list, create, remove, toggle, dueFor, tick, dto };
