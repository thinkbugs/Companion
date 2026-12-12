const api = require('../../utils/api');
const util = require('../../utils/util');

const ICON = {
  迎宾接待: 'medal', 分流引导: 'map-pin', 政策服务: 'clipboard-list', 招聘就业: 'graduation-cap',
  军体拳: 'swords', 仪式活动: 'theater', 讲解导览: 'map-pin', 安全反诈: 'shield-alert',
  等候服务: 'timer', 满意度: 'heart', 活动暖场: 'party-popper', 日常陪伴: 'moon',
  节日祝福: 'gift', 生日纪念: 'cake', 音乐律动: 'music-4', 健康提醒: 'stethoscope',
  学习助老: 'notebook-pen', 亲子互动: 'baby', 睡前陪伴: 'moon', 合影互动: 'camera',
};

Page({
  data: {
    user: null,
    devices: [],
    current: null,
    mode: 'owner',
    degree: 0,
    loading: true,
    busy: '',
    greeting: '您好',
    dateText: '',
    relationText: '',
    alert: null,
    lastTurn: null,
    nextReminder: null,
    memberCount: 0,
    memberNames: '',
    members: [],
    ritual: null,
    ritualEligible: false,
    ritualReason: '',
    recommended: [],
    health: [],
    isStaff: false,
    staff: null,
    schedules: [],
    expiresText: '',
    quick: [
      { key: 'hello', label: '打个招呼', icon: 'hand', tone: '' },
      { key: 'salute', label: '敬礼', icon: 'medal', tone: 'copper' },
      { key: 'martial', label: '军体拳', icon: 'swords', tone: 'ink' },
      { key: 'shows', label: '看节目', icon: 'drama', tone: 'copper' },
    ],
    services: [
      { key: 'policy', label: '政策咨询', icon: 'clipboard-list', desc: '优待证/补助' },
      { key: 'guide', label: '办事指南', icon: 'map-pin', desc: '材料与流程' },
      { key: 'job', label: '找工作', icon: 'graduation-cap', desc: '岗位与培训' },
      { key: 'human', label: '人工服务', icon: 'user-round', desc: '转服务站' },
    ],
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.refresh();
  },
  onShow() {
    if (api.getToken()) this.refresh();
  },
  onPullDownRefresh() {
    this.refresh().then(() => wx.stopPullDownRefresh());
  },
  greetingOf(hour) {
    if (hour < 6) return '夜深了';
    if (hour < 11) return '早上好';
    if (hour < 14) return '中午好';
    if (hour < 18) return '下午好';
    return '晚上好';
  },
  dateText() {
    const d = new Date();
    const w = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    return `${d.getMonth() + 1}月${d.getDate()}日 · 周${w}`;
  },
  ritualForHour(hour) {
    if (hour >= 5 && hour < 11) return { code: 'personal_morning', name: '专属早安', sub: '称呼 · 日期 · 一句鼓励', icon: 'sun' };
    if (hour >= 20 || hour < 5) return { code: 'lullaby_breath', name: '睡前放松', sub: '呼吸引导 · 纯语音不移动', icon: 'moon' };
    return { code: 'story_time', name: '老兵故事会', sub: '一段军旅故事 · 陪您坐会儿', icon: 'notebook-pen' };
  },
  async refresh() {
    try {
      const me = await api.me();
      const app = getApp();
      app.setUser(me.user);
      app.setDevices(me.devices || []);
      const devices = me.devices || [];
      let current = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      const mode = me.user.role === 'staff' ? 'staff' : ((current && current.relation) || 'owner');
      const hour = new Date().getHours();
      const ritual = this.ritualForHour(hour);
      this.setData({
        user: me.user,
        devices,
        current,
        mode,
        degree: current && typeof current.battery === 'number' ? Math.max(0, Math.min(100, current.battery)) * 3.6 : 0,
        greeting: this.greetingOf(hour),
        dateText: this.dateText(),
        relationText: current ? util.relationLabel(current.relation) : '',
        isStaff: me.user.role === 'staff',
        loading: false,
        alert: null,
        lastTurn: null,
        nextReminder: null,
        memberCount: 0,
        memberNames: '',
        members: [],
        ritual,
        ritualEligible: false,
        ritualReason: '',
        recommended: [],
        health: [],
        staff: null,
        schedules: [],
        expiresText: '',
      });
      if (current) {
        app.setDevice(current.id);
        await this.loadDevice(current, mode, ritual);
        await this.loadPrograms(current, ritual, mode);
      }
      if (me.user.role === 'staff') await this.loadStaff();
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  async loadDevice(device, mode, ritual) {
    try {
      const detail = await api.device(device.id);
      const d = detail.device || device;
      const members = detail.members || [];
      this.setData({
        current: d,
        degree: typeof d.battery === 'number' ? Math.max(0, Math.min(100, d.battery)) * 3.6 : 0,
        alert: (detail.alerts && detail.alerts[0]) || null,
        memberCount: detail.memberCount || members.length || 0,
        members,
        memberNames: members.slice(0, 3).map((m) => m.nickname || '家人').join('、'),
        expiresText: d.expiresAt ? util.fmtDate(d.expiresAt) : (device.expiresAt ? util.fmtDate(device.expiresAt) : ''),
        health: [
          { icon: 'battery-charging', tone: 'jade', label: '电量', value: d.battery === null ? '未知' : d.battery + '%' + (d.charging ? ' · 充电中' : '') },
          { icon: d.online ? 'wifi' : 'wifi-off', tone: d.online ? 'jade' : 'muted', label: '连接', value: d.online ? (d.companionOnline ? '伴侣在线' : '在线') : '离线' },
          { icon: 'server', tone: 'jade', label: '固件', value: d.firmware || '未知' },
          { icon: 'history', tone: 'jade', label: '最近心跳', value: d.lastSeen ? util.relative(d.lastSeen) : '无记录' },
        ],
      });
      this.setData({
        ritualEligible: !!d.online,
        ritualReason: d.online ? '' : '机器人离线，暂时不能开演',
      });
    } catch (e) { /* ignore */ }
    try {
      const t = await api.turns(device.id);
      if (t.turns && t.turns.length) this.setData({ lastTurn: t.turns[0] });
    } catch (e) { /* ignore */ }
    try {
      const r = await api.reminders(device.id);
      const list = (r.reminders || []).filter((x) => x && x.at && x.at > Date.now()).sort((a, b) => a.at - b.at);
      if (list.length) this.setData({ nextReminder: Object.assign({}, list[0], { timeText: util.fmtDate(list[0].at) }) });
    } catch (e) { /* ignore */ }
    try {
      const m = await api.alerts();
      const open = (m.alerts || []).find((a) => a.deviceId === device.id) || null;
      if (open) this.setData({ alert: open });
    } catch (e) { /* ignore */ }
  },
  async loadPrograms(device, ritual, mode) {
    try {
      const r = await api.performances(device.id);
      const all = (r.programs || []).filter((p) => mode === 'staff' || (p.audiences || []).includes('c'));
      const hour = new Date().getHours();
      const prefer = hour < 11
        ? ['good_morning', 'elder_phone_class', 'morning_open', 'story_time']
        : (hour >= 20
          ? ['lullaby_breath', 'goodnight_story', 'story_time', 'old_song_time']
          : ['photo_pose', 'riddle_game', 'old_song_time', 'anti_fraud_home']);
      const picked = [];
      for (const code of prefer) {
        const p = all.find((x) => x.code === code && x.code !== ritual.code);
        if (p && !picked.some((x) => x.code === code)) picked.push(this.decorateProgram(p));
      }
      for (const p of all) {
        if (picked.length >= 4) break;
        if (p.code !== ritual.code && !picked.some((x) => x.code === p.code)) picked.push(this.decorateProgram(p));
      }
      this.setData({ recommended: picked.slice(0, 4) });
    } catch (e) { /* ignore */ }
  },
  decorateProgram(p) {
    const sec = Math.round((p.durationMs || 0) / 1000);
    return Object.assign({}, p, {
      durationText: Math.floor(sec / 60) + ':' + util.pad(sec % 60),
      icon: ICON[p.category] || 'drama',
      eligible: !!(p.eligibility && p.eligibility.eligible),
      reason: (p.eligibility && p.eligibility.reason) || '',
    });
  },
  async loadStaff() {
    try {
      const s = await api.staffOverview();
      this.setData({ staff: s, schedules: s.schedules || [] });
    } catch (e) { /* ignore */ }
  },
  selectDevice(e) {
    const id = Number(e.currentTarget.dataset.id);
    const d = this.data.devices.find((x) => x.id === id);
    if (!d) return;
    getApp().setDevice(id);
    if (this.data.mode === 'staff') { wx.switchTab({ url: '/pages/control/index' }); return; }
    this.setData({ current: d, degree: typeof d.battery === 'number' ? Math.max(0, Math.min(100, d.battery)) * 3.6 : 0, alert: null, lastTurn: null, nextReminder: null });
    this.refresh();
  },
  async runQuick(e) {
    const key = e.currentTarget.dataset.key;
    if (key === 'shows') { wx.switchTab({ url: '/pages/shows/index' }); return; }
    const d = this.data.current;
    if (!d) return;
    const map = {
      hello: { type: 'say', payload: { text: '老班长您好，我是云班长。' }, busy: '正在打招呼' },
      salute: { type: 'custom-action', payload: { name: 'cer_salute' }, busy: '正在敬礼' },
      martial: { type: 'custom-action', payload: { name: 'jq_01' }, busy: '正在打军体拳', timeout: 120000 },
    };
    if (key === 'martial') {
      wx.showModal({
        title: '军体拳第一式',
        content: '将让机器人起身演示 jq_01，请确认周围空间安全。低电量时机器人会拒绝动作。',
        success: (r) => { if (r.confirm) this.fire(map[key]); },
      });
      return;
    }
    this.fire(map[key]);
  },
  async fire(cmd) {
    const d = this.data.current;
    if (!d) return;
    this.setData({ busy: cmd.busy });
    try {
      const r = await api.command(d.id, cmd.type, cmd.payload, cmd.timeout || 60000);
      if (!r.ok) throw new Error(r.error || '执行失败');
      wx.showToast({ title: '已执行', icon: 'success' });
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ busy: '' });
    }
  },
  startRitual() {
    const d = this.data.current;
    const ritual = this.data.ritual;
    if (!d || !ritual) return;
    if (!this.data.ritualEligible) {
      wx.showToast({ title: this.data.ritualReason || '暂时不能开演', icon: 'none' });
      return;
    }
    wx.showModal({
      title: ritual.name,
      content: '将让机器人用语音陪伴您完成这段仪式，可随时停止。',
      confirmText: '开始',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ busy: '准备中' });
        try {
          const out = await api.startPerformance(d.id, ritual.code);
          wx.showToast({ title: '已开始', icon: 'success' });
          if (out.run) { setTimeout(() => wx.switchTab({ url: '/pages/shows/index' }), 500); }
        } catch (e) {
          util.toastError(e);
        } finally {
          this.setData({ busy: '' });
        }
      },
    });
  },
  openService(e) {
    const key = e.currentTarget.dataset.key;
    const d = this.data.current;
    if (!d) { wx.navigateTo({ url: '/pages/bind/index' }); return; }
    if (key === 'human') {
      wx.showModal({
        title: '转人工服务',
        content: '将登记一条服务站工单，员工会尽快联系您。',
        confirmText: '登记',
        success: async (r) => {
          if (!r.confirm) return;
          try {
            const out = await api.requestHandoff(d.id, '小程序请求人工协助', '来自首页服务入口');
            wx.showToast({ title: '已登记 #' + out.handoffId, icon: 'success' });
          } catch (err) { util.toastError(err); }
        },
      });
      return;
    }
    const prompts = {
      policy: '我想咨询优待证和抚恤补助政策。',
      guide: '请告诉我优待证办理需要哪些材料、走哪些流程。',
      job: '我想找工作，帮我看看适合退役军人的岗位和培训。',
    };
    wx.setStorageSync('chatPrompt', prompts[key] || '');
    wx.switchTab({ url: '/pages/chat/index' });
  },
  openRecommended(e) {
    const p = e.currentTarget.dataset.item;
    if (!p) return;
    wx.setStorageSync('showFocus', p.code);
    wx.switchTab({ url: '/pages/shows/index' });
  },
  goChat() { wx.switchTab({ url: '/pages/chat/index' }); },
  goControl() { wx.switchTab({ url: '/pages/control/index' }); },
  goShows() { wx.switchTab({ url: '/pages/shows/index' }); },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  goReminders() { wx.navigateTo({ url: '/pages/reminders/index' }); },
  goFaces() { wx.navigateTo({ url: '/pages/faces/index' }); },
  goMembers() { wx.navigateTo({ url: '/pages/members/index' }); },
  goStaff() { wx.navigateTo({ url: '/pages/staff/index' }); },
  goMine() { wx.switchTab({ url: '/pages/mine/index' }); },
  goTicket() { wx.navigateTo({ url: '/pages/ticket/index' }); },
  goAppointment() { wx.navigateTo({ url: '/pages/appointment/index' }); },
  goMarket() { wx.navigateTo({ url: '/pages/market/index' }); },
  goMessages() { wx.navigateTo({ url: '/pages/messages/index' }); },
  goRituals() { wx.navigateTo({ url: '/pages/rituals/index' }); },
  dismissAlert() { this.setData({ alert: null }); },
});
