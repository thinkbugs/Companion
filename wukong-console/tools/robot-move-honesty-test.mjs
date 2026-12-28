#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
  feature: '4.42 聊天移动修复：Hub 新增 move 技能 + action_demo 走路口令重定向 + 提示词/诚实性兜底',
  mode: 'isolated Hub + mock OpenAI-compatible LLM + mock Companion /api/health,/api/sensor,/api/move; no real robot',
  checks: {}, scenarios: {}, prompts: {}, moveCalls: [], cleanup: {}, apiContract: {},
  limitations: [
    '隔离测试使用 mock Companion，仅验证 Hub 聊天链路、提示词、参数映射与失败原因透传；未让真实机器人移动。',
    'move 仅执行按步移动（1–10 步）并依赖 Companion 红外避障/姿态/充电/低电预检；不提供地图定位或精确导航到某个物体旁。',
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
    const s = http.createServer(async (req, res) => { try { await handler(req, res); } catch (e) { try { jsonResponse(res, 500, { ok: false, error: e.message }); } catch { /* ignore */ } } });
    s.listen(0, '127.0.0.1', () => resolve({ server: s, port: s.address().port }));
  });
}
function closeHttp(s) {
  return new Promise((resolve) => { if (!s) return resolve(); try { s.closeAllConnections && s.closeAllConnections(); } catch { /* ignore */ } s.close(() => resolve()); setTimeout(resolve, 600).unref(); });
}
async function waitHealth(url, child, logs) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`hub exited code=${child.exitCode}: ${logs.join('').slice(-1000)}`);
    try { const r = await fetch(url, { signal: AbortSignal.timeout(1200) }); if (r.ok) return await r.json().catch(() => ({})); } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error(`health timeout ${url}: ${logs.join('').slice(-1000)}`);
}

