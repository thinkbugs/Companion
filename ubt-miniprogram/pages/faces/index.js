const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    faces: [],
    name: '',
    loading: true,
    registering: false,
    error: '',
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  async load() {
    const app = getApp();
    try {
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (!device) { this.setData({ loading: false }); return; }
      app.setDevice(device.id);
      this.setData({ device });
      await this.loadFaces();
      this.setData({ loading: false });
    } catch (e) {
      this.setData({ loading: false, error: e.message });
      util.toastError(e);
    }
  },
  async loadFaces() {
    const d = this.data.device;
    if (!d) return;
    try {
      const r = await api.faces(d.id);
      this.setData({ faces: r.faces || [], error: r.ok === false ? (r.error || '读取失败') : '' });
    } catch (e) {
      this.setData({ error: e.message });
    }
  },
  onName(e) { this.setData({ name: e.detail.value }); },
  register() {
    const name = String(this.data.name || '').trim();
    const d = this.data.device;
    if (!d) return;
    if (!name) { wx.showToast({ title: '请填写称呼', icon: 'none' }); return; }
    wx.showModal({
      title: '人脸录入说明',
      content: '请本人站在机器人正前方约 1–2 米，保持光线充足。点击开始后，按机器人提示缓慢转头完成三姿态录入。',
      confirmText: '开始录入',
      success: (r) => { if (r.confirm) this.doRegister(name); },
    });
  },
  async doRegister(name) {
    const d = this.data.device;
    this.setData({ registering: true });
    wx.showLoading({ title: '等待机器人提示…', mask: true });
    try {
      const r = await api.registerFace(d.id, name);
      if (!r.ok) throw new Error(r.detail || r.error || '录入失败');
      wx.showToast({ title: '录入成功', icon: 'success' });
      this.setData({ name: '' });
      await this.loadFaces();
    } catch (e) {
      util.toastError(e);
    } finally {
      wx.hideLoading();
      this.setData({ registering: false });
    }
  },
  forget(e) {
    const id = e.currentTarget.dataset.id;
    const name = e.currentTarget.dataset.name;
    const d = this.data.device;
    wx.showModal({
      title: '删除人脸',
      content: '删除后云班长将不再识别“' + name + '”。',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await api.forgetFace(d.id, id);
          wx.showToast({ title: '已删除', icon: 'success' });
          this.loadFaces();
        } catch (err) { util.toastError(err); }
      },
    });
  },
});
