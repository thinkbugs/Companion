'use strict';

const db = require('./db');
const catalog = require('./catalog');
const performance = require('./performance');
const { now, parseJson, toJson } = require('./util');

const STEP_TYPES = ['say', 'screen', 'action', 'behavior', 'expression', 'audio', 'family', 'policy', 'weather'];
const COVERS = ['jade', 'ink', 'copper', 'sand'];
const MAX_STEPS = 60;
const MAX_AT = 30 * 60 * 1000;

function str(value, max) {
  return String(value === undefined || value === null ? '' : value).trim().slice(0, max);
}

function stepTail(step) {
  if (step.type === 'say') return Math.min(15000, Math.max(1500, String(step.text || '').length * 200));
  if (step.type === 'action' || step.type === 'behavior') return 6000;
  if (step.type === 'expression') return 2500;
  if (step.type === 'audio') return 4000;
  if (step.type === 'family') return 10000;
  if (step.type === 'policy') return 8000;
  if (step.type === 'weather') return 8000;
  return 2000;
}

function stepSource(item) {
  return item && Array.isArray(item.sources) ? item.sources.join('/') : '';
}

function validateSteps(rawSteps) {
  const errors = [];
  const warnings = [];
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    return { errors: ['至少需要一个步骤'], warnings, steps: [] };
  }
  if (rawSteps.length > MAX_STEPS) {
    errors.push(`步骤不能超过 ${MAX_STEPS} 个`);
  }
  const steps = [];
  rawSteps.slice(0, MAX_STEPS).forEach((raw, i) => {
    const n = i + 1;
    if (!raw || typeof raw !== 'object') {
      errors.push(`第 ${n} 步格式不正确`);
      return;
    }
    const type = str(raw.type, 20);
    if (!STEP_TYPES.includes(type)) {
      errors.push(`第 ${n} 步：不支持的类型 ${type || '(空)'}`);
      return;
    }
    const at = Math.max(0, Math.min(MAX_AT, Math.round(Number(raw.at) || 0)));
    const step = { at, type };
    if (type === 'say' || type === 'screen') {
      const max = type === 'say' ? 300 : 40;
      const text = str(raw.text, max);
      if (!text) errors.push(`第 ${n} 步：${type === 'say' ? '播报' : '字幕'}文本不能为空`);
      step.text = text;
      const supported = new Set(performance.SUPPORTED_VARS);
      for (const m of text.matchAll(/\{\{(\w+)\}\}/g)) {
        if (!supported.has(m[1])) warnings.push(`第 ${n} 步：变量 {{${m[1]}}} 不受支持，开演时会被替换为空`);
      }
    } else if (type === 'action' || type === 'behavior' || type === 'expression') {
      const id = str(raw.name || raw.actionId || raw.key, 80);
      if (!id) errors.push(`第 ${n} 步：${type} ID 不能为空`);
      step.name = id;
      if (type === 'action') {
        step.custom = raw.custom !== undefined
          ? !!raw.custom
          : /^(jq_|cer_)/.test(id) || id === 'juntaiquan_1';
      }
      if (id) {
        const item = catalog.resolve(type, id);
        if (!item) {
          errors.push(`第 ${n} 步：${type} ${id} 不在目录中`);
        } else {
          if (!step.label) step.label = item.name && item.name !== id ? item.name : id;
          if (type === 'action' && !step.custom && item.backend && item.backend.sourceType === 'ubx') {
            step.custom = true;
          }
          if (!item.executable) {
            warnings.push(`第 ${n} 步：${type} ${id} 当前标记不可执行（${stepSource(item) || '参考'}），开演可能失败`);
          }
        }
      }
    } else if (type === 'audio') {
      const audioId = Number(raw.audioId) || 0;
      if (audioId) {
        const asset = db.get('SELECT * FROM audio_assets WHERE id = ?', audioId);
        if (!asset) errors.push(`第 ${n} 步：音频资源 #${audioId} 不存在`);
        else {
          step.audioId = audioId;
          step.file = asset.file_name || '';
          step.title = asset.title || asset.name || '';
        }
      } else {
        const file = str(raw.file, 160);
        if (!file) errors.push(`第 ${n} 步：请选择音频资源`);
        step.file = file;
      }
      const volume = raw.volume === undefined ? 0.7 : Number(raw.volume);
      step.volume = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0.7));
    } else if (type === 'family') {
      const mid = Number(raw.messageId) || 0;
      if (mid) {
        step.messageId = mid;
        warnings.push(`第 ${n} 步：指定留言 #${mid} 只对拥有该留言的设备有效，跨设备可能跳过`);
      }
      step.label = str(raw.label, 40) || '家人留言';
    } else if (type === 'policy') {
      const query = str(raw.query, 80);
      if (!query) errors.push(`第 ${n} 步：政策主题不能为空`);
      step.query = query;
      step.label = str(raw.label, 40) || `政策：${query}`.slice(0, 40);
    } else if (type === 'weather') {
      const city = str(raw.city, 40);
      step.city = city;
      step.label = str(raw.label, 40) || `天气：${city || '机构所在城市'}`.slice(0, 40);
    }
    if (raw.label) step.label = str(raw.label, 40);
    steps.push(step);
  });
  steps.sort((a, b) => a.at - b.at);
  for (let i = 1; i < steps.length; i += 1) {
    if (steps[i].at === steps[i - 1].at) {
      warnings.push(`第 ${i} 与第 ${i + 1} 步时间相同，将按顺序连续执行`);
    }
  }
  return { errors, warnings, steps };
}

