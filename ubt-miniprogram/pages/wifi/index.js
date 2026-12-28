const api = require('../../utils/api');
const util = require('../../utils/util');
const qrcode = require('../../utils/qrcode');
const wifiQr = require('../../utils/wifi-qr');

const SECURITY_OPTIONS = [
  { value: 'auto', label: '自动判断' },
  { value: 'WPA', label: 'WPA' },
  { value: 'WPA2', label: 'WPA2' },
  { value: 'WPA3', label: 'WPA3' },
  { value: 'WEP', label: 'WEP' },
  { value: 'open', label: '开放（无密码）' },
];
const SECURITY_LABELS = SECURITY_OPTIONS.map((s) => s.label);
const STATE_MAP = {
  connected: { text: '已连接', tone: 'jade' },
  up: { text: '已连接', tone: 'jade' },
  online: { text: '已连接', tone: 'jade' },
  live: { text: '已连接', tone: 'jade' },
  connecting: { text: '连接中', tone: 'copper' },
  associating: { text: '连接中', tone: 'copper' },
  disconnected: { text: '未连接', tone: 'muted' },
  down: { text: '未连接', tone: 'muted' },
  offline: { text: '未连接', tone: 'muted' },
  failed: { text: '连接失败', tone: 'danger' },
  error: { text: '连接失败', tone: 'danger' },
};
const RELATION_TEXT = { owner: '主人', family: '家人', staff: '服务站顾问', visitor: '访客' };

