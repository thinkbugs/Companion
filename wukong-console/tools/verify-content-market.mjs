import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const config = require('../server/config');
const db = require('../server/db');
const editor = require('../server/performance-editor');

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
  if (ctx?.token) headers.Authorization = `Bearer ${ctx.token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { status: res.status, data, headers: res.headers };
}

const ts = Date.now().toString(36);
let programId = 0;
let audioId = 0;
let packageId = 0;
let appUserId = 0;
let deviceId = 0;

try {
  const login = await call('POST', '/api/auth/login', { username: admin.username, password: admin.password });
  ok(login.status === 200, 'admin login');
  const ctx = { cookie: cookieOf(login), csrf: login.data.csrf };

  const prog = editor.createProgram({
    name: '内容市场测试节目', category: '验收', audiences: ['c'], durationMs: 12000, minBattery: 0, needSpace: false,
    status: 'published', steps: [{ at: 0, type: 'say', text: '这是一段授权节目内容。' }],
  }, 'content-test');
  programId = prog.program.id;
  ok(!!prog.program && prog.program.status === 'published', 'test program published', JSON.stringify(prog.error || prog.program?.code));
  programId = prog.program.id;
  const a = db.run(`INSERT INTO audio_assets (title, category, tags, file_name, mime, bytes, duration_ms, source, license, status, created_by, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    '授权红歌测试音频', '红歌', '[]', `content_test_${ts}.mp3`, 'audio/mpeg', 1024, 3000, '测试', '平台授权', 'published', 'content-test', Date.now());
  audioId = Number(a.lastInsertRowid);

  const badPrice = await call('POST', '/api/content-packages', { title: '付费包', licenseName: '测试授权', priceCents: 100, items: [{ type: 'program', code: prog.program.code }] }, ctx);
  ok(badPrice.status === 400 && JSON.stringify(badPrice.data).includes('支付未接入'), 'paid package rejected honestly', JSON.stringify(badPrice.data));
  const badLicense = await call('POST', '/api/content-packages', { title: '无授权包', items: [{ type: 'program', code: prog.program.code }] }, ctx);
  ok(badLicense.status === 400, 'missing license rejected', JSON.stringify(badLicense.data));

  const created = await call('POST', '/api/content-packages', {
    title: '红歌与节目授权包', subtitle: '内容市场验收', category: '节目', orgId: 1,
    licenseType: 'authorized', licenseName: '平台授权测试协议', licenseNote: '仅用于验收',
    priceCents: 0,
    items: [{ type: 'program', code: prog.program.code }, { type: 'audio', id: audioId }],
  }, ctx);
  packageId = created.data?.package?.id;
  ok(created.status === 200 && created.data.package.status === 'draft' && created.data.package.itemCount === 2,
    'package draft with program+audio items', JSON.stringify(created.data).slice(0, 220));

  const badItems = await call('POST', '/api/content-packages', {
    title: '无效引用包', licenseName: '测试授权', items: [{ type: 'program', code: 'no_such_program_x' }],
  }, ctx);
  ok(badItems.status === 400 && JSON.stringify(badItems.data).includes('不存在'), 'unknown program item rejected', JSON.stringify(badItems.data));

  const submitted = await call('POST', `/api/content-packages/${packageId}/submit`, {}, ctx);
  ok(submitted.status === 200 && submitted.data.package.status === 'pending', 'submit for review', JSON.stringify(submitted.data?.package?.status));
  const reviewed = await call('POST', `/api/content-packages/${packageId}/review`, { approve: true, note: '授权文件齐全' }, ctx);
  ok(reviewed.status === 200 && reviewed.data.package.status === 'published', 'review approves package', JSON.stringify(reviewed.data?.package?.status));

  const appLogin = await call('POST', '/api/app/v1/auth/login', { devOpenid: `market_app_${ts}`, nickname: '领包用户', consent: true });
  appUserId = appLogin.data.user.id;
  const appToken = appLogin.data.token;
  const dev = db.run(`INSERT INTO devices (sn, name, model, ip, sdk_port, org_id, group_name, capability, notes, deleted, created_at, protocol, settings, owner_type, activation_status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    `MKTEST${ts}`, '内容市场测试设备', 'Alpha Mini', '127.0.0.1', 8800, 1, '测试', '{}', 'temp', 0, Date.now(), 'mini', '{}', 'none', 'active');
  deviceId = Number(dev.lastInsertRowid);
  db.run('INSERT INTO app_device_members (user_id, device_id, relation, created_at) VALUES (?,?,?,?)', appUserId, deviceId, 'owner', Date.now());
  db.run('INSERT INTO device_state (device_id, online, sdk_online, battery, updated_at) VALUES (?,?,?,?,?)', deviceId, 1, 1, 90, Date.now());
  const actx = { token: appToken };

  const market = await call('GET', `/api/app/v1/market/packages?deviceId=${deviceId}`, undefined, actx);
  const pkg = (market.data.packages || []).find((x) => x.id === packageId);
  ok(market.status === 200 && pkg && pkg.claimed === false && pkg.items.length === 2, 'market lists unclaimed package', JSON.stringify(pkg && { claimed: pkg.claimed, items: pkg.items.length }));

  const listBefore = await call('GET', `/api/app/v1/performances?deviceId=${deviceId}`, undefined, actx);
  ok(!(listBefore.data.programs || []).some((p) => p.code === prog.program.code), 'gated program hidden before claim', '');
  const previewBefore = await call('POST', `/api/app/v1/devices/${deviceId}/performances/${prog.program.code}/preview`, {}, actx);
  ok(previewBefore.status === 403, 'direct preview blocked before claim', `${previewBefore.status}`);

  const claim = await call('POST', `/api/app/v1/market/packages/${packageId}/claim`, { deviceId }, actx);
  ok(claim.status === 200 && claim.data.ok, 'owner claims package', JSON.stringify(claim.data).slice(0, 180));
  const marketAfter = await call('GET', `/api/app/v1/market/packages?deviceId=${deviceId}`, undefined, actx);
  const pkgAfter = (marketAfter.data.packages || []).find((x) => x.id === packageId);
  ok(pkgAfter && pkgAfter.claimed === true, 'package marked claimed', `${pkgAfter && pkgAfter.claimed}`);

  const listAfter = await call('GET', `/api/app/v1/performances?deviceId=${deviceId}`, undefined, actx);
  ok((listAfter.data.programs || []).some((p) => p.code === prog.program.code), 'licensed program visible after claim', '');
  const previewAfter = await call('POST', `/api/app/v1/devices/${deviceId}/performances/${prog.program.code}/preview`, {}, actx);
  ok(previewAfter.status === 200 && previewAfter.data.run.status === 'preview', 'preview allowed after claim', JSON.stringify(previewAfter.data).slice(0, 160));

  const claimed = await call('GET', `/api/app/v1/market/claimed?deviceId=${deviceId}`, undefined, actx);
  ok(claimed.status === 200 && (claimed.data.entitlements || []).some((x) => x.packageId === packageId), 'claimed list includes entitlement', '');
  const adminPkg = await call('GET', `/api/content-packages/${packageId}`, undefined, ctx);
  ok(adminPkg.status === 200 && adminPkg.data.package.claims.some((c) => c.orgId === 1), 'admin sees org claim', '');

  const offline = await call('POST', `/api/content-packages/${packageId}/offline`, {}, ctx);
  ok(offline.status === 200 && offline.data.package.status === 'offline', 'offline package', '');
  const listOffline = await call('GET', `/api/app/v1/performances?deviceId=${deviceId}`, undefined, actx);
  ok(!(listOffline.data.programs || []).some((p) => p.code === prog.program.code), 'offline package hides program again', '');
  const previewOffline = await call('POST', `/api/app/v1/devices/${deviceId}/performances/${prog.program.code}/preview`, {}, actx);
  ok(previewOffline.status === 403, 'offline package blocks preview', `${previewOffline.status}`);
} finally {
  try { if (packageId) { db.run('DELETE FROM content_entitlements WHERE package_id = ?', packageId); db.run('DELETE FROM content_package_items WHERE package_id = ?', packageId); db.run('DELETE FROM content_packages WHERE id = ?', packageId); } } catch { /* ignore */ }
  try { if (appUserId) { db.run('DELETE FROM app_sessions WHERE user_id = ?', appUserId); db.run('DELETE FROM app_device_members WHERE user_id = ?', appUserId); db.run('DELETE FROM app_user_voices WHERE app_user_id = ?', appUserId); db.run('DELETE FROM app_users WHERE id = ?', appUserId); } } catch { /* ignore */ }
  try { if (programId) { db.run('DELETE FROM performance_runs WHERE program_id = ?', programId); db.run('DELETE FROM performance_downloads WHERE program_code = (SELECT code FROM performance_programs WHERE id = ?)', programId); editor.deleteProgram(programId); } } catch { /* ignore */ }
  try { if (audioId) db.run('DELETE FROM audio_assets WHERE id = ?', audioId); } catch { /* ignore */ }
  try { if (deviceId) { db.run('DELETE FROM device_state WHERE device_id = ?', deviceId); db.run('DELETE FROM devices WHERE id = ?', deviceId); } } catch { /* ignore */ }
}
console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
if (failures.length) process.exit(1);
