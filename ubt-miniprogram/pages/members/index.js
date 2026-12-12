const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    members: [],
    codes: [],
    relation: 'family',
    relations: [
      { key: 'family', label: '家人' },
      { key: 'visitor', label: '临时访客' },
    ],
    ttl: 60,
    ttls: [
      { value: 30, label: '30 分钟' },
      { value: 60, label: '60 分钟' },
      { value: 120, label: '120 分钟' },
    ],
    relationLabel: '家人',
    ttlLabel: '60 分钟',
    note: '',
    loading: true,
    creating: false,
    denied: false,
    modal: null,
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
      await this.loadMembers();
      this.setData({ loading: false });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  async loadMembers() {
    const d = this.data.device;
    if (!d) return;
    try {
      const r = await api.members(d.id);
      const members = (r.members || []).map((m) => Object.assign({}, m, {
        relationLabel: util.relationLabel(m.relation),
        expiryText: m.expiresAt ? '有效至 ' + util.fmtDate(m.expiresAt) : '长期有效',
      }));
      const codes = (r.codes || []).map((c) => Object.assign({}, c, {
        relationLabel: util.relationLabel(c.relation),
        expiryText: util.fmtDate(c.expiresAt),
      }));
      this.setData({ members, codes, denied: false });
    } catch (e) {
      this.setData({ denied: e.status === 403 });
    }
  },
  pickRelation(e) { const r = this.data.relations[Number(e.detail.value)]; this.setData({ relation: r.key, relationLabel: r.label }); },
  pickTtl(e) { const t = this.data.ttls[Number(e.detail.value)]; this.setData({ ttl: t.value, ttlLabel: t.label }); },
  onNote(e) { this.setData({ note: e.detail.value }); },
  async create() {
    const d = this.data.device;
    if (!d) return;
    this.setData({ creating: true });
    try {
      const r = await api.createMemberCode(d.id, {
        relation: this.data.relation,
        ttlSeconds: this.data.relation === 'visitor' ? this.data.ttl * 60 : 600,
        note: this.data.note,
      });
      const code = r.code;
      this.setData({
        modal: {
          code: code.code,
          relationLabel: util.relationLabel(code.relation),
          expiryText: util.fmtDate(code.expiresAt),
        },
      });
      this.setData({ note: '' });
      this.loadMembers();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ creating: false });
    }
  },
  copyCode() {
    if (!this.data.modal) return;
    wx.setClipboardData({ data: this.data.modal.code });
  },
  closeModal() { this.setData({ modal: null }); },
  noop() {},
  remove(e) {
    const userId = e.currentTarget.dataset.id;
    const nickname = e.currentTarget.dataset.name;
    const d = this.data.device;
    wx.showModal({
      title: '移除成员',
      content: '移除后“' + nickname + '”将不能再控制该设备。',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await api.removeMember(d.id, userId);
          wx.showToast({ title: '已移除', icon: 'success' });
          this.loadMembers();
        } catch (err) { util.toastError(err); }
      },
    });
  },
});
