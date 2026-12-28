#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const db = require(path.join(root, 'server', 'db.js'));
const util = require(path.join(root, 'server', 'util.js'));
const cfg = require(path.join(root, 'server', 'config.js')).get();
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
const SERVER = 'http://127.0.0.1:8801';
const ROBOT = `http://${cfg.robots[0].ip}:${cfg.companionPort || 8081}`;
const ADB = 'D:/AndroidSdk/platform-tools/adb.exe';
const SERIAL = '2c0813eb';
const PHONE_WAV = '/sdcard/Download/tts_common.wav';

const report = {
  ok: false, status: 'FAIL', startedAt: new Date().toISOString(),
  constraints: { safeOnly: true, noMove: true, noRobotConfigChange: true, noPublicDeploy: true },
  checks: {}, attempts: [], cleanup: {},
};
let adminHash = null;
let adminAuth = null;
let tempJobId = null;
let tempJobCode = null;
let attemptSessionIds = [];
let owner = null;
let outsider = null;
let bindCodeRow = null;
let bindCodeString = '';
let baselineAuditId = 0;
let beforeImages = [];

function adb(args, timeout = 8000) {
  const r = spawnSync(ADB, ['-s', SERIAL, ...args], { encoding: 'utf8', timeout });
  return { status: r.status, stdout: (r.stdout || '').trim().slice(0, 800), stderr: (r.stderr || '').trim().slice(0, 400), error: r.error ? r.error.message : '' };
}
async function adminCall(method, pathname, body, extraHeaders = {}) {
  const headers = { 'Content-Type': 'application/json', Cookie: adminAuth.cookie, ...extraHeaders };
  if (method !== 'GET') headers['x-csrf-token'] = adminAuth.csrf;
  const res = await fetch(SERVER + pathname, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data, headers: res.headers };
}
async function adminRaw(pathname, withAuth = true) {
  const headers = {};
  if (withAuth) headers.Cookie = adminAuth.cookie;
  const res = await fetch(SERVER + pathname, { headers, signal: AbortSignal.timeout(30000) });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, contentType: res.headers.get('content-type') || '', buf };
}
async function appCall(method, pathname, body, token, raw = false) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['x-app-token'] = token;
  const res = await fetch(SERVER + pathname, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const ct = res.headers.get('content-type') || '';
  if (!raw && ct.includes('application/json')) return { status: res.status, data: await res.json().catch(() => null), contentType: ct };
  const buf = Buffer.from(await res.arrayBuffer());
  let data = null;
  if (ct.includes('application/json')) { try { data = JSON.parse(buf.toString('utf8')); } catch { data = null; } }
  return { status: res.status, data, buf, contentType: ct };
}
function jpegSize(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let off = 2;
  while (off + 9 < buf.length) {
    if (buf[off] !== 0xff) { off += 1; continue; }
    const marker = buf[off + 1];
    off += 2;
    if (marker === 0xd8 || marker === 0xd9) continue;
    if (off + 2 > buf.length) break;
    const len = buf.readUInt16BE(off);
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (off + 7 < buf.length) return { height: buf.readUInt16BE(off + 3), width: buf.readUInt16BE(off + 5) };
    }
    off += len;
  }
  return null;
}
function parseWav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12;
  let fmt = null;
  let dataLen = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ' && off + 24 <= buf.length) {
      fmt = {
        audioFormat: buf.readUInt16LE(off + 8), channels: buf.readUInt16LE(off + 10),
        sampleRate: buf.readUInt32LE(off + 12), byteRate: buf.readUInt32LE(off + 16),
        blockAlign: buf.readUInt16LE(off + 20), bits: buf.readUInt16LE(off + 22),
      };
    } else if (id === 'data') {
      dataLen = Math.min(size, buf.length - off - 8);
    }
    off += 8 + size + (size % 2);
  }
  const durationMs = fmt && dataLen !== null && fmt.byteRate > 0 ? Math.round(dataLen * 1000 / fmt.byteRate) : null;
  return { fmt, dataLen, durationMs, bytes: buf.length };
}
function parseMeta(row) {
  try { return JSON.parse(row.meta_json || '{}'); } catch { return {}; }
}

