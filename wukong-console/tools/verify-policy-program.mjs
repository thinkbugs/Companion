import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../server/db');
const hub = require('../server/hub-client');
const calls = [];
const originalCommand = hub.command;
hub.command = async (sn, type, args) => {
  calls.push({ sn, type, args });
  return { ok: true, status: 200, data: { ok: true } };
};
const performance = require('../server/performance');
const editor = require('../server/performance-editor');

let passed = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) { passed++; console.log(`PASS ${label}`); }
  else { failures.push(label); console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = Date.now().toString(36);
let deviceId = 0;
let programId = 0;

try {
  const published = db.get("SELECT * FROM kb_docs WHERE status = 'published' AND (expires_at IS NULL OR expires_at = '' OR expires_at >= ?) ORDER BY updated_at DESC LIMIT 1", new Date().toISOString().slice(0, 10));
  ok(!!published, 'published knowledge exists', '');
  const dev = db.run(`INSERT INTO devices (sn, name, model, ip, sdk_port, group_name, capability, notes, deleted, created_at, protocol, settings, owner_type, activation_status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    `POLTEST${ts}`, '政策播报测试设备', 'Alpha Mini', '127.0.0.1', 8800, '测试', '{}', 'temp', 0, Date.now(), 'mini', '{}', 'none', 'active');
  deviceId = Number(dev.lastInsertRowid);
  db.run('INSERT INTO device_state (device_id, online, sdk_online, battery, updated_at) VALUES (?,?,?,?,?)', deviceId, 1, 1, 90, Date.now());
  const device = db.get('SELECT * FROM devices WHERE id = ?', deviceId);

  const empty = editor.validate({ name: '政策', audiences: ['b'], steps: [{ at: 0, type: 'policy' }] }, null);
  ok(empty.errors.some((x) => x.includes('政策主题')), 'empty policy query rejected', JSON.stringify(empty.errors));

  const query = published ? String(published.title).slice(0, 40) : '优待证';
  const created = editor.createProgram({
    name: '政策播报节目', category: '验收', audiences: ['b'], durationMs: 12000, minBattery: 0, needSpace: false,
    status: 'draft', steps: [{ at: 0, type: 'policy', query, label: '政策播报' }],
  }, 'policy-test');
  programId = created.program?.id;
  ok(!!created.program && created.program.stepCount === 1, 'policy program created', JSON.stringify(created.error || created.program?.steps));

  const program = performance.getProgram(created.program.code);
  const start = performance.start(program, device, { name: '测试' }, {});
  ok(!start.error, 'policy program starts', JSON.stringify(start.error));
  await sleep(900);
  const run = performance.getRun(start.run.id);
  const trace = run.trace || [];
  const policyCall = calls.find((c) => c.type === 'say');
  ok(run.status === 'success' && trace[0]?.status === 'ok', 'policy step played', JSON.stringify(trace));
  ok(policyCall && String(policyCall.args.text).includes('关于') && !String(policyCall.args.text).includes('{{'), 'policy text uses knowledge excerpt', policyCall ? policyCall.args.text.slice(0, 120) : '');
  ok(String(trace[0]?.detail || '').includes('政策播报'), 'trace records knowledge source', String(trace[0]?.detail || ''));

  const noHit = editor.createProgram({
    name: '政策无命中节目', category: '验收', audiences: ['b'], durationMs: 10000, minBattery: 0, needSpace: false,
    status: 'draft', steps: [{ at: 0, type: 'policy', query: 'zzzz_not_found_policy' }],
  }, 'policy-test');
  const noHitProgram = performance.getProgram(noHit.program.code);
  const start2 = performance.start(noHitProgram, device, { name: '测试' }, {});
  await sleep(700);
  const run2 = performance.getRun(start2.run.id);
  ok(run2.status === 'success' && run2.trace[0]?.status === 'skipped', 'no policy hit is honestly skipped', JSON.stringify(run2.trace));
  programId = programId || noHit.program.id;
  if (noHit.program) {
    try { editor.deleteProgram(noHit.program.id); } catch { /* ignore */ }
  }
} finally {
  hub.command = originalCommand;
  try { if (programId) editor.deleteProgram(programId); } catch { /* ignore */ }
  try { if (deviceId) { db.run('DELETE FROM device_state WHERE device_id = ?', deviceId); db.run('DELETE FROM devices WHERE id = ?', deviceId); } } catch { /* ignore */ }
}
console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
console.log(JSON.stringify({ calls: calls.map((c) => ({ type: c.type, text: (c.args.text || '').slice(0, 100) })) }, null, 2));
if (failures.length) process.exit(1);
