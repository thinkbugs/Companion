'use strict';

const http = require('http');
const config = require('./config');
const log = require('./logger');
const hub = require('./devices');
const media = require('./media');
const audio = require('./audio');
const kb = require('./kb');
const skills = require('./skills');
const workflows = require('./workflows');
const embedding = require('./embedding');
const discovery = require('./mini/discovery');
const { SdkError } = require('./mini/sdk');
const { OpenAiLlm } = require('./ai/llm');
const { DashScopeTts } = require('./ai/tts');
const llmRouter = require('./ai/llm-router');
const ttsRouter = require('./ai/tts-router');
const pkg = require('./package.json');

const cfg = config.get();

function json(res, code, data) {
  const body = JSON.stringify(data === undefined ? null : data);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function authorized(req) {
  const token = config.get().token;
  if (!token) return true;
  return String(req.headers['x-hub-token'] || '') === token;
}

function readRawBody(req, limit = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

async function testProvider(kind, index = 0) {
  if (kind === 'embedding') {
    const r = await embedding.probe();
    return { ...r, kind, index: 0, name: config.get().providers.embedding.name || 'embedding' };
  }
  if (kind === 'llm') {
    const list = llmRouter.providerList(config.get().providers.llm);
    const p = list[Number(index) || 0];
    if (!p) return { ok: false, kind, index, error: '未配置该提供商' };
    const llm = new OpenAiLlm(p);
    const t0 = Date.now();
    let reply = '';
    let error = '';
    for await (const ev of llm.streamChat([{ role: 'user', content: '请用一句话回复：在线。' }], {})) {
      if (ev.type === 'delta') reply += ev.text;
      else if (ev.type === 'error') error = ev.error;
      else if (ev.type === 'done' && !reply) reply = ev.content || '';
    }
    return { ok: !error && !!reply, kind, index: Number(index) || 0, name: p.name, latencyMs: Date.now() - t0, model: p.model, detail: (error || reply).slice(0, 120) };
  }
  if (kind === 'tts') {
    const list = ttsRouter.providerList(config.get().providers.tts);
    const p = list[Number(index) || 0];
    if (!p) return { ok: false, kind, index, error: '未配置该提供商' };
    const t0 = Date.now();
    try {
      const audio = await new DashScopeTts(p).synthesize('服务测试一二三。', {});
      return { ok: true, kind, index: Number(index) || 0, name: p.name, latencyMs: Date.now() - t0, bytes: audio.bytes, sampleRate: audio.sampleRate, voice: p.voice };
    } catch (e) {
      return { ok: false, kind, index: Number(index) || 0, name: p.name, latencyMs: Date.now() - t0, error: e.message };
    }
  }
  return { ok: false, kind, error: '仅支持 llm / tts / embedding' };
}

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://local'); } catch { res.writeHead(400); res.end(); return; }
  const pathname = url.pathname;
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'content-type,x-hub-token',
    });
    res.end();
    return;
  }
  if (pathname.startsWith('/media/')) { media.serve(req, res, pathname); return; }
  if (pathname.startsWith('/audio/')) { audio.serve(req, res, pathname); return; }
  if (pathname === '/test/echo') {
    try {
      const body = await readBody(req, 64 * 1024);
      json(res, 200, { ok: true, received: body, at: Date.now(), path: 'echo' });
    } catch (e) {
      json(res, 400, { ok: false, error: e.message });
    }
    return;
  }
  if (pathname === '/health') {
    const devices = hub.cachedList();
    json(res, 200, {
      ok: true, version: pkg.version,
      devices: devices.length,
      online: devices.filter((d) => d.online).length,
      sdkOnline: devices.filter((d) => d.sdkOnline).length,
      providers: {
        llm: { model: config.get().providers.llm.model, keySet: !!config.get().providers.llm.apiKey, backups: (config.get().providers.llm.backups || []).length },
        tts: { model: config.get().providers.tts.model, voice: config.get().providers.tts.voice, keySet: !!config.get().providers.tts.apiKey, backups: (config.get().providers.tts.backups || []).length },
        asr: { model: config.get().providers.asr.model, keySet: !!config.get().providers.asr.apiKey },
        embedding: embedding.status(),
      },
      skills: (hub.getSnapshot() || {}).skills ? (hub.getSnapshot().skills || []).length : 0,
      actions: (hub.getSnapshot() || {}).actions ? (hub.getSnapshot().actions || []).length : 0,
      mediaBase: config.get().mediaBase,
    });
    return;
  }
  if (!authorized(req)) { json(res, 401, { error: 'unauthorized' }); return; }

  try {
    if (pathname === '/tts' && req.method === 'POST') {
      const body = await readBody(req);
      const text = String(body.text || '').slice(0, 2000);
      if (!text) { json(res, 400, { ok: false, error: 'text 不能为空' }); return; }
      let voice = String(body.voice || '');
      try {
        const ai = require('./ai');
        const cfg = ai.deviceCfg(hub, String(body.sn || ''));
        voice = voice || (cfg.persona && cfg.persona.voice) || '';
      } catch { /* use provider voice */ }
      const t0 = Date.now();
      const audio = await ttsRouter.synthesize(text, { voice, format: 'mp3' });
      json(res, 200, {
        ok: true,
        audio: audio.audio.toString('base64'),
        format: audio.format,
        sampleRate: audio.sampleRate,
        bytes: audio.bytes,
        voice: audio.voice,
        provider: audio.provider,
        latencyMs: Date.now() - t0,
      });
      return;
    }
    if (pathname === '/asr' && req.method === 'POST') {
      try {
        const pcm = await readRawBody(req, 5 * 1024 * 1024);
        if (!pcm.length) { json(res, 400, { ok: false, error: 'PCM 数据为空' }); return; }
        const lang = String(url.searchParams.get('lang') || 'zh').slice(0, 16);
        const r = await require('./ai/asr').transcribe(pcm, { lang });
        json(res, 200, { ok: true, text: r.text, latency_ms: r.latencyMs });
      } catch (e) {
        json(res, 502, { ok: false, error: e.message });
      }
      return;
    }
    if (pathname === '/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('retry: 3000\n\n');
      hub.subscribe(res);
      const beat = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 20000);
      req.on('close', () => { clearInterval(beat); hub.unsubscribe(res); });
      return;
    }
    if (pathname === '/devices' && req.method === 'GET') {
      const force = url.searchParams.get('force') === '1';
      const devices = force ? await hub.list(true) : hub.cachedList();
      json(res, 200, { devices, hub: { version: pkg.version, mediaBase: config.get().mediaBase } });
      return;
    }
    const cmdMatch = pathname.match(/^\/devices\/([^/]+)\/command$/);
    if (cmdMatch && req.method === 'POST') {
      const sn = decodeURIComponent(cmdMatch[1]);
      const body = await readBody(req);
      const result = await hub.command(sn, body.type, body.payload || {});
      json(res, 200, result);
      return;
    }
    const histMatch = pathname.match(/^\/devices\/([^/]+)\/history$/);
    if (histMatch && (req.method === 'DELETE' || req.method === 'POST')) {
      const sn = decodeURIComponent(histMatch[1]);
      let body = {};
      try { body = await readBody(req); } catch { body = {}; }
      const historyKey = String(body.historyKey || url.searchParams.get('historyKey') || '').slice(0, 200);
      const out = hub.clearHistory(sn, historyKey);
      json(res, 200, { ok: true, sn, historyKey: out.historyKey, cleared: out.cleared });
      return;
    }
    const turnMatch = pathname.match(/^\/devices\/([^/]+)\/turn$/);
    if (turnMatch && req.method === 'POST') {
      const sn = decodeURIComponent(turnMatch[1]);
      const body = await readBody(req);
      const text = String(body.text || '').slice(0, 500);
      if (!text) { json(res, 400, { error: 'text 不能为空' }); return; }
      const common = { speak: body.speak !== false, personKey: body.personKey || '', historyKey: body.historyKey || '' };
      if (body.stream === true) {
        const streamStarted = Date.now();
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        let closed = false;
        const send = (event, data) => {
          if (closed) return;
          try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { closed = true; }
        };
        try {
          const result = await hub.turn(sn, text, Object.assign({}, common, {
            streaming: true,
            onSentence: (sentence) => { if (sentence) send('delta', { text: sentence }); },
          }));
          send('done', {
            ok: true, reply: result.reply, model: result.model, provider: result.provider,
            sources: result.sources || [], timing: result.timing || null,
            metrics: result.metrics || null, error: result.error || '',
          });
        } catch (e) {
          log.warn(`stream turn ${sn} failed: ${e.message}`);
          send('done', {
            ok: false, error: e.message,
            timing: { ttftMs: 0, firstSentenceMs: 0, totalMs: Date.now() - streamStarted, toolRounds: 0, provider: '', model: '' },
          });
        }
        if (!closed) { try { res.end(); } catch { /* ignore */ } }
        return;
      }
      const result = await hub.turn(sn, text, common);
      json(res, 200, result);
      return;
    }
    const speakMatch = pathname.match(/^\/devices\/([^/]+)\/speak$/);
    if (speakMatch && req.method === 'POST') {
      const sn = decodeURIComponent(speakMatch[1]);
      const body = await readBody(req);
      const result = await hub.speakText(sn, String(body.text || ''), {});
      json(res, 200, result);
      return;
    }
    if (pathname === '/config' && req.method === 'POST') {
      const snapshot = await readBody(req, 8 * 1024 * 1024);
      hub.setSnapshot(snapshot);
      embedding.ensureDocs(snapshot.kb || []).catch((e) => log.warn(`embedding 预热失败: ${e.message}`));
      log.info(`配置快照已更新 v${snapshot.version}（设备 ${(snapshot.devices || []).length}，资料 ${(snapshot.kb || []).length}，技能 ${(snapshot.skills || []).length}，编排 ${(snapshot.workflows || []).length}）`);
      json(res, 200, { ok: true, version: snapshot.version });
      return;
    }
    if (pathname === '/config' && req.method === 'GET') {
      json(res, 200, hub.getSnapshot() || {});
      return;
    }
    if (pathname === '/kb/search' && req.method === 'POST') {
      const body = await readBody(req);
      const snap = hub.getSnapshot() || {};
      const docs = (snap.kb || []).filter((d) => !d.expiresAt || d.expiresAt >= new Date().toISOString().slice(0, 10));
      const result = await kb.searchHybrid(docs, String(body.q || ''), Number(body.topK) || 5, {});
      json(res, 200, { ...result, embedding: embedding.status() });
      return;
    }
    if (pathname === '/actions' && req.method === 'GET') {
      const snap = hub.getSnapshot() || {};
      json(res, 200, { actions: snap.actions || [] });
      return;
    }
    if (pathname === '/skill/run' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body.code) { json(res, 400, { ok: false, error: 'code 不能为空' }); return; }
      const result = await skills.run(hub, String(body.deviceSn || ''), String(body.code), body.args || {}, {
        input: String(body.input || ''), personKey: String(body.personKey || ''),
      });
      json(res, 200, result);
      return;
    }
    if (pathname === '/workflow/run' && req.method === 'POST') {
      const body = await readBody(req);
      const snap = hub.getSnapshot() || {};
      const wf = (snap.workflows || []).find((w) => w.code === body.code);
      if (!wf) { json(res, 404, { ok: false, error: '编排不存在' }); return; }
      const result = await workflows.run(hub, String(body.deviceSn || ''), wf, String(body.text || ''), String(body.personKey || ''));
      json(res, 200, result);
      return;
    }
    if (pathname === '/settings' && req.method === 'GET') {
      const cached = hub.cachedList();
      json(res, 200, {
        ...config.masked(),
        devices: cached.length,
        online: cached.filter((d) => d.online).length,
        sdkOnline: cached.filter((d) => d.sdkOnline).length,
      });
      return;
    }
    if (pathname === '/settings' && req.method === 'POST') {
      const body = await readBody(req);
      if (body.providers) config.updateProviders(body.providers);
      if (body.robots) config.updateRobots(body.robots);
      if (body.routing) {
        const c = config.get();
        Object.assign(c.routing, body.routing);
        config.save();
      }
      if (body.skills) {
        const c = config.get();
        Object.assign(c.skills, body.skills);
        config.save();
      }
      if (body.cluster) {
        const c = config.get();
        Object.assign(c.cluster, body.cluster);
        config.save();
      }
      if (body.mediaBase) {
        const c = config.get();
        c.mediaBase = String(body.mediaBase).replace(/\/+$/, '');
        config.save();
      }
      json(res, 200, { ok: true, settings: config.masked() });
      return;
    }
    if (pathname === '/test-provider' && req.method === 'POST') {
      const body = await readBody(req);
      const result = await testProvider(String(body.kind || 'llm'), Number(body.index) || 0);
      json(res, 200, result);
      return;
    }
    if (pathname === '/discover' && req.method === 'POST') {
      const list = [];
      for (const robot of config.get().robots) {
        try {
          const found = await discovery.resolve(robot.ip);
          list.push({ sn: robot.sn, ip: robot.ip, serial: found.serial, port: found.port, target: found.target });
        } catch (e) {
          list.push({ sn: robot.sn, ip: robot.ip, error: e.message });
        }
      }
      json(res, 200, { robots: list });
      return;
    }
    json(res, 404, { error: 'not found' });
  } catch (e) {
    const code = e instanceof SdkError && e.code === 'sdk_offline' ? 409 : 502;
    log.warn(`请求失败 ${pathname}: ${e.message}`);
    json(res, code, {
      error: e.message,
      code: e.code || 'hub_error',
      hint: code === 409 ? '机器人在线但 SDK 控制服务未启动：请用 USB 连接后启动机器人 PC 助手/伴侣服务，或重启机器人进入编程模式。' : undefined,
    });
  }
});

