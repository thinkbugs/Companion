'use strict';

const db = require('./db');
const { presets } = require('./orchestration-presets');
const { now, toJson } = require('./util');

function importPresets(actor) {
  let inserted = 0;
  let skipped = 0;
  for (const p of presets) {
    const existing = db.get('SELECT id FROM orchestrations WHERE code = ?', p.code);
    if (existing) { skipped += 1; continue; }
    db.run(`INSERT INTO orchestrations
      (code, name, category, type, description, source_doc, trigger_type, trigger_config, conditions, steps, timeline,
       guardrails, prompt, persona_id, scene_id, priority, cooldown_sec, tags, status, version, published_at, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      p.code, p.name, p.category, p.type || 'flow', p.description || '', p.sourceDoc || '',
      p.triggerType || 'manual', toJson(p.triggerConfig || {}), toJson(p.conditions || {}), toJson(p.steps || []), toJson(p.timeline || {}),
      p.guardrails || '', p.prompt || '', p.personaId || null, p.sceneId || null, Number(p.priority) || 50,
      Number(p.cooldownSec) || 0, toJson(p.tags || []), 'published', 1, now(), actor || 'preset', now(), now());
    inserted += 1;
  }
  return { inserted, skipped, total: presets.length };
}

module.exports = { importPresets };
