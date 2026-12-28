import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.env.WC_ROOT || '/www/wwwroot/yunbanzhang';
const CFG_FILE = process.env.WC_CONFIG_FILE || `${ROOT}/console.config.json`;
const DB_FILE = process.env.WC_DB_PATH || `${ROOT}/data/console.db`;
const out = { at: new Date().toISOString(), ok: false, checks: {}, notes: [] };

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

async function getJson(url, timeout = 4000, headers = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { ok: r.ok, status: r.status, data };
  } catch (e) {
    return { ok: false, status: 0, error: e.name === 'AbortError' ? 'timeout' : e.message };
  } finally {
    clearTimeout(timer);
  }
}

const cfg = readJson(CFG_FILE, {});
const server = await getJson('http://127.0.0.1:8801/api/health', 4000);
out.checks.server = { ok: !!(server.ok && server.data), status: server.status, error: server.error || '' };

const hub = await getJson('http://127.0.0.1:8802/health', 4000);
out.checks.hub = { ok: !!hub.ok, status: hub.status, error: hub.error || '' };

let visionEndpoint = process.env.VISION_ENDPOINT || '';
let modelRow = null;
try {
  const db = new DatabaseSync(DB_FILE);
  const v = db.prepare("SELECT value FROM settings WHERE key='vision'").get();
  if (v && v.value) {
    try { const parsed = JSON.parse(v.value); if (parsed.endpoint) visionEndpoint = parsed.endpoint; } catch { /* ignore */ }
  }
  modelRow = db.prepare("SELECT name, version, endpoint, status FROM vision_models WHERE name='yolov8n'").get() || null;
} catch (e) {
  out.notes.push(`读取数据库失败：${e.message}`);
}
if (!visionEndpoint) visionEndpoint = 'http://127.0.0.1:8090';
const vision = await getJson(`${visionEndpoint.replace(/\/+$/, '')}/health`, 3000);
out.checks.vision = {
  ok: !!(vision.ok && vision.data && vision.data.ok),
  endpoint: visionEndpoint,
  status: (vision.data && vision.data.status) || '',
  modelReady: !!(vision.data && vision.data.modelReady),
  modelPresent: !!(vision.data && vision.data.modelPresent),
  error: vision.error || ((vision.data && vision.data.modelError) || ''),
  modelRow,
};

let deviceIp = '';
let deviceSn = '';
try {
  const db = new DatabaseSync(DB_FILE);
  const d = db.prepare("SELECT sn, ip FROM devices WHERE deleted=0 ORDER BY id LIMIT 1").get();
  if (d) { deviceSn = d.sn; deviceIp = d.ip || ''; }
} catch { /* ignore */ }
if (!deviceIp && cfg.robots && cfg.robots[0]) deviceIp = cfg.robots[0].ip || '';
const port = Number(cfg.companionPort) || 8081;
const token = cfg.companionToken || '';
const base = `http://${deviceIp || '127.0.0.1'}:${port}`;
const healthUrl = new URL('/api/health', base);
if (token) healthUrl.searchParams.set('t', token);
const companionHealth = await getJson(healthUrl.toString(), 5000);
const statusUrl = new URL('/api/status', base);
if (token) statusUrl.searchParams.set('t', token);
const companionStatus = await getJson(statusUrl.toString(), 4000);
const ch = companionHealth.data || {};
const cs = companionStatus.data || {};
out.checks.companion = {
  ok: !!(companionHealth.ok && ch.ok !== false),
  target: `${deviceIp || '127.0.0.1'}:${port}`,
  sn: deviceSn,
  error: companionHealth.error || ch.error || ch.message || '',
  charging: ch.charging,
  battery: ch.battery,
  motionAllowed: ch.motionAllowed,
  privacy: ch.privacy,
  voicePaused: ch.voicePaused,
  versionName: cs.versionName || ch.versionName || '',
  versionCode: cs.versionCode || ch.versionCode || 0,
  frameEndpoint: 'requires Companion >= 0.9.137 (/api/vision/frame)',
};
if (server.ok) {
  const st = await getJson('http://127.0.0.1:8802/devices', 5000, cfg.hubToken ? { 'x-hub-token': cfg.hubToken } : {}).catch(() => null);
  if (st && st.data && Array.isArray(st.data.devices)) {
    const d = st.data.devices.find((x) => x.sn === deviceSn) || st.data.devices[0];
    if (d) {
      out.checks.hubDevice = {
        sn: d.sn, online: !!d.online, companionOnline: !!d.companionOnline, sdkOnline: !!d.sdkOnline,
        battery: d.battery, charging: !!d.charging,
      };
      out.notes.push('Companion 模式 sdkOnline=0 属正常；以 companionOnline/8081 健康为准');
    }
  }
}

if (!out.checks.vision.ok) out.notes.push('视觉不可用：检查 yunbanzhang-vision.service 与 settings.vision.endpoint');
if (!out.checks.vision.modelReady && out.checks.vision.status === 'loading') out.notes.push('视觉模型后台加载中，稍后重试');
if (!out.checks.companion.ok) out.notes.push('Companion 8081 不可达：检查公网 127.0.0.1:8081 反向隧道（frp/ssh -R）');
if (out.checks.companion.ok && Number(out.checks.companion.versionCode || 0) && Number(out.checks.companion.versionCode) < 137) {
  out.notes.push('Companion 版本可能不含 /api/vision/frame；see 将返回 vision_frame_endpoint_missing');
}
out.ok = !!(out.checks.server.ok && out.checks.hub.ok && out.checks.vision.ok && out.checks.companion.ok);
console.log(JSON.stringify(out, null, 2));
process.exit(out.ok ? 0 : 1);
