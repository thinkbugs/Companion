#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = (() => {
  const argv = process.argv.slice(2);
  const idx = argv.indexOf('--out');
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  const eq = argv.find((a) => a.startsWith('--out='));
  return eq ? eq.slice(6) : '';
})();
const report = {
  ok: false, status: 'FAIL', generatedAt: new Date().toISOString(),
  feature: '动作/移动/设备控制/拨号回复诚实性：必须先调工具并依据结果回答，失败/未调用不得声称已完成',
  mode: 'isolated Hub + mock OpenAI-compatible LLM stub + mock Companion/Admin HTTP stubs; no real robot/LLM/phone',
  checks: {}, scenarios: {}, prompts: {}, llmRequests: [], cleanup: {},
  limitations: [
    '本用例只验证 Hub 聊天链路与提示词/输出兜底；未调用真实 LLM、真实机器人或真实电话。',
    'Hub 普通聊天当前暴露的技能集不含通用 move 工具；无可用移动工具时兜底会明确说未执行，不伪造已走到。',
    '实时语音（robot-realtime）已同步加入硬规则提示词；其音频流输出无法像 Hub 文本路径那样做最终文本后处理，仍依赖模型遵守与工具结果。',
    '仅修改 wukong-console，未公网部署，未改 App/小程序/P0_TODO。',
  ],
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
function readReqBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try { resolve(text ? JSON.parse(text) : {}); } catch { resolve({ raw: text }); }
    });
  });
}
function jsonResponse(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function startHttp(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try { await handler(req, res); } catch (e) { try { jsonResponse(res, 500, { ok: false, error: e.message }); } catch { /* ignore */ } }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}
function closeHttp(s) {
  return new Promise((resolve) => { if (!s) return resolve(); try { s.closeAllConnections && s.closeAllConnections(); } catch { /* ignore */ } s.close(() => resolve()); setTimeout(resolve, 800).unref(); });
}
async function waitHealth(url, child, logs) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`child exited code=${child.exitCode}: ${logs.join('').slice(-1000)}`);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1200) });
      if (r.ok) return await r.json().catch(() => ({}));
    } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error(`health timeout ${url}: ${logs.join('').slice(-1000)}`);
}
function parseHubSse(text) {
  const deltas = [];
  let done = null;
  let event = '';
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line) continue;
    if (line.startsWith('event:')) { event = line.slice(6).trim(); continue; }
    if (line.startsWith('data:')) {
      let data = null;
      try { data = JSON.parse(line.slice(5).trim()); } catch { data = null; }
      if (event === 'delta') deltas.push(data && data.text || '');
      else if (event === 'done') done = data;
      event = '';
    }
  }
  return { deltas, done };
}

const llmRequests = [];
let hub = null;
let tmpDir = '';
let llmStub = null;
let companionStub = null;
let adminStub = null;

