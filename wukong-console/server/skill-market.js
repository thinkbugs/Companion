'use strict';

const db = require('./db');
const { now, parseJson, toJson } = require('./util');

function marketError(message, code, status) {
  return Object.assign(new Error(message), { code: code || 'skill_market_error', status: status || 400 });
}

function initialOf(name) {
  const s = String(name || '').trim();
  if (!s) return '?';
  const ch = Array.from(s)[0];
  return /[a-z]/.test(ch) ? ch.toUpperCase() : ch;
}

function syncCatalog() {
  const ts = now();
  let created = 0;
  const skills = db.all('SELECT * FROM skills ORDER BY sort_order, id');
  for (const s of skills) {
    if (!db.get('SELECT skill_key FROM skill_catalog WHERE skill_key = ?', s.code)) {
      db.run(
        'INSERT INTO skill_catalog (skill_key, version, category, icon, changelog, compatibility, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
        s.code, '1.0.0', String(s.category || '未分类'), initialOf(s.name), '', '',
        s.type === 'builtin' ? 'builtin' : 'registered', ts, ts
      );
      created += 1;
    }
    if (!db.get('SELECT id FROM skill_versions WHERE skill_key = ? LIMIT 1', s.code)) {
      recordVersionHistory(s.code, { action: 'seed', createdBy: 'system' });
    }
  }
  return { created, total: skills.length };
}

function snapshotOf(skillKey) {
  const skill = skillRow(skillKey);
  const cat = catalogRow(skillKey);
  if (!skill || !cat) return null;
  return {
    skillKey: skill.code,
    name: skill.name,
    description: skill.description || '',
    type: skill.type,
    version: cat.version || '1.0.0',
    changelog: cat.changelog || '',
    compatibility: cat.compatibility || '',
    category: cat.category || String(skill.category || '未分类'),
    icon: cat.icon || initialOf(skill.name),
    source: cat.source || (skill.type === 'builtin' ? 'builtin' : 'registered'),
    updatedAt: cat.updated_at || null,
  };
}

function versionView(row) {
  if (!row) return null;
  return {
    id: row.id,
    skillKey: row.skill_key,
    version: row.version,
    changelog: row.changelog || '',
    compatibility: row.compatibility || '',
    category: row.category || '',
    icon: row.icon || '',
    snapshot: parseJson(row.snapshot_json, {}),
    action: row.action || 'update',
    createdAt: row.created_at,
    createdBy: row.created_by || '',
  };
}

function recordVersionHistory(skillKey, opts = {}) {
  const snap = opts.snapshot || snapshotOf(skillKey);
  if (!snap) return null;
  const ts = now();
  const r = db.run(
    'INSERT INTO skill_versions (skill_key, version, changelog, compatibility, category, icon, snapshot_json, action, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)',
    snap.skillKey, snap.version, snap.changelog || '', snap.compatibility || '', snap.category || '', snap.icon || '',
    toJson(snap), String(opts.action || 'update'), ts, String(opts.createdBy || '')
  );
  return versionView(db.get('SELECT * FROM skill_versions WHERE id = ?', Number(r.lastInsertRowid)));
}

function ensureBaselineHistory(skillKey) {
  const skill = skillRow(skillKey);
  if (!skill) return null;
  syncCatalog();
  if (db.get('SELECT id FROM skill_versions WHERE skill_key = ? LIMIT 1', skill.code)) return null;
  return recordVersionHistory(skill.code, { action: 'seed', createdBy: 'system' });
}

function listVersions(skillKey) {
  const skill = skillRow(skillKey);
  if (!skill) throw marketError('技能不存在', 'skill_not_found', 404);
  syncCatalog();
  ensureBaselineHistory(skill.code);
  const rows = db.all('SELECT * FROM skill_versions WHERE skill_key = ? ORDER BY created_at DESC, id DESC', skill.code);
  const item = catalogItem(skill.code);
  return {
    skillKey: skill.code,
    current: item ? {
      version: item.version, changelog: item.changelog, compatibility: item.compatibility,
      category: item.category, icon: item.icon, updatedAt: item.updatedAt,
    } : null,
    versions: rows.map(versionView),
  };
}

