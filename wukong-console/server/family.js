'use strict';

const fs = require('fs');
const path = require('path');
const db = require('./db');
const hub = require('./hub-client');
const config = require('./config');
const familyVoice = require('./family-voice');
const { now } = require('./util');

const AUDIO_DIR = path.join(config.DATA_DIR, 'audio');
fs.mkdirSync(AUDIO_DIR, { recursive: true });
const EXT = { mp3: 'mp3', wav: 'wav', m4a: 'm4a', aac: 'aac', amr: 'amr' };

function dto(row) {
  if (!row) return null;
  const device = db.get('SELECT id, name FROM devices WHERE id = ?', row.device_id);
  return {
    id: row.id,
    deviceId: row.device_id,
    deviceName: device ? device.name : `#${row.device_id}`,
    fromUserId: row.from_user_id || null,
    fromName: row.from_name || '家人',
    toName: row.to_name || '',
    text: row.text || '',
    parentId: row.parent_id || null,
    parentName: row.parent_id ? (db.get('SELECT from_name FROM family_messages WHERE id = ?', row.parent_id) || {}).from_name || '' : '',
    hasAudio: !!row.audio_file,
    audioFile: row.audio_file || '',
    status: row.status,
    playedAt: row.played_at || null,
    createdAt: row.created_at,
  };
}

function saveAudio(base64, format) {
  const ext = EXT[String(format || 'mp3').toLowerCase()] || 'mp3';
  const clean = String(base64 || '').replace(/^data:[^,]+,/, '').replace(/[^A-Za-z0-9+/=]/g, '');
  if (!clean) return null;
  const buf = Buffer.from(clean, 'base64');
  if (!buf.length || buf.length > 3 * 1024 * 1024) return null;
  const file = `family_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}.${ext}`;
  fs.writeFileSync(path.join(AUDIO_DIR, file), buf);
  return { file, bytes: buf.length };
}

async function playFile(device, file) {
  try {
    const r = await hub.command(device.sn, 'play-audio', { file, volume: 0.8 }, 60000);
    const ok = !!(r && r.ok && (!r.data || r.data.ok !== false));
    return { ok, error: ok ? '' : ((r && r.data && r.data.error) || '音频播放失败') };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function familyVoiceSay(device, row) {
  const voice = familyVoice.voiceForUser(row.from_user_id);
  if (!voice) return { ok: false, error: '未配置家人音色', skipped: true };
  try {
    const r = await hub.request('/tts', {
      method: 'POST', timeout: 90000,
      body: { voice: voice.voiceId, text: String(row.text || '').slice(0, 300) },
    });
    if (!r.ok || !r.data || !r.data.audio) return { ok: false, error: (r.data && r.data.error) || '家人音色合成失败' };
    const file = `family_voice_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.mp3`;
    fs.writeFileSync(path.join(AUDIO_DIR, file), Buffer.from(r.data.audio, 'base64'));
    const played = await playFile(device, file);
    return { ok: played.ok, error: played.error, file, voiceId: voice.voiceId };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function deliver(device, row) {
  let ok = false;
  let error = '';
  let voice = '';
  if (row.audio_file) {
    const played = await playFile(device, row.audio_file);
    ok = played.ok;
    error = played.error;
    if (ok) voice = 'original';
  }
  if (!ok && row.text) {
    const cloned = await familyVoiceSay(device, row);
    if (cloned.ok) {
      ok = true;
      error = '';
      voice = 'family';
    } else if (!cloned.skipped) {
      error = cloned.error;
    }
  }
  if (!ok && row.text) {
    const text = `家人留言，${row.from_name || '家人'}说：${row.text}`.slice(0, 300);
    try {
      const r = await hub.command(device.sn, 'say', { text }, 20000);
      ok = !!(r && r.ok && (!r.data || r.data.ok !== false));
      if (ok) { voice = 'persona'; error = ''; }
      else error = (r && r.data && r.data.error) || '播报失败';
    } catch (e) {
      error = e.message;
    }
  }
  db.run('UPDATE family_messages SET status = ?, played_at = ? WHERE id = ?',
    ok ? 'played' : 'pending', ok ? now() : null, row.id);
  return { ok, error, voice, message: dto(db.get('SELECT * FROM family_messages WHERE id = ?', row.id)) };
}

function createMessage({ device, user, text, audioBase64, audioFormat, toName, parentId, playNow = true }) {
  const content = String(text || '').slice(0, 500);
  if (!content && !audioBase64) return { error: '留言内容不能为空' };
  const audio = audioBase64 ? saveAudio(audioBase64, audioFormat) : null;
  if (audioBase64 && !audio) return { error: '语音格式不支持或文件过大' };
  const parent = parentId ? db.get('SELECT * FROM family_messages WHERE id = ? AND device_id = ?', Number(parentId), device.id) : null;
  const r = db.run(
    `INSERT INTO family_messages (device_id, org_id, from_user_id, from_name, to_name, text, audio_file, audio_format, status, parent_id, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    device.id, device.org_id || null, user.id, String(user.nickname || '家人').slice(0, 40),
    String(toName || '').slice(0, 40), content, audio ? audio.file : '', audio ? (audioFormat || 'mp3') : '',
    'pending', parent ? parent.id : null, now()
  );
  const row = db.get('SELECT * FROM family_messages WHERE id = ?', Number(r.lastInsertRowid));
  return {
    message: dto(row),
    playNow: !!playNow,
    deliver: playNow ? deliver(device, row) : Promise.resolve({ ok: false, error: '', message: dto(row) }),
  };
}

function listMessages(deviceId, limit = 30) {
  return db.all('SELECT * FROM family_messages WHERE device_id = ? ORDER BY id DESC LIMIT ?', deviceId, Math.max(1, Math.min(100, Number(limit) || 30))).map(dto);
}

function getMessage(deviceId, id) {
  return db.get('SELECT * FROM family_messages WHERE id = ? AND device_id = ?', Number(id), deviceId);
}

async function playMessage(device, id) {
  const row = getMessage(device.id, id);
  if (!row) return { error: '留言不存在' };
  return deliver(device, row);
}

function latestPending(deviceId) {
  return db.get("SELECT * FROM family_messages WHERE device_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1", Number(deviceId));
}

async function playLatest(device, opts = {}) {
  if (!device || !device.id) return { error: '设备不存在' };
  const row = opts.messageId ? getMessage(device.id, opts.messageId) : latestPending(device.id);
  if (!row) return { skipped: true, reason: '暂无待播放的家人留言', message: null };
  const out = await deliver(device, row);
  return { ...out, skipped: false };
}

module.exports = { createMessage, listMessages, playMessage, playLatest, latestPending, getMessage, dto };
