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
const report = { ok: false, status: 'FAIL', checks: {}, details: {}, cleanup: {} };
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
async function api(port, method, pathname, body, auth) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && auth.cookie) headers.Cookie = auth.cookie;
  if (auth && auth.csrf && method !== 'GET') headers['x-csrf-token'] = auth.csrf;
  if (auth && auth.apiKey) headers['x-api-key'] = auth.apiKey;
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data, text, headers: res.headers };
}
async function loginAdmin(port, user) {
  const raw = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user.username, password: user.password }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await raw.json().catch(() => null);
  if (raw.status !== 200 || !data) throw new Error(`admin login failed HTTP ${raw.status}`);
  const m = /wc_sid=([^;]+)/.exec(raw.headers.get('set-cookie') || '');
  if (!m) throw new Error('admin login missing cookie');
  return { cookie: `wc_sid=${m[1]}`, csrf: data.csrf };
}
async function waitHttp(url, child, logs, checkFn) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`child exited early code=${child.exitCode}: ${logs.join('').slice(-1200)}`);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1200) });
      if (r.status >= 200 && r.status < 300) {
        const j = await r.json().catch(() => ({}));
        if (!checkFn || checkFn(j)) return j;
      }
    } catch { /* retry */ }
    await sleep(150);
  }
  throw new Error(`wait timeout ${url}: ${logs.join('').slice(-1200)}`);
}
async function stopChild(child) {
  if (!child || child.exitCode !== null) return true;
  const exited = new Promise((resolve) => child.once('exit', () => resolve(true)));
  try { child.kill('SIGTERM'); } catch { /* ignore */ }
  let done = await Promise.race([exited, sleep(3000).then(() => false)]);
  if (!done && child.exitCode === null) {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
    done = await Promise.race([exited, sleep(1200).then(() => false)]);
  }
  return done || child.exitCode !== null || child.killed;
}

