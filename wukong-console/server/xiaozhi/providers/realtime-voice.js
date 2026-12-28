'use strict';

const WebSocket = require('ws');
const log = require('../logger');
const config = require('../config');
const runtime = require('../runtime');
const conversations = require('../conversations');
const { pcm16Resample } = require('../util');
const { FRAME_BYTES } = require('../opus');
const { getProfile, searchKnowledge, askAssistant, knowledgeText } = require('../cloud-api');

function formatTime() {
  try {
    return new Date().toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
      year: 'numeric', month: 'long', day: 'numeric',
      hour: '2-digit', minute: '2-digit', weekday: 'long',
    });
  } catch {
    return new Date().toISOString();
  }
}

function buildInstructions(profile, cfg, persona) {
  const base = persona
    ? ['你正在以下角色身份和来访战友面对面聊天，像真人朋友一样自然，不要像客服播报。']
    : ['你叫“云班长”，是戎耀会退役军人服务站的接待员，正在和来访的战友面对面聊天，像真人朋友一样。'];
  base.push(
    '声音温暖、亲切，带着自然的笑意和一点感染力；语速自然稍快，有精神，不要像播报。',
    '每次只说两三句，总共不超过70个字；一句话能说清就只说一句；不要长篇解释，不要“首先、其次、另外”这类罗列。',
    '先直接回答或行动，再顺着对方的话自然追问一个简单问题；对方犹豫或不知道问什么时，给两三个方向让他选；不要连续追问。',
    '对方只是感叹、评价或开玩笑时，先自然接一句，不要急着换话题。被问到能力时不要自夸，用一句说清能帮什么，再把话题交回对方。',
    '没听清或不确定对方意思时，直接用一句话确认，比如“我没太听清，您是说……？”，不要猜着回答或只是随口附和。',
    persona
      ? '介绍自己时使用角色名字和身份，不要罗列服务范围；不要自称“服务顾问”，不要说“根据资料”“资料里”“系统里”“转人工”。'
      : '介绍自己只说“我是云班长，在这儿接待大家”，不要罗列服务范围；不要说“服务顾问”“根据资料”“资料里”“系统里”“转人工”。',
    '被问及身份时，如实说明自己是服务站的服务机器人，不冒充真人。',
    '不要用“A、B、C”或“第一、第二”罗列服务/选项；最多给两个方向，让对方选。',
    '查不到时说我这边暂时没查到，可以帮您问问服务站；不要说“资料里没有”或“建议转人工”。',
    '寒暄、打招呼、情绪陪伴和常识可以直接自然回答，不需要查资料；只有涉及具体业务事实时才查。',
    '涉及退役军人政策、补贴、名额、价格、活动、就业服务、会员、服务站地址或联系方式等具体事实时，必须先调用 search_platform_knowledge 查资料，只依据查到的信息回答；没有依据时明确说“这个我得帮您确认一下”，再建议联系服务站；不得承诺名额、补贴、通过率、价格或内部关系。',
    '需要查资料时，先说一句自然的过渡，比如“我帮您看一下”或“这个我确认一下”，不要沉默；查到后只挑最相关的一两句说，不要逐字念资料。',
    '设备能做的动作（跳舞、功夫、敬礼、招手、握手、音量、停止等）可以调用设备工具完成，不要说做不到。',
    '涉及移动、动作、设备控制（灯光/音量/播放/停止等）或拨号/打电话等现实动作时，必须先调用对应工具并严格依据工具结果回答；工具返回 ok!==true、预检/姿态/充电/离线失败或尚未调用成功前，禁止声称“已走到/已移动/已完成/已过去/已拨通/已播放/已停止/已控制”等已完成表述，必须如实说明未执行成功和工具返回的中文原因；没有调用工具时不得假装执行，禁止编造已执行。',
    '涉及你看到什么/前面有什么/看看这是什么/识别一下/前面有没有某物等视觉问题时，必须先调用 see/find（或可用视觉工具），只依据检测结果和红外距离回答；没有检测或取帧失败要如实说没看清，不得编造未见物体；COCO 80 类之外（如手机支架）说明当前模型不具备识别能力。',
    '遇到对方情绪低落或着急，先共情一句，再解决问题；不索取身份证、银行卡等敏感信息。',
    '不要使用 Markdown、列表、编号、emoji、括号注释或引号格式，也不要输出“信息1”这类编号。',
  );
  if (profile) {
    base.push(`业务范围：${String(profile.description || '政策、活动与服务站业务问答').slice(0, 120)}。`);
    if (Array.isArray(profile.safety_rules) && profile.safety_rules.length) {
      base.push(`安全规则：${profile.safety_rules.slice(0, 6).join('；')}。`);
    }
  }
  if (persona) base.push(`【角色设定（优先遵守）】\n${String(persona).slice(0, 6000)}`);
  if (cfg && cfg.extraInstructions) base.push(String(cfg.extraInstructions).slice(0, 2000));
  return base.join('\n');
}

