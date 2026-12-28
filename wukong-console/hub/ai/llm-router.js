'use strict';

const config = require('../config');
const log = require('../logger');
const { OpenAiLlm } = require('./llm');

function providerList(cfg) {
  const primary = { ...cfg };
  const backups = Array.isArray(cfg.backups) ? cfg.backups : [];
  return [primary, ...backups].map((p, index) => ({
    ...p,
    name: p.name || (index === 0 ? 'primary' : `backup-${index}`),
    _index: index,
  })).filter((p) => p.enabled !== false);
}

async function call(messages, tools, opts = {}) {
  const cfg = config.get().providers.llm;
  const list = providerList(cfg);
  const errors = [];
  let deltaSeen = false;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const llm = new OpenAiLlm(p);
    let content = '';
    let toolCalls = [];
    let error = '';
    let firstAt = 0;
    deltaSeen = false;
    try {
      for await (const ev of llm.streamChat(messages, { ...opts, tools })) {
        if (ev.type === 'delta') {
          if (!firstAt) firstAt = Date.now();
          deltaSeen = true;
          content += ev.text;
          if (opts.onDelta) opts.onDelta(ev.text);
        } else if (ev.type === 'tool_delta') {
          if (opts.onToolDelta) opts.onToolDelta();
        } else if (ev.type === 'tool_calls') {
          toolCalls = ev.calls || [];
          if (ev.content) content = ev.content;
        } else if (ev.type === 'error') {
          error = ev.error;
        } else if (ev.type === 'done') {
          content = ev.content || content;
        }
      }
    } catch (e) {
      error = e.message;
    }
    if (!error) {
      if (i > 0 || errors.length) log.info(`LLM 主备切换成功：${p.name}（第 ${i + 1} 个）`);
      return { content, toolCalls, provider: p.name, providerIndex: i, failover: i > 0 || errors.length ? 1 : 0, firstAt, errors };
    }
    errors.push(`${p.name}: ${error}`);
    log.warn(`LLM 提供商失败 ${p.name}: ${error}`);
    if (opts.onAttempt) opts.onAttempt({ index: i, provider: p.name, error });
    if (deltaSeen) {
      return { content, toolCalls, provider: p.name, providerIndex: i, failover: i > 0 ? 1 : 0, firstAt, error, errors };
    }
  }
  return {
    content: '', toolCalls: [], provider: '', providerIndex: -1, failover: 0, firstAt: 0,
    error: `所有模型不可用：${errors.join(' | ')}`, errors,
  };
}

module.exports = { call, providerList };
