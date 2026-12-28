'use strict';

const crypto = require('crypto');
const log = require('./logger');
const config = require('./config');
const runtime = require('./runtime');
const store = require('./store');
const conversations = require('./conversations');
const memory = require('./memory');
const knowledge = require('./knowledge');
const { OpusCodec, FRAME_SAMPLES, FRAME_BYTES } = require('./opus');
const { Vad } = require('./vad');
const { McpClient } = require('./mcp');
const { RealtimeVoice } = require('./providers/realtime-voice');
const { SentenceStreamer, wavFromPcm16, pcm16Resample, abbreviate, sanitizeForSpeech } = require('./util');

const MAX_REPLY_CHARS = 600;
const MAX_SPOKEN_CHARS = 260;
const MAX_SPOKEN_SENTENCES = 4;
const MAX_SPOKEN_CHARS_CLOUD = 420;
const MAX_SPOKEN_SENTENCES_CLOUD = 6;
const ACTION_RE = /(走|跑|跳|舞|功夫|太极|俯卧撑|瑜伽|转|停|站|坐|蹲|敬礼|招手|挥手|握手|点头|摇头|举手|拥抱|抱|亲|飞吻|睡|醒|音量|大声|小声|前进|后退|左转|右转|抬头|低头|表情|动作|打招呼|再见)/;
const histories = new Map();

function getHistory(mac) {
  if (!histories.has(mac)) histories.set(mac, []);
  return histories.get(mac);
}

function clearCachedHistory(mac) {
  const list = histories.get(mac);
  if (list) list.length = 0;
}

function formatTime() {
  try {
    return new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  } catch {
    return new Date().toISOString();
  }
}

class Session {
  constructor(options) {
    this.mac = options.mac;
    this.clientId = options.clientId || '';
    this.transportName = options.transportName || 'ws';
    this.transport = options.transport;
    this.sessionId = crypto.randomUUID();
    this.codec = new OpusCodec();
    const frameMs = Number(options.frameMs) || 60;
    this.frameMs = [10, 20, 40, 60].includes(frameMs) ? frameMs : 60;
    this.inFrameSamples = Math.round((16000 * this.frameMs) / 1000);
    this.vad = new Vad(config.get().pipeline, this.frameMs);
    this.state = 'idle';
    this.listenMode = 'auto';
    this.turn = null;
    this.ttsStarted = false;
    this.ttsFailed = false;
    this.ttsGuardUntil = 0;
    this.lastTtsEndAt = 0;
    this.lastSpokenText = '';
    this.disposed = false;
    this.createdAt = Date.now();
    this.lastActivity = Date.now();
    this.mcp = new McpClient(this);
    this.realtime = null;
    this.realtimeFailed = false;
    this.realtimePending = [];
    this.realtimePendingBytes = 0;
    this.realtimePendingStop = false;
    this.pendingGreeting = false;
    this.deviceSettings = store.getSettings(this.mac);
    if (!histories.has(this.mac)) {
      histories.set(this.mac, conversations.loadMessages(this.mac, 8));
    }
    this.history = getHistory(this.mac);
    this.lastKnowledge = [];
    this.displayName = (store.device(this.mac, true) || {}).name || '';
  }

  log(message) {
    log.info(`[${this.mac}] ${message}`);
  }

  send(obj) {
    if (this.disposed) return;
    const payload = { ...obj };
    if (!payload.session_id) payload.session_id = this.sessionId;
    try {
      this.transport.sendJson(payload);
    } catch (e) {
      log.warn(`[${this.mac}] 发送消息失败: ${e.message}`);
    }
  }

  sendMcp(payload) {
    this.send({ type: 'mcp', payload });
  }

  sendAudio(opus) {
    if (this.disposed || !opus || !opus.length) return;
    try {
      this.transport.sendAudio(opus);
    } catch (e) {
      log.warn(`[${this.mac}] 发送音频失败: ${e.message}`);
    }
  }

  start() {
    this.deviceSettings = store.getSettings(this.mac);
    if (!this.deviceSettings.enabled) {
      this.log('设备已被管理台禁用，拒绝会话');
      this.send({ type: 'goodbye', reason: 'device_disabled' });
      setTimeout(() => this.dispose('device_disabled'), 120);
      return;
    }
    runtime.register(this);
    store.touchDevice(this.mac, { transport: this.transportName });
    this.log(`会话建立 transport=${this.transportName} session=${this.sessionId.slice(0, 8)} state=${this.state}`);
    if (this.history.length) this.log(`载入历史 ${this.history.length} 条`);
    this.mcp.start()
      .then(async () => {
        await this.ensureDeviceModes();
        this.ensureRealtime();
      })
      .catch(() => {});
  }

