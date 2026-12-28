const api = require('../../utils/api');
const util = require('../../utils/util');

const ICON = { 迎宾接待: 'medal', 分流引导: 'map-pin', 政策服务: 'clipboard-list', 招聘就业: 'graduation-cap', 军体拳: 'swords', 仪式活动: 'theater', 讲解导览: 'map-pin', 安全反诈: 'shield-alert', 等候服务: 'timer', 满意度: 'heart', 活动暖场: 'party-popper', 日常陪伴: 'moon', 节日祝福: 'gift', 生日纪念: 'cake', 音乐律动: 'music-4', 健康提醒: 'stethoscope', 学习助老: 'notebook-pen', 亲子互动: 'baby', 睡前陪伴: 'moon', 合影互动: 'camera' };

Page({
  data: {
    device: null,
    user: null,
    programs: [],
    visible: [],
    categories: [],
    activeCat: '',
    loading: true,
    run: null,
    polling: false,
    preview: null,
    previewVisible: false,
    starting: false,
    stopping: false,
    scope: 'all',
    downloadedCount: 0,
    downloadingCode: '',
    marketCount: 0,
    marketUnclaimed: 0,
    marketSub: '暂无授权内容，服务站上架后会显示',
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.timer = null;
    this.load();
  },
  onShow() {
    if (!api.getToken()) return;
    let scope = '';
    try { scope = wx.getStorageSync('showScope') || ''; } catch (e) { scope = ''; }
    if (scope === 'downloaded' || scope === 'all') {
      wx.removeStorageSync('showScope');
      this.setData({ scope, activeCat: '' });
    }
    this.load();
  },
  onHide() { this.clearTimer(); },
  onUnload() { this.clearTimer(); },
  clearTimer() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
  async load() {
    try {
      const app = getApp();
      let id = app.globalData.deviceId;
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === id) || devices[0] || null;
      if (!device) { this.setData({ loading: false, device: null }); return; }
      app.setDevice(device.id);
      const me = await api.me();
      app.setUser(me.user);
      const perf = await api.performances(device.id);
      let favMap = {};
      try {
        const fv = await api.favorites('program');
        (fv.favorites || []).forEach((f) => { favMap[f.refId] = f.id; });
      } catch (e) { /* favorites optional */ }
      this.favMap = favMap;
      const programs = (perf.programs || []).map((p) => {
        const one = this.decorate(p);
        one.fav = !!favMap[one.code];
        return one;
      });
      const cats = [];
      programs.forEach((p) => { if (p.category && cats.indexOf(p.category) < 0) cats.push(p.category); });
      let marketCount = 0;
      let marketUnclaimed = 0;
      try {
        const mk = await api.marketPackages(device.id);
        const pkgs = mk.packages || [];
        marketCount = pkgs.length;
        marketUnclaimed = pkgs.filter((p) => !p.claimed && !p.licenseExpired).length;
      } catch (e) { /* market optional */ }
      const marketSub = marketCount
        ? `授权节目与音频 · ${marketCount} 个内容包${marketUnclaimed ? ` · ${marketUnclaimed} 个可领取` : ''}`
        : '暂无授权内容，服务站上架后会显示';
      this.setData({
        device: perf.device || device,
        user: me.user,
        programs,
        visible: this.filter(programs),
        categories: cats,
        downloadedCount: programs.filter((p) => p.downloaded).length,
        marketCount,
        marketUnclaimed,
        marketSub,
        loading: false,
      });
      if (perf.activeRun) this.resume(perf.activeRun);
      this.consumeFocus(programs);
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  consumeFocus(programs) {
    let code = '';
    try { code = wx.getStorageSync('showFocus') || ''; } catch (e) { code = ''; }
    if (!code) return;
    wx.removeStorageSync('showFocus');
    const p = (programs || []).find((x) => x.code === code);
    if (p) setTimeout(() => this.doPreview(p), 500);
  },
  decorate(p) {
    const sec = Math.round((p.durationMs || 0) / 1000);
    return Object.assign({}, p, {
      durationText: Math.floor(sec / 60) + ':' + util.pad(sec % 60),
      icon: ICON[p.category] || 'drama',
      audienceText: p.audiences && p.audiences.indexOf('b') >= 0 && p.audiences.indexOf('c') >= 0
        ? '服务站 · 家庭' : (p.audiences && p.audiences.indexOf('b') >= 0 ? '服务站' : '家庭'),
      eligible: !!(p.eligibility && p.eligibility.eligible),
      downloaded: !!p.downloaded,
      reason: (p.eligibility && p.eligibility.reason) || '',
      traceText: (p.eligibility && p.eligibility.battery !== null && p.eligibility.battery !== undefined)
        ? `电量 ${p.eligibility.battery}% · 需 ≥${p.minBattery}%` : '',
    });
  },
  filter(programs) {
    const scope = this.data.scope;
    const cat = this.data.activeCat;
    let list = programs || [];
    if (scope === 'downloaded') list = list.filter((p) => p.downloaded);
    if (cat) list = list.filter((p) => p.category === cat);
    return list;
  },
  syncPrograms(programs) {
    const list = programs || this.data.programs;
    this.setData({
      programs: list,
      visible: this.filter(list),
      downloadedCount: list.filter((p) => p.downloaded).length,
    });
  },
  pickCat(e) {
    const cat = e.currentTarget.dataset.cat || '';
    this.setData({ activeCat: cat });
    this.setData({ visible: this.filter(this.data.programs) });
  },
  switchScope(e) {
    const scope = e.currentTarget.dataset.scope === 'downloaded' ? 'downloaded' : 'all';
    this.setData({ scope, activeCat: '' });
    this.setData({ visible: this.filter(this.data.programs) });
  },
  async toggleFavorite(e) {
    const item = e.currentTarget.dataset.item;
    if (!item || !item.code) return;
    try {
      if (this.favMap[item.code]) {
        await api.removeFavorite(this.favMap[item.code]);
        delete this.favMap[item.code];
      } else {
        const r = await api.addFavorite('program', item.code, item.name);
        this.favMap[item.code] = r.favorite.id;
      }
      const programs = this.data.programs.map((p) => (p.code === item.code
        ? Object.assign({}, p, { fav: !!this.favMap[p.code] })
        : p));
      this.setData({ programs, visible: this.filter(programs) });
      wx.showToast({ title: this.favMap[item.code] ? '已收藏' : '已取消收藏', icon: 'none' });
    } catch (err) {
      util.toastError(err);
    }
  },

  toggleDownload(e) {
    const p = e.currentTarget.dataset.item;
    const d = this.data.device;
    if (!d || !p || this.data.downloadingCode) return;
    if (p.downloaded) {
      wx.showModal({
        title: '删除下载',
        content: `从“我的下载”移除《${p.name}》？不会影响节目库里的原节目。`,
        confirmText: '删除',
        confirmColor: '#a8423a',
        success: async (r) => {
          if (!r.confirm) return;
          this.setData({ downloadingCode: p.code });
          try {
            await api.removePerformanceDownload(d.id, p.code);
            this.syncPrograms(this.data.programs.map((x) => (x.code === p.code ? Object.assign({}, x, { downloaded: false }) : x)));
            wx.showToast({ title: '已删除', icon: 'success' });
          } catch (err) {
            util.toastError(err);
          } finally {
            this.setData({ downloadingCode: '' });
          }
        },
      });
      return;
    }
    this.setData({ downloadingCode: p.code });
    api.downloadPerformance(d.id, p.code).then((r) => {
      const saved = this.decorate(Object.assign({}, p, r.program || {}, { downloaded: true }));
      this.syncPrograms(this.data.programs.map((x) => (x.code === p.code ? saved : x)));
      wx.showToast({ title: '已下载', icon: 'success' });
    }).catch((err) => util.toastError(err)).finally(() => this.setData({ downloadingCode: '' }));
  },
  async previewProgram(e) {
    return this.doPreview(e.currentTarget.dataset.item);
  },
  async doPreview(p) {
    const d = this.data.device;
    if (!d || !p || this.data.starting) return;
    try {
      wx.showLoading({ title: '准备预览', mask: true });
      const r = await api.previewPerformance(d.id, p.code);
      const trace = (r.run.trace || []).map((x, i) => {
        const sec = Math.round((x.at || 0) / 1000);
        return Object.assign({}, x, { atText: Math.floor(sec / 60) + ':' + util.pad(sec % 60), key: i + '-' + (x.at || 0) });
      });
      this.setData({ preview: { name: p.name, trace }, previewVisible: true });
    } catch (err) {
      util.toastError(err);
    } finally {
      wx.hideLoading();
    }
  },
  closePreview() { this.setData({ previewVisible: false, preview: null }); },
  startProgram(e) {
    const p = e.currentTarget.dataset.item;
    const d = this.data.device;
    if (!d || this.data.starting) return;
    if (this.data.run) { wx.showToast({ title: '已有节目在演', icon: 'none' }); return; }
    if (!p.eligible) {
      wx.showModal({
        title: '暂时不能开演',
        content: (p.reason || '设备当前不满足开演条件') + '。可以先看节目预览，或稍后再试。',
        confirmText: '看预览',
        success: (r) => { if (r.confirm) this.previewProgram(e); },
      });
      return;
    }
    const steps = Array.isArray(p.steps) ? p.steps : [];
    const hasMotion = !!p.needSpace || steps.some((s) => ['action', 'behavior', 'custom-action'].includes(s.type));
    const chargeWarn = d.charging && hasMotion ? '\n\n注意：机器人正在充电，动作类环节会被拒绝，建议断开充电线后再开演。' : '';
    const minBattery = Number(p.minBattery) || 30;
    const lowBatteryWarn = typeof d.battery === 'number' && d.battery < minBattery + 5
      ? `\n\n注意：当前电量 ${d.battery}%，接近节目最低要求 ${minBattery}%，建议充电后再开演。` : '';
    const spaceWarn = p.needSpace ? '\n\n安全提示：动作节目需要约 1 米以上空间，请移开桌椅并确认周围无人。' : '';
    wx.showModal({
      title: '开演 · ' + p.name,
      content: `约 ${p.durationText}，${p.needSpace ? '请确认周围有足够空间' : '纯语音，无需移动'}。演出中可以随时停止。${chargeWarn}${lowBatteryWarn}${spaceWarn}`,
      confirmText: '开演',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ starting: true });
        try {
          const out = await api.startPerformance(d.id, p.code);
          this.resume(out.run);
          wx.showToast({ title: '开演', icon: 'success' });
        } catch (err) {
          util.toastError(err);
        } finally {
          this.setData({ starting: false });
        }
      },
    });
  },
  resume(run) {
    if (!run) return;
    this.setData({ run: this.decorateRun(run) });
    if (run.status === 'running') this.poll();
  },
  decorateRun(run) {
    const trace = Array.isArray(run.trace) ? run.trace : [];
    const failedSteps = trace.filter((x) => x.status === 'error').map((x, i) => ({
      key: `${x.at || 0}-${x.type || 'step'}-${i}`,
      type: x.type || '',
      label: x.label || x.type || '环节',
      detail: this.explainStepError(x),
    }));
    return Object.assign({}, run, {
      progress: Math.max(0, Math.min(100, Number(run.progress) || 0)),
      elapsedText: run.startedAt ? util.fmtTime(run.startedAt) + ' 开演' : '',
      statusText: { running: '演出中', success: '演出完成', partial: '部分完成', error: '演出失败', cancelled: '已停止', preview: '预览' }[run.status] || run.status,
      failedSteps,
      notice: this.runNotice(run, failedSteps),
    });
  },
  explainStepError(step) {
    const detail = String(step.detail || '').trim();
    const generic = /^HTTP\s*200\b/.test(detail) || detail.indexOf('设备未返回错误详情') >= 0;
    if (detail && !generic) return detail;
    if (step.type === 'audio') return '节目音频未下发到机器人';
    if (step.type === 'action' || step.type === 'behavior') return '动作通道未返回有效结果';
    if (step.type === 'expression') return '表情未播放，请稍后重试';
    return '设备返回失败';
  },
  runNotice(run, failedSteps) {
    if (!failedSteps.length) return run.status === 'error' ? '演出失败，请稍后重试。' : '';
    const charging = failedSteps.some((x) => x.detail.indexOf('充电') >= 0);
    const audio = failedSteps.some((x) => x.type === 'audio');
    const motion = failedSteps.some((x) => x.type === 'action' || x.type === 'behavior');
    const expression = failedSteps.some((x) => x.type === 'expression');
    if (charging && expression) return '机器人正在充电，动作类环节未执行；另有表情未播放，请展开查看。';
    if (charging) return '机器人正在充电，动作类环节未执行；建议断开充电线后重试。';
    if (audio && motion) return '节目音频未下发，且动作通道有环节未完成；请展开查看原因。';
    if (audio) return '节目音频未下发，部分环节未完成；请检查节目音频。';
    if (motion) return '动作通道有环节未完成，请检查机器人状态后重试。';
    return `有 ${failedSteps.length} 个环节未完成，原因见下方。`;
  },
  poll() {
    this.clearTimer();
    this.timer = setInterval(async () => {
      const d = this.data.device;
      const run = this.data.run;
      if (!d || !run || run.status !== 'running') { this.clearTimer(); return; }
      try {
        const r = await api.performanceRun(d.id, run.id);
        const next = this.decorateRun(r.run);
        this.setData({ run: next });
        if (next.status !== 'running') {
          this.clearTimer();
          const label = next.status === 'success' ? '演出完成' : (next.status === 'partial' ? '部分环节未完成' : (next.status === 'cancelled' ? '已停止' : '演出失败'));
          wx.showToast({ title: label, icon: 'none' });
          this.load();
        }
      } catch (e) {
        this.clearTimer();
      }
    }, 1200);
  },
  stop() {
    const d = this.data.device;
    if (!d) return;
    wx.showModal({
      title: '停止演出',
      content: '机器人会立即停止当前动作与音乐。',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ stopping: true });
        try {
          const out = await api.stopPerformance(d.id);
          this.setData({ run: out.run ? this.decorateRun(out.run) : null });
          this.clearTimer();
          wx.showToast({ title: '已停止', icon: 'success' });
        } catch (e) {
          util.toastError(e);
        } finally {
          this.setData({ stopping: false });
        }
      },
    });
  },
  dismissRun() { this.setData({ run: null }); this.load(); },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  goMarket() { wx.navigateTo({ url: '/pages/market/index' }); },
  noop() {},
  goControl() { wx.switchTab({ url: '/pages/control/index' }); },
});
