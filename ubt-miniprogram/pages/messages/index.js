const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    messages: [],
    text: '',
    loading: true,
    sending: false,
    recording: false,
    recordSeconds: 0,
    playing: 0,
    replyTo: null,
    voiceSub: '复刻后，文字留言会用您的语气说给家人听',
    voiceTag: '设置 ›',
    voiceTone: 'jade',
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.recorder = wx.getRecorderManager();
    this.recorder.onStop((res) => this.onRecordStop(res));
    this.recorder.onError(() => { this.stopTimer(); this.setData({ recording: false }); util.toastError({ message: '录音失败，请检查麦克风权限' }); });
    this.load();
  },
  onShow() { if (api.getToken()) this.load(); },
  onHide() { this.stopTimer(); },
  onUnload() { this.stopTimer(); },
  async load() {
    try {
      const app = getApp();
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (!device) { this.setData({ loading: false, device: null }); return; }
      app.setDevice(device.id);
      const [r, vr] = await Promise.all([
        api.familyMessages(device.id),
        api.familyVoice().catch(() => ({ voice: null })),
      ]);
      const messages = (r.messages || []).map((m) => Object.assign({}, m, {
        timeText: util.fmtDate(m.createdAt),
        statusText: m.status === 'played' ? '已播放' : '待播放',
        initial: (m.fromName || '家人').slice(0, 1),
      }));
      const voice = vr.voice || null;
      const voiceSub = !voice ? '复刻后，文字留言会用您的语气说给家人听'
        : voice.status === 'active' ? '已启用，文字留言会用您的语气'
          : voice.status === 'enrolling' ? '正在复刻，约 20–60 秒'
            : '复刻失败，可重新录制';
      const voiceTag = !voice ? '设置 ›' : voice.status === 'active' ? '已启用' : voice.status === 'enrolling' ? '复刻中' : '需重录';
      const voiceTone = voice && voice.status === 'failed' ? 'danger' : voice && voice.status === 'enrolling' ? 'copper' : 'jade';
      this.setData({ device, messages, voiceSub, voiceTag, voiceTone, loading: false });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  onText(e) { this.setData({ text: e.detail.value }); },
  async sendText() {
    const d = this.data.device;
    const text = String(this.data.text || '').trim();
    if (!d || !text) { wx.showToast({ title: '写一句想说的话', icon: 'none' }); return; }
    const payload = { text, playNow: true };
    if (this.data.replyTo) payload.parentId = this.data.replyTo.id;
    await this.send(payload);
  },
  async send(payload) {
    const d = this.data.device;
    if (!d || this.data.sending) return;
    this.setData({ sending: true });
    try {
      const r = await api.sendFamilyMessage(d.id, payload);
      if (!r.ok) throw new Error(r.error || '发送失败');
      if (r.voiceUsed === 'family') wx.showToast({ title: '已用你的声音转达', icon: 'success' });
      else if (r.delivered) wx.showToast({ title: '已让云班长转达', icon: 'success' });
      else wx.showToast({ title: r.deliveryError || '已保存，待机器人上线后播放', icon: 'none', duration: 2600 });
      this.setData({ text: '', replyTo: null });
      await this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ sending: false });
    }
  },
  toggleRecord() { if (this.data.recording) this.stopRecord(); else this.startRecord(); },
  startRecord() {
    if (this.data.recording || this.data.sending) return;
    wx.getSetting({
      success: (res) => {
        if (res.authSetting['scope.record'] === false) {
          wx.showModal({
            title: '需要麦克风权限',
            content: '请在设置中允许录音，录下的声音会由机器人播放给家人听。',
            confirmText: '去设置',
            success: (r) => { if (r.confirm) wx.openSetting(); },
          });
          return;
        }
        this.beginRecord();
      },
      fail: () => this.beginRecord(),
    });
  },
  beginRecord() {
    this.setData({ recording: true, recordSeconds: 0 });
    this.recordTimer = setInterval(() => {
      const s = this.data.recordSeconds + 1;
      if (s >= 60) { this.stopRecord(); return; }
      this.setData({ recordSeconds: s });
    }, 1000);
    this.recorder.start({ duration: 60000, sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 48000, format: 'mp3' });
  },
  stopRecord() {
    if (!this.data.recording) return;
    this.stopTimer();
    this.setData({ recording: false });
    this.recorder.stop();
  },
  stopTimer() { if (this.recordTimer) { clearInterval(this.recordTimer); this.recordTimer = null; } },
  onRecordStop(res) {
    const path = res && res.tempFilePath;
    if (!path) return;
    if ((res.duration || 0) < 800) { wx.showToast({ title: '录音太短了', icon: 'none' }); return; }
    wx.getFileSystemManager().readFile({
      filePath: path,
      encoding: 'base64',
      success: (r) => this.send({ audioBase64: r.data, audioFormat: 'mp3', text: this.data.text || '', playNow: true, parentId: this.data.replyTo ? this.data.replyTo.id : null }),
      fail: () => util.toastError({ message: '读取录音失败' }),
    });
  },
  replyTo(e) {
    const item = e.currentTarget.dataset.item;
    if (!item) return;
    this.setData({ replyTo: { id: item.id, name: item.fromName || '家人' } });
  },
  cancelReply() { this.setData({ replyTo: null }); },
  async play(e) {
    const d = this.data.device;
    const item = e.currentTarget.dataset.item;
    if (!d || !item || this.data.playing) return;
    this.setData({ playing: item.id });
    try {
      const r = await api.playFamilyMessage(d.id, item.id);
      if (!r.delivered) throw new Error(r.deliveryError || '机器人暂时不在线');
      wx.showToast({ title: r.voiceUsed === 'family' ? '正在用你的声音播放' : '正在播放', icon: 'success' });
      this.load();
    } catch (err) {
      util.toastError(err);
    } finally {
      this.setData({ playing: 0 });
    }
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  goVoice() { wx.navigateTo({ url: '/pages/voice/index' }); },
});