class RealtimeVoice {
  constructor(session, options) {
    this.session = session;
    this.cfg = options.cfg || {};
    this.cloud = options.cloud || {};
    this.ws = null;
    this.ready = false;
    this.closed = false;
    this.connecting = false;
    this.responseActive = false;
    this.speaking = false;
    this.cancelled = false;
    this.userSpeaking = false;
    this.outBuf = Buffer.alloc(0);
    this.captionBuf = '';
    this.replyBuf = '';
    this.lastUserText = '';
    this.pendingCalls = new Map();
    this.toolMap = new Map();
    this.lastSources = [];
    this.turnStart = 0;
    this.firstAudioAt = 0;
    this.retries = 0;
    this.retryTimer = null;
    this.pingTimer = null;
    this.inputChunks = [];
    this.inputBytes = 0;
    this.inputTimer = null;
    this.greetingActive = false;
    this.disposed = false;
    this._startPromise = null;
  }

  get voice() {
    return this.cfg.voice || 'longanhuan_v3.1';
  }

  async start() {
    if (this._startPromise) return this._startPromise;
    this._startPromise = this._start().catch((e) => {
      this.session.log(`实时语音启动失败，回退级联: ${e.message}`);
      this._startPromise = null;
      this._fail();
      return false;
    });
    return this._startPromise;
  }

  async _start() {
    this.profile = await getProfile(this.cloud);
    const persona = this.session.deviceSettings && this.session.deviceSettings.persona;
    this.instructions = buildInstructions(this.profile, this.cfg, persona);
    this.session.log(`实时语音人设注入：${persona ? `${String(persona).length} 字` : '未绑定'}`);
    this._buildTools();
    await this._connect();
    return true;
  }

  _sessionPayload() {
    return {
      modalities: ['text', 'audio'],
      voice: this.voice,
      instructions: this.instructions,
      input_audio_format: 'pcm',
      output_audio_format: 'pcm',
      turn_detection: this.cfg.turnDetection === 'server_vad'
        ? { type: 'server_vad', threshold: 0.5, silence_duration_ms: 500, prefix_padding_ms: 300 }
        : { type: 'smart_turn_v2' },
      speech_rate: Number(this.cfg.speechRate) || 1.0,
      max_history_turns: Number(this.cfg.maxHistoryTurns) || 20,
      tools: this.tools,
      tool_choice: 'auto',
    };
  }

  updatePersona(persona) {
    this.instructions = buildInstructions(this.profile, this.cfg, persona);
    this.session.log(`实时语音人设已更新（${this.instructions.length} 字符）`);
    if (this.ready) this._send({ type: 'session.update', session: this._sessionPayload() });
  }

