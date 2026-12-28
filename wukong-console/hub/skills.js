'use strict';

const config = require('./config');
const log = require('./logger');

function defs(snapshot) {
  return Array.isArray(snapshot && snapshot.skills) ? snapshot.skills : [];
}

function allowedCodes(snapshot, sn) {
  if (!sn) return null;
  const avail = snapshot && snapshot.skillAvailability && snapshot.skillAvailability[String(sn)];
  if (!avail || !Array.isArray(avail.enabled)) return null;
  return new Set(avail.enabled);
}

function defsFor(snapshot, sn) {
  const list = defs(snapshot);
  const set = allowedCodes(snapshot, sn);
  return set ? list.filter((s) => set.has(s.code)) : list;
}

function byCode(snapshot, code, sn) {
  return defsFor(snapshot, sn).find((s) => s.code === code) || null;
}

function toTools(snapshot, sn) {
  return defsFor(snapshot, sn)
    .filter((s) => s.expose)
    .map((s) => ({
      type: 'function',
      function: {
        name: s.code,
        description: s.description || s.name || s.code,
        parameters: s.inputSchema && s.inputSchema.type ? s.inputSchema : { type: 'object', properties: {} },
      },
    }));
}

function renderTemplate(template, ctx) {
  return String(template || '').replace(/\{\{\s*([^}]+)\s*\}\}/g, (m, path) => {
    const parts = String(path).trim().split('.');
    let value = ctx;
    for (const part of parts) {
      if (value === null || value === undefined) return '';
      value = value[part];
    }
    if (value === null || value === undefined) return '';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  });
}

function hostAllowed(urlString) {
  let url;
  try { url = new URL(urlString); } catch { return false; }
  if (!['http:', 'https:'].includes(url.protocol)) return false;
  const allow = (config.get().skills && config.get().skills.allowHosts) || [];
  return allow.includes(url.hostname);
}

