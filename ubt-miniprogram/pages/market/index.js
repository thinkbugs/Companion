const api = require('../../utils/api');
const util = require('../../utils/util');

const ICON = { jade: 'drama', ink: 'medal', copper: 'music-4', sand: 'gift' };

function secText(ms) {
  const sec = Math.round((Number(ms) || 0) / 1000);
  if (!sec) return '';
  return Math.floor(sec / 60) + ':' + util.pad(sec % 60);
}

Page({
  data: {
    loading: true,
    device: null,
    devices: [],
    relation: '',
    relationText: '',
    orgLabel: '',
    packages: [],
    visible: [],
    scope: 'all',
    allCount: 0,
    claimedCount: 0,
    unclaimedCount: 0,
    canClaim: false,
    selected: null,
    detailVisible: false,
    claiming: false,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this._shown = false;
  },
  onShow() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    if (!this._shown) { this._shown = true; this.load(); return; }
    this.load();
  },
  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  },
  async load() {
    try {
      const app = getApp();
      let device = null;
      let devices = [];
      try {
        const list = await api.devices();
        devices = list.devices || [];
        app.setDevices(devices);
        device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
        if (device) app.setDevice(device.id);
      } catch (e) { /* ignore */ }
      if (!device) {
        this.setData({ loading: false, device: null, packages: [], visible: [], allCount: 0, claimedCount: 0, unclaimedCount: 0 });
        return;
      }
      const r = await api.marketPackages(device.id);
      const relation = (r.device && r.device.relation) || '';
      const canClaim = relation === 'owner' || relation === 'staff';
      const packages = (r.packages || []).map((p) => this.decorate(p, canClaim));
      const counts = this.counts(packages);
      this.setData(Object.assign({
        loading: false,
        device: r.device || device,
        devices,
        relation,
        relationText: util.relationLabel(relation),
        orgLabel: (r.device && r.device.orgName) || (packages.find((p) => p.orgName) || {}).orgName || '本站',
        canClaim,
        packages,
        scope: this.data.scope,
      }, counts));
      this.refreshVisible(packages, counts);
      if (this.data.detailVisible && this.data.selected) {
        const fresh = packages.find((p) => p.id === this.data.selected.id);
        if (fresh) this.setData({ selected: fresh });
      }
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  decorate(p, canClaim) {
    const items = (p.items || []).map((i) => Object.assign({}, i, {
      typeLabel: i.type === 'program' ? '节目' : '音频',
      durationText: secText(i.snapshot && i.snapshot.durationMs),
      icon: i.type === 'program' ? 'drama-jade' : 'volume-2-jade',
    }));
    const expired = !!p.licenseExpired;
    const claimed = !!p.claimed;
    const statusText = expired ? '授权已到期' : claimed ? '已领取' : '可领取';
    const statusTone = expired ? 'danger' : claimed ? 'jade' : 'copper';
    const licenseText = p.licenseExpiresAt
      ? (expired ? `授权已于 ${p.licenseExpiresAt} 到期` : `授权至 ${p.licenseExpiresAt}`)
      : '长期授权';
    return Object.assign({}, p, {
      items,
      itemCount: p.itemCount || items.length,
      claimed,
      expired,
      statusText,
      statusTone,
      licenseText,
      orgLabel: p.orgName || '全平台',
      free: !p.priceCents,
      claimable: canClaim && !claimed && !expired,
      cover: ['jade', 'ink', 'copper', 'sand'].includes(p.cover) ? p.cover : 'jade',
      icon: ICON[p.cover] || 'drama',
      itemNames: items.map((i) => i.name).filter(Boolean).slice(0, 2).join(' · '),
    });
  },
  counts(packages) {
    const all = packages || [];
    const claimed = all.filter((p) => p.claimed).length;
    const unclaimed = all.filter((p) => !p.claimed && !p.expired).length;
    return { allCount: all.length, claimedCount: claimed, unclaimedCount: unclaimed };
  },
  refreshVisible(packages, counts) {
    const list = packages || this.data.packages || [];
    const scope = this.data.scope;
    const visible = scope === 'claimed' ? list.filter((p) => p.claimed)
      : scope === 'unclaimed' ? list.filter((p) => !p.claimed && !p.expired) : list;
    const c = counts || this.counts(list);
    this.setData(Object.assign({ visible, packages: list }, c));
  },
  pickScope(e) {
    const scope = e.currentTarget.dataset.scope || 'all';
    this.setData({ scope });
    this.refreshVisible(this.data.packages);
  },
  refresh() { this.load(); },
  openDetail(e) {
    const item = e.currentTarget.dataset.item;
    if (!item) return;
    this.setData({ selected: item, detailVisible: true });
  },
  closeDetail() { this.setData({ detailVisible: false }); },
  noop() {},
  chooseDevice() {
    const list = this.data.devices || [];
    if (list.length < 2) return;
    wx.showActionSheet({
      itemList: list.map((d) => `${d.name} · ${util.relationLabel(d.relation)}`),
      success: (r) => {
        const d = list[r.tapIndex];
        if (!d) return;
        getApp().setDevice(d.id);
        this.load();
      },
    });
  },
  async claim() {
    const p = this.data.selected;
    const d = this.data.device;
    if (!p || !d || this.data.claiming) return;
    if (!this.data.canClaim) { wx.showToast({ title: '仅设备主人或服务站员工可领取', icon: 'none' }); return; }
    if (p.claimed) { this.goShows(); return; }
    if (p.expired) { wx.showToast({ title: '该授权已到期，请联系服务站', icon: 'none' }); return; }
    this.setData({ claiming: true });
    try {
      await api.claimMarketPackage(p.id, d.id);
      wx.showToast({ title: '已领取授权', icon: 'success' });
      await this.load();
      const fresh = this.data.packages.find((x) => x.id === p.id);
      if (fresh) this.setData({ selected: fresh });
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ claiming: false });
    }
  },
  goShows() {
    this.setData({ detailVisible: false });
    wx.switchTab({ url: '/pages/shows/index' });
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
});
