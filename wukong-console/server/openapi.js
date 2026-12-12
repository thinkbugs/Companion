'use strict';

const db = require('./db');
const hub = require('./hub-client');
const aicontrol = require('./aicontrol-client');
const apiKeys = require('./api-keys');
const orchestrationEngine = require('./orchestration-engine');
const appApi = require('./app-api');
const peopleMemory = require('./people-memory');
const { now, parseJson } = require('./util');

function json(res, status, obj) {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('JSON 格式不合法')); }
    });
    req.on('error', reject);
  });
}

function stateOf(deviceId) {
  return db.get('SELECT * FROM device_state WHERE device_id = ?', deviceId) || {};
}

function deviceView(d) {
  const st = stateOf(d.id);
  return {
    id: d.id, sn: d.sn, name: d.name, protocol: d.protocol || 'mini', model: d.model,
    online: !!st.online, sdkOnline: !!st.sdk_online, battery: st.battery, charging: !!st.charging,
    firmware: st.firmware || '', statusText: st.status_text || '', lastSeen: st.last_seen || null,
  };
}

function allowedDevices(key) {
  return db.all('SELECT * FROM devices WHERE deleted = 0 ORDER BY id').filter((d) => apiKeys.canAccessDevice(key, d));
}

function deviceFor(key, id) {
  const d = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(id));
  if (!d || !apiKeys.canAccessDevice(key, d)) return null;
  return d;
}

