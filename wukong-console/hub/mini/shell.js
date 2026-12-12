'use strict';

const pb = require('./protobuf');
const log = require('../logger');

const CMD_RUN_WHEEL = 4;
let seq = 1;

function normalizeReply(text) {
  const v = String(text || '').trim();
  return v === 'success.' || v === 'success' ? '' : v;
}

class ShellClient {
  constructor(ip, port = 8801) {
    this.ip = ip;
    this.port = port;
  }

  request(command, timeout = 15000) {
    const wsUrl = `ws://${this.ip}:${this.port}`;
    return new Promise((resolve, reject) => {
      let settled = false;
      let ws;
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { if (ws) ws.close(); } catch { /* ignore */ }
        if (err) reject(err); else resolve(value);
      };
      const timer = setTimeout(() => finish(new Error(`shell 超时（${timeout}ms）`)), timeout);
      try {
        ws = new WebSocket(wsUrl);
      } catch (e) {
        finish(new Error(`shell 连接失败：${e.message}`));
        return;
      }
      ws.addEventListener('open', () => {
        try {
          const msg = pb.encodeMessage({ id: String(seq++), command: CMD_RUN_WHEEL }, pb.fString(1, command));
          ws.send(pb.encodeBase64(msg));
        } catch (e) {
          finish(e);
        }
      });
      ws.addEventListener('message', (ev) => {
        try {
          const raw = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8');
          const msg = pb.decodeMessage(pb.decodeBase64(raw));
          const resp = pb.parseRunWheel(msg.body);
          finish(null, normalizeReply(resp.message));
        } catch (e) {
          finish(new Error(`shell 应答解析失败：${e.message}`));
        }
      });
      ws.addEventListener('error', () => finish(new Error(`shell 不可达（${this.ip}:${this.port}）`)));
      ws.addEventListener('close', () => { if (!settled) finish(new Error('shell 连接已关闭')); });
    });
  }

  async status() {
    const [battery, charging, firmware, model, uptime] = await Promise.all([
      this.request('cat /sys/class/power_supply/battery/capacity').catch(() => ''),
      this.request('cat /sys/class/power_supply/battery/status').catch(() => ''),
      this.request('getprop ro.build.display.id').catch(() => ''),
      this.request('getprop ro.product.model').catch(() => ''),
      this.request('uptime').catch(() => ''),
    ]);
    const level = Number(String(battery).replace(/[^0-9]/g, ''));
    const chargeText = String(charging || '');
    return {
      online: true,
      battery: Number.isFinite(level) ? level : null,
      charging: /charging/i.test(chargeText) && !/full/i.test(chargeText),
      firmware: String(firmware || '').trim(),
      model: String(model || '').trim(),
      uptime: String(uptime || '').trim().slice(0, 120),
      statusText: 'shell 通道在线',
      at: Date.now(),
    };
  }
}

module.exports = { ShellClient };

if (require.main === module) {
  const ip = process.argv[2] || '192.168.1.100';
  const shell = new ShellClient(ip);
  shell.status().then((s) => console.log(s)).catch((e) => { log.error(e.message); process.exit(1); });
}
