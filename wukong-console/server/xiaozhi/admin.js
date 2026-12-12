'use strict';

const fs = require('fs');
const path = require('path');
const config = require('./config');
const log = require('./logger');
const runtime = require('./runtime');
const store = require('./store');
const conversations = require('./conversations');
const memory = require('./memory');
const knowledge = require('./knowledge');
const ttsCache = require('./tts-cache');
const { publicHost, publicEndpoint } = require('./ota');
const { wavFromPcm16, lanIPs } = require('./util');
const { clearCachedHistory } = require('./session');

const pkg = require('../../package.json');

const SSE_CLIENTS = new Set();

log.on('log', (entry) => {
  const line = `data: ${JSON.stringify(entry)}\n\n`;
  for (const res of SSE_CLIENTS) {
    try { res.write(line); } catch { /* ignore */ }
  }
});

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function authorized(req, cfg) {
  const token = cfg.admin.token;
  if (!token) return true;
  let supplied = req.headers['x-admin-token'] || '';
  if (!supplied) {
    try {
      supplied = new URL(req.url, 'http://local').searchParams.get('token') || '';
    } catch { /* ignore */ }
  }
  return supplied === token;
}

function queryOf(req) {
  try { return new URL(req.url, 'http://local').searchParams; } catch { return new URLSearchParams(); }
}

async function readJsonBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > (limit || 1024 * 1024)) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function providerStatus() {
  const cfg = config.get();
  return {
    mock: config.isMockMode(),
    llm: { model: cfg.llm.model, baseUrl: cfg.llm.baseUrl, keySet: !!cfg.llm.apiKey },
    asr: { model: cfg.asr.model, keySet: !!cfg.asr.apiKey },
    tts: { model: cfg.tts.model, voice: cfg.tts.voice, keySet: !!cfg.tts.apiKey },
    chat: {
      provider: cfg.chat.provider,
      profile: cfg.chat.cloud.profileCode,
      keySet: !!cfg.chat.cloud.apiKey,
      actionPlanner: !!cfg.chat.cloud.actionPlanner,
    },
  };
}

function deviceState(d) {
  const s = runtime.getSession(d.mac);
  return { ...d, online: !!s, session: s ? s.describe() : null };
}

function state() {
  const cfg = config.get();
  return {
    now: Date.now(),
    version: pkg.version,
    lanIps: lanIPs(),
    publicHost: publicHost(),
    ports: {
      http: cfg.server.httpPort,
      mqtt: cfg.server.mqttPort,
      udp: cfg.server.udpPort,
    },
    mock: config.isMockMode(),
    sessions: runtime.listSessions(),
    devices: store.listDevices().map(deviceState),
    stats: store.getStats(),
    metrics: conversations.summary(),
    recentTurns: conversations.recent(6),
    knowledge: knowledge.stats(),
    ttsCache: ttsCache.describe(),
    providers: providerStatus(),
  };
}

function buildChatMessages(text, hits) {
  const cfg = config.get();
  const parts = [cfg.prompt];
  const kb = knowledge.buildPrompt(hits, cfg.knowledge.maxInjectChars);
  if (kb) parts.push(kb);
  return [
    { role: 'system', content: parts.join('\n\n') },
    { role: 'user', content: text || '你好' },
  ];
}

async function testChat(text, mac) {
  const providers = runtime.getProviders();
  const cfg = config.get();
  const session = mac ? runtime.getSession(mac) : null;
  const started = Date.now();
  let hits = [];
  let cloudSources = [];
  let meta = null;
  let messages;
  if (providers.cloud) {
    const sys = session ? session.systemPrompt([]) : cfg.prompt;
    messages = [{ role: 'system', content: sys }, { role: 'user', content: text || '你好' }];
  } else {
    if (cfg.knowledge.enabled && text) hits = knowledge.search(text, cfg.knowledge.topK);
    const sys = session ? session.systemPrompt(hits) : buildChatMessages(text, hits)[0].content;
    messages = [{ role: 'system', content: sys }, { role: 'user', content: text || '你好' }];
  }
  let reply = '';
  let error = '';
  for await (const ev of providers.llm.streamChat(messages, {
    onMeta: (m) => { meta = { ...(meta || {}), ...m }; },
    onSources: (s) => { cloudSources = s; },
  })) {
    if (ev.type === 'delta') reply += ev.text;
    else if (ev.type === 'error') error = ev.error;
    else if (ev.type === 'done') reply = reply || ev.content;
  }
  return {
    reply,
    error,
    latencyMs: Date.now() - started,
    model: providers.cloud ? ((meta && meta.model) || 'cloud') : cfg.llm.model,
    mock: providers.mock,
    cloud: !!providers.cloud,
    profile: meta && meta.profile,
    sources: providers.cloud
      ? cloudSources.map((s) => ({ title: s.title, score: s.score }))
      : hits.map((h) => ({ title: h.title, score: h.score })),
  };
}

