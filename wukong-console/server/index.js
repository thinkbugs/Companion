'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const api = require('./api');
const auth = require('./auth');
const hub = require('./hub-client');
const db = require('./db');
const jobScheduler = require('./job-scheduler');
const silence = require('./silence');
const aicontrolSync = require('./aicontrol-sync');
const orchestrationSeed = require('./orchestration-seed');
const openapi = require('./openapi');
const appApi = require('./app-api');
const robotCompat = require('./robot-compat');
const robotRealtime = require('./robot-realtime');
const releases = require('./releases');
const mcp = require('./mcp');
const mediaLibrary = require('./media-library');
const mediaSync = require('./media-sync');
const scenePresets = require('./scene-presets');
const skillPresets = require('./skill-presets');
const skillMarket = require('./skill-market');
const contentCategories = require('./content-categories');
const catalog = require('./catalog');
const pkg = require('../package.json');

process.env.XIAOZHI_DATA_DIR = process.env.XIAOZHI_DATA_DIR || path.join(config.DATA_DIR, 'runtime');
const xzConfig = require('./xiaozhi/config');
const xzOta = require('./xiaozhi/ota');
const xzAdmin = require('./xiaozhi/admin');
const { attachWs } = require('./xiaozhi/ws-server');

const wcCfg = config.get();
const COMPANION_MODE = wcCfg.controlMode === 'companion';
const xzCfg = xzConfig.get();
if (!wcCfg.aicontrolToken && xzCfg.admin && xzCfg.admin.token) {
  config.update({ aicontrolToken: xzCfg.admin.token });
} else if (wcCfg.aicontrolToken && xzCfg.admin && xzCfg.admin.token !== wcCfg.aicontrolToken) {
  xzConfig.update({ admin: { token: wcCfg.aicontrolToken } });
}
if (COMPANION_MODE) {
  try { db.run("UPDATE devices SET deleted = 1 WHERE protocol = 'aicontrol'"); } catch { /* ignore */ }
}

const DIST = path.join(__dirname, '..', 'web', 'dist');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "img-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    "connect-src 'self'",
    "media-src 'self' blob:",
    "font-src 'self' data:",
  ].join('; '));
}

function sendFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': path.basename(file) === 'index.html' ? 'no-store' : 'public, max-age=3600',
    });
    res.end(data);
  });
}

function placeholder(res) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8"><title>云班长后台管理中心</title>
<body style="font:15px/1.6 system-ui;padding:40px;background:#0f1a17;color:#e8efe9">
<h2>后台前端尚未构建</h2>
<p>请在 <code>wukong-console/web</code> 执行 <code>npm install &amp;&amp; npm run build</code>，或在开发态执行 <code>npm run dev</code>（5173 端口）。</p>
<p>API 已可用：<code>/api/health</code>、<code>/api/auth/login</code>。</p>
</body>`);
}

function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  securityHeaders(res);
  let url;
  try { url = new URL(req.url, 'http://local'); } catch { res.writeHead(400); res.end('bad request'); return; }
  const pathname = url.pathname;

  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, version: pkg.version }));
    return;
  }

  if (!COMPANION_MODE && (pathname === '/xiaozhi/ota' || pathname === '/xiaozhi/ota/' || pathname === '/ota' || pathname === '/ota/')) {
    let body = Buffer.alloc(0);
    if (req.method === 'POST' || req.method === 'PUT') body = await readRawBody(req, 1024 * 1024).catch(() => Buffer.alloc(0));
    xzOta.handleOta(req, res, body);
    return;
  }
  if (!COMPANION_MODE && (pathname === '/xiaozhi/ota/activate' || pathname === '/ota/activate')) {
    xzOta.handleActivate(req, res);
    return;
  }
  if (!COMPANION_MODE && pathname.startsWith('/firmware/')) {
    xzOta.handleFirmwareDownload(req, res, decodeURIComponent(pathname.slice('/firmware/'.length)));
    return;
  }
  if (pathname === '/admin' || pathname === '/admin/') {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  if (!COMPANION_MODE && pathname.startsWith('/admin/api/')) {
    try { await xzAdmin.handle(req, res, pathname); } catch (e) {
      if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: e.message })); }
    }
    return;
  }

  if (pathname === '/api/events') {
    const session = auth.currentSession(req);
    if (!session) { res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: '未登录' })); return; }
    await hub.streamEvents(req, res);
    return;
  }

  if (pathname === '/robot/v1/update/manifest') {
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0];
    const host = req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${config.get().port}`;
    const m = releases.manifest({
      sn: String(url.searchParams.get('sn') || ''),
      channel: String(url.searchParams.get('channel') || 'stable'),
      baseUrl: `${proto}://${host}`,
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(m));
    return;
  }
  if (pathname.startsWith('/robot/v1/update/apk/')) {
    const f = releases.file(decodeURIComponent(pathname.slice('/robot/v1/update/apk/'.length)));
    if (!f) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': f.size, 'Cache-Control': 'no-store',
      'X-APK-SHA256': f.sha256,
    });
    fs.createReadStream(f.path).pipe(res);
    return;
  }

  if (pathname === '/mcp') {
    await mcp.handle(req, res);
    return;
  }

  if (pathname.startsWith('/robot/v1/')) {
    await robotCompat.handle(req, res, url);
    return;
  }

  if (pathname.startsWith('/openapi/')) {
    await openapi.handle(req, res, url);
    return;
  }

  if (pathname.startsWith('/api/app/')) {
    await appApi.handle(req, res, url);
    return;
  }

  if (pathname.startsWith('/api/')) {
    try {
      await api.handle(req, res, url);
    } catch (e) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: e.message }));
      }
    }
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405); res.end('method not allowed'); return;
  }

  if (!fs.existsSync(path.join(DIST, 'index.html'))) { placeholder(res); return; }

  const safePath = path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  const file = path.join(DIST, safePath === '/' ? 'index.html' : safePath);
  if (!file.startsWith(DIST)) { res.writeHead(403); res.end('forbidden'); return; }
  if (fs.existsSync(file) && fs.statSync(file).isFile()) { sendFile(res, file); return; }
  sendFile(res, path.join(DIST, 'index.html'));
});

