'use strict';

const db = require('./db');
const hub = require('./hub-client');
const { now, parseJson, toJson } = require('./util');

const TYPES = {
  policy: { prefix: 'A', label: '政策咨询' },
  benefit: { prefix: 'B', label: '优待证办理' },
  job: { prefix: 'C', label: '就业服务' },
  other: { prefix: 'D', label: '其他事项' },
};

function dayStart(ts = Date.now()) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function orgDeviceIds(orgIds) {
  if (!Array.isArray(orgIds)) return null;
  if (!orgIds.length) return [];
  return db.all(`SELECT id FROM devices WHERE deleted = 0 AND org_id IN (${orgIds.join(',')})`).map((x) => x.id);
}

function scopeWhere(orgIds, alias = '') {
  const ids = orgDeviceIds(orgIds);
  if (!ids) return { sql: '', args: [] };
  if (!ids.length) return { sql: ' AND 1=0', args: [] };
  return { sql: ` AND ${alias ? alias + '.' : ''}device_id IN (${ids.join(',')})`, args: [] };
}

function event({ appUserId = null, deviceId = null, orgId = null, type, payload = {} }) {
  try {
    db.run('INSERT INTO app_events (app_user_id, device_id, org_id, type, payload, created_at) VALUES (?,?,?,?,?,?)',
      appUserId || null, deviceId || null, orgId || null, String(type || 'event'), toJson(payload), now());
  } catch { /* never break the request */ }
}

function nextTicketNo(deviceId, serviceType) {
  const type = TYPES[serviceType] ? serviceType : 'other';
  const prefix = TYPES[type].prefix;
  const count = db.get('SELECT COUNT(*) AS c FROM service_tickets WHERE device_id = ? AND created_at >= ?', deviceId, dayStart()).c;
  return prefix + String(count + 1).padStart(3, '0');
}

function waitingCount(deviceId) {
  return db.get("SELECT COUNT(*) AS c FROM service_tickets WHERE device_id = ? AND status IN ('waiting','called','serving')", deviceId).c;
}

function positionOf(ticket) {
  if (!ticket || !['waiting', 'called', 'serving'].includes(ticket.status)) return 0;
  const before = db.get(
    "SELECT COUNT(*) AS c FROM service_tickets WHERE device_id = ? AND status = 'waiting' AND created_at < ?",
    ticket.device_id, ticket.created_at
  ).c;
  return ticket.status === 'waiting' ? before + 1 : 0;
}

function ticketDto(row) {
  if (!row) return null;
  const device = db.get('SELECT id, name FROM devices WHERE id = ?', row.device_id);
  const type = TYPES[row.service_type] || TYPES.other;
  return {
    id: row.id,
    ticketNo: row.ticket_no,
    deviceId: row.device_id,
    deviceName: device ? device.name : `#${row.device_id}`,
    serviceType: row.service_type,
    serviceLabel: type.label,
    personName: row.person_name || '',
    phone: row.phone || '',
    appUserId: row.app_user_id || null,
    status: row.status,
    counter: row.counter || '',
    note: row.note || '',
    calledAt: row.called_at || null,
    doneAt: row.done_at || null,
    createdAt: row.created_at,
    position: positionOf(row),
    waiting: waitingCount(row.device_id),
  };
}

function activeFor(deviceId, userId) {
  return db.get(
    "SELECT * FROM service_tickets WHERE device_id = ? AND app_user_id = ? AND status IN ('waiting','called','serving') ORDER BY id DESC LIMIT 1",
    deviceId, userId
  );
}

