'use strict';

const path = require('path');
const db = require('./db');
const hub = require('./hub-client');
const family = require('./family');
const kbSearch = require('./search');
const weather = require('./weather');
const { now, parseJson, toJson } = require('./util');
const { EXTRA } = require('./performance-programs');

const active = new Map();
const audioCache = new Map();
const AUDIO_CACHE_MS = 60 * 1000;

function audioStepName(step) {
  let file = String(step.file || '');
  if (!file && step.audioId) {
    const asset = db.get('SELECT * FROM audio_assets WHERE id = ?', Number(step.audioId));
    file = asset ? asset.file_name : '';
  }
  return path.basename(file).replace(/\.[^.]+$/, '');
}

function programAudioNames(program) {
  return [...new Set((Array.isArray(program.steps) ? program.steps : [])
    .filter((s) => s && s.type === 'audio')
    .map(audioStepName)
    .filter(Boolean))];
}

async function refreshAudioAvailability(device) {
  const cached = audioCache.get(device.id);
  if (cached && Date.now() - cached.at < AUDIO_CACHE_MS) return cached;
  const names = new Set();
  let error = '';
  try {
    const r = await hub.command(device.sn, 'music-list', {}, 8000);
    const raw = (r && (r.music || (r.data && r.data.music))) || [];
    if (!r || !r.ok || (r.data && r.data.ok === false)) {
      error = (r && r.data && (r.data.detail || r.data.error)) || r.error || '机器人音乐库不可读';
    } else if (!Array.isArray(raw)) {
      error = '机器人音乐库返回格式异常';
    } else {
      for (const item of raw) {
        const name = typeof item === 'string' ? item : (item && (item.name || item.file)) || '';
        if (name) names.add(String(name).replace(/\.mp3$/i, ''));
      }
    }
  } catch (e) {
    error = e.message;
  }
  const out = { names, at: Date.now(), error };
  audioCache.set(device.id, out);
  return out;
}

function audioAvailability(program, device) {
  const required = programAudioNames(program);
  if (!required.length) return null;
  const cached = audioCache.get(device.id);
  if (!cached) return null;
  if (cached.error) return { error: cached.error, required };
  const missing = required.filter((name) => !cached.names.has(name));
  return missing.length ? { missing, required } : null;
}

const SUPPORTED_VARS = ['name', 'date', 'greeting', 'weekday', 'festival', 'org', 'device', 'title', 'years', 'viewer'];
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const FESTIVALS = {
  '1-1': '元旦', '3-8': '妇女节', '5-1': '劳动节', '5-4': '青年节', '6-1': '儿童节',
  '7-1': '建党节', '8-1': '建军节', '9-10': '教师节', '10-1': '国庆节', '12-24': '平安夜', '12-25': '圣诞节',
};

function defaultVars(device) {
  const d = new Date();
  const owner = device && device.owner_app_user_id
    ? db.get('SELECT nickname FROM app_users WHERE id = ? AND status = ?', device.owner_app_user_id, 'active')
    : null;
  const org = device && device.org_id ? db.get('SELECT name FROM orgs WHERE id = ?', device.org_id) : null;
  const name = owner && owner.nickname && owner.nickname !== '微信用户' ? owner.nickname : '老班长';
  const hour = d.getHours();
  return {
    name,
    date: `${d.getMonth() + 1}月${d.getDate()}日`,
    greeting: hour < 11 ? '早上好' : hour < 18 ? '下午好' : '晚上好',
    weekday: WEEKDAYS[d.getDay()],
    festival: FESTIVALS[`${d.getMonth() + 1}-${d.getDate()}`] || '',
    org: (org && org.name) || '',
    device: (device && device.name) || '',
  };
}

function labelOf(step) {
  if (step.label) return step.label;
  if (step.type === 'say') return String(step.text || '').slice(0, 18);
  if (step.type === 'action') return `动作 ${step.name || step.actionId || ''}`;
  if (step.type === 'behavior') return `舞蹈 ${step.name || ''}`;
  if (step.type === 'expression') return `表情 ${step.name || ''}`;
  if (step.type === 'audio') return `音乐 ${step.title || step.file || ''}`;
  if (step.type === 'screen') return `字幕 ${step.text || ''}`;
  if (step.type === 'family') return step.label || '家人留言';
  if (step.type === 'policy') return `政策播报 ${step.query || ''}`.trim();
  if (step.type === 'weather') return `天气播报 ${step.city || '机构所在城市'}`;
  return step.type || '步骤';
}

function replaceVars(text, vars) {
  return String(text || '').replace(/\{\{(\w+)\}\}/g, (m, key) => {
    if (vars && vars[key] !== undefined) return String(vars[key]);
    if (key === 'name') return '老班长';
    return '';
  });
}

function dto(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    subtitle: row.subtitle || '',
    description: row.description || '',
    category: row.category,
    audiences: parseJson(row.audiences, ['c', 'b']),
    tags: parseJson(row.tags, []),
    cover: row.cover || 'jade',
    durationMs: row.duration_ms,
    minBattery: row.min_battery,
    needSpace: row.need_space,
    steps: parseJson(row.steps, []),
    stepCount: parseJson(row.steps, []).length,
    status: row.status,
    source: row.source || 'seed',
    version: Number(row.version) || 1,
    sortOrder: row.sort_order,
    updatedAt: row.updated_at || row.created_at,
  };
}

