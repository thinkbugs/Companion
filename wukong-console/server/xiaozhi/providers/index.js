'use strict';

const config = require('../config');
const cache = require('../tts-cache');
const { DashScopeAsr } = require('./asr');
const { DashScopeTts } = require('./tts');
const { OpenAiLlm } = require('./llm');
const { MockAsr, MockLlm, MockTts } = require('./mock');
const { SapiTts } = require('./sapi');
const { CloudChat } = require('./cloud-chat');

class CachedTts {
  constructor(inner) {
    this.inner = inner;
  }

  async synthesize(text, opts) {
    const cfg = config.get();
    if (!cfg.ttsCache || cfg.ttsCache.enabled === false) {
      return this.inner.synthesize(text, opts);
    }
    const voice = (opts && opts.voice) || cfg.tts.voice;
    const key = cache.keyOf([cfg.tts.provider || 'dashscope', cfg.tts.url, cfg.tts.model, voice, text]);
    const hit = cache.get(key);
    if (hit) {
      return { ...hit, latencyMs: 0, cached: true };
    }
    cache.noteMiss();
    const audio = await this.inner.synthesize(text, opts);
    cache.set(key, { pcm: audio.pcm, sampleRate: audio.sampleRate, bytes: audio.bytes });
    return { ...audio, cached: false };
  }
}

function createProviders() {
  const cfg = config.get();
  const mock = config.isMockMode();
  const provider = String(cfg.tts.provider || 'dashscope').toLowerCase();
  let ttsInner;
  if (provider === 'sapi' || (mock && process.env.XIAOZHI_MOCK_TTS === 'sapi')) {
    ttsInner = new SapiTts(cfg.tts);
  } else if (mock) {
    ttsInner = new MockTts(cfg.tts.sampleRate || 24000);
  } else {
    ttsInner = new DashScopeTts(cfg.tts);
  }
  if (mock) {
    return {
      mock: true,
      cloud: false,
      asr: new MockAsr(),
      tts: new CachedTts(ttsInner),
      llm: new MockLlm(),
      planner: null,
    };
  }
  const cloudMode = cfg.chat && cfg.chat.provider === 'cloud';
  const localLlm = new OpenAiLlm(cfg.llm);
  return {
    mock: false,
    cloud: cloudMode,
    cloudCfg: cfg.chat && cfg.chat.cloud,
    asr: new DashScopeAsr(cfg.asr),
    tts: new CachedTts(ttsInner),
    llm: cloudMode ? new CloudChat(cfg.chat.cloud) : localLlm,
    planner: cloudMode ? localLlm : null,
  };
}

module.exports = { createProviders, CachedTts };