  realtimeEnabled() {
    const cfg = config.get();
    return !!(cfg.voice && cfg.voice.engine === 'realtime' && cfg.voice.realtime && cfg.voice.realtime.enabled !== false);
  }

  ensureRealtime() {
    if (this.disposed || this.realtimeFailed || this.realtime || !this.realtimeEnabled()) return;
    const cfg = config.get();
    const rt = new RealtimeVoice(this, { cfg: cfg.voice.realtime, cloud: cfg.chat.cloud });
    this.realtime = rt;
    rt.start()
      .then((ok) => {
        if (ok && this.realtime === rt) {
          this.log('实时语音引擎就绪');
          this.flushRealtimePending();
          if (this.pendingGreeting) {
            this.pendingGreeting = false;
            this.autoGreet();
          }
        }
      })
      .catch((e) => this.log(`实时语音不可用: ${e.message}`));
  }

  flushRealtimePending() {
    if (!this.realtime || !this.realtime.ready || !this.realtimePending.length) return;
    const chunks = this.realtimePending;
    const bytes = this.realtimePendingBytes;
    const sendStop = this.realtimePendingStop;
    this.realtimePending = [];
    this.realtimePendingBytes = 0;
    this.realtimePendingStop = false;
    this.log(`补发实时语音缓冲 ${(bytes / 2 / 16000).toFixed(2)}s`);
    for (const pcm of chunks) {
      if (!this.realtime || !this.realtime.ready) return;
      this.realtime.appendAudio(pcm);
    }
    if (sendStop && this.realtime && this.realtime.ready) this.realtime.appendSilence(900);
  }

  onRealtimeFailed(rt) {
    if (this.realtime !== rt) return;
    this.realtime = null;
    this.realtimeFailed = true;
    this.realtimePending = [];
    this.realtimePendingBytes = 0;
    this.realtimePendingStop = false;
    try { rt.close(); } catch { /* ignore */ }
    if (this.state === 'speaking') this.stopTts(0);
    this.state = this.listenMode === 'realtime' ? 'listening' : 'idle';
    this.log('实时语音不可用，本会话回退到级联链路');
    if (this.pendingGreeting) {
      this.pendingGreeting = false;
      this.autoGreet();
    }
  }

  async ensureDeviceModes() {
    if (this.disposed || !this.mcp.ready) return;
    const cfg = config.get();
    const tool = this.mcp.findTool('self_system_controller');
    if (!tool) return;
    const call = async (action) => {
      try {
        return await this.mcp.callTool(tool.originalName, { action }, 8000);
      } catch (e) {
        this.log(`设备模式 ${action} 失败: ${e.message}`);
        return '';
      }
    };
    if (cfg.device.frontDesk !== false) {
      const status = await call('front_desk_status');
      if (status && !/"on"\s*:\s*true/.test(status)) {
        const result = await call('front_desk_on');
        this.log(`前台模式自动开启: ${result}`);
      }
    }
    if (cfg.device.distanceCheck !== false) {
      const status = await call('distance_check_status');
      if (status && !/"on"\s*:\s*true/.test(status)) {
        const result = await call('distance_check_on');
        this.log(`距离检测自动开启: ${result}`);
      }
    }
  }

  describe() {
    const device = store.device(this.mac, false);
    return {
      mac: this.mac,
      name: (device && device.name) || this.displayName || '',
      transport: this.transportName,
      state: this.state,
      mode: this.listenMode,
      enabled: this.deviceSettings.enabled,
      since: this.createdAt,
      lastActivity: this.lastActivity,
      mcpTools: this.mcp.tools.length,
      mcpReady: this.mcp.ready,
      voiceEngine: this.realtime && this.realtime.ready ? 'realtime' : (this.realtimeEnabled() ? 'realtime-connecting' : 'cascade'),
      memories: memory.list(this.mac).length,
      sessionId: this.sessionId,
    };
  }

  handleJson(msg) {
    if (this.disposed || !msg || typeof msg !== 'object') return;
    this.lastActivity = Date.now();
    switch (msg.type) {
      case 'listen':
        this.onListen(msg);
        break;
      case 'abort':
        this.onAbort(msg.reason);
        break;
      case 'mcp':
        this.mcp.handlePayload(msg.payload);
        break;
      case 'goodbye':
        this.log('设备发送 goodbye');
        this.dispose('goodbye');
        break;
      case 'hello':
        break;
      case 'iot':
        break;
      default:
        log.debug(`[${this.mac}] 未处理消息类型 ${msg.type}`);
    }
  }

