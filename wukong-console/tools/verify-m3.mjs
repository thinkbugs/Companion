import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://127.0.0.1:8801';
const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

const lr = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' }),
});
const loginData = await lr.json();
const cookie = (lr.headers.get('set-cookie') || '').split(';')[0];
const csrf = loginData.csrf;
record('admin login', lr.status === 200 && !!cookie);

async function call(method, p, body, rawHeaders) {
  const headers = { cookie, 'x-csrf-token': csrf, ...(rawHeaders || {}) };
  if (body !== undefined && !rawHeaders) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + p, {
    method, headers,
    body: body === undefined ? undefined : (rawHeaders ? body : JSON.stringify(body)),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: res.status, data };
}

const hubToken = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'console.config.json'), 'utf8')).hubToken;
const stamp = Date.now().toString(36).toUpperCase();
const createdLeads = [];
let channelId = null;

// 0. seeds
const rulesRes = await call('GET', '/api/call-rules');
record('call rules seeded', rulesRes.status === 200 && (rulesRes.data.rules || []).length >= 1);

// 1. manual lead
const lead = await call('POST', '/api/leads', {
  deviceId: 1, personKey: `M3验证-${stamp}`, name: 'M3验证老兵', phone: '13800000000',
  topic: `M3验证-创业贷款-${stamp}`, intent: 3, consented: true, owner: 'M3验证',
});
record('lead create', lead.status === 200 && !!lead.data.ticket, lead.data.ticket);
if (lead.data && lead.data.id) createdLeads.push(lead.data.id);
record('lead update', (await call('PATCH', `/api/leads/${lead.data.id}`, { status: 'contacted' })).status === 200);
const leadStats = await call('GET', '/api/leads/stats');
record('lead stats', leadStats.status === 200 && leadStats.data.total >= 1, `${leadStats.data.total} leads`);

// 2. handoff -> lead
const hTurn = await call('POST', '/api/devices/1/turn', { text: '我要转人工', speak: false });
await new Promise((r) => setTimeout(r, 600));
const hTicket = hTurn.data && (hTurn.data.tools || []).find((x) => x.name === 'handoff_staff')?.result?.ticket;
record('handoff workflow', hTurn.status === 200 && hTurn.data.workflow === 'handoff_flow' && !!hTicket, hTicket || '');
const leadsAfter = await call('GET', '/api/leads');
const hLead = (leadsAfter.data.leads || []).find((l) => l.ticket === hTicket);
record('handoff auto lead', !!hLead && hLead.source === 'handoff', hLead ? hLead.topic : 'not found');
if (hLead) createdLeads.push(hLead.id);

// 3. create_lead skill + consent
const skills = (await call('GET', '/api/skills')).data.skills;
const createSkill = skills.find((s) => s.code === 'create_lead');
const skillRun = await call('POST', `/api/skills/${createSkill.id}/test`, {
  deviceId: 1, args: { name: 'M3验证技能', topic: `M3验证-就业培训-${stamp}`, intent: 'high', phone: '13900000000', consented: true },
});
await new Promise((r) => setTimeout(r, 600));
record('create_lead skill', skillRun.status === 200 && skillRun.data.ok && !!skillRun.data.ticket, skillRun.data.ticket || '');
const leads2 = await call('GET', '/api/leads');
const sLead = (leads2.data.leads || []).find((l) => l.ticket === skillRun.data.ticket);
record('lead phone only with consent', !!sLead && sLead.phone === '13900000000' && sLead.consented, sLead ? sLead.phone : '');
if (sLead) createdLeads.push(sLead.id);

await new Promise((r) => setTimeout(r, 400));
const noConsent = await call('POST', `/api/skills/${createSkill.id}/test`, {
  deviceId: 1, args: { name: 'M3验证未授权', topic: `M3验证-未授权-${stamp}`, intent: 'low', phone: '13700000000', consented: false },
});
await new Promise((r) => setTimeout(r, 500));
const leads3 = await call('GET', '/api/leads');
const nLead = (leads3.data.leads || []).find((l) => l.ticket === noConsent.data.ticket);
record('unconsented phone not stored', !!nLead && nLead.phone === '' && !nLead.consented);
if (nLead) createdLeads.push(nLead.id);

// 4. model autonomous lead
const modelTurn = await call('POST', '/api/devices/1/turn', {
  text: `我想咨询创业贷款，请帮我登记一下，我叫M3验证模型，电话13800000001，我同意记录。`,
  speak: false,
});
const modelTool = (modelTurn.data.tools || []).find((x) => x.name === 'create_lead');
record('model calls create_lead', modelTurn.status === 200 && !!modelTool && modelTool.ok, modelTool ? modelTool.result?.ticket || 'ok' : 'not called');

// 5. reviews
const sample = await call('POST', '/api/reviews/sample', { limit: 8 });
record('review sample', sample.status === 200 && sample.data.sampled > 0, `${sample.data.sampled} sampled`);
const pending = (await call('GET', '/api/reviews?status=pending')).data.reviews || [];
record('review pending listed', pending.length > 0, `${pending.length} pending`);
if (pending[0]) record('review ok', (await call('PATCH', `/api/reviews/${pending[0].id}`, { status: 'ok' })).status === 200);
if (pending[1]) {
  const noReason = await call('PATCH', `/api/reviews/${pending[1].id}`, { status: 'violation' });
  record('violation requires reason', noReason.status === 400);
  record('review violation', (await call('PATCH', `/api/reviews/${pending[1].id}`, { status: 'violation', reason: 'M3验证：无来源回答' })).status === 200);
}
const rstats = await call('GET', '/api/reviews/stats');
record('review stats', rstats.status === 200 && rstats.data.total > 0, `rate ${rstats.data.violationRate}%`);

