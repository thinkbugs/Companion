#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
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

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}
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
    signal: AbortSignal.timeout(25000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data };
}
async function loginAdmin(port, user) {
  const raw = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user.username, password: user.password }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await raw.json().catch(() => null);
  if (raw.status !== 200 || !data) throw new Error(`login failed ${user.username} HTTP ${raw.status}`);
  const m = /wc_sid=([^;]+)/.exec(raw.headers.get('set-cookie') || '');
  if (!m) throw new Error('login missing cookie');
  return { cookie: `wc_sid=${m[1]}`, csrf: data.csrf, user: data.user };
}
async function waitHttp(url, child, logs, checkFn) {
  const deadline = Date.now() + 30000;
  let lastErr = '';
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`process exited early code=${child.exitCode}: ${logs.join('').slice(-1200)}`);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1200) });
      if (r.status === 200) {
        const js = await r.json().catch(() => ({}));
        if (!checkFn || checkFn(js)) return js;
        lastErr = JSON.stringify(js).slice(0, 200);
      }
    } catch (e) { lastErr = e.message; }
    await sleep(200);
  }
  throw new Error(`health timeout ${url} (${lastErr}): ${logs.join('').slice(-1200)}`);
}
async function stopChild(child) {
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
  const admin = { username: 'admin', password: 'VisionModelV2@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-vision-models-v2-'));
  const defaultModel = path.join(root, 'vision', 'yolov8n.onnx');
  const customOnnx = path.join(root, 'vision', 'models', 'marker_box_yolov8n.onnx');
  const customPt = path.join(root, 'vision', 'models', 'marker_box_yolov8n.pt');
  const customClassesFile = path.join(root, 'vision', 'models', 'marker_box_classes.json');
  const customMetaFile = path.join(root, 'vision', 'models', 'marker_box_train_meta.json');
  const customTestJpg = path.join(root, 'vision', 'models', 'marker_box_test.jpg');
  const realSample = 'C:/temp/sample.jpg';

  // 1) Verify real second model artifacts and metadata
  expect(fs.existsSync(customOnnx), `custom ONNX missing: ${customOnnx}`);
  expect(fs.existsSync(customClassesFile), `custom classes missing: ${customClassesFile}`);
  expect(fs.existsSync(customMetaFile), `custom meta missing: ${customMetaFile}`);
  expect(fs.existsSync(customTestJpg), `custom test fixture missing: ${customTestJpg}`);
  const customClasses = JSON.parse(fs.readFileSync(customClassesFile, 'utf8'));
  expect(Array.isArray(customClasses) && customClasses.length === 2 && customClasses[0] === 'marker' && customClasses[1] === 'box', `custom classes=${JSON.stringify(customClasses)}`);
  const customMeta = JSON.parse(fs.readFileSync(customMetaFile, 'utf8'));
  const customSha = sha256File(customOnnx);
  expect(customMeta.onnx_sha256 === customSha, `custom meta sha mismatch ${customMeta.onnx_sha256} != ${customSha}`);
  const defaultShaBefore = sha256File(defaultModel);
  const testImageBase64 = fs.readFileSync(customTestJpg).toString('base64');
  const realSampleBase64 = fs.existsSync(realSample) ? fs.readFileSync(realSample).toString('base64') : '';
  report.details.secondModel = {
    onnx: { path: customOnnx, bytes: fs.statSync(customOnnx).size, sha256: customSha },
    pt: fs.existsSync(customPt) ? { path: customPt, bytes: fs.statSync(customPt).size, sha256: sha256File(customPt) } : null,
    classes: customClasses,
    classesFile: { path: customClassesFile, sha256: sha256File(customClassesFile) },
    meta: {
      path: customMetaFile, sha256: sha256File(customMetaFile),
      base_model: customMeta.base_model, base_model_sha256: customMeta.base_model_sha256,
      dataset: customMeta.dataset, training: customMeta.training, val_metrics: customMeta.val_metrics,
    },
    testFixture: { path: customTestJpg, bytes: fs.statSync(customTestJpg).size, sha256: sha256File(customTestJpg) },
    realSamplePresent: !!realSampleBase64,
  };
  report.checks.secondModelArtifacts = true;

  // 2) Start isolated ORT service with default model
  const visionLogs = [];
  const pyExe = 'C:\\temp\\vision-venv\\Scripts\\python.exe';
  vision = spawn(pyExe, ['-m', 'uvicorn', 'app_ort:app', '--host', '127.0.0.1', '--port', String(visionPort)], {
    cwd: path.join(root, 'vision'),
    env: { ...process.env, YOLO_ONNX_MODEL: defaultModel, YOLO_CLASSES_FILE: '', YOLO_CLASSES_JSON: '', ORT_INTRA_THREADS: '2' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  vision.stdout.on('data', (c) => { visionLogs.push(String(c)); if (visionLogs.length > 200) visionLogs.shift(); });
  vision.stderr.on('data', (c) => { visionLogs.push(String(c)); if (visionLogs.length > 200) visionLogs.shift(); });
  const health0 = await waitHttp(`http://127.0.0.1:${visionPort}/health`, vision, visionLogs, (d) => d.ready === true);
  expect(health0.status === 'ready' && health0.classes.length === 80 && health0.classes[0] === 'person', `ORT default health=${JSON.stringify(health0).slice(0, 300)}`);
  report.details.ortInitial = { status: health0.status, classesCount: health0.classes.length, firstClass: health0.classes[0], model: health0.model, classesSource: health0.classesSource };
  report.checks.ortStartedDefault = true;

  // 3) Start isolated wukong server
  const cfgPath = path.join(tmpDir, 'config.json');
  const cfg = {
    host: '127.0.0.1', port: serverPort,
    hubUrl: 'http://127.0.0.1:1', hubToken: 'vision-models-v2-hub',
    aicontrolUrl: `http://127.0.0.1:${serverPort}`, controlMode: 'companion',
    companionPort: 1, companionToken: '', sessionTtlHours: 1, admin,
    robots: [{ sn: 'ISOLATEDVISIONV2', name: '隔离视觉模型V2设备', ip: '127.0.0.1', sdkPort: 8800 }],
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  const srvLogs = [];
  srv = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: {
      ...process.env, WC_DATA_DIR: tmpDir, WC_CONFIG_FILE: cfgPath,
      WC_DISABLE_HUB_SYNC: '1', WC_DISABLE_AICONTROL_SYNC: '1',
      WC_PORT: String(serverPort), WC_HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout.on('data', (c) => { srvLogs.push(String(c)); if (srvLogs.length > 200) srvLogs.shift(); });
  srv.stderr.on('data', (c) => { srvLogs.push(String(c)); if (srvLogs.length > 200) srvLogs.shift(); });
  await waitHttp(`http://127.0.0.1:${serverPort}/api/health`, srv, srvLogs, (d) => d.ok === true);
  const auth = await loginAdmin(serverPort, admin);
  report.isolated = { visionPort, serverPort, dataDir: path.basename(tmpDir) };
  report.checks.serverHealth = true;

  const setVision = await api(serverPort, 'POST', '/api/vision/settings', {
    endpoint: `http://127.0.0.1:${visionPort}`, conf: 0.35, labels: [],
    hfovDeg: 60, cameraWidth: 640, cameraHeight: 480, focalLengthPx: 0,
  }, auth);
  expect(setVision.status === 200 && setVision.data.settings.endpoint === `http://127.0.0.1:${visionPort}`, `vision settings save=${setVision.status}`);
  const models0 = await api(serverPort, 'GET', '/api/vision/models', undefined, auth);
  const defaultRow = models0.data.models.find((m) => m.name === 'yolov8n');
  expect(defaultRow && defaultRow.status === 'active' && defaultRow.classesCount === 80 && defaultRow.classes[0] === 'person', `defaultRow=${JSON.stringify(defaultRow && { id: defaultRow.id, status: defaultRow.status, classesCount: defaultRow.classesCount })}`);

  // 4) Baseline inference with default COCO model on synthetic test + real sample
  const detDefaultSynthetic = await api(serverPort, 'POST', '/api/vision/detect', { imageBase64: testImageBase64, conf: 0.35 }, auth);
  expect(detDefaultSynthetic.status === 200 && detDefaultSynthetic.data.ok === true && Array.isArray(detDefaultSynthetic.data.detections), `default synthetic detect=${detDefaultSynthetic.status}`);
  const defaultSyntheticLabels = detDefaultSynthetic.data.detections.map((d) => d.label);
  expect(!defaultSyntheticLabels.includes('marker') && !defaultSyntheticLabels.includes('box'), `default synthetic labels=${JSON.stringify(defaultSyntheticLabels)}`);
  let detDefaultReal = null;
  if (realSampleBase64) {
    detDefaultReal = await api(serverPort, 'POST', '/api/vision/detect', { imageBase64: realSampleBase64, conf: 0.35 }, auth);
    expect(detDefaultReal.status === 200 && detDefaultReal.data.ok === true, `default real detect=${detDefaultReal.status}`);
  }
  const defaultRealLabels = detDefaultReal ? detDefaultReal.data.detections.map((d) => d.label) : [];
  report.details.defaultBaseline = {
    synthetic: { detections: detDefaultSynthetic.data.detections.slice(0, 5).map((d) => ({ label: d.label, conf: d.conf })), labels: defaultSyntheticLabels },
    realSample: detDefaultReal ? { detections: detDefaultReal.data.detections.slice(0, 5).map((d) => ({ label: d.label, conf: d.conf })), labels: defaultRealLabels } : null,
  };
  report.checks.defaultBaselineDetect = true;

  // 5) Register real custom second model
  const reg = await api(serverPort, 'POST', '/api/vision/models', {
    name: 'marker-box-yolov8n', version: 'custom-2cls-v1',
    modelPath: 'vision/models/marker_box_yolov8n.onnx',
    classesFile: 'vision/models/marker_box_classes.json',
  }, auth);
  expect(reg.status === 200 && reg.data.ok === true && reg.data.model.name === 'marker-box-yolov8n' && reg.data.model.status === 'disabled', `register custom=${reg.status} ${JSON.stringify(reg.data)}`);
  expect(JSON.stringify(reg.data.model.classes) === JSON.stringify(['marker', 'box']) && reg.data.model.classesCount === 2, `custom classes=${JSON.stringify(reg.data.model.classes)}`);
  expect(reg.data.model.model_path === customOnnx && reg.data.model.classes_file === customClassesFile, `custom paths=${reg.data.model.model_path} / ${reg.data.model.classes_file}`);
  const customId = reg.data.model.id;
  report.details.registered = { id: customId, name: reg.data.model.name, version: reg.data.model.version, classes: reg.data.model.classes, modelPath: reg.data.model.model_path, classesFile: reg.data.model.classes_file };
  report.checks.registerRealCustomModel = true;

  // 6) Auth/permission/validation errors for delete & disable
  const delAnon = await api(serverPort, 'DELETE', `/api/vision/models/${customId}`);
  expect(delAnon.status === 401, `delete anon=${delAnon.status}`);
  const disAnon = await api(serverPort, 'POST', `/api/vision/models/${customId}/disable`, {});
  expect(disAnon.status === 401, `disable anon=${disAnon.status}`);
  const auditorName = `vision_auditor_${crypto.randomBytes(3).toString('hex')}`;
  const auditorPass = 'Auditor@2026';
  const createAuditor = await api(serverPort, 'POST', '/api/users', { username: auditorName, password: auditorPass, role: 'auditor', displayName: '视觉只读审计' }, auth);
  expect(createAuditor.status === 200 && createAuditor.data.ok === true, `create auditor=${createAuditor.status} ${JSON.stringify(createAuditor.data)}`);
  const auditor = await loginAdmin(serverPort, { username: auditorName, password: auditorPass });
  const del403 = await api(serverPort, 'DELETE', `/api/vision/models/${customId}`, undefined, auditor);
  expect(del403.status === 403, `delete auditor=${del403.status} ${JSON.stringify(del403.data)}`);
  const dis403 = await api(serverPort, 'POST', `/api/vision/models/${customId}/disable`, {}, auditor);
  expect(dis403.status === 403, `disable auditor=${dis403.status} ${JSON.stringify(dis403.data)}`);
  const badIdDel = await api(serverPort, 'DELETE', '/api/vision/models/abc', undefined, auth);
  expect(badIdDel.status === 400 && badIdDel.data.code === 'invalid_model_id', `delete bad id=${badIdDel.status} ${JSON.stringify(badIdDel.data)}`);
  const zeroIdDis = await api(serverPort, 'POST', '/api/vision/models/0/disable', {}, auth);
  expect(zeroIdDis.status === 400 && zeroIdDis.data.code === 'invalid_model_id', `disable bad id=${zeroIdDis.status}`);
  const missDel = await api(serverPort, 'DELETE', '/api/vision/models/999999', undefined, auth);
  expect(missDel.status === 404 && missDel.data.code === 'model_not_found', `delete missing=${missDel.status}`);
  const missDis = await api(serverPort, 'POST', '/api/vision/models/999999/disable', {}, auth);
  expect(missDis.status === 404 && missDis.data.code === 'model_not_found', `disable missing=${missDis.status}`);
  const defDel = await api(serverPort, 'DELETE', `/api/vision/models/${defaultRow.id}`, undefined, auth);
  expect(defDel.status === 409 && defDel.data.code === 'default_model_protected', `delete default=${defDel.status} ${JSON.stringify(defDel.data)}`);
  const defDis = await api(serverPort, 'POST', `/api/vision/models/${defaultRow.id}/disable`, {}, auth);
  expect(defDis.status === 409 && defDis.data.code === 'default_model_protected', `disable default=${defDis.status} ${JSON.stringify(defDis.data)}`);
  report.details.deleteDisableValidation = {
    anon: { delete: delAnon.status, disable: disAnon.status },
    auditor: { username: auditorName, delete: del403.status, disable: dis403.status },
    badId: { delete: { status: badIdDel.status, code: badIdDel.data.code }, disable: { status: zeroIdDis.status, code: zeroIdDis.data.code } },
    missing: { delete: missDel.status, disable: missDis.status },
    defaultProtected: { delete: { status: defDel.status, code: defDel.data.code }, disable: { status: defDis.status, code: defDis.data.code } },
  };
  report.checks.deleteDisableAuthValidation = true;

  // 7) Disable / delete success on non-default non-active temp models + audit
  const tempDis = await api(serverPort, 'POST', '/api/vision/models', {
    name: 'temp-disable-probe', version: 'probe', modelPath: 'vision/models/marker_box_yolov8n.onnx',
    classes: ['marker', 'box'], endpoint: `http://127.0.0.1:${visionPort}`,
  }, auth);
  expect(tempDis.status === 200, `register temp disable=${tempDis.status}`);
  const tempDisId = tempDis.data.model.id;
  const disOk = await api(serverPort, 'POST', `/api/vision/models/${tempDisId}/disable`, {}, auth);
  expect(disOk.status === 200 && disOk.data.ok === true && disOk.data.model.status === 'disabled' && disOk.data.model.endpoint === '' && disOk.data.changed === true && disOk.data.fileKept === true, `disable ok=${disOk.status} ${JSON.stringify(disOk.data)}`);
  const disAgain = await api(serverPort, 'POST', `/api/vision/models/${tempDisId}/disable`, {}, auth);
  expect(disAgain.status === 200 && disAgain.data.ok === true && disAgain.data.changed === false, `disable idempotent=${disAgain.status} ${JSON.stringify(disAgain.data)}`);

  const tempDel = await api(serverPort, 'POST', '/api/vision/models', {
    name: 'temp-delete-probe', version: 'probe', modelPath: 'vision/models/marker_box_yolov8n.onnx',
    classes: ['marker', 'box'],
  }, auth);
  expect(tempDel.status === 200, `register temp delete=${tempDel.status}`);
  const tempDelId = tempDel.data.model.id;
  const delOk = await api(serverPort, 'DELETE', `/api/vision/models/${tempDelId}`, undefined, auth);
  expect(delOk.status === 200 && delOk.data.ok === true && delOk.data.deleted === 1 && delOk.data.fileKept === true && delOk.data.name === 'temp-delete-probe', `delete ok=${delOk.status} ${JSON.stringify(delOk.data)}`);
  const delAgain = await api(serverPort, 'DELETE', `/api/vision/models/${tempDelId}`, undefined, auth);
  expect(delAgain.status === 404, `delete again=${delAgain.status}`);
  const listAfterTemp = await api(serverPort, 'GET', '/api/vision/models', undefined, auth);
  expect(!listAfterTemp.data.models.some((m) => m.id === tempDelId) && listAfterTemp.data.models.some((m) => m.id === customId), 'list after temp delete');
  const auditDel = await api(serverPort, 'GET', '/api/audit?action=vision.model.delete&limit=50', undefined, auth);
  const delLogs = (auditDel.data && auditDel.data.logs) || [];
  expect(delLogs.some((l) => l.target === String(tempDelId) && l.detail && l.detail.ok === true && l.detail.name === 'temp-delete-probe' && l.detail.fileKept === true), 'audit delete ok');
  const auditDis = await api(serverPort, 'GET', '/api/audit?action=vision.model.disable&limit=50', undefined, auth);
  const disLogs = (auditDis.data && auditDis.data.logs) || [];
  expect(disLogs.some((l) => l.target === String(tempDisId) && l.detail && l.detail.ok === true && l.detail.name === 'temp-disable-probe'), 'audit disable ok');
  report.details.disableDeleteSuccess = {
    disable: { id: tempDisId, first: { status: disOk.status, changed: disOk.data.changed, statusAfter: disOk.data.model.status, endpointAfter: disOk.data.model.endpoint, fileKept: disOk.data.fileKept }, second: { status: disAgain.status, changed: disAgain.data.changed } },
    delete: { id: tempDelId, first: { status: delOk.status, deleted: delOk.data.deleted, fileKept: delOk.data.fileKept }, second: { status: delAgain.status } },
    audit: { deleteLogs: delLogs.length, disableLogs: disLogs.length },
  };
  report.checks.disableDeleteSuccessAndAudit = true;

  // 8) Activate real custom model -> ORT hot switch -> inference difference
  const actCustom = await api(serverPort, 'POST', `/api/vision/models/${customId}/activate`, {}, auth);
  expect(actCustom.status === 200 && actCustom.data.ok === true && actCustom.data.model.status === 'active', `activate custom=${actCustom.status} ${JSON.stringify(actCustom.data)}`);
  expect(JSON.stringify(actCustom.data.service.classes) === JSON.stringify(['marker', 'box']) && actCustom.data.service.classesSource.startsWith('file:'), `custom service=${JSON.stringify(actCustom.data.service)}`);
  expect(actCustom.data.settings.activeModelId === customId && actCustom.data.settings.activeModelName === 'marker-box-yolov8n', `settings after custom=${JSON.stringify(actCustom.data.settings)}`);
  const ortCustom = await (await fetch(`http://127.0.0.1:${visionPort}/model`)).json();
  expect(ortCustom.ready === true && ortCustom.model === customOnnx && JSON.stringify(ortCustom.classes) === JSON.stringify(['marker', 'box']), `ORT custom model=${JSON.stringify(ortCustom)}`);
  const detCustomSynthetic = await api(serverPort, 'POST', '/api/vision/detect', { imageBase64: testImageBase64, conf: 0.35 }, auth);
  expect(detCustomSynthetic.status === 200 && detCustomSynthetic.data.ok === true, `custom synthetic detect=${detCustomSynthetic.status} ${JSON.stringify(detCustomSynthetic.data)}`);
  const customSyntheticDets = detCustomSynthetic.data.detections;
  const customSyntheticLabels = customSyntheticDets.map((d) => d.label);
  expect(customSyntheticLabels.includes('marker') && customSyntheticLabels.includes('box'), `custom synthetic labels=${JSON.stringify(customSyntheticLabels)}`);
  expect(customSyntheticLabels.every((l) => ['marker', 'box'].includes(l)), `custom labels non-custom=${JSON.stringify(customSyntheticLabels)}`);
  expect(JSON.stringify(customSyntheticLabels.slice().sort()) !== JSON.stringify(defaultSyntheticLabels.slice().sort()) && defaultSyntheticLabels.length === 0, `synthetic label diff default=${JSON.stringify(defaultSyntheticLabels)} custom=${JSON.stringify(customSyntheticLabels)}`);
  let customReal = null;
  if (realSampleBase64) {
    const detCustomReal = await api(serverPort, 'POST', '/api/vision/detect', { imageBase64: realSampleBase64, conf: 0.35 }, auth);
    expect(detCustomReal.status === 200 && detCustomReal.data.ok === true, `custom real detect=${detCustomReal.status}`);
    const labels = detCustomReal.data.detections.map((d) => d.label);
    expect(labels.every((l) => ['marker', 'box'].includes(l)) && !labels.includes('person'), `custom real labels=${JSON.stringify(labels)} default=${JSON.stringify(defaultRealLabels)}`);
    expect(JSON.stringify(labels.slice().sort()) !== JSON.stringify(defaultRealLabels.slice().sort()), `real label diff custom=${JSON.stringify(labels)} default=${JSON.stringify(defaultRealLabels)}`);
    customReal = { detections: detCustomReal.data.detections.slice(0, 5).map((d) => ({ label: d.label, conf: d.conf, bbox: d.bbox })), labels };
  }
  report.details.realCustomActive = {
    modelId: customId, service: { classes: actCustom.data.service.classes, classesSource: actCustom.data.service.classesSource, previous: actCustom.data.service.previous || null },
    ortModel: { model: ortCustom.model, classes: ortCustom.classes, classesSource: ortCustom.classesSource },
    syntheticDetections: customSyntheticDets.slice(0, 5).map((d) => ({ label: d.label, conf: d.conf, bbox: d.bbox })),
    realSampleDetections: customReal,
    defaultBaseline: { syntheticLabels: defaultSyntheticLabels, realLabels: defaultRealLabels },
  };
  report.checks.realCustomHotSwitchInference = true;

  // 9) Active model protected from delete/disable
  const delActive = await api(serverPort, 'DELETE', `/api/vision/models/${customId}`, undefined, auth);
  expect(delActive.status === 409 && delActive.data.code === 'model_active', `delete active=${delActive.status} ${JSON.stringify(delActive.data)}`);
  const disActive = await api(serverPort, 'POST', `/api/vision/models/${customId}/disable`, {}, auth);
  expect(disActive.status === 409 && disActive.data.code === 'model_active', `disable active=${disActive.status} ${JSON.stringify(disActive.data)}`);
  const modelsActive = await api(serverPort, 'GET', '/api/vision/models', undefined, auth);
  expect(modelsActive.data.models.find((m) => m.id === customId).status === 'active', 'active preserved after refused delete/disable');
  report.details.activeProtection = { delete: { status: delActive.status, code: delActive.data.code }, disable: { status: disActive.status, code: disActive.data.code } };
  report.checks.activeModelProtected = true;

  // 10) Failed switch rollback while real custom model active
  const regBad = await api(serverPort, 'POST', '/api/vision/models', {
    name: 'bad-count-probe', version: 'probe', modelPath: 'vision/models/marker_box_yolov8n.onnx', classes: ['only_one'],
  }, auth);
  expect(regBad.status === 200, `register bad count=${regBad.status}`);
  const badId = regBad.data.model.id;
  const actBad = await api(serverPort, 'POST', `/api/vision/models/${badId}/activate`, {}, auth);
  expect(actBad.status === 400 && actBad.data.ok === false && actBad.data.code === 'model_switch_failed' && /classes mismatch/i.test(String(actBad.data.error || '')), `activate bad=${actBad.status} ${JSON.stringify(actBad.data)}`);
  const ortAfterBad = await (await fetch(`http://127.0.0.1:${visionPort}/health`)).json();
  expect(ortAfterBad.ready === true && JSON.stringify(ortAfterBad.classes) === JSON.stringify(['marker', 'box']), `rollback health=${JSON.stringify(ortAfterBad).slice(0, 300)}`);
  const settingsAfterBad = await api(serverPort, 'GET', '/api/vision/settings', undefined, auth);
  expect(settingsAfterBad.data.settings.activeModelId === customId, 'settings rollback custom');
  const detAfterBad = await api(serverPort, 'POST', '/api/vision/detect', { imageBase64: testImageBase64, conf: 0.35 }, auth);
  expect(detAfterBad.status === 200 && detAfterBad.data.detections.some((d) => d.label === 'marker') && detAfterBad.data.detections.some((d) => d.label === 'box'), 'detect after failed switch keeps custom');
  const delBad = await api(serverPort, 'DELETE', `/api/vision/models/${badId}`, undefined, auth);
  expect(delBad.status === 200 && delBad.data.deleted === 1, `delete bad probe=${delBad.status}`);
  report.details.failedSwitchRollback = {
    status: actBad.status, code: actBad.data.code, error: actBad.data.error,
    serviceAfter: { ready: ortAfterBad.ready, classes: ortAfterBad.classes },
    settingsActiveModelId: settingsAfterBad.data.settings.activeModelId,
    detectAfterLabels: detAfterBad.data.detections.map((d) => d.label),
    badDeletedStatus: delBad.status,
  };
  report.checks.failedSwitchRollback = true;

  // 11) Restore default model -> confirm COCO inference + then delete custom succeeds
  const actDefault = await api(serverPort, 'POST', `/api/vision/models/${defaultRow.id}/activate`, {}, auth);
  expect(actDefault.status === 200 && actDefault.data.ok === true && actDefault.data.model.name === 'yolov8n' && actDefault.data.service.classes[0] === 'person', `activate default=${actDefault.status} ${JSON.stringify(actDefault.data).slice(0, 500)}`);
  expect(actDefault.data.settings.activeModelId === defaultRow.id, 'settings active default');
  const ortDefault = await (await fetch(`http://127.0.0.1:${visionPort}/model`)).json();
  expect(ortDefault.ready === true && ortDefault.model === defaultModel && ortDefault.classes[0] === 'person' && ortDefault.classes.length === 80, `ORT default restored=${JSON.stringify(ortDefault).slice(0, 300)}`);
  const detDefault2 = await api(serverPort, 'POST', '/api/vision/detect', { imageBase64: testImageBase64, conf: 0.35 }, auth);
  const default2Labels = detDefault2.data.detections.map((d) => d.label);
  expect(!default2Labels.includes('marker') && !default2Labels.includes('box'), `default restored synthetic labels=${JSON.stringify(default2Labels)}`);
  let defaultReal2 = null;
  if (realSampleBase64) {
    const d = await api(serverPort, 'POST', '/api/vision/detect', { imageBase64: realSampleBase64, conf: 0.35 }, auth);
    defaultReal2 = d.data.detections.map((x) => x.label);
    expect(defaultReal2.includes('person'), `default restored real labels=${JSON.stringify(defaultReal2)}`);
  }
  const delCustom = await api(serverPort, 'DELETE', `/api/vision/models/${customId}`, undefined, auth);
  expect(delCustom.status === 200 && delCustom.data.ok === true && delCustom.data.deleted === 1 && delCustom.data.fileKept === true && delCustom.data.modelPath === customOnnx, `delete custom after restore=${delCustom.status} ${JSON.stringify(delCustom.data)}`);
  expect(fs.existsSync(customOnnx) && sha256File(customOnnx) === customSha, 'custom model file retained unchanged after registry delete');
  const listFinal = await api(serverPort, 'GET', '/api/vision/models', undefined, auth);
  const finalModels = listFinal.data.models;
  expect(finalModels.some((m) => m.name === 'yolov8n' && m.status === 'active') && !finalModels.some((m) => m.id === customId), `final models=${JSON.stringify(finalModels.map((m) => ({ id: m.id, name: m.name, status: m.status })))}`);
  expect(sha256File(defaultModel) === defaultShaBefore, 'default ONNX unchanged');
  const detDefaultAfterDelete = await api(serverPort, 'POST', '/api/vision/detect', { imageBase64: realSampleBase64 || testImageBase64, conf: 0.35 }, auth);
  expect(detDefaultAfterDelete.status === 200 && detDefaultAfterDelete.data.ok === true, 'default detect works after custom delete');
  const auditDel2 = await api(serverPort, 'GET', '/api/audit?action=vision.model.delete&limit=100', undefined, auth);
  const delLogs2 = (auditDel2.data && auditDel2.data.logs) || [];
  expect(delLogs2.some((l) => l.target === String(customId) && l.detail && l.detail.ok === true && l.detail.name === 'marker-box-yolov8n' && l.detail.fileKept === true), 'audit delete custom success');
  expect(delLogs2.some((l) => l.target === String(defaultRow.id) && l.detail && l.detail.ok === false && l.detail.code === 'default_model_protected'), 'audit delete default refusal');
  expect(delLogs2.some((l) => l.target === String(customId) && l.detail && l.detail.ok === false && l.detail.code === 'model_active'), 'audit delete active refusal');
  const auditDis2 = await api(serverPort, 'GET', '/api/audit?action=vision.model.disable&limit=100', undefined, auth);
  const disLogs2 = (auditDis2.data && auditDis2.data.logs) || [];
  expect(disLogs2.some((l) => l.target === String(defaultRow.id) && l.detail && l.detail.ok === false && l.detail.code === 'default_model_protected'), 'audit disable default refusal');
  expect(disLogs2.some((l) => l.target === String(customId) && l.detail && l.detail.ok === false && l.detail.code === 'model_active'), 'audit disable active refusal');
  report.details.restoreAndDelete = {
    defaultRestored: { activeModelId: actDefault.data.settings.activeModelId, ortModel: ortDefault.model, ortFirstClass: ortDefault.classes[0], syntheticLabels: default2Labels, realLabels: defaultReal2 },
    customDeleted: { status: delCustom.status, deleted: delCustom.data.deleted, fileKept: delCustom.data.fileKept, fileStillExists: fs.existsSync(customOnnx), fileSha256Same: sha256File(customOnnx) === customSha },
    finalModels: finalModels.map((m) => ({ id: m.id, name: m.name, status: m.status, classesCount: m.classesCount })),
    audit: { deleteLogs: delLogs2.length, disableLogs: disLogs2.length, deleteFailureCodes: delLogs2.filter((l) => l.detail && l.detail.ok === false).map((l) => l.detail.code), disableFailureCodes: disLogs2.filter((l) => l.detail && l.detail.ok === false).map((l) => l.detail.code) },
  };
  report.checks.restoreDefaultAndDeleteCustom = true;

  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.ok = false;
  report.status = 'FAIL';
} finally {
  const stoppedServer = srv ? await stopChild(srv) : true;
  const stoppedVision = vision ? await stopChild(vision) : true;
  let tempRemoved = false;
  try {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tempRemoved = !tmpDir || !fs.existsSync(tmpDir);
  } catch { tempRemoved = false; }
  report.cleanup = { serverStopped: stoppedServer, visionStopped: stoppedVision, tempDirRemoved: tempRemoved, tempDir: tmpDir ? path.basename(tmpDir) : '', customModelKept: true, note: 'isolated temp DB/server/ORT cleaned; vision/models second model artifacts retained by design' };
  if (!stoppedServer || !stoppedVision || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