function validate(input = {}, existing = null) {
  const errors = [];
  const warnings = [];
  const base = existing || {};
  const name = str(input.name === undefined ? base.name : input.name, 60);
  if (!name) errors.push('节目名称不能为空');
  const subtitle = str(input.subtitle === undefined ? base.subtitle : input.subtitle, 120);
  const description = str(input.description === undefined ? base.description : input.description, 1000);
  const category = str(input.category === undefined ? base.category : input.category, 30) || '自定义';
  const audiences = (input.audiences === undefined ? base.audiences : input.audiences) || ['b'];
  const aud = [...new Set((Array.isArray(audiences) ? audiences : []).filter((x) => x === 'b' || x === 'c'))];
  if (!aud.length) errors.push('至少选择一个受众（服务站 / 家庭）');
  const tags = (input.tags === undefined ? base.tags : input.tags) || [];
  const cleanTags = [...new Set((Array.isArray(tags) ? tags : []).map((t) => str(t, 20)).filter(Boolean))].slice(0, 10);
  const cover = COVERS.includes(input.cover) ? input.cover : (COVERS.includes(base.cover) ? base.cover : 'jade');
  const minBattery = Math.max(0, Math.min(100, Number(input.minBattery === undefined ? base.minBattery : input.minBattery) || 0));
  const needSpace = input.needSpace === undefined ? !!base.needSpace : !!input.needSpace;
  const status = ['draft', 'published'].includes(input.status) ? input.status : (base.status || 'draft');
  const sortOrder = Number.isFinite(Number(input.sortOrder)) ? Number(input.sortOrder) : (Number(base.sortOrder) || 0);
  const stepsInput = input.steps === undefined ? base.steps : input.steps;
  const stepResult = validateSteps(stepsInput || []);
  errors.push(...stepResult.errors);
  warnings.push(...stepResult.warnings);
  const minDuration = stepResult.steps.reduce((max, step) => Math.max(max, step.at + stepTail(step)), 0);
  const requested = Number(input.durationMs === undefined ? base.durationMs : input.durationMs) || 0;
  if (requested && requested < minDuration) {
    warnings.push(`节目时长 ${(requested / 1000).toFixed(1)}s 小于步骤所需 ${(minDuration / 1000).toFixed(1)}s，已自动延长`);
  }
  const durationMs = Math.max(1000, minDuration, requested);
  return {
    errors, warnings,
    data: {
      name, subtitle, description, category, audiences: aud, tags: cleanTags, cover,
      durationMs, minBattery, needSpace: needSpace ? 1 : 0, status, sortOrder,
      steps: stepResult.steps,
    },
  };
}

