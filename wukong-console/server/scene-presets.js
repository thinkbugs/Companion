'use strict';

const db = require('./db');
const { now, toJson } = require('./util');

const PRESETS = [
  {
    code: 'station_hall', name: '服务站大厅 · 标准接待', category: 'service',
    description: '面向来访退役军人，强调政策咨询、接待引导、紧急转人工。',
    persona: '杨昊', tags: ['大厅', '接待', '标准'], groupType: 'station',
    skills: ['service_hours', 'handoff_staff', 'create_lead'],
    orchestrations: ['proactive-presence', 'service-consultant'],
    checklist: ['迎宾话术可正常播报', '优待证/安置政策命中正确资料', '转人工工单可创建', '低电量时动作降级并提示'],
    flags: { knowledge: true, action: true, voice_call: false, proactive_vision: false },
    vision: { cooldownMin: 10, nightOff: true, greet: true },
  },
  {
    code: 'home_companion', name: '家庭陪伴 · 日常关怀', category: 'home',
    description: '居家陪伴与提醒，弱化政策检索，保留情感关怀与家属联络。',
    persona: '温婉', tags: ['家庭', '陪伴', '关怀'], groupType: 'custom',
    skills: ['handoff_staff'],
    orchestrations: ['daily-companion', 'emotional-healing', 'close-friend'],
    checklist: ['唤醒后可自然对话 30 秒', '情绪低落时先共情再建议', '紧急情况提示联系家属/120', '夜间主动视觉关闭'],
    flags: { knowledge: false, action: true, voice_call: false, proactive_vision: true },
    vision: { cooldownMin: 30, nightOff: true, greet: true },
  },
  {
    code: 'exhibition_guide', name: '展厅接待 · 讲解导览', category: 'exhibition',
    description: '展厅/荣誉室迎宾与讲解，主动识别访客并按路线介绍。',
    persona: '杨昊', tags: ['展厅', '讲解', '迎宾'], groupType: 'display',
    skills: ['service_hours'],
    orchestrations: ['proactive-presence'],
    checklist: ['访客靠近可主动问候', '讲解路线完整', '可引导到下一展区', '多人场景不抢占播报'],
    flags: { knowledge: true, action: true, voice_call: false, proactive_vision: true },
    vision: { cooldownMin: 5, nightOff: true, greet: true },
  },
  {
    code: 'multi_robot_show', name: '多机演艺 · 开场秀', category: 'performance',
    description: '多台 Alpha Mini 按设备组统一执行时间线，用于活动开场、阅兵与编舞。',
    persona: '温婉', tags: ['多机', '演艺', '活动'], groupType: 'performance',
    skills: [],
    orchestrations: ['array-parade', 'dance-studio'],
    checklist: ['设备组内机器人与组长确认', '统一时间基准/NTP', '音量与场地声压确认', '急停指令可用', '彩排一次再正式演出'],
    flags: { knowledge: false, action: true, voice_call: false, proactive_vision: false },
    vision: { cooldownMin: 30, nightOff: true, greet: false },
    highRisk: true,
  },
  {
    code: 'community_lecture', name: '社区宣讲 · 国防教育', category: 'education',
    description: '社区/校园宣讲场景，按主题讲解并收集意向线索。',
    persona: '杨昊', tags: ['宣讲', '教育', '社区'], groupType: 'station',
    skills: ['create_lead'],
    orchestrations: ['service-consultant'],
    checklist: ['宣讲主题资料已审核', '现场问答可兜底', '意向线索可登记', '未成年人场景内容合规'],
    flags: { knowledge: true, action: true, voice_call: false, proactive_vision: false },
    vision: { cooldownMin: 15, nightOff: true, greet: true },
  },
  {
    code: 'anti_fraud_home', name: '防诈守护 · 独居关怀', category: 'health',
    description: '面向独居老人，识别高危话术并阻断转账、引导联系家属。',
    persona: '温婉', tags: ['防诈', '独居', '安全'], groupType: 'custom',
    skills: ['handoff_staff', 'create_lead'],
    orchestrations: ['anti-fraud-guard', 'emotional-healing'],
    checklist: ['高危关键词可阻断', '可引导拨打家属/96110', '不索要验证码与转账', '告警可送达家属'],
    flags: { knowledge: false, action: false, voice_call: false, proactive_vision: false },
    vision: { cooldownMin: 30, nightOff: true, greet: true },
    highRisk: true,
  },
  {
    code: 'health_companion', name: '健康关怀 · 用药提醒', category: 'health',
    description: '居家健康陪伴、用药与复诊提醒，异常情况联系家属。',
    persona: '温婉', tags: ['健康', '提醒', '家属'], groupType: 'custom',
    skills: ['handoff_staff'],
    orchestrations: ['daily-companion', 'emotional-healing'],
    checklist: ['提醒时间准确', '未回应可升级家属', '不做医疗诊断', '紧急情况提示 120'],
    flags: { knowledge: false, action: true, voice_call: false, proactive_vision: true },
    vision: { cooldownMin: 30, nightOff: true, greet: true },
  },
  {
    code: 'smart_guide', name: '智慧大厅 · 分流引导', category: 'service',
    description: '大厅分流：按办事事项引导窗口、取号与材料预检。',
    persona: '杨昊', tags: ['分流', '取号', '材料'], groupType: 'station',
    skills: ['service_hours', 'handoff_staff'],
    orchestrations: ['service-consultant'],
    checklist: ['事项识别准确', '窗口/材料口径与最新通知一致', '无法判断时转人工', '高峰期不重复播报'],
    flags: { knowledge: true, action: true, voice_call: false, proactive_vision: false },
    vision: { cooldownMin: 10, nightOff: true, greet: true },
  },
];

