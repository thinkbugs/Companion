import { createRequire } from 'module';
import assert from 'assert';

const require = createRequire(import.meta.url);
const config = require('../server/config');
const db = require('../server/db');

const BASE = 'http://127.0.0.1:8801';
const stamp = Date.now().toString(36);
const cleanup = { orgs: [], users: [], devices: [], groups: [], scenes: [], orchestrations: [], appUsers: [] };
let passed = 0;
const failures = [];

function ok(cond, label, detail) {
  if (cond) { passed += 1; console.log(`PASS ${label}`); }
  else { failures.push(label); console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`); }
}

function parseCookie(headers) {
  const raw = headers.get('set-cookie') || '';
  const m = /wc_sid=([^;]+)/.exec(raw);
  return m ? `wc_sid=${m[1]}` : '';
}

async function call(method, path, body, ctx = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (ctx.cookie) headers.Cookie = ctx.cookie;
  if (ctx.csrf && method !== 'GET') headers['x-csrf-token'] = ctx.csrf;
  if (ctx.bearer) headers.Authorization = `Bearer ${ctx.bearer}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data, headers: res.headers };
}

async function login(username, password) {
  const res = await call('POST', '/api/auth/login', { username, password });
  assert.equal(res.status, 200, `login ${username} failed: ${JSON.stringify(res.data)}`);
  return { cookie: parseCookie(res.headers), csrf: res.data.csrf, user: res.data.user };
}

const admin = config.get().admin;
const superCtx = await login(admin.username, admin.password);
ok(!!superCtx.cookie && !!superCtx.csrf, 'super admin login');

// 1. Org tree: create HQ -> city -> station
const hq = await call('POST', '/api/orgs', { name: `M15总部${stamp}`, type: 'headquarters', code: `M15HQ${stamp}`.toUpperCase(), region: '测试' }, superCtx);
ok(hq.status === 200 && hq.data.org.level === 1, 'create headquarters', JSON.stringify(hq.data));
cleanup.orgs.push(hq.data.id);
const city = await call('POST', '/api/orgs', { name: `M15城市${stamp}`, type: 'city_center', parentId: hq.data.id, code: `M15CITY${stamp}`.toUpperCase() }, superCtx);
ok(city.status === 200 && city.data.org.level === 2 && city.data.org.parentId === hq.data.id, 'create city child', JSON.stringify(city.data));
cleanup.orgs.push(city.data.id);
const station = await call('POST', '/api/orgs', { name: `M15服务站${stamp}`, type: 'service_station', parentId: city.data.id, code: `M15ST${stamp}`.toUpperCase() }, superCtx);
ok(station.status === 200 && station.data.org.level === 3, 'create station child', JSON.stringify(station.data));
cleanup.orgs.push(station.data.id);

// 2. Scoped users
const cityUser = await call('POST', '/api/users', { username: `m15city${stamp}`, password: 'TestPass123', displayName: 'M15城市运营', role: 'city_manager', orgId: city.data.id }, superCtx);
ok(cityUser.status === 200, 'create city_manager account', JSON.stringify(cityUser.data));
cleanup.users.push(cityUser.data.id);
const stationUser = await call('POST', '/api/users', { username: `m15st${stamp}`, password: 'TestPass123', displayName: 'M15站长', role: 'station_manager', orgId: station.data.id }, superCtx);
ok(stationUser.status === 200, 'create station_manager account', JSON.stringify(stationUser.data));
cleanup.users.push(stationUser.data.id);
const cityCtx = await login(`m15city${stamp}`, 'TestPass123');
const stationCtx = await login(`m15st${stamp}`, 'TestPass123');

const cityOrgs = await call('GET', '/api/orgs', undefined, cityCtx);
const cityOrgIds = (cityOrgs.data.orgs || []).map((o) => o.id);
ok(cityOrgs.status === 200 && cityOrgIds.includes(city.data.id) && cityOrgIds.includes(station.data.id) && !cityOrgIds.includes(hq.data.id), 'city sees own subtree only', JSON.stringify(cityOrgIds));
const stOrgs = await call('GET', '/api/orgs', undefined, stationCtx);
const stOrgIds = (stOrgs.data.orgs || []).map((o) => o.id);
ok(stOrgIds.length === 1 && stOrgIds[0] === station.data.id, 'station sees own org only', JSON.stringify(stOrgIds));