async function testProviders() {
  const providers = runtime.getProviders();
  const results = {};
  const t0 = Date.now();
  try {
    const chat = await testChat('请用一句话回复：在线。');
    results.llm = { ok: !chat.error && !!chat.reply, latencyMs: chat.latencyMs, detail: chat.error || chat.reply.slice(0, 80) };
  } catch (e) {
    results.llm = { ok: false, error: e.message, latencyMs: Date.now() - t0 };
  }

  const t1 = Date.now();
  try {
    const audio = await providers.tts.synthesize('服务测试一二三。', {});
    results.tts = { ok: true, latencyMs: audio.latencyMs, bytes: audio.bytes, sampleRate: audio.sampleRate, cached: !!audio.cached };
  } catch (e) {
    results.tts = { ok: false, error: e.message, latencyMs: Date.now() - t1 };
  }

  const t2 = Date.now();
  try {
    const tone = Buffer.alloc(16000 * 2 * 0.6);
    for (let i = 0; i < 16000 * 0.6; i++) {
      tone.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / 16000) * 1000), i * 2);
    }
    const asr = await providers.asr.transcribe(wavFromPcm16(tone, 16000));
    results.asr = { ok: !asr.error, latencyMs: asr.latencyMs, error: asr.error || '', text: (asr.text || '').slice(0, 60) };
  } catch (e) {
    results.asr = { ok: false, error: e.message, latencyMs: Date.now() - t2 };
  }
  return results;
}