function runDto(row) {
  if (!row) return null;
  return {
    id: row.id,
    programId: row.program_id,
    programCode: row.program_code,
    deviceId: row.device_id,
    status: row.status,
    groupKey: row.group_key || '',
    triggerSource: row.trigger_source || 'manual',
    currentIndex: row.current_index,
    currentLabel: row.current_label || '',
    progress: row.progress,
    trace: parseJson(row.trace, []),
    error: row.error || '',
    startedAt: row.started_at,
    endedAt: row.ended_at || null,
  };
}

function listPrograms({ audience = '', status = 'published' } = {}) {
  const rows = db.all(
    `SELECT * FROM performance_programs ${status ? 'WHERE status = ?' : ''} ORDER BY sort_order, id`,
    ...(status ? [status] : [])
  );
  const list = rows.map(dto);
  if (!audience) return list;
  return list.filter((p) => p.audiences.includes(audience));
}

function getProgram(code) {
  return dto(db.get('SELECT * FROM performance_programs WHERE code = ?', String(code || '')));
}

function deviceState(deviceId) {
  return db.get('SELECT * FROM device_state WHERE device_id = ?', deviceId) || {};
}

function eligibility(program, device) {
  const st = deviceState(device.id);
  if (!st.online) return { eligible: false, reason: '机器人当前离线', battery: st.battery === undefined ? null : st.battery, online: false };
  if (st.battery !== null && st.battery !== undefined && Number(st.battery) < Number(program.minBattery)) {
    return { eligible: false, reason: `电量 ${st.battery}%，开演需 ≥${program.minBattery}%`, battery: Number(st.battery), online: true };
  }
  const audio = audioAvailability(program, device);
  if (audio && audio.error) {
    return { eligible: false, reason: `无法读取机器人音乐库：${audio.error}`, battery: st.battery === undefined ? null : st.battery, online: true, audioMissing: audio.required };
  }
  if (audio && audio.missing && audio.missing.length) {
    return { eligible: false, reason: `机器人音乐库缺少音频：${audio.missing.slice(0, 3).join('、')}`, battery: st.battery === undefined ? null : st.battery, online: true, audioMissing: audio.missing };
  }
  return { eligible: true, reason: '', battery: st.battery === undefined ? null : st.battery, online: true };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sleepUntil(runId, at, finalAt) {
  const t0 = Date.now();
  const startedAt = finalAt.startedAt;
  for (;;) {
    const a = active.get(finalAt.deviceId);
    if (!a || a.runId !== runId || a.cancelled) return false;
    const elapsed = Date.now() - startedAt;
    if (elapsed >= at) return true;
    await sleep(Math.min(250, Math.max(20, at - elapsed)));
  }
}

function commandOk(r) {
  return !!(r && r.ok && (!r.data || r.data.ok !== false));
}

function commandError(r) {
  if (!r) return '设备无响应';
  const data = r.data || {};
  const text = data.error || data.detail || data.message || r.error
    || (typeof data === 'string' ? data : '')
    || (r.text ? String(r.text).slice(0, 200) : '');
  if (text) return String(text).slice(0, 300);
  if (r.ok === false) return `设备返回失败${r.code ? `（${r.code}）` : ''}`;
  return `HTTP ${r.status || 200}，设备未返回错误详情`;
}

async function execStep(step, device, vars) {
  const started = Date.now();
  const base = { at: Number(step.at) || 0, type: step.type, label: labelOf(step), status: 'ok', detail: '' };
  try {
    if (step.type === 'say') {
      const text = replaceVars(String(step.text || '').slice(0, 300), vars);
      if (!text) { base.status = 'error'; base.detail = '播报文本为空'; return base; }
      const r = await hub.command(device.sn, 'say', { text }, 20000);
      base.status = commandOk(r) ? 'ok' : 'error';
      base.detail = commandOk(r) ? '已播报' : commandError(r);
      return base;
    }
    if (step.type === 'action') {
      const name = String(step.name || step.actionId || '');
      if (!name) { base.status = 'error'; base.detail = '动作名称为空'; return base; }
      const custom = step.custom !== undefined ? !!step.custom : /^(jq_|cer_)/.test(name) || name === 'juntaiquan_1';
      const r = await hub.command(device.sn, custom ? 'custom-action' : 'action', { name }, 60000);
      base.status = commandOk(r) ? 'ok' : 'error';
      base.detail = commandOk(r) ? `动作 ${name} 已执行` : commandError(r);
      return base;
    }
    if (step.type === 'behavior') {
      const name = String(step.name || '');
      if (!name) { base.status = 'error'; base.detail = '舞蹈名称为空'; return base; }
      const r = await hub.command(device.sn, 'behavior', { name }, 60000);
      base.status = commandOk(r) ? 'ok' : 'error';
      base.detail = commandOk(r) ? `舞蹈 ${name} 已执行` : commandError(r);
      return base;
    }
    if (step.type === 'expression') {
      const name = String(step.name || step.key || '');
      if (!name) { base.status = 'error'; base.detail = '表情名称为空'; return base; }
      const r = await hub.command(device.sn, 'expression', { name }, 15000);
      base.status = commandOk(r) ? 'ok' : 'error';
      base.detail = commandOk(r) ? `表情 ${name} 已播放` : commandError(r);
      return base;
    }
    if (step.type === 'audio') {
      let file = String(step.file || '');
      if (!file && step.audioId) {
        const asset = db.get('SELECT * FROM audio_assets WHERE id = ?', Number(step.audioId));
        file = asset ? asset.file_name : '';
      }
      if (!file) { base.status = 'error'; base.detail = '音频文件不存在'; return base; }
      const r = await hub.command(device.sn, 'play-audio', { file, volume: step.volume || 0.7 }, 60000);
      base.status = commandOk(r) ? 'ok' : 'error';
      base.detail = commandOk(r) ? `音乐 ${step.title || file} 已下发` : commandError(r);
      return base;
    }
    if (step.type === 'screen') {
      const text = replaceVars(String(step.text || '').slice(0, 40), vars);
      if (!text) { base.status = 'skipped'; base.detail = '字幕为空'; return base; }
      const r = await hub.command(device.sn, 'screen', { text }, 8000);
      const ok = commandOk(r);
      const detail = ok ? `字幕 ${text}` : commandError(r);
      const unsupported = !ok && /不支持|not found|unknown device api/i.test(detail);
      base.status = ok ? 'ok' : (unsupported ? 'skipped' : 'error');
      base.detail = unsupported ? '端侧字幕接口未启用（Companion 0.9.16+ 可用）' : detail;
      return base;
    }
    if (step.type === 'family') {
      const out = await family.playLatest(device, { messageId: step.messageId });
      if (out.skipped) {
        base.status = 'skipped';
        base.detail = out.reason || '暂无待播放的家人留言';
        return base;
      }
      base.status = out.ok ? 'ok' : 'error';
      const voiceLabel = out.voice === 'family' ? '家人音色' : out.voice === 'original' ? '原声' : out.voice === 'persona' ? '云班长音色' : '';
      base.detail = out.ok
        ? `家人留言已播放：${(out.message && out.message.fromName) || '家人'}${voiceLabel ? `（${voiceLabel}）` : ''}`
        : (out.error || '家人留言播放失败');
      return base;
    }
    if (step.type === 'policy') {
      const query = replaceVars(String(step.query || '').slice(0, 80), vars).trim();
      if (!query) { base.status = 'skipped'; base.detail = '政策主题为空'; return base; }
      const today = new Date().toISOString().slice(0, 10);
      const docs = db.all("SELECT * FROM kb_docs WHERE status = 'published' AND (expires_at IS NULL OR expires_at = '' OR expires_at >= ?)", today);
      const hits = kbSearch.search(docs, query, 3);
      if (!hits.length) {
        base.status = 'skipped';
        base.detail = `未找到与「${query}」相关的已发布政策知识`;
        return base;
      }
      const hit = hits[0];
      const text = `关于${hit.title}：${hit.excerpt}`.slice(0, 300);
      const r = await hub.command(device.sn, 'say', { text }, 20000);
      const ok = commandOk(r);
      base.status = ok ? 'ok' : 'error';
      base.detail = ok
        ? `政策播报：${hit.title}（${hit.source_dept || '知识库'}${hit.publish_date ? ` · ${hit.publish_date}` : ''}）`
        : commandError(r);
      return base;
    }
    if (step.type === 'weather') {
      const city = replaceVars(String(step.city || '').slice(0, 40), vars).trim();
      const out = await weather.getForDevice(device, city);
      if (!out.ok) {
        base.status = 'skipped';
        base.detail = `天气播报跳过：${out.error}`;
        return base;
      }
      const day = vars && vars.date ? `${vars.date}，` : '';
      const text = `今天是${day}${out.text}`.slice(0, 300);
      const r = await hub.command(device.sn, 'say', { text }, 20000);
      const ok = commandOk(r);
      base.status = ok ? 'ok' : 'error';
      base.detail = ok
        ? `天气播报：${out.cityText} · ${out.weather} · Open-Meteo${out.cached ? '（缓存）' : ''}`
        : commandError(r);
      return base;
    }
    base.status = 'skipped';
    base.detail = `未知步骤 ${step.type}`;
    return base;
  } catch (e) {
    base.status = 'error';
    base.detail = e.message;
    return base;
  } finally {
    base.latencyMs = Date.now() - started;
  }
}

function updateRun(runId, patch) {
  const fields = [];
  const args = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    fields.push(`${k} = ?`);
    args.push(v);
  }
  if (!fields.length) return;
  args.push(runId);
  db.run(`UPDATE performance_runs SET ${fields.join(', ')} WHERE id = ?`, ...args);
}