function rollbackCatalogMeta(skillKey, version, actor = '') {
  const skill = skillRow(skillKey);
  if (!skill) throw marketError('技能不存在', 'skill_not_found', 404);
  syncCatalog();
  ensureBaselineHistory(skill.code);
  const v = String(version === undefined || version === null ? '' : version).trim();
  if (!/^[0-9A-Za-z][0-9A-Za-z._+-]{0,31}$/.test(v)) throw marketError('version 格式非法（1–32 位字母数字._+-）', 'invalid_version', 400);
  const cur = catalogRow(skill.code);
  const curVersion = cur ? cur.version : '1.0.0';
  if (v === curVersion) throw marketError('目标版本已是当前版本', 'already_current', 409);
  const row = db.get('SELECT * FROM skill_versions WHERE skill_key = ? AND version = ? ORDER BY id DESC LIMIT 1', skill.code, v);
  if (!row) throw marketError(`历史版本不存在：${v}`, 'version_not_found', 404);
  const snap = parseJson(row.snapshot_json, {}) || {};
  const restored = {
    version: row.version || v,
    changelog: snap.changelog !== undefined ? String(snap.changelog || '') : String(row.changelog || ''),
    compatibility: snap.compatibility !== undefined ? String(snap.compatibility || '') : String(row.compatibility || ''),
    category: snap.category !== undefined ? String(snap.category || '') : String(row.category || ''),
    icon: snap.icon !== undefined ? String(snap.icon || '') : String(row.icon || ''),
  };
  if (!restored.category) restored.category = cur && cur.category ? cur.category : String(skill.category || '未分类');
  if (!restored.icon) restored.icon = cur && cur.icon ? cur.icon : initialOf(skill.name);
  const ts = now();
  db.run(
    'UPDATE skill_catalog SET version=?, category=?, icon=?, changelog=?, compatibility=?, updated_at=? WHERE skill_key=?',
    restored.version, restored.category, restored.icon, restored.changelog, restored.compatibility, ts, skill.code
  );
  const history = recordVersionHistory(skill.code, {
    action: 'rollback', createdBy: actor,
    snapshot: Object.assign({}, snapshotOf(skill.code), { rollbackFrom: curVersion, historyId: row.id }),
  });
  const item = catalogItem(skill.code);
  return {
    item,
    rollback: { from: curVersion, to: restored.version, restoredVersionId: row.id, historyRecordId: history ? history.id : null },
  };
}

function catalogItem(skillKey) {
  const out = catalog(null);
  return out.catalog.find((x) => x.skillKey === skillKey) || null;
}

function catalogRow(skillKey) {
  return db.get('SELECT * FROM skill_catalog WHERE skill_key = ?', String(skillKey || '')) || null;
}

function skillRow(skillKey) {
  return db.get('SELECT * FROM skills WHERE code = ?', String(skillKey || '')) || null;
}

function installRow(deviceId, skillKey) {
  return db.get('SELECT * FROM skill_installs WHERE device_id = ? AND skill_key = ?', Number(deviceId), String(skillKey || '')) || null;
}

function effectiveState(skill, row) {
  const globalEnabled = !!Number(skill.enabled);
  if (!row) {
    return { installed: true, deviceEnabled: true, rawEnabled: true, enabled: globalEnabled, effectiveEnabled: globalEnabled };
  }
  const installed = !!Number(row.installed);
  const rawEnabled = !!Number(row.enabled);
  const deviceEnabled = installed && rawEnabled;
  const effectiveEnabled = globalEnabled && deviceEnabled;
  return { installed, deviceEnabled, rawEnabled, enabled: effectiveEnabled, effectiveEnabled };
}

function round2(v) {
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100;
}

function ratingAggregate(skillKey, deviceId) {
  const sql = deviceId
    ? 'SELECT COUNT(*) n, AVG(rating) avg FROM skill_ratings WHERE skill_key = ? AND device_id = ? AND COALESCE(hidden,0)=0'
    : 'SELECT COUNT(*) n, AVG(rating) avg FROM skill_ratings WHERE skill_key = ? AND COALESCE(hidden,0)=0';
  const row = deviceId ? db.get(sql, String(skillKey), Number(deviceId)) : db.get(sql, String(skillKey));
  return { average: row && row.n ? round2(row.avg) : null, count: Number(row && row.n) || 0 };
}

