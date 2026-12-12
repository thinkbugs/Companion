const api = require('./utils/api');

App({
  globalData: {
    user: null,
    devices: [],
    deviceId: 0,
    redirecting: false,
  },
  onLaunch() {
    this.globalData.user = wx.getStorageSync('appUser') || null;
    this.globalData.deviceId = wx.getStorageSync('deviceId') || 0;
    if (!api.getToken()) {
      const pages = getCurrentPages();
      const current = pages.length ? pages[pages.length - 1].route : '';
      if (current && current.indexOf('pages/login/index') < 0) {
        wx.reLaunch({ url: '/pages/login/index' });
      }
    }
  },
  setUser(user) {
    this.globalData.user = user || null;
    if (user) wx.setStorageSync('appUser', user);
  },
  setDevices(devices) {
    this.globalData.devices = devices || [];
    if (!this.globalData.deviceId && this.globalData.devices.length) {
      this.setDevice(this.globalData.devices[0].id);
    }
  },
  setDevice(id) {
    this.globalData.deviceId = Number(id) || 0;
    wx.setStorageSync('deviceId', this.globalData.deviceId);
  },
});