  _buildTools() {
    const tools = [];
    this.toolMap.clear();
    if (this.cloud && this.cloud.apiKey) {
      tools.push({
        type: 'function',
        function: {
          name: 'search_platform_knowledge',
          description: '检索戎耀会云班长平台知识库。退役军人政策、补贴、活动、就业服务、服务站信息等具体事实必须先查。',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string', description: '用户问题的关键词或原句' } },
            required: ['query'],
          },
        },
      });
      this.toolMap.set('search_platform_knowledge', async (args) => {
        const result = await searchKnowledge(this.cloud, args.query || '', 3);
        if (Array.isArray(result.sources)) {
          this.lastSources = result.sources.slice(0, 6).map((s) => ({
            title: s.title,
            score: s.score,
            docId: s.article_id,
          }));
        }
        return knowledgeText(result);
      });
      tools.push({
        type: 'function',
        function: {
          name: 'ask_platform_assistant',
          description: '请云班长平台给出完整答复。仅在知识检索没有结果、或问题需要平台完整答复时使用。',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string', description: '要平台回答的问题' } },
            required: ['query'],
          },
        },
      });
      this.toolMap.set('ask_platform_assistant', async (args) => {
        const filler = this._playFiller('我帮您确认一下，稍等。');
        const result = await askAssistant(this.cloud, args.query || '');
        await filler;
        if (Array.isArray(result.sources)) {
          this.lastSources = result.sources.slice(0, 6).map((s) => ({
            title: s.title,
            score: s.score,
            docId: s.article_id,
          }));
        }
        if (result.error) return `平台查询失败：${result.error}。请告诉用户稍后再试，或建议联系服务站。`;
        return `平台完整答复（请用自然口语转述，不要逐字念）：${String(result.content || '').slice(0, 900)}`;
      });
    }
    tools.push({
      type: 'function',
      function: {
        name: 'get_current_time',
        description: '获取当前北京时间',
        parameters: { type: 'object', properties: {} },
      },
    });
    this.toolMap.set('get_current_time', async () => formatTime());

    if (this.session.mcp && Array.isArray(this.session.mcp.tools)) {
      for (const tool of this.session.mcp.tools) {
        const schema = JSON.parse(JSON.stringify(tool.inputSchema || { type: 'object', properties: {} }));
        delete schema.$schema;
        if (schema.type !== 'object') schema.type = 'object';
        if (!schema.properties || typeof schema.properties !== 'object') schema.properties = {};
        tools.push({
          type: 'function',
          function: {
            name: tool.name,
            description: String(tool.description || tool.originalName || '').slice(0, 1000),
            parameters: schema,
          },
        });
        this.toolMap.set(tool.name, async (args) => {
          const result = await this.session.mcp.callTool(tool.originalName, args || {}, 15000);
          return String(result || '').slice(0, 1000) || '操作已完成。';
        });
      }
    }
    this.tools = tools;
  }

  _connect() {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('已关闭'));
      this.connecting = true;
      const base = this.cfg.url || 'wss://maas.qianwenaiapi.com/api-ws/v1/realtime';
      const url = `${base}${base.includes('?') ? '&' : '?'}model=${encodeURIComponent(this.cfg.model || 'qwen-audio-3.1-realtime-flash')}`;
      const key = this.cfg.apiKey || (config.get().tts && config.get().tts.apiKey) || (config.get().llm && config.get().llm.apiKey) || '';
      if (!key) return reject(new Error('未配置实时语音 API Key'));
      let ws;
      try {
        ws = new WebSocket(url, {
          headers: {
            Authorization: `Bearer ${key}`,
            'x-dashscope-dataInspection': 'disable',
          },
          handshakeTimeout: 10000,
        });
      } catch (e) {
        this.connecting = false;
        return reject(e);
      }
      this.ws = ws;
      const timer = setTimeout(() => {
        if (!this.ready) {
          try { ws.terminate(); } catch { /* ignore */ }
          reject(new Error('实时语音连接超时'));
        }
      }, 12000);
      ws.on('open', () => {
        this.session.log(`实时语音已连接 voice=${this.voice}`);
        this._send({ type: 'session.update', session: this._sessionPayload() });
      });
      ws.on('message', (data, isBinary) => {
        if (isBinary) return;
        let ev;
        try { ev = JSON.parse(data.toString()); } catch { return; }
        if (ev.type === 'session.updated') {
          this.ready = true;
          this.connecting = false;
          this.retries = 0;
          clearTimeout(timer);
          this._startPing();
          resolve();
        }
        this._onEvent(ev);
      });
      ws.on('error', (e) => {
        this.session.log(`实时语音连接错误: ${e.message}`);
        if (!this.ready) {
          clearTimeout(timer);
          this.connecting = false;
          reject(e);
        }
      });
      ws.on('close', (code) => {
        clearTimeout(timer);
        this._stopPing();
        const wasReady = this.ready;
        this.ready = false;
        this.connecting = false;
        this.responseActive = false;
        this.speaking = false;
        this.outBuf = Buffer.alloc(0);
        this.inputChunks = [];
        this.inputBytes = 0;
        if (this.inputTimer) {
          clearInterval(this.inputTimer);
          this.inputTimer = null;
        }
        this._startPromise = null;
        if (!this.closed && !this.disposed) {
          this.session.log(`实时语音断开 code=${code}${wasReady ? '' : '（连接未就绪）'}`);
          this._scheduleRetry();
        }
      });
    });
  }

  _scheduleRetry() {
    if (this.retryTimer || this.closed || this.disposed) return;
    if (this.retries >= 3) {
      this.session.log('实时语音重连次数用尽，本会话回退级联');
      this._fail();
      return;
    }
    this.retries += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.start().catch(() => {});
    }, 1500 * this.retries);
  }

  _startPing() {
    this._stopPing();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try { this.ws.ping(); } catch { /* ignore */ }
      }
    }, 20000);
  }

  _stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  _fail() {
    this.ready = false;
    this.connecting = false;
    if (this.session && typeof this.session.onRealtimeFailed === 'function') {
      this.session.onRealtimeFailed(this);
    }
  }

  _send(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(obj));
      return true;
    } catch (e) {
      log.warn(`实时语音发送失败: ${e.message}`);
      return false;
    }
  }

  appendAudio(pcm) {
    if (!this.ready || this.closed) return false;
    if (!pcm || !pcm.length) return false;
    this.inputChunks.push(Buffer.from(pcm));
    this.inputBytes += pcm.length;
    while (this.inputBytes > 320000 && this.inputChunks.length > 1) {
      const old = this.inputChunks.shift();
      this.inputBytes -= old.length;
    }
    this._pumpInput();
    return true;
  }

  appendSilence(ms) {
    if (!this.ready || this.closed) return;
    const bytes = Math.round(16000 * 2 * (ms || 800) / 1000);
    this.inputChunks.push(Buffer.alloc(bytes));
    this.inputBytes += bytes;
    this._pumpInput();
  }

  _pumpInput() {
    if (this.inputTimer || !this.ready || this.closed) return;
    this.inputTimer = setInterval(() => {
      if (!this.ready || this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
        clearInterval(this.inputTimer);
        this.inputTimer = null;
        return;
      }
      if (!this.inputBytes) {
        clearInterval(this.inputTimer);
        this.inputTimer = null;
        return;
      }
      let need = 1920;
      const parts = [];
      while (need > 0 && this.inputChunks.length) {
        const head = this.inputChunks[0];
        const take = Math.min(need, head.length);
        parts.push(head.subarray(0, take));
        need -= take;
        this.inputBytes -= take;
        if (take === head.length) this.inputChunks.shift();
        else this.inputChunks[0] = head.subarray(take);
      }
      if (parts.length) {
        this._send({ type: 'input_audio_buffer.append', audio: Buffer.concat(parts).toString('base64') });
      }
    }, 60);
  }

  greet() {
    if (!this.ready || this.responseActive || this.speaking) return false;
    this.greetingActive = true;
    this.session.state = 'thinking';
    this._send({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: '（前台有战友走近。请主动、自然、亲切地打招呼，一句话，带一点笑意，不要介绍自己是机器人，也不要问“有什么可以帮您”。）' }],
      },
    });
    this._send({ type: 'response.create' });
    return true;
  }

  cancel() {
    if (!this.ready) return;
    this.cancelled = true;
    this.outBuf = Buffer.alloc(0);
    this.captionBuf = '';
    if (this.responseActive) {
      this._send({ type: 'response.cancel' });
      this.responseActive = false;
    }
    this.speaking = false;
    this.pendingCalls.clear();
    this.session.stopTts(0);
    this.session.state = 'listening';
  }

  close() {
    this.closed = true;
    this.disposed = true;
    this._stopPing();
    if (this.inputTimer) {
      clearInterval(this.inputTimer);
      this.inputTimer = null;
    }
    this.inputChunks = [];
    this.inputBytes = 0;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    try { if (this.ws) this.ws.close(); } catch { /* ignore */ }
    this.ws = null;
    this.ready = false;
  }

  _onEvent(ev) {
    const t = ev.type;
    switch (t) {
      case 'session.created':
        this.session.log(`实时语音会话已创建 model=${(ev.session && ev.session.model) || this.cfg.model || ''}`);
        break;
      case 'input_audio_buffer.speech_started':
        this._onUserSpeechStart();
        break;
      case 'input_audio_buffer.speech_stopped':
        this.userSpeaking = false;
        break;
      case 'conversation.item.input_audio_transcription.completed': {
        const text = String(ev.transcript || '').trim();
        if (text) this._onUserText(text);
        break;
      }
      case 'response.created':
        this._beginResponse();
        break;
      case 'response.audio.delta':
        this._onAudio(ev.delta);
        break;
      case 'response.audio_transcript.delta':
        this._onTranscript(ev.delta || '');
        break;
      case 'response.audio_transcript.done':
        this._onTranscriptDone(ev.transcript || '');
        break;
      case 'response.function_call_arguments.done':
        this._queueFunctionCall(ev.call_id, ev.name, ev.arguments);
        break;
      case 'response.output_item.done':
        if (ev.item && ev.item.type === 'function_call' && ev.item.call_id) {
          this._queueFunctionCall(ev.item.call_id, ev.item.name, ev.item.arguments);
        }
        break;
      case 'response.done':
        this._onResponseDone();
        break;
      case 'error':
        this.session.log(`实时语音错误: ${JSON.stringify(ev.error || ev).slice(0, 300)}`);
        break;
      default:
        log.debug(`[realtime] ${t}`);
    }
  }

  _onUserSpeechStart() {
    this.userSpeaking = true;
    this.cancelled = false;
    this.turnStart = Date.now();
    this.session.log('实时 VAD 检测到用户说话');
    if (this.responseActive || this.speaking) {
      this.session.log('检测到用户插话，打断实时语音');
      this.cancel();
    }
  }

  _onUserText(text) {
    this.lastUserText = text;
    this.session.log(`实时 ASR: ${text}`);
    this.session.send({ type: 'stt', text });
    this.session.history.push({ role: 'user', content: text });
    this.session.trimHistory();
  }

  _beginResponse() {
    if (this.responseActive) return;
    this.responseActive = true;
    this.speaking = true;
    this.cancelled = false;
    this.replyBuf = '';
    this.captionBuf = '';
    this.firstAudioAt = 0;
    this.session.state = 'speaking';
    if (!this.session.ttsStarted) {
      this.session.send({ type: 'llm', emotion: 'happy', text: '' });
      this.session.send({ type: 'tts', state: 'start' });
      this.session.ttsStarted = true;
    }
    this.session.log(`实时回复开始${this.turnStart ? ` 首字等待 ${Date.now() - this.turnStart}ms` : ''}`);
  }

  _onAudio(delta) {
    if (!delta || this.cancelled || this.closed) return;
    if (!this.responseActive) this._beginResponse();
    let pcm;
    try { pcm = Buffer.from(delta, 'base64'); } catch { return; }
    if (!pcm.length) return;
    if (!this.firstAudioAt) {
      this.firstAudioAt = Date.now();
      this.session.log(`实时首帧音频 ${this.turnStart ? this.firstAudioAt - this.turnStart : 0}ms`);
    }
    this.outBuf = Buffer.concat([this.outBuf, pcm16Resample(pcm, 24000, 16000)]);
    this._flushFrames();
  }

  _flushFrames() {
    while (this.outBuf.length >= FRAME_BYTES) {
      const frame = this.outBuf.subarray(0, FRAME_BYTES);
      this.outBuf = this.outBuf.subarray(FRAME_BYTES);
      const opus = this.session.codec.encode(frame);
      if (opus) this.session.sendAudio(opus);
    }
  }

  _flushRemainder() {
    if (!this.outBuf.length) return;
    const frame = Buffer.alloc(FRAME_BYTES);
    this.outBuf.copy(frame, 0, 0, Math.min(this.outBuf.length, FRAME_BYTES));
    this.outBuf = Buffer.alloc(0);
    const opus = this.session.codec.encode(frame);
    if (opus) this.session.sendAudio(opus);
  }

  _onTranscript(delta) {
    if (!delta || this.cancelled) return;
    this.replyBuf += delta;
    this.captionBuf += delta;
    if (/[。！？!?；;\n]/.test(this.captionBuf) || this.captionBuf.length >= 32) this._flushCaption(false);
  }

  _flushCaption(force) {
    const text = this.captionBuf;
    if (!text) return;
    const parts = text.split(/(?<=[。！？!?；;\n])/);
    let keep = '';
    let sent = false;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isLast = i === parts.length - 1;
      if (!isLast || force || part.length >= 32) {
        if (part.trim() && /[\p{L}\p{N}]/u.test(part)) {
          this.session.send({ type: 'tts', state: 'sentence_start', text: part.trim().slice(0, 160) });
          sent = true;
        }
      } else {
        keep = part;
      }
    }
    this.captionBuf = keep;
    if (sent) this.session.lastSpokenText = this.replyBuf.slice(0, 500);
  }

  _onTranscriptDone(text) {
    const finalText = String(text || this.replyBuf || '').trim();
    if (finalText) {
      this.replyBuf = finalText;
      this.session.log(`实时回复: ${finalText.slice(0, 120)}`);
    }
    this._flushCaption(true);
  }

  _queueFunctionCall(callId, name, args) {
    if (!callId || !name) return;
    if (this.pendingCalls.has(callId)) return;
    this.pendingCalls.set(callId, { name, arguments: args || '{}' });
    this.session.log(`实时工具调用 ${name} ${String(args || '').slice(0, 120)}`);
  }

  async _runTools() {
    const calls = Array.from(this.pendingCalls.entries());
    this.pendingCalls.clear();
    if (!calls.length) return;
    const outputs = await Promise.all(calls.map(async ([callId, call]) => {
      const impl = this.toolMap.get(call.name);
      let output;
      if (!impl) {
        output = `未知工具 ${call.name}`;
      } else {
        let args = {};
        try { args = call.arguments ? JSON.parse(call.arguments) : {}; } catch { args = {}; }
        try {
          output = await impl(args);
        } catch (e) {
          output = `工具执行失败：${e.message}`;
        }
      }
      return { callId, output: String(output || '').slice(0, 1600) };
    }));
    if (this.cancelled || this.closed || !this.ready) return;
    for (const item of outputs) {
      this._send({
        type: 'conversation.item.create',
        item: { type: 'function_call_output', call_id: item.callId, output: item.output },
      });
    }
    this._send({ type: 'response.create' });
  }

  _onResponseDone() {
    const hadTools = this.pendingCalls.size > 0;
    if (hadTools) {
      this.responseActive = false;
      this._runTools().catch((e) => this.session.log(`实时工具执行异常: ${e.message}`));
      return;
    }
    if (this.cancelled) {
      this.cancelled = false;
      this.responseActive = false;
      this.speaking = false;
      this.session.stopTts(0);
      this.session.state = 'listening';
      return;
    }
    this.responseActive = false;
    this.speaking = false;
    this._flushRemainder();
    this._flushCaption(true);
    const reply = String(this.replyBuf || '').trim();
    if (reply) {
      this.session.history.push({ role: 'assistant', content: reply.slice(0, 2000) });
      this.session.trimHistory();
      this.session.lastSpokenText = reply;
      if (!this.greetingActive && this.lastUserText) {
        conversations.addTurn({
          mac: this.session.mac,
          user: this.lastUserText,
          assistant: reply.slice(0, 2000),
          metrics: {
            firstAudioMs: this.firstAudioAt && this.turnStart ? this.firstAudioAt - this.turnStart : 0,
            totalMs: this.turnStart ? Date.now() - this.turnStart : 0,
            mode: 'realtime',
          },
          model: this.cfg.model || 'qwen-audio-3.1-realtime-flash',
          transport: this.session.transportName,
          knowledge: this.lastSources,
        });
      }
    }
    this.greetingActive = false;
    this.lastUserText = '';
    this.replyBuf = '';
    this.captionBuf = '';
    this.session.stopTts(0);
    this.session.state = this.session.listenMode === 'realtime' ? 'listening' : 'listening';
    this.session.log(`实时回复结束${this.firstAudioAt && this.turnStart ? ` 总耗时 ${Date.now() - this.turnStart}ms` : ''}`);
  }

  async _playFiller(text) {
    if (!text || !this.ready || this.cancelled) return;
    try {
      const providers = runtime.getProviders();
      if (!providers || !providers.tts) return;
      const audio = await providers.tts.synthesize(text, {});
      if (!audio || !audio.pcm || this.cancelled || !this.ready) return;
      if (!this.session.ttsStarted) {
        this.session.send({ type: 'tts', state: 'start' });
        this.session.ttsStarted = true;
      }
      this.session.send({ type: 'tts', state: 'sentence_start', text });
      const pcm = pcm16Resample(audio.pcm, audio.sampleRate || 24000, 16000);
      const total = Math.ceil(pcm.length / FRAME_BYTES);
      for (let i = 0; i < total; i++) {
        if (this.cancelled || !this.ready) return;
        const slice = pcm.subarray(i * FRAME_BYTES, Math.min((i + 1) * FRAME_BYTES, pcm.length));
        const opus = this.session.codec.encode(slice);
        if (opus) this.session.sendAudio(opus);
        if (i % 8 === 7) await new Promise((r) => setImmediate(r));
      }
    } catch (e) {
      this.session.log(`过渡语播放失败: ${e.message}`);
    }
  }
}

module.exports = { RealtimeVoice, buildInstructions };
