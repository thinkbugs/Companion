'use strict';

const log = require('../logger');

function parseEventBlock(block) {
  let event = 'message';
  const dataLines = [];
  for (const raw of block.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
  }
  if (!dataLines.length) return null;
  return { event, data: dataLines.join('\n') };
}

class CloudChat {
  constructor(cfg) {
    this.cfg = cfg;
  }

  get endpoint() {
    return `${(this.cfg.baseUrl || '').replace(/\/+$/, '')}/chat`;
  }

  async *streamChat(messages, opts) {
    const cfg = this.cfg;
    const options = opts || {};
    const system = messages.find((m) => m && m.role === 'system');
    const rest = messages
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
      .slice(-11)
      .map((m) => ({ role: m.role, content: String(m.content || '').slice(0, 4000) }));
    if (!rest.length) {
      yield { type: 'error', error: '云端对话缺少 user 消息' };
      return;
    }
    const filtered = system
      ? [{ role: 'system', content: String(system.content || '').slice(0, 9000) }, ...rest]
      : rest;
    if (!cfg.apiKey) {
      yield { type: 'error', error: '未配置云班长 Open API Key' };
      return;
    }
    const body = { messages: filtered, stream: true };
    if (cfg.profileCode) body.profile_code = cfg.profileCode;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs || 60000);
    const onAbort = () => controller.abort();
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    let res;
    try {
      res = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (e) {
      clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener('abort', onAbort);
      const msg = e.name === 'AbortError' ? '云端对话超时或已取消' : `云端对话请求失败: ${e.message}`;
      log.warn(msg);
      yield { type: 'error', error: msg };
      return;
    }

    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener('abort', onAbort);
      const msg = `云端对话 HTTP ${res.status}: ${text.slice(0, 300)}`;
      log.warn(msg);
      yield { type: 'error', error: msg };
      return;
    }

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = await res.json().catch(() => null);
      clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener('abort', onAbort);
      const data = (json && json.data) || json || {};
      if (Array.isArray(data.sources) && options.onSources) options.onSources(data.sources);
      const content = String(data.content || '');
      if (content) yield { type: 'delta', text: content };
      yield { type: 'done', content };
      return;
    }

    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let content = '';
    let finished = false;

    try {
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const ev = parseEventBlock(block);
          if (!ev) continue;
          let data = null;
          try { data = JSON.parse(ev.data); } catch { continue; }
          if (ev.event === 'meta') {
            if (options.onMeta) options.onMeta(data);
          } else if (ev.event === 'sources') {
            const list = Array.isArray(data) ? data : (data.sources || data.items || []);
            if (options.onSources) options.onSources(list);
            yield { type: 'sources', sources: list };
          } else if (ev.event === 'delta') {
            const text = data.text || data.delta || '';
            if (text) {
              content += text;
              yield { type: 'delta', text };
            }
          } else if (ev.event === 'done') {
            if (data.model && options.onMeta) options.onMeta({ model: data.model });
            if (data.content) {
              if (!content && data.content !== content) {
                content = String(data.content);
                yield { type: 'delta', text: content };
              }
            }
            if (options.onDone) options.onDone(data);
            finished = true;
          } else if (ev.event === 'error') {
            const err = data.error ? (data.error.message || JSON.stringify(data.error)) : (data.message || '云端对话错误');
            log.warn(`云端对话错误: ${err}`);
            yield { type: 'error', error: err };
            finished = true;
          }
        }
      }
    } catch (e) {
      if (e.name !== 'AbortError') log.warn(`云端对话流中断: ${e.message}`);
    } finally {
      clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener('abort', onAbort);
    }

    if (!finished) {
      yield { type: 'done', content };
    } else {
      yield { type: 'done', content };
    }
  }
}

module.exports = { CloudChat, parseEventBlock };
