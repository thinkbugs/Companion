import fs from 'node:fs';
import crypto from 'node:crypto';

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

const res = await call('GET', '/api/actions');
const actions = res.data.actions || [];
const builtins = actions.filter((a) => a.sourceType === 'robot_builtin');
const ubx = actions.filter((a) => a.sourceType === 'ubx');
record('action library imported', res.status === 200 && actions.length === 103, `${actions.length} total`);
record('builtin catalog complete', builtins.length === 65, `${builtins.length} builtins`);
record('ubx packs complete', ubx.length === 38, `${ubx.length} ubx`);
record('publish split', ubx.filter((a) => a.status === 'published').length === 26 && ubx.filter((a) => a.status !== 'published').length === 12);
record('categories/groups', new Set(actions.map((a) => a.category)).size === 10 && new Set(actions.map((a) => `${a.category}/${a.groupName}`)).size === 41,
  `${new Set(actions.map((a) => a.category)).size} categories / ${new Set(actions.map((a) => `${a.category}/${a.groupName}`)).size} groups`);
record('unique names', new Set(actions.map((a) => a.name)).size === actions.length);
record('builtin ids', builtins.every((a) => !!a.actionId) && new Set(builtins.map((a) => a.actionId)).size === 65);
record('aliases present', actions.some((a) => a.actionId === 'random_short3' && a.aliases.includes('举左手')) && actions.some((a) => a.actionId === 'custom_005' && a.aliases.includes('生日快乐')));

const sample = ubx.find((a) => a.name === 'cer_salute');
const file = sample ? `data/actions/${sample.fileName}` : '';
const fileBytes = file && fs.existsSync(file) ? fs.readFileSync(file) : null;
record('ubx file + sha256', !!fileBytes && crypto.createHash('sha256').update(fileBytes).digest('hex') === sample.sha256, sample ? `${sample.fileName} ${sample.durationMs}ms` : 'missing');
record('ubx metadata', ubx.filter((a) => a.durationMs > 0).length === 38 && ubx.some((a) => a.frames > 1));

const again = await call('POST', '/api/actions/import-builtin', {});
record('builtin import idempotent', again.status === 200 && again.data.inserted === 0 && again.data.updated === 65);

const aicontrol = await call('GET', '/api/devices');
const ac = (aicontrol.data.devices || []).find((d) => d.protocol === 'aicontrol');
if (ac && sample) {
  const blocked = await call('POST', `/api/actions/${sample.id}/test`, { deviceId: ac.id });
  record('ubx on AIControl blocked honestly', blocked.status === 400 && /AIControl/.test(blocked.data.error || ''), blocked.data.error || '');
}

const mini = (aicontrol.data.devices || []).find((x) => x.protocol === 'mini');
const reset = actions.find((x) => x.actionId === '009');
if (mini && reset) {
  const played = await call('POST', `/api/actions/${reset.id}/test`, { deviceId: mini.id });
  const ok = (played.status === 200 && played.data.ok === true) || ([409, 502].includes(played.status) && /^(sdk|ubx_|-?\d+$|companion)/.test(String(played.data.code || played.data.error || '')));
  record('builtin test succeeds or blocks honestly', ok, played.status === 200 ? (played.data.channel || 'played') : `blocked ${played.data.code || played.data.error}`);
}

const health = await fetch(`${BASE}/api/health`).then((r) => r.json());
record('hub manifest only published ubx', Number(health.hub?.actions) === 26, String(health.hub?.actions));

fs.writeFileSync(new URL('../data/actions-verify.json', import.meta.url), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
