'use strict';

const crypto = require('crypto');
const db = require('./db');
const jobTools = require('./job-tools');
const hub = require('./hub-client');
const companion = require('./companion-direct');
const { isOfflineFailure } = require('./job-offline');
const budgetLib = require('./job-budget');
const { now, toJson, parseJson } = require('./util');

const RUNNING = 'running';
const APPROVAL_TTL_MS = 60 * 1000;
const guards = {
  maxSteps: 40, maxDurationMs: 10 * 60 * 1000, minBattery: 20, maxMoveSteps: 20,
  maxTurnSteps: 10, minIrMm: 0, postureStaleMs: 30000,
  allowedMoveDirs: ['forward', 'backward', 'left', 'right'], denyMove: false,
};

const manifest = {
  code: 'receptionist',
  name: '前台接待员',
  role: 'receptionist',
  description: '迎宾、识别访客、询问来意、必要时通知工作人员、送别并留痕。',
  stateMachine: ['idle_scan', 'greet', 'identify', 'ask_purpose', 'guide?', 'notify?', 'farewell', 'log', 'idle_scan'],
  prompt: '你是服务站前台接待员。先观察，再问候；识别已知访客要称呼姓名；未知访客询问来意；需要人工介入时发起通知审批；结束前记录访客信息并送别。不要编造视觉/传感器结果，不可用就诚实说明。',
  tools: ['see', 'find', 'who_is_there', 'distance', 'say', 'ask', 'gesture', 'expression', 'move', 'stop', 'get_state', 'log', 'notify'],
  steps: [
    { seq: 1, kind: 'observe', title: '观察访客', tool: 'see', args: { labels: ['person'], max: 3 }, retries: 2 },
    { seq: 2, kind: 'observe', title: '识别访客', tool: 'who_is_there', args: {} },
    { seq: 3, kind: 'act', title: '迎宾问候', tool: 'say', args: { text: '您好，欢迎来到服务站，我是云班长。' } },
    { seq: 4, kind: 'act', title: '询问来意', tool: 'ask', args: { question: '请问您今天想办理什么业务？', timeoutMs: 8000 } },
    { seq: 5, kind: 'verify', title: '确认是否需要人工协助', tool: 'log', args: { event: 'visit_purpose', payload: {} } },
    { seq: 6, kind: 'approval', title: '通知工作人员', tool: 'notify', args: { channel: 'staff', text: '前台有一位访客需要协助。' }, requiresApproval: true },
    { seq: 7, kind: 'act', title: '告知已通知', tool: 'say', args: { text: '已经通知工作人员，请您稍坐片刻。' } },
    { seq: 8, kind: 'note', title: '记录接待结果', tool: 'log', args: { event: 'visit_recorded', payload: {} } },
    { seq: 9, kind: 'act', title: '送别', tool: 'say', args: { text: '感谢您的到来，再见。' } },
  ],
};

const inspectorManifest = {
  code: 'inspector',
  name: '巡检员',
  role: 'inspector',
  description: '按指定区域与重点开展巡检：检查状态、观察现场、播报提示、移动检查、记录发现，异常时经审批通知工作人员并复核播报。',
  stateMachine: ['idle_scan', 'state_check', 'patrol_scan', 'announce', 'move_check?', 'record_finding', 'notify?', 'confirm', 'patrol_record', 'idle_scan'],
  prompt: '你是服务站巡检员。先检查机器人状态，再观察现场并如实记录；按区域和巡检重点播报；移动前遵守充电、低电和障碍预检，失败要诚实说明；需要人工处理时发起通知审批；结束后复核记录并播报。不要编造视觉或传感器结果。',
  tools: ['get_state', 'see', 'say', 'move', 'log', 'notify'],
  paramsSchema: {
    type: 'object',
    properties: {
      area: { type: 'string', label: '巡检区域', description: '巡检区域或线路（可选，默认大厅）', default: '大厅' },
      focus: { type: 'string', label: '巡检重点', description: '巡检重点，例如安全、卫生、设备（可选，默认安全）', default: '安全' },
    },
  },
  steps: [
    { seq: 1, kind: 'observe', title: '检查机器人状态', tool: 'get_state', args: {} },
    { seq: 2, kind: 'observe', title: '巡检观察现场', tool: 'see', args: { labels: ['person'], max: 5 }, retries: 2 },
    { seq: 3, kind: 'act', title: '播报巡检提示', tool: 'say', args: { text: '开始{{area}}巡检，重点检查{{focus}}。' } },
    { seq: 4, kind: 'act', title: '移动巡检', tool: 'move', args: { dir: 'front', steps: 1 } },
    { seq: 5, kind: 'verify', title: '记录巡检发现', tool: 'log', args: { event: 'patrol_finding', payload: { area: '{{area}}', focus: '{{focus}}' } } },
    { seq: 6, kind: 'approval', title: '异常通知工作人员', tool: 'notify', args: { channel: 'staff', text: '{{area}}巡检发现需要工作人员关注的情况（重点：{{focus}}）。' }, requiresApproval: true },
    { seq: 7, kind: 'act', title: '告知已通知', tool: 'say', args: { text: '巡检发现已通知工作人员，请留意后续处理。' } },
    { seq: 8, kind: 'note', title: '记录巡检结果', tool: 'log', args: { event: 'patrol_recorded', payload: { area: '{{area}}', focus: '{{focus}}' } } },
    { seq: 9, kind: 'act', title: '巡检结束播报', tool: 'say', args: { text: '{{area}}巡检完成，感谢配合。' } },
  ],
};

const guideManifest = {
  code: 'guide',
  name: '导览员',
  role: 'guide',
  description: '按区域与线路提供导览：检查状态、观察参观人员、播报欢迎与线路讲解、移动导览、记录导览过程，需要协助时经审批通知工作人员并送别。',
  stateMachine: ['idle_scan', 'state_check', 'greet', 'guide_move?', 'explain_route', 'record_observation', 'notify?', 'confirm', 'record_result', 'farewell', 'idle_scan'],
  prompt: '你是服务站导览员。先检查机器人状态并观察参观人员；按区域和线路播报欢迎词与线路讲解；移动前遵守充电、低电和障碍预检，失败要诚实说明；需要人工协助时发起通知审批；结束前记录导览结果并送别。不要编造视觉或传感器结果。',
  tools: ['get_state', 'see', 'say', 'move', 'log', 'notify'],
  paramsSchema: {
    type: 'object',
    properties: {
      area: { type: 'string', label: '导览区域', description: '导览区域（可选，默认大厅）', default: '大厅' },
      route: { type: 'string', label: '导览线路', description: '导览线路或点位（可选，默认入口-前台-等候区）', default: '入口-前台-等候区' },
    },
  },
  steps: [
    { seq: 1, kind: 'observe', title: '检查机器人状态', tool: 'get_state', args: {} },
    { seq: 2, kind: 'observe', title: '观察参观人员', tool: 'see', args: { labels: ['person'], max: 5 }, retries: 2 },
    { seq: 3, kind: 'act', title: '欢迎致辞', tool: 'say', args: { text: '欢迎来到{{area}}，我是云班长，今天由我为大家提供导览服务。' } },
    { seq: 4, kind: 'act', title: '移动导览', tool: 'move', args: { dir: 'front', steps: 1 } },
    { seq: 5, kind: 'act', title: '讲解导览线路', tool: 'say', args: { text: '本次导览线路为{{route}}，请大家留意现场情况并跟紧队伍。' } },
    { seq: 6, kind: 'verify', title: '记录导览观察', tool: 'log', args: { event: 'guide_observation', payload: { area: '{{area}}', route: '{{route}}' } } },
    { seq: 7, kind: 'approval', title: '导览协助通知', tool: 'notify', args: { channel: 'staff', text: '{{area}}导览线路（{{route}}）需要工作人员协助。' }, requiresApproval: true },
    { seq: 8, kind: 'act', title: '告知已通知', tool: 'say', args: { text: '已通知工作人员前来协助，请稍候。' } },
    { seq: 9, kind: 'note', title: '记录导览结果', tool: 'log', args: { event: 'guide_recorded', payload: { area: '{{area}}', route: '{{route}}' } } },
    { seq: 10, kind: 'act', title: '送别', tool: 'say', args: { text: '本次{{area}}导览结束，感谢大家，再见。' } },
  ],
};

