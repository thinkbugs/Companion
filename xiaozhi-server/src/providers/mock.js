'use strict';

const { EventEmitter } = require('events');

// Development-only providers. Enabled exclusively by XIAOZHI_MOCK_PROVIDERS=1.
// They exist so the wire protocol, VAD, framing and audio delivery can be tested
// without vendor keys. The console shows a "模拟模式" banner whenever they are active.

class MockAsr {
  async transcribe() {
    await new Promise((r) => setTimeout(r, 150));
    return process.env.XIAOZHI_MOCK_ASR_TEXT || '你好云班长，请介绍一下你自己。';
  }
}

class MockLlm {
  async *streamChat(messages, opts) {
    const hasToolResult = messages.some((m) => m.role === 'tool');
    const toolMode = process.env.XIAOZHI_MOCK_TOOL_CALL;
    const toolNames = new Set(((opts && opts.tools) || []).map((t) => t.function && t.function.name));
    if (toolMode === '2' && toolNames.has('remember_memory') && !hasToolResult) {
      yield {
        type: 'tool_calls',
        content: '',
        calls: [{ id: 'call_mock_mem', name: 'remember_memory', arguments: '{"text":"陈鑫喜欢听红歌，尤其是《我是一个兵》"}' }],
      };
      return;
    }
    if (toolMode === '1' && !hasToolResult) {
      if (toolNames.has('self_play_action')) {
        yield {
          type: 'tool_calls',
          content: '',
          calls: [{ id: 'call_mock_action', name: 'self_play_action', arguments: '{"actionId":"011"}' }],
        };
        return;
      }
      if (toolNames.has('self_AIControl')) {
        yield {
          type: 'tool_calls',
          content: '',
          calls: [{ id: 'call_mock_1', name: 'self_AIControl', arguments: '{"action_type":99}' }],
        };
        return;
      }
    }
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const text = lastUser && lastUser.content && String(lastUser.content).length > 40
      ? '这是模拟回复：我收到了你的问题。当前服务端运行在模拟模式，语音识别和语音合成都是本地生成的测试音频。'
      : '你好！我是这里的接待机器人。今天也可以帮你讲解政策、指路，或者陪你聊两句。有什么需要尽管说。';
    const chunks = text.match(/.{1,6}/g) || [text];
    for (const chunk of chunks) {
      await new Promise((r) => setTimeout(r, 25));
      yield { type: 'delta', text: chunk };
    }
    yield { type: 'done' };
  }
}

class MockTts extends EventEmitter {
  constructor(sampleRate) {
    super();
    this.sampleRate = sampleRate || 24000;
  }

  async synthesize(text) {
    const started = Date.now();
    const chars = Math.max(1, String(text).length);
    const ms = Math.min(3000, 90 * chars + 120);
    const samples = Math.round((ms / 1000) * this.sampleRate);
    const pcm = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i++) {
      const t = i / this.sampleRate;
      const env = Math.min(1, t / 0.02, (ms / 1000 - t) / 0.03);
      const v = Math.round(Math.sin(2 * Math.PI * 640 * t) * 2600 * Math.max(0, env));
      pcm.writeInt16LE(v, i * 2);
    }
    return { pcm, sampleRate: this.sampleRate, latencyMs: Date.now() - started, bytes: pcm.length };
  }
}

module.exports = { MockAsr, MockLlm, MockTts };
