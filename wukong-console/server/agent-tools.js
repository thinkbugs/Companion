'use strict';

const db = require('./db');
const hub = require('./hub-client');
const performance = require('./performance');
const weather = require('./weather');
const jobVision = require('./job-vision');
const { parseJson, now } = require('./util');

const MOTION_MIN_BATTERY = 20;
const STOP_TOOLS = ['stop_motion', 'stop_music', 'stop_all'];
const ALL_TOOLS = ['list_skills', 'get_weather', 'get_station_info', 'see', 'find', 'move', 'stop_motion', 'play_action', 'play_performance', 'play_music', 'stop_music', 'stop_all'];
const PROGRAM_HINTS = [
  [/全式|全套|完整.*军体拳/, 'jq_full_sequence'],
  [/跳.*舞|舞蹈|mini.?dance/i, 'mini_dance'],
  [/军体拳|打.*拳|拳法/i, 'jq_showcase'],
  [/敬礼|军礼/i, 'group_salute'],
  [/迎宾|欢迎光临/i, 'welcome_salute'],
  [/招聘.*暖场|暖场/i, 'job_fair_warmup'],
  [/音乐时光|老歌/i, 'old_song_time'],
];
const ACTION_HINTS = [
  [/敬礼|军礼/, 'cer_salute'],
  [/挥手|招手/, 'cer_wave'],
  [/抱拳/, 'cer_fist_palm'],
  [/军体拳|打拳/, 'juntaiquan_1'],
];

