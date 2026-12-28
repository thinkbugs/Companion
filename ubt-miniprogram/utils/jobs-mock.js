// 仅 develop 环境、且岗位接口 404/0/503 时使用的演示数据。
// 页面必须展示“演示数据”标记；不得当作真实执行结果。

const SESSIONS_KEY = 'jobDemoSessions';
const APPROVALS_KEY = 'jobDemoApprovals';
const SHIFTS_KEY = 'jobDemoShifts';

function read(key, fallback) {
  try {
    const v = wx.getStorageSync(key);
    return v || fallback;
  } catch (e) { return fallback; }
}
function write(key, value) {
  try { wx.setStorageSync(key, value); } catch (e) { /* ignore */ }
}
function now() { return Date.now(); }

const JOB = {
  code: 'receptionist',
  name: '前台接待员',
  role: 'receptionist',
  description: '迎宾、识别来访者、询问来意、引导与记录，高风险动作可审批。',
  status: 'published',
  currentVersion: 1,
  paramSchema: [
    { name: 'area', label: '接待区域', type: 'select', options: ['前厅', '入口'], default: '前厅', required: true },
    { name: 'greetStyle', label: '问候风格', type: 'select', options: ['标准', '简洁'], default: '标准' },
    { name: 'notifyStaff', label: '需要通知值班人员', type: 'boolean', default: true, description: '通知他人前会先发起审批' },
  ],
};

function jobs() { return [Object.assign({}, JOB)]; }

function sessionsRaw() { return read(SESSIONS_KEY, []); }

function seedCompleted(deviceId) {
  const list = sessionsRaw();
  if (list.some((s) => s.id === 'demo_seed_done')) return;
  const ended = now() - 2 * 3600 * 1000;
  list.push({
    id: 'demo_seed_done', jobCode: JOB.code, jobName: JOB.name, deviceId,
    goal: '接待来访老兵并引导至前台', params: { area: '前厅' },
    status: 'completed', startedAt: ended - 6 * 60 * 1000, endedAt: ended, demo: true,
  });
  write(SESSIONS_KEY, list);
}

function start(code, deviceId, params) {
  const all = sessionsRaw();
  const rec = {
    id: 'demo_' + now().toString(36),
    jobCode: code || JOB.code,
    jobName: JOB.name,
    deviceId,
    goal: '接待来访客人',
    params: params || {},
    status: 'running',
    startedAt: now(),
    endedAt: null,
    pausedAt: null,
    resumeCount: 0,
    demo: true,
  };
  all.unshift(rec);
  write(SESSIONS_KEY, all);
  return rec;
}

function find(id) {
  return sessionsRaw().find((s) => s.id === id) || null;
}

function elapsed(rec) {
  const end = rec.pausedAt || rec.endedAt || now();
  return Math.max(0, end - rec.startedAt);
}

const APPROVAL_AT = 13000;
const DONE_AT = 42000;

function approvalFor(rec) {
  const decided = read(APPROVALS_KEY, {});
  const state = decided[rec.id] || null;
  const requestedAt = rec.startedAt + APPROVAL_AT;
  if (now() < requestedAt && !state) return null;
  const base = {
    id: 'demo_ap_' + rec.id,
    sessionId: rec.id,
    riskLevel: 'high',
    title: '跨区域引导需要审批',
    detail: '访客请求前往档案室，已超出“前厅”区域，需要人工确认。',
    requestedAt,
    expiresAt: requestedAt + 60000,
  };
  if (state) {
    return Object.assign(base, {
      status: state.decision === 'rejected' ? 'rejected' : 'approved',
      decidedAt: state.decidedAt,
      decidedBy: 'app:demo',
      decisionNote: state.note || '',
    });
  }
  if (now() > base.expiresAt) return Object.assign(base, { status: 'expired', decidedBy: 'auto:timeout' });
  return Object.assign(base, { status: 'pending' });
}

function decorate(rec) {
  if (!rec) return null;
  const ap = rec.status === 'completed' ? null : approvalFor(rec);
  let status = rec.status;
  if (rec.status === 'running') {
    const t = elapsed(rec);
    if (t >= DONE_AT) status = 'completed';
    else if (ap && ap.status === 'pending') status = 'waiting_approval';
  }
  const end = rec.endedAt || (status === 'completed' ? rec.startedAt + DONE_AT : null);
  return Object.assign({}, rec, {
    status,
    endedAt: end,
    elapsedMs: status === 'completed' ? DONE_AT : elapsed(rec),
    approval: ap,
  });
}