server.on('connection', (socket) => { socket.on('error', () => { /* avoid process crash on client reset */ }); });
server.on('clientError', (err, socket) => { try { socket.destroy(); } catch { /* ignore */ } });

const xzWs = COMPANION_MODE ? { close() {} } : attachWs(server);
const realtimeWss = COMPANION_MODE ? robotRealtime.attach(server) : null;

let xzUdp = null;
let xzBroker = null;

async function startXzTransports() {
  const cfg = xzConfig.get();
  if (!cfg.transports || !cfg.transports.mqtt) return;
  const { UdpAudio } = require('./xiaozhi/udp-audio');
  const { MqttBroker } = require('./xiaozhi/mqtt-broker');
  const { Session } = require('./xiaozhi/session');
  xzUdp = new UdpAudio(cfg.server.udpPort);
  xzBroker = new MqttBroker({ port: cfg.server.mqttPort });
  xzBroker.onHello = (conn, hello) => {
    const c = xzConfig.get();
    if (conn.session) {
      const old = conn.session;
      conn.setSession(null);
      try { old.dispose('hello-restart'); } catch { /* ignore */ }
    }
    xzUdp.dropByMac(conn.mac);
    const probeRequested = !!(hello.features && hello.features.udp_probe === true);
    const channel = xzUdp.createChannel({ mac: conn.mac, probe: probeRequested });
    const transport = {
      sendJson(obj) { conn.publishObject(obj); },
      sendAudio(opus) { xzUdp.sendAudio(channel, opus); },
      close() {
        xzUdp.dropChannel(channel);
        if (conn.session) {
          const s = conn.session;
          conn.setSession(null);
          if (s && !s.disposed) { try { s.dispose('transport-close'); } catch { /* ignore */ } }
        }
      },
    };
    const session = new Session({
      mac: conn.mac, clientId: conn.clientId, transportName: 'mqtt', transport,
      frameMs: hello.audio_params && hello.audio_params.frame_duration,
    });
    channel.session = session;
    conn.setSession(session);
    const reply = {
      type: 'hello', version: 3, session_id: session.sessionId, transport: 'udp',
      audio_params: { format: 'opus', sample_rate: 16000, channels: 1, frame_duration: 60 },
      udp: { server: xzOta.publicHost(), port: c.server.udpPort, encryption: 'aes-128-ctr', key: channel.keyHex, nonce: channel.nonceHex },
    };
    if (probeRequested) reply.features = { udp_probe: true };
    conn.publishObject(reply);
    session.start();
  };
  await xzUdp.start((channel, opus) => {
    if (channel.session && !channel.session.disposed) channel.session.handleAudio(opus);
  }).catch((e) => console.error('AIControl UDP 启动失败:', e.message));
  await xzBroker.start().catch((e) => console.error('AIControl MQTT 启动失败:', e.message));
  xzBroker.startSweeper();
  console.log(`  AIControl MQTT/UDP : 1883 / ${cfg.server.udpPort}`);
}

function cleanupSessions() {
  try {
    const n = db.run('DELETE FROM admin_sessions WHERE expires_at < ?', Date.now()).changes;
    if (n) console.log(`清理过期会话 ${n} 个`);
  } catch { /* ignore */ }
}
cleanupSessions();
setInterval(cleanupSessions, 30 * 60 * 1000).unref();

async function initialSync(attempt = 1) {
  try {
    const snapshot = api.buildSnapshot();
    const r = await hub.pushConfig(snapshot);
    if (r.ok) {
      console.log(`已向数据面推送配置快照 v${snapshot.version}（设备 ${snapshot.devices.length}，资料 ${snapshot.kb.length}）`);
      return;
    }
    throw new Error(r.data && r.data.error ? r.data.error : `HTTP ${r.status}`);
  } catch (e) {
    if (attempt < 12) {
      setTimeout(() => initialSync(attempt + 1), 5000);
    } else {
      console.log(`配置快照推送失败（数据面未启动）：${e.message}`);
    }
  }
}