  handleAudio(packet) {
    if (this.disposed) return;
    this.lastActivity = Date.now();
    if (this.realtime && this.realtime.ready) {
      const pcm = this.codec.decode(packet, this.inFrameSamples);
      if (!pcm.length) return;
      this.realtime.appendAudio(pcm);
      if (!this.realtime.speaking && this.state !== 'thinking') this.state = 'listening';
      return;
    }
    if (this.realtimeEnabled() && !this.realtimeFailed) {
      const pcm = this.codec.decode(packet, this.inFrameSamples);
      if (!pcm.length) return;
      this.realtimePending.push(pcm);
      this.realtimePendingBytes += pcm.length;
      if (this.state !== 'speaking' && this.state !== 'thinking') this.state = 'listening';
      while (this.realtimePendingBytes > 320000 && this.realtimePending.length > 1) {
        const old = this.realtimePending.shift();
        this.realtimePendingBytes -= old.length;
      }
      return;
    }
    if (Date.now() < this.ttsGuardUntil) return;
    if (this.state !== 'listening') return;
    const pcm = this.codec.decode(packet, this.inFrameSamples);
    if (!pcm.length) return;
    const ev = this.vad.feed(pcm);
    if (!ev) return;
    if (ev.event === 'end') {
      this.finalizeUtterance(ev.pcm, 'vad', ev.durationMs);
    }
  }

  stopTts(guardMs) {
    if (this.ttsStarted) {
      this.send({ type: 'tts', state: 'stop' });
      this.ttsStarted = false;
    }
    this.lastTtsEndAt = Date.now();
    this.ttsGuardUntil = Date.now() + (guardMs === undefined ? 2500 : guardMs);
  }

  isLikelyEcho(text) {
    if (Date.now() - this.lastTtsEndAt > 6000) return false;
    const clean = String(text || '').replace(/[，。！？!?、\s]/g, '');
    if (!clean) return true;
    if (clean.length <= 3 && /^(嗯|啊|哦|喔|噢|好|好的|行|对|是|哈哈|呵|唉|喂)$/.test(clean)) return true;
    if (this.lastSpokenText) {
      const spoken = this.lastSpokenText.replace(/[，。！？!?、\s]/g, '');
      if (clean.length <= 8 && spoken.includes(clean)) return true;
    }
    return false;
  }

  onListen(msg) {
    const state = msg.state;
    if (state === 'detect') {
      const text = String(msg.text || '');
      this.log(`唤醒词: ${text}`);
      this.send({ type: 'stt', text: text || '我在' });
      if (/随机说|前台闲聊|mcp_function_text|front[_-]?desk|frontdesk|greet/i.test(text)) {
        this.autoGreet();
      }
      return;
    }
    if (state === 'start') {
      if (this.realtime && this.realtime.ready) {
        this.listenMode = msg.mode || this.listenMode || 'auto';
        if (!this.realtime.speaking) this.state = 'listening';
        this.log('实时语音聆听中');
        return;
      }
      if (this.ttsStarted || Date.now() < this.ttsGuardUntil) {
        this.log(`忽略回声触发的 listen start（${this.ttsStarted ? 'TTS 播放中' : 'TTS 刚结束'}）`);
        return;
      }
      this.listenMode = msg.mode || this.listenMode || 'auto';
      if (this.turn) this.cancelTurn('listening-restart');
      this.vad.reset();
      this.state = 'listening';
      this.log(`开始聆听 mode=${this.listenMode}`);
      return;
    }
    if (state === 'stop') {
      if (this.realtime && this.realtime.ready) {
        this.log('设备结束本轮（实时会话保持在线）');
        this.realtime.appendSilence(900);
        return;
      }
      if (this.realtimeEnabled() && !this.realtimeFailed) {
        this.realtimePendingStop = true;
        this.log('设备结束本轮（等待实时引擎就绪）');
        return;
      }
      const flushed = this.vad.flush();
      if (flushed && flushed.event === 'end') {
        this.finalizeUtterance(flushed.pcm, 'device-stop', flushed.durationMs);
      } else if (this.state === 'listening') {
        this.state = 'idle';
      }
      return;
    }
  }