const llmRequests = [];
let healthMode = 'ok';
let sensorMode = 'ok';
let moveMode = 'ok';
const moveCalls = [];
let llmStub = null, companionStub = null, hub = null, tmpDir = '';
const hubLogs = [];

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
    const toolDefs = (body.tools || []).map((t) => ({ name: t.function && t.function.name, description: t.function && t.function.description }));
    llmRequests.push({ at: Date.now(), query, toolNames, toolDefs, hasToolResult, system: String((msgs[0] && msgs[0].content) || ''), toolResults: toolMsgs.map((m) => String(m.content || '')) });
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const writeData = (obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { /* ignore */ } };
    const delta = (text) => writeData({ choices: [{ delta: { content: text } }] });
    const finish = () => { try { res.end('data: [DONE]\n\n'); } catch { /* ignore */ } };
    const toolCall = (name, args) => writeData({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${name}_${Date.now()}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
    try {
      if (query.includes('走路动作')) {
        if (!hasToolResult && toolNames.includes('action_demo')) { await sleep(20); toolCall('action_demo', { action: '走路' }); finish(); return; }
        await sleep(20); delta('我试着挪过去了。'); finish(); return;
      }
      if (query.includes('走过来')) {
        if (!hasToolResult && toolNames.includes('move')) { await sleep(20); toolCall('move', { action: 'walk_forward', steps: 3 }); finish(); return; }
        await sleep(20); delta('好的，我走过来了。'); finish(); return;
      }
      if (query.includes('走到手机支架旁边')) {
        if (!hasToolResult && toolNames.includes('move')) { await sleep(20); toolCall('move', { direction: 'forward', steps: 2 }); finish(); return; }
        await sleep(20); delta('我已经走到手机支架旁边了。'); finish(); return;
      }
      if (query.includes('向前走两步')) {
        if (!hasToolResult && toolNames.includes('move')) { await sleep(20); toolCall('move', { direction: 'forward', steps: 2 }); finish(); return; }
        await sleep(20); delta('好的，已经向前走了两步。'); finish(); return;
      }
      await sleep(20); delta('好的。'); finish();
    } catch { try { res.end(); } catch { /* ignore */ } }
  });

  // 2) mock Companion
  companionStub = await startHttp(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (u.pathname === '/api/health') {
      if (healthMode === 'offline') { jsonResponse(res, 503, { ok: false, error: '伴侣离线' }); return; }
      if (healthMode === 'charging') { jsonResponse(res, 200, { ok: true, charging: true, battery: 39, motionAllowed: true }); return; }
      if (healthMode === 'low') { jsonResponse(res, 200, { ok: true, charging: false, battery: 15, motionAllowed: true }); return; }
      jsonResponse(res, 200, { ok: true, charging: false, battery: 39, motionAllowed: true, privacy: false });
      return;
    }
    if (u.pathname === '/api/sensor') {
      jsonResponse(res, 200, { ok: true, irMm: sensorMode === 'obstacle' ? 200 : 1500, posture: 'standing' });
      return;
    }
    if (u.pathname === '/api/move') {
      const dir = String(u.searchParams.get('dir') || '');
      const step = Number(u.searchParams.get('step') || 0);
      moveCalls.push({ dir, step, mode: moveMode, at: Date.now() });
      if (moveMode === 'fail_posture') { jsonResponse(res, 200, { ok: false, error: '姿态预检失败：当前姿态不允许移动' }); return; }
      jsonResponse(res, 200, { ok: true, code: 0, message: '移动完成', dir, step });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: 'companion stub no route' });
  });

  // 3) isolated Hub
  const hubPort = await freePort();
  const hubToken = 'move-honesty-test-token';
  const sn = 'MOVETESTSN01';
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-move-honesty-'));
  const hubCfgPath = path.join(tmpDir, 'hub.config.json');
  fs.writeFileSync(hubCfgPath, JSON.stringify({
    host: '127.0.0.1', port: hubPort, token: hubToken, adminUrl: 'http://127.0.0.1:1', mediaBase: '',
    companionPort: companionStub.port, companionToken: '',
    robots: [{ sn, name: '移动诚实性测试设备', ip: '127.0.0.1', sdkPort: 1 }],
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
  hub = spawn(process.execPath, [path.join(root, 'hub', 'index.js')], {
    cwd: root, env: { ...process.env, HUB_DATA_DIR: path.join(tmpDir, 'hubdata'), HUB_CONFIG_FILE: hubCfgPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  hub.stdout.on('data', (c) => { hubLogs.push(String(c)); if (hubLogs.length > 200) hubLogs.shift(); });
  hub.stderr.on('data', (c) => { hubLogs.push(String(c)); if (hubLogs.length > 200) hubLogs.shift(); });
  await waitHealth(`http://127.0.0.1:${hubPort}/health`, hub, hubLogs);
  report.isolated = { hubPort, llmPort: llmStub.port, companionPort: companionStub.port, dataDir: path.basename(tmpDir) };

  // static preset checks
  const presetsSrc = fs.readFileSync(path.join(root, 'server', 'skill-presets.js'), 'utf8');
  expect(presetsSrc.includes("code: 'move'") && presetsSrc.includes('walk_forward') && presetsSrc.includes('走路/移动请调用 move') && presetsSrc.includes('ensureMoveSkill'), 'skill-presets move/action_demo description missing');
  report.prompts.presetsMoveAndActionDemo = true;

  const snapshot = {
    version: 4001,
    devices: [{
      sn, name: '移动诚实性测试设备',
      persona: { name: '云班长', systemPrompt: '你是云班长，回答简洁可靠。', voice: 'stub', speechRate: 1, volume: 0.6 },
      scene: { code: 'hall', name: '服务站大厅', flags: { knowledge: false, action: true }, vision: {} },
      memories: [],
    }],
    kb: [], phrases: [], workflows: [], actions: [],
    skills: [
      {
        code: 'move', name: '移动机器人', type: 'builtin', expose: true, enabled: true,
        description: '让机器人按步移动：direction 为 forward/backward/left/right，steps 1–10（兼容 action=walk_forward 等别名）。用户说“走过来/走到前面/往前走两步/到我跟前来/去…旁边”时必须调用 move；仅按步移动并配合红外避障，不承诺精确导航到某个物体旁。',
        inputSchema: { type: 'object', properties: { direction: { type: 'string', enum: ['forward', 'backward', 'left', 'right'] }, steps: { type: 'integer', minimum: 1, maximum: 10 }, action: { type: 'string' } } }, config: {},
      },
      {
        code: 'action_demo', name: '动作演示', type: 'builtin', expose: true, enabled: true,
        description: '让机器人执行原地动作（敬礼、挥手、抱拳、跳舞等），用于迎宾、讲解或活动展示；走路/移动请调用 move 技能，不要用 action_demo。',
        inputSchema: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'] }, config: { action: '' },
      },
    ],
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
    let data = null; try { data = JSON.parse(text); } catch { data = null; }
    return { status: r.status, data, text };
  }

  // 1) success forward 2 steps -> move called, reply honest
  const s1 = await turn({ text: '向前走两步', historyKey: 'move-1' });
  expect(s1.status === 200 && s1.data, `move1 status=${s1.status}`);
  expect(moveCalls.length === 1 && moveCalls[0].dir === 'forward' && moveCalls[0].step === 2, `move1 calls=${JSON.stringify(moveCalls)}`);
  const t1 = (s1.data.tools || []).find((t) => t.name === 'move');
  expect(t1 && t1.ok === true && t1.result && t1.result.direction === 'forward' && t1.result.steps === 2, `move1 tool=${JSON.stringify(t1).slice(0, 500)}`);
  expect(s1.data.reply.includes('向前走了两步'), `move1 reply=${s1.data.reply}`);
  const sys1 = (llmRequests[0] || {}).system || '';
  expect(sys1.includes('必须调用 move 工具') && sys1.includes('不承诺精确导航到某个物体旁') && sys1.includes('walk_forward'), `move prompt missing: ${sys1.slice(-500)}`);
  const moveDef = ((llmRequests[0] || {}).toolDefs || []).find((d) => d.name === 'move');
  const actionDef = ((llmRequests[0] || {}).toolDefs || []).find((d) => d.name === 'action_demo');
  expect(moveDef && /走过来/.test(moveDef.description) && /walk_forward/.test(moveDef.description) && actionDef && /走路\/移动请调用 move/.test(actionDef.description), `tool defs=${JSON.stringify((llmRequests[0] || {}).toolDefs)}`);
  report.scenarios.forwardTwoSteps = { reply: s1.data.reply, moveCall: moveCalls[0], tool: { name: t1.name, ok: t1.ok, direction: t1.result.direction, steps: t1.result.steps } };
  report.checks.moveSkillSuccessAndPrompt = true;

  // 2) alias walk_forward via 走过来 -> forward 3 steps
  const s2 = await turn({ text: '走过来', historyKey: 'move-2' });
  expect(s2.status === 200 && s2.data && moveCalls.length === 2 && moveCalls[1].dir === 'forward' && moveCalls[1].step === 3, `move2 calls=${JSON.stringify(moveCalls)}`);
  expect((s2.data.tools || []).some((t) => t.name === 'move' && t.ok === true && t.result.steps === 3), `move2 tool=${JSON.stringify(s2.data.tools).slice(0, 400)}`);
  report.scenarios.walkForwardAlias = { reply: s2.data.reply, moveCall: moveCalls[1] };
  report.checks.moveAliasWalkForward = true;

  // 3) move ok true but reply claims precise arrival -> rewrite to tool text (no precise navigation promise)
  const s3 = await turn({ text: '走到手机支架旁边', historyKey: 'move-3' });
  expect(s3.status === 200 && s3.data && moveCalls.length === 3 && moveCalls[2].dir === 'forward' && moveCalls[2].step === 2, `move3 calls=${JSON.stringify(moveCalls)}`);
  expect(s3.data.reply.includes('不保证精确到达') && !s3.data.reply.includes('走到手机支架旁边'), `move3 precise claim not rewritten=${s3.data.reply}`);
  report.scenarios.preciseArrivalClaimRewritten = { reply: s3.data.reply };
  report.checks.preciseArrivalClaimRewritten = true;

  // 4) move fails posture -> honest reason, no hallucination
  moveMode = 'fail_posture';
  const s4 = await turn({ text: '走到手机支架旁边', historyKey: 'move-4' });
  expect(s4.status === 200 && s4.data && moveCalls.length === 4, `move4 calls=${moveCalls.length}`);
  const t4 = (s4.data.tools || []).find((t) => t.name === 'move');
  expect(t4 && t4.ok === false && String(t4.error || '').includes('姿态预检失败：当前姿态不允许移动'), `move4 tool=${JSON.stringify(t4).slice(0, 500)}`);
  expect(s4.data.reply.includes('没有执行成功') && s4.data.reply.includes('姿态预检失败：当前姿态不允许移动') && !s4.data.reply.includes('走到手机支架旁边'), `move4 reply=${s4.data.reply}`);
  report.scenarios.postureFailureHonest = { reply: s4.data.reply, toolError: t4.error };
  report.checks.moveFailureHonestReason = true;

  // 5) action_demo walk redirect -> fails with use move skill, guard uses reason
  const s5 = await turn({ text: '帮我做个走路动作', historyKey: 'move-5' });
  expect(s5.status === 200 && s5.data && moveCalls.length === 4, `move5 should not call companion move: ${moveCalls.length}`);
  const t5 = (s5.data.tools || []).find((t) => t.name === 'action_demo');
  expect(t5 && t5.ok === false && String(t5.error || '').includes('请调用 move 技能'), `move5 action_demo=${JSON.stringify(t5).slice(0, 500)}`);
  expect(s5.data.reply.includes('请调用 move 技能') && !s5.data.reply.includes('挪过去'), `move5 reply=${s5.data.reply}`);
  report.scenarios.actionDemoWalkRedirect = { toolError: t5.error, reply: s5.data.reply };
  report.checks.actionDemoWalkRedirectToMove = true;
  moveMode = 'ok';

  // 6) charging preflight blocks before /api/move
  healthMode = 'charging';
  const s6 = await turn({ text: '走过来', historyKey: 'move-6' });
  expect(s6.status === 200 && s6.data && moveCalls.length === 4, `move6 charging should not call move: ${moveCalls.length}`);
  expect(s6.data.reply.includes('正在充电') && !s6.data.reply.includes('我走过来了'), `move6 reply=${s6.data.reply}`);
  const t6 = (s6.data.tools || []).find((t) => t.name === 'move');
  expect(t6 && t6.ok === false && /正在充电/.test(t6.error || ''), `move6 tool=${JSON.stringify(t6).slice(0, 400)}`);
  report.scenarios.chargingBlocked = { reply: s6.data.reply, error: t6.error };

  // 7) obstacle preflight blocks forward
  healthMode = 'ok'; sensorMode = 'obstacle';
  const s7 = await turn({ text: '向前走两步', historyKey: 'move-7' });
  expect(s7.status === 200 && s7.data && moveCalls.length === 4, `move7 obstacle should not call move: ${moveCalls.length}`);
  expect(s7.data.reply.includes('障碍过近') && s7.data.reply.includes('200mm'), `move7 reply=${s7.data.reply}`);
  report.scenarios.obstacleBlocked = { reply: s7.data.reply };
  sensorMode = 'ok';

  // 8) low battery preflight
  healthMode = 'low';
  const s8 = await turn({ text: '向前走两步', historyKey: 'move-8' });
  expect(s8.status === 200 && s8.data && moveCalls.length === 4, `move8 low battery should not call move: ${moveCalls.length}`);
  expect(s8.data.reply.includes('电量过低') && s8.data.reply.includes('15%'), `move8 reply=${s8.data.reply}`);
  report.scenarios.lowBatteryBlocked = { reply: s8.data.reply };

  // 9) offline preflight
  healthMode = 'offline';
  const s9 = await turn({ text: '走过来', historyKey: 'move-9' });
  expect(s9.status === 200 && s9.data && moveCalls.length === 4, `move9 offline should not call move: ${moveCalls.length}`);
  expect(/离线|不可达/.test(s9.data.reply) && !s9.data.reply.includes('我走过来了'), `move9 reply=${s9.data.reply}`);
  report.scenarios.offlineBlocked = { reply: s9.data.reply };
  healthMode = 'ok';

  report.prompts = {
    moveRequired: sys1.includes('必须调用 move 工具'),
    noPreciseNavigationPromise: sys1.includes('不承诺精确导航到某个物体旁'),
    walkForwardAlias: sys1.includes('walk_forward'),
    toolDefs: { move: moveDef, actionDemo: actionDef },
    presetsMoveAndActionDemo: true,
  };
  report.moveCalls = moveCalls;
  report.checks.preflightReasonsChinese = true;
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
  await Promise.all([closeHttp(llmStub && llmStub.server), closeHttp(companionStub && companionStub.server)]);
  let tempRemoved = false;
  try { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); tempRemoved = !tmpDir || !fs.existsSync(tmpDir); } catch { tempRemoved = false; }
  report.cleanup = { hubStopped, stubsClosed: true, tempDirRemoved: tempRemoved, tempDir: tmpDir ? path.basename(tmpDir) : '' };
  if (!hubStopped || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) { fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true }); fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8'); }
console.log(text);
if (!report.ok) process.exitCode = 1;
