#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = (() => {
  const argv = process.argv.slice(2);
  const idx = argv.indexOf('--out');
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  const eq = argv.find((a) => a.startsWith('--out='));
  return eq ? eq.slice(6) : '';
})();
const report = {
  ok: false, status: 'FAIL', generatedAt: new Date().toISOString(),
  feature: '4.41 YOLO 视觉接入机器人对话：设备 vision/detect + 内部 see/find + Hub 聊天/提示词 + 上传帧兜底',
  mode: 'isolated server + isolated Hub + mock OpenAI-compatible LLM + mock Companion + mock Vision /detect; no real robot/phone/LLM',
  checks: {}, deviceApi: {}, internalVision: {}, uploadFallback: {}, chat: {}, cleanup: {}, apiContract: {},
  limitations: [
    '隔离测试使用 mock Companion /api/vision/frame 与 mock vision /detect，不调用真实机器人摄像头或公网 8090 ORT 服务。',
    '公网取帧路径：服务端优先直连 Companion /api/vision/frame；若公网服务器无法直达机器人 LAN，则由 Companion/App 调 POST /robot/v1/devices/:sn/vision/detect 上传当前帧（内存缓存 30s，仅用于兜底，不落盘），Hub see/find 自动复用最近上传帧。',
    'COCO 80 类不含手机支架；find 对模型类别外目标返回 supported=false 并说明无法确认，需采集数据训练自定义模型或接入 VLM；现有自定义模型上传/切换未改动。',
    '实时语音通过 server/agent-tools.js 直接接入同一 see/find/seeForChat，并加提示词规则；其音频流无文本后处理兜底。',
    '仅修改 wukong-console，未公网部署，未改 App/小程序/P0_TODO。',
  ],
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
function readReqBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try { resolve(text ? JSON.parse(text) : {}); } catch { resolve({ raw: text }); }
    });
  });
}
function jsonResponse(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function startHttp(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try { await handler(req, res); } catch (e) { try { jsonResponse(res, 500, { ok: false, error: e.message }); } catch { /* ignore */ } }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}
function closeHttp(s) {
  return new Promise((resolve) => { if (!s) return resolve(); try { s.closeAllConnections && s.closeAllConnections(); } catch { /* ignore */ } s.close(() => resolve()); setTimeout(resolve, 800).unref(); });
}
async function api(port, method, pathname, body, auth = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth.cookie) headers.Cookie = auth.cookie;
  if (auth.csrf && !['GET', 'HEAD'].includes(method)) headers['x-csrf-token'] = auth.csrf;
  if (auth.apiKey) headers['x-api-key'] = auth.apiKey;
  if (auth.hubToken) headers['x-hub-token'] = auth.hubToken;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(25000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data, text };
}
async function loginAdmin(port, user) {
  const raw = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user.username, password: user.password }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await raw.json().catch(() => null);
  if (raw.status !== 200 || !data) throw new Error(`admin login failed HTTP ${raw.status}`);
  const m = /wc_sid=([^;]+)/.exec(raw.headers.get('set-cookie') || '');
  if (!m) throw new Error('admin login missing cookie');
  return { cookie: `wc_sid=${m[1]}`, csrf: data.csrf };
}
async function waitHttp(url, child, logs) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`child exited code=${child.exitCode}: ${logs.join('').slice(-1200)}`);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1200) });
      if (r.ok) return await r.json().catch(() => ({}));
    } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error(`health timeout ${url}: ${logs.join('').slice(-1200)}`);
}
async function stopChild(child) {
  if (!child || child.exitCode !== null) return true;
  const exited = new Promise((resolve) => child.once('exit', () => resolve(true)));
  try { child.kill('SIGTERM'); } catch { /* ignore */ }
  const done = await Promise.race([exited, sleep(3000).then(() => false)]);
  if (!done && child.exitCode === null) { try { child.kill('SIGKILL'); } catch { /* ignore */ } await Promise.race([exited, sleep(1500)]); }
  return child.exitCode !== null || child.killed;
}
function parseHubSse(text) {
  const deltas = [];
  let done = null;
  let event = '';
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line) continue;
    if (line.startsWith('event:')) { event = line.slice(6).trim(); continue; }
    if (line.startsWith('data:')) {
      let data = null;
      try { data = JSON.parse(line.slice(5).trim()); } catch { data = null; }
      if (event === 'delta') deltas.push(data && data.text || '');
      else if (event === 'done') done = data;
      event = '';
    }
  }
  return { deltas, done };
}

