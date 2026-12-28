const api = require('../../../utils/api');
const util = require('../../../utils/util');
const jutil = require('../../../utils/jobs-util');
const mock = require('../../../utils/jobs-mock');
const role = require('../../../utils/role');

const DAY_OPTIONS = ['每天', '工作日', '周末'];
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const JOB_SHORT = { receptionist: '前台', inspector: '巡检', guide: '导览', meeting: '会议' };
function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function dateKeyOf(ts) {
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function hhmmOf(ts) {
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '';
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function parseDateKey(key) {
  const parts = String(key || '').split('-');
  return new Date(Number(parts[0]) || 1970, (Number(parts[1]) || 1) - 1, Number(parts[2]) || 1);
}

Page({
  goHome() { wx.reLaunch({ url: '/pages/home/index' }); },
  data: {
    loading: true,
    error: '',
    demo: false,
    shifts: [],
    jobs: [],
    devices: [],
    deviceNames: [],
    deviceIndex: 0,
    showForm: false,
    jobNames: [],
    jobIndex: 0,
    dayOptions: DAY_OPTIONS,
    dayIndex: 0,
    form: { name: '', time: '09:00' },
    saving: false,
    busyId: '',
    toggleNotice: '',
    weekdays: WEEKDAYS,
    calendarYear: 0,
    calendarMonth: 0,
    monthLabel: '',
    calendarCells: [],
    selectedDateKey: '',
    selectedTitle: '',
    selectedShifts: [],
    monthEmptyText: '',
    calendarTotal: 0,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    if (!role.guardStaffPage(this)) return;
    this.calendarInited = false;
    this._scheduledShifts = [];
  },
  onShow() {
    if (!api.getToken()) return;
    if (!role.isStaffNow()) return;
    this.load();
  },
  onPullDownRefresh() {
    if (!role.isStaffNow()) { wx.stopPullDownRefresh(); return; }
    this.load().then(() => wx.stopPullDownRefresh());
  },
  async load() {
    const app = getApp();
    this.setData({ loading: true, error: '' });
    let devices = app.globalData.devices || [];
    if (!devices.length) {
      try {
        const res = await api.devices();
        devices = res.devices || [];
        app.setDevices(devices);
      } catch (e) { devices = []; }
    }
    const deviceId = app.globalData.deviceId || (devices[0] && devices[0].id) || 0;
    let deviceIndex = devices.findIndex((d) => Number(d.id) === Number(deviceId));
    if (deviceIndex < 0) deviceIndex = 0;

    let jobs = [];
    let demo = false;
    try {
      const res = await api.jobs();
      jobs = jutil.listOf(res, 'jobs').map(jutil.normalizeJob).filter(Boolean);
    } catch (e) {
      if (jutil.isDevelop() && [0, 401, 404, 500, 503].indexOf(Number(e && e.status)) >= 0) {
        jobs = mock.jobs().map(jutil.normalizeJob);
        demo = true;
      }
    }

    let shifts = [];
    try {
      const res = await api.jobShifts();
      shifts = jutil.listOf(res, 'shifts').map(jutil.normalizeShift).filter(Boolean);
    } catch (e) {
      if (jutil.isDevelop() && [0, 401, 404, 500, 503].indexOf(Number(e && e.status)) >= 0) {
        demo = true;
        shifts = mock.shifts(deviceId).map(jutil.normalizeShift).filter(Boolean);
      } else {
        this.setData({ loading: false, error: (e && e.message) || '排班加载失败' });
        return;
      }
    }

    const jobById = {};
    jobs.forEach((j) => { if (j.id) jobById[j.id] = j; });
    shifts = shifts.map((s) => {
      const device = devices.find((d) => Number(d.id) === Number(s.deviceId));
      const job = jobById[s.jobId] || jobs.find((j) => j.code === s.jobCode);
      const deviceName = device ? device.name : (s.deviceId ? '设备 ' + s.deviceId : '未指定设备');
      const nextRaw = jutil.shiftTimeText(s.nextRunAt);
      const lastRaw = jutil.shiftTimeText(s.lastRunAt);
      const nextText = !s.enabled ? '已停用' : (nextRaw || '未安排');
      const lastText = lastRaw || '尚未执行';
      return Object.assign({}, s, {
        deviceName,
        jobCode: s.jobCode || (job && job.code) || '',
        jobName: s.jobName || (job && job.name) || s.jobCode || '岗位',
        scheduleText: [s.days, s.time].filter(Boolean).join(' ') || jutil.cronText(s.cron) || '未设置时间',
        nextText,
        lastText,
        nextDim: !s.enabled || !nextRaw,
        lastDim: !lastRaw,
      });
    });

    this.setData({
      loading: false,
      demo,
      devices,
      deviceIndex,
      deviceNames: devices.map((d) => d.name || ('设备 ' + d.id)),
      jobs,
      jobNames: jobs.map((j) => j.name),
      shifts,
      toggleNotice: '',
    });
    this.refreshCalendar(shifts);
  },
  refreshCalendar(shifts) {
    const scheduled = [];
    (shifts || []).forEach((s) => {
      if (!s.enabled) return;
      const ts = Number(s.nextRunAt);
      if (!ts || Number.isNaN(ts)) return;
      scheduled.push({
        id: s.id,
        ts,
        dateKey: dateKeyOf(ts),
        timeText: hhmmOf(ts),
        jobName: s.jobName || '岗位',
        jobShort: JOB_SHORT[s.jobCode] || String(s.jobName || '岗位').slice(0, 2),
        name: s.name,
        scheduleText: s.scheduleText || '',
      });
    });
    this._scheduledShifts = scheduled;
    const todayKey = dateKeyOf(Date.now());
    let year;
    let month;
    let selectedKey;
    if (!this.calendarInited) {
      this.calendarInited = true;
      selectedKey = todayKey;
      const todayHas = scheduled.some((x) => x.dateKey === todayKey);
      if (!todayHas && scheduled.length) {
        const sorted = scheduled.slice().sort((a, b) => a.ts - b.ts);
        selectedKey = sorted[0].dateKey;
      }
      const sd = parseDateKey(selectedKey);
      year = sd.getFullYear();
      month = sd.getMonth();
    } else {
      year = this.data.calendarYear;
      month = this.data.calendarMonth;
      selectedKey = this.data.selectedDateKey || todayKey;
    }
    this.renderCalendar(year, month, selectedKey, scheduled);
  },
  renderCalendar(year, month, selectedKey, scheduled) {
    const list = scheduled || this._scheduledShifts || [];
    const byDate = {};
    list.forEach((x) => {
      if (!x.dateKey) return;
      if (!byDate[x.dateKey]) byDate[x.dateKey] = [];
      byDate[x.dateKey].push(x);
    });
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const todayKey = dateKeyOf(Date.now());
    const cells = [];
    for (let i = 0; i < firstDay; i += 1) cells.push({ key: 'b' + i, blank: true });
    for (let d = 1; d <= daysInMonth; d += 1) {
      const key = year + '-' + pad2(month + 1) + '-' + pad2(d);
      const items = byDate[key] || [];
      let shortsText = '';
      if (items.length) {
        shortsText = items[0].jobShort + (items.length > 1 ? ' +' + (items.length - 1) : '');
      }
      cells.push({
        key,
        blank: false,
        day: d,
        dateKey: key,
        isToday: key === todayKey,
        isSelected: key === selectedKey,
        count: items.length,
        shortsText,
      });
    }
    while (cells.length % 7 !== 0) cells.push({ key: 'a' + cells.length, blank: true });
    const selectedShifts = (byDate[selectedKey] || []).slice().sort((a, b) => a.ts - b.ts);
    const sd = parseDateKey(selectedKey);
    const selectedTitle = (sd.getMonth() + 1) + '月' + sd.getDate() + '日 周' + WEEKDAYS[sd.getDay()];
    const prefix = year + '-' + pad2(month + 1) + '-';
    const monthCount = list.filter((x) => String(x.dateKey).indexOf(prefix) === 0).length;
    let monthEmptyText = '';
    if (!list.length) monthEmptyText = '还没有已安排的班次，新增后会显示在日历中';
    else if (!monthCount) monthEmptyText = '本月没有排班';
    this.setData({
      calendarYear: year,
      calendarMonth: month,
      monthLabel: year + '年' + (month + 1) + '月',
      calendarCells: cells,
      selectedDateKey: selectedKey,
      selectedTitle,
      selectedShifts,
      monthEmptyText,
      calendarTotal: list.length,
    });
  },
  pickDate(e) {
    const key = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.date : '';
    if (!key) return;
    this.renderCalendar(this.data.calendarYear, this.data.calendarMonth, key, this._scheduledShifts || []);
  },
  prevMonth() {
    let y = this.data.calendarYear;
    let m = this.data.calendarMonth - 1;
    if (m < 0) { m = 11; y -= 1; }
    this.switchMonth(y, m);
  },
  nextMonth() {
    let y = this.data.calendarYear;
    let m = this.data.calendarMonth + 1;
    if (m > 11) { m = 0; y += 1; }
    this.switchMonth(y, m);
  },
  switchMonth(year, month) {
    const list = this._scheduledShifts || [];
    const prefix = year + '-' + pad2(month + 1) + '-';
    const inMonth = list.filter((x) => String(x.dateKey).indexOf(prefix) === 0).sort((a, b) => a.ts - b.ts);
    const todayKey = dateKeyOf(Date.now());
    let selectedKey = todayKey.indexOf(prefix) === 0 ? todayKey : prefix + '01';
    if (!inMonth.some((x) => x.dateKey === selectedKey)) {
      if (inMonth.length) selectedKey = inMonth[0].dateKey;
    }
    this.renderCalendar(year, month, selectedKey, list);
  },
  goToday() {
    const now = new Date();
    this.renderCalendar(now.getFullYear(), now.getMonth(), dateKeyOf(Date.now()), this._scheduledShifts || []);
  },
  toggleForm() { this.setData({ showForm: !this.data.showForm }); },
  pickJob(e) { this.setData({ jobIndex: Number(e.detail.value) || 0 }); },
  pickDay(e) { this.setData({ dayIndex: Number(e.detail.value) || 0 }); },
  pickDevice(e) { this.setData({ deviceIndex: Number(e.detail.value) || 0 }); },
  onName(e) { this.setData({ 'form.name': e.detail.value }); },
  onTime(e) { this.setData({ 'form.time': e.detail.value }); },
  async create() {
    if (this.data.saving) return;
    const job = this.data.jobs[this.data.jobIndex];
    const device = this.data.devices[this.data.deviceIndex];
    const name = String(this.data.form.name || '').trim();
    if (!job) { wx.showToast({ title: '请选择岗位', icon: 'none' }); return; }
    if (!device) { wx.showToast({ title: '请先绑定设备', icon: 'none' }); return; }
    if (!name) { wx.showToast({ title: '请填写班次名称', icon: 'none' }); return; }
    const timeParts = String(this.data.form.time || '09:00').split(':');
    const dow = { '每天': '*', '工作日': '1-5', '周末': '0,6' }[DAY_OPTIONS[this.data.dayIndex]] || '*';
    const cron = `${Number(timeParts[1]) || 0} ${Number(timeParts[0]) || 0} * * ${dow}`;
    const data = {
      name,
      jobCode: job.code,
      jobId: job.id,
      deviceId: device.id,
      time: this.data.form.time,
      days: DAY_OPTIONS[this.data.dayIndex],
      cron,
      enabled: true,
    };
    this.setData({ saving: true });
    try {
      if (this.data.demo) mock.createShift(data);
      else await api.createJobShift(data);
      wx.showToast({ title: '班次已创建', icon: 'success' });
      this.setData({ showForm: false, form: { name: '', time: '09:00' } });
      this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ saving: false });
    }
  },
  async toggle(e) {
    const id = e.currentTarget.dataset.id;
    const enabled = !!e.detail.value;
    if (!id || this.data.busyId) return;
    const shifts = this.data.shifts.map((s) => (s.id === id ? Object.assign({}, s, { enabled }) : s));
    this.setData({ shifts, busyId: id });
    try {
      if (this.data.demo) mock.toggleShift(id, enabled);
      else {
        const r = await api.updateJobShift(id, { enabled });
        if (r && r.ok === false) throw { status: 400, message: r.error || '开关失败' };
      }
      this.setData({ toggleNotice: '' });
      wx.showToast({ title: enabled ? '已开启' : '已关闭', icon: 'success' });
      this.load();
    } catch (err) {
      const revert = this.data.shifts.map((s) => (s.id === id ? Object.assign({}, s, { enabled: !enabled }) : s));
      if ([404, 405].indexOf(Number(err && err.status)) >= 0) {
        this.setData({ shifts: revert, toggleNotice: '后台尚未启用开关（PATCH /job-shifts/:id 未上线），本次更改已还原为原状态。' });
        wx.showToast({ title: '后台尚未启用开关', icon: 'none', duration: 3000 });
      } else {
        this.setData({ shifts: revert });
        util.toastError(err);
      }
    } finally {
      this.setData({ busyId: '' });
    }
  },
  retry() { this.load(); },
});
