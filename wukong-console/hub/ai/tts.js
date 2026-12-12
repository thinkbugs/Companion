'use strict';

const crypto = require('crypto');
const WebSocket = require('ws');
const log = require('../logger');

class DashScopeTts {
  constructor(cfg) {
    this.cfg = cfg;
  }

  synthesize(text, overrides) {
    const cfg = this.cfg;
    const opts = overrides || {};
    const sampleRate = opts.sampleRate || cfg.sampleRate || 24000;
    const voice = opts.voice || cfg.voice;
    const format = String(opts.format || cfg.format || 'pcm').toLowerCase();
    const started = Date.now();
    const taskId = crypto.randomUUID();

    return new Promise((resolve, reject) => {
      let settled = false;
      const chunks = [];
      let ws;
      let taskStarted = false;
      let sawError = null;
      const signal = opts.signal || null;

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(overallTimer);
        clearTimeout(startTimer);
        if (signal) signal.removeEventListener('abort', onAbort);
        try { if (ws) ws.close(); } catch { /* ignore */ }
        if (err) reject(err);
        else resolve(value);
      };
      const onAbort = () => finish(new Error('TTS 已取消'));
      if (signal) {
        if (signal.aborted) {
          reject(new Error('TTS 已取消'));
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const overallTimer = setTimeout(() => {
        finish(new Error(`TTS 超时（${cfg.timeoutMs || 30000}ms）`));
      }, cfg.timeoutMs || 30000);
      const startTimer = setTimeout(() => {
        finish(new Error(taskStarted ? 'TTS 音频接收超时' : 'TTS task-started 超时'));
      }, 12000);

      try {
        ws = new WebSocket(cfg.url, {
          headers: {
            Authorization: `Bearer ${cfg.apiKey}`,
            'X-DashScope-DataInspection': 'enable',
          },
          handshakeTimeout: 10000,
        });
      } catch (e) {
        finish(new Error(`TTS 连接失败: ${e.message}`));
        return;
      }

      ws.on('open', () => {
        ws.send(JSON.stringify({
          header: {
            action: 'run-task',
            task_id: taskId,
            streaming: 'duplex',
          },
          payload: {
            task_group: 'audio',
            task: 'tts',
            function: 'SpeechSynthesizer',
            model: cfg.model,
            parameters: {
              text_type: 'PlainText',
              voice,
              format,
              sample_rate: sampleRate,
              volume: cfg.volume || 60,
              rate: cfg.rate || 1,
              pitch: 1,
              instruction: (opts && opts.instruction) || cfg.instruction || undefined,
            },
            input: {},
          },
        }));
      });

      ws.on('message', (data, isBinary) => {
        if (settled) return;
        if (isBinary) {
          chunks.push(Buffer.from(data));
          return;
        }
        let msg;
        try { msg = JSON.parse(data.toString()); } catch { return; }
        const event = msg.header && msg.header.event;
        if (event === 'task-started') {
          taskStarted = true;
          clearTimeout(startTimer);
          ws.send(JSON.stringify({
            header: { action: 'continue-task', task_id: taskId, streaming: 'duplex' },
            payload: { input: { text } },
          }));
          ws.send(JSON.stringify({
            header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' },
            payload: { input: {} },
          }));
        } else if (event === 'result-generated') {
          const audio = msg.payload && msg.payload.output && msg.payload.output.audio;
          if (audio && audio.data) {
            try { chunks.push(Buffer.from(audio.data, 'base64')); } catch { /* ignore */ }
          }
        } else if (event === 'task-failed') {
          sawError = (msg.header && (msg.header.error_message || msg.header.error_code)) || 'task-failed';
          finish(new Error(`TTS 失败: ${sawError}`));
        } else if (event === 'task-finished') {
          let pcm = Buffer.concat(chunks);
          if (pcm.length > 4 && pcm.slice(0, 4).toString() === 'RIFF') pcm = pcm.slice(44);
          loggerFinish(pcm);
        }
      });

      const loggerFinish = (audio) => {
        if (!audio.length) {
          finish(new Error('TTS 返回空音频'));
          return;
        }
        finish(null, {
          audio,
          format,
          sampleRate,
          voice,
          bytes: audio.length,
          latencyMs: Date.now() - started,
        });
      };

      ws.on('close', () => {
        if (!settled) {
          if (chunks.length) {
            let pcm = Buffer.concat(chunks);
            if (pcm.length > 4 && pcm.slice(0, 4).toString() === 'RIFF') pcm = pcm.slice(44);
            if (pcm.length) {
              finish(null, { audio: pcm, format, sampleRate, voice, bytes: pcm.length, latencyMs: Date.now() - started });
              return;
            }
          }
          finish(new Error(sawError || 'TTS 连接意外关闭'));
        }
      });

      ws.on('error', (e) => {
        if (!settled) {
          log.warn(`TTS WebSocket 错误: ${e.message}`);
          finish(new Error(`TTS 连接错误: ${e.message}`));
        }
      });
    });
  }
}

module.exports = { DashScopeTts };
