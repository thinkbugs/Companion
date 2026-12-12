'use strict';

const log = require('../logger');
const store = require('../store');

function extractText(output) {
  if (!output) return '';
  if (typeof output.text === 'string' && output.text.trim()) return output.text.trim();
  const choices = output.choices;
  if (Array.isArray(choices) && choices.length) {
    const content = choices[0].message && choices[0].message.content;
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
      const parts = content.map((c) => (typeof c === 'string' ? c : (c.text || c.content || ''))).filter(Boolean);
      if (parts.length) return parts.join('').trim();
    }
  }
  if (typeof output.sentence === 'string') return output.sentence.trim();
  return '';
}

class DashScopeAsr {
  constructor(cfg) {
    this.cfg = cfg;
  }

  _body(wavBase64, variant) {
    const audioBlock = variant === 'input_audio'
      ? { type: 'input_audio', input_audio: { data: `data:audio/wav;base64,${wavBase64}` } }
      : { audio: `data:audio/wav;base64,${wavBase64}` };
    const asrOptions = {};
    if (this.cfg.language) asrOptions.language = this.cfg.language;
    if (this.cfg.enableItn) asrOptions.enable_itn = true;
    return {
      model: this.cfg.model,
      input: {
        messages: [
          { role: 'system', content: [{ text: '' }] },
          { role: 'user', content: [audioBlock] },
        ],
      },
      parameters: {
        result_format: 'message',
        asr_options: asrOptions,
      },
    };
  }

  async transcribe(wavBuffer) {
    const started = Date.now();
    const b64 = wavBuffer.toString('base64');
    let variant = 'audio';
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs || 25000);
      let res;
      try {
        res = await fetch(this.cfg.url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.cfg.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(this._body(b64, variant)),
          signal: controller.signal,
        });
      } catch (e) {
        clearTimeout(timer);
        const msg = e.name === 'AbortError' ? 'ASR 请求超时' : `ASR 请求失败: ${e.message}`;
        log.warn(msg);
        return { text: '', error: msg, latencyMs: Date.now() - started };
      }
      clearTimeout(timer);
      const raw = await res.text();
      let json = null;
      try { json = JSON.parse(raw); } catch { /* keep raw */ }
      if (res.ok && json) {
        const text = extractText(json.output || json);
        store.stats.asrRequests++;
        return { text, latencyMs: Date.now() - started };
      }
      const detail = json ? `${json.code || ''} ${json.message || ''}` : raw.slice(0, 300);
      if (res.status === 400 && variant === 'audio' && /input_audio|audio/i.test(detail)) {
        log.warn(`ASR 400（${detail.trim()}），改用 input_audio 结构重试`);
        variant = 'input_audio';
        continue;
      }
      log.warn(`ASR 失败 HTTP ${res.status}: ${detail.trim()}`);
      return { text: '', error: `HTTP ${res.status} ${detail.trim()}`, latencyMs: Date.now() - started };
    }
    return { text: '', error: 'ASR 未返回结果', latencyMs: Date.now() - started };
  }
}

module.exports = { DashScopeAsr, extractText };