  autoGreet() {
    if (this.disposed) return;
    const cfg = config.get();
    if (this.realtimeEnabled() && !this.realtimeFailed && !(this.realtime && this.realtime.ready)) {
      this.pendingGreeting = true;
      this.log('实时语音连接中，稍后自动招呼');
      return;
    }
    if (this.realtime && this.realtime.ready && cfg.voice.realtime.greeting !== false) {
      if (this.realtime.greet()) {
        this.log('实时语音自动招呼');
        return;
      }
    }
    if (this.greetingBusy) return;
    if (this.turn || ['thinking', 'speaking', 'listening'].includes(this.state)) return;
    const list = (cfg.voiceReply && Array.isArray(cfg.voiceReply.greetings) && cfg.voiceReply.greetings.length)
      ? cfg.voiceReply.greetings
      : [((cfg.voiceReply && cfg.voiceReply.greeting) || '您好，欢迎光临。')];
    const text = list[Math.floor(Math.random() * list.length)];
    this.greetingBusy = true;
    this.log(`前台模式自动招呼: ${text}`);
    const turn = { aborted: false, controller: new AbortController() };
    this.speakText(text, turn)
      .catch((e) => this.log(`自动招呼失败: ${e.message}`))
      .finally(() => {
        this.stopTts(1500);
        if (!this.turn) this.state = 'idle';
        this.greetingBusy = false;
      });
  }

  onAbort(reason) {
    this.log(`设备中止${reason ? ` (${reason})` : ''}`);
    if (this.realtime && this.realtime.ready) {
      this.realtime.cancel();
      this.state = 'listening';
      return;
    }
    this.cancelTurn('abort');
    this.state = 'idle';
  }

  finalizeUtterance(pcm, source, durationMs) {
    if (this.state !== 'listening' || this.disposed) return;
    this.state = 'thinking';
    const turn = { aborted: false, controller: new AbortController() };
    this.turn = turn;
    this.log(`语音结束 source=${source} duration=${Math.round(durationMs || 0)}ms`);
    this.runTurn(pcm, turn).catch((e) => {
      log.error(`[${this.mac}] 对话处理异常:`, e);
      this.finishTurn(turn, true).catch(() => {});
    });
  }

  async runTurn(pcm, turn) {
    const providers = runtime.getProviders();
    const cfg = config.get();
    turn.metrics = { asrMs: 0, firstTokenMs: 0, firstAudioMs: 0, ttsMs: 0, totalMs: 0 };
    turn.startedAt = Date.now();
    const wav = wavFromPcm16(pcm, 16000);
    const asr = providers.mock
      ? { text: await providers.asr.transcribe(wav), latencyMs: 1 }
      : await providers.asr.transcribe(wav);
    if (turn.aborted || this.disposed) return;

    if (!asr.text) {
      this.log(`ASR 空结果${asr.error ? `: ${asr.error}` : ''}`);
      this.send({ type: 'stt', text: '' });
      if (asr.error) {
        await this.speakText(cfg.voiceReply.apology, turn);
      }
      await this.finishTurn(turn);
      return;
    }

    turn.metrics.asrMs = asr.latencyMs || 0;
    if (this.isLikelyEcho(asr.text)) {
      this.log(`忽略疑似回声识别: ${asr.text}`);
      this.state = this.listenMode === 'realtime' ? 'listening' : 'idle';
      this.vad.reset();
      return;
    }
    this.log(`ASR ${asr.latencyMs}ms: ${asr.text}`);
    this.send({ type: 'stt', text: asr.text });
    this.history.push({ role: 'user', content: asr.text });
    this.trimHistory();

    let hits = [];
    if (cfg.knowledge.enabled && !providers.cloud) {
      hits = knowledge.search(asr.text, cfg.knowledge.topK);
      if (hits.length) {
        this.lastKnowledge = hits.map((h) => ({ title: h.title, score: h.score, docId: h.docId }));
        this.log(`知识库命中 ${hits.length} 条: ${hits.map((h) => h.title).join(' / ')}`);
      } else {
        this.lastKnowledge = [];
      }
    }

    const answer = await this.respond(asr.text, turn, hits);
    if (turn.aborted || this.disposed) return;
    if (providers.cloud && Array.isArray(turn.cloudSources) && turn.cloudSources.length) {
      this.lastKnowledge = turn.cloudSources.slice(0, 6).map((s) => ({
        title: s.title,
        score: s.score,
        docId: s.article_id,
      }));
    }
    turn.metrics.totalMs = Date.now() - turn.startedAt;
    if (answer && answer.trim()) {
      conversations.addTurn({
        mac: this.mac,
        user: asr.text,
        assistant: answer.trim().slice(0, 2000),
        metrics: turn.metrics,
        model: providers.cloud ? ((turn.cloudMeta && turn.cloudMeta.model) || 'cloud') : (providers.mock ? 'mock' : cfg.llm.model),
        transport: this.transportName,
        knowledge: this.lastKnowledge,
      });
    }
    await this.finishTurn(turn);
  }