function pick() {
  for (let i = 0; i < arguments.length; i += 1) {
    const v = arguments[i];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}
function two(n) { return String(n).padStart(2, '0'); }
function remainText(sec) {
  const s = Math.max(0, Number(sec) || 0);
  return two(Math.floor(s / 60)) + ':' + two(s % 60);
}
function clockText(ts) {
  const d = ts ? new Date(Number(ts) < 1e12 ? Number(ts) * 1000 : Number(ts)) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
function signalInfo(raw) {
  let n = null;
  if (typeof raw === 'number') n = raw;
  else if (typeof raw === 'string' && raw !== '' && !Number.isNaN(Number(raw))) n = Number(raw);
  if (n === null) return { text: raw ? String(raw) : '—', pct: 0, quality: '' };
  let pct = 0;
  let text = '';
  if (n < 0) {
    pct = Math.max(0, Math.min(100, Math.round((n + 90) / 60 * 100)));
    text = n + ' dBm';
  } else {
    pct = Math.max(0, Math.min(100, Math.round(n)));
    text = n + '%';
  }
  const quality = pct >= 75 ? '很强' : pct >= 50 ? '良好' : pct >= 25 ? '一般' : '较弱';
  return { text, pct, quality };
}
function mapSecurity(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s || s === 'none' || s.indexOf('open') >= 0) return 'open';
  if (s.indexOf('wep') >= 0) return 'WEP';
  if (s.indexOf('wpa3') >= 0 || s.indexOf('sae') >= 0) return 'WPA3';
  if (s.indexOf('wpa2') >= 0 || s.indexOf('wapi') >= 0) return 'WPA2';
  if (s.indexOf('wpa') >= 0) return 'WPA';
  return 'auto';
}
function securityLabelOf(value) {
  const opt = SECURITY_OPTIONS.find((s) => s.value === value);
  return opt ? opt.label : '自动判断';
}
function errorText(e, fallback) {
  const code = (e && (e.code || (e.data && e.data.code))) || '';
  return ((e && (e.message || e.error)) || fallback) + (code ? ' [' + code + ']' : '');
}

Page({
  data: {
    devices: [],
    deviceNames: [],
    deviceIndex: 0,
    device: null,
    deviceId: 0,
    relation: '',
    relationLabel: '',
    canManage: false,
    forbidden: false,
    forbiddenText: '',
    loading: true,

    statusLoading: true,
    statusError: '',
    statusInfo: null,
    statusHasNetwork: false,
    companionReachable: true,
    onlineDisabled: false,

    scanning: false,
    scanError: '',
    scanned: false,
    networks: [],
    scanNotice: '',

    ssid: '',
    password: '',
    showPassword: false,
    securityOptions: SECURITY_OPTIONS,
    securityLabels: SECURITY_LABELS,
    securityIndex: 0,
    selectedSsid: '',

    connecting: false,
    connectStepText: '',
    connectError: '',
    connectNotice: '',
    connectUnknown: false,

    forgetting: false,
    forgetError: '',
    forgetRetrySsid: '',

    qrVisible: false,
    qrMatrix: [],
    qrSize: 0,
    qrVersion: 0,
    qrRemain: 120,
    qrRemainText: '02:00',
    qrError: '',
    qrExpiredNotice: '',
    qrChecking: false,
    qrSecurityText: '',
    qrSsidText: '',
  },
  onLoad(options) {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this._didInit = false;
    this._qrPayload = '';
    this.optionDeviceId = Number(options && options.deviceId) || 0;
    this.loadDevices();
  },
  onShow() {
    if (!api.getToken()) return;
    if (this._didInit && this.data.canManage && !this.data.forbidden && !this.data.statusLoading) {
      this.loadStatus(true);
    }
  },
  onHide() {
    this.clearQr(true);
    this.stopUnknownPoll();
  },
  onUnload() {
    this.clearQr(true);
    this.stopUnknownPoll();
    this.stopQrTimer();
  },
  onPullDownRefresh() {
    this.loadStatus(false).then(() => wx.stopPullDownRefresh());
  },
  isAllowedRelation(rel) {
    return rel === 'owner' || rel === 'staff';
  },
  goHome() { wx.reLaunch({ url: '/pages/home/index' }); },
  goControl() { wx.switchTab({ url: '/pages/control/index' }); },
  async loadDevices() {
    try {
      const app = getApp();
      const res = await api.devices();
      const devices = res.devices || [];
      app.setDevices(devices);
      const wantId = this.optionDeviceId || app.globalData.deviceId || (devices[0] && devices[0].id) || 0;
      let idx = devices.findIndex((d) => Number(d.id) === Number(wantId));
      if (idx < 0) idx = 0;
      const device = devices[idx] || null;
      if (!device) {
        this.setData({ devices, deviceNames: [], deviceIndex: 0, device: null, deviceId: 0, loading: false, statusLoading: false });
        return;
      }
      app.setDevice(device.id);
      const relation = device.relation || '';
      const canManage = this.isAllowedRelation(relation);
      this.setData({
        devices,
        deviceNames: devices.map((d) => d.name || ('设备 ' + d.id)),
        deviceIndex: idx,
        device,
        deviceId: device.id,
        relation,
        relationLabel: RELATION_TEXT[relation] || relation || '未知',
        canManage,
        forbidden: !canManage,
        forbiddenText: canManage ? '' : '仅设备主人或同服务站顾问可配置 WiFi 网络；当前为' + (RELATION_TEXT[relation] || relation || '只读') + '权限。',
        loading: false,
        statusLoading: canManage,
      });
      this._didInit = true;
      if (canManage) await this.loadStatus(false);
      else this.setData({ statusLoading: false });
    } catch (e) {
      this.setData({ loading: false, statusLoading: false });
      util.toastError(e);
    }
  },
  async pickDevice(e) {
    const idx = Number(e.detail.value) || 0;
    const device = this.data.devices[idx];
    if (!device) return;
    try { getApp().setDevice(device.id); } catch (err) { /* ignore */ }
    this.stopUnknownPoll();
    this.clearQr(true);
    const relation = device.relation || '';
    const canManage = this.isAllowedRelation(relation);
    this.setData({
      deviceIndex: idx,
      device,
      deviceId: device.id,
      relation,
      relationLabel: RELATION_TEXT[relation] || relation || '未知',
      canManage,
      forbidden: !canManage,
      forbiddenText: canManage ? '' : '仅设备主人或同服务站顾问可配置 WiFi 网络；当前为' + (RELATION_TEXT[relation] || relation || '只读') + '权限。',
      statusInfo: null,
      statusHasNetwork: false,
      statusError: '',
      companionReachable: true,
      onlineDisabled: false,
      scanning: false,
      scanError: '',
      scanned: false,
      networks: [],
      scanNotice: '',
      ssid: '',
      password: '',
      selectedSsid: '',
      securityIndex: 0,
      connecting: false,
      connectError: '',
      connectNotice: '',
      connectUnknown: false,
      forgetting: false,
      forgetError: '',
      forgetRetrySsid: '',
      qrError: '',
      qrExpiredNotice: '',
    });
    if (canManage) await this.loadStatus(false);
    else this.setData({ statusLoading: false });
  },
  handlePermission(e) {
    const status = Number(e && e.status) || 0;
    const code = (e && (e.code || (e.data && e.data.code))) || '';
    if (status === 403 || code === 'wifi_permission_denied') {
      this.setData({
        forbidden: true,
        canManage: false,
        forbiddenText: ((e && (e.message || e.error)) || '无权限配置该设备的 WiFi 网络') + (code ? ' [' + code + ']' : ''),
        statusLoading: false,
        scanning: false,
        connecting: false,
        forgetting: false,
      });
      this.clearQr(true);
      this.stopUnknownPoll();
      return true;
    }
    return false;
  },
  normalizeStatus(res) {
    const wrapper = res || {};
    const raw = wrapper.wifi || wrapper.network || wrapper.current || wrapper.status || wrapper;
    const rawObj = (raw && typeof raw === 'object') ? raw : {};
    const companionReachable = wrapper.companionReachable !== undefined
      ? !!wrapper.companionReachable
      : (rawObj.companionReachable !== undefined ? !!rawObj.companionReachable : true);
    const sourceRaw = String(pick(wrapper.source, wrapper.dataSource, rawObj.source, rawObj.dataSource, '') || '').toLowerCase();
    let sourceText = '实时';
    if (companionReachable === false || wrapper.live === false || wrapper.available === false
      || sourceRaw.indexOf('reported') >= 0 || sourceRaw.indexOf('cache') >= 0 || sourceRaw.indexOf('report') >= 0) {
      sourceText = '最近上报';
    }
    const ssid = String(pick(rawObj.ssid, rawObj.SSID, rawObj.currentSsid, rawObj.networkName, wrapper.ssid, '') || '');
    const ip = String(pick(rawObj.ip, rawObj.ipAddress, rawObj.ipv4, rawObj.address, wrapper.ip, '') || '');
    const signalRaw = pick(rawObj.signal, rawObj.signalStrength, rawObj.rssi, rawObj.signalLevel, wrapper.signal, null);
    const sig = signalInfo(signalRaw);
    const connectedRaw = pick(rawObj.connected, wrapper.connected, null);
    const stateRaw = String(pick(rawObj.state, rawObj.status, rawObj.connectionState, rawObj.wifiState, wrapper.state, '') || '');
    const stateKey = stateRaw.toLowerCase();
    let state = STATE_MAP[stateKey] || null;
    if (!state) state = (connectedRaw === true || (!stateRaw && !!ssid)) ? { text: '已连接', tone: 'jade' } : { text: stateRaw || '未连接', tone: 'muted' };
    if (connectedRaw === false && !stateRaw) state = { text: '未连接', tone: 'muted' };
    const updatedRaw = pick(wrapper.updatedAt, wrapper.reportedAt, wrapper.cachedAt, wrapper.ts, rawObj.updatedAt, rawObj.reportedAt, rawObj.ts, null);
    const securityRaw = pick(rawObj.security, rawObj.auth, rawObj.capabilities, wrapper.security, '');
    return {
      companionReachable,
      sourceText,
      ssid,
      ip,
      signalText: sig.text,
      signalPct: sig.pct,
      signalQuality: sig.quality,
      connected: connectedRaw === true || state.tone === 'jade',
      stateText: state.text,
      stateTone: state.tone,
      security: mapSecurity(securityRaw),
      updatedText: updatedRaw ? clockText(updatedRaw) : '',
      hasNetwork: !!(ssid || connectedRaw === true),
    };
  },
  applyStatusInfo(info) {
    const nextSsid = (!this.data.ssid && info.ssid) ? info.ssid : this.data.ssid;
    this.setData({
      statusInfo: info,
      statusHasNetwork: info.hasNetwork,
      companionReachable: info.companionReachable,
      onlineDisabled: info.companionReachable === false,
      statusLoading: false,
      statusError: '',
      ssid: nextSsid,
    });
  },
  async loadStatus(silent) {
    const id = this.data.deviceId;
    if (!id || !this.data.canManage) return null;
    if (!silent) this.setData({ statusLoading: true, statusError: '' });
    try {
      const res = await api.wifiStatus(id);
      if (res && res.ok === false) throw { message: res.error || 'WiFi 状态读取失败', code: res.code || '' };
      const info = this.normalizeStatus(res);
      if (this.data.deviceId !== id || !this.data.canManage || this.data.forbidden) return null;
      this.applyStatusInfo(info);
      return info;
    } catch (e) {
      if (this.handlePermission(e)) return null;
      const msg = errorText(e, 'WiFi 状态读取失败');
      this.setData({ statusLoading: false, statusError: msg });
      return null;
    }
  },
  refreshStatus() {
    if (this.data.statusLoading) return;
    this.loadStatus(false);
  },
  useCurrentSsid() {
    const info = this.data.statusInfo;
    if (!info || !info.ssid) return;
    this.setData({ ssid: info.ssid, connectError: '', qrError: '' });
    if (info.security && info.security !== 'auto') {
      const idx = SECURITY_OPTIONS.findIndex((s) => s.value === info.security);
      if (idx >= 0) this.setData({ securityIndex: idx });
    }
  },
  onSsid(e) {
    this.setData({ ssid: e.detail.value || '', selectedSsid: '', connectError: '', qrError: '', qrExpiredNotice: '' });
  },
  onPassword(e) {
    this.setData({ password: e.detail.value || '', connectError: '', qrError: '', qrExpiredNotice: '' });
  },
  togglePassword() { this.setData({ showPassword: !this.data.showPassword }); },
  onSecurity(e) {
    this.setData({ securityIndex: Number(e.detail.value) || 0, connectError: '', qrError: '' });
  },
  securityValue() {
    const opt = SECURITY_OPTIONS[Number(this.data.securityIndex) || 0];
    return opt ? opt.value : 'auto';
  },
  async scanWifi() {
    if (!this.data.canManage || this.data.scanning) return;
    if (this.data.onlineDisabled) {
      this.setData({ scanError: '机器人当前不可直连，无法扫描附近网络，请使用下方无屏扫码配网' });
      return;
    }
    const id = this.data.deviceId;
    this.setData({ scanning: true, scanError: '', scanNotice: '' });
    try {
      const res = await api.wifiScan(id);
      if (res && res.ok === false) throw { message: res.error || '扫描附近 WiFi 失败', code: res.code || '' };
      const rawList = Array.isArray(res && res.networks) ? res.networks
        : (Array.isArray(res && res.list) ? res.list : (Array.isArray(res && res.ssids) ? res.ssids : []));
      const seen = {};
      const networks = [];
      rawList.forEach((n, idx) => {
        if (!n) return;
        const ssid = String(pick(n.ssid, n.SSID, n.name, '') || '');
        if (!ssid || seen[ssid]) return;
        seen[ssid] = true;
        const sig = signalInfo(pick(n.signal, n.rssi, n.signalStrength, n.level, null));
        const secVal = mapSecurity(pick(n.security, n.auth, n.capabilities, n.secured ? 'WPA' : 'open', 'open'));
        networks.push({
          key: ssid + '-' + idx,
          ssid,
          securityValue: secVal,
          securityLabel: securityLabelOf(secVal),
          secured: secVal !== 'open',
          signalText: sig.text,
          signalPct: sig.pct,
          signalQuality: sig.quality,
        });
      });
      networks.sort((a, b) => (b.signalPct || 0) - (a.signalPct || 0));
      this.setData({ networks, scanned: true, scanning: false, scanError: '', scanNotice: networks.length ? '' : '未扫描到附近 WiFi，可手动输入名称' });
    } catch (e) {
      if (this.handlePermission(e)) return;
      this.setData({ scanning: false, scanError: errorText(e, '扫描附近 WiFi 失败') });
      util.toastError({ message: errorText(e, '扫描附近 WiFi 失败') });
    }
  },
  pickNetwork(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const net = (this.data.networks || [])[idx];
    if (!net) return;
    const secIdx = SECURITY_OPTIONS.findIndex((s) => s.value === net.securityValue);
    this.setData({
      ssid: net.ssid,
      selectedSsid: net.ssid,
      securityIndex: secIdx >= 0 ? secIdx : 0,
      connectError: '',
      qrError: '',
      qrExpiredNotice: '',
    });
  },
  stopUnknownPoll() {
    if (this.unknownTimer) { clearTimeout(this.unknownTimer); this.unknownTimer = null; }
    this.unknownPolling = false;
  },
  startUnknownPoll(targetSsid) {
    this.stopUnknownPoll();
    this.unknownTargetSsid = targetSsid;
    this.unknownPollCount = 0;
    this.unknownPolling = true;
    const deviceId = this.data.deviceId;
    this.setData({
      connecting: false,
      connectStepText: '',
      password: '',
      connectUnknown: true,
      connectError: '',
      connectNotice: '连接结果未知，正在查询机器人状态…（1/8）',
    });
    const tick = async () => {
      if (!this.unknownPolling || this.data.deviceId !== deviceId || this.data.forbidden) return;
      this.unknownPollCount += 1;
      try {
        const res = await api.wifiStatus(deviceId);
        if (res && res.ok === false) throw { message: res.error || '状态读取失败', code: res.code || '' };
        const info = this.normalizeStatus(res);
        const target = this.unknownTargetSsid || '';
        const matched = info.connected && (!target || !info.ssid || info.ssid === target);
        if (matched) {
          this.stopUnknownPoll();
          this.applyStatusInfo(info);
          this.clearQr(true);
          this.setData({
            connectUnknown: false,
            connectError: '',
            connectNotice: '已连接：' + (info.ssid || target),
            password: '',
          });
          wx.showToast({ title: '已连接', icon: 'success' });
          return;
        }
      } catch (e) {
        if (this.handlePermission(e)) { this.stopUnknownPoll(); return; }
      }
      if (this.unknownPollCount >= 8) {
        this.stopUnknownPoll();
        this.setData({
          connectUnknown: false,
          connectError: '连接结果未知，请稍后点击“刷新状态”确认',
        });
        return;
      }
      this.setData({ connectNotice: '连接结果未知，正在查询机器人状态…（' + (this.unknownPollCount + 1) + '/8）' });
      this.unknownTimer = setTimeout(tick, 2000);
    };
    this.unknownTimer = setTimeout(tick, 1200);
  },
  async connectWifi() {
    if (!this.data.canManage || this.data.connecting) return;
    if (this.data.forbidden) return;
    if (this.data.onlineDisabled) {
      this.setData({ connectError: '机器人当前不可直连，请使用下方无屏扫码配网' });
      return;
    }
    const ssid = String(this.data.ssid || '').trim();
    if (!ssid) {
      this.setData({ connectError: '请输入 WiFi 名称（SSID）' });
      wx.showToast({ title: '请输入 WiFi 名称', icon: 'none' });
      return;
    }
    const security = this.securityValue();
    const password = String(this.data.password || '');
    if (['WPA', 'WPA2', 'WPA3', 'WEP'].indexOf(security) >= 0 && !password) {
      this.setData({ connectError: '请输入 WiFi 密码' });
      wx.showToast({ title: '请输入 WiFi 密码', icon: 'none' });
      return;
    }
    const payload = { ssid, security, hidden: false };
    if (security !== 'open' && password) payload.password = password;
    const deviceId = this.data.deviceId;
    this.stopUnknownPoll();
    this.clearQr(true);
    this.setData({
      connecting: true,
      connectStepText: '正在连接…',
      connectError: '',
      connectNotice: '',
      connectUnknown: false,
    });
    try {
      const res = await api.wifiConnect(deviceId, payload);
      if (res && res.code === 'wifi_result_unknown') {
        throw { code: 'wifi_result_unknown', message: res.error || '连接结果未知' };
      }
      if (res && res.ok === false) throw { message: res.error || '连接失败', code: res.code || '' };
      this.setData({
        connecting: false,
        connectStepText: '',
        password: '',
        connectUnknown: false,
        connectNotice: '已连接：' + ssid + '（已刷新状态）',
      });
      wx.showToast({ title: '已连接', icon: 'success' });
      this.clearQr(true);
      await this.loadStatus(true);
    } catch (e) {
      if (this.handlePermission(e)) return;
      const code = (e && (e.code || (e.data && e.data.code))) || '';
      if (code === 'wifi_result_unknown') {
        this.startUnknownPoll(ssid);
        return;
      }
      const msg = errorText(e, '连接失败');
      this.setData({ connecting: false, connectStepText: '', password: '', connectError: msg });
      util.toastError({ message: msg });
    } finally {
      if (!this.unknownPolling) this.setData({ connecting: false, connectStepText: '', password: '' });
    }
  },
  forgetCurrentNetwork() {
    const info = this.data.statusInfo;
    if (!info || !info.ssid || this.data.forgetting) return;
    const ssid = info.ssid;
    wx.showModal({
      title: '忘记此网络',
      content: '将让机器人忘记「' + ssid + '」并断开当前连接，之后需要重新配网。确定继续？',
      confirmText: '忘记',
      confirmColor: '#a8423a',
      success: (r) => { if (r.confirm) this.doForget(ssid); },
    });
  },
  async doForget(ssid) {
    if (!ssid || this.data.forgetting) return;
    const id = this.data.deviceId;
    this.setData({ forgetting: true, forgetError: '', forgetRetrySsid: '' });
    try {
      const res = await api.wifiForget(id, { ssid });
      if (res && res.ok === false) throw { message: res.error || '忘记网络失败', code: res.code || '' };
      this.clearQr(true);
      this.setData({ forgetting: false, forgetError: '', connectNotice: '已忘记网络：' + ssid, connectError: '' });
      wx.showToast({ title: '已忘记网络', icon: 'success' });
      await this.loadStatus(true);
    } catch (e) {
      if (this.handlePermission(e)) return;
      const msg = errorText(e, '忘记网络失败');
      this.setData({ forgetting: false, forgetError: '忘记网络失败：' + msg, forgetRetrySsid: ssid });
      util.toastError({ message: msg });
    }
  },
  retryForget() {
    if (this.data.forgetRetrySsid) this.doForget(this.data.forgetRetrySsid);
  },
  // ---------- 无屏扫码配网（纯本地 QR，不上传密码） ----------
  stopQrTimer() {
    if (this.qrTimer) { clearInterval(this.qrTimer); this.qrTimer = null; }
  },
  startQrTimer() {
    this.stopQrTimer();
    if (!this._qrExpireAt) this._qrExpireAt = Date.now() + 120000;
    const tick = () => {
      const remain = Math.max(0, Math.ceil((this._qrExpireAt - Date.now()) / 1000));
      if (remain <= 0) {
        this.stopQrTimer();
        this._qrExpireAt = 0;
        this.clearQr(true);
        this.setData({ qrExpiredNotice: '二维码已过期（2 分钟），请重新生成', qrError: '' });
        return;
      }
      this.setData({ qrRemain: remain, qrRemainText: remainText(remain) });
    };
    tick();
    this.qrTimer = setInterval(tick, 1000);
  },
  clearQr(clearPassword) {
    this.stopQrTimer();
    this._qrPayload = '';
    this._qrExpireAt = 0;
    const patch = { qrVisible: false, qrMatrix: [], qrSize: 0, qrVersion: 0, qrSsidText: '', qrSecurityText: '' };
    if (clearPassword) patch.password = '';
    this.setData(patch);
  },
  closeQr() {
    this.clearQr(true);
    this.setData({ qrError: '', qrExpiredNotice: '' });
  },
  generateQr() {
    if (!this.data.canManage || this.data.forbidden) return;
    const ssid = String(this.data.ssid || '').trim();
    const password = String(this.data.password || '');
    const security = this.securityValue();
    if (!ssid) {
      this.setData({ qrError: '请先输入或选择 WiFi 名称（SSID）', qrExpiredNotice: '' });
      wx.showToast({ title: '请输入 WiFi 名称', icon: 'none' });
      return;
    }
    if (['WPA', 'WPA2', 'WPA3', 'WEP'].indexOf(security) >= 0 && !password) {
      this.setData({ qrError: '请输入 WiFi 密码后再生成二维码', qrExpiredNotice: '' });
      wx.showToast({ title: '请输入 WiFi 密码', icon: 'none' });
      return;
    }
    let qrSecurity = security;
    if (security === 'open') qrSecurity = 'nopass';
    else if (security === 'auto' && !password) qrSecurity = 'nopass';
    try {
      const payload = wifiQr.buildWifiQrPayload({ ssid, password, security: qrSecurity, hidden: false });
      const enc = qrcode.encode(payload);
      this._qrPayload = payload;
      this._qrExpireAt = Date.now() + 120000;
      this.stopQrTimer();
      this.setData({
        qrError: '',
        qrExpiredNotice: '',
        qrVisible: true,
        qrMatrix: enc.modules,
        qrSize: enc.size,
        qrVersion: enc.version,
        qrRemain: 120,
        qrRemainText: '02:00',
        qrSsidText: ssid,
        qrSecurityText: securityLabelOf(security),
      }, () => {
        this.drawQrCanvas(enc.modules);
        this.startQrTimer();
      });
    } catch (e) {
      this._qrPayload = '';
      this.setData({
        qrVisible: false,
        qrMatrix: [],
        qrSize: 0,
        qrError: (e && e.message) || '生成二维码失败',
        qrExpiredNotice: '',
      });
      util.toastError({ message: (e && e.message) || '生成二维码失败' });
    }
  },
  drawQrCanvas(matrix, attempt) {
    const tries = Number(attempt) || 0;
    if (!matrix || !matrix.length) return;
    const query = wx.createSelectorQuery().in(this);
    query.select('#wifi-qr-canvas').fields({ node: true, size: true }).exec((res) => {
      const item = res && res[0];
      if (!item || !item.node) {
        if (tries < 3) { setTimeout(() => this.drawQrCanvas(matrix, tries + 1), 160); return; }
        this.setData({ qrError: '二维码画布初始化失败，请重试' });
        return;
      }
      try {
        const canvas = item.node;
        const ctx = canvas.getContext('2d');
        let dpr = 2;
        try {
          const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
          dpr = Number(win && win.pixelRatio) || 2;
        } catch (e) { dpr = 2; }
        const side = Math.min(Number(item.width) || 240, Number(item.height) || 240) || 240;
        canvas.width = Math.round(side * dpr);
        canvas.height = Math.round(side * dpr);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.scale(dpr, dpr);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, side, side);
        const n = matrix.length;
        const quiet = 3;
        const total = n + quiet * 2;
        const cell = side / total;
        ctx.fillStyle = '#12241f';
        for (let r = 0; r < n; r += 1) {
          for (let c = 0; c < n; c += 1) {
            if (!matrix[r][c]) continue;
            const x = Math.round((c + quiet) * cell);
            const y = Math.round((r + quiet) * cell);
            const x2 = Math.round((c + quiet + 1) * cell);
            const y2 = Math.round((r + quiet + 1) * cell);
            ctx.fillRect(x, y, Math.max(1, x2 - x), Math.max(1, y2 - y));
          }
        }
      } catch (e) {
        this.setData({ qrError: '二维码绘制失败，请重试' });
      }
    });
  },
  async qrCheckConnected() {
    if (this.data.qrChecking) return;
    const target = this.data.ssid || this.data.qrSsidText || '';
    this.setData({ qrChecking: true, qrExpiredNotice: '' });
    try {
      const info = await this.loadStatus(true);
      if (info && info.connected && (!target || !info.ssid || info.ssid === target)) {
        this.clearQr(true);
        this.setData({ connectNotice: '已连接：' + (info.ssid || target), connectError: '' });
        wx.showToast({ title: '已连接', icon: 'success' });
      } else if (info && info.connected && target && info.ssid && info.ssid !== target) {
        wx.showToast({ title: '当前连接的是其他网络', icon: 'none' });
      } else {
        wx.showToast({ title: '尚未检测到连接，请稍候重试', icon: 'none' });
      }
    } finally {
      this.setData({ qrChecking: false });
    }
  },
  noop() {},
});
