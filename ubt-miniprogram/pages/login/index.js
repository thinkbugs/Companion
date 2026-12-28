const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    nickname: '',
    avatar: '',
    consent: true,
    base: api.getBase(),
    devMode: true,
    loading: false,
    passwordLoading: false,
    showServer: false,
    checking: true,
    mode: 'wechat',
    loginName: '',
    password: '',
    showPassword: false,
  },
  onLoad() {
    let lastLoginName = '';
    try { lastLoginName = wx.getStorageSync('lastLoginName') || ''; } catch (e) { lastLoginName = ''; }
    this.setData({ loginName: lastLoginName });
    this.bootstrap();
  },
  async bootstrap() {
    const token = api.getToken();
    if (token) {
      try {
        const me = await api.me();
        const app = getApp();
        app.setUser(me.user);
        app.setDevices(me.devices || []);
        wx.switchTab({ url: '/pages/home/index' });
        return;
      } catch (e) {
        api.clearSession();
      }
    }
    try {
      const cfg = await api.authConfig();
      this.setData({ devMode: !!cfg.devMode });
    } catch (e) {
      this.setData({ devMode: true });
    }
    this.setData({ checking: false, base: api.getBase() });
  },
  onNickname(e) {
    this.setData({ nickname: e.detail.value });
  },
  onChooseAvatar(e) {
    this.setData({ avatar: e.detail.avatarUrl || '' });
  },
  toggleConsent() {
    this.setData({ consent: !this.data.consent });
  },
  switchMode(e) {
    const mode = e.currentTarget.dataset.mode === 'password' ? 'password' : 'wechat';
    this.setData({ mode });
  },
  onLoginName(e) { this.setData({ loginName: e.detail.value }); },
  onPassword(e) { this.setData({ password: e.detail.value }); },
  togglePassword() { this.setData({ showPassword: !this.data.showPassword }); },
  toggleServer() {
    this.setData({ showServer: !this.data.showServer });
  },
  onBaseInput(e) {
    this.setData({ base: e.detail.value });
  },
  resetBase() {
    api.setBase(api.DEFAULT_BASE);
    this.setData({ base: api.getBase() });
    wx.showToast({ title: '已恢复公网地址', icon: 'none' });
  },
  saveBase() {
    let base = String(this.data.base || '').trim();
    if (!base) { wx.showToast({ title: '请填写服务器地址', icon: 'none' }); return; }
    if (!/^https?:\/\//.test(base)) base = 'http://' + base;
    api.setBase(base);
    this.setData({ base: api.getBase() });
    wx.request({
      url: api.getBase() + '/healthz',
      success: (r) => wx.showToast({ title: r.statusCode === 200 ? '连接正常' : '返回异常', icon: 'none' }),
      fail: () => wx.showToast({ title: '无法连接', icon: 'none' }),
    });
  },
  async doWechatLogin() {
    if (!this.data.consent) {
      wx.showToast({ title: '请先同意隐私说明', icon: 'none' });
      return;
    }
    this.setData({ loading: true });
    try {
      const res = await api.autoLogin({
        nickname: this.data.nickname || '微信用户',
        avatar: this.data.avatar || '',
        consent: true,
      });
      const app = getApp();
      app.setUser(res.user);
      app.setDevices(res.devices || []);
      if (res.devices && res.devices.length) app.setDevice(res.devices[0].id);
      if (res.user && res.user.mustChangePassword) {
        wx.showToast({ title: '请先设置新密码', icon: 'none' });
        setTimeout(() => wx.reLaunch({ url: '/pages/account/index?force=1' }), 400);
        return;
      }
      wx.showToast({ title: '登录成功', icon: 'success' });
      setTimeout(() => wx.switchTab({ url: '/pages/home/index' }), 400);
    } catch (e) {
      this.loginError(e);
    } finally {
      this.setData({ loading: false });
    }
  },
  loginError(e) {
    if (Number(e && e.status) === 429) {
      wx.showToast({ title: '登录尝试过于频繁，请稍后再试', icon: 'none', duration: 2600 });
      return;
    }
    util.toastError(e);
  },
  async doPasswordLogin() {
    const loginName = String(this.data.loginName || '').trim();
    const password = String(this.data.password || '');
    if (!loginName || !password) {
      wx.showToast({ title: '请输入登录账号和密码', icon: 'none' });
      return;
    }
    this.setData({ passwordLoading: true });
    try {
      const res = await api.passwordLogin(loginName, password);
      const app = getApp();
      app.setUser(res.user);
      app.setDevices(res.devices || []);
      if (res.devices && res.devices.length) app.setDevice(res.devices[0].id);
      try { wx.setStorageSync('lastLoginName', String(res.user.loginName || loginName).toLowerCase()); } catch (e) { /* ignore */ }
      if (res.user && res.user.mustChangePassword) {
        wx.showToast({ title: '请先设置新密码', icon: 'none' });
        setTimeout(() => wx.reLaunch({ url: '/pages/account/index?force=1' }), 400);
        return;
      }
      wx.showToast({ title: '登录成功', icon: 'success' });
      setTimeout(() => wx.switchTab({ url: '/pages/home/index' }), 400);
    } catch (e) {
      this.loginError(e);
    } finally {
      this.setData({ passwordLoading: false });
    }
  },
});
