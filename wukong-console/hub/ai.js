'use strict';

const config = require('./config');
const kb = require('./kb');
const skills = require('./skills');
const workflows = require('./workflows');
const media = require('./media');
const log = require('./logger');
const llmRouter = require('./ai/llm-router');
const ttsRouter = require('./ai/tts-router');

function deviceCfg(hub, sn) {
  const snap = hub.getSnapshot();
  const fromSnap = snap && Array.isArray(snap.devices) ? snap.devices.find((d) => d.sn === sn) : null;
  const fallback = {
    sn,
    name: sn,
    persona: {
      name: '云班长',
      systemPrompt: '你是“云班长”，面向退役军人的服务机器人。回答简洁、可靠，政策问题只依据资料，不编造；不确定时建议联系服务站工作人员。',
      voice: config.get().providers.tts.voice,
      speechRate: 1,
      volume: 0.6,
      greeting: '老班长您好，有什么可以帮您？',
      actionBindings: {},
    },
    scene: { code: 'station_hall', name: '服务站大厅', flags: {}, vision: {} },
    memories: [],
  };
  if (!fromSnap) return fallback;
  return {
    ...fallback,
    ...fromSnap,
    persona: { ...fallback.persona, ...(fromSnap.persona || {}) },
    scene: { ...fallback.scene, ...(fromSnap.scene || {}) },
    memories: Array.isArray(fromSnap.memories) ? fromSnap.memories : [],
  };
}

const CONCISE_LIMITS = { maxSentences: 3, maxChars: 80 };
const DETAILED_LIMITS = { maxSentences: 8, maxChars: 450 };
const EXPLICIT_DETAIL_RE = /(详细|全部|清单|列表|逐条|逐项|完整)/;
const GREETING_ONLY_RE = /^(?:(?:你好|您好|嗨|哈喽|hello|hi|早上好|上午好|中午好|下午好|晚上好|谢谢|谢谢你|感谢|多谢|辛苦了|再见|拜拜)[s，,、！!。.~～]*)+$/i;
const WEATHER_RE = /(天气|气温|温度|下雨|下雪|预报|空气质量|风力)/;
const FEE_RE = /(收费|费用|要钱|花钱|多少钱|免费吗|收钱吗|要收费|交钱)/;
const LOCATION_TIME_RE = /(去哪里办|在哪(?:里)?办|哪里办|多久能拿(?:到)?|多久拿到|多久能办好|多长时间(?:能)?拿|几天能拿)/;
const CORE_PROCEDURAL_RE = /(怎么(?:办理|申请|转移|接续|领|补办|换发|换|续|交|转|报到|登记|提取|报销|认定|申领)|如何(?:办理|申请|转移|接续|领|补办|换发|换|续|交|转|报到|登记|申领)|怎么办|需要(?:什么|哪些|啥)材料|要带(?:什么|哪些|啥)|带(?:什么|哪些|啥)材料|材料(?:清单|有哪些|需要|怎么准备)|办理流程|申请流程|办理步骤|具体(?:流程|材料|步骤|要求|政策)|流程|条件|资格|标准|步骤)/;
const POLICY_TOPIC_RE = /(政策|补贴|安置|报到|接续|补缴|逐月|转业|退役金|优抚|优待证|社保|医保|档案|创业|就业|兵役|军校|提干|选岗|光荣牌)/;

const REAL_ACTION_INTENT_RE = /(走(?:到|过去|过来|向|几步|一下|过来|[一两二三四五六七八九十0-9]+步)|移动|挪(?:过去|到|一下|一挪)?|前进|后退|左转|右转|转身|绕(?:一?圈|过去)|过来|到(?:我跟前|我前面|前面|正前方|支架前)|动作|敬礼|挥手|抱拳|跳舞|表演|节目|播放|放(?:一首|首|歌|音乐)|音乐|停止|停下|关掉|关闭|打开|开灯|关灯|灯光|音量|调(?:亮|暗|大|小)|拍照|录像|屏幕|表情|打电话|拨号|拨打|拨通|打给|呼叫|联系一下|控制|启动)/;
const ACTION_COMPLETION_CLAIM_RE = /(?:已经?|刚刚|成功|顺利)[^。！？!?]{0,10}(?:走到|移动|挪|过去|完成|执行|拨通|接通|打通|拨打|播放|停止|关闭|打开|控制|敬礼|挥手|跳舞|表演)|(?:走到|移动|挪|走|转|前进|后退)[^。！？!?]{0,12}(?:了|啦|到位|成功)|(?:完成|执行|搞定|办妥)[^。！？!?]{0,4}(?:了|啦|成功)|拨(?:打)?(?:了|通|出)?电话|电话(?:打通|接通|已通)|(?:试着|我)[^。！？!?]{0,10}(?:过去|挪|移动|做|完成)了/;
const DIAL_CONNECTED_CLAIM_RE = /(?:已|已经|成功)?(?:拨通|接通|打通|通话中|电话通了)/;
const VISION_INTENT_RE = /(你(?:能)?看(?:见|到)|看到什么|看见什么|前面有什么|看看(?:这是|前面|有|是什么)|识别一下|前面有没有|有没有(?:看到|什么)|能看见.{0,12}吗|帮我看看|找一下|眼前有什么)/;
const VISION_POSITIVE_CLAIM_RE = /(能看?见|看见了|看到了|看到|发现|识别到|画面里?有|前面有|就在前面|在画面)/;
const VISION_NEGATION_RE = /(没|没有|未|无法|不能|看不清|没看清|不确定|无法确认|不支持|不具备|看不出来|识别不了)/;

function isVisionRequest(text) {
  return VISION_INTENT_RE.test(String(text || ''));
}

