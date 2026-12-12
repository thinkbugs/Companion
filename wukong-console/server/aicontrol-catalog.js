'use strict';

const fs = require('fs');
const path = require('path');

const KINDS = ['action', 'behavior', 'expression'];
const cache = new Map();

/**
 * AIControl 6.6.8 probe snapshot (action 500 / behavior 568 / expression 604).
 * The snapshot is reference data: items are listed for selection/diff, but an
 * item is only executable when the Companion or SDK catalog also exposes it.
 */
function load(kind) {
  if (!KINDS.includes(kind)) return [];
  if (cache.has(kind)) return cache.get(kind);
  const file = path.join(__dirname, 'data', 'aicontrol', `${kind}.json`);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const items = (Array.isArray(raw) ? raw : []).map((x) => {
    if (typeof x === 'string') return { id: x, name: x };
    const id = String(x.id || x.action_id || x.behavior_id || x.express_id || '');
    const name = String(x.label || x.name || x.action_name || x.behavior_name || x.express_desc || id);
    return { id, name };
  }).filter((x) => x.id);
  cache.set(kind, items);
  return items;
}

function counts() {
  return KINDS.reduce((acc, kind) => {
    acc[kind] = load(kind).length;
    return acc;
  }, {});
}

module.exports = { KINDS, load, counts };
