'use strict';

const db = require('./db');
const companion = require('./companion-direct');
const { now } = require('./util');

const SOURCES = ['qr', 'local', 'remote'];

function str(v, max = 200) {
  return v === undefined || v === null ? '' : String(v).trim().slice(0, max);
}

function numOrNull(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function unwrapData(raw) {
  if (raw && typeof raw === 'object' && raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) return raw.data;
  return raw && typeof raw === 'object' ? raw : {};
}

function normalizeConnected(v) {
  if (v === true || v === 1 || v === '1' || v === 'true') return true;
  if (v === false || v === 0 || v === '0' || v === 'false') return false;
  return null;
}

function validateReport(body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, code: 'invalid_report', error: '上报内容必须为对象' };
  }
  if (body.ssid !== undefined && typeof body.ssid !== 'string') {
    return { ok: false, status: 400, code: 'invalid_ssid', error: 'ssid 必须为字符串（≤64 字符）' };
  }
  if (body.ip !== undefined && typeof body.ip !== 'string') {
    return { ok: false, status: 400, code: 'invalid_ip', error: 'ip 必须为字符串' };
  }
  const connected = normalizeConnected(body.connected);
  if (connected === null) {
    return { ok: false, status: 400, code: 'invalid_connected', error: 'connected 必须为布尔值' };
  }
  let rssi = null;
  if (body.rssi !== undefined && body.rssi !== null && body.rssi !== '') {
    const n = Number(body.rssi);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < -200 || n > 0) {
      return { ok: false, status: 400, code: 'invalid_rssi', error: 'rssi 必须为 -200–0 的整数' };
    }
    rssi = n;
  }
  let linkSpeed = null;
  if (body.linkSpeed !== undefined && body.linkSpeed !== null && body.linkSpeed !== '') {
    const n = Number(body.linkSpeed);
    if (!Number.isFinite(n) || n < 0 || n > 100000) {
      return { ok: false, status: 400, code: 'invalid_link_speed', error: 'linkSpeed 必须为 0–100000 的数字' };
    }
    linkSpeed = Math.round(n);
  }
  let frequency = null;
  if (body.frequency !== undefined && body.frequency !== null && body.frequency !== '') {
    const n = Number(body.frequency);
    if (!Number.isFinite(n) || n < 0 || n > 100000) {
      return { ok: false, status: 400, code: 'invalid_frequency', error: 'frequency 必须为 0–100000 的数字' };
    }
    frequency = Math.round(n);
  }
  let source = 'remote';
  if (body.source !== undefined && body.source !== null && body.source !== '') {
    source = String(body.source).toLowerCase();
    if (!SOURCES.includes(source)) {
      return { ok: false, status: 400, code: 'invalid_source', error: 'source 必须为 qr、local 或 remote' };
    }
  }
  let reportedAt = now();
  if (body.at !== undefined && body.at !== null && body.at !== '') {
    const n = Number(body.at);
    if (!Number.isFinite(n) || n <= 0) {
      return { ok: false, status: 400, code: 'invalid_at', error: 'at 必须为毫秒时间戳' };
    }
    reportedAt = Math.round(n);
  }
  // Never copy password/secret fields; only whitelisted fields are persisted.
  return {
    ok: true,
    report: {
      ssid: str(body.ssid, 64),
      ip: str(body.ip, 64),
      connected,
      rssi,
      linkSpeed,
      frequency,
      source,
      reportedAt,
    },
  };
}

function saveReport(deviceId, report) {
  const did = Number(deviceId);
  if (!did) return null;
  const ts = now();
  const r = report || {};
  db.run(
    `INSERT INTO device_wifi_state (device_id, ssid, ip, connected, rssi, link_speed, frequency, source, reported_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(device_id) DO UPDATE SET ssid=excluded.ssid, ip=excluded.ip, connected=excluded.connected,
       rssi=excluded.rssi, link_speed=excluded.link_speed, frequency=excluded.frequency, source=excluded.source,
       reported_at=excluded.reported_at, updated_at=excluded.updated_at`,
    did, str(r.ssid, 64), str(r.ip, 64), r.connected ? 1 : 0,
    r.rssi === undefined ? null : r.rssi,
    r.linkSpeed === undefined ? null : r.linkSpeed,
    r.frequency === undefined ? null : r.frequency,
    str(r.source, 16) || 'remote', Number(r.reportedAt) || ts, ts
  );
  return latestReport(did);
}

function rowToWifi(row) {
  if (!row) return null;
  return {
    ssid: row.ssid || '',
    ip: row.ip || '',
    connected: !!row.connected,
    rssi: row.rssi === null || row.rssi === undefined ? null : Number(row.rssi),
    linkSpeed: row.link_speed === null || row.link_speed === undefined ? null : Number(row.link_speed),
    frequency: row.frequency === null || row.frequency === undefined ? null : Number(row.frequency),
    source: row.source || '',
    reportedAt: row.reported_at,
    updatedAt: row.updated_at,
  };
}