const meetingManifest = {
  code: 'meeting',
  name: '会议助理',
  role: 'meeting',
  description: '会议助理：检查状态、观察参会人员、播报会议开始与主题提示、记录会议要点与结果，需要协助时经审批通知工作人员并播报结束。',
  stateMachine: ['idle_scan', 'state_check', 'observe_attendees', 'announce_start', 'meeting_tips', 'record_note', 'notify?', 'confirm', 'record_result', 'closing', 'idle_scan'],
  prompt: '你是服务站会议助理。先检查机器人状态并观察参会人员；按会议名称、主题和区域播报开始提示与会议提醒；如实记录会议要点；需要工作人员协助时发起通知审批；结束时记录结果并播报。不要编造视觉或传感器结果。',
  tools: ['get_state', 'see', 'say', 'log', 'notify'],
  paramsSchema: {
    type: 'object',
    properties: {
      meeting: { type: 'string', label: '会议名称', description: '会议名称（可选，默认今日会议）', default: '今日会议' },
      topic: { type: 'string', label: '会议主题', description: '会议主题（可选，默认政策宣讲）', default: '政策宣讲' },
      area: { type: 'string', label: '会议区域', description: '会议区域或会议室（可选，默认大厅）', default: '大厅' },
    },
  },
  steps: [
    { seq: 1, kind: 'observe', title: '检查机器人状态', tool: 'get_state', args: {} },
    { seq: 2, kind: 'observe', title: '观察参会人员', tool: 'see', args: { labels: ['person'], max: 10 }, retries: 2 },
    { seq: 3, kind: 'act', title: '播报会议开始', tool: 'say', args: { text: '{{meeting}}现在开始，请将手机调至静音，认真听取{{topic}}相关内容。' } },
    { seq: 4, kind: 'act', title: '会议助理提示', tool: 'say', args: { text: '本次会议在{{area}}举行，主题是{{topic}}，如有需要请示意工作人员。' } },
    { seq: 5, kind: 'verify', title: '记录会议要点', tool: 'log', args: { event: 'meeting_note', payload: { meeting: '{{meeting}}', topic: '{{topic}}', area: '{{area}}' } } },
    { seq: 6, kind: 'approval', title: '会议协助通知', tool: 'notify', args: { channel: 'staff', text: '{{meeting}}（{{topic}}）在{{area}}需要工作人员协助。' }, requiresApproval: true },
    { seq: 7, kind: 'act', title: '告知已通知', tool: 'say', args: { text: '已通知工作人员到场协助。' } },
    { seq: 8, kind: 'note', title: '记录会议结果', tool: 'log', args: { event: 'meeting_recorded', payload: { meeting: '{{meeting}}', topic: '{{topic}}', area: '{{area}}' } } },
    { seq: 9, kind: 'act', title: '会议结束播报', tool: 'say', args: { text: '本次{{meeting}}到此结束，感谢大家参与。' } },
  ],
};

const manifests = {
  [manifest.code]: manifest,
  [inspectorManifest.code]: inspectorManifest,
  [guideManifest.code]: guideManifest,
  [meetingManifest.code]: meetingManifest,
};

function manifestForJob(job) {
  return job && manifests[job.code] ? manifests[job.code] : manifest;
}

function applyParamDefaults(schema, params) {
  const out = Object.assign({}, params || {});
  const props = schema && schema.properties ? schema.properties : {};
  for (const [key, def] of Object.entries(props)) {
    if (out[key] === undefined || out[key] === null || out[key] === '') {
      if (def && def.default !== undefined) out[key] = def.default;
    }
  }
  return out;
}

function renderArgs(value, params) {
  if (typeof value === 'string') {
    return value.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (m, key) => {
      const v = params ? params[key] : undefined;
      return v === undefined || v === null ? '' : String(v);
    });
  }
  if (Array.isArray(value)) return value.map((v) => renderArgs(v, params));
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = renderArgs(value[key], params);
    return out;
  }
  return value;
}

