'use strict';

const config = require('./config');

function base(device) {
  const cfg = config.get();
  const ip = String(device.ip || (cfg.robots && cfg.robots[0] && cfg.robots[0].ip) || '').trim();
  if (!ip) return '';
  return `http://${ip}:${Number(cfg.companionPort) || 8081}`;
}

// Companion 的 /api/light、/api/privacy 等是 GET + query（同 Hub mini 的调用方式）
async function call(device, pathname, params = {}, timeout = 8000, opts = {}) {
  const root = base(device);
  if (!root) return { ok: false, status: 503, data: { ok: false, code: 'companion_offline', error: '未配置机器人地址' } };
  const cfg = config.get();
  const url = new URL(pathname, root);
  if (cfg.companionToken) url.searchParams.set('t', cfg.companionToken);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const method = String(opts.method || 'GET').toUpperCase();
    const headers = {};
    let requestBody;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      requestBody = JSON.stringify(opts.body);
    }
    const res = await fetch(url, { method, headers, body: requestBody, signal: controller.signal });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { ok: false, raw: text }; }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: Object.assign({ ok: false, code: 'companion_http', error: (data && (data.error || data.message)) || `HTTP ${res.status}` }, data || {}),
      };
    }
    return { ok: true, status: 200, data: data || { ok: true } };
  } catch (e) {
    const timeoutHit = e.name === 'AbortError';
    return {
      ok: false,
      status: 503,
      data: {
        ok: false,
        code: timeoutHit ? 'companion_timeout' : 'companion_offline',
        error: timeoutHit ? '伴侣 HTTP 超时' : `伴侣 HTTP 不可达：${e.message}`,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

function light(device, payload = {}) {
  return call(device, '/api/light', {
    mode: String(payload.mode || 'normal'),
    color: String(payload.color || ''),
    duration: payload.duration === undefined ? '' : String(payload.duration),
    breath: payload.breath === undefined ? '' : String(payload.breath),
  }, 8000);
}

function privacy(device, on) {
  return call(device, '/api/privacy', { on: on ? 1 : 0 }, 8000);
}

function silence(device, on) {
  return call(device, '/api/silence', { on: on ? 1 : 0 }, 8000, { method: 'POST' });
}

function privacyEvents(device, limit) {
  return call(device, '/api/privacy/events', { limit }, 8000);
}

function wiki(device, query) {
  return call(device, '/api/wiki', { query: String(query || '') }, 25000);
}

function translate(device, text, target) {
  return call(device, '/api/translate', { text: String(text || ''), target: String(target || 'en') }, 25000);
}

function reloadConfig(device, timeout = 4000) {
  return call(device, '/api/config/reload', {}, timeout, { method: 'POST' });
}

function dial(device, payload = {}, timeout = 6000) {
  return call(device, '/api/call/dial', {}, timeout, { method: 'POST', body: payload });
}

async function fetchBinary(device, pathname, opts = {}) {
  const root = base(device);
  if (!root) return { ok: false, status: 503, data: { ok: false, code: 'companion_offline', error: '未配置机器人地址' } };
  const pathStr = String(pathname || '');
  if (!pathStr.startsWith('/') || pathStr.startsWith('//')) {
    return { ok: false, status: 400, data: { ok: false, code: 'invalid_path', error: '非法 Companion 路径' } };
  }
  const cfg = config.get();
  const url = new URL(pathStr, root);
  if (cfg.companionToken) url.searchParams.set('t', cfg.companionToken);
  for (const [k, v] of Object.entries(opts.params || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  const timeout = Number(opts.timeout) || 8000;
  const maxBytes = Number(opts.maxBytes) || 5 * 1024 * 1024;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, { signal: controller.signal });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok) {
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = null; }
      return {
        ok: false, status: res.status, contentType,
        data: Object.assign({
          ok: false, code: 'companion_http',
          error: (data && (data.error || data.message)) || `HTTP ${res.status}`,
        }, data || {}),
      };
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > maxBytes) {
      return { ok: false, status: 413, contentType, data: { ok: false, code: 'evidence_too_large', error: `响应超过 ${maxBytes} 字节上限` } };
    }
    return { ok: true, status: 200, contentType, buffer, data: { ok: true } };
  } catch (e) {
    const timeoutHit = e.name === 'AbortError';
    return {
      ok: false, status: 503, contentType: '',
      data: {
        ok: false,
        code: timeoutHit ? 'companion_timeout' : 'companion_offline',
        error: timeoutHit ? '伴侣 HTTP 超时' : `伴侣 HTTP 不可达：${e.message}`,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { call, light, privacy, silence, privacyEvents, wiki, translate, reloadConfig, dial, fetchBinary };
