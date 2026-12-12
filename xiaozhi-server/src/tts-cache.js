'use strict';

const crypto = require('crypto');
const config = require('./config');

const cache = new Map();
let bytes = 0;
const stats = { hits: 0, misses: 0 };

function keyOf(parts) {
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex');
}

function get(key) {
  const item = cache.get(key);
  if (!item) return null;
  cache.delete(key);
  cache.set(key, item);
  stats.hits++;
  return item;
}

function set(key, value) {
  const cfg = config.get().ttsCache || {};
  if (cfg.enabled === false) return;
  if (!value || !value.pcm) return;
  const maxItems = cfg.maxItems || 80;
  const maxBytes = cfg.maxBytes || 12 * 1024 * 1024;
  if (value.pcm.length > maxBytes / 4) return;
  if (cache.has(key)) {
    const old = cache.get(key);
    bytes -= old.pcm.length;
    cache.delete(key);
  }
  cache.set(key, value);
  bytes += value.pcm.length;
  while (cache.size > maxItems || bytes > maxBytes) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = cache.get(oldestKey);
    bytes -= oldest.pcm.length;
    cache.delete(oldestKey);
  }
}

function noteMiss() {
  stats.misses++;
}

function clear() {
  cache.clear();
  bytes = 0;
}

function describe() {
  return { items: cache.size, bytes, ...stats, hitRate: stats.hits + stats.misses ? Math.round(stats.hits / (stats.hits + stats.misses) * 100) : 0 };
}

module.exports = { keyOf, get, set, noteMiss, clear, describe };
