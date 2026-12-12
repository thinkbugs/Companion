'use strict';

const http = require('http');
const config = require('./config');
const db = require('./db');
const apiKeys = require('./api-keys');
const voiceEnroll = require('./voice-enroll');
const xzConfig = require('./xiaozhi/config');
const emotions = require('./emotions');
const remoteAccess = require('./remote-access');
const peopleMemory = require('./people-memory');
const { parseJson } = require('./util');

function json(res, status, obj) {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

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

function hubRequest(path, body, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const base = config.get().hubUrl || 'http://127.0.0.1:8802';
    const u = new URL(path, base);
    const data = Buffer.from(JSON.stringify(body || {}));
    const req = http.request(u, {
      method: 'POST',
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
    if (action === 'chat' && req.method === 'POST') {
      const b = await readJson(req);
      const query = String(b.query || b.text || '').slice(0, 500);
      if (!query) { json(res, 400, { ok: false, error: 'query 不能为空' }); return; }
      const turn = await hubRequest('/devices/' + encodeURIComponent(sn) + '/turn', { text: query, speak: false });
      const t = turn.body || {};
      if (turn.status < 200 || turn.status >= 300 || (!t.ok && !t.reply)) {
        json(res, 502, { ok: false, error: t.error || ('hub turn HTTP ' + turn.status) });
        return;
      }
      const reply = String(t.reply || '').slice(0, 4000);
      if (b.stream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write('event: delta\ndata: ' + JSON.stringify({ text: reply }) + '\n\n');
        res.write('event: done\ndata: {}\n\n');
        res.end();
        return;
      }
      json(res, 200, {
        ok: true,
        data: { content: reply, sources: t.sources || [], model: t.model || '', provider: t.provider || '' },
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
