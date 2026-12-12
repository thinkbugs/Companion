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
const weather = require('../server/weather');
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
const tempDevices = [];
const programs = [];

try {
  const real = await weather.getForDevice(db.get('SELECT * FROM devices WHERE id = 1'), '');
  ok(real.ok && real.provider === 'open-meteo' && /信阳/.test(real.cityText), 'live Open-Meteo forecast for org city', JSON.stringify(real).slice(0, 220));
  ok(real.ok && real.text && !real.text.includes('undefined') && real.temperature !== undefined, 'weather text is complete', real.text);
  const cached = await weather.getForDevice(db.get('SELECT * FROM devices WHERE id = 1'), '');
  ok(cached.ok && cached.cached === true, 'weather cache reused', `${cached.cached}`);

  const dev = db.run(`INSERT INTO devices (sn, name, model, ip, sdk_port, org_id, group_name, capability, notes, deleted, created_at, protocol, settings, owner_type, activation_status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    `WEATEST${ts}`, '天气测试设备', 'Alpha Mini', '127.0.0.1', 8800, 1, '测试', '{}', 'temp', 0, Date.now(), 'mini', '{}', 'none', 'active');
  const deviceId = Number(dev.lastInsertRowid);
  tempDevices.push(deviceId);
  db.run('INSERT INTO device_state (device_id, online, sdk_online, battery, updated_at) VALUES (?,?,?,?,?)', deviceId, 1, 1, 90, Date.now());
  const device = db.get('SELECT * FROM devices WHERE id = ?', deviceId);

  const v = editor.validate({ name: '天气', audiences: ['b'], steps: [{ at: 0, type: 'weather' }] }, null);
  ok(v.errors.length === 0, 'weather step validates', JSON.stringify(v.errors));

  const created = editor.createProgram({
    name: '天气播报节目', category: '验收', audiences: ['b'], durationMs: 12000, minBattery: 0, needSpace: false,
    status: 'draft', steps: [{ at: 0, type: 'weather', label: '天气播报' }],
  }, 'weather-test');
  programs.push(created.program.id);
  const program = performance.getProgram(created.program.code);
  const start = performance.start(program, device, { name: '测试' }, {});
  await sleep(900);
  const run = performance.getRun(start.run.id);
  const trace = run.trace || [];
  const say = calls.find((c) => c.type === 'say');
  ok(run.status === 'success' && trace[0]?.status === 'ok', 'weather step played via Open-Meteo', JSON.stringify(trace));
  ok(say && String(say.args.text).includes('今天') && String(say.args.text).includes('℃'), 'weather speech includes real forecast', say ? say.args.text : '');
  ok(String(trace[0]?.detail || '').includes('Open-Meteo'), 'trace records weather source', String(trace[0]?.detail || ''));

  const noOrg = db.run(`INSERT INTO devices (sn, name, model, ip, sdk_port, group_name, capability, notes, deleted, created_at, protocol, settings, owner_type, activation_status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    `WEANONE${ts}`, '无机构天气设备', 'Alpha Mini', '127.0.0.1', 8800, '测试', '{}', 'temp', 0, Date.now(), 'mini', '{}', 'none', 'active');
  const noOrgId = Number(noOrg.lastInsertRowid);
  tempDevices.push(noOrgId);
  db.run('INSERT INTO device_state (device_id, online, sdk_online, battery, updated_at) VALUES (?,?,?,?,?)', noOrgId, 1, 1, 90, Date.now());
  const noOrgDevice = db.get('SELECT * FROM devices WHERE id = ?', noOrgId);
  const p2 = editor.createProgram({
    name: '无机构天气节目', category: '验收', audiences: ['b'], durationMs: 10000, minBattery: 0, needSpace: false,
    status: 'draft', steps: [{ at: 0, type: 'weather' }],
  }, 'weather-test');
  programs.push(p2.program.id);
  const start2 = performance.start(performance.getProgram(p2.program.code), noOrgDevice, { name: '测试' }, {});
  await sleep(600);
  const run2 = performance.getRun(start2.run.id);
  ok(run2.status === 'success' && run2.trace[0]?.status === 'skipped' && String(run2.trace[0]?.detail).includes('机构未配置城市'),
    'weather without org city is honestly skipped', JSON.stringify(run2.trace));
} finally {
  hub.command = originalCommand;
  for (const id of programs) { try { editor.deleteProgram(id); } catch { /* ignore */ } }
  for (const id of tempDevices) {
    try { db.run('DELETE FROM device_state WHERE device_id = ?', id); db.run('DELETE FROM devices WHERE id = ?', id); } catch { /* ignore */ }
  }
}
console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
console.log(JSON.stringify({ calls: calls.map((c) => ({ type: c.type, text: (c.args.text || '').slice(0, 120) })) }, null, 2));
if (failures.length) process.exit(1);