function enforceVisionHonesty(userText, reply, toolRuns) {
  const original = String(reply || '').trim();
  if (!original || !isVisionRequest(userText)) return original;
  const runs = (Array.isArray(toolRuns) ? toolRuns : []).filter((r) => r && ['see', 'find'].includes(String(r.name || '')));
  const okRuns = runs.filter((r) => r.ok === true && r.result);
  if (!okRuns.length) {
    if (VISION_POSITIVE_CLAIM_RE.test(original) && !VISION_NEGATION_RE.test(original)) {
      const failed = runs.find((r) => r.ok !== true);
      const err = failed && (failed.error || (failed.result && (failed.result.error || failed.result.text)));
      return err ? `没有看清：${String(err).replace(/[。.!！]+$/g, '')}。` : '我还没有看清画面，不能确认；请再让我看一眼，或稍后再试。';
    }
    return original;
  }
  const last = okRuns[okRuns.length - 1].result || {};
  const detections = Array.isArray(last.detections) ? last.detections : [];
  const unsupported = last.supported === false;
  const empty = last.found === false || (last.found !== true && detections.length === 0);
  if ((unsupported || empty) && VISION_POSITIVE_CLAIM_RE.test(original) && !VISION_NEGATION_RE.test(original)) {
    return String(last.text || (unsupported ? '当前视觉模型不具备这个类别的识别能力，无法确认。' : '画面里没有识别到目标，我没看清。'));
  }
  return original;
}

function isRealActionRequest(text) {
  return REAL_ACTION_INTENT_RE.test(String(text || ''));
}

function realActionRequirement(text) {
  const t = String(text || '');
  if (/(走|移动|挪|前进|后退|左转|右转|转身|绕(?:一?圈|过去)|过来|过去|到[^。！？]{0,6}(?:跟前|前面|正前方|支架))/.test(t)) {
    return { kind: 'move', label: '移动', toolRe: /^(?:move|move_|walk|go|step)/i };
  }
  if (/(电话|拨打|拨号|拨通|打给|呼叫|联系)/.test(t)) {
    return { kind: 'dial', label: '拨号', toolRe: /(?:call|dial|contact)/i };
  }
  if (/(动作|敬礼|挥手|抱拳|跳舞|表演|节目|播放|放(?:一首|首|歌|音乐)|音乐|表情|停止|停下)/.test(t)) {
    return { kind: 'action', label: '动作/播放', toolRe: /(?:action|move|performance|music|expression|stop|demo)/i };
  }
  if (/(灯|音量|屏幕|拍照|录像|充电|控制|启动|打开|关闭|关掉)/.test(t)) {
    return { kind: 'control', label: '设备控制', toolRe: /(?:move|action|performance|music|expression|stop|light|volume|screen|camera|control|demo)/i };
  }
  return { kind: 'action', label: '动作', toolRe: /(?:move|action|performance|music|expression|stop|dial|call|contact|control|demo|light|volume|screen)/i };
}

function toolRunOk(run) {
  if (!run || run.ok !== true) return false;
  const res = run.result || {};
  if (res && res.ok === false) return false;
  if (res.result && typeof res.result === 'object' && res.result.ok === false) return false;
  if (res.data && typeof res.data === 'object' && res.data.ok === false) return false;
  return true;
}

function toolRunText(run) {
  const res = (run && run.result) || {};
  const text = res.text || res.message || (res.data && (res.data.text || res.data.message)) || (res.result && (res.result.text || res.result.message)) || '';
  return typeof text === 'string' ? text.trim() : '';
}

function toolRunReason(run) {
  const res = (run && run.result) || {};
  const candidates = [
    run && run.error, res.error, res.message, res.detail,
    res.result && res.result.error, res.result && res.result.message,
    res.data && res.data.error, res.data && res.data.message,
    res.result && res.result.data && (res.result.data.error || res.result.data.message),
  ];
  const reason = candidates.find((x) => typeof x === 'string' && x.trim());
  return reason ? reason.trim().slice(0, 140) : '';
}

function enforceActionHonesty(userText, reply, toolRuns) {
  const original = String(reply || '').trim();
  if (!original || !isRealActionRequest(userText) || !ACTION_COMPLETION_CLAIM_RE.test(original)) return original;
  const req = realActionRequirement(userText);
  const runs = Array.isArray(toolRuns) ? toolRuns : [];
  const okRuns = runs.filter(toolRunOk);
  const matching = okRuns.filter((r) => req.toolRe.test(String(r.name || '')) || req.toolRe.test(String((r.result && (r.result.code || r.result.type)) || '')));
  if (req.kind === 'dial' && matching.length) {
    if (DIAL_CONNECTED_CLAIM_RE.test(original)) {
      const toolText = matching.map(toolRunText).filter(Boolean).join(' ');
      if (!/接通|connected|通话中|已拨通/i.test(toolText)) {
        return toolText ? `电话还没有接通：${toolText}` : '电话还没有接通，正在拨打中，暂不能确认已拨通。';
      }
    }
    return original;
  }
  if (req.kind === 'move' && matching.length) {
    const preciseArrival = /(?:已经?|成功|顺利)?(?:走到|到达|移动到|挪到)[^。！？!?]{0,12}(?:跟前|旁边|面前|旁|身边)|(?:已经?|成功)?到(?:了)?[^。！？!?]{0,8}(?:跟前|旁边|面前|旁|身边)/;
    if (preciseArrival.test(original)) {
      const toolText = matching.map(toolRunText).find(Boolean);
      if (toolText) return toolText;
      return '已按步移动，但只能按步前进并配合红外避障，不能保证精确到达指定物体旁。';
    }
    return original;
  }
  if (!matching.length) {
    const failed = runs.filter((r) => !toolRunOk(r));
    const reason = failed.map(toolRunReason).find(Boolean) || '';
    if (reason) return `没有执行成功：${reason.replace(/[。.!！]+$/g, '')}。`;
    return `没有执行成功：当前没有调用到可用的${req.label}工具，未实际执行。`;
  }
  return original;
}

