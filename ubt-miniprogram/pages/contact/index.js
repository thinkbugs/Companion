const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    user: null,
    current: null,
    stationName: '示例服务站',
    onlineText: '状态未知',
    deviceName: '',
    deviceText: '未绑定设备',
    reasons: [
      { key: 'policy', label: '政策咨询', desc: '优待、抚恤、就业等政策' },
      { key: 'guide', label: '办事材料', desc: '流程、材料与窗口指引' },
      { key: 'service', label: '预约取号', desc: '到站时段与现场排队' },
      { key: 'device', label: '设备使用', desc: '机器人、语音或小程序问题' },
      { key: 'complaint', label: '投诉建议', desc: '服务态度或处理结果' },
    ],
    activeReason: '',
    reasonLabel: '',
    message: '',
    contact: '',
    phoneHint: '',
    submitting: false,
    submitted: false,
    handoffId: 0,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  async load() {
    try {
      const app = getApp();
      let ov;
      try {
        ov = await api.overview(app.globalData.deviceId || 0);
      } catch (e) {
        if (app.globalData.deviceId && (e.status === 403 || e.status === 404)) {
          ov = await api.overview(0);
        } else {
          throw e;
        }
      }
      const user = ov.user || null;
      const current = ov.current || null;
      this.setData({
        user,
        current,
        stationName: (ov.staff && ov.staff.orgName) || this.data.stationName,
        onlineText: current ? (current.online ? '机器人在线' : '机器人离线') : '未绑定设备',
        deviceName: current ? current.name : '',
        deviceText: current ? `${current.name} · ${current.online ? '在线' : '离线'}` : '未绑定设备',
        phoneHint: user && user.phone ? `已绑定 ${user.phone}` : '未绑定手机号',
      });
    } catch (e) {
      util.toastError(e);
    }
  },
  pickReason(e) {
    const key = e.currentTarget.dataset.key;
    const one = this.data.reasons.find((x) => x.key === key);
    this.setData({ activeReason: key, reasonLabel: one ? one.label : '' });
  },
  onMessage(e) { this.setData({ message: e.detail.value }); },
  onContact(e) { this.setData({ contact: e.detail.value }); },
  resetForm() {
    this.setData({
      activeReason: '', reasonLabel: '', message: '', contact: '',
      submitting: false, submitted: false, handoffId: 0,
    });
  },
  async submit() {
    const d = this.data.current;
    if (!d) { wx.showToast({ title: '请先绑定设备', icon: 'none' }); return; }
    if (!this.data.activeReason) { wx.showToast({ title: '请选择协助类型', icon: 'none' }); return; }
    const message = String(this.data.message || '').trim();
    if (message.length < 2) { wx.showToast({ title: '请简单说明需要协助的事项', icon: 'none' }); return; }
    if (this.data.submitting) return;
    const contact = String(this.data.contact || '').replace(/[^\d+]/g, '');
    if (contact && contact.replace(/\D/g, '').length < 6) {
      wx.showToast({ title: '回访号码格式不正确', icon: 'none' });
      return;
    }
    const contactLine = contact
      ? `回访号码：${contact}`
      : (this.data.user && this.data.user.phone ? '回访号码：按账号绑定手机号' : '回访号码：未填写');
    const summary = `协助类型：${this.data.reasonLabel}\n事项：${message}\n${contactLine}`.slice(0, 500);
    this.setData({ submitting: true });
    try {
      const r = await api.requestHandoff(d.id, `联系服务站 · ${this.data.reasonLabel}`, summary);
      this.setData({ submitting: false, submitted: true, handoffId: r.handoffId || 0 });
      wx.pageScrollTo({ scrollTop: 0, duration: 240 });
    } catch (e) {
      this.setData({ submitting: false });
      util.toastError(e);
    }
  },
  goAppointment() { wx.navigateTo({ url: '/pages/appointment/index' }); },
  goTicket() { wx.navigateTo({ url: '/pages/ticket/index' }); },
  goHelp() { wx.navigateTo({ url: '/pages/guide/index' }); },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  goMine() { wx.switchTab({ url: '/pages/mine/index' }); },
});
