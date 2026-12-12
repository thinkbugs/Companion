'use strict';

const db = require('./db');
const performance = require('./performance');
const { now, parseJson, toJson } = require('./util');

const STATUSES = ['draft', 'pending', 'published', 'rejected', 'offline'];
const LICENSE_TYPES = ['authorized', 'platform', 'cc', 'free'];
const COVERS = ['jade', 'ink', 'copper', 'sand'];

function str(value, max) {
  return String(value === undefined || value === null ? '' : value).trim().slice(0, max);
}

function today() { return new Date().toISOString().slice(0, 10); }

function licenseActive(row) {
  return !row.license_expires_at || String(row.license_expires_at) >= today();
}

function orgLookup(id) {
  return id ? db.get('SELECT id, name FROM orgs WHERE id = ?', Number(id)) : null;
}

function dto(row, opts = {}) {
  if (!row) return null;
  const items = opts.withItems === false ? undefined : db.all(
    'SELECT * FROM content_package_items WHERE package_id = ? ORDER BY sort_order, id', row.id
  ).map((i) => ({
    id: i.id, type: i.type, refCode: i.ref_code || '', refId: i.ref_id || 0,
    name: i.name || '', snapshot: parseJson(i.snapshot, {}), sortOrder: i.sort_order,
  }));
  const claims = opts.withClaims ? db.all(
    `SELECT e.*, o.name AS org_name FROM content_entitlements e
     LEFT JOIN orgs o ON o.id = e.org_id WHERE e.package_id = ? ORDER BY e.claimed_at DESC`, row.id
  ).map((e) => ({
    id: e.id, orgId: e.org_id, orgName: e.org_name || `#${e.org_id}`,
    status: e.status, claimedBy: e.claimed_by || '', claimedAt: e.claimed_at,
    revokedAt: e.revoked_at || null, packageVersion: e.package_version,
  })) : undefined;
  const org = row.org_id ? orgLookup(row.org_id) : null;
  return {
    id: row.id, code: row.code, title: row.title, subtitle: row.subtitle || '',
    description: row.description || '', category: row.category || '节目', cover: row.cover || 'jade',
    tags: parseJson(row.tags, []), orgId: row.org_id || null, orgName: org ? org.name : '',
    licenseType: row.license_type, licenseName: row.license_name || '', licenseUrl: row.license_url || '',
    licenseNote: row.license_note || '', licenseExpiresAt: row.license_expires_at || '',
    licenseExpired: !licenseActive(row),
    priceCents: row.price_cents || 0,
    status: row.status, version: row.version || 1,
    submittedAt: row.submitted_at || null, reviewedBy: row.reviewed_by || '',
    reviewedAt: row.reviewed_at || null, reviewNote: row.review_note || '',
    publishedAt: row.published_at || null, offlineAt: row.offline_at || null,
    createdBy: row.created_by || '', createdAt: row.created_at, updatedAt: row.updated_at || null,
    itemCount: items ? items.length : db.get('SELECT COUNT(*) AS c FROM content_package_items WHERE package_id = ?', row.id).c,
    claimCount: opts.withClaims ? claims.length : db.get("SELECT COUNT(*) AS c FROM content_entitlements WHERE package_id = ? AND status='active'", row.id).c,
    items, claims,
  };
}

