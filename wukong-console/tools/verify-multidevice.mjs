import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const config = require('../server/config');
const db = require('../server/db');
const BASE = 'http://127.0.0.1:8801';
const stamp = Date.now().toString(36);
const admin = config.get().admin;
let passed = 0;
const failures = [];
const cleanup = { appUsers: [], deviceId: null };
function ok(cond, label, detail) {
  if (cond) { passed++; console.log(`PASS ${label}`); }
  else { failures.push(label); console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`); }
}
function cookieOf(res) { const m = /wc_sid=([^;]+)/.exec(res.headers.get('set-cookie') || ''); return m ? `wc_sid=${m[1]}` : ''; }
async function call(method, path, body, ctx = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (ctx.cookie) headers.Cookie = ctx.cookie;
  if (ctx.csrf && method !== 'GET') headers['x-csrf-token'] = ctx.csrf;
  if (ctx.bearer) headers.Authorization = `Bearer ${ctx.bearer}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { status: res.status, data, headers: res.headers };
}
const login = await call('POST', '/api/auth/login', { username: admin.username, password: admin.password });
const adm = { cookie: cookieOf(login), csrf: login.data.csrf };
ok(login.status === 200, 'web admin login');

const sim = await call('POST', '/api/devices', {
  sn: `M16SIM${stamp}`.toUpperCase(), name: 'M16 模拟设备', model: 'Alpha Mini (sim)', orgId: 1, notes: '多设备验证用，验证后清理',
}, adm);
ok(sim.status === 200 && sim.data.device.id, 'simulated second device registered');
const simId = sim.data.device.id;
cleanup.deviceId = simId;

const code = await call('POST', `/api/devices/${simId}/activation-code`, { ttlSeconds: 600 }, adm);
ok(code.status === 200, 'activation code for sim device');

async function appLogin(label) {
  const r = await call('POST', '/api/app/v1/auth/login', { devOpenid: `m16-${label}-${stamp}`, nickname: `M16-${label}`, consent: true });
  if (!r.data || !r.data.token) throw new Error(`app login ${label} failed ${JSON.stringify(r.data)}`);
  cleanup.appUsers.push(r.data.user.id);
  return { token: r.data.token, user: r.data.user };
}
const owner = await appLogin('owner');
const bindOwner = await call('POST', '/api/app/v1/bind', { code: code.data.code.code }, { bearer: owner.token });
ok(bindOwner.status === 200 && bindOwner.data.relation === 'owner', 'veteran/owner binds sim device');

const inviteReal = await call('POST', '/api/devices/1/app-code', { relation: 'owner', purpose: 'invite', ttlSeconds: 600 }, adm);
ok(inviteReal.status === 200, 'invite owner to real device');
const bindReal = await call('POST', '/api/app/v1/bind', { code: inviteReal.data.code.code }, { bearer: owner.token });
ok(bindReal.status === 200, 'veteran/owner binds real device');
const me = await call('GET', '/api/app/v1/me', undefined, { bearer: owner.token });
ok(me.status === 200 && (me.data.devices || []).length === 2, 'owner sees 2 devices and can switch', JSON.stringify((me.data.devices || []).map((d) => d.name)));
const switchA = await call('GET', `/api/app/v1/devices/1`, undefined, { bearer: owner.token });
const switchB = await call('GET', `/api/app/v1/devices/${simId}`, undefined, { bearer: owner.token });
ok(switchA.status === 200 && switchB.status === 200, 'switch between real and simulated device');

const staff = await appLogin('staff');
const promote = await call('PATCH', `/api/app-users/${staff.user.id}`, { role: 'staff', orgId: 1 }, adm);
ok(promote.status === 200 && promote.data.user.role === 'staff', 'staff role assigned');
const staffMe = await call('GET', '/api/app/v1/me', undefined, { bearer: staff.token });
ok(staffMe.status === 200 && (staffMe.data.devices || []).length >= 2, 'staff sees org devices', `${(staffMe.data.devices || []).length}`);

const visitor = await appLogin('visitor');
const visitorCode = await call('POST', `/api/devices/${simId}/app-code`, { relation: 'visitor', ttlSeconds: 600 }, adm);
ok(visitorCode.status === 200, 'visitor invite code');
const vbind = await call('POST', '/api/app/v1/bind', { code: visitorCode.data.code.code }, { bearer: visitor.token });
ok(vbind.status === 200 && vbind.data.relation === 'visitor', 'visitor binds sim device');
const vm = await call('POST', `/api/app/v1/devices/${simId}/command`, { type: 'move', payload: { dir: 'forward', step: 1 } }, { bearer: visitor.token });
ok(vm.status === 403, 'visitor cannot move robot', JSON.stringify(vm.data));
const vs = await call('POST', `/api/app/v1/devices/${simId}/command`, { type: 'say', payload: { text: '访客您好' } }, { bearer: visitor.token });
ok(vs.status === 200 || vs.status === 409 || vs.status === 502, 'visitor say allowed to reach command guard', `${vs.status}`);

const webDevices = await call('GET', '/api/devices', undefined, adm);
ok(webDevices.status === 200 && (webDevices.data.devices || []).length === 2, 'web console sees 2 devices', JSON.stringify((webDevices.data.devices || []).map((d) => d.name)));

const scene = await call('GET', '/api/scenes', undefined, adm);
const persona = await call('GET', '/api/personas', undefined, adm);
const sceneId = (scene.data.scenes || [])[0]?.id;
const personaId = (persona.data.personas || [])[0]?.id;
const binding = await call('POST', '/api/bindings', { deviceId: simId, sceneId, personaId }, adm);
ok(binding.status === 200, 'scene/persona published to second device', JSON.stringify(binding.data).slice(0, 200));
const simDetail = await call('GET', `/api/devices/${simId}`, undefined, adm);
ok(simDetail.status === 200 && simDetail.data.device.bindingVersion >= 1, 'second device has published binding');

// cleanup exact test rows
for (const u of cleanup.appUsers) {
  db.run('DELETE FROM app_device_members WHERE user_id = ?', u);
  db.run('DELETE FROM app_sessions WHERE user_id = ?', u);
}
if (cleanup.deviceId) {
  db.run('DELETE FROM app_device_members WHERE device_id = ?', cleanup.deviceId);
  db.run('DELETE FROM app_bind_codes WHERE device_id = ?', cleanup.deviceId);
  db.run('DELETE FROM bindings WHERE device_id = ?', cleanup.deviceId);
  db.run('DELETE FROM config_versions WHERE device_id = ?', cleanup.deviceId);
  db.run('DELETE FROM device_lifecycle WHERE device_id = ?', cleanup.deviceId);
  db.run('DELETE FROM device_group_members WHERE device_id = ?', cleanup.deviceId);
  db.run('DELETE FROM device_state WHERE device_id = ?', cleanup.deviceId);
  db.run('DELETE FROM devices WHERE id = ?', cleanup.deviceId);
}
db.run("DELETE FROM app_bind_codes WHERE code = ?", inviteReal.data?.code?.code || '');
for (const u of cleanup.appUsers) db.run('DELETE FROM app_users WHERE id = ?', u);
console.log('cleanup done');

console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
console.log(JSON.stringify({ simDeviceId: simId, ownerDevices: me.data?.devices?.length, staffDevices: staffMe.data?.devices?.length, visitorMoveStatus: vm.status, webDevices: webDevices.data?.devices?.length }, null, 2));
if (failures.length) process.exit(1);
