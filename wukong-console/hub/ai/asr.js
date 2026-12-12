'use strict';

const config = require('../config');
const { DashScopeAsr } = require('../../server/xiaozhi/providers/asr');

function wavFromPcm16(pcm, sampleRate = 16000, channels = 1) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function transcribe(pcm, opts = {}) {
  if (!Buffer.isBuffer(pcm) || pcm.length === 0) throw new Error('PCM 数据为空');
  if (pcm.length % 2 !== 0) throw new Error('PCM16 字节数必须为偶数');
  const provider = config.get().providers.asr || {};
  if (!provider.apiKey) throw new Error('ASR provider 未配置 apiKey');
  const cfg = {
    ...provider,
    language: String(opts.lang || provider.language || 'zh'),
    enableItn: provider.enableItn !== false,
  };
  const engine = new DashScopeAsr(cfg);
  const r = await engine.transcribe(wavFromPcm16(pcm, Number(opts.sampleRate) || 16000, 1));
  if (r.error) throw new Error(r.error);
  return { text: r.text || '', latencyMs: r.latencyMs || 0 };
}

module.exports = { transcribe, wavFromPcm16 };