function finishRun(runId, status, error, trace) {
  updateRun(runId, {
    status,
    progress: status === 'success' || status === 'preview' ? 100 : undefined,
    trace: toJson(trace || []),
    error: error || '',
    ended_at: now(),
    current_label: status === 'cancelled' ? '已停止' : undefined,
  });
}

async function runAsync(runId, program, device, startAt, vars) {
  const trace = [];
  const startedAt = Math.max(Date.now(), Number(startAt) || Date.now());
  for (;;) {
    const a = active.get(device.id);
    if (!a || a.runId !== runId || a.cancelled) {
      updateRun(runId, { status: 'cancelled', current_label: '已停止', trace: toJson(trace), ended_at: now() });
      return;
    }
    if (Date.now() >= startedAt) break;
    await sleep(Math.min(250, startedAt - Date.now()));
  }
  const sorted = [...program.steps].sort((a, b) => Number(a.at) - Number(b.at));
  const ctx = { deviceId: device.id, startedAt };
  try {
    for (let i = 0; i < sorted.length; i += 1) {
      const step = sorted[i];
      const ok = await sleepUntil(runId, Number(step.at) || 0, ctx);
      if (!ok) {
        updateRun(runId, { status: 'cancelled', current_label: '已停止', trace: toJson(trace), ended_at: now() });
        return;
      }
      updateRun(runId, {
        current_index: i,
        current_label: labelOf(step),
        progress: Math.min(99, Math.round((Number(step.at) || 0) / Math.max(1000, program.durationMs) * 100)),
      });
      const result = await execStep(step, device, vars);
      trace.push(result);
      updateRun(runId, { trace: toJson(trace) });
    }
    const errors = trace.filter((x) => x.status === 'error');
    const status = errors.length ? (trace.some((x) => x.status === 'ok') ? 'partial' : 'error') : 'success';
    finishRun(runId, status, errors[0] ? errors[0].detail : '', trace);
  } catch (e) {
    finishRun(runId, 'error', e.message, trace);
  } finally {
    const a = active.get(device.id);
    if (a && a.runId === runId) active.delete(device.id);
  }
}