function createTicket({ device, user, serviceType, name, phone }) {
  const type = TYPES[serviceType] ? serviceType : 'other';
  const existing = activeFor(device.id, user.id);
  if (existing) return { existing: true, ticket: ticketDto(existing) };
  const ticketNo = nextTicketNo(device.id, type);
  const r = db.run(
    `INSERT INTO service_tickets (ticket_no, device_id, org_id, service_type, person_name, phone, app_user_id, status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ticketNo, device.id, device.org_id || null, type,
    String(name || user.nickname || '').slice(0, 40), String(phone || '').slice(0, 20),
    user.id, 'waiting', now(), now()
  );
  const row = db.get('SELECT * FROM service_tickets WHERE id = ?', Number(r.lastInsertRowid));
  event({ appUserId: user.id, deviceId: device.id, orgId: device.org_id, type: 'ticket.create', payload: { ticketId: row.id, ticketNo, serviceType: type } });
  return { ticket: ticketDto(row) };
}

function cancelTicket(deviceId, userId, id) {
  const row = db.get('SELECT * FROM service_tickets WHERE id = ? AND device_id = ? AND app_user_id = ?', Number(id), deviceId, userId);
  if (!row) return false;
  if (!['waiting', 'called'].includes(row.status)) return false;
  db.run("UPDATE service_tickets SET status = 'cancelled', updated_at = ? WHERE id = ?", now(), row.id);
  event({ appUserId: userId, deviceId, orgId: row.org_id, type: 'ticket.cancel', payload: { ticketId: row.id } });
  return true;
}

function listTickets({ orgIds = null, deviceId = 0, status = '', limit = 50 } = {}) {
  const scope = scopeWhere(orgIds);
  const rows = db.all(
    `SELECT * FROM service_tickets WHERE (? = 0 OR device_id = ?) ${status ? 'AND status = ?' : ''}${scope.sql}
     ORDER BY CASE status WHEN 'called' THEN 0 WHEN 'serving' THEN 1 WHEN 'waiting' THEN 2 ELSE 3 END, created_at ASC LIMIT ?`,
    Number(deviceId) || 0, Number(deviceId) || 0, ...(status ? [status] : []), Math.max(1, Math.min(200, Number(limit) || 50))
  );
  return rows.map(ticketDto);
}

async function callTicket(id, { counter = '', announce = false, device = null } = {}) {
  const row = db.get('SELECT * FROM service_tickets WHERE id = ?', Number(id));
  if (!row) return null;
  db.run("UPDATE service_tickets SET status = 'called', called_at = ?, counter = ?, updated_at = ? WHERE id = ?",
    now(), String(counter || '').slice(0, 20), now(), row.id);
  const fresh = db.get('SELECT * FROM service_tickets WHERE id = ?', row.id);
  event({ deviceId: fresh.device_id, orgId: fresh.org_id, type: 'ticket.call', payload: { ticketId: fresh.id, counter } });
  let announcement = { ok: false, skipped: true };
  if (announce && device) {
    const text = `请 ${fresh.ticket_no} 号，${fresh.person_name || ''}，到 ${counter || '服务窗口'} 办理。`;
    announcement = await hub.command(device.sn, 'say', { text: text.slice(0, 120) }, 20000).catch((e) => ({ ok: false, error: e.message }));
    hub.command(device.sn, 'screen', { text: `${fresh.ticket_no} → ${counter || '窗口'}` }, 8000).catch(() => { /* ignore */ });
  }
  return { ticket: ticketDto(fresh), announcement };
}

function setTicketStatus(id, status) {
  const allowed = ['serving', 'done', 'missed'];
  if (!allowed.includes(status)) return null;
  const row = db.get('SELECT * FROM service_tickets WHERE id = ?', Number(id));
  if (!row) return null;
  db.run('UPDATE service_tickets SET status = ?, done_at = ?, updated_at = ? WHERE id = ?',
    status, status === 'done' ? now() : null, now(), row.id);
  const fresh = db.get('SELECT * FROM service_tickets WHERE id = ?', row.id);
  event({ deviceId: fresh.device_id, orgId: fresh.org_id, type: `ticket.${status}`, payload: { ticketId: fresh.id } });
  return ticketDto(fresh);
}

function ticketStats({ orgIds = null, deviceId = 0 } = {}) {
  const scope = scopeWhere(orgIds);
  const today = dayStart();
  const base = `FROM service_tickets WHERE created_at >= ? ${deviceId ? 'AND device_id = ?' : ''}${scope.sql}`;
  const args = [today, ...(deviceId ? [Number(deviceId)] : [])];
  const counts = {};
  for (const s of ['waiting', 'called', 'serving', 'done', 'missed', 'cancelled']) {
    counts[s] = db.get(`SELECT COUNT(*) AS c ${base} AND status = ?`, ...args, s).c;
  }
  return Object.assign(counts, { total: Object.values(counts).reduce((n, x) => n + x, 0), waitingNow: waitingCount(Number(deviceId) || 0) });
}

function createReview({ device, user, ticketId, rating, tags, comment }) {
  const score = Math.max(1, Math.min(5, Number(rating) || 0));
  if (!score) return { error: '请选择 1–5 分' };
  let ticket = null;
  if (ticketId) {
    ticket = db.get('SELECT * FROM service_tickets WHERE id = ? AND device_id = ?', Number(ticketId), device.id);
    if (!ticket) return { error: '工单不存在' };
    const exists = db.get('SELECT id FROM service_reviews WHERE ticket_id = ? AND app_user_id = ?', ticket.id, user.id);
    if (exists) return { error: '本次服务已评价' };
  }
  const r = db.run(
    'INSERT INTO service_reviews (device_id, org_id, ticket_id, app_user_id, rating, tags, comment, source, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    device.id, device.org_id || null, ticket ? ticket.id : null, user.id, score,
    toJson(Array.isArray(tags) ? tags.slice(0, 6) : []), String(comment || '').slice(0, 500), 'app', now()
  );
  event({ appUserId: user.id, deviceId: device.id, orgId: device.org_id, type: 'review.create', payload: { reviewId: Number(r.lastInsertRowid), rating: score, ticketId: ticket ? ticket.id : null } });
  return { review: db.get('SELECT * FROM service_reviews WHERE id = ?', Number(r.lastInsertRowid)) };
}

function myReview(deviceId, userId, ticketId) {
  return db.get('SELECT * FROM service_reviews WHERE device_id = ? AND app_user_id = ? AND (? = 0 OR ticket_id = ?) ORDER BY id DESC LIMIT 1',
    deviceId, userId, Number(ticketId) || 0, Number(ticketId) || 0);
}

function reviewStats({ orgIds = null, deviceId = 0, days = 30 } = {}) {
  const scope = scopeWhere(orgIds);
  const since = now() - Math.max(1, Math.min(365, Number(days) || 30)) * 86400000;
  const rows = db.all(
    `SELECT * FROM service_reviews WHERE created_at >= ? ${deviceId ? 'AND device_id = ?' : ''}${scope.sql} ORDER BY created_at DESC LIMIT 500`,
    since, ...(deviceId ? [Number(deviceId)] : [])
  );
  const count = rows.length;
  const avg = count ? Math.round(rows.reduce((n, r) => n + Number(r.rating), 0) / count * 10) / 10 : 0;
  const dist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const r of rows) dist[r.rating] = (dist[r.rating] || 0) + 1;
  return {
    count, avg, distribution: dist,
    recent: rows.slice(0, 20).map((r) => ({
      id: r.id, deviceId: r.device_id, rating: r.rating, tags: parseJson(r.tags, []),
      comment: r.comment || '', ticketId: r.ticket_id || null, createdAt: r.created_at,
    })),
  };
}

function journey({ orgIds = null, deviceId = 0, days = 7 } = {}) {
  const span = Math.max(1, Math.min(90, Number(days) || 7));
  const since = now() - span * 86400000;
  const scope = scopeWhere(orgIds);
  const dev = deviceId ? ` AND device_id = ${Number(deviceId)}` : '';
  const tickets = db.all(`SELECT * FROM service_tickets WHERE created_at >= ?${dev}${scope.sql}`, since);
  const reviews = db.all(`SELECT * FROM service_reviews WHERE created_at >= ?${dev}${scope.sql}`, since);
  const events = db.all(`SELECT * FROM app_events WHERE created_at >= ?${dev}${scope.sql} ORDER BY id DESC LIMIT 200`, since);
  const handoffs = db.all(
    `SELECT * FROM handoffs WHERE created_at >= ?${deviceId ? ` AND device_id = ${Number(deviceId)}` : ''}${scope.sql ? scope.sql.replace('device_id', 'device_id') : ''}`,
    since
  );
  const memberWhere = scope.sql ? ` AND m.device_id IN (${(orgDeviceIds(orgIds) || []).join(',') || '-1'})` : '';
  const boundUsers = db.get(
    `SELECT COUNT(DISTINCT m.user_id) AS c FROM app_device_members m WHERE m.created_at >= ?${memberWhere}`,
    since
  ).c;
  const visitors = new Set([
    ...tickets.map((t) => t.app_user_id).filter(Boolean),
    ...reviews.map((r) => r.app_user_id).filter(Boolean),
    ...events.map((e) => e.app_user_id).filter(Boolean),
  ]).size;
  const called = tickets.filter((t) => ['called', 'serving', 'done', 'missed'].includes(t.status)).length;
  const completed = tickets.filter((t) => t.status === 'done').length;
  const rated = new Set(reviews.map((r) => r.ticket_id).filter(Boolean)).size;
  const showStarts = events.filter((e) => e.type === 'perf.start').length;
  const daily = [];
  for (let i = span - 1; i >= 0; i -= 1) {
    const start = dayStart(now() - i * 86400000);
    const endTs = start + 86400000;
    daily.push({
      date: new Date(start).toISOString().slice(5, 10),
      tickets: tickets.filter((t) => t.created_at >= start && t.created_at < endTs).length,
      completed: tickets.filter((t) => t.status === 'done' && t.done_at >= start && t.done_at < endTs).length,
      reviews: reviews.filter((r) => r.created_at >= start && r.created_at < endTs).length,
    });
  }
  const rate = (a, b) => (b ? Math.round(a / b * 1000) / 10 : 0);
  return {
    days: span,
    visitors,
    boundUsers,
    funnel: {
      visitors,
      bound: boundUsers,
      tickets: tickets.length,
      called,
      completed,
      reviewed: rated,
      handoffs: handoffs.length,
      shows: showStarts,
    },
    conversion: {
      ticketToCall: rate(called, tickets.length),
      callToDone: rate(completed, called || 0),
      doneToReview: rate(rated, completed || 0),
    },
    reviews: reviewStats({ orgIds, deviceId, days: span }),
    daily,
    recent: events.slice(0, 30).map((e) => ({
      id: e.id, type: e.type, appUserId: e.app_user_id, deviceId: e.device_id,
      payload: parseJson(e.payload, {}), createdAt: e.created_at,
    })),
  };
}

function summary({ orgIds = null, deviceId = 0 } = {}) {
  return {
    tickets: ticketStats({ orgIds, deviceId }),
    reviews: reviewStats({ orgIds, deviceId, days: 7 }),
  };
}

module.exports = {
  TYPES, event, createTicket, activeFor, cancelTicket, listTickets, callTicket,
  setTicketStatus, ticketStats, createReview, myReview, reviewStats, journey, summary, ticketDto,
};
