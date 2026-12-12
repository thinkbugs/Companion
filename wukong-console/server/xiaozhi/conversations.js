'use strict';

const fs = require('fs');
const path = require('path');
const config = require('./config');
const store = require('./store');

const DIR = path.join(config.DATA_DIR, 'conversations');
let ring = [];
let loaded = false;

function ensureDir() {
  fs.mkdirSync(DIR, { recursive: true });
}

function safeFile(mac) {
  return `${String(mac || 'unknown').replace(/[^0-9a-zA-Z.-]/g, '_')}.jsonl`;
}

function parseLine(line) {
  try { return JSON.parse(line); } catch { return null; }
}

function loadRing() {
  if (loaded) return;
  loaded = true;
  try {
    if (!fs.existsSync(DIR)) return;
    const turns = [];
    for (const name of fs.readdirSync(DIR)) {
      if (!name.endsWith('.jsonl')) continue;
      const file = path.join(DIR, name);
      let stat;
      try { stat = fs.statSync(file); } catch { continue; }
      if (stat.size === 0) continue;
      const data = fs.readFileSync(file, 'utf8');
      const lines = data.split('\n').filter(Boolean);
      for (const line of lines.slice(-60)) {
        const turn = parseLine(line);
        if (turn) turns.push(turn);
      }
    }
    turns.sort((a, b) => a.ts - b.ts);
    ring = turns.slice(-300);
  } catch { /* ignore */ }
}

function addTurn(turn) {
  ensureDir();
  const item = { ts: Date.now(), ...turn };
  ring.push(item);
  if (ring.length > 300) ring.shift();
  try {
    fs.appendFileSync(path.join(DIR, safeFile(item.mac)), JSON.stringify(item) + '\n', 'utf8');
  } catch { /* ignore */ }
  store.stats.conversations++;
  return item;
}

function readTurns(mac, limit) {
  loadRing();
  if (mac) {
    const file = path.join(DIR, safeFile(mac));
    if (!fs.existsSync(file)) return [];
    try {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
      return lines.slice(-(limit || 50)).map(parseLine).filter(Boolean);
    } catch {
      return [];
    }
  }
  return ring.slice(-(limit || 50));
}

function recent(limit, mac) {
  loadRing();
  if (mac) return readTurns(mac, limit);
  return ring.slice(-(limit || 50));
}

function loadMessages(mac, maxTurns) {
  const turns = readTurns(mac, maxTurns || 8);
  const messages = [];
  for (const t of turns) {
    if (t.user) messages.push({ role: 'user', content: t.user });
    if (t.assistant) messages.push({ role: 'assistant', content: t.assistant });
  }
  return messages.slice(-(maxTurns || 8) * 2);
}

function clear(mac) {
  const file = path.join(DIR, safeFile(mac));
  try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch { /* ignore */ }
  ring = ring.filter((t) => t.mac !== mac);
}

function exportText(mac) {
  const file = path.join(DIR, safeFile(mac));
  if (!fs.existsSync(file)) return '';
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function summary() {
  loadRing();
  const now = Date.now();
  const day = ring.filter((t) => now - t.ts < 24 * 3600 * 1000);
  const avg = (key) => {
    const values = day.map((t) => t.metrics && t.metrics[key]).filter((v) => typeof v === 'number' && v > 0);
    if (!values.length) return 0;
    return Math.round(values.reduce((a, b) => a + b, 0) / values.length);
  };
  return {
    turns24h: day.length,
    avgAsrMs: avg('asrMs'),
    avgFirstTokenMs: avg('firstTokenMs'),
    avgFirstAudioMs: avg('firstAudioMs'),
    avgTotalMs: avg('totalMs'),
  };
}

module.exports = {
  addTurn,
  recent,
  readTurns,
  loadMessages,
  clear,
  exportText,
  summary,
  DIR,
};
