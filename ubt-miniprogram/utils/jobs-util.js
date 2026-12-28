const util = require('./util');

function isDevelop() {
  try {
    const info = wx.getAccountInfoSync();
    return info && info.miniProgram && info.miniProgram.envVersion === 'develop';
  } catch (e) {
    return false;
  }
}

function listOf(res, key) {
  if (Array.isArray(res)) return res;
  if (!res || typeof res !== 'object') return [];
  if (Array.isArray(res[key])) return res[key];
  if (Array.isArray(res.data)) return res.data;
  if (Array.isArray(res.items)) return res.items;
  if (res.data && Array.isArray(res.data[key])) return res.data[key];
  return [];
}

function objOf(res, key) {
  if (!res || typeof res !== 'object') return null;
  if (res[key] && typeof res[key] === 'object') return res[key];
  if (res.data && res.data[key] && typeof res.data[key] === 'object') return res.data[key];
  if (res.data && typeof res.data === 'object' && !Array.isArray(res.data)) return res.data;
  return res;
}

const ROLE = { receptionist: '前台接待', guide: '引导', inspector: '巡检', companion: '陪伴', meeting: '会议' };
const STATUS = {
  created: '已创建', planning: '规划中', running: '执行中', waiting_approval: '待审批',
  paused: '已暂停', completed: '已完成', failed: '失败', aborted: '已停止',
};
const STEP_KIND = { plan: '计划', act: '行动', observe: '观察', verify: '核验', approval: '审批', note: '记录' };
const EVENT_TYPE = { status: '状态', step: '步骤', tool: '工具', observation: '观察', approval: '审批', artifact: '证据', error: '错误' };

function statusText(s) { return STATUS[s] || s || '未知'; }
function statusTone(s) {
  if (s === 'running') return 'jade';
  if (s === 'waiting_approval') return 'copper';
  if (s === 'failed' || s === 'aborted') return 'danger';
  return '';
}
function roleText(r) { return ROLE[r] || r || '岗位'; }
function stepKindText(k) { return STEP_KIND[k] || k || '步骤'; }

function riskText(r) {
  return { low: '低风险', medium: '中风险', high: '高风险', critical: '极高风险' }[r] || r || '未知风险';
}

function durationText(ms) {
  const n = Number(ms) || 0;
  if (n < 60000) return Math.max(1, Math.round(n / 1000)) + ' 秒';
  const m = Math.floor(n / 60000);
  const s = Math.round((n % 60000) / 1000);
  return m + ' 分' + (s ? ' ' + s + ' 秒' : '');
}

function timeText(ts) {
  if (!ts) return '—';
  const n = typeof ts === 'number' || /^\d+$/.test(String(ts)) ? Number(ts) : Date.parse(ts);
  if (!n || Number.isNaN(n)) return '—';
  return util.fmtDate(n);
}

function normalizeJob(j) {
  if (!j) return null;
  const code = j.code || j.jobCode || j.job_code || '';
  let cfg = j.config;
  if (typeof cfg === 'string') cfg = safeParse(cfg);
  let params = j.paramSchema || j.param_schema || j.paramsSchema || (cfg && (cfg.params || cfg.paramSchema));
  if (typeof params === 'string') params = safeParse(params);
  if (typeof params === 'string') params = null;
  return {
    code,
    id: j.id,
    name: j.name || j.title || code || '未命名岗位',
    role: j.role || '',
    roleText: roleText(j.role),
    description: j.description || (j.config && j.config.description) || '',
    status: j.status || 'published',
    version: j.version || j.currentVersion || j.current_version || 1,
    paramSchema: normalizeSchema(params, { includeInternal: isDevelop() }),
  };
}

const INTERNAL_FIELDS = { mock: 1 };
function isInternalField(f) {
  return f.internal === true || f.internal === 1 || INTERNAL_FIELDS[f.name] === 1;
}

function normalizeSchema(schema, opts) {
  const includeInternal = !!(opts && opts.includeInternal);
  let fields = [];
  if (Array.isArray(schema)) {
    fields = schema.map((f) => normalizeField(f));
  } else if (schema && schema.type === 'object' && schema.properties) {
    fields = Object.keys(schema.properties).map((name) => {
      const p = schema.properties[name] || {};
      return normalizeField(Object.assign({ name }, p, {
        required: Array.isArray(schema.required) && schema.required.indexOf(name) >= 0,
      }));
    });
  } else if (schema && typeof schema === 'object') {
    fields = Object.keys(schema).map((name) => normalizeField(Object.assign({ name }, schema[name] || {})));
  }
  return fields
    .filter((f) => f.name)
    .filter((f) => includeInternal || !isInternalField(f));
}

const FIELD_LABELS = { mock: '使用模拟数据（仅演示）', area: '接待区域' };

function normalizeField(f) {
  const type = f.type || 'text';
  let options = f.options || f.enum || [];
  if (Array.isArray(options)) options = options.map((o) => (typeof o === 'object' ? (o.label || o.value) : o));
  else options = [];
  const label = f.label || f.title || FIELD_LABELS[f.name] || f.name;
  return {
    name: f.name,
    label,
    type: ['number', 'boolean', 'select', 'textarea'].indexOf(type) >= 0 ? type : 'text',
    options,
    required: !!f.required,
    default: f.default !== undefined ? f.default : f.value,
    placeholder: f.placeholder || '',
    description: f.description || '',
    internal: f.internal === true || f.internal === 1,
  };
}

