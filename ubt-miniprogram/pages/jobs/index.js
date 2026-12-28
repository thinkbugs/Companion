const api = require('../../utils/api');
const util = require('../../utils/util');
const role = require('../../utils/role');
const jutil = require('../../utils/jobs-util');
const mock = require('../../utils/jobs-mock');

Page({
  goHome() { wx.reLaunch({ url: '/pages/home/index' }); },
  data: {
    loading: true,
    error: '',
    demo: false,
    jobs: [],
    devices: [],
    deviceId: 0,
    deviceIndex: 0,
    deviceNames: [],
    activeSessions: [],
    pendingCount: 0,
    sessionCount: 0,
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
    const app = getApp();
    this.setData({ loading: true, error: '' });
    let devices = app.globalData.devices || [];
    if (!devices.length) {
      try {
        const res = await api.devices();
        devices = res.devices || [];
        app.setDevices(devices);
      } catch (e) { devices = []; }
    }
    const deviceId = app.globalData.deviceId || (devices[0] && devices[0].id) || 0;
    let deviceIndex = devices.findIndex((d) => Number(d.id) === Number(deviceId));
    if (deviceIndex < 0) deviceIndex = 0;

    let jobs = [];
    let demo = false;
    let demoReason = '';
    try {
      const res = await api.jobs();
      jobs = jutil.listOf(res, 'jobs').map(jutil.normalizeJob).filter(Boolean);
    } catch (e) {
      if (jutil.isDevelop() && [0, 401, 404, 500, 503].indexOf(Number(e && e.status)) >= 0) {
        jobs = mock.jobs().map(jutil.normalizeJob);
        demo = true;
        demoReason = e && e.message ? e.message : '';
        if (deviceId) mock.seedCompleted(deviceId);
      } else {
        this.setData({ loading: false, error: (e && e.message) || '岗位加载失败' });
        return;
      }
    }

    let sessions = [];
    try {
      const res = await api.jobSessions({ deviceId, limit: 20 });
      sessions = jutil.listOf(res, 'sessions').map(jutil.normalizeSession).filter(Boolean);
    } catch (e) {
      if (demo) sessions = mock.listSessions({ deviceId }).map(jutil.normalizeSession);
    }
    let realPending = 0;
    try {
      const res = await api.jobApprovals('pending');
      realPending = jutil.listOf(res, 'approvals').length;
    } catch (e) {
      if (demo) realPending = mock.approvals('pending').length;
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
    });
    const activeSessions = sessions.filter((s) =>
      ['created', 'planning', 'running', 'waiting_approval', 'paused'].indexOf(s.status) >= 0);

    this.setData({
      loading: false,
      demo,
      demoReason,
      jobs,
      devices,
      deviceId,
      deviceIndex,
      deviceNames: devices.map((d) => d.name || ('设备 ' + d.id)),
      activeSessions,
      pendingCount: realPending,
      sessionCount: sessions.length,
    });
  },
  pickDevice(e) {
    const idx = Number(e.detail.value) || 0;
    const d = this.data.devices[idx];
    if (!d) return;
    getApp().setDevice(d.id);
    this.setData({ deviceIndex: idx, deviceId: d.id });
    this.load();
  },
  openJob(e) {
    const code = e.currentTarget.dataset.code;
    if (!code) return;
    wx.navigateTo({ url: '/pages/jobs/detail/index?code=' + encodeURIComponent(code) });
  },
  openSession(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/jobs/session/index?id=' + encodeURIComponent(id) });
  },
  goApprovals() { wx.navigateTo({ url: '/pages/jobs/approvals/index' }); },
  goReports() { wx.navigateTo({ url: '/pages/jobs/reports/index' }); },
  goSchedule() { wx.navigateTo({ url: '/pages/jobs/schedule/index' }); },
  retry() { this.load(); },
  toastError(e) { util.toastError(e); },
});
