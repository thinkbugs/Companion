'use strict';

const embedding = require('./embedding');
const config = require('./config');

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

function search(docs, query, topK = 3, minScore = 0) {
  const q = tokenize(query);
  if (!q.length) return [];
  const qset = new Map();
  for (const t of q) qset.set(t, (qset.get(t) || 0) + 1);
  const hits = [];
  for (const doc of docs) {
    const title = String(doc.title || '');
    const hay = `${title}\n${doc.body || ''}\n${(doc.tags || []).join(' ')}`;
    const terms = tokenize(hay);
    if (!terms.length) continue;
    const tf = new Map();
    for (const t of terms) tf.set(t, (tf.get(t) || 0) + 1);
    let overlap = 0;
    let score = 0;
    for (const [term, qn] of qset) {
      const n = tf.get(term);
      if (!n) continue;
      overlap += 1;
      score += Math.min(n, 3) * qn;
      if (title.includes(term)) score += 2;
    }
    if (!overlap) continue;
    const normalized = score / Math.sqrt(terms.length);
    if (normalized < minScore) continue;
    hits.push({
      id: doc.id, title: doc.title, source_dept: doc.sourceDept,
      publish_date: doc.publishDate, region: doc.region,
      score: Math.round(normalized * 1000) / 1000,
      excerpt: String(doc.body || '').slice(0, 160),
      body: doc.body,
    });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, Math.max(1, Math.min(10, Number(topK) || 3)));
}

async function searchHybrid(docs, query, topK = 3, opts = {}) {
  const routing = config.get().routing || {};
  const minScore = opts.minScore !== undefined ? Number(opts.minScore) : Number(routing.vectorMinScore ?? 0.35);
  const vectorWeight = opts.vectorWeight !== undefined ? Number(opts.vectorWeight) : Number(routing.vectorWeight ?? 0.6);
  const lexicalWeight = opts.lexicalWeight !== undefined ? Number(opts.lexicalWeight) : Number(routing.lexicalWeight ?? 0.4);
  const lexical = search(docs, query, Math.max(topK * 3, 10), opts.lexicalMinScore || 0);
  const maxLexical = lexical.reduce((m, h) => Math.max(m, h.score), 0) || 1;
  const vectorRes = await embedding.search(query, docs, opts);
  const byId = new Map();
  for (const h of lexical) {
    byId.set(String(h.id), {
      id: h.id, title: h.title, source_dept: h.source_dept,
      publish_date: h.publish_date, region: h.region, excerpt: h.excerpt, body: h.body,
      chunk: '', chunkId: '',
      lexical: Math.round((h.score / maxLexical) * 1000) / 1000,
      vector: 0, score: 0,
    });
  }
  if (vectorRes.ok) {
    for (const [id, entry] of vectorRes.scores) {
      const sim = entry.score;
      if (sim < minScore) continue;
      const key = String(id);
      const doc = docs.find((d) => String(d.id) === key);
      if (!doc) continue;
      if (!byId.has(key)) {
        byId.set(key, {
          id: doc.id, title: doc.title, source_dept: doc.sourceDept,
          publish_date: doc.publishDate, region: doc.region,
          excerpt: String(entry.text || '').slice(0, 160), body: doc.body,
          chunk: entry.text || '', chunkId: entry.chunkId || '',
          lexical: 0, vector: 0, score: 0,
        });
      }
      const hit = byId.get(key);
      hit.vector = Math.round(sim * 1000) / 1000;
      if (entry.text) {
        hit.chunk = entry.text;
        hit.chunkId = entry.chunkId || '';
      }
    }
  }
  const hits = [...byId.values()];
  for (const h of hits) {
    const fused = vectorWeight * h.vector + lexicalWeight * h.lexical;
    h.score = Math.round(fused * 1000) / 1000;
  }
  const filtered = hits
    .filter((h) => h.score > 0 || h.vector >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(10, Number(topK) || 3)));
  let mode = 'lexical';
  if (vectorRes.ok) mode = lexical.length ? 'hybrid' : 'vector';
  return {
    hits: filtered,
    mode,
    vector: { ok: vectorRes.ok, error: vectorRes.error || '', minScore },
    stats: { lexical: lexical.length, vector: vectorRes.ok ? vectorRes.scores.size : 0 },
  };
}

module.exports = { search, searchHybrid, tokenize };
