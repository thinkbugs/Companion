'use strict';

const config = require('../config');
const log = require('../logger');
const { DashScopeTts } = require('./tts');

function providerList(cfg) {
  const primary = { ...cfg };
  const backups = Array.isArray(cfg.backups) ? cfg.backups : [];
  return [primary, ...backups].map((p, index) => ({
    ...primary,
    ...p,
    name: p.name || (index === 0 ? 'primary' : `backup-${index}`),
    _index: index,
  })).filter((p) => p.enabled !== false);
}

async function synthesize(text, overrides = {}) {
  const cfg = config.get().providers.tts;
  const list = providerList(cfg);
  const errors = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const ttsCfg = {
      ...p,
      voice: overrides.voice || p.voice,
      rate: overrides.rate !== undefined ? overrides.rate : p.rate,
      volume: overrides.volume !== undefined ? overrides.volume : p.volume,
      instruction: overrides.instruction || p.instruction,
    };
    try {
      const audio = await new DashScopeTts(ttsCfg).synthesize(text, {
        format: overrides.format,
        sampleRate: overrides.sampleRate,
      });
      if (i > 0 || errors.length) log.info(`TTS 主备切换成功：${p.name}（第 ${i + 1} 个）`);
      return { ...audio, provider: p.name, failover: i > 0 || errors.length ? 1 : 0 };
    } catch (e) {
      errors.push(`${p.name}: ${e.message}`);
      log.warn(`TTS 提供商失败 ${p.name}: ${e.message}`);
    }
  }
  throw new Error(`所有 TTS 供应商不可用：${errors.join(' | ')}`);
}

module.exports = { synthesize, providerList };