  async respond(text, turn, knowledgeHits) {
    const cfg = config.get();
    const providers = runtime.getProviders();
    this.ttsStarted = false;
    this.ttsFailed = false;
    const memCount = config.get().memory.enabled ? memory.list(this.mac).length : 0;
    if (memCount || (knowledgeHits && knowledgeHits.length) || this.deviceSettings.persona) {
      this.log(`提示词注入：记忆 ${memCount} 条 / 知识 ${(knowledgeHits || []).length} 条${this.deviceSettings.persona ? ' / 设备人格' : ''}`);
    }

    const messages = [
      { role: 'system', content: this.systemPrompt(knowledgeHits || []) },
      ...this.history.slice(-10),
    ];
    if (messages[messages.length - 1].role !== 'user' ||
        messages[messages.length - 1].content !== text) {
      messages.push({ role: 'user', content: text });
    }

    const tools = this.buildTools();
    const cloud = !!providers.cloud;
    const maxSpokenChars = cloud ? MAX_SPOKEN_CHARS_CLOUD : MAX_SPOKEN_CHARS;
    const maxSpokenSentences = cloud ? MAX_SPOKEN_SENTENCES_CLOUD : MAX_SPOKEN_SENTENCES;
    const streamer = new SentenceStreamer();
    let spokenAny = false;
    let fullText = '';
    let spokenText = '';
    let spokenChars = 0;
    let spokenSentences = 0;
    let capped = false;
    let llmFailed = false;
    const maxRounds = Math.max(1, cfg.llm.maxToolRounds || 3);
    const llmStarted = Date.now();
    let sawFirstDelta = false;
    const llmOptions = {
      tools: cloud ? [] : tools,
      signal: turn.controller.signal,
      onMeta: (meta) => { turn.cloudMeta = { ...(turn.cloudMeta || {}), ...meta }; },
      onSources: (sources) => {
        turn.cloudSources = sources;
        if (sources.length) this.log(`云端来源 ${sources.length} 条: ${sources.slice(0, 3).map((s) => s.title).join(' / ')}`);
      },
    };

    if (cloud && cfg.chat.cloud.actionPlanner && this.mcp.tools.length && ACTION_RE.test(text)) {
      const action = await this.planActions(text, turn).catch((e) => {
        this.log(`动作规划失败: ${e.message}`);
        return null;
      });
      if (turn.aborted || this.disposed) return '';
      if (action && action.acted) {
        const ack = action.ack || '好的，马上就办。';
        await this.speakText(ack, turn);
        turn.cloudMeta = { model: 'local-action' };
        turn.assistantText = ack;
        this.lastSpokenText = ack;
        this.history.push({ role: 'assistant', content: ack });
        this.trimHistory();
        return ack;
      }
    }

    const speakSentence = async (raw) => {
      if (capped) return true;
      let sentence = sanitizeForSpeech(raw);
      if (!sentence) return false;
      const remaining = maxSpokenChars - spokenChars;
      if (spokenSentences >= maxSpokenSentences || remaining <= 10) {
        capped = true;
        return true;
      }
      if (sentence.length > remaining) {
        sentence = sentence.slice(0, remaining);
        capped = true;
      }
      await this.speak(sentence, turn);
      spokenAny = true;
      spokenSentences++;
      spokenChars += sentence.length;
      spokenText += sentence;
      return capped;
    };

    for (let round = 0; round < maxRounds; round++) {
      if (turn.aborted || this.disposed) return '';
      let roundText = '';
      let toolCalls = null;
      try {
        for await (const ev of providers.llm.streamChat(messages, llmOptions)) {
          if (turn.aborted || this.disposed) return '';
          if (ev.type === 'delta') {
            if (!sawFirstDelta) {
              sawFirstDelta = true;
              turn.metrics.firstTokenMs = Date.now() - llmStarted;
            }
            roundText += ev.text;
            fullText += ev.text;
            for (const sentence of streamer.push(ev.text)) {
              if (await speakSentence(sentence)) break;
            }
            if (capped) break;
          } else if (ev.type === 'tool_calls') {
            toolCalls = ev.calls;
          } else if (ev.type === 'error') {
            llmFailed = true;
            this.log(`LLM 错误: ${ev.error}`);
          }
        }
      } catch (e) {
        llmFailed = true;
        this.log(`LLM 异常: ${e.message}`);
      }

      if (!capped) {
        for (const sentence of streamer.flush()) {
          if (turn.aborted || this.disposed) return '';
          if (await speakSentence(sentence)) break;
        }
      }

      if (turn.aborted || this.disposed) return '';
      if (capped) break;
      if (!toolCalls || !toolCalls.length) break;

      const callMessages = toolCalls.map((call) => ({
        id: call.id || `call_${crypto.randomUUID().slice(0, 8)}`,
        type: 'function',
        function: { name: call.name, arguments: call.arguments || '{}' },
      }));
      messages.push({ role: 'assistant', content: roundText || null, tool_calls: callMessages });
      this.log(`执行工具: ${toolCalls.map((c) => c.name).join(', ')}`);
      for (let i = 0; i < toolCalls.length; i++) {
        const result = await this.executeTool(toolCalls[i], turn);
        messages.push({
          role: 'tool',
          tool_call_id: callMessages[i].id,
          content: String(result).slice(0, 2000),
        });
      }
    }

    if (turn.aborted || this.disposed) return '';

    if (!spokenAny && fullText.trim()) {
      const fallbackText = sanitizeForSpeech(fullText).slice(0, MAX_SPOKEN_CHARS) || '好的。';
      await this.speakText(fallbackText, turn);
      spokenText = fallbackText;
      spokenAny = true;
    }
    if (!spokenAny) {
      const fallback = llmFailed ? cfg.voiceReply.apology : '好的。';
      await this.speakText(fallback, turn);
      spokenText = fallback;
    }

    const finalText = (spokenText || fullText).trim().slice(0, MAX_REPLY_CHARS);
    if (finalText) {
      this.history.push({ role: 'assistant', content: finalText.slice(0, 2000) });
      this.trimHistory();
    }
    turn.assistantText = finalText;
    this.lastSpokenText = finalText;
    return finalText;
  }

