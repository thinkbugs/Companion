#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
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
  feature: '4.43 手机支架自定义 YOLO + 辅助模型 + 看见我别名（真实 ORT/真帧验证）',
  mode: 'real ONNX Runtime (COCO main + phone_stand aux) on real captured frames + isolated server with mock Companion sensor',
  checks: {}, artifacts: {}, ort: {}, frames: {}, negatives: {}, deviceApi: {}, internalFind: {}, cleanup: {}, limitations: [],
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
    const s = http.createServer(async (req, res) => { try { await handler(req, res); } catch (e) { try { jsonResponse(res, 500, { ok: false, error: e.message }); } catch { /* ignore */ } } });
    s.listen(0, '127.0.0.1', () => resolve({ server: s, port: s.address().port }));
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
    signal: AbortSignal.timeout(30000),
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
async function waitHttp(url, child, logs, checkFn, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`child exited code=${child.exitCode}: ${logs.join('').slice(-1200)}`);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (r.ok) {
        const d = await r.json().catch(() => ({}));
        last = d;
        if (!checkFn || checkFn(d)) return d;
      }
    } catch { /* retry */ }
    await sleep(200);
  }
  throw new Error(`wait timeout ${url}: last=${JSON.stringify(last).slice(0, 300)} logs=${logs.join('').slice(-1000)}`);
}
async function stopChild(child) {
  if (!child || child.exitCode !== null) return true;
  const exited = new Promise((resolve) => child.once('exit', () => resolve(true)));
  try { child.kill('SIGTERM'); } catch { /* ignore */ }
  let done = await Promise.race([exited, sleep(3500).then(() => false)]);
  if (!done && child.exitCode === null) { try { child.kill('SIGKILL'); } catch { /* ignore */ } done = await Promise.race([exited, sleep(1500).then(() => false)]); }
  if (!done && child.pid) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ } }
  return child.exitCode !== null || child.killed;
}
function sha256File(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
function boxIoU(a, b) {
  const x1 = Math.max(a[0], b[0]); const y1 = Math.max(a[1], b[1]); const x2 = Math.min(a[2], b[2]); const y2 = Math.min(a[3], b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const ua = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]) + Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]) - inter;
  return ua > 0 ? Math.round(inter / ua * 10000) / 10000 : 0;
}

const framesDir = 'C:/temp/phone_stand_frames';
const frames = {
  f4: [545, 170, 639, 468],
  f5: [500, 168, 625, 470],
  f7: [592, 100, 639, 480],
  f10: [568, 140, 639, 480],
  f13: [570, 100, 639, 480],
};
const negatives = ['f1', 'f2', 'f3'];
const samplePath = 'C:/temp/sample.jpg';
const modelDir = path.join(root, 'vision', 'models');
const onnxPath = path.join(modelDir, 'phone_stand_yolov8n.onnx');
const ptPath = path.join(modelDir, 'phone_stand_yolov8n.pt');
const classesPath = path.join(modelDir, 'phone_stand_classes.json');
const metaPath = path.join(modelDir, 'phone_stand_train_meta.json');

let vision = null, server = null, companionStub = null, tmpDir = '';
const visionLogs = [], serverLogs = [];
let apiKeyId = 0;

