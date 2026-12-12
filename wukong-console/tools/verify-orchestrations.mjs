const BASE = process.env.BASE || 'http://127.0.0.1:8801';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const engine = require('../server/orchestration-engine');
const db = require('../server/db');
const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

async function login() {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' }),
  });
  const data = await r.json();
  return { cookie: (r.headers.get('set-cookie') || '').split(';')[0], csrf: data.csrf };
}
const s = await login();
const call = async (method, p, body) => {
  const headers = { cookie: s.cookie, 'x-csrf-token': s.csrf };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: r.status, data };
};

const list = await call('GET', '/api/orchestrations');
const all = list.data.orchestrations || [];
record('8 capability packs', list.status === 200 && all.length >= 8, `${all.length} packs`);
record('scenario coverage', ['主动感知', '日常交互', '情感陪伴', '业务顾问', '安全守护', '多机演艺', '表演编舞'].every((c) => all.some((o) => o.category === c)));
record('flow + timeline types', all.some((o) => o.type === 'flow') && all.some((o) => o.type === 'timeline'));
record('published by default', all.filter((o) => o.status === 'published').length >= 8);
record('anti-fraud priority top', all.find((o) => o.code === 'anti-fraud-guard')?.priority === 100);

const devices = await call('GET', '/api/devices');
const device = (devices.data.devices || []).find((d) => d.protocol === 'aicontrol') || (devices.data.devices || [])[0];
record('test device available', !!device, device ? device.name : 'none');

const beforeAlerts = ((await call('GET', '/api/alerts')).data.alerts || []).length;
const beforeHandoffs = ((await call('GET', '/api/handoffs')).data.handoffs || []).length;

const fraud = await call('POST', '/api/orchestrations/trigger', {
  deviceId: device.id, dryRun: true,
  event: { type: 'asr_keyword', text: '他说是公检法，让我把钱转到安全账户', crisis: true },
});
record('trigger priority match', fraud.status === 200 && fraud.data.matched && fraud.data.orchestration.code === 'anti-fraud-guard', fraud.data.orchestration ? `${fraud.data.orchestration.code} · ${fraud.data.matches.length} candidates` : 'no match');
record('anti-fraud dry trace', fraud.data.result?.status === 'success' && (fraud.data.result.trace || []).some((t) => t.type === 'say' && t.status === 'skipped') && (fraud.data.result.trace || []).some((t) => t.type === 'alarm' && t.status === 'skipped'));

const care = await call('POST', '/api/orchestrations/trigger', {
  deviceId: device.id, dryRun: true,
  event: { type: 'asr_keyword', text: '我最近一直睡不着，心里憋屈' },
});
record('emotional route', care.status === 200 && care.data.matched && care.data.orchestration.code === 'emotional-healing', care.data.orchestration?.code || 'no match');

const proactive = all.find((o) => o.code === 'proactive-presence');
const proactiveRun = await call('POST', `/api/orchestrations/${proactive.id}/run`, {
  deviceId: device.id, dryRun: true,
  event: { type: 'face_presence', familiar: true, personCount: 1, dwellMs: 2500, confidence: 0.97 },
});
record('nested condition trace', proactiveRun.status === 200 && proactiveRun.data.status === 'success' && JSON.stringify(proactiveRun.data.trace).includes('input.familiar'));

const faceEvent = { type: 'face_presence', familiar: true, personCount: 1, dwellMs: 2500, confidence: 0.97 };
engine.markCooldown(proactive, device.id);
const cooled = engine.matchEvent(faceEvent, { id: device.id, sn: device.sn, protocol: device.protocol });
db.run('DELETE FROM orchestration_cooldowns WHERE device_id = ? AND orchestration_code = ?', device.id, proactive.code);
record('cooldown suppresses repeat', !cooled.some((o) => o.code === 'proactive-presence'), `${cooled.length} matches during cooldown`);

const timeline = all.find((o) => o.code === 'array-parade');
const timelineRun = await call('POST', `/api/orchestrations/${timeline.id}/run`, { deviceId: device.id, dryRun: true, event: { type: 'manual' } });
record('timeline dry-run', timelineRun.status === 200 && timelineRun.data.trace.length >= 8, `${timelineRun.data.trace?.length || 0} cues`);

const afterAlerts = ((await call('GET', '/api/alerts')).data.alerts || []).length;
const afterHandoffs = ((await call('GET', '/api/handoffs')).data.handoffs || []).length;
record('dry-run has no side effects', afterAlerts === beforeAlerts && afterHandoffs === beforeHandoffs, `alerts ${beforeAlerts}→${afterAlerts}, handoffs ${beforeHandoffs}→${afterHandoffs}`);

const code = `verify_orch_${Date.now().toString(36)}`;
const created = await call('POST', '/api/orchestrations', {
  code, name: '验证用编排', category: '验证', type: 'flow', triggerType: 'manual', priority: 1,
  steps: [{ id: 'v1', type: 'say', text: '验证播报' }],
});
record('create draft', created.status === 200 && created.data.id > 0, code);
if (created.data.id) {
  const pub = await call('POST', `/api/orchestrations/${created.data.id}/publish`, {});
  const detail = await call('GET', `/api/orchestrations/${created.data.id}`);
  record('publish version', pub.status === 200 && pub.data.version === 1 && detail.data.orchestration.status === 'published' && (detail.data.versions || []).length === 1);
  const run = await call('POST', `/api/orchestrations/${created.data.id}/run`, { deviceId: device.id, dryRun: true, event: { type: 'manual' } });
  record('published run', run.status === 200 && run.data.status === 'success');
  const del = await call('DELETE', `/api/orchestrations/${created.data.id}`);
  record('delete temporary orchestration', del.status === 200);
}

const runs = await call('GET', '/api/orchestration-runs');
record('run history', runs.status === 200 && (runs.data.runs || []).length >= 4, `${(runs.data.runs || []).length} runs`);

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
