import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const root = 'C:/Users/戎耀会/Documents/codex/ubtrobot/wukong-console';
const db = require(root + '/server/db');
const { now, randomToken, sha256 } = require(root + '/server/util');
const admin = db.get("SELECT * FROM users WHERE status='active' ORDER BY CASE role WHEN 'super_admin' THEN 0 ELSE 1 END, id LIMIT 1");
const sid = randomToken(32), csrf = randomToken(24);
db.run('INSERT INTO admin_sessions (id,user_id,csrf,ip,ua,created_at,expires_at) VALUES (?,?,?,?,?,?,?)', sha256(sid), admin.id, csrf, '127.0.0.1', 'job-e2e-real', now(), now() + 3600000);
const H = { Cookie: 'wc_sid=' + sid, 'x-csrf-token': csrf, 'content-type': 'application/json' };
const BASE = 'http://127.0.0.1:8801';
async function call(path, opt = {}) {
  const r = await fetch(BASE + path, { method: opt.method || 'GET', headers: H, body: opt.body ? JSON.stringify(opt.body) : undefined });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, data: d };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastKey = '';
try {
  const start = await call('/api/job-sessions', { method: 'POST', body: { jobCode: 'receptionist', deviceId: 1, goal: '真机接待验收', params: {} } });
  const id = start.data.session && start.data.session.id;
  console.log('START', start.status, id, start.data.session && start.data.session.status);
  if (!id) throw new Error(JSON.stringify(start.data).slice(0, 300));
  let s = null;
  for (let i = 0; i < 130; i++) {
    await sleep(1000);
    const r = await call('/api/job-sessions/' + id);
    s = r.data.session;
    if (!s) continue;
    const steps = (s.steps || []).map((x) => `${x.seq}:${x.title}:${x.status}`).join(' | ');
    const key = [s.status, steps, (s.toolCalls || []).length, (s.observations || []).length].join('||');
    if (key !== lastKey) {
      lastKey = key;
      console.log('T+' + (i + 1) + 's', s.status, 'steps=[' + steps + ']', 'tools=' + (s.toolCalls || []).length, 'obs=' + (s.observations || []).length);
    }
    if (['waiting_approval', 'running', 'planning', 'created'].includes(s.status)) {
      const ap = await call('/api/job-approvals?status=pending');
      const a = (ap.data.approvals || [])[0];
      if (a) {
        const dec = await call('/api/job-approvals/' + a.id + '/decide', { method: 'POST', body: { decision: 'approved', note: 'real e2e approve' } });
        console.log('APPROVE', dec.status, a.title, dec.data.approval && dec.data.approval.status);
      }
    }
    if (['completed', 'failed', 'aborted'].includes(s.status)) break;
  }
  if (s && ['running', 'planning', 'waiting_approval', 'created'].includes(s.status)) {
    await call('/api/job-sessions/' + id + '/cancel', { method: 'POST', body: {} });
    console.log('TIMEOUT_CANCEL');
  }
  const fin = await call('/api/job-sessions/' + id);
  s = fin.data.session || s;
  console.log('FINAL', s && s.status, 'err=' + ((s && s.error) || ''));
  const ev = await call('/api/job-sessions/' + id + '/events?since=0');
  console.log('EVENTS', ev.status, (ev.data.events || []).length);
  console.log('TOOLS', (s && s.toolCalls || []).map((x) => `${x.tool}:${x.status}`).join(','));
  console.log('OBS', (s && s.observations || []).map((x) => `${x.source || x.kind || 'obs'}`).join(','));
  console.log('SESSION', id);
} catch (e) {
  console.error('E2E_ERR', e.message);
} finally {
  db.run('DELETE FROM admin_sessions WHERE id=?', sha256(sid));
}
