'use strict';

const skills = require('./skills');

function list(snapshot) {
  return Array.isArray(snapshot && snapshot.workflows) ? snapshot.workflows : [];
}

function match(snapshot, text) {
  const lower = String(text || '').toLowerCase();
  for (const w of list(snapshot)) {
    const words = (w.keywords || []).filter(Boolean);
    if (!words.length) continue;
    if (words.every((k) => lower.includes(String(k).toLowerCase()))) return w;
  }
  return null;
}

async function run(hub, sn, workflow, text, personKey = '') {
  const ctx = { input: text, personKey, steps: [], knowledge: [] };
  const toolRuns = [];
  for (let i = 0; i < (workflow.steps || []).length; i++) {
    const step = workflow.steps[i];
    if (step.type === 'skill') {
      const r = await skills.run(hub, sn, step.code, step.args || {}, { input: text, personKey });
      ctx.steps.push(r);
      toolRuns.push({ name: step.code, args: step.args || {}, ok: r.ok, result: r, latencyMs: r.latencyMs });
      if (!r.ok) {
        return {
          reply: `抱歉，流程中的「${step.code}」暂时不可用，我已记录该问题。`,
          workflow: workflow.code, toolRuns, sources: [], ragMode: 'workflow',
          error: r.error || 'skill failed',
        };
      }
      continue;
    }
    if (step.type === 'reply') {
      return {
        reply: skills.renderTemplate(step.template, ctx),
        workflow: workflow.code, toolRuns, sources: [], ragMode: 'workflow', error: '',
      };
    }
  }
  return {
    reply: '流程已执行，但没有配置最终回复。', workflow: workflow.code,
    toolRuns, sources: [], ragMode: 'workflow', error: 'missing reply step',
  };
}

module.exports = { list, match, run };
