'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const config = require('./config');
const xzConfig = require('./xiaozhi/config');
const hub = require('./hub-client');
const { now } = require('./util');

const TTS_MODEL = 'qwen-audio-3.1-tts-plus';
const RT_MODEL = 'qwen-audio-3.1-realtime-flash';
const VOICE_DIR = path.join(config.DATA_DIR, 'voices');
fs.mkdirSync(VOICE_DIR, { recursive: true });

function endpoint() {
  if (process.env.VOICE_ENROLL_URL) return process.env.VOICE_ENROLL_URL;
  const c = xzConfig.get();
  const raw = String((c.tts && c.tts.url) || (c.voice && c.voice.realtime && c.voice.realtime.url) || '');
  const m = /^(wss?|https?):\/\/([^/]+)/.exec(raw);
  if (m) return `https://${m[2]}/api/v1/services/audio/tts/customization`;
  return 'https://cn-beijing.maas.qianwenaiapi.com/api/v1/services/audio/tts/customization';
}

function apiKey() {
  const c = xzConfig.get();
  return (c.voice && c.voice.realtime && c.voice.realtime.apiKey) || (c.tts && c.tts.apiKey) || (c.llm && c.llm.apiKey) || '';
}

function wavDurationMs(buf) {
  try {
    if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return 0;
    let off = 12;
    let byteRate = 0;
    let dataLen = 0;
    while (off + 8 <= buf.length) {
      const id = buf.toString('ascii', off, off + 4);
      const len = buf.readUInt32LE(off + 4);
      if (id === 'fmt ') byteRate = buf.readUInt32LE(off + 16);
      if (id === 'data') { dataLen = len; break; }
      off += 8 + len + (len % 2);
    }
    return byteRate ? Math.round(dataLen / byteRate * 1000) : 0;
  } catch { return 0; }
}

function prefix() {
  return `wc${Date.now().toString(36).slice(-6)}`;
}

async function enrollOne(targetModel, audioDataUri, pfx) {
  const key = apiKey();
  if (!key) throw new Error('语音 provider 未配置 API Key');
  const res = await fetch(endpoint(), {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'voice-enrollment',
      input: {
        action: 'create_voice', target_model: targetModel, prefix: pfx, audio: audioDataUri,
        language_hints: ['zh'], enable_volume_normalization: 'false',
      },
    }),
    signal: AbortSignal.timeout(90000),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* keep raw */ }
  if (!res.ok || !data || !data.output || !data.output.voice_id) {
    throw new Error(`复刻失败 HTTP ${res.status}: ${String((data && (data.message || data.code)) || text).slice(0, 300)}`);
  }
  return data.output.voice_id;
}

async function queryOne(voiceId) {
  const res = await fetch(endpoint(), {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'voice-enrollment', input: { action: 'query_voice', voice_id: voiceId } }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => null);
  return data && data.output ? data.output : null;
}

