'use strict';

const crypto = require('crypto');
const db = require('./db');
const log = require('./logger');

function allowHosts() {
  return db.kvGet('alerts.allowHosts', ['127.0.0.1', 'localhost']);
}

function hostAllowed(urlString) {
  try {
    const url = new URL(urlString);
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    return allowHosts().includes(url.hostname);
  } catch {
    return false;
  }
}

function payloadFor(channel, alert) {
  if (channel.type === 'wecom') {
    return {
      msgtype: 'text',
      text: {
        content: [
          `【云班长告警】${alert.message}`,
          `类型：${alert.type} / 级别：${alert.severity}`,
          `设备：${alert.device_id || '-'}`,
          `时间：${new Date(alert.created_at).toLocaleString('zh-CN')}`,
        ].join('\n'),
      },
    };
  }
  return { event: 'alert', alert, at: Date.now() };
}

async function deliver(channel, alert, extra) {
  const body = JSON.stringify(payloadFor(channel, alert));
  const headers = { 'Content-Type': 'application/json' };
  if (channel.secret) {
    headers['x-wc-signature'] = crypto.createHmac('sha256', channel.secret).update(body).digest('hex');
  }
  const started = Date.now();
  try {
    const res = await fetch(channel.url, { method: 'POST', headers, body, signal: AbortSignal.timeout(6000) });
    const text = await res.text().catch(() => '');
    db.run('INSERT INTO alert_deliveries (channel_id, alert_id, status, http_status, response, created_at) VALUES (?,?,?,?,?,?)',
      channel.id, extra && extra.alertId || null, res.ok ? 'delivered' : 'failed', res.status, text.slice(0, 300), Date.now());
    return { ok: res.ok, status: res.status, latencyMs: Date.now() - started, response: text.slice(0, 160) };
  } catch (e) {
    db.run('INSERT INTO alert_deliveries (channel_id, alert_id, status, http_status, response, created_at) VALUES (?,?,?,?,?,?)',
      channel.id, extra && extra.alertId || null, 'failed', 0, e.message.slice(0, 300), Date.now());
    return { ok: false, status: 0, latencyMs: Date.now() - started, error: e.message };
  }
}

async function dispatch(alert) {
  const channels = db.all('SELECT * FROM alert_channels WHERE enabled = 1');
  const out = [];
  for (const channel of channels) {
    if (!hostAllowed(channel.url)) {
      out.push({ channel: channel.name, ok: false, error: `主机不在告警允许列表：${channel.url}` });
      continue;
    }
    out.push({ channel: channel.name, ...(await deliver(channel, alert, { alertId: alert.id })) });
  }
  return out;
}

function raise({ type, severity = 'medium', deviceId = null, message, payload = {}, dedupeMs = 30 * 60 * 1000 }) {
  const since = Date.now() - dedupeMs;
  const existing = db.get(
    'SELECT * FROM alerts WHERE type = ? AND IFNULL(device_id,0) = IFNULL(?,0) AND created_at > ? ORDER BY id DESC LIMIT 1',
    type, deviceId, since
  );
  if (existing) return { alert: existing, deduped: true, deliveries: [] };
  const r = db.run('INSERT INTO alerts (type, severity, device_id, message, status, payload, created_at) VALUES (?,?,?,?,?,?,?)',
    type, severity, deviceId, String(message || ''), 'open', db.toJson(payload), Date.now());
  const alert = db.get('SELECT * FROM alerts WHERE id = ?', Number(r.lastInsertRowid));
  const deliveries = dispatch(alert).catch((e) => { log.warn(`告警外发失败: ${e.message}`); return []; });
  return { alert, deduped: false, deliveries };
}

async function testChannel(channel) {
  if (!hostAllowed(channel.url)) return { ok: false, error: `主机不在告警允许列表：${channel.url}` };
  const sample = { id: null, type: 'test', severity: 'low', device_id: null, message: '告警通道测试', created_at: Date.now() };
  return deliver(channel, sample);
}

module.exports = { dispatch, raise, testChannel, hostAllowed, allowHosts };
