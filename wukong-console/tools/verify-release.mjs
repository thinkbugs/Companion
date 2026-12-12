import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const config = require('../server/config');
const path = require('path');
const BASE = 'http://127.0.0.1:8801';
const admin = config.get().admin;
const APK = process.env.APK || path.join(config.DATA_DIR, 'releases', 'incoming', 'companion-0.9.18-code24.apk');
let passed = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) { passed++; console.log(`PASS ${label}`); }
  else { failures.push(label); console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`); }
}
function cookieOf(res) { const m = /wc_sid=([^;]+)/.exec(res.headers.get('set-cookie') || ''); return m ? `wc_sid=${m[1]}` : ''; }
async function call(method, p, body, ctx) {
  const headers = { 'Content-Type': 'application/json' };
  if (ctx?.cookie) headers.Cookie = ctx.cookie;
  if (ctx?.csrf && method !== 'GET') headers['x-csrf-token'] = ctx.csrf;
  const res = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { status: res.status, data, headers: res.headers };
}
const login = await call('POST', '/api/auth/login', { username: admin.username, password: admin.password });
const ctx = { cookie: cookieOf(login), csrf: login.data.csrf };
ok(login.status === 200, 'admin login');

const CHANNEL = `m16-${Date.now().toString(36)}`;
const reg = await call('POST', '/api/releases/register', {
  versionCode: 24, versionName: '0.9.18', channel: CHANNEL, sourcePath: APK, fileName: 'companion-0.9.18-code24.apk',
  signerSha256: 'e622bf7357b1d83493d2eedfb88aa06e647f8a9e18b18053d52e1fc713c740e3',
  changelog: 'M16 多设备/实时语音/克隆音色候选版本', gray: 100,
}, ctx);
ok(reg.status === 200 && reg.data.release && reg.data.release.sha256, 'release register + sha256', JSON.stringify(reg.data.release || reg.data).slice(0, 300));
const release = reg.data.release;

const pub = await call('POST', `/api/releases/${release.id}/publish`, { gray: 100, channel: CHANNEL }, ctx);
ok(pub.status === 200 && pub.data.release.status === 'published', 'release publish 100%');

const manifestFull = await fetch(`${BASE}/robot/v1/update/manifest?sn=EAA000UBT00000000&channel=${CHANNEL}`).then((r) => r.json());
ok(manifestFull.versionCode === 24 && manifestFull.versionName === '0.9.18' && manifestFull.sha256 === release.sha256 && manifestFull.url.includes('/robot/v1/update/apk/'), 'public manifest full');
const apk = await fetch(manifestFull.url, { headers: { Range: 'bytes=0-3' } });
const head = Buffer.from(await apk.arrayBuffer());
ok(apk.ok && head.toString('hex').startsWith('504b0304'), 'public APK download', `${apk.status} ${head.toString('hex')}`);

const gray0 = await call('POST', `/api/releases/${release.id}/publish`, { gray: 0, channel: CHANNEL }, ctx);
ok(gray0.status === 200, 'release switched to 0% gray');
const manifestSkip = await fetch(`${BASE}/robot/v1/update/manifest?sn=EAA000UBT00000000&channel=${CHANNEL}`).then((r) => r.json());
ok(manifestSkip.versionCode === 0 && manifestSkip.reason === 'gray_skip', 'gray skip manifest', JSON.stringify(manifestSkip));

await call('POST', `/api/releases/${release.id}/publish`, { gray: 100, channel: CHANNEL }, ctx);
const rb = await call('POST', `/api/releases/${release.id}/rollback`, { reason: 'M16 验证回滚' }, ctx);
ok(rb.status === 200 && rb.data.release.status === 'rolled_back', 'rollback release');
const manifestRb = await fetch(`${BASE}/robot/v1/update/manifest?sn=EAA000UBT00000000&channel=${CHANNEL}`).then((r) => r.json());
ok(manifestRb.versionCode === 0, 'manifest after rollback has no update', JSON.stringify(manifestRb));

console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
console.log(JSON.stringify({ release: { id: release.id, versionName: release.versionName, versionCode: release.versionCode, bytes: release.bytes, sha256: release.sha256, signerSha256: release.signerSha256 }, manifestFull, manifestSkip, manifestRb }, null, 2));
if (failures.length) process.exit(1);
