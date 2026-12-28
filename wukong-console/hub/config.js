'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.HUB_DATA_DIR ? path.resolve(process.env.HUB_DATA_DIR) : path.join(ROOT, 'data');
const FILE = process.env.HUB_CONFIG_FILE ? path.resolve(process.env.HUB_CONFIG_FILE) : path.join(DATA_DIR, 'hub.config.json');
const CONSOLE_CFG = process.env.WC_CONFIG_FILE ? path.resolve(process.env.WC_CONFIG_FILE) : path.join(ROOT, 'console.config.json');
const XIAOZHI_CFG = path.join(ROOT, '..', 'xiaozhi-server', 'data', 'config.json');

let cache = null;

function lanIp() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family !== 'IPv4' || net.internal) continue;
      candidates.push({ name, address: net.address });
    }
  }
  const preferred = candidates.find((c) => /^192\.168\./.test(c.address)) || candidates[0];
  return preferred ? preferred.address : '127.0.0.1';
}

function readJson(file) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch { /* ignore */ }
  return {};
}

function seedProviders() {
  const x = readJson(XIAOZHI_CFG);
  const xllm = x.llm || {};
  const xtts = x.tts || {};
  const xasr = x.asr || {};
  return {
    llm: {
      name: 'qwen-main',
      baseUrl: xllm.baseUrl || 'https://maas.qianwenaiapi.com/compatible-mode/v1',
      model: xllm.model || 'qwen4-max',
      apiKey: xllm.apiKey || '',
      temperature: xllm.temperature ?? 0.7,
      maxTokens: xllm.maxTokens || 512,
      timeoutMs: xllm.timeoutMs || 60000,
      enableThinking: !!xllm.enableThinking,
      backups: [],
    },
    tts: {
      name: 'qwen-tts',
      url: xtts.url || 'wss://cn-beijing.maas.qianwenaiapi.com/api-ws/v1/inference',
      model: xtts.model || 'qwen-audio-3.1-tts-plus',
      apiKey: xtts.apiKey || '',
      voice: xtts.voice || 'longanhuan_v3.1',
      sampleRate: xtts.sampleRate || 24000,
      volume: xtts.volume ?? 60,
      rate: xtts.rate || 1,
      instruction: xtts.instruction || '',
      timeoutMs: xtts.timeoutMs || 30000,
      backups: [],
    },
    embedding: {
      name: 'qwen-embedding',
      baseUrl: xllm.baseUrl || 'https://maas.qianwenaiapi.com/compatible-mode/v1',
      model: 'text-embedding-v4',
      apiKey: xllm.apiKey || '',
      enabled: true,
      batchSize: 10,
      timeoutMs: 20000,
    },
    asr: {
      url: xasr.url || 'https://cn-beijing.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation',
      model: xasr.model || 'qwen3-asr-flash',
      apiKey: xasr.apiKey || '',
      language: xasr.language || 'zh',
      timeoutMs: xasr.timeoutMs || 25000,
    },
  };
}

function load() {
  if (cache) return cache;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const consoleCfg = readJson(CONSOLE_CFG);
  let saved = readJson(FILE);
  const ip = lanIp();
  const defaults = {
    host: '0.0.0.0',
    port: 8802,
    token: consoleCfg.hubToken || '',
    adminUrl: 'http://127.0.0.1:8801',
    mediaBase: `http://${ip}:8802`,
    robots: Array.isArray(consoleCfg.robots) && consoleCfg.robots.length
      ? consoleCfg.robots
      : [{ sn: 'EAA000UBT00000000', name: '云班长01', ip: '192.168.1.100', sdkPort: 8800 }],
    providers: seedProviders(),
    routing: {
      topK: 3, minScore: 0, maxInjectChars: 1200, historyTurns: 6, embeddingTimeoutMs: 800,
      vectorMinScore: 0.35, vectorWeight: 0.6, lexicalWeight: 0.4,
    },
    skills: { allowHosts: ['127.0.0.1', 'localhost'], timeoutMs: 8000 },
    cluster: { enabled: true, ttlSec: 8 },
  };
  const providers = defaults.providers;
  if (saved.providers) {
    for (const kind of ['llm', 'tts', 'embedding', 'asr']) {
      providers[kind] = { ...(providers[kind] || {}), ...(saved.providers[kind] || {}) };
    }
  }
  cache = {
    ...defaults,
    ...saved,
    providers,
    routing: { ...defaults.routing, ...(saved.routing || {}) },
    skills: { ...defaults.skills, ...(saved.skills || {}) },
    cluster: { ...defaults.cluster, ...(saved.cluster || {}) },
    robots: (Array.isArray(saved.robots) && saved.robots.length) ? saved.robots : defaults.robots,
    token: saved.token || (consoleCfg.hubToken || ''),
    mediaBase: saved.mediaBase || defaults.mediaBase,
  };
  save();
  return cache;
}

function save() {
  try {
    fs.writeFileSync(FILE, JSON.stringify(cache, null, 2), 'utf8');
  } catch { /* ignore */ }
}

function maskKey(key) {
  const s = String(key || '');
  if (!s) return '';
  return s.length <= 6 ? '******' : `****${s.slice(-4)}`;
}

function masked() {
  const c = load();
  const out = {};
  for (const kind of ['llm', 'tts', 'embedding', 'asr']) {
    const src = c.providers[kind] || {};
    const item = { ...src, apiKey: maskKey(src.apiKey), keySet: !!src.apiKey };
    if (Array.isArray(src.backups)) {
      item.backups = src.backups.map((b) => ({ ...b, apiKey: maskKey(b.apiKey), keySet: !!b.apiKey }));
    }
    out[kind] = item;
  }
  return {
    host: c.host, port: c.port, mediaBase: c.mediaBase, adminUrl: c.adminUrl,
    robots: c.robots, routing: c.routing, skills: c.skills, cluster: c.cluster, providers: out,
  };
}

function mergeProvider(current, incoming) {
  const next = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (key === 'keySet') continue;
    if (key === 'apiKey' && (!value || /^\*+/.test(String(value)))) continue;
    if (key === 'backups' && Array.isArray(value)) {
      next.backups = value.map((b, idx) => {
        const old = (current.backups || []).find((x) => x.name && x.name === b.name) || (current.backups || [])[idx] || {};
        const merged = { ...b };
        if (!b.apiKey || /^\*+/.test(String(b.apiKey))) merged.apiKey = old.apiKey || '';
        return merged;
      });
      continue;
    }
    if (value !== undefined) next[key] = value;
  }
  return next;
}

function updateProviders(patch) {
  const c = load();
  for (const kind of ['llm', 'tts', 'embedding', 'asr']) {
    const incoming = patch && patch[kind];
    if (!incoming || typeof incoming !== 'object') continue;
    c.providers[kind] = mergeProvider(c.providers[kind] || {}, incoming);
  }
  save();
  return masked();
}

function updateRobots(robots) {
  const c = load();
  if (Array.isArray(robots) && robots.length) {
    c.robots = robots.map((r) => ({
      sn: String(r.sn || ''),
      name: String(r.name || r.sn || ''),
      ip: String(r.ip || ''),
      sdkPort: Number(r.sdkPort) || 8800,
    })).filter((r) => r.sn && r.ip);
    save();
  }
  return c.robots;
}

module.exports = { get: load, masked, updateProviders, updateRobots, save, DATA_DIR, lanIp, maskKey };
