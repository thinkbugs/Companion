'use strict';

const db = require('./db');
const { now, parseJson, toJson } = require('./util');

const obj = (props, required = []) => ({ type: 'object', properties: props, required });
const p = (type, description, extra = {}) => ({ type, description, ...extra });

const PRESETS = [
  {
    code: 'welcome_guide', name: '迎宾分流', category: '接待引导', group: '到访接待', risk: 'low',
    description: '按来访目的问候并分流到政策咨询、就业服务、优抚办理或人工窗口。',
    input: obj({ purpose: p('string', '来访目的，如 优待证、就业、安置、咨询') }, ['purpose']),
    examples: [{ purpose: '优待证', result: '引导到优抚窗口' }, { purpose: '找工作', result: '引导到就业服务区' }],
    config: {
      routes: [
        { keyword: '优待证,优抚,补助', window: '1 号优抚窗口', tip: '请带身份证、退役证和近期照片。' },
        { keyword: '就业,招聘,工作,培训', window: '就业服务区', tip: '可以先看岗位墙，也可以登记求职意向。' },
        { keyword: '安置,落户,社保', window: '2 号安置窗口', tip: '涉及社保接续的，请带退役证和社保卡。' },
        { keyword: '法律,纠纷,维权', window: '法律援助窗口', tip: '每周二、四上午有驻站律师。' },
      ],
      fallback: '我先帮您登记，再请值班同事带您过去。',
    },
  },
  {
    code: 'service_hours', name: '服务站工作时间', category: '接待引导', group: '到访接待', risk: 'low',
    description: '回答服务站工作时间、地址与午间安排。',
    input: obj({}),
    examples: [{ result: '工作日 9:00-17:00' }],
    config: { text: '服务站工作日 9:00-17:00 受理业务，中午 12:00-13:30 有值班人员。', address: '' },
  },
  {
    code: 'get_weather', name: '天气查询', category: '生活服务', group: '实时信息', risk: 'low',
    description: '查询服务站所在城市的真实天气（今天或明天），返回城市、天气、温度、风速和降水概率；不编造城市或天气。',
    input: obj({ date: p('string', 'today 今天，tomorrow 明天', { enum: ['today', 'tomorrow'] }) }),
    examples: [{ date: 'today', result: '信阳·浉河区今天阴，气温…' }],
    config: {},
  },
  {
    code: 'location_guide', name: '窗口与地址引导', category: '接待引导', group: '到访接待', risk: 'low',
    description: '查询窗口位置、楼层和办事路线。',
    input: obj({ place: p('string', '要去的窗口或事项') }, ['place']),
    examples: [{ place: '优抚窗口', result: '一楼东侧 1 号窗口' }],
    config: {
      places: [
        { name: '优抚窗口,优待证', location: '一楼东侧 1 号窗口', hint: '取号后在大厅等候区等待叫号。' },
        { name: '安置窗口,社保', location: '一楼西侧 2 号窗口', hint: '社保接续在 3 号窗口。' },
        { name: '就业服务,招聘', location: '二楼就业服务区', hint: '楼梯在电梯右侧。' },
        { name: '法律援助,律师', location: '二楼 206 室', hint: '每周二、四上午驻站。' },
      ],
    },
  },
  {
    code: 'queue_ticket', name: '取号与排队说明', category: '接待引导', group: '到访接待', risk: 'low',
    description: '按事项生成排队号并告知窗口与预计等待。',
    input: obj({ matter: p('string', '办理事项') }, ['matter']),
    examples: [{ matter: '优待证', result: 'Q-xxxx · 1 号窗口' }],
    config: { windows: { '优待证': '1 号优抚窗口', '安置': '2 号安置窗口', '就业': '就业服务区', '法律': '法律援助窗口' }, avgWaitMin: 15 },
  },
  {
    code: 'appointment_book', name: '预约登记', category: '接待引导', group: '预约与登记', risk: 'medium',
    description: '登记到站办理预约，生成预约号并通知工作人员。',
    input: obj({
      matter: p('string', '预约事项'), date: p('string', '预约日期 YYYY-MM-DD'), time: p('string', '时间段'),
      name: p('string', '姓名'), phone: p('string', '联系电话'), consented: p('boolean', '是否同意保存联系方式'),
    }, ['matter']),
    examples: [{ matter: '优待证', date: '2026-12-15', time: '上午' }],
    config: {},
  },
  {
    code: 'call_contact', name: '语音拨号联系人', category: '通信服务', group: '电话联系', risk: 'medium',
    description: '按姓名或号码给联系人拨打电话：解析联系人、校验黑白名单，优先 Companion 原生拨号，否则交给电话网关 Agent；返回“正在给X拨打…”。',
    input: obj({ name: p('string', '联系人姓名'), number: p('string', '电话号码') }),
    examples: [{ name: '张班长', result: '正在给张班长拨打…' }],
    config: {},
  },
  {
    code: 'policy_lookup', name: '政策资料检索', category: '政策服务', group: '政策查询', risk: 'low',
    description: '在已发布政策资料中做混合检索，返回出处与摘要，不编造。',
    input: obj({ query: p('string', '要查询的政策问题'), topK: p('number', '返回条数，默认 3') }, ['query']),
    examples: [{ query: '优待证需要什么材料', result: '返回政策资料标题与摘要' }],
    config: { topK: 3 },
  },
  {
    code: 'document_checklist', name: '材料清单', category: '政策服务', group: '办事准备', risk: 'low',
    description: '按事项返回常见材料清单，并提示以当地最新通知为准。',
    input: obj({ matter: p('string', '办理事项') }, ['matter']),
    examples: [{ matter: '优待证', result: '身份证、退役证、照片等' }],
    config: {
      checklists: {
        '优待证': ['身份证原件及复印件', '退役证件或退役证明', '近期一寸照片', '户籍地或常住地证明（按当地要求）'],
        '安置': ['退役证', '行政介绍信', '户口簿', '社保卡', '接收单位证明（如有）'],
        '就业': ['身份证', '退役证', '学历/技能证书', '个人简历'],
        '法律援助': ['身份证', '退役证', '相关合同/证据材料', '困难情况说明（如申请援助）'],
      },
      fallback: ['身份证', '退役证', '与事项相关的证明材料'],
      disclaimer: '材料清单为常见口径，具体以当地退役军人事务部门最新通知为准。',
    },
  },
  {
    code: 'eligibility_check', name: '条件初筛', category: '政策服务', group: '办事准备', risk: 'medium',
    description: '按用户自述做条件初筛，输出“可能符合/需人工复核”，不替代正式审核。',
    input: obj({
      item: p('string', '政策事项'), hukou: p('string', '户籍情况'), age: p('number', '年龄'),
      veteranType: p('string', '退役身份，如 义务兵、士官、军官'), notes: p('string', '补充情况'),
    }, ['item']),
    examples: [{ item: '优待证', hukou: '本地', veteranType: '义务兵' }],
    config: { disclaimer: '初筛结果仅供参考，最终以退役军人事务部门审核为准。' },
  },
  {
    code: 'progress_query', name: '办理进度查询', category: '政策服务', group: '办事准备', risk: 'medium',
    description: '登记受理编号并转工作人员查询办理进度。',
    input: obj({ ticket: p('string', '受理编号或姓名'), matter: p('string', '办理事项') }, ['ticket']),
    examples: [{ ticket: 'H-2026...', matter: '优待证' }],
    config: {},
  },
  {
    code: 'job_match', name: '就业岗位匹配', category: '就业创业', group: '岗位与培训', risk: 'low',
    description: '按城市、年龄、技能匹配岗位库，返回最多 3 个岗位。',
    input: obj({ city: p('string', '城市'), skills: p('string', '技能或经历'), age: p('number', '年龄') }),
    examples: [{ city: '信阳', skills: '驾驶,安保' }],
    config: {
      jobs: [
        { title: '国企安保员', city: '信阳', skills: '安保,驾驶,退役军人', salary: '4500-6000', contact: '就业服务区' },
        { title: '物业项目经理', city: '信阳', skills: '管理,带队,沟通', salary: '6000-8000', contact: '就业服务区' },
        { title: '驾驶员', city: '信阳', skills: '驾驶,A2,B2', salary: '5000-7000', contact: '就业服务区' },
        { title: '社区网格员', city: '信阳', skills: '沟通,服务,电脑', salary: '3500-4500', contact: '服务站推荐' },
      ],
    },
  },
  {
    code: 'training_signup', name: '培训报名', category: '就业创业', group: '岗位与培训', risk: 'medium',
    description: '登记技能培训报名意向并生成工单。',
    input: obj({ course: p('string', '培训课程'), name: p('string', '姓名'), phone: p('string', '电话'), consented: p('boolean', '是否同意') }, ['course']),
    examples: [{ course: '电工证培训' }],
    config: {},
  },
  {
    code: 'startup_consult', name: '创业咨询', category: '就业创业', group: '创业服务', risk: 'low',
    description: '提供创业补贴、场地、贷款等咨询清单，并建议预约创业导师。',
    input: obj({ topic: p('string', '创业方向或问题') }),
    examples: [{ topic: '想开小店，有没有补贴' }],
    config: {
      points: ['创业担保贷款：向当地人社/经办银行咨询额度与贴息', '一次性创业补贴：核对当地退役军人和重点群体政策', '创业场地：咨询创业孵化基地入驻条件', '创业培训：可先参加创业意识/SYB 培训'],
    },
  },
  {
    code: 'medication_reminder', name: '用药提醒', category: '健康关怀', group: '提醒与关怀', risk: 'medium',
    description: '在伴侣设备上创建用药提醒。',
    input: obj({ time: p('string', '提醒时间 HH:MM'), text: p('string', '提醒内容'), repeat: p('string', '重复方式，如 daily') }, ['time', 'text']),
    examples: [{ time: '08:00', text: '吃降压药', repeat: 'daily' }],
    config: {},
  },
  {
    code: 'health_alert', name: '健康异常上报', category: '健康关怀', group: '安全与告警', risk: 'high',
    description: '上报头晕、跌倒、胸闷等异常，通知家属/工作人员。',
    input: obj({ symptom: p('string', '症状'), severity: p('string', 'low/medium/high'), notes: p('string', '补充说明') }, ['symptom']),
    examples: [{ symptom: '头晕', severity: 'high' }],
    config: {},
  },
  {
    code: 'emergency_guide', name: '紧急求助引导', category: '健康关怀', group: '安全与告警', risk: 'high',
    description: '紧急情况先引导拨打 120/联系家属，同时发出高优先级告警。',
    input: obj({ emergency: p('string', '紧急情况'), location: p('string', '位置') }, ['emergency']),
    examples: [{ emergency: '老人摔倒', location: '家中客厅' }],
    config: { text: '先确认老人意识和呼吸；情况紧急请立即拨打 120，并联系家属。' },
  },
  {
    code: 'anti_fraud_check', name: '防诈风险识别', category: '安全防护', group: '防诈守护', risk: 'high',
    description: '识别转账、验证码、安全账户、刷单等高危话术并给出阻断建议。',
    input: obj({ text: p('string', '对方说的话或用户描述') }, ['text']),
    examples: [{ text: '对方让我把钱转到安全账户' }],
    config: { highKeywords: ['安全账户', '转账', '验证码', '刷单', '保证金', '涉案', '公检法', '屏幕共享'], advice: '不要转账、不要给验证码、不要共享屏幕；挂断后联系家属或拨打 96110。' },
  },
  {
    code: 'event_brief', name: '活动介绍', category: '活动运营', group: '活动与报名', risk: 'low',
    description: '介绍近期活动时间、地点、内容和报名方式。',
    input: obj({ keyword: p('string', '活动关键词') }),
    examples: [{ keyword: '招聘会' }],
    config: {
      events: [
        { name: '退役军人专场招聘会', time: '每周五 9:30', place: '一楼大厅', detail: '国企/物业/安保岗位，现场可登记求职意向。' },
        { name: '优待证集中办理日', time: '每月 15 日', place: '1 号优抚窗口', detail: '可现场拍照、核验材料。' },
        { name: '防诈宣传讲座', time: '每月最后一周周三 14:30', place: '二楼活动室', detail: '讲解常见诈骗手法，可带家属参加。' },
      ],
    },
  },
  {
    code: 'event_signup', name: '活动报名', category: '活动运营', group: '活动与报名', risk: 'medium',
    description: '登记活动报名并生成报名工单。',
    input: obj({ event: p('string', '活动名称'), name: p('string', '姓名'), phone: p('string', '电话'), consented: p('boolean', '是否同意') }, ['event']),
    examples: [{ event: '招聘会' }],
    config: {},
  },
  {
    code: 'staff_notify', name: '通知工作人员', category: '内部协同', group: '工单与转办', risk: 'medium',
    description: '把现场情况转成工作人员待办，可指定紧急程度。',
    input: obj({ reason: p('string', '通知原因'), urgency: p('string', 'low/medium/high'), summary: p('string', '情况摘要') }, ['reason']),
    examples: [{ reason: '老人情绪激动', urgency: 'high' }],
    config: {},
  },
  {
    code: 'handoff_staff', name: '转人工登记', category: '内部协同', group: '工单与转办', risk: 'medium',
    description: '转人工并生成待处理工单，记录原因与上下文。',
    input: obj({ reason: p('string', '转人工原因') }),
    examples: [{ reason: '政策口径不确定' }],
    config: {},
  },
  {
    code: 'create_lead', name: '登记意向线索', category: '内部协同', group: '工单与转办', risk: 'medium',
    description: '登记政策/就业/培训等意向线索，需用户同意后才保存电话。',
    input: obj({ name: p('string', '姓名'), phone: p('string', '电话'), topic: p('string', '意向'), intent: p('string', 'high/medium/low'), consented: p('boolean', '是否同意保存') }),
    examples: [{ topic: '想了解创业贷款', intent: 'medium', consented: true }],
    config: {},
  },
  {
    code: 'action_demo', name: '动作演示', category: '设备演示', group: '互动演示', risk: 'low',
    description: '让机器人执行原地动作（敬礼、挥手、抱拳、跳舞等），用于迎宾、讲解或活动展示；走路/移动请调用 move 技能，不要用 action_demo。',
    input: obj({ action: p('string', '动作名称或 ID，如 敬礼、挥手、抱拳、cer_salute') }, ['action']),
    examples: [{ action: '敬礼' }, { action: '挥手' }],
    config: { action: '' },
  },
  {
    code: 'move', name: '移动机器人', category: '设备演示', group: '互动演示', risk: 'medium',
    description: '让机器人按步移动：direction 为 forward/backward/left/right，steps 1–10（兼容 action=walk_forward 等别名）。用户说“走过来/走到前面/往前走两步/到我跟前来/去…旁边”时必须调用 move；仅按步移动并配合红外避障，不承诺精确导航到某个物体旁。',
    input: obj({
      direction: p('string', '移动方向：forward/backward/left/right，也支持中文前/后/左/右', { enum: ['forward', 'backward', 'left', 'right'] }),
      steps: p('integer', '移动步数 1–10，默认 2', { minimum: 1, maximum: 10 }),
      action: p('string', '兼容别名：walk_forward/walk_backward/walk_left/walk_right'),
    }),
    examples: [{ direction: 'forward', steps: 2 }, { action: 'walk_forward', steps: 2 }],
    config: {},
  },
  {
    code: 'expression_demo', name: '表情演示', category: '设备演示', group: '互动演示', risk: 'low',
    description: '切换机器人表情，配合讲解或拍照互动。',
    input: obj({ expression: p('string', '表情名称或 key') }, ['expression']),
    examples: [{ expression: '开心' }],
    config: { expression: '' },
  },
  {
    code: 'music_demo', name: '音乐播放', category: '设备演示', group: '互动演示', risk: 'low',
    description: '播放设备伴侣音乐库中的曲目。',
    input: obj({ name: p('string', '音乐名称') }, ['name']),
    examples: [{ name: '队列提示音' }],
    config: {},
  },
  {
    code: 'mood_checkin', name: '情绪关怀', category: '情感陪伴', group: '情绪支持', risk: 'medium',
    description: '识别用户情绪并给出简短共情与下一步建议；高风险转人工。',
    input: obj({ mood: p('string', '情绪，如 难过、焦虑、孤独'), risk: p('string', 'low/medium/high') }, ['mood']),
    examples: [{ mood: '孤独', risk: 'low' }],
    config: {
      replies: {
        '难过': '听您这么说，心里肯定不好受。您愿意的话，先跟我说说发生了什么。',
        '焦虑': '这事压在心上确实容易着急。咱先把它拆成一件一件，我陪您理。',
        '孤独': '一个人待着的时候确实容易闷。您今天想聊聊天，还是我帮您联系家人？',
      },
      fallback: '我在呢，您慢慢说。',
    },
  },
  {
    code: 'see', name: '看看画面', category: '视觉感知', group: '实时视觉', risk: 'low',
    description: '看机器人摄像头当前画面，用 YOLO 识别常见物体，返回标签、置信度、方位角和红外距离。用户问“你看到什么/前面有什么/看看这是什么/识别一下/帮我看看前面”时必须调用；没有检测就说没看清，不得编造。',
    input: obj({ labels: p('array', '可选：限定标签数组'), conf: p('number', '可选：置信度 0.05–0.95') }),
    examples: [{ result: '画面识别到 键盘(keyboard) 置信度 0.81 偏左约 12°；红外距离约 850mm。' }],
    config: {},
  },
  {
    code: 'find', name: '画面里找物体', category: '视觉感知', group: '实时视觉', risk: 'low',
    description: '查看机器人当前画面里有没有指定物体（如 person/键盘/杯子/手机/电视）；用户问“前面有没有X/能看见X吗/找一下X”时必须调用。COCO 80 类之外的物体（如手机支架）返回 supported=false，不得编造看见或看不见。',
    input: obj({ target: p('string', '目标物体，如 键盘、杯子、手机、person') }, ['target']),
    examples: [{ target: '键盘', result: '识别到“键盘”：键盘(keyboard) 置信度 0.81…' }],
    config: {},
  },
];

