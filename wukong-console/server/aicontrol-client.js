'use strict';

const config = require('./config');

function base() {
  return String(config.get().aicontrolUrl || 'http://127.0.0.1:8801').replace(/\/+$/, '');
}

function headers(extra) {
  return { 'x-admin-token': config.get().aicontrolToken || '', ...(extra || {}) };
}

async function request(path, { method = 'GET', body, timeout = 60000, raw = false } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(base() + path, {
      method,
      headers: headers(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    if (raw) return { ok: res.ok, status: res.status, res };
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    const message = e.name === 'AbortError' ? `AIControl 运行时请求超时（${timeout}ms）` : `AIControl 运行时不可达：${e.message}`;
    return { ok: false, status: 503, data: { error: message } };
  } finally {
    clearTimeout(timer);
  }
}

async function upload(path, bytes, extraHeaders, timeout = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(base() + path, {
      method: 'POST', headers: headers(extraHeaders || {}), body: bytes, signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    return { ok: false, status: 503, data: { error: e.message } };
  } finally {
    clearTimeout(timer);
  }
}

async function stream(req, res, path = '/admin/api/logs') {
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
    const upstream = await fetch(base() + path, { headers: headers(), signal: controller.signal });
    if (!upstream.ok || !upstream.body) {
      res.write(`data: ${JSON.stringify({ level: 'error', message: `AIControl 日志不可用 HTTP ${upstream.status}` })}\n\n`);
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
    if (!closed) try { res.write(`data: ${JSON.stringify({ level: 'error', message: e.message })}\n\n`); } catch { /* ignore */ }
  } finally {
    try { res.end(); } catch { /* ignore */ }
  }
}

module.exports = { request, upload, stream, base };
