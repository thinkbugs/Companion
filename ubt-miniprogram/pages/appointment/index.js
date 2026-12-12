const api = require('../../utils/api');
const util = require('../../utils/util');

function todayStr(offset = 0) {
  const d = new Date(Date.now() + offset * 86400000);
  return d.getFullYear() + '-' + util.pad(d.getMonth() + 1) + '-' + util.pad(d.getDate());
}

Page({
  data: {
    device: null,
    types: [
      { key: 'policy', label: '政策咨询', icon: 'clipboard-list' },
      { key: 'benefit', label: '优待证', icon: 'medal' },
      { key: 'job', label: '就业服务', icon: 'graduation-cap' },
      { key: 'other', label: '其他', icon: 'user-round' },
    ],
    serviceType: 'policy',
    date: todayStr(0),
    minDate: todayStr(0),
    maxDate: todayStr(30),
    slots: [],
    slot: '',
    name: '',
    phone: '',
    mine: [],
    loading: true,
    booking: false,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    const user = wx.getStorageSync('appUser') || {};
    this.setData({ name: user.nickname || '' });
    this.load();
  },
  onShow() { if (api.getToken()) this.load(); },
  async load() {
    try {
      const app = getApp();
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (!device) { this.setData({ loading: false, device: null }); return; }
      app.setDevice(device.id);
      const mine = await api.myAppointments(device.id);
      const statusText = { booked: '已预约', confirmed: '已确认', checked_in: '已签到', completed: '已完成', cancelled: '已取消', missed: '已爽约' };
      const appointments = (mine.appointments || []).map((a) => Object.assign({}, a, {
        statusText: statusText[a.status] || a.status,
        canCancel: ['booked', 'confirmed'].includes(a.status),
        canCheckin: ['booked', 'confirmed'].includes(a.status) && a.date === todayStr(0),
      }));
      this.setData({ device, mine: appointments, loading: false });
      await this.loadSlots();
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  async loadSlots() {
    const d = this.data.device;
    if (!d) return;
    try {
      const r = await api.appointmentSlots(d.id, this.data.date, this.data.serviceType);
      this.setData({ slots: r.slots || [] });
    } catch (e) { util.toastError(e); }
  },
  pickType(e) { this.setData({ serviceType: e.currentTarget.dataset.key, slot: '' }); this.loadSlots(); },
  onDate(e) { this.setData({ date: e.detail.value, slot: '' }); this.loadSlots(); },
  pickSlot(e) {
    const item = e.currentTarget.dataset.item;
    if (!item.available) { wx.showToast({ title: '该时段已约满', icon: 'none' }); return; }
    this.setData({ slot: item.slot });
  },
  onName(e) { this.setData({ name: e.detail.value }); },
  onPhone(e) { this.setData({ phone: e.detail.value }); },
  async book() {
    const d = this.data.device;
    if (!d || this.data.booking) return;
    if (!this.data.slot) { wx.showToast({ title: '请选择时段', icon: 'none' }); return; }
    this.setData({ booking: true });
    try {
      const r = await api.createAppointment(d.id, {
        date: this.data.date, slot: this.data.slot, serviceType: this.data.serviceType,
        name: this.data.name, phone: this.data.phone,
      });
      wx.showToast({ title: r.existing ? '已有同时段预约' : '预约成功', icon: 'success' });
      this.setData({ slot: '' });
      await this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ booking: false });
    }
  },
  cancel(e) {
    const item = e.currentTarget.dataset.item;
    wx.showModal({
      title: '取消预约',
      content: `取消 ${item.date} ${item.slot} 的预约？`,
      success: async (r) => {
        if (!r.confirm) return;
        try { await api.cancelAppointment(this.data.device.id, item.id); this.load(); }
        catch (err) { util.toastError(err); }
      },
    });
  },
  async checkin(e) {
    const item = e.currentTarget.dataset.item;
    try {
      const r = await api.checkinAppointment(this.data.device.id, item.id);
      wx.showModal({ title: '签到成功', content: `已生成现场号 ${r.ticket.ticketNo}，请留意叫号。`, showCancel: false, success: () => wx.navigateTo({ url: '/pages/ticket/index' }) });
      this.load();
    } catch (err) { util.toastError(err); }
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
});
