'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const log = require('./logger');

const FILE = path.join(config.DATA_DIR, 'embeddings.json');
const CHUNK_SIZE = 360;
const CHUNK_OVERLAP = 60;
const MAX_CHUNKS_PER_DOC = 60;
let cache = null;
let running = null;

function load() {
  if (cache) return cache;
  try {
    if (fs.existsSync(FILE)) cache = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch { /* ignore */ }
  if (!cache || typeof cache !== 'object') cache = {};
  cache.model = cache.model || '';
  cache.docs = cache.docs || {};
  return cache;
}

function save() {
  try {
    fs.writeFileSync(FILE, JSON.stringify(cache), 'utf8');
  } catch (e) {
    log.warn(`embedding 缓存写入失败: ${e.message}`);
  }
}

function hashDoc(doc) {
  return crypto.createHash('sha256').update(`${doc.title || ''}\n${doc.body || ''}`).digest('hex').slice(0, 24);
}

function chunkText(text, size = CHUNK_SIZE, overlap = CHUNK_OVERLAP) {
  const clean = String(text || '').replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
  if (!clean) return [];
  const paras = clean.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let buf = '';
  const push = (value) => {
    const v = value.trim();
    if (v.length > 10) chunks.push(v);
  };
  for (const p of paras) {
    if (!buf) {
      buf = p;
    } else if (buf.length + p.length + 1 <= size) {
      buf += '\n' + p;
    } else {
      push(buf);
      buf = buf.slice(-overlap) + '\n' + p;
    }
    while (buf.length > size * 1.6) {
      push(buf.slice(0, size));
      buf = buf.slice(size - overlap);
    }
  }
  if (buf.trim()) push(buf);
  if (!chunks.length) push(clean.slice(0, size));
  return chunks.slice(0, MAX_CHUNKS_PER_DOC);
}

async function requestEmbeddings(texts, opts = {}) {
  const cfg = config.get().providers.embedding || {};
  if (!cfg.enabled || !cfg.apiKey) throw new Error('embedding 未启用或未配置 Key');
  const base = String(cfg.baseUrl || '').replace(/\/+$/, '');
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : (Number(cfg.timeoutMs) || 20000);
  const res = await fetch(`${base}/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({ model: cfg.model || 'text-embedding-v4', input: texts }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`embedding HTTP ${res.status}: ${text.slice(0, 160)}`);
  }
  const data = await res.json();
  const items = (data.data || []).slice().sort((a, b) => (a.index || 0) - (b.index || 0));
  return items.map((x) => x.embedding);
}

function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

async function ensureDocs(docs) {
  const cfg = config.get().providers.embedding || {};
  if (!cfg.enabled) return { ok: false, error: 'embedding disabled' };
  if (running) await running.catch(() => {});
  const current = load();
  const model = cfg.model || 'text-embedding-v4';
  if (current.model && current.model !== model) {
    current.model = model;
    current.docs = {};
  }
  current.model = model;
  const pending = [];
  for (const doc of docs) {
    const hash = hashDoc(doc);
    const existing = current.docs[doc.id];
    if (existing && existing.hash === hash && Array.isArray(existing.chunks) && existing.chunks.length) continue;
    const texts = chunkText(`${doc.title || ''}\n${doc.body || ''}`);
    const chunks = texts.map((text, idx) => ({ id: `${doc.id}:${idx}`, text, vector: null }));
    current.docs[doc.id] = { hash, title: doc.title, chunks };
    for (const c of chunks) pending.push(c);
  }
  const ids = new Set(docs.map((d) => String(d.id)));
  let pruned = 0;
  for (const key of Object.keys(current.docs)) {
    if (!ids.has(key)) { delete current.docs[key]; pruned += 1; }
  }
  if (!pending.length) {
    if (pruned) save();
    return { ok: true, embedded: 0, pruned, chunks: Object.values(current.docs).reduce((a, d) => a + d.chunks.length, 0) };
  }
  running = (async () => {
    const batchSize = Math.max(1, Math.min(10, Number(cfg.batchSize) || 10));
    for (let i = 0; i < pending.length; i += batchSize) {
      const batch = pending.slice(i, i + batchSize);
      const vectors = await requestEmbeddings(batch.map((c) => c.text));
      batch.forEach((c, idx) => { if (vectors[idx]) c.vector = vectors[idx]; });
    }
  })();
  try {
    await running;
    save();
    const chunks = Object.values(current.docs).reduce((a, d) => a + d.chunks.length, 0);
    return { ok: true, embedded: pending.length, pruned, chunks };
  } catch (e) {
    log.warn(`embedding 分块计算失败，降级为字面检索: ${e.message}`);
    return { ok: false, error: e.message };
  } finally {
    running = null;
  }
}

async function search(query, docs, opts = {}) {
  const cfg = config.get().providers.embedding || {};
  if (!cfg.enabled) return { ok: false, scores: new Map(), error: 'embedding disabled' };
  let ensured;
  const waitCap = Number(opts.embeddingTimeoutMs || opts.timeoutMs) || 0;
  if (waitCap > 0) {
    const ensurePromise = ensureDocs(docs);
    ensurePromise.catch(() => {});
    ensured = await Promise.race([
      ensurePromise,
      new Promise((resolve) => setTimeout(() => resolve({ ok: true, partial: true, embedded: 0, chunks: 0 }), waitCap)),
    ]);
  } else {
    ensured = await ensureDocs(docs);
  }
  if (!ensured.ok) return { ok: false, scores: new Map(), error: ensured.error };
  if (!docs.length) return { ok: true, scores: new Map(), embedded: ensured.embedded, chunks: ensured.chunks };
  let queryVector;
  try {
    const vectors = await requestEmbeddings([String(query || '').slice(0, 500)], { timeoutMs: opts.timeoutMs || opts.embeddingTimeoutMs });
    queryVector = vectors[0];
  } catch (e) {
    log.warn(`embedding 查询失败，降级为字面检索: ${e.message}`);
    return { ok: false, scores: new Map(), error: e.message };
  }
  const current = load();
  const scores = new Map();
  for (const doc of docs) {
    const item = current.docs[doc.id];
    if (!item || !item.chunks) continue;
    let best = null;
    for (const chunk of item.chunks) {
      if (!chunk.vector) continue;
      const sim = cosine(queryVector, chunk.vector);
      if (!best || sim > best.score) best = { score: sim, text: chunk.text, chunkId: chunk.id };
    }
    if (best) scores.set(doc.id, best);
  }
  return { ok: true, scores, embedded: ensured.embedded, chunks: ensured.chunks };
}

async function probe() {
  const cfg = config.get().providers.embedding || {};
  const started = Date.now();
  try {
    const vectors = await requestEmbeddings(['服务站优待证办理']);
    return { ok: true, latencyMs: Date.now() - started, dims: vectors[0] ? vectors[0].length : 0, model: cfg.model };
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - started, error: e.message, model: cfg.model };
  }
}

function status() {
  const c = load();
  const cfg = config.get().providers.embedding || {};
  const docs = Object.values(c.docs);
  return {
    enabled: !!cfg.enabled,
    model: cfg.model || '',
    docs: docs.length,
    chunks: docs.reduce((a, d) => a + (d.chunks ? d.chunks.length : 0), 0),
    dims: docs[0] && docs[0].chunks && docs[0].chunks[0] && docs[0].chunks[0].vector ? docs[0].chunks[0].vector.length : 0,
  };
}

module.exports = { ensureDocs, search, status, cosine, probe, chunkText };