function nextCode() {
  for (let i = 0; i < 20; i += 1) {
    const code = `pkg_${Date.now().toString(36)}${i ? `_${i}` : ''}`.slice(0, 40);
    if (!db.get('SELECT id FROM content_packages WHERE code = ?', code)) return code;
  }
  return `pkg_${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeItems(rawItems) {
  if (!Array.isArray(rawItems) || !rawItems.length) return { error: '至少添加一个节目或音频' };
  const items = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const raw = rawItems[i] || {};
    const type = str(raw.type, 20);
    if (type === 'program') {
      const code = str(raw.code || raw.refCode, 80);
      const p = performance.getProgram(code);
      if (!p) return { error: `第 ${i + 1} 个节目 ${code} 不存在` };
      if (p.status !== 'published') return { error: `节目 ${code} 尚未上架，不能放入内容包` };
      items.push({
        type, refCode: code, refId: 0, name: p.name, sortOrder: i,
        snapshot: {
          code: p.code, name: p.name, subtitle: p.subtitle, category: p.category, cover: p.cover,
          durationMs: p.durationMs, audiences: p.audiences, status: p.status, source: p.source, version: p.version,
        },
      });
    } else if (type === 'audio') {
      const id = Number(raw.id || raw.refId) || 0;
      const a = id ? db.get('SELECT * FROM audio_assets WHERE id = ?', id) : null;
      if (!a) return { error: `第 ${i + 1} 个音频不存在` };
      if (a.status !== 'published') return { error: `音频 ${a.title} 尚未发布，不能放入内容包` };
      items.push({
        type, refCode: '', refId: id, name: a.title, sortOrder: i,
        snapshot: {
          id: a.id, title: a.title, category: a.category, fileName: a.file_name,
          durationMs: a.duration_ms || 0, license: a.license || '', source: a.source || '', status: a.status,
        },
      });
    } else {
      return { error: `第 ${i + 1} 项类型不支持：${type || '(空)'}` };
    }
  }
  return { items };
}

function validate(input, existing = null) {
  const errors = [];
  const base = existing || {};
  const title = str(input.title === undefined ? base.title : input.title, 80);
  if (!title) errors.push('内容包标题不能为空');
  const category = str(input.category === undefined ? base.category : input.category, 30) || '节目';
  const cover = COVERS.includes(input.cover) ? input.cover : (COVERS.includes(base.cover) ? base.cover : 'jade');
  const tags = [...new Set(((input.tags === undefined ? base.tags : input.tags) || []).map((t) => str(t, 20)).filter(Boolean))].slice(0, 10);
  const orgId = input.orgId === undefined ? (base.orgId || null) : (input.orgId ? Number(input.orgId) : null);
  if (orgId && !orgLookup(orgId)) errors.push('指定机构不存在');
  const licenseType = LICENSE_TYPES.includes(input.licenseType) ? input.licenseType : (LICENSE_TYPES.includes(base.licenseType) ? base.licenseType : 'authorized');
  const licenseName = str(input.licenseName === undefined ? base.licenseName : input.licenseName, 120);
  if (!licenseName) errors.push('请填写授权/版权名称（如：平台自制、红歌授权协议）');
  const expires = str(input.licenseExpiresAt === undefined ? base.licenseExpiresAt : input.licenseExpiresAt, 20);
  if (expires && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) errors.push('授权到期日格式应为 YYYY-MM-DD');
  const priceCents = Number(input.priceCents === undefined ? base.priceCents : input.priceCents) || 0;
  if (priceCents > 0) errors.push('支付未接入：内容市场当前只支持授权/免费内容，价格必须为 0');
  const rawItems = input.items === undefined ? (base.items || []) : input.items;
  const itemResult = normalizeItems(rawItems);
  if (itemResult.error) errors.push(itemResult.error);
  return {
    errors,
    data: {
      title, subtitle: str(input.subtitle === undefined ? base.subtitle : input.subtitle, 160),
      description: str(input.description === undefined ? base.description : input.description, 2000),
      category, cover, tags, orgId, licenseType, licenseName,
      licenseUrl: str(input.licenseUrl === undefined ? base.licenseUrl : input.licenseUrl, 500),
      licenseNote: str(input.licenseNote === undefined ? base.licenseNote : input.licenseNote, 1000),
      licenseExpiresAt: expires, priceCents: 0,
      items: itemResult.items || [],
    },
  };
}

function replaceItems(packageId, items) {
  db.run('DELETE FROM content_package_items WHERE package_id = ?', packageId);
  for (const item of items) {
    db.run(`INSERT INTO content_package_items (package_id, type, ref_code, ref_id, name, snapshot, sort_order)
      VALUES (?,?,?,?,?,?,?)`,
      packageId, item.type, item.refCode || '', item.refId || 0, item.name || '',
      toJson(item.snapshot || {}), item.sortOrder || 0);
  }
}

function listPackages({ status = '', orgId = 0, q = '' } = {}) {
  const where = [];
  const args = [];
  if (status) { where.push('status = ?'); args.push(status); }
  if (orgId) { where.push('(org_id IS NULL OR org_id = ?)'); args.push(Number(orgId)); }
  const key = String(q || '').trim();
  const rows = db.all(`SELECT * FROM content_packages ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC, id DESC`, ...args);
  const list = rows.map((r) => dto(r));
  return key ? list.filter((p) => `${p.title} ${p.code} ${p.category} ${p.licenseName}`.toLowerCase().includes(key.toLowerCase())) : list;
}

function getPackage(id) {
  return dto(db.get('SELECT * FROM content_packages WHERE id = ?', Number(id)), { withClaims: true });
}

function createPackage(input = {}, actor = 'system') {
  const v = validate(input, null);
  if (v.errors.length) return { error: { status: 400, body: { ok: false, error: '内容包校验失败', errors: v.errors } } };
  const code = nextCode();
  const d = v.data;
  const r = db.run(`INSERT INTO content_packages
    (code, title, subtitle, description, category, cover, tags, org_id, license_type, license_name, license_url, license_note,
     license_expires_at, price_cents, status, version, created_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    code, d.title, d.subtitle, d.description, d.category, d.cover, toJson(d.tags), d.orgId, d.licenseType,
    d.licenseName, d.licenseUrl, d.licenseNote, d.licenseExpiresAt, 0, 'draft', 1, actor, now(), now());
  const id = Number(r.lastInsertRowid);
  replaceItems(id, d.items);
  return { package: getPackage(id) };
}

