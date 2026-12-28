const api = require('../../../utils/api');
const util = require('../../../utils/util');
const jutil = require('../../../utils/jobs-util');
const mock = require('../../../utils/jobs-mock');
const role = require('../../../utils/role');

const HANDLED = ['approved', 'rejected', 'expired', 'cancelled'];

Page({
  goHome() { wx.reLaunch({ url: '/pages/home/index' }); },
  data: {
    loading: true,
    error: '',
    demo: false,
    tab: 'pending',
    pending: [],
    handled: [],
    handledUnsupported: false,
    busyId: '',
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    if (!role.guardStaffPage(this)) return;
  },
  onShow() {
    if (!api.getToken()) return;
    if (!role.isStaffNow()) return;
    this.load();
  },
  onHide() { this.stopTicker(); },
  onUnload() { this.stopTicker(); },
  onPullDownRefresh() {
    if (!role.isStaffNow()) { wx.stopPullDownRefresh(); return; }
    this.load().then(() => wx.stopPullDownRefresh());
  },
  async load() {
    this.setData({ loading: true, error: '' });
    let demo = false;
    let pending = [];
    try {
      const res = await api.jobApprovals('pending');
      pending = jutil.listOf(res, 'approvals').map(jutil.normalizeApproval).filter(Boolean);
    } catch (e) {
      if (jutil.isDevelop() && [0, 401, 404, 500, 503].indexOf(Number(e && e.status)) >= 0) {
        demo = true;
        pending = mock.approvals('pending').map(jutil.normalizeApproval).filter(Boolean);
      } else {
        this.setData({ loading: false, error: (e && e.message) || '审批列表加载失败' });
        return;
      }
    }
    this.setData({ loading: false, demo, pending });
    if (!demo && pending.length) this.enrich(pending, 'pending');
    this.decorateTime();
    if (this.data.tab === 'handled' || demo) this.loadHandled(demo);
    this.startTicker();
  },
  async enrich(list, kind) {
    try {
      const [sessRes, jobRes, devRes] = await Promise.all([
        api.jobSessions({ limit: 50 }).catch(() => ({ sessions: [] })),
        api.jobs().catch(() => ({ jobs: [] })),
        api.devices().catch(() => ({ devices: [] })),
      ]);
      const sessions = jutil.listOf(sessRes, 'sessions').map(jutil.normalizeSession);
      const jobs = jutil.listOf(jobRes, 'jobs').map(jutil.normalizeJob);
      const deviceById = {};
      (devRes.devices || []).forEach((d) => { deviceById[d.id] = d.name || ('设备 ' + d.id); });
      const byId = {};
      sessions.forEach((s) => { byId[s.id] = s; });
      const jobById = {};
      jobs.forEach((j) => { if (j.id) jobById[j.id] = j; });
      const mapped = list.map((a) => {
        const s = byId[a.sessionId];
        const j = s && jobById[s.jobId];
        return Object.assign({}, a, {
          jobName: (j && j.name) || (s && s.jobName !== '岗位会话' ? s.jobName : '') || a.jobName,
          deviceName: a.deviceName || (s ? deviceById[s.deviceId] : '') || '',
        });
      });
      this.setData(kind === 'handled' ? { handled: mapped } : { pending: mapped });
      this.decorateTime();
    } catch (e) { /* 名称映射失败不阻塞审批 */ }
  },
  async loadHandled(demo) {
    const isDemo = demo === undefined ? this.data.demo : demo;
    this.setData({ handledUnsupported: false });
    if (isDemo) {
      const handled = [];
      HANDLED.forEach((s) => {
        mock.approvals(s).forEach((a) => handled.push(jutil.normalizeApproval(a)));
      });
      this.setData({ handled: handled.filter(Boolean) });
      return;
    }
    const results = await Promise.all(HANDLED.map((s) =>
      api.jobApprovals(s).then((res) => jutil.listOf(res, 'approvals').map(jutil.normalizeApproval)).catch(() => null)));
    if (results.every((r) => r === null)) {
      this.setData({ handled: [], handledUnsupported: true });
      return;
    }
    const merged = [];
    const seen = {};
    results.forEach((list) => {
      (list || []).filter(Boolean).forEach((a) => {
        if (!seen[a.id]) { seen[a.id] = 1; merged.push(a); }
      });
    });
    merged.sort((a, b) => (b.decidedAt || b.requestedAt || 0) - (a.decidedAt || a.requestedAt || 0));
    this.setData({ handled: merged });
    if (this.data.tab === 'handled') this.enrich(merged, 'handled');
  },
  decorateTime() {
    const now = Date.now();
    const decorate = (a) => {
      let remainText = '';
      let expired = false;
      if (a.status === 'pending' && a.expiresAt) {
        const left = Number(a.expiresAt) - now;
        expired = left <= 0;
        remainText = expired ? '已超时，等待服务端置为过期' : ('剩余 ' + Math.max(1, Math.ceil(left / 1000)) + ' 秒');
      }
      return Object.assign({}, a, {
        requestedText: jutil.timeText(a.requestedAt),
        decidedText: jutil.timeText(a.decidedAt),
        remainText,
        expired,
        statusText: { pending: '待审批', approved: '已同意', rejected: '已拒绝', expired: '已超时', cancelled: '已取消' }[a.status] || a.status,
      });
    };
    this.setData({
      pending: (this.data.pending || []).map(decorate),
      handled: (this.data.handled || []).map(decorate),
    });
  },
  startTicker() {
    this.stopTicker();
    this.ticker = setInterval(() => this.decorateTime(), 5000);
  },
  stopTicker() {
    if (this.ticker) { clearInterval(this.ticker); this.ticker = null; }
  },
  switchTab(e) {
    const tab = e.currentTarget.dataset.tab;
    if (!tab || tab === this.data.tab) return;
    this.setData({ tab });
    if (tab === 'handled') this.loadHandled();
  },
  decide(e) {
    const id = e.currentTarget.dataset.id;
    const decision = e.currentTarget.dataset.decision;
    const item = (this.data.pending || []).find((a) => a.id === id);
    if (!id || !decision || !item || this.data.busyId) return;
    if (item.expired) {
      wx.showToast({ title: '已超时，等待服务端置为过期', icon: 'none' });
      return;
    }
    wx.showModal({
      title: decision === 'approved' ? '同意这个动作？' : '拒绝这个动作？',
      content: (item.title || '') + '（备注选填）',
      editable: true,
      placeholderText: '备注（选填）',
      confirmText: decision === 'approved' ? '同意' : '拒绝',
      confirmColor: decision === 'approved' ? '#2f6b57' : '#a8423a',
      success: async (r) => {
        if (!r.confirm) return;
        this.submit(id, decision, (r.content || '').trim());
      },
    });
  },
  async submit(id, decision, note) {
    this.setData({ busyId: id });
    try {
      if (this.data.demo) mock.decide(id, decision, note);
      else await api.decideApproval(id, decision, note);
      wx.showToast({ title: decision === 'approved' ? '已同意' : '已拒绝', icon: 'success' });
      this.load();
    } catch (err) {
      util.toastError(err);
    } finally {
      this.setData({ busyId: '' });
    }
  },
  openSession(e) {
    const id = e.currentTarget.dataset.session;
    if (!id) return;
    wx.navigateTo({ url: '/pages/jobs/session/index?id=' + encodeURIComponent(id) });
  },
  retry() { this.load(); },
});
