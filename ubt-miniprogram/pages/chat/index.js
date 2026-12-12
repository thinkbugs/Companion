const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    deviceName: '',
    messages: [],
    input: '',
    speak: false,
    sending: false,
    scrollTo: '',
    quick: ['优待证怎么申领？', '服务站今天上班吗？', '给我讲讲老兵故事', '帮我定个吃药的提醒'],
    plusPanel: false,
    userAvatar: '',
    userInitial: '微',
    loading: true,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    const user = wx.getStorageSync('appUser') || {};
    this.setData({ userAvatar: user.avatar || '', userInitial: (user.nickname || '微').slice(0, 1) });
    this.load();
  },
  onShow() {
    if (!api.getToken()) return;
    const app = getApp();
    const id = app.globalData.deviceId;
    if (id && (!this.data.device || this.data.device.id !== id)) this.load();
    this.consumePrompt();
  },
  onHide() { this.setData({ plusPanel: false }); },
  decorate(list) {
    let prev = 0;
    return (list || []).map((m) => {
      const showTime = !prev || (m.ts - prev > 5 * 60 * 1000);
      prev = m.ts;
      return Object.assign({}, m, { showTime, timeText: util.fmtTime(m.ts) });
    });
  },
  async load() {
    const app = getApp();
    let id = app.globalData.deviceId;
    try {
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === id) || devices[0] || null;
      if (!device) { this.setData({ loading: false }); return; }
      app.setDevice(device.id);
      id = device.id;
      let messages = util.loadChat(id);
      if (!messages.length) {
        const r = await api.turns(id);
        const turns = (r.turns || []).slice().reverse();
        turns.forEach((t) => {
          if (t.user) messages.push({ id: 'u' + t.id, role: 'user', text: t.user, ts: t.ts });
          if (t.assistant) messages.push({ id: 'a' + t.id, role: 'assistant', text: t.assistant, sources: t.sources || [], ts: t.ts });
        });
      }
      if (!messages.length) {
        messages.push({ id: 'welcome', role: 'assistant', text: '老班长您好，我是云班长。可以问我政策、办事和站内服务。', ts: Date.now() });
      }
      messages = this.decorate(messages);
      util.saveChat(id, messages);
      wx.setNavigationBarTitle({ title: device.name || '云班长' });
      this.setData({ device, deviceName: device.name, messages, loading: false });
      if (this.pendingPrompt) this.consumePrompt();
      this.scrollBottom();
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  consumePrompt() {
    let prompt = '';
    try { prompt = wx.getStorageSync('chatPrompt') || ''; } catch (e) { prompt = ''; }
    if (!prompt) return;
    if (!this.data.device) { this.pendingPrompt = prompt; return; }
    wx.removeStorageSync('chatPrompt');
    this.pendingPrompt = '';
    this.setData({ input: prompt });
    setTimeout(() => { if (this.data.device && !this.data.sending) this.send(); }, 600);
  },
  onInput(e) { this.setData({ input: e.detail.value }); },
  toggleSpeak() { this.setData({ speak: !this.data.speak }); },
  togglePlus() { this.setData({ plusPanel: !this.data.plusPanel }); },
  useQuick(e) {
    this.setData({ input: e.currentTarget.dataset.text, plusPanel: false });
    this.send();
  },
  micHint() {
    wx.showModal({
      title: '语音对话',
      content: '语音请直接在机器人旁说“云班长”。手机上目前只支持文字，避免与机器人麦克风互相抢占。',
      showCancel: false,
    });
  },
  goShows() { this.setData({ plusPanel: false }); wx.switchTab({ url: '/pages/shows/index' }); },
  goReminders() { this.setData({ plusPanel: false }); wx.navigateTo({ url: '/pages/reminders/index' }); },
  goMembers() { this.setData({ plusPanel: false }); wx.navigateTo({ url: '/pages/members/index' }); },
  goFaces() { this.setData({ plusPanel: false }); wx.navigateTo({ url: '/pages/faces/index' }); },
  goMessages() { this.setData({ plusPanel: false }); wx.navigateTo({ url: '/pages/messages/index' }); },
  scrollBottom() {
    setTimeout(() => this.setData({ scrollTo: 'bottom-anchor' }), 60);
  },
  async send() {
    const text = String(this.data.input || '').trim();
    const device = this.data.device;
    if (!text || this.data.sending || !device) return;
    let messages = this.data.messages.concat([{ id: 'u' + Date.now(), role: 'user', text, ts: Date.now() }]);
    messages = this.decorate(messages);
    this.setData({ messages, input: '', sending: true, plusPanel: false });
    util.saveChat(device.id, messages);
    this.scrollBottom();
    try {
      const r = await api.turn(device.id, text, this.data.speak);
      if (!r.ok) throw new Error(r.error || '对话失败');
      const reply = r.reply || '我暂时没有查到相关内容，可以换个说法再问我。';
      messages.push({ id: 'a' + Date.now(), role: 'assistant', text: reply, sources: r.sources || [], spoken: !!r.spoken, ts: Date.now() });
      messages = this.decorate(messages);
      this.setData({ messages });
      util.saveChat(device.id, messages);
    } catch (e) {
      messages.push({ id: 'e' + Date.now(), role: 'error', text: e.message || '网络异常，请稍后再试', ts: Date.now() });
      messages = this.decorate(messages);
      this.setData({ messages });
      util.saveChat(device.id, messages);
    } finally {
      this.setData({ sending: false });
      this.scrollBottom();
    }
  },
  clearHistory() {
    const device = this.data.device;
    if (!device) return;
    wx.showModal({
      title: '清空本机对话',
      content: '只清除小程序本地缓存，不影响后台对话审计。',
      success: (r) => {
        if (!r.confirm) return;
        const messages = this.decorate([{ id: 'welcome', role: 'assistant', text: '对话已清空。老班长，想问点什么？', ts: Date.now() }]);
        util.saveChat(device.id, messages);
        this.setData({ messages });
      },
    });
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
});
