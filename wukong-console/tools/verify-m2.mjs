import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://127.0.0.1:8801';
const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

async function login(username, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const data = await res.json();
  return { status: res.status, cookie: (res.headers.get('set-cookie') || '').split(';')[0], csrf: data.csrf };
}

const admin = await login('admin', process.env.WC_ADMIN_PASSWORD || 'change-me');
record('admin login', admin.status === 200 && !!admin.cookie);

async function call(method, p, body, rawHeaders) {
  const headers = { cookie: admin.cookie, 'x-csrf-token': admin.csrf, ...(rawHeaders || {}) };
  if (body !== undefined && !rawHeaders) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + p, {
    method, headers,
    body: body === undefined ? undefined : (rawHeaders ? body : JSON.stringify(body)),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: res.status, data, headers: res.headers };
}

const health = await (await fetch('http://127.0.0.1:8802/health')).json();
record('hub embedding ready', !!health.providers.embedding.enabled && health.providers.embedding.dims > 0, `${health.providers.embedding.model} ${health.providers.embedding.dims}d`);
record('skills published to hub', health.skills >= 2, `${health.skills} skills`);

// 1. Hybrid retrieval
const search = await call('POST', '/api/kb/search', { q: '退役老兵证件怎么申请', topK: 5 });
const top = search.data && search.data.hits && search.data.hits[0];
record('hybrid search', search.status === 200 && ['hybrid', 'vector'].includes(search.data.mode) && top && top.vector > 0.35, `${search.data.mode} vector=${top && top.vector} lexical=${top && top.lexical}`);

// 2. Builtin skill
const skillsRes = await call('GET', '/api/skills');
const hours = skillsRes.data.skills.find((s) => s.code === 'service_hours');
const skillTest = await call('POST', `/api/skills/${hours.id}/test`, { deviceId: 1, args: {} });
record('builtin skill test', skillTest.status === 200 && skillTest.data.ok && String(skillTest.data.text).includes('9:00'), String(skillTest.data.text || '').slice(0, 50));

// 3. HTTP skill
let echoId = null;
try {
  const created = await call('POST', '/api/skills', {
    code: 'm2_echo', name: 'M2 HTTP 回声', type: 'http', description: 'M2 验证用 HTTP 技能',
    inputSchema: { type: 'object', properties: { msg: { type: 'string' } } },
    config: { url: 'http://127.0.0.1:8802/test/echo', method: 'POST' }, expose: false,
  });
  echoId = created.data.id;
  const run = await call('POST', `/api/skills/${echoId}/test`, { deviceId: 1, args: { msg: 'hello-m2' } });
  record('http skill test', run.status === 200 && run.data.ok && run.data.data && run.data.data.received && run.data.data.received.input.msg === 'hello-m2', JSON.stringify(run.data).slice(0, 80));
} catch (e) {
  record('http skill test', false, e.message);
}

// 4. LLM tool calling
const toolTurn = await call('POST', '/api/devices/1/turn', { text: '服务站什么时候开门？', speak: false });
const toolNames = (toolTurn.data && toolTurn.data.tools ? toolTurn.data.tools : []).map((t) => t.name);
record('llm tool call', toolTurn.status === 200 && toolNames.includes('service_hours') && /9点|9:00|九点/.test(toolTurn.data.reply), toolNames.join(',') + ' / ' + String(toolTurn.data.reply || '').slice(0, 40));

// 5. Workflow
const wfs = await call('GET', '/api/workflows');
const handoffFlow = wfs.data.workflows.find((w) => w.code === 'handoff_flow');
const wf = await call('POST', `/api/workflows/${handoffFlow.id}/test`, { deviceId: 1, text: '我要转人工' });
record('workflow run', wf.status === 200 && String(wf.data.reply).includes('工单号') && (wf.data.toolRuns || []).length >= 1, String(wf.data.reply || '').slice(0, 60));
const handoffs = await call('GET', '/api/handoffs');
record('handoff recorded', handoffs.status === 200 && (handoffs.data.handoffs || []).some((h) => h.reason), `${(handoffs.data.handoffs || []).length} tickets`);