function updatePackage(id, input = {}, actor = 'system') {
  const row = db.get('SELECT * FROM content_packages WHERE id = ?', Number(id));
  if (!row) return { error: { status: 404, body: { ok: false, error: '内容包不存在' } } };
  if (!['draft', 'rejected'].includes(row.status)) {
    return { error: { status: 409, body: { ok: false, error: '待审核/已上架的内容包不能直接修改，请先下架或新建版本' } } };
  }
  const existing = dto(row, { withItems: true });
  const v = validate(input, existing);
  if (v.errors.length) return { error: { status: 400, body: { ok: false, error: '内容包校验失败', errors: v.errors } } };
  const d = v.data;
  const version = (Number(row.version) || 1) + 1;
  db.run(`UPDATE content_packages SET title=?, subtitle=?, description=?, category=?, cover=?, tags=?, org_id=?,
    license_type=?, license_name=?, license_url=?, license_note=?, license_expires_at=?, status='draft', version=?,
    review_note='', updated_at=? WHERE id=?`,
    d.title, d.subtitle, d.description, d.category, d.cover, toJson(d.tags), d.orgId,
    d.licenseType, d.licenseName, d.licenseUrl, d.licenseNote, d.licenseExpiresAt, version, now(), row.id);
  replaceItems(row.id, d.items);
  void actor;
  return { package: getPackage(row.id) };
}

function submitPackage(id) {
  const row = db.get('SELECT * FROM content_packages WHERE id = ?', Number(id));
  if (!row) return { error: { status: 404, body: { ok: false, error: '内容包不存在' } } };
  if (!['draft', 'rejected'].includes(row.status)) return { error: { status: 409, body: { ok: false, error: '当前状态不能提交审核' } } };
  const p = dto(row, { withItems: true });
  if (!p.itemCount) return { error: { status: 400, body: { ok: false, error: '内容包没有节目/音频' } } };
  if (!p.licenseName) return { error: { status: 400, body: { ok: false, error: '缺少授权/版权信息' } } };
  db.run("UPDATE content_packages SET status='pending', submitted_at=?, review_note='', updated_at=? WHERE id=?", now(), now(), row.id);
  return { package: getPackage(row.id) };
}

function reviewPackage(id, { approve, note }, reviewer = 'reviewer') {
  const row = db.get('SELECT * FROM content_packages WHERE id = ?', Number(id));
  if (!row) return { error: { status: 404, body: { ok: false, error: '内容包不存在' } } };
  if (row.status !== 'pending') return { error: { status: 409, body: { ok: false, error: '只有待审核内容包可以审核' } } };
  const approved = !!approve;
  const status = approved ? 'published' : 'rejected';
  db.run(`UPDATE content_packages SET status=?, reviewed_by=?, reviewed_at=?, review_note=?, published_at=?, offline_at=NULL, updated_at=? WHERE id=?`,
    status, reviewer, now(), str(note, 500), approved ? now() : null, now(), row.id);
  return { package: getPackage(row.id) };
}

function offlinePackage(id) {
  const row = db.get('SELECT * FROM content_packages WHERE id = ?', Number(id));
  if (!row) return { error: { status: 404, body: { ok: false, error: '内容包不存在' } } };
  if (row.status !== 'published') return { error: { status: 409, body: { ok: false, error: '只有已上架内容包可以下架' } } };
  db.run("UPDATE content_packages SET status='offline', offline_at=?, updated_at=? WHERE id=?", now(), now(), row.id);
  return { package: getPackage(row.id) };
}

function claimPackage(id, orgId, actor = 'system') {
  const row = db.get('SELECT * FROM content_packages WHERE id = ?', Number(id));
  if (!row) return { error: { status: 404, body: { ok: false, error: '内容包不存在' } } };
  if (row.status !== 'published') return { error: { status: 409, body: { ok: false, error: '内容包未上架' } } };
  if (!licenseActive(row)) return { error: { status: 409, body: { ok: false, error: '内容包授权已过期' } } };
  if (!orgId) return { error: { status: 400, body: { ok: false, error: '需要机构才能领取' } } };
  if (row.org_id && Number(row.org_id) !== Number(orgId)) {
    return { error: { status: 403, body: { ok: false, error: '该内容包仅授权给指定机构' } } };
  }
  const existing = db.get('SELECT * FROM content_entitlements WHERE package_id = ? AND org_id = ?', row.id, Number(orgId));
  if (existing) {
    db.run("UPDATE content_entitlements SET status='active', package_version=?, revoked_at=NULL, revoked_by=NULL, claimed_by=?, claimed_at=? WHERE id=?",
      row.version, actor, now(), existing.id);
  } else {
    db.run(`INSERT INTO content_entitlements (package_id, package_version, org_id, claimed_by, status, claimed_at)
      VALUES (?,?,?,?,?,?)`, row.id, row.version, Number(orgId), actor, 'active', now());
  }
  return { ok: true, package: dto(row), orgId: Number(orgId) };
}