function normalizeSession(s) {
  if (!s) return null;
  const status = s.status || 'created';
  const steps = listOf(s.steps, 'steps').map((st) => ({
    id: st.id,
    seq: Number(st.seq) || 0,
    kind: st.kind || 'act',
    kindText: stepKindText(st.kind),
    title: st.title || ('步骤 ' + (st.seq || '')),
    status: st.status || 'pending',
    error: st.error || '',
  }));
  let approval = s.approval || null;
  if (!approval && Array.isArray(s.approvals)) {
    approval = s.approvals.find((a) => a && a.status === 'pending') || s.approvals[0] || null;
  }
  return {
    id: String(s.id || s.sessionId || s.session_id || ''),
    jobId: s.jobId || s.job_id || 0,
    jobVersion: s.jobVersion || s.job_version || 0,
    jobCode: s.jobCode || s.job_code || '',
    jobName: s.jobName || s.job_name || s.jobTitle || (s.job && s.job.name) || '岗位会话',
    deviceId: s.deviceId || s.device_id || 0,
    deviceName: s.deviceName || s.device_name || '',
    status,
    statusText: statusText(status),
    tone: statusTone(status),
    goal: s.goal || '',
    params: s.params || s.params_json || s.paramsJson || {},
    startedAt: s.startedAt || s.started_at || s.createdAt || s.created_at || 0,
    endedAt: s.endedAt || s.ended_at || 0,
    error: s.error || '',
    steps,
    stepCount: steps.length,
    approvalId: s.approvalId || s.approval_id || (approval && approval.id) || '',
    approval,
  };
}

function normalizeEvent(e) {
  const payload = e.payload || e.payload_json || e.payloadJson || {};
  const parsed = typeof payload === 'string' ? safeParse(payload) : payload;
  return {
    id: e.id,
    seq: Number(e.seq) || 0,
    type: e.type || '',
    payload: parsed || {},
    createdAt: e.createdAt || e.created_at || 0,
  };
}

function safeParse(text) {
  try { return JSON.parse(text); } catch (e) { return {}; }
}

function normalizeApproval(a) {
  if (!a) return null;
  const status = a.status || 'pending';
  const expiresAt = a.expiresAt || a.expires_at || 0;
  const riskLevel = a.riskLevel || a.risk_level || '';
  return {
    id: String(a.id || a.approvalId || a.approval_id || ''),
    sessionId: String(a.sessionId || a.session_id || ''),
    riskLevel,
    riskText: riskLevel ? riskText(riskLevel) : '',
    title: a.title || '待审批动作',
    detail: a.detail || '',
    status,
    requestedAt: a.requestedAt || a.requested_at || 0,
    expiresAt,
    decidedAt: a.decidedAt || a.decided_at || 0,
    decidedBy: a.decidedBy || a.decided_by || '',
    decisionNote: a.decisionNote || a.decision_note || '',
    jobName: a.jobName || a.job_name || '',
    deviceName: a.deviceName || a.device_name || '',
  };
}

function cronText(cron) {
  const raw = String(cron || '').trim();
  if (!raw) return '';
  const parts = raw.split(/\s+/);
  if (parts.length < 5) return raw;
  const pad = (v) => (String(v).length < 2 ? '0' + v : String(v));
  const minute = parts[0];
  const hour = parts[1];
  const dow = parts[4];
  const time = /^\d+$/.test(minute) && /^\d+$/.test(hour) ? pad(hour) + ':' + pad(minute) : raw;
  let days = '';
  if (dow === '*') days = '每天';
  else if (dow === '1-5') days = '工作日';
  else if (dow === '0,6' || dow === '6,0') days = '周末';
  else if (/^[0-6]$/.test(dow)) days = '周' + ['日', '一', '二', '三', '四', '五', '六'][Number(dow)];
  return (days ? days + ' ' : '') + time;
}

function shiftTimeText(ts) {
  const n = Number(ts);
  if (!n || Number.isNaN(n)) return '';
  const d = new Date(n);
  if (Number.isNaN(d.getTime())) return '';
  const p = (v) => (v < 10 ? '0' + v : '' + v);
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function normalizeShift(s) {
  if (!s) return null;
  return {
    id: String(s.id || ''),
    name: s.name || '未命名班次',
    jobId: s.jobId || s.job_id || 0,
    jobCode: s.jobCode || s.job_code || '',
    jobName: s.jobName || s.job_name || '',
    deviceId: s.deviceId || s.device_id || 0,
    cron: s.cron || '',
    time: s.time || '',
    days: s.days || '',
    enabled: s.enabled !== false && s.enabled !== 0,
    nextRunAt: s.nextRunAt || s.next_run_at || 0,
    lastRunAt: s.lastRunAt || s.last_run_at || 0,
  };
}

function parseSessionId(res) {
  if (!res) return '';
  const s = res.session || res.data || res;
  return String((s && (s.id || s.sessionId || s.session_id)) || res.sessionId || res.session_id || '');
}

module.exports = {
  isDevelop, listOf, objOf, statusText, statusTone, roleText, stepKindText, riskText,
  durationText, timeText, cronText, shiftTimeText, normalizeJob, normalizeSchema, normalizeSession, normalizeEvent,
  normalizeApproval, normalizeShift, parseSessionId, EVENT_TYPE,
};
