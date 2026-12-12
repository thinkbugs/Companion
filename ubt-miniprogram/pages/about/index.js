const api = require('../../utils/api');

function appVersion() {
  try {
    const info = wx.getAccountInfoSync();
    const mp = info && info.miniProgram ? info.miniProgram : {};
    if (mp.version) return mp.version;
    return mp.envVersion === 'release' ? '正式版' : '开发版';
  } catch (e) {
    return '开发版';
  }
}

Page({
  data: {
    version: appVersion(),
    user: null,
    current: null,
    stationName: '示例服务站',
    deviceText: '未绑定设备',
    capabilities: [
      { icon: '/assets/icons/clipboard-list-jade.png', title: '政策咨询', desc: '只依据服务站已发布资料回答，事实可追溯。' },
      { icon: '/assets/icons/calendar-clock-jade.png', title: '办事引导', desc: '预约、取号、材料提醒与转人工登记。' },
      { icon: '/assets/icons/heart-jade.png', title: '陪伴与家庭', desc: '家人留言、声音复刻、纪念日与每日仪式。' },
      { icon: '/assets/icons/building-2-jade.png', title: '站内协同', desc: '把用户诉求送进服务站待办，员工跟进处理。' },
    ],
    principles: [
      '政策与办事事实只引用已发布资料，不确定时明确说明。',
      '不冒充真人，也不把合成语音说成真人录音。',
      '记忆只在本人授权后使用，可逐条查看和删除。',
      '机器人令牌不下发到手机，敏感操作写入审计。',
    ],
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  async load() {
    try {
      const app = getApp();
      let ov;
      try {
        ov = await api.overview(app.globalData.deviceId || 0);
      } catch (e) {
        if (app.globalData.deviceId && (e.status === 403 || e.status === 404)) {
          ov = await api.overview(0);
        } else {
          throw e;
        }
      }
      const current = ov.current || null;
      this.setData({
        user: ov.user || null,
        current,
        stationName: (ov.staff && ov.staff.orgName) || this.data.stationName,
        deviceText: current
          ? `${current.name} · ${current.online ? '在线' : '离线'}${current.persona ? ' · ' + current.persona.name : ''}`
          : '未绑定设备',
      });
    } catch (e) {
      /* 关于页保留基础说明，不阻断 */
    }
  },
  goHelp() { wx.navigateTo({ url: '/pages/guide/index' }); },
  goContact() { wx.navigateTo({ url: '/pages/contact/index' }); },
});