async function waitReady(voiceId) {
  for (let i = 0; i < 8; i += 1) {
    try {
      const out = await queryOne(voiceId);
      if (out && out.status && out.status !== 'DEPLOYING') return out.status;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return 'DEPLOYING';
}

async function deleteProvider(voiceId) {
  if (!voiceId) return { ok: false };
  try {
    const res = await fetch(endpoint(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'voice-enrollment', input: { action: 'delete_voice', voice_id: voiceId } }),
      signal: AbortSignal.timeout(20000),
    });
    return { ok: res.ok, status: res.status };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function enroll({ name, audio, mime = 'audio/wav', createRealtime = true, createdBy = 'system' }) {
  const buf = Buffer.isBuffer(audio) ? audio : Buffer.from(String(audio || '').replace(/^data:[^,]+,/, ''), 'base64');
  if (!buf.length) throw new Error('WAV 音频为空');
  if (buf.length > 30 * 1024 * 1024) throw new Error('WAV 不能超过 30MB');
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('仅支持 WAV（16bit PCM）');
  const durationMs = wavDurationMs(buf);
  if (durationMs && durationMs > 60000) throw new Error('参考音频不能超过 60 秒');
  const dataUri = `data:${mime || 'audio/wav'};base64,${buf.toString('base64')}`;
  const pfx = prefix();
  const voiceId = await enrollOne(TTS_MODEL, dataUri, pfx);
  let realtimeVoiceId = '';
  if (createRealtime) {
    try { realtimeVoiceId = await enrollOne(RT_MODEL, dataUri, `${pfx}r`); } catch { realtimeVoiceId = ''; }
  }
  const status = await waitReady(voiceId);
  if (realtimeVoiceId) await waitReady(realtimeVoiceId);
  const file = `voice_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.wav`;
  fs.writeFileSync(path.join(VOICE_DIR, file), buf);
  const r = db.run(`INSERT INTO voice_profiles (name, voice_id, realtime_voice_id, target_model, realtime_model, status, provider,
    file_name, duration_ms, preview_text, created_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  String(name || `克隆音色 ${new Date().toLocaleDateString('zh-CN')}`).slice(0, 60), voiceId, realtimeVoiceId,
  TTS_MODEL, RT_MODEL, status || 'DEPLOYING', 'qwen', file, durationMs, '', createdBy, now(), now());
  return dto(db.get('SELECT * FROM voice_profiles WHERE id = ?', Number(r.lastInsertRowid)));
}

function dto(row) {
  if (!row) return null;
  return {
    id: row.id, name: row.name, voiceId: row.voice_id, realtimeVoiceId: row.realtime_voice_id || '',
    targetModel: row.target_model, realtimeModel: row.realtime_model, status: row.status,
    provider: row.provider, fileName: row.file_name || '', durationMs: row.duration_ms || 0,
    previewText: row.preview_text || '', createdBy: row.created_by || '',
    createdAt: row.created_at, updatedAt: row.updated_at || null,
    publishedPersonaId: row.published_persona_id || null, publishedAt: row.published_at || null,
  };
}

function list() {
  return db.all('SELECT * FROM voice_profiles WHERE deleted = 0 ORDER BY id DESC').map(dto);
}

function get(id) {
  return dto(db.get('SELECT * FROM voice_profiles WHERE id = ? AND deleted = 0', Number(id)));
}

async function audition(id, text) {
  const p = db.get('SELECT * FROM voice_profiles WHERE id = ? AND deleted = 0', Number(id));
  if (!p) throw new Error('音色不存在');
  const content = String(text || '老班长您好，这是克隆音色试听。').slice(0, 300);
  const r = await hub.request('/tts', { method: 'POST', timeout: 90000, body: { voice: p.voice_id, text: content } });
  if (!r.ok || !r.data || !r.data.audio) throw new Error((r.data && r.data.error) || '试听合成失败');
  db.run('UPDATE voice_profiles SET preview_text = ?, updated_at = ? WHERE id = ?', content, now(), p.id);
  return {
    voiceId: p.voice_id, text: content, format: r.data.format || 'mp3',
    audioBase64: r.data.audio, bytes: r.data.bytes || 0, latencyMs: r.data.latencyMs || 0,
  };
}

function resolvePersona({ personaId, deviceId }) {
  if (personaId) {
    const p = db.get('SELECT * FROM personas WHERE id = ? AND deleted = 0', Number(personaId));
    return p || null;
  }
  if (deviceId) {
    return db.get(
      `SELECT p.* FROM bindings b JOIN personas p ON p.id = b.persona_id
       WHERE b.device_id = ? ORDER BY b.version DESC LIMIT 1`, Number(deviceId)
    ) || null;
  }
  return null;
}

function publish(id, target = {}) {
  const p = db.get('SELECT * FROM voice_profiles WHERE id = ? AND deleted = 0', Number(id));
  if (!p) throw new Error('音色不存在');
  const persona = resolvePersona(target);
  if (!persona) throw new Error('未找到要发布的角色，请指定 personaId 或已绑定设备的 deviceId');
  const c = xzConfig.get();
  const rtDefault = (c.voice && c.voice.realtime && c.voice.realtime.voice) || (c.tts && c.tts.voice) || 'longanhuan_v3.1';
  db.run('UPDATE personas SET tts_voice = ?, realtime_voice = ?, voice_profile_id = ? WHERE id = ?',
    p.voice_id, p.realtime_voice_id || rtDefault, p.id, persona.id);
  db.run('UPDATE voice_profiles SET published_persona_id = ?, published_at = ?, status = CASE WHEN status=\'OK\' THEN \'OK\' ELSE status END, updated_at = ? WHERE id = ?',
    persona.id, now(), now(), p.id);
  return { personaId: persona.id, personaName: persona.name, voiceId: p.voice_id, realtimeVoiceId: p.realtime_voice_id || '' };
}

function fallback(id, target = {}) {
  const p = id ? db.get('SELECT * FROM voice_profiles WHERE id = ? AND deleted = 0', Number(id)) : null;
  const persona = resolvePersona(target);
  if (!persona) throw new Error('未找到要回退的角色，请指定 personaId 或 deviceId');
  const defaults = xzConfig.get();
  const ttsVoice = (defaults.tts && defaults.tts.voice) || 'longanhuan_v3.1';
  const rtVoice = (defaults.voice && defaults.voice.realtime && defaults.voice.realtime.voice) || ttsVoice;
  db.run('UPDATE personas SET tts_voice = ?, realtime_voice = ?, voice_profile_id = NULL WHERE id = ?', ttsVoice, rtVoice, persona.id);
  if (p) db.run('UPDATE voice_profiles SET published_persona_id = NULL, published_at = NULL, updated_at = ? WHERE id = ?', now(), p.id);
  return { personaId: persona.id, personaName: persona.name, ttsVoice, realtimeVoice: rtVoice };
}

function defaults() {
  const c = xzConfig.get();
  return {
    ttsVoice: (c.tts && c.tts.voice) || 'longanhuan_v3.1',
    realtimeVoice: (c.voice && c.voice.realtime && c.voice.realtime.voice) || 'longanhuan_v3.1',
    ttsModel: TTS_MODEL, realtimeModel: RT_MODEL,
  };
}

module.exports = { enroll, list, get, audition, publish, fallback, defaults, endpoint, deleteProvider, dto };
