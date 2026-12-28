const api = require('../../utils/api');
const util = require('../../utils/util');

function two(n) { return String(n).padStart(2, '0'); }
function clockText(ts) {
  const d = ts ? new Date(Number(ts)) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
function eventTimeText(ts) {
  const n = Number(ts);
  if (!n) return '时间未知';
  const d = new Date(n < 1e12 ? n * 1000 : n);
  if (Number.isNaN(d.getTime())) return '时间未知';
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
function safeText(v) {
  return (typeof v === 'string' || typeof v === 'number') ? String(v) : '';
}
function decoratePrivacyEvent(ev, idx) {
  if (!ev || typeof ev !== 'object') return null;
  const type = safeText(ev.type) || safeText(ev.action) || '隐私事件';
  const action = safeText(ev.action);
  const source = safeText(ev.source);
  const ts = Number(ev.ts || ev.time || 0) || 0;
  return {
    key: `${ts}-${idx}-${type}`,
    typeText: type,
    actionText: action && action !== type ? action : '',
    sourceText: source && source !== action && source !== type ? source : '',
    pathText: safeText(ev.path) || '—',
    sessionText: safeText(ev.sessionId) || safeText(ev.session_id) || '无会话',
    tsText: eventTimeText(ts),
    ts,
  };
}

Page({
  data: {
    device: null,
    steps: [1, 3, 5],
    step: 3,
    turnSteps: [{ step: 1, label: '小转' }, { step: 2, label: '大转' }],
    turnStep: 1,
    volume: 70,
    screenText: '',
    voiceText: '',
    busy: '',
    loading: true,
    framePath: '',
    frameError: '',
    frameUpdatedText: '',
    videoOn: false,
    deviceStatusError: '',
    voiceStateText: '—',
    motionStateText: '—',
    privacyText: '—',
    lightText: '—',
    musicText: '—',
    lightMode: 'normal',
    lightControlPending: true,
    privacyOn: false,
    controlError: '',
    controlNotice: '',
    connectionText: '未知',
    lastSeenText: '—',
    relation: '',
    canWifi: false,
    canOperateVoice: false,
    voiceReadOnlyText: '',
    voiceStatusText: '—',
    voiceLoading: true,
    voiceLoaded: false,
    voiceAvailable: null,
    voicePaused: false,
    speaking: false,
    voiceMuted: false,
    silenceOn: false,
    voiceWake: null,
    voiceRealtime: null,
    voiceVersion: '',
    voiceUpdatedText: '',
    voiceError: '',
    voiceBusy: false,
    silenceError: '',
    silenceNotice: '',
    silenceRetryOn: false,
    privacyEvents: [],
    privacyEventCount: 0,
    privacyLoading: true,
    privacyError: '',
    privacyForbidden: false,
    privacyUpdatedText: '',
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.frameSlot = 0;
    this.load();
  },
  onShow() {
    if (!api.getToken()) return;
    const id = getApp().globalData.deviceId;
    if (id && (!this.data.device || this.data.device.id !== id)) {
      this.load();
    } else if (this.data.device) {
      if (this.data.videoOn) this.startFrames();
      this.startStatusTimer();
    }
  },
  onHide() {
    this.stopFrames();
    this.stopStatusTimer();
    this.setData({ videoOn: false });
  },
  onUnload() {
    this.stopFrames();
    this.stopStatusTimer();
  },
  async load() {
    const app = getApp();
    const id = app.globalData.deviceId;
    try {
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === id) || devices[0] || null;
      if (!device) { this.stopFrames(); this.setData({ loading: false, device: null }); return; }
      app.setDevice(device.id);
      const canOperateVoice = ['owner', 'family'].includes(device.relation);
      const canWifi = ['owner', 'staff'].includes(device.relation);
      const voiceReadOnlyText = canOperateVoice ? ''
        : (device.relation === 'visitor'
          ? '只读：当前为访客，仅主人或家人可切换静音'
          : '只读：仅主人或家人可切换静音');
      this.setData({ device, loading: false, relation: device.relation || '', canWifi, canOperateVoice, voiceReadOnlyText });
      this.startStatusTimer();
      this.loadVoice();
      this.loadPrivacyEvents();
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  refreshAll() {
    this.refreshDeviceStatus();
    this.loadVoice();
    this.loadPrivacyEvents();
  },
  requestErrorText(e, fallback) {
    const code = (e && (e.code || (e.data && e.data.code))) || '';
    const message = (e && e.message) || fallback;
    return message + (code ? ` [${code}]` : '');
  },
  async loadVoice(silent) {
    const d = this.data.device;
    if (!d) return;
    const seq = (this._voiceSeq || 0) + 1;
    this._voiceSeq = seq;
    if (!silent) this.setData({ voiceLoading: true, voiceError: '' });
    try {
      const v = await api.deviceVoice(d.id);
      if (seq !== this._voiceSeq || !this.data.device || this.data.device.id !== d.id) return;
      this.applyVoiceState(v || {});
    } catch (e) {
      if (seq !== this._voiceSeq || !this.data.device || this.data.device.id !== d.id) return;
      const patch = {
        voiceLoading: false,
        voiceAvailable: false,
        voiceError: this.requestErrorText(e, '语音状态读取失败'),
      };
      if (!this.data.voiceLoaded) patch.voiceStatusText = '不可用';
      this.setData(patch);
    }
  },
  applyVoiceState(v) {
    const hasBool = (x) => typeof x === 'boolean';
    const available = v.available !== false;
    const muted = hasBool(v.muted) ? v.muted : this.data.silenceOn;
    const paused = hasBool(v.voicePaused) ? v.voicePaused : this.data.voicePaused;
    const speaking = hasBool(v.speaking) ? v.speaking : this.data.speaking;
    let statusText = '正常';
    if (!available) statusText = '不可用';
    else if (paused) statusText = '已暂停';
    else if (speaking) statusText = '播报中';
    else if (muted) statusText = '已静音';
    const patch = {
      voiceLoading: false,
      voiceLoaded: available,
      voiceAvailable: available,
      voiceStatusText: statusText,
      voiceStateText: statusText,
      voicePaused: !!paused,
      speaking: !!speaking,
      silenceOn: !!muted,
      voiceMuted: !!muted,
      voiceWake: hasBool(v.wake) ? v.wake : this.data.voiceWake,
      voiceRealtime: hasBool(v.realtime) ? v.realtime : this.data.voiceRealtime,
      voiceVersion: typeof v.version === 'string' && v.version ? v.version : this.data.voiceVersion,
      voiceUpdatedText: clockText(),
      voiceError: '',
    };
    if (hasBool(v.privacy)) {
      patch.privacyOn = v.privacy;
      patch.privacyText = v.privacy ? '已开启' : '已关闭';
    }
    this.setData(patch);
  },
  refreshVoice() {
    this.loadVoice(false);
  },
  toggleSilence(e) {
    const on = !!e.detail.value;
    if (!this.data.canOperateVoice) {
      this.setData({
        silenceOn: !on,
        silenceError: '只读权限：仅主人或家人可切换静音',
        silenceRetryOn: on,
      });
      return;
    }
    if (this.data.voiceBusy) return;
    this.doSilence(on);
  },
  retrySilence() {
    if (this.data.voiceBusy) return;
    this.doSilence(!!this.data.silenceRetryOn);
  },
  async doSilence(on) {
    const d = this.data.device;
    if (!d || this.data.voiceBusy) return;
    const previous = this.data.silenceOn;
    this.setData({ voiceBusy: true, silenceError: '', silenceNotice: '', silenceRetryOn: on });
    try {
      const res = await api.deviceVoiceSilence(d.id, on);
      if (!this.data.device || this.data.device.id !== d.id) return;
      const nextMuted = typeof res.muted === 'boolean' ? res.muted : !!res.on;
      this.applyVoiceState({
        available: res.available !== false,
        muted: nextMuted,
        voicePaused: res.voicePaused,
        speaking: res.speaking,
        privacy: res.privacy,
      });
      this.setData({
        voiceBusy: false,
        silenceOn: nextMuted,
        silenceNotice: nextMuted ? '已静音：设备语音播报已静音' : '已取消静音：设备语音已恢复',
      });
      wx.showToast({ title: nextMuted ? '已静音' : '已取消静音', icon: 'success' });
    } catch (e) {
      if (!this.data.device || this.data.device.id !== d.id) return;
      const message = this.requestErrorText(e, '静音切换失败');
      this.setData({
        voiceBusy: false,
        silenceOn: previous,
        silenceError: message,
        silenceRetryOn: on,
      });
      util.toastError({ message });
    }
  },
  async loadPrivacyEvents() {
    const d = this.data.device;
    if (!d) return;
    const seq = (this._privacySeq || 0) + 1;
    this._privacySeq = seq;
    this.setData({ privacyLoading: true, privacyError: '', privacyForbidden: false });
    try {
      const res = await api.devicePrivacyEvents(d.id, 50);
      if (seq !== this._privacySeq || !this.data.device || this.data.device.id !== d.id) return;
      const events = (Array.isArray(res.events) ? res.events : [])
        .map((ev, idx) => decoratePrivacyEvent(ev, idx))
        .filter(Boolean)
        .sort((a, b) => b.ts - a.ts);
      const patch = {
        privacyLoading: false,
        privacyEvents: events,
        privacyEventCount: Number.isFinite(Number(res.count)) ? Number(res.count) : events.length,
        privacyUpdatedText: clockText(),
        privacyError: '',
        privacyForbidden: false,
      };
      if (typeof res.privacy === 'boolean') {
        patch.privacyOn = res.privacy;
        patch.privacyText = res.privacy ? '已开启' : '已关闭';
      }
      this.setData(patch);
    } catch (e) {
      if (seq !== this._privacySeq || !this.data.device || this.data.device.id !== d.id) return;
      const forbidden = Number(e && e.status) === 403;
      this.setData({
        privacyLoading: false,
        privacyEvents: [],
        privacyEventCount: 0,
        privacyForbidden: forbidden,
        privacyError: forbidden
          ? `${this.requestErrorText(e, '无权限查看隐私审计')} · 当前为只读，仅主人或家人可查看`
          : this.requestErrorText(e, '隐私审计事件读取失败'),
      });
    }
  },
  refreshPrivacy() {
    this.loadPrivacyEvents();
  },
  startVideo() {
    if (!this.data.device || this.data.videoOn) return;
    this.setData({ videoOn: true, frameError: '' });
    this.startFrames();
  },
  stopVideo() {
    this.stopFrames();
    this.setData({ videoOn: false, frameError: '' });
  },
  startFrames() {
    this.stopFrames();
    const d = this.data.device;
    if (!d || !this.data.videoOn) return;
    this.captureFrame();
    this.frameTimer = setInterval(() => this.captureFrame(), 2500);
  },
  stopFrames() {
    if (this.frameTimer) { clearInterval(this.frameTimer); this.frameTimer = null; }
    this.frameBusy = false;
  },
  startStatusTimer() {
    this.stopStatusTimer();
    this.refreshDeviceStatus();
    this.statusTimer = setInterval(() => this.refreshDeviceStatus(), 5000);
  },
  stopStatusTimer() {
    if (this.statusTimer) { clearInterval(this.statusTimer); this.statusTimer = null; }
  },
  pickValue() {
    for (let i = 0; i < arguments.length; i += 1) {
      if (arguments[i] !== undefined && arguments[i] !== null && arguments[i] !== '') return arguments[i];
    }
    return undefined;
  },
  async refreshDeviceStatus() {
    const d = this.data.device;
    if (!d) return;
    let openDevice = null;
    let openError = '';
    try {
      const res = await api.openDeviceStatus(d.id);
      openDevice = (res && res.device) || null;
    } catch (e) {
      openError = this.commandError(e) || e.message || '设备代理未就绪';
    }
    let status = null;
    let music = null;
    if (openDevice) {
      status = openDevice;
      music = openDevice.music || null;
    } else {
      const [statusRes, musicRes] = await Promise.allSettled([api.remoteStatus(d.id), api.deviceMusic(d.id)]);
      status = statusRes.status === 'fulfilled' ? statusRes.value : null;
      music = musicRes.status === 'fulfilled' ? musicRes.value : null;
      if (statusRes.status === 'rejected') {
        openError = statusRes.reason.message || '设备状态读取失败';
      } else if (openError) {
        openError = '设备代理未就绪，部分状态不可用';
      }
    }
    let battery;
    if (status && Object.prototype.hasOwnProperty.call(status, 'battery')) {
      battery = status.battery === undefined ? null : status.battery;
    } else {
      battery = d.battery === undefined ? null : d.battery;
    }
    const charging = this.pickValue(status && status.charging, d.charging);
    const online = this.pickValue(status && status.online, d.online);
    const voicePaused = this.pickValue(status && status.voicePaused, status && status.voice_paused,
      status && status.caps && status.caps.voicePaused, d.voicePaused);
    let voiceText = '—';
    if (typeof voicePaused === 'boolean') voiceText = voicePaused ? '已暂停' : '正常';
    else if (status && /语音暂停|电量过低/.test(String(status.caption || ''))) voiceText = '已暂停';
    const motionAllowed = this.pickValue(status && status.motionAllowed, status && status.motion_allowed, d.motionAllowed);
    let motionText = '—';
    if (typeof motionAllowed === 'boolean') motionText = motionAllowed ? '允许' : '受限';
    else if (charging === true) motionText = '充电受限';
    else if (typeof battery === 'number' && battery < 30) motionText = '低电受限';
    else if (typeof battery === 'number') motionText = '允许';
    const privacy = this.pickValue(status && status.privacy, d.privacy);
    const light = this.pickValue(status && status.light, status && status.lightMode, d.light);
    let lightText = '—';
    let lightMode = 'normal';
    if (light !== undefined && light !== null) {
      const state = typeof light === 'object' ? (light.state || light.mode || 'manual') : String(light);
      if (state === 'off') { lightText = '关闭'; lightMode = 'off'; }
      else if (state === 'breath' || state === 'breathing') { lightText = '呼吸'; lightMode = 'breath'; }
      else if (state === 'manual' || state === 'normal' || state === 'idle') { lightText = '正常'; lightMode = 'normal'; }
      else { lightText = state; }
    }
    const musicText = music
      ? (music.playing ? `播放 · ${music.title || music.file || '音乐'}` : '未播放')
      : '状态不可用';
    const companionOnline = this.pickValue(status && status.companionOnline, status && status.companion_online,
      status && status.caps && status.caps.companionOnline);
    let connectionText = '未知';
    if (online === true) {
      connectionText = companionOnline === false ? '在线 · 伴侣离线' : (companionOnline === true ? '在线 · 伴侣已连接' : '在线');
    } else if (online === false) {
      connectionText = '离线';
    }
    const lastSeen = this.pickValue(status && status.lastSeenAt, status && status.last_seen, d.lastSeen);
    const lastSeenText = lastSeen ? util.relative(lastSeen) : '暂无记录';
    const statusPatch = {
      device: Object.assign({}, d, {
        battery, charging, online,
        sn: (openDevice && openDevice.sn) || d.sn,
        firmware: (openDevice && openDevice.firmware) || d.firmware,
      }),
      deviceStatusError: openError,
      motionStateText: motionText,
      privacyText: privacy === undefined || privacy === null ? '—' : (privacy ? '已开启' : '已关闭'),
      lightText,
      musicText,
      privacyOn: privacy === true || privacy === 'on' || privacy === 'privacy',
      lightMode,
      connectionText,
      lastSeenText,
    };
    if (!this.data.voiceLoaded) statusPatch.voiceStateText = voiceText;
    this.setData(statusPatch);
  },
  async captureFrame() {
    const d = this.data.device;
    if (!d || !this.data.videoOn || this.frameBusy) return;
    this.frameBusy = true;
    try {
      const buf = await api.visionSnapshot(d.id);
      const slot = this.frameSlot ? 0 : 1;
      this.frameSlot = slot;
      const file = `${wx.env.USER_DATA_PATH}/robot-frame-${slot}.jpg`;
      await new Promise((resolve, reject) => {
        wx.getFileSystemManager().writeFile({
          filePath: file, data: buf,
          success: resolve,
          fail: (err) => reject(new Error((err && err.errMsg) || '画面写入失败')),
        });
      });
      this.setData({ framePath: file, frameError: '', frameUpdatedText: '刚刚' });
    } catch (e) {
      const message = (e && e.message) || '画面暂不可用';
      if (this.data.framePath) this.setData({ frameError: '画面更新失败，显示上一帧' });
      else this.setData({ frameError: message });
    } finally {
      this.frameBusy = false;
    }
  },
  refreshFrame() {
    this.setData({ frameError: '' });
    this.captureFrame();
  },
  pickStep(e) { this.setData({ step: Number(e.currentTarget.dataset.step) }); },
  pickTurnStep(e) { this.setData({ turnStep: Number(e.currentTarget.dataset.step) }); },
  move(e) {
    const dir = e.currentTarget.dataset.dir;
    const step = Number(dir === 'forward' || dir === 'backward' ? this.data.step : this.data.turnStep);
    this.moveOnce(dir, step, dir === 'forward' ? '正在前进' : dir === 'backward' ? '正在后退' : dir === 'left' ? '正在左转' : '正在右转');
  },
  turn(e) {
    const dir = e.currentTarget.dataset.dir === 'left' ? 'left' : 'right';
    this.moveOnce(dir, this.data.turnStep, dir === 'left' ? '正在左转' : '正在右转');
  },
  async moveOnce(dir, step, label) {
    const d = this.data.device;
    if (!d || this.data.busy) return;
    this.setData({ busy: label });
    try {
      const r = await api.remoteMove(d.id, dir, step);
      if (!r.ok) throw new Error(r.detail || r.error || '移动失败');
      wx.showToast({ title: '已执行', icon: 'success' });
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ busy: '' });
    }
  },
  async stop() {
    const d = this.data.device;
    if (!d) return;
    try {
      await api.remoteStop(d.id);
      this.setData({ controlError: '' });
      wx.showToast({ title: '已停止', icon: 'success' });
    } catch (e) {
      const msg = this.commandError(e) || '停止失败';
      this.setData({ controlError: msg });
      util.toastError({ message: msg });
    }
  },
  onVolume(e) { this.setData({ volume: e.detail.value }); },
  commitVolume(e) {
    const v = Number(e.detail.value);
    this.setData({ volume: v });
    this.command('volume', { value: v }, '正在调节音量', 12000);
  },
  onVoiceText(e) { this.setData({ voiceText: e.detail.value }); },
  sendSay() {
    const text = String(this.data.voiceText || '').trim();
    if (!text) { wx.showToast({ title: '请输入播报内容', icon: 'none' }); return; }
    this.command('say', { text }, '正在播报', 20000);
  },
  onScreen(e) { this.setData({ screenText: e.detail.value }); },
  sendScreen() {
    const text = String(this.data.screenText || '').trim();
    if (!text) { wx.showToast({ title: '请输入字幕', icon: 'none' }); return; }
    this.command('screen', { text }, '正在显示字幕', 12000);
  },
  commandError(r) {
    if (!r) return '操作失败';
    if (r.message) return r.message;
    if (r.error) return r.error;
    if (r.hint) return r.hint;
    const result = r.result || {};
    return result.error || result.message || result.hint || '操作失败';
  },
  async controlCommand(type, payload, label, timeout, onSuccess, onFailure) {
    const d = this.data.device;
    if (!d || this.data.busy) return;
    const p = payload || {};
    this.setData({ busy: label, controlError: '' });
    try {
      const body = { type };
      if (type === 'action' || type === 'custom-action' || type === 'expression' || type === 'behavior') body.name = p.name;
      else if (type === 'light') Object.assign(body, { mode: p.mode, color: p.color, duration: p.duration, breath: p.breath });
      else if (type === 'privacy') body.on = !!p.on;
      const r = await api.openDeviceCommand(d.id, body, timeout);
      if (!r.ok) throw new Error(this.commandError(r));
      if (onSuccess) onSuccess(r);
      wx.showToast({ title: '已执行', icon: 'success' });
    } catch (e) {
      if ([401, 404].indexOf(Number(e && e.status)) >= 0
        && (type === 'action' || type === 'custom-action')) {
        try {
          const fallback = await api.command(d.id, type, { name: p.name }, timeout);
          if (!fallback.ok) throw new Error(this.commandError(fallback));
          if (onSuccess) onSuccess(fallback);
          wx.showToast({ title: '已执行', icon: 'success' });
          return;
        } catch (fallbackError) {
          e = fallbackError;
        }
      }
      if (onFailure) onFailure(e);
      const hint = e && e.hint && e.hint !== e.message ? `（${e.hint}）` : '';
      const code = (e && e.code) || (e && e.data && e.data.code) || '';
      const message = ((e && e.message) || '操作失败') + (code ? ` [${code}]` : '') + hint;
      this.setData({ controlError: message });
      util.toastError({ message });
    } finally {
      this.setData({ busy: '' });
    }
  },
  quickAction(e) {
    const action = e.currentTarget.dataset.action || '';
    if (action === 'cer_wave' || action === 'cer_salute') {
      this.controlCommand('custom-action', { name: action }, '正在执行动作', 20000);
    } else if (action === '011') {
      this.controlCommand('action', { name: '011' }, '正在点头', 15000);
    }
  },
  async setLight(e) {
    const mode = e.currentTarget.dataset.mode || 'normal';
    const d = this.data.device;
    if (!d || this.data.busy) return;
    this.setData({ busy: '正在发送灯光指令', controlError: '', controlNotice: '' });
    try {
      const r = await api.openDeviceCommand(d.id, { type: 'light', mode, color: 'green' }, 12000);
      const result = r.result || {};
      if (!r.ok || result.ok === false) {
        throw new Error(this.commandError({ error: result.message || result.error, hint: result.hint, data: result }));
      }
      this.setData({
        lightControlPending: true,
        controlNotice: '灯光：已发送，硬件待确认（设备忙碌）',
      });
      wx.showToast({ title: '已发送，待确认', icon: 'none' });
    } catch (err) {
      const hint = err && err.hint && err.hint !== err.message ? `（${err.hint}）` : '';
      const code = (err && err.code) || (err && err.data && err.data.code) || '';
      this.setData({
        controlError: ((err && err.message) || '灯光指令失败') + (code ? ` [${code}]` : '') + hint,
      });
      util.toastError({ message: this.data.controlError });
    } finally {
      this.setData({ busy: '' });
    }
  },
  togglePrivacy(e) {
    const on = !!e.detail.value;
    this.controlCommand('privacy', { on }, on ? '正在开启隐私' : '正在关闭隐私', 12000, () => {
      this.setData({ privacyOn: on, privacyText: on ? '已开启' : '已关闭' });
    }, () => {
      this.setData({ privacyOn: !on });
    });
  },
  async stopAll() {
    const d = this.data.device;
    if (!d) return;
    wx.showModal({
      title: '一键全停',
      content: '停止语音、音乐、动作和实时通话？',
      confirmText: '全部停止',
      confirmColor: '#a8423a',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          const out = await api.openDeviceCommand(d.id, { type: 'stop' }, 15000);
          const parts = Array.isArray(out && out.result) ? out.result : [];
          const failed = parts.filter((x) => !x.ok);
          if (failed.length) {
            const detail = failed.map((x) => `${x.part}:${x.error || '失败'}`).join('；');
            throw new Error(`部分停止失败：${detail}`);
          }
          this.setData({ controlError: '' });
          wx.showToast({ title: '已全部停止', icon: 'success' });
          this.refreshDeviceStatus();
        } catch (e) {
          if ([401, 404].indexOf(Number(e && e.status)) >= 0) {
            try {
              await api.remoteStop(d.id);
              this.setData({ controlError: '' });
              wx.showToast({ title: '已全部停止', icon: 'success' });
              this.refreshDeviceStatus();
              return;
            } catch (fallbackError) {
              e = fallbackError;
            }
          }
          const message = (e && e.message) || '停止失败';
          this.setData({ controlError: message });
          util.toastError({ message });
        }
      },
    });
  },
  async command(type, payload, label, timeout) {
    const d = this.data.device;
    if (!d || this.data.busy) return;
    this.setData({ busy: label, controlError: '' });
    try {
      const r = await api.command(d.id, type, payload, timeout);
      if (!r.ok) throw new Error(this.commandError(r));
      wx.showToast({ title: '已执行', icon: 'success' });
    } catch (e) {
      const msg = this.commandError(e) || '操作失败';
      this.setData({ controlError: msg });
      util.toastError({ message: msg });
    } finally {
      this.setData({ busy: '' });
    }
  },
  goWifi() { wx.navigateTo({ url: '/pages/wifi/index' }); },
  goMusic() { wx.navigateTo({ url: '/pages/music/index' }); },
  noop() {},
});
