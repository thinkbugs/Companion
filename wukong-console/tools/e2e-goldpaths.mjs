import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const db = require('../server/db');
const { now, randomToken, sha256 } = require('../server/util');
const peopleMemory = require('../server/people-memory');
const agentTools = require('../server/agent-tools');

const BASE = String(process.env.WC_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const SN = process.env.WC_SN || 'EAA000UBT00000000';
const seedMemory = db.get("SELECT person_id FROM memory_items WHERE id = 'mem_e2e_tea' AND valid_to IS NULL");
const personId = process.env.WC_PERSON_ID || (seedMemory && seedMemory.person_id) || 'person_e2e_rongyaohui';
const device = db.get('SELECT * FROM devices WHERE sn = ? AND deleted = 0', SN);
if (!device) {
  console.error(`device not found: ${SN}`);
  process.exit(1);
}
const owner = db.get(
  `SELECT u.id FROM app_users u JOIN app_device_members m ON m.user_id = u.id
   WHERE m.device_id = ? AND u.status = 'active' ORDER BY CASE m.relation WHEN 'owner' THEN 0 ELSE 1 END, m.id LIMIT 1`,
  device.id
);
if (!owner) {
  console.error('no app owner for device');
  process.exit(1);
}

const token = randomToken(32);
const sid = token.slice(0, 24);
db.run(
  'INSERT INTO app_sessions (id, user_id, token_hash, expires_at, ip, ua, created_at, auth_method) VALUES (?,?,?,?,?,?,?,?)',
  sid, owner.id, sha256(token), now() + 3600 * 1000, '127.0.0.1', 'e2e-goldpaths', now(), 'password'
);

const results = [];
function add(id, name, verdict, evidence) {
  results.push({ id, name, verdict, evidence });
}
async function call(path, opts = {}) {
  const headers = { 'x-app-token': token, ...(opts.headers || {}) };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + path, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: res.status, data, headers: res.headers };
}
async function rangeStatus(url) {
  const target = url.replace('https://yunbanzhang.tingxin.love', BASE);
  const res = await fetch(target, { headers: { Range: 'bytes=0-1023' } });
  const out = { status: res.status, type: res.headers.get('content-type'), range: res.headers.get('content-range') };
  try { if (res.body) await res.body.cancel(); } catch {}
  return out;
}