function ticket(prefix) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}`;
}

function includesAny(text, list) {
  const s = String(text || '').toLowerCase();
  return (list || []).some((w) => String(w || '').toLowerCase() && s.includes(String(w).toLowerCase()));
}

function matchRoute(routes, text) {
  for (const r of routes || []) {
    const words = String(r.keyword || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (includesAny(text, words)) return r;
  }
  return null;
}

async function runBuiltin(hub, sn, def, args, ctx) {
  const cfg = def.config || {};
  const a = args || {};
  const inputText = String((ctx && ctx.input) || '');
  if (def.code === 'get_weather') {
    const c = config.get();
    const base = String(c.adminUrl || '').replace(/\/+$/, '');
    if (!base) return { ok: false, code: 'weather_unavailable', error: '后台地址未配置，无法查询天气' };
    const date = String(a.date || '').toLowerCase() === 'tomorrow' ? 'tomorrow' : 'today';
    let res;
    try {
      res = await fetch(`${base}/api/internal/weather`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-hub-token': c.token || '' },
        body: JSON.stringify({ sn: String(sn || ''), date }),
        signal: AbortSignal.timeout(24000),
      });
    } catch (e) {
      return { ok: false, code: 'weather_unavailable', error: `天气服务请求失败：${e.message}` };
    }
    let d = null;
    try { d = await res.json(); } catch { d = null; }
    if (!d) return { ok: false, code: 'weather_unavailable', error: `天气服务 HTTP ${res.status}` };
    if (res.status !== 200 || d.ok === false) {
      const code = d.code || 'weather_unavailable';
      return { ok: false, code, error: `[${code}] ${d.error || `天气服务 HTTP ${res.status}`}` };
    }
    const updated = d.updatedAt
      ? new Date(d.updatedAt).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, hour: '2-digit', minute: '2-digit' })
      : '';
    const text = `${d.text || ''}${updated ? `（${d.stale ? '缓存数据，' : ''}更新于${updated}）` : ''}`;
    return Object.assign({}, d, { ok: true, text });
  }
  if (def.code === 'service_hours') {
    return { ok: true, text: cfg.text || '服务站工作日 9:00-17:00 受理业务。', address: cfg.address || '' };
  }
  if (def.code === 'welcome_guide') {
    const purpose = String(a.purpose || inputText).slice(0, 100);
    const route = matchRoute(cfg.routes, purpose);
    return {
      ok: true,
      text: route ? `好的，${purpose}请到${route.window}。` : (cfg.fallback || '我先帮您登记，再请值班同事带您过去。'),
      window: route ? route.window : '', tip: route ? route.tip : '', purpose,
    };
  }
  if (def.code === 'location_guide') {
    const place = String(a.place || inputText).slice(0, 100);
    const found = (cfg.places || []).find((x) => {
      const words = String(x.name || '').split(',').map((s) => s.trim()).filter(Boolean);
      return includesAny(place, words);
    });
    if (!found) return { ok: true, text: '这个位置我还没记全，我帮您叫值班同事带路。', found: false };
    return { ok: true, text: `${found.name.split(',')[0]}在${found.location}。${found.hint || ''}`, location: found.location, hint: found.hint || '', found: true };
  }
  if (def.code === 'queue_ticket') {
    const matter = String(a.matter || inputText).slice(0, 80);
    const entry = Object.entries(cfg.windows || {}).find(([k]) => matter.includes(k));
    const q = ticket('Q');
    return {
      ok: true, ticket: q, matter, window: entry ? entry[1] : '综合窗口',
      estimateMin: Number(cfg.avgWaitMin) || 15,
      text: `已为您取号 ${q}，请到${entry ? entry[1] : '综合窗口'}等候，预计 ${Number(cfg.avgWaitMin) || 15} 分钟。`,
    };
  }
  if (def.code === 'appointment_book' || def.code === 'training_signup' || def.code === 'event_signup') {
    const label = def.code === 'appointment_book' ? '预约' : def.code === 'training_signup' ? '培训报名' : '活动报名';
    const topic = String(a.matter || a.course || a.event || inputText).slice(0, 200);
    const t = ticket(def.code === 'appointment_book' ? 'A' : 'R');
    hub.ingest({
      leads: [{
        deviceSn: sn, personKey: (ctx && ctx.personKey) || '', ticket: t,
        name: String(a.name || '').slice(0, 60),
        phone: a.consented ? String(a.phone || '').slice(0, 30) : '',
        topic: `${label}：${topic}${a.date ? ` ${a.date}` : ''}${a.time ? ` ${a.time}` : ''}`,
        intent: 2, consented: !!a.consented, source: 'device',
        notes: `设备技能 ${def.code}；原始输入：${inputText.slice(0, 120)}`,
      }],
    });
    return { ok: true, ticket: t, topic, message: `已登记${label}，编号 ${t}，工作人员会尽快联系您。` };
  }
  if (def.code === 'policy_lookup') {
    const kb = require('./kb');
    const query = String(a.query || inputText).slice(0, 300);
    if (!query) return { ok: false, error: 'query 不能为空' };
    const docs = ((hub.getSnapshot() || {}).kb || []).filter((d) => d.status === 'published' && (!d.expiresAt || d.expiresAt >= new Date().toISOString().slice(0, 10)));
    const result = await kb.searchHybrid(docs, query, Math.max(1, Math.min(5, Number(a.topK) || Number(cfg.topK) || 3)), { embeddingTimeoutMs: (config.get().routing && config.get().routing.embeddingTimeoutMs) !== undefined ? config.get().routing.embeddingTimeoutMs : 800 });
    const hits = (result.hits || []).map((h) => ({
      title: h.title, source_dept: h.source_dept, publish_date: h.publish_date,
      excerpt: String(h.excerpt || h.body || '').slice(0, 220), score: h.score,
    }));
    return { ok: true, text: hits.length ? `找到 ${hits.length} 条相关资料，我说要点，出处也告诉您。` : '资料库没有直接命中，我建议转工作人员确认。', hits, mode: result.mode };
  }
  if (def.code === 'document_checklist') {
    const matter = String(a.matter || inputText).slice(0, 80);
    const key = Object.keys(cfg.checklists || {}).find((k) => matter.includes(k));
    const items = (key ? cfg.checklists[key] : cfg.fallback) || [];
    return { ok: true, matter, items, disclaimer: cfg.disclaimer || '', text: `办理${matter}一般需要：${items.join('、')}。${cfg.disclaimer || ''}` };
  }
  if (def.code === 'eligibility_check') {
    const item = String(a.item || inputText).slice(0, 100);
    const reasons = [];
    if (a.hukou) reasons.push(`户籍/常住情况：${a.hukou}`);
    if (a.veteranType) reasons.push(`退役身份：${a.veteranType}`);
    if (a.notes) reasons.push(`补充：${String(a.notes).slice(0, 120)}`);
    return {
      ok: true, item, verdict: 'needs_review', reasons,
      text: `根据您说的情况，${item}需要工作人员做正式审核。我可以先帮您登记，避免白跑。`,
      disclaimer: cfg.disclaimer || '初筛结果仅供参考，最终以退役军人事务部门审核为准。',
    };
  }
  if (def.code === 'progress_query') {
    const t = ticket('H');
    const ref = String(a.ticket || '').slice(0, 80);
    hub.ingest({ handoffs: [{
      deviceSn: sn, personKey: (ctx && ctx.personKey) || '', ticket: t, reason: '办理进度查询',
      summary: `查询编号：${ref}；事项：${String(a.matter || '').slice(0, 80)}；原始输入：${inputText.slice(0, 100)}`,
    }] });
    return { ok: true, ticket: t, reference: ref, text: `我帮您登记查询，工单号 ${t}。工作人员查到后会联系您。` };
  }
  if (def.code === 'job_match') {
    const city = String(a.city || '').slice(0, 30);
    const skills = String(a.skills || inputText).toLowerCase();
    const scored = (cfg.jobs || []).map((job) => {
      let score = 0;
      if (!city || String(job.city || '').includes(city)) score += 2;
      for (const w of String(job.skills || '').split(',').map((x) => x.trim()).filter(Boolean)) {
        if (skills.includes(w.toLowerCase())) score += 2;
      }
      return { ...job, score };
    }).sort((x, y) => y.score - x.score).slice(0, 3);
    return { ok: true, jobs: scored, text: scored.length ? `我给您挑了 ${scored.length} 个较匹配的岗位：${scored.map((j) => j.title).join('、')}。` : '岗位库暂时没有合适匹配，我帮您登记求职意向。' };
  }
  if (def.code === 'startup_consult') {
    return { ok: true, points: cfg.points || [], text: `创业这块可以先看 ${(cfg.points || []).length} 个方向，具体额度以当地最新政策为准。`, suggest: '需要的话我帮您预约创业导师。' };
  }
  if (def.code === 'medication_reminder') {
    const time = String(a.time || '').slice(0, 10);
    const text = String(a.text || inputText).slice(0, 80);
    if (!time || !text) return { ok: false, error: 'time 与 text 必填' };
    const r = await hub.command(sn, 'reminder-add', { at: time, text, repeat: String(a.repeat || 'daily') });
    return { ok: r.ok !== false, time, text, repeat: String(a.repeat || 'daily'), result: r };
  }
  if (def.code === 'health_alert') {
    const symptom = String(a.symptom || inputText).slice(0, 100);
    const severity = ['low', 'medium', 'high'].includes(a.severity) ? a.severity : 'high';
    hub.ingest({ alerts: [{ sn, type: 'health_alert', severity, message: `健康异常：${symptom}`, payload: { symptom, notes: String(a.notes || '').slice(0, 200) } }] });
    return { ok: true, symptom, severity, text: '我已经把情况发给家属和服务站。如果现在头晕、胸闷或摔倒，请先坐下并拨打 120。' };
  }
  if (def.code === 'emergency_guide') {
    const emergency = String(a.emergency || inputText).slice(0, 120);
    hub.ingest({
      alerts: [{ sn, type: 'emergency', severity: 'high', message: `紧急求助：${emergency}`, payload: { emergency, location: String(a.location || '') } }],
      handoffs: [{ deviceSn: sn, personKey: (ctx && ctx.personKey) || '', ticket: ticket('E'), reason: '紧急求助', summary: `${emergency}；位置：${String(a.location || '未知')}` }],
    });
    return { ok: true, emergency, text: cfg.text || '情况紧急请立即拨打 120，并联系家属。', hotline: '120' };
  }
  if (def.code === 'anti_fraud_check') {
    const text = String(a.text || inputText).slice(0, 500);
    const hits = (cfg.highKeywords || []).filter((w) => text.includes(w));
    const risk = hits.length >= 2 ? 'high' : hits.length ? 'medium' : 'low';
    if (risk === 'high') hub.ingest({ alerts: [{ sn, type: 'fraud_risk', severity: 'high', message: `疑似诈骗话术：${hits.join('、')}`, payload: { text: text.slice(0, 300), hits } }] });
    return { ok: true, risk, hits, text: risk === 'low' ? '这句话里暂时没发现典型诈骗关键词，但只要涉及转账、验证码、共享屏幕，都先停下来。' : cfg.advice || '不要转账、不要给验证码、不要共享屏幕；挂断后联系家属或拨打 96110。' };
  }
  if (def.code === 'event_brief') {
    const keyword = String(a.keyword || inputText).slice(0, 60);
    const events = (cfg.events || []).filter((e) => !keyword || `${e.name}${e.detail}`.includes(keyword));
    const list = events.length ? events : cfg.events || [];
    return { ok: true, events: list, text: list.length ? list.map((e) => `${e.name}：${e.time}，${e.place}`).join('；') : '近期活动我这边还没更新。' };
  }
  if (def.code === 'staff_notify' || def.code === 'handoff_staff') {
    const reason = String(a.reason || (def.code === 'staff_notify' ? '现场通知' : '用户要求转人工')).slice(0, 200);
    const urgency = ['low', 'medium', 'high'].includes(a.urgency) ? a.urgency : 'medium';
    const t = ticket('H');
    hub.ingest({
      handoffs: [{
        deviceSn: sn, personKey: (ctx && ctx.personKey) || '', reason: `${urgency === 'high' ? '【紧急】' : ''}${reason}`, ticket: t,
        summary: `${String(a.summary || '').slice(0, 200)}；用户：${inputText.slice(0, 120)}`,
      }],
    });
    return { ok: true, ticket: t, status: 'pending', reason, urgency };
  }
  if (def.code === 'create_lead') {
    const t = ticket('L');
    const consented = !!a.consented;
    const intentText = String(a.intent || 'medium').toLowerCase();
    const intent = intentText === 'high' ? 3 : intentText === 'low' ? 1 : 2;
    hub.ingest({
      leads: [{
        deviceSn: sn, personKey: (ctx && ctx.personKey) || '', ticket: t,
        name: String(a.name || '').slice(0, 60),
        phone: consented ? String(a.phone || '').slice(0, 30) : '',
        topic: String(a.topic || inputText).slice(0, 200),
        intent, consented, source: 'device', notes: inputText || '',
      }],
    });
    return { ok: true, ticket: t, consented, intent };
  }
  if (def.code === 'move') {
    const rawDir = String(a.direction || a.dir || a.action || '').trim().toLowerCase();
    const dirMap = {
      forward: 'forward', front: 'forward', 前: 'forward', 向前: 'forward', 往前走: 'forward',
      walk_forward: 'forward', move_forward: 'forward',
      backward: 'backward', back: 'backward', 后: 'backward', 向后: 'backward',
      walk_backward: 'backward', move_backward: 'backward',
      left: 'left', 左: 'left', 向左: 'left', walk_left: 'left', move_left: 'left',
      right: 'right', 右: 'right', 向右: 'right', walk_right: 'right', move_right: 'right',
    };
    const direction = dirMap[rawDir] || dirMap[rawDir.replace(/\s+/g, '_')] || '';
    if (!direction) {
      return { ok: false, code: 'invalid_direction', error: '请说明移动方向：forward（前）、backward（后）、left（左）、right（右）；也支持 action=walk_forward 等别名' };
    }
    let steps = 2;
    if (a.steps !== undefined && a.steps !== null && a.steps !== '') {
      const n = Number(a.steps);
      if (!Number.isInteger(n) || n < 1 || n > 10) return { ok: false, code: 'invalid_steps', error: 'steps 必须为 1–10 的整数' };
      steps = n;
    }
    const bodyOf = (r) => {
      const d = (r && r.data) || r || {};
      if (d && typeof d === 'object' && d.data && typeof d.data === 'object' && !Array.isArray(d.data)) return d.data;
      return d && typeof d === 'object' ? d : {};
    };
    let health = null;
    try {
      const hr = await hub.command(sn, 'health', {}, 6000);
      if (hr && hr.ok === false) {
        const hc = String(hr.code || '');
        if (/^companion_(offline|timeout|http)$/.test(hc)) {
          return { ok: false, code: 'device_offline', error: `机器人离线或伴侣通道不可达：${hr.error || hc}`, direction, steps };
        }
      } else if (hr && hr.ok !== false) {
        health = bodyOf(hr);
      }
    } catch (e) {
      return { ok: false, code: 'device_offline', error: `无法读取机器人状态：${e.message}`, direction, steps };
    }
    if (health) {
      if (health.charging === true) return { ok: false, code: 'charging', error: '机器人正在充电，请先断开充电线再移动', direction, steps };
      if (health.motionAllowed === false) return { ok: false, code: 'motion_blocked', error: '姿态预检未通过：机器人当前不允许移动，请先站立/复位并清理周围空间', direction, steps };
      const battery = health.battery === null || health.battery === undefined ? null : Number(health.battery);
      if (battery !== null && Number.isFinite(battery) && battery < 20) {
        return { ok: false, code: 'low_battery', error: `机器人电量过低（${battery}%），请先充电到 20% 以上再移动`, direction, steps };
      }
    }
    if (direction === 'forward') {
      try {
        const sr = await hub.command(sn, 'sensor', {}, 6000);
        if (sr && sr.ok !== false) {
          const sb = bodyOf(sr);
          const sensor = sb.sensor && typeof sb.sensor === 'object' ? sb.sensor : sb;
          const rawIr = sensor.irMm !== undefined ? sensor.irMm : sensor.ir;
          const ir = Number(rawIr);
          if (rawIr !== null && rawIr !== undefined && Number.isFinite(ir) && ir > 0 && ir < 400) {
            return { ok: false, code: 'obstacle_too_close', error: `前方障碍过近（约 ${Math.round(ir)}mm），已拒绝前进`, direction, steps };
          }
        }
      } catch { /* sensor best effort */ }
    }
    const r = await hub.command(sn, 'move', { dir: direction, step: steps }, 18000);
    const rd = bodyOf(r);
    const ok = !!(r && r.ok !== false && !(r && r.data && r.data.ok === false) && !(rd && rd.ok === false));
    if (!ok) {
      const err = String((r && (r.error || r.message)) || (rd && (rd.error || rd.message)) || '移动没有执行成功').slice(0, 200);
      return { ok: false, code: (r && r.code) || (rd && rd.code) || 'move_failed', error: err, direction, steps, commandResult: r };
    }
    const label = { forward: '向前', backward: '向后', left: '向左', right: '向右' }[direction];
    return {
      ok: true, moved: true, direction, dir: direction, steps, unit: '步', commandResult: r,
      note: '仅按步移动并配合红外避障，不保证精确到达某个物体旁',
      text: `已执行${label} ${steps} 步（仅按步移动并配合红外避障，不保证精确到达指定物体旁）。`,
    };
  }
  if (def.code === 'action_demo' || def.code === 'expression_demo' || def.code === 'music_demo') {
    const type = def.code === 'action_demo' ? 'action' : def.code === 'expression_demo' ? 'expression' : 'music-play';
    const rawName = String(a.action || a.expression || a.name || cfg.action || cfg.expression || '').slice(0, 80);
    if (!rawName) return { ok: false, error: '缺少演示名称' };
    if (def.code === 'action_demo' && /^(?:walk|move|go|step|走|移动|前行|前进|后退)/i.test(rawName)) {
      return { ok: false, code: 'use_move_skill', error: '走路/移动请调用 move 技能（direction: forward/backward/left/right，steps: 1–10）', result: { ok: false, error: '请使用 move 技能' } };
    }
    const aliases = { '敬礼': 'cer_salute', '军礼': 'cer_salute', '挥手': 'cer_wave', '招手': 'cer_wave', '抱拳': 'cer_fist_palm' };
    const name = def.code === 'action_demo' ? (aliases[rawName] || rawName) : rawName;
    const r = await hub.command(sn, type, { name });
    const ok = !!(r && r.ok !== false);
    const err = ok ? '' : String((r && (r.error || r.message || (r.data && (r.data.error || r.data.message)))) || '设备未执行成功').slice(0, 200);
    return { ok, type, name, result: r, ...(err ? { error: err } : {}) };
  }
  if (def.code === 'see' || def.code === 'find') {
    const c = config.get();
    const base = String(c.adminUrl || '').replace(/\/+$/, '');
    if (!base) return { ok: false, code: 'vision_unavailable', error: '后台地址未配置，无法视觉识别' };
    const body = {
      sn: String(sn || ''),
      tool: def.code,
      query: inputText,
      labels: Array.isArray(a.labels) ? a.labels.filter((x) => typeof x === 'string').slice(0, 64) : undefined,
      conf: a.conf !== undefined && a.conf !== null && Number.isFinite(Number(a.conf)) ? Number(a.conf) : undefined,
      max: a.max !== undefined && a.max !== null ? Number(a.max) : undefined,
    };
    if (def.code === 'find') body.target = String(a.target || a.label || a.query || inputText || '').slice(0, 80);
    let res;
    try {
      res = await fetch(`${base}/api/internal/vision/see`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-hub-token': c.token || '' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(22000),
      });
    } catch (e) {
      return { ok: false, code: 'vision_unavailable', error: `视觉识别服务请求失败：${e.message}`, text: `视觉识别服务请求失败：${e.message}` };
    }
    let d = null;
    try { d = await res.json(); } catch { d = null; }
    if (!d) return { ok: false, code: 'vision_unavailable', error: `视觉识别失败 HTTP ${res.status}`, text: `视觉识别失败 HTTP ${res.status}` };
    if (res.status < 200 || res.status >= 300 || d.ok === false) {
      const err = d.error || `视觉识别失败 HTTP ${res.status}`;
      return { ...d, ok: false, code: d.code || 'vision_unavailable', error: err, text: err };
    }
    return { ...d, ok: true, text: d.text || '' };
  }
  if (def.code === 'mood_checkin') {
    const mood = String(a.mood || inputText).slice(0, 40);
    const key = Object.keys(cfg.replies || {}).find((k) => mood.includes(k));
    const reply = (key ? cfg.replies[key] : cfg.fallback) || '我在呢，您慢慢说。';
    if (a.risk === 'high' || /不想活|轻生|自杀/.test(inputText)) {
      hub.ingest({ handoffs: [{ deviceSn: sn, personKey: (ctx && ctx.personKey) || '', ticket: ticket('H'), reason: '情绪高风险', summary: inputText.slice(0, 300) }] });
      return { ok: true, mood, risk: 'high', text: '我很在意您现在的安全。先别一个人扛着，我帮您联系工作人员和家人，好吗？' };
    }
    return { ok: true, mood, risk: a.risk || 'low', text: reply };
  }
  if (def.code === 'call_contact') {
    const c = config.get();
    const base = String(c.adminUrl || '').replace(/\/+$/, '');
    if (!base) return { ok: false, code: 'telephony_unavailable', error: '后台地址未配置，无法拨号' };
    const name = String(a.name || '').slice(0, 40);
    const number = String(a.number || '').slice(0, 24);
    if (!name && !number) return { ok: false, code: 'bad_request', error: '请提供联系人姓名或电话号码' };
    let res;
    try {
      res = await fetch(`${base}/api/internal/robot-call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-hub-token': c.token || '' },
        body: JSON.stringify({ sn: String(sn || ''), name, number, source: 'voice_skill' }),
        signal: AbortSignal.timeout(18000),
      });
    } catch (e) {
      return { ok: false, code: 'call_unavailable', error: `拨号服务请求失败：${e.message}` };
    }
    let d = null;
    try { d = await res.json(); } catch { d = null; }
    if (!d) return { ok: false, code: 'call_unavailable', error: `拨号服务 HTTP ${res.status}` };
    if (res.status < 200 || res.status >= 300 || d.ok === false) {
      return { ok: false, code: d.code || 'call_failed', error: d.error || d.message || `拨号失败 HTTP ${res.status}`, name: d.name || name, number: d.number || number, matches: d.matches || [] };
    }
    const text = d.message || `正在给${d.name || number}拨打…`;
    return { ...d, ok: true, text };
  }
  return { ok: false, error: `未知内置技能 ${def.code}` };
}