function stateView(deviceId, skillKey) {
  const skill = skillRow(skillKey);
  if (!skill) throw marketError('技能不存在', 'skill_not_found', 404);
  const row = installRow(deviceId, skillKey);
  const st = effectiveState(skill, row);
  return Object.assign({
    deviceId: Number(deviceId),
    skillKey: skill.code,
    globalEnabled: !!Number(skill.enabled),
    exposed: !!Number(skill.expose),
  }, st, {
    installedAt: row ? row.created_at : null,
    updatedAt: row ? row.updated_at : null,
  });
}

function catalog(deviceId = null, opts = {}) {
  syncCatalog();
  const did = deviceId === null || deviceId === undefined || deviceId === '' ? null : Number(deviceId);
  const skills = db.all('SELECT * FROM skills ORDER BY sort_order, id');
  const catRows = new Map(db.all('SELECT * FROM skill_catalog').map((r) => [r.skill_key, r]));
  const devices = db.all('SELECT id, name, sn FROM devices WHERE deleted = 0 ORDER BY id');
  const scopedDevices = opts.onlyDevice && did
    ? devices.filter((d) => Number(d.id) === did)
    : devices;
  const installMap = new Map();
  for (const row of db.all('SELECT * FROM skill_installs')) {
    const key = `${row.device_id}:${row.skill_key}`;
    installMap.set(key, row);
  }
  const ratings = new Map();
  for (const r of db.all('SELECT skill_key, COUNT(*) n, AVG(rating) avg FROM skill_ratings WHERE COALESCE(hidden,0)=0 GROUP BY skill_key')) {
    ratings.set(r.skill_key, { average: round2(r.avg), count: Number(r.n) || 0 });
  }
  const deviceRatings = new Map();
  if (did) {
    for (const r of db.all('SELECT skill_key, COUNT(*) n, AVG(rating) avg FROM skill_ratings WHERE device_id = ? AND COALESCE(hidden,0)=0 GROUP BY skill_key', did)) {
      deviceRatings.set(r.skill_key, { average: round2(r.avg), count: Number(r.n) || 0 });
    }
  }
  const items = skills.map((s) => {
    const cat = catRows.get(s.code) || {};
    const row = did ? installMap.get(`${did}:${s.code}`) || null : null;
    const st = did ? effectiveState(s, row) : {
      installed: null, deviceEnabled: null, rawEnabled: null,
      enabled: !!Number(s.enabled), effectiveEnabled: !!Number(s.enabled),
    };
    const applicableDevices = scopedDevices
      .filter((d) => {
        const stD = effectiveState(s, installMap.get(`${d.id}:${s.code}`) || null);
        return !!Number(s.enabled) && stD.installed && stD.deviceEnabled;
      })
      .map((d) => ({ deviceId: d.id, name: d.name }));
    const rating = ratings.get(s.code) || { average: null, count: 0 };
    return {
      skillKey: s.code,
      code: s.code,
      name: s.name,
      description: s.description || '',
      version: cat.version || '1.0.0',
      category: cat.category || s.category || '未分类',
      groupName: s.group_name || '',
      icon: cat.icon || initialOf(s.name),
      iconLetter: initialOf(s.name),
      tags: parseJson(s.tags, []),
      changelog: cat.changelog || '',
      compatibility: cat.compatibility || '',
      source: cat.source || (s.type === 'builtin' ? 'builtin' : 'registered'),
      type: s.type,
      globalEnabled: !!Number(s.enabled),
      exposed: !!Number(s.expose),
      installed: st.installed,
      deviceEnabled: st.deviceEnabled,
      enabled: st.enabled,
      effectiveEnabled: st.effectiveEnabled,
      rating,
      ...(did ? { deviceRating: deviceRatings.get(s.code) || { average: null, count: 0 } } : {}),
      applicableDevices,
      updatedAt: Math.max(Number(cat.updated_at) || 0, Number(s.updated_at) || 0) || null,
    };
  });
  const catMap = new Map();
  for (const item of items) catMap.set(item.category, (catMap.get(item.category) || 0) + 1);
  return {
    catalog: items,
    categories: [...catMap.entries()].map(([name, count]) => ({ name, count })),
  };
}

