'use strict';

const log = require('../logger');

class OpenAiLlm {
  constructor(cfg) {
    this.cfg = cfg;
  }

  get endpoint() {
    const base = (this.cfg.baseUrl || '').replace(/\/+$/, '');
    return `${base}/chat/completions`;
  }

  async *streamChat(messages, opts) {
    const cfg = this.cfg;
    const options = opts || {};
    const body = {
      model: cfg.model,
      messages,
      temperature: options.temperature !== undefined ? options.temperature : cfg.temperature,
      max_tokens: options.maxTokens || cfg.maxTokens,
      stream: true,
    };
    if (typeof cfg.enableThinking === 'boolean') {
      body.enable_thinking = cfg.enableThinking;
    }
    if (options.tools && options.tools.length) {
      body.tools = options.tools;
      body.tool_choice = 'auto';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs || 60000);
    const onAbort = () => controller.abort();
    if (options.signal) options.signal.addEventListener('abort', onAbort, { once: true });

    let res;
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await fetch(this.endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        break;
      } catch (e) {
        const aborted = e.name === 'AbortError' || (options.signal && options.signal.aborted);
        if (!aborted && attempt === 0) {
          log.warn(`LLM 网络错误，重试一次: ${e.message}`);
          await new Promise((r) => setTimeout(r, 300));
          continue;
        }
        clearTimeout(timer);
        if (options.signal) options.signal.removeEventListener('abort', onAbort);
        const msg = aborted ? 'LLM 请求超时或已取消' : `LLM 请求失败: ${e.message}`;
        log.warn(msg);
        yield { type: 'error', error: msg };
        return;
      }
    }

    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener('abort', onAbort);
      const msg = `LLM HTTP ${res.status}: ${text.slice(0, 300)}`;
      log.warn(msg);
      yield { type: 'error', error: msg };
      return;
    }

    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let content = '';
    const toolCalls = new Map();

    try {
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).replace(/\r$/, '');
          buffer = buffer.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let json;
          try { json = JSON.parse(payload); } catch { continue; }
          const choice = json.choices && json.choices[0];
          if (!choice) continue;
          const delta = choice.delta || {};
          if (typeof delta.content === 'string' && delta.content) {
            content += delta.content;
            yield { type: 'delta', text: delta.content };
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const key = tc.index !== undefined ? tc.index : 0;
              if (!toolCalls.has(key)) toolCalls.set(key, { id: '', name: '', arguments: '' });
              const cur = toolCalls.get(key);
              if (tc.id) cur.id = tc.id;
              if (tc.function) {
                if (tc.function.name) cur.name += tc.function.name;
                if (tc.function.arguments) cur.arguments += tc.function.arguments;
              }
            }
            yield { type: 'tool_delta' };
          }
        }
      }
    } catch (e) {
      if (e.name !== 'AbortError') log.warn(`LLM 流读取中断: ${e.message}`);
    } finally {
      clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener('abort', onAbort);
    }

    if (toolCalls.size) {
      const calls = [...toolCalls.values()].filter((c) => c.name);
      yield { type: 'tool_calls', calls, content };
      return;
    }
    yield { type: 'done', content };
  }
}

module.exports = { OpenAiLlm };
