const api = require('../../utils/api');
const util = require('../../utils/util');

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
      this.startFrames();
    }
  },
  onHide() { this.stopFrames(); },
  onUnload() { this.stopFrames(); },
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
      this.setData({ device, loading: false });
      this.startFrames();
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  startFrames() {
    this.stopFrames();
    const d = this.data.device;
    if (!d) return;
    this.captureFrame();
    this.frameTimer = setInterval(() => this.captureFrame(), 2500);
  },
  stopFrames() {
    if (this.frameTimer) { clearInterval(this.frameTimer); this.frameTimer = null; }
    this.frameBusy = false;
  },
  async captureFrame() {
    const d = this.data.device;
    if (!d || this.frameBusy) return;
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
      wx.showToast({ title: '已停止', icon: 'success' });
    } catch (e) {
      util.toastError(e);
    }
  },
  onVolume(e) { this.setData({ volume: e.detail.value }); },
  commitVolume(e) {
    const v = Number(e.detail.value);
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
  async command(type, payload, label, timeout) {
    const d = this.data.device;
    if (!d || this.data.busy) return;
    this.setData({ busy: label });
    try {
      const r = await api.command(d.id, type, payload, timeout);
      if (!r.ok) throw new Error(r.error || '执行失败');
      wx.showToast({ title: '已执行', icon: 'success' });
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ busy: '' });
    }
  },
  noop() {},
});
