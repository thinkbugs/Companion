'use strict';

const DEFAULT_TOOL_COSTS = {
  log: 0, wait: 0, stop: 0, get_state: 0, distance: 0,
  say: 1, ask: 2, notify: 1, gesture: 1, expression: 1,
  move: 2, who_is_there: 2, see: 2, find: 2, turn_to_bearing: 2,
};

const DEFAULT_BUDGET = {
  maxToolCalls: 50,
  maxDurationMs: 600000,
  maxCostUnits: 100,
  failureThreshold: 3,
  failurePolicy: 'fail',
  visionCostUnits: 2,
  toolCosts: DEFAULT_TOOL_COSTS,
};

function budgetError(message, code = 'invalid_budget') {
  return Object.assign(new Error(message), { code });
}

function normalizeBudgetObject(raw, opts = {}) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    if (opts.strict) throw budgetError('预算配置必须为对象');
    return {};
  }
  const src = raw && typeof raw.budget === 'object' && raw.budget && !Array.isArray(raw.budget) ? raw.budget : raw;
  const out = {};
  const intField = (key, min, max) => {
    if (src[key] === undefined || src[key] === null || src[key] === '') return;
    const n = Number(src[key]);
    if (!Number.isFinite(n) || n < min || n > max) throw budgetError(`${key} 必须为 ${min}–${max} 的数值`);
    out[key] = Math.round(n);
  };
  intField('maxToolCalls', 0, 100000);
  intField('maxDurationMs', 10, 86400000);
  intField('maxCostUnits', 0, 1000000);
  intField('failureThreshold', 0, 1000);
  intField('visionCostUnits', 0, 10000);
  if (src.maxDurationMs === 0) {
    if (opts.strict) throw budgetError('maxDurationMs 必须为 10–86400000 的数值');
    delete out.maxDurationMs;
  }
  if (src.failurePolicy !== undefined) {
    if (!['pause', 'fail'].includes(src.failurePolicy)) throw budgetError('failurePolicy 必须为 pause 或 fail');
    out.failurePolicy = src.failurePolicy;
  }
  const rawCosts = src.toolCosts !== undefined ? src.toolCosts : src.costWeights;
  if (rawCosts !== undefined) {
    if (!rawCosts || typeof rawCosts !== 'object' || Array.isArray(rawCosts)) throw budgetError('toolCosts 必须为对象');
    const costs = {};
    for (const [k, v] of Object.entries(rawCosts)) {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 100000) throw budgetError(`toolCosts.${k} 必须为非负数值`);
      costs[String(k)] = Math.round(n * 1000) / 1000;
    }
    out.toolCosts = costs;
  }
  return out;
}

function mergeBudgetConfig(globalRaw, jobRaw, guardsRaw, paramsRaw, opts = {}) {
  const strict = opts.strict === true;
  const cfg = Object.assign({}, DEFAULT_BUDGET, { toolCosts: Object.assign({}, DEFAULT_TOOL_COSTS) });
  for (const raw of [globalRaw, jobRaw, guardsRaw, paramsRaw]) {
    const part = normalizeBudgetObject(raw, { strict: opts.strict && raw === paramsRaw });
    for (const key of ['maxToolCalls', 'maxDurationMs', 'maxCostUnits', 'failureThreshold', 'failurePolicy', 'visionCostUnits']) {
      if (part[key] !== undefined) cfg[key] = part[key];
    }
    if (part.toolCosts) Object.assign(cfg.toolCosts, part.toolCosts);
  }
  if (cfg.maxDurationMs === 0) cfg.maxDurationMs = DEFAULT_BUDGET.maxDurationMs;
  return cfg;
}

function toolCost(config, toolName) {
  const cfg = config || DEFAULT_BUDGET;
  const name = String(toolName || '');
  const costs = cfg.toolCosts && typeof cfg.toolCosts === 'object' ? cfg.toolCosts : DEFAULT_TOOL_COSTS;
  if (Object.prototype.hasOwnProperty.call(costs, name)) return Math.max(0, Number(costs[name]) || 0);
  if (name === 'see' || name === 'find') return Math.max(0, Number(cfg.visionCostUnits) || 0);
  return 1;
}

function utilization(used, limit) {
  if (used === null || used === undefined || limit === null || limit === undefined) return null;
  const u = Number(used);
  const l = Number(limit);
  if (!Number.isFinite(u) || !Number.isFinite(l) || l <= 0) return null;
  return Math.round((u / l) * 10000) / 10000;
}

module.exports = {
  DEFAULT_TOOL_COSTS, DEFAULT_BUDGET,
  normalizeBudgetObject, mergeBudgetConfig, toolCost, utilization,
};