function updateCatalogMeta(skillKey, patch = {}, actor = '') {
  const skill = skillRow(skillKey);
  if (!skill) throw marketError('技能不存在', 'skill_not_found', 404);
  syncCatalog();
  ensureBaselineHistory(skill.code);
  const cur = catalogRow(skill.code);
  const next = {
    version: cur ? cur.version : '1.0.0',
    category: cur ? cur.category : String(skill.category || '未分类'),
    icon: cur ? cur.icon : initialOf(skill.name),
    changelog: cur ? cur.changelog : '',
    compatibility: cur ? cur.compatibility : '',
  };
  let touched = false;
  if (patch.version !== undefined) {
    const v = String(patch.version || '').trim();
    if (!/^[0-9A-Za-z][0-9A-Za-z._+-]{0,31}$/.test(v)) throw marketError('version 格式非法（1–32 位字母数字._+-）', 'invalid_version', 400);
    next.version = v; touched = true;
  }
  if (patch.changelog !== undefined) {
    const v = String(patch.changelog || '').trim();
    if (v.length > 2000) throw marketError('changelog 过长（最多 2000 字）', 'invalid_changelog', 400);
    next.changelog = v; touched = true;
  }
  if (patch.compatibility !== undefined) {
    const v = String(patch.compatibility || '').trim();
    if (v.length > 500) throw marketError('compatibility 过长（最多 500 字）', 'invalid_compatibility', 400);
    next.compatibility = v; touched = true;
  }
  if (patch.icon !== undefined) {
    const v = String(patch.icon || '').trim().slice(0, 16);
    next.icon = v || initialOf(skill.name); touched = true;
  }
  if (patch.category !== undefined) {
    const v = String(patch.category || '').trim().slice(0, 64);
    next.category = v || String(skill.category || '未分类'); touched = true;
  }
  if (!touched) throw marketError('没有可更新的字段（version/changelog/compatibility/icon/category）', 'no_fields', 400);
  const ts = now();
  db.run(
    'UPDATE skill_catalog SET version=?, category=?, icon=?, changelog=?, compatibility=?, updated_at=? WHERE skill_key=?',
    next.version, next.category, next.icon, next.changelog, next.compatibility, ts, skill.code
  );
  recordVersionHistory(skill.code, { action: 'update', createdBy: actor });
  return catalog(null).catalog.find((x) => x.skillKey === skill.code) || null;
}

function applyDeviceAction(deviceId, skillKey, action) {
  const did = Number(deviceId);
  const device = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', did);
  if (!device) throw marketError('设备不存在', 'device_not_found', 404);
  const skill = skillRow(skillKey);
  if (!skill) throw marketError('技能不存在', 'skill_not_found', 404);
  const act = String(action || '').trim();
  if (!['install', 'uninstall', 'enable', 'disable'].includes(act)) throw marketError('action 必须为 install/uninstall/enable/disable', 'invalid_action', 400);
  syncCatalog();
  const cur = installRow(did, skill.code);
  const before = effectiveState(skill, cur);
  let nextInstalled;
  let nextEnabled;
  if (act === 'install') {
    if (!cur) { nextInstalled = 1; nextEnabled = 1; }
    else if (!Number(cur.installed)) { nextInstalled = 1; nextEnabled = 1; }
    else { nextInstalled = 1; nextEnabled = Number(cur.enabled) ? 1 : 0; }
  } else if (act === 'uninstall') {
    nextInstalled = 0; nextEnabled = 0;
  } else if (act === 'enable') {
    if (cur && !Number(cur.installed)) throw marketError('技能未安装，不能启用', 'skill_not_installed', 409);
    nextInstalled = 1; nextEnabled = 1;
  } else {
    if (cur && !Number(cur.installed)) throw marketError('技能未安装，不能禁用', 'skill_not_installed', 409);
    nextInstalled = 1; nextEnabled = 0;
  }
  const ts = now();
  const changed = !cur || Number(cur.installed) !== nextInstalled || Number(cur.enabled) !== nextEnabled;
  if (!cur) {
    db.run('INSERT INTO skill_installs (device_id, skill_key, installed, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?)',
      did, skill.code, nextInstalled, nextEnabled, ts, ts);
  } else if (changed) {
    db.run('UPDATE skill_installs SET installed=?, enabled=?, updated_at=? WHERE device_id=? AND skill_key=?',
      nextInstalled, nextEnabled, ts, did, skill.code);
  }
  const after = stateView(did, skill.code);
  const row = installRow(did, skill.code);
  return {
    deviceId: did, deviceSn: device.sn, skillKey: skill.code, action: act,
    changed,
    previous: before,
    state: after,
    row: row ? { installed: !!Number(row.installed), enabled: !!Number(row.enabled), createdAt: row.created_at, updatedAt: row.updated_at } : null,
  };
}

