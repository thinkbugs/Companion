'use strict';

const fs = require('fs');
const path = require('path');
const db = require('./db');
const config = require('./config');
const voiceEnroll = require('./voice-enroll');
const { now } = require('./util');

const VOICE_DIR = path.join(config.DATA_DIR, 'voices');

function profileOf(binding) {
  if (!binding || !binding.voice_profile_id) return null;
  const p = db.get('SELECT * FROM voice_profiles WHERE id = ? AND deleted = 0', binding.voice_profile_id);
  return p || null;
}

function dto(binding) {
  if (!binding) return null;
  const p = profileOf(binding);
  return {
    id: binding.id,
    status: binding.status,
    error: binding.error || '',
    consentAt: binding.consent_at || null,
    createdAt: binding.created_at,
    updatedAt: binding.updated_at || null,
    profile: p ? {
      id: p.id, name: p.name, status: p.status,
      durationMs: p.duration_ms || 0, createdAt: p.created_at,
    } : null,
  };
}

function get(userId) {
  return dto(db.get('SELECT * FROM app_user_voices WHERE app_user_id = ?', Number(userId)));
}

function voiceForUser(userId) {
  if (!userId) return null;
  const binding = db.get("SELECT * FROM app_user_voices WHERE app_user_id = ? AND status = 'active'", Number(userId));
  const p = profileOf(binding);
  if (!p || !p.voice_id) return null;
  return { voiceId: p.voice_id, profileId: p.id, name: p.name, status: p.status };
}

function wavProblem(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return '音色复刻需要 WAV（16bit PCM）样本；小程序请使用 WAV 录音';
  }
  let off = 12;
  let fmt = null;
  let dataLen = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const len = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ' && len >= 16) {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    }
    if (id === 'data') { dataLen = len; break; }
    off = body + len + (len % 2);
  }
  if (!fmt) return 'WAV 缺少 fmt 信息';
  if (fmt.format !== 1) return '仅支持 PCM WAV';
  if (fmt.channels !== 1) return '仅支持单声道 WAV';
  if (fmt.sampleRate !== 16000) return '仅支持 16kHz WAV';
  if (fmt.bits !== 16) return '仅支持 16bit WAV';
  if (!dataLen) return 'WAV 没有音频数据';
  return '';
}

function startEnroll({ user, audioBase64, audioFormat = 'wav', consent, name }) {
  if (!consent) return { error: '需要授权使用您的声音' };
  const clean = String(audioBase64 || '').replace(/^data:[^,]+,/, '').replace(/[^A-Za-z0-9+/=]/g, '');
  if (!clean) return { error: '请先录制声音样本' };
  const buf = Buffer.from(clean, 'base64');
  if (!buf.length) return { error: '声音样本为空' };
  const problem = wavProblem(buf);
  if (problem) return { error: problem };
  if (buf.length > 8 * 1024 * 1024) return { error: '声音样本过大' };
  const existing = db.get('SELECT * FROM app_user_voices WHERE app_user_id = ?', user.id);
  if (existing && existing.status === 'enrolling' && now() - (existing.updated_at || 0) < 180000) {
    return { error: '正在复刻中，请稍候', status: 'enrolling' };
  }
  const previousProfile = existing ? existing.voice_profile_id : null;
  if (existing) {
    db.run('UPDATE app_user_voices SET status=?, error=?, consent_at=?, updated_at=? WHERE id=?',
      'enrolling', '', now(), now(), existing.id);
  } else {
    db.run('INSERT INTO app_user_voices (app_user_id, status, consent_at, error, created_at, updated_at) VALUES (?,?,?,?,?,?)',
      user.id, 'enrolling', now(), '', now(), now());
  }
  const displayName = String(name || `${user.nickname || '家人'}的音色`).slice(0, 60);
  Promise.resolve().then(async () => {
    try {
      const profile = await voiceEnroll.enroll({
        name: displayName, audio: buf, mime: 'audio/wav', createRealtime: false,
        createdBy: `app:${user.id}`,
      });
      db.run('UPDATE app_user_voices SET voice_profile_id=?, status=?, error=?, updated_at=? WHERE app_user_id=?',
        profile.id, 'active', '', now(), user.id);
      if (previousProfile && previousProfile !== profile.id) {
        const prev = db.get('SELECT * FROM voice_profiles WHERE id = ?', previousProfile);
        db.run('UPDATE voice_profiles SET deleted=1, updated_at=? WHERE id=?', now(), previousProfile);
        if (prev && prev.voice_id) voiceEnroll.deleteProvider(prev.voice_id).catch(() => {});
      }
    } catch (e) {
      const prev = previousProfile
        ? db.get('SELECT * FROM voice_profiles WHERE id = ? AND deleted = 0', previousProfile)
        : null;
      if (prev) {
        db.run("UPDATE app_user_voices SET status='active', error=?, updated_at=? WHERE app_user_id=?",
          '重录失败，已恢复原音色', now(), user.id);
      } else {
        db.run("UPDATE app_user_voices SET status='failed', error=?, updated_at=? WHERE app_user_id=?",
          String(e.message || e).slice(0, 300), now(), user.id);
      }
    }
  });
  return { status: 'enrolling', message: '正在复刻，通常需要 20-60 秒' };
}

async function preview(userId, text) {
  const binding = db.get("SELECT * FROM app_user_voices WHERE app_user_id = ? AND status = 'active'", Number(userId));
  const p = profileOf(binding);
  if (!p) throw new Error('还没有可用的家人音色');
  const content = String(text || '您好，这是用我的声音说的一句话。').slice(0, 60);
  return voiceEnroll.audition(p.id, content);
}

function remove(userId) {
  const binding = db.get('SELECT * FROM app_user_voices WHERE app_user_id = ?', Number(userId));
  if (!binding) return { ok: true };
  const p = profileOf(binding);
  if (p) {
    db.run('UPDATE voice_profiles SET deleted=1, updated_at=? WHERE id=?', now(), p.id);
    if (p.file_name) {
      try { fs.unlinkSync(path.join(VOICE_DIR, p.file_name)); } catch { /* ignore */ }
    }
    if (p.voice_id) voiceEnroll.deleteProvider(p.voice_id).catch(() => {});
  }
  db.run('DELETE FROM app_user_voices WHERE id = ?', binding.id);
  return { ok: true };
}

module.exports = { get, voiceForUser, startEnroll, preview, remove, dto };
