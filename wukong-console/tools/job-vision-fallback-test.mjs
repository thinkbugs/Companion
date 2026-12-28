#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const companion = require(path.join(root, 'server/companion-direct.js'));
const vision = require(path.join(root, 'server/job-vision.js'));
const jobTools = require(path.join(root, 'server/job-tools.js'));

function argValue(name, fallback = '') {
  const argv = process.argv.slice(2);
  const pref = `--${name}=`;
  const eq = argv.find((a) => a.startsWith(pref));
  if (eq !== undefined) return eq.slice(pref.length);
  const idx = argv.indexOf(`--${name}`);
  return idx >= 0 && argv[idx + 1] !== undefined ? argv[idx + 1] : fallback;
}
const OUT = argValue('out', '');
const report = { ok: false, status: 'FAIL', checks: {}, details: {} };

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
const fakeDbi = {
  kvGet: (key, fb) => (key === 'vision' ? { endpoint: 'http://stub-vision', conf: 0.35, labels: [], hfovDeg: 60, trackIouThreshold: 0.3, trackTtlMs: 30000 } : fb),
};
const device = { id: 1, sn: 'FALLBACK001', ip: '127.0.0.1', settings: '{}' };
const fakeToolDb = (mockMode) => ({
  kvGet: (key, fb) => (key === 'job.mock' ? mockMode : fb),
  get: (sql, ...args) => {
    if (sql.includes('FROM job_tools')) {
      return { id: 1, name: String(args[0] || 'find'), risk_level: 'low', enabled: 1, requires_approval: 0, timeout_ms: 20000 };
    }
    return null;
  },
  run: () => ({ changes: 1, lastInsertRowid: 1 }),
});

let fetchMode = 'ok';
let localMode = 'ok';
const companionCalls = [];
let localPayload = {
  ok: true, source: 'local_ir_face', fallback: true, ts: 1700000000999,
  irMm: 1200, faces: 1, personPresent: true, obstacle: false, confidence: null, bbox: null,
};

const origCompanionCall = companion.call;
const origFetch = global.fetch;
companion.call = async (dev, pathname, params, timeout) => {
  companionCalls.push({ pathname, params, timeout });
  if (pathname === '/api/vision/local') {
    if (localMode === 'ok') return { ok: true, status: 200, data: localPayload };
    if (localMode === 'privacy403') return { ok: false, status: 403, data: { ok: false, code: 'privacy_mode', message: '隐私模式已开启' } };
    return { ok: false, status: 503, data: { ok: false, code: 'companion_offline', error: '伴侣不可达' } };
  }
  if (pathname === '/api/sensor') return { ok: true, status: 200, data: { ok: true, irMm: 1200 } };
  return { ok: false, status: 404, data: { ok: false, error: 'no route' } };
};
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('/api/vision/frame')) {
    if (fetchMode === 'frame_fail') throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    return {
      ok: true, status: 200,
      headers: new Map([['x-frame-id', 'fb-frame-1'], ['x-ts', '1700000000111'], ['x-width', '640'], ['x-height', '480']]),
      arrayBuffer: async () => jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength),
    };
  }
  if (u === 'http://stub-vision/detect') {
    if (fetchMode === 'detect_timeout') throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    if (fetchMode === 'detect_503') return { ok: false, status: 503, json: async () => ({ ok: false, error: 'vision down' }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, ts: 1700000000111, frameId: 'fb-frame-1', width: 640, height: 480, detections: [{ label: 'person', conf: 0.9, bbox: [100, 100, 300, 400] }] }) };
  }
  throw new Error(`unexpected fetch ${u}`);
};

