'use strict';

const http = require('http');
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const apiKeys = require('./api-keys');
const voiceEnroll = require('./voice-enroll');
const xzConfig = require('./xiaozhi/config');
const emotions = require('./emotions');
const remoteAccess = require('./remote-access');
const peopleMemory = require('./people-memory');
const motionPolicy = require('./motion-policy');
const telephony = require('./telephony');
const vision = require('./job-vision');
const companion = require('./companion-direct');
const wifi = require('./wifi');
const { parseJson } = require('./util');

function json(res, status, obj) {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

const visionLimits = new Map();

function readJson(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function readRaw(req, limit = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        const e = new Error('body too large');
        e.code = 'body_too_large';
        reject(e);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function hubRequest(path, body, timeoutMs = 90000, method = 'POST') {
  return new Promise((resolve, reject) => {
    const base = config.get().hubUrl || 'http://127.0.0.1:8802';
    const u = new URL(path, base);
    const data = Buffer.from(JSON.stringify(body || {}));
    const req = http.request(u, {
      method,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': data.length,
        'x-hub-token': config.get().hubToken || '',
      },
    }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(s) }); } catch (e) { reject(new Error('hub invalid json')); }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('hub timeout')));
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function hubStreamRequest(path, body, opts = {}) {
  return new Promise((resolve, reject) => {
    const base = config.get().hubUrl || 'http://127.0.0.1:8802';
    const u = new URL(path, base);
    const data = Buffer.from(JSON.stringify(body || {}));
    const timeoutMs = Number(opts.timeoutMs) || 90000;
    const req = http.request(u, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': data.length,
        'Accept': 'text/event-stream',
        'x-hub-token': config.get().hubToken || '',
      },
    }, (res) => {
      const contentType = String(res.headers['content-type'] || '');
      if (res.statusCode < 200 || res.statusCode >= 300 || !contentType.includes('text/event-stream')) {
        let raw = '';
        res.on('data', (d) => { raw += d; });
        res.on('end', () => {
          let parsed = null;
          try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
          resolve({ type: 'response', status: res.statusCode, contentType, body: parsed, raw: raw.slice(0, 500) });
        });
        res.on('error', (e) => resolve({ type: 'response', status: res.statusCode, contentType, body: null, error: e.message }));
        return;
      }
      let settled = false;
      let buf = '';
      let event = '';
      const finish = (extra) => {
        if (settled) return;
        settled = true;
        resolve(Object.assign({ type: 'sse', status: res.statusCode, contentType }, extra || {}));
      };
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const rawLine = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          const line = rawLine.replace(/\r$/, '');
          if (!line) continue;
          if (line.startsWith('event:')) { event = line.slice(6).trim(); continue; }
          if (line.startsWith('data:')) {
            const payload = line.slice(5).trim();
            let parsed = null;
            try { parsed = payload ? JSON.parse(payload) : null; } catch { parsed = null; }
            const ev = event || 'message';
            event = '';
            try { if (opts.onEvent) opts.onEvent(ev, parsed); } catch { /* ignore callback error */ }
          }
        }
      });
      res.on('end', () => finish());
      res.on('error', (e) => finish({ error: e.message, partial: true }));
      res.on('close', () => { if (!res.complete) finish({ error: 'stream closed', partial: true }); else finish(); });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('hub timeout')));
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function normalizeChatTiming(timing, result, extra = {}) {
  const src = timing && typeof timing === 'object'
    ? timing
    : ((result && result.timing) || (result && result.metrics) || {});
  const num = (v) => (v !== undefined && v !== null && Number.isFinite(Number(v)) ? Number(v) : null);
  const out = Object.assign({}, src);
  out.ttftMs = num(src.ttftMs) ?? 0;
  const totalMs = num(src.totalMs) ?? num(src.ttftMs) ?? 0;
  out.totalMs = totalMs;
  out.firstSentenceMs = num(src.firstSentenceMs) ?? totalMs;
  out.toolRounds = num(src.toolRounds) ?? (result && Array.isArray(result.tools) ? result.tools.length : 0);
  out.provider = String(src.provider || (result && result.provider) || '');
  out.model = String(src.model || (result && result.model) || '');
  const replyMode = src.mode === 'detailed' || src.mode === 'concise'
    ? src.mode
    : (src.detailed === true ? 'detailed' : (src.concise === true ? 'concise' : ''));
  if (replyMode) {
    out.mode = replyMode;
    out.detailed = replyMode === 'detailed';
    out.concise = replyMode === 'concise';
  }
  return Object.assign(out, extra || {});
}

