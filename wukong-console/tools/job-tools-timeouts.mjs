import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const db = require(root + '/server/db');
const companion = require(root + '/server/companion-direct');
const jobTools = require(root + '/server/job-tools');
const jobRuntime = require(root + '/server/job-runtime');

const calls = [];
companion.call = async (device, pathname, params, timeout) => {
  calls.push({ pathname, params, timeout });
  if (pathname === '/api/face/who') return { ok: true, data: { count: 1, faces: [{ name: '戎耀会', confidence: 0.9 }] } };
  if (pathname === '/api/ask') return { ok: true, data: { transcript: '咨询优待证', confidence: 0.9, timedOut: false } };
  return { ok: true, data: {} };
};

const device = { id: 1, sn: 'EAA000UBT00000000', settings: '{}' };
async function exec(name, args) {
  return jobTools.execute({ dbi: db, device, name, args, sessionId: '', stepId: '' });
}

const results = [];
async function check(label, name, args, expectPath, expectTimeout) {
  calls.length = 0;
  const r = await exec(name, args);
  assert.equal(r.ok, true, `${label}: ok`);
  const c = calls.find((x) => x.pathname === expectPath);
  assert.ok(c, `${label}: called ${expectPath}`);
  assert.equal(c.timeout, expectTimeout, `${label}: timeout`);
  results.push({ label, path: c.pathname, timeout: c.timeout });
}

await check('ask default 8s -> 23s', 'ask', { question: '您办什么业务' }, '/api/ask', 23000);
await check('ask 15s -> 30s', 'ask', { question: '您办什么业务', timeoutMs: 15000 }, '/api/ask', 30000);
await check('ask 1s -> 16s', 'ask', { question: '您办什么业务', timeoutMs: 1000 }, '/api/ask', 16000);
await check('who_is_there 30s', 'who_is_there', {}, '/api/face/who', 30000);

const whoTool = db.get("SELECT timeout_ms FROM job_tools WHERE name = 'who_is_there'");
const askTool = db.get("SELECT timeout_ms FROM job_tools WHERE name = 'ask'");
assert.equal(whoTool.timeout_ms, 30000);
assert.equal(askTool.timeout_ms, 35000);
console.log(JSON.stringify({ ok: true, results, registry: { who_is_there: whoTool.timeout_ms, ask: askTool.timeout_ms } }, null, 2));