async function pollLoop() {
  try {
    const devices = await hub.list(true);
    const alerts = [];
    const states = devices.map((d) => {
      if (!d.online) alerts.push({ sn: d.sn, type: 'device_offline', severity: 'high', message: `${d.name || d.sn} 离线：${d.statusText || '无法连接'}`, payload: { reason: 'offline' } });
      else if (typeof d.battery === 'number' && d.battery <= 20 && !d.charging) alerts.push({ sn: d.sn, type: 'low_battery', severity: 'medium', message: `${d.name || d.sn} 电量 ${d.battery}%`, payload: { battery: d.battery } });
      return d;
    });
    hub.ingest({ states, alerts });
  } catch (e) {
    log.warn(`轮询失败: ${e.message}`);
  }
}

server.listen(cfg.port, cfg.host, () => {
  console.log('');
  console.log(`  云班长数据面 Hub v${pkg.version}`);
  console.log('  ----------------------------------------');
  console.log(`  监听    : http://${cfg.host}:${cfg.port}`);
  console.log(`  媒体    : ${cfg.mediaBase}`);
  console.log(`  后台    : ${cfg.adminUrl}`);
  console.log(`  机器人  : ${cfg.robots.map((r) => `${r.sn}@${r.ip}`).join(', ')}`);
  console.log('');
  pollLoop();
  setInterval(pollLoop, 30000).unref();
  setInterval(() => media.cleanup(), 3600 * 1000).unref();
});

function shutdown() {
  try { server.closeAllConnections(); } catch { /* ignore */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (e) => log.error(`unhandledRejection: ${e && e.stack ? e.stack : e}`));
process.on('uncaughtException', (e) => log.error(`uncaughtException: ${e && e.stack ? e.stack : e}`));