  async planActions(text, turn) {
    const providers = runtime.getProviders();
    if (!providers.planner) return { acted: false };
    const tools = this.mcp.toOpenAiTools([]);
    if (!tools.length) return { acted: false };
    const systemPrompt = [
      '你是机器人动作指令解析器。',
      '只有当用户明确要求机器人执行肢体动作或系统操作（例如“跳个舞”“往前走”“点个头”“停止”“把音量调到 50”“打个功夫”）时，才调用一个设备工具。',
      '用户只是在询问能力、知识、政策或普通聊天时，不要调用任何工具，也不要输出任何文字。',
      '每次最多调用一个工具，参数保守；不要代替助手回答内容。',
    ].join('\n');
    let calls = [];
    try {
      for await (const ev of providers.planner.streamChat(
        [{ role: 'system', content: systemPrompt }, { role: 'user', content: text }],
        { tools, signal: turn.controller.signal, maxTokens: 128, temperature: 0.2 },
      )) {
        if (ev.type === 'tool_calls') calls = ev.calls;
        else if (ev.type === 'error') { this.log(`动作规划错误: ${ev.error}`); return { acted: false }; }
      }
    } catch (e) {
      if (e.name !== 'AbortError') this.log(`动作规划异常: ${e.message}`);
      return { acted: false };
    }
    if (turn.aborted || this.disposed || !calls.length) return { acted: false };
    const call = calls[0];
    const tool = this.mcp.findTool(call.name);
    if (!tool) return { acted: false };
    let args = {};
    try { args = typeof call.arguments === 'string' ? JSON.parse(call.arguments || '{}') : (call.arguments || {}); } catch { return { acted: false }; }
    this.log(`动作规划调用: ${tool.originalName} ${JSON.stringify(args)}`);
    let ack = '好嘞，我这就给你来一段！';
    if (tool.originalName.includes('system_controller')) {
      if (args.action === 'stop_all') ack = '好的，我已经停了。';
      else if (args.action === 'set_volume') ack = '好的，音量已调整。';
      else ack = '好的，马上就办。';
    }
    try {
      const result = await this.mcp.callTool(tool.originalName, args, 15000);
      this.log(`动作结果: ${abbreviate(result, 100)}`);
      try {
        const parsed = JSON.parse(result);
        if (parsed && typeof parsed.message === 'string' && parsed.message.trim()) ack = parsed.message.trim();
      } catch { /* ignore */ }
    } catch (e) {
      this.log(`动作执行失败: ${e.message}`);
      ack = '刚才动作没执行成功，请稍后再试。';
    }
    return { acted: true, ack };
  }

  buildTools() {
    const cfg = config.get();
    const builtin = [
      {
        type: 'function',
        function: {
          name: 'get_current_time',
          description: '获取当前日期和时间（中国时区）',
          parameters: { type: 'object', properties: {} },
        },
      },
    ];
    if (cfg.memory.enabled) {
      builtin.push({
        type: 'function',
        function: {
          name: 'remember_memory',
          description: '记住关于当前用户的长期信息（称呼、偏好、重要事项、家庭情况等）。仅当用户主动告知值得长期记住的信息时调用，一次只记一条简短事实。',
          parameters: {
            type: 'object',
            properties: {
              text: { type: 'string', description: '一句简短的事实，例如“陈鑫喜欢听红歌，尤其是《我是一个兵》”' },
            },
            required: ['text'],
          },
        },
      });
    }
    return this.mcp.toOpenAiTools(builtin);
  }

