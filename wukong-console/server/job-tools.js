'use strict';

const crypto = require('crypto');
const hub = require('./hub-client');
const companion = require('./companion-direct');
const vision = require('./job-vision');
const jobArtifacts = require('./job-artifacts');
const mock = require('./job-mock');
const motionPolicy = require('./motion-policy');
const { now, toJson, parseJson } = require('./util');

const TOOLS = [
  { name: 'see', kind: 'vision', risk: 'low', approval: 0, timeout: 20000, input: { labels: 'array', max: 'number', source: 'string' }, output: { ts: 'number', detections: 'array' } },
  { name: 'find', kind: 'vision', risk: 'low', approval: 0, timeout: 20000, input: { label: 'string', timeoutMs: 'number' }, output: { found: 'boolean', detection: 'object' } },
  { name: 'who_is_there', kind: 'robot', risk: 'low', approval: 0, timeout: 30000, input: {}, output: { count: 'number', faces: 'array' } },
  { name: 'distance', kind: 'robot', risk: 'low', approval: 0, timeout: 10000, input: {}, output: { irMm: 'number', posture: 'string' } },
  { name: 'say', kind: 'robot', risk: 'low', approval: 0, timeout: 20000, input: { text: 'string', interrupt: 'boolean' }, output: { spoken: 'boolean' } },
  { name: 'ask', kind: 'robot', risk: 'medium', approval: 0, timeout: 35000, input: { question: 'string', timeoutMs: 'number', choices: 'array' }, output: { transcript: 'string', confidence: 'number', timedOut: 'boolean' } },
  { name: 'gesture', kind: 'robot', risk: 'medium', approval: 0, timeout: 30000, input: { name: 'string', id: 'string' }, output: { name: 'string', code: 'number' } },
  { name: 'expression', kind: 'robot', risk: 'low', approval: 0, timeout: 15000, input: { name: 'string', id: 'string' }, output: { name: 'string', code: 'number' } },
  { name: 'move', kind: 'robot', risk: 'medium', approval: 0, timeout: 20000, input: { dir: 'string', steps: 'number' }, output: { dir: 'string', steps: 'number', irMm: 'number' } },
  { name: 'turn_to_bearing', kind: 'robot', risk: 'medium', approval: 0, timeout: 30000, input: { bearingDeg: 'number', toleranceDeg: 'number' }, output: { finalBearingDeg: 'number', attempts: 'number' } },
  { name: 'stop', kind: 'robot', risk: 'low', approval: 0, timeout: 12000, input: {}, output: { stopped: 'boolean' } },
  { name: 'get_state', kind: 'robot', risk: 'low', approval: 0, timeout: 10000, input: {}, output: { battery: 'number', charging: 'boolean', posture: 'string' } },
  { name: 'log', kind: 'backend', risk: 'low', approval: 0, timeout: 5000, input: { event: 'string', payload: 'object' }, output: { eventId: 'number' } },
  { name: 'notify', kind: 'backend', risk: 'high', approval: 1, timeout: 15000, input: { channel: 'string', to: 'string', text: 'string' }, output: { sent: 'boolean', messageId: 'string' } },
  { name: 'wait', kind: 'backend', risk: 'low', approval: 0, timeout: 6000, input: { ms: 'number' }, output: { waitedMs: 'number' } },
];

function seeds() {
  return TOOLS.map((t) => ({
    name: t.name,
    kind: t.kind,
    description: `${t.name}（P0 工具）`,
    input_schema: toJson({ type: 'object', properties: Object.fromEntries(Object.entries(t.input).map(([k, v]) => [k, { type: v }])) }),
    output_schema: toJson({ type: 'object', properties: Object.fromEntries(Object.entries(t.output).map(([k, v]) => [k, { type: v }])) }),
    risk_level: t.risk,
    requires_approval: t.approval,
    timeout_ms: t.timeout,
    idempotent: t.idempotent === false ? 0 : 1,
    endpoint: `${t.kind}:${t.name}`,
    enabled: 1,
    version: 1,
  }));
}

