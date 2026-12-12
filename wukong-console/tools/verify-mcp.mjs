import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const config = require('../server/config');
const keys = require('../server/api-keys');
const db = require('../server/db');
const BASE = 'http://127.0.0.1:8801';
const admin = config.get().admin;
let passed = 0;
const failures = [];
const cleanup = [];
const cleanupKeys = [];
const cleanupTools = [];
function ok(cond, label, detail) {
  if (cond) { passed++; console.log(`PASS ${label}`); }
  else { failures.push(label); console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`); }
}
function cookieOf(res) { const m = /wc_sid=([^;]+)/.exec(res.headers.get('set-cookie') || ''); return m ? `wc_sid=${m[1]}` : ''; }
async function adminCall(method, path, body, ctx) {
  const headers = { 'Content-Type': 'application/json' };
  if (ctx?.cookie) headers.Cookie = ctx.cookie;
  if (ctx?.csrf && method !== 'GET') headers['x-csrf-token'] = ctx.csrf;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { status: res.status, data, headers: res.headers };
}
async function rpc(secret, method, params = {}) {
  const id = Math.floor(Math.random() * 1e9);
  const res = await fetch(`${BASE}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const data = await res.json();
  return { status: res.status, data };
}
function textOf(r) {
  const t = r.data?.result?.content?.[0]?.text || '';
  try { return JSON.parse(t); } catch { return t; }
}
const login = await adminCall('POST', '/api/auth/login', { username: admin.username, password: admin.password });
const adm = { cookie: cookieOf(login), csrf: login.data.csrf };

const fullKey = keys.createKey({ name: `mcp-full-${Date.now()}`, scopes: ['devices:read', 'devices:command', 'orchestrations:invoke'], deviceIds: [1] }, 'mcp-test');
const readKey = keys.createKey({ name: `mcp-read-${Date.now()}`, scopes: ['devices:read'], deviceIds: [1] }, 'mcp-test');
cleanupKeys.push(fullKey.id, readKey.id);

const init = await rpc(fullKey.secret, 'initialize', {});
ok(init.status === 200 && init.data.result?.serverInfo?.name === 'wukong-console', 'MCP initialize');
const tools = await rpc(fullKey.secret, 'tools/list');
const names = (tools.data.result?.tools || []).map((t) => t.name);
ok(tools.status === 200 && names.includes('device.command') && names.includes('skill.run') && names.includes('orchestration.run') && names.includes('catalog.list'), 'tools/list registered', JSON.stringify(names));

const status = await rpc(fullKey.secret, 'tools/call', { name: 'device.status', arguments: { sn: 'EAA000UBT00000000' } });
ok(status.status === 200 && !status.data.result.isError && (textOf(status).devices || []).length === 1, 'MCP device.status', JSON.stringify(textOf(status)).slice(0, 160));

const kb = await rpc(fullKey.secret, 'tools/call', { name: 'kb.search', arguments: { q: '优待证材料', topK: 2 } });
ok(kb.status === 200 && !kb.data.result.isError && Array.isArray(textOf(kb).hits), 'MCP kb.search', JSON.stringify(textOf(kb)).slice(0, 160));

const skill = await rpc(fullKey.secret, 'tools/call', { name: 'skill.run', arguments: { code: 'welcome_guide', args: { purpose: '优待证' }, sn: 'EAA000UBT00000000' } });
ok(skill.status === 200 && !skill.data.result.isError && (textOf(skill).window || '').includes('优抚'), 'MCP skill.run');

const orch = await rpc(fullKey.secret, 'tools/call', { name: 'orchestration.run', arguments: { code: 'welcome-triage', sn: 'EAA000UBT00000000', dryRun: true, event: { type: 'manual', text: '优待证' } } });
ok(orch.status === 200 && !orch.data.result.isError && ['success', 'partial'].includes(textOf(orch).status), 'MCP orchestration.run', JSON.stringify(textOf(orch)).slice(0, 160));

const play = await rpc(fullKey.secret, 'tools/call', { name: 'device.command', arguments: { sn: 'EAA000UBT00000000', type: 'expression', payload: { name: '001blink' } } });
ok(play.status === 200 && !play.data.result.isError && textOf(play).ok === true, 'MCP device.command expression', JSON.stringify(textOf(play)).slice(0, 160));

const limitedTools = await rpc(readKey.secret, 'tools/list');
const limitedNames = (limitedTools.data.result?.tools || []).map((t) => t.name);
ok(!limitedNames.includes('device.command') && limitedNames.includes('device.status'), 'scope filters tools/list', JSON.stringify(limitedNames));
const denied = await rpc(readKey.secret, 'tools/call', { name: 'device.command', arguments: { sn: 'EAA000UBT00000000', type: 'say', payload: { text: 'x' } } });
ok(denied.data.error && denied.data.error.code === -32601, 'scope denies tools/call', JSON.stringify(denied.data.error));

const customName = `health_${Date.now()}`;
const custom = await adminCall('POST', '/api/mcp/tools', {
  name: customName, description: '验证自定义 HTTP MCP 工具', kind: 'http', scopes: ['devices:read'],
  inputSchema: { type: 'object', properties: {} }, config: { url: 'http://127.0.0.1:8802/health', method: 'GET', timeoutMs: 8000 },
}, adm);
ok(custom.status === 200 && custom.data.tool.name === customName, 'custom MCP tool registered');
if (custom.data?.tool) {
  cleanupTools.push(custom.data.tool.id);
  const callCustom = await rpc(fullKey.secret, 'tools/call', { name: customName, arguments: {} });
  const out = textOf(callCustom);
  ok(callCustom.status === 200 && !callCustom.data.result.isError && out.ok === true, 'custom MCP HTTP tool call', JSON.stringify(out).slice(0, 160));
}

const audits = db.all("SELECT * FROM audit_logs WHERE action = 'mcp.call' ORDER BY id DESC LIMIT 20");
ok(audits.length >= 5 && audits.every((a) => a.actor_name && a.target), 'MCP calls audited', `${audits.length}`);

for (const id of cleanupTools) db.run('DELETE FROM mcp_tools WHERE id = ?', Number(id));
for (const id of cleanupKeys) keys.removeKey(Number(id));
console.log('cleanup done');

console.log(`\nRESULT ${passed}/${passed + failures.length} PASS`);
console.log(JSON.stringify({ tools: names, limitedTools: limitedNames, auditRows: audits.length, customTool: customName }, null, 2));
if (failures.length) process.exit(1);
