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
const open = async (method, p, key, body) => {
  const headers = { Authorization: `Bearer ${key}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: r.status, data };
};

const created = await call('POST', '/api/api-keys', {
  name: '验证设备密钥', scopes: ['devices:read', 'devices:command', 'events:write', 'orchestrations:invoke'],
  deviceIds: [5], expiresInDays: 30,
});
const key1 = created.data.secret;
record('create api key', created.status === 200 && !!key1 && created.data.key.prefix.startsWith('wck_'), `${created.data.key?.prefix}…`);
record('secret not in list', !JSON.stringify((await call('GET', '/api/api-keys')).data).includes(key1));

const me = await open('GET', '/openapi/v1/me', key1);
record('openapi me', me.status === 200 && me.data.key.scopes.length === 4);
const devices = await open('GET', '/openapi/v1/devices', key1);
record('openapi device scope', devices.status === 200 && devices.data.devices.length === 1 && devices.data.devices[0].id === 5);
const status = await open('POST', '/openapi/v1/devices/5/command', key1, { type: 'status' });
record('openapi command status', status.status === 200 && status.data.ok === true);
const blocked = await open('POST', '/openapi/v1/devices/1/command', key1, { type: 'status' });
record('device scope blocks other', blocked.status === 404);
const ev = await open('POST', '/openapi/v1/events', key1, { deviceId: 5, dryRun: true, event: { type: 'asr_keyword', text: '公检法让我转安全账户' } });
record('openapi event → orchestration', ev.status === 200 && ev.data.matched && ev.data.orchestration.code === 'anti-fraud-guard', ev.data.orchestration?.code || '');
const trig = await open('POST', '/openapi/v1/orchestrations/emotional-healing/trigger', key1, { deviceId: 5, dryRun: true, event: { type: 'manual', text: '睡不着' } });
record('openapi trigger orchestration', trig.status === 200 && trig.data.result?.status === 'success');

const readOnly = await call('POST', '/api/api-keys', { name: '只读验证密钥', scopes: ['devices:read'], deviceIds: [], expiresInDays: 30 });
const key2 = readOnly.data.secret;
const denied = await open('POST', '/openapi/v1/devices/5/command', key2, { type: 'status' });
record('scope denied', denied.status === 403 && denied.data.code === 'scope_denied');
const meRead = await open('GET', '/openapi/v1/me', key2);
record('read-only me', meRead.status === 200 && meRead.data.key.scopes.length === 1);

const usage = await call('GET', `/api/api-keys/${created.data.id}/usage`);
record('usage records', usage.status === 200 && usage.data.usage.length >= 4, `${usage.data.usage.length} calls`);
const patched = await call('PATCH', `/api/api-keys/${readOnly.data.id}`, { name: '只读验证密钥（改）', status: 'disabled' });
record('update key', patched.status === 200 && patched.data.key.status === 'disabled' && patched.data.key.name.includes('（改）'));
const disabled = await open('GET', '/openapi/v1/me', key2);
record('disabled key blocked', disabled.status === 401 && disabled.data.code === 'api_key_revoked');

const revoked = await call('POST', `/api/api-keys/${created.data.id}/revoke`, {});
const afterRevoke = await open('GET', '/openapi/v1/me', key1);
record('revoke key', revoked.status === 200 && afterRevoke.status === 401 && afterRevoke.data.code === 'api_key_revoked');
await call('DELETE', `/api/api-keys/${created.data.id}`);
await call('DELETE', `/api/api-keys/${readOnly.data.id}`);
const finalList = await call('GET', '/api/api-keys');
record('delete keys', !(finalList.data.keys || []).some((k) => k.id === created.data.id || k.id === readOnly.data.id));

const missing = await open('GET', '/openapi/v1/me', 'wck_invalid');
record('invalid key rejected', missing.status === 401 && missing.data.code === 'api_key_invalid');

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
