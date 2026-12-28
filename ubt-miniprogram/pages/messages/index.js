const api = require('../../utils/api');
const util = require('../../utils/util');
const role = require('../../utils/role');

const NOTIF_STATUS = {
  running: { text: '进行中', tone: 'danger' },
  connected: { text: '已接通', tone: 'copper' },
  ended: { text: '已结束', tone: 'jade' },
  cancelled: { text: '已取消', tone: 'muted' },
  failed: { text: '呼叫失败', tone: 'danger' },
  completed: { text: '已完成', tone: 'jade' },
};
const NOTIF_TRIGGER = {
  fall: '跌倒检测', voice: '语音呼救', button: '紧急按键', admin: '后台触发', test: '测试触发',
};
const NOTIF_MODE = { ai: 'AI 语音', human: '人工', emergency: '紧急' };

function maskContactNumber(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  const digits = s.replace(/\D/g, '');
  if (digits.length < 7) return '****';
  const last4 = digits.slice(-4);
  if (s.charAt(0) === '+') return '+' + digits.slice(0, 2) + '****' + last4;
  return digits.slice(0, 3) + '****' + last4;
}
function maskSensitiveText(input) {
  let s = String(input || '');
  s = s.replace(/\+?\d[\d\s-]{5,}\d/g, (m) => {
    const digits = m.replace(/\D/g, '');
    return digits.length >= 7 && digits.length <= 14 ? maskContactNumber(m) : m;
  });
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[邮箱]');
  return s;
}
function normalizeNotification(raw) {
  const it = raw || {};
  const p = (it.payload && typeof it.payload === 'object') ? it.payload : {};
  const status = String(p.status || '');
  const meta = NOTIF_STATUS[status] || { text: status || '状态未知', tone: 'muted' };
  const attempt = Number(p.attempt) || 0;
  const durationSec = Number(p.durationSec) || 0;
  return {
    id: it.id,
    type: it.type || '',
    typeText: it.type === 'emergency_call' ? '紧急呼叫' : (it.type || '通知'),
    title: maskSensitiveText(it.title || '紧急呼叫通知'),
    body: maskSensitiveText(it.body || ''),
    deviceName: it.deviceName || '',
    createdAt: Number(it.createdAt) || 0,
    timeText: it.createdAt ? util.fmtDate(it.createdAt) : '—',
    status,
    statusText: meta.text,
    statusTone: meta.tone,
    trigger: p.trigger || '',
    triggerText: NOTIF_TRIGGER[p.trigger] || p.trigger || '—',
    mode: p.mode || '',
    modeText: NOTIF_MODE[p.mode] || p.mode || '—',
    contactName: String(p.contactName || ''),
    contactNumber: maskContactNumber(p.contactNumber || ''),
    attempt,
    durationSec,
    durationText: durationSec > 0 ? durationSec + ' 秒' : '',
    summary: maskSensitiveText(p.summary || ''),
    reason: maskSensitiveText(p.reason || ''),
    read: it.read === true || !!it.readAt,
    readAt: it.readAt || null,
    expanded: false,
  };
}
function errorText(e, fallback) {
  const code = (e && (e.code || (e.data && e.data.code))) || '';
  return ((e && (e.message || e.error)) || fallback) + (code ? ' [' + code + ']' : '');
}

