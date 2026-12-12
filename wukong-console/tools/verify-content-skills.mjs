import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const config = require('../server/config');
const BASE = 'http://127.0.0.1:8801';
let passed = 0;
const failures = [];
const cleanup = { categories: [] };

function ok(cond, label, detail) {
  if (cond) { passed++; console.log(`PASS ${label}`); }
  else { failures.push(label); console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`); }
}
function cookieOf(res) { const m = /wc_sid=([^;]+)/.exec(res.headers.get('set-cookie') || ''); return m ? `wc_sid=${m[1]}` : ''; }
async function call(method, path, body, ctx = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (ctx.cookie) headers.Cookie = ctx.cookie;
  if (ctx.csrf && method !== 'GET') headers['x-csrf-token'] = ctx.csrf;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { status: res.status, data, headers: res.headers };
}
const admin = config.get().admin;
const login = await call('POST', '/api/auth/login', { username: admin.username, password: admin.password });
const ctx = { cookie: cookieOf(login), csrf: login.data.csrf };
ok(login.status === 200 && !!ctx.cookie, 'admin login');

// KB pagination/search/category
const kb1 = await call('GET', '/api/kb?page=1&pageSize=20', undefined, ctx);
ok(kb1.status === 200 && kb1.data.docs.length <= 20 && kb1.data.total >= kb1.data.docs.length, 'kb pagination 20/page', `total ${kb1.data.total} rows ${kb1.data.docs.length}`);
const kb2 = await call('GET', '/api/kb?page=2&pageSize=20', undefined, ctx);
ok(kb2.status === 200 && !kb2.data.docs.some((d) => kb1.data.docs.some((x) => x.id === d.id)), 'kb page 2 differs');
const kbSearch = await call('GET', '/api/kb?page=1&pageSize=20&q=' + encodeURIComponent('优待证'), undefined, ctx);
ok(kbSearch.status === 200 && kbSearch.data.total > 0, 'kb search works', `total ${kbSearch.data.total}`);
const kbCats = await call('GET', '/api/content-categories?scope=kb', undefined, ctx);
ok(kbCats.status === 200 && Array.isArray(kbCats.data.categories) && kbCats.data.total === kb1.data.total, 'kb categories with counts');
const firstCat = (kbCats.data.categories || []).find((c) => c.count > 0);
if (firstCat) {
  const filtered = await call('GET', `/api/kb?page=1&pageSize=20&category=${encodeURIComponent(firstCat.name)}`, undefined, ctx);
  ok(filtered.status === 200 && filtered.data.docs.every((d) => d.category === firstCat.name), 'kb category filter');
} else ok(false, 'kb category filter', 'no non-empty category');

// Category CRUD
const cat = await call('POST', '/api/content-categories', { scope: 'kb', name: `验证分类${Date.now()}`, color: '#123456' }, ctx);
ok(cat.status === 200 && cat.data.category && cat.data.category.id, 'category create');
if (cat.data?.category) {
  cleanup.categories.push(cat.data.category.id);
  const renamed = await call('PATCH', `/api/content-categories/${cat.data.category.id}`, { name: `${cat.data.category.name}-改` }, ctx);
  ok(renamed.status === 200 && renamed.data.category.name.endsWith('-改'), 'category rename');
}

// Phrase pagination/search
const ph1 = await call('GET', '/api/phrases?page=1&pageSize=20', undefined, ctx);
ok(ph1.status === 200 && ph1.data.phrases.length <= 20 && ph1.data.total >= ph1.data.phrases.length, 'phrase pagination 20/page', `total ${ph1.data.total} rows ${ph1.data.phrases.length}`);
const ph2 = await call('GET', '/api/phrases?page=2&pageSize=20', undefined, ctx);
ok(ph2.status === 200 && !ph2.data.phrases.some((d) => ph1.data.phrases.some((x) => x.id === d.id)), 'phrase page 2 differs');
const phSearch = await call('GET', '/api/phrases?page=1&pageSize=20&q=' + encodeURIComponent('优待证'), undefined, ctx);
ok(phSearch.status === 200, 'phrase search works', `total ${phSearch.data.total}`);
const phCats = await call('GET', '/api/content-categories?scope=phrase', undefined, ctx);
ok(phCats.status === 200 && phCats.data.total === ph1.data.total, 'phrase categories with counts');

// Robot sync
const kbSync = await call('POST', '/api/kb/sync-robot', {}, ctx);
ok(kbSync.status === 200 && kbSync.data.ok && kbSync.data.devices >= 1, 'kb sync to robot', JSON.stringify(kbSync.data));
const phSync = await call('POST', '/api/phrases/sync-robot', {}, ctx);
ok(phSync.status === 200 && phSync.data.ok, 'phrase sync to robot', JSON.stringify(phSync.data));

// Skills catalog
const skillsRes = await call('GET', '/api/skills', undefined, ctx);
const skills = skillsRes.data.skills || [];
ok(skills.length >= 25, 'skill catalog imported', `${skills.length} skills`);
ok((skillsRes.data.categories || []).length >= 8, 'skill categories', JSON.stringify(skillsRes.data.categories));
function byCode(code) { return skills.find((s) => s.code === code); }

async function runSkill(code, args) {
  const s = byCode(code);
  if (!s) return { status: 0, data: { error: 'missing' } };
  return call('POST', `/api/skills/${s.id}/test`, { deviceId: 1, args }, ctx);
}
const skillCases = [
  ['welcome_guide', { purpose: '优待证' }, (d) => d.window && d.window.includes('优抚')],
  ['document_checklist', { matter: '优待证' }, (d) => Array.isArray(d.items) && d.items.length > 0],
  ['eligibility_check', { item: '优待证', hukou: '本地', veteranType: '义务兵' }, (d) => d.verdict === 'needs_review'],
  ['job_match', { city: '信阳', skills: '驾驶' }, (d) => Array.isArray(d.jobs)],
  ['anti_fraud_check', { text: '安全账户' }, (d) => d.risk === 'medium'],
  ['event_brief', { keyword: '招聘会' }, (d) => Array.isArray(d.events) && d.events.length > 0],
  ['mood_checkin', { mood: '孤独', risk: 'low' }, (d) => !!d.text],
  ['policy_lookup', { query: '优待证需要什么材料' }, (d) => Array.isArray(d.hits)],
];
for (const [code, args, pred] of skillCases) {
  const r = await runSkill(code, args);
  ok(r.status === 200 && r.data && r.data.ok !== false && pred(r.data), `skill runtime ${code}`, JSON.stringify(r.data).slice(0, 200));
}

// New orchestrations dry-run
const orchRes = await call('GET', '/api/orchestrations', undefined, ctx);
const orchs = orchRes.data.orchestrations || [];
ok(orchs.length >= 20, 'orchestration presets expanded', `${orchs.length}`);
const scenarioCodes = ['welcome-triage', 'policy-consult', 'materials-check', 'job-match', 'training-signup', 'medication-reminder', 'health-alert', 'progress-query', 'event-signup', 'mood-care', 'staff-notify', 'demo-show'];
for (const code of scenarioCodes) {
  const o = orchs.find((x) => x.code === code);
  if (!o) { ok(false, `orchestration preset ${code}`, 'missing'); continue; }
  const r = await call('POST', `/api/orchestrations/${o.id}/run`, { deviceId: 1, dryRun: true, event: { type: 'manual', text: '优待证', risk: 'low' } }, ctx);
  ok(r.status === 200 && ['success', 'partial'].includes(r.data.status), `orchestration dry-run ${code}`, r.data && r.data.status);
}

// cleanup category
for (const id of cleanup.categories) await call('DELETE', `/api/content-categories/${id}`, undefined, ctx).catch(() => null);

console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
if (failures.length) { console.log('FAILED:', failures.join(' | ')); process.exit(1); }