// 3. Device with MAC, inactive, org owner
const mac = `02:00:00:${Math.floor(Math.random() * 255).toString(16).padStart(2, '0')}:00:01`.toUpperCase();
const dev = await call('POST', '/api/devices', {
  sn: `M15SN${stamp}`.toUpperCase(), mac, name: 'M15测试设备', orgId: station.data.id, assetNo: `ASSET-${stamp}`,
}, superCtx);
ok(dev.status === 200 && dev.data.device.activationStatus === 'inactive' && dev.data.device.mac === mac, 'create inactive device with MAC', JSON.stringify(dev.data));
const devId = dev.data.device.id;
cleanup.devices.push(devId);
const dupMac = await call('POST', '/api/devices', { sn: `M15DUP${stamp}`.toUpperCase(), mac, orgId: station.data.id }, superCtx);
ok(dupMac.status === 409, 'duplicate MAC rejected', JSON.stringify(dupMac.data));

const devAsCity = await call('GET', `/api/devices/${devId}`, undefined, cityCtx);
ok(devAsCity.status === 200, 'city manager sees subtree device');
const devOutside = await call('POST', '/api/devices', { sn: `M15OUT${stamp}`.toUpperCase(), name: 'M15外部设备', orgId: 1 }, superCtx);
cleanup.devices.push(devOutside.data.device.id);
const cityDevices = await call('GET', '/api/devices', undefined, cityCtx);
ok(!(cityDevices.data.devices || []).some((d) => d.id === devOutside.data.device.id), 'city cannot see outside-org device');

// 4. Activation code + app redeem
const codeRes = await call('POST', `/api/devices/${devId}/activation-code`, { ttlSeconds: 600 }, superCtx);
ok(codeRes.status === 200 && /^\d{6}$/.test(codeRes.data.code.code), 'issue activation code', JSON.stringify(codeRes.data));
const appLogin = await call('POST', '/api/app/v1/auth/login', { devOpenid: `m15-${stamp}`, nickname: 'M15小程序用户', consent: true });
ok(appLogin.status === 200 && !!appLogin.data.token, 'app dev login', JSON.stringify(appLogin.data));
const appUserId = appLogin.data.user.id;
cleanup.appUsers.push(appUserId);
const bind = await call('POST', '/api/app/v1/bind', { code: codeRes.data.code.code }, { bearer: appLogin.data.token });
ok(bind.status === 200 && bind.data.purpose === 'activation' && bind.data.device.activationStatus === 'active', 'activation code claims device', JSON.stringify(bind.data));
const devAfter = await call('GET', `/api/devices/${devId}`, undefined, superCtx);
ok(devAfter.data.device.ownerType === 'user' && devAfter.data.device.ownerAppUserId === appUserId, 'device owner becomes app user', JSON.stringify(devAfter.data.device));
const reuse = await call('POST', '/api/app/v1/bind', { code: codeRes.data.code.code }, { bearer: appLogin.data.token });
ok(reuse.status === 401, 'activation code single use');

// 5. Lifecycle: disable blocks command, enable recovers
const disable = await call('POST', `/api/devices/${devId}/lifecycle`, { action: 'disable', reason: 'M15测试禁用' }, superCtx);
ok(disable.status === 200 && disable.data.device.activationStatus === 'disabled', 'disable device', JSON.stringify(disable.data.device && disable.data.device.activationStatus));
const cmdBlocked = await call('POST', `/api/devices/${devId}/command`, { type: 'say', payload: { text: 'hi' } }, superCtx);
ok(cmdBlocked.status === 409, 'disabled device command blocked', JSON.stringify(cmdBlocked.data));
const enable = await call('POST', `/api/devices/${devId}/lifecycle`, { action: 'enable', reason: 'M15测试恢复' }, superCtx);
ok(enable.status === 200 && enable.data.device.activationStatus === 'active', 'enable device');

// 6. Device group + group orchestration dry-run
const grp = await call('POST', '/api/device-groups', { name: `M15演艺团${stamp}`, type: 'performance', orgId: station.data.id, description: 'M15测试组' }, superCtx);
ok(grp.status === 200 && grp.data.group.memberCount === 0, 'create performance group', JSON.stringify(grp.data));
const groupId = grp.data.group.id;
cleanup.groups.push(groupId);
const addMember = await call('POST', `/api/device-groups/${groupId}/members`, { deviceId: devId, role: 'leader' }, superCtx);
ok(addMember.status === 200 && addMember.data.group.members.length === 1 && addMember.data.group.members[0].role === 'leader', 'add group member as leader', JSON.stringify(addMember.data.group.members));

const orch = await call('POST', '/api/orchestrations', {
  code: `m15_orch_${stamp}`, name: 'M15测试编排', category: '测试', type: 'flow', triggerType: 'manual',
  steps: [{ id: 's1', type: 'say', text: 'M15测试播报' }],
}, superCtx);
ok(orch.status === 200, 'create test orchestration', JSON.stringify(orch.data));
const orchId = orch.data.id;
cleanup.orchestrations.push(orchId);
const pub = await call('POST', `/api/orchestrations/${orchId}/publish`, {}, superCtx);
ok(pub.status === 200, 'publish test orchestration');
const groupRun = await call('POST', `/api/orchestrations/${orchId}/run`, { groupId, dryRun: true, event: { type: 'manual' } }, superCtx);
ok(groupRun.status === 200 && Array.isArray(groupRun.data.results) && groupRun.data.total === 1 && groupRun.data.results[0].deviceId === devId, 'orchestration runs against device group', JSON.stringify(groupRun.data));