function rateDevice({ deviceId, skillKey, appUserId, rating, comment = '' }) {
  const did = Number(deviceId);
  const device = db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', did);
  if (!device) throw marketError('设备不存在', 'device_not_found', 404);
  const skill = skillRow(skillKey);
  if (!skill) throw marketError('技能不存在', 'skill_not_found', 404);
  const r = Number(rating);
  if (!Number.isInteger(r) || r < 1 || r > 5) throw marketError('rating 必须为 1–5 的整数', 'invalid_rating', 400);
  const text = String(comment === undefined || comment === null ? '' : comment).trim().slice(0, 500);
  const cur = installRow(did, skill.code);
  const st = effectiveState(skill, cur);
  if (!st.installed) throw marketError('该设备未安装此技能，不能评分', 'skill_not_installed', 403);
  const existing = db.get('SELECT * FROM skill_ratings WHERE skill_key = ? AND device_id = ? AND app_user_id = ?', skill.code, did, Number(appUserId));
  const ts = now();
  if (existing) {
    db.run('UPDATE skill_ratings SET rating=?, comment=?, hidden=0, moderated_at=0, moderated_by=?, updated_at=? WHERE id=?', r, text, '', ts, existing.id);
  } else {
    db.run('INSERT INTO skill_ratings (skill_key, device_id, app_user_id, rating, comment, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
      skill.code, did, Number(appUserId), r, text, ts, ts);
  }
  const row = db.get('SELECT * FROM skill_ratings WHERE skill_key = ? AND device_id = ? AND app_user_id = ?', skill.code, did, Number(appUserId));
  return {
    rating: {
      skillKey: skill.code, deviceId: did, appUserId: Number(appUserId),
      rating: row.rating, comment: row.comment, createdAt: row.created_at, updatedAt: row.updated_at,
      updated: !!existing, status: Number(row.hidden) ? 'hidden' : 'visible', hidden: !!Number(row.hidden),
    },
    aggregate: ratingAggregate(skill.code),
    deviceAggregate: ratingAggregate(skill.code, did),
  };
}

function ratingView(row) {
  if (!row) return null;
  const hidden = !!Number(row.hidden);
  return {
    id: row.id,
    skillKey: row.skill_key,
    deviceId: row.device_id,
    deviceName: row.device_name || '',
    deviceSn: row.device_sn || '',
    appUserId: row.app_user_id,
    appUserName: row.app_user_name || '',
    rating: row.rating,
    comment: row.comment || '',
    hidden,
    status: hidden ? 'hidden' : 'visible',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    moderatedAt: Number(row.moderated_at) || null,
    moderatedBy: row.moderated_by || '',
  };
}

function listRatings(filters = {}) {
  const skillKey = String(filters.skillKey || '').trim();
  const status = String(filters.status || '').trim();
  if (status && !['visible', 'hidden', 'all'].includes(status)) throw marketError('status 必须为 visible/hidden/all', 'invalid_status', 400);
  let deviceId = null;
  if (filters.deviceId !== undefined && filters.deviceId !== null && String(filters.deviceId) !== '') {
    const n = Number(filters.deviceId);
    if (!Number.isInteger(n) || n <= 0) throw marketError('deviceId 非法', 'invalid_device', 400);
    deviceId = n;
    const dev = db.get('SELECT id FROM devices WHERE id = ? AND deleted = 0', n);
    if (!dev) throw marketError('设备不存在', 'device_not_found', 404);
  }
  if (skillKey) {
    const skill = skillRow(skillKey);
    if (!skill) throw marketError('技能不存在', 'skill_not_found', 404);
  }
  const where = [];
  const params = [];
  if (skillKey) { where.push('r.skill_key = ?'); params.push(skillKey); }
  if (deviceId) { where.push('r.device_id = ?'); params.push(deviceId); }
  const baseWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const countsRows = db.all(`SELECT COALESCE(hidden,0) h, COUNT(*) n FROM skill_ratings r ${baseWhere} GROUP BY COALESCE(hidden,0)`, ...params);
  const counts = { visible: 0, hidden: 0, total: 0 };
  for (const r of countsRows) {
    if (Number(r.h)) counts.hidden += Number(r.n); else counts.visible += Number(r.n);
    counts.total += Number(r.n);
  }
  const listWhere = where.slice();
  const listParams = params.slice();
  if (status === 'visible') listWhere.push('COALESCE(r.hidden,0)=0');
  else if (status === 'hidden') listWhere.push('COALESCE(r.hidden,0)=1');
  const listSql = `SELECT r.*, u.nickname AS app_user_name, d.name AS device_name, d.sn AS device_sn
    FROM skill_ratings r
    LEFT JOIN app_users u ON u.id = r.app_user_id
    LEFT JOIN devices d ON d.id = r.device_id
    ${listWhere.length ? `WHERE ${listWhere.join(' AND ')}` : ''}
    ORDER BY r.updated_at DESC, r.id DESC`;
  const rows = db.all(listSql, ...listParams);
  return {
    ratings: rows.map(ratingView),
    counts,
    aggregate: skillKey ? ratingAggregate(skillKey) : null,
    deviceAggregate: skillKey && deviceId ? ratingAggregate(skillKey, deviceId) : null,
  };
}

