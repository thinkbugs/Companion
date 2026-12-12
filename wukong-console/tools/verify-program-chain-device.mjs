import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const config = require('../server/config');
const db = require('../server/db');
const family = require('../server/family');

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = Date.now().toString(36);
let tempUserId = 0;
let messageId = 0;
let programId = 0;
let runId = 0;

try {
  const login = await call('POST', '/api/auth/login', { username: admin.username, password: admin.password });
  ok(login.status === 200, 'admin login');
  const ctx = { cookie: cookieOf(login), csrf: login.data.csrf };

  const u = db.run("INSERT INTO app_users (openid, nickname, role, status, consent_at, created_at) VALUES (?,?,?,?,?,?)",
    `chain_${ts}`, '小云', 'family', 'active', Date.now(), Date.now());
  tempUserId = Number(u.lastInsertRowid);
  const user = db.get('SELECT * FROM app_users WHERE id = ?', tempUserId);
  const device = db.get('SELECT * FROM devices WHERE id = 1');
  const msg = family.createMessage({ device, user, text: '天气凉了，记得添衣，晚上我回来陪您吃饭。', playNow: false });
  messageId = msg.message.id;
  ok(!!messageId, 'pending family message created', `${messageId}`);

  const created = await call('POST', '/api/performances/programs', {
    name: '天气政策家人播报验收', subtitle: '真机链路验收', category: '验收', audiences: ['b'], tags: ['验收'],
    durationMs: 58000, minBattery: 0, needSpace: false, status: 'published',
    steps: [
      { at: 0, type: 'say', text: '现在为您播报今天的天气和一条政策。' },
      { at: 4000, type: 'weather', label: '天气播报' },
      { at: 16000, type: 'policy', query: '优待证申领', label: '政策播报' },
      { at: 34000, type: 'family', label: '家人留言' },
      { at: 48000, type: 'say', text: '播报完毕，祝您今天顺心。' },
    ],
  }, ctx);
  programId = created.data?.program?.id;
  ok(created.status === 200 && created.data.program.stepCount === 5, 'program created with weather/policy/family',
    JSON.stringify(created.data?.program && { code: created.data.program.code, v: created.data.program.version }));

  const run = await call('POST', `/api/performances/${created.data.program.code}/run`, { deviceId: 1 }, ctx);
  runId = run.data?.run?.id;
  ok(run.status === 200 && runId, 'program started on device 1', JSON.stringify(run.data).slice(0, 160));

  for (let i = 0; i < 16; i += 1) {
    await sleep(5000);
    const st = await call('GET', `/api/performance-runs?deviceId=1`, undefined, ctx);
    const r = (st.data?.runs || []).find((x) => x.id === runId);
    if (r && !['running', 'scheduled'].includes(r.status)) break;
  }
  const final = await call('GET', `/api/performance-runs?deviceId=1`, undefined, ctx);
  const r = (final.data?.runs || []).find((x) => x.id === runId) || {};
  const trace = r.trace || [];
  ok(['success', 'partial'].includes(r.status), 'program run finished', `${r.status} ${r.error || ''}`);
  const weather = trace.find((x) => x.type === 'weather');
  const policy = trace.find((x) => x.type === 'policy');
  const fam = trace.find((x) => x.type === 'family');
  ok(weather && weather.status === 'ok' && String(weather.detail).includes('Open-Meteo'), 'weather step played real Open-Meteo', JSON.stringify(weather));
  ok(policy && policy.status === 'ok' && String(policy.detail).includes('政策播报'), 'policy step played from KB', JSON.stringify(policy));
  ok(fam && ['ok', 'skipped'].includes(fam.status), 'family step handled', JSON.stringify(fam));
  const row = db.get('SELECT * FROM family_messages WHERE id = ?', messageId);
  ok(row && row.status === 'played', 'family message marked played', row && row.status);
  const code = created.data.program.code;
  console.log(`PROGRAM ${code} RUN ${runId}`);
  console.log('TRACE', JSON.stringify(trace.map((x) => ({ at: x.at, type: x.type, status: x.status, label: x.label, detail: x.detail })), null, 2));
} finally {
  try { if (messageId) db.run('DELETE FROM family_messages WHERE id = ?', messageId); } catch { /* ignore */ }
  try { if (tempUserId) db.run('DELETE FROM app_users WHERE id = ?', tempUserId); } catch { /* ignore */ }
  try { if (runId) db.run('DELETE FROM performance_runs WHERE id = ?', runId); } catch { /* ignore */ }
  try { if (programId) db.run('DELETE FROM performance_program_versions WHERE program_id = ?', programId); db.run('DELETE FROM performance_programs WHERE id = ?', programId); } catch { /* ignore */ }
}
console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
if (failures.length) process.exit(1);