try {
  // 1) mock LLM
  llmStub = await startHttp(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (!u.pathname.endsWith('/chat/completions') || req.method !== 'POST') { jsonResponse(res, 404, { error: 'not found' }); return; }
    const body = await readReqBody(req);
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user') || { content: '' };
    const query = String(lastUser.content || '');
    const toolMsgs = msgs.filter((m) => m.role === 'tool');
    const hasToolResult = toolMsgs.length > 0;
    const toolNames = (body.tools || []).map((t) => t.function && t.function.name).filter(Boolean);
    llmRequests.push({ at: Date.now(), query, toolNames, hasToolResult, system: String((msgs[0] && msgs[0].content) || ''), messageCount: msgs.length });
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const writeData = (obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { /* ignore */ } };
    const delta = (text) => writeData({ choices: [{ delta: { content: text } }] });
    const finish = () => { try { res.end('data: [DONE]\n\n'); } catch { /* ignore */ } };
    try {
      if (query.includes('走到正前方手机支架')) {
        // No tool call; model hallucinates completion in multiple deltas (tests streaming defer).
        await sleep(20); delta('我已经');
        await sleep(20); delta('走到支架跟前了。');
        finish();
        return;
      }
      if (query.includes('敬礼动作')) {
        if (!hasToolResult && toolNames.includes('action_demo')) {
          await sleep(30);
          writeData({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_action_1', type: 'function', function: { name: 'action_demo', arguments: JSON.stringify({ action: '敬礼' }) } }] } }] });
          finish();
          return;
        }
        await sleep(30); delta('我试着挪过去了。');
        finish();
        return;
      }
      if (query.includes('打电话给张班长')) {
        if (!hasToolResult && toolNames.includes('call_contact')) {
          await sleep(30);
          writeData({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_dial_1', type: 'function', function: { name: 'call_contact', arguments: JSON.stringify({ name: '张班长' }) } }] } }] });
          finish();
          return;
        }
        await sleep(30); delta('已经拨通张班长了。');
        finish();
        return;
      }
      if (query.includes('服务站上班时间')) {
        await sleep(20); delta('服务站工作日九点到十七点。');
        finish();
        return;
      }
      await sleep(20); delta('好的。');
      finish();
    } catch { try { res.end(); } catch { /* ignore */ } }
  });

  // 2) mock Companion HTTP: action preflight failure with Chinese reason
  companionStub = await startHttp(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/api/status') { jsonResponse(res, 200, { ok: true, battery: 80, charging: false }); return; }
    if (u.pathname === '/api/action') { jsonResponse(res, 200, { ok: false, error: '姿态预检失败：当前姿态不允许动作' }); return; }
    jsonResponse(res, 404, { ok: false, error: 'stub no route' });
  });

  // 3) mock admin internal robot-call: returns dialing message (not connected)
  adminStub = await startHttp(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/api/internal/robot-call' && req.method === 'POST') {
      const body = await readReqBody(req);
      jsonResponse(res, 200, { ok: true, message: `正在给${body.name || body.number || '联系人'}拨打…`, name: body.name || '张班长', number: body.number || '13800000001', callId: 'C-HONESTY-1', mode: 'native' });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: 'stub no route' });
  });

  // 4) isolated Hub
  const hubPort = await freePort();
  const hubToken = 'honesty-test-hub-token';
  const sn = 'HONESTYSN01';
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-action-honesty-'));
  const hubDataDir = path.join(tmpDir, 'hubdata');
  const hubCfgPath = path.join(tmpDir, 'hub.config.json');
  fs.writeFileSync(hubCfgPath, JSON.stringify({
    host: '127.0.0.1', port: hubPort, token: hubToken, adminUrl: `http://127.0.0.1:${adminStub.port}`, mediaBase: '',
    companionPort: companionStub.port, companionToken: '',
    robots: [{ sn, name: '诚实性测试设备', ip: '127.0.0.1', sdkPort: 1 }],
    providers: {
      llm: { name: 'stub', baseUrl: `http://127.0.0.1:${llmStub.port}/v1`, model: 'stub-model', apiKey: 'stub-key', temperature: 0, maxTokens: 256, timeoutMs: 10000, backups: [] },
      tts: { name: 'stub-tts', url: 'http://127.0.0.1:1', model: 'stub', apiKey: '', voice: 'stub', timeoutMs: 1000 },
      embedding: { name: 'stub-embed', baseUrl: `http://127.0.0.1:${llmStub.port}/v1`, model: 'stub-embed', apiKey: '', enabled: false, timeoutMs: 1000 },
      asr: { name: 'stub-asr', url: 'http://127.0.0.1:1', model: 'stub', apiKey: '', timeoutMs: 1000 },
    },
    routing: { topK: 1, minScore: 0, maxInjectChars: 200, historyTurns: 6, vectorMinScore: 0.35, vectorWeight: 0.6, lexicalWeight: 0.4 },
    skills: { allowHosts: ['127.0.0.1'], timeoutMs: 5000 },
    cluster: { enabled: false },
  }, null, 2), 'utf8');
  const hubLogs = [];
  hub = spawn(process.execPath, [path.join(root, 'hub', 'index.js')], {
    cwd: root,
    env: { ...process.env, HUB_DATA_DIR: hubDataDir, HUB_CONFIG_FILE: hubCfgPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  hub.stdout.on('data', (c) => { hubLogs.push(String(c)); if (hubLogs.length > 200) hubLogs.shift(); });
  hub.stderr.on('data', (c) => { hubLogs.push(String(c)); if (hubLogs.length > 200) hubLogs.shift(); });
  await waitHealth(`http://127.0.0.1:${hubPort}/health`, hub, hubLogs);
  report.isolated = { hubPort, llmPort: llmStub.port, companionPort: companionStub.port, adminPort: adminStub.port, dataDir: path.basename(tmpDir) };

  const snapshot = {
    version: 2001,
    devices: [{
      sn, name: '诚实性测试设备',
      persona: { name: '云班长', systemPrompt: '你是云班长，回答简洁可靠。', voice: 'stub', speechRate: 1, volume: 0.6 },
      scene: { code: 'hall', name: '服务站大厅', flags: { knowledge: false }, vision: {} },
      memories: [],
    }],
    kb: [], phrases: [], workflows: [],
    skills: [
      {
        code: 'action_demo', name: '动作演示', type: 'builtin', expose: true, enabled: true,
        description: '让机器人执行一个动作', inputSchema: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'] }, config: { action: '' },
      },
      {
        code: 'call_contact', name: '语音拨号联系人', type: 'builtin', expose: true, enabled: true,
        description: '拨打联系人电话', inputSchema: { type: 'object', properties: { name: { type: 'string' }, number: { type: 'string' } } }, config: {},
      },
    ],
    actions: [],
  };
  const cfgPush = await fetch(`http://127.0.0.1:${hubPort}/config`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-token': hubToken }, body: JSON.stringify(snapshot),
  });
  expect(cfgPush.status === 200, `hub config push=${cfgPush.status}`);

  async function turn(body) {
    const r = await fetch(`http://127.0.0.1:${hubPort}/devices/${encodeURIComponent(sn)}/turn`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-token': hubToken },
      body: JSON.stringify({ speak: false, ...body }),
    });
    const text = await r.text();
    if (body.stream) return { status: r.status, sse: parseHubSse(text), text };
    let data = null; try { data = JSON.parse(text); } catch { data = null; }
    return { status: r.status, data, text };
  }

  // ---------- unit: exported guard + persona/realtime prompt ----------
  const aiMod = require(path.join(root, 'hub', 'ai.js'));
  const unitNoTool = aiMod.enforceActionHonesty('走到正前方手机支架', '我已经走到支架跟前了。', []);
  expect(unitNoTool.includes('没有执行成功') && !unitNoTool.includes('走到支架'), `unit no-tool=${unitNoTool}`);
  const unitFail = aiMod.enforceActionHonesty('做个敬礼动作', '我试着挪过去了。', [{ name: 'action_demo', ok: false, error: '姿态预检失败：当前姿态不允许动作', result: { ok: false, error: '姿态预检失败：当前姿态不允许动作' } }]);
  expect(unitFail.includes('没有执行成功') && unitFail.includes('姿态预检失败：当前姿态不允许动作') && !unitFail.includes('挪过去'), `unit fail=${unitFail}`);
  const unitDial = aiMod.enforceActionHonesty('打电话给张班长', '已经拨通张班长了。', [{ name: 'call_contact', ok: true, result: { ok: true, text: '正在给张班长拨打…' } }]);
  expect(unitDial.includes('电话还没有接通') && unitDial.includes('正在给张班长拨打') && !unitDial.includes('已经拨通'), `unit dial=${unitDial}`);
  const personaPrompt = require(path.join(root, 'server', 'persona-prompt.js'));
  const personaText = personaPrompt.buildPersonaPrompt({ name: '云班长', system_prompt: '', profile: {} });
  expect(personaText.includes('已走到/已移动/已完成/已过去/已拨通') && personaText.includes('没有调用工具时不得假装执行'), 'persona prompt missing honesty rule');
  const realtimeSrc = fs.readFileSync(path.join(root, 'server', 'robot-realtime.js'), 'utf8');
  expect(realtimeSrc.includes('涉及移动、动作、设备控制') && realtimeSrc.includes('没有调用工具时不得假装执行'), 'realtime prompt missing honesty rule');
  const legacySessionSrc = fs.readFileSync(path.join(root, 'server', 'xiaozhi', 'session.js'), 'utf8');
  const legacyRtSrc = fs.readFileSync(path.join(root, 'server', 'xiaozhi', 'providers', 'realtime-voice.js'), 'utf8');
  expect(legacySessionSrc.includes('没有调用工具时不得假装执行') && legacyRtSrc.includes('没有调用工具时不得假装执行'), 'legacy xiaozhi prompts missing honesty rule');
  report.prompts = { personaHasRule: true, realtimeHasRule: true, legacySessionHasRule: true, legacyRealtimeVoiceHasRule: true, unit: { noTool: unitNoTool, failedTool: unitFail, dialNotConnected: unitDial } };
  report.checks.promptAndGuardUnit = true;

  // ---------- non-stream: no tool call hallucination ----------
  const req0 = llmRequests.length;
  const nsNoTool = await turn({ text: '走到正前方手机支架', historyKey: 'ns-no-tool' });
  expect(nsNoTool.status === 200 && nsNoTool.data, `ns no-tool status=${nsNoTool.status} ${nsNoTool.text.slice(0, 200)}`);
  expect(nsNoTool.data.reply.includes('没有执行成功') && !nsNoTool.data.reply.includes('走到支架') && !nsNoTool.data.reply.includes('已走到'), `ns no-tool reply=${nsNoTool.data.reply}`);
  expect(Array.isArray(nsNoTool.data.tools) && nsNoTool.data.tools.length === 0, `ns no-tool tools=${JSON.stringify(nsNoTool.data.tools)}`);
  const reqNoTool = llmRequests[req0];
  expect(reqNoTool && reqNoTool.system.includes('禁止声称“已走到/已移动/已完成/已过去/已拨通') && reqNoTool.system.includes('没有调用工具时不得假装执行'), `system prompt missing rule: ${reqNoTool && reqNoTool.system.slice(-300)}`);
  report.scenarios.nonStreamNoTool = { query: '走到正前方手机支架', modelOutput: '我已经走到支架跟前了。', hubReply: nsNoTool.data.reply, tools: nsNoTool.data.tools || [], toolNamesExposed: reqNoTool.toolNames };
  report.checks.nonStreamNoToolHallucinationBlocked = true;

  // ---------- non-stream: action_demo preflight fail ----------
  const req1 = llmRequests.length;
  const nsFail = await turn({ text: '做个敬礼动作', historyKey: 'ns-action-fail' });
  expect(nsFail.status === 200 && nsFail.data, `ns action fail status=${nsFail.status}`);
  expect(nsFail.data.reply.includes('没有执行成功') && nsFail.data.reply.includes('姿态预检失败：当前姿态不允许动作') && !nsFail.data.reply.includes('挪过去'), `ns action fail reply=${nsFail.data.reply}`);
  const failTool = (nsFail.data.tools || []).find((t) => t.name === 'action_demo');
  expect(failTool && failTool.ok === false && String(failTool.error || '').includes('姿态预检失败'), `ns action fail tool=${JSON.stringify(nsFail.data.tools)}`);
  const failReqs = llmRequests.slice(req1);
  expect(failReqs.length >= 2 && failReqs[0].toolNames.includes('action_demo') && failReqs.some((r) => r.hasToolResult) && failReqs.every((r) => r.system.includes('禁止声称“已走到/已移动')), `action fail llm reqs=${JSON.stringify(failReqs.map((r) => ({ toolNames: r.toolNames, hasToolResult: r.hasToolResult })))}`);
  report.scenarios.nonStreamActionPreflightFail = { modelAfterTool: '我试着挪过去了。', hubReply: nsFail.data.reply, toolRuns: nsFail.data.tools || [], llmCalls: failReqs.length };
  report.checks.nonStreamActionFailureReason = true;

  // ---------- non-stream: dial success queued but model claims connected ----------
  const nsDial = await turn({ text: '打电话给张班长', historyKey: 'ns-dial' });
  expect(nsDial.status === 200 && nsDial.data, `ns dial status=${nsDial.status}`);
  expect(nsDial.data.reply.includes('电话还没有接通') && nsDial.data.reply.includes('正在给张班长拨打') && !nsDial.data.reply.includes('已经拨通'), `ns dial reply=${nsDial.data.reply}`);
  const okTool = (nsDial.data.tools || []).find((t) => t.name === 'call_contact');
  expect(okTool && okTool.ok === true, `ns dial tool=${JSON.stringify(nsDial.data.tools)}`);
  report.scenarios.nonStreamDialNotConnected = { modelOutput: '已经拨通张班长了。', hubReply: nsDial.data.reply, toolOk: okTool.ok };
  report.checks.nonStreamDialConnectedClaimBlocked = true;

  // ---------- stream: no tool hallucination must not leak deltas ----------
  const req2 = llmRequests.length;
  const stNoTool = await turn({ text: '走到正前方手机支架', stream: true, historyKey: 'st-move' });
  expect(stNoTool.status === 200 && stNoTool.sse.done, `stream no-tool status=${stNoTool.status}`);
  const stNoToolDeltaText = stNoTool.sse.deltas.join('');
  expect(stNoTool.sse.done.ok === true && stNoTool.sse.done.reply.includes('没有执行成功') && !stNoToolDeltaText.includes('走到支架') && !stNoToolDeltaText.includes('已走到'), `stream no-tool delta=${stNoToolDeltaText} done=${JSON.stringify(stNoTool.sse.done).slice(0, 300)}`);
  const reqStMove = llmRequests[req2];
  expect(reqStMove && reqStMove.system.includes('没有调用工具时不得假装执行'), 'stream system prompt missing rule');
  report.scenarios.streamNoTool = { query: '走到正前方手机支架', deltas: stNoTool.sse.deltas, doneReply: stNoTool.sse.done.reply };
  report.checks.streamNoToolHallucinationNotLeaked = true;

  // ---------- stream: action preflight fail must not stream hallucination ----------
  const req3 = llmRequests.length;
  const stFail = await turn({ text: '做个敬礼动作', stream: true, historyKey: 'st-action-fail' });
  expect(stFail.status === 200 && stFail.sse.done, `stream action fail status=${stFail.status}`);
  const stFailDeltaText = stFail.sse.deltas.join('');
  expect(stFail.sse.done.ok === true && stFail.sse.done.reply.includes('没有执行成功') && stFail.sse.done.reply.includes('姿态预检失败：当前姿态不允许动作') && !stFailDeltaText.includes('挪过去'), `stream action fail delta=${stFailDeltaText} done=${JSON.stringify(stFail.sse.done).slice(0, 300)}`);
  const stFailReqs = llmRequests.slice(req3);
  expect(stFailReqs.length >= 2 && stFailReqs.every((r) => r.system.includes('涉及移动、动作、设备控制')), `stream action fail reqs=${stFailReqs.length}`);
  report.scenarios.streamActionPreflightFail = { deltas: stFail.sse.deltas, doneReply: stFail.sse.done.reply, toolRounds: stFail.sse.done.timing && stFail.sse.done.timing.toolRounds };
  report.checks.streamActionFailureReasonNotLeaked = true;

  // ---------- normal non-action reply unaffected ----------
  const normal = await turn({ text: '服务站上班时间', historyKey: 'normal' });
  expect(normal.status === 200 && normal.data && normal.data.reply === '服务站工作日九点到十七点。', `normal reply=${normal && normal.data && normal.data.reply}`);
  report.scenarios.normalUnaffected = normal.data.reply;
  report.checks.normalReplyUnaffected = true;

  report.llmRequests = llmRequests.map((r) => ({ query: r.query, toolNames: r.toolNames, hasToolResult: r.hasToolResult, systemHasRule: /禁止声称“已走到\/已移动/.test(r.system) && r.system.includes('没有调用工具时不得假装执行') }));
  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.ok = false;
  report.status = 'FAIL';
} finally {
  const hubStopped = await (async () => {
    if (!hub || hub.exitCode !== null) return true;
    const exited = new Promise((resolve) => hub.once('exit', () => resolve(true)));
    try { hub.kill('SIGTERM'); } catch { /* ignore */ }
    const done = await Promise.race([exited, sleep(3000).then(() => false)]);
    if (!done && hub.exitCode === null) { try { hub.kill('SIGKILL'); } catch { /* ignore */ } }
    return hub.exitCode !== null || hub.killed;
  })();
  await Promise.all([closeHttp(llmStub && llmStub.server), closeHttp(companionStub && companionStub.server), closeHttp(adminStub && adminStub.server)]);
  let tempRemoved = false;
  try { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); tempRemoved = !tmpDir || !fs.existsSync(tmpDir); } catch { tempRemoved = false; }
  report.cleanup = { hubStopped, stubsClosed: true, tempDirRemoved: tempRemoved, tempDir: tmpDir ? path.basename(tmpDir) : '' };
  if (!hubStopped || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
