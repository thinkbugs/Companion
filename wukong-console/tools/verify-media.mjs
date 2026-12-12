const BASE = process.env.BASE || 'http://127.0.0.1:8801';
const HUB = process.env.HUB || 'http://127.0.0.1:8802';
const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

async function login() {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' }),
  });
  const data = await r.json();
  return { cookie: (r.headers.get('set-cookie') || '').split(';')[0], csrf: data.csrf };
}
const s = await login();
const call = async (method, p, body, headers = {}) => {
  const h = { cookie: s.cookie, 'x-csrf-token': s.csrf, ...headers };
  if (body !== undefined && !Buffer.isBuffer(body)) h['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : (Buffer.isBuffer(body) ? body : JSON.stringify(body)) });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: r.status, data, headers: r.headers };
};

const expr = await call('GET', '/api/expressions');
const expressions = expr.data.expressions || [];
record('built-in expressions', expr.status === 200 && expressions.length >= 46, `${expressions.length} expressions`);
record('expression categories', ['基础状态', '视线动作', '情绪表达', '组合与表演'].every((c) => expressions.some((e) => e.category === c)));
record('expression keys unique', new Set(expressions.map((e) => e.expressionKey)).size === expressions.length);
record('built-in expression key', expressions.some((e) => e.expressionKey === 'codemao13' && e.name === '疑问') && expressions.some((e) => e.expressionKey === 'emo_007' && e.name === '微笑'));
const imp = await call('POST', '/api/expressions/import-builtin', {});
record('expression import idempotent', imp.status === 200 && imp.data.inserted === 0 && imp.data.skipped === 46);

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64');
const upExpr = await call('POST', '/api/expressions', png, {
  'x-filename': encodeURIComponent('verify-face.png'), 'x-name': encodeURIComponent('验证自定义表情'),
  'x-category': encodeURIComponent('验证'), 'x-mood': 'happy', 'x-tags': encodeURIComponent('验证'), 'Content-Type': 'application/octet-stream',
});
const custom = upExpr.status === 200 ? (await call('GET', '/api/expressions')).data.expressions.find((e) => e.name === '验证自定义表情') : null;
record('custom expression upload', upExpr.status === 200 && !!custom, custom ? custom.code : '');
const asset = custom ? await fetch(BASE + custom.assetUrl, { headers: { cookie: s.cookie } }) : null;
record('expression asset served', !!asset && asset.status === 200 && (asset.headers.get('content-type') || '').startsWith('image/'));
const editExpr = custom ? await call('PATCH', `/api/expressions/${custom.id}`, { name: '验证自定义表情（改）', tags: ['验证', '改'] }) : null;
record('expression edit', editExpr?.status === 200);
if (custom) await call('DELETE', `/api/expressions/${custom.id}`);
const afterExpr = await call('GET', '/api/expressions');
record('custom expression delete', !(afterExpr.data.expressions || []).some((e) => e.id === custom?.id));

const audio = await call('GET', '/api/audio-assets');
const assets = audio.data.assets || [];
record('audio assets imported', audio.status === 200 && assets.length >= 3, `${assets.length} assets`);
record('audio metadata', assets.every((a) => a.fileName && a.bytes > 0) && assets.some((a) => a.durationMs > 1000), assets.map((a) => a.title).join(','));
const file = await fetch(BASE + assets[0].audioUrl, { headers: { cookie: s.cookie } });
record('audio preview served', file.status === 200 && (file.headers.get('content-type') || '').startsWith('audio/'));
const hubFile = await fetch(`${HUB}/audio/${encodeURIComponent(assets[0].fileName)}`);
record('hub audio served', hubFile.status === 200 && (hubFile.headers.get('content-type') || '').startsWith('audio/'));

const wav = (() => {
  const rate = 16000, samples = 3200, b = Buffer.alloc(44 + samples * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples * 2, 40);
  return b;
})();
const upAudio = await call('POST', '/api/audio-assets', wav, {
  'x-filename': encodeURIComponent('verify-tone.wav'), 'x-title': encodeURIComponent('验证音频'),
  'x-category': encodeURIComponent('验证'), 'x-tags': encodeURIComponent('验证'), 'x-source': 'generated', 'x-license': 'test',
  'Content-Type': 'application/octet-stream',
});
record('audio upload + duration', upAudio.status === 200 && upAudio.data.durationMs >= 150, `${upAudio.data.durationMs}ms`);
const list2 = await call('GET', '/api/audio-assets');
const tempAudio = (list2.data.assets || []).find((a) => a.title === '验证音频');
const ae = tempAudio ? await call('PATCH', `/api/audio-assets/${tempAudio.id}`, { title: '验证音频（改）', tags: ['验证'] }) : null;
record('audio edit', ae?.status === 200);
if (tempAudio) await call('DELETE', `/api/audio-assets/${tempAudio.id}`);
const afterAudio = await call('GET', '/api/audio-assets');
record('audio delete', !(afterAudio.data.assets || []).some((a) => a.id === tempAudio?.id));

const devices = await call('GET', '/api/devices');
const ac = (devices.data.devices || []).find((d) => d.protocol === 'aicontrol');
if (ac) {
  const ex = expressions.find((e) => e.expressionKey === 'emo_007');
  const r = await call('POST', `/api/expressions/${ex.id}/test`, { deviceId: ac.id });
  const ar = await call('POST', `/api/audio-assets/${assets[0].id}/test`, { deviceId: ac.id });
  record('AIControl expression honest block', r.status === 400 && /AIControl/.test(r.data.error || ''));
  record('AIControl audio honest block', ar.status === 400 && /AIControl/.test(ar.data.error || ''));
}

const temps = await call('GET', '/api/orchestrations');
const old = (temps.data.orchestrations || []).find((o) => o.code === 'verify_media_node');
if (old) await call('DELETE', `/api/orchestrations/${old.id}`);
const mediaOrch = await call('POST', '/api/orchestrations', {
  code: 'verify_media_node', name: '媒体节点验证', category: '验证', type: 'flow', triggerType: 'manual', priority: 1,
  steps: [
    { id: 'm1', type: 'expression', expressionKey: 'emo_007', name: '微笑' },
    { id: 'm2', type: 'audio', audioId: assets[0].id, fileName: assets[0].fileName, title: assets[0].title },
  ],
});
if (mediaOrch.data.id) {
  await call('POST', `/api/orchestrations/${mediaOrch.data.id}/publish`, {});
  const run = await call('POST', `/api/orchestrations/${mediaOrch.data.id}/run`, { deviceId: 1, dryRun: true, event: { type: 'manual' } });
  record('orchestration media nodes', run.status === 200 && run.data.trace?.some((t) => t.type === 'expression') && run.data.trace?.some((t) => t.type === 'audio'));
  await call('DELETE', `/api/orchestrations/${mediaOrch.data.id}`);
} else {
  record('orchestration media nodes', false, JSON.stringify(mediaOrch.data));
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