function hubRawRequest(path, buffer, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const base = config.get().hubUrl || 'http://127.0.0.1:8802';
    const u = new URL(path, base);
    const req = http.request(u, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': buffer.length,
        'x-hub-token': config.get().hubToken || '',
      },
    }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(s) }); } catch (e) { reject(new Error('hub invalid json')); }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('hub timeout')));
    req.on('error', reject);
    req.write(buffer);
    req.end();
  });
}

function deviceFor(key, sn) {
  const d = db.get('SELECT * FROM devices WHERE sn = ? AND deleted = 0', sn);
  if (!d || !apiKeys.canAccessDevice(key, d)) return null;
  return d;
}

const CONFIG = {
  welcome_message: '老班长您好，我是云班长。可以问我政策、办事和站内服务。',
  skills: [],
  voice: { tts_enabled: true, engine: 'qwen', volume: 70 },
  asr: {
    wake_words: ['云班长', '班长'],
    window_ms: 9000,
    vad_rms: 350,
    engine: 'qwen',
  },
};

function configFor(device) {
  const settings = parseJson(device && device.settings, {});
  const caps = settings.caps || {};
  const wake = caps.wake || {};
  const words = Array.isArray(wake.words) && wake.words.length ? wake.words : CONFIG.asr.wake_words;
  const motion = motionPolicy.resolveDevicePolicy({ dbi: db, device });
  const cfg = {
    ...CONFIG,
    asr: {
      ...CONFIG.asr,
      wake_words: words,
      wake_enabled: wake.enabled !== false,
      wake_tokens: Array.isArray(wake.tokens) ? wake.tokens : [],
      wake_en_enabled: wake.enEnabled === true,
      wake_en_words: Array.isArray(wake.enWords) ? wake.enWords : [],
      wake_en_tokens: Array.isArray(wake.enTokens) ? wake.enTokens : [],
    },
    voice: {
      ...CONFIG.voice,
      realtime_voice_default: ((xzConfig.get().voice || {}).realtime || {}).voice || 'longanhuan_v3.1',
    },
    audio: { aec: (caps.audio && caps.audio.aec) || 'soft' },
    idle_chat: caps.idleChat || { enabled: false },
    emotions: emotions.list(device.id),
    motion: { allow_charging: motion.allowChargingMotion },
    call: telephony.callConfigFor(device),
    remote: {
      enabled: !(caps.remote && caps.remote.enabled === false),
      token: remoteAccess.tokenFor(device),
    },
  };
  if (settings.greeting) {
    cfg.welcome_message = settings.greeting;
  }
  return cfg;
}