try {
  const me = await call('/api/app/v1/me');
  add(1, '登录/我的资料', me.status === 200 && me.data.ok ? 'PASS' : 'FAIL', { status: me.status, user: me.data.user && me.data.user.id });

  const devices = await call('/openapi/v1/devices');
  const d = devices.data && devices.data.devices && devices.data.devices[0];
  add(2, '设备卡', devices.status === 200 && d && ['battery', 'charging', 'voicePaused', 'motionAllowed'].every((k) => k in d) ? 'PASS' : 'FAIL', d && { sn: d.sn, battery: d.battery, charging: d.charging, voicePaused: d.voicePaused, motionAllowed: d.motionAllowed });
  add(3, '真机语音唤醒/打断', 'NOT-RUN', { reason: '需要真人麦克风与安静窗口' });

  const registry = agentTools.buildRealtimeTools(device);
  const weatherTool = registry.map.get('get_weather');
  const stationTool = registry.map.get('get_station_info');
  const weather = weatherTool ? await weatherTool({ date: 'today' }) : 'no get_weather tool';
  const station = stationTool ? await stationTool({}) : 'no get_station_info tool';
  add(4, '天气/常识/服务站信息', /暂无|暂不可用/.test(weather) ? 'FAIL' : 'PASS', { weather, station });

  const faces = await call(`/openapi/v1/devices/${device.id}/face`);
  add(5, '认人/人脸库读取', faces.status === 200 ? 'PASS' : 'FAIL', { status: faces.status, faces: (faces.data.faces || []).length });

  const person = await call(`/openapi/v1/people/${encodeURIComponent(personId)}`);
  let memoryEvidence = { status: person.status };
  let memoryVerdict = person.status === 200 ? 'PASS' : 'FAIL';
  if (person.status === 200) {
    const before = (person.data.memories || []).map((m) => m.content);
    const created = await call(`/openapi/v1/people/${encodeURIComponent(personId)}/memory`, {
      method: 'POST', body: { content: 'E2E临时喜欢书法', type: 'pref', confidence: 0.8 },
    });
    const mid = created.data.memory && created.data.memory.id;
    if (mid) await call(`/openapi/v1/people/${encodeURIComponent(personId)}/memory/${encodeURIComponent(mid)}`, { method: 'DELETE' });
    const after = await call(`/openapi/v1/people/${encodeURIComponent(personId)}`);
    const active = (after.data.memories || []).map((m) => m.content);
    const context = peopleMemory.realtimeContext({ personId, deviceId: device.id });
    memoryEvidence = { before, createdId: mid || '', active, contextHasTemp: context.includes('E2E临时喜欢书法') };
    memoryVerdict = mid && !active.includes('E2E临时喜欢书法') && !context.includes('E2E临时喜欢书法') ? 'PASS' : 'FAIL';
  }
  add(6, '记忆新增/删除/上下文排除', memoryVerdict, memoryEvidence);

  const music = await call(`/openapi/v1/devices/${device.id}/music`, { method: 'POST', body: { title: '新征程' } });
  await new Promise((r) => setTimeout(r, 1500));
  const playing = await call(`/openapi/v1/devices/${device.id}/music`);
  const stopped = await call(`/openapi/v1/devices/${device.id}/music/stop`, { method: 'POST', body: {} });
  const afterStop = await call(`/openapi/v1/devices/${device.id}/music`);
  add(7, '音乐起播/进度/停止', music.status === 200 && playing.data.playing && playing.data.positionMs > 0 && stopped.status === 200 && afterStop.data.playing === false ? 'PASS' : 'FAIL', {
    play: music.status, positionMs: playing.data.positionMs, stop: stopped.status, afterPlaying: afterStop.data.playing,
  });

  const media = await call('/api/app/v1/media');
  const musicUrl = media.data.music && media.data.music[0] && media.data.music[0].streamUrl;
  const mediaRange = musicUrl ? await rangeStatus(musicUrl) : null;
  add(8, '手机试听签名流', media.status === 200 && mediaRange && mediaRange.status === 206 ? 'PASS' : 'FAIL', { media: media.status, range: mediaRange });

  const runs = db.all('SELECT id FROM performance_runs WHERE device_id = ? ORDER BY id DESC LIMIT 1', device.id);
  const runStatus = runs[0] ? await call(`/openapi/v1/devices/${device.id}/show/status?runId=${runs[0].id}`) : { status: 0, data: null };
  const show = await call(`/openapi/v1/devices/${device.id}/show`, { method: 'POST', body: { showId: 'mini_dance' } });
  add(9, '表演状态/开演', runStatus.status === 200 ? 'PASS' : 'FAIL', { runStatus: runStatus.status, run: runStatus.data && runStatus.data.run && { id: runStatus.data.run.id, status: runStatus.data.run.status, progress: runStatus.data.run.progress }, startStatus: show.status, startError: show.data && show.data.message });

  const stop = await call(`/openapi/v1/devices/${device.id}/command`, { method: 'POST', body: { type: 'stop' } });
  const move = await call(`/openapi/v1/devices/${device.id}/command`, { method: 'POST', body: { type: 'move', direction: 'forward', steps: 1 } });
  add(10, '控制/一键停止（动作受充电限制）', stop.status === 200 ? 'PASS' : 'FAIL', { stop: stop.status, move: move.status, moveError: move.data && move.data.message });
  add(11, '离线可重试', 'NOT-RUN', { reason: '不在 e2e 中主动断网' });

  const audit = await call('/openapi/v1/audit?limit=20');
  add(12, '审计可见', audit.status === 200 && (audit.data.logs || []).length > 0 ? 'PASS' : 'FAIL', { status: audit.status, logs: (audit.data.logs || []).length });

  const noToken = await fetch(BASE + '/openapi/v1/people');
  const adminWithApp = await fetch(BASE + '/api/devices', { headers: { 'x-app-token': token } });
  const badUrl = musicUrl ? musicUrl.replace(/sig=[0-9a-f]+/, 'sig=deadbeef') : '';
  const badSig = badUrl ? await fetch(badUrl.replace('https://yunbanzhang.tingxin.love', BASE)) : null;
  add(13, '安全边界', noToken.status === 401 && adminWithApp.status === 401 && (!badSig || [401, 403].includes(badSig.status)) ? 'PASS' : 'FAIL', {
    noToken: noToken.status, appTokenOnAdmin: adminWithApp.status, badSig: badSig && badSig.status,
  });
} finally {
  db.run('DELETE FROM app_sessions WHERE id = ?', sid);
}

const summary = {
  base: BASE,
  device: SN,
  at: new Date().toISOString(),
  pass: results.filter((r) => r.verdict === 'PASS').length,
  fail: results.filter((r) => r.verdict === 'FAIL').length,
  notRun: results.filter((r) => r.verdict === 'NOT-RUN').length,
  results,
};
console.log(JSON.stringify(summary, null, 2));
process.exit(summary.fail ? 1 : 0);