// 7. Scene package: create, publish, clone, apply
const personas = await call('GET', '/api/personas', undefined, superCtx);
const personaId = (personas.data.personas || [])[0]?.id;
const skills = await call('GET', '/api/skills', undefined, superCtx);
const skillCode = (skills.data.skills || [])[0]?.code || '';
const scene = await call('POST', '/api/scenes', {
  code: `m15_scene_${stamp}`, name: `M15场景包${stamp}`, category: 'service',
  description: 'M15测试场景包', package: { personaId, skillCodes: skillCode ? [skillCode] : [], orchestrationCodes: [`m15_orch_${stamp}`], deviceGroupType: 'performance', checklist: ['播报正常', '动作正常'] },
  featureFlags: { knowledge: true, action: true }, vision: { cooldownMin: 12 },
}, superCtx);
ok(scene.status === 200 && scene.data.scene.package.checklist.length === 2, 'create deployable scene package', JSON.stringify(scene.data.scene && scene.data.scene.package));
const sceneId = scene.data.id;
cleanup.scenes.push(sceneId);
const spub = await call('POST', `/api/scenes/${sceneId}/publish`, {}, superCtx);
ok(spub.status === 200 && spub.data.scene.version === 2, 'publish scene package version');
const sclone = await call('POST', `/api/scenes/${sceneId}/clone`, {}, superCtx);
ok(sclone.status === 200 && sclone.data.scene.status === 'draft', 'clone scene package');
cleanup.scenes.push(sclone.data.id);
const apply = await call('POST', `/api/scenes/${sceneId}/apply`, { deviceId: devId }, superCtx);
ok(apply.status === 200 && apply.data.version >= 1, 'apply scene package to device', JSON.stringify(apply.data));

// 8. Status consistency
const finalDev = await call('GET', `/api/devices/${devId}`, undefined, superCtx);
ok(finalDev.data.device.groups.some((g) => g.id === groupId), 'device DTO exposes group membership');
const roles = await call('GET', '/api/roles', undefined, superCtx);
ok((roles.data.roles || []).some((r) => r.code === 'city_manager' && r.scope === 'subtree'), 'role matrix exposes data scope');

// Cleanup test rows directly
try {
  db.run('DELETE FROM bindings WHERE device_id = ?', devId);
  db.run('DELETE FROM config_versions WHERE device_id = ?', devId);
  db.run('DELETE FROM device_group_members WHERE device_id = ?', devId);
  db.run('DELETE FROM device_lifecycle WHERE device_id = ?', devId);
  db.run('DELETE FROM app_device_members WHERE device_id = ?', devId);
  db.run('DELETE FROM app_bind_codes WHERE device_id = ?', devId);
  db.run('DELETE FROM device_state WHERE device_id = ?', devId);
  for (const id of cleanup.devices) db.run('DELETE FROM devices WHERE id = ?', id);
  for (const id of cleanup.groups) db.run('DELETE FROM device_groups WHERE id = ?', id);
  for (const id of cleanup.scenes) db.run('DELETE FROM scenes WHERE id = ?', id);
  for (const id of cleanup.orchestrations) {
    db.run('DELETE FROM orchestration_versions WHERE orchestration_id = ?', id);
    db.run('DELETE FROM orchestration_runs WHERE orchestration_id = ?', id);
    db.run('DELETE FROM orchestrations WHERE id = ?', id);
  }
  for (const id of cleanup.appUsers) {
    db.run('DELETE FROM app_sessions WHERE user_id = ?', id);
    db.run('DELETE FROM app_users WHERE id = ?', id);
  }
  for (const id of cleanup.users) {
    db.run('DELETE FROM sessions WHERE user_id = ?', id);
    db.run('DELETE FROM users WHERE id = ?', id);
  }
  for (const id of cleanup.orgs.slice().reverse()) db.run('DELETE FROM orgs WHERE id = ?', id);
  console.log('cleanup done');
} catch (e) {
  console.log('cleanup warning:', e.message);
}

// Push a clean snapshot (temp phrase create/delete triggers syncHub)
const phrase = await call('POST', '/api/phrases', { category: '测试', keywords: [`m15clean${stamp}`], reply: 'cleanup' }, superCtx).catch(() => null);
if (phrase && phrase.data && phrase.data.id) await call('DELETE', `/api/phrases/${phrase.data.id}`, undefined, superCtx).catch(() => null);

console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
if (failures.length) { console.log('FAILED:', failures.join(' | ')); process.exit(1); }