function parseSse(text) {
  const events = [];
  let event = '';
  for (const rawLine of String(text || '').split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (!line) continue;
    if (line.startsWith('event:')) { event = line.slice(6).trim(); continue; }
    if (line.startsWith('data:')) {
      let data = null;
      try { data = JSON.parse(line.slice(5).trim()); } catch { data = null; }
      events.push({ event: event || 'message', data });
      event = '';
    }
  }
  return events;
}
async function chatSse(port, sn, apiKey, query, extra = {}) {
  const started = Date.now();
  const res = await fetch(`http://127.0.0.1:${port}/robot/v1/devices/${encodeURIComponent(sn)}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, Accept: 'text/event-stream' },
    body: JSON.stringify({ query, stream: true, ...extra }),
    signal: AbortSignal.timeout(30000),
  });
  const ct = String(res.headers.get('content-type') || '');
  if (!ct.includes('text/event-stream')) {
    const text = await res.text();
    return { status: res.status, contentType: ct, deltas: [], events: [], done: null, raw: text, started, ended: Date.now() };
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder('utf-8');
  let buf = '';
  let event = '';
  const deltas = [];
  const events = [];
  let done = null;
  let ended = 0;
  while (true) {
    const { value, done: streamDone } = await reader.read();
    if (streamDone) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      const line = raw.replace(/\r$/, '');
      if (!line) continue;
      if (line.startsWith('event:')) { event = line.slice(6).trim(); continue; }
      if (line.startsWith('data:')) {
        let data = null;
        try { data = JSON.parse(line.slice(5).trim()); } catch { data = null; }
        const at = Date.now() - started;
        events.push({ event: event || 'message', at, data });
        if (event === 'delta' && data && typeof data.text === 'string') deltas.push({ at, text: data.text });
        if (event === 'done') { done = { at, data }; ended = at; }
        event = '';
      }
    }
  }
  return { status: res.status, contentType: ct, deltas, events, done, ended: ended || (Date.now() - started), started, raw: '' };
}

let llmStub = null, hub = null, server = null, stubHub = null, server2 = null;
let tmpDir = '';
const llmRequests = [];
let stubHubState = { streamAttempts: 0, nonStream: 0, mode: 'fail-stream' };

try {
  // 1) Stub OpenAI-compatible streaming LLM
  llmStub = await startHttp(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (!u.pathname.endsWith('/chat/completions') || req.method !== 'POST') { jsonResponse(res, 404, { error: 'not found' }); return; }
    const body = await readReqBody(req);
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user') || { content: '' };
    const query = String(lastUser.content || '');
    const hasToolResult = msgs.some((m) => m.role === 'tool');
    const toolNames = (body.tools || []).map((t) => t.function && t.function.name).filter(Boolean);
    llmRequests.push({ at: Date.now(), query, toolNames, hasToolResult, messageCount: msgs.length, messages: JSON.parse(JSON.stringify(msgs)) });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const writeData = (obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { /* ignore */ } };
    const delta = (text) => writeData({ choices: [{ delta: { content: text } }] });
    const finish = () => { try { res.end('data: [DONE]\n\n'); } catch { /* ignore */ } };
    try {
      if (query.includes('工具测试')) {
        if (!hasToolResult && toolNames.includes('service_hours')) {
          await sleep(30);
          delta('我先查一下');
          await sleep(50);
          writeData({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_stub_1', type: 'function', function: { name: 'service_hours', arguments: '{}' } }] } }] });
          finish();
          return;
        }
        await sleep(60);
        delta('服务站工作日九点到十七点。');
        await sleep(180);
        delta('中午也可以办理。');
        finish();
        return;
      }
      if (query.includes('长回答测试')) {
        await sleep(20);
        delta('老班长，您带身份证和退役证到服务站办理社保接续就行。');
        await sleep(30);
        delta('第一步先到退役军人事务部门报到。');
        await sleep(30);
        delta('第二步再办养老和医保转移。');
        await sleep(30);
        delta('第三步去银行激活社保卡。');
        await sleep(30);
        delta('最后记得带齐复印件。');
        finish();
        return;
      }
      if (query.includes('详细回答测试') || query.includes('优待证怎么办理')) {
        await sleep(20);
        delta('老班长，优待证要本人申请。');
        await sleep(30);
        delta('①对象包括退役军人和三属。');
        await sleep(30);
        delta('材料要带身份证、退役证、户口本和一寸照片。');
        await sleep(30);
        delta('到户籍地或常住地服务站申请，也可线上办理。');
        await sleep(30);
        delta('流程是申请、初审、审核、制证和发放。');
        await sleep(30);
        delta('初审通过后30个工作日左右制证，首次申领免费。');
        finish();
        return;
      }
      if (query.includes('历史记录') || query.includes('自定义历史')) {
        const tag = query.includes('甲') ? '甲' : query.includes('乙') ? '乙' : query.includes('丙') ? '丙' : query.includes('A') ? 'A' : query.includes('B') ? 'B' : 'X';
        await sleep(30);
        delta(`历史回复${tag}已经生成。`);
        finish();
        return;
      }
      if (query.includes('慢流式')) {
        await sleep(80);
        delta('第一句很快出来。');
        await sleep(500);
        delta('第二句稍后到达。');
        finish();
        return;
      }
      await sleep(80);
      delta('你好，这里是云班长。');
      await sleep(220);
      delta('社保可以到服务站办理。');
      await sleep(220);
      delta('请带好身份证和退役证。');
      finish();
    } catch { try { res.end(); } catch { /* ignore */ } }
  });

  // 2) Isolated Hub with stub LLM provider
  const hubPort = await freePort();
  const serverPort = await freePort();
  const hubToken = 'stream-test-hub-token';
  const sn = 'STREAMTESTSN1';
  const admin = { username: 'admin', password: 'StreamTest@2026' };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-chat-stream-'));
  const hubDataDir = path.join(tmpDir, 'hubdata');
  const hubCfgPath = path.join(tmpDir, 'hub.config.json');
  const srvCfgPath = path.join(tmpDir, 'server.config.json');
  fs.writeFileSync(srvCfgPath, JSON.stringify({
    host: '127.0.0.1', port: serverPort,
    hubUrl: `http://127.0.0.1:${hubPort}`, hubToken,
    aicontrolUrl: `http://127.0.0.1:${serverPort}`, controlMode: 'companion',
    companionPort: 1, companionToken: '', sessionTtlHours: 1, admin,
    robots: [{ sn, name: '流式测试设备', ip: '127.0.0.1', sdkPort: 1 }],
  }, null, 2), 'utf8');
  fs.writeFileSync(hubCfgPath, JSON.stringify({
    host: '127.0.0.1', port: hubPort, token: hubToken,
    adminUrl: 'http://127.0.0.1:1', mediaBase: '',
    robots: [{ sn, name: '流式测试设备', ip: '127.0.0.1', sdkPort: 1 }],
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
  const hubLogs = [], srvLogs = [];
  hub = spawn(process.execPath, [path.join(root, 'hub', 'index.js')], {
    cwd: root,
    env: { ...process.env, HUB_DATA_DIR: hubDataDir, HUB_CONFIG_FILE: hubCfgPath, WC_CONFIG_FILE: srvCfgPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  hub.stdout.on('data', (c) => { hubLogs.push(String(c)); if (hubLogs.length > 200) hubLogs.shift(); });
  hub.stderr.on('data', (c) => { hubLogs.push(String(c)); if (hubLogs.length > 200) hubLogs.shift(); });
  await waitHttp(`http://127.0.0.1:${hubPort}/health`, hub, hubLogs, (d) => d.ok === true);
  server = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: {
      ...process.env, WC_DATA_DIR: path.join(tmpDir, 'serverdata'), WC_CONFIG_FILE: srvCfgPath,
      WC_DISABLE_HUB_SYNC: '1', WC_DISABLE_AICONTROL_SYNC: '1',
      WC_PORT: String(serverPort), WC_HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (c) => { srvLogs.push(String(c)); if (srvLogs.length > 200) srvLogs.shift(); });
  server.stderr.on('data', (c) => { srvLogs.push(String(c)); if (srvLogs.length > 200) srvLogs.shift(); });
  await waitHttp(`http://127.0.0.1:${serverPort}/api/health`, server, srvLogs, (d) => d.ok === true);
  const adminAuth = await loginAdmin(serverPort, admin);
  const keyResp = await api(serverPort, 'POST', '/api/api-keys', { name: 'stream-test-key', scopes: ['devices:read', 'turns:write'] }, adminAuth);
  expect(keyResp.status === 200 && keyResp.data && keyResp.data.secret, `api key create=${keyResp.status}`);
  const apiKey = keyResp.data.secret;

  // Push deterministic snapshot to Hub
  const snapshot = {
    version: 1001,
    devices: [{
      sn, name: '流式测试设备',
      persona: { name: '云班长', systemPrompt: '你是云班长，回答简洁可靠。', voice: 'stub', speechRate: 1, volume: 0.6 },
      scene: { code: 'hall', name: '服务站大厅', flags: { knowledge: false }, vision: {} },
      memories: [],
    }],
    kb: [], phrases: [], workflows: [],
    skills: [{
      code: 'service_hours', name: '服务时间', type: 'builtin', expose: true, enabled: true,
      description: '查询服务站服务时间', inputSchema: { type: 'object', properties: {} },
      config: { text: '服务站工作日 9:00-17:00 受理业务。' },
    }],
    actions: [],
  };
  const cfgPush = await fetch(`http://127.0.0.1:${hubPort}/config`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-token': hubToken }, body: JSON.stringify(snapshot),
  });
  expect(cfgPush.status === 200, `hub config push status=${cfgPush.status}`);
  report.isolated = { hubPort, serverPort, llmPort: llmStub.port, dataDir: path.basename(tmpDir) };
  report.checks.setup = true;

  // 3) Ordinary streaming: multiple deltas, early first delta, done timing
  const reqStartLen = llmRequests.length;
  const ordinary = await chatSse(serverPort, sn, apiKey, '普通流式测试');
  expect(ordinary.status === 200 && ordinary.deltas.length >= 2 && ordinary.done, `ordinary stream status=${ordinary.status} deltas=${ordinary.deltas.length}`);
  const ordinaryText = ordinary.deltas.map((d) => d.text).join('');
  expect(ordinaryText === '这里是云班长。社保可以到服务站办理。请带好身份证和退役证。', `ordinary text=${ordinaryText}`);
  expect(ordinary.deltas[0].at < ordinary.ended - 200, `ordinary first delta ${ordinary.deltas[0].at} vs done ${ordinary.ended}`);
  const ot = ordinary.done.data && ordinary.done.data.timing;
  expect(ot && Number.isFinite(ot.ttftMs) && Number.isFinite(ot.firstSentenceMs) && Number.isFinite(ot.totalMs) && ot.toolRounds === 0 && ot.provider === 'stub' && !!ot.model, `ordinary timing=${JSON.stringify(ot)}`);
  expect(ot.mode === 'concise' && ot.detailed === false && ot.concise === true, `ordinary mode timing=${JSON.stringify(ot)}`);
  expect(ot.firstSentenceMs <= ot.totalMs && ot.totalMs >= 300, `ordinary timing order=${JSON.stringify(ot)}`);
  expect(ordinary.done.data.reply === ordinaryText, 'ordinary done reply equals deltas');
  report.details.ordinaryStream = {
    deltas: ordinary.deltas.map((d) => ({ at: d.at, text: d.text })),
    doneAt: ordinary.ended, timing: ot, doneFields: Object.keys(ordinary.done.data || {}),
  };
  report.checks.trueSentenceStreaming = true;

  // 3b) Concise guard post-process: strip leading address, cap 3 sentences / 80 chars, no leak
  const guarded = await chatSse(serverPort, sn, apiKey, '长回答测试');
  expect(guarded.status === 200 && guarded.done && guarded.deltas.length === 3, `guard stream status=${guarded.status} deltas=${guarded.deltas.length}`);
  const guardText = guarded.deltas.map((d) => d.text).join('');
  expect(!/^老班长/.test(guardText) && guardText.includes('身份证') && guardText.includes('社保') && !guardText.includes('第三步') && !guardText.includes('最后记得'), `guard text=${guardText}`);
  expect(guardText.length <= 80, `guard chars=${guardText.length}`);
  const guardSentences = guardText.replace(/[。！？!?；;]/g, '。').split('。').filter((x) => x.trim()).length;
  expect(guardSentences <= 3, `guard sentences=${guardSentences}`);
  expect(guarded.done.data.reply === guardText, `guard done reply=${guarded.done.data.reply}`);
  report.details.conciseGuard = { deltas: guarded.deltas.map((d) => d.text), reply: guardText, chars: guardText.length, sentences: guardSentences, timing: guarded.done.data.timing };
  report.checks.conciseGuardCapsReply = true;

  // 3c) Detailed adaptive mode: preserve 6 sentences / full points, strip address and list marker, timing.mode=detailed
  const detailed = await chatSse(serverPort, sn, apiKey, '优待证怎么办理');
  expect(detailed.status === 200 && detailed.done && detailed.deltas.length === 6, `detailed stream status=${detailed.status} deltas=${detailed.deltas.length}`);
  const detailedText = detailed.deltas.map((d) => d.text).join('');
  expect(detailedText === '优待证要本人申请。对象包括退役军人和三属。材料要带身份证、退役证、户口本和一寸照片。到户籍地或常住地服务站申请，也可线上办理。流程是申请、初审、审核、制证和发放。初审通过后30个工作日左右制证，首次申领免费。', `detailed text=${detailedText}`);
  expect(!detailedText.includes('老班长') && !/[①-⑳]/.test(detailedText) && detailedText.length <= 450, 'detailed text cleaned/within limit');
  const dt = detailed.done.data && detailed.done.data.timing;
  expect(dt && dt.mode === 'detailed' && dt.detailed === true && dt.concise === false && dt.conciseGuard && dt.conciseGuard.maxSentences === 8 && dt.conciseGuard.maxChars === 450 && dt.conciseGuard.truncated === false, `detailed timing=${JSON.stringify(dt)}`);
  expect(detailed.done.data.reply === detailedText, 'detailed done reply equals deltas');
  const detailedReq = [...llmRequests].reverse().find((r) => r.query === '优待证怎么办理');
  expect(detailedReq && String(detailedReq.messages[0].content).includes('详细咨询模式') && String(detailedReq.messages[0].content).includes('450 字'), 'detailed prompt mode present');
  report.details.detailedMode = { deltas: detailed.deltas.map((d) => d.text), reply: detailedText, chars: detailedText.length, timing: dt };
  report.checks.detailedAdaptiveMode = true;

  // 4) Non-stream compatibility (robot-compat JSON + Hub /turn timing)
  const nonStream = await api(serverPort, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/chat`, { query: '普通非流式', stream: false }, { apiKey });
  expect(nonStream.status === 200 && nonStream.data && nonStream.data.ok === true && nonStream.data.data && nonStream.data.data.content === '这里是云班长。社保可以到服务站办理。请带好身份证和退役证。', `non-stream=${nonStream.status} ${JSON.stringify(nonStream.data)}`);
  const hubNonStreamRaw = await fetch(`http://127.0.0.1:${hubPort}/devices/${encodeURIComponent(sn)}/turn`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-token': hubToken },
    body: JSON.stringify({ text: '普通非流式Hub', speak: false, historyKey: 'nonstream-hk' }),
  });
  const hubNonStream = await hubNonStreamRaw.json();
  expect(hubNonStreamRaw.status === 200 && hubNonStream.reply === '这里是云班长。社保可以到服务站办理。请带好身份证和退役证。' && hubNonStream.timing && hubNonStream.timing.ttftMs >= 0 && hubNonStream.timing.provider === 'stub' && hubNonStream.metrics && Number.isFinite(hubNonStream.metrics.totalMs), `hub non-stream timing=${JSON.stringify(hubNonStream.timing || hubNonStream).slice(0, 300)}`);
  report.details.nonStream = { robotCompat: nonStream.data, hubTiming: hubNonStream.timing, hubMetrics: hubNonStream.metrics };
  report.checks.nonStreamCompatible = true;

  // 5) Tool-call round: no premature preamble delta, final answer streams, timing toolRounds=1
  const toolReqStart = llmRequests.length;
  const toolStream = await chatSse(serverPort, sn, apiKey, '工具测试 服务时间');
  expect(toolStream.status === 200 && toolStream.deltas.length >= 1 && toolStream.done, `tool stream status=${toolStream.status} deltas=${toolStream.deltas.length}`);
  const toolText = toolStream.deltas.map((d) => d.text).join('');
  expect(!toolText.includes('我先查一下'), `tool preamble leaked: ${toolText}`);
  expect(toolText === '服务站工作日九点到十七点。中午也可以办理。', `tool final text=${toolText}`);
  const tt = toolStream.done.data && toolStream.done.data.timing;
  expect(tt && tt.toolRounds === 1 && Number.isFinite(tt.skillMs) && tt.skillMs >= 0 && Number.isFinite(tt.llmCalls) && tt.llmCalls >= 2 && Number.isFinite(tt.ttftMs) && Number.isFinite(tt.firstSentenceMs), `tool timing=${JSON.stringify(tt)}`);
  const toolReqs = llmRequests.slice(toolReqStart);
  expect(toolReqs.length >= 2 && toolReqs[0].toolNames.includes('service_hours') && toolReqs.some((r) => r.hasToolResult), `tool llm requests=${JSON.stringify(toolReqs.map((r) => ({ toolNames: r.toolNames, hasToolResult: r.hasToolResult, query: r.query })))}`);
  report.details.toolStream = {
    deltas: toolStream.deltas.map((d) => ({ at: d.at, text: d.text })),
    doneAt: toolStream.ended, timing: tt,
    llmRequests: toolReqs.map((r) => ({ toolNames: r.toolNames, hasToolResult: r.hasToolResult, messageCount: r.messageCount })),
  };
  report.checks.toolRoundStreamingNoLeak = true;

  // 6) History reset: second turn sees prior context; reset clears; next turn sees no prior context
  const histReqStart = llmRequests.length;
  const h1 = await chatSse(serverPort, sn, apiKey, '历史记录甲');
  expect(h1.status === 200 && h1.done, `hist turn1=${h1.status}`);
  const h2 = await chatSse(serverPort, sn, apiKey, '历史记录乙');
  expect(h2.status === 200 && h2.done, `hist turn2=${h2.status}`);
  const histReqs = llmRequests.slice(histReqStart);
  expect(histReqs.length >= 2 && JSON.stringify(histReqs[1].messages).includes('历史记录甲') && JSON.stringify(histReqs[1].messages).includes('历史回复甲'), 'history present before reset');
  const resetAnon = await api(serverPort, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/chat/reset`, {});
  expect(resetAnon.status === 401, `reset anon=${resetAnon.status}`);
  const reset = await api(serverPort, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/chat/reset`, {}, { apiKey });
  expect(reset.status === 200 && reset.data && reset.data.ok === true && reset.data.data && reset.data.data.cleared >= 2, `reset=${reset.status} ${JSON.stringify(reset.data)}`);
  const h3ReqStart = llmRequests.length;
  const h3 = await chatSse(serverPort, sn, apiKey, '历史记录丙');
  expect(h3.status === 200 && h3.done, `hist turn3=${h3.status}`);
  const h3Req = llmRequests[h3ReqStart];
  const h3Msgs = JSON.stringify(h3Req && h3Req.messages || []);
  expect(h3Req && !h3Msgs.includes('历史记录甲') && !h3Msgs.includes('历史记录乙') && !h3Msgs.includes('历史回复甲') && !h3Msgs.includes('历史回复乙'), `history still present after reset: ${h3Msgs.slice(0, 500)}`);
  // custom historyKey reset
  const c1 = await chatSse(serverPort, sn, apiKey, '自定义历史A', { historyKey: 'custom-history-key' });
  expect(c1.status === 200 && c1.done, 'custom hist turn1');
  const cReset = await api(serverPort, 'POST', `/robot/v1/devices/${encodeURIComponent(sn)}/chat/reset`, { historyKey: 'custom-history-key' }, { apiKey });
  expect(cReset.status === 200 && cReset.data && cReset.data.ok === true, `custom reset=${cReset.status} ${JSON.stringify(cReset.data)}`);
  const cReqStart = llmRequests.length;
  const c2 = await chatSse(serverPort, sn, apiKey, '自定义历史B', { historyKey: 'custom-history-key' });
  expect(c2.status === 200 && c2.done, 'custom hist turn2');
  const cMsgs = JSON.stringify((llmRequests[cReqStart] || {}).messages || []);
  expect(!cMsgs.includes('自定义历史A') && !cMsgs.includes('历史回复A'), 'custom historyKey not cleared');
  report.details.historyReset = {
    turn2HadHistory: true,
    reset: { status: reset.status, body: reset.data },
    turn3Messages: (h3Req && h3Req.messages || []).map((m) => ({ role: m.role, content: String(m.content || '').slice(0, 80) })),
    customReset: { status: cReset.status, body: cReset.data, clearedFromNext: !cMsgs.includes('自定义历史A') },
  };
  report.checks.historyReset = true;

  // 7) Fallback: upstream stream fails -> old /turn single delta; old Hub JSON -> single delta
  const stubHubPort = await freePort();
  const server2Port = await freePort();
  stubHub = await startHttp(async (req, res) => {
    const u = new URL(req.url, 'http://local');
    if (/^\/devices\/[^/]+\/turn$/.test(u.pathname) && req.method === 'POST') {
      const body = await readReqBody(req);
      if (body.stream) {
        stubHubState.streamAttempts += 1;
        if (stubHubState.mode === 'old-json') {
          jsonResponse(res, 200, { ok: true, reply: '旧Hub完整回复。', model: 'old-hub', provider: 'old', sources: [], timing: { ttftMs: 5, firstSentenceMs: 9, totalMs: 12, toolRounds: 0, provider: 'old', model: 'old-hub', mode: 'detailed', detailed: true, concise: false, route: 'llm' } });
          return;
        }
        jsonResponse(res, 500, { ok: false, error: 'stream unsupported' });
        return;
      }
      stubHubState.nonStream += 1;
      jsonResponse(res, 200, { ok: true, reply: '回退单条回复。', model: 'fallback-model', provider: 'fallback-provider', sources: [], timing: { ttftMs: 11, firstSentenceMs: 22, totalMs: 33, toolRounds: 0, provider: 'fallback-provider', model: 'fallback-model', mode: 'concise', detailed: false, concise: true, route: 'llm' } });
      return;
    }
    jsonResponse(res, 404, { ok: false, error: 'not found' });
  });
  const cfg2Path = path.join(tmpDir, 'server2.config.json');
  const cfg2 = {
    host: '127.0.0.1', port: server2Port,
    hubUrl: `http://127.0.0.1:${stubHub.port}`, hubToken: 'fallback-hub-token',
    aicontrolUrl: `http://127.0.0.1:${server2Port}`, controlMode: 'companion',
    companionPort: 1, companionToken: '', sessionTtlHours: 1, admin,
    robots: [{ sn, name: '回退测试设备', ip: '127.0.0.1', sdkPort: 1 }],
  };
  fs.writeFileSync(cfg2Path, JSON.stringify(cfg2, null, 2), 'utf8');
  const srv2Logs = [];
  server2 = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env: {
      ...process.env, WC_DATA_DIR: path.join(tmpDir, 'server2data'), WC_CONFIG_FILE: cfg2Path,
      WC_DISABLE_HUB_SYNC: '1', WC_DISABLE_AICONTROL_SYNC: '1',
      WC_PORT: String(server2Port), WC_HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server2.stdout.on('data', (c) => { srv2Logs.push(String(c)); if (srv2Logs.length > 100) srv2Logs.shift(); });
  server2.stderr.on('data', (c) => { srv2Logs.push(String(c)); if (srv2Logs.length > 100) srv2Logs.shift(); });
  await waitHttp(`http://127.0.0.1:${server2Port}/api/health`, server2, srv2Logs, (d) => d.ok === true);
  const adminAuth2 = await loginAdmin(server2Port, admin);
  const keyResp2 = await api(server2Port, 'POST', '/api/api-keys', { name: 'fallback-key', scopes: ['devices:read', 'turns:write'] }, adminAuth2);
  const apiKey2 = keyResp2.data.secret;

  const fb1 = await chatSse(server2Port, sn, apiKey2, '触发回退');
  expect(fb1.status === 200 && fb1.deltas.length === 1 && fb1.deltas[0].text === '回退单条回复。' && fb1.done && fb1.done.data && fb1.done.data.fallback === true, `fallback1 status=${fb1.status} ct=${fb1.contentType} raw=${fb1.raw} events=${JSON.stringify(fb1.events)}`);
  expect(fb1.done.data.timing && fb1.done.data.timing.ttftMs === 11 && fb1.done.data.timing.firstSentenceMs === 22 && fb1.done.data.timing.totalMs === 33 && fb1.done.data.timing.toolRounds === 0 && fb1.done.data.timing.mode === 'concise' && fb1.done.data.timing.concise === true && fb1.done.data.timing.detailed === false, `fallback1 timing=${JSON.stringify(fb1.done.data.timing)}`);
  expect(stubHubState.streamAttempts === 1 && stubHubState.nonStream === 1, `fallback hub calls=${JSON.stringify(stubHubState)}`);
  stubHubState.mode = 'old-json';
  const fb2 = await chatSse(server2Port, sn, apiKey2, '旧Hub兼容');
  expect(fb2.status === 200 && fb2.deltas.length === 1 && fb2.deltas[0].text === '旧Hub完整回复。' && fb2.done && fb2.done.data && fb2.done.data.fallback === true, `fallback2=${JSON.stringify(fb2.events)}`);
  expect(fb2.done.data.timing && fb2.done.data.timing.mode === 'detailed' && fb2.done.data.timing.detailed === true && fb2.done.data.timing.concise === false, `fallback2 mode timing=${JSON.stringify(fb2.done.data.timing)}`);
  expect(stubHubState.streamAttempts === 2 && stubHubState.nonStream === 1, `old-json hub calls=${JSON.stringify(stubHubState)}`);
  report.details.fallback = { failStream: { deltas: fb1.deltas, done: fb1.done.data }, oldHubJson: { deltas: fb2.deltas, done: fb2.done.data }, stubHubState };
  report.checks.fallbackSingleDelta = true;

  report.ok = Object.values(report.checks).every(Boolean);
  report.status = report.ok ? 'PASS' : 'FAIL';
} catch (e) {
  report.error = e.stack || e.message;
  report.ok = false;
  report.status = 'FAIL';
} finally {
  const stopped = {
    hub: await stopChild(hub),
    server: await stopChild(server),
    server2: await stopChild(server2),
  };
  await Promise.all([
    closeHttp(llmStub && llmStub.server),
    closeHttp(stubHub && stubHub.server),
  ]);
  let tempRemoved = false;
  try {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tempRemoved = !tmpDir || !fs.existsSync(tmpDir);
  } catch { tempRemoved = false; }
  report.cleanup = { ...stopped, stubsClosed: true, tempDirRemoved: tempRemoved, tempDir: tmpDir ? path.basename(tmpDir) : '' };
  if (Object.values(stopped).some((v) => !v) || !tempRemoved) { report.ok = false; report.status = 'FAIL'; }
}
const text = JSON.stringify(report, null, 2);
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT), text + '\n', 'utf8');
}
console.log(text);
if (!report.ok) process.exitCode = 1;
