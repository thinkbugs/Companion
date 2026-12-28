'use strict';

const config = require('./config');

function base() {
  return String(config.get().hubUrl || 'http://127.0.0.1:8802').replace(/\/+$/, '');
}

async function request(path, { method = 'GET', body, timeout = 15000, raw = false } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(base() + path, {
      method,
      headers: {
        'x-hub-token': config.get().hubToken,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    if (raw) return { ok: res.ok, status: res.status, res };
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    const message = e.name === 'AbortError' ? `Hub 请求超时（${timeout}ms）` : `Hub 不可达：${e.message}`;
    const code = e.name === 'AbortError' ? 'hub_timeout' : 'hub_unreachable';
    return { ok: false, status: 503, data: { error: message, code } };
  } finally {
    clearTimeout(timer);
  }
}

async function health() {
  const r = await request('/health', { timeout: 8000 });
  return r.ok ? r.data : { ok: false, error: r.data && r.data.error };
}

async function status() {
  const r = await request('/devices', { timeout: 15000 });
  return r.ok ? { ok: true, ...r.data } : { ok: false, devices: [], error: r.data && r.data.error };
}

async function command(deviceId, type, payload, timeout = 45000) {
  return request(`/devices/${encodeURIComponent(deviceId)}/command`, {
    method: 'POST', body: { type, payload }, timeout,
  });
}

async function turn(deviceId, text, opts = {}) {
  return request(`/devices/${encodeURIComponent(deviceId)}/turn`, {
    method: 'POST', body: { text, ...opts }, timeout: 90000,
  });
}

async function pushConfig(snapshot) {
  return request('/config', { method: 'POST', body: snapshot, timeout: 20000 });
}

async function testProvider(kind, index = 0) {
  return request('/test-provider', { method: 'POST', body: { kind, index }, timeout: 60000 });
}

async function discover() {
  return request('/discover', { method: 'POST', body: {}, timeout: 20000 });
}

async function streamEvents(req, res) {
  const controller = new AbortController();
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  let closed = false;
  req.on('close', () => { closed = true; controller.abort(); });
  try {
    const upstream = await fetch(base() + '/events', {
      headers: { 'x-hub-token': config.get().hubToken },
      signal: controller.signal,
    });
    if (!upstream.ok || !upstream.body) {
      res.write(`data: ${JSON.stringify({ type: 'hub.offline', error: `HTTP ${upstream.status}` })}\n\n`);
      res.end();
      return;
    }
    const reader = upstream.body.getReader();
    const decoder = new TextDecoder('utf-8');
    while (!closed) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(decoder.decode(value, { stream: true }));
    }
  } catch (e) {
    if (!closed) {
      try { res.write(`data: ${JSON.stringify({ type: 'hub.offline', error: e.message })}\n\n`); } catch { /* ignore */ }
    }
  } finally {
    try { res.end(); } catch { /* ignore */ }
  }
}

module.exports = { health, status, command, turn, pushConfig, testProvider, discover, streamEvents, request };
