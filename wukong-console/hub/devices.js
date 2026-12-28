'use strict';

const config = require('./config');
const log = require('./logger');
const fs = require('fs');
const path = require('path');
const { ShellClient } = require('./mini/shell');
const { SdkClient, SdkError } = require('./mini/sdk');
const discovery = require('./mini/discovery');

const SNAPSHOT_FILE = path.join(config.DATA_DIR, 'snapshot.json');

function sdkOutcome(r, label) {
  if (r && r.isSuccess === true) return { ok: true, ...r };
  const suffix = r && r.resultCode ? ` (${r.resultCode})` : '';
  return { ok: false, code: 'sdk_rejected', error: `${label}执行失败${suffix}`, raw: r };
}

class Hub {
  constructor() {
    this.state = new Map();
    this.portCache = new Map();
    this.snapshot = null;
    this.clients = new Set();
    this.history = new Map();
    this.programAt = new Map();
    try {
      if (fs.existsSync(SNAPSHOT_FILE)) this.snapshot = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
      if (this.snapshot) log.info(`已载入配置快照 v${this.snapshot.version}`);
    } catch { /* ignore */ }
  }

  robots() {
    return config.get().robots;
  }

  robot(sn) {
    return this.robots().find((r) => r.sn === sn) || null;
  }

  subscribe(res) {
    this.clients.add(res);
  }

  unsubscribe(res) {
    this.clients.delete(res);
  }

  emit(event) {
    const line = `data: ${JSON.stringify({ ...event, at: Date.now() })}\n\n`;
    for (const res of this.clients) {
      try { res.write(line); } catch { this.clients.delete(res); }
    }
  }

  async sdkPortFor(robot) {
    const cached = this.portCache.get(robot.sn);
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.port;
    try {
      const found = await discovery.resolve(robot.ip);
      if (found.port) {
        this.portCache.set(robot.sn, { port: found.port, at: Date.now(), target: found.target });
        return found.port;
      }
    } catch { /* ignore */ }
    return Number(robot.sdkPort) || 8800;
  }

  async probeSdk(robot) {
    const discovered = await this.sdkPortFor(robot);
    const ports = [...new Set([discovered, Number(robot.sdkPort) || 8800].filter(Boolean))];
    for (const port of ports) {
      const sdk = new SdkClient(robot.ip, port);
      if (await sdk.probe()) {
        this.portCache.set(robot.sn, { port, at: Date.now() });
        return { ok: true, port };
      }
    }
    return { ok: false, port: discovered };
  }

  async refresh(sn, force = false) {
    const robot = this.robot(sn);
    if (!robot) return null;
    const prev = this.state.get(sn) || { checkedAt: 0 };
    if (!force && Date.now() - prev.checkedAt < 20000) return prev;
    const next = { ...prev, sn, name: robot.name, ip: robot.ip, checkedAt: Date.now() };
    if (!robot.ip) {
      next.online = false; next.sdkOnline = false; next.statusText = '未配置 IP';
      this.state.set(sn, next);
      return next;
    }
    try {
      const shell = new ShellClient(robot.ip);
      const st = await shell.status();
      next.online = true;
      next.battery = st.battery;
      next.charging = st.charging;
      next.firmware = st.firmware;
      next.model = st.model;
      next.uptime = st.uptime;
      next.statusText = st.statusText;
      next.lastSeen = st.at;
    } catch (e) {
      next.online = false;
      next.battery = null;
      next.statusText = e.message;
    }
    try {
      const probe = await this.probeSdk(robot);
      next.sdkOnline = probe.ok;
      next.sdkPort = probe.port;
      if (!probe.ok) next.statusText = `${next.statusText || ''}；SDK 控制服务未启动`.replace(/^；/, '');
    } catch (e) {
      next.sdkOnline = false;
      next.statusText = `${next.statusText || ''}；SDK 探测失败：${e.message}`.replace(/^；/, '');
    }
    try {
      const { CompanionHttp } = require('./mini/companion-http');
      const cc = config.get();
      const cs = await new CompanionHttp(robot.ip, cc.companionPort || 8081, cc.companionToken || '').status();
      next.companionOnline = !!cs.online;
      next.companionVersion = cs.versionName || '';
      if (cs.battery !== null && cs.battery !== undefined) next.battery = cs.battery;
      if (typeof cs.charging === 'boolean') next.charging = cs.charging;
      next.statusText = `Companion ${cs.status || '在线'}`.trim();
      next.lastSeen = cs.at || next.lastSeen;
      if (cs.online) next.online = true;
    } catch {
      next.companionOnline = false;
    }
    const changed = prev.online !== next.online || prev.sdkOnline !== next.sdkOnline || prev.companionOnline !== next.companionOnline || prev.battery !== next.battery;
    this.state.set(sn, next);
    if (changed) this.emit({ type: 'device.status', device: next });
    return next;
  }

