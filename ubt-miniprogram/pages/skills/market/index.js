const api = require('../../../utils/api');
const util = require('../../../utils/util');
const role = require('../../../utils/role');

const RELATION = { owner: '主人', family: '家人', staff: '服务站', visitor: '访客' };
const STORE_KEY = 'skillMarketMyRatings';
const STAR_OPTIONS = [1, 2, 3, 4, 5];
const ACTION_LABEL = { install: '已安装', uninstall: '已卸载', enable: '已启用', disable: '已禁用' };
const VERSION_ACTION = {
  seed: { text: '初始版本', tone: 'seed' },
  update: { text: '更新', tone: 'update' },
  rollback: { text: '回滚', tone: 'rollback' },
};

function two(n) { return String(n).padStart(2, '0'); }
function clockText(ts) {
  const d = ts ? new Date(Number(ts)) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
function versionTimeText(ts) {
  const n = Number(ts);
  if (!n) return '时间未知';
  const d = new Date(n < 1e12 ? n * 1000 : n);
  if (Number.isNaN(d.getTime())) return '时间未知';
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
function normalizeCurrentVersion(cur) {
  if (!cur || typeof cur !== 'object') return null;
  const version = String(cur.version || '').trim();
  if (!version) return null;
  return {
    version,
    changelog: typeof cur.changelog === 'string' ? cur.changelog : '',
    compatibility: typeof cur.compatibility === 'string' ? cur.compatibility : '',
    updatedAtText: cur.updatedAt ? versionTimeText(cur.updatedAt) : '',
  };
}
function normalizeVersionRow(raw, idx, current) {
  if (!raw || typeof raw !== 'object') return null;
  const version = String(raw.version || '').trim();
  if (!version) return null;
  const action = String(raw.action || 'update');
  const meta = VERSION_ACTION[action] || { text: action || '记录', tone: 'update' };
  return {
    id: raw.id !== undefined && raw.id !== null ? String(raw.id) : `${version}-${idx}`,
    version,
    action,
    actionText: meta.text,
    actionTone: meta.tone,
    changelog: typeof raw.changelog === 'string' ? raw.changelog : '',
    compatibility: typeof raw.compatibility === 'string' ? raw.compatibility : '',
    createdAt: Number(raw.createdAt) || 0,
    timeText: versionTimeText(raw.createdAt),
    isCurrent: !!(current && current.version === version && idx === 0),
  };
}

function normalizeItem(raw, myRating) {
  const it = raw || {};
  const rating = it.rating || { average: null, count: 0 };
  const deviceRating = it.deviceRating || { average: null, count: 0 };
  const installed = it.installed === true;
  const deviceEnabled = it.deviceEnabled === true;
  const globalEnabled = it.globalEnabled === true;
  const effectiveEnabled = it.effectiveEnabled === true || (installed && deviceEnabled && globalEnabled);
  let stateText = '未安装';
  let stateTone = '';
  if (installed) {
    if (!globalEnabled) { stateText = '全局停用'; stateTone = 'copper'; }
    else if (!deviceEnabled) { stateText = '已禁用'; stateTone = 'copper'; }
    else if (effectiveEnabled) { stateText = '生效中'; stateTone = 'jade'; }
    else { stateText = '未生效'; stateTone = 'copper'; }
  }
  const rc = Number(rating.count) || 0;
  const dc = Number(deviceRating.count) || 0;
  return Object.assign({}, it, {
    skillKey: it.skillKey || it.code || '',
    name: it.name || it.skillKey || '未命名技能',
    description: it.description || '',
    version: it.version || '1.0.0',
    category: it.category || '未分类',
    groupName: it.groupName || '',
    iconLetter: it.iconLetter || it.icon || String(it.name || '技').slice(0, 1),
    sourceText: it.source === 'builtin' ? '内置' : (it.source === 'registered' ? '已注册' : (it.source || '未知来源')),
    installed,
    deviceEnabled,
    globalEnabled,
    effectiveEnabled,
    stateText,
    stateTone,
    ratingCount: rc,
    ratingAverage: rc ? rating.average : null,
    ratingText: rc ? (rating.average + ' 分 · ' + rc + ' 人') : '暂无评分',
    deviceRatingCount: dc,
    deviceRatingAverage: dc ? deviceRating.average : null,
    deviceRatingText: dc ? (deviceRating.average + ' 分 · ' + dc + ' 人') : '本设备暂无评分',
    myRating: myRating || null,
    draftStars: myRating ? Number(myRating.rating) || 0 : 0,
    draftComment: myRating ? (myRating.comment || '') : '',
  });
}

Page({
  goHome() { wx.reLaunch({ url: '/pages/home/index' }); },
  data: {
    loading: true,
    error: '',
    deviceId: 0,
    devices: [],
    deviceNames: [],
    deviceIndex: 0,
    deviceName: '',
    relation: '',
    relationLabel: '',
    canWrite: false,
    readOnlyText: '',
    catalog: [],
    filtered: [],
    categories: [{ name: '全部', count: 0 }],
    activeCategory: '全部',
    searchKeyword: '',
    stats: { total: 0, installed: 0, enabled: 0 },
    actionBusyKey: '',
    actionError: '',
    lastFailedAction: null,
    ratingBusyKey: '',
    starOptions: STAR_OPTIONS,
  },
  onLoad(options) {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    if (!role.guardStaffPage(this)) return;
    const user = wx.getStorageSync('appUser') || {};
    this.userId = user.id || 0;
    this.optionsDeviceId = Number(options && options.deviceId) || 0;
    this.init();
  },
  onPullDownRefresh() {
    this.loadCatalog().then(() => wx.stopPullDownRefresh());
  },
  async init() {
    const app = getApp();
    let devices = app.globalData.devices || [];
    if (!devices.length) {
      try {
        const res = await api.devices();
        devices = res.devices || [];
        app.setDevices(devices);
      } catch (e) { devices = []; }
    }
    const wantId = this.optionsDeviceId || app.globalData.deviceId || (devices[0] && devices[0].id) || 0;
    let deviceIndex = devices.findIndex((d) => Number(d.id) === Number(wantId));
    if (deviceIndex < 0) deviceIndex = 0;
    const deviceId = devices[deviceIndex] ? devices[deviceIndex].id : wantId;
    this.setData({
      devices,
      deviceNames: devices.map((d) => d.name || ('设备 ' + d.id)),
      deviceIndex,
      deviceId,
    });
    if (!deviceId) {
      this.setData({ loading: false, error: '还没有绑定设备，无法查看技能市场' });
      return;
    }
    await this.loadCatalog();
  },
  myKey(deviceId, skillKey) {
    return (this.userId || 0) + ':' + Number(deviceId) + ':' + skillKey;
  },
  readMyRating(deviceId, skillKey) {
    try {
      const all = wx.getStorageSync(STORE_KEY) || {};
      return all[this.myKey(deviceId, skillKey)] || null;
    } catch (e) { return null; }
  },
  saveMyRating(deviceId, skillKey, rating) {
    try {
      const all = wx.getStorageSync(STORE_KEY) || {};
      all[this.myKey(deviceId, skillKey)] = {
        rating: Number(rating.rating) || 0,
        comment: rating.comment || '',
        updatedAt: Number(rating.updatedAt) || Date.now(),
      };
      wx.setStorageSync(STORE_KEY, all);
    } catch (e) { /* ignore */ }
  },
  async loadCatalog(silent) {
    const deviceId = this.data.deviceId;
    if (!deviceId) {
      this.setData({ loading: false, error: '还没有绑定设备，无法查看技能市场' });
      return;
    }
    if (!silent) this.setData({ loading: true, error: '' });
    try {
      const res = await api.skillMarketCatalog(deviceId);
      const sameDevice = this._loadedDeviceId === Number(deviceId);
      const prevByKey = {};
      if (sameDevice) (this.data.catalog || []).forEach((it) => { prevByKey[it.skillKey] = it; });
      const catalog = (res.catalog || []).map((raw) => {
        const norm = normalizeItem(raw, this.readMyRating(deviceId, raw.skillKey || raw.code));
        const prev = prevByKey[norm.skillKey];
        if (prev && prev.versionOpen) {
          Object.assign(norm, {
            versionOpen: true,
            versionsLoading: prev.versionsLoading,
            versionsError: prev.versionsError,
            versionErrorCode: prev.versionErrorCode,
            versions: prev.versions,
            versionCurrent: prev.versionCurrent,
            versionCount: prev.versionCount,
            versionUpdatedText: prev.versionUpdatedText,
          });
        }
        return norm;
      });
      const categories = [{ name: '全部', count: catalog.length }].concat(
        (res.categories || []).filter((c) => c && c.name && c.name !== '全部')
      );
      const relation = res.relation || '';
      const canWrite = relation === 'owner' || relation === 'family';
      let activeCategory = this.data.activeCategory || '全部';
      if (!categories.some((c) => c.name === activeCategory)) activeCategory = '全部';
      const installed = catalog.filter((it) => it.installed).length;
      const enabled = catalog.filter((it) => it.installed && it.effectiveEnabled).length;
      this._loadedDeviceId = Number(deviceId);
      this.setData({
        loading: false,
        error: '',
        deviceName: res.deviceName || (this.data.devices[this.data.deviceIndex] && this.data.devices[this.data.deviceIndex].name) || ('设备 ' + deviceId),
        relation,
        relationLabel: RELATION[relation] || relation || '未知',
        canWrite,
        readOnlyText: canWrite ? '' : ('当前为' + (RELATION[relation] || relation || '只读') + '权限（只读），仅主人或家人可安装、启停技能与评分。'),
        catalog,
        categories,
        activeCategory,
        stats: { total: catalog.length, installed, enabled },
        actionError: silent ? this.data.actionError : '',
      });
      this.applyFilters();
    } catch (e) {
      const msg = (e && (e.message || e.error)) || '技能目录加载失败';
      if (silent && (this.data.catalog || []).length) {
        this.setData({ actionError: '目录刷新失败：' + msg, lastFailedAction: { action: 'reload' } });
      } else {
        this.setData({ loading: false, error: msg });
      }
    }
  },
  applyFilters() {
    const kw = String(this.data.searchKeyword || '').trim().toLowerCase();
    const cat = this.data.activeCategory || '全部';
    const filtered = (this.data.catalog || []).filter((it) => {
      if (cat !== '全部' && it.category !== cat) return false;
      if (!kw) return true;
      const hay = [it.name, it.skillKey, it.code, it.description, it.category, it.groupName].join(' ').toLowerCase();
      return hay.indexOf(kw) >= 0;
    });
    this.setData({ filtered });
  },
  recomputeStats(catalog) {
    const list = catalog || this.data.catalog || [];
    this.setData({
      stats: {
        total: list.length,
        installed: list.filter((it) => it.installed).length,
        enabled: list.filter((it) => it.installed && it.effectiveEnabled).length,
      },
    });
  },
  pickDevice(e) {
    const idx = Number(e.detail.value) || 0;
    const d = this.data.devices[idx];
    if (!d) return;
    try { getApp().setDevice(d.id); } catch (err) { /* ignore */ }
    this._versionSeq = {};
    this._loadedDeviceId = 0;
    this.setData({
      deviceIndex: idx,
      deviceId: d.id,
      activeCategory: '全部',
      searchKeyword: '',
      actionError: '',
      lastFailedAction: null,
    });
    this.loadCatalog();
  },
  onSearch(e) {
    this.setData({ searchKeyword: e.detail.value || '' });
    this.applyFilters();
  },
  clearSearch() {
    this.setData({ searchKeyword: '' });
    this.applyFilters();
  },
  pickCategory(e) {
    const name = e.currentTarget.dataset.name || '全部';
    this.setData({ activeCategory: name });
    this.applyFilters();
  },
  clearFilters() {
    this.setData({ activeCategory: '全部', searchKeyword: '' });
    this.applyFilters();
  },
  retryLoad() { this.loadCatalog(); },
  findItem(skillKey) {
    return (this.data.catalog || []).find((it) => it.skillKey === skillKey) || null;
  },
  updateItem(skillKey, patch) {
    const catalog = (this.data.catalog || []).map((it) => (it.skillKey === skillKey ? Object.assign({}, it, patch) : it));
    this.setData({ catalog });
    this.applyFilters();
  },
  versionErrorText(err) {
    const status = Number(err && err.status) || 0;
    const code = (err && (err.code || (err.data && err.data.code))) || '';
    const msg = (err && (err.message || err.error)) || '版本历史加载失败';
    let prefix = '';
    if (status === 403) prefix = '无权限查看版本历史（403）：';
    else if (status === 404) prefix = '技能不存在或已下架（404）：';
    return prefix + msg + (code ? ' [' + code + ']' : '');
  },
  toggleVersions(e) {
    const key = e.currentTarget.dataset.key;
    const item = this.findItem(key);
    if (!item) return;
    if (item.versionOpen) {
      const seqMap = this._versionSeq || {};
      seqMap[key] = (seqMap[key] || 0) + 1;
      this._versionSeq = seqMap;
      this.setData({
        catalog: (this.data.catalog || []).map((it) => (it.skillKey === key ? Object.assign({}, it, { versionOpen: false, versionsLoading: false }) : it)),
      });
      this.applyFilters();
      return;
    }
    this.updateItem(key, { versionOpen: true });
    this.loadVersions(key);
  },
  refreshVersions(e) {
    const key = e.currentTarget.dataset.key;
    if (!this.findItem(key)) return;
    this.loadVersions(key);
  },
  retryVersions(e) {
    const key = e.currentTarget.dataset.key;
    if (!this.findItem(key)) return;
    this.loadVersions(key);
  },
  async loadVersions(skillKey) {
    const deviceId = this.data.deviceId;
    const item = this.findItem(skillKey);
    if (!deviceId || !item) return;
    const seqMap = this._versionSeq || {};
    const seq = (seqMap[skillKey] || 0) + 1;
    seqMap[skillKey] = seq;
    this._versionSeq = seqMap;
    this.updateItem(skillKey, {
      versionOpen: true,
      versionsLoading: true,
      versionsError: '',
      versionErrorCode: '',
      versions: [],
      versionCurrent: null,
      versionCount: 0,
      versionUpdatedText: '',
    });
    try {
      const res = await api.skillMarketVersions(deviceId, skillKey);
      if (this.data.deviceId !== deviceId || (this._versionSeq || {})[skillKey] !== seq) return;
      const current = normalizeCurrentVersion(res && res.current);
      const rows = (Array.isArray(res && res.versions) ? res.versions : [])
        .map((v, idx) => normalizeVersionRow(v, idx, current))
        .filter(Boolean);
      this.updateItem(skillKey, {
        versionsLoading: false,
        versionsError: '',
        versionErrorCode: '',
        versionCurrent: current,
        versions: rows,
        versionCount: rows.length,
        versionUpdatedText: clockText(),
      });
    } catch (err) {
      if (this.data.deviceId !== deviceId || (this._versionSeq || {})[skillKey] !== seq) return;
      const code = (err && (err.code || (err.data && err.data.code))) || '';
      this.updateItem(skillKey, {
        versionsLoading: false,
        versionsError: this.versionErrorText(err),
        versionErrorCode: code || String((err && err.status) || ''),
        versions: [],
        versionCurrent: null,
        versionCount: 0,
        versionUpdatedText: '',
      });
    }
  },
  onAction(e) {
    const key = e.currentTarget.dataset.key;
    const action = e.currentTarget.dataset.action;
    const item = this.findItem(key);
    if (!item || !action) return;
    if (!this.data.canWrite) {
      this.setData({ actionError: '当前为只读权限，仅主人或家人可管理技能。', lastFailedAction: null });
      return;
    }
    if (this.data.actionBusyKey) return;
    if (action === 'uninstall') {
      wx.showModal({
        title: '卸载技能',
        content: '卸载「' + item.name + '」后本设备不再提供该技能，可稍后重新安装。',
        confirmText: '卸载',
        confirmColor: '#a8423a',
        success: (r) => { if (r.confirm) this.doAction(item, action); },
      });
      return;
    }
    this.doAction(item, action);
  },
  async doAction(item, action) {
    const deviceId = this.data.deviceId;
    if (!deviceId || this.data.actionBusyKey) return;
    this.setData({ actionBusyKey: item.skillKey, actionError: '', lastFailedAction: null });
    try {
      const res = await api.skillMarketAction(deviceId, item.skillKey, action);
      if (res && res.ok === false) throw { message: res.error || '操作失败', code: res.code || '' };
      if (res && res.state) {
        const patched = normalizeItem(Object.assign({}, item, {
          installed: !!res.state.installed,
          deviceEnabled: !!res.state.deviceEnabled,
          enabled: !!res.state.enabled,
          effectiveEnabled: !!res.state.effectiveEnabled,
          globalEnabled: res.state.globalEnabled !== undefined ? !!res.state.globalEnabled : item.globalEnabled,
        }), this.readMyRating(deviceId, item.skillKey));
        const catalog = (this.data.catalog || []).map((it) => (it.skillKey === item.skillKey ? patched : it));
        this.setData({ catalog, actionBusyKey: '' });
        this.applyFilters();
        this.recomputeStats(catalog);
      } else {
        this.setData({ actionBusyKey: '' });
      }
      wx.showToast({ title: res && res.changed === false ? '状态未变化' : (ACTION_LABEL[action] || '已执行'), icon: 'success' });
      await this.loadCatalog(true);
    } catch (err) {
      const code = (err && (err.code || (err.data && err.data.code))) || '';
      const msg = (err && (err.message || err.error)) || '操作失败';
      this.setData({
        actionBusyKey: '',
        actionError: msg + (code ? ' [' + code + ']' : ''),
        lastFailedAction: { skillKey: item.skillKey, action },
      });
      util.toastError({ message: msg });
    }
  },
  retryLastAction() {
    const last = this.data.lastFailedAction;
    if (!last) return;
    if (last.action === 'reload' || !last.skillKey) {
      this.setData({ actionError: '', lastFailedAction: null });
      this.loadCatalog(true);
      return;
    }
    const item = this.findItem(last.skillKey);
    if (!item) {
      this.setData({ actionError: '原技能已不在目录中，请刷新目录', lastFailedAction: { action: 'reload' } });
      return;
    }
    if (last.action === 'rating') {
      this.submitRatingForKey(item.skillKey);
      return;
    }
    this.doAction(item, last.action);
  },
  refreshCatalog() {
    this.setData({ actionError: '', lastFailedAction: null });
    this.loadCatalog(true);
  },
  dismissError() {
    this.setData({ actionError: '', lastFailedAction: null });
  },
  setStars(e) {
    const key = e.currentTarget.dataset.key;
    const star = Number(e.currentTarget.dataset.star) || 0;
    const item = this.findItem(key);
    if (!item || !this.data.canWrite || !item.installed) return;
    this.updateItem(key, { draftStars: star });
  },
  onComment(e) {
    const key = e.currentTarget.dataset.key;
    this.updateItem(key, { draftComment: e.detail.value || '' });
  },
  submitRating(e) {
    const key = e.currentTarget.dataset.key;
    this.submitRatingForKey(key);
  },
  async submitRatingForKey(skillKey) {
    const item = this.findItem(skillKey);
    const deviceId = this.data.deviceId;
    if (!item || !deviceId || this.data.ratingBusyKey) return;
    if (!this.data.canWrite) {
      this.setData({ actionError: '当前为只读权限，仅主人或家人可评分。', lastFailedAction: null });
      return;
    }
    if (!item.installed) {
      this.setData({ actionError: '请先安装技能后再评分。', lastFailedAction: null });
      return;
    }
    const stars = Number(item.draftStars) || 0;
    if (!(stars >= 1 && stars <= 5)) {
      this.setData({ actionError: '请选择 1–5 星评分。', lastFailedAction: null });
      util.toastError({ message: '请选择 1–5 星评分' });
      return;
    }
    const comment = String(item.draftComment || '').trim();
    if (comment.length > 500) {
      this.setData({ actionError: '评论最多 500 字。', lastFailedAction: null });
      util.toastError({ message: '评论最多 500 字' });
      return;
    }
    this.setData({ ratingBusyKey: skillKey, actionError: '', lastFailedAction: null });
    try {
      const res = await api.rateSkill(deviceId, skillKey, stars, comment);
      if (res && res.ok === false) throw { message: res.error || '评分失败', code: res.code || '' };
      const rating = (res && res.rating) || {};
      const aggregate = (res && res.aggregate) || {};
      const deviceAgg = (res && res.deviceAggregate) || {};
      const mine = {
        rating: Number(rating.rating) || stars,
        comment: rating.comment !== undefined ? (rating.comment || '') : comment,
        updatedAt: Number(rating.updatedAt) || Date.now(),
      };
      this.saveMyRating(deviceId, skillKey, mine);
      const normalizedAgg = { average: aggregate.average === undefined ? null : aggregate.average, count: Number(aggregate.count) || 0 };
      const normalizedDev = { average: deviceAgg.average === undefined ? null : deviceAgg.average, count: Number(deviceAgg.count) || 0 };
      this.updateItem(skillKey, {
        rating: normalizedAgg,
        deviceRating: normalizedDev,
        myRating: mine,
        draftStars: mine.rating,
        draftComment: mine.comment,
        ratingCount: normalizedAgg.count,
        ratingAverage: normalizedAgg.count ? normalizedAgg.average : null,
        ratingText: normalizedAgg.count ? (normalizedAgg.average + ' 分 · ' + normalizedAgg.count + ' 人') : '暂无评分',
        deviceRatingCount: normalizedDev.count,
        deviceRatingAverage: normalizedDev.count ? normalizedDev.average : null,
        deviceRatingText: normalizedDev.count ? (normalizedDev.average + ' 分 · ' + normalizedDev.count + ' 人') : '本设备暂无评分',
      });
      wx.showToast({ title: rating.updated ? '评分已更新' : '评分已提交', icon: 'success' });
      this.setData({ ratingBusyKey: '' });
      await this.loadCatalog(true);
    } catch (err) {
      const code = (err && (err.code || (err.data && err.data.code))) || '';
      const msg = (err && (err.message || err.error)) || '评分失败';
      this.setData({
        ratingBusyKey: '',
        actionError: msg + (code ? ' [' + code + ']' : ''),
        lastFailedAction: { skillKey, action: 'rating' },
      });
      util.toastError({ message: msg });
    }
  },
});