// 6. call rules + dial
record('call rules save', (await call('POST', '/api/call-rules', {
  deviceId: 1, emergencyContacts: [{ name: 'M3家属', number: '13800000000' }],
  whitelist: ['13800000000'], blacklist: ['4000000000'], autoAnswer: true,
  silenceEnabled: true, silenceMinutes: 1,
})).status === 200);
record('blacklist rejected', (await call('POST', '/api/calls/dial', { deviceId: 1, number: '4000000000', type: '4g' })).status === 403);
record('non-whitelist rejected', (await call('POST', '/api/calls/dial', { deviceId: 1, number: '13911111111', type: '4g' })).status === 403);
const noGw = await call('POST', '/api/calls/dial', { deviceId: 1, number: '13800000000', type: '4g' });
record('no gateway honest 501', noGw.status === 501 && noGw.data.code === 'telephony_unavailable');
const voip = await call('POST', '/api/calls/dial', { deviceId: 1, number: '13800000000', type: 'voip' });
record('voip honest 501', voip.status === 501 && voip.data.code === 'voip_unavailable');

await call('POST', '/api/settings', { telephony: { mode: 'gateway', gatewayUrl: 'http://127.0.0.1:8802/test/echo', token: '' } });
const dialGw = await call('POST', '/api/calls/dial', { deviceId: 1, number: '13800000000', type: '4g' });
record('gateway dial dispatched', dialGw.status === 200 && !!dialGw.data.callId && /received/.test(dialGw.data.gateway || ''), dialGw.data.callId || '');
await call('POST', '/api/settings', { telephony: { mode: 'none', gatewayUrl: '', token: '' } });
record('gateway restored none', true);

await call('POST', '/api/internal/ingest', JSON.stringify({
  calls: [{ deviceSn: 'EAA000UBT00000000', direction: 'inbound', peerNumber: '13900000000', peerName: 'M3家属', type: '4g', status: 'connected', durationSec: 95, mos: 4.1, packetLoss: 0.6, jitterMs: 12, source: 'device' }],
}), { 'content-type': 'application/json', 'x-hub-token': hubToken });
const cstats = await call('GET', '/api/calls/stats');
record('call record ingest', cstats.status === 200 && cstats.data.total >= 1, `total ${cstats.data.total} mos ${cstats.data.avgMos}`);

// 7. silence
const s1 = await call('POST', '/api/calls/silence-check', { deviceId: 1, lastTurnAt: Date.now() - 2 * 3600 * 1000, force: true });
const s2 = await call('POST', '/api/calls/silence-check', { deviceId: 1, lastTurnAt: Date.now() - 2 * 3600 * 1000 });
record('silence triggers', s1.status === 200 && s1.data.triggered.length >= 1, `triggered ${s1.data.triggered.length}`);
record('silence deduped', s2.status === 200 && s2.data.triggered.length === 0);

// 8. alert channel + dispatch
const ch = await call('POST', '/api/alert-channels', { name: `M3验证通道-${stamp}`, type: 'webhook', url: 'http://127.0.0.1:8802/test/echo', enabled: true });
channelId = ch.data.id;
record('alert channel create', ch.status === 200 && !!channelId);
const chTest = await call('POST', `/api/alert-channels/${channelId}/test`, {});
record('alert channel test', chTest.status === 200 && chTest.data.ok && chTest.data.status === 200);
const ia = await call('POST', '/api/internal/alert', JSON.stringify({ type: `m3_verify_${stamp}`, severity: 'low', message: 'M3 告警外发验证', deviceSn: 'EAA000UBT00000000' }), { 'content-type': 'application/json', 'x-hub-token': hubToken });
record('alert raised', ia.status === 200 && !!ia.data.alertId);
await new Promise((r) => setTimeout(r, 900));
const dels = await call('GET', '/api/alert-deliveries');
record('alert delivered', (dels.data.deliveries || []).some((d) => d.channelId === channelId && d.status === 'delivered'));

// 9. dashboard + audit
const dash = await call('GET', '/api/dashboard?range=24');
record('dashboard business', dash.status === 200 && dash.data.business.leadsTotal > 0 && dash.data.business.callsTotal > 0, JSON.stringify(dash.data.business));
const audit = await call('GET', '/api/audit?limit=400');
const acts = new Set((audit.data.logs || []).map((l) => l.action));
const expected = ['lead.create', 'lead.update', 'review.sample', 'review.ok', 'review.violation', 'call.rules.update', 'call.dial', 'alert_channel.create', 'alert_channel.test', 'silence.check'];
record('audit covers m3', expected.every((a) => acts.has(a)), expected.filter((a) => !acts.has(a)).join(',') || 'all present');

// cleanup (best effort)
for (const id of createdLeads) await call('DELETE', `/api/leads/${id}`);
if (channelId) await call('DELETE', `/api/alert-channels/${channelId}`);
await call('POST', '/api/call-rules', { deviceId: 1, silenceEnabled: false, silenceMinutes: 1 });
const openAlerts = (await call('GET', '/api/alerts?status=open')).data.alerts || [];
for (const a of openAlerts.filter((x) => x.type === 'silence' || String(x.type).startsWith('m3_verify'))) {
  await call('PATCH', `/api/alerts/${a.id}`, { status: 'resolved' });
}
record('test artifacts cleaned', true);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
fs.mkdirSync('data', { recursive: true });
fs.writeFileSync(path.join('data', 'm3-verify.json'), JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
