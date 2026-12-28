'use strict';

const crypto = require('crypto');
const db = require('./db');
const { now } = require('./util');
const xzConfig = require('./xiaozhi/config');
const { OpenAiLlm } = require('./xiaozhi/providers/llm');

const TYPES = new Set(['fact', 'pref', 'event']);
const SUMMARY_EVERY_TURNS = 6;
const MAX_MEMORIES = 500;

function newId(prefix) {
  return `${prefix}_${crypto.randomUUID()}`;
}

function safeText(value, max = 200) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function normalize(value) {
  return safeText(value, 500).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function bigrams(value) {
  const out = new Set();
  const s = normalize(value);
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

function similar(a, b) {
  const na = normalize(a);
  const nb = normalize(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length < 4 || nb.length < 4) return false;
  const A = bigrams(na);
  const B = bigrams(nb);
  if (!A.size || !B.size) return false;
  let hit = 0;
  for (const x of A) if (B.has(x)) hit++;
  return hit / Math.min(A.size, B.size) >= 0.78;
}

function personView(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    relation: row.relation || '',
    faceId: row.face_id || '',
    deviceId: row.device_id || null,
    ownerAppUserId: row.owner_app_user_id || null,
    memoryEnabled: Number(row.memory_enabled) !== 0,
    consentAt: row.consent_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
  };
}

function memoryView(row) {
  if (!row) return null;
  return {
    id: row.id,
    personId: row.person_id,
    type: row.type,
    content: row.content,
    confidence: Number(row.confidence) || 0,
    sourceSession: row.source_session || '',
    validFrom: row.valid_from || row.created_at,
    validTo: row.valid_to || null,
    deleted: !!row.valid_to,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
  };
}

function getPerson(id) {
  return db.get('SELECT * FROM people WHERE id = ?', String(id || ''));
}

function byFace(faceId, deviceId) {
  const fid = safeText(faceId, 160);
  if (!fid) return null;
  if (deviceId) {
    const exact = db.get('SELECT * FROM people WHERE face_id = ? AND device_id = ? ORDER BY updated_at DESC LIMIT 1', fid, Number(deviceId));
    if (exact) return exact;
  }
  return db.get('SELECT * FROM people WHERE face_id = ? ORDER BY updated_at DESC LIMIT 1', fid) || null;
}

function ensurePerson({ id, name, relation, faceId, deviceId } = {}) {
  const pid = safeText(id, 120);
  const nm = safeText(name, 40);
  const rel = safeText(relation, 20);
  const fid = safeText(faceId, 160);
  let row = pid ? getPerson(pid) : null;
  if (!row && fid) row = byFace(fid, deviceId);
  if (!row) {
    if (!pid && !fid) throw new Error('person id 或 faceId 必填');
    const newPersonId = pid || newId('person');
    const dev = deviceId ? db.get('SELECT owner_app_user_id, org_id FROM devices WHERE id = ?', Number(deviceId)) : null;
    const ts = now();
    db.run(
      `INSERT INTO people (id, name, relation, face_id, device_id, owner_app_user_id, org_id, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      newPersonId, nm || '家人', rel, fid || null, deviceId ? Number(deviceId) : null,
      (dev && dev.owner_app_user_id) || null, (dev && dev.org_id) || null, ts, ts
    );
    return getPerson(newPersonId);
  }
  const next = {
    name: nm || row.name,
    relation: rel || row.relation || '',
    face_id: fid || row.face_id || null,
    device_id: row.device_id || (deviceId ? Number(deviceId) : null),
  };
  if (next.name !== row.name || next.relation !== (row.relation || '') || next.face_id !== row.face_id || next.device_id !== row.device_id) {
    db.run('UPDATE people SET name = ?, relation = ?, face_id = ?, device_id = ?, updated_at = ? WHERE id = ?',
      next.name, next.relation, next.face_id, next.device_id, now(), row.id);
    row = getPerson(row.id);
  }
  return row;
}

function updatePerson({ id, name, relation, memoryEnabled } = {}) {
  const row = getPerson(id);
  if (!row) return null;
  const nextName = name !== undefined ? safeText(name, 40) : row.name;
  if (!nextName) throw new Error('name 不能为空');
  const nextRelation = relation !== undefined ? safeText(relation, 20) : (row.relation || '');
  const nextEnabled = memoryEnabled !== undefined ? (memoryEnabled ? 1 : 0) : (Number(row.memory_enabled) !== 0 ? 1 : 0);
  const consentAt = nextEnabled && !row.consent_at ? now() : row.consent_at;
  db.run('UPDATE people SET name = ?, relation = ?, memory_enabled = ?, consent_at = ?, updated_at = ? WHERE id = ?',
    nextName, nextRelation, nextEnabled, consentAt, now(), row.id);
  return getPerson(row.id);
}

function activeMemories(personId, limit = 20) {  return db.all(
    `SELECT * FROM memory_items WHERE person_id = ? AND valid_to IS NULL
     ORDER BY confidence DESC, updated_at DESC LIMIT ?`,
    String(personId || ''), Math.max(1, Math.min(100, Number(limit) || 20))
  );
}

function listMemory(personId, { limit = 20, includeDeleted = false } = {}) {
  const rows = includeDeleted
    ? db.all('SELECT * FROM memory_items WHERE person_id = ? ORDER BY updated_at DESC LIMIT ?', String(personId), Math.max(1, Math.min(500, Number(limit) || 20)))
    : activeMemories(personId, limit);
  return rows.map(memoryView);
}

function addMemory({ personId, type = 'fact', content, confidence = 0.7, sourceSession = '', deviceId = null, validFrom = null }) {
  const pid = safeText(personId, 120);
  const text = safeText(content, 500);
  const kind = TYPES.has(String(type)) ? String(type) : 'fact';
  if (!pid) throw new Error('personId 必填');
  if (!text) throw new Error('content 必填');
  const existing = db.all('SELECT * FROM memory_items WHERE person_id = ? AND valid_to IS NULL ORDER BY updated_at DESC LIMIT ?', pid, MAX_MEMORIES);
  const dup = existing.find((x) => similar(x.content, text));
  if (dup) return { duplicate: true, memory: memoryView(dup) };
  const ts = now();
  const id = newId('mem');
  const conf = Math.max(0, Math.min(1, Number(confidence)));
  db.run(
    `INSERT INTO memory_items (id, person_id, type, content, confidence, source_session, valid_from, valid_to, device_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id, pid, kind, text, Number.isFinite(conf) ? conf : 0.7, safeText(sourceSession, 120) || null,
    Number(validFrom) || ts, null, deviceId ? Number(deviceId) : null, ts, ts
  );
  db.run('UPDATE people SET consent_at = COALESCE(consent_at, ?), updated_at = ? WHERE id = ?', ts, ts, pid);
  return { duplicate: false, memory: memoryView(db.get('SELECT * FROM memory_items WHERE id = ?', id)) };
}

function updateMemory({ personId, id, content, type, confidence }) {
  const row = db.get('SELECT * FROM memory_items WHERE id = ? AND person_id = ?', String(id), String(personId));
  if (!row) return null;
  if (row.valid_to) return null;
  const text = content !== undefined ? safeText(content, 500) : row.content;
  const kind = type !== undefined && TYPES.has(String(type)) ? String(type) : row.type;
  if (!text) throw new Error('content 不能为空');
  const conf = confidence !== undefined ? Math.max(0, Math.min(1, Number(confidence))) : row.confidence;
  db.run('UPDATE memory_items SET content = ?, type = ?, confidence = ?, updated_at = ? WHERE id = ?',
    text, kind, Number.isFinite(conf) ? conf : row.confidence, now(), row.id);
  return memoryView(db.get('SELECT * FROM memory_items WHERE id = ?', row.id));
}

function deleteMemory({ personId, id }) {
  const row = db.get('SELECT * FROM memory_items WHERE id = ? AND person_id = ?', String(id), String(personId));
  if (!row) return null;
  if (!row.valid_to) db.run('UPDATE memory_items SET valid_to = ?, updated_at = ? WHERE id = ?', now(), now(), row.id);
  return memoryView(db.get('SELECT * FROM memory_items WHERE id = ?', row.id));
}

function realtimeContext({ personId, personName, deviceId } = {}) {
  const pid = safeText(personId, 120);
  if (!pid) {
    return '当前对话对象：访客。访客没有授权记忆；不得引用任何家庭成员、其他访客的记忆、偏好或过往对话，只能使用本次对话内容。';
  }
  let person = null;
  try {
    person = getPerson(pid) || ensurePerson({ id: pid, name: personName, deviceId });
  } catch (e) {
    console.log(`[people] person ${pid} 读取失败: ${e.message}`);
  }
  const name = (person && person.name) || safeText(personName, 40) || '家人';
  const relation = (person && person.relation) || '';
  const head = `当前对话对象：${name}${relation ? `（${relation}）` : ''}。`;
  if (person && Number(person.memory_enabled) === 0) {
    return `${head}\n该人物已关闭记忆，不要引用任何历史偏好或经历，只使用本次对话内容。`;
  }
  try {
    const rows = activeMemories(pid, 5);
    if (!rows.length) return `${head}\n暂无已知记忆，不要编造对方的偏好或经历。`;
    const lines = rows.map((m) => `- [${m.type}] ${safeText(m.content, 120)}`);
    return [
      head,
      '已知记忆（只在自然相关时使用，不要逐条复述，不要声称记得未提供的信息）：',
      ...lines,
    ].join('\n');
  } catch (e) {
    console.log(`[people] memory ${pid} 读取失败: ${e.message}`);
    return `${head}\n记忆读取暂不可用，只使用本次对话内容，不要编造。`;
  }
}

function startSession({ personId, deviceId } = {}) {
  const pid = safeText(personId, 120);
  if (!pid) return null;
  const ts = now();
  const id = newId('sess');
  db.run('INSERT INTO sessions (id, person_id, device_id, started_at, ended_at, summary, topics, created_at) VALUES (?,?,?,?,?,?,?,?)',
    id, pid, deviceId ? Number(deviceId) : null, ts, null, '', '[]', ts);
  return id;
}

function finishSession({ sessionId, summary, topics } = {}) {
  if (!sessionId) return;
  const row = getSession(sessionId);
  if (!row) return;
  const nextSummary = summary !== undefined ? safeText(summary, 1200) : (row.summary || '');
  const nextTopics = topics !== undefined
    ? JSON.stringify(Array.isArray(topics) ? topics.slice(0, 12) : [])
    : (row.topics || '[]');
  db.run('UPDATE sessions SET ended_at = ?, summary = ?, topics = ? WHERE id = ?',
    row.ended_at || now(), nextSummary, nextTopics, sessionId);
}

function getSession(id) {
  return db.get('SELECT * FROM sessions WHERE id = ?', String(id || '')) || null;
}

function parseJsonObject(text) {
  const s = String(text || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

async function summarizeSession({ personId, sessionId, deviceId, turns } = {}) {
  const pid = safeText(personId, 120);
  if (!pid) return { ok: false, error: 'guest session' };
  const personRow = getPerson(pid);
  if (personRow && Number(personRow.memory_enabled) === 0) {
    if (sessionId) finishSession({ sessionId });
    return { ok: true, added: 0, disabled: true, summary: '', topics: [] };
  }
  const list = (Array.isArray(turns) ? turns : []).filter((t) => t && (t.user || t.assistant)).slice(-40);
  if (!list.length) {
    if (sessionId) finishSession({ sessionId });
    return { ok: true, added: 0, summary: '', topics: [] };
  }
  const cfg = xzConfig.get().llm || {};
  if (!cfg.apiKey) return { ok: false, error: 'LLM 未配置' };
  const known = activeMemories(pid, 12).map((m) => `- [${m.type}] ${m.content}`).join('\n') || '（暂无）';
  const transcript = list.map((t, i) => `${i + 1}. 用户：${safeText(t.user, 300)}\n   机器人：${safeText(t.assistant, 300)}`).join('\n');
  const system = [
    '你是长期记忆抽取器。只根据本次对话抽取关于当前对话对象的事实、偏好、重要事件。',
    '只输出一个 JSON 对象，不要 Markdown：',
    '{"summary":"一句话摘要","topics":["主题"],"memories":[{"type":"fact|pref|event","content":"不超过60字","confidence":0.0}]}',
    'memories 2-4 条；没有可记忆内容时给空数组；不要重复已知记忆；不要记录政策常识、机器人自己的话、临时寒暄。',
  ].join('\n');
  const user = `当前对话对象：${getPerson(pid)?.name || pid}\n已知记忆：\n${known}\n\n本次对话：\n${transcript}`;
  let content = '';
  try {
    const llm = new OpenAiLlm(cfg);
    for await (const ev of llm.streamChat([{ role: 'system', content: system }, { role: 'user', content: user }], {
      temperature: 0.2, maxTokens: 500,
    })) {
      if (ev.type === 'delta') content += ev.text || '';
      else if (ev.type === 'done' && !content) content = ev.content || '';
      else if (ev.type === 'error') return { ok: false, error: ev.error || 'LLM 失败' };
    }
  } catch (e) {
    return { ok: false, error: e.message };
  }
  const parsed = parseJsonObject(content);
  if (!parsed) return { ok: false, error: 'LLM 输出不是 JSON' };
  const summary = safeText(parsed.summary, 600);
  const topics = Array.isArray(parsed.topics) ? parsed.topics.map((t) => safeText(t, 30)).filter(Boolean).slice(0, 12) : [];
  const added = [];
  for (const item of (Array.isArray(parsed.memories) ? parsed.memories : []).slice(0, 4)) {
    const text = safeText(item && item.content, 200);
    if (!text) continue;
    try {
      const out = addMemory({
        personId: pid, type: item.type, content: text, confidence: item.confidence,
        sourceSession: sessionId, deviceId,
      });
      if (!out.duplicate) added.push(out.memory);
    } catch (e) {
      console.log(`[people] summary memory 写入失败: ${e.message}`);
    }
  }
  if (sessionId) finishSession({ sessionId, summary, topics });
  return { ok: true, added: added.length, memories: added, summary, topics };
}

function listVisiblePeople(user) {
  if (!user) return [];
  const deviceIds = new Set();
  const members = db.all(
    'SELECT device_id FROM app_device_members WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?)',
    user.id, now()
  );
  for (const m of members) deviceIds.add(Number(m.device_id));
  if (user.role === 'staff' && user.org_id) {
    const devices = db.all('SELECT id FROM devices WHERE deleted = 0 AND org_id = ?', user.org_id);
    for (const d of devices) deviceIds.add(Number(d.id));
  }
  const where = ['owner_app_user_id = ?'];
  const args = [user.id];
  if (deviceIds.size) {
    where.push(`device_id IN (${[...deviceIds].map(() => '?').join(',')})`);
    args.push(...deviceIds);
  }
  const rows = db.all(
    `SELECT p.*,
       (SELECT COUNT(*) FROM memory_items m WHERE m.person_id = p.id AND m.valid_to IS NULL) AS memory_count,
       (SELECT MAX(s.started_at) FROM sessions s WHERE s.person_id = p.id) AS last_seen_at
     FROM people p
     WHERE ${where.join(' OR ')}
     ORDER BY COALESCE(p.updated_at, p.created_at) DESC
     LIMIT 200`,
    ...args
  );
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    relation: p.relation || '',
    faceId: p.face_id || '',
    deviceId: p.device_id || null,
    memoryCount: Number(p.memory_count) || 0,
    memoryEnabled: Number(p.memory_enabled) !== 0,
    memoryEnabledToggle: true,
    consentAt: p.consent_at || null,
    lastSeenAt: p.last_seen_at || p.updated_at || p.created_at,
    updatedAt: p.updated_at || p.created_at,
  }));
}

function relationForUser(user, person) {  if (!user || !person) return '';
  if (person.owner_app_user_id && Number(person.owner_app_user_id) === Number(user.id)) return 'owner';
  if (person.device_id) {
    const member = db.get(
      `SELECT relation FROM app_device_members WHERE user_id = ? AND device_id = ? AND (expires_at IS NULL OR expires_at > ?)`,
      user.id, person.device_id, now()
    );
    if (member) return member.relation || 'family';
    if (user.role === 'staff' && user.org_id) {
      const device = db.get('SELECT org_id FROM devices WHERE id = ?', person.device_id);
      if (device && Number(device.org_id) === Number(user.org_id)) return 'staff';
    }
  }
  return '';
}

function userCanAccessPerson(user, person, { write = false } = {}) {
  const relation = relationForUser(user, person);
  if (!relation) return false;
  if (write) return relation === 'owner' || relation === 'family';
  return ['owner', 'family', 'staff'].includes(relation);
}

function exportPerson(personId, { includeDeleted = false } = {}) {
  const person = getPerson(personId);
  if (!person) return null;
  const memories = listMemory(personId, { limit: 500, includeDeleted });
  const sessions = db.all('SELECT * FROM sessions WHERE person_id = ? ORDER BY started_at DESC', personId).map((s) => ({
    id: s.id, personId: s.person_id, deviceId: s.device_id, startedAt: s.started_at, endedAt: s.ended_at,
    summary: s.summary || '', topics: db.parseJson(s.topics, []),
  }));
  return { person: personView(person), memories, sessions, exportedAt: now() };
}

module.exports = {
  TYPES, SUMMARY_EVERY_TURNS,
  getPerson, byFace, ensurePerson, personView, updatePerson,
  activeMemories, listMemory, addMemory, updateMemory, deleteMemory,
  realtimeContext, startSession, finishSession, getSession, summarizeSession,
  relationForUser, userCanAccessPerson, exportPerson, memoryView, similar, listVisiblePeople,
};
