const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    reminders: [],
    loading: true,
    text: '',
    date: '',
    time: '08:00',
    repeat: 'none',
    repeatLabel: '仅一次',
    repeatOptions: [
      { key: 'none', label: '仅一次' },
      { key: 'daily', label: '每天' },
      { key: 'weekdays', label: '工作日' },
    ],
    saving: false,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    const t = new Date(Date.now() + 60 * 60 * 1000);
    const date = t.getFullYear() + '-' + util.pad(t.getMonth() + 1) + '-' + util.pad(t.getDate());
    this.setData({ date, time: util.pad(t.getHours()) + ':' + util.pad(t.getMinutes()) });
    this.load();
  },
  async load() {
    const app = getApp();
    try {
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (!device) { this.setData({ loading: false }); return; }
      app.setDevice(device.id);
      const r = await api.reminders(device.id);
      const reminders = (r.reminders || []).map((x) => Object.assign({}, x, {
        timeText: util.fmtDate(x.at),
        repeatLabel: { none: '仅一次', daily: '每天', weekdays: '工作日' }[x.repeat] || '仅一次',
      })).sort((a, b) => a.at - b.at);
      this.setData({ device, reminders, loading: false });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  onText(e) { this.setData({ text: e.detail.value }); },
  onDate(e) { this.setData({ date: e.detail.value }); },
  onTime(e) { this.setData({ time: e.detail.value }); },
  pickRepeat(e) { const r = this.data.repeatOptions[Number(e.detail.value)]; this.setData({ repeat: r.key, repeatLabel: r.label }); },
  async add() {
    const d = this.data.device;
    const text = String(this.data.text || '').trim();
    if (!d) return;
    if (!text) { wx.showToast({ title: '请输入提醒内容', icon: 'none' }); return; }
    const at = new Date(this.data.date + 'T' + this.data.time + ':00').getTime();
    if (!Number.isFinite(at) || at < Date.now() + 5000) { wx.showToast({ title: '请选择未来时间', icon: 'none' }); return; }
    this.setData({ saving: true });
    try {
      const r = await api.addReminder(d.id, { text, at, repeat: this.data.repeat });
      if (!r.ok) throw new Error(r.error || '新增失败');
      wx.showToast({ title: '已设置', icon: 'success' });
      this.setData({ text: '' });
      this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ saving: false });
    }
  },
  remove(e) {
    const id = e.currentTarget.dataset.id;
    const d = this.data.device;
    if (!d) return;
    wx.showModal({
      title: '删除提醒',
      content: '删除后机器人将不再提醒。',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await api.deleteReminder(d.id, id);
          this.load();
        } catch (err) { util.toastError(err); }
      },
    });
  },
});
