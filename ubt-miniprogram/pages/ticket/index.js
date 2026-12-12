const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    user: null,
    types: [
      { key: 'policy', label: '政策咨询', icon: 'clipboard-list' },
      { key: 'benefit', label: '优待证办理', icon: 'medal' },
      { key: 'job', label: '就业服务', icon: 'graduation-cap' },
      { key: 'other', label: '其他事项', icon: 'user-round' },
    ],
    serviceType: 'policy',
    name: '',
    phone: '',
    ticket: null,
    loading: true,
    submitting: false,
    lastDone: null,
    review: { rating: 0, tags: [], comment: '' },
    ratingValues: [1, 2, 3, 4, 5],
    reviewTags: ['态度好', '讲解清楚', '办事高效', '环境舒适', '等待时间短'].map((label) => ({ label, active: false })),
    reviewed: false,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    const user = wx.getStorageSync('appUser') || {};
    this.setData({ name: user.nickname || '', user });
    this.load();
  },
  onShow() { if (api.getToken()) this.load(); },
  onHide() { this.clearTimer(); },
  onUnload() { this.clearTimer(); },
  clearTimer() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
  statusText(s) {
    return { waiting: '排队中', called: '请到窗口', serving: '办理中', done: '已完成', missed: '已过号', cancelled: '已取消' }[s] || s;
  },
  async load() {
    try {
      const app = getApp();
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (!device) { this.setData({ loading: false, device: null }); return; }
      app.setDevice(device.id);
      const cur = await api.currentTicket(device.id);
      const ticket = cur.ticket ? Object.assign({}, cur.ticket, { statusText: this.statusText(cur.ticket.status) }) : null;
      let lastDone = cur.lastDone ? Object.assign({}, cur.lastDone, { statusText: '已完成' }) : null;
      if (!lastDone) {
        try { lastDone = wx.getStorageSync('lastTicket_' + device.id) || null; } catch (e) { lastDone = null; }
      }
      let reviewed = false;
      if (!ticket && lastDone) {
        try {
          const r = await api.myReview(device.id, lastDone.id);
          reviewed = !!r.review;
        } catch (e) { reviewed = false; }
      }
      this.setData({ device, ticket, lastDone, reviewed, loading: false });
      if (ticket && ['waiting', 'called', 'serving'].includes(ticket.status)) this.poll();
      if (ticket && ticket.status === 'done') this.finish(ticket);
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  poll() {
    this.clearTimer();
    this.timer = setInterval(async () => {
      const d = this.data.device;
      if (!d) return;
      try {
        const r = await api.currentTicket(d.id);
        if (!r.ticket) {
          this.clearTimer();
          let lastDone = r.lastDone ? Object.assign({}, r.lastDone, { statusText: '已完成' }) : null;
          if (lastDone) {
            let reviewed = false;
            try { const rv = await api.myReview(d.id, lastDone.id); reviewed = !!rv.review; } catch (e) { reviewed = false; }
            this.setData({ ticket: null, lastDone, reviewed });
          } else {
            this.setData({ ticket: null });
          }
          return;
        }
        const ticket = Object.assign({}, r.ticket, { statusText: this.statusText(r.ticket.status) });
        this.setData({ ticket });
        if (ticket.status === 'done') this.finish(ticket);
        if (['missed', 'cancelled'].includes(ticket.status)) this.clearTimer();
      } catch (e) { /* keep polling */ }
    }, 5000);
  },
  finish(ticket) {
    this.clearTimer();
    if (this.data.device) {
      try { wx.setStorageSync('lastTicket_' + this.data.device.id, ticket); } catch (e) { /* ignore */ }
    }
    this.setData({ lastDone: ticket, ticket: null, reviewed: false });
  },
  pickType(e) { this.setData({ serviceType: e.currentTarget.dataset.key }); },
  onName(e) { this.setData({ name: e.detail.value }); },
  onPhone(e) { this.setData({ phone: e.detail.value }); },
  async take() {
    const d = this.data.device;
    if (!d || this.data.submitting) return;
    this.setData({ submitting: true });
    try {
      const r = await api.takeTicket(d.id, {
        serviceType: this.data.serviceType, name: this.data.name, phone: this.data.phone,
      });
      const ticket = Object.assign({}, r.ticket, { statusText: this.statusText(r.ticket.status) });
      this.setData({ ticket, lastDone: null, reviewed: false });
      wx.showToast({ title: '取号成功', icon: 'success' });
      this.poll();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ submitting: false });
    }
  },
  cancel() {
    const d = this.data.device;
    const t = this.data.ticket;
    if (!d || !t) return;
    wx.showModal({
      title: '取消排队',
      content: '取消后需要重新取号。',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await api.cancelTicket(d.id, t.id);
          this.clearTimer();
          this.setData({ ticket: null });
          wx.showToast({ title: '已取消', icon: 'success' });
        } catch (e) { util.toastError(e); }
      },
    });
  },
  setRating(e) { this.setData({ 'review.rating': Number(e.currentTarget.dataset.value) }); },
  toggleTag(e) {
    const tag = e.currentTarget.dataset.tag;
    const tags = (this.data.review.tags || []).slice();
    const i = tags.indexOf(tag);
    if (i >= 0) tags.splice(i, 1); else tags.push(tag);
    const options = this.data.reviewTags.map((x) => ({ label: x.label, active: tags.indexOf(x.label) >= 0 }));
    this.setData({ 'review.tags': tags, reviewTags: options });
  },
  onComment(e) { this.setData({ 'review.comment': e.detail.value }); },
  async submitReview() {
    const d = this.data.device;
    const t = this.data.lastDone;
    const rating = Number(this.data.review.rating);
    if (!d || !t) return;
    if (!rating) { wx.showToast({ title: '请选择评分', icon: 'none' }); return; }
    try {
      await api.submitReview(d.id, {
        ticketId: t.id, rating, tags: this.data.review.tags, comment: this.data.review.comment,
      });
      this.setData({ reviewed: true, 'review.rating': 0, 'review.tags': [], 'review.comment': '', reviewTags: this.data.reviewTags.map((x) => ({ label: x.label, active: false })) });
      wx.showToast({ title: '感谢评价', icon: 'success' });
    } catch (e) { util.toastError(e); }
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
});
