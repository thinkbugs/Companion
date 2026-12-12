const api = require('../../utils/api');
const util = require('../../utils/util');

const KIND = { program: '节目', expression: '表情', action: '动作' };

Page({
  data: { favorites: [], device: null, loading: true, busy: '' },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
  },
  onShow() { this.load(); },
  async load() {
    try {
      const app = getApp();
      const [fav, dev] = await Promise.all([
        api.favorites(),
        api.devices().catch(() => ({ devices: [] })),
      ]);
      const devices = dev.devices || [];
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (device) app.setDevice(device.id);
      const favorites = (fav.favorites || []).map((f) => Object.assign({}, f, {
        kindLabel: KIND[f.kind] || f.kind,
        title: f.label || f.refId,
      }));
      this.setData({ favorites, device, loading: false });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  async use(e) {
    const id = Number(e.currentTarget.dataset.id);
    const item = this.data.favorites.find((f) => f.id === id);
    if (!item || this.data.busy) return;
    const d = this.data.device;
    if (!d) { wx.showToast({ title: '还没有可用设备', icon: 'none' }); return; }
    this.setData({ busy: item.title });
    try {
      if (item.kind === 'program') {
        await api.startPerformance(d.id, item.refId);
        wx.showToast({ title: '开始表演', icon: 'success' });
      } else {
        await api.command(d.id, item.kind, { name: item.refId });
        wx.showToast({ title: '已执行', icon: 'success' });
      }
    } catch (err) {
      util.toastError(err);
    } finally {
      this.setData({ busy: '' });
    }
  },
  async remove(e) {
    const id = Number(e.currentTarget.dataset.id);
    try {
      await api.removeFavorite(id);
      this.setData({ favorites: this.data.favorites.filter((f) => f.id !== id) });
    } catch (err) {
      util.toastError(err);
    }
  },
  goShows() { wx.switchTab({ url: '/pages/shows/index' }); },
});