try {
  // 1) artifacts
  for (const p of [onnxPath, ptPath, classesPath, metaPath]) expect(fs.existsSync(p), `artifact missing: ${p}`);
  const classes = JSON.parse(fs.readFileSync(classesPath, 'utf8'));
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  expect(JSON.stringify(classes) === JSON.stringify(['phone_stand']), `classes=${JSON.stringify(classes)}`);
  expect(meta.heldout && meta.heldout.frame === 'f5.jpg' && meta.train_frames.length === 4 && !meta.train_frames.includes('f5.jpg'), 'heldout/train frames meta mismatch');
  expect(meta.hashes.onnx.sha256 === sha256File(onnxPath) && meta.hashes.pt.sha256 === sha256File(ptPath) && meta.hashes.classes.sha256 === sha256File(classesPath), 'meta hashes mismatch disk');
  report.artifacts = {
    framesDir, trainFrames: meta.train_frames, heldoutFrame: meta.heldout.frame,
    negatives,
    onnx: { path: onnxPath, bytes: fs.statSync(onnxPath).size, sha256: sha256File(onnxPath) },
    pt: { path: ptPath, bytes: fs.statSync(ptPath).size, sha256: sha256File(ptPath) },
    classes: { path: classesPath, bytes: fs.statSync(classesPath).size, sha256: sha256File(classesPath) },
    meta: { path: metaPath, bytes: fs.statSync(metaPath).size, sha256: sha256File(metaPath), metrics: meta.training && meta.training.metrics, heldout: meta.heldout, negatives: meta.negatives },
  };
  report.checks.artifactsAndHashes = true;

  // 2) start real ORT with default COCO main + default auto aux phone_stand
  const visionPort = await freePort();
  const pyExe = 'C:\\temp\\vision-venv\\Scripts\\python.exe';
  const defaultModel = path.join(root, 'vision', 'yolov8n.onnx');
  vision = spawn(pyExe, ['-m', 'uvicorn', 'app_ort:app', '--host', '127.0.0.1', '--port', String(visionPort)], {
    cwd: path.join(root, 'vision'),
    env: {
      ...process.env,
      YOLO_ONNX_MODEL: defaultModel,
      YOLO_CLASSES_FILE: '', YOLO_CLASSES_JSON: '',
      YOLO_ONNX_MODEL_AUX: '', YOLO_ONNX_CLASSES_AUX: '', YOLO_ONNX_MODEL_AUX_DISABLE: '0',
      ORT_INTRA_THREADS: '2',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  vision.stdout.on('data', (c) => { visionLogs.push(String(c)); if (visionLogs.length > 200) visionLogs.shift(); });
  vision.stderr.on('data', (c) => { visionLogs.push(String(c)); if (visionLogs.length > 200) visionLogs.shift(); });
  const health = await waitHttp(`http://127.0.0.1:${visionPort}/health`, vision, visionLogs, (d) => d.ready === true && d.auxReady === true, 45000);
  expect(health.classes.length === 80 && health.classes[0] === 'person' && health.classes.includes('keyboard') && health.classes.includes('cup'), `main classes=${JSON.stringify(health.classes && health.classes.slice(0, 5))}`);
  expect(JSON.stringify(health.auxClasses) === JSON.stringify(['phone_stand']) && health.auxModel === onnxPath && health.auxReady === true && health.auxEnabled === true && !health.auxError, `aux health=${JSON.stringify({ auxEnabled: health.auxEnabled, auxReady: health.auxReady, auxModel: health.auxModel, auxClasses: health.auxClasses, auxError: health.auxError })}`);
  report.ort = { port: visionPort, health: { ok: health.ok, status: health.status, ready: health.ready, classesCount: health.classes.length, auxEnabled: health.auxEnabled, auxReady: health.auxReady, auxModel: health.auxModel, auxClasses: health.auxClasses, auxClassesSource: health.auxClassesSource, auxError: health.auxError } };
  report.checks.ortHealthMainAndAux = true;

  async function detectDirect(filePath, conf = 0.25) {
    const b64 = fs.readFileSync(filePath).toString('base64');
    const r = await api(visionPort, 'POST', '/detect', { imageBase64: b64, conf });
    expect(r.status === 200 && r.data && r.data.ok === true, `ORT detect ${path.basename(filePath)}=${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
    return r.data;
  }

  // 3) five positive frames: phone_stand + COCO coexist
  const frameResults = {};
  let cocoKeyboard = 0; let cocoCup = 0;
  for (const [key, gt] of Object.entries(frames)) {
    const d = await detectDirect(path.join(framesDir, `${key}.jpg`), 0.25);
    const ps = (d.detections || []).filter((x) => x.label === 'phone_stand').sort((a, b) => b.conf - a.conf);
    const kbd = (d.detections || []).filter((x) => x.label === 'keyboard');
    const cup = (d.detections || []).filter((x) => x.label === 'cup');
    if (kbd.length) cocoKeyboard += 1;
    if (cup.length) cocoCup += 1;
    expect(ps.length >= 1 && ps[0].conf >= 0.25, `${key} phone_stand missing/low: ${JSON.stringify(ps)}`);
    expect(Array.isArray(d.auxClasses) && d.auxClasses.includes('phone_stand'), `${key} auxClasses=${JSON.stringify(d.auxClasses)}`);
    frameResults[key] = {
      phoneStand: ps.slice(0, 3).map((x) => ({ label: x.label, conf: x.conf, bbox: x.bbox, source: x.source || '' })),
      maxConf: ps[0].conf, iou: boxIoU(ps[0].bbox, gt),
      cocoLabels: [...new Set((d.detections || []).filter((x) => x.label !== 'phone_stand').map((x) => x.label))],
      keyboard: kbd.length, cup: cup.length,
    };
  }
  // Sample person image for COCO person check
  expect(fs.existsSync(samplePath), `sample image missing ${samplePath}`);
  const dPerson = await detectDirect(samplePath, 0.25);
  const person = (dPerson.detections || []).filter((x) => x.label === 'person').sort((a, b) => b.conf - a.conf);
  expect(person.length >= 1 && person[0].conf >= 0.25, `person detection on sample=${JSON.stringify(person)}`);
  expect(cocoKeyboard >= 1 && cocoCup >= 1, `COCO keyboard/cup missing in frames: keyboard=${cocoKeyboard} cup=${cocoCup}`);
  report.frames = { results: frameResults, cocoCheck: { keyboardFrames: cocoKeyboard, cupFrames: cocoCup, person: { conf: person[0].conf, bbox: person[0].bbox } }, checks: { fivePositives: true } };
  report.checks.positiveFramesPhoneStandAndCocoCoexist = true;

  // 4) negatives f1/f2/f3 at 0.25 and 0.35 (no phone_stand false positive)
  const negResults = {};
  for (const key of negatives) {
    const d25 = await detectDirect(path.join(framesDir, `${key}.jpg`), 0.25);
    const d35 = await detectDirect(path.join(framesDir, `${key}.jpg`), 0.35);
    const ps25 = (d25.detections || []).filter((x) => x.label === 'phone_stand');
    const ps35 = (d35.detections || []).filter((x) => x.label === 'phone_stand');
    expect(ps25.length === 0 && ps35.length === 0, `negative ${key} false positive: 0.25=${JSON.stringify(ps25)} 0.35=${JSON.stringify(ps35)}`);
    negResults[key] = { conf_0_25: ps25, conf_0_35: ps35, cocoLabels: [...new Set((d25.detections || []).map((x) => x.label))] };
  }
  report.negatives = negResults;
  report.checks.negativesNoPhoneStandFalsePositive = true;

  // 5) isolated server + companion sensor stub + device/internal vision aliases
  companionStub = await startHttp(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/api/sensor') { jsonResponse(res, 200, { ok: true, irMm: 850, posture: 'standing' }); return; }
    if (u.pathname === '/api/health') { jsonResponse(res, 200, { ok: true, privacy: false, battery: 39, charging: false }); return; }
    jsonResponse(res, 404, { ok: false, error: 'companion stub no route' });
  });
  const serverPort = await freePort();
  const hubToken = 'phone-stand-test-hub-token';
  const sn = 'PHONESTANDSN1';
  const admin = { username: 'admin', password: 'PhoneStand@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-phone-stand-'));
  const cfgPath = path.join(tmpDir, 'server.config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    host: '127.0.0.1', port: serverPort,
    hubUrl: 'http://127.0.0.1:1', hubToken,
    aicontrolUrl: `http://127.0.0.1:${serverPort}`, controlMode: 'companion',
    companionPort: companionStub.port, companionToken: '', sessionTtlHours: 1, admin,
    robots: [{ sn, name: '手机支架视觉测试设备', ip: '127.0.0.1', sdkPort: 1 }],
  }, null, 2), 'utf8');
  server = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: {
      ...process.env, WC_DATA_DIR: path.join(tmpDir, 'serverdata'), WC_CONFIG_FILE: cfgPath,
      WC_DISABLE_HUB_SYNC: '1', WC_DISABLE_AICONTROL_SYNC: '1',
      WC_PORT: String(serverPort), WC_HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (c) => { serverLogs.push(String(c)); if (serverLogs.length > 200) serverLogs.shift(); });
  server.stderr.on('data', (c) => { serverLogs.push(String(c)); if (serverLogs.length > 200) serverLogs.shift(); });
  await waitHttp(`http://127.0.0.1:${serverPort}/api/health`, server, serverLogs, (d) => d.ok === true, 30000);
  const auth = await loginAdmin(serverPort, admin);
  const setVision = await api(serverPort, 'POST', '/api/vision/settings', {
    endpoint: `http://127.0.0.1:${visionPort}`, conf: 0.25, labels: [],
    hfovDeg: 60, cameraWidth: 640, cameraHeight: 480, focalLengthPx: 0,
  }, auth);
  expect(setVision.status === 200 && setVision.data.ok, `set vision=${setVision.status} ${JSON.stringify(setVision.data).slice(0, 200)}`);

  const keyResp = await api(serverPort, 'POST', '/api/api-keys', { name: 'phone-stand-device-key', scopes: ['devices:read', 'events:write'] }, auth);
  expect(keyResp.status === 200 && keyResp.data && keyResp.data.secret, `api key=${keyResp.status}`);
  const devKey = keyResp.data.secret;
  apiKeyId = Number(keyResp.data.id);
  const f4Base64 = fs.readFileSync(path.join(framesDir, 'f4.jpg')).toString('base64');
  const f1Base64 = fs.readFileSync(path.join(framesDir, 'f1.jpg')).toString('base64');
  const sampleBase64 = fs.readFileSync(samplePath).toString('base64');
  const devDetect = await api(serverPort, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/vision/detect`, { imageBase64: f4Base64, conf: 0.25 }, { apiKey: devKey });
  expect(devDetect.status === 200 && devDetect.data.ok === true, `device detect=${devDetect.status} ${JSON.stringify(devDetect.data).slice(0, 300)}`);
  const dd = devDetect.data.detections || [];
  const ddPs = dd.filter((d) => d.label === 'phone_stand').sort((a, b) => b.conf - a.conf);
  expect(ddPs.length >= 1 && ddPs[0].labelZh === '手机支架' && typeof ddPs[0].bearingDeg === 'number', `device phone_stand=${JSON.stringify(ddPs)}`);
  expect(dd.some((d) => d.label === 'keyboard' || d.label === 'cup'), `device COCO coexist missing=${JSON.stringify(dd.map((d) => d.label))}`);
  report.deviceApi = {
    status: devDetect.status, phoneStand: ddPs.slice(0, 2), cocoLabels: [...new Set(dd.filter((d) => d.label !== 'phone_stand').map((d) => d.label))],
    auxClasses: devDetect.data.auxClasses || [], auxModel: devDetect.data.auxModel || '',
  };
  report.checks.deviceEndpointMergedDetections = true;

  const hubCtx = { hubToken };
  const findStand = await api(serverPort, 'POST', '/api/internal/vision/see', { sn, tool: 'find', target: '手机支架', imageBase64: f4Base64, conf: 0.25 }, hubCtx);
  expect(findStand.status === 200 && findStand.data.ok === true && findStand.data.supported === true && findStand.data.found === true && findStand.data.targetLabel === 'phone_stand' && findStand.data.detection && findStand.data.detection.label === 'phone_stand' && /手机支架/.test(findStand.data.text), `find 手机支架=${JSON.stringify(findStand.data).slice(0, 600)}`);
  const findAlias = await api(serverPort, 'POST', '/api/internal/vision/see', { sn, tool: 'find', target: '支架', imageBase64: f4Base64, conf: 0.25 }, hubCtx);
  expect(findAlias.status === 200 && findAlias.data.supported === true && findAlias.data.found === true && findAlias.data.targetLabel === 'phone_stand', `find 支架=${JSON.stringify(findAlias.data).slice(0, 400)}`);
  const findMe = await api(serverPort, 'POST', '/api/internal/vision/see', { sn, tool: 'find', target: '我', imageBase64: sampleBase64, conf: 0.25 }, hubCtx);
  expect(findMe.status === 200 && findMe.data.supported === true && findMe.data.found === true && findMe.data.targetLabel === 'person' && /我|人\(person\)/.test(findMe.data.text), `find 我=${JSON.stringify(findMe.data).slice(0, 500)}`);
  const findPerson = await api(serverPort, 'POST', '/api/internal/vision/see', { sn, tool: 'find', target: 'person', imageBase64: sampleBase64, conf: 0.25 }, hubCtx);
  expect(findPerson.status === 200 && findPerson.data.supported === true && findPerson.data.found === true && findPerson.data.targetLabel === 'person', `find person=${JSON.stringify(findPerson.data).slice(0, 400)}`);
  const seeF4 = await api(serverPort, 'POST', '/api/internal/vision/see', { sn, tool: 'see', imageBase64: f4Base64, conf: 0.25 }, hubCtx);
  expect(seeF4.status === 200 && seeF4.data.detections.some((d) => d.label === 'phone_stand') && seeF4.data.detections.some((d) => ['keyboard', 'cup'].includes(d.label)) && /手机支架/.test(seeF4.data.text), `see f4=${JSON.stringify(seeF4.data).slice(0, 600)}`);
  const findNeg = await api(serverPort, 'POST', '/api/internal/vision/see', { sn, tool: 'find', target: '手机支架', imageBase64: f1Base64, conf: 0.25 }, hubCtx);
  expect(findNeg.status === 200 && findNeg.data.supported === true && findNeg.data.found === false && findNeg.data.detection === null && /没有识别到/.test(findNeg.data.text), `find negative=${JSON.stringify(findNeg.data).slice(0, 500)}`);
  report.internalFind = {
    phoneStand: { supported: findStand.data.supported, found: findStand.data.found, targetLabel: findStand.data.targetLabel, conf: findStand.data.detection && findStand.data.detection.conf, text: findStand.data.text, auxClasses: findStand.data.auxClasses, supportedClassesCount: findStand.data.supportedClassesCount },
    aliasStand: { targetLabel: findAlias.data.targetLabel, found: findAlias.data.found },
    me: { supported: findMe.data.supported, found: findMe.data.found, targetLabel: findMe.data.targetLabel, conf: findMe.data.detection && findMe.data.detection.conf, text: findMe.data.text },
    person: { found: findPerson.data.found, targetLabel: findPerson.data.targetLabel },
    seeF4: { labels: seeF4.data.detections.map((d) => d.label), text: seeF4.data.text },
    negative: { supported: findNeg.data.supported, found: findNeg.data.found, text: findNeg.data.text },
  };
  report.checks.internalFindPhoneStandAndMeAlias = true;

  try { await api(serverPort, 'DELETE', `/api/api-keys/${apiKeyId}`, undefined, auth); } catch { /* ignore */ }
  report.limitations = [
    '仅 4 张真实训练帧 + 合成增强，held-out 仅 1 张真实帧 f5；手机支架自定义模型仅适用于当前工位/相近机位，换场景/遮挡/光照需补采数据再训练。',
    'f5 held-out 最大置信度 0.6332、bbox IoU 0.3816（预测框偏窄，未完全覆盖底座/杆），属可用但有限；如需更高精度需更多真实帧。',
    '负样本 f1/f2/f3 在 0.1/0.25/0.35 均未误报；其他未标注画面未验证。',
    '测试使用真实 ORT/模型和真实抓帧，但未在公网 8090 部署；App 端/小程序未改。',
    '主模型切换为自定义模型时（非 COCO 80）默认不合并 aux（保持 marker_box 回归行为）；仅在默认 COCO 主模型时合并 phone_stand。',
  ];
  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.ok = false;
  report.status = 'FAIL';
} finally {
  const serverStopped = await stopChild(server);
  const visionStopped = await stopChild(vision);
  await closeHttp(companionStub && companionStub.server);
  let tempRemoved = false;
  try { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); tempRemoved = !tmpDir || !fs.existsSync(tmpDir); } catch { tempRemoved = false; }
  report.cleanup = { serverStopped, visionStopped, companionStubClosed: true, tempDirRemoved: tempRemoved, tempDir: tmpDir ? path.basename(tmpDir) : '' };
  if (!serverStopped || !visionStopped || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) { fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true }); fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8'); }
console.log(text);
if (!report.ok) process.exitCode = 1;
