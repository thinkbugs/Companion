import fs from 'node:fs';

const BASE = process.env.BASE || 'http://127.0.0.1:8801';

try {
  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' }),
  });
  const cookie = (lr.headers.get('set-cookie') || '').split(';')[0];
  const mode = await (await fetch(`${BASE}/api/runtime/mode`, { headers: { cookie } })).json();
  if (mode.controlMode === 'companion') {
    console.log('SKIP  legacy AIControl suite (controlMode=companion)');
    process.exit(0);
  }
} catch { /* continue */ }
const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

async function login(username, password) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const data = await r.json();
  return { cookie: (r.headers.get('set-cookie') || '').split(';')[0], csrf: data.csrf, status: r.status };
}
function client(s) {
  return async (method, p, body) => {
    const headers = { cookie: s.cookie, 'x-csrf-token': s.csrf };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const r = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    return { status: r.status, data };
  };
}

const admin = await login('admin', process.env.WC_ADMIN_PASSWORD || 'change-me');
const call = client(admin);
record('admin login', admin.status === 200 && !!admin.cookie);

const devs = await call('GET', '/api/devices');
let ac = (devs.data.devices || []).find((d) => d.protocol === 'aicontrol');
for (let i = 0; i < 20 && (!ac || !ac.online); i++) {
  await new Promise((r) => setTimeout(r, 1000));
  const again = await call('GET', '/api/devices');
  ac = (again.data.devices || []).find((d) => d.protocol === 'aicontrol');
}
record('merged device list', devs.status === 200 && !!ac && ac.online === true, ac ? `${ac.sn} · ${ac.statusText}` : 'no aicontrol device');

if (ac) {
  const detail = await call('GET', `/api/devices/${ac.id}`);
  const s = detail.data.settings || {};
  record('detail pulls runtime settings', detail.status === 200 && !!s.persona && !!s.voice && !!s.greeting, `${s.voice || '-'} · ${String(s.greeting || '').slice(0, 16)}`);
  record('MCP tools exposed', (detail.data.xiaozhi?.tools || []).length === 2, (detail.data.xiaozhi?.tools || []).map((t) => t.name).join(','));
  record('turns synced into audit', (detail.data.turns || []).length >= 1, `${(detail.data.turns || []).length} turns`);
  record('AIControl capability honest', detail.data.device?.capability?.xiaozhi === true && !detail.data.device?.capability?.servos);

  const st = await call('POST', `/api/devices/${ac.id}/command`, { type: 'status', payload: {} });
  record('status command via control plane', st.status === 200 && st.data.ok === true);

  const tool = await call('POST', `/api/devices/${ac.id}/command`, {
    type: 'tool', payload: { name: 'self_system_controller', arguments: { action: 'get_device_status' } },
  });
  record('MCP tool call via control plane', tool.status === 200 && !!tool.data.result, String(tool.data.result || tool.data.error || '').slice(0, 80));

  const saved = await call('POST', `/api/devices/${ac.id}/settings`, { settings: { enabled: s.enabled !== false, persona: s.persona, voice: s.voice, greeting: s.greeting } });
  const again = await call('GET', `/api/devices/${ac.id}`);
  record('settings round-trip', saved.status === 200 && again.data.settings?.voice === s.voice && again.data.settings?.greeting === s.greeting);

  const memText = `联调临时记忆 ${Date.now().toString(36)}`;
  const mem = await call('POST', '/api/memories', { deviceId: ac.id, personKey: '联调测试', text: memText, consented: true });
  const memRow = (mem.data.memories || []).find((m) => m.text === memText);
  record('memory add → runtime → sync', mem.status === 200 && !!memRow?.external_id, memRow?.external_id || '');
  if (memRow) {
    const del = await call('DELETE', `/api/memories/${memRow.id}`);
    const after = await call('GET', `/api/devices/${ac.id}`);
    record('memory delete sync + revoke', del.status === 200 && !(after.data.memories || []).some((m) => m.id === memRow.id));
  }
}

const state = await call('GET', '/api/aicontrol/state');
record('runtime state via proxy', state.status === 200 && state.data.knowledge?.docs >= 25, `docs ${state.data.knowledge?.docs}, chunks ${state.data.knowledge?.chunks}`);

const kb = await call('POST', '/api/aicontrol/knowledge/search', { q: '优待证', topK: 3 });
record('runtime KB search via proxy', kb.status === 200 && (kb.data.hits || []).length >= 1, `${(kb.data.hits || []).length} hits`);

const docs = await call('GET', '/api/kb?status=published');
const published = (docs.data.docs || []).filter((d) => d.status === 'published');
record('control-plane KB metadata', published.length >= 25, `${published.length} published`);
const synced = published.filter((d) => d.xaDocId).length;
record('published docs linked to runtime', synced >= 25, `${synced}/${published.length} linked`);

const cfg = await call('GET', '/api/aicontrol/config');
record('runtime config surface', cfg.status === 200 && !!cfg.data.llm, cfg.data.realtime?.model || cfg.data.llm?.model || '');

const ota = await fetch(`${BASE}/xiaozhi/ota/`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'device-id': ac?.sn || 'c5:71:81:19:ac:42' },
  body: JSON.stringify({ application: { version: '1.3.0' }, board: { type: 'ESP32S3' } }),
});
const otaJson = await ota.json();
record('embedded OTA on 8801', ota.status === 200 && /20003\/xiaozhi\/v1\//.test(otaJson.websocket?.url || ''), otaJson.websocket?.url || '');

const legacy = await fetch('http://127.0.0.1:8002/healthz', { signal: AbortSignal.timeout(2000) }).then(() => true).catch(() => false);
record('legacy 8002 stopped', legacy === false);

const adminPage = await fetch(`${BASE}/admin/`);
record('legacy admin page removed', adminPage.status === 404);

fs.writeFileSync(new URL('../data/aicontrol-integration-verify.json', import.meta.url), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
