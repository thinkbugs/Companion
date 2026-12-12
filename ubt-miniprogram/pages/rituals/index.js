const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    rituals: [],
    loading: true,
    creating: false,
    presets: [
      { code: 'personal_morning', name: '专属早安', time: '07:30', icon: 'sun', desc: '称呼 · 日期 · 鼓励' },
      { code: 'story_time', name: '老兵故事会', time: '15:00', icon: 'notebook-pen', desc: '一段军旅故事' },
      { code: 'medicine_ritual', name: '用药提醒', time: '20:00', icon: 'stethoscope', desc: '提醒 · 确认' },
      { code: 'lullaby_breath', name: '睡前放松', time: '21:30', icon: 'moon', desc: '呼吸 · 晚安' },
    ],
    programCode: 'personal_morning',
    timeOfDay: '07:30',
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    anniversaries: [],
    annivTitle: '',
    annivPerson: '',
    annivDate: '',
    annivKind: 'birthday',
    annivKinds: [
      { key: 'birthday', label: '生日', program: 'birthday_wish' },
      { key: 'enlistment', label: '入伍纪念', program: 'anniversary_memory' },
      { key: 'marriage', label: '结婚纪念', program: 'anniversary_memory' },
      { key: 'memory', label: '家庭纪念', program: 'anniversary_memory' },
    ],
    annivKindLabel: '生日',
    weekOptions: [
      { value: 1, label: '一', active: true }, { value: 2, label: '二', active: true }, { value: 3, label: '三', active: true },
      { value: 4, label: '四', active: true }, { value: 5, label: '五', active: true }, { value: 6, label: '六', active: true }, { value: 7, label: '日', active: true },
    ],
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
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
      const r = await api.rituals(device.id);
      const ann = await api.anniversaries(device.id);
      const anniversaries = (ann.anniversaries || []).map((x) => Object.assign({}, x, { dateText: x.month + '月' + x.day + '日' }));
      const today = new Date(); const def = new Date(today.getTime() + 30 * 86400000);
      const annivDate = def.getFullYear() + '-' + util.pad(def.getMonth() + 1) + '-' + util.pad(def.getDate());
      const rituals = (r.rituals || []).map((x) => Object.assign({}, x, {
        weekdayText: (x.weekdays || []).map((d) => ['一', '二', '三', '四', '五', '六', '日'][d - 1] || d).join('、'),
        statusText: { running: '已开演', blocked: '未开演', '': '待执行' }[x.lastStatus] || (x.lastStatus || '待执行'),
      }));
      this.setData({ device, rituals, anniversaries, annivDate, loading: false });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  onAnnivTitle(e) { this.setData({ annivTitle: e.detail.value }); },
  onAnnivPerson(e) { this.setData({ annivPerson: e.detail.value }); },
  onAnnivDate(e) { this.setData({ annivDate: e.detail.value }); },
  pickAnnivKind(e) {
    const k = this.data.annivKinds[Number(e.detail.value)];
    this.setData({ annivKind: k.key, annivKindLabel: k.label });
  },
  async addAnniversary() {
    const d = this.data.device;
    if (!d) return;
    const title = String(this.data.annivTitle || '').trim();
    if (!title) { wx.showToast({ title: '请填写纪念日名称', icon: 'none' }); return; }
    const date = new Date(this.data.annivDate + 'T00:00:00');
    const kind = this.data.annivKinds.find((x) => x.key === this.data.annivKind) || this.data.annivKinds[0];
    try {
      await api.createAnniversary(d.id, {
        title, personName: this.data.annivPerson, kind: kind.key,
        month: date.getMonth() + 1, day: date.getDate(), year: date.getFullYear(), programCode: kind.program,
      });
      wx.showToast({ title: '纪念日已添加', icon: 'success' });
      this.setData({ annivTitle: '', annivPerson: '' });
      this.load();
    } catch (e) { util.toastError(e); }
  },
  deleteAnniversary(e) {
    const item = e.currentTarget.dataset.item;
    wx.showModal({
      title: '删除纪念日',
      content: '删除「' + item.title + '」？',
      success: async (r) => {
        if (!r.confirm) return;
        try { await api.deleteAnniversary(this.data.device.id, item.id); this.load(); }
        catch (err) { util.toastError(err); }
      },
    });
  },
  pickPreset(e) {
    const p = e.currentTarget.dataset.item;
    this.setData({ programCode: p.code, timeOfDay: p.time });
  },
  onTime(e) { this.setData({ timeOfDay: e.detail.value }); },
  toggleWeek(e) {
    const day = Number(e.currentTarget.dataset.day);
    const options = this.data.weekOptions.map((x) => (x.value === day ? Object.assign({}, x, { active: !x.active }) : x));
    const weekdays = options.filter((x) => x.active).map((x) => x.value);
    this.setData({ weekOptions: options, weekdays });
  },
  async create() {
    const d = this.data.device;
    if (!d || this.data.creating) return;
    if (!this.data.weekdays.length) { wx.showToast({ title: '至少选一天', icon: 'none' }); return; }
    this.setData({ creating: true });
    try {
      await api.createRitual(d.id, { programCode: this.data.programCode, timeOfDay: this.data.timeOfDay, weekdays: this.data.weekdays });
      wx.showToast({ title: '仪式已设置', icon: 'success' });
      this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ creating: false });
    }
  },
  async toggle(e) {
    const item = e.currentTarget.dataset.item;
    try { await api.toggleRitual(this.data.device.id, item.id, !item.enabled); this.load(); }
    catch (err) { util.toastError(err); }
  },
  remove(e) {
    const item = e.currentTarget.dataset.item;
    wx.showModal({
      title: '删除仪式',
      content: `删除「${item.programName} ${item.timeOfDay}」？`,
      success: async (r) => {
        if (!r.confirm) return;
        try { await api.deleteRitual(this.data.device.id, item.id); this.load(); }
        catch (err) { util.toastError(err); }
      },
    });
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
});