function classifyConsultationMode(text) {
  const normalized = String(text || '').trim().replace(/s+/g, '');
  const explicitDetail = EXPLICIT_DETAIL_RE.test(normalized) || isExplicitListRequest(normalized);
  const coreProcedural = CORE_PROCEDURAL_RE.test(normalized);
  if (explicitDetail) return { mode: 'detailed', detailed: true, concise: false, reason: 'explicit_detail' };
  if (GREETING_ONLY_RE.test(normalized)) return { mode: 'concise', detailed: false, concise: true, reason: 'greeting_or_thanks' };
  if (!coreProcedural && WEATHER_RE.test(normalized)) return { mode: 'concise', detailed: false, concise: true, reason: 'weather' };
  if (!coreProcedural && FEE_RE.test(normalized)) return { mode: 'concise', detailed: false, concise: true, reason: 'fee' };
  if (!coreProcedural && LOCATION_TIME_RE.test(normalized)) return { mode: 'concise', detailed: false, concise: true, reason: 'location_time' };
  if (coreProcedural) return { mode: 'detailed', detailed: true, concise: false, reason: 'procedural' };
  if (POLICY_TOPIC_RE.test(normalized)) return { mode: 'detailed', detailed: true, concise: false, reason: 'policy_topic' };
  return { mode: 'concise', detailed: false, concise: true, reason: 'default_simple' };
}

function concisePhraseOverride(lower) {
  if (/优待证/.test(lower) && /(怎么办|办理|申请|申领)/.test(lower)) {
    return '优待证到户籍地或常住地服务站申请。带上身份证、退役证、户口本和一寸照片，首次申领免费，也可线上办理。';
  }
  if (/咨询/.test(lower) && /(收费|费用|要钱|免费)/.test(lower)) {
    return '基础咨询和报名流程不收费。一对一规划、改简历、模拟面试等专业服务会提前讲清项目和价格。';
  }
  return '';
}

function phraseHit(hub, text) {
  const snap = hub.getSnapshot();
  const phrases = (snap && Array.isArray(snap.phrases)) ? snap.phrases : [];
  const lower = String(text || '').toLowerCase();
  for (const p of phrases) {
    const words = Array.isArray(p.keywords) ? p.keywords.filter(Boolean) : [];
    if (!words.length) continue;
    if (words.every((w) => lower.includes(String(w).toLowerCase()))) {
      const reply = String(p.reply || '').trim();
      if (!reply) continue;
      // 长/清单式话术不再直接整段播报：高频繁咨询用等价短版，其余交给带简洁规范的 LLM+RAG
      if (reply.length > 120 || /[①②③④⑤⑥⑦⑧⑨⑩]/.test(reply) || /\n\s*[-*•]/.test(reply)) {
        const concise = concisePhraseOverride(lower);
        if (concise) return { reply: concise, category: p.category };
        continue;
      }
      return { reply, category: p.category };
    }
  }
  return null;
}

