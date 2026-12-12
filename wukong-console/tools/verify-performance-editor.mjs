import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const config = require('../server/config');
const BASE = 'http://127.0.0.1:8801';
const admin = config.get().admin;
let passed = 0;
const failures = [];
const cleanup = [];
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
ok(login.status === 200, 'admin login');
const ctx = { cookie: cookieOf(login), csrf: login.data.csrf };

const steps = [
  { at: 0, type: 'say', text: '编辑器验收：欢迎来到服务站。' },
  { at: 3000, type: 'action', name: '009' },
  { at: 6000, type: 'expression', name: '001blink' },
  { at: 9000, type: 'screen', text: '编辑器验收字幕' },
];
const payload = {
  name: '编辑器验收节目', subtitle: '自动化验收', description: 'M16.2 编辑器链路验收',
  category: '验收', audiences: ['b'], tags: ['验收', '编辑器'], cover: 'jade',
  durationMs: 15000, minBattery: 20, needSpace: true, status: 'draft', steps,
};
const created = await call('POST', '/api/performances/programs', payload, ctx);
ok(created.status === 200 && created.data.ok && created.data.program.source === 'custom' && created.data.program.version === 1,
  'create custom draft', JSON.stringify(created.data).slice(0, 200));
const program = created.data?.program;
if (program) cleanup.push(program.id);
ok(program && program.stepCount === 4, 'created steps persisted', `${program?.stepCount}`);
ok((created.data?.warnings || []).length === 0, 'no warnings for executable steps', JSON.stringify(created.data?.warnings));

const validateBad = await call('POST', `/api/performances/programs/${program?.id}/validate`, { steps: [{ at: 0, type: 'action', name: 'no_such_action' }] }, ctx);
ok(validateBad.status === 200 && validateBad.data.ok === false && validateBad.data.errors.some((x) => x.includes('不在目录中')),
  'validate rejects unknown IDs', JSON.stringify(validateBad.data?.errors));

const validateWarn = await call('POST', `/api/performances/programs/${program?.id}/validate`, { steps: [{ at: 0, type: 'action', name: 'cer_salute' }] }, ctx);
ok(validateWarn.status === 200 && validateWarn.data.ok === true && validateWarn.data.warnings.length > 0,
  'validate warns on known non-executable UBX', JSON.stringify(validateWarn.data?.warnings));

const validateVar = await call('POST', `/api/performances/programs/${program?.id}/validate`, { steps: [{ at: 0, type: 'say', text: '{{name}}，{{weather}}，{{weekday}}' }] }, ctx);
ok(validateVar.status === 200 && validateVar.data.ok === true && validateVar.data.warnings.some((x) => x.includes('weather')),
  'validate warns unsupported program variable', JSON.stringify(validateVar.data?.warnings));

const validateFamily = await call('POST', `/api/performances/programs/${program?.id}/validate`, { steps: [{ at: 0, type: 'family', label: '家人留言' }] }, ctx);
ok(validateFamily.status === 200 && validateFamily.data.ok === true && validateFamily.data.errors.length === 0,
  'family message step validates', JSON.stringify(validateFamily.data?.errors));

const validatePolicy = await call('POST', `/api/performances/programs/${program?.id}/validate`, { steps: [{ at: 0, type: 'policy', query: '优待证申领' }] }, ctx);
ok(validatePolicy.status === 200 && validatePolicy.data.ok === true && validatePolicy.data.errors.length === 0,
  'policy step validates', JSON.stringify(validatePolicy.data?.errors));
const validatePolicyEmpty = await call('POST', `/api/performances/programs/${program?.id}/validate`, { steps: [{ at: 0, type: 'policy' }] }, ctx);
ok(validatePolicyEmpty.status === 200 && validatePolicyEmpty.data.ok === false && validatePolicyEmpty.data.errors.some((x) => x.includes('政策主题')),
  'empty policy topic rejected', JSON.stringify(validatePolicyEmpty.data?.errors));

