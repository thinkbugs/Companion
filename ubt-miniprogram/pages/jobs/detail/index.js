const api = require('../../../utils/api');
const util = require('../../../utils/util');
const jutil = require('../../../utils/jobs-util');
const mock = require('../../../utils/jobs-mock');
const role = require('../../../utils/role');

Page({
  goHome() { wx.reLaunch({ url: '/pages/home/index' }); },
  data: {
    code: '',
    loading: true,
    error: '',
    demo: false,
    job: null,
    devices: [],
    deviceId: 0,
    deviceIndex: 0,
    deviceNames: [],
    fields: [],
    values: {},
    starting: false,
    confirmText: '',
    startError: '',
  },
  onLoad(options) {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    if (!role.guardStaffPage(this)) return;
    this.setData({ code: (options && options.code) || '' });
    this.load();
  },
  async load() {
    const app = getApp();
    const code = this.data.code;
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

    let job = null;
    let demo = false;
    try {
      const res = await api.jobs();
      const jobs = jutil.listOf(res, 'jobs').map(jutil.normalizeJob);
      job = jobs.find((j) => String(j.code) === String(code)) || null;
      if (!job) throw { status: 404, message: '岗位不存在或已下线' };
    } catch (e) {
      if (jutil.isDevelop() && [0, 401, 404, 500, 503].indexOf(Number(e && e.status)) >= 0) {
        const jobs = mock.jobs().map(jutil.normalizeJob);
        job = jobs.find((j) => String(j.code) === String(code)) || null;
        demo = !!job;
      }
      if (!job) {
        this.setData({ loading: false, error: (e && e.message) || '岗位加载失败' });
        return;
      }
    }

    const fields = job.paramSchema || [];
    const values = {};
    fields.forEach((f) => {
      if (f.type === 'boolean') values[f.name] = f.default === undefined ? false : !!f.default;
      else values[f.name] = f.default === undefined ? (f.type === 'select' && f.options.length ? f.options[0] : '') : f.default;
    });
    this.setData({
      loading: false,
      demo,
      job,
      devices,
      deviceId,
      deviceIndex,
      deviceNames: devices.map((d) => d.name || ('设备 ' + d.id)),
      fields,
      values,
      confirmText: this.buildConfirm(job, values, devices, deviceIndex),
    });
  },
  buildConfirm(job, values, devices, deviceIndex) {
    const parts = [];
    const device = devices[deviceIndex];
    if (job) parts.push(job.name);
    if (device) parts.push(device.name || ('设备 ' + device.id));
    Object.keys(values || {}).forEach((k) => {
      const f = (job.paramSchema || []).find((x) => x.name === k);
      if (!f || values[k] === '' || values[k] === null) return;
      if (f.type === 'boolean') { if (values[k]) parts.push(f.label); return; }
      parts.push(f.label + '：' + values[k]);
    });
    return parts.join(' · ');
  },
  refreshConfirm() {
    this.setData({
      confirmText: this.buildConfirm(this.data.job, this.data.values, this.data.devices, this.data.deviceIndex),
    });
  },
  pickDevice(e) {
    const idx = Number(e.detail.value) || 0;
    const d = this.data.devices[idx];
    if (!d) return;
    getApp().setDevice(d.id);
    this.setData({ deviceIndex: idx, deviceId: d.id });
    this.refreshConfirm();
  },
  onInput(e) {
    const name = e.currentTarget.dataset.name;
    const values = Object.assign({}, this.data.values, { [name]: e.detail.value });
    this.setData({ values });
    this.refreshConfirm();
  },
  onPick(e) {
    const name = e.currentTarget.dataset.name;
    const field = this.data.fields.find((f) => f.name === name);
    if (!field) return;
    const value = field.options[Number(e.detail.value) || 0];
    const values = Object.assign({}, this.data.values, { [name]: value });
    this.setData({ values });
    this.refreshConfirm();
  },
  onSwitch(e) {
    const name = e.currentTarget.dataset.name;
    const values = Object.assign({}, this.data.values, { [name]: !!e.detail.value });
    this.setData({ values });
    this.refreshConfirm();
  },
  async start() {
    if (this.data.starting || !this.data.job) return;
    if (!this.data.deviceId) { wx.showToast({ title: '请先绑定设备', icon: 'none' }); return; }
    const missing = this.data.fields.filter((f) =>
      f.required && (this.data.values[f.name] === '' || this.data.values[f.name] === undefined || this.data.values[f.name] === null));
    if (missing.length) {
      wx.showToast({ title: '请填写' + missing[0].label, icon: 'none' });
      return;
    }
    const params = {};
    this.data.fields.forEach((f) => {
      const v = this.data.values[f.name];
      if (v === undefined || v === null || v === '') return;
      if (f.type === 'boolean' && v === false) return;
      params[f.name] = f.type === 'number' ? Number(v) : v;
    });
    this.setData({ starting: true, startError: '' });
    try {
      let res;
      if (this.data.demo) {
        res = { session: mock.start(this.data.job.code, this.data.deviceId, params) };
      } else {
        res = await api.startJob(this.data.job.code, this.data.deviceId, params);
      }
      const id = jutil.parseSessionId(res);
      if (!id) throw new Error('后台未返回会话编号');
      wx.showToast({ title: '岗位已创建', icon: 'success' });
      setTimeout(() => {
        wx.redirectTo({ url: '/pages/jobs/session/index?id=' + encodeURIComponent(id) });
      }, 450);
    } catch (e) {
      const msg = (e && (e.message || e.error)) || '启动失败，请稍后重试';
      util.toastError({ message: msg });
      this.setData({ starting: false, startError: msg });
    }
  },
});
