'use strict';

const db = require('./db');
const config = require('../hub/config');
const hub = require('./hub-client');
const aicontrol = require('./aicontrol-catalog');
const { now, parseJson, toJson } = require('./util');

const KINDS = ['action', 'behavior', 'expression'];
const REFERENCE = aicontrol.counts();

function companionBase() {
  const c = config.get();
  return `http://${String((c.robots && c.robots[0] && c.robots[0].ip) || '192.168.1.100')}:${c.companionPort || 8081}`;
}

async function fetchKind(kind) {
  const c = config.get();
  const type = kind === 'expression' ? 'express' : kind;
  const url = `${companionBase()}/api/library?type=${type}&t=${encodeURIComponent(c.companionToken || '')}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Companion 目录 HTTP ${res.status}`);
  const data = await res.json();
  const list = Array.isArray(data) ? data : (data.items || data.data || data.list || []);
  if (!Array.isArray(list)) throw new Error('Companion 目录返回格式异常');
  return list.map((x) => {
    if (kind === 'action') {
      return {
        kind, source: 'companion', external_id: String(x.action_id || x.id || ''),
        name: String(x.action_desc || x.action_id || ''), danger: !!x.unsafe_action, executable: 1,
        meta: { durationMs: x.action_time || 0, filePath: x.file_path || '', actionType: x.action_type },
      };
    }
    if (kind === 'behavior') {
      return {
        kind, source: 'companion', external_id: String(x.behavior_id || x.id || ''),
        name: String(x.behavior_id || x.id || ''), danger: !!x.dangerous, executable: 1,
        meta: { filePath: x.file_path || '' },
      };
    }
    return {
      kind, source: 'companion', external_id: String(x.express_id || x.id || ''),
      name: String(x.express_desc || x.express_id || ''), danger: false, executable: 1,
      meta: { durationMs: x.duration || 0, frames: x.frames || 0, width: x.intrinsic_width || 0, filePath: x.file_path || '' },
    };
  }).filter((x) => x.external_id);
}

async function syncCompanion() {
  const out = {};
  for (const kind of KINDS) {
    const list = await fetchKind(kind);
    db.run('DELETE FROM catalog_items WHERE kind = ? AND source = ?', kind, 'companion');
    for (const item of list) {
      db.run(`INSERT INTO catalog_items (kind, source, external_id, name, danger, executable, meta, updated_at)
        VALUES (?,?,?,?,?,?,?,?)`, kind, 'companion', item.external_id, item.name, item.danger ? 1 : 0, 1, toJson(item.meta), now());
    }
    out[kind] = list.length;
  }
  return { ok: true, counts: out, syncedAt: now() };
}

function companionRows(kind) {
  return db.all('SELECT * FROM catalog_items WHERE kind = ? AND source = ? ORDER BY external_id', kind, 'companion')
    .map((r) => ({ ...r, meta: parseJson(r.meta, {}) }));
}

function aicontrolRows(kind) {
  return aicontrol.load(kind).map((x) => ({
    kind, source: 'aicontrol', external_id: x.id, name: x.name, danger: false, executable: 0,
    meta: { reference: true, label: x.name },
  }));
}

function backendActions() {
  return db.all('SELECT * FROM action_packs ORDER BY category, group_name, id').map((a) => ({
    kind: 'action', source: 'backend',
    external_id: a.source_type === 'robot_builtin' ? String(a.action_id || a.name) : String(a.name || a.action_id),
    name: a.display_name || a.name, danger: 0,
    meta: {
      sourceType: a.source_type, actionId: a.action_id || '', category: a.category || '', groupName: a.group_name || '',
      status: a.status, tags: parseJson(a.tags, []), aliases: parseJson(a.aliases, []),
    },
  }));
}

function backendExpressions() {
  return db.all('SELECT * FROM expressions ORDER BY category, sort_order, id').map((e) => ({
    kind: 'expression', source: 'backend',
    external_id: String(e.expression_key || e.code || e.id),
    name: e.name || e.expression_key || e.code, danger: 0,
    meta: { category: e.category || '', status: e.status, source: e.source || '', durationMs: e.duration_ms || 0 },
  }));
}

function merge(kind) {
  const map = new Map();
  for (const a of aicontrolRows(kind)) {
    map.set(a.external_id, {
      external_id: a.external_id, name: a.name, danger: false,
      sources: ['aicontrol'], executable: false, channels: [],
      meta: a.meta, aicontrol: true,
    });
  }
  for (const c of companionRows(kind)) {
    const existing = map.get(c.external_id);
    if (existing) {
      existing.sources.push('companion');
      existing.executable = true;
      existing.channels = ['companion'];
      existing.danger = existing.danger || !!c.danger;
      if ((!existing.name || existing.name === existing.external_id) && c.name && c.name !== c.external_id) {
        existing.name = c.name;
      }
      existing.companion = c.meta || {};
      continue;
    }
    map.set(c.external_id, {
      external_id: c.external_id, name: c.name, danger: !!c.danger,
      sources: ['companion'], executable: true, channels: ['companion'],
      meta: c.meta || {}, companion: c.meta || {},
    });
  }
  const back = kind === 'action' ? backendActions() : kind === 'expression' ? backendExpressions() : [];
  for (const b of back) {
    const existing = map.get(b.external_id);
    const builtin = !!(b.meta && b.meta.sourceType === 'robot_builtin');
    if (existing) {
      if (!existing.sources.includes('backend')) existing.sources.push('backend');
      existing.backend = b.meta || {};
      if ((!existing.name || existing.name === existing.external_id) && b.name && b.name !== b.external_id) {
        existing.name = b.name;
      }
      if (builtin) {
        existing.executable = true;
        if (!existing.channels.includes('sdk')) existing.channels.push('sdk');
      }
      if (b.meta && b.meta.status && b.meta.status !== 'published' && !existing.sources.includes('companion')) existing.executable = false;
      continue;
    }
    map.set(b.external_id, {
      external_id: b.external_id, name: b.name, danger: !!b.danger,
      sources: ['backend'], executable: builtin, channels: builtin ? ['sdk'] : [],
      meta: b.meta || {}, backend: b.meta || {},
    });
  }
  return [...map.values()];
}