const cfg = config.get();
try {
  if (!db.get('SELECT COUNT(*) AS c FROM orchestrations').c) orchestrationSeed.importPresets('system');
  if (!db.get('SELECT COUNT(*) AS c FROM expressions').c) mediaLibrary.importExpressions('system');
  if (!db.kvGet('mig:scene_presets_v1', false)) {
    const r = scenePresets.importPresets('system');
    db.kvSet('mig:scene_presets_v1', true);
    console.log(`场景预设已导入：新增 ${r.created}，更新 ${r.updated}`);
  }
  if (!db.kvGet('mig:skill_presets_v1', false)) {
    const r = skillPresets.importPresets('system');
    db.kvSet('mig:skill_presets_v1', true);
    console.log(`工作技能预设已导入：新增 ${r.created}，更新 ${r.updated}`);
  }
  if (!db.kvGet('mig:orch_presets_v2', false)) {
    const r = orchestrationSeed.importPresets('system');
    db.kvSet('mig:orch_presets_v2', true);
    console.log(`能力编排预设已补充：新增 ${r.inserted}，已存在 ${r.skipped}`);
  }
  contentCategories.ensureAll();
  skillPresets.ensureWeatherSkill();
  skillPresets.ensureCallContactSkill();
  skillPresets.ensureVisionSkills();
  skillPresets.ensureMoveSkill();
  skillMarket.syncCatalog();
  mcp.seedDefaults();
} catch { /* ignore seed errors */ }
const NO_HUB_SYNC = process.env.WC_DISABLE_HUB_SYNC === '1';
server.listen(cfg.port, cfg.host, () => {
  console.log('');
  console.log(`  云班长后台管理中心 v${pkg.version}`);
  console.log('  ----------------------------------------');
  console.log(`  管理台 : http://127.0.0.1:${cfg.port}/`);
  if (COMPANION_MODE) console.log('  AIControl: 已禁用（Companion 模式）');
  else console.log(`  OTA    : http://127.0.0.1:${cfg.port}/xiaozhi/ota/`);
  console.log(`  Hub    : ${cfg.hubUrl}`);
  console.log(`  数据库 : ${db.DB_PATH}`);
  console.log(`  Hub 令牌: ${cfg.hubToken}`);
  console.log('');
  try {
    const init = jobScheduler.initShifts(Date.now());
    if (init.updated.length || init.errors.length) {
      console.log(`  岗位班次: 初始化 ${init.updated.length} 条，错误 ${init.errors.length} 条`);
    }
    jobScheduler.start(15000);
  } catch (e) {
    console.log(`  岗位班次调度器启动失败：${e.message}`);
  }
  if (!COMPANION_MODE) startXzTransports().catch((e) => console.error('AIControl 附加通道启动失败:', e.message));
  if (!NO_HUB_SYNC) {
    setTimeout(() => catalog.syncCompanion().catch((e) => console.log(`目录同步跳过：${e.message}`)), 3000);
  }
  if (!NO_HUB_SYNC) {
    if (!COMPANION_MODE && process.env.WC_DISABLE_AICONTROL_SYNC !== '1') aicontrolSync.start(20000);
  setTimeout(() => initialSync(), 800);
    setInterval(async () => {
      try {
        await hub.pushConfig(api.buildSnapshot());
      } catch { /* hub offline: next tick retries */ }
      try {
        await mediaSync.retryMusicIndex();
      } catch { /* robot offline: next tick retries */ }
    }, 10 * 60 * 1000).unref();
  }
  setTimeout(() => mediaSync.ensureMusicIndex().catch((e) => console.log(`歌名索引同步跳过：${e.message}`)), 5000);
  setInterval(() => mediaSync.retryMusicIndex().catch((e) => console.log(`歌名索引重试失败：${e.message}`)), 60 * 1000).unref();
  setInterval(() => {
    try {
      const r = silence.check();
      if (r.triggered.length) console.log(`静默联动触发 ${r.triggered.length} 条（检查 ${r.checked} 台）`);
    } catch (e) {
      console.log(`静默检查失败：${e.message}`);
    }
  }, 60 * 1000).unref();
});

function shutdown() {
  try { jobScheduler.stop(); } catch { /* ignore */ }
  try { xzBroker && xzBroker.close(); } catch { /* ignore */ }
  try { xzUdp && xzUdp.close(); } catch { /* ignore */ }
  try { xzWs.close(); } catch { /* ignore */ }
  try { if (realtimeWss) realtimeWss.close(); } catch { /* ignore */ }
  // Upgraded realtime sockets keep close() pending; bound shutdown for deploys
  try {
    if (realtimeWss) for (const ws of realtimeWss.clients) { try { ws.terminate(); } catch { /* ignore */ } }
  } catch { /* ignore */ }
  try { server.closeAllConnections(); } catch { /* ignore */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
