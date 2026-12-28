'use strict';

// P0 无机器人/无视觉时的脚本化适配器：只用于显式 mock 模式，不冒充真实观测。
async function execute(name, args = {}) {
  const ts = Date.now();
  if (name === 'see') {
    const detections = [
      { label: 'person', conf: 0.93, bbox: [120, 80, 300, 420], center: [210, 250], distanceMm: 1200, bearingDeg: 5 },
    ];
    const labels = Array.isArray(args.labels) && args.labels.length ? args.labels : null;
    const filtered = labels ? detections.filter((d) => labels.includes(d.label)) : detections;
    return { ts, frameId: 'mock-frame-1', width: 640, height: 480, detections: filtered };
  }
  if (name === 'find') {
    const label = String(args.label || 'person');
    const found = label === 'person';
    return { found, detection: found ? { label, conf: 0.93, bbox: [120, 80, 300, 420], center: [210, 250], distanceMm: 1200 } : null };
  }
  if (name === 'who_is_there') {
    return { count: 1, faces: [{ name: '戎耀会', personId: '13f41382-0a88-4153-865c-5a2ae1cdea56', confidence: 0.96, bbox: [130, 90, 300, 400] }] };
  }
  if (name === 'distance') {
    return { irMm: 1200, posture: 'standing', postureName: '站立', charging: false, battery: 55 };
  }
  if (name === 'say') {
    if (!String(args.text || '').trim()) throw Object.assign(new Error('播报文本不能为空'), { code: 'bad_request' });
    return { spoken: true, mock: true };
  }
  if (name === 'ask') {
    const choices = Array.isArray(args.choices) ? args.choices : [];
    const transcript = choices.length ? String(choices[0]) : '我想咨询优待证办理';
    return { transcript, confidence: 0.92, timedOut: false, mock: true };
  }
  if (name === 'gesture') {
    const id = String(args.id || args.name || '');
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw Object.assign(new Error('动作必须使用合法 action_id'), { code: 'invalid_action_id' });
    return { name: args.name || id, code: 0, mock: true };
  }
  if (name === 'expression') {
    return { name: args.name || args.id || 'smile', code: 0, mock: true };
  }
  if (name === 'move') {
    const dir = String(args.dir || 'front');
    if (!['front', 'back', 'left', 'right', 'forward', 'backward'].includes(dir)) throw Object.assign(new Error('方向无效'), { code: 'bad_request' });
    return { dir, steps: Math.max(1, Math.min(5, Number(args.steps) || 1)), irMm: 1200, mock: true };
  }
  if (name === 'turn_to_bearing') {
    return { finalBearingDeg: Number(args.bearingDeg) || 0, attempts: 1, mock: true };
  }
  if (name === 'stop') {
    return { stopped: true, mock: true };
  }
  if (name === 'get_state') {
    return { battery: 55, charging: false, posture: 'standing', privacy: false, voicePaused: false, volume: 0.7, network: 'mock', currentSessionId: '', lastError: '' };
  }
  throw Object.assign(new Error(`Mock 不支持工具：${name}`), { code: 'mock_tool_unsupported' });
}

module.exports = { execute };