  async list(force = false) {
    const out = [];
    for (const robot of this.robots()) {
      const st = await this.refresh(robot.sn, force);
      if (st) out.push(st);
    }
    return out;
  }

  get(sn) {
    return this.state.get(sn) || null;
  }

  cachedList() {
    return this.robots().map((r) => this.state.get(r.sn)).filter(Boolean);
  }

  requireSdk(sn, state) {
    if (!state || !state.sdkOnline) {
      throw new SdkError('机器人 SDK 控制服务未启动，语音/动作指令不可用', 'sdk_offline');
    }
  }

  async ensureProgram(sn, sdk) {
    const last = this.programAt.get(sn) || 0;
    if (Date.now() - last < 10 * 60 * 1000) return;
    try {
      await sdk.enterProgram();
      this.programAt.set(sn, Date.now());
    } catch (e) {
      log.warn(`进入编程模式失败 ${sn}: ${e.message}`);
    }
  }

  async command(sn, type, payload = {}) {
    const robot = this.robot(sn);
    if (!robot) throw new Error(`未登记的设备 ${sn}`);
    const t = String(type || 'status');
    if (t !== 'status' && robot.protocol !== 'aicontrol') {
      try {
        const { CompanionHttp } = require('./mini/companion-http');
        const cc = config.get();
        const c = new CompanionHttp(robot.ip, cc.companionPort || 8081, cc.companionToken || '');
        let r = null;
        if (t === 'say') r = await c.say(payload.text);
        else if (t === 'action') r = await c.action(payload.name);
        else if (t === 'custom-action') r = await c.customAction(payload.name);
        else if (t === 'behavior') r = await c.behavior(payload.name);
        else if (t === 'expression') r = await c.expression(payload.name);
        else if (t === 'stop') r = await c.stop();
        else if (t === 'health') r = await c.health();
        else if (t === 'light') r = await c.light(payload);
        else if (t === 'privacy') r = await c.privacy(!!payload.on);
        else if (t === 'wiki') r = await c.wiki(payload.query);
        else if (t === 'translate') r = await c.translate(payload.text, payload.target);
        else if (t === 'music-list') r = { ok: true, music: await c.musicList() };
        else if (t === 'music-status') r = await c.musicStatus();
        else if (t === 'music-play') r = await c.musicPlay(payload.name);
        else if (t === 'music-play-title') r = await c.musicPlayTitle(payload.title);
        else if (t === 'music-stop') r = await c.musicStop();
        else if (t === 'stop-motion') r = await c.motionStop();
        else if (t === 'motion-stop') r = await c.motionStop();
        else if (t === 'volume') r = await c.volume(payload.value);
        else if (t === 'move') r = await c.move(payload.dir, payload.step);
        else if (t === 'reminder-list') r = { ok: true, reminders: await c.reminders() };
        else if (t === 'reminder-add') r = await c.reminderAdd(payload.at, payload.text, payload.repeat);
        else if (t === 'reminder-delete') r = await c.reminderDelete(payload.id);
        else if (t === 'face-list') r = { ok: true, ...(await c.faces()) };
        else if (t === 'face-register') r = await c.faceRegister(payload.name);
        else if (t === 'face-forget') r = await c.faceForget(payload.id);
        else if (t === 'sensor') r = { ok: true, sensor: await c.sensor() };
        else if (t === 'vision-state') r = { ok: true, ...(await c.visionState()) };
        else if (t === 'play-audio') {
          const name = payload.musicName || path.basename(String(payload.file || ''), path.extname(String(payload.file || '')));
          if (!name) throw new Error('Companion 音乐名不能为空');
          r = await c.musicPlay(name);
        }
        if (r) {
          this.emit({ type: 'device.command', sn, command: t, via: 'companion-http' });
          return { ok: r.ok !== false, via: 'companion-http', ...r };
        }
      } catch (e) {
        log.warn(`companion-http ${t} 失败 ${sn}: ${e.message}`);
        if (['companion_http', 'companion_timeout', 'companion_offline'].includes(e.code)) {
          this.emit({ type: 'device.command', sn, command: t, via: 'companion-http', error: e.message });
          return { ok: false, via: 'companion-http', error: e.message, code: e.code };
        }
      }
      try {
        const { CompanionClient } = require('./mini/companion');
        const c = new CompanionClient(robot.ip);
        let r = null;
        if (t === 'say') r = await c.say(payload.text);
        else if (t === 'action') r = await c.action(payload.name);
        else if (t === 'custom-action') r = await c.customAction(payload.name);
        else if (t === 'behavior') r = await c.behavior(payload.name);
        else if (t === 'expression') r = await c.expression(payload.name);
        else if (t === 'stop') r = await c.stop();
        else if (t === 'screen') r = await c.screen(payload.text);
        if (r) {
          this.emit({ type: 'device.command', sn, command: t, via: 'companion' });
          return { ok: true, via: 'companion', ...r };
        }
      } catch (e) {
        log.warn(`companion ${t} 失败 ${sn}: ${e.message}`);
      }
    }
    const state = await this.refresh(sn, true);
    const port = state && state.sdkPort ? state.sdkPort : await this.sdkPortFor(robot);
    const sdk = new SdkClient(robot.ip, port);
    if (t === 'status') return { ok: true, status: state };
    await this.ensureProgram(sn, sdk);
    if (t === 'say') {
      this.requireSdk(sn, state);
      const text = String(payload.text || '').slice(0, 300);
      if (!text) throw new Error('text 不能为空');
      const r = await sdk.speakNative(text);
      this.emit({ type: 'device.command', sn, command: 'say', text });
      return sdkOutcome(r, '播报');
    }
    if (t === 'play-audio') {
      this.requireSdk(sn, state);
      const file = path.basename(String(payload.file || ''));
      if (!/^[a-zA-Z0-9._-]+\.(mp3|wav|ogg|m4a|amr)$/i.test(file)) throw new Error('音频文件名不合法');
      const base = String(config.get().mediaBase || `http://${config.lanIp()}:${config.get().port}`).replace(/\/+$/, '');
      const url = `${base}/audio/${encodeURIComponent(file)}`;
      const volume = Math.max(0.2, Math.min(1, Number(payload.volume) || 0.7));
      const r = await sdk.playUrl(url, volume);
      this.emit({ type: 'device.command', sn, command: 'play-audio', file, url });
      return { ...sdkOutcome(r, '音频播放'), url };
    }
    if (t === 'action') {
      this.requireSdk(sn, state);
      const name = String(payload.name || '').slice(0, 80);
      if (!name) throw new Error('action 名称不能为空');
      const r = await sdk.action(name);
      this.emit({ type: 'device.command', sn, command: 'action', name });
      return sdkOutcome(r, '动作');
    }
    if (t === 'custom-action') {
      this.requireSdk(sn, state);
      const name = String(payload.name || '').slice(0, 80);
      if (!name) throw new Error('custom-action 名称不能为空');
      const r = await sdk.customAction(name);
      this.emit({ type: 'device.command', sn, command: 'custom-action', name });
      return sdkOutcome(r, '自定义动作');
    }
    if (t === 'expression') {
      this.requireSdk(sn, state);
      const name = String(payload.name || '').slice(0, 80);
      if (!name) throw new Error('expression 名称不能为空');
      const r = await sdk.expression(name);
      this.emit({ type: 'device.command', sn, command: 'expression', name });
      return sdkOutcome(r, '表情');
    }
    if (t === 'behavior') {
      this.requireSdk(sn, state);
      const name = String(payload.name || '').slice(0, 80);
      const r = await sdk.behavior(name);
      this.emit({ type: 'device.command', sn, command: 'behavior', name });
      return sdkOutcome(r, '舞蹈');
    }
    if (t === 'volume') {
      this.requireSdk(sn, state);
      const r = await sdk.volume(Number(payload.value));
      this.emit({ type: 'device.command', sn, command: 'volume', value: payload.value });
      return sdkOutcome(r, '音量设置');
    }
    if (t === 'stop') {
      this.requireSdk(sn, state);
      const what = String(payload.what || 'audio');
      if (what === 'tts') return { ok: true, ...(await sdk.stopTTS()) };
      if (what === 'action') return { ok: true, ...(await sdk.stopAction()) };
      return { ok: true, ...(await sdk.stopAudio()) };
    }
    if (t === 'face') {
      this.requireSdk(sn, state);
      const r = await sdk.faceDetect(Number(payload.timeoutMs) || 4000);
      this.emit({ type: 'device.command', sn, command: 'face', count: r.count });
      return { ok: true, ...r };
    }
    if (t === 'face-recognise') {
      this.requireSdk(sn, state);
      const r = await sdk.faceRecognise(Number(payload.timeoutMs) || 5000);
      const snap = this.getSnapshot() || {};
      const profiles = Array.isArray(snap.faceProfiles) ? snap.faceProfiles : [];
      const faces = (r.faces || []).map((f) => {
        const profile = profiles.find((p) => (p.robotFaceName && (p.robotFaceName === f.name || p.robotFaceName === f.id))
          || (p.displayName && p.displayName === f.name));
        return { ...f, personKey: profile ? profile.personKey : '', matched: !!profile };
      });
      this.emit({ type: 'device.command', sn, command: 'face-recognise', count: faces.length });
      return { ok: true, faces };
    }
    if (t === 'listen') {
      this.requireSdk(sn, state);
      const r = await sdk.speech(Number(payload.timeoutMs) || 8000);
      this.emit({ type: 'device.command', sn, command: 'listen', text: r.text });
      if (payload.turn === false) return { ok: true, text: r.text };
      if (!r.text) return { ok: true, text: '', reply: '', note: '没有识别到语音' };
      const turn = await this.turn(sn, r.text, { speak: payload.speak !== false, asrMs: 0, personKey: payload.personKey || '' });
      return { ok: true, text: r.text, ...turn };
    }
    throw new Error(`不支持的指令类型 ${t}`);
  }