Page({
  data: {
    device: null,
    messages: [],
    text: '',
    loading: true,
    sending: false,
    recording: false,
    recordSeconds: 0,
    playing: 0,
    replyTo: null,
    voiceSub: '复刻后，文字留言会用您的语气说给家人听',
    voiceTag: '设置 ›',
    voiceTone: 'jade',
    isStaff: false,
    notifications: [],
    unreadCount: 0,
    notifLoading: true,
    notifError: '',
    notifBusyId: 0,
    notifReadAllBusy: false,
    notifExpandedId: 0,
    notifActionError: '',
    notifActionNotice: '',
    notifActionRetry: null,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    const isStaff = role.isStaffNow();
    try { wx.setNavigationBarTitle({ title: isStaff ? '消息通知' : '家人留言' }); } catch (e) { /* ignore */ }
    this.setData({ isStaff });
    this.recorder = wx.getRecorderManager();
    this.recorder.onStop((res) => this.onRecordStop(res));
    this.recorder.onError(() => { this.stopTimer(); this.setData({ recording: false }); util.toastError({ message: '录音失败，请检查麦克风权限' }); });
    this.loadNotifications();
    this.load();
  },
  onShow() {
    if (!api.getToken()) return;
    const isStaff = role.isStaffNow();
    try { wx.setNavigationBarTitle({ title: isStaff ? '消息通知' : '家人留言' }); } catch (e) { /* ignore */ }
    if (isStaff !== this.data.isStaff) this.setData({ isStaff });
    this.loadNotifications();
    this.load();
  },
  onHide() { this.stopTimer(); },
  onUnload() { this.stopTimer(); },
  async loadNotifications() {
    this.setData({ notifLoading: true, notifError: '' });
    try {
      const res = await api.notifications(50, false);
      if (res && res.ok === false) throw { message: res.error || '通知加载失败', code: res.code || '' };
      const expandedId = Number(this.data.notifExpandedId) || 0;
      const notifications = (Array.isArray(res && res.notifications) ? res.notifications : []).map((raw) => {
        const item = normalizeNotification(raw);
        if (expandedId && Number(item.id) === expandedId) item.expanded = true;
        return item;
      });
      const unreadCount = Number.isFinite(Number(res && res.unreadCount))
        ? Number(res.unreadCount)
        : notifications.filter((n) => !n.read).length;
      this.setData({ notifications, unreadCount, notifLoading: false, notifError: '' });
    } catch (e) {
      this.setData({ notifLoading: false, notifError: errorText(e, '通知加载失败') });
    }
  },
  refreshNotifications() {
    if (this.data.notifLoading) return;
    this.loadNotifications();
  },
  findNotification(id) {
    return (this.data.notifications || []).find((n) => Number(n.id) === Number(id)) || null;
  },
  openNotification(e) {
    const id = Number(e.currentTarget.dataset.id) || 0;
    const item = this.findNotification(id);
    if (!item) return;
    const willExpand = !item.expanded;
    const notifications = (this.data.notifications || []).map((n) => Object.assign({}, n, {
      expanded: willExpand && Number(n.id) === id,
    }));
    this.setData({ notifications, notifExpandedId: willExpand ? id : 0 });
    if (!item.read && Number(this.data.notifBusyId) !== id) {
      this.markNotificationRead(id);
    }
  },
  async markNotificationRead(id) {
    if (!id || this.data.notifBusyId) return;
    this.setData({ notifBusyId: id, notifActionError: '', notifActionNotice: '', notifActionRetry: null });
    try {
      const res = await api.readNotification(id);
      if (res && res.ok === false) throw { message: res.error || '标记已读失败', code: res.code || '' };
      const prev = this.findNotification(id);
      const fresh = res && res.notification ? normalizeNotification(res.notification) : null;
      const notifications = (this.data.notifications || []).map((n) => {
        if (Number(n.id) !== Number(id)) return n;
        const merged = fresh ? Object.assign({}, n, fresh) : Object.assign({}, n, { read: true, readAt: Date.now() });
        merged.expanded = n.expanded;
        return merged;
      });
      const unreadCount = Number.isFinite(Number(res && res.unreadCount))
        ? Number(res.unreadCount)
        : Math.max(0, Number(this.data.unreadCount || 0) - (prev && prev.read ? 0 : 1));
      this.setData({ notifications, unreadCount, notifBusyId: 0, notifActionError: '', notifActionRetry: null });
    } catch (e) {
      this.setData({
        notifBusyId: 0,
        notifActionError: '标记已读失败：' + errorText(e, '请稍后重试'),
        notifActionRetry: { action: 'read', id },
      });
      util.toastError({ message: errorText(e, '标记已读失败') });
    }
  },
  async markAllRead() {
    if (this.data.notifReadAllBusy) return;
    this.setData({ notifReadAllBusy: true, notifActionError: '', notifActionNotice: '', notifActionRetry: null });
    try {
      const res = await api.readAllNotifications();
      if (res && res.ok === false) throw { message: res.error || '全部已读失败', code: res.code || '' };
      const now = Date.now();
      const notifications = (this.data.notifications || []).map((n) => Object.assign({}, n, {
        read: true, readAt: n.readAt || now,
      }));
      const unreadCount = Number.isFinite(Number(res && res.unreadCount)) ? Number(res.unreadCount) : 0;
      this.setData({
        notifications, unreadCount, notifReadAllBusy: false,
        notifActionError: '', notifActionNotice: '已全部标为已读', notifActionRetry: null,
      });
    } catch (e) {
      this.setData({
        notifReadAllBusy: false,
        notifActionError: '全部已读失败：' + errorText(e, '请稍后重试'),
        notifActionRetry: { action: 'readAll' },
      });
      util.toastError({ message: errorText(e, '全部已读失败') });
    }
  },
  retryNotificationAction() {
    const retry = this.data.notifActionRetry;
    if (!retry) { this.refreshNotifications(); return; }
    if (retry.action === 'read') { this.markNotificationRead(retry.id); return; }
    if (retry.action === 'readAll') { this.markAllRead(); return; }
    this.refreshNotifications();
  },
  dismissNotificationAction() {
    this.setData({ notifActionError: '', notifActionNotice: '', notifActionRetry: null });
  },
  async load() {
    const isStaff = role.isStaffNow();
    this.setData({ isStaff, loading: true });
    try {
      const app = getApp();
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (!device) { this.setData({ loading: false, device: null, messages: [] }); return; }
      app.setDevice(device.id);
      if (isStaff) {
        this.setData({ device, messages: [], loading: false });
        return;
      }
      const [r, vr] = await Promise.all([
        api.familyMessages(device.id),
        api.familyVoice().catch(() => ({ voice: null })),
      ]);
      const messages = (r.messages || []).map((m) => Object.assign({}, m, {
        timeText: util.fmtDate(m.createdAt),
        statusText: m.status === 'played' ? '已播放' : '待播放',
        initial: (m.fromName || '家人').slice(0, 1),
      }));
      const voice = vr.voice || null;
      const voiceSub = !voice ? '复刻后，文字留言会用您的语气说给家人听'
        : voice.status === 'active' ? '已启用，文字留言会用您的语气'
          : voice.status === 'enrolling' ? '正在复刻，约 20–60 秒'
            : '复刻失败，可重新录制';
      const voiceTag = !voice ? '设置 ›' : voice.status === 'active' ? '已启用' : voice.status === 'enrolling' ? '复刻中' : '需重录';
      const voiceTone = voice && voice.status === 'failed' ? 'danger' : voice && voice.status === 'enrolling' ? 'copper' : 'jade';
      this.setData({ device, messages, voiceSub, voiceTag, voiceTone, loading: false });
    } catch (e) {
      this.setData({ loading: false });
      if (!isStaff) util.toastError(e);
    }
  },
  onText(e) { this.setData({ text: e.detail.value }); },
  async sendText() {
    const d = this.data.device;
    const text = String(this.data.text || '').trim();
    if (!d || !text) { wx.showToast({ title: '写一句想说的话', icon: 'none' }); return; }
    const payload = { text, playNow: true };
    if (this.data.replyTo) payload.parentId = this.data.replyTo.id;
    await this.send(payload);
  },
  async send(payload) {
    const d = this.data.device;
    if (!d || this.data.sending) return;
    this.setData({ sending: true });
    try {
      const r = await api.sendFamilyMessage(d.id, payload);
      if (!r.ok) throw new Error(r.error || '发送失败');
      if (r.voiceUsed === 'family') wx.showToast({ title: '已用你的声音转达', icon: 'success' });
      else if (r.delivered) wx.showToast({ title: '已让云班长转达', icon: 'success' });
      else wx.showToast({ title: r.deliveryError || '已保存，待机器人上线后播放', icon: 'none', duration: 2600 });
      this.setData({ text: '', replyTo: null });
      await this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ sending: false });
    }
  },
  toggleRecord() { if (this.data.recording) this.stopRecord(); else this.startRecord(); },
  startRecord() {
    if (this.data.recording || this.data.sending) return;
    wx.getSetting({
      success: (res) => {
        if (res.authSetting['scope.record'] === false) {
          wx.showModal({
            title: '需要麦克风权限',
            content: '请在设置中允许录音，录下的声音会由机器人播放给家人听。',
            confirmText: '去设置',
            success: (r) => { if (r.confirm) wx.openSetting(); },
          });
          return;
        }
        this.beginRecord();
      },
      fail: () => this.beginRecord(),
    });
  },
  beginRecord() {
    this.setData({ recording: true, recordSeconds: 0 });
    this.recordTimer = setInterval(() => {
      const s = this.data.recordSeconds + 1;
      if (s >= 60) { this.stopRecord(); return; }
      this.setData({ recordSeconds: s });
    }, 1000);
    this.recorder.start({ duration: 60000, sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 48000, format: 'mp3' });
  },
  stopRecord() {
    if (!this.data.recording) return;
    this.stopTimer();
    this.setData({ recording: false });
    this.recorder.stop();
  },
  stopTimer() { if (this.recordTimer) { clearInterval(this.recordTimer); this.recordTimer = null; } },
  onRecordStop(res) {
    const path = res && res.tempFilePath;
    if (!path) return;
    if ((res.duration || 0) < 800) { wx.showToast({ title: '录音太短了', icon: 'none' }); return; }
    wx.getFileSystemManager().readFile({
      filePath: path,
      encoding: 'base64',
      success: (r) => this.send({ audioBase64: r.data, audioFormat: 'mp3', text: this.data.text || '', playNow: true, parentId: this.data.replyTo ? this.data.replyTo.id : null }),
      fail: () => util.toastError({ message: '读取录音失败' }),
    });
  },
  replyTo(e) {
    const item = e.currentTarget.dataset.item;
    if (!item) return;
    this.setData({ replyTo: { id: item.id, name: item.fromName || '家人' } });
  },
  cancelReply() { this.setData({ replyTo: null }); },
  async play(e) {
    const d = this.data.device;
    const item = e.currentTarget.dataset.item;
    if (!d || !item || this.data.playing) return;
    this.setData({ playing: item.id });
    try {
      const r = await api.playFamilyMessage(d.id, item.id);
      if (!r.delivered) throw new Error(r.deliveryError || '机器人暂时不在线');
      wx.showToast({ title: r.voiceUsed === 'family' ? '正在用你的声音播放' : '正在播放', icon: 'success' });
      this.load();
    } catch (err) {
      util.toastError(err);
    } finally {
      this.setData({ playing: 0 });
    }
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  goVoice() { wx.navigateTo({ url: '/pages/voice/index' }); },
});
