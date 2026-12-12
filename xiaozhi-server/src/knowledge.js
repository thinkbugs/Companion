'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const FILE = path.join(config.DATA_DIR, 'knowledge.json');
const MAX_DOCS = 200;
const MAX_CHUNKS = 6000;
const CHUNK_CHARS = 420;
const OVERLAP = 60;

let state = null;
const tokenCache = new Map();

function load() {
  if (state) return state;
  state = { docs: [], chunks: [] };
  try {
    if (fs.existsSync(FILE)) {
      const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (data && Array.isArray(data.docs) && Array.isArray(data.chunks)) state = data;
    }
  } catch { /* ignore */ }
  return state;
}

function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
    fs.renameSync(tmp, FILE);
  } catch { /* ignore */ }
}

function tokenize(text) {
  const s = String(text || '').toLowerCase();
  const terms = [];
  const latin = s.match(/[a-z0-9_]+/g);
  if (latin) terms.push(...latin);
  const han = s.match(/[\u4e00-\u9fff]+/g);
  if (han) {
    for (const run of han) {
      if (run.length === 1) terms.push(run);
      for (let i = 0; i < run.length - 1; i++) terms.push(run.slice(i, i + 2));
    }
  }
  return terms;
}

function countTerms(text) {
  const map = new Map();
  for (const t of tokenize(text)) map.set(t, (map.get(t) || 0) + 1);
  return map;
}

function splitChunks(text) {
  const clean = String(text || '').replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
  if (!clean) return [];
  const paras = clean.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let buf = '';
  const push = (value) => {
    const v = value.trim();
    if (v.length > 8) chunks.push(v);
  };
  for (const p of paras) {
    if (!buf) {
      buf = p;
    } else if (buf.length + p.length + 1 <= CHUNK_CHARS) {
      buf += '\n' + p;
    } else {
      push(buf);
      buf = buf.slice(-OVERLAP) + '\n' + p;
    }
    while (buf.length > CHUNK_CHARS * 1.6) {
      push(buf.slice(0, CHUNK_CHARS));
      buf = buf.slice(CHUNK_CHARS - OVERLAP);
    }
  }
  if (buf) push(buf);
  return chunks.slice(0, 300);
}

function addDoc(input) {
  load();
  if (state.docs.length >= MAX_DOCS) throw new Error(`文档数量已达上限 ${MAX_DOCS}`);
  const text = String(input.text || '').slice(0, 1024 * 1024);
  if (!text.trim()) throw new Error('内容为空');
  const title = String(input.title || '未命名资料').trim().slice(0, 80);
  const tags = Array.isArray(input.tags)
    ? input.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 8)
    : String(input.tags || '').split(/[,，\s]+/).filter(Boolean).slice(0, 8);
  const doc = {
    id: crypto.randomUUID(),
    title,
    tags,
    source: String(input.source || 'upload').slice(0, 120),
    chars: text.length,
    createdAt: Date.now(),
  };
  const chunks = splitChunks(text).map((chunk) => ({
    id: crypto.randomUUID(),
    docId: doc.id,
    title,
    tags,
    text: chunk,
    createdAt: doc.createdAt,
  }));
  if (!chunks.length) throw new Error('内容太短，未生成片段');
  const room = MAX_CHUNKS - state.chunks.length;
  state.docs.push(doc);
  state.chunks.push(...chunks.slice(0, Math.max(0, room)));
  doc.chunkCount = Math.min(chunks.length, Math.max(0, room));
  if (chunks.length > room) doc.chunkCount = Math.max(0, room);
  save();
  return doc;
}

function removeDoc(id) {
  load();
  const idx = state.docs.findIndex((d) => d.id === id);
  if (idx < 0) return false;
  const docId = state.docs[idx].id;
  state.docs.splice(idx, 1);
  state.chunks = state.chunks.filter((c) => {
    if (c.docId !== docId) return true;
    tokenCache.delete(c.id);
    return false;
  });
  save();
  return true;
}

function listDocs() {
  load();
  return state.docs.map((d) => ({ ...d }));
}

function docChunks(docId) {
  load();
  return state.chunks.filter((c) => c.docId === docId);
}

function chunkTerms(chunk) {
  const key = chunk.id;
  if (!tokenCache.has(key)) tokenCache.set(key, countTerms(`${chunk.title} ${chunk.text}`));
  return tokenCache.get(key);
}

function search(query, topK) {
  load();
  const cfg = config.get();
  if (!cfg.knowledge.enabled || !state.chunks.length) return [];
  const terms = [...new Set(tokenize(query))].filter((t) => t.length > 0).slice(0, 32);
  if (!terms.length) return [];
  const N = state.chunks.length;
  const df = new Map();
  for (const t of terms) {
    let n = 0;
    for (const c of state.chunks) if (chunkTerms(c).has(t)) n++;
    df.set(t, n);
  }
  const avgLen = state.chunks.reduce((n, c) => n + c.text.length, 0) / N || 1;
  const k1 = 1.2;
  const b = 0.75;
  const scored = [];
  for (const chunk of state.chunks) {
    const counts = chunkTerms(chunk);
    const len = chunk.text.length;
    let score = 0;
    let matched = 0;
    for (const t of terms) {
      const tf = counts.get(t);
      if (!tf) continue;
      matched++;
      const d = df.get(t) || 0;
      const idf = Math.log(1 + (N - d + 0.5) / (d + 0.5));
      score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * len) / avgLen)));
      if (chunk.title.includes(t)) score += idf * 1.2;
      if ((chunk.tags || []).some((tag) => tag.includes(t))) score += idf * 0.8;
    }
    if (!matched) continue;
    if (score < (cfg.knowledge.minScore || 0.8)) continue;
    scored.push({ chunk, score });
  }
  scored.sort((a, b2) => b2.score - a.score);
  const out = [];
  const perDoc = new Map();
  for (const item of scored) {
    const used = perDoc.get(item.chunk.docId) || 0;
    if (used >= 2) continue;
    perDoc.set(item.chunk.docId, used + 1);
    out.push({
      docId: item.chunk.docId,
      chunkId: item.chunk.id,
      title: item.chunk.title,
      tags: item.chunk.tags,
      text: item.chunk.text,
      score: Math.round(item.score * 100) / 100,
    });
    if (out.length >= (topK || cfg.knowledge.topK || 3)) break;
  }
  return out;
}

function stats() {
  load();
  return { docs: state.docs.length, chunks: state.chunks.length };
}

function buildPrompt(hits, maxChars) {  if (!hits || !hits.length) return '';
  const limit = maxChars || config.get().knowledge.maxInjectChars || 1400;
  let used = 0;
  const parts = [];
  hits.forEach((hit, i) => {
    let text = hit.text.trim();
    if (used + text.length > limit) text = text.slice(0, Math.max(0, limit - used));
    if (!text) return;
    used += text.length;
    parts.push(`[资料${i + 1}]《${hit.title}》\n${text}`);
  });
  if (!parts.length) return '';
  return [
    '以下是服务站内部资料，回答时优先依据这些内容；资料没有提到的不要编造，直接说“资料里没有写，建议联系服务站确认”。回答时不要逐字朗读资料原文。',
    ...parts,
  ].join('\n\n');
}

module.exports = {
  addDoc,
  removeDoc,
  listDocs,
  docChunks,
  search,
  buildPrompt,
  tokenize,
  stats,
};
