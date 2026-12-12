import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const TEMP = path.join(ROOT, 'data', 'm4-temp');
const PORT = 8811;
const BASE = `http://127.0.0.1:${PORT}`;
const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(TEMP, { recursive: true, force: true });
fs.mkdirSync(TEMP, { recursive: true });

const env = {
  ...process.env,
  WC_DATA_DIR: TEMP,
  WC_CONFIG_FILE: path.join(TEMP, 'console.config.json'),
  WC_PORT: String(PORT),
  WC_HOST: '127.0.0.1',
  WC_DISABLE_HUB_SYNC: '1',
};

function startServer() {
  const out = fs.openSync(path.join(TEMP, 'server.log'), 'a');
  return spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env, stdio: ['ignore', out, out] });
}

async function waitReady(timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/healthz`);
      if (r.ok) return true;
    } catch { /* retry */ }
    await sleep(300);
  }
  return false;
}

async function login() {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' }),
  });
  const data = await r.json();
  return { cookie: (r.headers.get('set-cookie') || '').split(';')[0], csrf: data.csrf };
}

function client(session) {
  return async (method, p, body) => {
    const r = await fetch(BASE + p, {
      method,
      headers: { cookie: session.cookie, 'x-csrf-token': session.csrf, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    return { status: r.status, data };
  };
}

let server = startServer();
try {
  record('temp server ready', await waitReady());
  let session = await login();
  let call = client(session);
  record('temp admin login', !!session.cookie);

  const before = await call('POST', '/api/leads', { deviceId: 1, name: '恢复前线索', topic: '恢复前-保留', intent: 2, consented: false });
  record('lead before backup', before.status === 200, before.data.ticket);

  const backup = await call('POST', '/api/backups', {});
  record('backup created', backup.status === 200 && backup.data.backup && backup.data.backup.bytes > 0, backup.data.backup && backup.data.backup.name);
  const backupName = backup.data.backup.name;

  const after = await call('POST', '/api/leads', { deviceId: 1, name: '恢复后线索', topic: '恢复后-应消失', intent: 1, consented: false });
  record('lead after backup', after.status === 200, after.data.ticket);
  const beforeRestore = await call('GET', '/api/leads');
  record('two leads before restore', (beforeRestore.data.leads || []).length >= 2, `${(beforeRestore.data.leads || []).length} leads`);

  const restore = await call('POST', '/api/backups/restore', { name: backupName, confirm: 'RESTORE' });
  record('restore prepared', restore.status === 200 && restore.data.restartRequired === true, backupName);
  record('restore marker written', fs.existsSync(path.join(TEMP, 'restore-pending.json')));

  server.kill();
  await new Promise((r) => server.once('exit', r));
  await sleep(800);

  server = startServer();
  record('temp server restarted', await waitReady());
  session = await login();
  call = client(session);
  const leads = await call('GET', '/api/leads');
  const topics = (leads.data.leads || []).map((l) => l.topic);
  record('restored data keeps before', topics.includes('恢复前-保留'), topics.join(','));
  record('restored data drops after', !topics.includes('恢复后-应消失'));
  record('pre-restore copy exists', fs.existsSync(path.join(TEMP, 'backups')) && fs.readdirSync(path.join(TEMP, 'backups')).some((n) => n.startsWith('pre-restore-')));

  server.kill();
  await new Promise((r) => server.once('exit', r));
} finally {
  try { server.kill(); } catch { /* ignore */ }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
fs.writeFileSync(path.join(ROOT, 'data', 'm4-restore-verify.json'), JSON.stringify(results, null, 2));
fs.rmSync(TEMP, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
