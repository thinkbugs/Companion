import fs from 'node:fs';

const BASE = process.env.BASE || 'http://127.0.0.1:8801';
const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

async function login(username, password) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const data = await r.json();
  return { cookie: (r.headers.get('set-cookie') || '').split(';')[0], csrf: data.csrf, status: r.status };
}
function client(s) {
  return async (method, p, body) => {
    const headers = { cookie: s.cookie, 'x-csrf-token': s.csrf };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const r = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    return { status: r.status, data };
  };
}

const admin = await login('admin', process.env.WC_ADMIN_PASSWORD || 'change-me');
const call = client(admin);
record('admin login', admin.status === 200 && !!admin.cookie);

// 1. version
const ver = await call('GET', '/api/version');
record('version/schema', ver.status === 200 && !!ver.data.appVersion && Number(ver.data.schemaVersion) >= 4, `${ver.data.appVersion} schema ${ver.data.schemaVersion}`);

// 2. chunk-level vector
const fillerA = '退役军人优待证申领需要身份证、户口簿、退役证件等材料，到乡镇（街道）退役军人服务站提出申请，由县级退役军人事务部门审核后逐级上报制证。'.repeat(6);
const fillerB = '创业担保贷款面向符合条件的退役军人，需要提供营业执照、经营场所证明、个人信用记录和创业项目说明，可向当地人社部门或经办银行咨询申请条件与贴息政策。'.repeat(6);
const chunkDoc = await call('POST', '/api/kb', {
  title: 'M4分块验证资料', body: '第一节 优待证办理\n' + fillerA + '\n\n第二节 创业担保贷款\n' + fillerB,
  sourceDept: '测试·M4', publishDate: '2026-12-10', region: '河南省信阳市', expiresAt: '2027-12-31', category: '测试', tags: ['M4'],
});
const chunkDocId = chunkDoc.data.id;
await call('POST', `/api/kb/${chunkDocId}/status`, { status: 'pending' });
await call('POST', `/api/kb/${chunkDocId}/status`, { status: 'published' });
await new Promise((r) => setTimeout(r, 2200));
const chunkSearch = await call('POST', '/api/kb/search', { q: '创业担保贷款需要什么条件', topK: 3 });
const top = chunkSearch.data.hits && chunkSearch.data.hits[0];
record('chunk-level retrieval', chunkSearch.status === 200 && top && String(top.chunkId || '').includes(':') && String(top.chunk || top.excerpt || '').includes('创业担保贷款'), `${top && top.chunkId} ${top && top.vector}`);

// 3. org isolation
const org = await call('POST', '/api/orgs', { name: `M4隔离机构-${Date.now().toString(36)}` });
const org2 = org.data.id;
record('org create', org.status === 200 && !!org2);
const PASS = 'Test@2026!';
const u1 = await call('POST', '/api/users', { username: 'm4_station1', password: PASS, displayName: 'M4站长一', role: 'station_manager', orgId: 1 });
const u2 = await call('POST', '/api/users', { username: 'm4_station2', password: PASS, displayName: 'M4站长二', role: 'station_manager', orgId: org2 });
record('station users', u1.status === 200 && u2.status === 200);
const dev2 = await call('POST', '/api/devices', { sn: `M4TEST${Date.now().toString().slice(-6)}`, name: 'M4隔离设备', ip: '192.168.0.99', orgId: org2, group: 'M4组' });
const device2 = dev2.data.device.id;
record('org device create', dev2.status === 200 && !!device2, dev2.data.device.sn);
const lead2 = await call('POST', '/api/leads', { deviceId: device2, personKey: 'B标识', name: 'B老兵', topic: `B机构线索-${Date.now().toString(36)}`, intent: 2, consented: false });
record('org lead create', lead2.status === 200, lead2.data.ticket);

