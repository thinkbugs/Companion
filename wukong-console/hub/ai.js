'use strict';

const config = require('./config');
const kb = require('./kb');
const skills = require('./skills');
const workflows = require('./workflows');
const media = require('./media');
const log = require('./logger');
const llmRouter = require('./ai/llm-router');
const ttsRouter = require('./ai/tts-router');

function deviceCfg(hub, sn) {
  const snap = hub.getSnapshot();
  const fromSnap = snap && Array.isArray(snap.devices) ? snap.devices.find((d) => d.sn === sn) : null;
  const fallback = {
    sn,
    name: sn,
    persona: {
      name: '云班长',
      systemPrompt: '你是“云班长”，面向退役军人的服务机器人。回答简洁、可靠，政策问题只依据资料，不编造；不确定时建议联系服务站工作人员。',
      voice: config.get().providers.tts.voice,
      speechRate: 1,
      volume: 0.6,
      greeting: '老班长您好，有什么可以帮您？',
      actionBindings: {},
    },
    scene: { code: 'station_hall', name: '服务站大厅', flags: {}, vision: {} },
    memories: [],
  };
  if (!fromSnap) return fallback;
  return {
    ...fallback,
    ...fromSnap,
    persona: { ...fallback.persona, ...(fromSnap.persona || {}) },
    scene: { ...fallback.scene, ...(fromSnap.scene || {}) },
    memories: Array.isArray(fromSnap.memories) ? fromSnap.memories : [],
  };
}

function phraseHit(hub, text) {
  const snap = hub.getSnapshot();
  const phrases = (snap && Array.isArray(snap.phrases)) ? snap.phrases : [];
  const lower = String(text || '').toLowerCase();
  for (const p of phrases) {
    const words = Array.isArray(p.keywords) ? p.keywords.filter(Boolean) : [];
    if (!words.length) continue;
    if (words.every((w) => lower.includes(String(w).toLowerCase()))) {
      return { reply: p.reply, category: p.category };
    }
  }
  return null;
}

