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
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { status: res.status, data, headers: res.headers };
}

const login = await call('POST', '/api/auth/login', { username: admin.username, password: admin.password });
ok(login.status === 200, 'admin login');
const ctx = { cookie: cookieOf(login) };

const diff = await call('GET', '/api/catalog/diff', undefined, ctx);
const kinds = diff.data?.kinds || {};
ok(diff.status === 200 && diff.data?.ok, 'diff endpoint');
const expected = {
  action: { rows: 500, unique: 433, dup: 67, rowGap: 99, uniqueGap: 32 },
  behavior: { rows: 568, unique: 537, dup: 31, rowGap: 32, uniqueGap: 1 },
  expression: { rows: 604, unique: 604, dup: 0, rowGap: 0, uniqueGap: 0 },
};
for (const [kind, e] of Object.entries(expected)) {
  const x = kinds[kind] || {};
  ok(x.referenceRows === e.rows && x.referenceUnique === e.unique && x.duplicateReferenceRows === e.dup,
    `${kind} reference rows/unique/dedup`, JSON.stringify({ rows: x.referenceRows, unique: x.referenceUnique, dup: x.duplicateReferenceRows }));
  ok(x.gapVsReference === e.rowGap && x.uniqueGapVsReference === e.uniqueGap && x.gapIdsKnown === true,
    `${kind} row gap vs unique gap`, JSON.stringify({ rowGap: x.gapVsReference, uniqueGap: x.uniqueGapVsReference, known: x.gapIdsKnown }));
  ok(Array.isArray(x.gapIds) && x.gapIds.length === e.uniqueGap, `${kind} gap IDs enumerated`, `${x.gapIds?.length}`);
}

const action = await call('GET', '/api/catalog?kind=action&page=1&pageSize=10', undefined, ctx);
ok(action.status === 200 && action.data.counts.aicontrol === 433 && action.data.counts.companion === 401,
  'action merge counts', JSON.stringify(action.data?.counts));
ok(action.data.counts.executable === 397 && action.data.counts.referenceOnly === 32,
  'action executable vs reference-only', JSON.stringify(action.data?.counts));

const refAction = await call('GET', '/api/catalog?kind=action&source=aicontrol&pageSize=5', undefined, ctx);
ok(refAction.status === 200 && refAction.data.items.every((x) => x.sources.includes('aicontrol')),
  'action source=aicontrol', JSON.stringify(refAction.data?.items?.slice(0, 1)));

const refOnly = await call('GET', '/api/catalog?kind=action&source=aicontrol&executable=0&pageSize=100', undefined, ctx);
ok(refOnly.status === 200 && refOnly.data.total === 36 && refOnly.data.items.every((x) => !x.executable),
  'action non-executable filter (32 reference-only + 4 draft backend)', `${refOnly.data?.total}`);

const exec = await call('GET', '/api/catalog?kind=action&executable=1&pageSize=100', undefined, ctx);
ok(exec.status === 200 && exec.data.counts.executable === 397 && exec.data.items.every((x) => x.executable),
  'action executable filter', `${exec.data?.total}`);

const behavior = await call('GET', '/api/catalog?kind=behavior&pageSize=5', undefined, ctx);
ok(behavior.status === 200 && behavior.data.counts.aicontrol === 537 && behavior.data.counts.companion === 536,
  'behavior merge counts', JSON.stringify(behavior.data?.counts));

const expression = await call('GET', '/api/catalog?kind=expression&pageSize=5', undefined, ctx);
ok(expression.status === 200 && expression.data.counts.aicontrol === 604 && expression.data.counts.companion === 604,
  'expression merge counts', JSON.stringify(expression.data?.counts));

console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
console.log(JSON.stringify(Object.fromEntries(Object.entries(kinds).map(([k, x]) => [k, {
  rows: x.referenceRows, unique: x.referenceUnique, duplicate: x.duplicateReferenceRows,
  companion: x.companion, rowGap: x.gapVsReference, uniqueGap: x.uniqueGapVsReference,
  referenceOnly: x.referenceOnly, gapIds: x.gapIds,
}])), null, 2));
if (failures.length) process.exit(1);
