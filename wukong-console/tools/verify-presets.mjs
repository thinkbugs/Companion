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

const list = await call('GET', '/api/persona-presets');
const presets = list.data.presets || [];
record('10 preset roles', list.status === 200 && presets.length === 10, `${presets.length} presets`);
record('unique codes/names', new Set(presets.map((p) => p.code)).size === 10 && new Set(presets.map((p) => p.name)).size === 10);
record('rich profiles', presets.every((p) => p.profile.identity.gender && p.profile.identity.age && p.profile.personality.traits.length >= 4 && p.profile.specialties.length >= 3 && p.profile.competencies.empathy > 0));
record('compiled prompts', presets.every((p) => p.prompt_length > 1200 && p.prompt_effective.includes('【身份】') && p.prompt_effective.includes('【对话能力】') && p.prompt_effective.includes('不冒充真人')), `min ${Math.min(...presets.map((p) => p.prompt_length))} / max ${Math.max(...presets.map((p) => p.prompt_length))}`);
record('distinct competencies', new Set(presets.map((p) => `${p.profile.competencies.cognition}-${p.profile.competencies.eq}-${p.profile.competencies.empathy}`)).size >= 8);

const lawyer = presets.find((p) => p.code === 'legal-guide');
record('legal role boundaries', /不提供正式法律意见/.test(lawyer?.prompt_effective || '') && /不预测案件结果/.test(lawyer?.prompt_effective || ''));
const medic = presets.find((p) => p.code === 'health-companion');
record('health role boundaries', /不做医疗诊断/.test(medic?.prompt_effective || '') && /120/.test(medic?.prompt_effective || ''));

const clone = await call('POST', '/api/persona-presets/counselor/clone', { name: '验证用心理咨询角色', sceneId: 2 });
record('clone preset', clone.status === 200 && clone.data.id > 0, clone.data.name || '');
const mine = await call('GET', '/api/personas');
const cloned = (mine.data.personas || []).find((p) => p.id === clone.data.id);
record('clone has rich prompt', !!cloned && cloned.prompt_length > 1200 && cloned.profile.competencies.empathy >= 90, cloned ? `${cloned.prompt_length} chars` : 'missing');
const del = await call('DELETE', `/api/personas/${clone.data.id}`);
const after = await call('GET', '/api/personas');
record('clone deletable when unbound', del.status === 200 && !(after.data.personas || []).some((p) => p.id === clone.data.id));

const missing = await call('POST', '/api/persona-presets/not-exist/clone', {});
record('unknown preset rejected', missing.status === 404);

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
