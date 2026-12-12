import fs from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:8801';
const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const nowMs = () => Number(process.hrtime.bigint() / 1000000n);

const lr = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: process.env.WC_ADMIN_PASSWORD || 'change-me' }) });
const session = { cookie: (lr.headers.get('set-cookie') || '').split(';')[0], csrf: (await lr.json()).csrf };
async function call(method, p, body) {
  const headers = { cookie: session.cookie, 'x-csrf-token': session.csrf };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
function pct(values, p) {
  const arr = values.slice().sort((a, b) => a - b);
  return arr[Math.min(arr.length - 1, Math.ceil((p / 100) * arr.length) - 1)];
}
async function timeIt(fn, runs = 20) {
  const times = [];
  for (let i = 0; i < runs; i++) {
    const t = nowMs();
    await fn();
    times.push(nowMs() - t);
  }
  return { p50: pct(times, 50), p95: pct(times, 95), max: Math.max(...times) };
}

const stamp = Date.now().toString(36);
const ids = [];
for (let i = 0; i < 300; i += 20) {
  const batch = [];
  for (let j = i; j < Math.min(300, i + 20); j++) {
    batch.push(call('POST', '/api/leads', {
      deviceId: 1, name: `性能${j}`, topic: `性能测试-${stamp}-${j}`, intent: (j % 3) + 1, consented: false,
    }).then((r) => { if (r.data && r.data.id) ids.push(r.data.id); }));
  }
  await Promise.all(batch);
}
record('seed 300 leads', ids.length === 300, `${ids.length} created`);

const cfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'console.config.json'), 'utf8'));
const turns = [];
for (let i = 0; i < 400; i++) {
  turns.push({
    deviceSn: 'EAA000UBT00000000', sessionId: `perf-${stamp}`, userText: `性能问题 ${i}`, assistantText: `性能回复 ${i}`,
    model: 'perf', kbHit: i % 2 === 0, kbSources: [], asrMs: 100, ttftMs: 500, totalMs: 900,
    error: '', ts: Date.now() - i * 1000, ragMode: 'hybrid',
  });
}
const ingest = await fetch(`${BASE}/api/internal/ingest`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-token': cfg.hubToken },
  body: JSON.stringify({ turns }),
});
record('seed 400 turns', ingest.status === 200, `${(await ingest.json()).inserted} inserted`);

await call('GET', '/api/leads?limit=50');
await call('GET', '/api/dashboard?range=24');

const leadPerf = await timeIt(() => call('GET', '/api/leads?limit=300'), 30);
const turnPerf = await timeIt(() => call('GET', '/api/turns?limit=200'), 30);
const dashPerf = await timeIt(() => call('GET', '/api/dashboard?range=24'), 20);
const kbPerf = await timeIt(() => call('POST', '/api/kb/search', { q: '优待证需要带什么材料', topK: 3 }), 10);

record('leads p95 < 300ms', leadPerf.p95 < 300, `${leadPerf.p50}/${leadPerf.p95}/${leadPerf.max}ms`);
record('turns p95 < 300ms', turnPerf.p95 < 300, `${turnPerf.p50}/${turnPerf.p95}/${turnPerf.max}ms`);
record('dashboard p95 < 500ms', dashPerf.p95 < 500, `${dashPerf.p50}/${dashPerf.p95}/${dashPerf.max}ms`);
record('kb search p95 < 1500ms', kbPerf.p95 < 1500, `${kbPerf.p50}/${kbPerf.p95}/${kbPerf.max}ms`);

for (let i = 0; i < ids.length; i += 30) {
  await Promise.all(ids.slice(i, i + 30).map((id) => call('DELETE', `/api/leads/${id}`)));
}
record('perf leads cleaned', true);

fs.writeFileSync('data/perf-m4.json', JSON.stringify({ leadPerf, turnPerf, dashPerf, kbPerf, results }, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