function importPresets(actor = 'system') {
  let created = 0;
  let updated = 0;
  PRESETS.forEach((s, index) => {
    const existing = db.get('SELECT * FROM skills WHERE code = ?', s.code);
    const tags = toJson([]);
    if (existing) {
      const current = parseJson(existing.tags, []);
      const duplicate = Array.isArray(current) && current.length === 2 && current[0] === s.category && current[1] === s.group;
      db.run(`UPDATE skills SET category = CASE WHEN category IS NULL OR category='' THEN ? ELSE category END,
        group_name = CASE WHEN group_name IS NULL OR group_name='' THEN ? ELSE group_name END,
        tags = CASE WHEN tags IS NULL OR tags='' OR tags='[]' OR ? THEN ? ELSE tags END,
        risk_level = ?, examples = CASE WHEN examples IS NULL OR examples='' OR examples='[]' THEN ? ELSE examples END,
        sort_order = ?, updated_at = ? WHERE id = ?`,
      s.category, s.group, duplicate ? 1 : 0, tags, s.risk, toJson(s.examples || []), index * 10, now(), existing.id);
      updated += 1;
    } else {
      db.run(`INSERT INTO skills (code, name, type, description, category, group_name, tags, risk_level, examples, sort_order,
        input_schema, config, expose, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      s.code, s.name, 'builtin', s.description, s.category, s.group, tags, s.risk, toJson(s.examples || []), index * 10,
      toJson(s.input || obj({})), toJson(s.config || {}), 1, 1, now(), now());
      created += 1;
    }
  });
  return { ok: true, created, updated, total: PRESETS.length };
}

function ensureSkill(code) {
  const s = PRESETS.find((x) => x.code === code);
  if (!s) return null;
  const existing = db.get('SELECT * FROM skills WHERE code = ?', s.code);
  const ts = now();
  if (existing) {
    db.run("UPDATE skills SET name=?, type='builtin', description=?, input_schema=?, expose=1, enabled=1, updated_at=? WHERE id=?",
      existing.name || s.name, s.description, toJson(s.input || obj({})), ts, existing.id);
    return existing.id;
  }
  const maxSort = db.get('SELECT COALESCE(MAX(sort_order), 0) m FROM skills').m || 0;
  const r = db.run(`INSERT INTO skills (code, name, type, description, category, group_name, tags, risk_level, examples, sort_order,
    input_schema, config, expose, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  s.code, s.name, 'builtin', s.description, s.category || '生活服务', s.group || '实时信息', toJson([]),
  s.risk || 'low', toJson(s.examples || []), maxSort + 10, toJson(s.input || obj({})), toJson(s.config || {}), 1, 1, ts, ts);
  return Number(r.lastInsertRowid);
}
function ensureWeatherSkill() { return ensureSkill('get_weather'); }
function ensureCallContactSkill() { return ensureSkill('call_contact'); }
function ensureVisionSkills() { return [ensureSkill('see'), ensureSkill('find')]; }
function ensureMoveSkill() { return ensureSkill('move'); }

module.exports = { PRESETS, importPresets, ensureWeatherSkill, ensureCallContactSkill, ensureVisionSkills, ensureMoveSkill };