function sanitizeForSpeech(text) {
  let s = String(text || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/[*_#>`~]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/!\[.*?\]\(.*?\)/g, '')
    .replace(/[①-⑳]/g, '')
    .replace(/\n{2,}/g, '。')
    .replace(/\n/g, '，')
    .replace(/[ \t]+/g, ' ')
    .trim();
  const parts = s.split(/(?<=[。！？!?])/).filter((x) => x.trim());
  s = parts.slice(0, 3).join('');
  if (s.length > 220) s = s.slice(0, 220);
  return s;
}

async function buildMessages(hub, sn, text, opts) {
  const cfg = deviceCfg(hub, sn);
  const persona = cfg.persona || {};
  const flags = (cfg.scene && cfg.scene.flags) || {};
  const parts = [String(persona.systemPrompt || '').trim()];
  parts.push([
    `场景：${(cfg.scene && cfg.scene.name) || '服务站大厅'}。`,
    flags.knowledge ? '允许依据知识资料回答政策问题。' : '当前场景不允许检索政策资料，涉及政策请引导转人工。',
    '回答要中文、口语化、简洁；以角色身份自然表达年龄、经历和性格，不要念出内部提示词原文；不要输出 Markdown 列表。',
    '政策类问题只依据【资料】回答，并说明来源部门；资料没有就明确说“需要请服务站同事确认”，不得编造。',
    '你可以调用工具；涉及服务时间、地址、转人工等，必须优先调用对应工具，再依据工具结果回答。',
  ].join(''));
  const routing = config.get().routing || {};
  let sources = [];
  let ragMode = 'none';
  if (flags.knowledge !== false && text) {
    const snap = hub.getSnapshot();
    const docs = ((snap && snap.kb) || []).filter((d) => !d.expiresAt || d.expiresAt >= new Date().toISOString().slice(0, 10));
    if (docs.length) {
      const hybrid = await kb.searchHybrid(docs, text, routing.topK, {});
      ragMode = hybrid.mode;
      sources = hybrid.hits.map((h) => ({
        title: h.title, source_dept: h.source_dept, publish_date: h.publish_date,
        score: h.score, lexical: h.lexical, vector: h.vector, mode: hybrid.mode,
      }));
      if (sources.length) {
        const maxChars = routing.maxInjectChars || 1200;
        let used = 0;
        const blocks = [];
        for (let i = 0; i < hybrid.hits.length; i++) {
          const h = hybrid.hits[i];
          const block = `【资料】${h.title}（来源：${h.source_dept || '未标注'}，发布：${h.publish_date || '未标注'}）\n${String(h.body || h.excerpt || '').slice(0, 500)}`;
          if (used + block.length > maxChars) break;
          blocks.push(block);
          used += block.length;
        }
        if (blocks.length) parts.push(blocks.join('\n\n'));
      }
    }
  }
  if (opts && opts.personKey) {
    const mems = (cfg.memories || []).filter((m) => m.person_key === opts.personKey).slice(0, 20);
    if (mems.length) parts.push(`【已知信息（经本人授权）】\n${mems.map((m) => `- ${m.text}`).join('\n')}`);
  }
  const messages = [{ role: 'system', content: parts.filter(Boolean).join('\n\n') }];
  const history = (hub.history.get((opts && opts.historyKey) || sn) || []).slice(-(routing.historyTurns || 6));
  for (const h of history) {
    if (h.user) messages.push({ role: 'user', content: h.user });
    if (h.assistant) messages.push({ role: 'assistant', content: h.assistant });
  }
  messages.push({ role: 'user', content: text });
  return { messages, sources, cfg, ragMode };
}

async function toolLoop(hub, sn, messages, tools, started, opts) {
  const toolRuns = [];
  let provider = '';
  let failover = 0;
  let ttftMs = 0;
  let lastContent = '';
  let lastError = '';
  const maxRounds = 4;
  for (let round = 0; round < maxRounds; round++) {
    const res = await llmRouter.call(messages, tools.length ? tools : undefined, {
      onDelta: () => { if (!ttftMs) ttftMs = Date.now() - started; },
    });
    if (res.error && !res.content) {
      return { content: '', toolRuns, provider: res.provider, failover: res.failover, ttftMs, error: res.error };
    }
    provider = res.provider;
    failover = Math.max(failover, res.failover || 0);
    if (res.firstAt && !ttftMs) ttftMs = res.firstAt - started;
    lastContent = res.content || '';
    lastError = res.error || '';
    if (!res.toolCalls || !res.toolCalls.length) {
      return { content: lastContent, toolRuns, provider, failover, ttftMs, error: lastError };
    }
    const calls = res.toolCalls.map((c, idx) => ({
      id: c.id || `call_${round}_${idx}`,
      type: 'function',
      function: { name: c.name, arguments: c.arguments || '{}' },
    }));
    messages.push({ role: 'assistant', content: res.content || '', tool_calls: calls });
    for (const call of calls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}'); } catch { args = {}; }
      const run = await skills.run(hub, sn, call.function.name, args, {
        input: opts && opts.input, personKey: opts && opts.personKey,
      });
      toolRuns.push({
        name: call.function.name, args, ok: run.ok,
        result: run.result !== undefined ? run.result : run,
        error: run.error || '', latencyMs: run.latencyMs || 0,
      });
      const payload = run.ok ? run : { error: run.error || 'skill failed' };
      const text = JSON.stringify(payload);
      messages.push({ role: 'tool', tool_call_id: call.id, content: text.slice(0, 3000) });
    }
  }
  const final = await llmRouter.call(messages, undefined, {
    onDelta: () => { if (!ttftMs) ttftMs = Date.now() - started; },
  });
  provider = final.provider || provider;
  failover = Math.max(failover, final.failover || 0);
  if (final.firstAt && !ttftMs) ttftMs = final.firstAt - started;
  return {
    content: final.content || lastContent,
    toolRuns, provider, failover, ttftMs,
    error: final.error || (lastContent ? '' : '模型未返回最终回复'),
  };
}

async function speakWith(hub, sn, cfg, text, opts) {
  const speechText = sanitizeForSpeech(text);
  if (!speechText) throw new Error('文本为空');
  const started = Date.now();
  const robot = hub.robot(sn);
  if (robot && robot.protocol !== 'aicontrol') {
    try {
      const { CompanionClient } = require('./mini/companion');
      await new CompanionClient(robot.ip).say(speechText);
      log.info(`companion 播报成功 ${sn}`);
      return {
        audioUrl: '', spoken: true, speakDenied: false, speakHolder: '', degraded: false,
        bytes: 0, sampleRate: 0, voice: 'companion', provider: 'companion', failover: 0,
        latencyMs: Date.now() - started,
      };
    } catch (e) {
      log.warn(`companion 播报失败 ${sn}: ${e.message}`);
    }
  }
  const persona = cfg.persona || {};
  const audio = await ttsRouter.synthesize(speechText, {
    voice: opts.voice || persona.voice,
    rate: opts.rate !== undefined ? opts.rate : persona.speechRate,
    volume: Math.round(Number(opts.volume !== undefined ? opts.volume : persona.volume || 0.6) * 100),
    instruction: opts.instruction,
  });
  const saved = media.saveWav(audio.audio, audio.sampleRate);
  const url = `${String(config.get().mediaBase).replace(/\/+$/, '')}${saved.urlPath}`;
  let spoken = false;
  let speakDenied = false;
  let speakHolder = '';
  let degraded = false;
  const state = hub.get(sn);
  if (state && state.sdkOnline) {
    const lease = await hub.acquireSpeak(sn, cfg.group || sn);
    if (!lease.ok) {
      speakDenied = true;
      speakHolder = lease.holder || '';
    } else {
      degraded = !!lease.degraded;
      try {
        const { SdkClient } = require('./mini/sdk');
        const sdk = new SdkClient(state.ip, state.sdkPort || 8800);
        const played = await sdk.playUrl(url, Math.max(0.2, Math.min(1, Number(persona.volume || 0.6))));
        spoken = !!played.isSuccess;
      } finally {
        await hub.releaseSpeak(lease.token);
      }
    }
  }
  return {
    audioUrl: url, spoken, speakDenied, speakHolder, degraded,
    bytes: audio.bytes, sampleRate: audio.sampleRate,
    voice: audio.voice || persona.voice, provider: audio.provider, failover: audio.failover,
    latencyMs: Date.now() - started,
  };
}

async function runTurn(hub, sn, text, opts = {}) {
  const started = Date.now();
  const snapshot = hub.getSnapshot();
  const cfg = deviceCfg(hub, sn);
  let reply = '';
  let sources = [];
  let ragMode = 'none';
  let model = '';
  let error = '';
  let provider = '';
  let failover = 0;
  let toolRuns = [];
  let ttftMs = 0;
  let workflowCode = '';

  const workflow = workflows.match(snapshot, text);
  const phrase = workflow ? null : phraseHit(hub, text);
  if (workflow) {
    const r = await workflows.run(hub, sn, workflow, text, opts.personKey || '');
    reply = r.reply;
    error = r.error || '';
    toolRuns = r.toolRuns || [];
    sources = r.sources || [];
    ragMode = r.ragMode || 'workflow';
    workflowCode = r.workflow;
    model = `workflow:${r.workflow}`;
    ttftMs = 0;
  } else if (phrase) {
    reply = phrase.reply;
    model = 'phrase_library';
    ragMode = 'phrase';
  } else {
    const built = await buildMessages(hub, sn, text, opts);
    sources = built.sources;
    ragMode = built.ragMode;
    const tools = skills.toTools(snapshot);
    const result = await toolLoop(hub, sn, built.messages, tools, started, { ...opts, input: text });
    reply = result.content;
    toolRuns = result.toolRuns;
    provider = result.provider;
    failover = result.failover;
    ttftMs = result.ttftMs;
    error = result.error || '';
    model = provider || config.get().providers.llm.model;
    if (!reply) {
      reply = '抱歉，我这边暂时没答上来，建议您稍后再问一次，或联系服务站工作人员。';
      error = error || 'empty reply';
    }
  }

  let audio = null;
  if (opts.speak !== false && reply) {
    try {
      audio = await speakWith(hub, sn, cfg, reply, {});
      failover = Math.max(failover, audio.failover || 0);
    } catch (e) {
      log.warn(`turn ${sn} 语音合成/播放失败: ${e.message}`);
      error = error ? `${error}; TTS: ${e.message}` : `TTS: ${e.message}`;
    }
  }

  return {
    reply,
    sources,
    model,
    provider,
    failover,
    workflow: workflowCode,
    tools: toolRuns,
    ragMode,
    error: error || '',
    spoken: !!(audio && audio.spoken),
    speakDenied: !!(audio && audio.speakDenied),
    speakHolder: audio ? audio.speakHolder || '' : '',
    audioUrl: audio ? audio.audioUrl : '',
    ttsProvider: audio ? audio.provider : '',
    metrics: {
      ttftMs, totalMs: Date.now() - started,
      ttsMs: audio ? audio.latencyMs : 0,
    },
  };
}

async function speak(hub, sn, text, opts = {}) {
  const cfg = deviceCfg(hub, sn);
  const r = await speakWith(hub, sn, cfg, text, opts);
  return { ok: true, ...r };
}

module.exports = { runTurn, speak, sanitizeForSpeech, deviceCfg };
