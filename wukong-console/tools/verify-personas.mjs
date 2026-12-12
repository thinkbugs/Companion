const BASE = process.env.BASE || 'http://127.0.0.1:8801';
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
const call = async (method, p, body) => {
  const headers = { cookie: s.cookie, 'x-csrf-token': s.csrf };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: r.status, data };
};

const list = await call('GET', '/api/personas');
const personas = list.data.personas || [];
record('persona list', list.status === 200 && personas.length >= 2, `${personas.length} personas`);
const veteran = personas.find((p) => p.profile?.identity?.age === 45) || personas[0];
const medic = personas.find((p) => p.profile?.identity?.age === 32) || personas[1];
record('rich identity fields', !!veteran?.profile?.identity?.gender && !!veteran?.profile?.identity?.age && !!veteran?.profile?.identity?.education, veteran ? `${veteran.profile.identity.gender} · ${veteran.profile.identity.age}岁 · ${veteran.profile.identity.education}` : 'missing');
record('personality + interests + specialties', (veteran?.profile?.personality?.traits || []).length >= 3 && (veteran?.profile?.interests || []).length >= 3 && (veteran?.profile?.specialties || []).length >= 3);
record('competency profile', veteran?.profile?.competencies?.cognition >= 80 && medic?.profile?.competencies?.empathy >= 90, `老班长认知 ${veteran?.profile?.competencies?.cognition} / 卫生员共情 ${medic?.profile?.competencies?.empathy}`);
record('composed prompt', veteran?.prompt_length > 1200 && ['【身份】', '【性格】', '【兴趣爱好】', '【对话能力】', '【服务职责】'].every((x) => veteran.prompt_effective.includes(x)), `${veteran?.prompt_length} chars`);
record('prompt identity content', /45岁/.test(veteran?.prompt_effective || '') && /社会工作/.test(veteran?.prompt_effective || '') && /摩羯座/.test(veteran?.prompt_effective || ''));
record('disclosure boundary', /不冒充真人/.test(veteran?.prompt_effective || '') && /不承诺政策结果/.test(veteran?.prompt_effective || ''));

const preview = await call('POST', '/api/personas/preview', {
  name: '测试角色', systemPrompt: '补充一句：说话要简短。',
  profile: { identity: { gender: '女', age: 30, education: '本科' }, personality: { traits: ['温和'] }, communication: { tone: '温和' }, service: { role: '测试' } },
});
record('preview API', preview.status === 200 && preview.data.prompt.includes('30岁') && preview.data.prompt.includes('补充一句') && preview.data.length < 6000, `${preview.data.length} chars`);

const invalid = await call('POST', '/api/personas', { name: '' });
record('name validation', invalid.status === 400);

const devices = await call('GET', '/api/devices');
const mini = (devices.data.devices || []).find((d) => d.protocol === 'mini');
const detail = mini ? await call('GET', `/api/devices/${mini.id}`) : null;
const original = detail?.data.binding ? { sceneId: detail.data.binding.scene_id, personaId: detail.data.binding.persona_id } : null;
let turn;
try {
  if (mini) await call('POST', '/api/bindings', { deviceId: mini.id, sceneId: original?.sceneId || 1, personaId: veteran.id });
  const device = mini ? await call('GET', `/api/devices/${mini.id}`) : null;
  record('device bound to persona', device?.data.device?.persona?.name === veteran.name, device?.data.device?.persona?.name || 'unbound');
  const saved = await call('PATCH', `/api/personas/${veteran.id}`, { profile: veteran.profile });
  record('persona save pushes bound device', saved.status === 200 && saved.data.devices >= 1, `devices ${saved.data.devices} · pushed ${saved.data.pushed}`);
  turn = mini ? await call('POST', `/api/devices/${mini.id}/turn`, { text: '你今年多大？以前在部队是做什么的？', speak: false }) : null;
} finally {
  if (mini && original) await call('POST', '/api/bindings', { deviceId: mini.id, sceneId: original.sceneId, personaId: original.personaId }).catch(() => {});
}
const reply = turn?.data.reply || '';
record('persona affects AI reply', turn?.status === 200 && /45|四十五|1999|16年|杨昊/.test(reply), reply.slice(0, 90));

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