function session(id) { return decorate(find(id)); }

function listSessions(query) {
  const p = query || {};
  const out = sessionsRaw().map(decorate)
    .filter((s) => !p.deviceId || Number(s.deviceId) === Number(p.deviceId))
    .filter((s) => !p.status || s.status === p.status)
    .sort((a, b) => b.startedAt - a.startedAt);
  return p.limit ? out.slice(0, p.limit) : out;
}

const STEPS = [
  { seq: 1, at: 800, kind: 'act', title: '迎宾问候', status: 'done' },
  { seq: 2, at: 5000, kind: 'observe', title: '识别来访者', status: 'done' },
  { seq: 3, at: 9000, kind: 'act', title: '询问来意', status: 'done' },
  { seq: 4, at: 13000, kind: 'approval', title: '跨区域引导审批', status: 'pending' },
  { seq: 5, at: 22000, kind: 'act', title: '引导至前厅', status: 'pending' },
  { seq: 6, at: 34000, kind: 'verify', title: '确认送达并记录', status: 'pending' },
  { seq: 7, at: 40000, kind: 'note', title: '送别并归档', status: 'pending' },
];

const TOOLS = [
  { seq: 10, at: 1200, tool: 'say', args: { text: '您好，欢迎来到服务站。' }, status: 'done', latencyMs: 860 },
  { seq: 11, at: 5200, tool: 'who_is_there', args: {}, status: 'done', latencyMs: 420 },
  { seq: 12, at: 5600, tool: 'see', args: { labels: ['person'] }, status: 'done', latencyMs: 310 },
  { seq: 13, at: 9200, tool: 'ask', args: { question: '请问您来办理什么业务？', timeoutMs: 8000 }, status: 'done', latencyMs: 5400 },
  { seq: 14, at: 13500, tool: 'notify', args: { channel: 'staff', text: '有访客请求进入档案室' }, status: 'pending', riskLevel: 'high' },
];

function eventsSince(id, since) {
  const rec = find(id);
  if (!rec) return [];
  const d = decorate(rec);
  let t = d.status === 'completed' ? DONE_AT : d.elapsedMs;
  if (d.status === 'waiting_approval') t = Math.min(t, APPROVAL_AT + 500);
  const events = [];
  let seq = 1;
  events.push({ seq: seq++, type: 'status', payload: { status: 'created', title: '会话已创建' }, at: 0 });
  const starts = {};
  STEPS.forEach((s) => { starts[s.seq] = s.at; });
  STEPS.forEach((s) => {
    if (t < s.at) return;
    const nextAt = s.seq < STEPS.length ? starts[s.seq + 1] : Infinity;
    const status = d.status === 'completed' || t >= nextAt ? 'done' : 'running';
    events.push({ seq: seq++, type: 'step', payload: { seq: s.seq, kind: s.kind, title: s.title, status }, at: s.at });
  });
  TOOLS.forEach((tool) => {
    if (t < tool.at) return;
    if (tool.tool === 'notify' && d.status !== 'completed'
      && (!d.approval || d.approval.status !== 'approved')) return;
    events.push({
      seq: seq++,
      type: 'tool',
      payload: { tool: tool.tool, args: tool.args, status: tool.status, latencyMs: tool.latencyMs, riskLevel: tool.riskLevel || 'low' },
      at: tool.at,
    });
  });
  if (d.approval && t >= APPROVAL_AT - 1000) {
    events.push({
      seq: seq++,
      type: 'approval',
      payload: {
        id: d.approval.id, approvalId: d.approval.id, title: d.approval.title,
        detail: d.approval.detail, status: d.approval.status,
        riskLevel: d.approval.riskLevel, sessionId: d.approval.sessionId,
      },
      at: APPROVAL_AT,
    });
  }
  if (d.status === 'completed') {
    events.push({ seq: seq++, type: 'status', payload: { status: 'completed', title: '接待完成，已归档' }, at: DONE_AT });
  }
  if (d.status === 'paused') {
    events.push({ seq: seq++, type: 'status', payload: { status: 'paused', title: '已暂停' }, at: d.elapsedMs });
  }
  if (d.status === 'aborted') {
    events.push({ seq: seq++, type: 'status', payload: { status: 'aborted', title: '会话已停止' }, at: d.elapsedMs });
  }
  return events
    .filter((e) => e.seq > Number(since || 0))
    .map((e) => Object.assign({}, e, {
      sessionId: id,
      createdAt: rec.startedAt + e.at,
      payloadJson: e.payload,
    }));
}

