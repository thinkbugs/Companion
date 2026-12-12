'use strict';

let seq = 1;

class CompanionError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code || 'companion_error';
  }
}

class CompanionClient {
  constructor(ip, port = 7788) {
    this.ip = ip;
    this.port = port;
  }

  request(cmd, timeout = 12000) {
    const id = seq++;
    const payload = { id, ...cmd };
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
      const timer = setTimeout(() => finish(new CompanionError(`伴侣通道超时（${timeout}ms）`, 'companion_timeout')), timeout);
      try {
        ws = new WebSocket(`ws://${this.ip}:${this.port}`);
      } catch (e) {
        finish(new CompanionError(`伴侣通道连接失败：${e.message}`, 'companion_offline'));
        return;
      }
      ws.addEventListener('open', () => {
        try { ws.send(JSON.stringify(payload)); } catch (e) { finish(new CompanionError(e.message)); }
      });
      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
          if (msg.id !== id) return;
          if (!msg.ok) { finish(new CompanionError(msg.error || '伴侣指令失败', 'companion_failed')); return; }
          finish(null, msg);
        } catch { /* ignore other frames */ }
      });
      ws.addEventListener('error', () => finish(new CompanionError('伴侣通道不可达', 'companion_offline')));
      ws.addEventListener('close', () => { if (!settled) finish(new CompanionError('伴侣通道已关闭', 'companion_offline')); });
    });
  }

  async status() {
    const r = await this.request({ cmd: 'status' }, 4000);
    return {
      online: true, battery: typeof r.battery === 'number' ? r.battery : null,
      charging: !!r.charging, firmware: r.firmware || '', screen: r.screen || '', at: Date.now(),
    };
  }

  say(text) { return this.request({ cmd: 'say', text: String(text || '').slice(0, 1200) }, 15000); }
  action(name) { return this.request({ cmd: 'action', name: String(name || '').slice(0, 80) }, 60000); }
  customAction(name) { return this.request({ cmd: 'custom-action', name: String(name || '').slice(0, 80) }, 60000); }
  behavior(name) { return this.request({ cmd: 'behavior', name: String(name || '').slice(0, 80) }, 60000); }
  expression(name) { return this.request({ cmd: 'expression', name: String(name || '').slice(0, 80) }, 10000); }
  stop() { return this.request({ cmd: 'stop' }, 8000); }
  screen(text) { return this.request({ cmd: 'screen', text: String(text || '').slice(0, 60) }, 4000); }
}

module.exports = { CompanionClient, CompanionError };

if (require.main === module) {
  const ip = process.argv[2] || '192.168.1.100';
  new CompanionClient(ip).status().then((s) => console.log(s)).catch((e) => { console.error(e.message); process.exit(1); });
}