function preview(program, device, actor, opts = {}) {
  const vars = { ...defaultVars(device), ...(opts.vars || {}) };
  const trace = [...program.steps].sort((a, b) => Number(a.at) - Number(b.at)).map((step) => {
    const previewText = step.type === 'say' || step.type === 'screen'
      ? replaceVars(step.text, vars)
      : replaceVars(labelOf(step), vars);
    return {
      at: Number(step.at) || 0,
      type: step.type,
      label: previewText.slice(0, 24),
      status: 'preview',
      detail: `预览：${previewText}`,
    };
  });
  const r = db.run(
    `INSERT INTO performance_runs (program_id, program_code, device_id, app_user_id, actor_name, status, current_index, current_label, progress, trace, error, started_at, ended_at, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    program.id, program.code, device.id, actor.appUserId || null, actor.name || '', 'preview',
    Math.max(0, trace.length - 1), '预览完成', 100, toJson(trace), '', now(), now(), now()
  );
  return runDto(db.get('SELECT * FROM performance_runs WHERE id = ?', Number(r.lastInsertRowid)));
}

function start(program, device, actor, opts = {}) {
  const elig = eligibility(program, device);
  if (!elig.eligible) {
    return {
      error: {
        status: 409,
        code: idOfReason(elig.reason),
        body: { ok: false, code: idOfReason(elig.reason), error: elig.reason, eligibility: elig },
      },
    };
  }
  if (active.has(device.id)) {
    const cur = active.get(device.id);
    const row = db.get('SELECT * FROM performance_runs WHERE id = ?', cur.runId);
    return { error: { status: 409, code: 'already_running', body: { ok: false, code: 'already_running', error: '已有节目在演出，请先停止', run: runDto(row) } } };
  }
  const startAt = Math.max(now() + 300, Number(opts.startAt) || now());
  const r = db.run(
    `INSERT INTO performance_runs (program_id, program_code, device_id, app_user_id, actor_name, status, current_index, current_label, progress, trace, error, started_at, created_at, group_key, trigger_source)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    program.id, program.code, device.id, actor.appUserId || null, actor.name || '', 'running',
    0, '准备开演', 0, '[]', '', startAt, now(), opts.groupKey || '', opts.triggerSource || 'manual'
  );
  const runId = Number(r.lastInsertRowid);
  active.set(device.id, { runId, cancelled: false });
  const vars = { ...defaultVars(device), ...(opts.vars || {}) };
  runAsync(runId, program, device, startAt, vars).catch(() => { /* runAsync handles */ });
  return { run: runDto(db.get('SELECT * FROM performance_runs WHERE id = ?', runId)) };
}

function idOfReason(reason) {
  if (reason.indexOf('离线') >= 0) return 'offline';
  if (reason.indexOf('电量') >= 0) return 'battery_low';
  return 'not_eligible';
}

function stop(device) {
  const a = active.get(device.id);
  if (!a) {
    const row = db.get("SELECT * FROM performance_runs WHERE device_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1", device.id);
    return row ? runDto(row) : null;
  }
  a.cancelled = true;
  hub.command(device.sn, 'stop', {}, 8000).catch(() => { /* best effort */ });
  updateRun(a.runId, { status: 'cancelled', current_label: '已停止', ended_at: now() });
  active.delete(device.id);
  return runDto(db.get('SELECT * FROM performance_runs WHERE id = ?', a.runId));
}

function activeRun(deviceId) {
  const a = active.get(Number(deviceId));
  if (a) {
    const row = db.get('SELECT * FROM performance_runs WHERE id = ?', a.runId);
    if (row) return runDto(row);
  }
  const row = db.get("SELECT * FROM performance_runs WHERE device_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1", Number(deviceId));
  return row ? runDto(row) : null;
}

function getRun(id) {
  return runDto(db.get('SELECT * FROM performance_runs WHERE id = ?', Number(id)));
}

function recentRuns({ deviceId = 0, limit = 20 } = {}) {
  const rows = db.all(
    `SELECT * FROM performance_runs WHERE (? = 0 OR device_id = ?) ORDER BY id DESC LIMIT ?`,
    Number(deviceId) || 0, Number(deviceId) || 0, Math.max(1, Math.min(100, Number(limit) || 20))
  );
  return rows.map(runDto);
}

