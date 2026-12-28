'use strict';

class CompanionHttpError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code || 'companion_error';
  }
}

class CompanionHttp {
  constructor(ip, port = 8081, token = '') {
    this.base = `http://${ip}:${port}`;
    this.token = token;
  }

  async request(pathname, params = {}, timeout = 8000) {
    const url = new URL(pathname, this.base);
    if (this.token) url.searchParams.set('t', this.token);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await fetch(url, { signal: controller.signal });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
      if (!res.ok) throw new CompanionHttpError(data && data.error || `HTTP ${res.status}`, 'companion_http');
      return data;
    } catch (e) {
      if (e.name === 'AbortError') throw new CompanionHttpError('伴侣 HTTP 超时', 'companion_timeout');
      if (e instanceof CompanionHttpError) throw e;
      throw new CompanionHttpError(`伴侣 HTTP 不可达：${e.message}`, 'companion_offline');
    } finally {
      clearTimeout(timer);
    }
  }

  async status() {
    const r = await this.request('/api/status', {}, 4000);
    return {
      online: !!r.ok,
      battery: typeof r.battery === 'number' ? r.battery : null,
      charging: !!r.charging,
      versionName: r.versionName || '',
      versionCode: r.versionCode || 0,
      status: r.status || '',
      caption: r.caption || '',
      at: Date.now(),
    };
  }

  say(text) { return this.request('/api/say', { text: String(text || '').slice(0, 1200) }, 15000); }
  action(name) { return this.request('/api/action', { name: String(name || '').slice(0, 80) }, 60000); }
  customAction(name) { return this.request('/api/custom-action', { name: String(name || '').slice(0, 80) }, 60000); }
  expression(name) { return this.request('/api/library/play', { type: 'expression', id: String(name || '') }, 15000); }
  behavior(name) { return this.request('/api/library/play', { type: 'behavior', id: String(name || '') }, 60000); }
  stop() { return this.request('/api/stop', {}, 8000); }
  health() { return this.request('/api/health', {}, 5000); }
  light(payload = {}) {
    return this.request('/api/light', {
      mode: String(payload.mode || 'normal'),
      color: String(payload.color || ''),
      duration: payload.duration === undefined ? '' : String(payload.duration),
      breath: payload.breath === undefined ? '' : String(payload.breath),
    }, 8000);
  }
  privacy(on) { return this.request('/api/privacy', { on: on ? 1 : 0 }, 8000); }
  wiki(query) { return this.request('/api/wiki', { query: String(query || '') }, 20000); }
  translate(text, target) { return this.request('/api/translate', { text: String(text || ''), target: String(target || 'en') }, 20000); }
  musicList() { return this.request('/api/music/list', {}, 6000); }
  musicStatus() { return this.request('/api/music/status', {}, 6000); }
  musicPlay(name) { return this.request('/api/music/play', { name: String(name || '') }, 10000); }
  musicPlayTitle(title) { return this.request('/api/music/play-title', { title: String(title || '') }, 10000); }
  musicStop() { return this.request('/api/music/stop', {}, 6000); }
  motionStop() { return this.request('/api/motion/stop', {}, 8000); }
  volume(value) { return this.request('/api/volume', { v: Math.max(0, Math.min(1, Number(value))) }, 6000); }
  move(dir, step) { return this.request('/api/move', { dir: String(dir || ''), step: Math.max(1, Math.min(10, Number(step) || 3)) }, 15000); }
  reminders() { return this.request('/api/reminders', {}, 6000); }
  reminderAdd(at, text, repeat) { return this.request('/api/reminder/add', { at: Number(at), text: String(text || ''), repeat: repeat || 'none' }, 8000); }
  reminderDelete(id) { return this.request('/api/reminder/delete', { id: Number(id) }, 6000); }
  faces() { return this.request('/api/face/list', {}, 25000); }
  faceRegister(name) { return this.request('/api/face/register', { name: String(name || '') }, 30000); }
  faceForget(id) { return this.request('/api/face/forget', { id: String(id || '') }, 8000); }
  sensor() { return this.request('/api/sensor', {}, 5000); }
  visionState() { return this.request('/api/vision/state', {}, 5000); }
  agents() { return this.request('/api/agents', {}, 6000); }
}

module.exports = { CompanionHttp, CompanionHttpError };
