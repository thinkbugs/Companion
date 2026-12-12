const api = require('../../utils/api');
const util = require('../../utils/util');

const MAX_SECONDS = 20;
const SAMPLE_TEXT = '老班长您好，我是小云。天气凉了，记得添衣，按时吃药，我晚上回家陪您吃饭。';

Page({
  data: {
    loading: true,
    voice: null,
    recording: false,
    seconds: 0,
    consent: false,
    uploading: false,
    polling: false,
    previewText: '老班长，天气凉了，记得添衣。',
    previewing: false,
    sampleText: SAMPLE_TEXT,
    statusText: '未复刻',
    statusTone: 'muted',
    active: false,
    profile: null,
    profileDurationText: '—',
    denied: false,
  },

  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this._shown = false;
    this.recorder = wx.getRecorderManager();
    this.recorder.onStop((res) => this.onRecordStop(res));
    this.recorder.onError(() => {
      this.stopTimer();
      this.setData({ recording: false });
      util.toastError({ message: '录音失败，请检查麦克风权限' });
    });
    this.audio = wx.createInnerAudioContext();
    this.audio.onEnded(() => this.setData({ previewing: false }));
    this.audio.onError(() => { this.setData({ previewing: false }); util.toastError({ message: '试听播放失败' }); });
    this.load();
  },

  onShow() {
    if (!this._shown) { this._shown = true; return; }
    if (api.getToken()) this.load();
  },

  onHide() {
    this.stopPoll();
  },

  onUnload() {
    this.stopTimer();
    this.stopPoll();
    if (this.audio) {
      try { this.audio.stop(); } catch (e) { /* already released */ }
      try { this.audio.destroy(); } catch (e) { /* already released */ }
      this.audio = null;
    }
  },

  async load() {
    try {
      const [r, deviceList] = await Promise.all([
        api.familyVoice(),
        api.devices().catch(() => ({ devices: [] })),
      ]);
      const allowed = (deviceList.devices || []).some((d) => d.relation === 'owner' || d.relation === 'family');
      if (!allowed) {
        this.setData({
          loading: false, denied: true, voice: null, active: false,
          statusText: '仅设备主人或家人可用', statusTone: 'copper',
        });
        return;
      }
      this.setData({ denied: false });
      this.applyVoice(r.voice);
      if (r.voice && r.voice.status === 'enrolling') this.poll();
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },

  reloadVoice() { this.load(); },
  goBack() { wx.navigateBack({ delta: 1, fail: () => wx.switchTab({ url: '/pages/mine/index' }) }); },

  applyVoice(voice) {
    const v = voice || null;
    const status = v && v.status;
    const profile = v && v.profile;
    const usable = status === 'active' && !!profile;
    const statusText = usable
      ? (v.error ? '已恢复原音色，仍可正常使用' : '已可用来播报文字留言')
      : status === 'active' ? '音色未就绪，请重新录制'
        : status === 'enrolling' ? '正在复刻，大约 20–60 秒…'
          : status === 'failed' ? '复刻失败，请重新录制' : '未复刻';
    const statusTone = usable ? 'jade' : status === 'active' || status === 'failed' ? 'copper' : 'muted';
    this.setData({
      loading: false, voice: v, profile: profile || null, active: usable,
      statusText, statusTone, recording: status === 'enrolling' ? false : this.data.recording,
      seconds: status === 'enrolling' ? 0 : this.data.seconds,
      consent: v ? true : this.data.consent,
      profileDurationText: profile && profile.durationMs ? Math.round(profile.durationMs / 1000) + ' 秒' : '—',
    });
  },

  poll() {
    if (this.data.polling) return;
    this.setData({ polling: true });
    this.pollTimer = setInterval(async () => {
      try {
        const r = await api.familyVoice();
        this.applyVoice(r.voice);
        if (!r.voice || r.voice.status !== 'enrolling') this.stopPoll();
      } catch (e) { /* keep polling */ }
    }, 3000);
  },

  stopPoll() {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    if (this.data.polling) this.setData({ polling: false });
  },

  toggleConsent() { this.setData({ consent: !this.data.consent }); },

  toggleRecord() {
    if (this.data.recording) { this.stopRecord(); return; }
    if (!this.data.consent) { wx.showToast({ title: '请先授权使用您的声音', icon: 'none' }); return; }
    if (this.data.uploading) return;
    this.startRecord();
  },

  startRecord() {
    wx.getSetting({
      success: (res) => {
        if (res.authSetting['scope.record'] === false) {
          wx.showModal({
            title: '需要麦克风权限', content: '录音仅用于复刻您的声音来播报文字留言，可随时删除。',
            confirmText: '去设置', success: (r) => { if (r.confirm) wx.openSetting(); },
          });
          return;
        }
        this.beginRecord();
      },
      fail: () => this.beginRecord(),
    });
  },

  beginRecord() {
    this.setData({ recording: true, seconds: 0 });
    this.timer = setInterval(() => {
      const s = this.data.seconds + 1;
      if (s >= MAX_SECONDS) { this.stopRecord(); return; }
      this.setData({ seconds: s });
    }, 1000);
    this.recorder.start({ duration: MAX_SECONDS * 1000, sampleRate: 16000, numberOfChannels: 1, format: 'wav' });
  },

  stopRecord() {
    if (!this.data.recording) return;
    this.stopTimer();
    this.setData({ recording: false });
    this.recorder.stop();
  },

  stopTimer() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },

  onRecordStop(res) {
    const path = res && res.tempFilePath;
    if (!path) return;
    if ((res.duration || 0) < 5000) { wx.showToast({ title: '请至少录 5 秒', icon: 'none' }); return; }
    this.setData({ uploading: true });
    wx.getFileSystemManager().readFile({
      filePath: path,
      encoding: 'base64',
      success: async (r) => {
        try {
          const out = await api.enrollFamilyVoice({
            audioBase64: r.data, audioFormat: 'wav', consent: true, name: '我的声音',
          });
          this.applyVoice(out.voice);
          this.poll();
          wx.showToast({ title: '正在复刻，请稍候', icon: 'none', duration: 2400 });
        } catch (e) { util.toastError(e); }
        finally { this.setData({ uploading: false }); }
      },
      fail: () => { this.setData({ uploading: false }); util.toastError({ message: '读取录音失败' }); },
    });
  },

  onPreviewText(e) { this.setData({ previewText: e.detail.value }); },

  async preview() {
    if (this.data.previewing) return;
    const text = String(this.data.previewText || '').trim();
    if (!text) { wx.showToast({ title: '写一句话再试听', icon: 'none' }); return; }
    this.setData({ previewing: true });
    wx.showLoading({ title: '合成中' });
    try {
      const r = await api.previewFamilyVoice(text);
      const file = `${wx.env.USER_DATA_PATH}/voice-preview.mp3`;
      wx.getFileSystemManager().writeFile({
        filePath: file, data: r.audioBase64, encoding: 'base64',
        success: () => {
          if (this.audio) { this.audio.src = file; this.audio.play(); }
        },
        fail: () => { this.setData({ previewing: false }); util.toastError({ message: '试听文件写入失败' }); },
      });
    } catch (e) {
      this.setData({ previewing: false });
      util.toastError(e);
    } finally { wx.hideLoading(); }
  },

  async remove() {
    try {
      await new Promise((resolve, reject) => {
        wx.showModal({
          title: '删除我的声音', content: '删除后文字留言将改用云班长音色，直到您重新复刻。',
          confirmText: '删除', confirmColor: '#a24b3a',
          success: (r) => (r.confirm ? resolve() : reject(new Error('cancel'))),
          fail: reject,
        });
      });
      await api.deleteFamilyVoice();
      this.applyVoice(null);
      wx.showToast({ title: '已删除', icon: 'success' });
    } catch (e) { if (e.message !== 'cancel') util.toastError(e); }
  },
});