function updateProgram(id, patch = {}) {
  const row = db.get('SELECT * FROM performance_programs WHERE id = ?', Number(id));
  if (!row) return null;
  const name = patch.name === undefined ? row.name : String(patch.name).slice(0, 60);
  const subtitle = patch.subtitle === undefined ? row.subtitle : String(patch.subtitle).slice(0, 120);
  const description = patch.description === undefined ? row.description : String(patch.description).slice(0, 1000);
  const status = ['published', 'draft'].includes(patch.status) ? patch.status : row.status;
  const minBattery = patch.minBattery === undefined ? row.min_battery : Math.max(0, Math.min(100, Number(patch.minBattery) || 0));
  const needSpace = patch.needSpace === undefined ? row.need_space : (patch.needSpace ? 1 : 0);
  const sortOrder = patch.sortOrder === undefined ? row.sort_order : Number(patch.sortOrder) || 0;
  db.run('UPDATE performance_programs SET name=?, subtitle=?, description=?, status=?, min_battery=?, need_space=?, sort_order=?, updated_at=? WHERE id=?',
    name, subtitle, description, status, minBattery, needSpace, sortOrder, now(), row.id);
  return getProgram(row.code);
}

const SEED = [
  {
    code: 'welcome_salute', name: '迎宾礼', subtitle: '问候 · 军礼 · 挥手', description: '服务站大厅迎宾：字幕、问候、微笑、军礼与挥手。',
    category: '迎宾接待', audiences: ['b'], tags: ['迎宾', '军礼', '大厅'], cover: 'jade', durationMs: 34000, minBattery: 30, needSpace: 1, sortOrder: 10,
    steps: [
      { at: 0, type: 'screen', text: '欢迎光临', label: '迎宾字幕' },
      { at: 0, type: 'say', text: '老班长您好，欢迎来到退役军人服务站，我是云班长。', label: '迎宾问候' },
      { at: 5000, type: 'expression', name: 'emo_007', label: '微笑' },
      { at: 8000, type: 'action', name: 'cer_salute', label: '军礼' },
      { at: 16000, type: 'action', name: 'cer_wave', label: '挥手' },
      { at: 28000, type: 'say', text: '需要政策咨询或办事引导，喊我一声就行。', label: '结束语' },
    ],
  },
  {
    code: 'jq_showcase', name: '军体拳精选', subtitle: '起势 · 四式 · 收势', description: '军体拳第一套精选片段，适合大厅或活动开场。',
    category: '军体拳', audiences: ['b', 'c'], tags: ['军体拳', '表演', '开场'], cover: 'ink', durationMs: 66000, minBattery: 35, needSpace: 2, sortOrder: 20,
    steps: [
      { at: 0, type: 'say', text: '下面为您演示军体拳第一套，请注意脚下，起势。', label: '报幕' },
      { at: 4000, type: 'action', name: 'jq_start', label: '起势' },
      { at: 11000, type: 'action', name: 'jq_01', label: '弓步冲拳' },
      { at: 21500, type: 'action', name: 'jq_02', label: '穿喉弹踢' },
      { at: 31000, type: 'action', name: 'jq_03', label: '马步横打' },
      { at: 40500, type: 'action', name: 'jq_04', label: '内拨下勾' },
      { at: 50000, type: 'action', name: 'jq_end', label: '收势' },
      { at: 56500, type: 'say', text: '献丑了，老班长。', label: '致意' },
      { at: 60000, type: 'action', name: 'cer_salute', label: '军礼' },
    ],
  },
  {
    code: 'jq_full_sequence', name: '军体拳第一套（全式）', subtitle: '十六式连贯演练', description: '完整十六式分式连贯，建议在开阔场地、电量 ≥50% 时演出。',
    category: '军体拳', audiences: ['b'], tags: ['军体拳', '全式', '活动'], cover: 'ink', durationMs: 175000, minBattery: 50, needSpace: 2, sortOrder: 30,
    steps: [
      { at: 0, type: 'say', text: '老班长，接下来是军体拳第一套全式，请留出两米空间。', label: '报幕' },
      ...['jq_01', 'jq_02', 'jq_03', 'jq_04', 'jq_05', 'jq_06', 'jq_07', 'jq_08', 'jq_09', 'jq_10', 'jq_11', 'jq_12', 'jq_13', 'jq_14', 'jq_15', 'jq_16']
        .map((name, i) => ({ at: 5000 + i * 10000, type: 'action', name, label: `第 ${i + 1} 式` })),
      { at: 168000, type: 'action', name: 'jq_end', label: '收势' },
      { at: 172000, type: 'say', text: '演练完毕，请老班长指正。', label: '致意' },
    ],
  },
  {
    code: 'mini_dance', name: '律动一分钟', subtitle: '音乐 · 舞蹈 · 表情', description: '配合 Mini Dance 律动音乐，适合家庭互动与活动暖场。',
    category: '音乐律动', audiences: ['c', 'b'], tags: ['音乐', '舞蹈', '亲子'], cover: 'copper', durationMs: 55000, minBattery: 30, needSpace: 1, sortOrder: 40,
    steps: [
      { at: 0, type: 'audio', file: 'audio_mxhghxvc_mini_dance.mp3', title: 'Mini Dance 律动', volume: 0.65, label: '音乐起' },
      { at: 0, type: 'screen', text: '一起摇摆', label: '字幕' },
      { at: 1500, type: 'expression', name: 'emo_007', label: '微笑' },
      { at: 6000, type: 'action', name: 'cer_wave', label: '挥手' },
      { at: 18000, type: 'behavior', name: 'w_stand_0001', label: '律动舞蹈' },
      { at: 32000, type: 'expression', name: '001_custom', label: '组合表情' },
      { at: 42000, type: 'action', name: 'cer_wave', label: '收尾挥手' },
      { at: 49000, type: 'say', text: '今天也要开心呀。', label: '结束语' },
    ],
  },
  {
    code: 'festival_blessing', name: '节日祝福', subtitle: '祝福 · 军礼 · 挥手', description: '节日或纪念日的简短祝福节目。',
    category: '节日祝福', audiences: ['c', 'b'], tags: ['节日', '祝福', '军礼'], cover: 'copper', durationMs: 34000, minBattery: 25, needSpace: 1, sortOrder: 50,
    steps: [
      { at: 0, type: 'screen', text: '节日快乐', label: '祝福字幕' },
      { at: 0, type: 'say', text: '老班长，节日快乐！愿您身体硬朗，家人平安顺遂。', label: '祝福' },
      { at: 6000, type: 'expression', name: 'emo_007', label: '微笑' },
      { at: 9000, type: 'action', name: 'cer_salute', label: '军礼' },
      { at: 17000, type: 'action', name: 'cer_wave', label: '挥手' },
      { at: 28000, type: 'say', text: '今天也要好好吃饭，有事随时喊我。', label: '叮嘱' },
    ],
  },
  {
    code: 'goodnight_story', name: '晚安陪伴', subtitle: '纯语音 · 不移动', description: '睡前问候与放松引导，纯语音与表情，不需要空间，低电量也可演出。',
    category: '日常陪伴', audiences: ['c'], tags: ['晚安', '陪伴', '语音'], cover: 'jade', durationMs: 48000, minBattery: 5, needSpace: 0, sortOrder: 60,
    steps: [
      { at: 0, type: 'screen', text: '晚安', label: '晚安字幕' },
      { at: 0, type: 'say', text: '老班长，今天辛苦了。把肩膀放松，慢慢呼一口气。', label: '放松引导' },
      { at: 14000, type: 'expression', name: 'emo_007', label: '微笑' },
      { at: 18000, type: 'say', text: '要是想起战友、想起从前，就跟我说说；不想说，我陪您坐一会儿。', label: '陪伴' },
      { at: 36000, type: 'say', text: '早点休息，明天我还在这儿。晚安。', label: '晚安' },
    ],
  },
];