function seedDefinition(def, config, changelog, ts) {
  let job = db.get('SELECT * FROM job_definitions WHERE code = ?', def.code);
  if (!job) {
    const r = db.run('INSERT INTO job_definitions (code,name,role,description,status,current_version,config_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      def.code, def.name, def.role, def.description, 'published', 1, toJson(config || {}), ts, ts);
    job = db.get('SELECT * FROM job_definitions WHERE id = ?', Number(r.lastInsertRowid));
  }
  const version = db.get('SELECT * FROM job_versions WHERE job_id = ? AND version = ?', job.id, 1);
  if (!version) {
    db.run('INSERT INTO job_versions (job_id,version,manifest_json,prompt,tools_json,guards_json,changelog,created_by,created_at,published_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      job.id, 1, toJson(def), def.prompt, toJson(def.tools), toJson(guards), changelog, 'system', ts, ts);
  }
  return job;
}

function ensureSeed() {
  jobTools.seed(db);
  const ts = now();
  const job = seedDefinition(manifest, { zone: 'station', mockAllowed: true }, 'P0 seed', ts);
  seedDefinition(inspectorManifest, { zone: 'station' }, 'P1-2 seed', ts);
  seedDefinition(guideManifest, { zone: 'station' }, 'P1-2 guide seed', ts);
  seedDefinition(meetingManifest, { zone: 'station' }, 'P1-2 meeting seed', ts);
  db.kvSet('job.seedAt', ts);
  return job;
}

function event(sessionId, type, payload) {
  const seq = (db.get('SELECT COALESCE(MAX(seq),0) n FROM job_events WHERE session_id = ?', sessionId).n || 0) + 1;
  db.run('INSERT INTO job_events (session_id,seq,type,payload_json,created_at) VALUES (?,?,?,?,?)', sessionId, seq, type, toJson(payload || {}), now());
  return seq;
}

function readTiming(sessionId) {
  const s = db.get('SELECT context_json FROM job_sessions WHERE id = ?', sessionId);
  const ctx = parseJson(s && s.context_json, {});
  const t = ctx.timing && typeof ctx.timing === 'object' ? ctx.timing : {};
  const activeMs = Math.max(0, Number(t.activeMs) || 0);
  const startedNum = Number(t.activeStartedAt);
  const activeStartedAt = Number.isFinite(startedNum) && startedNum > 0 ? startedNum : null;
  return { ctx, activeMs, activeStartedAt, updatedAt: t.updatedAt || null };
}

function openActiveTiming(sessionId, at = now()) {
  const t = readTiming(sessionId);
  if (t.activeStartedAt) return false;
  t.ctx.timing = { activeMs: t.activeMs, activeStartedAt: at, updatedAt: at };
  db.run('UPDATE job_sessions SET context_json = ? WHERE id = ?', toJson(t.ctx), sessionId);
  return true;
}

function closeActiveTiming(sessionId, at = now()) {
  const t = readTiming(sessionId);
  if (!t.activeStartedAt) return 0;
  const delta = Math.max(0, at - t.activeStartedAt);
  t.ctx.timing = { activeMs: Math.round((t.activeMs + delta) * 1000) / 1000, activeStartedAt: null, updatedAt: at };
  db.run('UPDATE job_sessions SET context_json = ? WHERE id = ?', toJson(t.ctx), sessionId);
  return delta;
}

function activeTimingSnapshot(sessionId, at = now()) {
  const t = readTiming(sessionId);
  const liveDelta = t.activeStartedAt ? Math.max(0, at - t.activeStartedAt) : 0;
  return {
    activeMs: Math.round((t.activeMs + liveDelta) * 1000) / 1000,
    storedActiveMs: t.activeMs,
    activeStartedAt: t.activeStartedAt,
    updatedAt: t.updatedAt,
  };
}

function stepView(s) {
  return Object.assign({}, s, { input: parseJson(s.input_json, {}), output: parseJson(s.output_json, {}) });
}

function sessionView(s) {
  if (!s) return null;
  const steps = db.all('SELECT * FROM job_steps WHERE session_id = ? ORDER BY seq', s.id).map(stepView);
  const approvals = db.all('SELECT * FROM job_approvals WHERE session_id = ? ORDER BY requested_at DESC', s.id);
  const calls = db.all('SELECT * FROM job_tool_calls WHERE session_id = ? ORDER BY created_at DESC LIMIT 50', s.id);
  return Object.assign({}, s, {
    params: parseJson(s.params_json, {}), context: parseJson(s.context_json, {}), plan: parseJson(s.plan_json, {}),
    steps, approvals, toolCalls: calls,
  });
}

function createSession({ jobCode = 'receptionist', deviceId, appUserId = null, params = {}, goal = '' }) {
  ensureSeed();
  const job = db.get('SELECT * FROM job_definitions WHERE code = ? AND status != ?', jobCode, 'offline');
  if (!job) throw Object.assign(new Error('岗位不存在或已下线'), { code: 'job_not_found' });
  const device = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(deviceId));
  if (!device) throw Object.assign(new Error('设备不存在'), { code: 'device_not_found' });
  const id = crypto.randomUUID();
  const ts = now();
  const version = db.get('SELECT * FROM job_versions WHERE job_id = ? AND version = ?', job.id, job.current_version || 1);
  const vm = parseJson(version && version.manifest_json, {}) || {};
  const steps = Array.isArray(vm.steps) && vm.steps.length ? vm.steps : manifestForJob(job).steps;
  const paramsWithDefaults = applyParamDefaults(vm.paramsSchema, params);
  db.run('INSERT INTO job_sessions (id,job_id,job_version,device_id,app_user_id,status,goal,params_json,context_json,plan_json,started_at,last_heartbeat_at,resume_count) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0)',
    id, job.id, job.current_version || 1, device.id, appUserId, 'created', String(goal || job.name).slice(0, 300), toJson(paramsWithDefaults), '{}', toJson({ steps: steps.map((s) => s.title) }), ts, ts);
  event(id, 'status', { status: 'created', job: job.code, deviceId: device.id });
  start(id);
  return id;
}

const MOVE_DIR_ALIASES = {
  forward: 'forward', front: 'forward', 前: 'forward', 前进: 'forward', 向前: 'forward',
  backward: 'backward', back: 'backward', 后: 'backward', 后退: 'backward', 向后: 'backward',
  left: 'left', 左: 'left', 左转: 'left', 左移: 'left', 向左: 'left',
  right: 'right', 右: 'right', 右转: 'right', 右移: 'right', 向右: 'right',
};

function normalizeMoveDir(value) {
  const raw = value === undefined || value === null ? '' : String(value).trim();
  if (!raw) return '';
  return MOVE_DIR_ALIASES[raw] || MOVE_DIR_ALIASES[raw.toLowerCase()] || '';
}

function normalizeDirList(raw, fallback = []) {
  if (raw === undefined || raw === null || raw === '') return fallback.slice();
  const arr = Array.isArray(raw) ? raw : String(raw).split(/[,，\s]+/);
  const out = [];
  for (const item of arr) {
    const d = normalizeMoveDir(item);
    if (d && !out.includes(d)) out.push(d);
  }
  return out;
}

function parseBoolLoose(value) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0 || value === null || value === undefined || value === '') return false;
  const s = String(value).trim().toLowerCase();
  return ['1', 'true', 'yes', 'on', 'deny', 'denied'].includes(s);
}

function resolveSafetyConfig(params = {}, versionGuards = {}) {
  const num = (key, min, max) => {
    const fallback = Number.isFinite(Number(guards[key])) ? Number(guards[key]) : 0;
    for (const src of [params, versionGuards]) {
      if (!src || typeof src !== 'object') continue;
      const raw = src[key];
      if (raw === undefined || raw === null || raw === '') continue;
      const n = Number(raw);
      if (Number.isFinite(n)) return Math.max(min, Math.min(max, n));
    }
    return Math.max(min, Math.min(max, fallback));
  };
  const pickRaw = (key) => {
    for (const src of [params, versionGuards]) {
      if (!src || typeof src !== 'object') continue;
      const raw = src[key];
      if (raw === undefined || raw === null || raw === '') continue;
      return raw;
    }
    return undefined;
  };
  const allowedRaw = pickRaw('allowedMoveDirs');
  const denyRaw = pickRaw('denyMove');
  return {
    maxMoveSteps: Math.round(num('maxMoveSteps', 0, 1000)),
    maxTurnSteps: Math.round(num('maxTurnSteps', 0, 1000)),
    minIrMm: Math.round(num('minIrMm', 0, 5000)),
    postureStaleMs: Math.round(num('postureStaleMs', 100, 3600000)),
    allowedMoveDirs: allowedRaw === undefined
      ? normalizeDirList(guards.allowedMoveDirs, ['forward', 'backward', 'left', 'right'])
      : normalizeDirList(allowedRaw, []),
    denyMove: denyRaw === undefined ? parseBoolLoose(guards.denyMove) : parseBoolLoose(denyRaw),
  };
}

function movePlanFor(def, args = {}) {
  if (!def || !['move', 'turn'].includes(def.tool)) return null;
  const rawDir = args && args.dir !== undefined ? args.dir : (args ? args.direction : undefined);
  const dir = normalizeMoveDir(rawDir);
  const planned = Math.max(1, Math.min(5, Math.round(Number(args && args.steps) || 1)));
  const isTurn = def.tool === 'turn' || (def.tool === 'move' && (dir === 'left' || dir === 'right'));
  return { tool: def.tool, dir, planned, isTurn };
}

function evaluateMoveConstraints(def, args, cfg, state = {}) {
  const plan = movePlanFor(def, args);
  if (!plan) return { applies: false, plan: null, violation: null };
  const moveUsed = Math.max(0, Number(state.moveStepsUsed) || 0);
  const turnUsed = Math.max(0, Number(state.turnStepsUsed) || 0);
  if (cfg.denyMove) {
    return {
      applies: true, plan,
      violation: {
        code: 'move_not_allowed', rule: 'denyMove',
        message: `移动已被禁止（denyMove=true，工具 ${plan.tool}${plan.dir ? `，方向 ${plan.dir}` : ''}）`,
      },
    };
  }
  if (plan.dir && !cfg.allowedMoveDirs.includes(plan.dir)) {
    return {
      applies: true, plan,
      violation: {
        code: 'move_not_allowed', rule: 'allowedMoveDirs',
        message: `移动方向 ${plan.dir} 不在允许列表 [${cfg.allowedMoveDirs.join(',')}] 中`,
      },
    };
  }
  if (plan.isTurn && turnUsed + plan.planned > cfg.maxTurnSteps) {
    return {
      applies: true, plan,
      violation: {
        code: 'move_budget_exceeded', rule: 'maxTurnSteps', dimension: 'maxTurnSteps',
        used: turnUsed, limit: cfg.maxTurnSteps, planned: plan.planned,
        message: `累计转向步数将超出预算（已用 ${turnUsed} + 计划 ${plan.planned} > 上限 ${cfg.maxTurnSteps}）`,
      },
    };
  }
  if (plan.tool === 'move' && moveUsed + plan.planned > cfg.maxMoveSteps) {
    return {
      applies: true, plan,
      violation: {
        code: 'move_budget_exceeded', rule: 'maxMoveSteps', dimension: 'maxMoveSteps',
        used: moveUsed, limit: cfg.maxMoveSteps, planned: plan.planned,
        message: `累计移动步数将超出预算（已用 ${moveUsed} + 计划 ${plan.planned} > 上限 ${cfg.maxMoveSteps}）`,
      },
    };
  }
  return { applies: true, plan, violation: null };
}