function seed(dbi) {
  const ts = now();
  for (const t of seeds()) {
    const row = dbi.get('SELECT id FROM job_tools WHERE name = ?', t.name);
    if (row) {
      dbi.run('UPDATE job_tools SET kind=?, description=?, input_schema=?, output_schema=?, risk_level=?, requires_approval=?, timeout_ms=?, endpoint=?, enabled=1, version=version+1, updated_at=? WHERE id=?',
        t.kind, t.description, t.input_schema, t.output_schema, t.risk_level, t.requires_approval, t.timeout_ms, t.endpoint, ts, row.id);
    } else {
      dbi.run('INSERT INTO job_tools (name,kind,description,input_schema,output_schema,risk_level,requires_approval,timeout_ms,idempotent,endpoint,enabled,version,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        t.name, t.kind, t.description, t.input_schema, t.output_schema, t.risk_level, t.requires_approval, t.timeout_ms, t.idempotent, t.endpoint, 1, 1, ts, ts);
    }
  }
}

function envelope(ok, data, extra = {}) {
  return Object.assign({ ok: !!ok, code: ok ? 0 : (extra.code || 'tool_error'), data: ok ? (data || {}) : {}, error: ok ? null : (extra.error || '工具执行失败'), latencyMs: extra.latencyMs || 0, riskLevel: extra.riskLevel || 'low', approvalId: extra.approvalId || null }, extra.safe || {});
}

function isMock(device, dbi) {
  const globalMock = dbi.kvGet('job.mock', null);
  if (globalMock === true) return true;
  if (globalMock === false) return false;
  try { return parseJson(device && device.settings, {}).mock === true; } catch { return false; }
}

async function companionGet(device, path, params, timeout) {
  return companion.call(device, path, params || {}, timeout || 8000);
}

function unwrapPayload(v) {
  if (v && typeof v === 'object' && v.data && typeof v.data === 'object' && !Array.isArray(v.data)) return v.data;
  return v && typeof v === 'object' ? v : {};
}

async function execute({ dbi, device, name, args = {}, sessionId = '', stepId = '', mock: mockOverride }) {
  const started = Date.now();
  const tool = dbi.get('SELECT * FROM job_tools WHERE name = ? AND enabled = 1', name);
  if (!tool) return envelope(false, null, { code: 'tool_not_registered', error: `工具未注册：${name}`, latencyMs: Date.now() - started });
  const riskLevel = tool.risk_level;
  const mockMode = mockOverride === true || isMock(device, dbi);
  let out;
  try {
    if (mockMode && !['log', 'notify', 'wait'].includes(name)) {
      out = await mock.execute(name, args, { dbi, device, sessionId, stepId });
    } else if (name === 'see' || name === 'find') {
      const observed = await vision.observe(device, args, { dbi, sessionId });
      out = observed.result;
      if (observed.fallback && name === 'find') {
        const label = String(args.label || 'person').trim() || 'person';
        const pp = out.local ? out.local.personPresent : null;
        const found = label.toLowerCase() === 'person' ? (typeof pp === 'boolean' ? pp : null) : null;
        out = Object.assign({}, out, { label, found, detection: null, supported: label.toLowerCase() === 'person' });
      }
      if (sessionId && observed.frame && Buffer.isBuffer(observed.frame.buffer)) {
        const art = jobArtifacts.save({
          sessionId, stepId, kind: 'image', buffer: observed.frame.buffer, ext: 'jpg', mime: 'image/jpeg',
          meta: {
            frameId: out.frameId || '',
            ts: out.ts || 0,
            w: out.width || null,
            h: out.height || null,
            width: out.width || null,
            height: out.height || null,
            detections: out.detections || [],
          },
        });
        out.artifact = { id: art.id, kind: art.kind, url: art.url };
      }
    } else if (name === 'who_is_there') {
      const r = await companionGet(device, '/api/face/who', {}, 30000);
      const body = r.data || {};
      if (!r.ok || body.ok === false) throw Object.assign(new Error(body.message || body.error || '人脸识别不可用'), { code: body.code || 'face_unavailable' });
      const d = unwrapPayload(body);
      const faces = Array.isArray(d.faces) ? d.faces : [];
      out = { count: Number(d.count) || faces.length, faces };
    } else if (name === 'distance') {
      const r = await companionGet(device, '/api/sensor', {}, 8000);
      const body = r.data || {};
      if (!r.ok || body.ok === false) throw Object.assign(new Error(body.message || body.error || '传感器不可用'), { code: body.code || 'sensor_unavailable' });
      const d = unwrapPayload(body);
      out = { irMm: d.irMm !== undefined ? d.irMm : d.ir, posture: d.posture || '', postureName: d.postureName || d.posture_name || '', charging: !!d.charging, battery: d.battery };
    } else if (name === 'say') {
      const text = String(args.text || '').slice(0, 500);
      if (!text) throw Object.assign(new Error('播报文本不能为空'), { code: 'bad_request' });
      const r = await hub.command(device.sn, 'say', { text }, 20000);
      if (!r.ok || (r.data && r.data.ok === false)) throw Object.assign(new Error((r.data && (r.data.message || r.data.error)) || '播报失败'), { code: (r.data && r.data.code) || 'say_failed' });
      out = { spoken: true };
    } else if (name === 'ask') {
      const question = String(args.question || '').slice(0, 200);
      if (!question) throw Object.assign(new Error('问题不能为空'), { code: 'bad_request' });
      out = await ask(device, args);
      if (sessionId) {
        const evidence = {
          transcript: out.transcript,
          timedOut: out.timedOut,
          confidence: out.confidence,
          question,
          ts: now(),
        };
        const art = jobArtifacts.save({
          sessionId, stepId, kind: 'transcript', buffer: Buffer.from(JSON.stringify(evidence, null, 2), 'utf8'),
          ext: 'json', mime: 'application/json',
          meta: {
            transcript: out.transcript,
            timedOut: out.timedOut,
            confidence: out.confidence,
            question,
          },
        });
        out.artifact = { id: art.id, kind: art.kind, url: art.url };
        const audioEv = out.audioEvidence;
        if (audioEv && typeof audioEv === 'object' && audioEv.url) {
          try {
            const evUrl = String(audioEv.url || '');
            if (!/^\/api\/job\/evidence\/audio\/[A-Za-z0-9_-]+\.wav$/.test(evUrl)) {
              throw Object.assign(new Error('audioEvidence.url 非法'), { code: 'invalid_audio_url', status: 400 });
            }
            const dl = await companion.fetchBinary(device, evUrl, { timeout: 10000, maxBytes: 5 * 1024 * 1024 });
            if (!dl.ok) {
              const dlCode = dl.data && dl.data.code && dl.data.code !== 'companion_http' ? dl.data.code : '';
              const code = dlCode || (dl.status === 403 ? 'privacy_mode' : dl.status === 404 ? 'evidence_not_found' : dl.status === 413 ? 'evidence_too_large' : 'audio_download_failed');
              throw Object.assign(new Error((dl.data && (dl.data.error || dl.data.message)) || `音频证据下载失败 HTTP ${dl.status}`), { code, status: dl.status });
            }
            const wav = dl.buffer;
            if (!Buffer.isBuffer(wav) || wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
              throw Object.assign(new Error('音频证据不是有效 WAV'), { code: 'invalid_audio_wav', status: 502 });
            }
            const evBytes = Number.isFinite(Number(audioEv.bytes)) ? Number(audioEv.bytes) : wav.length;
            const evDuration = Number.isFinite(Number(audioEv.durationMs)) ? Number(audioEv.durationMs) : null;
            const audioArt = jobArtifacts.save({
              sessionId, stepId, kind: 'audio', buffer: wav, ext: 'wav', mime: 'audio/wav',
              meta: {
                id: String(audioEv.id || ''), url: evUrl, evidenceUrl: evUrl,
                bytes: evBytes, actualBytes: wav.length, durationMs: evDuration,
                transcript: out.transcript, timedOut: out.timedOut, confidence: out.confidence, question,
              },
            });
            out.audioArtifact = { id: audioArt.id, kind: audioArt.kind, url: audioArt.url, mime: 'audio/wav', bytes: wav.length };
          } catch (e) {
            out.audioWarning = `音频证据下载失败：${e.message || e.code}`;
            out.audioWarningCode = e.code || 'audio_download_failed';
            try {
              const seq = (dbi.get('SELECT COALESCE(MAX(seq),0) n FROM job_events WHERE session_id = ?', sessionId).n || 0) + 1;
              dbi.run('INSERT INTO job_events (session_id,seq,type,payload_json,created_at) VALUES (?,?,?,?,?)',
                sessionId, seq, 'warning', toJson({
                  source: 'ask', code: 'audio_artifact_failed', reason: out.audioWarningCode,
                  error: String(e.message || e.code || '').slice(0, 300), status: e.status || 0,
                  evidenceId: audioEv.id || '', evidenceUrl: String(audioEv.url || '').slice(0, 300),
                }), now());
              if (typeof dbi.audit === 'function') {
                dbi.audit({
                  actorName: 'job-tools', action: 'job.artifact.warning', target: device.sn,
                  detail: { sessionId, stepId, kind: 'audio', code: 'audio_artifact_failed', reason: out.audioWarningCode, status: e.status || 0, evidenceId: audioEv.id || '' },
                });
              }
            } catch { /* warning must not break ask */ }
          }
        }
      }
    } else if (name === 'gesture') {
      const id = String(args.id || args.name || '');
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw Object.assign(new Error('动作必须使用合法 action_id'), { code: 'invalid_action_id' });
      const motion = motionPolicy.resolveJobPolicy({ dbi, device, sessionId });
      const h = await hub.command(device.sn, 'health', {}, 5000);
      const hs = unwrapPayload((h && h.data) || {});
      if (h.ok && hs.charging && !motion.allowChargingMotion) throw Object.assign(new Error('机器人正在充电，已跳过动作'), { code: 'charging' });
      if (h.ok && typeof hs.battery === 'number' && hs.battery < 20) throw Object.assign(new Error(`电量过低（${hs.battery}%），已跳过动作`), { code: 'low_battery' });
      const r = await hub.command(device.sn, 'action', { name: id }, 30000);
      const rd = unwrapPayload((r && r.data) || {});
      if (!r.ok || rd.ok === false) throw Object.assign(new Error(rd.message || rd.error || '动作失败'), { code: rd.code || 'gesture_failed' });
      out = { name: args.name || id, code: rd.code || 0 };
    } else if (name === 'expression') {
      const id = String(args.id || args.name || '');
      if (!id) throw Object.assign(new Error('表情名称不能为空'), { code: 'bad_request' });
      const r = await hub.command(device.sn, 'expression', { name: id }, 15000);
      const rd = unwrapPayload((r && r.data) || {});
      if (!r.ok || rd.ok === false) throw Object.assign(new Error(rd.message || rd.error || '表情失败'), { code: rd.code || 'expression_failed' });
      out = { name: args.name || id, code: rd.code || 0 };
    } else if (name === 'move') {
      out = await move(dbi, device, sessionId, args);
    } else if (name === 'turn_to_bearing') {
      throw Object.assign(new Error('当前机器人侧未提供 bearing 视觉伺服，turn_to_bearing 暂不支持'), { code: 'tool_not_supported' });
    } else if (name === 'stop') {
      const parts = await Promise.allSettled([
        hub.command(device.sn, 'stop', {}, 8000),
        hub.command(device.sn, 'stop-motion', {}, 8000),
        hub.command(device.sn, 'music-stop', {}, 8000),
      ]);
      out = {
        stopped: true,
        parts: parts.map((p) => {
          if (p.status !== 'fulfilled' || !p.value) return { ok: false };
          const rd = unwrapPayload(p.value.data || {});
          return { ok: p.value.ok && rd.ok !== false };
        }),
      };
    } else if (name === 'get_state') {
      const [h, s] = await Promise.all([
        hub.command(device.sn, 'health', {}, 5000).catch(() => null),
        companionGet(device, '/api/sensor', {}, 6000).catch(() => null),
      ]);
      const hs = unwrapPayload((h && h.data) || {});
      const ss = unwrapPayload((s && s.data) || {});
      out = {
        battery: hs.battery !== undefined ? hs.battery : ss.battery,
        charging: hs.charging !== undefined ? !!hs.charging : !!ss.charging,
        posture: ss.posture || hs.posture || '',
        privacy: hs.privacy,
        voicePaused: !!hs.voicePaused,
        volume: ss.volume,
        network: ss.network || '',
        currentSessionId: sessionId || '',
        lastError: hs.lastError || '',
      };
    } else if (name === 'log') {
      const session = dbi.get('SELECT id FROM job_sessions WHERE id = ?', sessionId);
      if (!session) throw Object.assign(new Error('会话不存在，无法写日志'), { code: 'session_not_found' });
      const seq = (dbi.get('SELECT COALESCE(MAX(seq),0) n FROM job_events WHERE session_id = ?', sessionId).n || 0) + 1;
      const r = dbi.run('INSERT INTO job_events (session_id,seq,type,payload_json,created_at) VALUES (?,?,?,?,?)', sessionId, seq, 'tool', toJson({ event: args.event || '', payload: args.payload || {} }), now());
      out = { eventId: Number(r.lastInsertRowid) };
    } else if (name === 'notify') {
      out = await notify(dbi, device, args);
    } else if (name === 'wait') {
      const ms = Math.max(0, Math.min(5000, Number(args.ms) || 0));
      await new Promise((res) => setTimeout(res, ms));
      out = { waitedMs: ms };
    } else {
      throw Object.assign(new Error(`工具未实现：${name}`), { code: 'tool_not_implemented' });
    }
    return envelope(true, out, { latencyMs: Date.now() - started, riskLevel });
  } catch (e) {
    return envelope(false, null, { code: e.code || 'tool_error', error: e.message, latencyMs: Date.now() - started, riskLevel });
  }
}

async function ask(device, args) {
  const timeoutMs = Math.max(1000, Math.min(15000, Number(args.timeoutMs) || 8000));
  const r = await companionGet(device, '/api/ask', { question: String(args.question || ''), timeoutMs, choices: Array.isArray(args.choices) ? args.choices.join('|') : '' }, timeoutMs + 15000);
  const body = r.data || {};
  if (!r.ok || body.ok === false) throw Object.assign(new Error(body.message || body.error || '提问失败'), { code: body.code || 'ask_failed' });
  const d = unwrapPayload(body);
  let audioEvidence = null;
  if (d.audioEvidence && typeof d.audioEvidence === 'object' && !Array.isArray(d.audioEvidence)) {
    audioEvidence = Object.assign({}, d.audioEvidence, {
      id: String(d.audioEvidence.id || ''),
      url: String(d.audioEvidence.url || ''),
      bytes: d.audioEvidence.bytes !== undefined && d.audioEvidence.bytes !== null && Number.isFinite(Number(d.audioEvidence.bytes)) ? Number(d.audioEvidence.bytes) : null,
      durationMs: d.audioEvidence.durationMs !== undefined && d.audioEvidence.durationMs !== null && Number.isFinite(Number(d.audioEvidence.durationMs)) ? Number(d.audioEvidence.durationMs) : null,
    });
  }
  return { transcript: String(d.transcript || d.text || ''), confidence: Number(d.confidence) || 0, timedOut: !!d.timedOut, audioEvidence };
}

async function move(dbi, device, sessionId, args) {
  const dirMap = { front: 'forward', forward: 'forward', back: 'backward', backward: 'backward', left: 'left', right: 'right' };
  const dir = dirMap[String(args.dir || '')] || '';
  if (!dir) throw Object.assign(new Error('方向必须是 front/back/left/right'), { code: 'bad_request' });
  const steps = Math.max(1, Math.min(5, Number(args.steps) || 1));
  const motion = motionPolicy.resolveJobPolicy({ dbi, device, sessionId });
  const h = await hub.command(device.sn, 'health', {}, 5000);
  if (!h.ok) throw Object.assign(new Error('无法读取机器人状态，已跳过移动'), { code: 'device_state_unreachable' });
  const hs = unwrapPayload((h && h.data) || {});
  if (hs.charging && !motion.allowChargingMotion) throw Object.assign(new Error('机器人正在充电，已跳过移动'), { code: 'charging' });
  if (typeof hs.battery === 'number' && hs.battery < 20) throw Object.assign(new Error(`电量过低（${hs.battery}%），已跳过移动`), { code: 'low_battery' });
  const s = await companionGet(device, '/api/sensor', {}, 6000);
  const sd = s.ok ? unwrapPayload(s.data || {}) : {};
  const irVal = sd.irMm !== undefined ? sd.irMm : sd.ir;
  const ir = s.ok && irVal !== undefined && irVal !== null && Number.isFinite(Number(irVal)) ? Number(irVal) : null;
  if (dir === 'forward' && ir !== null && ir > 0 && ir < 400) throw Object.assign(new Error('前方障碍过近，已拒绝前进'), { code: 'obstacle_too_close' });
  const r = await hub.command(device.sn, 'move', { dir, step: steps }, 20000);
  const rd = unwrapPayload((r && r.data) || {});
  if (!r.ok || rd.ok === false) throw Object.assign(new Error(rd.message || rd.error || '移动失败'), { code: rd.code || 'move_failed' });
  return { dir, steps, irMm: ir };
}

async function turnToBearing(device, args) {
  const target = Number(args.bearingDeg);
  const tol = Math.max(1, Number(args.toleranceDeg) || 10);
  if (!Number.isFinite(target)) throw Object.assign(new Error('bearingDeg 必须为数字'), { code: 'bad_request' });
  let attempts = 0;
  let bearing = 0;
  while (attempts < 5) {
    attempts += 1;
    const s = await companionGet(device, '/api/sensor', {}, 6000);
    const d = s.ok ? unwrapPayload(s.data || {}) : {};
    bearing = Number(d.bearingDeg !== undefined ? d.bearingDeg : d.heading) || 0;
    if (Math.abs(bearing - target) <= tol) break;
    const r = await hub.command(device.sn, 'move', { dir: target > bearing ? 'right' : 'left', step: 1 }, 15000);
    const rd = unwrapPayload((r && r.data) || {});
    if (!r.ok || rd.ok === false) throw Object.assign(new Error(rd.message || rd.error || '转向失败'), { code: rd.code || 'turn_failed' });
  }
  return { finalBearingDeg: bearing, attempts };
}

async function notify(dbi, device, args) {
  const text = String(args.text || '').slice(0, 500);
  if (!text) throw Object.assign(new Error('通知内容不能为空'), { code: 'bad_request' });
  const ticket = 'H-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const ts = now();
  dbi.run('INSERT INTO handoffs (device_id,person_key,reason,summary,status,created_at,ticket) VALUES (?,?,?,?,?,?,?)',
    device && device.id ? device.id : null, '', String(args.channel || 'staff'), text, 'pending', ts, ticket);
  return { sent: true, messageId: ticket };
}

module.exports = { TOOLS, seeds, seed, execute, isMock, envelope };
