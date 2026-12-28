const api = require('../../utils/api');
const util = require('../../utils/util');
const role = require('../../utils/role');

Page({
  goHome() { wx.reLaunch({ url: '/pages/home/index' }); },
  data: {
    loading: true,
    denied: false,
    overview: null,
    journey: null,
    recentReviews: [],
    appointments: [],
    windows: [],
    tickets: [],
    runningSchedule: 0,
    deviceIndex: 0,
    relation: 'family',
    relations: [
      { key: 'family', label: '家人' },
      { key: 'visitor', label: '临时访客' },
      { key: 'owner', label: '主人' },
    ],
    ttl: 60,
    ttls: [
      { value: 30, label: '30 分钟' },
      { value: 60, label: '60 分钟' },
      { value: 120, label: '120 分钟' },
    ],
    note: '',
    relationLabel: '家人',
    ttlLabel: '60 分钟',
    selectedDeviceName: '',
    issuing: false,
    modal: null,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    if (!role.guardStaffPage(this)) return;
    this.load();
  },
  onShow() {
    if (!api.getToken()) return;
    if (!role.isStaffNow()) return;
    this.load();
    if (!this.timer) this.timer = setInterval(() => this.load(), 15000);
  },
  onHide() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
  onUnload() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
  async load() {
    if (!role.isStaffNow()) return;
    try {
      const o = await api.staffOverview();
      const devices = (o.devices || []).map((d) => Object.assign({}, d, {
        stateText: (d.online ? '在线' : '离线') + (d.battery === null ? '' : ' · ' + d.battery + '%'),
      }));
      const alerts = (o.alerts || []).map((a) => Object.assign({}, a, {
        timeText: util.relative(a.createdAt),
        severityLabel: { low: '提示', medium: '关注', high: '重要', critical: '紧急' }[a.severity] || a.severity,
      }));
      const handoffs = (o.handoffs || []).map((h) => Object.assign({}, h, { timeText: util.relative(h.createdAt) }));
      const statusText = { waiting: '等待', called: '已叫号', serving: '办理中', done: '完成', missed: '过号', cancelled: '取消' };
      const tickets = (o.tickets || []).filter((t) => ['waiting', 'called', 'serving'].includes(t.status)).map((t) => Object.assign({}, t, { statusText: statusText[t.status] || t.status }));
      this.setData({ overview: Object.assign({}, o, { devices, alerts, handoffs }), tickets, loading: false, selectedDeviceName: devices.length ? devices[0].name : '' });
      this.loadJourney();
      this.loadAppointments();
    } catch (e) {
      this.setData({ loading: false, denied: e.status === 403 });
      if (e.status !== 403) util.toastError(e);
    }
  },
  runSchedule(e) {
    const item = e.currentTarget.dataset.item;
    if (!item) return;
    wx.showModal({
      title: '立即开演',
      content: `《${item.programName}》将在 ${item.deviceName} 开演；电量/空间不满足时会记录为未开演。`,
      confirmText: '开演',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ runningSchedule: item.id });
        try {
          const out = await api.runStaffSchedule(item.id);
          if (out.blocked) throw new Error(out.reason || '设备当前不满足开演条件');
          wx.showToast({ title: '已开演', icon: 'success' });
          this.load();
        } catch (err) {
          util.toastError(err);
        } finally {
          this.setData({ runningSchedule: 0 });
        }
      },
    });
  },
  resolveHandoff(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '处理工单',
      content: '确认该转人工工单已由员工跟进处理？',
      success: async (r) => {
        if (!r.confirm) return;
        try { await api.resolveStaffHandoff(id); wx.showToast({ title: '已处理', icon: 'success' }); this.load(); }
        catch (err) { util.toastError(err); }
      },
    });
  },
  resolveAlert(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '处理告警',
      content: '确认该告警已经处理？',
      success: async (r) => {
        if (!r.confirm) return;
        try { await api.resolveStaffAlert(id); wx.showToast({ title: '已处理', icon: 'success' }); this.load(); }
        catch (err) { util.toastError(err); }
      },
    });
  },
  async loadAppointments() {
    try {
      const today = new Date();
      const date = today.getFullYear() + '-' + util.pad(today.getMonth() + 1) + '-' + util.pad(today.getDate());
      const r = await api.staffAppointments(date);
      const statusText = { booked: '已预约', confirmed: '已确认', checked_in: '已签到', completed: '已完成', cancelled: '已取消', missed: '已爽约' };
      const appointments = (r.appointments || []).map((a) => Object.assign({}, a, { statusText: statusText[a.status] || a.status }));
      const w = await api.staffWindows();
      this.setData({ appointments, windows: w.windows || [] });
    } catch (e) { /* ignore */ }
  },
  appointmentAction(e) {
    const item = e.currentTarget.dataset.item;
    const action = e.currentTarget.dataset.action;
    const labels = { confirm: '确认', cancel: '取消', checkin: '签到', done: '完成' };
    wx.showModal({
      title: labels[action] + '预约',
      content: `${item.name || '用户'} ${item.slot} ${item.serviceLabel}`,
      success: async (r) => {
        if (!r.confirm) return;
        try {
          const out = await api.staffAppointmentAction(item.id, action);
          if (action === 'checkin' && out.ticket) wx.showToast({ title: '已取号 ' + out.ticket.ticketNo, icon: 'none', duration: 2600 });
          else wx.showToast({ title: '已更新', icon: 'success' });
          this.loadAppointments();
        } catch (err) { util.toastError(err); }
      },
    });
  },
  async loadJourney() {
    try {
      const j = await api.staffJourney(7);
      const recentReviews = (j.reviews && j.reviews.recent ? j.reviews.recent : []).slice(0, 3).map((r) => Object.assign({}, r, { stars: '★★★★★'.slice(0, r.rating) }));
      this.setData({ journey: j, recentReviews });
    } catch (e) { /* ignore */ }
  },
  callTicket(e) {
    const item = e.currentTarget.dataset.item;
    if (!item) return;
    const names = (this.data.windows || []).map((w) => w.name);
    if (names.length) {
      wx.showActionSheet({
        itemList: names,
        success: (r) => this.doCall(item, names[r.tapIndex]),
      });
      return;
    }
    wx.showModal({
      title: '叫号 ' + item.ticketNo,
      content: '请输入窗口名称（可选）',
      editable: true,
      placeholderText: '例如：1号窗口',
      success: (r) => { if (r.confirm) this.doCall(item, (r.content || '1号窗口').trim()); },
    });
  },
  async doCall(item, counter) {
    try {
      await api.callTicket(item.id, { counter, announce: true });
      wx.showToast({ title: '已叫号', icon: 'success' });
      this.load();
    } catch (err) { util.toastError(err); }
  },
  ticketAction(e) {
    const item = e.currentTarget.dataset.item;
    const action = e.currentTarget.dataset.action;
    if (!item) return;
    const labels = { done: '完成', miss: '过号', serve: '开始办理' };
    wx.showModal({
      title: labels[action] + ' ' + item.ticketNo,
      content: '确认将该号标记为“' + labels[action] + '”？',
      success: async (r) => {
        if (!r.confirm) return;
        try { await api.ticketAction(item.id, action); wx.showToast({ title: '已更新', icon: 'success' }); this.load(); }
        catch (err) { util.toastError(err); }
      },
    });
  },
  pickDevice(e) {
    const i = Number(e.detail.value);
    const d = this.data.overview.devices[i];
    this.setData({ deviceIndex: i, selectedDeviceName: d ? d.name : '' });
  },
  pickRelation(e) { const r = this.data.relations[Number(e.detail.value)]; this.setData({ relation: r.key, relationLabel: r.label }); },
  pickTtl(e) { const t = this.data.ttls[Number(e.detail.value)]; this.setData({ ttl: t.value, ttlLabel: t.label }); },
  onNote(e) { this.setData({ note: e.detail.value }); },
  async issue() {
    const o = this.data.overview;
    if (!o || !o.devices.length) { wx.showToast({ title: '没有可用设备', icon: 'none' }); return; }
    const device = o.devices[this.data.deviceIndex];
    this.setData({ issuing: true });
    try {
      const r = await api.createMemberCode(device.id, {
        relation: this.data.relation,
        ttlSeconds: this.data.relation === 'visitor' ? this.data.ttl * 60 : 600,
        note: this.data.note,
      });
      this.setData({
        modal: {
          code: r.code.code,
          relationLabel: util.relationLabel(r.code.relation),
          deviceName: device.name,
          expiryText: util.fmtDate(r.code.expiresAt),
        },
        note: '',
      });
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ issuing: false });
    }
  },
  copyCode() {
    if (!this.data.modal) return;
    wx.setClipboardData({ data: this.data.modal.code });
  },
  closeModal() { this.setData({ modal: null }); },
  controlDevice(e) {
    const id = Number(e.currentTarget.dataset.id);
    getApp().setDevice(id);
    wx.switchTab({ url: '/pages/control/index' });
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  noop() {},
});
