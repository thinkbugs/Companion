const api = require('../../utils/api');

Page({
  data: {
    forbidden: true,
  },
  onLoad() {
    if (!api.getToken()) wx.reLaunch({ url: '/pages/login/index' });
  },
  goHome() {
    if (!api.getToken()) {
      wx.reLaunch({ url: '/pages/login/index' });
      return;
    }
    wx.reLaunch({ url: '/pages/home/index' });
  },
});
