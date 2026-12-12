'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const FILE = process.env.WC_CONFIG_FILE ? path.resolve(process.env.WC_CONFIG_FILE) : path.join(ROOT, 'console.config.json');
const DATA_DIR = process.env.WC_DATA_DIR ? path.resolve(process.env.WC_DATA_DIR) : path.join(ROOT, 'data');

const DEFAULTS = {
  host: process.env.WC_HOST || '0.0.0.0',
  port: Number(process.env.WC_PORT) || 8801,
  hubUrl: 'http://127.0.0.1:8802',
  hubToken: '',
  aicontrolUrl: 'http://127.0.0.1:8801',
  aicontrolToken: '',
  controlMode: 'aicontrol',
  companionPort: 8081,
  companionToken: '',
  sessionTtlHours: 12,
  admin: { username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' },
  org: { name: '示例服务站' },
  mediaBase: '',
  robots: [
    { sn: 'EAA000UBT00000000', name: '示例机器人', ip: '192.168.1.100', sdkPort: 8800 },
  ],
};

let cache = null;

function load() {
  if (cache) return cache;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let cfg = {};
  try {
    if (fs.existsSync(FILE)) cfg = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {};
  } catch {
    cfg = {};
  }
  if (!cfg.hubToken) cfg.hubToken = 'wc-hub-' + crypto.randomBytes(16).toString('hex');
  if (!cfg.aicontrolToken) {
    try {
      const x = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'runtime', 'config.json'), 'utf8'));
      if (x && x.admin && x.admin.token) cfg.aicontrolToken = String(x.admin.token);
    } catch { /* ignore */ }
  }
  const merged = { ...DEFAULTS, ...cfg, admin: { ...DEFAULTS.admin, ...(cfg.admin || {}) } };
  if (!merged.aicontrolUrl || /:8002\/?$/.test(String(merged.aicontrolUrl))) {
    merged.aicontrolUrl = `http://127.0.0.1:${merged.port}`;
  }
  if (!Array.isArray(merged.robots) || !merged.robots.length) merged.robots = DEFAULTS.robots;
  cache = merged;
  save();
  return cache;
}

function save() {
  try {
    fs.writeFileSync(FILE, JSON.stringify(cache, null, 2), 'utf8');
  } catch { /* ignore */ }
}

function get() {
  return load();
}

function update(patch) {
  const cfg = load();
  if (patch && typeof patch === 'object') {
    for (const key of ['host', 'port', 'hubUrl', 'hubToken', 'aicontrolUrl', 'aicontrolToken', 'controlMode', 'companionPort', 'companionToken', 'sessionTtlHours', 'mediaBase', 'robots']) {
      if (patch[key] !== undefined) cfg[key] = patch[key];
    }
  }
  save();
  return cfg;
}

module.exports = { get, update, DATA_DIR, ROOT, FILE };
