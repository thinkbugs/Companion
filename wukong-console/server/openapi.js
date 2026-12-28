'use strict';

const db = require('./db');
const hub = require('./hub-client');
const aicontrol = require('./aicontrol-client');
const apiKeys = require('./api-keys');
const orchestrationEngine = require('./orchestration-engine');
const appApi = require('./app-api');
const peopleMemory = require('./people-memory');
const performance = require('./performance');
const companionDirect = require('./companion-direct');
const faceCache = require('./face-cache');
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
    const code = raw ? 'app_session_invalid' : 'app_login_required';
    const message = raw ? 'App 登录态无效或已过期，请重新登录' : '请先登录 App 账号';
    json(res, 401, { ok: false, code, message, error: message, hint: '请重新登录后再试', retryable: false });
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

function appErrorBody(code, message, hint = '', retryable = false, extra = {}) {
  return { ok: false, code, message, error: message, hint, retryable, ...extra };
}

function sendHubFailure(res, r, fallback, extra = {}) {
  const data = (r && r.data) || {};
  const error = data.message || data.error || data.detail || (r && r.error) || fallback;
  const offline = (r && r.status === 503)
    || /离线|不可达|超时|offline|timeout/i.test(String(error))
    || ['companion_offline', 'companion_timeout', 'device_unreachable'].includes(data.code);
  json(res, offline ? 503 : 409, appErrorBody(
    data.code || (offline ? 'device_unreachable' : 'device_error'),
    error,
    offline ? '请检查机器人网络与 Companion 在线状态' : '请根据提示调整后重试',
    offline,
    { detail: data.detail || '', ...extra }
  ));
}

async function healthOf(device) {
  const r = await hub.command(device.sn, 'health', {}, 5000);
  if (!r || !r.ok || !r.data || r.data.ok === false) {
    const data = (r && r.data) || {};
    return { ok: false, error: data.message || data.error || data.detail || (r && r.error) || 'Companion 健康检查不可用' };
  }
  return { ok: true, data: r.data };
}

async function appDeviceSnapshot(device, relation) {
  const st = db.get('SELECT * FROM device_state WHERE device_id = ?', device.id) || {};
  const [h, m] = await Promise.all([
    healthOf(device).catch((e) => ({ ok: false, error: e.message })),
    hub.command(device.sn, 'music-status', {}, 5000).catch((e) => ({ ok: false, data: { error: e.message } })),
  ]);
  const health = h.ok ? h.data : null;
  const musicData = m && m.ok && m.data && m.data.ok !== false ? m.data : null;
  const run = performance.activeRun(device.id) || null;
  return {
    id: device.id,
    sn: device.sn,
    name: device.name,
    relation,
    online: !!(st.online || health),
    companionOnline: !!(st.companion_online || health),
    battery: health && health.battery !== undefined ? health.battery : (st.battery === undefined ? null : st.battery),
    charging: health && health.charging !== undefined ? !!health.charging : !!st.charging,
    voicePaused: health && health.voicePaused !== undefined ? !!health.voicePaused : null,
    motionAllowed: health && health.motionAllowed !== undefined ? !!health.motionAllowed : null,
    privacy: health && health.privacy !== undefined ? health.privacy : null,
    light: health && health.light !== undefined ? health.light : null,
    music: musicData ? {
      playing: !!musicData.playing,
      file: String(musicData.file || ''),
      title: String(musicData.title || ''),
      positionMs: Number(musicData.positionMs) || 0,
      durationMs: Number(musicData.durationMs) || 0,
      ducked: !!musicData.ducked,
    } : null,
    show: run ? {
      runId: run.id,
      status: run.status,
      programCode: run.programCode,
      progress: run.progress,
      currentLabel: run.currentLabel || '',
    } : null,
    lastSeenAt: st.last_seen || null,
    healthError: h.ok ? '' : h.error,
  };
}

function normalizeDirection(value) {
  const s = String(value || '');
  if (/前|forward/i.test(s)) return 'forward';
  if (/后|back/i.test(s)) return 'backward';
  if (/左|left/i.test(s)) return 'left';
  if (/右|right/i.test(s)) return 'right';
  return '';
}

