import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const config = require('../server/config');
const db = require('../server/db');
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

const preview = await call('POST', '/api/performances/personal_morning/run', { deviceId: 1, preview: true, name: '王老兵' }, ctx);
const run = preview.data?.run;
const details = (run?.trace || []).map((x) => x.detail || '');
const joined = details.join('\n');
const now = new Date();
const dateText = `${now.getMonth() + 1}月${now.getDate()}日`;
const greeting = now.getHours() < 11 ? '早上好' : now.getHours() < 18 ? '下午好' : '晚上好';
ok(preview.status === 200 && run?.status === 'preview', 'preview run created', `${preview.status}`);
ok(run && run.trace.length === 5, 'preview has five steps', `${run?.trace?.length || 0}`);
ok(joined.includes('王老兵') && joined.includes(dateText) && joined.includes(greeting), 'name/date/greeting resolved', joined.slice(0, 160));
ok(!joined.includes('{{'), 'no unresolved variables', joined.slice(0, 160));

const previewDefault = await call('POST', '/api/performances/personal_morning/run', { deviceId: 1, preview: true }, ctx);
const defaultDetails = (previewDefault.data?.run?.trace || []).map((x) => x.detail || '').join('\n');
ok(previewDefault.status === 200 && defaultDetails.includes('老班长') && !defaultDetails.includes('{{'), 'default owner salutation', defaultDetails.slice(0, 140));

const program = await call('GET', '/api/performances', undefined, ctx);
const personal = (program.data?.programs || []).find((p) => p.code === 'personal_morning');
ok(!!personal && personal.audiences.includes('c'), 'personal morning program listed');

for (const r of [run, previewDefault.data?.run].filter(Boolean)) {
  try { db.run('DELETE FROM performance_runs WHERE id = ?', r.id); } catch { /* ignore */ }
}
console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
console.log(JSON.stringify({ details, defaultDetails: defaultDetails.slice(0, 100), dateText, greeting }, null, 2));
if (failures.length) process.exit(1);