function latestReport(deviceId) {
  const row = db.get('SELECT * FROM device_wifi_state WHERE device_id = ?', Number(deviceId));
  return rowToWifi(row);
}

function clearReport(deviceId) {
  try { db.run('DELETE FROM device_wifi_state WHERE device_id = ?', Number(deviceId)); } catch { /* ignore */ }
}

function fallbackWifi(deviceId) {
  const row = latestReport(deviceId);
  if (!row) {
    return {
      ssid: '', ip: '', connected: false, rssi: null, linkSpeed: null, frequency: null,
      source: 'none', reportedAt: null, hasReport: false,
    };
  }
  return {
    ssid: row.ssid, ip: row.ip, connected: row.connected,
    rssi: row.rssi, linkSpeed: row.linkSpeed, frequency: row.frequency,
    source: 'reported', reportedAt: row.reportedAt, hasReport: true,
  };
}

function summary(deviceId) {
  const row = latestReport(deviceId);
  return {
    ssid: row ? row.ssid : '',
    ip: row ? row.ip : '',
    connected: row ? row.connected : false,
    reportedAt: row ? row.reportedAt : null,
  };
}

function normalizeLive(raw) {
  const d = unwrapData(raw);
  const w = d.wifi && typeof d.wifi === 'object' && !Array.isArray(d.wifi) ? d.wifi : d;
  const connected = normalizeConnected(w.connected);
  return {
    ssid: str(w.ssid, 64),
    ip: str(w.ip, 64),
    connected: connected === null ? false : connected,
    rssi: numOrNull(w.rssi !== undefined ? w.rssi : w.signal),
    linkSpeed: numOrNull(w.linkSpeed !== undefined ? w.linkSpeed : w.link_speed),
    frequency: numOrNull(w.frequency),
    security: str(w.security, 32),
    hidden: w.hidden === true,
    source: 'live',
    reportedAt: null,
  };
}

function normalizeNetworks(raw) {
  const d = unwrapData(raw);
  let list = [];
  if (Array.isArray(raw)) list = raw;
  else if (Array.isArray(d.networks)) list = d.networks;
  else if (Array.isArray(d.results)) list = d.results;
  else if (Array.isArray(d.list)) list = d.list;
  else if (Array.isArray(d.aps)) list = d.aps;
  else if (Array.isArray(d.wifi)) list = d.wifi;
  const out = [];
  for (const item of list.slice(0, 100)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const ssid = str(item.ssid !== undefined ? item.ssid : item.name, 64);
    const bssid = str(item.bssid !== undefined ? item.bssid : item.mac, 32);
    if (!ssid && !bssid) continue;
    const net = { ssid, bssid, security: str(item.security !== undefined ? item.security : item.capabilities, 48) };
    const rssi = numOrNull(item.rssi !== undefined ? item.rssi : (item.signal !== undefined ? item.signal : item.level));
    if (rssi !== null) net.rssi = rssi;
    const freq = numOrNull(item.frequency);
    if (freq !== null) net.frequency = freq;
    net.hidden = item.hidden === true || ssid === '';
    if (item.connected !== undefined) net.connected = !!item.connected;
    out.push(net);
  }
  return out;
}

function statusTimeout() { return Number(process.env.WIFI_STATUS_TIMEOUT_MS) || 5000; }
function scanTimeout() { return Number(process.env.WIFI_SCAN_TIMEOUT_MS) || 15000; }
function connectTimeout() { return Number(process.env.WIFI_CONNECT_TIMEOUT_MS) || 25000; }
function forgetTimeout() { return Number(process.env.WIFI_FORGET_TIMEOUT_MS) || 10000; }

function companionWifi(device, action, { method = 'POST', body, timeout } = {}) {
  const to = Number(timeout) || (action === 'status' ? statusTimeout() : action === 'scan' ? scanTimeout() : action === 'connect' ? connectTimeout() : forgetTimeout());
  return companion.call(device, `/api/wifi/${action}`, {}, to, {
    method: action === 'status' ? 'GET' : method,
    ...(body !== undefined ? { body } : {}),
  });
}

function scrubSecret(text, secret) {
  const s = String(text === undefined || text === null ? '' : text);
  if (!secret) return s;
  return s.split(String(secret)).join('[redacted]');
}

module.exports = {
  SOURCES, validateReport, saveReport, latestReport, clearReport, fallbackWifi, summary,
  normalizeLive, normalizeNetworks, scrubSecret,
  statusTimeout, scanTimeout, connectTimeout, forgetTimeout, companionWifi,
};
