'use strict';

module.exports = function registerAicontrolRoutes({ route, json, readBody, audit, clampInt, aicontrol }) {
  async function proxyJson(res, path, opts, session, req, action) {
    const r = await aicontrol.request(path, opts || {});
    if (action && session) audit(session, req, action, path, { ok: r.ok, status: r.status });
    json(res, r.status || 502, r.data);
  }

  route('GET', '/api/aicontrol/state', 'devices:read', async (req, res) => proxyJson(res, '/admin/api/state'));
  route('GET', '/api/aicontrol/devices', 'devices:read', async (req, res) => proxyJson(res, '/admin/api/devices'));
  route('GET', '/api/aicontrol/device', 'devices:read', async (req, res) => {
    const mac = req.query.get('mac');
    if (!mac) { json(res, 400, { error: '缺少 mac' }); return; }
    proxyJson(res, `/admin/api/device?mac=${encodeURIComponent(mac)}`);
  });
  route('POST', '/api/aicontrol/rename', 'devices:write', async (req, res, params, session) => {
    const body = await readBody(req);
    proxyJson(res, '/admin/api/rename', { method: 'POST', body }, session, req, 'aicontrol.rename');
  });
  route('POST', '/api/aicontrol/device/settings', 'devices:write', async (req, res, params, session) => {
    const body = await readBody(req);
    proxyJson(res, '/admin/api/device/settings', { method: 'POST', body }, session, req, 'aicontrol.device.settings');
  });
  route('POST', '/api/aicontrol/device/activation', 'devices:write', async (req, res, params, session) => {
    const body = await readBody(req);
    proxyJson(res, '/admin/api/device/activation', { method: 'POST', body }, session, req, 'aicontrol.device.activation');
  });
  route('DELETE', '/api/aicontrol/device', 'devices:write', async (req, res, params, session) => {
    const mac = req.query.get('mac');
    if (!mac) { json(res, 400, { error: '缺少 mac' }); return; }
    const r = await aicontrol.request(`/admin/api/device?mac=${encodeURIComponent(mac)}`, { method: 'DELETE' });
    audit(session, req, 'aicontrol.device.delete', mac, { ok: r.ok });
    json(res, r.status || 502, r.data);
  });

  route('GET', '/api/aicontrol/memories', 'memories:read', async (req, res) => {
    const mac = req.query.get('mac') || '';
    proxyJson(res, `/admin/api/memories?mac=${encodeURIComponent(mac)}`);
  });
  route('POST', '/api/aicontrol/memories', 'memories:write', async (req, res, params, session) => {
    const body = await readBody(req);
    proxyJson(res, '/admin/api/memories', { method: 'POST', body }, session, req, 'aicontrol.memory.add');
  });
  route('DELETE', '/api/aicontrol/memories', 'memories:write', async (req, res, params, session) => {
    const body = await readBody(req);
    proxyJson(res, '/admin/api/memories', { method: 'DELETE', body }, session, req, 'aicontrol.memory.delete');
  });
  route('POST', '/api/aicontrol/memories/clear', 'memories:write', async (req, res, params, session) => {
    const body = await readBody(req);
    proxyJson(res, '/admin/api/memories/clear', { method: 'POST', body }, session, req, 'aicontrol.memory.clear');
  });

  route('GET', '/api/aicontrol/knowledge', 'kb:read', async (req, res) => proxyJson(res, '/admin/api/knowledge'));
  route('POST', '/api/aicontrol/knowledge', 'kb:write', async (req, res, params, session) => {
    const body = await readBody(req, 4 * 1024 * 1024);
    proxyJson(res, '/admin/api/knowledge', { method: 'POST', body, timeout: 30000 }, session, req, 'aicontrol.kb.add');
  });
  route('DELETE', '/api/aicontrol/knowledge', 'kb:delete', async (req, res, params, session) => {
    const body = await readBody(req);
    proxyJson(res, '/admin/api/knowledge', { method: 'DELETE', body }, session, req, 'aicontrol.kb.delete');
  });
  route('POST', '/api/aicontrol/knowledge/search', 'kb:read', async (req, res) => {
    const body = await readBody(req);
    if (!body.query && body.q) body.query = body.q;
    proxyJson(res, '/admin/api/knowledge/search', { method: 'POST', body });
  });

  route('GET', '/api/aicontrol/history', 'conversations:read', async (req, res) => {
    const mac = req.query.get('mac') || '';
    const limit = clampInt(req.query.get('limit'), 1, 200, 30);
    proxyJson(res, `/admin/api/history?mac=${encodeURIComponent(mac)}&limit=${limit}`);
  });
  route('GET', '/api/aicontrol/conversations/export', 'conversations:read', async (req, res, params, session) => {
    const mac = req.query.get('mac');
    if (!mac) { json(res, 400, { error: '缺少 mac' }); return; }
    const r = await aicontrol.request(`/admin/api/conversations/export?mac=${encodeURIComponent(mac)}`, { raw: true });
    if (!r.ok || !r.res) { json(res, r.status || 502, { error: '导出失败' }); return; }
    audit(session, req, 'aicontrol.turns.export', mac, {});
    const buf = Buffer.from(await r.res.arrayBuffer());
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Content-Disposition': `attachment; filename="${mac.replace(/[^0-9a-zA-Z.-]/g, '_')}.jsonl"`,
    });
    res.end(buf);
  });
  route('DELETE', '/api/aicontrol/conversations', 'conversations:delete', async (req, res, params, session) => {
    const mac = req.query.get('mac');
    if (!mac) { json(res, 400, { error: '缺少 mac' }); return; }
    const r = await aicontrol.request(`/admin/api/conversations?mac=${encodeURIComponent(mac)}`, { method: 'DELETE' });
    audit(session, req, 'aicontrol.turns.delete', mac, { ok: r.ok });
    json(res, r.status || 502, r.data);
  });

  route('POST', '/api/aicontrol/say', 'devices:command', async (req, res, params, session) => {
    const body = await readBody(req);
    proxyJson(res, '/admin/api/say', { method: 'POST', body }, session, req, 'aicontrol.say');
  });
  route('GET', '/api/aicontrol/tools', 'devices:read', async (req, res) => {
    const mac = req.query.get('mac') || '';
    proxyJson(res, `/admin/api/tools?mac=${encodeURIComponent(mac)}`);
  });
  route('POST', '/api/aicontrol/tool-call', 'devices:command', async (req, res, params, session) => {
    const body = await readBody(req);
    proxyJson(res, '/admin/api/tool-call', { method: 'POST', body, timeout: 30000 }, session, req, 'aicontrol.tool_call');
  });

  route('GET', '/api/aicontrol/config', 'settings:read', async (req, res) => proxyJson(res, '/admin/api/config'));
  route('POST', '/api/aicontrol/config', 'settings:write', async (req, res, params, session) => {
    const body = await readBody(req);
    proxyJson(res, '/admin/api/config', { method: 'POST', body }, session, req, 'aicontrol.config.update');
  });
  route('POST', '/api/aicontrol/test-providers', 'hub:test', async (req, res, params, session) => {
    const r = await aicontrol.request('/admin/api/test-providers', { method: 'POST', body: {}, timeout: 90000 });
    audit(session, req, 'aicontrol.test.providers', 'runtime', { ok: r.ok });
    json(res, r.status || 502, r.data);
  });
  route('POST', '/api/aicontrol/test-chat', 'hub:test', async (req, res) => {
    const body = await readBody(req);
    proxyJson(res, '/admin/api/test-chat', { method: 'POST', body, timeout: 90000 });
  });
  route('POST', '/api/aicontrol/test-tts', 'hub:test', async (req, res) => {
    const body = await readBody(req);
    const r = await aicontrol.request('/admin/api/test-tts', { method: 'POST', body, raw: true, timeout: 60000 });
    if (!r.ok || !r.res) { json(res, r.status || 502, { error: 'TTS 试听失败' }); return; }
    const buf = Buffer.from(await r.res.arrayBuffer());
    res.writeHead(200, {
      'Content-Type': r.res.headers.get('content-type') || 'audio/wav',
      'Content-Length': buf.length,
      'X-Latency-Ms': r.res.headers.get('x-latency-ms') || '',
    });
    res.end(buf);
  });
  route('POST', '/api/aicontrol/test-asr', 'hub:test', async (req, res) => {
    const body = await readBody(req, 8 * 1024 * 1024);
    proxyJson(res, '/admin/api/test-asr', { method: 'POST', body, timeout: 60000 });
  });
  route('GET', '/api/aicontrol/tts-cache', 'settings:read', async (req, res) => proxyJson(res, '/admin/api/tts-cache'));
  route('DELETE', '/api/aicontrol/tts-cache', 'settings:write', async (req, res, params, session) => {
    proxyJson(res, '/admin/api/tts-cache', { method: 'DELETE' }, session, req, 'aicontrol.tts_cache.clear');
  });
  route('POST', '/api/aicontrol/firmware', 'settings:write', async (req, res, params, session) => {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) { json(res, 413, { error: '固件过大' }); return; }
      chunks.push(chunk);
    }
    const r = await aicontrol.upload('/admin/api/firmware', Buffer.concat(chunks), {
      'x-filename': (() => { try { return decodeURIComponent(String(req.headers['x-filename'] || 'firmware.bin')); } catch { return String(req.headers['x-filename'] || 'firmware.bin'); } })(),
      'x-version': String(req.headers['x-version'] || ''),
      'Content-Type': 'application/octet-stream',
    });
    audit(session, req, 'aicontrol.firmware.upload', String(req.headers['x-version'] || ''), { ok: r.ok });
    json(res, r.status || 502, r.data);
  });
  route('GET', '/api/aicontrol/logs', 'devices:read', async (req, res) => {
    await aicontrol.stream(req, res);
  });
};
