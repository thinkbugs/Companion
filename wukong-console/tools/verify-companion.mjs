const BASE = process.env.BASE || 'http://127.0.0.1:8801';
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

const mode = await call('GET', '/api/runtime/mode');
record('companion mode', mode.status === 200 && mode.data.controlMode === 'companion', mode.data.controlMode);
record('companion reachable', mode.data.companion?.ok === true && mode.data.companion.data?.ok === true, `port ${mode.data.companion?.port} · v${mode.data.companion?.data?.versionName}`);
record('companion console token', !!mode.data.companion?.token && (await fetch(`http://192.168.1.100:${mode.data.companion.port}/api/status?t=000000`)).status === 401);

const devices = await call('GET', '/api/devices');
const list = devices.data.devices || [];
record('AIControl hidden', devices.status === 200 && list.length === 1 && !list.some((d) => d.protocol === 'aicontrol'), list.map((d) => d.protocol).join(','));
const mini = list.find((d) => d.protocol === 'mini');
record('Companion device online', !!mini && mini.online === true && mini.companionOnline === true, mini ? `${mini.battery}% · ${mini.statusText}` : 'missing');

const ota = await fetch(`${BASE}/xiaozhi/ota/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
record('AIControl OTA disabled', ota.status >= 400);
const admin = await fetch(`${BASE}/admin/`);
record('AIControl admin removed', admin.status === 404);

if (mini) {
  const status = await call('POST', `/api/devices/${mini.id}/command`, { type: 'status' });
  record('Companion status via command', status.status === 200 && status.data.status?.companionOnline === true);
  const say = await call('POST', `/api/devices/${mini.id}/command`, { type: 'say', payload: { text: 'Companion 接管验证。' } });
  record('Companion say', say.status === 200 && say.data.ok === true, say.data.via || '');
  const music = await call('POST', `/api/devices/${mini.id}/command`, { type: 'music-list', payload: {} });
  record('Companion music list', music.status === 200 && Array.isArray(music.data.music), `${(music.data.music || []).length} tracks`);
  const expr = await call('POST', `/api/devices/${mini.id}/command`, { type: 'expression', payload: { name: 'emo_007' } });
  record('Companion expression structured', [200, 409].includes(expr.status), expr.data.via ? `${expr.data.via} ok=${expr.data.ok}` : String(expr.status));
}

const exprs = await call('GET', '/api/expressions');
const expressionList = exprs.data.expressions || [];
record('Companion expression library synced', expressionList.length >= 604, `${expressionList.length} expressions`);
record('expression categories', ['情绪表达', '组合与表演', '系统状态', '设备反馈'].every((c) => expressionList.some((e) => e.category === c)));

const settings = await call('GET', '/api/settings');
record('legacy 8002 runtime off', (await fetch(`${BASE}/xiaozhi/ota`, { method: 'POST' })).status >= 400);

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