const FALLEN_POSTURES = new Set([7, 8]);
const FALLEN_NAMES = new Set(['7', '8', '侧躺', '平躺', 'fallen', 'fall']);

function parsePosture(value) {
  if (value === undefined || value === null) return { known: false, code: null, name: '', fallen: false };
  if (typeof value === 'object') return { known: false, code: null, name: '', fallen: false };
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s || /^(unknown|未知|-1)$/i.test(s)) return { known: false, code: null, name: '', fallen: false };
    if (/^-?\d+(\.\d+)?$/.test(s)) {
      const n = Number(s);
      return { known: n >= 0, code: n, name: '', fallen: n >= 0 && FALLEN_POSTURES.has(n) };
    }
    const lower = s.toLowerCase();
    if (FALLEN_NAMES.has(s) || FALLEN_NAMES.has(lower)) return { known: true, code: null, name: s, fallen: true };
    return { known: true, code: null, name: s, fallen: false };
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return { known: false, code: null, name: '', fallen: false };
  return { known: n >= 0, code: n, name: '', fallen: n >= 0 && FALLEN_POSTURES.has(n) };
}

function unwrapSafetyPayload(v) {
  if (v && typeof v === 'object' && v.data && typeof v.data === 'object' && !Array.isArray(v.data)) return v.data;
  return v && typeof v === 'object' ? v : {};
}

async function readSafetySnapshot(device) {
  const [sr, ar] = await Promise.all([
    companion.call(device, '/api/sensor', {}, 2500).catch(() => ({ ok: false, data: { ok: false } })),
    companion.call(device, '/api/safety', {}, 2500).catch(() => ({ ok: false, data: { ok: false } })),
  ]);
  const sensorOk = !!(sr && sr.ok && sr.data && sr.data.ok !== false);
  const safetyOk = !!(ar && ar.ok && ar.data && ar.data.ok !== false);
  const sd = sensorOk ? unwrapSafetyPayload(sr.data) : {};
  const ad = safetyOk ? unwrapSafetyPayload(ar.data) : {};
  const combined = Object.assign({}, sd, ad);
  const rawIr = combined.irMm !== undefined ? combined.irMm : combined.ir;
  const irNum = rawIr === undefined || rawIr === null || rawIr === '' ? NaN : Number(rawIr);
  const irMm = Number.isFinite(irNum) ? irNum : null;
  const postureRaw = combined.posture !== undefined ? combined.posture : combined.posture_name;
  const posture = parsePosture(postureRaw);
  const ageRaw = combined.postureAgeMs;
  const postureAgeMs = ageRaw === undefined || ageRaw === null || ageRaw === '' ? null : (Number.isFinite(Number(ageRaw)) ? Number(ageRaw) : null);
  const snapshot = {
    sensorOk, safetyOk,
    irMm,
    postureRaw: postureRaw === undefined || postureRaw === null ? null : postureRaw,
    postureKnown: posture.known,
    postureCode: posture.code,
    postureName: posture.name,
    postureFallen: posture.fallen,
    postureAgeMs,
    fallDetected: typeof combined.fallDetected === 'boolean' ? combined.fallDetected : null,
    lastFallAt: combined.lastFallAt !== undefined ? combined.lastFallAt : null,
    obstacle: typeof combined.obstacle === 'boolean' ? combined.obstacle : null,
    obstacleThresholdMm: combined.obstacleThresholdMm !== undefined ? combined.obstacleThresholdMm : null,
  };
  return { endpoints: { sensor: sensorOk, safety: safetyOk }, snapshot };
}

function evaluateSafety(snapshot, cfg) {
  const warnings = [];
  const result = { ok: true, code: '', message: '', warnings, snapshot };
  const abort = (code, message) => {
    if (!result.ok) return;
    result.ok = false; result.code = code; result.message = message;
  };
  if (!snapshot || (!snapshot.sensorOk && !snapshot.safetyOk)) {
    warnings.push({ code: 'sensor_unavailable', message: '传感器/安全接口不可用，继续执行但未做实时安全判定' });
    return result;
  }
  const stale = typeof snapshot.postureAgeMs === 'number' && snapshot.postureAgeMs >= 0 && snapshot.postureAgeMs > cfg.postureStaleMs;
  if (snapshot.fallDetected === true) {
    abort('fall_detected', `检测到跌倒（fallDetected=true${snapshot.postureKnown ? `，posture=${snapshot.postureCode !== null ? snapshot.postureCode : snapshot.postureName}` : ''}）`);
  } else if (snapshot.postureKnown && stale) {
    warnings.push({ code: 'posture_stale', message: `姿态数据已过期（postureAgeMs=${snapshot.postureAgeMs} > ${cfg.postureStaleMs}），跳过姿态跌倒判定` });
  } else if (snapshot.postureKnown && snapshot.postureFallen) {
    abort('fall_detected', `检测到跌倒姿态（posture=${snapshot.postureCode !== null ? snapshot.postureCode : snapshot.postureName}）`);
  } else if (!snapshot.postureKnown) {
    warnings.push({ code: 'posture_unknown', message: '姿态未知或不可用，跳过姿态跌倒判定' });
  }
  if (snapshot.obstacle === true) {
    abort('obstacle_stop', `检测到前方障碍（obstacle=true${typeof snapshot.irMm === 'number' && snapshot.irMm > 0 ? `，irMm=${snapshot.irMm}` : ''}）`);
  } else if (cfg.minIrMm > 0) {
    if (!(typeof snapshot.irMm === 'number' && snapshot.irMm > 0)) {
      warnings.push({ code: 'ir_unavailable', message: `红外距离不可用，无法按 minIrMm=${cfg.minIrMm} 判定障碍` });
    } else if (snapshot.irMm < cfg.minIrMm) {
      abort('obstacle_stop', `检测到前方障碍（irMm=${snapshot.irMm} < minIrMm=${cfg.minIrMm}）`);
    }
  }
  return result;
}

async function runSafetyCheck({ sessionId, device, step, phase, cfg }) {
  const { endpoints, snapshot } = await readSafetySnapshot(device);
  const decision = evaluateSafety(snapshot, cfg);
  decision.endpoints = endpoints;
  if (decision.ok) {
    for (const w of decision.warnings) {
      event(sessionId, 'safety', { phase, ok: true, warning: true, code: w.code, message: w.message, snapshot, endpoints });
      db.audit({
        actorId: null, actorName: 'job-safety', action: 'job.safety.warning', target: device.sn,
        detail: { sessionId, stepSeq: step ? step.seq : null, stepId: step ? step.id : null, phase, code: w.code, message: w.message, snapshot },
      });
    }
  }
  return decision;
}

async function stopRobotForSafety(device) {
  const types = ['stop', 'stop-motion'];
  const responses = await Promise.all(types.map((type) => hub.command(device.sn, type, {}, 5000).catch((e) => ({ ok: false, data: { ok: false, error: e.message } }))));
  return types.map((type, i) => {
    const r = responses[i] || {};
    return { type, ok: !!r.ok && !(r.data && r.data.ok === false), status: r.status || 0 };
  });
}

async function abortForSafety({ sessionId, device, step, phase, decision, cfg, extra = {} }) {
  const stop = await stopRobotForSafety(device);
  const message = `${decision.code}: ${decision.message}`;
  if (step && step.id) {
    db.run('UPDATE job_steps SET status=?, error=?, ended_at=? WHERE id=?', 'failed', message.slice(0, 500), now(), step.id);
  }
  const detail = { sessionId, stepSeq: step ? step.seq : null, stepId: step ? step.id : null, phase, code: decision.code, message: decision.message, snapshot: decision.snapshot, config: cfg, stop, ...extra };
  event(sessionId, 'safety', { phase, ok: false, code: decision.code, message: decision.message, snapshot: decision.snapshot, config: cfg, stop, ...extra });
  db.audit({ actorId: null, actorName: 'job-safety', action: 'job.safety.abort', target: device.sn, detail });
  fail(sessionId, Object.assign(new Error(message), { code: decision.code }), decision.code);
}

