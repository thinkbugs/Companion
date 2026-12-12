'use strict';

const db = require('./db');
const serviceDesk = require('./service-desk');
const { now, parseJson, toJson } = require('./util');

const CAPACITY = 5;
const SLOTS = [];
for (const [startH, startM, endH, endM] of [[9, 0, 11, 30], [14, 0, 16, 30]]) {
  let h = startH; let m = startM;
  while (h < endH || (h === endH && m <= endM)) {
    SLOTS.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    m += 30;
    if (m >= 60) { m = 0; h += 1; }
  }
}

function orgDevices(orgIds) {
  if (!Array.isArray(orgIds)) return null;
  if (!orgIds.length) return [];
  return db.all(`SELECT id FROM devices WHERE deleted = 0 AND org_id IN (${orgIds.join(',')})`).map((x) => x.id);
}

function windowDto(row) {
  return {
    id: row.id,
    orgId: row.org_id,
    name: row.name,
    serviceTypes: parseJson(row.service_types, []),
    enabled: !!row.enabled,
    createdAt: row.created_at,
  };
}

function listWindows({ orgIds = null, enabledOnly = false } = {}) {
  let rows = db.all('SELECT * FROM service_windows ORDER BY id');
  const ids = orgDevices(orgIds);
  if (ids) {
    const orgSet = new Set((orgIds || []).map(Number));
    rows = rows.filter((r) => !r.org_id || orgSet.has(Number(r.org_id)));
  }
  if (enabledOnly) rows = rows.filter((r) => r.enabled);
  return rows.map(windowDto);
}

function createWindow({ orgId, name, serviceTypes }) {
  const n = String(name || '').trim().slice(0, 40);
  if (!n) return { error: '窗口名称不能为空' };
  const r = db.run('INSERT INTO service_windows (org_id, name, service_types, enabled, created_at) VALUES (?,?,?,?,?)',
    orgId ? Number(orgId) : null, n, toJson(Array.isArray(serviceTypes) ? serviceTypes : []), 1, now());
  return { window: windowDto(db.get('SELECT * FROM service_windows WHERE id = ?', Number(r.lastInsertRowid))) };
}

function updateWindow(id, patch = {}) {
  const row = db.get('SELECT * FROM service_windows WHERE id = ?', Number(id));
  if (!row) return null;
  const name = patch.name === undefined ? row.name : String(patch.name).trim().slice(0, 40);
  const types = patch.serviceTypes === undefined ? parseJson(row.service_types, []) : (Array.isArray(patch.serviceTypes) ? patch.serviceTypes : []);
  const enabled = patch.enabled === undefined ? row.enabled : (patch.enabled ? 1 : 0);
  db.run('UPDATE service_windows SET name=?, service_types=?, enabled=? WHERE id=?', name, toJson(types), enabled, row.id);
  return { window: windowDto(db.get('SELECT * FROM service_windows WHERE id = ?', row.id)) };
}

function deleteWindow(id) {
  const row = db.get('SELECT * FROM service_windows WHERE id = ?', Number(id));
  if (!row) return false;
  db.run('DELETE FROM service_windows WHERE id = ?', row.id);
  return true;
}

function pickWindow(serviceType, orgId) {
  const rows = db.all('SELECT * FROM service_windows WHERE enabled = 1 AND (? IS NULL OR org_id IS NULL OR org_id = ?) ORDER BY id', orgId ? Number(orgId) : null, orgId ? Number(orgId) : null);
  const exact = rows.find((r) => parseJson(r.service_types, []).includes(serviceType));
  return exact || rows[0] || null;
}

function validateDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return false;
  const t = new Date(`${date}T00:00:00`).getTime();
  if (!Number.isFinite(t)) return false;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return t >= today.getTime();
}

function slotStats(device, date, serviceType) {
  const window = pickWindow(serviceType, device.org_id);
  const rows = db.all(
    `SELECT slot, status FROM service_appointments WHERE device_id = ? AND date = ? AND service_type = ? AND status IN ('booked','confirmed','checked_in')`,
    device.id, date, serviceType
  );
  const counts = {};
  for (const r of rows) counts[r.slot] = (counts[r.slot] || 0) + 1;
  return SLOTS.map((slot) => {
    const used = counts[slot] || 0;
    return { slot, capacity: CAPACITY, used, available: Math.max(0, CAPACITY - used), window: window ? window.name : '' };
  });
}

function codeValue() {
  for (let i = 0; i < 20; i += 1) {
    const code = String(Math.floor(Math.random() * 1000000)).padStart(6, '0');
    if (!db.get('SELECT id FROM service_appointments WHERE code = ?', code)) return code;
  }
  throw new Error('预约码生成失败');
}