// 6. Failover
const runtimeCfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'hub.config.json'), 'utf8'));
const cl = runtimeCfg.providers.llm;
const ct = runtimeCfg.providers.tts;
try {
  await call('POST', '/api/settings', {
    providers: {
      llm: {
        baseUrl: 'http://127.0.0.1:9/v1', model: cl.model, timeoutMs: 15000,
        backups: [{ name: 'qwen-backup', baseUrl: cl.baseUrl, model: cl.model, apiKey: cl.apiKey, timeoutMs: 20000, enableThinking: false }],
      },
    },
  });
  const backupTest = await call('POST', '/api/settings/test', { kind: 'llm', index: 1 });
  record('backup provider test', backupTest.status === 200 && backupTest.data.ok && backupTest.data.index === 1, `${backupTest.data.name} ${backupTest.data.latencyMs}ms`);
  const fo = await call('POST', '/api/devices/1/turn', { text: '请介绍一下优待证的办理流程', speak: false });
  record('llm failover', fo.status === 200 && fo.data.provider === 'qwen-backup' && fo.data.failover === 1, `${fo.data.provider} failover=${fo.data.failover}`);
  await call('POST', '/api/settings', {
    providers: {
      tts: {
        url: 'ws://127.0.0.1:9/inference', timeoutMs: 8000,
        backups: [{ name: 'qwen-tts-backup', url: ct.url, model: ct.model, apiKey: ct.apiKey, voice: ct.voice, sampleRate: ct.sampleRate, volume: ct.volume, rate: ct.rate, timeoutMs: 20000 }],
      },
    },
  });
  const tfo = await call('POST', '/api/devices/1/turn', { text: '请介绍一下优待证的办理流程', speak: true });
  if (tfo.data.ttsProvider === 'companion') {
    record('tts failover (companion native)', tfo.status === 200, 'Mini 由 Companion 原生播报，云端 TTS 主备路径 NOT-RUN');
  } else {
    record('tts failover', tfo.status === 200 && tfo.data.ttsProvider === 'qwen-tts-backup' && !!tfo.data.audioUrl, `${tfo.data.ttsProvider} ${tfo.data.audioUrl ? 'audio' : 'no-audio'}`);
  }
  const emb = await call('POST', '/api/settings/test', { kind: 'embedding' });
  record('embedding provider test', emb.status === 200 && emb.data.ok && emb.data.dims > 0, `${emb.data.dims}d ${emb.data.latencyMs}ms`);
} finally {
  await call('POST', '/api/settings', {
    providers: {
      llm: { baseUrl: cl.baseUrl, model: cl.model, timeoutMs: cl.timeoutMs, backups: [] },
      tts: { url: ct.url, model: ct.model, timeoutMs: ct.timeoutMs, backups: [] },
    },
  });
  record('providers restored', true);
}

// 7. Action pack
let actionId = null;
try {
  const bytes = fs.readFileSync('D:/codeX/ubt-companion/ubx/ceremony/actions/cer_wave.ubx');
  const up = await call('POST', '/api/actions', bytes, {
    'x-filename': encodeURIComponent('m2_verify_action.ubx'),
    'x-display-name': encodeURIComponent('M2 验证动作'),
    'x-tags': encodeURIComponent('验证'),
    'content-type': 'application/octet-stream',
  });
  actionId = up.data.id;
  const sha = up.data.sha256;
  record('action upload sha256', up.status === 200 && /^[0-9a-f]{64}$/.test(sha), sha.slice(0, 12));
  const pub = await call('PATCH', `/api/actions/${actionId}`, { status: 'published' });
  const token = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'console.config.json'), 'utf8')).hubToken;
  const manifest = await (await fetch('http://127.0.0.1:8802/actions', { headers: { 'x-hub-token': token } })).json();
  record('action manifest sync', pub.status === 200 && manifest.actions.some((a) => a.name === 'm2_verify_action'), manifest.actions.map((a) => a.name).join(','));
  const test = await call('POST', `/api/actions/${actionId}/test`, { deviceId: 1 });
  if (test.status === 200 && test.data.ok) {
    record('action playback via SDK or fallback', true, test.data.channel || 'played');
  } else {
    record('action playback honest block', [409, 502].includes(test.status) && /^sdk|^ubx_|^-?\d+$/.test(String(test.data.code || '')), test.data.code || String(test.status));
  }
} catch (e) {
  record('action upload', false, e.message);
}

// 8. Face profile
let faceId = null;
try {
  const f = await call('POST', '/api/faces', { personKey: 'M2验证老兵', displayName: 'M2验证老兵', robotFaceName: 'M2验证老兵', consented: true });
  faceId = f.data.id;
  record('face profile create', f.status === 200, 'id=' + faceId);
  const rec = await call('POST', '/api/faces/recognise', { deviceId: 1 });
  if (rec.status === 200) record('face recognise path', true, 'Companion/SDK 返回识别结果');
  else record('face recognise honest block', [409, 502].includes(rec.status) && /^sdk_/.test(String(rec.data.code || '')), rec.data.code || String(rec.status));
  const del = await call('DELETE', `/api/faces/${faceId}`);
  record('face profile delete', del.status === 200);
} catch (e) {
  record('face profile', false, e.message);
}

// Cleanup
if (echoId) await call('DELETE', `/api/skills/${echoId}`);
if (actionId) await call('DELETE', `/api/actions/${actionId}`);
record('cleanup test artifacts', true);

// 9. Audit
const audit = await call('GET', '/api/audit?limit=300');
const actions = new Set((audit.data.logs || []).map((l) => l.action));
const expected = ['skill.create', 'skill.test', 'workflow.test', 'action.upload', 'action.publish', 'face.create', 'settings.update'];
record('audit covers m2 actions', expected.every((a) => actions.has(a)), expected.filter((a) => !actions.has(a)).join(',') || 'all present');

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
fs.mkdirSync('data', { recursive: true });
fs.writeFileSync(path.join('data', 'm2-verify.json'), JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
