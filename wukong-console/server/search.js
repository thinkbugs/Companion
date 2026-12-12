'use strict';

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

function search(docs, query, topK = 5) {
  const q = tokenize(query);
  if (!q.length) return [];
  const qset = new Map();
  for (const t of q) qset.set(t, (qset.get(t) || 0) + 1);
  const hits = [];
  for (const doc of docs) {
    const hay = `${doc.title || ''}\n${doc.body || ''}\n${doc.tags || ''}`;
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
      if (String(doc.title || '').toLowerCase().includes(term)) score += 2;
    }
    if (!overlap) continue;
    const normalized = score / Math.sqrt(terms.length);
    hits.push({
      id: doc.id, title: doc.title, source_dept: doc.source_dept,
      publish_date: doc.publish_date, region: doc.region,
      score: Math.round(normalized * 1000) / 1000,
      excerpt: String(doc.body || '').slice(0, 120),
    });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, Math.max(1, Math.min(10, Number(topK) || 5)));
}

module.exports = { search, tokenize };