async function executeDeviceCommand(device, user, body) {
  const type = String(body.type || '');
  const motion = ['move', 'action', 'custom-action', 'behavior'].includes(type);
  if (motion) {
    const h = await healthOf(device);
    if (h.ok) {
      if (h.data.charging) {
        return { status: 409, body: appErrorBody('charging', '机器人正在充电，请先断开充电线再执行移动或动作', '断开充电线后重试', false) };
      }
      if (h.data.motionAllowed === false) {
        return { status: 409, body: appErrorBody('motion_blocked', '机器人当前不允许动作，请检查电量或安全状态', '电量恢复到 20% 以上后重试', false) };
      }
    }
  }
  let r = null;
  if (type === 'say') {
    const text = String(body.text || '').slice(0, 300);
    if (!text) return { status: 400, body: appErrorBody('bad_request', '播报文本不能为空') };
    r = await hub.command(device.sn, 'say', { text }, 15000);
  } else if (type === 'action') {
    const name = String(body.name || body.actionId || '').slice(0, 80);
    if (!name) return { status: 400, body: appErrorBody('bad_request', '缺少动作名称') };
    r = await hub.command(device.sn, body.custom ? 'custom-action' : 'action', { name }, 60000);
  } else if (type === 'custom-action') {
    const name = String(body.name || '').slice(0, 80);
    if (!name) return { status: 400, body: appErrorBody('bad_request', '缺少自定义动作名称') };
    r = await hub.command(device.sn, 'custom-action', { name }, 60000);
  } else if (type === 'expression') {
    const name = String(body.name || body.id || '').slice(0, 80);
    if (!name) return { status: 400, body: appErrorBody('bad_request', '缺少表情名称') };
    r = await hub.command(device.sn, 'expression', { name }, 15000);
  } else if (type === 'behavior') {
    const name = String(body.name || '').slice(0, 80);
    if (!name) return { status: 400, body: appErrorBody('bad_request', '缺少行为名称') };
    r = await hub.command(device.sn, 'behavior', { name }, 60000);
  } else if (type === 'move') {
    const dir = normalizeDirection(body.direction || body.dir);
    if (!dir) return { status: 400, body: appErrorBody('bad_request', '方向必须是 forward/backward/left/right') };
    const step = Math.max(1, Math.min(10, Number(body.steps || body.step) || 2));
    r = await hub.command(device.sn, 'move', { dir, step }, 15000);
  } else if (type === 'stop') {
    const parts = await Promise.allSettled([
      hub.command(device.sn, 'stop', {}, 8000),
      hub.command(device.sn, 'stop-motion', {}, 8000),
      hub.command(device.sn, 'music-stop', {}, 8000),
    ]);
    return {
      status: 200,
      body: {
        ok: true,
        type,
        result: parts.map((p, i) => ({
          part: ['stop', 'motion', 'music'][i],
          ok: p.status === 'fulfilled' && p.value && p.value.ok && (!p.value.data || p.value.data.ok !== false),
          error: p.status === 'fulfilled' ? ((p.value && p.value.data && (p.value.data.error || p.value.data.detail)) || '') : p.reason.message,
        })),
      },
    };
  } else if (type === 'light') {
    r = await companionDirect.light(device, {
      mode: body.mode || 'normal', color: body.color || '', duration: body.duration, breath: body.breath,
    });
  } else if (type === 'privacy') {
    r = await companionDirect.privacy(device, !!body.on);
  } else if (type === 'wiki') {
    const query = String(body.query || body.text || '').slice(0, 500);
    if (!query) return { status: 400, body: appErrorBody('bad_request', '百科查询内容不能为空') };
    r = await companionDirect.wiki(device, query);
  } else if (type === 'translate') {
    const text = String(body.text || '').slice(0, 1000);
    if (!text) return { status: 400, body: appErrorBody('bad_request', '翻译文本不能为空') };
    r = await companionDirect.translate(device, text, String(body.target || 'en').slice(0, 20));
  } else {
    return { status: 400, body: appErrorBody('unsupported_type', `不支持的指令类型：${type || '(空)'}`, '可用类型：say/action/custom-action/expression/behavior/move/stop/light/privacy/wiki/translate') };
  }
  if (!r || !r.ok || !r.data || r.data.ok === false) {
    if (['light', 'privacy'].includes(type) && r && r.data && r.data.ok === false) {
      const d = r.data;
      return {
        status: 409,
        body: appErrorBody(
          `${type}_unconfirmed`,
          d.message || d.error || `${type === 'light' ? '灯光' : '隐私'}指令未确认`,
          d.hint || '设备当前状态不允许该操作，稍后重试',
          false,
          { detail: d.message || '', sdk_cmd: d.sdk_cmd, state: d.state, sdk_code: d.code, cmd: d.cmd, busy_source: d.busy_source || '' },
        ),
      };
    }
    return { status: 0, body: null, hub: r };
  }
  const result = Object.assign({}, r.data || {});
  if (type === 'light') {
    if (result.sdk_cmd === false) result.hint = '设备端为本地状态，SDK 命令未确认（可能 busy）；以设备实际表现为准';
    else if (result.code === -1) result.hint = '命令已发送但设备未回执（code -1），以设备实际表现为准';
  }
  if (type === 'privacy' && result.sdk_cmd === false) {
    result.hint = '设备端为本地状态，SDK 命令未确认（可能 busy）；以设备实际表现为准';
  }
  return { status: 200, body: { ok: true, type, result } };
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
    const user = appTokenUser(req, res);
    if (!user) return;
    json(res, 200, {
      ok: true,
      people: peopleMemory.listVisiblePeople(user),
      memoryEnabledToggle: true,
    });
    return;
  }

  const personMatch = /^\/openapi\/v1\/people\/([^/]+)$/.exec(pathname);
  if (personMatch && (req.method === 'GET' || req.method === 'PATCH')) {
    const user = appTokenUser(req, res);
    if (!user) return;
    try {
      const personId = decodeURIComponent(personMatch[1]);
      const person = peopleMemory.getPerson(personId);
      if (!person) { json(res, 404, { ok: false, code: 'person_not_found', message: '人物不存在', error: '人物不存在', retryable: false }); return; }
      if (req.method === 'GET') {
        if (!peopleMemory.userCanAccessPerson(user, person)) {
          json(res, 403, { ok: false, code: 'forbidden', message: '无权访问该人物', error: '无权访问该人物', retryable: false });
          return;
        }
        json(res, 200, {
          ok: true,
          person: peopleMemory.personView(person),
          memories: peopleMemory.listMemory(person.id, { limit: 30 }),
          memoryEnabledToggle: true,
        });
        return;
      }
      if (!peopleMemory.userCanAccessPerson(user, person, { write: true })) {
        json(res, 403, { ok: false, code: 'forbidden', message: '仅本人或家人可修改人物', error: '仅本人或家人可修改人物', retryable: false });
        return;
      }
      const body = await readBody(req);
      const updated = peopleMemory.updatePerson({
        id: person.id,
        name: body.name,
        relation: body.relation,
        memoryEnabled: body.memoryEnabled,
      });
      db.audit({
        actorName: user.nickname || String(user.id),
        action: 'people.update',
        target: person.id,
        detail: { fields: Object.keys(body || {}).filter((k) => ['name', 'relation', 'memoryEnabled'].includes(k)), memoryEnabled: updated.memoryEnabled },
        appUserId: user.id,
      });
      json(res, 200, { ok: true, person: peopleMemory.personView(updated), memoryEnabledToggle: true });
      return;
    } catch (e) {
      json(res, 400, { ok: false, code: 'bad_request', message: e.message, error: e.message, retryable: false });
      return;
    }
  }

  const memoryItemMatch = /^\/openapi\/v1\/people\/([^/]+)\/memory\/([^/]+)$/.exec(pathname);
  const memoryListMatch = /^\/openapi\/v1\/people\/([^/]+)\/memory$/.exec(pathname);
  const memoryExportMatch = /^\/openapi\/v1\/people\/([^/]+)\/memory\/export$/.exec(pathname);
  if (memoryItemMatch || memoryListMatch || memoryExportMatch) {
    const user = appTokenUser(req, res);
    if (!user) return;
    try {
      const personId = decodeURIComponent((memoryItemMatch || memoryListMatch || memoryExportMatch)[1]);
      const person = peopleMemory.getPerson(personId);
      if (!person) { json(res, 404, { ok: false, code: 'person_not_found', message: 'person 不存在', error: 'person 不存在', retryable: false }); return; }
      const write = req.method === 'PATCH' || req.method === 'DELETE' || (memoryListMatch && req.method === 'POST');
      if (!peopleMemory.userCanAccessPerson(user, person, { write })) {
        json(res, 403, { ok: false, code: 'forbidden', message: '无权访问该 person', error: '无权访问该 person', retryable: false });
        return;
      }
      if (memoryExportMatch && req.method === 'GET') {
        const format = url.searchParams.get('format') || 'json';
        const exported = peopleMemory.exportPerson(person.id, { includeDeleted: url.searchParams.get('includeDeleted') === '1' });
        if (format !== 'json') {
          json(res, 400, { ok: false, code: 'unsupported_format', message: '目前仅支持 format=json', error: '目前仅支持 format=json', retryable: false });
          return;
        }
        json(res, 200, { ok: true, export: exported });
        return;
      }
      if (memoryListMatch && req.method === 'GET') {
        const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 20));
        json(res, 200, { ok: true, person: peopleMemory.personView(person), memories: peopleMemory.listMemory(person.id, { limit }), memoryEnabledToggle: true });
        return;
      }
      if (memoryListMatch && req.method === 'POST') {
        const body = await readBody(req);
        const out = peopleMemory.addMemory({
          personId: person.id,
          type: body.type,
          content: body.content,
          confidence: body.confidence,
          sourceSession: 'app_manual',
          deviceId: person.device_id,
        });
        db.audit({ actorName: user.nickname || String(user.id), action: 'people.memory.create', target: person.id, detail: { memoryId: out.memory && out.memory.id, type: out.memory && out.memory.type, content: String(body.content || '').slice(0, 80), duplicate: !!out.duplicate }, appUserId: user.id });
        json(res, 200, { ok: true, duplicate: !!out.duplicate, memory: out.memory });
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
    if (musicMatch && !['GET', 'POST'].includes(req.method)) { json(res, 405, { ok: false, error: 'method not allowed' }); return; }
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
      if (musicMatch && req.method === 'POST') {
        if (!['owner', 'family'].includes(access.relation)) {
          json(res, 403, { ok: false, code: 'forbidden', error: '当前关系无权播放音乐' });
          return;
        }
        const body = await readBody(req);
        const title = String(body.title || body.name || '').trim().slice(0, 120);
        if (!title) { json(res, 400, { ok: false, code: 'bad_request', error: 'title 不能为空' }); return; }
        const played = await hub.command(device.sn, 'music-play-title', { title }, 12000);
        if (!played || !played.ok || !played.data || played.data.ok === false) {
          musicProxyFailure(res, deviceId, played, '播放音乐失败');
          return;
        }
        let seen = null;
        try {
          const st = await hub.command(device.sn, 'music-status', {}, 6000);
          if (st && st.ok && st.data && st.data.ok !== false) seen = musicStatusShape(deviceId, st.data);
        } catch { /* 起播已接受 */ }
        db.audit({ actorName: user.nickname || String(user.id), action: 'app.music.play', target: device.sn, detail: { title, relation: access.relation }, appUserId: user.id });
        json(res, 200, seen || { ok: true, deviceId, playing: true, title, via: 'companion-http' });
        return;
      }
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

  const appHeader = String(req.headers['x-app-token'] || '').trim();
  const authHeader = String(req.headers.authorization || '').trim();
  const appUserFromAuth = appHeader || authHeader ? appApi.currentUser(req) : null;
  const deviceListPath = pathname === '/openapi/v1/devices';
  const deviceCommandMatch = /^\/openapi\/v1\/devices\/(\d+)\/command$/.exec(pathname);
  const deviceStatusMatch = /^\/openapi\/v1\/devices\/(\d+)\/status$/.exec(pathname);
  const showMatch = /^\/openapi\/v1\/devices\/(\d+)\/show$/.exec(pathname);
  const showStatusMatch = /^\/openapi\/v1\/devices\/(\d+)\/show\/status$/.exec(pathname);
  const faceMatch = /^\/openapi\/v1\/devices\/(\d+)\/face$/.exec(pathname);
  const auditPath = pathname === '/openapi/v1/audit';
  const metricsPath = pathname === '/openapi/v1/metrics' || pathname === '/openapi/v1/metrics/';
  const forceAppDevicePath = !!(deviceStatusMatch || showMatch || showStatusMatch || faceMatch || auditPath);
  const appDeviceContext = deviceListPath || deviceCommandMatch || metricsPath || forceAppDevicePath;
  if (appDeviceContext && (appHeader || appUserFromAuth || forceAppDevicePath)) {
    const user = appTokenUser(req, res);
    if (!user) return;

    if (metricsPath && req.method === 'GET') {
      const visible = appApi.visibleDevices(user);
      const people = peopleMemory.listVisiblePeople(user);
      const personIds = people.map((p) => p.id);
      const memoryCount = personIds.length
        ? db.get(`SELECT COUNT(*) n FROM memory_items WHERE valid_to IS NULL AND person_id IN (${personIds.map(() => '?').join(',')})`, ...personIds).n
        : 0;
      const auditCount = db.get('SELECT COUNT(*) n FROM audit_logs WHERE app_user_id = ? AND ts >= ?', user.id, Date.now() - 24 * 3600 * 1000).n;
      const devices = visible.map(({ device, relation }) => {
        const st = db.get('SELECT online, companion_online, battery, charging, last_seen FROM device_state WHERE device_id = ?', device.id) || {};
        return {
          id: device.id, sn: device.sn, name: device.name, relation,
          online: !!st.online, companionOnline: !!st.companion_online,
          battery: st.battery === undefined ? null : st.battery,
          charging: st.charging === undefined ? null : !!st.charging,
          lastSeenAt: st.last_seen || null,
        };
      });
      json(res, 200, {
        ok: true, scope: 'app', at: Date.now(), uptimeSec: Math.round(process.uptime()),
        devices,
        people: { count: people.length, memories: memoryCount, memoryEnabledCount: people.filter((p) => p.memoryEnabled !== false).length },
        audit: { last24h: auditCount },
      });
      return;
    }

    if (deviceListPath && req.method === 'GET') {
      const visible = appApi.visibleDevices(user);
      const devices = await Promise.all(visible.map((x) => appDeviceSnapshot(x.device, x.relation)));
      json(res, 200, { ok: true, devices });
      return;
    }

    if (deviceCommandMatch && req.method === 'POST') {
      const resolved = appApi.deviceById(user, Number(deviceCommandMatch[1]));
      if (resolved.error) {
        json(res, resolved.error.status, appErrorBody(resolved.error.status === 404 ? 'device_not_found' : 'forbidden', resolved.error.body.error || '无权访问该设备', '', false));
        return;
      }
      if (!['owner', 'family'].includes(resolved.access.relation)) {
        json(res, 403, appErrorBody('forbidden', '仅主人或家人可控制设备', '请让主人或家人操作', false));
        return;
      }
      const body = await readBody(req);
      const type = String(body.type || '');
      const out = await executeDeviceCommand(resolved.device, user, body);
      const ok = out.status === 200;
      db.audit({
        actorName: `app:${user.nickname || user.id}`,
        action: 'app.device.command',
        target: resolved.device.sn,
        detail: { type, ok, status: out.status, args: { direction: body.direction, steps: body.steps, name: body.name, mode: body.mode, on: body.on } },
        appUserId: user.id,
      });
      if (out.hub) { sendHubFailure(res, out.hub, `${type || '设备'}指令失败`, { type }); return; }
      json(res, out.status, out.status === 200 ? { ...out.body, deviceId: resolved.device.id } : out.body);
      return;
    }

    if (deviceStatusMatch && req.method === 'GET') {
      const resolved = appApi.deviceById(user, Number(deviceStatusMatch[1]));
      if (resolved.error) { json(res, resolved.error.status, appErrorBody('forbidden', resolved.error.body.error || '无权访问该设备', '', false)); return; }
      const [h, st] = await Promise.all([
        healthOf(resolved.device).catch((e) => ({ ok: false, error: e.message })),
        hub.command(resolved.device.sn, 'status', {}, 8000).catch((e) => ({ ok: false, error: e.message })),
      ]);
      if (!h.ok && (!st || !st.ok)) {
        sendHubFailure(res, st && st.ok ? st : { ok: false, status: 503, data: { error: h.error } }, '设备状态不可用');
        return;
      }
      const snapshot = await appDeviceSnapshot(resolved.device, resolved.access.relation);
      json(res, 200, {
        ok: true,
        device: snapshot,
        health: h.ok ? h.data : null,
        status: st && st.ok ? ((st.data && st.data.status) || st.data) : null,
      });
      return;
    }

    if (showMatch && req.method === 'POST') {
      const resolved = appApi.deviceById(user, Number(showMatch[1]));
      if (resolved.error) { json(res, resolved.error.status, appErrorBody('forbidden', resolved.error.body.error || '无权访问该设备', '', false)); return; }
      if (!['owner', 'family'].includes(resolved.access.relation)) {
        json(res, 403, appErrorBody('forbidden', '仅主人或家人可启动表演', '', false));
        return;
      }
      const body = await readBody(req);
      const code = String(body.showId || body.code || '').trim();
      const program = performance.getProgram(code);
      if (!program || program.status !== 'published') {
        json(res, 404, appErrorBody('show_not_found', '节目不存在或未发布', '请刷新节目列表后重试', false));
        return;
      }
      const h = await healthOf(resolved.device);
      if (h.ok && h.data.charging) {
        json(res, 409, appErrorBody('charging', '机器人正在充电，开演前请先断开充电线', '断开充电线后重试', false));
        return;
      }
      if (h.ok && h.data.battery !== null && h.data.battery !== undefined && Number(h.data.battery) < Number(program.minBattery)) {
        json(res, 409, appErrorBody('battery_low', `机器人电量 ${h.data.battery}%，节目需要 ≥${program.minBattery}%`, '充电后再试', false));
        return;
      }
      const out = performance.start(program, resolved.device, { appUserId: user.id, name: user.nickname || String(user.id) }, { triggerSource: 'app' });
      if (out.error) {
        json(res, out.error.status || 409, appErrorBody(out.error.body && out.error.body.code || 'show_not_eligible', (out.error.body && out.error.body.error) || '当前条件不满足，无法开演', '', false, out.error.body || {}));
        return;
      }
      db.audit({ actorName: `app:${user.nickname || user.id}`, action: 'app.show.start', target: resolved.device.sn, detail: { program: program.code, runId: out.run.id }, appUserId: user.id });
      json(res, 200, { ok: true, runId: out.run.id, run: out.run });
      return;
    }

    if (showStatusMatch && req.method === 'GET') {
      const resolved = appApi.deviceById(user, Number(showStatusMatch[1]));
      if (resolved.error) { json(res, resolved.error.status, appErrorBody('forbidden', resolved.error.body.error || '无权访问该设备', '', false)); return; }
      const runId = Number(url.searchParams.get('runId') || 0);
      let run = null;
      if (runId) {
        run = performance.getRun(runId);
        if (!run || Number(run.deviceId) !== resolved.device.id) run = null;
      } else {
        run = performance.activeRun(resolved.device.id);
      }
      json(res, 200, { ok: true, run });
      return;
    }

    if (faceMatch && req.method === 'GET') {
      const resolved = appApi.deviceById(user, Number(faceMatch[1]));
      if (resolved.error) { json(res, resolved.error.status, appErrorBody('forbidden', resolved.error.body.error || '无权访问该设备', '', false)); return; }
      const cached = faceCache.get(resolved.device.sn);
      if (cached && cached.fresh) {
        json(res, 200, { ok: true, faces: cached.faces, cachedAt: cached.cachedAt, stale: false });
        return;
      }
      const r = await hub.command(resolved.device.sn, 'face-list', {}, 30000);
      const data = (r && r.data) || {};
      if (!r || !r.ok || data.ok === false) {
        if (cached) {
          json(res, 200, { ok: true, faces: cached.faces, cachedAt: cached.cachedAt, stale: true, warning: '机器人暂时未响应，展示上次读取的人脸库' });
          return;
        }
        sendHubFailure(res, r, '读取人脸库失败');
        return;
      }
      const faces = Array.isArray(data.faces) ? data.faces : [];
      if (!faces.length && cached) {
        json(res, 200, { ok: true, faces: cached.faces, cachedAt: cached.cachedAt, stale: true, warning: '机器人暂未返回人脸库，展示上次读取的结果' });
        return;
      }
      if (faces.length) faceCache.set(resolved.device.sn, faces);
      json(res, 200, { ok: true, faces, cachedAt: faces.length ? Date.now() : 0, stale: false });
      return;
    }

    if (auditPath && req.method === 'GET') {
      const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 50));
      const rows = db.all('SELECT * FROM audit_logs WHERE app_user_id = ? ORDER BY ts DESC LIMIT ?', user.id, limit);
      json(res, 200, {
        ok: true,
        logs: rows.map((row) => ({
          id: row.id, ts: row.ts, actorName: row.actor_name, action: row.action, target: row.target,
          detail: parseJson(row.detail, {}), ip: row.ip || '',
        })),
      });
      return;
    }

    if (appDeviceContext) {
      json(res, 405, appErrorBody('method_not_allowed', 'method not allowed'));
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