  async executeTool(call, turn) {
    if (call.name === 'get_current_time') {
      return `当前时间：${formatTime()}`;
    }
    if (call.name === 'remember_memory') {
      let args = {};
      try {
        args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : (call.arguments || {});
      } catch { /* ignore */ }
      const text = String(args.text || '').trim();
      if (!text) return '错误：memory 内容为空';
      const saved = memory.add(this.mac, text, 'model');
      this.log(`写入长期记忆: ${text}`);
      return saved ? '已记住。' : '这条信息之前已记录。';
    }
    const tool = this.mcp.findTool(call.name);
    if (!tool) return `错误：未知工具 ${call.name}`;
    let args = {};
    try {
      args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : (call.arguments || {});
    } catch {
      return '错误：工具参数不是合法 JSON';
    }
    try {
      const result = await this.mcp.callTool(tool.originalName, args, 20000);
      this.log(`工具 ${tool.originalName} 返回: ${abbreviate(result, 120)}`);
      return result || 'ok';
    } catch (e) {
      this.log(`工具 ${tool.originalName} 失败: ${e.message}`);
      return `工具调用失败：${e.message}`;
    }
  }

  systemPrompt(knowledgeHits) {
    const cfg = config.get();
    const name = this.displayName ? `（${this.displayName}）` : '';
    const parts = [cfg.prompt];
    if (this.deviceSettings.persona) {
      parts.push(`本设备的补充设定：\n${this.deviceSettings.persona}`);
    }
    if (this.deviceSettings.greeting) {
      parts.push(`如需开场白，可以使用：“${this.deviceSettings.greeting}”`);
    }
    const mem = memory.promptLines(this.mac, cfg.memory.maxInject);
    if (mem.length) {
      parts.push(`关于当前用户的长期记忆（回答时自然地使用，不要逐条复述）：\n${mem.join('\n')}`);
    }
    const kb = knowledge.buildPrompt(knowledgeHits || [], cfg.knowledge.maxInjectChars);
    if (kb) parts.push(kb);
    parts.push(
      '输出要求（必须遵守）：只输出适合朗读的口语，最多三句话、120字以内；禁止使用 Markdown、星号、井号、短横线、编号列表、emoji、括号注释或分点；介绍、寒暄和普通问答时不要调用动作工具。',
      `当前时间：${formatTime()}`,
      `设备编号：${this.mac}${name}`,
      '只有在用户明确要求做动作或互动时，才调用一个动作工具，动作参数保守。',
      '涉及移动、动作、设备控制（灯光/音量/播放/停止等）或拨号/打电话等现实动作时，必须先调用对应工具并严格依据工具结果回答；工具返回 ok!==true、预检/姿态/充电/离线失败或尚未调用成功前，禁止声称“已走到/已移动/已完成/已过去/已拨通/已播放/已停止/已控制”等已完成表述，必须如实说明未执行成功和工具返回的中文原因；没有调用工具时不得假装执行，禁止编造已执行。',
      '涉及你看到什么/前面有什么/看看这是什么/识别一下/前面有没有某物等视觉问题时，必须先调用 see/find（或可用视觉工具），只依据检测结果和红外距离回答；没有检测或取帧失败要如实说没看清，不得编造未见物体；COCO 80 类之外（如手机支架）说明当前模型不具备识别能力。',
    );
    return parts.join('\n\n').slice(0, 9000);
  }

  async speakText(text, turn) {
    if (!text || turn.aborted || this.disposed) return;
    await this.speak(text, turn);
  }

  async say(text) {
    if (this.disposed) return false;
    this.cancelTurn('admin-say');
    const turn = { aborted: false, controller: new AbortController() };
    this.turn = turn;
    this.ttsStarted = false;
    this.ttsFailed = false;
    this.state = 'speaking';
    try {
      await this.speak(text, turn);
    } finally {
      this.stopTts(2500);
      this.lastSpokenText = text;
      if (this.turn === turn) {
        this.turn = null;
        this.state = 'idle';
      }
    }
    return true;
  }

