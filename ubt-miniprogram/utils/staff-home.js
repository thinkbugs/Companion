const util = require('./util');
const jutil = require('./jobs-util');

const TICKET_STATUS = {
  waiting: { text: '排队中', tone: 'copper' },
  called: { text: '已叫号', tone: 'jade' },
  serving: { text: '办理中', tone: 'jade' },
  done: { text: '已完成', tone: 'jade' },
  missed: { text: '已过号', tone: 'muted' },
  cancelled: { text: '已取消', tone: 'muted' },
};
const APPT_STATUS = {
  booked: '待确认', confirmed: '已确认', checked_in: '已签到',
  completed: '已完成', cancelled: '已取消', missed: '已过号',
};
const SESSION_TONE = {
  created: 'jade', planning: 'jade', running: 'jade',
  waiting_approval: 'copper', paused: 'copper', failed: 'danger', cancelled: 'muted',
};

function arr(v) { return Array.isArray(v) ? v : []; }
function numOrNull(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function pickNum() {
  for (let i = 0; i < arguments.length; i += 1) {
    const n = numOrNull(arguments[i]);
    if (n !== null) return n;
  }
  return null;
}
function textOf(v) { return v === undefined || v === null ? '' : String(v); }
function relativeText(ts) {
  if (!ts) return '—';
  try { return util.relative(ts) || util.fmtDate(ts) || '—'; } catch (e) { return '—'; }
}
function maskReviewText(input) {
  let s = textOf(input).replace(/\s+/g, ' ').trim();
  if (!s) return '';
  s = s.replace(/1[3-9]\d{9}/g, (m) => m.slice(0, 3) + '****' + m.slice(-4));
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[邮箱]');
  if (s.length > 60) s = s.slice(0, 60) + '…';
  return s;
}
function dash(v) { return v === null || v === undefined ? '—' : String(v); }

function normalizeDevice(d) {
  const online = d.online === true;
  const battery = (d.battery === undefined || d.battery === null) ? null : Number(d.battery);
  return {
    id: Number(d.id) || 0,
    name: d.name || ('设备 ' + (d.id || '')),
    sn: d.sn || '',
    online,
    onlineText: online ? (d.companionOnline === false ? '在线 · 伴侣离线' : '在线') : '离线',
    battery,
    batteryText: battery === null || Number.isNaN(battery) ? '电量未知' : battery + '%',
    charging: d.charging === true,
    personaName: (d.persona && d.persona.name) || d.personaName || '',
    dutyText: '待命',
    dutyTone: 'copper',
    activeCount: 0,
  };
}

function normalizeSession(s, devices) {
  const norm = jutil.normalizeSession(s) || {};
  const raw = s || {};
  const dev = devices.find((d) => Number(d.id) === Number(norm.deviceId || raw.deviceId));
  let done = pickNum(raw.doneSteps, raw.completedSteps, raw.doneCount);
  let total = pickNum(raw.totalSteps, raw.stepCount);
  if (total !== null && raw.currentStep !== undefined && raw.currentStep !== null && done === null) {
    done = pickNum(raw.currentStep);
  }
  if (total === null && Array.isArray(norm.steps) && norm.steps.length) {
    total = norm.steps.length;
    done = norm.steps.filter((st) => ['done', 'completed', 'success'].indexOf(st.status) >= 0).length;
  }
  const progressText = total === null
    ? (norm.stepCount ? `${(norm.steps || []).filter((st) => ['done', 'completed', 'success'].indexOf(st.status) >= 0).length}/${norm.stepCount}` : '—')
    : `${dash(done === null ? 0 : done)}/${total}`;
  const status = norm.status || raw.status || 'created';
  const statusText = (raw.statusText || norm.statusText || status);
  return {
    id: String(norm.id || raw.id || ''),
    jobName: raw.jobName || norm.jobName || '岗位会话',
    deviceId: norm.deviceId || raw.deviceId || 0,
    deviceName: raw.deviceName || norm.deviceName || (dev ? dev.name : '未指定设备'),
    status,
    statusText,
    statusTone: raw.statusTone || SESSION_TONE[status] || 'jade',
    progressText,
    startedAt: norm.startedAt || raw.startedAt || 0,
  };
}

function normalizeApproval(a, devices) {
  const norm = jutil.normalizeApproval(a) || {};
  const raw = a || {};
  const dev = devices.find((d) => Number(d.id) === Number(raw.deviceId));
  const risk = norm.riskLevel || raw.riskLevel || '';
  return {
    id: String(norm.id || raw.id || ''),
    sessionId: String(norm.sessionId || raw.sessionId || ''),
    title: norm.title || raw.title || '待审批动作',
    detail: norm.detail || raw.detail || '',
    riskText: norm.riskText || raw.riskText || '',
    riskTone: (risk === 'high' || risk === 'critical') ? 'danger' : 'copper',
    jobName: norm.jobName || raw.jobName || '',
    deviceName: norm.deviceName || raw.deviceName || (dev ? dev.name : ''),
    requestedText: relativeText(norm.requestedAt || raw.requestedAt || raw.createdAt),
  };
}

function normalizeTicket(t) {
  const raw = t || {};
  const status = raw.status || 'waiting';
  const meta = TICKET_STATUS[status] || { text: status, tone: 'muted' };
  let positionText = '';
  if (status === 'waiting') {
    const pos = Number(raw.position) || 0;
    positionText = pos > 0 ? `前面 ${Math.max(0, pos - 1)} 位` : '等待叫号';
  } else if (status === 'called') {
    positionText = raw.counter ? `请到 ${raw.counter}` : '已叫号';
  } else if (status === 'serving') {
    positionText = raw.counter ? `${raw.counter} 办理中` : '办理中';
  }
  return {
    id: raw.id || 0,
    ticketNo: raw.ticketNo || raw.ticket_no || '',
    serviceLabel: raw.serviceLabel || '',
    personName: textOf(raw.personName).slice(0, 20),
    deviceName: raw.deviceName || '',
    status,
    statusText: meta.text,
    statusTone: meta.tone,
    positionText,
  };
}

function normalizeAlert(a) {
  const raw = a || {};
  const sev = raw.severity || 'medium';
  return {
    id: raw.id || 0,
    message: raw.message || '设备告警',
    severityLabel: { low: '提示', medium: '关注', high: '重要', critical: '紧急' }[sev] || sev,
    severityTone: (sev === 'high' || sev === 'critical') ? 'danger' : (sev === 'medium' ? 'copper' : 'muted'),
    deviceName: raw.deviceName || '',
    timeText: relativeText(raw.createdAt),
  };
}

function normalizeHandoff(h) {
  const raw = h || {};
  return {
    id: raw.id || 0,
    reason: raw.reason || '需要人工协助',
    deviceName: raw.deviceName || '',
    ticket: raw.ticket || '',
    timeText: relativeText(raw.createdAt),
  };
}

function normalizeAppointment(a) {
  const raw = a || {};
  return {
    id: raw.id || 0,
    slot: raw.slot || raw.startTime || '—',
    name: textOf(raw.name || raw.personName).slice(0, 20),
    serviceLabel: raw.serviceLabel || '',
    statusText: APPT_STATUS[raw.status] || raw.status || '—',
    deviceName: raw.deviceName || '',
  };
}

function normalizeSchedule(s) {
  const raw = s || {};
  return {
    id: raw.id || 0,
    timeOfDay: raw.timeOfDay || raw.timeText || '—',
    programName: raw.programName || raw.name || '节目',
    deviceName: raw.deviceName || '',
    statusText: raw.statusText || '待执行',
    lastStatus: raw.lastStatus || '',
  };
}

function normalizeReview(r) {
  const raw = r || {};
  const rating = Math.max(0, Math.min(5, Number(raw.rating) || 0));
  return {
    id: raw.id || 0,
    rating,
    stars: '★'.repeat(rating) + '☆'.repeat(5 - rating),
    comment: maskReviewText(raw.comment) || '未填写文字评价',
    timeText: relativeText(raw.createdAt),
  };
}

function normalizeStaffHome(payload) {
  const p = payload || {};
  const lists = p.lists || {};
  const pickList = (name) => arr(lists[name] !== undefined ? lists[name] : p[name]);
  const k = p.kpis || {};
  const rawDevices = arr(p.devices);
  const devices = rawDevices.map(normalizeDevice);
  const rawSessions = pickList('activeSessions');
  const sessionsFull = rawSessions.map((s) => normalizeSession(s, devices)).filter(Boolean);
  const rawApprovals = pickList('pendingApprovals');
  const approvalsFull = rawApprovals.map((a) => normalizeApproval(a, devices)).filter(Boolean);
  const rawTickets = pickList('tickets').map(normalizeTicket).filter((t) => ['waiting', 'called', 'serving'].indexOf(t.status) >= 0);
  const rawAlerts = pickList('alerts');
  const alertsFull = rawAlerts.map(normalizeAlert).filter(Boolean);
  const rawHandoffs = pickList('handoffs');
  const handoffsFull = rawHandoffs.map(normalizeHandoff).filter(Boolean);
  const rawAppointments = pickList('todayAppointments');
  const appointmentsFull = rawAppointments.map(normalizeAppointment).filter(Boolean);
  const rawSchedules = pickList('todaySchedules');
  const schedulesFull = rawSchedules.map(normalizeSchedule).filter(Boolean);
  const rawReviews = pickList('recentReviews');
  const reviewCards = rawReviews.map(normalizeReview).filter(Boolean);
  const reviewSummaryRaw = p.reviewSummary || p.reviews || {};
  const reviewCount = pickNum(reviewSummaryRaw.count, reviewSummaryRaw.total, k.reviewCount, rawReviews.length) || 0;
  const reviewAvg = pickNum(reviewSummaryRaw.avg, reviewSummaryRaw.average, k.avgRating);
  const reviewAvgText = reviewCount && reviewAvg !== null ? (reviewAvg + ' 分') : (reviewCount ? '—' : '暂无评分');

  devices.forEach((dev) => {
    const activeCount = sessionsFull.filter((s) => Number(s.deviceId) === Number(dev.id)).length;
    dev.activeCount = activeCount;
    if (!dev.online) {
      dev.dutyText = '离线';
      dev.dutyTone = 'danger';
    } else if (activeCount > 0) {
      dev.dutyText = '在岗';
      dev.dutyTone = 'jade';
    } else {
      dev.dutyText = '待命';
      dev.dutyTone = 'copper';
    }
  });

  const statsRaw = p.stats || {};
  const svcTickets = (p.service && p.service.tickets) || {};
  const onlineDevices = pickNum(k.onlineDevices, k.online, statsRaw.online, devices.filter((d) => d.online).length);
  const totalDevices = pickNum(k.totalDevices, k.devicesTotal, k.devices, devices.length);
  const waitingTickets = pickNum(k.waitingTickets, k.waiting, svcTickets.waiting, rawTickets.filter((t) => (t.status || '') === 'waiting').length);
  const servingTickets = pickNum(k.servingTickets, k.serving, svcTickets.serving, rawTickets.filter((t) => (t.status || '') === 'serving').length);
  const todayAppointmentsCount = pickNum(k.todayAppointments, rawAppointments.length);
  const pendingApprovalsCount = pickNum(k.pendingApprovals, rawApprovals.length);
  const openAlerts = pickNum(k.openAlerts, statsRaw.openAlerts, rawAlerts.length);
  const pendingHandoffs = pickNum(k.pendingHandoffs, statsRaw.pendingHandoffs, rawHandoffs.length);
  const todayTurns = pickNum(k.todayTurns, statsRaw.todayTurns);
  const completedToday = pickNum(k.completedToday, k.todayCompleted, svcTickets.done, p.journey && p.journey.funnel ? p.journey.funnel.completed : null);
  const staffStats = {
    online: onlineDevices,
    totalDevices,
    waitingTickets,
    servingTickets,
    todayAppointments: todayAppointmentsCount,
    pendingApprovals: pendingApprovalsCount,
    openAlerts,
    pendingHandoffs,
    todayTurns,
    completedToday,
  };
  const kpis = [
    { key: 'online', label: '在线设备', value: dash(onlineDevices) + '/' + dash(totalDevices), sub: '在线 / 本站' },
    { key: 'waiting', label: '待取号/排队', value: dash(waitingTickets), sub: '等待叫号' },
    { key: 'serving', label: '进行中服务', value: dash(servingTickets), sub: '办理中' },
    { key: 'appointments', label: '今日预约', value: dash(todayAppointmentsCount), sub: '已预约' },
    { key: 'approvals', label: '待审批', value: dash(pendingApprovalsCount), sub: '待处理' },
    { key: 'alerts', label: '待处理告警', value: dash(openAlerts), sub: '需关注' },
    { key: 'handoffs', label: '转人工', value: dash(pendingHandoffs), sub: '待跟进' },
    { key: 'turns', label: '今日对话/办结', value: dash(todayTurns) + '/' + dash(completedToday), sub: '对话 / 办结' },
  ];

  return {
    orgName: (p.org && (p.org.name || p.org.orgName)) || p.orgName || (p.staff && p.staff.orgName) || '',
    devices,
    activeSessions: sessionsFull.slice(0, 4),
    pendingApprovals: approvalsFull.slice(0, 4),
    tickets: rawTickets.slice(0, 5),
    alerts: alertsFull.slice(0, 3),
    handoffs: handoffsFull.slice(0, 3),
    todayAppointments: appointmentsFull.slice(0, 4),
    todaySchedules: schedulesFull.slice(0, 6),
    recentReviews: reviewCards.slice(0, 3),
    reviewSummary: { count: reviewCount, avg: reviewAvg, avgText: reviewAvgText },
    kpis,
    stats: staffStats,
  };
}

module.exports = {
  normalizeStaffHome,
  maskReviewText,
  TICKET_STATUS,
  APPT_STATUS,
};
