#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function argValue(name, fallback = '') {
  const argv = process.argv.slice(2);
  const pref = `--${name}=`;
  const eq = argv.find((a) => a.startsWith(pref));
  if (eq !== undefined) return eq.slice(pref.length);
  const idx = argv.indexOf(`--${name}`);
  return idx >= 0 && argv[idx + 1] !== undefined ? argv[idx + 1] : fallback;
}
const OUT = argValue('out', '');
const report = { ok: false, status: 'FAIL', checks: {}, details: {}, cleanup: {} };
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
async function api(port, method, pathname, body, auth) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && auth.cookie) headers.Cookie = auth.cookie;
  if (auth && auth.csrf && method !== 'GET') headers['x-csrf-token'] = auth.csrf;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data };
}
async function loginAdmin(port, cfg) {
  const raw = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: cfg.admin.username, password: cfg.admin.password }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await raw.json().catch(() => null);
  if (raw.status !== 200 || !data) throw new Error(`admin login failed HTTP ${raw.status}`);
  const m = /wc_sid=([^;]+)/.exec(raw.headers.get('set-cookie') || '');
  if (!m) throw new Error('admin login missing cookie');
  return { cookie: `wc_sid=${m[1]}`, csrf: data.csrf };
}
async function waitHealth(port, child, logs, pathName = '/api/health') {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`process exited early code=${child.exitCode}: ${logs.join('').slice(-1200)}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}${pathName}`, { signal: AbortSignal.timeout(1000) });
      if (r.status === 200) return await r.json().catch(() => ({}));
    } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error(`health timeout ${pathName}: ${logs.join('').slice(-1200)}`);
}
async function stopChild(child, logs) {
  if (!child || child.exitCode !== null) return true;
  const exited = new Promise((resolve) => child.once('exit', () => resolve(true)));
  try { child.kill('SIGTERM'); } catch { /* ignore */ }
  let done = await Promise.race([exited, sleep(3500).then(() => false)]);
  if (!done && child.exitCode === null) {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
    done = await Promise.race([exited, sleep(1500).then(() => false)]);
  }
  if (!done && child.pid) {
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
    done = await Promise.race([exited, sleep(1500).then(() => false)]);
  }
  return done || child.exitCode !== null || child.killed;
}