function nextCode() {
  for (let i = 0; i < 20; i += 1) {
    const code = `custom_${Date.now().toString(36)}${i ? `_${i}` : ''}`.slice(0, 40);
    if (!db.get('SELECT id FROM performance_programs WHERE code = ?', code)) return code;
  }
  return `custom_${Math.random().toString(36).slice(2, 10)}`;
}

function insertVersion(program, note, actor) {
  const snapshot = {
    name: program.name, subtitle: program.subtitle, description: program.description,
    category: program.category, audiences: program.audiences, tags: program.tags, cover: program.cover,
    durationMs: program.durationMs, minBattery: program.minBattery, needSpace: program.needSpace,
    steps: program.steps, status: program.status, sortOrder: program.sortOrder, source: program.source,
  };
  db.run(`INSERT INTO performance_program_versions (program_id, code, version, snapshot, status, note, created_by, created_at)
    VALUES (?,?,?,?,?,?,?,?)`,
    program.id, program.code, program.version || 1, toJson(snapshot), program.status || 'draft',
    str(note, 120), actor || 'system', now());
}

function createProgram(input = {}, actor = 'system') {
  const v = validate(input, null);
  if (v.errors.length) {
    return { error: { status: 400, body: { ok: false, error: '节目校验失败', errors: v.errors, warnings: v.warnings } } };
  }
  const d = v.data;
  let code = str(input.code, 40);
  if (code) {
    if (!/^[a-z][a-z0-9_]{2,39}$/.test(code)) {
      return { error: { status: 400, body: { ok: false, error: '节目代码只允许小写字母、数字、下划线，且以字母开头', errors: [], warnings: v.warnings } } };
    }
    if (db.get('SELECT id FROM performance_programs WHERE code = ?', code)) {
      return { error: { status: 409, body: { ok: false, error: `节目代码 ${code} 已存在`, errors: [], warnings: v.warnings } } };
    }
  } else {
    code = nextCode();
  }
  const r = db.run(`INSERT INTO performance_programs
    (code, name, subtitle, description, category, audiences, tags, cover, duration_ms, min_battery, need_space, steps, status, sort_order, source, version, created_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    code, d.name, d.subtitle, d.description, d.category, toJson(d.audiences), toJson(d.tags), d.cover,
    d.durationMs, d.minBattery, d.needSpace, toJson(d.steps), d.status, d.sortOrder, 'custom', 1,
    actor, now(), now());
  const program = performance.getProgram(code);
  insertVersion(program, '新建节目', actor);
  return { program, warnings: v.warnings, id: Number(r.lastInsertRowid) };
}

function saveProgram(id, input = {}, actor = 'system') {
  const row = db.get('SELECT * FROM performance_programs WHERE id = ?', Number(id));
  if (!row) return { error: { status: 404, body: { ok: false, error: '节目不存在' } } };
  if (row.source === 'seed') {
    return { error: { status: 409, body: { ok: false, error: '系统节目不可直接修改，请先复制为自定义节目' } } };
  }
  const existing = performance.getProgram(row.code);
  const v = validate(input, existing);
  if (v.errors.length) {
    return { error: { status: 400, body: { ok: false, error: '节目校验失败', errors: v.errors, warnings: v.warnings } } };
  }
  const d = v.data;
  const version = (Number(row.version) || 1) + 1;
  db.run(`UPDATE performance_programs SET name=?, subtitle=?, description=?, category=?, audiences=?, tags=?, cover=?,
    duration_ms=?, min_battery=?, need_space=?, steps=?, status=?, sort_order=?, version=?, updated_at=? WHERE id=?`,
    d.name, d.subtitle, d.description, d.category, toJson(d.audiences), toJson(d.tags), d.cover,
    d.durationMs, d.minBattery, d.needSpace, toJson(d.steps), d.status, d.sortOrder, version, now(), row.id);
  const program = performance.getProgram(row.code);
  insertVersion(program, str(input.note, 120) || `保存 v${version}`, actor);
  return { program, warnings: v.warnings };
}

function duplicateProgram(id, actor = 'system') {
  const row = db.get('SELECT * FROM performance_programs WHERE id = ?', Number(id));
  if (!row) return { error: { status: 404, body: { ok: false, error: '节目不存在' } } };
  const source = performance.getProgram(row.code);
  const code = nextCode();
  const r = db.run(`INSERT INTO performance_programs
    (code, name, subtitle, description, category, audiences, tags, cover, duration_ms, min_battery, need_space, steps, status, sort_order, source, version, created_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    code, `${source.name}（副本）`.slice(0, 60), source.subtitle, source.description, source.category,
    toJson(source.audiences), toJson(source.tags), source.cover, source.durationMs, source.minBattery,
    source.needSpace ? 1 : 0, toJson(source.steps), 'draft', (Number(source.sortOrder) || 0) + 1,
    'custom', 1, actor, now(), now());
  const program = performance.getProgram(code);
  insertVersion(program, `复制自 ${source.code}`, actor);
  return { program, id: Number(r.lastInsertRowid) };
}

function deleteProgram(id) {
  const row = db.get('SELECT * FROM performance_programs WHERE id = ?', Number(id));
  if (!row) return { error: { status: 404, body: { ok: false, error: '节目不存在' } } };
  if (row.source === 'seed') return { error: { status: 409, body: { ok: false, error: '系统节目不可删除' } } };
  const scheduled = db.get('SELECT COUNT(*) AS c FROM performance_schedules WHERE program_code = ?', row.code);
  if (scheduled && Number(scheduled.c) > 0) {
    return { error: { status: 409, body: { ok: false, error: `该节目仍有 ${scheduled.c} 条排期，请先删除排期` } } };
  }
  db.run('DELETE FROM performance_program_versions WHERE program_id = ?', row.id);
  db.run('DELETE FROM performance_programs WHERE id = ?', row.id);
  return { ok: true, code: row.code };
}

function listVersions(id) {
  const row = db.get('SELECT * FROM performance_programs WHERE id = ?', Number(id));
  if (!row) return null;
  return db.all('SELECT * FROM performance_program_versions WHERE program_id = ? ORDER BY version DESC, id DESC', row.id)
    .map((v) => {
      const snapshot = parseJson(v.snapshot, {});
      return {
        id: v.id, version: v.version, status: v.status, note: v.note || '',
        createdBy: v.created_by, createdAt: v.created_at,
        stepCount: Array.isArray(snapshot.steps) ? snapshot.steps.length : 0,
        name: snapshot.name || '', durationMs: snapshot.durationMs || 0,
      };
    });
}

function rollbackProgram(id, versionId, actor = 'system') {
  const row = db.get('SELECT * FROM performance_programs WHERE id = ?', Number(id));
  if (!row) return { error: { status: 404, body: { ok: false, error: '节目不存在' } } };
  if (row.source === 'seed') return { error: { status: 409, body: { ok: false, error: '系统节目不可回滚' } } };
  const v = db.get('SELECT * FROM performance_program_versions WHERE id = ? AND program_id = ?', Number(versionId), row.id);
  if (!v) return { error: { status: 404, body: { ok: false, error: '版本不存在' } } };
  const s = parseJson(v.snapshot, {});
  const version = (Number(row.version) || 1) + 1;
  db.run(`UPDATE performance_programs SET name=?, subtitle=?, description=?, category=?, audiences=?, tags=?, cover=?,
    duration_ms=?, min_battery=?, need_space=?, steps=?, status='draft', sort_order=?, version=?, updated_at=? WHERE id=?`,
    str(s.name, 60), str(s.subtitle, 120), str(s.description, 1000), str(s.category, 30) || '自定义',
    toJson(s.audiences || ['b']), toJson(s.tags || []), COVERS.includes(s.cover) ? s.cover : 'jade',
    Number(s.durationMs) || 1000, Number(s.minBattery) || 0, s.needSpace ? 1 : 0,
    toJson(s.steps || []), Number(s.sortOrder) || 0, version, now(), row.id);
  const program = performance.getProgram(row.code);
  insertVersion(program, `回滚到 v${v.version}`, actor);
  return { program };
}

module.exports = {
  STEP_TYPES, COVERS, validate, createProgram, saveProgram, duplicateProgram, deleteProgram,
  listVersions, rollbackProgram,
};