  async speak(sentence, turn) {
    if (!sentence || turn.aborted || this.disposed) return;
    if (!this.ttsStarted) {
      this.send({ type: 'llm', emotion: this.detectEmotion(sentence), text: '' });
      this.send({ type: 'tts', state: 'start' });
      this.ttsStarted = true;
      this.state = 'speaking';
    }
    this.send({ type: 'tts', state: 'sentence_start', text: sentence });
    store.stats.ttsChars += sentence.length;

    if (this.ttsFailed) return;
    const providers = runtime.getProviders();
    const voice = this.deviceSettings.voice || undefined;
    let audio;
    try {
      audio = await providers.tts.synthesize(sentence, { signal: turn.controller.signal, voice });
    } catch (e) {
      if (turn.aborted || this.disposed) return;
      this.ttsFailed = true;
      this.log(`TTS 失败（本轮改为仅字幕）: ${e.message}`);
      return;
    }
    if (turn.aborted || this.disposed) return;
    if (turn.metrics) {
      if (!turn.metrics.firstAudioMs) {
        turn.metrics.firstAudioMs = Date.now() - (turn.startedAt || Date.now());
      }
      turn.metrics.ttsMs += audio.latencyMs || 0;
    }
    const pcm = pcm16Resample(audio.pcm, audio.sampleRate || 24000, 16000);
    this.log(`TTS ${audio.cached ? '[缓存] ' : ''}${audio.latencyMs}ms ${audio.bytes}B "${abbreviate(sentence, 18)}"`);
    await this.playPcm(pcm, turn);
  }

  async playPcm(pcm, turn) {
    const totalFrames = Math.ceil(pcm.length / FRAME_BYTES);
    for (let i = 0; i < totalFrames; i++) {
      if (turn.aborted || this.disposed) return;
      const start = i * FRAME_BYTES;
      const slice = pcm.subarray(start, Math.min(start + FRAME_BYTES, pcm.length));
      const packet = this.codec.encode(slice);
      if (packet) this.sendAudio(packet);
      if (i % 8 === 7) await new Promise((r) => setImmediate(r));
    }
  }

  applyDeviceSettings(settings) {
    if (!settings || typeof settings !== 'object') return;
    this.deviceSettings = {
      enabled: settings.enabled !== false,
      persona: String(settings.persona || '').slice(0, 6000),
      voice: String(settings.voice || '').slice(0, 64),
      greeting: String(settings.greeting || '').slice(0, 200),
    };
    if (!this.deviceSettings.enabled) {
      this.send({ type: 'goodbye', reason: 'device_disabled' });
      setTimeout(() => this.dispose('device_disabled'), 150);
    } else if (this.realtime && this.realtime.ready) {
      this.realtime.updatePersona(this.deviceSettings.persona);
    }
  }

  detectEmotion(text) {
    const s = String(text || '');
    if (/欢迎|高兴|太好|开心|好呀|哈哈|哈！/.test(s)) return 'happy';
    if (/抱歉|对不起|遗憾|节哀/.test(s)) return 'sad';
    if (/请问|查询|稍等|让我看看/.test(s)) return 'thinking';
    return 'neutral';
  }

  cancelTurn(reason) {
    const turn = this.turn;
    if (turn) {
      turn.aborted = true;
      try { turn.controller.abort(); } catch { /* ignore */ }
      this.turn = null;
    }
    this.stopTts(reason === 'abort' ? 0 : 2500);
    this.vad.reset();
    if (reason && reason !== 'abort') this.log(`取消本轮: ${reason}`);
  }

  async finishTurn(turn, errored) {
    if (this.turn !== turn) {
      if (turn && turn.aborted) return;
      return;
    }
    this.turn = null;
    this.stopTts(2500);
    if (errored && !turn.aborted) {
      const cfg = config.get();
      try {
        await this.speakText(cfg.voiceReply.apology, { aborted: false, controller: new AbortController() });
      } catch { /* ignore */ }
      this.stopTts(2500);
    }
    if (turn.aborted || this.disposed) {
      this.state = 'idle';
      return;
    }
    if (this.listenMode === 'realtime') {
      this.vad.reset();
      this.state = 'listening';
    } else {
      this.state = 'idle';
    }
  }

  trimHistory() {
    const max = 12;
    if (this.history.length > max) {
      this.history.splice(0, this.history.length - max);
    }
  }

  dispose(reason) {
    if (this.disposed) return;
    this.disposed = true;
    if (this.realtime) {
      try { this.realtime.close(); } catch { /* ignore */ }
      this.realtime = null;
    }
    this.cancelTurn(reason || 'dispose');
    this.mcp.dispose();
    try { this.codec.destroy(); } catch { /* ignore */ }
    runtime.unregister(this);
    try { this.transport.close(); } catch { /* ignore */ }
    this.log(`会话关闭 (${reason || 'dispose'})`);
  }
}

module.exports = { Session, clearCachedHistory };