let srv = null;
let vision = null;
let tmpDir = '';
try {
  const visionPort = await freePort();
  const serverPort = await freePort();
  const admin = { username: 'admin', password: 'VisionModel@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-vision-models-'));
  const modelsDir = path.join(tmpDir, 'models');
  fs.mkdirSync(modelsDir, { recursive: true });
  const defaultModel = path.join(root, 'vision', 'yolov8n.onnx');
  const altModel = path.join(modelsDir, 'alt-yolov8n.onnx');
  fs.copyFileSync(defaultModel, altModel);
  const altClasses = Array.from({ length: 80 }, (_, i) => (i === 0 ? 'alt_person' : `alt_class_${i}`));
  const altClassesFile = path.join(modelsDir, 'alt-classes.json');
  fs.writeFileSync(altClassesFile, JSON.stringify(altClasses), 'utf8');
  const badClassesFile = path.join(modelsDir, 'bad-classes.json');
  fs.writeFileSync(badClassesFile, 'not json', 'utf8');
  const samplePath = 'C:/temp/sample.jpg';
  const sampleBase64 = fs.existsSync(samplePath) ? fs.readFileSync(samplePath).toString('base64') : '';
  const reportDetails = {
    defaultModelPath: defaultModel,
    altModelPath: altModel,
    altClassesFile,
    altClassesCount: altClasses.length,
    samplePresent: !!sampleBase64,
    note: '第二模型为同一 yolov8n.onnx 拷贝配 80 个替代类别名，仅验证热切换行为差异，不是新精度模型',
  };
  report.details.models = reportDetails;

  // Start isolated ORT service (updated app_ort.py)
  const visionLogs = [];
  const pyExe = 'C:\\temp\\vision-venv\\Scripts\\python.exe';
  vision = spawn(pyExe, ['-m', 'uvicorn', 'app_ort:app', '--host', '127.0.0.1', '--port', String(visionPort)], {
    cwd: path.join(root, 'vision'),
    env: { ...process.env, YOLO_ONNX_MODEL: defaultModel, YOLO_CLASSES_FILE: '', YOLO_CLASSES_JSON: '', ORT_INTRA_THREADS: '2' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  vision.stdout.on('data', (c) => { visionLogs.push(String(c)); if (visionLogs.length > 200) visionLogs.shift(); });
  vision.stderr.on('data', (c) => { visionLogs.push(String(c)); if (visionLogs.length > 200) visionLogs.shift(); });
  let health = {};
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (vision.exitCode !== null) throw new Error(`ORT exited early: ${visionLogs.join('').slice(-1200)}`);
    try {
      const r = await fetch(`http://127.0.0.1:${visionPort}/health`, { signal: AbortSignal.timeout(1000) });
      const d = await r.json();
      if (d && d.ready) { health = d; break; }
    } catch { /* retry */ }
    await sleep(200);
  }
  expect(health.ready === true && health.status === 'ready', `ORT not ready: ${JSON.stringify(health)}`);
  expect(Array.isArray(health.classes) && health.classes.length === 80 && health.classes[0] === 'person', `default health classes=${JSON.stringify(health.classes && health.classes.slice(0, 3))}`);
  report.details.ortInitial = { status: health.status, classesCount: health.classes.length, firstClass: health.classes[0], model: health.model, classesSource: health.classesSource };
  report.checks.ortStartedDefaultModel = true;

  // Start isolated wukong server
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port: serverPort,
    hubUrl: 'http://127.0.0.1:1', hubToken: 'vision-models-test-token',
    aicontrolUrl: `http://127.0.0.1:${serverPort}`, controlMode: 'companion',
    companionPort: 1, companionToken: '', sessionTtlHours: 1, admin,
    robots: [{ sn: 'ISOLATEDVISION01', name: '隔离视觉模型测试设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  process.env.WC_DATA_DIR = tmpDir;
  process.env.WC_CONFIG_FILE = cfgPath;
  process.env.WC_DISABLE_HUB_SYNC = '1';
  process.env.WC_DISABLE_AICONTROL_SYNC = '1';
  const srvLogs = [];
  srv = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: { ...process.env, WC_PORT: String(serverPort), WC_HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout.on('data', (c) => { srvLogs.push(String(c)); if (srvLogs.length > 200) srvLogs.shift(); });
  srv.stderr.on('data', (c) => { srvLogs.push(String(c)); if (srvLogs.length > 200) srvLogs.shift(); });
  await waitHealth(serverPort, srv, srvLogs, '/api/health');
  const auth = await loginAdmin(serverPort, cfg);
  report.isolated = { visionPort, serverPort, dataDir: path.basename(tmpDir) };
  report.checks.serverHealth = true;

  // Point settings to isolated ORT + save camera params defaults
  const setVision = await api(serverPort, 'POST', '/api/vision/settings', {
    endpoint: `http://127.0.0.1:${visionPort}`, conf: 0.35, labels: [],
    hfovDeg: 60, cameraWidth: 640, cameraHeight: 480, focalLengthPx: 0,
  }, auth);
  expect(setVision.status === 200 && setVision.data.settings.endpoint === `http://127.0.0.1:${visionPort}`, `vision settings save=${setVision.status} ${JSON.stringify(setVision.data)}`);

  // GET models: auth 401 + default compatibility
  const modelsAnon = await api(serverPort, 'GET', '/api/vision/models');
  expect(modelsAnon.status === 401, `models unauth=${modelsAnon.status}`);
  const models0 = await api(serverPort, 'GET', '/api/vision/models', undefined, auth);
  expect(models0.status === 200 && Array.isArray(models0.data.models), 'models list');
  const defaultRow = models0.data.models.find((m) => m.name === 'yolov8n');
  expect(defaultRow && defaultRow.status === 'active' && defaultRow.model_path.includes('yolov8n.onnx') && defaultRow.classes.length === 80 && defaultRow.classes[0] === 'person', `default model row=${JSON.stringify(defaultRow)}`);
  expect(models0.data.activeModel && models0.data.activeModel.id === defaultRow.id, 'active default model');
  expect(models0.data.health && models0.data.health.ready === true && models0.data.health.classes[0] === 'person', 'models health');
  report.details.defaultModels = { activeModelId: models0.data.activeModelId, models: models0.data.models.map((m) => ({ id: m.id, name: m.name, status: m.status, classesCount: m.classesCount, model_path: m.model_path })) };
  report.checks.modelsListAndDefaultCompatible = true;

  // Register validation errors
  const regExt = await api(serverPort, 'POST', '/api/vision/models', { name: 'bad_ext', modelPath: samplePath, classes: ['person'] }, auth);
  expect(regExt.status === 400 && regExt.data.code === 'invalid_extension', `bad ext=${regExt.status} ${JSON.stringify(regExt.data)}`);
  const regMissing = await api(serverPort, 'POST', '/api/vision/models', { name: 'missing_model', modelPath: path.join(modelsDir, 'nope.onnx'), classes: ['person'] }, auth);
  expect(regMissing.status === 400 && regMissing.data.code === 'file_not_found', `missing model=${regMissing.status}`);
  const regNoClasses = await api(serverPort, 'POST', '/api/vision/models', { name: 'no_classes', modelPath: altModel }, auth);
  expect(regNoClasses.status === 400 && regNoClasses.data.code === 'classes_required', `no classes=${regNoClasses.status}`);
  const regBadClasses = await api(serverPort, 'POST', '/api/vision/models', { name: 'bad_classes_file', modelPath: altModel, classesFile: badClassesFile }, auth);
  expect(regBadClasses.status === 400 && regBadClasses.data.code === 'invalid_classes', `bad classes file=${regBadClasses.status} ${JSON.stringify(regBadClasses.data)}`);
  const regDup = await api(serverPort, 'POST', '/api/vision/models', { name: 'yolov8n', modelPath: altModel, classes: altClasses }, auth);
  expect(regDup.status === 409 && regDup.data.code === 'model_exists', `dup=${regDup.status}`);
  const activateMissing = await api(serverPort, 'POST', '/api/vision/models/999999/activate', {}, auth);
  expect(activateMissing.status === 404, `activate missing=${activateMissing.status}`);
  report.details.validation = { badExt: regExt.status, missing: regMissing.status, noClasses: regNoClasses.status, badClasses: regBadClasses.status, dup: regDup.status, activateMissing: activateMissing.status };
  report.checks.registerValidation = true;

  // Register alt model with copied ONNX + different classes file
  const regAlt = await api(serverPort, 'POST', '/api/vision/models', {
    name: 'alt-classes-yolov8n', version: '8n-alt', modelPath: altModel, classesFile: altClassesFile,
  }, auth);
  expect(regAlt.status === 200 && regAlt.data.model && regAlt.data.model.status === 'disabled' && regAlt.data.model.classes.length === 80 && regAlt.data.model.classes[0] === 'alt_person' && regAlt.data.model.model_path === altModel && regAlt.data.model.classes_file === altClassesFile, `register alt=${regAlt.status} ${JSON.stringify(regAlt.data)}`);
  const altId = regAlt.data.model.id;
  const regBadCount = await api(serverPort, 'POST', '/api/vision/models', { name: 'mismatch-classes', modelPath: altModel, classes: ['only_one'] }, auth);
  expect(regBadCount.status === 200, `register mismatch=${regBadCount.status}`);
  const badId = regBadCount.data.model.id;
  report.details.registered = { altId, altName: regAlt.data.model.name, badId };

  // Activate alt model -> hot switch -> inference labels change
  const actAlt = await api(serverPort, 'POST', `/api/vision/models/${altId}/activate`, {}, auth);
  expect(actAlt.status === 200 && actAlt.data.ok === true && actAlt.data.model.status === 'active', `activate alt=${actAlt.status} ${JSON.stringify(actAlt.data)}`);
  expect(actAlt.data.service && actAlt.data.service.classes.length === 80 && actAlt.data.service.classes[0] === 'alt_person' && actAlt.data.service.classesSource.startsWith('file:'), `service switch result=${JSON.stringify(actAlt.data.service)}`);
  expect(actAlt.data.settings.activeModelId === altId && actAlt.data.settings.activeModelName === 'alt-classes-yolov8n' && actAlt.data.settings.modelPath === altModel && actAlt.data.settings.classesFile === altClassesFile, `settings active model=${JSON.stringify(actAlt.data.settings)}`);
  expect(actAlt.data.health && actAlt.data.health.ready === true && actAlt.data.health.classes[0] === 'alt_person', 'health after switch');
  const settingsAfter = await api(serverPort, 'GET', '/api/vision/settings', undefined, auth);
  expect(settingsAfter.data.settings.activeModelId === altId && settingsAfter.data.settings.activeModelName === 'alt-classes-yolov8n', 'settings readback active model');
  const modelsAfter = await api(serverPort, 'GET', '/api/vision/models', undefined, auth);
  expect(modelsAfter.data.models.find((m) => m.id === altId).status === 'active' && modelsAfter.data.models.find((m) => m.name === 'yolov8n').status === 'disabled', 'model statuses after alt activate');
  const ortModelAfter = await (await fetch(`http://127.0.0.1:${visionPort}/model`)).json();
  expect(ortModelAfter.ready === true && ortModelAfter.classes[0] === 'alt_person' && ortModelAfter.model === altModel, `ort /model=${JSON.stringify(ortModelAfter)}`);
  let detectAlt = null;
  if (sampleBase64) {
    const d = await api(serverPort, 'POST', '/api/vision/detect', { imageBase64: sampleBase64, conf: 0.35 }, auth);
    expect(d.status === 200 && d.data.ok === true && Array.isArray(d.data.detections), `detect alt=${d.status}`);
    detectAlt = d.data.detections.slice(0, 3).map((x) => ({ label: x.label, conf: x.conf }));
    expect(d.data.detections.length > 0 && d.data.detections.some((x) => x.label === 'alt_person') && !d.data.detections.some((x) => x.label === 'person'), `alt detect labels=${JSON.stringify(detectAlt)}`);
  }
  report.details.activatedAlt = { modelId: altId, serviceClasses: actAlt.data.service.classes.slice(0, 3), settingsActive: { id: actAlt.data.settings.activeModelId, name: actAlt.data.settings.activeModelName, modelPath: actAlt.data.settings.modelPath, classesFile: actAlt.data.settings.classesFile }, detectAlt };
  report.checks.hotSwitchAltLabels = true;

  // Activate mismatch classes model -> failure + rollback old (alt) active, service alive
  const actBad = await api(serverPort, 'POST', `/api/vision/models/${badId}/activate`, {}, auth);
  expect(actBad.status === 400 && actBad.data.ok === false && actBad.data.code === 'model_switch_failed' && /classes mismatch/i.test(String(actBad.data.error || '')), `activate mismatch=${actBad.status} ${JSON.stringify(actBad.data)}`);
  const ortAfterBad = await (await fetch(`http://127.0.0.1:${visionPort}/health`)).json();
  expect(ortAfterBad.ready === true && ortAfterBad.classes[0] === 'alt_person', `ORT rollback health=${JSON.stringify(ortAfterBad)}`);
  const settingsBad = await api(serverPort, 'GET', '/api/vision/settings', undefined, auth);
  expect(settingsBad.data.settings.activeModelId === altId && settingsBad.data.settings.activeModelName === 'alt-classes-yolov8n', 'settings rollback alt');
  const modelsBad = await api(serverPort, 'GET', '/api/vision/models', undefined, auth);
  expect(modelsBad.data.models.find((m) => m.id === altId).status === 'active' && modelsBad.data.models.find((m) => m.id === badId).status === 'disabled', 'db rollback alt');
  let detectAfterBad = null;
  if (sampleBase64) {
    const d2 = await api(serverPort, 'POST', '/api/vision/detect', { imageBase64: sampleBase64, conf: 0.35 }, auth);
    expect(d2.status === 200 && d2.data.ok === true, 'detect after failed switch');
    detectAfterBad = d2.data.detections.slice(0, 2).map((x) => x.label);
    expect(detectAfterBad.includes('alt_person'), `detect after rollback labels=${JSON.stringify(detectAfterBad)}`);
  }
  report.details.failedSwitch = { status: actBad.status, code: actBad.data.code, error: actBad.data.error, serviceAfter: { ready: ortAfterBad.ready, classesFirst: ortAfterBad.classes[0] }, detectAfterBad };
  report.checks.failedSwitchRollback = true;

  // Activate default model back -> labels person again, settings points default
  const actDefault = await api(serverPort, 'POST', `/api/vision/models/${defaultRow.id}/activate`, {}, auth);
  expect(actDefault.status === 200 && actDefault.data.ok === true && actDefault.data.model.name === 'yolov8n' && actDefault.data.settings.activeModelId === defaultRow.id, `activate default=${actDefault.status} ${JSON.stringify(actDefault.data)}`);
  expect(actDefault.data.service.classes[0] === 'person' && actDefault.data.health.classes[0] === 'person', 'default classes restored');
  let detectDefault = null;
  if (sampleBase64) {
    const d3 = await api(serverPort, 'POST', '/api/vision/detect', { imageBase64: sampleBase64, conf: 0.35 }, auth);
    expect(d3.status === 200 && d3.data.ok === true && d3.data.detections.some((x) => x.label === 'person'), 'default detect person');
    detectDefault = d3.data.detections.slice(0, 2).map((x) => ({ label: x.label, conf: x.conf }));
  }
  report.details.restoredDefault = { modelId: defaultRow.id, settingsActiveId: actDefault.data.settings.activeModelId, detectDefault };
  report.checks.restoreDefaultModel = true;

  // Coordinate params API readback + job-vision mapping behavior
  const camSet = await api(serverPort, 'POST', '/api/vision/settings', {
    hfovDeg: 90, cameraWidth: 320, cameraHeight: 240, focalLengthPx: 0, cameraHeight2: undefined,
  }, auth);
  expect(camSet.status === 200 && camSet.data.settings.hfovDeg === 90 && camSet.data.settings.cameraWidth === 320 && camSet.data.settings.cameraHeight === 240 && camSet.data.settings.focalLengthPx === 0, `camera params set=${JSON.stringify(camSet.data.settings)}`);
  const camGet = await api(serverPort, 'GET', '/api/vision/settings', undefined, auth);
  expect(camGet.data.settings.hfovDeg === 90 && camGet.data.settings.cameraWidth === 320 && camGet.data.settings.cameraHeight === 240 && camGet.data.settings.focalLengthPx === 0, 'camera params get');
  const visionMod = require(path.join(root, 'server', 'job-vision.js'));
  const companionMod = require(path.join(root, 'server', 'companion-direct.js'));
  const bLinear = visionMod.computeBearingDeg([0, 0, 0, 100], 320, 90);
  const bFocal = visionMod.computeBearingDeg([420, 0, 440, 100], 640, 60, { focalLengthPx: 500, cameraWidth: 640 });
  const bLinearDefault = visionMod.computeBearingDeg([420, 0, 440, 100], 640, 60);
  expect(bLinear === -45, `bearing hfov90=${bLinear}`);
  expect(Math.abs(bFocal - 12.41) < 0.02 && bFocal !== bLinearDefault, `focal bearing=${bFocal} linear=${bLinearDefault}`);
  const origCompanionCall = companionMod.call;
  const origFetch = global.fetch;
  companionMod.call = async () => ({ ok: true, data: { ok: true, irMm: 850 } });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/vision/frame')) return { ok: true, status: 200, headers: new Map([['x-frame-id', 'cam-f1'], ['x-ts', '1700000000000']]), arrayBuffer: async () => jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength) };
    if (u === 'http://stub-vision/detect') return { ok: true, status: 200, json: async () => ({ ok: true, ts: 1700000000000, detections: [{ label: 'person', conf: 0.9, bbox: [0, 0, 0, 100] }] }) };
    throw new Error(`unexpected ${u}`);
  };
  const fakeDbi = { kvGet: (k, fb) => (k === 'vision' ? { endpoint: 'http://stub-vision', hfovDeg: 90, cameraWidth: 320, cameraHeight: 240, focalLengthPx: 0, conf: 0.35, labels: [] } : fb) };
  const obsFallback = await visionMod.observe({ id: 1, sn: 'CAM01', ip: '127.0.0.1', settings: '{}' }, {}, { dbi: fakeDbi, sessionId: 'cam-test', nowMs: 1000000 });
  expect(obsFallback.result.width === 320 && obsFallback.result.height === 240, `camera resolution fallback=${obsFallback.result.width}x${obsFallback.result.height}`);
  expect(obsFallback.result.detections[0].bearingDeg === -45 && obsFallback.result.detections[0].bearingSource === 'bbox_center_fov', `observe hfov bearing=${JSON.stringify(obsFallback.result.detections[0])}`);
  const fakeDbiFocal = { kvGet: (k, fb) => (k === 'vision' ? { endpoint: 'http://stub-vision', hfovDeg: 60, cameraWidth: 640, cameraHeight: 480, focalLengthPx: 500, conf: 0.35, labels: [] } : fb) };
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/vision/frame')) return { ok: true, status: 200, headers: new Map([['x-frame-id', 'cam-f2'], ['x-ts', '1700000000001'], ['x-width', '640'], ['x-height', '480']]), arrayBuffer: async () => jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength) };
    if (u === 'http://stub-vision/detect') return { ok: true, status: 200, json: async () => ({ ok: true, ts: 1700000000001, detections: [{ label: 'person', conf: 0.9, bbox: [420, 0, 440, 100] }] }) };
    throw new Error(`unexpected ${u}`);
  };
  const obsFocal = await visionMod.observe({ id: 1, sn: 'CAM01', ip: '127.0.0.1', settings: '{}' }, {}, { dbi: fakeDbiFocal, sessionId: 'cam-test-f', nowMs: 1000000 });
  expect(Math.abs(obsFocal.result.detections[0].bearingDeg - 12.41) < 0.02 && obsFocal.result.detections[0].bearingSource === 'bbox_center_focal', `observe focal bearing=${JSON.stringify(obsFocal.result.detections[0])}`);
  global.fetch = origFetch;
  companionMod.call = origCompanionCall;
  visionMod.clearTracks();
  report.details.coordinates = {
    hfov90Bearing: bLinear, focalBearing: bFocal, linearDefaultBearing: bLinearDefault,
    observeFallback: { width: obsFallback.result.width, height: obsFallback.result.height, bearingDeg: obsFallback.result.detections[0].bearingDeg, bearingSource: obsFallback.result.detections[0].bearingSource, camera: obsFallback.result.camera },
    observeFocal: { bearingDeg: obsFocal.result.detections[0].bearingDeg, bearingSource: obsFocal.result.detections[0].bearingSource, camera: obsFocal.result.camera },
    groundCoordinateMapping: 'N/A (no camera extrinsics/intrinsics calibration, robot pose/height or SLAM; bbox center -> 1D bearing only; no 3D/ground/panorama coordinates fabricated)',
  };
  report.checks.coordinateParamsAndMapping = true;

  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.logs = srv && srv._logs ? srv._logs : undefined;
} finally {
  const stoppedServer = srv ? await stopChild(srv) : true;
  const stoppedVision = vision ? await stopChild(vision) : true;
  let tempRemoved = false;
  try {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tempRemoved = !tmpDir || !fs.existsSync(tmpDir);
  } catch { tempRemoved = false; }
  report.cleanup = { serverStopped: stoppedServer, visionStopped: stoppedVision, tempDirRemoved: tempRemoved, tempDir: path.basename(tmpDir) };
  if (!stoppedServer || !stoppedVision || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