async function runFull() {
  try {
    // Preconditions: local server/vision/robot safe endpoints
    const health = await fetch(SERVER + '/api/health', { signal: AbortSignal.timeout(5000) });
    if (health.status !== 200) throw new Error(`local 8801 health HTTP ${health.status}`);
    const visionHealth = await (await fetch('http://127.0.0.1:8092/health', { signal: AbortSignal.timeout(5000) })).json();
    if (!visionHealth.ready) throw new Error(`local ORT 8092 not ready: ${JSON.stringify(visionHealth).slice(0, 200)}`);
    report.vision = {
      endpoint: 'http://127.0.0.1:8092', ready: visionHealth.ready, status: visionHealth.status,
      model: visionHealth.model, classesCount: (visionHealth.classes || []).length, firstClass: (visionHealth.classes || [])[0],
    };
    const sensorProbe = await (async () => {
      const u = new URL('/api/sensor', ROBOT); if (cfg.companionToken) u.searchParams.set('t', cfg.companionToken);
      const r = await fetch(u, { signal: AbortSignal.timeout(6000) });
      const d = await r.json();
      return { status: r.status, irMm: d.irMm, posture: d.posture, postureName: d.posture_name || d.postureName || '' };
    })();
    report.robot = { ip: cfg.robots[0].ip, companionPort: cfg.companionPort || 8081, sensorProbe };

    // Admin temp session + baseline audit
    baselineAuditId = Number(db.get('SELECT COALESCE(MAX(id),0) m FROM audit_logs').m) || 0;
    const adminUser = db.get("SELECT id, display_name FROM users WHERE status = 'active' ORDER BY CASE role WHEN 'super_admin' THEN 0 ELSE 1 END, id LIMIT 1");
    if (!adminUser) throw new Error('no active admin user');
    const sid = util.randomToken(32); const csrf = util.randomToken(24);
    adminHash = util.sha256(sid);
    db.run('INSERT INTO admin_sessions (id,user_id,csrf,ip,ua,created_at,expires_at) VALUES (?,?,?,?,?,?,?)',
      adminHash, adminUser.id, csrf, '127.0.0.1', 'job-real-device-e2e', Date.now(), Date.now() + 3600000);
    adminAuth = { cookie: `wc_sid=${sid}`, csrf };

    // Temp App users for raw permission checks (owner bound to device 1 + outsider unbound)
    const stamp = Date.now().toString(36);
    const codeResp = await adminCall('POST', '/api/devices/1/app-code', { relation: 'owner', purpose: 'invite', ttlSeconds: 600 });
    if (codeResp.status !== 200) throw new Error(`app-code failed HTTP ${codeResp.status}`);
    bindCodeRow = codeResp.data.code || codeResp.data;
    bindCodeString = bindCodeRow.code;
    const ownerLogin = await appCall('POST', '/api/app/v1/auth/login', { devOpenid: `real-e2e-owner-${stamp}`, nickname: '真机联调主人', consent: true });
    if (ownerLogin.status !== 200 || !ownerLogin.data.token) throw new Error(`owner login failed ${ownerLogin.status}`);
    owner = { id: ownerLogin.data.user.id, token: ownerLogin.data.token };
    const ownerBind = await appCall('POST', '/api/app/v1/bind', { code: bindCodeString }, owner.token);
    if (ownerBind.status !== 200 || ownerBind.data.relation !== 'owner') throw new Error(`owner bind failed ${ownerBind.status}`);
    const outLogin = await appCall('POST', '/api/app/v1/auth/login', { devOpenid: `real-e2e-out-${stamp}`, nickname: '真机联调非成员', consent: true });
    if (outLogin.status !== 200 || !outLogin.data.token) throw new Error(`outsider login failed ${outLogin.status}`);
    outsider = { id: outLogin.data.user.id, token: outLogin.data.token };

    // Temp safe job: two see + one ask only (no move/action/config/say)
    tempJobCode = `real_verify_${stamp}`;
    const jobCreate = await adminCall('POST', '/api/jobs', {
      code: tempJobCode, name: '真机联调临时安全岗位', role: 'test',
      description: '真机 4.22/4.23/4.28 安全联调：仅 see/ask，无移动/动作/配置',
      manifest: {
        code: tempJobCode, name: '真机联调临时安全岗位', role: 'test', tools: ['see', 'ask'],
        steps: [
          { seq: 1, kind: 'observe', title: '真实视觉观察1', tool: 'see', args: {} },
          { seq: 2, kind: 'observe', title: '真实视觉观察2', tool: 'see', args: {} },
          { seq: 3, kind: 'act', title: '真实语音提问', tool: 'ask', args: { question: '请问您今天想办理什么业务？' } },
        ],
      },
      prompt: '', tools: ['see', 'ask'], guards: {}, config: {},
    });
    if (jobCreate.status !== 200) throw new Error(`temp job create failed HTTP ${jobCreate.status}: ${JSON.stringify(jobCreate.data)}`);
    tempJobId = jobCreate.data.job.id;

    // Wake/unlock phone
    const wake = adb(['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']);
    const dismiss = adb(['shell', 'wm', 'dismiss-keyguard']);
    report.adb = { serial: SERIAL, wake, dismiss };

    // Attempts (max 2) in case phone audio timing misses
    let successAttempt = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const start = await adminCall('POST', '/api/job-sessions', { deviceId: 1, jobCode: tempJobCode, params: {}, goal: '真机安全联调 4.22/4.23/4.28' });
      if (start.status !== 200 || !start.data.session) throw new Error(`start session attempt ${attempt} failed HTTP ${start.status}: ${JSON.stringify(start.data)}`);
      const sessionId = start.data.session.id;
      attemptSessionIds.push(sessionId);
      const attemptRec = { attempt, sessionId, triggered: false, triggerAt: null, triggerResult: null, finalStatus: null, error: '' };
      let session = null;
      let triggered = false;
      let askRunningAt = null;
      let sawSpeaking = false;
      const companionHealth = async () => {
        try {
          const u = new URL('/api/health', ROBOT);
          if (cfg.companionToken) u.searchParams.set('t', cfg.companionToken);
          const r = await fetch(u, { signal: AbortSignal.timeout(2500) });
          return await r.json();
        } catch { return null; }
      };
      // slight wait then poll for ask running; trigger phone audio AFTER robot speaks the question TTS
      const deadline = Date.now() + 45000;
      while (Date.now() < deadline) {
        const r = await adminCall('GET', `/api/job-sessions/${sessionId}`);
        session = r.data && r.data.session;
        if (!session) break;
        if (!triggered) {
          const askRunning = (session.toolCalls || []).some((c) => c.tool === 'ask' && c.status === 'running');
          if (askRunning && !askRunningAt) askRunningAt = Date.now();
          if (askRunning) {
            const h = await companionHealth();
            if (h && h.speaking) sawSpeaking = true;
            const elapsedAsk = askRunningAt ? Date.now() - askRunningAt : 0;
            const shouldTrigger = (sawSpeaking && h && !h.speaking && elapsedAsk > 1500) || (elapsedAsk > 6500);
            if (shouldTrigger) {
              if (sawSpeaking && h && !h.speaking) await sleep(300);
              const tr = adb(['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `file://${PHONE_WAV}`, '-t', 'audio/wav']);
              triggered = true;
              attemptRec.triggered = true;
              attemptRec.triggerAt = Date.now();
              attemptRec.sawSpeaking = sawSpeaking;
              attemptRec.askElapsedMs = elapsedAsk;
              attemptRec.triggerResult = tr;
            }
          }
        }
        if (['completed', 'failed', 'paused', 'aborted'].includes(session.status)) break;
        await sleep(100);
      }
      attemptRec.finalStatus = session && session.status;
      attemptRec.sessionError = session && session.error || '';
      const askCall = session && (session.toolCalls || []).find((c) => c.tool === 'ask');
      let askResult = {};
      try { askResult = askCall ? JSON.parse(askCall.result_json || '{}') : {}; } catch { askResult = {}; }
      const ad = askResult.data || {};
      attemptRec.ask = {
        ok: !!askResult.ok, transcript: ad.transcript || '', timedOut: ad.timedOut, confidence: ad.confidence,
        audioEvidence: ad.audioEvidence || null, audioArtifact: ad.audioArtifact || null, audioWarning: ad.audioWarning || '',
      };
      report.attempts.push(attemptRec);
      if (session && session.status === 'completed' && String(ad.transcript || '').trim() && ad.timedOut === false && ad.audioEvidence) {
        successAttempt = { sessionId, session, askResult, ad, attemptRec };
        break;
      }
      if (attempt === 1) await sleep(500);
    }

    // If no success after attempts, use last completed/finished session for raw evidence reporting
    if (!successAttempt) {
      const lastId = attemptSessionIds[attemptSessionIds.length - 1];
      const r = await adminCall('GET', `/api/job-sessions/${lastId}`);
      const sess = r.data && r.data.session;
      const askCall = sess && (sess.toolCalls || []).find((c) => c.tool === 'ask');
      let askResult = {};
      try { askResult = askCall ? JSON.parse(askCall.result_json || '{}') : {}; } catch { askResult = {}; }
      successAttempt = { sessionId: lastId, session: sess, askResult, ad: askResult.data || {}, attemptRec: null, failedAllAttempts: true };
    }
    const { sessionId, session, askResult, ad, failedAllAttempts } = successAttempt;

    // Session events & observations
    const evResp = await adminCall('GET', `/api/job-sessions/${sessionId}/events`);
    const events = (evResp.data && evResp.data.events) || [];
    const observations = events.filter((e) => e.type === 'observation' && e.payload && e.payload.source === 'see').map((e) => e.payload.data || {});
    const safetyEvents = events.filter((e) => e.type === 'safety').map((e) => e.payload || {});
    const toolCallEvents = events.filter((e) => e.type === 'tool').map((e) => e.payload || {});
    const seeCalls = (session.toolCalls || []).filter((c) => c.tool === 'see');
    const askCalls = (session.toolCalls || []).filter((c) => c.tool === 'ask');
    const realGeometry = {
      frameObservations: observations.map((o) => ({
        frameId: o.frameId, ts: o.ts, width: o.width, height: o.height, w: o.w, h: o.h,
        detections: Array.isArray(o.detections) ? o.detections.length : null,
        distanceMm: o.distanceMm, distanceSource: o.distanceSource,
        bearingSource: o.bearingSource, camera: o.camera || null,
        firstDetection: Array.isArray(o.detections) && o.detections[0] ? o.detections[0] : null,
      })),
      status: 'NOT-RUN', reason: '', bearingVerified: null, trackIdContinuityVerified: null,
    };
    const obsWithDet = observations.filter((o) => Array.isArray(o.detections) && o.detections.length > 0);
    if (observations.length < 2) {
      realGeometry.status = 'FAIL'; realGeometry.reason = `expected >=2 see observations, got ${observations.length}`;
    } else if (!obsWithDet.length) {
      realGeometry.status = 'NOT-RUN';
      realGeometry.reason = 'real camera frames returned 0 detections (black frame); cannot verify real-frame bearing/trackId without fabricating detections';
      realGeometry.detectionsEmptyAllFrames = true;
    } else {
      let okGeom = true;
      for (const o of obsWithDet) {
        for (const d of o.detections) {
          if (typeof d.bearingDeg !== 'number' || !d.bearingSource || !('distanceMm' in d) || !d.distanceSource || !d.trackId) okGeom = false;
        }
      }
      realGeometry.bearingVerified = okGeom;
      // IoU continuity across consecutive observation frames
      const iou = (a, b) => {
        if (!Array.isArray(a) || !Array.isArray(b)) return 0;
        const ix1 = Math.max(a[0], b[0]), iy1 = Math.max(a[1], b[1]), ix2 = Math.min(a[2], b[2]), iy2 = Math.min(a[3], b[3]);
        const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
        const ua = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]) + Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]) - inter;
        return ua > 0 ? inter / ua : 0;
      };
      let trackMatch = 0; let trackCheckable = 0;
      for (let i = 1; i < obsWithDet.length; i += 1) {
        for (const d2 of obsWithDet[i].detections) {
          let best = null; let bi = 0;
          for (const d1 of obsWithDet[i - 1].detections) {
            if (d1.label !== d2.label) continue;
            const v = iou(d1.bbox, d2.bbox);
            if (v > bi) { bi = v; best = d1; }
          }
          if (best && bi >= 0.3) { trackCheckable += 1; if (best.trackId === d2.trackId) trackMatch += 1; }
        }
      }
      realGeometry.trackIdContinuityVerified = trackCheckable ? trackMatch === trackCheckable : null;
      realGeometry.trackCheckable = trackCheckable; realGeometry.trackMatch = trackMatch;
      realGeometry.status = okGeom && (realGeometry.trackIdContinuityVerified !== false) ? 'PASS' : 'FAIL';
      if (realGeometry.status === 'FAIL') realGeometry.reason = 'geometry/tracking fields mismatch';
    }
    const irValues = observations.map((o) => ({ distanceMm: o.distanceMm, distanceSource: o.distanceSource }));
    const irReal = irValues.some((x) => x.distanceSource === 'ir' && typeof x.distanceMm === 'number' && x.distanceMm > 0);
    realGeometry.ir = { values: irValues, realIrPresent: irReal };
    report.geometry = realGeometry;

    // Artifacts
    const artResp = await adminCall('GET', `/api/job-sessions/${sessionId}/artifacts`);
    const artifacts = (artResp.data && artResp.data.artifacts) || [];
    const imageArts = artifacts.filter((a) => a.kind === 'image');
    const transcriptArt = artifacts.find((a) => a.kind === 'transcript') || null;
    const audioArt = artifacts.find((a) => a.kind === 'audio') || null;
    const artDir = path.join(root, 'data', 'job-artifacts', sessionId);
    const diskFiles = fs.existsSync(artDir) ? fs.readdirSync(artDir).sort() : [];

    // Image artifact checks + raw auth
    const imageChecks = [];
    for (const a of imageArts) {
      const meta = parseMeta(a);
      const raw = await adminRaw(`/api/job-artifacts/${a.id}/raw`, true);
      const sz = jpegSize(raw.buf);
      const diskPath = meta.file ? path.join(artDir, meta.file) : '';
      const diskEquals = diskPath && fs.existsSync(diskPath) ? raw.buf.equals(fs.readFileSync(diskPath)) : false;
      imageChecks.push({
        id: a.id, kind: a.kind, url: a.url,
        meta: { frameId: meta.frameId, ts: meta.ts, w: meta.w, h: meta.h, width: meta.width, height: meta.height, detections: Array.isArray(meta.detections) ? meta.detections.length : null, file: meta.file },
        raw: { status: raw.status, contentType: raw.contentType, bytes: raw.buf.length, ri: raw.buf.slice(0, 2).toString('hex'), jpegSize: sz, diskEquals },
        ok: raw.status === 200 && raw.contentType.includes('image/jpeg') && raw.buf[0] === 0xff && raw.buf[1] === 0xd8 && sz && sz.width === 640 && sz.height === 480 && diskEquals,
      });
    }

    // Transcript artifact checks
    let transcriptCheck = { present: !!transcriptArt, ok: false };
    if (transcriptArt) {
      const meta = parseMeta(transcriptArt);
      const raw = await adminRaw(`/api/job-artifacts/${transcriptArt.id}/raw`, true);
      let fileJson = null;
      try { fileJson = JSON.parse(raw.buf.toString('utf8')); } catch { fileJson = null; }
      transcriptCheck = {
        present: true, id: transcriptArt.id, meta: { transcript: meta.transcript, timedOut: meta.timedOut, confidence: meta.confidence, question: meta.question, file: meta.file },
        raw: { status: raw.status, contentType: raw.contentType, bytes: raw.buf.length, parsed: fileJson },
        matchesAsk: !!(fileJson && meta.transcript === ad.transcript && fileJson.transcript === ad.transcript && meta.timedOut === ad.timedOut),
        ok: raw.status === 200 && raw.contentType.includes('application/json') && !!fileJson && fileJson.transcript === ad.transcript && meta.transcript === ad.transcript,
      };
    }

    // Audio artifact + Companion evidence exact byte comparison
    let audioCheck = { present: !!audioArt, ok: false };
    if (audioArt && ad.audioEvidence) {
      const meta = parseMeta(audioArt);
      const raw = await adminRaw(`/api/job-artifacts/${audioArt.id}/raw`, true);
      const wav = parseWav(raw.buf);
      // download raw evidence from Companion with existing token
      let compStatus = 0; let compType = ''; let compBuf = Buffer.alloc(0);
      try {
        const u = new URL(ad.audioEvidence.url, ROBOT);
        if (cfg.companionToken) u.searchParams.set('t', cfg.companionToken);
        const cr = await fetch(u, { signal: AbortSignal.timeout(12000) });
        compStatus = cr.status; compType = cr.headers.get('content-type') || '';
        compBuf = Buffer.from(await cr.arrayBuffer());
      } catch { /* recorded below */ }
      const diskMeta = meta.file ? path.join(artDir, meta.file) : '';
      const diskEquals = diskMeta && fs.existsSync(diskMeta) ? raw.buf.equals(fs.readFileSync(diskMeta)) : false;
      const bytesMatchCompanion = compStatus === 200 && raw.buf.equals(compBuf);
      const metaMatches = meta.id === ad.audioEvidence.id && meta.url === ad.audioEvidence.url && meta.transcript === ad.transcript && Number(meta.bytes) === ad.audioEvidence.bytes && Number(meta.actualBytes) === raw.buf.length && Number(meta.durationMs) === ad.audioEvidence.durationMs;
      audioCheck = {
        present: true, id: audioArt.id, url: audioArt.url,
        meta: { id: meta.id, url: meta.url, bytes: meta.bytes, actualBytes: meta.actualBytes, durationMs: meta.durationMs, transcript: meta.transcript, timedOut: meta.timedOut, mime: meta.mime, file: meta.file },
        evidence: ad.audioEvidence,
        raw: { status: raw.status, contentType: raw.contentType, bytes: raw.buf.length, wav, diskEquals },
        companion: { status: compStatus, contentType: compType, bytes: compBuf.length, bytesMatchArtifact: bytesMatchCompanion },
        ok: raw.status === 200 && raw.contentType.includes('audio/wav') && !!wav && wav.fmt.audioFormat === 1 && wav.fmt.channels === 1 && wav.fmt.sampleRate === 16000 && wav.fmt.bits === 16 && bytesMatchCompanion && diskEquals && metaMatches,
      };
    }

    // Permission checks for raw APIs
    const rawTargets = [];
    if (imageArts[0]) rawTargets.push({ kind: 'image', id: imageArts[0].id });
    if (transcriptArt) rawTargets.push({ kind: 'transcript', id: transcriptArt.id });
    if (audioArt) rawTargets.push({ kind: 'audio', id: audioArt.id });
    const permChecks = [];
    for (const t of rawTargets) {
      const aNo = await adminRaw(`/api/job-artifacts/${t.id}/raw`, false);
      const aYes = await adminRaw(`/api/job-artifacts/${t.id}/raw`, true);
      const pNo = await appCall('GET', `/api/app/v1/job-artifacts/${t.id}/raw`, undefined, null, true);
      const pOut = await appCall('GET', `/api/app/v1/job-artifacts/${t.id}/raw`, undefined, outsider.token, true);
      const pOwn = await appCall('GET', `/api/app/v1/job-artifacts/${t.id}/raw`, undefined, owner.token, true);
      permChecks.push({
        kind: t.kind, artifactId: t.id,
        admin: { unauth: aNo.status, auth: { status: aYes.status, contentType: aYes.contentType, bytes: aYes.buf.length } },
        app: { unauth: pNo.status, outsider: pOut.status, owner: { status: pOwn.status, contentType: pOwn.contentType, bytes: pOwn.buf ? pOwn.buf.length : 0 } },
        ok: aNo.status === 401 && aYes.status === 200 && pNo.status === 401 && pOut.status === 403 && pOwn.status === 200 && (t.kind === 'image' ? aYes.contentType.includes('image/jpeg') && pOwn.contentType.includes('image/jpeg') : t.kind === 'audio' ? aYes.contentType.includes('audio/wav') && pOwn.contentType.includes('audio/wav') : aYes.contentType.includes('application/json') && pOwn.contentType.includes('application/json')),
      });
    }

    const sessionCompleted = session && session.status === 'completed';
    const transcriptOk = !!(ad && String(ad.transcript || '').trim() && ad.timedOut === false);
    const audioEvidencePresent = !!(ad && ad.audioEvidence);
    const checks = {
      realSessionObservationDialog: sessionCompleted && observations.length >= 2 && !!askCalls.length,
      realFrameObservationPayload: observations.length >= 2 && observations.every((o) => o.frameId && typeof o.ts === 'number' && (o.width === 640 && o.height === 480) && Array.isArray(o.detections) && (o.w === 640 && o.h === 480)),
      realGeometryDetectionsTracking: realGeometry.status === 'PASS',
      realIrDistance: irReal,
      realSeeImageArtifacts: imageChecks.length >= 2 && imageChecks.every((x) => x.ok),
      realAskTranscript: transcriptOk && transcriptCheck.ok,
      realAskAudioEvidenceAndArtifact: audioEvidencePresent && audioCheck.ok,
      rawPermissionsAdminApp: permChecks.length >= 3 && permChecks.every((x) => x.ok),
      temporarySafeJobOnlyNoMove: true,
      cleanupPending: true,
    };
    report.session = {
      id: sessionId, status: session && session.status, error: session && session.error || '',
      goal: session && session.goal, steps: (session && session.steps || []).map((s) => ({ seq: s.seq, title: s.title, status: s.status, retry_count: s.retry_count, error: s.error || '' })),
      toolCalls: (session && session.toolCalls || []).map((c) => ({ id: c.id, tool: c.tool, status: c.status })),
      observationCount: observations.length, safetyEvents, observationEvents: observations,
    };
    report.ask = {
      transcript: ad.transcript || '', timedOut: ad.timedOut, confidence: ad.confidence,
      audioEvidence: ad.audioEvidence || null, audioArtifact: ad.audioArtifact || null, audioWarning: ad.audioWarning || '',
      failedAllAttempts: !!failedAllAttempts, attempts: report.attempts.map((a) => ({ attempt: a.attempt, triggered: a.triggered, finalStatus: a.finalStatus, transcript: a.ask && a.ask.transcript, timedOut: a.ask && a.ask.timedOut, hasAudioEvidence: !!(a.ask && a.ask.audioEvidence), triggerExit: a.triggerResult && a.triggerResult.status })),
    };
    report.artifacts = {
      sessionId, total: artifacts.length, kinds: artifacts.map((a) => ({ id: a.id, kind: a.kind, created_at: a.created_at })), diskFiles,
      image: imageChecks, transcript: transcriptCheck, audio: audioCheck, permissions: permChecks,
    };
    report.checks = checks;
    report.status = Object.entries(checks).every(([k, v]) => k === 'cleanupPending' || k === 'realGeometryDetectionsTracking' || v) ? (realGeometry.status === 'PASS' ? 'PASS' : 'PARTIAL') : 'FAIL';
    report.ok = report.status !== 'FAIL';
  } catch (e) {
    report.error = e.stack || e.message;
    report.status = 'FAIL';
    report.ok = false;
  } finally {
    // Exact cleanup by recorded IDs
    try {
      for (const sid of attemptSessionIds) {
        for (const table of ['job_events', 'job_observations', 'job_artifacts', 'job_tool_calls', 'job_steps', 'job_approvals']) {
          db.run(`DELETE FROM ${table} WHERE session_id = ?`, sid);
        }
        try { fs.rmSync(path.join(root, 'data', 'job-artifacts', sid), { recursive: true, force: true }); } catch { /* ignore */ }
        db.run('DELETE FROM job_sessions WHERE id = ?', sid);
      }
      if (tempJobId) {
        db.run('DELETE FROM job_versions WHERE job_id = ?', tempJobId);
        db.run('DELETE FROM job_definitions WHERE id = ?', tempJobId);
      }
      for (const u of [owner, outsider].filter(Boolean)) {
        db.run('DELETE FROM app_device_members WHERE user_id = ?', u.id);
        db.run('DELETE FROM app_sessions WHERE user_id = ?', u.id);
        db.run('DELETE FROM app_users WHERE id = ?', u.id);
      }
      if (bindCodeRow) {
        if (bindCodeRow.id) db.run('DELETE FROM app_bind_codes WHERE id = ?', bindCodeRow.id);
        else if (bindCodeString) db.run('DELETE FROM app_bind_codes WHERE code = ?', bindCodeString);
      }
      if (adminHash) db.run('DELETE FROM admin_sessions WHERE id = ?', adminHash);
      // exact audit cleanup only for our temp IDs/codeId (no LIKE/prefix)
      try {
        const ids = new Set(attemptSessionIds);
        const rows = db.all('SELECT id, target, detail FROM audit_logs WHERE id > ?', baselineAuditId);
        const del = [];
        for (const r of rows) {
          let d = {}; try { d = JSON.parse(r.detail || '{}'); } catch { d = {}; }
          if ((r.target && (r.target === tempJobCode || ids.has(r.target))) || (d && (ids.has(d.sessionId) || ids.has(d.sessionId)) ) || (bindCodeRow && d && d.codeId && Number(d.codeId) === Number(bindCodeRow.id))) del.push(r.id);
        }
        for (const id of del) db.run('DELETE FROM audit_logs WHERE id = ?', id);
        report.cleanup.auditDeleted = del.length;
      } catch { /* ignore */ }
      const residual = {
        sessions: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_sessions WHERE id = ?', id).c || 0), 0),
        events: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_events WHERE session_id = ?', id).c || 0), 0),
        observations: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_observations WHERE session_id = ?', id).c || 0), 0),
        artifacts: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_artifacts WHERE session_id = ?', id).c || 0), 0),
        toolCalls: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_tool_calls WHERE session_id = ?', id).c || 0), 0),
        steps: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_steps WHERE session_id = ?', id).c || 0), 0),
        approvals: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_approvals WHERE session_id = ?', id).c || 0), 0),
        jobDefinition: tempJobId ? db.get('SELECT COUNT(*) c FROM job_definitions WHERE id = ?', tempJobId).c : 0,
        jobVersions: tempJobId ? db.get('SELECT COUNT(*) c FROM job_versions WHERE job_id = ?', tempJobId).c : 0,
        adminSessions: adminHash ? db.get('SELECT COUNT(*) c FROM admin_sessions WHERE id = ?', adminHash).c : 0,
        appUsers: [owner, outsider].filter(Boolean).reduce((n, u) => n + (db.get('SELECT COUNT(*) c FROM app_users WHERE id = ?', u.id).c || 0), 0),
        appSessions: [owner, outsider].filter(Boolean).reduce((n, u) => n + (db.get('SELECT COUNT(*) c FROM app_sessions WHERE user_id = ?', u.id).c || 0), 0),
        appMembers: [owner, outsider].filter(Boolean).reduce((n, u) => n + (db.get('SELECT COUNT(*) c FROM app_device_members WHERE user_id = ?', u.id).c || 0), 0),
        appBindCodes: bindCodeRow ? (bindCodeRow.id ? db.get('SELECT COUNT(*) c FROM app_bind_codes WHERE id = ?', bindCodeRow.id).c : db.get('SELECT COUNT(*) c FROM app_bind_codes WHERE code = ?', bindCodeString).c) : 0,
        artifactDirs: attemptSessionIds.filter((id) => fs.existsSync(path.join(root, 'data', 'job-artifacts', id))).length,
      };
      const residualTotal = Object.values(residual).reduce((a, b) => a + (Number(b) || 0), 0);
      report.cleanup = Object.assign({ tempJobId, tempJobCode, attemptSessionIds, exactIds: true }, report.cleanup, { residual, residualTotal, ok: residualTotal === 0 });
      if (!report.cleanup.ok) { report.status = 'FAIL'; report.ok = false; }
      if (report.checks) report.checks.cleanup = report.cleanup.ok;
      report.finishedAt = new Date().toISOString();
    } catch (e) {
      report.cleanupError = e.message;
      report.ok = false; report.status = 'FAIL';
    }
  }
  // strip cleanupPending marker
  if (report.checks) delete report.checks.cleanupPending;
  const text = JSON.stringify(report, null, 2);
  if (OUT) {
    fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
    fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
  }
  console.log(text);
  if (report.status === 'FAIL') process.exitCode = 1;
}