async function blockMove({ sessionId, device, step, phase = 'pre', violation, plan, cfg, state, mock, snapshot = null }) {
  const stop = mock ? [] : await stopRobotForSafety(device);
  const message = `${violation.code}: ${violation.message}`;
  if (step && step.id) {
    db.run('UPDATE job_steps SET status=?, error=?, ended_at=? WHERE id=?', 'failed', message.slice(0, 500), now(), step.id);
  }
  const extra = {
    rule: violation.rule || '', tool: plan ? plan.tool : '', dir: plan ? plan.dir : '',
    plannedMoveSteps: plan ? plan.planned : null, plannedSteps: plan ? plan.planned : null,
    isTurn: !!(plan && plan.isTurn),
    moveStepsUsed: Math.max(0, Number(state.moveStepsUsed) || 0),
    turnStepsUsed: Math.max(0, Number(state.turnStepsUsed) || 0),
    maxMoveSteps: cfg.maxMoveSteps, maxTurnSteps: cfg.maxTurnSteps,
    allowedMoveDirs: cfg.allowedMoveDirs, denyMove: !!cfg.denyMove, mock: !!mock,
    ...(violation.dimension ? { dimension: violation.dimension } : {}),
    ...(violation.used !== undefined ? { used: violation.used } : {}),
    ...(violation.limit !== undefined ? { limit: violation.limit } : {}),
  };
  const detail = {
    sessionId, stepSeq: step ? step.seq : null, stepId: step ? step.id : null, phase,
    code: violation.code, message: violation.message, snapshot, config: cfg, stop, ...extra,
  };
  event(sessionId, 'safety', {
    phase, ok: false, code: violation.code, message: violation.message, snapshot, config: cfg, stop,
    moveBlocked: true, ...extra,
  });
  db.audit({ actorId: null, actorName: 'job-safety', action: 'job.safety.move_blocked', target: device.sn, detail });
  fail(sessionId, Object.assign(new Error(message), { code: violation.code }), violation.code);
}

function suspendOffline({ sessionId, device, step, def, result, callId, phase = 'tool' }) {
  const ts = now();
  const s0 = db.get('SELECT * FROM job_sessions WHERE id = ?', sessionId);
  if (!s0 || ['completed', 'failed', 'aborted'].includes(s0.status)) return false;
  closeActiveTiming(sessionId, ts);
  const s = db.get('SELECT * FROM job_sessions WHERE id = ?', sessionId);
  const curStep = step && step.id ? db.get('SELECT seq, retry_count FROM job_steps WHERE id = ?', step.id) : null;
  const code = result.code || 'offline';
  const ctx = parseJson(s.context_json, {});
  ctx.offline = true;
  ctx.reason = code;
  ctx.offlineReason = code;
  ctx.offlineAt = ts;
  ctx.offlineStepSeq = curStep ? curStep.seq : (step && step.seq);
  ctx.offlineTool = def ? def.tool : '';
  ctx.offlineError = String(result.error || '').slice(0, 300);
  ctx.offlineRetryCount = curStep ? Number(curStep.retry_count) || 0 : (Number(step && step.retry_count) || 0);
  db.run('UPDATE job_sessions SET status=?, error=NULL, last_heartbeat_at=?, context_json=? WHERE id=?', 'paused', ts, toJson(ctx), sessionId);
  if (step && step.id) db.run('UPDATE job_steps SET status=?, error=NULL WHERE id=?', 'pending', step.id);
  if (callId) db.run('UPDATE job_tool_calls SET status=?, finished_at=NULL WHERE id=?', 'pending', callId);
  event(sessionId, 'offline', {
    phase, code, error: result.error || '', stepId: step && step.id, seq: ctx.offlineStepSeq,
    tool: ctx.offlineTool, retryCount: ctx.offlineRetryCount,
    message: '设备/服务不可达，会话已挂起，恢复后请 resume',
  });
  event(sessionId, 'status', { status: 'paused', reason: 'offline', offline: true, code });
  db.audit({
    actorId: null, actorName: 'job-runtime', action: 'job.session.offline', target: device.sn,
    detail: { sessionId, stepSeq: ctx.offlineStepSeq, stepId: step && step.id, tool: ctx.offlineTool, phase, code, error: ctx.offlineError, retryCount: ctx.offlineRetryCount },
  });
  return true;
}

function start(sessionId) {
  setImmediate(() => loop(sessionId).catch((e) => fail(sessionId, e)));
}