function listEntitlements({ orgId = 0, packageId = 0 } = {}) {
  const where = [];
  const args = [];
  if (orgId) { where.push('e.org_id = ?'); args.push(Number(orgId)); }
  if (packageId) { where.push('e.package_id = ?'); args.push(Number(packageId)); }
  return db.all(`SELECT e.*, p.title, p.code, p.license_name, p.license_expires_at, p.status AS package_status, o.name AS org_name
    FROM content_entitlements e JOIN content_packages p ON p.id = e.package_id LEFT JOIN orgs o ON o.id = e.org_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY e.claimed_at DESC`, ...args).map((e) => ({
    id: e.id, packageId: e.package_id, packageCode: e.code, title: e.title, orgId: e.org_id,
    orgName: e.org_name || `#${e.org_id}`, status: e.status, claimedBy: e.claimed_by || '',
    claimedAt: e.claimed_at, revokedAt: e.revoked_at || null, packageVersion: e.package_version,
    licenseName: e.license_name, licenseExpiresAt: e.license_expires_at, packageStatus: e.package_status,
  }));
}

function revokeEntitlement(id, actor = 'system') {
  const row = db.get('SELECT * FROM content_entitlements WHERE id = ?', Number(id));
  if (!row) return { error: { status: 404, body: { ok: false, error: '授权记录不存在' } } };
  db.run("UPDATE content_entitlements SET status='revoked', revoked_at=?, revoked_by=? WHERE id=?", now(), actor, row.id);
  return { ok: true };
}

function orgHasEntitlementFor(packageId, orgId) {
  if (!orgId) return false;
  const row = db.get("SELECT e.id FROM content_entitlements e JOIN content_packages p ON p.id = e.package_id " +
    "WHERE e.status='active' AND e.package_id=? AND e.org_id=? AND p.status='published' " +
    "AND (p.license_expires_at IS NULL OR p.license_expires_at='' OR p.license_expires_at >= ?)",
  Number(packageId), Number(orgId), today());
  return !!row;
}

function isProgramGated(code) {
  return !!db.get("SELECT i.id FROM content_package_items i WHERE i.type='program' AND i.ref_code=? LIMIT 1", String(code || ''));
}

function canUseProgram(code, orgId) {
  if (!isProgramGated(code)) return true;
  if (!orgId) return false;
  const row = db.get("SELECT i.id FROM content_package_items i JOIN content_packages p ON p.id = i.package_id " +
    "JOIN content_entitlements e ON e.package_id = p.id AND e.org_id = ? AND e.status='active' " +
    "WHERE i.type='program' AND i.ref_code=? AND p.status='published' " +
    "AND (p.license_expires_at IS NULL OR p.license_expires_at='' OR p.license_expires_at >= ?) LIMIT 1",
  Number(orgId), String(code || ''), today());
  return !!row;
}

function packagesForDevice(device) {
  const orgId = device && device.org_id ? Number(device.org_id) : 0;
  const rows = db.all("SELECT * FROM content_packages WHERE status='published' AND (org_id IS NULL OR org_id = ?) ORDER BY published_at DESC, id DESC", orgId || -1);
  return rows.map((row) => {
    const p = dto(row);
    p.claimed = orgId ? orgHasEntitlementFor(row.id, orgId) : false;
    p.licenseExpired = !licenseActive(row);
    return p;
  });
}

function claimForDevice(packageId, device, actor) {
  if (!device || !device.org_id) return { error: { status: 400, body: { ok: false, error: '当前设备未归属机构，无法领取内容包' } } };
  return claimPackage(packageId, device.org_id, actor);
}

module.exports = {
  STATUSES, LICENSE_TYPES, COVERS,
  listPackages, getPackage, createPackage, updatePackage, submitPackage, reviewPackage, offlinePackage,
  claimPackage, claimForDevice, listEntitlements, revokeEntitlement,
  isProgramGated, canUseProgram, packagesForDevice, orgHasEntitlementFor, licenseActive,
};
