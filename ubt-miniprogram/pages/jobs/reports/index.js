const api = require('../../../utils/api');
const util = require('../../../utils/util');
const jutil = require('../../../utils/jobs-util');
const mock = require('../../../utils/jobs-mock');
const role = require('../../../utils/role');

const FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '进行中' },
  { key: 'completed', label: '已完成' },
  { key: 'failed', label: '未完成' },
];

Page({
  goHome() { wx.reLaunch({ url: '/pages/home/index' }); },
  data: {
    loading: true,
    error: '',
    demo: false,
    filters: FILTERS,
    filter: 'all',
    sessions: [],
    shown: [],
    stats: { total: 0, completed: 0, active: 0 },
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
  onPullDownRefresh() {
    if (!role.isStaffNow()) { wx.stopPullDownRefresh(); return; }
    this.load().then(() => wx.stopPullDownRefresh());
  },
  async load() {
    this.setData({ loading: true, error: '' });
    let demo = false;
    let sessions = [];
    try {
      const res = await api.jobSessions({ limit: 50 });
      sessions = jutil.listOf(res, 'sessions').map(jutil.normalizeSession).filter(Boolean);
    } catch (e) {
      if (jutil.isDevelop() && [0, 401, 404, 500, 503].indexOf(Number(e && e.status)) >= 0) {
        demo = true;
        mock.seedCompleted(0);
        sessions = mock.listSessions({ limit: 50 }).map(jutil.normalizeSession).filter(Boolean);
      } else {
        this.setData({ loading: false, error: (e && e.message) || '记录加载失败' });
        return;
      }
    }
    const now = Date.now();
    let jobs = [];
    let devices = [];
    if (!demo) {
      try { jobs = jutil.listOf(await api.jobs(), 'jobs').map(jutil.normalizeJob); } catch (e) { jobs = []; }
      try { devices = (await api.devices()).devices || []; } catch (e) { devices = []; }
    }
    const jobById = {};
    jobs.forEach((j) => { if (j.id) jobById[j.id] = j; });
    const deviceNameOf = (id) => {
      const d = devices.find((x) => Number(x.id) === Number(id));
      return d ? (d.name || ('设备 ' + d.id)) : '';
    };
    sessions = sessions.map((s) => {
      const j = jobById[s.jobId];
      return Object.assign({}, s, {
        jobName: (j && j.name) || s.jobName,
        jobCode: s.jobCode || (j && j.code) || '',
        deviceName: s.deviceName || deviceNameOf(s.deviceId),
      });
    }).map((s) => {
      const end = Number(s.endedAt) || now;
      const dur = s.startedAt ? Math.max(0, end - Number(s.startedAt)) : 0;
      return Object.assign({}, s, {
        startedText: jutil.timeText(s.startedAt),
        durationText: dur ? jutil.durationText(dur) : '—',
      });
    }).sort((a, b) => Number(b.startedAt) - Number(a.startedAt));
    const stats = {
      total: sessions.length,
      completed: sessions.filter((s) => s.status === 'completed').length,
      active: sessions.filter((s) => ['created', 'planning', 'running', 'waiting_approval', 'paused'].indexOf(s.status) >= 0).length,
    };
    this.setData({ loading: false, demo, sessions, stats });
    this.applyFilter(this.data.filter);
  },
  applyFilter(key) {
    const filter = key || 'all';
    const shown = this.data.sessions.filter((s) => {
      if (filter === 'active') return ['created', 'planning', 'running', 'waiting_approval', 'paused'].indexOf(s.status) >= 0;
      if (filter === 'completed') return s.status === 'completed';
      if (filter === 'failed') return ['failed', 'aborted'].indexOf(s.status) >= 0;
      return true;
    });
    this.setData({ filter, shown });
  },
  pickFilter(e) {
    this.applyFilter(e.currentTarget.dataset.key);
  },
  openSession(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/jobs/session/index?id=' + encodeURIComponent(id) });
  },
  goJobs() { wx.navigateTo({ url: '/pages/jobs/index' }); },
  retry() { this.load(); },
});