async function loop(sessionId) {
  const s = db.get('SELECT * FROM job_sessions WHERE id = ?', sessionId);
  if (!s) return;
  if (!['created', 'running', 'planning'].includes(s.status)) return;
  const device = db.get('SELECT * FROM devices WHERE id = ?', s.device_id);
  if (!device) return fail(sessionId, new Error('设备不存在'));
  const jobRow = db.get('SELECT * FROM job_definitions WHERE id = ?', s.job_id);
  const fallbackManifest = manifestForJob(jobRow);
  const version = db.get('SELECT * FROM job_versions WHERE job_id = ? AND version = ?', s.job_id, s.job_version);
  const vm = parseJson(version && version.manifest_json, {}) || {};
  const steps = Array.isArray(vm.steps) && vm.steps.length ? vm.steps : fallbackManifest.steps;
  const params = applyParamDefaults(vm.paramsSchema, parseJson(s.params_json, {}));
  const mock = params.mock === true;
  const safetyCfg = resolveSafetyConfig(params, parseJson(version && version.guards_json, {}) || {});
  const safetyState = Object.assign({ moveStepsUsed: 0, turnStepsUsed: 0 }, (parseJson(s.context_json, {}).safety || {}));
  safetyState.moveStepsUsed = Math.max(0, Number(safetyState.moveStepsUsed) || 0);
  safetyState.turnStepsUsed = Math.max(0, Number(safetyState.turnStepsUsed) || 0);
  const persistSafetyState = () => {
    const latest = db.get('SELECT context_json FROM job_sessions WHERE id = ?', sessionId);
    const ctx = parseJson(latest && latest.context_json, {});
    ctx.safety = Object.assign({}, (ctx.safety || {}), { moveStepsUsed: safetyState.moveStepsUsed, turnStepsUsed: safetyState.turnStepsUsed });
    db.run('UPDATE job_sessions SET context_json = ? WHERE id = ?', toJson(ctx), sessionId);
  };
  const jobConfig = parseJson(jobRow && jobRow.config_json, {});
  const resolvedBudget = budgetLib.mergeBudgetConfig(
    db.kvGet('job.budget', {}), jobConfig, parseJson(version && version.guards_json, {}), params
  );
  const sCtx = parseJson(s.context_json, {});
  const prevBudget = sCtx.budget && typeof sCtx.budget === 'object' ? sCtx.budget : {};
  const budgetState = Object.assign({
    config: resolvedBudget,
    toolCallsUsed: 0,
    costUnitsUsed: 0,
    consecutiveFailures: 0,
    totalFailures: 0,
    circuitBreakerTrips: 0,
    costByTool: {},
    lastFailureCode: '',
    lastFailureAt: 0,
    exceeded: '',
    exceededDetail: null,
    circuit: null,
  }, prevBudget);
  budgetState.config = Object.assign({}, resolvedBudget, prevBudget.config && typeof prevBudget.config === 'object' ? prevBudget.config : {});
  budgetState.costByTool = budgetState.costByTool && typeof budgetState.costByTool === 'object' ? budgetState.costByTool : {};
  const persistBudget = () => {
    const latest = db.get('SELECT context_json FROM job_sessions WHERE id = ?', sessionId);
    const ctx = parseJson(latest && latest.context_json, {});
    ctx.budget = budgetState;
    db.run('UPDATE job_sessions SET context_json = ? WHERE id = ?', toJson(ctx), sessionId);
  };
  const startedAt = Number(s.started_at) || now();
  const failBudget = (step, info) => {
    const ts = now();
    budgetState.exceeded = info.code;
    budgetState.exceededDetail = Object.assign({}, info, { stepSeq: step ? step.seq : null, stepId: step ? step.id : null, at: ts });
    persistBudget();
    const message = `${info.code}: ${info.message}`;
    if (step && step.id) db.run('UPDATE job_steps SET status=?, error=?, ended_at=? WHERE id=?', 'failed', message.slice(0, 500), ts, step.id);
    event(sessionId, 'budget', Object.assign({ kind: 'exceeded', code: info.code }, info, { stepSeq: step ? step.seq : null, stepId: step ? step.id : null }));
    const action = info.code === 'duration_exceeded' ? 'job.budget.duration_exceeded' : 'job.budget.exceeded';
    db.audit({
      actorId: null, actorName: 'job-budget', action, target: device.sn,
      detail: {
        sessionId, stepSeq: step ? step.seq : null, stepId: step ? step.id : null, code: info.code, dimension: info.dimension,
        used: info.used, limit: info.limit, planned: info.planned || 0, tool: info.tool || '', stage: info.stage || '', message: info.message,
        wallDurationMs: info.wallDurationMs !== undefined ? info.wallDurationMs : null,
        activeDurationMs: info.activeDurationMs !== undefined ? info.activeDurationMs : null,
      },
    });
    fail(sessionId, Object.assign(new Error(message), { code: info.code }), info.code);
  };
  const checkDuration = (step, stage) => {
    const ts = now();
    const timing = activeTimingSnapshot(sessionId, ts);
    const activeMs = timing.activeMs;
    const wallMs = Math.max(0, ts - startedAt);
    const limit = Number(budgetState.config.maxDurationMs);
    if (activeMs > limit) {
      failBudget(step, {
        code: 'duration_exceeded', dimension: 'maxDurationMs', used: activeMs, limit,
        wallDurationMs: wallMs, activeDurationMs: activeMs,
        message: `任务活跃时长超出预算（活跃 ${Math.round(activeMs)}ms > 上限 ${limit}ms，墙钟 ${wallMs}ms）`,
        stage, tool: step ? (step.tool || '') : '',
      });
      return false;
    }
    return true;
  };
  const tripCircuit = (step, toolName, result) => {
    const threshold = Number(budgetState.config.failureThreshold) || 0;
    const policy = budgetState.config.failurePolicy === 'pause' ? 'pause' : 'fail';
    const ts = now();
    const failures = Number(budgetState.consecutiveFailures) || 0;
    budgetState.circuitBreakerTrips = (Number(budgetState.circuitBreakerTrips) || 0) + 1;
    budgetState.circuit = { open: true, policy, reason: 'circuit_breaker_open', failures, threshold, trippedAt: ts, lastError: result.error || '', lastCode: result.code || '' };
    const message = `连续失败达到阈值（${failures}/${threshold}，策略 ${policy}${result.code ? `，最后错误 ${result.code}` : ''}）`;
    event(sessionId, 'budget', { kind: 'circuit_open', code: 'circuit_breaker_open', policy, failures, threshold, tool: toolName, stepSeq: step.seq, stepId: step.id, message, lastError: result.error || '', lastCode: result.code || '' });
    db.audit({
      actorId: null, actorName: 'job-budget', action: 'job.budget.circuit_open', target: device.sn,
      detail: { sessionId, stepSeq: step.seq, stepId: step.id, tool: toolName, policy, failures, threshold, lastCode: result.code || '', lastError: result.error || '', message },
    });
    persistBudget();
    if (policy === 'pause') {
      closeActiveTiming(sessionId, ts);
      db.run('UPDATE job_steps SET status=?, error=NULL WHERE id=?', 'pending', step.id);
      db.run('UPDATE job_sessions SET status=?, error=NULL, last_heartbeat_at=? WHERE id=?', 'paused', ts, sessionId);
      event(sessionId, 'status', { status: 'paused', reason: 'circuit_breaker', policy, threshold, failures, code: 'circuit_breaker_open' });
    } else {
      db.run('UPDATE job_steps SET status=?, error=?, ended_at=? WHERE id=?', 'failed', `circuit_breaker_open: ${message}`.slice(0, 500), ts, step.id);
      fail(sessionId, Object.assign(new Error(`circuit_breaker_open: ${message}`), { code: 'circuit_breaker_open' }), 'circuit_breaker_open');
    }
  };
  persistBudget();
  const runStartedAt = now();
  db.run('UPDATE job_sessions SET status = ?, last_heartbeat_at = ? WHERE id = ?', RUNNING, runStartedAt, sessionId);
  openActiveTiming(sessionId, runStartedAt);
  event(sessionId, 'status', { status: RUNNING });
  for (const def of steps) {
    const cur = db.get('SELECT * FROM job_sessions WHERE id = ?', sessionId);
    if (!cur || ['paused', 'aborted', 'completed', 'failed'].includes(cur.status)) return;
    if (cur.status === 'waiting_approval') { closeActiveTiming(sessionId); return; }
    if (Number(def.seq) > guards.maxSteps) return fail(sessionId, new Error('守卫：超出最大步数'));
    if (!checkDuration(null, 'between_steps')) return;
    let step = db.get('SELECT * FROM job_steps WHERE session_id = ? AND seq = ?', sessionId, def.seq);
    if (step && step.status === 'done') continue;
    if (!step) {
      step = { id: crypto.randomUUID(), retry_count: 0 };
      db.run('INSERT INTO job_steps (id,session_id,seq,kind,title,status,input_json,started_at) VALUES (?,?,?,?,?,?,?,?)',
        step.id, sessionId, def.seq, def.kind, def.title, 'running', toJson({ tool: def.tool, args: def.args || {} }), now());
      event(sessionId, 'step', { stepId: step.id, seq: def.seq, title: def.title, status: 'running' });
    } else {
      db.run('UPDATE job_steps SET status = ?, started_at = COALESCE(started_at, ?) WHERE id = ?', 'running', now(), step.id);
      event(sessionId, 'step', { stepId: step.id, seq: def.seq, title: def.title, status: 'running' });
    }
    const toolDef = db.get('SELECT * FROM job_tools WHERE name = ?', def.tool);
    if (!toolDef) return fail(sessionId, new Error(`工具未注册：${def.tool}`));
    const needsApproval = def.requiresApproval === true || Number(toolDef.requires_approval) === 1;
    if (needsApproval) {
      const approval = db.get('SELECT * FROM job_approvals WHERE session_id = ? AND step_id = ? ORDER BY requested_at DESC LIMIT 1', sessionId, step.id);
      if (!approval) {
        const apId = crypto.randomUUID();
        db.run('INSERT INTO job_approvals (id,session_id,step_id,risk_level,title,detail,status,requested_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?)',
          apId, sessionId, step.id, toolDef.risk_level || 'high', def.title || '需要审批', `${def.title}：${def.tool}`, 'pending', now(), now() + APPROVAL_TTL_MS);
        db.run('UPDATE job_sessions SET status = ? WHERE id = ?', 'waiting_approval', sessionId);
        closeActiveTiming(sessionId);
        event(sessionId, 'approval', { approvalId: apId, status: 'pending', stepId: step.id, title: def.title });
        return;
      }
      if (approval.status === 'pending') {
        db.run('UPDATE job_sessions SET status = ? WHERE id = ?', 'waiting_approval', sessionId);
        closeActiveTiming(sessionId);
        event(sessionId, 'status', { status: 'waiting_approval', approvalId: approval.id, waiting: true });
        return;
      }
      if (approval.status !== 'approved') {
        db.run('UPDATE job_steps SET status=?, error=? WHERE id=?', 'failed', '审批被拒绝或超时', step.id);
        return fail(sessionId, new Error('审批被拒绝或超时'));
      }
    }
    const args = Object.assign({}, renderArgs(def.args || {}, params), def.tool === 'ask' ? { timeoutMs: 8000 } : {});
    const idem = `${sessionId}:${def.seq}:${def.tool}`;
    let call = db.get('SELECT * FROM job_tool_calls WHERE idempotency_key = ?', idem);
    const needsFreshCall = !(call && (call.status === 'done' || call.status === 'denied'));
    if (!checkDuration(step, 'pre_tool')) return;
    if (needsFreshCall) {
      const maxCalls = Number(budgetState.config.maxToolCalls);
      const callsUsed = Number(budgetState.toolCallsUsed) || 0;
      if (callsUsed + 1 > maxCalls) {
        failBudget(step, {
          code: 'budget_exceeded', dimension: 'maxToolCalls', used: callsUsed, limit: maxCalls, planned: 1,
          message: `工具调用次数将超出预算（已用 ${callsUsed} + 1 > 上限 ${maxCalls}）`, tool: def.tool, stage: 'pre_tool',
        });
        return;
      }
      const plannedCost = budgetLib.toolCost(budgetState.config, def.tool);
      const maxCost = Number(budgetState.config.maxCostUnits);
      const costUsed = Number(budgetState.costUnitsUsed) || 0;
      if (costUsed + plannedCost > maxCost) {
        failBudget(step, {
          code: 'budget_exceeded', dimension: 'maxCostUnits', used: costUsed, limit: maxCost, planned: plannedCost,
          message: `成本预算将超出上限（已用 ${costUsed} + 本次 ${plannedCost} > 上限 ${maxCost}，工具 ${def.tool}）`, tool: def.tool, stage: 'pre_tool',
        });
        return;
      }
    }
    let preSnapshot = null;
    if (!mock) {
      const pre = await runSafetyCheck({ sessionId, device, step, phase: 'pre', cfg: safetyCfg });
      if (!pre.ok) {
        await abortForSafety({ sessionId, device, step, phase: 'pre', decision: pre, cfg: safetyCfg });
        return;
      }
      preSnapshot = pre.snapshot;
    }
    const moveCheck = evaluateMoveConstraints(def, args, safetyCfg, safetyState);
    if (moveCheck.violation) {
      await blockMove({
        sessionId, device, step, phase: 'pre', violation: moveCheck.violation, plan: moveCheck.plan,
        cfg: safetyCfg, state: safetyState, mock, snapshot: preSnapshot,
      });
      return;
    }
    let result;
    let freshToolRun = false;
    let freshCallId = null;
    let offlineFailure = false;
    if (call && call.status === 'done') {
      result = parseJson(call.result_json, { ok: true, data: {} });
      event(sessionId, 'tool', { tool: def.tool, cached: true, toolCallId: call.id });
    } else if (call && call.status === 'denied') {
      return fail(sessionId, new Error('工具调用被拒绝'));
    } else {
      freshToolRun = true;
      const callId = call ? call.id : crypto.randomUUID();
      freshCallId = callId;
      if (!call) db.run('INSERT INTO job_tool_calls (id,session_id,step_id,tool,args_json,status,risk_level,approval_id,idempotency_key,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        callId, sessionId, step.id, def.tool, toJson(args), 'running', toolDef.risk_level, needsApproval ? db.get('SELECT id FROM job_approvals WHERE session_id=? AND step_id=? ORDER BY requested_at DESC LIMIT 1', sessionId, step.id).id : null, idem, now());
      else db.run('UPDATE job_tool_calls SET status=? WHERE id=?', 'running', callId);
      const started = Date.now();
      result = await jobTools.execute({ dbi: db, device, name: def.tool, args, sessionId, stepId: step.id, mock });
      offlineFailure = !mock && isOfflineFailure(result);
      const callCost = budgetLib.toolCost(budgetState.config, def.tool);
      budgetState.toolCallsUsed = (Number(budgetState.toolCallsUsed) || 0) + 1;
      budgetState.costUnitsUsed = Math.round(((Number(budgetState.costUnitsUsed) || 0) + callCost) * 1000) / 1000;
      const tb = budgetState.costByTool[def.tool] || { calls: 0, costUnits: 0 };
      tb.calls = (Number(tb.calls) || 0) + 1;
      tb.costUnits = Math.round(((Number(tb.costUnits) || 0) + callCost) * 1000) / 1000;
      budgetState.costByTool[def.tool] = tb;
      if (result.ok) {
        budgetState.consecutiveFailures = 0;
      } else if (!offlineFailure) {
        budgetState.consecutiveFailures = (Number(budgetState.consecutiveFailures) || 0) + 1;
        budgetState.totalFailures = (Number(budgetState.totalFailures) || 0) + 1;
        budgetState.lastFailureCode = result.code || 'tool_failed';
        budgetState.lastFailureAt = now();
      }
      persistBudget();
      db.run('UPDATE job_tool_calls SET result_json=?, status=?, latency_ms=?, finished_at=? WHERE id=?',
        toJson(result), offlineFailure ? 'pending' : (result.ok ? 'done' : 'failed'), result.latencyMs || (Date.now() - started), offlineFailure ? null : now(), callId);
      if (!offlineFailure) event(sessionId, result.ok ? 'tool' : 'error', { tool: def.tool, toolCallId: callId, ok: result.ok, error: result.error, code: result.code, data: result.data });
    }
    if (offlineFailure) {
      suspendOffline({ sessionId, device, step, def, result, callId: freshCallId, phase: 'tool' });
      return;
    }
    if (!result.ok) {
      const threshold = Number(budgetState.config.failureThreshold) || 0;
      if (threshold > 0 && (Number(budgetState.consecutiveFailures) || 0) >= threshold) {
        tripCircuit(step, def.tool, result);
        return;
      }
    }
    if (!mock) {
      const post = await runSafetyCheck({ sessionId, device, step, phase: 'post', cfg: safetyCfg });
      if (!post.ok) {
        await abortForSafety({ sessionId, device, step, phase: 'post', decision: post, cfg: safetyCfg });
        return;
      }
    }
    if (freshToolRun && result.ok) {
      const plan = moveCheck.plan || movePlanFor(def, args);
      if (plan) {
        if (plan.tool === 'move') safetyState.moveStepsUsed += plan.planned;
        if (plan.isTurn) safetyState.turnStepsUsed += plan.planned;
        persistSafetyState();
      }
    }
    if (def.kind === 'observe') {
      if (result.ok && result.data && (result.data.detections || result.data.faces)) {
        db.run('INSERT INTO job_observations (id,session_id,step_id,source,kind,payload_json,created_at) VALUES (?,?,?,?,?,?,?)',
          crypto.randomUUID(), sessionId, step.id, def.tool === 'who_is_there' ? 'face' : 'vision', def.tool === 'who_is_there' ? 'face' : 'detection', toJson(result.data), now());
        event(sessionId, 'observation', { source: def.tool, data: result.data });
      }
    }
    if (!result.ok) {
      const retries = def.retries === undefined ? 0 : Number(def.retries);
      if ((step.retry_count || 0) < retries) {
        db.run('UPDATE job_steps SET retry_count = retry_count + 1, status = ? WHERE id = ?', 'pending', step.id);
        event(sessionId, 'step', { stepId: step.id, status: 'retrying', retry: step.retry_count + 1 });
        return loop(sessionId);
      }
      db.run('UPDATE job_steps SET status=?, error=?, ended_at=? WHERE id=?', 'failed', result.error || '工具失败', now(), step.id);
      event(sessionId, 'step', { stepId: step.id, status: 'failed', error: result.error });
      return fail(sessionId, new Error(result.error || '工具失败'), result.code);
    }
    db.run('UPDATE job_steps SET status=?, output_json=?, ended_at=? WHERE id=?', 'done', toJson(result.data || {}), now(), step.id);
    event(sessionId, 'step', { stepId: step.id, seq: def.seq, status: 'done' });
    if (def.tool === 'log' && def.args && def.args.event === 'visit_purpose') {
      const askCall = db.get("SELECT result_json FROM job_tool_calls WHERE session_id = ? AND tool = 'ask' ORDER BY created_at DESC LIMIT 1", sessionId);
      const ask = parseJson(askCall && askCall.result_json, {});
      const payload = (ask.data || {});
      db.run('UPDATE job_tool_calls SET args_json=? WHERE idempotency_key=?', toJson({ event: 'visit_purpose', payload }), idem);
    }
  }
  closeActiveTiming(sessionId);
  db.run('UPDATE job_sessions SET status = ?, ended_at = ?, last_heartbeat_at = ? WHERE id = ?', 'completed', now(), now(), sessionId);
  event(sessionId, 'status', { status: 'completed' });
}

function fail(sessionId, err, code) {
  const s = db.get('SELECT * FROM job_sessions WHERE id = ?', sessionId);
  if (!s || ['completed', 'aborted'].includes(s.status)) return;
  const ts = now();
  closeActiveTiming(sessionId, ts);
  db.run('UPDATE job_sessions SET status=?, error=?, ended_at=? WHERE id=?', 'failed', String((err && err.message) || err || '失败').slice(0, 500), ts, sessionId);
  event(sessionId, 'error', { error: String((err && err.message) || err || '失败'), code: code || (err && err.code) || '' });
}

function pause(sessionId) {
  const s = db.get('SELECT * FROM job_sessions WHERE id = ?', sessionId);
  if (!s) throw Object.assign(new Error('会话不存在'), { code: 'session_not_found' });
  if (['completed', 'failed', 'aborted'].includes(s.status)) throw Object.assign(new Error('会话已结束'), { code: 'session_finished' });
  const ts = now();
  closeActiveTiming(sessionId, ts);
  db.run('UPDATE job_sessions SET status=?, last_heartbeat_at=? WHERE id=?', 'paused', ts, sessionId);
  event(sessionId, 'status', { status: 'paused' });
  return sessionView(db.get('SELECT * FROM job_sessions WHERE id = ?', sessionId));
}

function resume(sessionId) {
  const s = db.get('SELECT * FROM job_sessions WHERE id = ?', sessionId);
  if (!s) throw Object.assign(new Error('会话不存在'), { code: 'session_not_found' });
  if (!['paused', 'waiting_approval', 'running', 'created'].includes(s.status)) throw Object.assign(new Error('当前状态不可恢复'), { code: 'not_resumable' });
  const ctx = parseJson(s.context_json, {});
  const wasOffline = ctx.offline === true;
  const ts = now();
  if (wasOffline) {
    ctx.offline = false;
    ctx.resumedFromOffline = true;
    ctx.lastOfflineReason = ctx.reason || ctx.offlineReason || '';
    ctx.reason = '';
    ctx.offlineReason = '';
    ctx.offlineResumedAt = ts;
  }
  if (ctx.budget && ctx.budget.circuit && ctx.budget.circuit.open) {
    ctx.budget.lastCircuitReason = ctx.budget.circuit.reason || ctx.budget.circuit.lastCode || 'circuit_breaker_open';
    ctx.budget.circuit.open = false;
    ctx.budget.circuit.resumedAt = ts;
    ctx.budget.consecutiveFailures = 0;
    ctx.budget.resumedFromCircuit = true;
  }
  db.run('UPDATE job_sessions SET status=?, resume_count=resume_count+1, last_heartbeat_at=?, context_json=?, error=NULL WHERE id=?', RUNNING, ts, toJson(ctx), sessionId);
  openActiveTiming(sessionId, ts);
  event(sessionId, 'status', { status: RUNNING, resumed: true, offlineResumed: wasOffline });
  start(sessionId);
  return sessionView(db.get('SELECT * FROM job_sessions WHERE id = ?', sessionId));
}

function cancel(sessionId) {
  const s = db.get('SELECT * FROM job_sessions WHERE id = ?', sessionId);
  if (!s) throw Object.assign(new Error('会话不存在'), { code: 'session_not_found' });
  const ts = now();
  closeActiveTiming(sessionId, ts);
  db.run('UPDATE job_sessions SET status=?, ended_at=?, last_heartbeat_at=? WHERE id=?', 'aborted', ts, ts, sessionId);
  db.run("UPDATE job_approvals SET status='cancelled' WHERE session_id = ? AND status = 'pending'", sessionId);
  event(sessionId, 'status', { status: 'aborted' });
  return sessionView(db.get('SELECT * FROM job_sessions WHERE id = ?', sessionId));
}

function decideApproval(id, decision, note = '', decidedBy = 'admin') {
  const a = db.get('SELECT * FROM job_approvals WHERE id = ?', id);
  if (!a) throw Object.assign(new Error('审批不存在'), { code: 'approval_not_found' });
  if (a.status !== 'pending') throw Object.assign(new Error('审批已处理'), { code: 'approval_decided' });
  if (now() > Number(a.expires_at || 0)) {
    db.run('UPDATE job_approvals SET status=?, decided_at=?, decided_by=?, decision_note=? WHERE id=?', 'expired', now(), 'auto:timeout', '审批超时', id);
    event(a.session_id, 'approval', { approvalId: id, status: 'expired' });
    return null;
  }
  const ok = decision === 'approved';
  db.run('UPDATE job_approvals SET status=?, decided_at=?, decided_by=?, decision_note=? WHERE id=?', ok ? 'approved' : 'rejected', now(), decidedBy, String(note || '').slice(0, 300), id);
  db.run('UPDATE job_tool_calls SET status=? WHERE approval_id=?', ok ? 'pending' : 'denied', id);
  event(a.session_id, 'approval', { approvalId: id, status: ok ? 'approved' : 'rejected', decidedBy, note: String(note || '') });
  if (ok) resume(a.session_id);
  else fail(a.session_id, new Error('审批被拒绝'));
  return db.get('SELECT * FROM job_approvals WHERE id = ?', id);
}

function expireApprovals() {
  const rows = db.all("SELECT * FROM job_approvals WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at < ?", now());
  for (const a of rows) {
    db.run('UPDATE job_approvals SET status=?, decided_at=?, decided_by=?, decision_note=? WHERE id=?', 'expired', now(), 'auto:timeout', '审批超时', a.id);
    event(a.session_id, 'approval', { approvalId: a.id, status: 'expired' });
    fail(a.session_id, new Error('审批超时'));
  }
}

function recover() {
  try {
    const running = db.all("SELECT id FROM job_sessions WHERE status IN ('running','planning')");
    for (const s of running) {
      closeActiveTiming(s.id);
      db.run("UPDATE job_sessions SET status='paused', error='服务重启，需恢复' WHERE id=?", s.id);
      event(s.id, 'status', { status: 'paused', reason: 'service_restart' });
    }
  } catch { /* ignore */ }
}

ensureSeed();
recover();
setInterval(() => { try { expireApprovals(); } catch { /* ignore */ } }, 5000).unref();

module.exports = {
  manifest, inspectorManifest, guideManifest, meetingManifest, manifests, guards, ensureSeed, createSession, sessionView, stepView, event,
  pause, resume, cancel, decideApproval, expireApprovals, recover,
  resolveSafetyConfig, evaluateSafety, evaluateMoveConstraints, movePlanFor, normalizeMoveDir, parsePosture, readSafetySnapshot,
  suspendOffline, isOfflineFailure,
  activeTimingSnapshot, openActiveTiming, closeActiveTiming,
};
