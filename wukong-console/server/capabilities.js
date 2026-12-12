'use strict';

const { buildWakeWords, buildEnglishWakeWords, DEFAULT_EN } = require('./wake-words');

const DEFAULT_TOPICS = [
  '老班长，需要我帮您查查最近的政策吗？',
  '我在这儿，有需要随时叫我。',
  '今天站里人不多，您可以慢慢办。',
];

const DEFAULTS = {
  wake: { enabled: true, words: [], tokens: [], enEnabled: false, enWords: [], enTokens: [] },
  audio: { aec: 'soft' },
  idleChat: { enabled: false, silenceMs: 600000, quietStart: '22:00', quietEnd: '08:00', topics: [] },
  remote: { enabled: true },
  trim: { enabled: false, offsets: {} },
};

function isTime(s) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
}

function clampInt(value, lo, hi, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

function defaults() {
  return JSON.parse(JSON.stringify(DEFAULTS));
}

function sanitizeCaps(input, current) {
  const base = current && typeof current === 'object' ? current : {};
  const src = input && typeof input === 'object' ? input : {};
  const out = defaults();

  const wakeBase = { ...(base.wake || {}) };
  const wakeIn = { ...wakeBase, ...(src.wake || {}) };
  const words = Array.isArray(wakeIn.words)
    ? wakeIn.words.map((w) => String(w || '').trim()).filter(Boolean)
    : (Array.isArray(wakeBase.words) ? wakeBase.words : []);
  out.wake.enabled = wakeIn.enabled !== false;
  if (words.length) {
    const built = buildWakeWords(words);
    out.wake.words = built.words;
    out.wake.tokens = built.tokens;
  }

  out.wake.enEnabled = wakeIn.enEnabled === true;
  if (out.wake.enEnabled) {
    const enWords = (Array.isArray(wakeIn.enWords) ? wakeIn.enWords : [])
      .map((w) => String(w || '').trim()).filter(Boolean);
    const enBuilt = buildEnglishWakeWords(enWords.length ? enWords : DEFAULT_EN);
    out.wake.enWords = enBuilt.words;
    out.wake.enTokens = enBuilt.tokens;
  }

  const aec = (src.audio && src.audio.aec) || (base.audio && base.audio.aec) || 'hard';
  out.audio.aec = ['hard', 'soft', 'off'].includes(aec) ? aec : 'hard';

  const idleBase = { ...(base.idleChat || {}) };
  const idleIn = { ...idleBase, ...(src.idleChat || {}) };
  out.idleChat.enabled = idleIn.enabled === true;
  out.idleChat.silenceMs = clampInt(idleIn.silenceMs, 60000, 3600000, 600000);
  out.idleChat.quietStart = isTime(idleIn.quietStart) ? idleIn.quietStart : '22:00';
  out.idleChat.quietEnd = isTime(idleIn.quietEnd) ? idleIn.quietEnd : '08:00';
  const topics = Array.isArray(idleIn.topics) ? idleIn.topics : [];
  out.idleChat.topics = topics
    .map((t) => String(t || '').trim())
    .filter(Boolean)
    .slice(0, 10)
    .map((t) => t.slice(0, 120));

  out.remote.enabled = (src.remote && src.remote.enabled) !== false;

  const trimIn = { ...(base.trim || {}), ...(src.trim || {}) };
  out.trim.enabled = trimIn.enabled === true;
  const offsets = trimIn.offsets && typeof trimIn.offsets === 'object' ? trimIn.offsets : {};
  const safe = {};
  for (const key of Object.keys(offsets).slice(0, 32)) {
    if (!/^[a-z0-9_]{1,24}$/i.test(key)) continue;
    const v = Number(offsets[key]);
    if (Number.isFinite(v) && v >= -20 && v <= 20) safe[key] = Math.round(v);
  }
  out.trim.offsets = safe;

  return out;
}

module.exports = { defaults, sanitizeCaps, DEFAULT_TOPICS };
