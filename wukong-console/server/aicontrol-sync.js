'use strict';

const aicontrol = require('./aicontrol-client');
const db = require('./db');
const { now, sha256, toJson } = require('./util');

let timer = null;
let running = false;

function isMac(value) {
  return /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(String(value || ''));
}

const AICONTROL_CAPABILITY = { xiaozhi: true, realtime: true, tools: true };

async function syncDevices() {
  const r = await aicontrol.request('/admin/api/devices', { timeout: 8000 });
  if (!r.ok || !r.data || !Array.isArray(r.data.devices)) return { ok: false, devices: 0 };
  const org = db.get('SELECT id FROM orgs ORDER BY id LIMIT 1');
  const seen = [];
  for (const d of r.data.devices) {
    if (!isMac(d.mac)) continue;
    seen.push(d.mac);
    let row = db.get('SELECT * FROM devices WHERE sn = ?', d.mac);
    if (!row) {
      const rr = db.run('INSERT INTO devices (sn, name, model, ip, sdk_port, org_id, group_name, capability, notes, protocol, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        d.mac, d.name || `AIControl ${d.mac.slice(-5)}`, d.board || 'Alpha Mini', '', 0,
        org ? org.id : null, 'AIControl', toJson(AICONTROL_CAPABILITY),
        'AIControl 运行时同步', 'aicontrol', now());
      row = db.get('SELECT * FROM devices WHERE id = ?', Number(rr.lastInsertRowid));
    } else if (row.protocol !== 'aicontrol') {
      db.run("UPDATE devices SET protocol = 'aicontrol', capability = ? WHERE id = ?", toJson(AICONTROL_CAPABILITY), row.id);
    }
    if (d.name && d.name !== row.name) db.run('UPDATE devices SET name = ? WHERE id = ?', String(d.name).slice(0, 60), row.id);
    if (d.board && d.board !== row.model) db.run('UPDATE devices SET model = ? WHERE id = ?', String(d.board).slice(0, 40), row.id);
    const capJson = toJson(AICONTROL_CAPABILITY);
    if (row.capability !== capJson) db.run('UPDATE devices SET capability = ? WHERE id = ?', capJson, row.id);
    const online = !!d.online;
    const session = d.session || null;
    db.run(`INSERT INTO device_state (device_id, online, sdk_online, battery, charging, firmware, status_text, last_seen, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET online=excluded.online, sdk_online=0,
      firmware=excluded.firmware, status_text=excluded.status_text, last_seen=excluded.last_seen, updated_at=excluded.updated_at`,
      row.id, online ? 1 : 0, 0, null, null, d.appVersion || '',
      session ? `xiaozhi ${d.transport || 'ws'} · ${session.state || ''} · ${session.mode || ''}` : `xiaozhi ${d.transport || 'ws'}`,
      d.lastSeen || now(), now());
  }
  for (const row of db.all("SELECT * FROM devices WHERE protocol = 'aicontrol' AND deleted = 0")) {
    if (!seen.includes(row.sn)) db.run('UPDATE devices SET deleted = 1 WHERE id = ?', row.id);
  }
  return { ok: true, devices: seen.length };
}

async function syncTurns() {
  const r = await aicontrol.request('/admin/api/history?limit=200', { timeout: 15000 });
  if (!r.ok || !r.data) return { ok: false, inserted: 0 };
  const items = r.data.items || r.data.turns || [];
  let inserted = 0;
  for (const t of items) {
    if (!isMac(t.mac)) continue;
    const d = db.get('SELECT * FROM devices WHERE sn = ? AND deleted = 0', t.mac);
    if (!d) continue;
    const key = `${t.mac}|${t.ts}|${sha256(`${t.user || ''}\u0000${t.assistant || ''}`).slice(0, 16)}`;
    const sources = (t.metrics && t.metrics.sources) || t.knowledge || [];
    const res = db.run(`INSERT INTO turns
      (device_id, session_id, user_text, assistant_text, model, kb_hit, kb_sources, asr_ms, ttft_ms, total_ms, error, tools, provider, failover, rag_mode, protocol, external_key, ts)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT DO UPDATE SET model=excluded.model, kb_hit=excluded.kb_hit, kb_sources=excluded.kb_sources,
        ttft_ms=excluded.ttft_ms, total_ms=excluded.total_ms, provider=excluded.provider, rag_mode=excluded.rag_mode`,
      d.id, '', t.user || '', t.assistant || '', t.model || 'aicontrol', sources.length ? 1 : 0, toJson(sources),
      Number(t.metrics?.asrMs || 0), Number(t.metrics?.firstTokenMs || t.metrics?.firstAudioMs || 0), Number(t.metrics?.totalMs || 0), '',
      '[]', t.transport || '', 0, t.metrics?.mode || '', 'aicontrol', key, t.ts || now());
    inserted += res.changes || 0;
  }
  return { ok: true, inserted };
}

async function syncMemories() {
  const rows = db.all("SELECT * FROM devices WHERE protocol = 'aicontrol' AND deleted = 0");
  let inserted = 0;
  for (const d of rows) {
    const r = await aicontrol.request(`/admin/api/memories?mac=${encodeURIComponent(d.sn)}`, { timeout: 6000 });
    if (!r.ok || !r.data || !Array.isArray(r.data.memories)) continue;
    for (const m of r.data.memories) {
      const res = db.run(`INSERT OR IGNORE INTO memories
        (device_id, person_key, kind, text, source, consented, revoked, external_id, protocol, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`,
        d.id, '默认', 'episodic', String(m.text || '').slice(0, 500), 'aicontrol', 0, 0, m.id, 'aicontrol', m.createdAt || now());
      inserted += res.changes || 0;
    }
  }
  return { ok: true, inserted };
}

async function syncOnce() {
  if (running) return;
  running = true;
  try {
    const devices = await syncDevices();
    if (devices.ok) {
      await syncTurns();
      await syncMemories();
    }
  } catch { /* runtime offline */ } finally {
    running = false;
  }
}

function start(intervalMs = 20000) {
  syncOnce();
  timer = setInterval(syncOnce, intervalMs);
  timer.unref?.();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { start, stop, syncOnce, syncDevices, syncTurns, syncMemories };