function seedPrograms() {
  for (const p of SEED) {
    const exists = db.get('SELECT id FROM performance_programs WHERE code = ?', p.code);
    if (exists) continue;
    db.run(
      `INSERT INTO performance_programs (code, name, subtitle, description, category, audiences, tags, cover, duration_ms, min_battery, need_space, steps, status, sort_order, created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      p.code, p.name, p.subtitle, p.description, p.category, toJson(p.audiences), toJson(p.tags), p.cover,
      p.durationMs, p.minBattery, p.needSpace, toJson(p.steps), 'published', p.sortOrder, 'seed', now(), now()
    );
  }
}

SEED.push(...EXTRA);

try {
  seedPrograms();
  db.run("UPDATE performance_runs SET status = 'error', error = '服务重启中断', ended_at = ? WHERE status = 'running'", now());
} catch (e) {
  console.log(`节目初始化失败：${e.message}`);
}


/* ---------------- 排期与多机同演 ---------------- */

function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function todayStr(d = new Date()) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function hhmm(d = new Date()) { return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }
function weekdayMon1(d = new Date()) { const g = d.getDay(); return g === 0 ? 7 : g; }
function parseWeekdays(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(',');
  const out = [];
  for (const x of list) {
    const n = Number(String(x).trim());
    if (n >= 1 && n <= 7 && !out.includes(n)) out.push(n);
  }
  return out.length ? out : [1, 2, 3, 4, 5];
}

function scheduleDto(row) {
  if (!row) return null;
  const program = getProgram(row.program_code);
  const device = db.get('SELECT id, name FROM devices WHERE id = ?', row.device_id);
  return {
    id: row.id,
    deviceId: row.device_id,
    deviceName: device ? device.name : `#${row.device_id}`,
    programCode: row.program_code,
    programName: program ? program.name : row.program_code,
    name: row.name || (program ? program.name : row.program_code),
    timeOfDay: row.time_of_day,
    weekdays: parseWeekdays(row.weekdays),
    enabled: !!row.enabled,
    lastRunDate: row.last_run_date || '',
    lastRunAt: row.last_run_at || null,
    lastStatus: row.last_status || '',
    createdBy: row.created_by || '',
    updatedAt: row.updated_at || row.created_at,
  };
}

function listSchedules({ deviceId = 0, orgId = null, orgIds = null, onlyEnabled = false, today = false } = {}) {
  let rows = db.all(
    `SELECT * FROM performance_schedules WHERE (? = 0 OR device_id = ?) ORDER BY time_of_day, id`,
    Number(deviceId) || 0, Number(deviceId) || 0
  );
  const ids = Array.isArray(orgIds) ? orgIds : (orgId ? [Number(orgId)] : null);
  if (ids) {
    const allowed = new Set(ids.length
      ? db.all(`SELECT id FROM devices WHERE deleted = 0 AND org_id IN (${ids.join(',')})`).map((x) => x.id)
      : []);
    rows = rows.filter((r) => allowed.has(r.device_id));
  }
  if (onlyEnabled) rows = rows.filter((r) => r.enabled);
  const list = rows.map(scheduleDto);
  if (!today) return list;
  const day = weekdayMon1();
  return list.filter((s) => s.enabled && s.weekdays.includes(day));
}

function createSchedule(input = {}, actor = {}) {
  const deviceId = Number(input.deviceId);
  const device = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', deviceId);
  if (!device) return { error: '设备不存在' };
  const program = getProgram(input.programCode);
  if (!program) return { error: '节目不存在' };
  const time = String(input.timeOfDay || input.time || '').trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { error: '时间格式应为 HH:MM' };
  const weekdays = parseWeekdays(input.weekdays);
  const name = String(input.name || program.name).slice(0, 60);
  const enabled = input.enabled === false ? 0 : 1;
  const r = db.run(
    `INSERT INTO performance_schedules (device_id, org_id, program_code, name, time_of_day, weekdays, enabled, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    device.id, device.org_id || null, program.code, name, time, weekdays.join(','), enabled,
    String(actor.name || 'system'), now(), now()
  );
  return { schedule: scheduleDto(db.get('SELECT * FROM performance_schedules WHERE id = ?', Number(r.lastInsertRowid))) };
}

function updateSchedule(id, patch = {}) {
  const row = db.get('SELECT * FROM performance_schedules WHERE id = ?', Number(id));
  if (!row) return null;
  const programCode = patch.programCode && getProgram(patch.programCode) ? patch.programCode : row.program_code;
  const time = patch.timeOfDay || patch.time || row.time_of_day;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(time))) return { error: '时间格式应为 HH:MM' };
  const weekdays = patch.weekdays === undefined ? parseWeekdays(row.weekdays) : parseWeekdays(patch.weekdays);
  const enabled = patch.enabled === undefined ? row.enabled : (patch.enabled ? 1 : 0);
  const name = patch.name === undefined ? row.name : String(patch.name).slice(0, 60);
  db.run('UPDATE performance_schedules SET program_code=?, name=?, time_of_day=?, weekdays=?, enabled=?, updated_at=? WHERE id=?',
    programCode, name, String(time), weekdays.join(','), enabled, now(), row.id);
  return { schedule: scheduleDto(db.get('SELECT * FROM performance_schedules WHERE id = ?', row.id)) };
}

function deleteSchedule(id) {
  const row = db.get('SELECT * FROM performance_schedules WHERE id = ?', Number(id));
  if (!row) return false;
  db.run('DELETE FROM performance_schedules WHERE id = ?', row.id);
  return true;
}

function recordBlocked(program, device, actor, reason, triggerSource) {
  const r = db.run(
    `INSERT INTO performance_runs (program_id, program_code, device_id, app_user_id, actor_name, status, current_index, current_label, progress, trace, error, started_at, ended_at, created_at, trigger_source)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    program.id, program.code, device.id, actor.appUserId || null, actor.name || '', 'blocked',
    0, '未开演', 0, '[]', String(reason || '不满足开演条件').slice(0, 500), now(), now(), now(), triggerSource || 'schedule'
  );
  return runDto(db.get('SELECT * FROM performance_runs WHERE id = ?', Number(r.lastInsertRowid)));
}

function runSchedule(id, actor = {}, opts = {}) {
  const row = db.get('SELECT * FROM performance_schedules WHERE id = ?', Number(id));
  if (!row) return { error: { status: 404, body: { ok: false, error: '排期不存在' } } };
  const program = getProgram(row.program_code);
  const device = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', row.device_id);
  if (!program || !device) {
    db.run('UPDATE performance_schedules SET last_run_at=?, last_status=?, updated_at=? WHERE id=?', now(), 'invalid', now(), row.id);
    return { error: { status: 409, body: { ok: false, error: '节目或设备已不存在' } } };
  }
  const out = start(program, device, actor, { triggerSource: opts.manual ? 'schedule_manual' : 'schedule' });
  if (out.error) {
    const reason = (out.error.body && out.error.body.error) || '不满足开演条件';
    const run = recordBlocked(program, device, actor, reason, opts.manual ? 'schedule_manual' : 'schedule');
    db.run('UPDATE performance_schedules SET last_run_at=?, last_status=?, updated_at=? WHERE id=?', now(), 'blocked', now(), row.id);
    if (!opts.manual) db.run('UPDATE performance_schedules SET last_run_date=? WHERE id=?', todayStr(), row.id);
    return { blocked: true, run, reason };
  }
  db.run('UPDATE performance_schedules SET last_run_at=?, last_status=?, updated_at=? WHERE id=?', now(), 'running', now(), row.id);
  if (!opts.manual) db.run('UPDATE performance_schedules SET last_run_date=? WHERE id=?', todayStr(), row.id);
  return { run: out.run };
}

function tickSchedules(date = new Date()) {
  const time = hhmm(date);
  const day = weekdayMon1(date);
  const today = todayStr(date);
  const rows = db.all('SELECT * FROM performance_schedules WHERE enabled = 1');
  const fired = [];
  for (const row of rows) {
    if (row.last_run_date === today) continue;
    if (!parseWeekdays(row.weekdays).includes(day)) continue;
    if (row.time_of_day !== time) continue;
    db.run('UPDATE performance_schedules SET last_run_date=?, last_run_at=?, updated_at=? WHERE id=?', today, now(), now(), row.id);
    try {
      const out = runSchedule(row.id, { name: '定时节目单' }, {});
      fired.push({ id: row.id, blocked: !!out.blocked, run: out.run || null, error: out.error ? out.error.body.error : '' });
    } catch (e) {
      db.run('UPDATE performance_schedules SET last_status=?, updated_at=? WHERE id=?', 'error', now(), row.id);
      fired.push({ id: row.id, error: e.message });
    }
  }
  return fired;
}

function groupDto(key) {
  const row = db.get('SELECT * FROM performance_group_runs WHERE group_key = ?', String(key || ''));
  if (!row) return null;
  const runs = db.all('SELECT * FROM performance_runs WHERE group_key = ? ORDER BY id', row.group_key).map(runDto);
  let status = row.status;
  if (runs.length && !runs.some((r) => r.status === 'running')) {
    const allCancelled = runs.every((r) => r.status === 'cancelled');
    const hasProblem = runs.some((r) => r.status === 'error' || r.status === 'blocked' || r.status === 'cancelled');
    const hasOk = runs.some((r) => r.status === 'success' || r.status === 'partial');
    status = allCancelled ? 'cancelled' : hasProblem ? (hasOk ? 'partial' : 'error') : 'success';
    if (status !== row.status) db.run('UPDATE performance_group_runs SET status=? WHERE group_key=?', status, row.group_key);
  }
  return {
    id: row.id, groupKey: row.group_key, programCode: row.program_code,
    deviceIds: parseJson(row.device_ids, []), status, createdBy: row.created_by || '',
    startedAt: row.started_at, createdAt: row.created_at, runs,
  };
}

function startGroup(program, devices, actor = {}, opts = {}) {
  const leadMs = Math.max(1500, Math.min(15000, Number(opts.leadMs) || 3000));
  const startAt = now() + leadMs;
  const groupKey = 'grp_' + now().toString(36) + Math.random().toString(36).slice(2, 7);
  const runs = [];
  const skipped = [];
  for (const d of devices) {
    if (active.has(d.id)) { skipped.push({ deviceId: d.id, deviceName: d.name, reason: '已有节目在演' }); continue; }
    const elig = eligibility(program, d);
    if (!elig.eligible) { skipped.push({ deviceId: d.id, deviceName: d.name, reason: elig.reason }); continue; }
    const out = start(program, d, actor, { startAt, groupKey, triggerSource: 'group' });
    if (out.error) skipped.push({ deviceId: d.id, deviceName: d.name, reason: out.error.body.error });
    else runs.push(out.run);
  }
  if (!runs.length) return { error: { status: 409, body: { ok: false, error: '没有可开演的设备', skipped } } };
  const status = skipped.length ? 'partial' : 'scheduled';
  db.run(
    `INSERT INTO performance_group_runs (group_key, program_code, device_ids, status, created_by, started_at, created_at)
     VALUES (?,?,?,?,?,?,?)`,
    groupKey, program.code, JSON.stringify(runs.map((r) => r.deviceId)), status, String(actor.name || ''), startAt, now()
  );
  return { group: groupDto(groupKey), runs, skipped, startAt };
}

try {
  setInterval(() => { try { tickSchedules(); } catch (e) { console.log('排期检查失败：' + e.message); } }, 20000).unref();
} catch { /* ignore */ }

/* ---------------- 我的下载（节目快照） ---------------- */

function downloadDto(row) {
  if (!row) return null;
  const p = parseJson(row.snapshot, null);
  if (!p || !p.code) return null;
  return Object.assign({}, p, { downloaded: true, downloadedAt: row.created_at });
}

function getDownload(userId, deviceId, code) {
  return downloadDto(db.get(
    'SELECT * FROM performance_downloads WHERE app_user_id = ? AND device_id = ? AND program_code = ?',
    Number(userId), Number(deviceId), String(code || '')
  ));
}

function listDownloads(userId, deviceId) {
  return db.all(
    'SELECT * FROM performance_downloads WHERE app_user_id = ? AND device_id = ? ORDER BY created_at DESC',
    Number(userId), Number(deviceId)
  ).map(downloadDto).filter(Boolean);
}

function saveDownload(userId, deviceId, program) {
  const snapshot = toJson(program);
  const row = db.get(
    'SELECT id FROM performance_downloads WHERE app_user_id = ? AND device_id = ? AND program_code = ?',
    Number(userId), Number(deviceId), program.code
  );
  if (row) {
    db.run('UPDATE performance_downloads SET snapshot = ?, created_at = ? WHERE id = ?', snapshot, now(), row.id);
  } else {
    db.run(
      'INSERT INTO performance_downloads (app_user_id, device_id, program_code, snapshot, created_at) VALUES (?,?,?,?,?)',
      Number(userId), Number(deviceId), program.code, snapshot, now()
    );
  }
  return getDownload(userId, deviceId, program.code);
}

function removeDownload(userId, deviceId, code) {
  const r = db.run(
    'DELETE FROM performance_downloads WHERE app_user_id = ? AND device_id = ? AND program_code = ?',
    Number(userId), Number(deviceId), String(code || '')
  );
  return Number(r.changes) > 0;
}

module.exports = {
  SUPPORTED_VARS, defaultVars,
  listPrograms, getProgram, eligibility, refreshAudioAvailability, preview, start, stop, activeRun, getRun, recentRuns, updateProgram,
  listSchedules, createSchedule, updateSchedule, deleteSchedule, runSchedule, tickSchedules,
  startGroup, groupDto,
  getDownload, listDownloads, saveDownload, removeDownload,
};
