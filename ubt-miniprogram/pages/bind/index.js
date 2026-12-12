const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: { code: '', loading: false },
  onInput(e) {
    const v = String(e.detail.value || '').replace(/\D/g, '').slice(0, 6);
    this.setData({ code: v });
  },
  async submit() {
    const code = this.data.code;
    if (!/^\d{6}$/.test(code)) { wx.showToast({ title: '请输入 6 位绑定码', icon: 'none' }); return; }
    this.setData({ loading: true });
    try {
      const r = await api.bind(code);
      const app = getApp();
      app.setDevices([r.device].concat(app.globalData.devices.filter((d) => d.id !== r.device.id)));
      app.setDevice(r.device.id);
      wx.showToast({ title: '绑定成功', icon: 'success' });
      setTimeout(() => wx.switchTab({ url: '/pages/home/index' }), 500);
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ loading: false });
    }
  },
  goLogin() { wx.reLaunch({ url: '/pages/login/index' }); },
});
