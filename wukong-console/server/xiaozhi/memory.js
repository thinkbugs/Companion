'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const FILE = path.join(config.DATA_DIR, 'memory.json');
let data = null;

function load() {
  if (data) return data;
  data = {};
  try {
    if (fs.existsSync(FILE)) data = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {};
  } catch {
    data = {};
  }
  return data;
}

function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
  } catch { /* ignore */ }
}

function list(mac) {
  load();
  return (data[mac] || []).slice();
}

function add(mac, text, source) {
  load();
  const value = String(text || '').trim().slice(0, 500);
  if (!value || !mac) return null;
  const items = data[mac] || (data[mac] = []);
  if (items.some((m) => m.text === value)) return null;
  const item = {
    id: crypto.randomUUID(),
    text: value,
    source: source || 'model',
    createdAt: Date.now(),
  };
  items.push(item);
  if (items.length > 50) items.splice(0, items.length - 50);
  save();
  return item;
}

function remove(mac, id) {
  load();
  const items = data[mac] || [];
  const idx = items.findIndex((m) => m.id === id);
  if (idx < 0) return false;
  items.splice(idx, 1);
  save();
  return true;
}

function clear(mac) {
  load();
  delete data[mac];
  save();
}

function promptLines(mac, max) {
  const cfg = config.get();
  if (!cfg.memory.enabled) return [];
  return list(mac)
    .slice(-(max || cfg.memory.maxInject || 20))
    .map((m) => `- ${m.text}`);
}

module.exports = { list, add, remove, clear, promptLines };