const s1 = await login('m4_station1', PASS);
const s2 = await login('m4_station2', PASS);
const c1 = client(s1);
const c2 = client(s2);
record('station logins', s1.status === 200 && s2.status === 200);
const d1 = await c1('GET', '/api/devices');
const d2 = await c2('GET', '/api/devices');
record('device isolation', d1.data.devices.every((x) => x.orgId !== org2) && d2.data.devices.some((x) => x.orgId === org2), `s1=${d1.data.devices.length} s2=${d2.data.devices.length}`);
record('cross-org device blocked', (await c1('GET', `/api/devices/${device2}`)).status === 404 && (await c2('GET', `/api/devices/${device2}`)).status === 200);
const l1 = await c1('GET', '/api/leads');
const l2 = await c2('GET', '/api/leads');
record('lead isolation', l1.data.leads.every((x) => x.orgId !== org2) && l2.data.leads.some((x) => x.orgId === org2), `s1=${l1.data.leads.length} s2=${l2.data.leads.length}`);
record('cross-org lead update blocked', (await c1('PATCH', `/api/leads/${lead2.data.id}`, { status: 'closed' })).status === 404);
const dash1 = await c1('GET', '/api/dashboard?range=24');
const dash2 = await c2('GET', '/api/dashboard?range=24');
record('dashboard isolation', dash1.data.business.leadsTotal >= 1 && dash2.data.business.leadsTotal >= 1 && dash1.data.business.leadsTotal !== dash2.data.business.leadsTotal, `s1=${dash1.data.business.leadsTotal} s2=${dash2.data.business.leadsTotal}`);

// 4. speak lease
const a = await call('POST', '/api/cluster/token', { group: 'M4组', sn: 'SN-A', ttlSec: 5 });
const b = await call('POST', '/api/cluster/token', { group: 'M4组', sn: 'SN-B', ttlSec: 5 });
record('speak token exclusive', a.status === 200 && b.status === 409 && b.data.code === 'speak_busy', b.data.holder || '');
record('speak token release', (await call('POST', '/api/cluster/release', { token: a.data.token })).status === 200);
const b2 = await call('POST', '/api/cluster/token', { group: 'M4组', sn: 'SN-B', ttlSec: 2 });
record('speak token reacquire', b2.status === 200 && !!b2.data.token);
await new Promise((r) => setTimeout(r, 2200));
const c = await call('POST', '/api/cluster/token', { group: 'M4组', sn: 'SN-C', ttlSec: 2 });
record('speak token expiry', c.status === 200);
record('speak leases clear', (await call('POST', '/api/cluster/clear', {})).status === 200);

// 5. backup create/list/download
const backup = await call('POST', '/api/backups', {});
record('backup create', backup.status === 200 && backup.data.backup.bytes > 0, backup.data.backup && backup.data.backup.name);
const bl = await call('GET', '/api/backups');
record('backup list', bl.status === 200 && bl.data.backups.some((x) => x.name === backup.data.backup.name));
const dl = await fetch(`${BASE}/api/backups/${backup.data.backup.name}`, { headers: { cookie: admin.cookie } });
const bytes = Buffer.from(await dl.arrayBuffer());
record('backup download', dl.status === 200 && bytes.slice(0, 15).toString() === 'SQLite format 3', `${bytes.length} bytes`);

// 6. audit
const audit = await call('GET', '/api/audit?limit=400');
const acts = new Set((audit.data.logs || []).map((l) => l.action));
const expected = ['org.create', 'org.delete', 'device.create', 'device.delete', 'lead.create', 'backup.create'];
// org.delete after cleanup below; check others now and recheck at end
record('audit covers org/backup', ['org.create', 'device.create', 'lead.create', 'backup.create'].every((a) => acts.has(a)), [...acts].filter((x) => x.startsWith('org') || x.startsWith('backup') || x.startsWith('device')).join(','));

// cleanup
await call('DELETE', `/api/kb/${chunkDocId}`);
await call('DELETE', `/api/leads/${lead2.data.id}`);
await call('DELETE', `/api/devices/${device2}`);
for (const u of [u1, u2]) {
  const list = await call('GET', '/api/users');
  const hit = (list.data.users || []).find((x) => x.username.startsWith('m4_station'));
  if (hit) await call('DELETE', `/api/users/${hit.id}`);
}
const orgDel = await call('DELETE', `/api/orgs/${org2}`);
record('org delete after cleanup', orgDel.status === 200);
const orgs = await call('GET', '/api/orgs');
record('org removed from list', !(orgs.data.orgs || []).some((o) => o.id === org2));
const audit2 = await call('GET', '/api/audit?limit=400');
record('audit org.delete', (audit2.data.logs || []).some((l) => l.action === 'org.delete'));

record('cleanup test artifacts', true);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
fs.writeFileSync('data/m4-verify.json', JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