function textKey(value) {
  return String(value || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
}

function featureFlags(device) {
  const row = db.get(
    `SELECT s.feature_flags FROM bindings b JOIN scenes s ON s.id = b.scene_id
     WHERE b.device_id = ? ORDER BY b.version DESC LIMIT 1`, device.id
  );
  return row ? parseJson(row.feature_flags, {}) : {};
}

function enabledTools(device) {
  const flags = featureFlags(device) || {};
  let enabled;
  if (Array.isArray(flags.tools)) {
    enabled = new Set(flags.tools.map(String).filter((x) => ALL_TOOLS.includes(x)));
  } else {
    enabled = new Set(ALL_TOOLS);
    if (flags.action === false) {
      for (const name of ['move', 'play_action', 'play_performance']) enabled.delete(name);
    }
    if (flags.music === false) {
      for (const name of ['play_music', 'stop_music']) enabled.delete(name);
    }
  }
  for (const name of STOP_TOOLS) enabled.add(name);
  enabled.add('list_skills');
  return enabled;
}

async function liveState(device) {
  try {
    const r = await hub.command(device.sn, 'status', {}, 8000);
    const st = r && r.data && (r.data.status || r.data);
    if (st && (st.online !== undefined || st.battery !== undefined || st.charging !== undefined)) return st;
  } catch { /* fall through */ }
  return db.get('SELECT * FROM device_state WHERE device_id = ?', device.id) || {};
}

function safetyReason(st, minBattery) {
  if (st.online === false) return '机器人当前离线';
  if (st.charging) return '机器人正在充电，请先断开充电线再移动、做动作或开演';
  const battery = st.battery === null || st.battery === undefined ? null : Number(st.battery);
  if (battery !== null && battery < minBattery) return `机器人电量 ${battery}%，低于 ${minBattery}%，请先充电`;
  return '';
}

function activeProgramText(device) {
  const run = performance.activeRun(device.id);
  return run ? `节目《${run.programCode}》正在演出` : '';
}

function audit(device, tool, args, result, extra = {}) {
  const output = String(result || '').slice(0, 500);
  db.audit({
    actorName: 'realtime',
    action: 'agent.tool',
    target: device.sn,
    detail: { tool, args, ok: !/失败|未开始|已取消|正在充电|低于|离线|没有找到|暂不可用|查不到|无法/.test(output), result: output, ...extra },
  });
  console.log(`[agent-tool] ${device.sn} ${tool} ${JSON.stringify(args || {})} -> ${output.slice(0, 160)}`);
}

function actionPacks() {
  return db.all("SELECT * FROM action_packs WHERE status = 'published' ORDER BY category, sort_order, id").map((a) => ({
    kind: 'action',
    code: String(a.source_type === 'robot_builtin' ? (a.action_id || a.name) : (a.name || a.action_id)),
    name: String(a.display_name || a.name || a.action_id || ''),
    aliases: parseJson(a.aliases, []).map(String),
    category: a.category || '',
    custom: a.source_type !== 'robot_builtin' || /^(jq_|cer_)/.test(String(a.name || '')),
    sourceType: a.source_type || '',
  })).filter((a) => a.code);
}

function exactActionCandidates(query, kind) {
  const key = textKey(query);
  if (!key) return [];
  const out = [];
  if (!kind || kind === 'action') {
    for (const a of actionPacks()) {
      const fields = [a.code, a.name, ...a.aliases].map(textKey);
      if (fields.some((x) => x && (x === key || x.includes(key) || key.includes(x)))) out.push(a);
    }
  }
  if (!kind || kind === 'expression' || kind === 'behavior') {
    for (const row of db.all("SELECT kind, external_id, name FROM catalog_items WHERE executable = 1 AND kind IN ('expression','behavior')")) {
      if (kind && row.kind !== kind) continue;
      const fields = [row.external_id, row.name].map(textKey);
      if (fields.some((x) => x === key || x.includes(key) || key.includes(x))) {
        out.push({ kind: row.kind, code: String(row.external_id), name: String(row.name || row.external_id), aliases: [], custom: false, sourceType: 'companion' });
      }
    }
  }
  return out;
}

function matchAction(query, kind) {
  const key = textKey(query);
  if (!key) return [];
  const direct = exactActionCandidates(query, kind);
  if (direct.length) return direct;
  for (const [re, code] of ACTION_HINTS) {
    if (re.test(String(query))) {
      const hit = actionPacks().find((a) => a.code === code);
      if (hit) return [hit];
    }
  }
  return [];
}

function matchPrograms(query) {
  const q = String(query || '').trim();
  const key = textKey(q);
  const programs = performance.listPrograms({ status: 'published' });
  if (!key) return [];
  let hits = programs.filter((p) => textKey(p.code) === key || textKey(p.name) === key);
  if (!hits.length) {
    for (const [re, code] of PROGRAM_HINTS) {
      if (re.test(q)) {
        const hit = programs.find((p) => p.code === code);
        if (hit) return [hit];
      }
    }
    hits = programs.filter((p) => {
      const fields = [p.name, p.code, p.subtitle, p.category, ...(p.tags || [])].map(textKey);
      return fields.some((x) => x && (x.includes(key) || key.includes(x)));
    });
  }
  return hits;
}

function musicRows() {
  return db.all("SELECT id, title, file_name, robot_file_name FROM music_tracks WHERE status = 'published' ORDER BY sort_order, id");
}

function matchMusic(query) {
  const key = textKey(query);
  if (!key) return [];
  return musicRows().filter((m) => {
    const fields = [m.title, m.file_name, m.robot_file_name].map(textKey);
    return fields.some((x) => x && (x === key || x.includes(key) || key.includes(x)));
  });
}

function commandFailed(r) {
  if (!r) return '设备无响应';
  const data = r.data || {};
  if (r.ok === false || data.ok === false) {
    return String(data.error || data.detail || data.message || r.error || `设备返回失败（HTTP ${r.status || 200}）`).slice(0, 200);
  }
  return '';
}

function formatProgram(p) {
  return `${p.name}（${p.code}，约${Math.round((Number(p.durationMs) || 0) / 1000)}秒，需≥${p.minBattery}%${p.needSpace >= 2 ? '，需确认空间' : ''}）`;
}

function listText(items, empty) {
  return items.length ? items.join('；').slice(0, 1200) : empty;
}

function buildRealtimeTools(device) {
  const enabled = enabledTools(device);
  const tools = [];
  const map = new Map();
  const add = (name, description, parameters, fn) => {
    if (!enabled.has(name)) return;
    tools.push({ type: 'function', function: { name, description, parameters } });
    map.set(name, async (args) => {
      const started = Date.now();
      let result;
      try { result = await fn(args || {}); } catch (e) { result = `工具执行失败：${e.message}`; }
      audit(device, name, args || {}, result, { latencyMs: Date.now() - started });
      return String(result || '').slice(0, 1400);
    });
  };

  add('list_skills', '查询当前可执行的节目、动作和音乐，可用 kind=program/action/music/all 与 q 过滤。', {
    type: 'object', properties: {
      kind: { type: 'string', enum: ['program', 'action', 'music', 'all'] },
      q: { type: 'string', description: '名称、编码或关键词' },
      limit: { type: 'integer', description: '最多返回条数，默认 8' },
    },
  }, async (args) => {
    const kind = ['program', 'action', 'music', 'all'].includes(args.kind) ? args.kind : 'all';
    const q = String(args.q || '').trim();
    const limit = clampInt(args.limit, 1, 20, 8);
    const lines = [];
    if ((kind === 'program' || kind === 'all') && enabled.has('play_performance')) {
      const list = q ? matchPrograms(q) : performance.listPrograms({ status: 'published' }).slice(0, 8);
      if (list.length) lines.push('节目：' + list.slice(0, limit).map(formatProgram).join('、'));
    }
    if ((kind === 'action' || kind === 'all') && enabled.has('play_action')) {
      let packs = actionPacks().filter((a) => !q || [a.code, a.name, a.category, ...a.aliases].some((x) => textKey(x).includes(textKey(q))));
      if (!packs.length && q) {
        for (const [re, code] of ACTION_HINTS) {
          if (re.test(q)) {
            const hit = actionPacks().find((a) => a.code === code);
            if (hit) { packs = [hit]; break; }
          }
        }
      }
      if (packs.length) lines.push('动作：' + packs.slice(0, limit).map((a) => `${a.name}（${a.code}）`).join('、'));
    }
    if ((kind === 'music' || kind === 'all') && enabled.has('play_music')) {
      const list = musicRows().filter((m) => !q || textKey(m.title).includes(textKey(q)));
      if (list.length) lines.push('音乐：' + list.slice(0, limit).map((m) => m.title).join('、'));
    }
    return listText(lines, q ? `没有找到“${q}”对应的可执行项。` : '当前没有可执行节目、动作或音乐。');
  });

  add('get_weather', '查询服务站所在城市的真实天气（今天或明天），包含温度、天气、风速和降水概率。', {
    type: 'object', properties: {
      date: { type: 'string', enum: ['today', 'tomorrow'], description: 'today 今天，tomorrow 明天' },
    },
  }, async (args) => {
    const date = args.date === 'tomorrow' ? 'tomorrow' : 'today';
    const out = await weather.getForDevice(device, '', { date });
    if (!out.ok) {
      const code = out.code || 'weather_unavailable';
      const reason = code === 'org_city_missing'
        ? '服务站尚未配置所在城市，请在后台机构管理的“区域”字段补充'
        : (out.error || '天气服务暂不可用');
      return `天气服务暂不可用（${code}：${reason}），我暂时查不到实时天气。您可以先看看手机天气，或者我帮您联系服务站确认。`;
    }
    const updated = out.updatedAt
      ? new Date(out.updatedAt).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, hour: '2-digit', minute: '2-digit' })
      : '';
    return `${out.text}${updated ? `（${out.stale ? '缓存数据，' : ''}更新于${updated}）` : ''}`;
  });

  add('get_station_info', '查询服务站的工作时间、地址和联系电话，回答几点开门、在哪里等问题。', {
    type: 'object', properties: {},
  }, async () => {
    const skill = db.get("SELECT config FROM skills WHERE code = 'service_hours' AND enabled = 1");
    const cfg = parseJson(skill && skill.config, {});
    const org = device.org_id ? db.get('SELECT * FROM orgs WHERE id = ?', device.org_id) : null;
    const parts = [];
    if (cfg.text) parts.push(String(cfg.text));
    if (cfg.address && !String(cfg.text || '').includes(String(cfg.address))) parts.push(`地址：${cfg.address}`);
    if (org && org.contact_phone) parts.push(`联系电话：${org.contact_phone}`);
    if (!parts.length) {
      return `服务时间暂未配置，请以服务站现场公告或工作人员通知为准，我可以帮您转人工确认。`;
    }
    return parts.join('；').slice(0, 500);
  });

  add('see', '看机器人摄像头当前画面，用 YOLO 识别常见物体并返回标签、置信度、方位角和红外距离；用户问“你看到什么/前面有什么/看看这是什么/识别一下/帮我看看前面”时必须调用，只依据返回结果回答。', {
    type: 'object', properties: {
      labels: { type: 'array', items: { type: 'string' }, description: '可选：限定标签列表' },
      conf: { type: 'number', description: '可选：置信度 0.05-0.95' },
    },
  }, async (args) => {
    const out = await jobVision.seeForChat(device, { labels: args.labels, conf: args.conf, max: 12 }, { dbi: db, sessionId: `realtime:${device.id}` });
    return out.text;
  });

  add('find', '查看当前画面里有没有指定物体（如 person、键盘、杯子、手机、电视）；用户问“前面有没有X/能看见X吗/找一下X”时必须调用。COCO 80 类之外的物体（如手机支架）会返回不支持，不得编造看见或看不见。', {
    type: 'object', properties: {
      target: { type: 'string', description: '目标物体，如 键盘、杯子、手机、person' },
    }, required: ['target'],
  }, async (args) => {
    const target = String(args.target || args.label || '').trim();
    if (!target) return '请说明要查找的物体名称。';
    const out = await jobVision.seeForChat(device, { label: target, max: 12 }, { dbi: db, sessionId: `realtime:${device.id}` });
    return out.text;
  });

  add('move', '让机器人向前/后/左/右移动指定步数（1–10；用户说走过来/走到前面/往前走两步/到我跟前来时必须调用）；充电中、低电、姿态预检失败、前方障碍过近或离线会拒绝；仅按步移动+红外避障，不承诺精确导航到某个物体旁。', {
    type: 'object', properties: {
      direction: { type: 'string', enum: ['forward', 'backward', 'left', 'right'] },
      steps: { type: 'integer', minimum: 1, maximum: 10 },
    }, required: ['direction'],
  }, async (args) => {
    const raw = String(args.direction || '');
    const direction = /前|forward/i.test(raw) ? 'forward' : /后|back/i.test(raw) ? 'backward' : /左|left/i.test(raw) ? 'left' : /右|right/i.test(raw) ? 'right' : '';
    if (!direction) return '请说明移动方向：向前、向后、向左或向右。';
    const steps = clampInt(args.steps, 1, 10, 2);
    const st = await liveState(device);
    const blocked = safetyReason(st, MOTION_MIN_BATTERY);
    if (blocked) return blocked + '。';
    const busy = activeProgramText(device);
    if (busy) return `${busy}，请先停止节目再移动。`;
    const r = await hub.command(device.sn, 'move', { dir: direction, step: steps }, 15000);
    const err = commandFailed(r);
    if (err) return `移动没有执行：${err}。`;
    const label = { forward: '向前', backward: '向后', left: '向左', right: '向右' }[direction];
    return `已执行${label} ${steps} 步。`;
  });

  add('play_action', '执行单个动作、表情或行为，如敬礼、挥手；完整节目请用 play_performance。', {
    type: 'object', properties: {
      name: { type: 'string', description: '动作名称或编码，例如 军礼、挥手、cer_salute' },
      kind: { type: 'string', enum: ['action', 'expression', 'behavior'] },
    }, required: ['name'],
  }, async (args) => {
    const query = String(args.name || args.code || '').trim();
    if (!query) return '请说明要执行的动作。';
    const hits = matchAction(query, args.kind);
    if (!hits.length) return `没有找到动作“${query}”，可以先调用 list_skills 查询。`;
    if (hits.length > 1) {
      const names = hits.slice(0, 3).map((a) => `${a.name}（${a.code}）`).join('、');
      return `找到多个动作：${names}，请确认要执行哪一个。`;
    }
    const item = hits[0];
    const st = await liveState(device);
    const blocked = safetyReason(st, MOTION_MIN_BATTERY);
    if (blocked) return blocked + '。';
    const busy = activeProgramText(device);
    if (busy) return `${busy}，请先停止节目再执行单个动作。`;
    const type = item.kind === 'expression' ? 'expression' : item.kind === 'behavior' ? 'behavior' : (item.custom ? 'custom-action' : 'action');
    const r = await hub.command(device.sn, type, { name: item.code }, type === 'expression' ? 15000 : 60000);
    const err = commandFailed(r);
    if (err) return `「${item.name}」没有执行：${err}。`;
    return `已执行「${item.name}」。`;
  });

  add('play_performance', '播放完整节目/舞蹈/军体拳等；会校验发布状态、充电、电量和空间。', {
    type: 'object', properties: {
      code: { type: 'string', description: '节目编码或名称' },
      title: { type: 'string', description: '节目名称' },
      confirmed: { type: 'boolean', description: '仅当用户已确认周围空间足够时设为 true' },
    },
  }, async (args) => {
    const query = String(args.code || args.title || args.query || args.name || '').trim();
    if (!query) {
      const names = performance.listPrograms({ status: 'published' }).slice(0, 6).map(formatProgram).join('、');
      return `请确认要演哪个节目：${names}。`;
    }
    const hits = matchPrograms(query);
    if (!hits.length) return `没有找到节目“${query}”，可以先调用 list_skills 查询。`;
    if (hits.length > 1) {
      const names = hits.slice(0, 3).map(formatProgram).join('、');
      return `找到多个节目：${names}，请确认要演哪一个。`;
    }
    const program = hits[0];
    const st = await liveState(device);
    const blocked = safetyReason(st, Math.max(0, Number(program.minBattery) || 0));
    if (blocked) return `节目《${program.name}》未开始：${blocked}。`;
    const busy = activeProgramText(device);
    if (busy) return `${busy}，请先停止再开始新节目。`;
    if (Number(program.needSpace) >= 2 && !args.confirmed) {
      return `节目《${program.name}》需要约 2 米空间，请确认周围没人、没有障碍物；确认后我再开始。`;
    }
    const out = performance.start(program, device, { name: '实时语音' }, { triggerSource: 'realtime' });
    if (out.error) {
      const body = out.error.body || {};
      return `节目《${program.name}》未开始：${body.error || '当前条件不满足'}。`;
    }
    const seconds = Math.max(1, Math.round((Number(program.durationMs) || 0) / 1000));
    audit(device, 'performance.run', { code: program.code, runId: out.run && out.run.id }, 'started', { runId: out.run && out.run.id });
    return `已开始《${program.name}》，预计约 ${seconds} 秒，可在小程序看到演出状态。`;
  });

  add('play_music', '按歌名播放机器人音乐库中的歌曲。', {
    type: 'object', properties: { title: { type: 'string', description: '歌曲名称' } }, required: ['title'],
  }, async (args) => {
    const query = String(args.title || args.name || '').trim();
    if (!query) {
      const names = musicRows().map((m) => m.title).join('、');
      return `请说明要听哪首歌；可选：${names}。`;
    }
    const hits = matchMusic(query);
    if (!hits.length) {
      const names = musicRows().slice(0, 5).map((m) => m.title).join('、');
      return `没有找到《${query}》的机器人文件；可选：${names}。`;
    }
    if (hits.length > 1) return `找到多首歌：${hits.slice(0, 4).map((m) => m.title).join('、')}，请确认歌名。`;
    const track = hits[0];
    const busy = activeProgramText(device);
    if (busy) return `${busy}，请先停止节目再点歌。`;
    const r = await hub.command(device.sn, 'music-play-title', { title: track.title }, 12000);
    const err = commandFailed(r);
    if (err) return `《${track.title}》没有播放：${err}。`;
    return `正在播放《${track.title}》。`;
  });

  add('stop_music', '停止正在播放的音乐。', { type: 'object', properties: {} }, async () => {
    const r = await hub.command(device.sn, 'music-stop', {}, 8000);
    const err = commandFailed(r);
    return err ? `停止音乐失败：${err}。` : '已停止音乐。';
  });

  add('stop_motion', '立即停止当前移动、动作或节目。', { type: 'object', properties: {} }, async () => {
    const run = performance.activeRun(device.id);
    if (run) performance.stop(device);
    const r = await hub.command(device.sn, 'stop-motion', {}, 8000);
    const err = commandFailed(r);
    return err ? `停止动作失败：${err}。` : '已停止当前动作和节目。';
  });

  add('stop_all', '立即停止当前动作、节目、音乐和播报。', { type: 'object', properties: {} }, async () => {
    const run = performance.activeRun(device.id);
    if (run) performance.stop(device);
    await Promise.allSettled([
      hub.command(device.sn, 'stop-motion', {}, 8000),
      hub.command(device.sn, 'music-stop', {}, 8000),
      hub.command(device.sn, 'stop', {}, 8000),
    ]);
    return '已停止动作、节目、音乐和播报。';
  });

  return { tools, map };
}

function compactSummary(device) {
  const enabled = enabledTools(device);
  const lines = [];
  if (enabled.has('play_performance')) {
    const programs = performance.listPrograms({ status: 'published' }).slice(0, 10);
    const names = programs.map((p) => `${p.name}(${p.code})`).join('、');
    if (names) lines.push(`可演节目：${names}…（完整节目请用 play_performance）`);
  }
  if (enabled.has('play_action')) {
    lines.push('单个动作：敬礼、挥手、抱拳等用 play_action；移动用 move');
  }
  if (enabled.has('play_music')) {
    const music = musicRows().slice(0, 6).map((m) => m.title).join('、');
    if (music) lines.push(`可点歌曲：${music}`);
  }
  if (enabled.has('get_weather')) lines.push('天气用 get_weather，服务站时间/地址用 get_station_info');
  if (enabled.has('see') || enabled.has('find')) lines.push('看画面/前面有什么用 see，找某物有没有用 find；只依据检测结果和红外距离回答，COCO 80 类之外的手机支架等不支持');
  lines.push('充电中或电量低时不要移动、做动作或开演；条件不满足就如实说明原因');
  return lines.join('；').slice(0, 900);
}

module.exports = { buildRealtimeTools, compactSummary, enabledTools };