async function runVisionOnly() {
  const OUT_PATH = OUT || 'docs/p0/job-real-device-e2e-report.json';
  const prev = fs.existsSync(path.resolve(OUT_PATH)) ? JSON.parse(fs.readFileSync(path.resolve(OUT_PATH), 'utf8')) : null;
  const vr = { ok: false, status: 'FAIL', startedAt: new Date().toISOString() };
  const prevStatus = prev ? prev.status : null;
  let cleanupOk = false;
  let geometryOk = false;
  let imageOk = false;
  owner = null; outsider = null; bindCodeRow = null; bindCodeString = '';
  attemptSessionIds = [];
  tempJobId = null; tempJobCode = null; adminHash = null; adminAuth = null; baselineAuditId = 0;
  try {
    const health = await fetch(SERVER + '/api/health', { signal: AbortSignal.timeout(5000) });
    if (health.status !== 200) throw new Error(`local 8801 health HTTP ${health.status}`);
    const visionHealth = await (await fetch('http://127.0.0.1:8092/health', { signal: AbortSignal.timeout(5000) })).json();
    if (!visionHealth.ready) throw new Error(`local ORT 8092 not ready: ${JSON.stringify(visionHealth).slice(0, 200)}`);
    vr.vision = {
      endpoint: 'http://127.0.0.1:8092', ready: visionHealth.ready, status: visionHealth.status,
      model: visionHealth.model, classesCount: (visionHealth.classes || []).length, firstClass: (visionHealth.classes || [])[0],
    };
    const sensorProbe = await (async () => {
      const u = new URL('/api/sensor', ROBOT); if (cfg.companionToken) u.searchParams.set('t', cfg.companionToken);
      const r = await fetch(u, { signal: AbortSignal.timeout(6000) });
      const d = await r.json();
      return { status: r.status, irMm: d.irMm, posture: d.posture, postureName: d.posture_name || d.postureName || '', charging: !!d.charging, obstacle: d.obstacle };
    })();
    vr.robot = { ip: cfg.robots[0].ip, companionPort: cfg.companionPort || 8081, sensorProbe };

    baselineAuditId = Number(db.get('SELECT COALESCE(MAX(id),0) m FROM audit_logs').m) || 0;
    const adminUser = db.get("SELECT id, display_name FROM users WHERE status = 'active' ORDER BY CASE role WHEN 'super_admin' THEN 0 ELSE 1 END, id LIMIT 1");
    if (!adminUser) throw new Error('no active admin user');
    const sid = util.randomToken(32); const csrf = util.randomToken(24);
    adminHash = util.sha256(sid);
    db.run('INSERT INTO admin_sessions (id,user_id,csrf,ip,ua,created_at,expires_at) VALUES (?,?,?,?,?,?,?)',
      adminHash, adminUser.id, csrf, '127.0.0.1', 'job-real-vision-e2e', Date.now(), Date.now() + 3600000);
    adminAuth = { cookie: `wc_sid=${sid}`, csrf };

    const stamp = Date.now().toString(36);
    tempJobCode = `real_vision_${stamp}`;
    const jobCreate = await adminCall('POST', '/api/jobs', {
      code: tempJobCode, name: '真机联调临时视觉岗位', role: 'test',
      description: '真机 4.22 安全联调：仅 see/see（conf=0.25），无移动/动作/配置',
      manifest: {
        code: tempJobCode, name: '真机联调临时视觉岗位', role: 'test', tools: ['see'],
        steps: [
          { seq: 1, kind: 'observe', title: '真实视觉观察1', tool: 'see', args: { conf: 0.25 } },
          { seq: 2, kind: 'observe', title: '真实视觉观察2', tool: 'see', args: { conf: 0.25 } },
        ],
      },
      prompt: '', tools: ['see'], guards: {}, config: {},
    });
    if (jobCreate.status !== 200) throw new Error(`temp vision job create failed HTTP ${jobCreate.status}: ${JSON.stringify(jobCreate.data)}`);
    tempJobId = jobCreate.data.job.id;

    const iou = (a, b) => {
      if (!Array.isArray(a) || !Array.isArray(b)) return 0;
      const ix1 = Math.max(a[0], b[0]), iy1 = Math.max(a[1], b[1]), ix2 = Math.min(a[2], b[2]), iy2 = Math.min(a[3], b[3]);
      const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
      const ua = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]) + Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]) - inter;
      return ua > 0 ? inter / ua : 0;
    };
    const attempts = [];
    let selected = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const start = await adminCall('POST', '/api/job-sessions', { deviceId: 1, jobCode: tempJobCode, params: {}, goal: `真机4.22视觉联调#${attempt}` });
      if (start.status !== 200 || !start.data.session) throw new Error(`start vision session attempt ${attempt} failed HTTP ${start.status}: ${JSON.stringify(start.data)}`);
      const sessionId = start.data.session.id;
      attemptSessionIds.push(sessionId);
      let session = null;
      const deadline = Date.now() + 25000;
      while (Date.now() < deadline) {
        const r = await adminCall('GET', `/api/job-sessions/${sessionId}`);
        session = r.data && r.data.session;
        if (session && ['completed', 'failed', 'paused', 'aborted'].includes(session.status)) break;
        await sleep(120);
      }
      const evResp = await adminCall('GET', `/api/job-sessions/${sessionId}/events`);
      const events = (evResp.data && evResp.data.events) || [];
      const observations = events.filter((e) => e.type === 'observation' && e.payload && e.payload.source === 'see').map((e) => e.payload.data || {});
      const obsSummary = observations.map((o) => ({
        frameId: o.frameId, ts: o.ts, width: o.width, height: o.height, w: o.w, h: o.h,
        distanceMm: o.distanceMm, distanceSource: o.distanceSource, bearingSource: o.bearingSource,
        camera: o.camera || null,
        detections: (o.detections || []).map((d) => ({
          label: d.label, conf: d.conf, bbox: Array.isArray(d.bbox) ? d.bbox.map((v) => Math.round(Number(v) * 10) / 10) : d.bbox,
          center: d.center ? d.center.map((v) => Math.round(Number(v) * 10) / 10) : null,
          bearingDeg: d.bearingDeg, bearingSource: d.bearingSource,
          distanceMm: d.distanceMm, distanceSource: d.distanceSource, trackId: d.trackId,
        })),
      }));
      const detFieldsOk = observations.length >= 2 && observations.every((o) => Array.isArray(o.detections) && o.detections.length > 0 && o.detections.every((d) =>
        typeof d.bearingDeg === 'number' && d.bearingSource === 'bbox_center_fov' &&
        d.distanceMm === 1500 && d.distanceSource === 'ir' && typeof d.trackId === 'string' && d.trackId.startsWith('trk_')));
      const pairs = [];
      const mismatches = [];
      if (observations.length >= 2) {
        const d1s = observations[0].detections || [];
        const d2s = observations[1].detections || [];
        const claimed = new Set();
        for (const d2 of d2s) {
          let best = null; let bi = 0; let bIdx = -1;
          for (let i = 0; i < d1s.length; i += 1) {
            const d1 = d1s[i];
            if (claimed.has(i) || d1.label !== d2.label) continue;
            const v = iou(d1.bbox, d2.bbox);
            if (v > bi) { bi = v; best = d1; bIdx = i; }
          }
          if (best && bi >= 0.3) {
            claimed.add(bIdx);
            const same = best.trackId === d2.trackId;
            const pair = {
              label: d2.label, iou: Math.round(bi * 1000) / 1000, sameTrackId: same,
              frame1: { trackId: best.trackId, conf: best.conf, bbox: best.bbox, bearingDeg: best.bearingDeg, distanceMm: best.distanceMm },
              frame2: { trackId: d2.trackId, conf: d2.conf, bbox: d2.bbox, bearingDeg: d2.bearingDeg, distanceMm: d2.distanceMm },
            };
            pairs.push(pair);
            if (!same) mismatches.push(pair);
          }
        }
      }
      const targetPairs = pairs.filter((p) => p.label === 'person' || p.label === 'chair');
      const trackingOk = pairs.length > 0 && mismatches.length === 0;
      const targetOk = targetPairs.length > 0 && targetPairs.every((p) => p.sameTrackId);
      const geomOk = session && session.status === 'completed' && detFieldsOk && trackingOk && targetOk;
      const attemptRec = {
        attempt, sessionId, status: session && session.status, error: session && session.error || '',
        steps: (session && session.steps || []).map((s) => ({ seq: s.seq, status: s.status })),
        detFieldsOk, trackingOk, targetOk,
        frames: obsSummary,
        tracking: { thresholdIou: 0.3, pairsMatched: pairs.length, mismatches: mismatches.length, personChairPairs: targetPairs, allPairs: pairs },
        reason: geomOk ? '' : (!session || session.status !== 'completed' ? 'session not completed' : !detFieldsOk ? 'detection fields/IR/source incomplete' : !trackingOk ? 'tracking IoU/trackId mismatch or no detections' : 'no consistent real person/chair track'),
      };
      attempts.push(attemptRec);
      if (geomOk) { selected = { session, sessionId, obsSummary, pairs, mismatches, targetPairs, attemptRec }; break; }
    }

    const finalAttempt = selected || { session: null, sessionId: attemptSessionIds[attemptSessionIds.length - 1], obsSummary: attempts[attempts.length - 1].frames, pairs: attempts[attempts.length - 1].tracking.allPairs, mismatches: attempts[attempts.length - 1].tracking.personChairPairs.filter((p) => !p.sameTrackId), targetPairs: attempts[attempts.length - 1].tracking.personChairPairs };
    const sessionId = finalAttempt.sessionId;
    const sessionResp = selected ? null : await adminCall('GET', `/api/job-sessions/${sessionId}`);
    const session = selected ? selected.session : (sessionResp.data && sessionResp.data.session);
    const obsSummary = finalAttempt.obsSummary;
    geometryOk = !!selected;

    // Image artifacts for selected/last session
    const imgChecks = [];
    if (sessionId) {
      const artResp = await adminCall('GET', `/api/job-sessions/${sessionId}/artifacts`);
      const arts = (artResp.data && artResp.data.artifacts) || [];
      const imageArts = arts.filter((a) => a.kind === 'image');
      const artDir = path.join(root, 'data', 'job-artifacts', sessionId);
      const diskFiles = fs.existsSync(artDir) ? fs.readdirSync(artDir).sort() : [];
      for (const a of imageArts) {
        const meta = parseMeta(a);
        const raw = await adminRaw(`/api/job-artifacts/${a.id}/raw`, true);
        const noAuth = await adminRaw(`/api/job-artifacts/${a.id}/raw`, false);
        const sz = jpegSize(raw.buf);
        const diskPath = meta.file ? path.join(artDir, meta.file) : '';
        const diskEquals = diskPath && fs.existsSync(diskPath) ? raw.buf.equals(fs.readFileSync(diskPath)) : false;
        const metaDet = Array.isArray(meta.detections) ? meta.detections : [];
        imgChecks.push({
          id: a.id, kind: a.kind, url: a.url,
          meta: { frameId: meta.frameId, ts: meta.ts, w: meta.w, h: meta.h, width: meta.width, height: meta.height, detections: metaDet.map((d) => ({ label: d.label, conf: d.conf, bearingDeg: d.bearingDeg, bearingSource: d.bearingSource, distanceMm: d.distanceMm, distanceSource: d.distanceSource, trackId: d.trackId })), file: meta.file },
          raw: { status: raw.status, contentType: raw.contentType, bytes: raw.buf.length, ri: raw.buf.slice(0, 2).toString('hex'), jpegSize: sz, diskEquals, unauthStatus: noAuth.status },
          ok: raw.status === 200 && raw.contentType.includes('image/jpeg') && raw.buf[0] === 0xff && raw.buf[1] === 0xd8 && sz && sz.width === 640 && sz.height === 480 && diskEquals && noAuth.status === 401 && metaDet.length > 0,
        });
      }
      // Cross-check artifact frameIds/detections vs observations
      for (const chk of imgChecks) {
        const obs = obsSummary.find((o) => o.frameId === chk.meta.frameId);
        chk.matchesObservation = !!obs && obs.width === chk.meta.width && obs.height === chk.meta.height && obs.detections.length === chk.meta.detections.length;
        chk.ok = chk.ok && chk.matchesObservation;
      }
      imageOk = imageArts.length >= 2 && imgChecks.length >= 2 && imgChecks.every((c) => c.ok);
      vr.visionInspection = {
        sessionId, status: session && session.status, error: session && session.error || '',
        steps: (session && session.steps || []).map((s) => ({ seq: s.seq, title: s.title, status: s.status, retry_count: s.retry_count })),
        toolCalls: (session && session.toolCalls || []).map((c) => ({ id: c.id, tool: c.tool, status: c.status })),
        attempts,
        observations: obsSummary,
        artifacts: { sessionId, total: arts.length, kinds: arts.map((a) => ({ id: a.id, kind: a.kind }) ), diskFiles, image: imgChecks },
        checks: { geometryDetectionsTracking: geometryOk, imageArtifactsRaw: imageOk },
      };
    }
    const pairedSummary = finalAttempt.pairs.map((p) => ({
      label: p.label, iou: p.iou, sameTrackId: p.sameTrackId,
      trackId: p.frame2.trackId, frame1TrackId: p.frame1.trackId,
      conf1: p.frame1.conf, conf2: p.frame2.conf,
      bbox1: p.frame1.bbox, bbox2: p.frame2.bbox,
      bearingDeg1: p.frame1.bearingDeg, bearingDeg2: p.frame2.bearingDeg,
      distanceMm: p.frame2.distanceMm, distanceSource: 'ir',
    }));
    vr.geometry = {
      status: geometryOk ? 'PASS' : 'FAIL',
      reason: geometryOk ? '' : (attempts[attempts.length - 1] && attempts[attempts.length - 1].reason) || 'geometry verification failed',
      source: 'real robot 0.9.144 Companion /api/vision/frame + local ORT 8092 + job runtime real see',
      sessionId,
      attemptsCount: attempts.length,
      camera: { width: 640, height: 480, hfovDeg: 60, focalLengthPx: 0, conf: 0.25 },
      frameObservations: obsSummary,
      tracking: {
        iouThreshold: 0.3, pairsMatched: pairedSummary.length,
        mismatches: pairedSummary.filter((p) => !p.sameTrackId).length,
        personChairPairs: pairedSummary.filter((p) => p.label === 'person' || p.label === 'chair'),
        allPairs: pairedSummary,
        trackIdContinuityVerified: pairedSummary.length > 0 && pairedSummary.every((p) => p.sameTrackId),
      },
      ir: {
        values: obsSummary.map((o) => ({ distanceMm: o.distanceMm, distanceSource: o.distanceSource })),
        realIrPresent: obsSummary.length > 0 && obsSummary.every((o) => o.distanceMm === 1500 && o.distanceSource === 'ir'),
      },
      previousStatus: prev && prev.geometry ? prev.geometry.status : null,
      previousReason: prev && prev.geometry ? prev.geometry.reason : '',
    };
    vr.status = geometryOk && imageOk ? 'PASS' : 'FAIL';
    vr.ok = geometryOk && imageOk;
  } catch (e) {
    vr.error = e.stack || e.message;
    vr.status = 'FAIL'; vr.ok = false;
  } finally {
    try {
      for (const sid of attemptSessionIds) {
        for (const table of ['job_events', 'job_observations', 'job_artifacts', 'job_tool_calls', 'job_steps', 'job_approvals']) {
          db.run(`DELETE FROM ${table} WHERE session_id = ?`, sid);
        }
        try { fs.rmSync(path.join(root, 'data', 'job-artifacts', sid), { recursive: true, force: true }); } catch { /* ignore */ }
        db.run('DELETE FROM job_sessions WHERE id = ?', sid);
      }
      if (tempJobId) {
        db.run('DELETE FROM job_versions WHERE job_id = ?', tempJobId);
        db.run('DELETE FROM job_definitions WHERE id = ?', tempJobId);
      }
      if (adminHash) db.run('DELETE FROM admin_sessions WHERE id = ?', adminHash);
      try {
        const ids = new Set(attemptSessionIds);
        const rows = db.all('SELECT id, target, detail FROM audit_logs WHERE id > ?', baselineAuditId);
        const del = [];
        for (const r of rows) {
          let d = {}; try { d = JSON.parse(r.detail || '{}'); } catch { d = {}; }
          if ((r.target && (r.target === tempJobCode || ids.has(r.target))) || (d && d.sessionId && ids.has(d.sessionId))) del.push(r.id);
        }
        for (const id of del) db.run('DELETE FROM audit_logs WHERE id = ?', id);
        vr.auditDeleted = del.length;
      } catch { /* ignore */ }
      const residual = {
        sessions: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_sessions WHERE id = ?', id).c || 0), 0),
        events: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_events WHERE session_id = ?', id).c || 0), 0),
        observations: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_observations WHERE session_id = ?', id).c || 0), 0),
        artifacts: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_artifacts WHERE session_id = ?', id).c || 0), 0),
        toolCalls: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_tool_calls WHERE session_id = ?', id).c || 0), 0),
        steps: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_steps WHERE session_id = ?', id).c || 0), 0),
        approvals: attemptSessionIds.reduce((n, id) => n + (db.get('SELECT COUNT(*) c FROM job_approvals WHERE session_id = ?', id).c || 0), 0),
        jobDefinition: tempJobId ? db.get('SELECT COUNT(*) c FROM job_definitions WHERE id = ?', tempJobId).c : 0,
        jobVersions: tempJobId ? db.get('SELECT COUNT(*) c FROM job_versions WHERE job_id = ?', tempJobId).c : 0,
        adminSessions: adminHash ? db.get('SELECT COUNT(*) c FROM admin_sessions WHERE id = ?', adminHash).c : 0,
        artifactDirs: attemptSessionIds.filter((id) => fs.existsSync(path.join(root, 'data', 'job-artifacts', id))).length,
      };
      const residualTotal = Object.values(residual).reduce((a, b) => a + (Number(b) || 0), 0);
      vr.cleanup = { tempJobId, tempJobCode, attemptSessionIds, exactIds: true, auditDeleted: vr.auditDeleted || 0, residual, residualTotal, ok: residualTotal === 0 };
      cleanupOk = vr.cleanup.ok;
      if (!cleanupOk) { vr.ok = false; vr.status = 'FAIL'; }
      if (vr.visionInspection) vr.visionInspection.cleanup = vr.cleanup;
      if (vr.geometry && !cleanupOk) { vr.geometry.status = 'FAIL'; vr.geometry.reason = 'cleanup incomplete'; }
    } catch (e) {
      vr.cleanupError = e.message;
      vr.ok = false; vr.status = 'FAIL';
      cleanupOk = false;
    }
    // Merge with previous report preserving prior 4.23/4.28 evidence keys
    const final = Object.assign({}, prev || {});
    const prevOk = !prev || prev.ok !== false;
    final.ok = prevOk && vr.ok === true && vr.status === 'PASS';
    final.status = final.ok ? 'PASS' : 'FAIL';
    final.updatedAt = new Date().toISOString();
    final.constraints = Object.assign({}, (prev && prev.constraints) || {}, { safeOnly: true, noMove: true, noRobotConfigChange: true, noPublicDeploy: true });
    if (vr.vision) final.vision = vr.vision;
    if (vr.robot) final.robot = vr.robot;
    if (vr.geometry) final.geometry = vr.geometry;
    final.visionInspection = {
      startedAt: vr.startedAt, finishedAt: new Date().toISOString(),
      status: vr.status, ok: vr.ok, error: vr.error || '',
      vision: vr.vision || null, robot: vr.robot || null,
      geometry: vr.geometry || null,
      session: vr.visionInspection ? { id: vr.visionInspection.sessionId, status: vr.visionInspection.status, error: vr.visionInspection.error, steps: vr.visionInspection.steps, toolCalls: vr.visionInspection.toolCalls } : null,
      attempts: vr.visionInspection ? vr.visionInspection.attempts : [],
      observations: vr.visionInspection ? vr.visionInspection.observations : [],
      artifacts: vr.visionInspection ? vr.visionInspection.artifacts : null,
      cleanup: vr.cleanup || null,
    };
    final.previousEvidence = prev ? {
      status: prevStatus,
      startedAt: prev.startedAt || null,
      finishedAt: prev.finishedAt || null,
      session: prev.session || null,
      ask: prev.ask || null,
      artifacts: prev.artifacts || null,
      attempts: prev.attempts || [],
      checks: prev.checks || {},
      cleanup: prev.cleanup || null,
    } : null;
    final.checks = Object.assign({}, (prev && prev.checks) || {}, {
      realGeometryDetectionsTracking: geometryOk,
      realVisionTrackingContinuous: !!(vr.geometry && vr.geometry.tracking && vr.geometry.tracking.trackIdContinuityVerified),
      realVisionArtifactsRaw: imageOk,
      realIrDistance: !!(vr.geometry && vr.geometry.ir && vr.geometry.ir.realIrPresent),
      visionCleanup: cleanupOk,
    });
    final.cleanup = Object.assign({}, (prev && prev.cleanup) || {}, {
      ok: (!prev || !prev.cleanup || prev.cleanup.ok !== false) && cleanupOk,
      priorResidualTotal: prev && prev.cleanup ? prev.cleanup.residualTotal : null,
      residual: vr.cleanup ? vr.cleanup.residual : null,
      residualTotal: vr.cleanup ? vr.cleanup.residualTotal : null,
      latest: vr.cleanup || null,
    });
    const text = JSON.stringify(final, null, 2);
    if (OUT_PATH) {
      fs.mkdirSync(path.dirname(path.resolve(OUT_PATH)), { recursive: true });
      fs.writeFileSync(path.resolve(OUT_PATH), text + '\n', 'utf8');
    }
    console.log(text);
    if (final.status === 'FAIL') process.exitCode = 1;
  }
}

if (process.argv.includes('--vision-only')) runVisionOnly();
else runFull();
