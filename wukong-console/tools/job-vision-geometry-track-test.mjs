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

const near = (a, b, eps = 0.011) => typeof a === 'number' && Math.abs(a - b) <= eps;

(async () => {
  try {
    const defaults = vision.settings({ kvGet: () => ({}) });
    report.checks.defaultSettings = defaults.hfovDeg === 60 && defaults.trackIouThreshold === 0.3 && defaults.trackTtlMs === 30000;
    assert.equal(defaults.hfovDeg, 60);
    assert.equal(defaults.trackIouThreshold, 0.3);
    assert.equal(defaults.trackTtlMs, 30000);
    report.details.defaultSettings = defaults;

    const b0 = vision.computeBearingDeg([0, 0, 0, 10], 640);
    const b1 = vision.computeBearingDeg([640, 200, 640, 400], 640);
    const b2 = vision.computeBearingDeg([320, 0, 320, 10], 640);
    const b3 = vision.computeBearingDeg([0, 0, 160, 100], 640, 60); // center 80 -> -22.5
    const bClampL = vision.computeBearingDeg([-200, 0, -100, 50], 640, 60);
    const bClampR = vision.computeBearingDeg([700, 0, 800, 50], 640, 60);
    const b90 = vision.computeBearingDeg([0, 0, 0, 10], 640, 90);
    const bInvalid = vision.computeBearingDeg([1, 2], 640);
    const bBadWidth = vision.computeBearingDeg([0, 0, 10, 10], 0);
    report.details.bearing = { b0, b1, b2, b3, bClampL, bClampR, b90, bInvalid, bBadWidth };
    assert.equal(b0, -30);
    assert.equal(b1, 30);
    assert.equal(b2, 0);
    assert.ok(near(b3, -22.5));
    assert.equal(bClampL, -30);
    assert.equal(bClampR, 30);
    assert.equal(b90, -45);
    assert.equal(bInvalid, null);
    assert.equal(bBadWidth, null);
    report.checks.bearingBoundaries = true;

    const origCompanionCall = companion.call;
    companion.call = async () => ({ ok: true, data: { posture: 'sitting' } });
    const irMissing = await vision.readIrDistance({ id: 1, ip: '127.0.0.1' });
    assert.deepEqual(irMissing, { distanceMm: null, distanceSource: 'unavailable' });
    companion.call = async () => ({ ok: false, status: 503, data: { ok: false, code: 'companion_offline' } });
    const irOffline = await vision.readIrDistance({ id: 1, ip: '127.0.0.1' });
    assert.deepEqual(irOffline, { distanceMm: null, distanceSource: 'unavailable' });
    companion.call = async () => ({ ok: true, data: { ok: true, data: { irMm: 850 } } });
    const irNested = await vision.readIrDistance({ id: 1, ip: '127.0.0.1' });
    assert.deepEqual(irNested, { distanceMm: 850, distanceSource: 'ir' });
    companion.call = async () => ({ ok: true, data: { ok: true, irMm: 0 } });
    const irZero = await vision.readIrDistance({ id: 1, ip: '127.0.0.1' });
    assert.deepEqual(irZero, { distanceMm: null, distanceSource: 'unavailable' });
    report.details.ir = { irMissing, irOffline, irNested, irZero };
    report.checks.irMissingHonest = true;

    // IoU matching / threshold / configurable TTL direct synthetic sequence
    vision.clearTracks();
    const t1 = vision.trackDetections('iou-sess', [{ label: 'person', bbox: [0, 0, 100, 100] }], { nowMs: 1000, width: 640, height: 480, trackIouThreshold: 0.3, trackTtlMs: 30000 });
    const t2 = vision.trackDetections('iou-sess', [{ label: 'person', bbox: [50, 0, 150, 100] }], { nowMs: 2000, width: 640, height: 480, trackIouThreshold: 0.3, trackTtlMs: 30000 });
    assert.equal(t2[0].trackId, t1[0].trackId);
    assert.ok(t2[0].trackIou > 0.33 && t2[0].trackIou < 0.34);
    vision.clearTracks('iou-sess');
    const s1 = vision.trackDetections('iou-sess', [{ label: 'person', bbox: [0, 0, 100, 100] }], { nowMs: 1000, width: 640, height: 480, trackIouThreshold: 0.5, trackTtlMs: 30000 });
    const s2 = vision.trackDetections('iou-sess', [{ label: 'person', bbox: [50, 0, 150, 100] }], { nowMs: 2000, width: 640, height: 480, trackIouThreshold: 0.5, trackTtlMs: 30000 });
    assert.notEqual(s2[0].trackId, s1[0].trackId);
    vision.clearTracks('ttl-sess');
    const e1 = vision.trackDetections('ttl-sess', [{ label: 'person', bbox: [10, 10, 110, 110] }], { nowMs: 1000, width: 640, height: 480, trackIouThreshold: 0.3, trackTtlMs: 1000 });
    const e2 = vision.trackDetections('ttl-sess', [{ label: 'person', bbox: [10, 10, 110, 110] }], { nowMs: 2001, width: 640, height: 480, trackIouThreshold: 0.3, trackTtlMs: 1000 });
    assert.notEqual(e2[0].trackId, e1[0].trackId);
    vision.clearTracks('ttl-sess');
    const e3 = vision.trackDetections('ttl-sess', [{ label: 'person', bbox: [10, 10, 110, 110] }], { nowMs: 1000, width: 640, height: 480, trackIouThreshold: 0.3, trackTtlMs: 1000 });
    const e4 = vision.trackDetections('ttl-sess', [{ label: 'person', bbox: [10, 10, 110, 110] }], { nowMs: 2000, width: 640, height: 480, trackIouThreshold: 0.3, trackTtlMs: 1000 });
    assert.equal(e4[0].trackId, e3[0].trackId);
    report.details.directTracking = {
      iou: { first: t1[0].trackId, matched: t2[0].trackId, iou: t2[0].trackIou },
      threshold: { low: s1[0].trackId, high: s2[0].trackId },
      ttl: { expired: { first: e1[0].trackId, after: e2[0].trackId }, boundary: { first: e3[0].trackId, after: e4[0].trackId } },
    };
    report.checks.iouThresholdAndTtl = true;

    // Full observe/see stub pipeline: frame + detect + IR sensor
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const frames = [
      { detections: [{ label: 'person', conf: 0.91, bbox: [120, 80, 300, 420] }, { label: 'cup', conf: 0.7, bbox: [0, 0, 0, 20] }] },
      { detections: [{ label: 'person', conf: 0.92, bbox: [124, 82, 304, 422] }] },
      { detections: [{ label: 'person', conf: 0.93, bbox: [124, 82, 304, 422] }] },
      { detections: [{ label: 'person', conf: 0.94, bbox: [124, 82, 304, 422] }] },
      { detections: [{ label: 'person', conf: 0.9, bbox: [500, 80, 620, 420] }] },
    ];
    let detectIdx = 0;
    let detectCalls = 0;
    let frameCalls = 0;
    const origFetch = global.fetch;
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/api/vision/frame')) {
        frameCalls += 1;
        return {
          ok: true, status: 200,
          headers: new Map([['x-frame-id', `syn-frame-${frameCalls}`], ['x-ts', '1700000000000'], ['x-width', '640'], ['x-height', '480']]),
          arrayBuffer: async () => jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength),
        };
      }
      if (u === 'http://stub-vision/detect') {
        detectCalls += 1;
        const body = JSON.parse(opts.body || '{}');
        assert.ok(body.imageBase64 && body.imageBase64.length > 0);
        const d = frames[Math.min(detectIdx, frames.length - 1)];
        detectIdx += 1;
        return {
          ok: true, status: 200,
          json: async () => ({ ok: true, ts: 1700000000000 + detectIdx, frameId: `syn-frame-${detectIdx}`, width: 640, height: 480, detections: d.detections }),
        };
      }
      if (u === 'http://stub-vision/health') {
        return { ok: true, status: 200, json: async () => ({ ok: true, status: 'ready' }) };
      }
      throw new Error(`unexpected fetch ${u}`);
    };
    const fakeDbi = {
      kvGet: (key, fb) => (key === 'vision' ? {
        endpoint: 'http://stub-vision', conf: 0.35, labels: [],
        hfovDeg: 60, trackIouThreshold: 0.3, trackTtlMs: 30000,
      } : fb),
    };
    const device = { id: 1, sn: 'SYN001', ip: '127.0.0.1', settings: '{}' };

    companion.call = async () => ({ ok: true, data: { ok: true, irMm: 850, posture: 'standing' } });
    const o1 = await vision.observe(device, {}, { dbi: fakeDbi, sessionId: 'observe-s1', nowMs: 1000000 });
    const r1 = o1.result;
    const p1 = r1.detections.find((d) => d.label === 'person');
    const c1 = r1.detections.find((d) => d.label === 'cup');
    assert.equal(o1.frame.buffer.length, jpeg.length);
    assert.equal(r1.frameId, 'syn-frame-1');
    assert.equal(r1.ts, 1700000000001);
    assert.equal(r1.width, 640);
    assert.equal(r1.height, 480);
    assert.equal(r1.w, 640);
    assert.equal(r1.h, 480);
    assert.ok(near(p1.bearingDeg, -10.31));
    assert.equal(p1.bearingSource, 'bbox_center_fov');
    assert.equal(p1.distanceMm, 850);
    assert.equal(p1.distanceSource, 'ir');
    assert.ok(String(p1.trackId).startsWith('trk_'));
    assert.equal(c1.bearingDeg, -30);
    assert.equal(c1.bearingSource, 'bbox_center_fov');
    assert.ok(c1.trackId && c1.trackId !== p1.trackId);
    report.details.observe1 = { frameId: r1.frameId, ts: r1.ts, w: r1.w, h: r1.h, person: p1, cup: c1 };

    const r2 = (await vision.observe(device, {}, { dbi: fakeDbi, sessionId: 'observe-s1', nowMs: 1001000 })).result;
    const p2 = r2.detections.find((d) => d.label === 'person');
    assert.equal(p2.trackId, p1.trackId, 'IoU match keeps trackId');
    assert.equal(r2.frameId, 'syn-frame-2');

    const r3 = (await vision.observe(device, {}, { dbi: fakeDbi, sessionId: 'observe-s1', nowMs: 1031000 })).result; // 30s after p2 last seen: boundary kept
    const p3 = r3.detections.find((d) => d.label === 'person');
    assert.equal(p3.trackId, p1.trackId, 'exact TTL boundary still matched');

    const r4 = (await vision.observe(device, {}, { dbi: fakeDbi, sessionId: 'observe-s1', nowMs: 1061001 })).result; // 30001ms after p3: expired
    const p4 = r4.detections.find((d) => d.label === 'person');
    assert.notEqual(p4.trackId, p1.trackId, 'expired track gets new id');
    assert.ok(String(p4.trackId).startsWith('trk_'));

    const r5 = (await vision.observe(device, {}, { dbi: fakeDbi, sessionId: 'observe-s1', nowMs: 1062000 })).result;
    const p5 = r5.detections.find((d) => d.label === 'person');
    assert.notEqual(p5.trackId, p4.trackId, 'moved bbox below IoU threshold gets new track');
    assert.ok(near(p5.bearingDeg, 22.5));
    report.details.observeTracking = { p1: p1.trackId, p2: p2.trackId, p3: p3.trackId, p4: p4.trackId, p5: { id: p5.trackId, bearingDeg: p5.bearingDeg } };
    report.checks.observeBearingAndTracking = true;

    // IR missing through full observe pipeline
    companion.call = async () => ({ ok: true, data: { ok: true } });
    const noIr = (await vision.observe(device, {}, { dbi: fakeDbi, sessionId: 'observe-no-ir', nowMs: 2000000 })).result;
    assert.equal(noIr.distanceMm, null);
    assert.equal(noIr.distanceSource, 'unavailable');
    assert.ok(noIr.detections.length > 0);
    assert.ok(noIr.detections.every((d) => d.distanceMm === null && d.distanceSource === 'unavailable'));
    assert.ok(noIr.detections.some((d) => d.bearingSource === 'bbox_center_fov'));
    report.details.observeNoIr = { distanceMm: noIr.distanceMm, distanceSource: noIr.distanceSource, det0: noIr.detections[0] };
    report.checks.observeIrMissing = true;

    assert.ok(detectCalls >= 6 && frameCalls >= 6);
    report.details.calls = { frameCalls, detectCalls, fetchStubbed: true };

    global.fetch = origFetch;
    companion.call = origCompanionCall;
    vision.clearTracks();

    report.ok = Object.values(report.checks).every(Boolean);
    report.status = report.ok ? 'PASS' : 'FAIL';
  } catch (e) {
    report.error = e.stack || e.message;
    report.ok = false;
    report.status = 'FAIL';
  }
  const text = JSON.stringify(report, null, 2);
  if (OUT) {
    fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
    fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
  }
  console.log(text);
  if (!report.ok) process.exitCode = 1;
})();