async function handle(req, res, url) {
  const pathname = url.pathname;
  const deviceMatch = /^\/robot\/v1\/devices\/([^/]+)\/(.+)$/.exec(pathname);
  const globalPeopleMatch = /^\/robot\/v1\/people\/(.+)$/.exec(pathname);
  if (!deviceMatch && !globalPeopleMatch) { json(res, 404, { ok: false, error: 'not found' }); return; }

  const auth = apiKeys.verify(req);
  if (!auth.ok) { json(res, auth.status || 401, { ok: false, code: auth.code, error: auth.error }); return; }

  let sn = '';
  let action = '';
  if (deviceMatch) {
    sn = decodeURIComponent(deviceMatch[1]);
    action = deviceMatch[2];
  } else {
    action = `people/${globalPeopleMatch[1]}`;
    sn = String(url.searchParams.get('sn') || '').trim();
  }

  let device = null;
  if (sn) {
    device = deviceFor(auth.key, sn);
  } else {
    const allowed = db.all('SELECT * FROM devices WHERE deleted = 0').filter((d) => apiKeys.canAccessDevice(auth.key, d));
    if (allowed.length === 1) device = allowed[0];
  }
  if (!device) { json(res, 404, { ok: false, error: '设备不存在或未授权' }); return; }
  if (action.startsWith('people')) {
    const need = req.method === 'GET' ? 'devices:read' : 'events:write';
    if (!apiKeys.hasScope(auth.key, need)) {
      json(res, 403, { ok: false, code: 'scope_denied', error: `缺少权限：${need}` });
      return;
    }
  }

  function personForDevice(id) {
    const person = peopleMemory.getPerson(id);
    if (!person) return null;
    if (person.device_id && Number(person.device_id) !== Number(device.id)) return null;
    return person;
  }

  function safeJsonPerson(person) {
    return peopleMemory.personView(person);
  }

  try {
    if (action === 'people/by-face' && req.method === 'GET') {
      const faceId = String(url.searchParams.get('face_id') || url.searchParams.get('faceId') || '').trim();
      const person = personForDevice((peopleMemory.byFace(faceId, device.id) || {}).id || '');
      json(res, 200, { ok: true, person: person ? safeJsonPerson(person) : null });
      return;
    }
    if (action === 'people' && req.method === 'POST') {
      const b = await readJson(req);
      const person = peopleMemory.ensurePerson({
        id: b.id || b.personId,
        name: b.name || b.personName,
        relation: b.relation,
        faceId: b.faceId || b.face_id,
        deviceId: device.id,
      });
      if (person.device_id && Number(person.device_id) !== Number(device.id)) {
        json(res, 409, { ok: false, error: 'person 属于其他设备' });
        return;
      }
      json(res, 200, { ok: true, person: safeJsonPerson(person) });
      return;
    }

    const faceMemory = /^people\/([^/]+)\/memory$/.exec(action);
    if (faceMemory && req.method === 'GET') {
      const person = personForDevice(decodeURIComponent(faceMemory[1]));
      if (!person) { json(res, 404, { ok: false, error: 'person 不存在或未授权' }); return; }
      const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 20));
      json(res, 200, { ok: true, person: safeJsonPerson(person), memories: peopleMemory.listMemory(person.id, { limit }) });
      return;
    }
    const faceEpisodes = /^people\/([^/]+)\/episodes$/.exec(action);
    if (faceEpisodes && req.method === 'POST') {
      const person = personForDevice(decodeURIComponent(faceEpisodes[1]));
      if (!person) { json(res, 404, { ok: false, error: 'person 不存在或未授权' }); return; }
      const b = await readJson(req);
      const content = String(b.content || b.text || '').trim();
      if (!content) { json(res, 400, { ok: false, error: 'content 不能为空' }); return; }
      const out = peopleMemory.addMemory({
        personId: person.id,
        type: b.type,
        content,
        confidence: b.confidence,
        sourceSession: b.sessionId || b.sourceSession || '',
        deviceId: device.id,
      });
      db.audit({ actorName: `device-key:${auth.key.name}`, action: 'people.episode', target: person.id, detail: { duplicate: out.duplicate, memoryId: out.memory && out.memory.id } });
      json(res, 200, { ok: true, duplicate: out.duplicate, memory: out.memory });
      return;
    }
    const faceExport = /^people\/([^/]+)\/memory\/export$/.exec(action);
    if (faceExport && req.method === 'GET') {
      const person = personForDevice(decodeURIComponent(faceExport[1]));
      if (!person) { json(res, 404, { ok: false, error: 'person 不存在或未授权' }); return; }
      const includeDeleted = url.searchParams.get('includeDeleted') === '1';
      json(res, 200, { ok: true, export: peopleMemory.exportPerson(person.id, { includeDeleted }) });
      return;
    }

    if (action === 'contacts' && req.method === 'GET') {
      const q = String(url.searchParams.get('q') !== null ? url.searchParams.get('q') : (url.searchParams.get('query') || ''));
      const contacts = telephony.resolveContacts(device.id, q);
      json(res, 200, { ok: true, contacts, data: { contacts } });
      return;
    }
    if (action === 'contacts/resolve' && req.method === 'GET') {
      const q = String(url.searchParams.get('query') !== null ? url.searchParams.get('query') : (url.searchParams.get('q') || ''));
      const contacts = telephony.resolveContacts(device.id, q);
      json(res, 200, { ok: true, contacts, data: { contacts } });
      return;
    }
    if (action === 'call-policy' && req.method === 'GET') {
      const number = String(url.searchParams.get('number') || '').trim();
      if (!number) { json(res, 400, { ok: false, code: 'invalid_number', error: 'number 必填' }); return; }
      const policy = telephony.callPolicy(device.id, number);
      json(res, 200, { ok: true, ...policy, data: policy });
      return;
    }
    if (action === 'emergency-contacts' && req.method === 'GET') {
      const contacts = telephony.emergencyContacts(device.id, { enabledOnly: true }).map((c) => ({
        name: c.name, number: c.number, priority: c.priority, relation: c.relation,
      }));
      json(res, 200, { ok: true, contacts, data: { contacts } });
      return;
    }
    if (action === 'emergency-events' && req.method === 'POST') {
      const b = await readJson(req);
      const out = telephony.recordEmergencyEvent(device, b || {});
      if (!out.ok) { json(res, out.status || 400, { ok: false, code: out.code, error: out.error }); return; }
      db.audit({
        actorName: `device-key:${auth.key.name}`,
        action: `call.emergency.${out.event}`,
        target: device.sn,
        detail: {
          alertId: out.alertId, emergencyId: out.emergencyId, callId: out.callId, event: out.event, status: out.status,
          trigger: out.data && out.data.emergency ? out.data.emergency.trigger : '',
          mode: out.data && out.data.emergency ? out.data.emergency.mode : '',
          attempt: out.data && out.data.emergency ? out.data.emergency.attempt : 0,
          summary: out.data && out.data.emergency ? out.data.emergency.summary : '',
          notificationCount: out.data ? out.data.notificationCount : 0,
        },
      });
      json(res, 200, { ok: true, alertId: out.alertId, emergencyId: out.emergencyId, callId: out.callId, status: out.status, data: out.data });
      return;
    }
    if (action === 'calls/events' && req.method === 'POST') {
      const b = await readJson(req);
      const out = telephony.recordRobotEvent(device, b || {});
      if (!out.ok) { json(res, out.status || 400, { ok: false, code: out.code, error: out.error }); return; }
      db.audit({
        actorName: `device-key:${auth.key.name}`,
        action: 'call.robot.event',
        target: device.sn,
        detail: {
          callId: out.callId, id: out.id, event: out.event, status: out.status,
          durationSec: out.durationSec, mos: out.mos, packetLoss: out.packetLoss, jitterMs: out.jitterMs,
          source: out.source, mode: out.mode, trigger: out.trigger, emergency: out.emergency,
          aiSpoken: out.aiSpoken, summary: out.summary, contactPriority: out.contactPriority,
          detail: b && b.detail !== undefined ? String(typeof b.detail === 'string' ? b.detail : JSON.stringify(b.detail)).slice(0, 300) : '',
        },
      });
      json(res, 200, { ok: true, ...out, data: out });
      return;
    }
    if (action === 'calls/dial' && req.method === 'POST') {
      const b = await readJson(req);
      let dialMode = 'human';
      if (b.mode !== undefined && b.mode !== null && String(b.mode).trim() !== '') {
        dialMode = String(b.mode).trim().toLowerCase();
        if (!['emergency', 'human', 'ai'].includes(dialMode)) {
          json(res, 400, { ok: false, code: 'invalid_mode', error: 'mode 必须为 emergency、human 或 ai' });
          return;
        }
      }
      const dialEmergency = dialMode === 'emergency' ? 1 : 0;
      const target = telephony.resolveCallTarget(device.id, {
        name: b.name || b.label || b.contact || '',
        number: b.number,
      });
      if (!target.ok) {
        json(res, target.status || 400, { ok: false, code: target.code, error: target.error, message: target.error, matches: target.matches || [] });
        return;
      }
      const policy = telephony.callPolicy(device.id, target.number);
      if (!policy.allowed) {
        db.audit({ actorName: `device-key:${auth.key.name}`, action: 'call.robot.blocked', target: device.sn, detail: { name: target.name || '', number: target.number, code: policy.code, reason: policy.reason } });
        json(res, 403, { ok: false, code: policy.code, error: policy.reason, message: policy.reason, name: target.name || '', number: target.number });
        return;
      }
      const settings = telephony.rawSettings();
      if (settings.mode === 'agent') {
        const agent = telephony.getAgentStatus();
        const warning = !settings.agentToken ? 'agent_token_missing' : (!agent.online ? 'telephony_agent_offline' : '');
        const callId = `C-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        const r = db.run(
          'INSERT INTO call_records (device_id,direction,peer_number,peer_name,type,status,source,call_id,started_at,created_at,mode,emergency,trigger) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
          device.id, 'outbound', target.number, target.name || '', '4g', 'queued', 'agent', callId, Date.now(), Date.now(), dialMode, dialEmergency, dialMode === 'emergency' ? 'voice' : null
        );
        const job = telephony.enqueueJob({ callId, deviceId: device.id, action: 'dial', number: target.number });
        db.audit({ actorName: `device-key:${auth.key.name}`, action: 'call.robot.dial', target: device.sn, detail: { mode: 'agent', callMode: dialMode, emergency: !!dialEmergency, callId, id: Number(r.lastInsertRowid), jobId: job.id, name: target.name || '', number: target.number, agentOnline: !!agent.online, warning } });
        json(res, 200, {
          ok: true, mode: 'agent', queued: true, status: 'queued', callId, call_id: callId,
          id: Number(r.lastInsertRowid), jobId: job.id, agentOnline: !!agent.online,
          name: target.name || '', number: target.number,
          message: `正在给${target.name || target.number}拨打…`,
          ...(warning ? { warning, hint: warning === 'agent_token_missing' ? '请先生成电话 Agent Token' : '电话 Agent 当前离线，任务已入队' } : {}),
        });
        return;
      }
      if (settings.mode === 'gateway' && settings.gatewayUrl) {
        const callId = `C-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        try {
          const gw = await fetch(settings.gatewayUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(settings.token ? { Authorization: `Bearer ${settings.token}` } : {}) },
            body: JSON.stringify({ deviceSn: device.sn, number: target.number, type: '4g', callId }),
            signal: AbortSignal.timeout(8000),
          });
          const text = await gw.text().catch(() => '');
          if (!gw.ok) throw new Error(`网关 HTTP ${gw.status}: ${text.slice(0, 120)}`);
          const r = db.run(
            'INSERT INTO call_records (device_id,direction,peer_number,peer_name,type,status,source,call_id,started_at,created_at,mode,emergency,trigger) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
            device.id, 'outbound', target.number, target.name || '', '4g', 'dialing', 'gateway', callId, Date.now(), Date.now(), dialMode, dialEmergency, dialMode === 'emergency' ? 'voice' : null
          );
          db.audit({ actorName: `device-key:${auth.key.name}`, action: 'call.robot.dial', target: device.sn, detail: { mode: 'gateway', callMode: dialMode, emergency: !!dialEmergency, callId, id: Number(r.lastInsertRowid), name: target.name || '', number: target.number } });
          json(res, 200, { ok: true, mode: 'gateway', callId, call_id: callId, id: Number(r.lastInsertRowid), queued: false, name: target.name || '', number: target.number, message: `正在给${target.name || target.number}拨打…`, gateway: text.slice(0, 200) });
          return;
        } catch (e) {
          db.audit({ actorName: `device-key:${auth.key.name}`, action: 'call.robot.failed', target: device.sn, detail: { name: target.name || '', number: target.number, error: e.message } });
          json(res, 502, { ok: false, code: 'gateway_failed', error: `电话网关调用失败：${e.message}`, message: `给${target.name || target.number}拨打失败：电话网关不可用` });
          return;
        }
      }
      db.audit({ actorName: `device-key:${auth.key.name}`, action: 'call.robot.blocked', target: device.sn, detail: { name: target.name || '', number: target.number, code: 'telephony_unavailable' } });
      json(res, 501, { ok: false, code: 'telephony_unavailable', error: '电话网关未配置', message: '当前无法拨号：本机蜂窝语音未注册，手机电话 Agent/网关也未启用' });
      return;
    }
    if (action === 'vision/detect' && req.method === 'POST') {
      let b;
      try {
        b = await readJson(req, 3 * 1024 * 1024);
      } catch (e) {
        json(res, 413, { ok: false, code: 'image_too_large', error: '请求体过大或 JSON 不合法（图片上限 2MB）' });
        return;
      }
      const img = vision.validateImageBase64(b.imageBase64);
      if (!img.ok) {
        json(res, img.status || 400, { ok: false, code: img.code, error: img.error });
        return;
      }
      let conf;
      if (b.conf !== undefined && b.conf !== null && b.conf !== '') {
        conf = Number(b.conf);
        if (!Number.isFinite(conf) || conf < 0.05 || conf > 0.95) {
          json(res, 400, { ok: false, code: 'invalid_conf', error: 'conf 必须为 0.05–0.95 的数字' });
          return;
        }
      }
      let labels;
      if (b.labels !== undefined) {
        if (!Array.isArray(b.labels) || b.labels.some((x) => typeof x !== 'string') || b.labels.length > 64) {
          json(res, 400, { ok: false, code: 'invalid_labels', error: 'labels 必须为最多 64 个字符串的数组' });
          return;
        }
        labels = b.labels.map((x) => x.trim()).filter(Boolean).slice(0, 64);
      }
      const nowMs = Date.now();
      const last = visionLimits.get(device.id) || 0;
      if (nowMs - last < 1000) {
        json(res, 429, { ok: false, code: 'rate_limited', error: '视觉检测过于频繁，请 1 秒后再试' });
        return;
      }
      if (b.checkPrivacy !== false) {
        const ph = await companion.call(device, '/api/health', {}, 800).catch(() => ({ ok: false }));
        if (ph && ph.ok && ph.data && ph.data.privacy === true) {
          db.audit({ actorName: `device-key:${auth.key.name}`, action: 'vision.detect.blocked', target: device.sn, detail: { code: 'privacy_mode' } });
          json(res, 403, { ok: false, code: 'privacy_mode', error: '机器人处于隐私模式，摄像头检测不可用' });
          return;
        }
      }
      visionLimits.set(device.id, nowMs);
      try {
        const out = await vision.detectNormalized(db, {
          imageBase64: img.base64, labels, conf, width: img.width, height: img.height,
        });
        vision.cacheUploadedFrame(device.id, img.buffer, { width: out.width, height: out.height, mime: img.mime });
        db.audit({
          actorName: `device-key:${auth.key.name}`,
          action: 'vision.detect',
          target: device.sn,
          detail: {
            via: 'device-api', detections: out.detections.length,
            labels: out.detections.slice(0, 10).map((d) => d.label),
            model: out.model, classesSource: out.classesSource,
            bytes: img.bytes, width: out.width, height: out.height, conf: conf !== undefined ? conf : null,
          },
        });
        const payload = {
          ok: true, ts: out.ts, detections: out.detections,
          classesSource: out.classesSource, model: out.model,
          auxModel: out.auxModel || '', auxClasses: out.auxClasses || [],
        };
        json(res, 200, Object.assign({}, payload, { data: payload }));
      } catch (e) {
        const status = e.code === 'vision_unavailable' ? 502 : 503;
        db.audit({ actorName: `device-key:${auth.key.name}`, action: 'vision.detect.failed', target: device.sn, detail: { code: e.code || 'vision_unavailable', error: String(e.message || '').slice(0, 200) } });
        json(res, status, { ok: false, code: e.code || 'vision_unavailable', error: e.message || '视觉检测失败' });
      }
      return;
    }
    if (action === 'wifi/report' && req.method === 'POST') {
      const b = await readJson(req, 64 * 1024);
      const checked = wifi.validateReport(b || {});
      if (!checked.ok) { json(res, checked.status || 400, { ok: false, code: checked.code, error: checked.error }); return; }
      const saved = wifi.saveReport(device.id, checked.report);
      db.audit({
        actorName: `device-key:${auth.key.name}`,
        action: 'wifi.report',
        target: device.sn,
        detail: {
          ssid: saved.ssid, ip: saved.ip, connected: saved.connected,
          rssi: saved.rssi, linkSpeed: saved.linkSpeed, frequency: saved.frequency,
          source: saved.source, reportedAt: saved.reportedAt,
        },
      });
      json(res, 200, { ok: true, wifi: saved, reportedAt: saved.reportedAt });
      return;
    }
    if (action === 'config' && req.method === 'GET') {
      json(res, 200, { ok: true, data: { config: configFor(device) } });
      return;
    }
    if (action === 'heartbeat' && req.method === 'POST') {
      try {
        const b = await readJson(req);
        db.run('UPDATE device_state SET online = 1, battery = ?, charging = ?, last_seen = ? WHERE device_id = ?',
          Number(b.battery) || null, b.charging ? 1 : 0, Date.now(), device.id);
      } catch { /* heartbeat body is optional */ }
      json(res, 200, { ok: true });
      return;
    }
    if (action === 'sessions/activate' && req.method === 'POST') {
      json(res, 200, {
        ok: true,
        data: {
          session_token: 'wc-' + Date.now().toString(36) + '-' + device.id,
          session_id: device.id,
          expires_in: 3600,
        },
      });
      return;
    }
    if (action === 'sessions/end' && req.method === 'POST') {
      json(res, 200, { ok: true });
      return;
    }
    if (action === 'commands/claim' && req.method === 'POST') {
      json(res, 200, { ok: true, data: { commands: [] } });
      return;
    }
    if (/^commands\/[^/]+\/ack$/.test(action) && req.method === 'POST') {
      json(res, 200, { ok: true });
      return;
    }
    if (action === 'chat/reset' && req.method === 'POST') {
      let b = {};
      try { b = await readJson(req); } catch { b = {}; }
      const historyKey = String(b.historyKey || b.history_key || url.searchParams.get('historyKey') || '').slice(0, 200);
      const r = await hubRequest('/devices/' + encodeURIComponent(sn) + '/history', historyKey ? { historyKey } : {}, 15000, 'DELETE');
      const t = r.body || {};
      if (r.status < 200 || r.status >= 300 || t.ok === false) {
        json(res, 502, { ok: false, error: t.error || ('hub history reset HTTP ' + r.status) });
        return;
      }
      json(res, 200, { ok: true, data: { sn, historyKey: historyKey || t.historyKey || sn, cleared: Number(t.cleared) || 0 } });
      return;
    }
    if (action === 'chat' && req.method === 'POST') {
      const b = await readJson(req);
      const query = String(b.query || b.text || '').slice(0, 500);
      if (!query) { json(res, 400, { ok: false, error: 'query 不能为空' }); return; }
      const historyKey = String(b.historyKey || b.history_key || url.searchParams.get('historyKey') || '').slice(0, 200);
      const turnBody = (stream) => {
        const out = { text: query, speak: false };
        if (historyKey) out.historyKey = historyKey;
        if (stream) out.stream = true;
        return out;
      };
      if (!b.stream) {
        const turn = await hubRequest('/devices/' + encodeURIComponent(sn) + '/turn', turnBody(false));
        const t = turn.body || {};
        if (turn.status < 200 || turn.status >= 300 || (!t.ok && !t.reply)) {
          json(res, 502, { ok: false, error: t.error || ('hub turn HTTP ' + turn.status) });
          return;
        }
        const reply = String(t.reply || '').slice(0, 4000);
        json(res, 200, {
          ok: true,
          data: { content: reply, sources: t.sources || [], model: t.model || '', provider: t.provider || '' },
        });
        return;
      }
      const started = Date.now();
      let headersSent = false;
      let reply = '';
      let deltaCount = 0;
      let firstDeltaMs = 0;
      const writeHeaders = () => {
        if (headersSent) return;
        headersSent = true;
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
      };
      const writeDelta = (text) => {
        const s = String(text || '');
        if (!s) return;
        writeHeaders();
        if (!deltaCount) firstDeltaMs = Date.now() - started;
        deltaCount += 1;
        reply += s;
        res.write('event: delta\ndata: ' + JSON.stringify({ text: s }) + '\n\n');
      };
      const writeDone = (timing, extra = {}) => {
        writeHeaders();
        res.write('event: done\ndata: ' + JSON.stringify(Object.assign({ timing }, extra || {})) + '\n\n');
        res.end();
        console.log(`[robot-chat] ${sn} stream done deltas=${deltaCount} timing=${JSON.stringify(timing)}`);
      };
      let hubDone = null;
      let hubStream = null;
      try {
        hubStream = await hubStreamRequest('/devices/' + encodeURIComponent(sn) + '/turn', turnBody(true), {
          timeoutMs: 90000,
          onEvent: (event, data) => {
            if (event === 'delta' && data && typeof data.text === 'string') writeDelta(data.text);
            else if (event === 'done' && data && typeof data === 'object') hubDone = data;
          },
        });
      } catch (e) {
        hubStream = { type: 'error', error: e.message };
      }
      if (hubStream && hubStream.type === 'response' && hubStream.status === 200 && hubStream.body && (hubStream.body.ok !== false || hubStream.body.reply)) {
        const t = hubStream.body;
        if (!reply) writeDelta(String(t.reply || '').slice(0, 4000));
        const timing = normalizeChatTiming(t.timing || null, t, {
          fallback: true, sseFirstDeltaMs: firstDeltaMs, sseTotalMs: Date.now() - started, totalDeltas: deltaCount,
        });
        writeDone(timing, { ok: true, error: t.error || '', reply: reply || String(t.reply || ''), model: t.model || '', provider: t.provider || '', sources: t.sources || [], fallback: true, ...(t.metrics ? { metrics: t.metrics } : {}) });
        return;
      }
      if (hubStream && hubStream.type === 'sse' && (reply || (hubDone && hubDone.reply))) {
        if (!reply && hubDone && hubDone.reply) writeDelta(String(hubDone.reply).slice(0, 4000));
        const streamError = hubStream.error || (hubDone && hubDone.ok === false ? String(hubDone.error || 'hub stream error') : '');
        const timing = normalizeChatTiming((hubDone && hubDone.timing) || null, hubDone || {}, {
          sseFirstDeltaMs: firstDeltaMs, sseTotalMs: Date.now() - started, totalDeltas: deltaCount,
        });
        writeDone(timing, {
          ok: !streamError, error: streamError, reply,
          model: (hubDone && hubDone.model) || '', provider: (hubDone && hubDone.provider) || '',
          sources: (hubDone && hubDone.sources) || [],
          ...(hubDone && hubDone.metrics ? { metrics: hubDone.metrics } : {}),
        });
        return;
      }
      // Upstream streaming unsupported or failed before any delta -> fallback to old /turn single-delta SSE
      let turn;
      try {
        turn = await hubRequest('/devices/' + encodeURIComponent(sn) + '/turn', turnBody(false));
      } catch (e) {
        if (!headersSent) { json(res, 502, { ok: false, error: 'hub turn ' + e.message }); return; }
        const timing = normalizeChatTiming(null, {}, {
          fallback: true, sseFirstDeltaMs: firstDeltaMs, sseTotalMs: Date.now() - started, totalDeltas: deltaCount,
        });
        writeDone(timing, { ok: false, error: e.message, reply });
        return;
      }
      const t = turn.body || {};
      if (turn.status < 200 || turn.status >= 300 || (!t.ok && !t.reply)) {
        if (!headersSent) { json(res, 502, { ok: false, error: t.error || ('hub turn HTTP ' + turn.status) }); return; }
        const timing = normalizeChatTiming(t.timing || t.metrics || null, t, {
          fallback: true, sseFirstDeltaMs: firstDeltaMs, sseTotalMs: Date.now() - started, totalDeltas: deltaCount,
        });
        writeDone(timing, { ok: false, error: t.error || ('hub turn HTTP ' + turn.status), reply });
        return;
      }
      const full = String(t.reply || '').slice(0, 4000);
      if (!reply) writeDelta(full);
      const timing = normalizeChatTiming(t.timing || t.metrics || null, t, {
        fallback: true, sseFirstDeltaMs: firstDeltaMs, sseTotalMs: Date.now() - started, totalDeltas: deltaCount,
      });
      writeDone(timing, {
        ok: true, error: t.error || '', reply: reply || full, model: t.model || '', provider: t.provider || '',
        sources: t.sources || [], fallback: true, ...(t.metrics ? { metrics: t.metrics } : {}),
      });
      return;
    }
    if (action === 'tts' && req.method === 'POST') {
      const b = await readJson(req);
      const text = String(b.text || '').slice(0, 2000);
      if (!text) { json(res, 400, { ok: false, error: 'text 不能为空' }); return; }
      const r = await hubRequest('/tts', { sn, text }, 60000);
      const t = r.body || {};
      if (r.status < 200 || r.status >= 300 || !t.ok || !t.audio) {
        json(res, 502, { ok: false, error: t.error || ('hub tts HTTP ' + r.status) });
        return;
      }
      const audio = Buffer.from(t.audio, 'base64');
      json(res, 200, {
        ok: true,
        data: {
          audio: audio.toString('base64'),
          format: 'mp3',
          bytes: audio.length,
          latency_ms: t.latencyMs || 0,
          voice: t.voice || '',
          provider: t.provider || '',
        },
      });
      return;
    }
    if (action === 'asr' && req.method === 'POST') {
      const pcm = await readRaw(req, 5 * 1024 * 1024);
      if (!pcm.length) { json(res, 400, { ok: false, error: 'PCM 数据为空' }); return; }
      const lang = String(url.searchParams.get('lang') || 'zh').slice(0, 16);
      const r = await hubRawRequest('/asr?lang=' + encodeURIComponent(lang), pcm, 60000);
      const t = r.body || {};
      if (r.status < 200 || r.status >= 300 || !t.ok) {
        json(res, 502, { ok: false, error: t.error || ('hub asr HTTP ' + r.status) });
        return;
      }
      json(res, 200, { ok: true, data: { text: t.text || '', latency_ms: t.latency_ms || 0 } });
      return;
    }
    if (action === 'voice/enroll' && req.method === 'POST') {
      const ct = String(req.headers['content-type'] || '');
      let audio;
      let name = `设备音色 ${device.sn}`;
      if (ct.includes('application/json')) {
        const b = await readJson(req, 32 * 1024 * 1024);
        audio = b.audioBase64 || b.audio || '';
        if (b.name) name = String(b.name).slice(0, 60);
      } else {
        audio = await readRaw(req, 30 * 1024 * 1024);
      }
      if (!audio || (Buffer.isBuffer(audio) && !audio.length)) { json(res, 400, { ok: false, error: '缺少 WAV 音频' }); return; }
      const profile = await voiceEnroll.enroll({ name, audio, createdBy: `device:${device.sn}`, createRealtime: true });
      const binding = db.get(
        `SELECT p.* FROM bindings b JOIN personas p ON p.id = b.persona_id
         WHERE b.device_id = ? ORDER BY b.version DESC LIMIT 1`, device.id
      );
      if (binding) {
        const xz = require('./xiaozhi/config').get();
        const rtVoice = profile.realtimeVoiceId || (xz.voice && xz.voice.realtime && xz.voice.realtime.voice) || '';
        db.run('UPDATE personas SET tts_voice = ?, realtime_voice = ?, voice_profile_id = ? WHERE id = ?',
          profile.voiceId, rtVoice, profile.id, binding.id);
        try {
          await require('./hub-client').pushConfig(require('./api').buildSnapshot());
        } catch { /* next admin sync will retry */ }
      }
      json(res, 200, {
        ok: true,
        data: {
          voice_id: profile.voiceId, realtime_voice_id: profile.realtimeVoiceId || '',
          status: profile.status, duration_ms: profile.durationMs, persona_id: binding ? binding.id : null,
        },
      });
      return;
    }
    if (action === 'voice/fallback' && req.method === 'POST') {
      const r = voiceEnroll.fallback(0, { deviceId: device.id });
      try { await require('./hub-client').pushConfig(require('./api').buildSnapshot()); } catch { /* ignore */ }
      json(res, 200, { ok: true, data: r });
      return;
    }
    if (action === 'events' && req.method === 'POST') {
      json(res, 200, { ok: true });
      return;
    }
    if (action === 'handoffs' && req.method === 'POST') {
      json(res, 200, { ok: true });
      return;
    }
    if (action === 'actions/manifest' && req.method === 'GET') {
      json(res, 200, { ok: true, data: { actions: [] } });
      return;
    }
    json(res, 404, { ok: false, error: 'unknown device api: ' + action });
  } catch (e) {
    json(res, e.code === 'body_too_large' ? 413 : 400, { ok: false, error: e.code === 'body_too_large' ? '请求体过大（上限 5MB）' : e.message });
  }
}

module.exports = { handle };