function moderateRating(idRaw, action, actor = '') {
  const idText = String(idRaw === undefined || idRaw === null ? '' : idRaw);
  if (!/^[1-9]\d*$/.test(idText)) throw marketError('评分 id 必须为正整数', 'invalid_rating_id', 400);
  const act = String(action || '').trim();
  if (!['hide', 'restore', 'delete'].includes(act)) throw marketError('action 必须为 hide/restore/delete', 'invalid_action', 400);
  const row = db.get('SELECT * FROM skill_ratings WHERE id = ?', Number(idText));
  if (!row) throw marketError('评分不存在', 'rating_not_found', 404);
  const ts = now();
  let changed = false;
  let deleted = false;
  if (act === 'hide') {
    changed = !Number(row.hidden);
    if (changed) db.run('UPDATE skill_ratings SET hidden=1, moderated_at=?, moderated_by=?, updated_at=? WHERE id=?', ts, actor, ts, row.id);
  } else if (act === 'restore') {
    changed = !!Number(row.hidden);
    if (changed) db.run('UPDATE skill_ratings SET hidden=0, moderated_at=?, moderated_by=?, updated_at=? WHERE id=?', ts, actor, ts, row.id);
  } else {
    const r = db.run('DELETE FROM skill_ratings WHERE id = ?', row.id);
    changed = Number(r.changes) > 0;
    deleted = changed;
  }
  const after = deleted ? null : db.get('SELECT r.*, u.nickname AS app_user_name, d.name AS device_name, d.sn AS device_sn FROM skill_ratings r LEFT JOIN app_users u ON u.id=r.app_user_id LEFT JOIN devices d ON d.id=r.device_id WHERE r.id=?', row.id);
  const viewRow = after || Object.assign({}, row, { device_name: '', device_sn: '', app_user_name: '' });
  return {
    action: act,
    changed,
    deleted,
    rating: ratingView(viewRow),
    aggregate: ratingAggregate(row.skill_key),
    deviceAggregate: ratingAggregate(row.skill_key, row.device_id),
  };
}

function deviceAvailability() {
  const skills = db.all('SELECT * FROM skills WHERE enabled = 1 ORDER BY id');
  const devices = db.all('SELECT id, sn FROM devices WHERE deleted = 0 ORDER BY id');
  const installMap = new Map();
  for (const row of db.all('SELECT * FROM skill_installs')) installMap.set(`${row.device_id}:${row.skill_key}`, row);
  const out = {};
  for (const d of devices) {
    const enabled = [];
    const installed = [];
    for (const s of skills) {
      const st = effectiveState(s, installMap.get(`${d.id}:${s.code}`) || null);
      if (st.installed) installed.push(s.code);
      if (st.effectiveEnabled) enabled.push(s.code);
    }
    out[d.sn] = { enabled, installed };
  }
  return out;
}

module.exports = {
  syncCatalog, catalog, updateCatalogMeta, applyDeviceAction, rateDevice, ratingAggregate,
  listVersions, rollbackCatalogMeta, listRatings, moderateRating, recordVersionHistory,
  deviceAvailability, effectiveState, stateView, initialOf,
};
