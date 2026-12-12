'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const log = require('./logger');
const { randomToken6 } = require('./util');

const DATA_DIR = process.env.XIAOZHI_DATA_DIR || path.join(__dirname, '..', '..', 'data', 'runtime');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

const DEFAULT_PROMPT = [
  '你是「云班长」，一台在退役军人服务站工作的智能接待机器人。',
  '说话简短、亲切、口语化，适合直接朗读：每次回复尽量控制在两三句话以内，不要使用 Markdown、列表或表情符号。',
  '你可以调用设备提供的动作工具（如前进、后退、转向、抬头、敬礼、做动作等）。只有在用户明确需要或你想增强互动时才调用；每次最多调用一个动作，参数要保守。',
  '涉及政策、优抚、安置等不确定的问题，不要编造，说明以服务站工作人员答复为准，并建议联系服务站。',
  '如果用户表达情绪低落、遇到困难，先共情安抚，再给出可执行的建议。',
  '回复中不要说出唤醒词「云班长」，不要用「我是云班长」自我介绍；需要自称时用「我」或「这里的接待机器人」，避免机器人听到自己的声音反复唤醒。',
].join('\n');

function defaults() {
  return {
    server: {
      httpPort: 8002,
      mqttPort: 1883,
      udpPort: 8884,
      publicHost: '',
    },
    admin: {
      token: randomToken6(),
    },
    llm: {
      baseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
      model: 'qwen4-max',
      apiKey: '',
      enableThinking: false,
      temperature: 0.7,
      maxTokens: 512,
      maxToolRounds: 3,
      timeoutMs: 60000,
    },
    asr: {
      url: 'https://cn-beijing.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation',
      model: 'qwen3-asr-flash',
      apiKey: '',
      language: 'zh',
      enableItn: true,
      timeoutMs: 25000,
    },
    tts: {
      provider: 'dashscope',
      url: 'wss://cn-beijing.maas.qianwenaiapi.com/api-ws/v1/inference',
      model: 'qwen-audio-3.1-tts-plus',
      apiKey: '',
      voice: 'longanhuan_v3.1',
      voices: [
        { id: 'longanhuan_v3.1', name: '龙安欢（女·亲切）' },
        { id: 'longanlingxin_v3.1', name: '龙安灵心（女·知心）' },
        { id: 'longanfengyue_v3.1', name: '龙安风悦（女·自然）' },
        { id: 'xunanchuan_v3.1', name: '许南川（男·磁性）' },
      ],
      sapiVoice: 'Microsoft Huihui Desktop',
      sampleRate: 24000,
      volume: 60,
      rate: 1,
      instruction: '语气亲切、温暖，带一点自然的笑意，像面对面聊天，语速适中，不要像播报。',
      timeoutMs: 30000,
    },
    chat: {
      provider: 'local',
      cloud: {
        baseUrl: 'https://www.rongyaohui.com.cn/api/robot/open/v1',
        apiKey: '',
        profileCode: 'service_consultant',
        actionPlanner: true,
        timeoutMs: 60000,
      },
    },
    voice: {
      engine: 'cascade',
      realtime: {
        enabled: true,
        url: 'wss://maas.qianwenaiapi.com/api-ws/v1/realtime',
        model: 'qwen-audio-3.1-realtime-flash',
        apiKey: '',
        voice: 'longanhuan_v3.1',
        speechRate: 1.06,
        turnDetection: 'server_vad',
        maxHistoryTurns: 20,
        greeting: true,
        extraInstructions: '',
      },
    },
    device: {
      frontDesk: true,
      distanceCheck: true,
    },
    pipeline: {
      minRms: 260,
      speechStartFrames: 2,
      endpointSilenceMs: 600,
      minSpeechMs: 360,
      maxUtteranceMs: 20000,
      prerollMs: 240,
      followUpMs: 0,
    },
    prompt: DEFAULT_PROMPT,
    transports: {
      ws: true,
      mqtt: true,
    },
    ota: {
      firmwareVersion: '',
      firmwareUrl: '',
      wsToken: '',
      activation: false,
    },
    mqtt: {
      signatureKey: crypto.randomBytes(16).toString('hex'),
      requireSignature: false,
    },
    memory: {
      enabled: true,
      maxInject: 20,
    },
    knowledge: {
      enabled: true,
      topK: 3,
      minScore: 0.8,
      maxInjectChars: 1400,
    },
    ttsCache: {
      enabled: true,
      maxItems: 80,
      maxBytes: 12 * 1024 * 1024,
    },
    voiceReply: {
      apology: '抱歉，网络不太稳定，请稍后再试。',
      empty: '我没听清，请再说一遍。',
      greeting: '您好，欢迎来到退役军人服务站，请问有什么可以帮您的吗？',
      greetings: [
        '您好，欢迎来到退役军人服务站，请问有什么可以帮您的吗？',
        '欢迎光临，我是这里的接待机器人，可以帮您查政策、找工作或了解活动。',
        '您好呀，需要了解政策咨询、就业服务还是站内活动？',
        '欢迎来到服务站，有什么想了解的随时问我。',
      ],
    },
  };
}