const validateWeather = await call('POST', `/api/performances/programs/${program?.id}/validate`, { steps: [{ at: 0, type: 'weather' }] }, ctx);
ok(validateWeather.status === 200 && validateWeather.data.ok === true && validateWeather.data.errors.length === 0,
  'weather step validates', JSON.stringify(validateWeather.data?.errors));

const updated = await call('PUT', `/api/performances/programs/${program?.id}`, {
  ...payload, name: '编辑器验收节目 v2', steps: [...steps, { at: 12000, type: 'say', text: '这是新增的收尾语。' }],
}, ctx);
ok(updated.status === 200 && updated.data.program.version === 2 && updated.data.program.stepCount === 5,
  'update increments version and steps', JSON.stringify(updated.data?.program && { v: updated.data.program.version, s: updated.data.program.stepCount }));

const versions = await call('GET', `/api/performances/programs/${program?.id}/versions`, undefined, ctx);
ok(versions.status === 200 && versions.data.versions.length === 2, 'version history', `${versions.data?.versions?.length}`);
const firstVersion = (versions.data?.versions || []).find((v) => v.version === 1);
const rolled = await call('POST', `/api/performances/programs/${program?.id}/rollback`, { versionId: firstVersion?.id }, ctx);
ok(rolled.status === 200 && rolled.data.program.version === 3 && rolled.data.program.status === 'draft' && rolled.data.program.stepCount === 4,
  'rollback restores draft content', JSON.stringify(rolled.data?.program && { v: rolled.data.program.version, s: rolled.data.program.stepCount, st: rolled.data.program.status }));

const published = await call('PUT', `/api/performances/programs/${program?.id}`, { ...payload, name: '编辑器验收节目 发布版', status: 'published' }, ctx);
ok(published.status === 200 && published.data.program.status === 'published' && published.data.program.version === 4,
  'publish sets status and version', JSON.stringify(published.data?.program && { v: published.data.program.version, st: published.data.program.status }));

const list = await call('GET', '/api/performances', undefined, ctx);
const seed = (list.data?.programs || []).find((p) => p.source === 'seed');
ok(list.status === 200 && list.data.programs.some((p) => p.id === program?.id) && !!seed, 'list exposes source and custom program');
const seedEdit = await call('PUT', `/api/performances/programs/${seed?.id}`, { name: 'seed edit' }, ctx);
ok(seedEdit.status === 409, 'seed program is not directly editable', `${seedEdit.status}`);
const seedDelete = await call('DELETE', `/api/performances/programs/${seed?.id}`, undefined, ctx);
ok(seedDelete.status === 409, 'seed program is not deletable', `${seedDelete.status}`);

const dup = await call('POST', `/api/performances/programs/${seed?.id}/duplicate`, {}, ctx);
ok(dup.status === 200 && dup.data.program.source === 'custom' && dup.data.program.status === 'draft',
  'duplicate seed to custom draft', JSON.stringify(dup.data?.program && { code: dup.data.program.code, source: dup.data.program.source }));
if (dup.data?.program) cleanup.push(dup.data.program.id);

const audit = await call('GET', '/api/audit?action=performance.program&limit=50', undefined, ctx);
const actions = (audit.data?.logs || []).map((x) => x.action);
ok(audit.status === 200 && ['performance.program.create', 'performance.program.update', 'performance.program.rollback', 'performance.program.duplicate'].every((a) => actions.includes(a)),
  'audit covers create/update/rollback/duplicate', JSON.stringify(actions.slice(0, 10)));

for (const id of cleanup.reverse()) {
  await call('DELETE', `/api/performances/programs/${id}`, undefined, ctx);
}
const after = await call('GET', '/api/performances', undefined, ctx);
ok(!(after.data?.programs || []).some((p) => cleanup.includes(p.id)), 'cleanup removes test programs');

console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
console.log(JSON.stringify({ program: program && { code: program.code, version: rolled.data?.program?.version, steps: rolled.data?.program?.stepCount }, warnings: validateWarn.data?.warnings, audit: actions.slice(0, 8) }, null, 2));
if (failures.length) process.exit(1);