function appTokenUser(req, res) {
  const raw = String(req.headers['x-app-token'] || req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  const user = appApi.currentUser(req);
  if (!user) {
    json(res, 401, {
      ok: false,
      code: raw ? 'app_session_invalid' : 'app_login_required',
      error: raw ? 'App 登录态无效或已过期，请重新登录' : '请先登录 App 账号',
    });
    return null;
  }
  return user;
}

function musicStatusShape(deviceId, data) {
  const d = data && typeof data === 'object' ? data : {};
  return {
    ok: true,
    deviceId: Number(deviceId),
    playing: !!d.playing,
    file: String(d.file || ''),
    title: String(d.title || ''),
    positionMs: Math.max(0, Number(d.positionMs) || 0),
    durationMs: Math.max(0, Number(d.durationMs) || 0),
    ducked: !!d.ducked,
    via: String(d.via || 'companion-http'),
  };
}

function musicProxyFailure(res, deviceId, r, fallback) {
  const data = (r && r.data) || {};
  const error = data.error || data.detail || (r && r.error) || fallback;
  const offline = (r && r.status === 503)
    || /离线|不可达|超时|offline|timeout/i.test(String(error))
    || ['companion_offline', 'companion_timeout'].includes(data.code);
  json(res, offline ? 503 : 409, {
    ok: false,
    deviceId: Number(deviceId),
    code: data.code || (offline ? 'device_offline' : 'music_error'),
    error,
    detail: data.detail || '',
  });
}

async function command(device, body) {
  const type = String(body.type || 'status');
  if (type === 'say') {
    const text = String(body.text || '').slice(0, 500);
    if (!text) return { status: 400, data: { error: '播报文本不能为空' } };
    const r = device.protocol === 'aicontrol'
      ? await aicontrol.request('/admin/api/say', { method: 'POST', timeout: 30000, body: { mac: device.sn, text } })
      : await hub.command(device.sn, 'say', { text });
    return { status: r.ok ? 200 : (r.status || 502), data: r.ok ? { ok: true, type, result: r.data } : (r.data || { error: '播报失败' }) };
  }
  if (type === 'action') {
    const actionId = String(body.actionId || body.name || '');
    if (!actionId) return { status: 400, data: { error: 'actionId 不能为空' } };
    if (device.protocol === 'aicontrol') {
      if (body.custom) return { status: 400, data: { error: 'AIControl 不支持 UBX 自定义动作' } };
      const r = await aicontrol.request('/admin/api/tool-call', {
        method: 'POST', timeout: 30000,
        body: { mac: device.sn, name: 'self_play_action', arguments: { actionId } },
      });
      return { status: r.ok ? 200 : (r.status || 502), data: r.ok ? { ok: true, type, result: r.data } : (r.data || { error: '动作失败' }) };
    }
    const r = await hub.command(device.sn, body.custom ? 'custom-action' : 'action', { name: actionId });
    return { status: r.ok ? 200 : (r.status || 502), data: r.ok ? { ok: true, type, result: r.data } : (r.data || { error: '动作失败' }) };
  }
  if (type === 'status') {
    return { status: 200, data: { ok: true, type, device: deviceView(device) } };
  }
  return { status: 400, data: { error: `不支持的指令类型：${type}` } };
}

async function handle(req, res, url) {
  const started = Date.now();
  const pathname = url.pathname;
  if (pathname === '/openapi/v1/health' || pathname === '/openapi/v1/health/') {
    json(res, 200, { ok: true, version: 'v1', time: now() });
    return;
  }

  if (/^\/openapi\/v1\/people\/?$/.test(pathname) && req.method === 'GET') {
    const raw = String(req.headers['x-app-token'] || req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const user = appApi.currentUser(req);
    if (!user) {
      json(res, 401, {
        ok: false,
        code: raw ? 'app_session_invalid' : 'app_login_required',
        error: raw ? 'App 登录态无效或已过期，请重新登录' : '请先登录 App 账号',
      });
      return;
    }
    json(res, 200, {
      ok: true,
      people: peopleMemory.listVisiblePeople(user),
      memoryEnabledToggle: false,
      note: '当前版本未提供人物记忆开关，memoryEnabled 恒为 true；小程序请隐藏开关。',
    });
    return;
  }

  const memoryItemMatch = /^\/openapi\/v1\/people\/([^/]+)\/memory\/([^/]+)$/.exec(pathname);
  const memoryListMatch = /^\/openapi\/v1\/people\/([^/]+)\/memory$/.exec(pathname);
  const memoryExportMatch = /^\/openapi\/v1\/people\/([^/]+)\/memory\/export$/.exec(pathname);
  if (memoryItemMatch || memoryListMatch || memoryExportMatch) {
    const user = appApi.currentUser(req);
    if (!user) { json(res, 401, { ok: false, code: 'app_login_required', error: '请先登录 App 账号' }); return; }
    try {
      const personId = decodeURIComponent((memoryItemMatch || memoryListMatch || memoryExportMatch)[1]);
      const person = peopleMemory.getPerson(personId);
      if (!person) { json(res, 404, { ok: false, error: 'person 不存在' }); return; }
      const write = req.method === 'PATCH' || req.method === 'DELETE';
      if (!peopleMemory.userCanAccessPerson(user, person, { write })) {
        json(res, 403, { ok: false, error: '无权访问该 person' });
        return;
      }
      if (memoryExportMatch && req.method === 'GET') {
        json(res, 200, { ok: true, export: peopleMemory.exportPerson(person.id, { includeDeleted: url.searchParams.get('includeDeleted') === '1' }) });
        return;
      }
      if (memoryListMatch && req.method === 'GET') {
        const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 20));
        json(res, 200, { ok: true, person: peopleMemory.personView(person), memories: peopleMemory.listMemory(person.id, { limit }) });
        return;
      }
      const memoryId = decodeURIComponent(memoryItemMatch[2]);
      const row = db.get('SELECT * FROM memory_items WHERE id = ? AND person_id = ?', memoryId, person.id);
      if (!row) { json(res, 404, { ok: false, error: 'memory 不存在' }); return; }
      if (req.method === 'GET') {
        json(res, 200, { ok: true, memory: peopleMemory.memoryView(row) });
        return;
      }
      if (req.method === 'PATCH') {
        const body = await readBody(req);
        const updated = peopleMemory.updateMemory({ personId: person.id, id: memoryId, content: body.content, type: body.type, confidence: body.confidence });
        if (!updated) { json(res, 404, { ok: false, error: 'memory 不存在或已删除' }); return; }
        db.audit({ actorName: user.nickname || String(user.id), action: 'people.memory.update', target: `${person.id}/${memoryId}`, detail: { type: updated.type, content: updated.content }, appUserId: user.id });
        json(res, 200, { ok: true, memory: updated });
        return;
      }
      if (req.method === 'DELETE') {
        const deleted = peopleMemory.deleteMemory({ personId: person.id, id: memoryId });
        if (!deleted) { json(res, 404, { ok: false, error: 'memory 不存在' }); return; }
        db.audit({ actorName: user.nickname || String(user.id), action: 'people.memory.delete', target: `${person.id}/${memoryId}`, detail: { soft: true }, appUserId: user.id });
        json(res, 200, { ok: true, memory: deleted });
        return;
      }
      json(res, 405, { ok: false, error: 'method not allowed' });
      return;
    } catch (e) {
      json(res, 400, { ok: false, error: e.message });
      return;
    }
  }

  const musicStopMatch = /^\/openapi\/v1\/devices\/(\d+)\/music\/stop$/.exec(pathname);
  const musicMatch = /^\/openapi\/v1\/devices\/(\d+)\/music$/.exec(pathname);
  if (musicMatch || musicStopMatch) {
    const user = appTokenUser(req, res);
    if (!user) return;
    const deviceId = Number((musicMatch || musicStopMatch)[1]);
    if (musicMatch && req.method !== 'GET') { json(res, 405, { ok: false, error: 'method not allowed' }); return; }
    if (musicStopMatch && req.method !== 'POST') { json(res, 405, { ok: false, error: 'method not allowed' }); return; }
    const resolved = appApi.deviceById(user, deviceId);
    if (resolved.error) { json(res, resolved.error.status, resolved.error.body); return; }
    const { device, access } = resolved;
    if (String(device.protocol || '') === 'aicontrol') {
      json(res, 409, { ok: false, code: 'unsupported_device', error: 'AIControl 不支持音乐进度/停止' });
      return;
    }
    if (musicStopMatch && !['owner', 'family', 'staff'].includes(access.relation)) {
      json(res, 403, { ok: false, code: 'forbidden', error: '当前关系无权停止音乐' });
      return;
    }
    try {
      if (musicMatch) {
        const r = await hub.command(device.sn, 'music-status', {}, 8000);
        if (!r || !r.ok || !r.data || r.data.ok === false) {
          musicProxyFailure(res, deviceId, r, '读取音乐进度失败');
          return;
        }
        json(res, 200, musicStatusShape(deviceId, r.data));
        return;
      }
      const stopped = await hub.command(device.sn, 'music-stop', {}, 8000);
      if (!stopped || !stopped.ok || !stopped.data || stopped.data.ok === false) {
        musicProxyFailure(res, deviceId, stopped, '停止音乐失败');
        return;
      }
      let seen = null;
      try {
        const st = await hub.command(device.sn, 'music-status', {}, 6000);
        if (st && st.ok && st.data && st.data.ok !== false) seen = musicStatusShape(deviceId, st.data);
      } catch { /* 停止已被接受，状态回读失败不反向判失败 */ }
      db.audit({
        actorName: user.nickname || String(user.id),
        action: 'app.music.stop',
        target: device.sn,
        detail: { relation: access.relation },
        appUserId: user.id,
      });
      json(res, 200, seen
        ? { ...seen, stopped: true }
        : { ok: true, deviceId, playing: false, file: '', title: '', positionMs: 0, durationMs: 0, ducked: false, via: 'companion-http', stopped: true });
      return;
    } catch (e) {
      json(res, 503, { ok: false, deviceId, code: 'device_unreachable', error: e.message || '设备不可达' });
      return;
    }
  }

  const auth = apiKeys.verify(req);
  if (!auth.ok) { json(res, auth.status, { ok: false, code: auth.code, error: auth.error }); return; }
  const key = auth.key;
  const finish = (status, data) => {
    apiKeys.recordUsage(key.id, req, status, Date.now() - started);
    json(res, status, data);
  };
  const forbidden = (scope) => finish(403, { ok: false, code: 'scope_denied', error: `缺少权限：${scope}` });

  try {
    if (pathname === '/openapi/v1/me' && req.method === 'GET') {
      finish(200, { ok: true, key: { name: key.name, prefix: key.prefix, scopes: key.scopes, deviceIds: key.deviceIds, expiresAt: key.expiresAt } });
      return;
    }

    if (pathname === '/openapi/v1/devices' && req.method === 'GET') {
      if (!apiKeys.hasScope(key, 'devices:read')) { forbidden('devices:read'); return; }
      finish(200, { ok: true, devices: allowedDevices(key).map(deviceView) });
      return;
    }

    const cmdMatch = /^\/openapi\/v1\/devices\/(\d+)\/command$/.exec(pathname);
    if (cmdMatch && req.method === 'POST') {
      if (!apiKeys.hasScope(key, 'devices:command')) { forbidden('devices:command'); return; }
      const d = deviceFor(key, cmdMatch[1]);
      if (!d) { finish(404, { ok: false, error: '设备不存在或未授权' }); return; }
      const body = await readBody(req);
      const r = await command(d, body);
      finish(r.status, r.data);
      return;
    }

    const turnMatch = /^\/openapi\/v1\/devices\/(\d+)\/turns$/.exec(pathname);
    if (turnMatch && req.method === 'POST') {
      if (!apiKeys.hasScope(key, 'turns:write')) { forbidden('turns:write'); return; }
      const d = deviceFor(key, turnMatch[1]);
      if (!d) { finish(404, { ok: false, error: '设备不存在或未授权' }); return; }
      const body = await readBody(req);
      const text = String(body.text || '').slice(0, 500);
      if (!text) { finish(400, { ok: false, error: 'text 不能为空' }); return; }
      let r;
      if (d.protocol === 'aicontrol') {
        r = await aicontrol.request('/admin/api/test-chat', { method: 'POST', timeout: 90000, body: { mac: d.sn, text } });
        finish(r.ok ? 200 : (r.status || 502), r.ok ? { ok: true, reply: r.data.reply || '', sources: r.data.sources || [], model: r.data.model || '', latencyMs: r.data.latencyMs || 0 } : (r.data || { error: '对话失败' }));
      } else {
        r = await hub.turn(d.sn, text, { speak: !!body.speak });
        finish(r.ok ? 200 : (r.status || 502), r.ok ? { ok: true, ...r.data } : (r.data || { error: '对话失败' }));
      }
      return;
    }

    if (pathname === '/openapi/v1/events' && req.method === 'POST') {
      if (!apiKeys.hasScope(key, 'events:write')) { forbidden('events:write'); return; }
      const body = await readBody(req);
      const d = deviceFor(key, body.deviceId);
      if (!d) { finish(404, { ok: false, error: '设备不存在或未授权' }); return; }
      const event = body.event ? { ...body.event } : { ...body };
      delete event.deviceId;
      delete event.dryRun;
      const matches = orchestrationEngine.matchEvent(event, d);
      if (!matches.length) { finish(200, { ok: true, matched: false, matches: [] }); return; }
      const top = matches[0];
      const result = await orchestrationEngine.execute(top, { device: d, event, triggerType: event.type || 'event', dryRun: !!body.dryRun, recordCooldown: true });
      finish(200, { ok: true, matched: true, orchestration: { code: top.code, name: top.name, priority: top.priority }, matches: matches.map((m) => ({ code: m.code, name: m.name, priority: m.priority })), result });
      return;
    }

    if (pathname === '/openapi/v1/orchestrations' && req.method === 'GET') {
      if (!apiKeys.hasScope(key, 'orchestrations:invoke')) { forbidden('orchestrations:invoke'); return; }
      finish(200, {
        ok: true,
        orchestrations: orchestrationEngine.listPublished().map((o) => ({ code: o.code, name: o.name, category: o.category, type: o.type, triggerType: o.triggerType, priority: o.priority, version: o.version })),
      });
      return;
    }

    const trigMatch = /^\/openapi\/v1\/orchestrations\/([^/]+)\/trigger$/.exec(pathname);
    if (trigMatch && req.method === 'POST') {
      if (!apiKeys.hasScope(key, 'orchestrations:invoke')) { forbidden('orchestrations:invoke'); return; }
      const o = orchestrationEngine.getByCode(decodeURIComponent(trigMatch[1]));
      if (!o) { finish(404, { ok: false, error: '编排不存在' }); return; }
      if (o.status !== 'published') { finish(409, { ok: false, error: '编排未发布' }); return; }
      const body = await readBody(req);
      const d = deviceFor(key, body.deviceId);
      if (!d) { finish(404, { ok: false, error: '设备不存在或未授权' }); return; }
      const result = await orchestrationEngine.execute(o, {
        device: d, event: body.event || { type: 'manual' }, dryRun: !!body.dryRun, allowDraft: false,
        triggerType: 'api', recordCooldown: true,
      });
      finish(200, { ok: true, orchestration: { code: o.code, name: o.name }, result });
      return;
    }

    finish(404, { ok: false, code: 'not_found', error: '接口不存在' });
  } catch (e) {
    finish(400, { ok: false, code: 'bad_request', error: e.message });
  }
}

module.exports = { handle, deviceView, deviceFor, allowedDevices };