function deepMerge(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  for (const key of Object.keys(patch)) {
    const value = patch[key];
    if (value === undefined) continue;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (!base[key] || typeof base[key] !== 'object') base[key] = {};
      deepMerge(base[key], value);
    } else {
      base[key] = value;
    }
  }
  return base;
}

function ensureDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function load() {
  ensureDir();
  let cfg = defaults();
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      deepMerge(cfg, raw);
    } catch (e) {
      log.error('config.json 解析失败，使用默认配置:', e.message);
    }
  }
  if (!cfg.admin.token) cfg.admin.token = randomToken6();
  if (process.env.DASHSCOPE_API_KEY) {
    if (!cfg.asr.apiKey) cfg.asr.apiKey = process.env.DASHSCOPE_API_KEY;
    if (!cfg.tts.apiKey) cfg.tts.apiKey = process.env.DASHSCOPE_API_KEY;
    if (cfg.voice && cfg.voice.realtime && !cfg.voice.realtime.apiKey) {
      cfg.voice.realtime.apiKey = process.env.DASHSCOPE_API_KEY;
    }
  }
  if (process.env.LLM_API_KEY) cfg.llm.apiKey = process.env.LLM_API_KEY;
  if (process.env.RYH_OPEN_API_KEY && !cfg.chat.cloud.apiKey) cfg.chat.cloud.apiKey = process.env.RYH_OPEN_API_KEY;
  if (process.env.DEEPSEEK_API_KEY && !cfg.llm.apiKey) cfg.llm.apiKey = process.env.DEEPSEEK_API_KEY;
  if (process.env.XIAOZHI_HTTP_PORT) cfg.server.httpPort = Number(process.env.XIAOZHI_HTTP_PORT) || cfg.server.httpPort;
  if (process.env.XIAOZHI_MQTT_PORT) cfg.server.mqttPort = Number(process.env.XIAOZHI_MQTT_PORT) || cfg.server.mqttPort;
  if (process.env.XIAOZHI_UDP_PORT) cfg.server.udpPort = Number(process.env.XIAOZHI_UDP_PORT) || cfg.server.udpPort;
  save(cfg);
  return cfg;
}

function save(cfg) {
  ensureDir();
  const tmp = CONFIG_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, CONFIG_PATH);
}

let current = null;

function get() {
  if (!current) current = load();
  return current;
}

function update(patch) {
  const cfg = get();
  const next = JSON.parse(JSON.stringify(cfg));
  deepMerge(next, patch);
  current = next;
  save(current);
  return current;
}

function masked(cfg) {
  const c = cfg || get();
  const clone = JSON.parse(JSON.stringify(c));
  const mask = (obj) => {
    if (obj.apiKey) {
      obj.apiKeySet = true;
      obj.apiKeyLast4 = String(obj.apiKey).slice(-4);
      obj.apiKey = '';
    } else {
      obj.apiKeySet = false;
      obj.apiKeyLast4 = '';
    }
  };
  mask(clone.llm);
  mask(clone.asr);
  mask(clone.tts);
  if (clone.chat && clone.chat.cloud) mask(clone.chat.cloud);
  if (clone.voice && clone.voice.realtime) mask(clone.voice.realtime);
  if (clone.admin) clone.admin = { tokenSet: !!clone.admin.token };
  if (clone.mqtt) delete clone.mqtt.signatureKey;
  return clone;
}

function applyApiKeyUpdates(patch) {
  if (patch.chat && patch.chat.cloud) {
    const c = patch.chat.cloud;
    delete c.apiKeySet;
    delete c.apiKeyLast4;
    if (typeof c.apiKey === 'string') {
      if (c.apiKey.trim()) c.apiKey = c.apiKey.trim();
      else delete c.apiKey;
    }
    if (c.clearApiKey === true) c.apiKey = '';
    delete c.clearApiKey;
  }
  if (patch.voice && patch.voice.realtime) {
    const r = patch.voice.realtime;
    delete r.apiKeySet;
    delete r.apiKeyLast4;
    if (typeof r.apiKey === 'string') {
      if (r.apiKey.trim()) r.apiKey = r.apiKey.trim();
      else delete r.apiKey;
    }
    if (r.clearApiKey === true) r.apiKey = '';
    delete r.clearApiKey;
  }
  for (const group of ['llm', 'asr', 'tts']) {
    const p = patch[group];
    if (!p) continue;
    delete p.apiKeySet;
    delete p.apiKeyLast4;
    if (typeof p.apiKey === 'string') {
      if (p.apiKey.trim()) p.apiKey = p.apiKey.trim();
      else delete p.apiKey;
    }
    if (p.clearApiKey === true) {
      p.apiKey = '';
      delete p.clearApiKey;
    } else {
      delete p.clearApiKey;
    }
  }
  if (patch.admin) {
    delete patch.admin.tokenSet;
    if (!patch.admin.token) delete patch.admin.token;
  }
  if (patch.mqtt) delete patch.mqtt.signatureKey;
  return patch;
}

function isMockMode() {
  return process.env.XIAOZHI_MOCK_PROVIDERS === '1';
}

module.exports = {
  DATA_DIR,
  CONFIG_PATH,
  DEFAULT_PROMPT,
  get,
  update,
  save,
  masked,
  applyApiKeyUpdates,
  isMockMode,
};