function list(kind, { q = '', source = '', danger = '', executable = '', page = 1, pageSize = 50 } = {}) {
  const all = merge(kind);
  const key = String(q || '').trim().toLowerCase();
  const filtered = all.filter((x) => {
    if (source && !x.sources.includes(source)) return false;
    if (executable === '1' && !x.executable) return false;
    if (executable === '0' && x.executable) return false;
    if (danger === '1' && !x.danger) return false;
    if (danger === '0' && x.danger) return false;
    if (!key) return true;
    return `${x.external_id} ${x.name} ${JSON.stringify(x.meta || {})}`.toLowerCase().includes(key);
  });
  const p = Math.max(1, Number(page) || 1);
  const size = Math.max(1, Math.min(200, Number(pageSize) || 50));
  const channelNote = '动作/表情/行为由 Companion 本地通道执行；AIControl 参考数据仅作目录对照。';
  return {
    items: filtered.slice((p - 1) * size, p * size).map((x) => ({
      ...x,
      reason: x.executable ? '' : '仅参考：Companion 未提供该条目',
    })),
    total: filtered.length, page: p, pageSize: size,
    channelNote,
    counts: {
      total: all.length,
      referenceRows: REFERENCE[kind],
      aicontrol: all.filter((x) => x.sources.includes('aicontrol')).length,
      referenceOnly: all.filter((x) => x.sources.length === 1 && x.sources[0] === 'aicontrol').length,
      companion: all.filter((x) => x.sources.includes('companion')).length,
      backendOnly: all.filter((x) => x.sources.length === 1 && x.sources[0] === 'backend').length,
      executable: all.filter((x) => x.executable).length,
      danger: all.filter((x) => x.danger).length,
    },
  };
}

function resolve(kind, id) {
  if (!KINDS.includes(kind)) return null;
  const key = String(id || '');
  if (!key) return null;
  const found = merge(kind).find((x) => x.external_id === key) || null;
  return found ? { ...found, reason: found.executable ? '' : '仅参考：Companion 未提供该条目' } : null;
}

function diff() {  const out = {};
  for (const kind of KINDS) {
    const reference = aicontrol.load(kind);
    const companion = companionRows(kind);
    const referenceIds = new Set(reference.map((x) => x.id));
    const companionIds = new Set(companion.map((x) => x.external_id));
    const missingInCompanion = reference.filter((x) => !companionIds.has(x.id));
    const companionOnly = companion.filter((x) => !referenceIds.has(x.external_id));
    const merged = merge(kind);
    const backendOnly = merged.filter((x) => x.sources.length === 1 && x.sources[0] === 'backend');
    const both = merged.filter((x) => x.sources.includes('companion') && x.sources.includes('backend'));
    out[kind] = {
      companion: companion.length,
      reference: REFERENCE[kind],
      referenceRows: REFERENCE[kind],
      referenceUnique: referenceIds.size,
      duplicateReferenceRows: reference.length - referenceIds.size,
      gapVsReference: Math.max(0, REFERENCE[kind] - companion.length),
      uniqueGapVsReference: missingInCompanion.length,
      gapIdsKnown: true,
      referenceNote: `AIControl UI 计数 ${REFERENCE[kind]} 行，含重复展示行；去重 ID ${referenceIds.size} 条，Companion 原生 ${companion.length} 条。真实 ID 缺口 ${missingInCompanion.length} 条，gapIds 为去重后缺失 ID；AIControl 数据仅作参考。`,
      referenceOnly: merged.filter((x) => x.sources.length === 1 && x.sources[0] === 'aicontrol').length,
      companionOnly: companionOnly.length,
      gapIds: missingInCompanion.slice(0, 200).map((x) => ({ id: x.id, name: x.name })),
      extraIds: companionOnly.slice(0, 200).map((x) => ({ id: x.external_id, name: x.name })),
      backendOnly: backendOnly.length,
      overlap: both.length,
      danger: merged.filter((x) => x.danger).length,
      backendOnlyItems: backendOnly.slice(0, 200).map((x) => ({
        id: x.external_id, name: x.name, danger: x.danger, executable: false,
        channels: x.channels, sourceType: x.backend && x.backend.sourceType,
        reason: '仅后台登记，Companion 目录未提供执行入口',
      })),
    };
  }
  return { ok: true, reference: REFERENCE, kinds: out, syncedAt: now() };
}

async function test(kind, id, device) {
  const type = kind === 'expression' ? 'expression' : kind === 'behavior' ? 'behavior' : 'action';
  const started = Date.now();
  const r = await hub.command(device.sn, type, { name: String(id || '') });
  const businessOk = !!(r && r.ok !== false && (!r.data || r.data.ok !== false));
  return {
    ok: businessOk, kind, id, device: device.sn, channel: r.via || 'hub', latencyMs: Date.now() - started,
    status: r.status || (businessOk ? 200 : 502), error: businessOk ? '' : ((r.data && (r.data.error || r.data.code)) || r.error || '执行失败'),
    result: r.data || r,
  };
}

module.exports = { KINDS, REFERENCE, syncCompanion, list, diff, test, resolve };