function action(id, name) {
  const all = sessionsRaw();
  const rec = all.find((s) => s.id === id);
  if (!rec) throw { status: 404, message: '演示会话不存在' };
  if (name === 'pause') {
    if (rec.status !== 'running') return decorate(rec);
    rec.status = 'paused';
    rec.pausedAt = now();
  } else if (name === 'resume') {
    if (rec.status !== 'paused') return decorate(rec);
    const pausedMs = now() - (rec.pausedAt || now());
    rec.startedAt += pausedMs;
    rec.status = 'running';
    rec.pausedAt = null;
    rec.resumeCount = (rec.resumeCount || 0) + 1;
  } else if (name === 'cancel') {
    rec.status = 'aborted';
    rec.endedAt = now();
    rec.pausedAt = null;
  } else {
    throw { status: 400, message: '不支持的演示操作' };
  }
  write(SESSIONS_KEY, all);
  return decorate(rec);
}

function approvals(status) {
  const wanted = status || 'pending';
  let out = collectApprovals(wanted);
  if (wanted === 'pending' && !out.length) {
    const all = sessionsRaw();
    if (!all.some((s) => s.id === 'demo_seed_pending')) {
      all.unshift({
        id: 'demo_seed_pending', jobCode: JOB.code, jobName: JOB.name, deviceId: 0,
        goal: '接待访客并确认是否能进入档案室', params: { area: '前厅' },
        status: 'running', startedAt: now() - 16000, endedAt: null, pausedAt: null, demo: true,
      });
      write(SESSIONS_KEY, all);
      out = collectApprovals(wanted);
    }
  }
  return out;
}

function collectApprovals(wanted) {
  return sessionsRaw()
    .map(decorate)
    .filter((s) => s.approval && s.approval.status === wanted)
    .map((s) => Object.assign({}, s.approval, { jobName: s.jobName, deviceId: s.deviceId }));
}

function decide(id, decision, note) {
  const sessionId = String(id).replace(/^demo_ap_/, '');
  const all = sessionsRaw();
  const rec = all.find((s) => s.id === sessionId);
  if (!rec) throw { status: 404, message: '演示审批不存在' };
  const decided = read(APPROVALS_KEY, {});
  decided[sessionId] = { decision, note: note || '', decidedAt: now() };
  write(APPROVALS_KEY, decided);
  return { id, status: decision === 'rejected' ? 'rejected' : 'approved' };
}

function shifts(deviceId) {
  let list = read(SHIFTS_KEY, null);
  if (!list) {
    list = [
      { id: 'demo_shift_1', name: '早班接待', jobCode: JOB.code, jobName: JOB.name, deviceId: deviceId || 0, time: '09:00', days: '每天', enabled: true },
      { id: 'demo_shift_2', name: '午间值守', jobCode: JOB.code, jobName: JOB.name, deviceId: deviceId || 0, time: '12:30', days: '工作日', enabled: false },
    ];
    write(SHIFTS_KEY, list);
  }
  return list;
}

function createShift(data) {
  const list = shifts(data.deviceId);
  const rec = Object.assign({ id: 'demo_shift_' + now().toString(36), enabled: true }, data);
  list.push(rec);
  write(SHIFTS_KEY, list);
  return rec;
}

function toggleShift(id, enabled) {
  const list = shifts();
  const rec = list.find((s) => s.id === id);
  if (!rec) throw { status: 404, message: '演示班次不存在' };
  rec.enabled = !!enabled;
  write(SHIFTS_KEY, list);
  return rec;
}

module.exports = {
  jobs, start, session, listSessions, eventsSince, action, approvals, decide,
  shifts, createShift, toggleShift, seedCompleted,
};