async function handle(req, res, pathname) {
  const cfg = config.get();
  const query = queryOf(req);
  if (pathname === '/admin/api/logs') return handleLogStream(req, res, cfg);
  if (!authorized(req, cfg)) {
    json(res, 401, { error: 'unauthorized' });
    return;
  }

  if (pathname === '/admin/api/state' && req.method === 'GET') {
    json(res, 200, state());
    return;
  }

  if (pathname === '/admin/api/config' && req.method === 'GET') {
    json(res, 200, config.masked(cfg));
    return;
  }
  if (pathname === '/admin/api/config' && req.method === 'POST') {
    let patch;
    try { patch = await readJsonBody(req); } catch (e) {
      json(res, 400, { error: e.message });
      return;
    }
    config.applyApiKeyUpdates(patch);
    const next = config.update(patch);
    runtime.reloadProviders();
    log.info(`配置已更新（模型 ${next.llm.model}，音色 ${next.tts.voice}）`);
    json(res, 200, { ok: true, config: config.masked(next) });
    return;
  }

  if (pathname === '/admin/api/test-chat' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); } catch { body = {}; }
    try {
      json(res, 200, await testChat(body.text, body.mac));
    } catch (e) {
      json(res, 500, { error: e.message });
    }
    return;
  }
  if (pathname === '/admin/api/test-providers' && req.method === 'POST') {
    try {
      json(res, 200, await testProviders());
    } catch (e) {
      json(res, 500, { error: e.message });
    }
    return;
  }
  if (pathname === '/admin/api/test-tts' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); } catch { body = {}; }
    const providers = runtime.getProviders();
    try {
      const audio = await providers.tts.synthesize(body.text || '你好，我是云班长。', { voice: body.voice });
      const wav = wavFromPcm16(audio.pcm, audio.sampleRate || 24000);
      res.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Length': wav.length,
        'Cache-Control': 'no-store',
        'X-Latency-Ms': String(audio.latencyMs),
      });
      res.end(wav);
    } catch (e) {
      json(res, 502, { error: e.message });
    }
    return;
  }
  if (pathname === '/admin/api/test-asr' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req, 8 * 1024 * 1024); } catch { body = {}; }
    try {
      const wav = Buffer.from(body.wavBase64 || '', 'base64');
      if (!wav.length) { json(res, 400, { error: 'wavBase64 为空' }); return; }
      const out = await runtime.getProviders().asr.transcribe(wav);
      json(res, 200, out);
    } catch (e) {
      json(res, 502, { error: e.message });
    }
    return;
  }

  if (pathname === '/admin/api/history' && req.method === 'GET') {
    const limit = Math.min(200, Number(query.get('limit')) || 30);
    json(res, 200, { items: conversations.recent(limit, query.get('mac') || undefined) });
    return;
  }
  if (pathname === '/admin/api/conversations' && req.method === 'GET') {
    const limit = Math.min(200, Number(query.get('limit')) || 50);
    json(res, 200, { turns: conversations.recent(limit, query.get('mac') || undefined) });
    return;
  }
  if (pathname === '/admin/api/conversations' && req.method === 'DELETE') {
    const mac = query.get('mac');
    if (!mac) { json(res, 400, { error: '缺少 mac' }); return; }
    conversations.clear(mac);
    clearCachedHistory(mac);
    log.info(`已清空对话记录 ${mac}`);
    json(res, 200, { ok: true });
    return;
  }
  if (pathname === '/admin/api/conversations/export' && req.method === 'GET') {
    const mac = query.get('mac');
    if (!mac) { json(res, 400, { error: '缺少 mac' }); return; }
    const body = conversations.exportText(mac);
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Content-Disposition': `attachment; filename="${mac.replace(/[^0-9a-zA-Z.-]/g, '_')}.jsonl"`,
    });
    res.end(body);
    return;
  }

  if (pathname === '/admin/api/devices' && req.method === 'GET') {
    json(res, 200, { devices: store.listDevices().map(deviceState) });
    return;
  }
  if (pathname === '/admin/api/rename' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); } catch { body = {}; }
    const d = store.renameDevice(body.mac, body.name);
    json(res, d ? 200 : 400, d ? { ok: true, device: d } : { error: '设备不存在' });
    return;
  }
  if (pathname === '/admin/api/device' && req.method === 'DELETE') {
    const mac = query.get('mac');
    if (!mac) { json(res, 400, { error: '缺少 mac' }); return; }
    const s = runtime.getSession(mac);
    if (s) s.dispose('admin-delete');
    conversations.clear(mac);
    clearCachedHistory(mac);
    const ok = store.removeDevice(mac);
    log.info(`删除设备 ${mac} ${ok ? '成功' : '不存在'}`);
    json(res, ok ? 200 : 404, { ok });
    return;
  }
  if (pathname === '/admin/api/device' && req.method === 'GET') {
    const mac = query.get('mac');
    const d = store.device(mac, false);
    if (!d) { json(res, 404, { error: '设备不存在' }); return; }
    const s = runtime.getSession(mac);
    json(res, 200, {
      device: { ...d, settings: store.getSettings(mac) },
      settings: store.getSettings(mac),
      memories: memory.list(mac),
      turns: conversations.recent(20, mac),
      session: s ? s.describe() : null,
      tools: s ? s.mcp.tools.map((t) => ({
        name: t.name,
        originalName: t.originalName,
        description: t.description,
        inputSchema: t.inputSchema,
      })) : [],
    });
    return;
  }
  if (pathname === '/admin/api/device/settings' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); } catch { body = {}; }
    const settings = store.updateSettings(body.mac, body.settings || {});
    if (!settings) { json(res, 404, { error: '设备不存在' }); return; }
    const s = runtime.getSession(body.mac);
    if (s) s.applyDeviceSettings(settings);
    log.info(`设备设置已更新 ${body.mac} enabled=${settings.enabled}`);
    json(res, 200, { ok: true, settings });
    return;
  }
  if (pathname === '/admin/api/device/activation' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); } catch { body = {}; }
    if (!store.device(body.mac, false)) { json(res, 404, { error: '设备不存在' }); return; }
    const value = store.setActivated(body.mac, !!body.activated);
    log.info(`设备激活状态 ${body.mac} -> ${value}`);
    json(res, 200, { ok: true, activated: value });
    return;
  }

  if (pathname === '/admin/api/memories' && req.method === 'GET') {
    json(res, 200, { memories: memory.list(query.get('mac')) });
    return;
  }
  if (pathname === '/admin/api/memories' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); } catch { body = {}; }
    const item = memory.add(body.mac, body.text, 'admin');
    if (!item) { json(res, 400, { error: '内容为空或已存在' }); return; }
    json(res, 200, { ok: true, memory: item, memories: memory.list(body.mac) });
    return;
  }
  if (pathname === '/admin/api/memories' && req.method === 'DELETE') {
    let body;
    try { body = await readJsonBody(req); } catch { body = {}; }
    const ok = memory.remove(body.mac, body.id);
    json(res, ok ? 200 : 404, { ok, memories: memory.list(body.mac) });
    return;
  }
  if (pathname === '/admin/api/memories/clear' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); } catch { body = {}; }
    memory.clear(body.mac);
    json(res, 200, { ok: true });
    return;
  }

  if (pathname === '/admin/api/knowledge' && req.method === 'GET') {
    json(res, 200, { docs: knowledge.listDocs(), stats: knowledge.stats() });
    return;
  }
  if (pathname === '/admin/api/knowledge' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req, 2 * 1024 * 1024); } catch (e) {
      json(res, 400, { error: e.message });
      return;
    }
    try {
      const doc = knowledge.addDoc(body);
      log.info(`知识库新增《${doc.title}》${doc.chunkCount} 段`);
      json(res, 200, { ok: true, doc, stats: knowledge.stats() });
    } catch (e) {
      json(res, 400, { error: e.message });
    }
    return;
  }
  if (pathname === '/admin/api/knowledge' && req.method === 'DELETE') {
    let body;
    try { body = await readJsonBody(req); } catch { body = {}; }
    const ok = knowledge.removeDoc(body.id);
    log.info(`知识库删除 ${body.id} ${ok ? '成功' : '不存在'}`);
    json(res, ok ? 200 : 404, { ok, stats: knowledge.stats() });
    return;
  }
  if (pathname === '/admin/api/knowledge/search' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); } catch { body = {}; }
    const hits = knowledge.search(body.query || '', body.topK || 5);
    json(res, 200, { hits });
    return;
  }

  if (pathname === '/admin/api/say' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); } catch { body = {}; }
    const session = runtime.getSession(body.mac);
    if (!session) { json(res, 404, { error: '设备不在线' }); return; }
    try {
      await session.say(String(body.text || '').slice(0, 500));
      json(res, 200, { ok: true });
    } catch (e) {
      json(res, 500, { error: e.message });
    }
    return;
  }
  if (pathname === '/admin/api/tool-call' && req.method === 'POST') {
    let body;
    try { body = await readJsonBody(req); } catch { body = {}; }
    const session = runtime.getSession(body.mac);
    if (!session) { json(res, 404, { error: '设备不在线' }); return; }
    const tool = session.mcp.tools.find((t) => t.name === body.name || t.originalName === body.name);
    if (!tool) { json(res, 404, { error: '设备没有这个工具或尚未就绪' }); return; }
    let args = body.arguments;
    if (typeof args === 'string') {
      try { args = args.trim() ? JSON.parse(args) : {}; } catch {
        json(res, 400, { error: '参数不是合法 JSON' });
        return;
      }
    }
    const started = Date.now();
    try {
      const result = await session.mcp.callTool(tool.originalName, args || {}, 20000);
      json(res, 200, { ok: true, result, latencyMs: Date.now() - started });
    } catch (e) {
      json(res, 502, { error: e.message, latencyMs: Date.now() - started });
    }
    return;
  }
  if (pathname === '/admin/api/tools' && req.method === 'GET') {
    const session = runtime.getSession(query.get('mac'));
    json(res, 200, {
      tools: session ? session.mcp.tools.map((t) => ({
        name: t.name,
        originalName: t.originalName,
        description: t.description,
        inputSchema: t.inputSchema,
      })) : [],
      ready: !!(session && session.mcp.ready),
    });
    return;
  }

  if (pathname === '/admin/api/tts-cache' && req.method === 'GET') {
    json(res, 200, ttsCache.describe());
    return;
  }
  if (pathname === '/admin/api/tts-cache' && req.method === 'DELETE') {
    ttsCache.clear();
    json(res, 200, { ok: true });
    return;
  }

  if (pathname === '/admin/api/firmware' && req.method === 'POST') {
    const name = path.basename(String(req.headers['x-filename'] || 'firmware.bin'));
    const version = String(req.headers['x-version'] || '').trim();
    if (!version) { json(res, 400, { error: '缺少 x-version 头' }); return; }
    const dir = path.join(config.DATA_DIR, 'firmware');
    fs.mkdirSync(dir, { recursive: true });
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) { json(res, 413, { error: '固件过大' }); return; }
      chunks.push(chunk);
    }
    fs.writeFileSync(path.join(dir, name), Buffer.concat(chunks));
    const url = `http://${publicEndpoint()}/firmware/${encodeURIComponent(name)}`;
    config.update({ ota: { firmwareVersion: version, firmwareUrl: url } });
    log.info(`固件已上传: ${name} v${version} -> ${url}`);
    json(res, 200, { ok: true, url, version });
    return;
  }

  json(res, 404, { error: 'not found' });
}

function handleLogStream(req, res, cfg) {
  if (!authorized(req, cfg)) {
    json(res, 401, { error: 'unauthorized' });
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  for (const entry of log.recent(120)) {
    res.write(`data: ${JSON.stringify(entry)}\n\n`);
  }
  SSE_CLIENTS.add(res);
  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { /* ignore */ }
  }, 20000);
  req.on('close', () => {
    clearInterval(heartbeat);
    SSE_CLIENTS.delete(res);
  });
}

function serveIndex(res) {
  const file = path.join(__dirname, '..', 'public', 'index.html');
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(500);
      res.end('admin ui missing');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
}

module.exports = {
  handle,
  serveIndex,
  state,
  readJsonBody,
  testChat,
};