async function runHttp(hub, sn, def, args, ctx) {
  const cfg = def.config || {};
  const url = String(cfg.url || '').trim();
  if (!url) return { ok: false, error: 'HTTP 技能未配置 url' };
  if (!hostAllowed(url)) return { ok: false, error: `目标主机不在允许列表：${url}` };
  const method = String(cfg.method || 'POST').toUpperCase();
  const headers = { 'Content-Type': 'application/json', ...(cfg.headers || {}) };
  let body;
  if (method !== 'GET' && method !== 'HEAD') {
    if (cfg.bodyTemplate) {
      const ctxAll = { ...ctx, input: (ctx && ctx.input) || '', args: args || {} };
      body = renderTemplate(cfg.bodyTemplate, ctxAll);
    } else {
      body = JSON.stringify({ input: args || {}, deviceSn: sn, personKey: (ctx && ctx.personKey) || '' });
    }
  }
  const timeout = Number(cfg.timeoutMs) || ((config.get().skills && config.get().skills.timeoutMs) || 8000);
  const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeout) });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* keep text */ }
  return { ok: res.ok, status: res.status, data };
}

async function runAction(hub, sn, def, args) {
  const cfg = def.config || {};
  const name = String(cfg.name || (args && args.name) || '').trim();
  if (!name) return { ok: false, error: '动作技能未配置 name' };
  const r = await hub.command(sn, cfg.custom ? 'custom-action' : 'action', { name });
  const ok = !!(r && r.ok !== false);
  const err = ok ? '' : String((r && (r.error || r.message || (r.data && (r.data.error || r.data.message)))) || '设备未执行成功').slice(0, 200);
  return { ok, result: r, ...(err ? { error: err } : {}) };
}

async function run(hub, sn, code, args, ctx = {}) {
  const started = Date.now();
  const snapshot = hub.getSnapshot();
  const def = byCode(snapshot, code, sn);
  if (!def) return { ok: false, error: `技能不存在或未启用：${code}`, latencyMs: Date.now() - started };
  try {
    let result;
    if (def.type === 'builtin') result = await runBuiltin(hub, sn, def, args, ctx);
    else if (def.type === 'http') result = await runHttp(hub, sn, def, args, ctx);
    else if (def.type === 'action') result = await runAction(hub, sn, def, args);
    else result = { ok: false, error: `未知技能类型 ${def.type}` };
    return { ...result, code, latencyMs: Date.now() - started };
  } catch (e) {
    log.warn(`技能执行失败 ${code}: ${e.message}`);
    return { ok: false, error: e.message, code, latencyMs: Date.now() - started };
  }
}

module.exports = { defs, allowedCodes, defsFor, byCode, toTools, run, renderTemplate, hostAllowed };