(async () => {
  try {
    assert.equal(vision.settings(fakeDbi).hfovDeg, 60);

    // 1) detect HTTP 503 -> local fallback success; see exact contract and no fake bbox/conf
    fetchMode = 'detect_503';
    localMode = 'ok';
    companionCalls.length = 0;
    const seeFb = await vision.see(device, { labels: ['person'] }, { dbi: fakeDbi, sessionId: 'fb-s1' });
    assert.equal(seeFb.fallback, 'ir+face');
    assert.deepEqual(seeFb.detections, []);
    assert.equal(seeFb.warning, '视觉服务不可用，已用本地 IR+人脸计数兜底');
    assert.deepEqual(seeFb.local, { irMm: 1200, faces: 1, personPresent: true, obstacle: false });
    assert.equal(seeFb.ts, 1700000000999);
    assert.equal(Object.prototype.hasOwnProperty.call(seeFb, 'confidence'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(seeFb, 'bbox'), false);
    assert.equal(seeFb.frameId, undefined);
    assert.equal(companionCalls.filter((c) => c.pathname === '/api/vision/local').length, 1);
    report.details.seeFallback = seeFb;

    // 2) frame failure -> local fallback success as well
    fetchMode = 'frame_fail';
    const seeFrameFb = await vision.see(device, {}, { dbi: fakeDbi, sessionId: 'fb-s2' });
    assert.equal(seeFrameFb.fallback, 'ir+face');
    assert.deepEqual(seeFrameFb.detections, []);
    report.details.frameFailureFallback = seeFrameFb;

    // 3) local failure (offline) -> original vision error returned honestly
    fetchMode = 'detect_timeout';
    localMode = 'offline503';
    let err503 = null;
    try { await vision.see(device, {}, { dbi: fakeDbi, sessionId: 'fb-s3' }); } catch (e) { err503 = e; }
    assert.ok(err503, 'local unavailable should throw');
    assert.equal(err503.code, 'vision_unavailable');
    assert.match(err503.message, /视觉服务/);
    report.details.localUnavailableError = { code: err503.code, message: err503.message };

    // 4) local 403 privacy -> original vision error returned honestly (no fabricated fallback)
    fetchMode = 'detect_503';
    localMode = 'privacy403';
    let err403 = null;
    try { await vision.see(device, {}, { dbi: fakeDbi, sessionId: 'fb-s4' }); } catch (e) { err403 = e; }
    assert.ok(err403, 'privacy 403 should throw');
    assert.equal(err403.code, 'vision_unavailable');
    report.details.localPrivacy403Error = { code: err403.code, message: err403.message };
    report.checks.seeFallbackAndErrors = true;

    // 5) find('person') uses personPresent; other label honest null; preserve fallback metadata
    fetchMode = 'detect_503';
    localMode = 'ok';
    localPayload = { ok: true, source: 'local_ir_face', fallback: true, ts: 1700000001001, irMm: 950, faces: 1, personPresent: true, obstacle: false, confidence: null, bbox: null };
    const findPerson = await jobTools.execute({ dbi: fakeToolDb(false), device, name: 'find', args: { label: 'person' }, sessionId: '' });
    assert.equal(findPerson.ok, true);
    assert.equal(findPerson.data.found, true);
    assert.equal(findPerson.data.detection, null);
    assert.equal(findPerson.data.fallback, 'ir+face');
    assert.equal(findPerson.data.local.personPresent, true);
    assert.equal(findPerson.data.local.irMm, 950);
    report.details.findPerson = findPerson.data;

    localPayload = { ok: true, source: 'local_ir_face', fallback: true, ts: 1700000001002, irMm: 950, faces: 0, personPresent: false, obstacle: false, confidence: null, bbox: null };
    const findNoPerson = await jobTools.execute({ dbi: fakeToolDb(false), device, name: 'find', args: { label: 'person' }, sessionId: '' });
    assert.equal(findNoPerson.ok, true);
    assert.equal(findNoPerson.data.found, false);

    const findOther = await jobTools.execute({ dbi: fakeToolDb(false), device, name: 'find', args: { label: 'cup' }, sessionId: '' });
    assert.equal(findOther.ok, true);
    assert.equal(findOther.data.found, null);
    assert.equal(findOther.data.detection, null);
    assert.equal(findOther.data.supported, false);
    assert.equal(findOther.data.label, 'cup');
    report.details.findOther = findOther.data;

    localPayload = { ok: true, source: 'local_ir_face', fallback: true, ts: 1700000001003, irMm: -1, faces: -1, personPresent: null, obstacle: null, confidence: null, bbox: null };
    const findUnknown = await jobTools.execute({ dbi: fakeToolDb(false), device, name: 'find', args: { label: 'person' }, sessionId: '' });
    assert.equal(findUnknown.ok, true);
    assert.equal(findUnknown.data.found, null);
    assert.equal(findUnknown.data.local.personPresent, null);
    report.checks.findFallbackSemantics = true;

    // 6) mock mode does not call vision/local at all
    companionCalls.length = 0;
    let fetchCallsDuringMock = 0;
    const origFetchNow = global.fetch;
    global.fetch = async () => { fetchCallsDuringMock += 1; throw new Error('mock should not fetch'); };
    const mockFind = await jobTools.execute({ dbi: fakeToolDb(true), device, name: 'find', args: { label: 'person' }, sessionId: '' });
    global.fetch = origFetchNow;
    assert.equal(mockFind.ok, true);
    assert.equal(mockFind.data.found, true);
    assert.equal(mockFind.data.fallback, undefined);
    assert.equal(mockFind.data.local, undefined);
    assert.equal(companionCalls.length, 0);
    assert.equal(fetchCallsDuringMock, 0);
    report.details.mockFind = mockFind.data;
    report.checks.mockNoFallback = true;

    // 7) direct local reader respects nested payload and permission failure => null
    companion.call = async () => ({ ok: false, status: 403, data: { ok: false, code: 'privacy_mode' } });
    assert.equal(await vision.readLocalVision(device), null);
    companion.call = async () => ({ ok: true, status: 200, data: { ok: true, source: 'local_ir_face', fallback: true, data: { ts: 123, irMm: 700, faces: 2, personPresent: true, obstacle: false } } });
    const nested = await vision.readLocalVision(device);
    assert.deepEqual(nested, { ts: 123, irMm: 700, faces: 2, personPresent: true, obstacle: false });
    report.checks.localReader = true;

    report.ok = Object.values(report.checks).every(Boolean);
    report.status = report.ok ? 'PASS' : 'FAIL';
  } catch (e) {
    report.error = e.stack || e.message;
    report.ok = false;
    report.status = 'FAIL';
  } finally {
    global.fetch = origFetch;
    companion.call = origCompanionCall;
  }
  const text = JSON.stringify(report, null, 2);
  if (OUT) {
    fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
    fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
  }
  console.log(text);
  if (!report.ok) process.exitCode = 1;
})();