function appointmentDto(row) {
  if (!row) return null;
  const device = db.get('SELECT id, name FROM devices WHERE id = ?', row.device_id);
  const type = serviceDesk.TYPES[row.service_type] || serviceDesk.TYPES.other;
  return {
    id: row.id,
    code: row.code,
    deviceId: row.device_id,
    deviceName: device ? device.name : `#${row.device_id}`,
    appUserId: row.app_user_id || null,
    name: row.name || '',
    phone: row.phone || '',
    serviceType: row.service_type,
    serviceLabel: type.label,
    date: row.date,
    slot: row.slot,
    status: row.status,
    windowId: row.window_id || null,
    ticketId: row.ticket_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function createAppointment({ device, user, date, slot, serviceType, name, phone }) {
  if (!validateDate(date)) return { error: '请选择今天或之后的日期' };
  if (!SLOTS.includes(slot)) return { error: '请选择有效时段' };
  const type = serviceDesk.TYPES[serviceType] ? serviceType : 'other';
  const stat = slotStats(device, date, type).find((s) => s.slot === slot);
  if (!stat || stat.available <= 0) return { error: '该时段已约满' };
  const existing = db.get(
    "SELECT * FROM service_appointments WHERE device_id = ? AND app_user_id = ? AND date = ? AND slot = ? AND status IN ('booked','confirmed')",
    device.id, user.id, date, slot
  );
  if (existing) return { existing: true, appointment: appointmentDto(existing) };
  const window = pickWindow(type, device.org_id);
  const code = codeValue();
  const r = db.run(
    `INSERT INTO service_appointments (code, device_id, org_id, app_user_id, name, phone, service_type, date, slot, status, window_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    code, device.id, device.org_id || null, user.id, String(name || user.nickname || '').slice(0, 40),
    String(phone || '').slice(0, 20), type, date, slot, 'booked', window ? window.id : null, now(), now()
  );
  serviceDesk.event({ appUserId: user.id, deviceId: device.id, orgId: device.org_id, type: 'appointment.create', payload: { appointmentId: Number(r.lastInsertRowid), date, slot } });
  return { appointment: appointmentDto(db.get('SELECT * FROM service_appointments WHERE id = ?', Number(r.lastInsertRowid))) };
}

function listMine(deviceId, userId) {
  return db.all('SELECT * FROM service_appointments WHERE device_id = ? AND app_user_id = ? ORDER BY date DESC, slot DESC LIMIT 50', deviceId, userId).map(appointmentDto);
}

function cancelAppointment(deviceId, userId, id) {
  const row = db.get('SELECT * FROM service_appointments WHERE id = ? AND device_id = ? AND app_user_id = ?', Number(id), deviceId, userId);
  if (!row) return false;
  if (!['booked', 'confirmed'].includes(row.status)) return false;
  db.run("UPDATE service_appointments SET status = 'cancelled', updated_at = ? WHERE id = ?", now(), row.id);
  serviceDesk.event({ appUserId: userId, deviceId, orgId: row.org_id, type: 'appointment.cancel', payload: { appointmentId: row.id } });
  return true;
}

function checkinAppointment(row, device, user) {
  if (!row || row.device_id !== device.id) return { error: '预约不存在' };
  if (!['booked', 'confirmed'].includes(row.status)) return { error: '该预约当前不可签到' };
  const out = serviceDesk.createTicket({ device, user, serviceType: row.service_type, name: row.name, phone: row.phone });
  const ticket = out.ticket;
  db.run("UPDATE service_appointments SET status = 'checked_in', ticket_id = ?, updated_at = ? WHERE id = ?", ticket.id, now(), row.id);
  serviceDesk.event({ appUserId: user.id, deviceId: device.id, orgId: device.org_id, type: 'appointment.checkin', payload: { appointmentId: row.id, ticketId: ticket.id } });
  return { appointment: appointmentDto(db.get('SELECT * FROM service_appointments WHERE id = ?', row.id)), ticket };
}

function listAppointments({ orgIds = null, date = '', deviceId = 0, status = '' } = {}) {
  const ids = orgDevices(orgIds);
  let rows = db.all('SELECT * FROM service_appointments WHERE (? = 0 OR device_id = ?) ORDER BY date, slot, id', Number(deviceId) || 0, Number(deviceId) || 0);
  if (ids) rows = rows.filter((r) => ids.includes(r.device_id));
  if (date) rows = rows.filter((r) => r.date === date);
  if (status) rows = rows.filter((r) => r.status === status);
  return rows.map(appointmentDto);
}

function setAppointmentStatus(id, status) {
  const allowed = ['confirmed', 'cancelled', 'completed', 'missed'];
  if (!allowed.includes(status)) return null;
  const row = db.get('SELECT * FROM service_appointments WHERE id = ?', Number(id));
  if (!row) return null;
  db.run('UPDATE service_appointments SET status = ?, updated_at = ? WHERE id = ?', status, now(), row.id);
  serviceDesk.event({ deviceId: row.device_id, orgId: row.org_id, type: `appointment.${status}`, payload: { appointmentId: row.id } });
  return appointmentDto(db.get('SELECT * FROM service_appointments WHERE id = ?', row.id));
}

function summary({ orgIds = null, date } = {}) {
  const list = listAppointments({ orgIds, date: date || new Date().toISOString().slice(0, 10) });
  const counts = {};
  for (const s of ['booked', 'confirmed', 'checked_in', 'completed', 'cancelled', 'missed']) counts[s] = list.filter((x) => x.status === s).length;
  return { date: date || new Date().toISOString().slice(0, 10), total: list.length, counts };
}

module.exports = {
  SLOTS, CAPACITY, listWindows, createWindow, updateWindow, deleteWindow, pickWindow,
  slotStats, createAppointment, listMine, cancelAppointment, checkinAppointment, appointmentDto,
  listAppointments, setAppointmentStatus, summary,
};
