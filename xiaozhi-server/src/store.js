'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');
const { normalizeMac } = require('./util');

const DEVICES_PATH = path.join(DATA_DIR, 'devices.json');

const stats = {
  otaRequests: 0,
  conversations: 0,
  ttsChars: 0,
  asrRequests: 0,
  startedAt: Date.now(),
};

let devices = {};
let saveTimer = null;

function loadDevices() {
  try {
    if (fs.existsSync(DEVICES_PATH)) {
      devices = JSON.parse(fs.readFileSync(DEVICES_PATH, 'utf8')) || {};
    }
  } catch {
    devices = {};
  }
}


function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.writeFileSync(DEVICES_PATH, JSON.stringify(devices, null, 2), 'utf8');
    } catch { /* ignore */ }
  }, 500);
}

function device(mac, createIfMissing) {
  const key = normalizeMac(mac);
  if (!key) return null;
  if (!devices[key] && createIfMissing) {
    devices[key] = {
      mac: key,
      name: '',
      firstSeen: Date.now(),
      lastSeen: Date.now(),
      otaCount: 0,
      appVersion: '',
      board: '',
      transport: '',
      notes: '',
      settings: { enabled: true, persona: '', voice: '', greeting: '' },
    };
    scheduleSave();
  }
  return devices[key] || null;
}

function recordOta(mac, info) {
  stats.otaRequests++;
  const d = device(mac, true);
  if (!d) return null;
  d.lastSeen = Date.now();
  d.otaCount = (d.otaCount || 0) + 1;
  if (info) {
    if (info.appVersion) d.appVersion = String(info.appVersion).slice(0, 64);
    if (info.board) d.board = String(info.board).slice(0, 64);
    if (info.transport) d.transport = String(info.transport).slice(0, 16);
  }
  scheduleSave();
  return d;
}

function touchDevice(mac, extra) {
  const d = device(mac, true);
  if (!d) return null;
  d.lastSeen = Date.now();
  if (extra && extra.transport) d.transport = extra.transport;
  if (extra && extra.name && !d.name) d.name = extra.name;
  scheduleSave();
  return d;
}

function renameDevice(mac, name) {
  const d = device(mac, true);
  if (!d) return null;
  d.name = String(name || '').slice(0, 40);
  scheduleSave();
  return d;
}


function ensureSettings(d) {
  if (!d.settings || typeof d.settings !== 'object') {
    d.settings = { enabled: true, persona: '', voice: '', greeting: '' };
  }
  if (typeof d.settings.enabled !== 'boolean') d.settings.enabled = true;
  d.settings.persona = String(d.settings.persona || '').slice(0, 2000);
  d.settings.voice = String(d.settings.voice || '').slice(0, 64);
  d.settings.greeting = String(d.settings.greeting || '').slice(0, 200);
  return d;
}

function getSettings(mac) {
  const d = device(mac, true);
  return d ? { ...ensureSettings(d).settings } : { enabled: true, persona: '', voice: '', greeting: '' };
}

function updateSettings(mac, patch) {
  const d = device(mac, true);
  if (!d) return null;
  ensureSettings(d);
  const next = { ...d.settings };
  if (patch && typeof patch === 'object') {
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.persona === 'string') next.persona = patch.persona.slice(0, 2000);
    if (typeof patch.voice === 'string') next.voice = patch.voice.slice(0, 64);
    if (typeof patch.greeting === 'string') next.greeting = patch.greeting.slice(0, 200);
  }
  d.settings = next;
  scheduleSave();
  return next;
}

function markActivated(mac) {
  const d = device(mac, true);
  if (!d) return false;
  d.activated = true;
  d.activatedAt = Date.now();
  scheduleSave();
  return true;
}

function setActivated(mac, value) {
  const d = device(mac, true);
  if (!d) return false;
  d.activated = !!value;
  if (d.activated) {
    d.activatedAt = Date.now();
  } else {
    delete d.activationCode;
  }
  scheduleSave();
  return d.activated;
}

function removeDevice(mac) {
  const key = normalizeMac(mac);
  if (!key || !devices[key]) return false;
  delete devices[key];
  scheduleSave();
  return true;
}

function listDevices() {
  return Object.values(devices).map(ensureSettings).sort((a, b) => b.lastSeen - a.lastSeen);
}



function getStats() {
  return { ...stats, uptimeMs: Date.now() - stats.startedAt };
}

loadDevices();

module.exports = {
  device,
  recordOta,
  touchDevice,
  renameDevice,
  listDevices,
  removeDevice,
  getSettings,
  updateSettings,
  markActivated,
  setActivated,
  getStats,
  stats,
};
