const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    loading: true,
    user: null,
    loginName: '',
    hasPassword: false,
    phoneText: '未绑定手机号',
    consentText: '未授权',
    authMethod: 'wechat',
    sessions: [],
    currentSession: null,
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
    showPassword: false,
    saving: false,
    resetting: false,
    revokingId: '',
    loggingOut: false,
    forceChange: false,
    mustChangePassword: false,
    deletionRequestedAt: null,
    deletionReason: '',
  },
  onLoad(options) {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.setData({ forceChange: !!(options && options.force === '1') });
    this.load();
  },
  onShow() {
    if (api.getToken() && !this.data.loading) this.load();
  },
  async load() {
    try {
      const [me, ss] = await Promise.all([
        api.me(),
        api.sessions().catch(() => ({ sessions: [] })),
      ]);
      const app = getApp();
      app.setUser(me.user);
      app.setDevices(me.devices || []);
      const sessions = (ss.sessions || []).map((s) => Object.assign({}, s, {
        timeText: util.fmtDate(s.createdAt),
        expiresText: util.fmtDate(s.expiresAt),
      }));
      const current = sessions.find((s) => s.current) || null;
      this.setData({
        loading: false,
        user: me.user,
        loginName: me.user.loginName || '',
        hasPassword: !!me.user.hasPassword,
        phoneText: me.user.phone || '未绑定手机号',
        consentText: me.user.consent ? '已授权' : '未授权',
        authMethod: (current && current.authMethod) || 'wechat',
        sessions,
        currentSession: current,
        mustChangePassword: !!me.user.mustChangePassword,
        deletionRequestedAt: me.user.deletionRequestedAt || null,
        deletionReason: me.user.deletionReason || '',
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
      });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  onLoginName(e) { this.setData({ loginName: e.detail.value }); },
  onCurrentPassword(e) { this.setData({ currentPassword: e.detail.value }); },
  onNewPassword(e) { this.setData({ newPassword: e.detail.value }); },
  onConfirmPassword(e) { this.setData({ confirmPassword: e.detail.value }); },
  togglePassword() { this.setData({ showPassword: !this.data.showPassword }); },
  validatePassword(requireCurrent = true) {
    const loginName = String(this.data.loginName || '').trim().toLowerCase();
    const pwd = String(this.data.newPassword || '');
    const confirm = String(this.data.confirmPassword || '');
    if (!/^[a-z0-9_.-]{4,24}$/.test(loginName)) {
      wx.showToast({ title: '登录账号需为 4–24 位字母、数字、下划线或短横线', icon: 'none' });
      return null;
    }
    if (pwd.length < 8) { wx.showToast({ title: '密码至少 8 位', icon: 'none' }); return null; }
    if (!/[a-z]/i.test(pwd) || !/\d/.test(pwd)) {
      wx.showToast({ title: '密码需同时包含字母和数字', icon: 'none' });
      return null;
    }
    if (pwd !== confirm) { wx.showToast({ title: '两次输入的密码不一致', icon: 'none' }); return null; }
    if (requireCurrent && this.data.hasPassword && !this.data.currentPassword) {
      wx.showToast({ title: '请输入当前密码', icon: 'none' });
      return null;
    }
    return { loginName, newPassword: pwd };
  },
  async savePassword() {
    const data = this.validatePassword();
    if (!data) return;
    if (this.data.hasPassword) data.currentPassword = this.data.currentPassword;
    this.setData({ saving: true });
    try {
      const r = await api.setPassword(data);
      getApp().setUser(r.user);
      try { wx.setStorageSync('lastLoginName', data.loginName); } catch (e) { /* ignore */ }
      wx.showToast({ title: '账号密码已保存', icon: 'success' });
      if (this.data.forceChange || this.data.mustChangePassword) {
        setTimeout(() => wx.switchTab({ url: '/pages/home/index' }), 500);
        return;
      }
      await this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ saving: false });
    }
  },
  async resetByWechat() {
    if (this.data.authMethod !== 'wechat') {
      wx.showModal({
        title: '需要微信验证',
        content: '当前是账号密码登录。请退出后使用微信登录，再到“账号与安全”重置密码。',
        showCancel: false,
      });
      return;
    }
    const data = this.validatePassword(false);
    if (!data) return;
    const ok = await new Promise((resolve) => {
      wx.showModal({
        title: '用微信身份重置密码',
        content: '将使用当前已登录的微信身份重置密码，其他设备会被退出。',
        confirmText: '重置',
        success: (r) => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!ok) return;
    this.setData({ resetting: true });
    try {
      const r = await api.resetPassword(data);
      getApp().setUser(r.user);
      try { wx.setStorageSync('lastLoginName', data.loginName); } catch (e) { /* ignore */ }
      wx.showToast({ title: '密码已重置', icon: 'success' });
      if (this.data.forceChange || this.data.mustChangePassword) {
        setTimeout(() => wx.switchTab({ url: '/pages/home/index' }), 500);
        return;
      }
      await this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ resetting: false });
    }
  },
  revokeSession(e) {
    const item = e.currentTarget.dataset.item;
    if (!item || item.current) return;
    wx.showModal({
      title: '退出该设备',
      content: `将退出「${item.device || '其他设备'}」上的登录。`,
      confirmText: '退出',
      confirmColor: '#a8423a',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ revokingId: item.id });
        try {
          await api.revokeSession(item.id);
          wx.showToast({ title: '已退出', icon: 'success' });
          await this.load();
        } catch (err) { util.toastError(err); }
        finally { this.setData({ revokingId: '' }); }
      },
    });
  },
  logoutOthers() {
    wx.showModal({
      title: '退出其他设备',
      content: '除当前设备外，其他登录会话会立即失效。',
      confirmText: '全部退出',
      confirmColor: '#a8423a',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          const out = await api.logoutOtherSessions();
          wx.showToast({ title: `已退出 ${out.removed || 0} 个会话`, icon: 'none' });
          await this.load();
        } catch (e) { util.toastError(e); }
      },
    });
  },
  showPrivacy() {
    wx.showModal({
      title: '隐私与授权',
      content: `当前授权：${this.data.consentText}。\n\n• 记忆只在本人授权后注入对话，可逐条删除；\n• 家人留言与声音仅用于本设备播报；\n• 服务记录用于排队、预约与满意度改进；\n• 后台操作均有审计记录。`,
      showCancel: false,
      confirmText: '我知道了',
    });
  },
  requestDeletion() {
    if (this.data.deletionRequestedAt) {
      wx.showToast({ title: '已提交注销申请', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '申请注销账号',
      editable: true,
      placeholderText: '请说明注销原因（可选）',
      confirmText: '提交申请',
      confirmColor: '#a8423a',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await api.requestDeletion(String(r.content || '').slice(0, 200));
          wx.showToast({ title: '已提交申请', icon: 'success' });
          await this.load();
        } catch (e) { util.toastError(e); }
      },
    });
  },
  logout() {
    wx.showModal({
      title: '退出登录',
      content: '退出后需要重新登录才能管理设备。',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ loggingOut: true });
        await api.logout();
        getApp().setUser(null);
        getApp().setDevices([]);
        wx.reLaunch({ url: '/pages/login/index' });
      },
    });
  },
});
