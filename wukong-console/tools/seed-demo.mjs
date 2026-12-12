import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:8801';
const db = new DatabaseSync(path.join(process.cwd(), 'data', 'console.db'));
db.exec('PRAGMA busy_timeout = 5000');
for (const t of ['turns', 'leads', 'answer_reviews', 'call_records', 'handoffs', 'alerts', 'alert_deliveries', 'skill_runs', 'speak_leases']) {
  db.exec(`DELETE FROM ${t}`);
}
db.prepare('UPDATE call_rules SET emergency_contacts = ?, whitelist = ?, blacklist = ?, auto_answer = 1, silence_minutes = 30, silence_enabled = 0')
  .run(JSON.stringify([{ name: '示例家属', number: '13800000000' }]), JSON.stringify(['13800000000']), JSON.stringify([]));
db.close();

const lr = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' }),
});
const session = { cookie: (lr.headers.get('set-cookie') || '').split(';')[0], csrf: (await lr.json()).csrf };
async function call(method, p, body) {
  const headers = { cookie: session.cookie, 'x-csrf-token': session.csrf };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

await call('POST', '/api/bindings', { deviceId: 1, sceneId: 1, personaId: 1 });

const t1 = await call('POST', '/api/devices/1/turn', { text: '服务站什么时候开门？', speak: true });
console.log('turn tool', t1.status, (t1.data.tools || []).map((x) => x.name).join(','));
const t2 = await call('POST', '/api/devices/1/turn', { text: '我要转人工', speak: false });
console.log('turn workflow', t2.status, t2.data.workflow);
const t3 = await call('POST', '/api/devices/1/turn', {
  text: '我想咨询创业贷款，请帮我登记一下，我叫示例老兵，电话13800000000，我同意记录。', speak: false,
});
console.log('turn lead', t3.status, (t3.data.tools || []).map((x) => x.name).join(','));

const lead = await call('POST', '/api/leads', {
  deviceId: 1, personKey: '示例老兵', name: '示例老兵', phone: '13800000000',
  topic: '就业创业政策咨询', intent: 3, consented: true, owner: '服务站',
});
console.log('manual lead', lead.status);

const sampled = await call('POST', '/api/reviews/sample', { limit: 2 });
console.log('reviews sampled', sampled.status, sampled.data.sampled);

const callRec = await call('POST', '/api/calls', {
  deviceId: 1, direction: 'inbound', peerNumber: '13900000000', peerName: '示例家属',
  type: '4g', status: 'connected', durationSec: 95, mos: 4.1, packetLoss: 0.6, jitterMs: 12, source: 'device',
});
console.log('call record', callRec.status);

const skills = await call('GET', '/api/skills');
const hours = (skills.data.skills || []).find((s) => s.code === 'service_hours');
if (hours) await call('POST', `/api/skills/${hours.id}/test`, { deviceId: 1, args: {} });

const users = await call('GET', '/api/users');
for (const u of (users.data.users || []).filter((x) => x.username.startsWith('test_') || x.username.startsWith('m4_'))) {
  await call('DELETE', `/api/users/${u.id}`);
}
const orgs = await call('GET', '/api/orgs');
for (const o of (orgs.data.orgs || []).filter((x) => x.name.startsWith('M4'))) {
  await call('DELETE', `/api/orgs/${o.id}`);
}

const dash = await call('GET', '/api/dashboard?range=24');
console.log('business', JSON.stringify(dash.data.business));
const leads = await call('GET', '/api/leads');
console.log('leads', (leads.data.leads || []).map((x) => x.source + ':' + x.topic).join(' | '));
const reviews = await call('GET', '/api/reviews');
console.log('reviews', (reviews.data.reviews || []).map((x) => x.status).join(','));
fs.writeFileSync('data/demo-state.json', JSON.stringify({
  business: dash.data.business,
  leads: leads.data.leads,
  reviews: reviews.data.reviews,
}, null, 2));
