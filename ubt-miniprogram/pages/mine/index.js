const api = require('../../utils/api');
const util = require('../../utils/util');
const role = require('../../utils/role');

const TICKET_STATUS = { waiting: '排队中', called: '已叫号', serving: '办理中', done: '已完成', missed: '已过号', cancelled: '已取消' };
const APPT_STATUS = { booked: '待确认', confirmed: '已确认', checked_in: '已签到', completed: '已完成', cancelled: '已取消', missed: '已过号' };

function dayText(ts) {
  if (!ts) return '—';
  const d = new Date(Number(ts));
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
}

function weekdayText(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  return '周' + ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
}

Page({
  data: {
    user: null,
    devices: [],
    current: null,
    relation: '',
    capabilities: {},
    stats: null,
    staff: null,
    isStaff: false,
    loading: true,
    editing: false,
    showAdvanced: false,
    nickname: '',
    avatar: '',
    phone: '',
    initial: '云',
    identityLabel: '',
    roleSub: '',
    profileRole: '用户',
    profileOrg: '个人用户',
    profileCity: '未填写',
    profileLogin: '微信登录',
    memberSinceText: '—',
    phoneText: '未绑定手机号',
    consentText: '未授权',
    relationText: '',
    deviceBatteryText: '',
    statsCards: [],
    nextAppointment: null,
    activeTicket: null,
    lastService: null,
    familyMembers: [],
    familyMemberText: '还没有家人',
    nextAnniversary: null,
    nextRitualText: '还没有设置',
    downloadNames: '',
    messageSub: '',
    voiceSub: '复刻后，文字留言用您的语气说给家人听',
    ttsSpeak: false,
    base: api.getBase(),
    showServer: false,
    version: '0.22.0',
    jobActive: 0,
    jobPending: 0,
    jobsReady: false,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
  },
  onShow() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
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
      const voiceRes = await api.familyVoice().catch(() => ({ voice: null }));
      const voice = voiceRes.voice || null;
      const voiceSub = !voice ? '复刻后，文字留言用您的语气说给家人听'
        : voice.status === 'active' ? '已启用，文字留言会用您的语气'
          : voice.status === 'enrolling' ? '正在复刻，约 20–60 秒'
            : '复刻失败，可重新录制';
      const user = ov.user || {};
      const current = ov.current || null;
      const relation = ov.relation || '';
      const stats = ov.stats || {};
      const service = ov.service || {};
      const family = ov.family || {};
      const isStaff = role.isStaff(user, ov.capabilities);

      app.setUser(user);
      app.setDevices(ov.devices || []);
      if (current) app.setDevice(current.id);

      const members = (family.members || []).map((m) => Object.assign({}, m, {
        initial: (m.nickname || '家').slice(0, 1),
        relationLabel: util.relationLabel(m.relation),
      }));
      const nextAppointment = this.decorateAppointment(service.nextAppointment);
      const activeTicket = this.decorateTicket(service.activeTicket);
      const lastService = this.decorateLastService(service.lastService);
      const jobSrc = ov.data && (ov.data.activeJobs !== undefined || ov.data.pendingApprovals !== undefined) ? ov.data : ov;
      const jobActive = Array.isArray(jobSrc.activeJobs) ? jobSrc.activeJobs.length : (Number(jobSrc.activeJobs) || 0);
      const jobPending = Array.isArray(jobSrc.pendingApprovals) ? jobSrc.pendingApprovals.length : (Number(jobSrc.pendingApprovals) || 0);
      const jobsReady = jobSrc.activeJobs !== undefined || jobSrc.pendingApprovals !== undefined;
      const latestMessage = (family.messages || [])[0];
      const messageSub = latestMessage
        ? `${latestMessage.fromName}：${latestMessage.text}`
        : `${stats.messages || 0} 条记录${stats.pendingMessages ? ' · ' + stats.pendingMessages + ' 条待送达' : ''}`;
      const statsCards = isStaff && ov.staff
        ? [
          { value: `${ov.staff.onlineDevices}/${ov.staff.totalDevices}`, label: '在线设备' },
          { value: ov.staff.waitingTickets, label: '待服务' },
          { value: ov.staff.openAlerts, label: '告警' },
          { value: ov.staff.pendingHandoffs, label: '转人工' },
        ]
        : (ov.capabilities && ov.capabilities.canInvite)
          ? [
            { value: stats.family || 0, label: '家人' },
            { value: (stats.appointments || 0) + (stats.activeTickets || 0), label: '待办服务' },
            { value: stats.memories || 0, label: '人物记忆' },
            { value: stats.downloads || 0, label: '已下载' },
          ]
          : (ov.capabilities && ov.capabilities.canFamily)
            ? [
              { value: stats.messages || 0, label: '家庭留言' },
              { value: (stats.appointments || 0) + (stats.activeTickets || 0), label: '待办服务' },
              { value: stats.memories || 0, label: '人物记忆' },
              { value: stats.downloads || 0, label: '已下载' },
            ]
            : [
              { value: (stats.appointments || 0) + (stats.activeTickets || 0), label: '待办服务' },
              { value: stats.appointments || 0, label: '我的预约' },
              { value: stats.reviews || 0, label: '服务评价' },
              { value: stats.downloads || 0, label: '已下载' },
            ];

      this.setData({
        user,
        devices: ov.devices || [],
        current,
        relation,
        capabilities: ov.capabilities || {},
        stats,
        staff: ov.staff || null,
        isStaff,
        nickname: user.nickname || '',
        avatar: user.avatar || '',
        phone: '',
        initial: (user.nickname || '云').slice(0, 1),
        identityLabel: isStaff ? '服务站顾问' : (util.relationLabel(relation) || user.roleLabel || '用户'),
        roleSub: isStaff
          ? `${(ov.staff && ov.staff.orgName) || '服务站'} · 服务站顾问工作台`
          : (current ? `${current.name} · ${current.persona ? current.persona.name : '未配置角色'}` : '绑定机器人后开始使用'),
        profileRole: isStaff ? '服务站顾问' : (user.roleLabel || '用户'),
        profileOrg: user.orgName || user.org_name
          || (isStaff && ov.staff && ov.staff.orgName)
          || (user.orgId ? `机构 #${user.orgId}` : '个人用户'),
        profileCity: user.city || user.cityName || '未填写',
        profileLogin: user.loginName || '微信登录',
        memberSinceText: user.memberSince ? dayText(user.memberSince) : '—',
        phoneText: user.phone || '未绑定手机号',
        consentText: user.consent ? '已授权' : '未授权',
        relationText: current ? util.relationLabel(relation) : '未绑定',
        deviceBatteryText: current ? util.batteryText(current.battery, current.charging) : '',
        statsCards,
        nextAppointment,
        activeTicket,
        lastService,
        familyMembers: members,
        familyMemberText: members.length ? members.map((m) => m.nickname || '家人').slice(0, 4).join('、') : '还没有家人',
        nextAnniversary: family.nextAnniversary || null,
        nextRitualText: family.nextRitual ? `${family.nextRitual.timeOfDay} · ${family.nextRitual.programName}` : '还没有设置',
        downloadNames: (family.downloads || []).map((x) => x.name).join(' · '),
        messageSub,
        voiceSub,
        ttsSpeak: !!wx.getStorageSync('ttsSpeak'),
        base: api.getBase(),
        loading: false,
        editing: false,
        jobActive,
        jobPending,
        jobsReady,
      });
      wx.setNavigationBarTitle({ title: isStaff ? '我的 · 服务站顾问' : '我的' });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  decorateAppointment(a) {
    if (!a) return null;
    const parts = String(a.date || '').split('-');
    const month = Number(parts[1]) || 0;
    const day = Number(parts[2]) || 0;
    return Object.assign({}, a, {
      monthText: `${Number(parts[1])}月`,
      dayText: String(parts[2] || '').padStart(2, '0'),
      weekdayText: weekdayText(a.date),
      dateText: `${Number(parts[1])}月${Number(parts[2])}日`,
      statusText: APPT_STATUS[a.status] || a.status,
      windowText: a.windowName || '到站分配窗口',
    });
  },
  decorateTicket(t) {
    if (!t) return null;
    let positionText = '等待叫号';
    if (t.status === 'waiting') positionText = t.position > 0 ? `前面还有 ${Math.max(0, t.position - 1)} 位` : '等待叫号';
    if (t.status === 'called') positionText = `请到 ${t.counter || '服务窗口'}`;
    if (t.status === 'serving') positionText = '正在为您办理';
    return Object.assign({}, t, {
      statusText: TICKET_STATUS[t.status] || t.status,
      positionText,
      counterText: t.counter || '—',
    });
  },
  decorateLastService(t) {
    if (!t) return null;
    return Object.assign({}, t, {
      statusText: '已完成',
      doneText: dayText(t.doneAt),
      ratingText: t.review ? '★'.repeat(t.review.rating) : '',
    });
  },
  toggleEdit() { this.setData({ editing: !this.data.editing }); },
  onChooseAvatar(e) { this.setData({ avatar: e.detail.avatarUrl || '' }); },
  onNickname(e) { this.setData({ nickname: e.detail.value }); },
  onPhone(e) { this.setData({ phone: e.detail.value }); },
  async saveProfile() {
    const nickname = String(this.data.nickname || '').trim();
    if (!nickname) { wx.showToast({ title: '请填写昵称', icon: 'none' }); return; }
    const phone = String(this.data.phone || '').replace(/[^\d+]/g, '');
    if (phone && phone.replace(/\D/g, '').length < 6) {
      wx.showToast({ title: '手机号格式不正确', icon: 'none' });
      return;
    }
    try {
      const payload = { nickname, avatar: this.data.avatar };
      if (phone) payload.phone = phone;
      await api.updateMe(payload);
      wx.showToast({ title: '已保存', icon: 'success' });
      this.load();
    } catch (e) { util.toastError(e); }
  },
  chooseDevice() {
    const devices = this.data.devices || [];
    if (devices.length < 2) {
      wx.showToast({ title: '当前只有一个设备', icon: 'none' });
      return;
    }
    wx.showActionSheet({
      itemList: devices.map((d) => `${d.name} · ${util.relationLabel(d.relation)}`),
      success: (r) => {
        const d = devices[r.tapIndex];
        if (!d) return;
        getApp().setDevice(d.id);
        wx.showToast({ title: '已切换设备', icon: 'success' });
        this.load();
      },
    });
  },
  unbind(e) {
    const id = Number(e.currentTarget.dataset.id);
    const name = e.currentTarget.dataset.name;
    wx.showModal({
      title: '解绑设备',
      content: '解绑后“' + name + '”将从您的账号移除，可再次使用绑定码重新绑定。',
      confirmText: '解绑',
      confirmColor: '#a8423a',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await api.unbindMe(id);
          const app = getApp();
          const devices = this.data.devices.filter((d) => d.id !== id);
          app.setDevices(devices);
          if (app.globalData.deviceId === id) app.setDevice(devices.length ? devices[0].id : 0);
          this.load();
        } catch (err) { util.toastError(err); }
      },
    });
  },
  goSkills() { wx.navigateTo({ url: '/pages/skills/market/index' }); },
  goPeople() { wx.navigateTo({ url: '/pages/people/index' }); },
  goMusic() { wx.navigateTo({ url: '/pages/music/index' }); },
  goJobs() { wx.navigateTo({ url: '/pages/jobs/index' }); },
  goApprovals() { wx.navigateTo({ url: '/pages/jobs/approvals/index' }); },
  goSchedule() { wx.navigateTo({ url: '/pages/jobs/schedule/index' }); },
  goReports() { wx.navigateTo({ url: '/pages/jobs/reports/index' }); },
  toggleTts(e) {
    const v = e.detail.value;
    wx.setStorageSync('ttsSpeak', v);
    this.setData({ ttsSpeak: v });
  },
  toggleAdvanced() { this.setData({ showAdvanced: !this.data.showAdvanced }); },
  toggleServer() { this.setData({ showServer: !this.data.showServer }); },
  onBaseInput(e) { this.setData({ base: e.detail.value }); },
  resetBase() {
    api.setBase(api.DEFAULT_BASE);
    this.setData({ base: api.getBase() });
    wx.showToast({ title: '已恢复公网地址', icon: 'none' });
  },
  saveBase() {
    let base = String(this.data.base || '').trim();
    if (!base) return;
    if (!/^https?:\/\//.test(base)) base = 'http://' + base;
    api.setBase(base);
    this.setData({ base: api.getBase() });
    wx.showToast({ title: '已保存', icon: 'success' });
  },
  showPrivacy() {
    wx.showModal({
      title: '隐私与授权',
      content: `当前授权：${this.data.consentText}。\n\n• 记忆只在本人授权后注入对话，可逐条删除；\n• 家人留言与声音仅用于本设备播报；\n• 服务记录用于排队、预约与满意度改进；\n• 后台操作均有审计记录。`,
      showCancel: false,
      confirmText: '我知道了',
    });
  },
  showGuide() {
    wx.navigateTo({ url: '/pages/guide/index' });
  },
  showAbout() {
    wx.navigateTo({ url: '/pages/about/index' });
  },
  contactStaff() {
    wx.navigateTo({ url: '/pages/contact/index' });
  },
  feedback() {
    wx.navigateTo({ url: '/pages/feedback/index' });
  },
  clearChatCache() {
    const d = this.data.current;
    if (!d) return;
    wx.showModal({
      title: '清理本机对话',
      content: '只清理这台手机上的对话缓存，不影响后台审计和机器人记录。',
      success: (r) => {
        if (!r.confirm) return;
        wx.removeStorageSync('chat_' + d.id);
        wx.showToast({ title: '已清理', icon: 'success' });
      },
    });
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  goWifi() { wx.navigateTo({ url: '/pages/wifi/index' }); },
  goReminders() { wx.navigateTo({ url: '/pages/reminders/index' }); },
  goFaces() { wx.navigateTo({ url: '/pages/faces/index' }); },
  goMembers() { wx.navigateTo({ url: '/pages/members/index' }); },
  goMessages() { wx.navigateTo({ url: '/pages/messages/index' }); },
  goVoice() { wx.navigateTo({ url: '/pages/voice/index' }); },
  goRituals() { wx.navigateTo({ url: '/pages/rituals/index' }); },
  goAppointment() { wx.navigateTo({ url: '/pages/appointment/index' }); },
  goTicket() { wx.navigateTo({ url: '/pages/ticket/index' }); },
  goStaff() { wx.navigateTo({ url: '/pages/staff/index' }); },
  goFavorites() { wx.navigateTo({ url: '/pages/favorites/index' }); },
  goDownloads() {
    wx.setStorageSync('showScope', 'downloaded');
    wx.switchTab({ url: '/pages/shows/index' });
  },
  goAccount() { wx.navigateTo({ url: '/pages/account/index' }); },
  logout() {
    wx.showModal({
      title: '退出登录',
      content: '退出后需要重新登录才能管理设备。',
      success: async (r) => {
        if (!r.confirm) return;
        await api.logout();
        getApp().setUser(null);
        getApp().setDevices([]);
        wx.reLaunch({ url: '/pages/login/index' });
      },
    });
  },
});