function findPersona(name) {
  if (!name) return null;
  return db.get('SELECT id FROM personas WHERE deleted = 0 AND name LIKE ? ORDER BY id LIMIT 1', `%${name}%`)
    || db.get('SELECT id FROM personas WHERE deleted = 0 ORDER BY id LIMIT 1');
}

function packageOf(p) {
  const persona = findPersona(p.persona);
  const skillCodes = (p.skills || []).filter((code) => db.get('SELECT id FROM skills WHERE code = ?', code));
  const orchestrationCodes = (p.orchestrations || []).filter((code) => db.get('SELECT id FROM orchestrations WHERE code = ?', code));
  return {
    personaId: persona ? persona.id : null,
    skillCodes,
    orchestrationCodes,
    deviceGroupType: p.groupType || '',
    checklist: p.checklist || [],
    highRisk: !!p.highRisk,
    acceptanceNotes: '由场景预设导入，请按站点实际口径复核后发布。',
    source: 'preset_v1',
  };
}

function importPresets(actor = 'system') {
  let created = 0;
  let updated = 0;
  for (const p of PRESETS) {
    const pkg = packageOf(p);
    const existing = db.get('SELECT * FROM scenes WHERE code = ?', p.code);
    if (existing) {
      db.run(`UPDATE scenes SET category=?, tags=?, package=?, feature_flags=?, vision=?, updated_at=? WHERE id=?`,
        p.category, toJson(p.tags || []), toJson(pkg), toJson(p.flags || {}), toJson(p.vision || {}), now(), existing.id);
      updated += 1;
    } else {
      db.run(`INSERT INTO scenes (code, name, description, category, tags, package, version, published_at, published_by,
        feature_flags, vision, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      p.code, p.name, p.description, p.category, toJson(p.tags || []), toJson(pkg), 1, now(), actor,
      toJson(p.flags || {}), toJson(p.vision || {}), 'published', now(), now());
      created += 1;
    }
  }
  return { ok: true, created, updated, total: PRESETS.length };
}

module.exports = { PRESETS, importPresets };