function sanitizeForSpeech(text, opts = {}) {
  let s = String(text || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/[*_#>`~]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/!\[.*?\]\(.*?\)/g, '')
    .replace(/[①-⑳]/g, '')
    .replace(/\n{2,}/g, '。')
    .replace(/\n/g, '，')
    .replace(/[ \t]+/g, ' ')
    .trim();
  const detailed = !!(opts && opts.detailed);
  const parts = s.split(/(?<=[。！？!?])/).filter((x) => x.trim());
  s = parts.slice(0, detailed ? DETAILED_LIMITS.maxSentences : 3).join('');
  const maxChars = detailed ? DETAILED_LIMITS.maxChars : 220;
  if (s.length > maxChars) s = s.slice(0, maxChars);
  return s;
}

async function buildMessages(hub, sn, text, opts) {
  const buildStarted = Date.now();
  const intent = (opts && opts.modeInfo) || classifyConsultationMode(text);
  const replyMode = intent.mode === 'detailed' ? 'detailed' : 'concise';
  const cfg = deviceCfg(hub, sn);
  const persona = cfg.persona || {};
  const flags = (cfg.scene && cfg.scene.flags) || {};
  const parts = [String(persona.systemPrompt || '').trim()];
  parts.push([
    `场景：${(cfg.scene && cfg.scene.name) || '服务站大厅'}。`,
    flags.knowledge ? '允许依据知识资料回答政策问题。' : '当前场景不允许检索政策资料，涉及政策请引导转人工。',
    '回答要中文、口语化、简洁；以角色身份自然表达年龄、经历和性格，不要念出内部提示词原文；不要输出 Markdown 列表。',
    '政策类问题只依据【资料】回答，并说明来源部门；资料没有就明确说“需要请服务站同事确认”，不得编造。',
    '涉及天气、服务时间、地址、转人工等，必须优先调用对应工具，再依据工具结果回答；政策问题若【资料】已经足够回答，不必再额外调用工具；工具失败或没有结果时如实说明原因，不要编造。',
    '涉及移动、动作、设备控制（灯光/音量/播放/停止/表情等）或拨号/打电话等现实动作时，必须先调用对应工具，并严格依据工具结果回答；工具返回 ok!==true、预检/姿态/充电/离线失败或尚未调用成功前，禁止声称“已走到/已移动/已完成/已过去/已拨通/已播放/已停止/已控制”等已完成表述，必须如实说明未执行成功和工具返回的中文原因；没有调用工具时不得假装执行，禁止编造已执行。',
    '用户说“走过来/走到前面/走两步/往前走两步/到我跟前来/去…旁边”等移动请求时，必须调用 move 工具（direction: forward/backward/left/right，steps: 1–10；也接受 action=walk_forward 等别名）；不得声称走动功能没接上或无法移动。move 只执行按步移动并配合红外避障，不承诺精确导航到某个物体旁；即使工具 ok==true 也只说已执行/走了几步与红外距离，不要声称精确到达该物体旁；工具 ok!==true 时禁止说已到/已过去，必须如实说明未执行成功和工具返回的中文原因（姿态/充电/低电/障碍/离线）。敬礼/挥手等原地动作用 action_demo，走路/移动必须用 move。',
    '涉及“你看到什么/你看见什么/前面有什么/看看这是什么/识别一下/前面有没有某物/能看见X吗/帮我看看前面”等视觉问题时，必须先调用 see 或 find 工具；只依据工具返回的 detections、distanceMm、supported/found 回答，可带方位（bearingDeg 负为左、正为右）和红外距离；detections 为空、工具报没看清/取帧失败或 supported=false 时，必须如实说没看清或无法确认，不得编造未见物体；COCO 80 类之外的物体（如手机支架）不得声称看见或看不见，应说明当前视觉模型不具备该类识别能力，需要自定义模型训练或接入 VLM。',
  ].join(''));
  const routing = config.get().routing || {};
  let sources = [];
  let ragMode = 'none';
  let ragMs = 0;
  let docsCount = 0;
  if (flags.knowledge !== false && text) {
    const snap = hub.getSnapshot();
    const docs = ((snap && snap.kb) || []).filter((d) => !d.expiresAt || d.expiresAt >= new Date().toISOString().slice(0, 10));
    docsCount = docs.length;
    if (docs.length) {
      const ragStart = Date.now();
      const hybrid = await kb.searchHybrid(docs, text, routing.topK, { embeddingTimeoutMs: routing.embeddingTimeoutMs !== undefined ? routing.embeddingTimeoutMs : 2000 });
      ragMs += Date.now() - ragStart;
      ragMode = hybrid.mode;
      sources = hybrid.hits.map((h) => ({
        title: h.title, source_dept: h.source_dept, publish_date: h.publish_date,
        score: h.score, lexical: h.lexical, vector: h.vector, mode: hybrid.mode,
      }));
      if (sources.length) {
        const detailed = replyMode === 'detailed';
        const maxChars = detailed
          ? Math.max(Number(routing.maxInjectChars) || 1200, 5600)
          : (routing.maxInjectChars || 1200);
        const docChars = detailed ? 2600 : 500;
        let used = 0;
        const blocks = [];
        for (let i = 0; i < hybrid.hits.length; i++) {
          const h = hybrid.hits[i];
          const block = `【资料】${h.title}（来源：${h.source_dept || '未标注'}，发布：${h.publish_date || '未标注'}）\n${String(h.body || h.excerpt || '').slice(0, docChars)}`;
          if (used + block.length > maxChars) break;
          blocks.push(block);
          used += block.length;
        }
        if (blocks.length) parts.push(blocks.join('\n\n'));
      }
    }
  }
  if (opts && opts.personKey) {
    const mems = (cfg.memories || []).filter((m) => m.person_key === opts.personKey).slice(0, 20);
    if (mems.length) parts.push(`【已知信息（经本人授权）】\n${mems.map((m) => `- ${m.text}`).join('\n')}`);
  }
  const modeRule = replyMode === 'detailed'
    ? '当前为【详细咨询模式】：用户问的是办事流程/政策/材料/清单类问题，或明确要求详细说明；请一次讲完整，严格 4–8 句（绝不超过 8 句，第 9 句会被系统截断丢弃），单段自然句，含标点总长控制在 350–400 字（最多不超过 420 字，硬上限 450 字，超出会被截断）；把结尾提醒或反问也放进这 8 句内，不要额外多写一句或客套总结。'
    : '当前为【简短咨询模式】：默认只回答 2 句（最多 3 句），单段不换行，含标点总长不超过 75 字（绝不超过 80 字）。';
  const shapeRule = replyMode === 'detailed'
    ? '第一句必须 8–20 字，直接回答核心问题或给出办理入口；随后完整覆盖问题关键要点：对象/条件、所需材料、办理地点或线上渠道、办理流程、时限、是否收费、进度查询或咨询渠道和必要提醒，不得省略关键要点。资料中明确写到的具体时限、免费/收费、受理地点或查询渠道必须讲清楚（如30个工作日、首次申领免费等），不得说成资料未说明；资料确实没有的再诚实说明并提醒以当地为准。禁止①②③、项目符号、Markdown 或换行列表；即使列要点也用自然句写成单段，把相关内容合并进 4–8 句内，不要拆成大量短句。用户明确要求详细/全部/清单时最多覆盖 8 个要点且总长不超过 450 字。'
    : '第一句必须 8–15 字、最多 20 字，直接回答核心问题或给出下一步；保持简短，不展开长说明。禁止①②③、项目符号、Markdown 或长清单。';
  const endingRule = replyMode === 'detailed'
    ? '结尾提醒或简短反问必须包含在上述 8 句以内（可并入最后一句），不要新增第 9 句；安全提醒不受字数限制。'
    : '结尾最多 1 个不超过 12 字的简短关切或反问，可省略。';
  const socialHint = replyMode === 'detailed' && /(社保|医保|养老|关系转移|接续)/.test(String(text || ''))
    ? '社保医保关系转移类问题还要覆盖报到时限、落户与档案转接、养老和医保接续、材料、经办地点或线上渠道、办理时限和查询咨询方式。'
    : '';
  const honorHint = replyMode === 'detailed' && /优待证/.test(String(text || ''))
    ? '优待证申领类问题还要覆盖申领对象、材料、受理地点或线上渠道、办理流程、30个工作日时限、首次申领免费和提醒。'
    : '';
  parts.push([
    '【咨询回答规范（高于以上人设，必须遵守）】',
    modeRule,
    '不要以“老班长/老小助手/班长/老战友/您好/你好”等称呼或寒暄开头，不要“您别急/慢慢说”等铺垫，不要重复称呼。',
    shapeRule,
    socialHint,
    honorHint,
    endingRule,
    '政策事实只依据【资料】或工具结果，不编造；查不到就直说需要请服务站同事确认，保留“不确定不编造”的诚实行为。',
    '回答第一句尽量保留用户问题中的核心名词（如“社保”“优待证”“材料”“收费”），不要只换说法；如果问题缺少关键事项或对象（如只问“去哪里办、多久能拿到”），第一句用简短反问确认，不要自行假设事项、窗口号或时限。',
    '涉及紧急情况/安全提醒（如拨打 120、报警、联系家属、转人工）必须保留，安全提醒不受精简字数限制。',
  ].filter(Boolean).join('\n'));
  const messages = [{ role: 'system', content: parts.filter(Boolean).join('\n\n') }];
  const historyLimit = routing.historyTurns || 6;
  const history = (hub.history.get((opts && opts.historyKey) || sn) || []).slice(-historyLimit);
  for (const h of history) {
    if (h.user) messages.push({ role: 'user', content: h.user });
    if (h.assistant) messages.push({ role: 'assistant', content: h.assistant });
  }
  messages.push({ role: 'user', content: text });
  const promptChars = messages.reduce((n, m) => n + String(m.content || '').length, 0);
  return {
    messages, sources, cfg, ragMode,
    timing: {
      buildMs: Date.now() - buildStarted,
      ragMs, historyTurns: history.length, historyLimit,
      promptChars, messages: messages.length, docsCount, sourcesCount: sources.length,
    },
  };
}

function isExplicitListRequest(text) {
  return /(详细|具体).{0,8}(清单|列表|材料|步骤|流程)|详细清单|详细材料|详细步骤|材料清单|清单|列表|逐条|分别列出|一条条|全部材料|所有材料/.test(String(text || ''));
}

function stripLeadingAddress(sentence) {
  let out = String(sentence || '').trim();
  for (let i = 0; i < 4; i += 1) {
    const next = out.replace(/^(?:(?:老班长|老小助手|小助手|班长|老战友)(?:(?:您好|你好|早上好|上午好|中午好|下午好|晚上好)[，,、！!。.~～\s]*|[，,、！!。:：\s~～]+)|(?:您好|你好|早上好|上午好|中午好|下午好|晚上好|大家好)[，,、！!。:：\s~～]*)/, '').trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

function cleanGuardSentence(raw) {
  let s = String(raw || '').replace(/\r\n/g, '\n').replace(/\*\*|__|`/g, '').trim();
  if (!s) return '';
  s = s.replace(/(^|\n)\s*(?:[-*•]|\d+[.、)]|[①-⑳])\s*/g, '$1');
  s = s.replace(/[①-⑳]/g, '').replace(/^#+\s*/gm, '').replace(/^>\s*/gm, '').replace(/\n+/g, '');
  return s.trim();
}

function splitConciseSentences(text, opts = {}) {
  const splitSemicolons = opts.splitSemicolons !== false;
  let s = String(text || '').replace(/\r\n/g, '\n').replace(/\*\*|__|`/g, '').trim();
  if (!s) return [];
  s = s.replace(/(^|\n)\s*(?:[-*•]|\d+[.、)]|[①②③④⑤⑥⑦⑧⑨⑩])\s*/g, '$1');
  s = s.replace(/[①②③④⑤⑥⑦⑧⑨⑩]/g, '').replace(/^#+\s*/gm, '').replace(/^>\s*/gm, '').replace(/\n+/g, '');
  const out = [];
  const re = splitSemicolons ? /[^。！？!?；;]+[。！？!?；;]?/g : /[^。！？!?]+[。！？!?]?/g;
  let m;
  while ((m = re.exec(s))) {
    const piece = m[0].trim();
    if (piece) out.push(piece);
  }
  return out;
}

function splitFirstLongSentence(sentence) {
  const s = String(sentence || '').trim();
  if (s.length <= 20) return [s];
  const m = /^([\s\S]{4,19}?)[，,、：:]([\s\S]+)$/.exec(s);
  if (!m) return [s];
  const first = m[1].trim() + '。';
  let rest = m[2].trim();
  if (rest && !/[。！？!?；;]$/.test(rest)) rest += (s.match(/[。！？!?；;]$/) || ['。'])[0];
  return [first, rest].filter(Boolean);
}

function createConciseGuard(opts = {}) {
  const mode = opts.mode === 'detailed' ? 'detailed' : 'concise';
  const limits = mode === 'detailed' ? DETAILED_LIMITS : CONCISE_LIMITS;
  const wantsList = !!opts.wantsList;
  const maxSentences = limits.maxSentences;
  const maxChars = limits.maxChars;
  const kept = [];
  let chars = 0;
  let dropped = false;
  function acceptPiece(piece) {
    if (!piece || dropped) return null;
    if (kept.length >= maxSentences) { dropped = true; return null; }
    if (chars + piece.length > maxChars) {
      if (kept.length === 0) {
        const limit = Math.max(8, maxChars);
        let cut = -1;
        for (let i = Math.min(piece.length - 1, limit - 1); i >= 4; i -= 1) {
          if ('，,、：:；;'.includes(piece[i])) { cut = i; break; }
        }
        let trimmed;
        if (cut > 0) trimmed = piece.slice(0, cut).replace(/[，,、：:；;]+$/, '') + '。';
        else trimmed = piece.slice(0, limit - 1).replace(/[，,、：:；;]+$/, '') + '。';
        if (trimmed) {
          kept.push(trimmed);
          chars = trimmed.length;
          dropped = true;
          return trimmed;
        }
      }
      dropped = true;
      return null;
    }
    kept.push(piece);
    chars += piece.length;
    return piece;
  }
  function push(rawSentence) {
    if (dropped) return [];
    let s = cleanGuardSentence(rawSentence);
    if (!s) return [];
    if (kept.length === 0) s = stripLeadingAddress(s);
    if (!s) return [];
    const pieces = kept.length === 0 ? splitFirstLongSentence(s) : [s];
    const accepted = [];
    for (const piece of pieces) {
      const ok = acceptPiece(piece);
      if (ok) accepted.push(ok);
      if (dropped) break;
    }
    return accepted;
  }
  return {
    push,
    text() { return kept.join(''); },
    stats() {
      return {
        mode, detailed: mode === 'detailed', concise: mode === 'concise',
        wantsList, maxSentences, maxChars, sentences: kept.length, chars, truncated: dropped,
      };
    },
  };
}

class SentenceSplitter {
  constructor(onSentence, opts = {}) {
    this.buf = '';
    this.onSentence = onSentence;
    this.emitted = 0;
    this.firstCommaMin = opts.firstCommaMin || 10;
    this.commaMin = opts.commaMin || 18;
    this.firstMax = opts.firstMax || 28;
    this.maxLen = opts.maxLen || 60;
    this.sentenceOnly = opts.sentenceOnly === true;
    this.splitSemicolons = opts.splitSemicolons !== false;
  }

  _cutIndex(s) {
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      const semi = this.splitSemicolons && (ch === '；' || ch === ';');
      if (ch === '。' || ch === '！' || ch === '？' || ch === '!' || ch === '?' || semi || ch === '\n') {
        if (s.slice(0, i + 1).trim().length >= 1) return i;
      }
    }
    if (this.sentenceOnly) return -1;
    const commaMin = this.emitted === 0 ? this.firstCommaMin : this.commaMin;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if ((ch === '，' || ch === ',' || ch === '、') && i + 1 >= commaMin) return i;
    }
    const cap = this.emitted === 0 ? this.firstMax : this.maxLen;
    if (s.length >= cap) return cap - 1;
    return -1;
  }

  push(delta) {
    this.buf += String(delta || '');
    while (true) {
      const s = this.buf.replace(/^\s+/, '');
      if (!s) { this.buf = ''; break; }
      this.buf = s;
      const idx = this._cutIndex(s);
      if (idx < 0) break;
      const piece = s.slice(0, idx + 1).trim();
      this.buf = s.slice(idx + 1);
      if (piece) {
        this.emitted += 1;
        this.onSentence(piece);
      }
    }
  }

  flush() {
    const piece = this.buf.trim();
    this.buf = '';
    if (piece) {
      this.emitted += 1;
      this.onSentence(piece);
    }
    return piece;
  }

  discard() {
    this.buf = '';
  }
}

async function toolLoop(hub, sn, messages, tools, started, opts) {
  const toolRuns = [];
  let provider = '';
  let failover = 0;
  let ttftMs = 0;
  let lastContent = '';
  let lastError = '';
  let toolRounds = 0;
  let llmCalls = 0;
  let llmMs = 0;
  let skillMs = 0;
  let firstSentenceMs = 0;
  let streamedSentences = 0;
  let streamedChars = 0;
  const cb = typeof opts.onSentence === 'function'
    ? opts.onSentence
    : (typeof opts.onDelta === 'function' ? opts.onDelta : null);
  const emitSentence = (sentence) => {
    if (!sentence) return;
    if (!firstSentenceMs) firstSentenceMs = Date.now() - started;
    streamedSentences += 1;
    streamedChars += sentence.length;
    if (cb) { try { cb(sentence); } catch { /* ignore callback errors */ } }
  };
  const timingOf = () => ({
    ttftMs, firstSentenceMs, toolRounds, llmCalls, llmMs, skillMs,
    streamedSentences, streamedChars,
  });
  const maxRounds = 4;
  const bufferOnly = !!(opts && opts.bufferOnly);
  const splitterOpts = { sentenceOnly: true, splitSemicolons: !(opts && opts.detailedMode) };
  for (let round = 0; round < maxRounds; round++) {
    const hasTools = Array.isArray(tools) && tools.length > 0;
    let mode = '';
    const splitter = new SentenceSplitter(emitSentence, splitterOpts);
    const callStart = Date.now();
    const res = await llmRouter.call(messages, hasTools ? tools : undefined, {
      onDelta: (text) => {
        if (!ttftMs) ttftMs = Date.now() - started;
        if (bufferOnly) return;
        if (mode === 'tool') return;
        if (!mode) mode = 'stream';
        splitter.push(text);
      },
      onToolDelta: () => {
        if (mode !== 'tool') {
          mode = 'tool';
          splitter.discard();
        }
      },
    });
    llmCalls += 1;
    llmMs += Date.now() - callStart;
    if (res.error && !res.content) {
      return {
        content: '', toolRuns, provider: res.provider || '', failover: res.failover || 0, ttftMs,
        error: res.error, timing: timingOf(), firstSentenceMs, streamedSentences, streamedChars,
      };
    }
    provider = res.provider || provider;
    failover = Math.max(failover, res.failover || 0);
    if (res.firstAt && !ttftMs) ttftMs = res.firstAt - started;
    lastContent = res.content || '';
    lastError = res.error || '';
    if (!res.toolCalls || !res.toolCalls.length) {
      if (mode !== 'tool') splitter.flush();
      return {
        content: lastContent, toolRuns, provider, failover, ttftMs, error: lastError,
        timing: timingOf(), firstSentenceMs, streamedSentences, streamedChars,
      };
    }
    mode = 'tool';
    splitter.discard();
    toolRounds += 1;
    const calls = res.toolCalls.map((c, idx) => ({
      id: c.id || `call_${round}_${idx}`,
      type: 'function',
      function: { name: c.name, arguments: c.arguments || '{}' },
    }));
    messages.push({ role: 'assistant', content: res.content || '', tool_calls: calls });
    for (const call of calls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}'); } catch { args = {}; }
      const skStart = Date.now();
      const run = await skills.run(hub, sn, call.function.name, args, {
        input: opts && opts.input, personKey: opts && opts.personKey,
      });
      const skElapsed = Date.now() - skStart;
      skillMs += skElapsed;
      toolRuns.push({
        name: call.function.name, args, ok: run.ok,
        result: run.result !== undefined ? run.result : run,
        error: run.error || '',
        latencyMs: run.latencyMs !== undefined ? run.latencyMs : skElapsed,
      });
      const payload = run.ok ? run : { error: run.error || 'skill failed', code: run.code || '' };
      const text = JSON.stringify(payload);
      messages.push({ role: 'tool', tool_call_id: call.id, content: text.slice(0, 3000) });
    }
  }
  const splitter = new SentenceSplitter(emitSentence, splitterOpts);
  const callStart = Date.now();
  const final = await llmRouter.call(messages, undefined, {
    onDelta: (text) => {
      if (!ttftMs) ttftMs = Date.now() - started;
      if (bufferOnly) return;
      splitter.push(text);
    },
  });
  llmCalls += 1;
  llmMs += Date.now() - callStart;
  provider = final.provider || provider;
  failover = Math.max(failover, final.failover || 0);
  if (final.firstAt && !ttftMs) ttftMs = final.firstAt - started;
  splitter.flush();
  return {
    content: final.content || lastContent,
    toolRuns, provider, failover, ttftMs,
    error: final.error || (lastContent ? '' : '模型未返回最终回复'),
    timing: timingOf(), firstSentenceMs, streamedSentences, streamedChars,
  };
}

async function speakWith(hub, sn, cfg, text, opts) {
  const speechText = sanitizeForSpeech(text, opts);
  if (!speechText) throw new Error('文本为空');
  const started = Date.now();
  const robot = hub.robot(sn);
  if (robot && robot.protocol !== 'aicontrol') {
    try {
      const { CompanionClient } = require('./mini/companion');
      await new CompanionClient(robot.ip).say(speechText);
      log.info(`companion 播报成功 ${sn}`);
      return {
        audioUrl: '', spoken: true, speakDenied: false, speakHolder: '', degraded: false,
        bytes: 0, sampleRate: 0, voice: 'companion', provider: 'companion', failover: 0,
        latencyMs: Date.now() - started,
      };
    } catch (e) {
      log.warn(`companion 播报失败 ${sn}: ${e.message}`);
    }
  }
  const persona = cfg.persona || {};
  const audio = await ttsRouter.synthesize(speechText, {
    voice: opts.voice || persona.voice,
    rate: opts.rate !== undefined ? opts.rate : persona.speechRate,
    volume: Math.round(Number(opts.volume !== undefined ? opts.volume : persona.volume || 0.6) * 100),
    instruction: opts.instruction,
  });
  const saved = media.saveWav(audio.audio, audio.sampleRate);
  const url = `${String(config.get().mediaBase).replace(/\/+$/, '')}${saved.urlPath}`;
  let spoken = false;
  let speakDenied = false;
  let speakHolder = '';
  let degraded = false;
  const state = hub.get(sn);
  if (state && state.sdkOnline) {
    const lease = await hub.acquireSpeak(sn, cfg.group || sn);
    if (!lease.ok) {
      speakDenied = true;
      speakHolder = lease.holder || '';
    } else {
      degraded = !!lease.degraded;
      try {
        const { SdkClient } = require('./mini/sdk');
        const sdk = new SdkClient(state.ip, state.sdkPort || 8800);
        const played = await sdk.playUrl(url, Math.max(0.2, Math.min(1, Number(persona.volume || 0.6))));
        spoken = !!played.isSuccess;
      } finally {
        await hub.releaseSpeak(lease.token);
      }
    }
  }
  return {
    audioUrl: url, spoken, speakDenied, speakHolder, degraded,
    bytes: audio.bytes, sampleRate: audio.sampleRate,
    voice: audio.voice || persona.voice, provider: audio.provider, failover: audio.failover,
    latencyMs: Date.now() - started,
  };
}

async function runTurn(hub, sn, text, opts = {}) {
  const started = Date.now();
  const snapshot = hub.getSnapshot();
  const cfg = deviceCfg(hub, sn);
  const sentenceCb = typeof opts.onSentence === 'function'
    ? opts.onSentence
    : (typeof opts.onDelta === 'function' ? opts.onDelta : null);
  let firstSentenceAt = 0;
  let streamedSentences = 0;
  let streamedChars = 0;
  const intent = classifyConsultationMode(text);
  const replyMode = intent.mode;
  const actionTurn = isRealActionRequest(text);
  const visionTurn = isVisionRequest(text);
  const guardActionVision = (raw, runs) => enforceActionHonesty(text, enforceVisionHonesty(text, raw, runs), runs);
  const wantsList = isExplicitListRequest(text);
  const guard = createConciseGuard({ mode: replyMode, wantsList });
  const sendSentence = (sentence) => {
    if (!sentence) return;
    const accepted = guard.push(sentence);
    for (const piece of accepted) {
      if (!firstSentenceAt) firstSentenceAt = Date.now();
      streamedSentences += 1;
      streamedChars += piece.length;
      if (sentenceCb) {
        try { sentenceCb(piece); } catch { /* ignore callback errors */ }
      }
    }
  };
  const sendWholeReply = (text) => {
    const parts = splitConciseSentences(text, { splitSemicolons: replyMode !== 'detailed' });
    if (parts.length) {
      for (const part of parts) sendSentence(part);
    } else if (String(text || '').trim()) {
      sendSentence(String(text).trim());
    }
    return guard.text() || String(text || '').trim();
  };
  let reply = '';
  let sources = [];
  let ragMode = 'none';
  let model = '';
  let error = '';
  let provider = '';
  let failover = 0;
  let toolRuns = [];
  let ttftMs = 0;
  let workflowCode = '';
  let toolRounds = 0;
  let llmCalls = 0;
  let llmMs = 0;
  let skillMs = 0;
  let buildTiming = { buildMs: 0, ragMs: 0, historyTurns: 0, historyLimit: 6, promptChars: 0, messages: 0, docsCount: 0, sourcesCount: 0 };

  const workflow = workflows.match(snapshot, text);
  const phrase = (workflow || replyMode === 'detailed') ? null : phraseHit(hub, text);
  if (workflow) {
    const r = await workflows.run(hub, sn, workflow, text, opts.personKey || '');
    reply = r.reply;
    error = r.error || '';
    toolRuns = r.toolRuns || [];
    sources = r.sources || [];
    ragMode = r.ragMode || 'workflow';
    workflowCode = r.workflow;
    model = `workflow:${r.workflow}`;
    ttftMs = 0;
    reply = guardActionVision(reply, toolRuns);
    if (reply) reply = sendWholeReply(reply);
  } else if (phrase) {
    reply = phrase.reply;
    model = 'phrase_library';
    ragMode = 'phrase';
    reply = guardActionVision(reply, toolRuns);
    if (reply) reply = sendWholeReply(reply);
  } else {
    const built = await buildMessages(hub, sn, text, Object.assign({}, opts, { modeInfo: intent }));
    buildTiming = built.timing || buildTiming;
    sources = built.sources;
    ragMode = built.ragMode;
    let tools = skills.toTools(snapshot, sn);
    if (sources.length > 0) {
      // 本轮已注入知识资料，避免模型重复调用 policy_lookup 造成额外一轮 LLM/检索延迟
      tools = tools.filter((t) => !(t && t.function && t.function.name === 'policy_lookup'));
    }
    const loopOpts = Object.assign({}, opts, {
      input: text, onSentence: sendSentence, onDelta: undefined,
      detailedMode: replyMode === 'detailed', bufferOnly: actionTurn || visionTurn,
    });
    const result = await toolLoop(hub, sn, built.messages, tools, started, loopOpts);
    reply = guardActionVision(result.content, result.toolRuns || []);
    toolRuns = result.toolRuns;
    provider = result.provider;
    failover = result.failover;
    ttftMs = result.ttftMs;
    error = result.error || '';
    toolRounds = (result.timing && result.timing.toolRounds) || 0;
    llmCalls = (result.timing && result.timing.llmCalls) || 0;
    llmMs = (result.timing && result.timing.llmMs) || 0;
    skillMs = (result.timing && result.timing.skillMs) || 0;
    model = provider || config.get().providers.llm.model;
    if (!reply) {
      reply = '抱歉，我这边暂时没答上来，建议您稍后再问一次，或联系服务站工作人员。';
      error = error || 'empty reply';
    }
    if (reply) {
      if (streamedSentences === 0 || !guard.text()) reply = sendWholeReply(reply);
      else reply = guard.text();
    }
  }

  let audio = null;
  if (opts.speak !== false && reply) {
    try {
      audio = await speakWith(hub, sn, cfg, reply, { detailed: replyMode === 'detailed' });
      failover = Math.max(failover, audio.failover || 0);
    } catch (e) {
      log.warn(`turn ${sn} 语音合成/播放失败: ${e.message}`);
      error = error ? `${error}; TTS: ${e.message}` : `TTS: ${e.message}`;
    }
  }

  const totalMs = Date.now() - started;
  const timing = {
    ttftMs: ttftMs || 0,
    firstSentenceMs: firstSentenceAt ? firstSentenceAt - started : 0,
    totalMs,
    toolRounds,
    provider: provider || '',
    model: model || '',
    llmCalls,
    llmMs,
    skillMs,
    ragMs: buildTiming.ragMs || 0,
    buildMs: buildTiming.buildMs || 0,
    promptChars: buildTiming.promptChars || 0,
    historyTurns: buildTiming.historyTurns || 0,
    historyLimit: buildTiming.historyLimit || 6,
    messages: buildTiming.messages || 0,
    docsCount: buildTiming.docsCount || 0,
    sourcesCount: sources.length,
    streamedSentences,
    streamedChars,
    mode: replyMode,
    detailed: replyMode === 'detailed',
    concise: replyMode === 'concise',
    route: workflow ? 'workflow' : phrase ? 'phrase' : 'llm',
    intentReason: intent.reason,
    conciseGuard: guard.stats(),
  };

  return {
    reply,
    sources,
    model,
    provider,
    failover,
    workflow: workflowCode,
    tools: toolRuns,
    ragMode,
    error: error || '',
    spoken: !!(audio && audio.spoken),
    speakDenied: !!(audio && audio.speakDenied),
    speakHolder: audio ? audio.speakHolder || '' : '',
    audioUrl: audio ? audio.audioUrl : '',
    ttsProvider: audio ? audio.provider : '',
    timing,
    metrics: {
      ttftMs: timing.ttftMs,
      firstSentenceMs: timing.firstSentenceMs,
      totalMs,
      toolRounds: timing.toolRounds,
      ttsMs: audio ? audio.latencyMs : 0,
    },
  };
}

async function speak(hub, sn, text, opts = {}) {
  const cfg = deviceCfg(hub, sn);
  const r = await speakWith(hub, sn, cfg, text, opts);
  return { ok: true, ...r };
}

module.exports = {
  runTurn, speak, sanitizeForSpeech, deviceCfg, classifyConsultationMode,
  isRealActionRequest, enforceActionHonesty,
  isVisionRequest, enforceVisionHonesty,
};