const pngHeader = (() => {
  const b = Buffer.alloc(96, 0);
  b[0] = 0x89; b[1] = 0x50; b[2] = 0x4e; b[3] = 0x47; b[4] = 0x0d; b[5] = 0x0a; b[6] = 0x1a; b[7] = 0x0a;
  b.writeUInt32BE(640, 16);
  b.writeUInt32BE(480, 20);
  return b;
})();
const imageBase64 = pngHeader.toString('base64');

let visionStub = null, companionStub = null, llmStub = null, server = null, hub = null, tmpDir = '';
let visionMode = 'objects';
let companionFrameOk = true;
let companionPrivacy = false;
let visionDetectCalls = 0;
const llmRequests = [];
const serverLogs = [], hubLogs = [];
let devKeyId = 0;

try {
  visionStub = await startHttp(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/health') { jsonResponse(res, 200, { ok: true, status: 'ready', ready: true, modelReady: true }); return; }
    if (u.pathname === '/detect' && req.method === 'POST') {
      const b = await readReqBody(req);
      visionDetectCalls += 1;
      const labels = Array.isArray(b.labels) ? b.labels : [];
      const base = visionMode === 'empty' ? [] : [
        { label: 'keyboard', conf: 0.807, bbox: [380, 100, 460, 220], center: [420, 160] },
        { label: 'cup', conf: 0.406, bbox: [300, 200, 340, 260], center: [320, 230] },
      ];
      const dets = labels.length ? base.filter((d) => labels.includes(d.label)) : base;
      jsonResponse(res, 200, { ok: true, ts: 1797663000000 + visionDetectCalls, model: '/stub/yolov8n.onnx', classesSource: 'coco80_classes.json', detections: dets });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: 'vision stub no route' });
  });

  companionStub = await startHttp(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/api/health') { jsonResponse(res, 200, { ok: true, privacy: companionPrivacy, battery: 80, charging: false }); return; }
    if (u.pathname === '/api/sensor') { jsonResponse(res, 200, { ok: true, irMm: 850, posture: 'standing' }); return; }
    if (u.pathname === '/api/vision/frame') {
      if (!companionFrameOk) { jsonResponse(res, 500, { ok: false, error: 'camera busy' }); return; }
      res.writeHead(200, { 'Content-Type': 'image/png', 'x-frame-id': 'stub-frame-1', 'x-ts': String(Date.now()), 'x-width': '640', 'x-height': '480' });
      res.end(pngHeader);
      return;
    }
    jsonResponse(res, 404, { ok: false, error: 'companion stub no route' });
  });

  llmStub = await startHttp(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (!u.pathname.endsWith('/chat/completions') || req.method !== 'POST') { jsonResponse(res, 404, { error: 'not found' }); return; }
    const body = await readReqBody(req);
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user') || { content: '' };
    const query = String(lastUser.content || '');
    const toolMsgs = msgs.filter((m) => m.role === 'tool');
    const hasToolResult = toolMsgs.length > 0;
    const toolNames = (body.tools || []).map((t) => t.function && t.function.name).filter(Boolean);
    llmRequests.push({ at: Date.now(), query, toolNames, hasToolResult, system: String((msgs[0] && msgs[0].content) || ''), toolResults: toolMsgs.map((m) => String(m.content || '')) });
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const writeData = (obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { /* ignore */ } };
    const delta = (text) => writeData({ choices: [{ delta: { content: text } }] });
    const finish = () => { try { res.end('data: [DONE]\n\n'); } catch { /* ignore */ } };
    const toolCall = (name, args) => writeData({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${name}_${Date.now()}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
    try {
      if (query.includes('帮我看看前面')) {
        if (!hasToolResult && toolNames.includes('see')) { await sleep(20); toolCall('see', {}); finish(); return; }
        await sleep(20); delta('前面有键盘和杯子。'); await sleep(20); delta('键盘偏右约 9°，红外距离约 850mm。'); finish(); return;
      }
      if (query.includes('前面有什么')) {
        if (!hasToolResult && toolNames.includes('see')) { await sleep(20); toolCall('see', {}); finish(); return; }
        await sleep(20); delta('我看到前面有一台电视。'); finish(); return;
      }
      if (query.includes('手机支架')) {
        if (!hasToolResult && toolNames.includes('find')) { await sleep(20); toolCall('find', { target: '手机支架' }); finish(); return; }
        await sleep(20); delta('能看见，手机支架就在前面。'); finish(); return;
      }
      if (query.includes('前面有没有键盘')) {
        if (!hasToolResult && toolNames.includes('find')) { await sleep(20); toolCall('find', { target: '键盘' }); finish(); return; }
        await sleep(20); delta('能看到，键盘在偏右约 9°。'); finish(); return;
      }
      await sleep(20); delta('好的。'); finish();
    } catch { try { res.end(); } catch { /* ignore */ } }
  });

  const serverPort = await freePort();
  const hubPort = await freePort();
  const hubToken = 'vision-chat-test-hub-token';
  const sn = 'VISIONCHATSN1';
  const admin = { username: 'admin', password: 'VisionChat@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-vision-chat-'));
  const srvCfgPath = path.join(tmpDir, 'server.config.json');
  const hubCfgPath = path.join(tmpDir, 'hub.config.json');
  fs.writeFileSync(srvCfgPath, JSON.stringify({
    host: '127.0.0.1', port: serverPort,
    hubUrl: `http://127.0.0.1:${hubPort}`, hubToken,
    aicontrolUrl: `http://127.0.0.1:${serverPort}`, controlMode: 'companion',
    companionPort: companionStub.port, companionToken: '', sessionTtlHours: 1, admin,
    robots: [{ sn, name: '视觉聊天测试设备', ip: '127.0.0.1', sdkPort: 1 }],
  }, null, 2), 'utf8');
  fs.writeFileSync(hubCfgPath, JSON.stringify({
    host: '127.0.0.1', port: hubPort, token: hubToken, adminUrl: `http://127.0.0.1:${serverPort}`, mediaBase: '',
    robots: [{ sn, name: '视觉聊天测试设备', ip: '127.0.0.1', sdkPort: 1 }],
    providers: {
      llm: { name: 'stub', baseUrl: `http://127.0.0.1:${llmStub.port}/v1`, model: 'stub-model', apiKey: 'stub-key', temperature: 0, maxTokens: 256, timeoutMs: 10000, backups: [] },
      tts: { name: 'stub-tts', url: 'http://127.0.0.1:1', model: 'stub', apiKey: '', voice: 'stub', timeoutMs: 1000 },
      embedding: { name: 'stub-embed', baseUrl: `http://127.0.0.1:${llmStub.port}/v1`, model: 'stub-embed', apiKey: '', enabled: false, timeoutMs: 1000 },
      asr: { name: 'stub-asr', url: 'http://127.0.0.1:1', model: 'stub', apiKey: '', timeoutMs: 1000 },
    },
    routing: { topK: 1, minScore: 0, maxInjectChars: 200, historyTurns: 6, vectorMinScore: 0.35, vectorWeight: 0.6, lexicalWeight: 0.4 },
    skills: { allowHosts: ['127.0.0.1'], timeoutMs: 5000 },
    cluster: { enabled: false },
  }, null, 2), 'utf8');
  hub = spawn(process.execPath, [path.join(root, 'hub', 'index.js')], {
    cwd: root, env: { ...process.env, HUB_DATA_DIR: path.join(tmpDir, 'hubdata'), HUB_CONFIG_FILE: hubCfgPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  hub.stdout.on('data', (c) => { hubLogs.push(String(c)); if (hubLogs.length > 200) hubLogs.shift(); });
  hub.stderr.on('data', (c) => { hubLogs.push(String(c)); if (hubLogs.length > 200) hubLogs.shift(); });
  await waitHttp(`http://127.0.0.1:${hubPort}/health`, hub, hubLogs);
  server = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: {
      ...process.env, WC_DATA_DIR: path.join(tmpDir, 'serverdata'), WC_CONFIG_FILE: srvCfgPath,
      WC_DISABLE_HUB_SYNC: '1', WC_DISABLE_AICONTROL_SYNC: '1',
      VISION_UPLOAD_CACHE_MS: '2500',
      WC_PORT: String(serverPort), WC_HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (c) => { serverLogs.push(String(c)); if (serverLogs.length > 200) serverLogs.shift(); });
  server.stderr.on('data', (c) => { serverLogs.push(String(c)); if (serverLogs.length > 200) serverLogs.shift(); });
  await waitHttp(`http://127.0.0.1:${serverPort}/api/health`, server, serverLogs);
  const auth = await loginAdmin(serverPort, admin);
  report.isolated = { serverPort, hubPort, visionPort: visionStub.port, companionPort: companionStub.port, llmPort: llmStub.port, dataDir: path.basename(tmpDir) };
  report.checks.setup = true;

  const setVision = await api(serverPort, 'POST', '/api/vision/settings', {
    endpoint: `http://127.0.0.1:${visionStub.port}`, conf: 0.35, labels: [],
    hfovDeg: 60, cameraWidth: 640, cameraHeight: 480, focalLengthPx: 0,
  }, auth);
  expect(setVision.status === 200 && setVision.data.ok, `set vision=${setVision.status} ${JSON.stringify(setVision.data).slice(0, 200)}`);

  // ---------- device API vision/detect ----------
  const keyResp = await api(serverPort, 'POST', '/api/api-keys', { name: 'vision-chat-device-key', scopes: ['devices:read', 'events:write'] }, auth);
  expect(keyResp.status === 200 && keyResp.data && keyResp.data.secret, `api key=${keyResp.status}`);
  const devKey = keyResp.data.secret;
  devKeyId = Number(keyResp.data.id);
  const detectPath = `/robot/v1/devices/${encodeURIComponent(sn)}/vision/detect`;
  const noAuth = await api(serverPort, 'POST', detectPath, { imageBase64 });
  expect(noAuth.status === 401, `vision detect no auth=${noAuth.status}`);
  const badB64 = await api(serverPort, 'POST', detectPath, { imageBase64: 'not base64!!!' }, { apiKey: devKey });
  expect(badB64.status === 400 && badB64.data.code === 'invalid_image_base64' && /[\u4e00-\u9fa5]/.test(badB64.data.error || ''), `bad b64=${badB64.status} ${JSON.stringify(badB64.data)}`);
  const bigB64 = Buffer.alloc(2 * 1024 * 1024 + 1, 1).toString('base64');
  const tooBig = await api(serverPort, 'POST', detectPath, { imageBase64: bigB64 }, { apiKey: devKey });
  expect(tooBig.status === 413 && tooBig.data.code === 'image_too_large' && /2MB/.test(tooBig.data.error || ''), `too big=${tooBig.status} ${JSON.stringify(tooBig.data)}`);
  const badConf = await api(serverPort, 'POST', detectPath, { imageBase64, conf: 0.99 }, { apiKey: devKey });
  expect(badConf.status === 400 && badConf.data.code === 'invalid_conf', `bad conf=${badConf.status}`);
  const badLabels = await api(serverPort, 'POST', detectPath, { imageBase64, labels: 'keyboard' }, { apiKey: devKey });
  expect(badLabels.status === 400 && badLabels.data.code === 'invalid_labels', `bad labels=${badLabels.status}`);
  companionPrivacy = true;
  const privacyBlock = await api(serverPort, 'POST', detectPath, { imageBase64 }, { apiKey: devKey });
  expect(privacyBlock.status === 403 && privacyBlock.data.code === 'privacy_mode' && /隐私模式/.test(privacyBlock.data.error || ''), `privacy block=${privacyBlock.status} ${JSON.stringify(privacyBlock.data)}`);
  companionPrivacy = false;
  const detect1 = await api(serverPort, 'POST', detectPath, { imageBase64, conf: 0.35 }, { apiKey: devKey });
  expect(detect1.status === 200 && detect1.data.ok === true && detect1.data.ts > 0 && Array.isArray(detect1.data.detections) && detect1.data.detections.length === 2 && detect1.data.classesSource && detect1.data.model && detect1.data.data && detect1.data.data.detections.length === 2, `detect1=${detect1.status} ${JSON.stringify(detect1.data).slice(0, 400)}`);
  const kbd = detect1.data.detections.find((d) => d.label === 'keyboard');
  const cup = detect1.data.detections.find((d) => d.label === 'cup');
  expect(kbd && Math.abs(kbd.conf - 0.807) < 1e-6 && Array.isArray(kbd.bbox) && Array.isArray(kbd.center) && typeof kbd.bearingDeg === 'number' && Math.abs(kbd.bearingDeg - 9.38) < 0.02, `kbd detection=${JSON.stringify(kbd)}`);
  expect(cup && typeof cup.bearingDeg === 'number' && Math.abs(cup.bearingDeg) < 0.01, `cup detection=${JSON.stringify(cup)}`);
  const rate = await api(serverPort, 'POST', detectPath, { imageBase64 }, { apiKey: devKey });
  expect(rate.status === 429 && rate.data.code === 'rate_limited' && /1 秒/.test(rate.data.error || ''), `rate limit=${rate.status} ${JSON.stringify(rate.data)}`);
  const auditDet = await api(serverPort, 'GET', '/api/audit?action=vision.detect&limit=20', undefined, auth);
  expect(((auditDet.data && auditDet.data.logs) || []).some((l) => l.detail && l.detail.via === 'device-api' && l.detail.detections === 2 && l.target === sn), 'vision.detect audit missing');
  await sleep(1050);
  const detectFiltered = await api(serverPort, 'POST', detectPath, { imageBase64, labels: ['keyboard'] }, { apiKey: devKey });
  expect(detectFiltered.status === 200 && detectFiltered.data.detections.length === 1 && detectFiltered.data.detections[0].label === 'keyboard', `filtered detect=${JSON.stringify(detectFiltered.data).slice(0, 250)}`);
  report.deviceApi = {
    auth401: noAuth.status, badBase64: badB64.status, tooLarge: tooBig.status, badConf: badConf.status,
    privacyMode: privacyBlock.status, rateLimit: rate.status, detections: detect1.data.detections,
    classesSource: detect1.data.classesSource, model: detect1.data.model,
  };
  report.checks.deviceVisionDetectEndpoint = true;

  // ---------- internal vision direct companion path ----------
  const internalPath = '/api/internal/vision/see';
  const internalNoAuth = await api(serverPort, 'POST', internalPath, { sn });
  expect(internalNoAuth.status === 401, `internal no auth=${internalNoAuth.status}`);
  const hubCtx = { hubToken };
  const seeDirect = await api(serverPort, 'POST', internalPath, { sn, tool: 'see' }, hubCtx);
  expect(seeDirect.status === 200 && seeDirect.data.ok && seeDirect.data.frameSource === 'companion' && seeDirect.data.detections.length === 2 && seeDirect.data.distanceMm === 850 && seeDirect.data.distanceSource === 'ir', `see direct=${seeDirect.status} ${JSON.stringify(seeDirect.data).slice(0, 500)}`);
  expect(String(seeDirect.data.text).includes('键盘') && String(seeDirect.data.text).includes('杯子') && String(seeDirect.data.text).includes('850mm'), `see text=${seeDirect.data.text}`);
  const seeKeyboard = await api(serverPort, 'POST', internalPath, { sn, tool: 'find', target: '键盘' }, hubCtx);
  expect(seeKeyboard.status === 200 && seeKeyboard.data.supported === true && seeKeyboard.data.found === true && seeKeyboard.data.targetLabel === 'keyboard' && seeKeyboard.data.detection && seeKeyboard.data.detection.label === 'keyboard', `find keyboard=${JSON.stringify(seeKeyboard.data).slice(0, 400)}`);
  const seeStand = await api(serverPort, 'POST', internalPath, { sn, tool: 'find', target: '手机支架' }, hubCtx);
  expect(seeStand.status === 200 && seeStand.data.supported === false && seeStand.data.found === null && seeStand.data.targetLabel === null && /不支持/.test(seeStand.data.text) && /自定义模型|VLM/.test(seeStand.data.text), `find stand=${JSON.stringify(seeStand.data).slice(0, 400)}`);
  visionMode = 'empty';
  const seeEmpty = await api(serverPort, 'POST', internalPath, { sn, tool: 'see' }, hubCtx);
  expect(seeEmpty.status === 200 && seeEmpty.data.detections.length === 0 && /没有识别到|没看清/.test(seeEmpty.data.text), `see empty=${JSON.stringify(seeEmpty.data).slice(0, 300)}`);
  visionMode = 'objects';
  report.internalVision = {
    direct: { frameSource: seeDirect.data.frameSource, detections: seeDirect.data.detections, distanceMm: seeDirect.data.distanceMm, text: seeDirect.data.text, model: seeDirect.data.model, classesSource: seeDirect.data.classesSource },
    findKeyboard: { supported: seeKeyboard.data.supported, found: seeKeyboard.data.found, targetLabel: seeKeyboard.data.targetLabel, text: seeKeyboard.data.text },
    findPhoneStand: { supported: seeStand.data.supported, found: seeStand.data.found, text: seeStand.data.text },
    empty: { detections: seeEmpty.data.detections.length, text: seeEmpty.data.text },
  };
  report.checks.internalVisionDirectFindAndUnsupported = true;

  // ---------- uploaded-frame fallback path ----------
  companionFrameOk = false;
  await sleep(2800); // expire earlier uploaded frame cache (TTL 2500ms) and device rate window
  const noFrame = await api(serverPort, 'POST', internalPath, { sn, tool: 'see' }, hubCtx);
  expect(noFrame.status === 503 && noFrame.data.code === 'vision_frame_unavailable' && String(noFrame.data.error).includes('/vision/detect'), `no frame=${noFrame.status} ${JSON.stringify(noFrame.data)}`);
  const uploadDetect = await api(serverPort, 'POST', detectPath, { imageBase64, conf: 0.35 }, { apiKey: devKey });
  expect(uploadDetect.status === 200 && uploadDetect.data.detections.length === 2, `upload detect=${uploadDetect.status} ${JSON.stringify(uploadDetect.data).slice(0, 300)}`);
  const seeUploaded = await api(serverPort, 'POST', internalPath, { sn, tool: 'see' }, hubCtx);
  expect(seeUploaded.status === 200 && seeUploaded.data.frameSource === 'uploaded_frame' && typeof seeUploaded.data.frameAgeMs === 'number' && seeUploaded.data.frameAgeMs >= 0 && seeUploaded.data.frameAgeMs < 2500 && seeUploaded.data.detections.length === 2 && seeUploaded.data.detections.some((d) => d.label === 'keyboard'), `see uploaded=${seeUploaded.status} ${JSON.stringify(seeUploaded.data).slice(0, 500)}`);
  report.uploadFallback = {
    noFrame: { status: noFrame.status, code: noFrame.data.code, error: noFrame.data.error },
    uploadedFrame: { frameSource: seeUploaded.data.frameSource, frameAgeMs: seeUploaded.data.frameAgeMs, frameFallbackReason: seeUploaded.data.frameFallbackReason, detections: seeUploaded.data.detections.map((d) => d.label), text: seeUploaded.data.text },
  };
  report.checks.uploadedFrameFallbackPath = true;
  companionFrameOk = true;

  // ---------- Hub chat see/find + vision honesty ----------
  const snapshot = {
    version: 3001,
    devices: [{
      sn, name: '视觉聊天测试设备',
      persona: { name: '云班长', systemPrompt: '你是云班长，回答简洁可靠。', voice: 'stub', speechRate: 1, volume: 0.6 },
      scene: { code: 'hall', name: '服务站大厅', flags: { knowledge: false, action: true }, vision: {} },
      memories: [],
    }],
    kb: [], phrases: [], workflows: [], actions: [],
    skills: [
      {
        code: 'see', name: '看看画面', type: 'builtin', expose: true, enabled: true,
        description: '看机器人摄像头当前画面并识别物体', inputSchema: { type: 'object', properties: { labels: { type: 'array' }, conf: { type: 'number' } } }, config: {},
      },
      {
        code: 'find', name: '画面里找物体', type: 'builtin', expose: true, enabled: true,
        description: '查看当前画面有没有指定物体', inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] }, config: {},
      },
    ],
  };
  const cfgPush = await fetch(`http://127.0.0.1:${hubPort}/config`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-token': hubToken }, body: JSON.stringify(snapshot),
  });
  expect(cfgPush.status === 200, `hub config push=${cfgPush.status}`);
  async function hubTurn(body) {
    const r = await fetch(`http://127.0.0.1:${hubPort}/devices/${encodeURIComponent(sn)}/turn`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-token': hubToken },
      body: JSON.stringify({ speak: false, ...body }),
    });
    const text = await r.text();
    if (body.stream) return { status: r.status, sse: parseHubSse(text) };
    let data = null; try { data = JSON.parse(text); } catch { data = null; }
    return { status: r.status, data };
  }
  visionMode = 'objects';
  const chatSee = await hubTurn({ text: '帮我看看前面', historyKey: 'vision-see' });
  expect(chatSee.status === 200 && chatSee.data, `chat see=${chatSee.status}`);
  expect(chatSee.data.reply.includes('键盘') && chatSee.data.reply.includes('杯子'), `chat see reply=${chatSee.data.reply}`);
  const seeTool = (chatSee.data.tools || []).find((t) => t.name === 'see');
  const seeToolText = JSON.stringify(seeTool || {});
  expect(seeTool && seeTool.ok === true && seeToolText.includes('keyboard') && seeToolText.includes('850') && seeToolText.includes('"frameSource":"companion"'), `chat see tool=${seeToolText.slice(0, 500)}`);
  const seeReq = [...llmRequests].reverse().find((r) => r.query === '帮我看看前面' && r.hasToolResult);
  expect(seeReq && seeReq.system.includes('必须先调用 see 或 find 工具') && seeReq.system.includes('手机支架') && seeReq.toolNames.includes('see') && seeReq.toolNames.includes('find'), `vision prompt missing or tools missing: ${seeReq && seeReq.toolNames}`);

  const chatFindKbd = await hubTurn({ text: '前面有没有键盘', historyKey: 'vision-find-kbd' });
  expect(chatFindKbd.status === 200 && chatFindKbd.data && chatFindKbd.data.reply.includes('键盘') && !chatFindKbd.data.reply.includes('没看清'), `chat find keyboard=${JSON.stringify(chatFindKbd.data).slice(0, 300)}`);
  const findKbdTool = (chatFindKbd.data.tools || []).find((t) => t.name === 'find');
  expect(findKbdTool && findKbdTool.ok === true && JSON.stringify(findKbdTool).includes('"found":true') && JSON.stringify(findKbdTool).includes('"targetLabel":"keyboard"'), `find keyboard tool=${JSON.stringify(findKbdTool).slice(0, 500)}`);

  const chatStand = await hubTurn({ text: '你能看见手机支架吗', historyKey: 'vision-stand' });
  expect(chatStand.status === 200 && chatStand.data, `chat stand=${chatStand.status}`);
  expect(chatStand.data.reply.includes('不支持') && chatStand.data.reply.includes('手机支架') && /无法确认|自定义模型|VLM/.test(chatStand.data.reply) && !chatStand.data.reply.includes('能看见，手机支架'), `chat stand reply=${chatStand.data.reply}`);
  const findStandTool = (chatStand.data.tools || []).find((t) => t.name === 'find');
  expect(findStandTool && findStandTool.ok === true && JSON.stringify(findStandTool).includes('"supported":false'), `find stand tool=${JSON.stringify(findStandTool).slice(0, 500)}`);

  visionMode = 'empty';
  const chatEmpty = await hubTurn({ text: '前面有什么', historyKey: 'vision-empty' });
  expect(chatEmpty.status === 200 && chatEmpty.data, `chat empty=${chatEmpty.status}`);
  expect(/没有识别到|没看清/.test(chatEmpty.data.reply) && !chatEmpty.data.reply.includes('电视'), `chat empty reply=${chatEmpty.data.reply}`);
  const emptyTool = (chatEmpty.data.tools || []).find((t) => t.name === 'see');
  expect(emptyTool && emptyTool.ok === true && JSON.stringify(emptyTool).includes('"detections":[]'), `empty tool=${JSON.stringify(emptyTool).slice(0, 400)}`);

  const chatEmptyStream = await hubTurn({ text: '前面有什么', stream: true, historyKey: 'vision-empty-stream' });
  expect(chatEmptyStream.status === 200 && chatEmptyStream.sse.done, `chat empty stream=${chatEmptyStream.status}`);
  const streamText = chatEmptyStream.sse.deltas.join('');
  expect(chatEmptyStream.sse.done.ok === true && /没有识别到|没看清/.test(chatEmptyStream.sse.done.reply) && !streamText.includes('电视') && !chatEmptyStream.sse.done.reply.includes('电视'), `chat empty stream delta=${streamText} done=${JSON.stringify(chatEmptyStream.sse.done).slice(0, 300)}`);
  report.chat = {
    see: { reply: chatSee.data.reply, tool: { name: seeTool.name, ok: seeTool.ok, result: seeTool.result }, promptRule: /必须先调用 see 或 find 工具/.test(seeReq.system) },
    findKeyboard: { reply: chatFindKbd.data.reply, toolOk: findKbdTool.ok },
    phoneStand: { reply: chatStand.data.reply, supported: false },
    empty: { reply: chatEmpty.data.reply, streamDeltas: chatEmptyStream.sse.deltas },
  };
  report.checks.hubChatSeeFindPromptAndHonesty = true;
  report.checks.streamVisionNoHallucinationLeak = true;

  // cleanup api key exact id
  try { await api(serverPort, 'DELETE', `/api/api-keys/${devKeyId}`, undefined, auth); } catch { /* ignore */ }
  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.ok = false;
  report.status = 'FAIL';
} finally {
  const hubStopped = await stopChild(hub);
  const serverStopped = await stopChild(server);
  await Promise.all([closeHttp(visionStub && visionStub.server), closeHttp(companionStub && companionStub.server), closeHttp(llmStub && llmStub.server)]);
  let tempRemoved = false;
  try { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); tempRemoved = !tmpDir || !fs.existsSync(tmpDir); } catch { tempRemoved = false; }
  report.cleanup = { hubStopped, serverStopped, stubsClosed: true, tempDirRemoved: tempRemoved, tempDir: tmpDir ? path.basename(tmpDir) : '' };
  if (!hubStopped || !serverStopped || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
report.apiContract = {
  deviceDetect: 'POST /robot/v1/devices/:sn/vision/detect (device API Key) {imageBase64, conf?:0.05-0.95, labels?:string[], checkPrivacy?:false} -> {ok:true, ts, detections:[{label,labelZh,conf,bbox,center,bearingDeg,bearingSource}], classesSource, model, data:{...}}；图片解码后≤2MB，base64 校验，每设备 1s 1 次，隐私模式 403 privacy_mode，审计 vision.detect/vision.detect.blocked/vision.detect.failed',
  internalSee: 'POST /api/internal/vision/see (x-hub-token) {sn, tool?:see|find, target?|label?, labels?, conf?, max?, imageBase64?} -> {ok:true, ts, frameSource:companion|uploaded_frame|request_image, frameAgeMs?, detections, distanceMm, distanceSource, model, classesSource, supported?, found?, targetLabel?, detection?, matches?, text}',
  framePaths: '优先服务端直连 Companion GET /api/vision/frame；不可直连时由 Companion/App 调设备端点上传当前帧，内存缓存 30s（VISION_UPLOAD_CACHE_MS）供 Hub see/find 兜底复用；不落盘。',
  hubSkills: 'Hub 聊天新增内置技能 see/find（skill-presets ensureVisionSkills，启动自动确保启用）：用户问看到什么/前面有什么/看看这是什么/识别一下/前面有没有X/能看见X吗时调用；Hub 通过 adminUrl /api/internal/vision/see 获取检测结果并写入 LLM tool 消息。实时语音 agent-tools 同步提供 see/find。',
  honestyRule: '系统提示与输出兜底：只依据 detections/distanceMm/supported/found 回答；无检测/取帧失败如实说没看清；COCO 80 类外（手机支架）返回 supported=false，不得声称看见或看不见。',
  cocoPhoneStand: 'YOLO 默认模型为 COCO 80 类，无 phone stand/手机支架 类别；识别需采集数据训练自定义模型并通过现有 /api/vision/models 上传/激活（marker_box 先例），或接入 VLM。',
};
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
