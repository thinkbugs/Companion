import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const config = require('../server/config');
const BASE = 'http://127.0.0.1:8801';
const admin = config.get().admin;
let passed = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) { passed++; console.log(`PASS ${label}`); }
  else { failures.push(label); console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`); }
}
function cookieOf(res) { const m = /wc_sid=([^;]+)/.exec(res.headers.get('set-cookie') || ''); return m ? `wc_sid=${m[1]}` : ''; }
async function call(method, path, body, ctx) {
  const headers = { 'Content-Type': 'application/json' };
  if (ctx?.cookie) headers.Cookie = ctx.cookie;
  if (ctx?.csrf && method !== 'GET') headers['x-csrf-token'] = ctx.csrf;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { status: res.status, data, headers: res.headers };
}
const login = await call('POST', '/api/auth/login', { username: admin.username, password: admin.password });
const ctx = { cookie: cookieOf(login), csrf: login.data.csrf };
ok(login.status === 200, 'admin login');

const sync = await call('POST', '/api/catalog/sync', {}, ctx);
ok(sync.status === 200 && sync.data.counts.action >= 400 && sync.data.counts.behavior >= 500 && sync.data.counts.expression >= 600, 'catalog sync 401/536/604', JSON.stringify(sync.data.counts));

const action = await call('GET', '/api/catalog?kind=action&page=1&pageSize=20', undefined, ctx);
ok(action.status === 200 && action.data.counts.companion === 401 && action.data.total >= 401, 'action catalog merged', JSON.stringify(action.data.counts));
const behavior = await call('GET', '/api/catalog?kind=behavior&page=1&pageSize=20', undefined, ctx);
ok(behavior.status === 200 && behavior.data.counts.companion === 536, 'behavior catalog', JSON.stringify(behavior.data.counts));
const expression = await call('GET', '/api/catalog?kind=expression&page=1&pageSize=20', undefined, ctx);
ok(expression.status === 200 && expression.data.counts.companion === 604, 'expression catalog', JSON.stringify(expression.data.counts));
const danger = await call('GET', '/api/catalog?kind=action&danger=1&pageSize=5', undefined, ctx);
ok(danger.status === 200 && danger.data.counts.danger >= 1, 'danger flags exposed', `${danger.data.counts.danger}`);

const diff = await call('GET', '/api/catalog/diff', undefined, ctx);
ok(diff.status === 200 && diff.data.kinds.action.gapVsReference === 99 && diff.data.kinds.behavior.gapVsReference === 32 && diff.data.kinds.expression.gapVsReference === 0, 'diff vs AIControl 500/568/604', JSON.stringify({ a: diff.data.kinds.action, b: { gap: diff.data.kinds.behavior.gapVsReference }, e: { gap: diff.data.kinds.expression.gapVsReference } }).slice(0, 500));
ok(diff.data.kinds.action.backendOnly >= 1, 'backend-only action list', `${diff.data.kinds.action.backendOnly}`);

async function play(kind, id) {
  const r = await call('POST', '/api/catalog/test', { kind, id, deviceId: 1 }, ctx);
  console.log(`PLAY ${kind}/${id} ->`, r.status, JSON.stringify(r.data).slice(0, 260));
  return r;
}
const a = await play('action', '011');
ok(a.status === 502 && a.data && a.data.ok === false && a.data.error !== undefined, 'action playback returns structured device-side failure', JSON.stringify(a.data).slice(0, 160));
const b = await play('behavior', '0010_photograph');
ok(b.status === 200 && b.data.ok, 'behavior playback 0010_photograph');
const e = await play('expression', '001blink');
ok(e.status === 200 && e.data.ok, 'expression playback 001blink');
const bad = await play('expression', 'no_such_expression_m16');
ok(bad.status === 502 && bad.data && bad.data.ok === false && !!bad.data.error, 'failure returns structured error', JSON.stringify(bad.data).slice(0, 300));

console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
console.log(JSON.stringify({
  counts: { action: action.data.counts, behavior: behavior.data.counts, expression: expression.data.counts },
  diff: { actionGap: diff.data.kinds.action.gapVsReference, behaviorGap: diff.data.kinds.behavior.gapVsReference, expressionGap: diff.data.kinds.expression.gapVsReference, backendOnlyActions: diff.data.kinds.action.backendOnly },
  plays: { action: { status: a.status, channel: a.data?.channel, latency: a.data?.latencyMs }, behavior: { status: b.status, channel: b.data?.channel }, expression: { status: e.status, channel: e.data?.channel }, invalid: { status: bad.status, error: bad.data?.error } },
}, null, 2));
if (failures.length) process.exit(1);
