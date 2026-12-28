'use strict';

const { parseJson } = require('./util');

const DEFAULT_ALLOW_CHARGING_MOTION = false;
const KV_KEY = 'motion.settings';

function isBool(v) {
  return typeof v === 'boolean';
}

function normalizeGlobal(dbi) {
  let raw = null;
  try { raw = dbi && typeof dbi.kvGet === 'function' ? dbi.kvGet(KV_KEY, null) : null; } catch { raw = null; }
  const explicit = !!(raw && typeof raw === 'object' && !Array.isArray(raw) && isBool(raw.allowChargingMotion));
  return { allowChargingMotion: explicit ? raw.allowChargingMotion : DEFAULT_ALLOW_CHARGING_MOTION, explicit };
}

function setGlobal(dbi, value) {
  if (!isBool(value)) throw Object.assign(new Error('allowChargingMotion 必须为布尔值'), { code: 'invalid_allow_charging_motion' });
  if (!dbi || typeof dbi.kvSet !== 'function') throw Object.assign(new Error('设置存储不可用'), { code: 'settings_unavailable' });
  dbi.kvSet(KV_KEY, { allowChargingMotion: value });
  return normalizeGlobal(dbi);
}

function deviceOverride(device) {
  let settings = {};
  try { settings = parseJson(device && device.settings, {}) || {}; } catch { settings = {}; }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  return isBool(settings.allowChargingMotion) ? settings.allowChargingMotion : null;
}

function collectTaskCandidates(node, label, out, depth = 0) {
  if (!node || typeof node !== 'object' || Array.isArray(node) || depth > 3) return;
  if (isBool(node.allowChargingMotion)) out.push({ source: label, value: node.allowChargingMotion });
  if (node.motion && typeof node.motion === 'object' && !Array.isArray(node.motion) && isBool(node.motion.allowChargingMotion)) {
    out.push({ source: `${label}.motion`, value: node.motion.allowChargingMotion });
  }
  for (const key of ['guards', 'config', 'params']) {
    const child = node[key];
    if (child && typeof child === 'object' && !Array.isArray(child)) {
      collectTaskCandidates(child, `${label}.${key}`, out, depth + 1);
    }
  }
}

function extractTaskOverride(sources) {
  const candidates = [];
  for (const src of sources || []) {
    if (!src || src.value === undefined || src.value === null) continue;
    collectTaskCandidates(src.value, src.label || 'task', candidates);
  }
  if (!candidates.length) return { value: undefined, candidates };
  const value = candidates.some((x) => x.value === false) ? false : true;
  return { value, candidates };
}

function resolveDevicePolicy({ dbi, device }) {
  const global = normalizeGlobal(dbi);
  const override = deviceOverride(device);
  const source = override !== null ? 'device' : (global.explicit ? 'global' : 'default');
  return {
    allowChargingMotion: override !== null ? override : global.allowChargingMotion,
    source,
    global: global.allowChargingMotion,
    globalExplicit: global.explicit,
    deviceOverride: override,
    taskOverride: undefined,
    taskCandidates: [],
  };
}

function resolveJobPolicy({ dbi, device, sessionId = '', jobRow = null, version = null, params = null, extraTaskSources = [] }) {
  const sources = [];
  let session = null;
  if (sessionId && dbi && typeof dbi.get === 'function') {
    try { session = dbi.get('SELECT * FROM job_sessions WHERE id = ?', sessionId) || null; } catch { session = null; }
    if (session && !jobRow && dbi.get) {
      try { jobRow = dbi.get('SELECT * FROM job_definitions WHERE id = ?', session.job_id) || null; } catch { jobRow = null; }
    }
    if (session && !version && dbi.get) {
      try { version = dbi.get('SELECT * FROM job_versions WHERE job_id = ? AND version = ?', session.job_id, session.job_version) || null; } catch { version = null; }
    }
  }
  if (version) {
    sources.push({ label: 'version.guards', value: parseJson(version.guards_json, {}) });
    sources.push({ label: 'version.manifest', value: parseJson(version.manifest_json, {}) });
  }
  if (jobRow) {
    sources.push({ label: 'job.config', value: parseJson(jobRow.config_json, {}) });
  }
  if (session) {
    sources.push({ label: 'session.params', value: parseJson(session.params_json, {}) });
  }
  if (params && typeof params === 'object') {
    sources.push({ label: 'task.params', value: params });
  }
  for (const src of extraTaskSources || []) {
    if (src && src.value && typeof src.value === 'object') sources.push({ label: src.label || 'task', value: src.value });
  }
  const task = extractTaskOverride(sources);
  const global = normalizeGlobal(dbi);
  const override = deviceOverride(device);
  let allowChargingMotion;
  let source;
  if (task.value !== undefined) {
    allowChargingMotion = task.value;
    source = 'task';
  } else if (override !== null) {
    allowChargingMotion = override;
    source = 'device';
  } else {
    allowChargingMotion = global.allowChargingMotion;
    source = global.explicit ? 'global' : 'default';
  }
  return {
    allowChargingMotion,
    source,
    global: global.allowChargingMotion,
    globalExplicit: global.explicit,
    deviceOverride: override,
    taskOverride: task.value,
    taskCandidates: task.candidates,
  };
}

function settingsView(dbi, devices) {
  const global = normalizeGlobal(dbi);
  const rows = Array.isArray(devices) ? devices : [];
  return {
    allowChargingMotion: global.allowChargingMotion,
    explicit: global.explicit,
    devices: rows.map((d) => {
      const p = resolveDevicePolicy({ dbi, device: d });
      return {
        id: d.id, sn: d.sn, name: d.name, protocol: d.protocol || 'mini',
        deviceOverride: p.deviceOverride, effective: p.allowChargingMotion, source: p.source,
      };
    }),
  };
}

module.exports = {
  KV_KEY,
  DEFAULT_ALLOW_CHARGING_MOTION,
  normalizeGlobal,
  setGlobal,
  deviceOverride,
  extractTaskOverride,
  resolveDevicePolicy,
  resolveJobPolicy,
  settingsView,
};
