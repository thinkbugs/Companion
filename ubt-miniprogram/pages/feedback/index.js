const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    user: null,
    current: null,
    categories: [
      { key: 'suggestion', label: '功能建议', desc: '希望增加或改进的能力' },
      { key: 'problem', label: '使用问题', desc: '按钮、页面或设备异常' },
      { key: 'content', label: '内容纠错', desc: '政策、办事或播报内容有误' },
      { key: 'service', label: '服务投诉', desc: '对服务站处理不满意' },
      { key: 'other', label: '其他', desc: '以上都不属于' },
    ],
    activeCategory: '',
    categoryLabel: '',
    text: '',
    contact: '',
    phoneHint: '',
    deviceText: '',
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
        phoneHint: user && user.phone ? `已绑定 ${user.phone}` : '未绑定手机号',
        deviceText: current ? `${current.name} · ${current.online ? '在线' : '离线'}` : '未绑定设备',
      });
    } catch (e) {
      util.toastError(e);
    }
  },
  pickCategory(e) {
    const key = e.currentTarget.dataset.key;
    const one = this.data.categories.find((x) => x.key === key);
    this.setData({ activeCategory: key, categoryLabel: one ? one.label : '' });
  },
  onText(e) { this.setData({ text: e.detail.value }); },
  onContact(e) { this.setData({ contact: e.detail.value }); },
  resetForm() {
    this.setData({
      activeCategory: '', categoryLabel: '', text: '', contact: '',
      submitting: false, submitted: false, handoffId: 0,
    });
  },
  async submit() {
    const d = this.data.current;
    if (!d) { wx.showToast({ title: '请先绑定设备', icon: 'none' }); return; }
    if (!this.data.activeCategory) { wx.showToast({ title: '请选择反馈类型', icon: 'none' }); return; }
    const text = String(this.data.text || '').trim();
    if (text.length < 5) { wx.showToast({ title: '请至少写 5 个字', icon: 'none' }); return; }
    if (this.data.submitting) return;
    const contact = String(this.data.contact || '').replace(/[^\d+]/g, '');
    if (contact && contact.replace(/\D/g, '').length < 6) {
      wx.showToast({ title: '回访号码格式不正确', icon: 'none' });
      return;
    }
    const contactLine = contact
      ? `回访号码：${contact}`
      : (this.data.user && this.data.user.phone ? '回访号码：按账号绑定手机号' : '回访号码：未填写');
    const summary = `类型：${this.data.categoryLabel}\n内容：${text}\n${contactLine}`.slice(0, 500);
    this.setData({ submitting: true });
    try {
      const r = await api.requestHandoff(d.id, `意见反馈 · ${this.data.categoryLabel}`, summary);
      this.setData({ submitting: false, submitted: true, handoffId: r.handoffId || 0 });
      wx.pageScrollTo({ scrollTop: 0, duration: 240 });
    } catch (e) {
      this.setData({ submitting: false });
      util.toastError(e);
    }
  },
  goMine() { wx.switchTab({ url: '/pages/mine/index' }); },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  noop() {},
});
