import fs from 'node:fs';

const BASE = process.env.BASE || 'http://127.0.0.1:8801';
const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

async function login(username, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const data = await res.json().catch(() => ({}));
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  return { status: res.status, cookie, csrf: data.csrf, data };
}

async function call(method, path, { cookie, csrf, body } = {}) {
  const headers = { ...(cookie ? { cookie } : {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (csrf) headers['x-csrf-token'] = csrf;
  const res = await fetch(BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: res.status, data, headers: res.headers };
}

const admin = await login('admin', process.env.WC_ADMIN_PASSWORD || 'change-me');
record('admin login', admin.status === 200 && !!admin.cookie);
record('anonymous blocked', (await call('GET', '/api/devices')).status === 401);
record('CSRF required', (await call('POST', '/api/kb', { cookie: admin.cookie, body: {} })).status === 403);

const users = [
  { username: 'test_ops', displayName: '测试运营', role: 'ops_admin' },
  { username: 'test_kb', displayName: '测试知识运营', role: 'kb_editor' },
  { username: 'test_station', displayName: '测试站长', role: 'station_manager' },
  { username: 'test_auditor', displayName: '测试审计', role: 'auditor' },
];
const PASSWORD = 'Test@2026!';
for (const u of users) {
  const list = await call('GET', '/api/users', { cookie: admin.cookie });
  const found = (list.data.users || []).find((x) => x.username === u.username);
  if (found) {
    await call('POST', `/api/users/${found.id}/password`, { cookie: admin.cookie, csrf: admin.csrf, body: { password: PASSWORD } });
  } else {
    const r = await call('POST', '/api/users', { cookie: admin.cookie, csrf: admin.csrf, body: { ...u, password: PASSWORD } });
    if (r.status !== 200) record(`create ${u.username}`, false, JSON.stringify(r.data));
  }
}
record('test users ready', true, users.map((u) => u.username).join(', '));

const ops = await login('test_ops', PASSWORD);
const kb = await login('test_kb', PASSWORD);
const station = await login('test_station', PASSWORD);
const auditor = await login('test_auditor', PASSWORD);
record('role logins', [ops, kb, station, auditor].every((x) => x.status === 200));

record('ops can read devices', (await call('GET', '/api/devices', { cookie: ops.cookie })).status === 200);
record('ops cannot manage users', (await call('GET', '/api/users', { cookie: ops.cookie })).status === 403);
record('kb editor cannot manage users', (await call('GET', '/api/users', { cookie: kb.cookie })).status === 403);
record('station cannot create kb', (await call('POST', '/api/kb', { cookie: station.cookie, csrf: station.csrf, body: { title: 'x', body: 'y', sourceDept: 'z' } })).status === 403);
record('auditor can read audit', (await call('GET', '/api/audit', { cookie: auditor.cookie })).status === 200);
record('auditor cannot write kb', (await call('POST', '/api/kb', { cookie: auditor.cookie, csrf: auditor.csrf, body: { title: 'x', body: 'y', sourceDept: 'z' } })).status === 403);
record('kb editor cannot read settings', (await call('GET', '/api/settings', { cookie: kb.cookie })).status === 403);

const kbCreate = await call('POST', '/api/kb', {
  cookie: kb.cookie, csrf: kb.csrf,
  body: {
    title: '验证资料·服务站办理时间', body: '服务站工作日 9:00-17:00 受理优待证材料，周末需提前预约。',
    sourceDept: '测试·验证用', publishDate: '2026-12-10', region: '河南省信阳市', expiresAt: '2027-06-30', category: '服务引导', tags: ['测试'],
  },
});
record('kb editor creates draft', kbCreate.status === 200 && !!kbCreate.data.id, JSON.stringify(kbCreate.data).slice(0, 100));
const kid = kbCreate.data && kbCreate.data.id;
record('kb submit pending', (await call('POST', `/api/kb/${kid}/status`, { cookie: kb.cookie, csrf: kb.csrf, body: { status: 'pending' } })).status === 200);
record('kb publish', (await call('POST', `/api/kb/${kid}/status`, { cookie: admin.cookie, csrf: admin.csrf, body: { status: 'published' } })).status === 200);
const search = await call('POST', '/api/kb/search', { cookie: kb.cookie, csrf: kb.csrf, body: { q: '服务站办理时间几点到几点', topK: 5 } });
record('kb search hits new doc', search.status === 200 && (search.data.hits || []).some((h) => h.id === kid), `${(search.data.hits || []).length} hits`);

const cmdStatus = await call('POST', '/api/devices/1/command', { cookie: ops.cookie, csrf: ops.csrf, body: { type: 'status' } });
record('ops status command', cmdStatus.status === 200 && cmdStatus.data.status && cmdStatus.data.status.online === true);
const cmdSay = await call('POST', '/api/devices/1/command', { cookie: ops.cookie, csrf: ops.csrf, body: { type: 'say', payload: { text: '测试' } } });
const miniState = await call('GET', '/api/devices/1', { cookie: ops.cookie });
if (miniState.data.device?.sdkOnline && cmdSay.status === 200 && cmdSay.data.ok === true) {
  record('say follows SDK online state', true, 'played');
} else {
  record('say honors SDK state honestly', [409, 502].includes(cmdSay.status) && /^sdk_/.test(String(cmdSay.data.code || '')), cmdSay.data.code || String(cmdSay.status));
}

const bind = await call('POST', '/api/bindings', { cookie: ops.cookie, csrf: ops.csrf, body: { deviceId: 1, sceneId: 1, personaId: 2 } });
record('ops publishes binding', bind.status === 200 && bind.data.version >= 2, `v${bind.data && bind.data.version}`);
const detail = await call('GET', '/api/devices/1', { cookie: ops.cookie });
record('binding version persisted', detail.status === 200 && detail.data.device.bindingVersion === bind.data.version);
record('versions listed', (detail.data.versions || []).length >= 2);

const mem = await call('POST', '/api/memories', { cookie: ops.cookie, csrf: ops.csrf, body: { deviceId: 1, personKey: '验证老兵', text: '喜欢听《我是一个兵》', consented: true, kind: 'episodic' } });
record('memory add', mem.status === 200 && !!mem.data.id);
const memList = await call('GET', '/api/memories?deviceId=1&person=' + encodeURIComponent('验证老兵'), { cookie: ops.cookie });
record('memory listed', memList.status === 200 && (memList.data.memories || []).length === 1);
const forget = await call('POST', '/api/memories/forget', { cookie: ops.cookie, csrf: ops.csrf, body: { deviceId: 1, personKey: '验证老兵' } });
record('memory forget', forget.status === 200 && forget.data.revoked === 1);

const turn = await call('POST', '/api/devices/1/turn', { cookie: ops.cookie, csrf: ops.csrf, body: { text: '服务站办理时间是什么时候？', speak: false } });
record('real AI turn', turn.status === 200 && !!turn.data.reply && !turn.data.error, `${turn.data.metrics && turn.data.metrics.totalMs}ms`);
record('turn grounded in kb', (turn.data.sources || []).some((s) => String(s.title).includes('服务站办理时间')), JSON.stringify(turn.data.sources));

const turns = await call('GET', '/api/turns?limit=20', { cookie: ops.cookie });
record('turn audited', turns.status === 200 && (turns.data.turns || []).length >= 1, `${(turns.data.turns || []).length} turns`);
const exported = await call('GET', '/api/turns/export', { cookie: ops.cookie });
record('turns export', exported.status === 200 && String(exported.data.raw || '').includes('"user_text"'));
const auditList = await call('GET', '/api/audit?limit=200', { cookie: admin.cookie });
const actions = new Set((auditList.data.logs || []).map((l) => l.action));
record('audit trail recorded', ['device.command', 'binding.publish', 'memory.forget', 'kb.publish'].every((a) => actions.has(a)), [...actions].slice(0, 8).join(','));

await call('POST', `/api/kb/${kid}/status`, { cookie: admin.cookie, csrf: admin.csrf, body: { status: 'archived' } });
const del = await call('DELETE', `/api/kb/${kid}`, { cookie: admin.cookie, csrf: admin.csrf });
record('kb archive+delete cleanup', del.status === 200);

let limited = false;
for (let i = 0; i < 6; i++) {
  const r = await login('test_station', 'wrong-password');
  if (r.status === 429) { limited = true; break; }
}
record('login rate limit', limited);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
fs.writeFileSync('data/rbac-verify.json', JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