  async acquireSpeak(sn, group) {
    const cfg = config.get();
    if (!cfg.cluster || cfg.cluster.enabled === false) return { ok: true, skipped: true };
    try {
      const res = await fetch(`${String(cfg.adminUrl).replace(/\/+$/, '')}/api/internal/speak-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-hub-token': cfg.token },
        body: JSON.stringify({ group: group || 'default', sn, ttlSec: cfg.cluster.ttlSec || 8 }),
        signal: AbortSignal.timeout(3000),
      });
      const data = await res.json().catch(() => ({}));
      return { ...data, status: res.status };
    } catch (e) {
      log.warn(`发言租约获取失败，降级放行: ${e.message}`);
      return { ok: true, degraded: true };
    }
  }

  async releaseSpeak(token) {
    if (!token) return;
    const cfg = config.get();
    try {
      await fetch(`${String(cfg.adminUrl).replace(/\/+$/, '')}/api/internal/speak-token/release`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-hub-token': cfg.token },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(2000),
      });
    } catch { /* ignore */ }
  }

  async turn(sn, text, opts = {}) {
    const ai = require('./ai');
    const result = await ai.runTurn(this, sn, text, opts);
    const historyKey = opts.historyKey || sn;
    const list = this.history.get(historyKey) || [];
    list.push({ ts: Date.now(), user: text, assistant: result.reply });
    this.history.set(historyKey, list.slice(-20));
    this.emit({ type: 'turn', sn, text, reply: result.reply, metrics: result.metrics });
    this.ingest({
      turns: [{
        deviceSn: sn, sessionId: `hub-${sn}`, userText: text, assistantText: result.reply,
        model: result.model, kbHit: result.sources.length > 0, kbSources: result.sources,
        asrMs: opts.asrMs || 0, ttftMs: result.metrics.ttftMs, totalMs: result.metrics.totalMs,
        error: result.error || '', ts: Date.now(),
        tools: result.tools || [], provider: result.provider || '', failover: result.failover || 0,
        ragMode: result.ragMode || '',
      }],
    });
    return result;
  }

  clearHistory(sn, historyKey) {
    const key = String(historyKey || sn || '');
    const list = this.history.get(key);
    const cleared = Array.isArray(list) ? list.length : 0;
    this.history.delete(key);
    return { ok: true, sn, historyKey: key, cleared };
  }

  async speakText(sn, text, options = {}) {
    const ai = require('./ai');
    return ai.speak(this, sn, text, options);
  }

  ingest(body) {
    const cfg = config.get();
    if (!cfg.adminUrl) return;
    fetch(`${String(cfg.adminUrl).replace(/\/+$/, '')}/api/internal/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-hub-token': cfg.token },
      body: JSON.stringify(body),
    }).then((res) => { if (!res.ok) log.warn(`上报后台失败 HTTP ${res.status}`); })
      .catch((e) => log.warn(`上报后台失败 ${e.message}`));
  }

  setSnapshot(snapshot) {
    this.snapshot = snapshot || null;
    try {
      if (snapshot) fs.writeFileSync(SNAPSHOT_FILE, JSON.stringify(snapshot), 'utf8');
    } catch (e) {
      log.warn(`快照持久化失败: ${e.message}`);
    }
    this.emit({ type: 'config.updated', version: snapshot && snapshot.version });
    return true;
  }

  getSnapshot() {
    return this.snapshot;
  }
}

module.exports = new Hub();
