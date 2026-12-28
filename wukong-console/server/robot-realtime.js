'use strict';

const { WebSocketServer, WebSocket } = require('ws');
const db = require('./db');
const config = require('./config');
const xzConfig = require('./xiaozhi/config');
const apiKeys = require('./api-keys');
const hub = require('./hub-client');
const personaPrompt = require('./persona-prompt');
const peopleMemory = require('./people-memory');
const agentTools = require('./agent-tools');
const providerStatus = require('./provider-status');
const alerts = require('./alerts');
const { now, parseJson } = require('./util');

const PATH_RE = /^\/robot\/v1\/devices\/([^/]+)\/realtime$/;
const MAX_INPUT_BUFFER = 16 * 16000 * 2;
const MAX_SESSION_MS = 30 * 60 * 1000;
const IDLE_MS = 5 * 60 * 1000;
const DEBUG_LEVEL = process.env.RT_DEBUG_LEVEL === '1';

function pcmStats(pcm) {
  let sum = 0;
  let peak = 0;
  const n = Math.floor(pcm.length / 2);
  for (let i = 0; i < n; i++) {
    const v = pcm.readInt16LE(i * 2);
    sum += v * v;
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
  }
  const rms = n ? Math.sqrt(sum / n) / 32768 : 0;
  return { rms, peak };
}

function authFromUpgrade(req, url) {
  const token = url.searchParams.get('token') || '';
  const headers = { ...req.headers };
  if (token && !headers.authorization && !headers['x-api-key']) headers.authorization = `Bearer ${token}`;
  return apiKeys.verify({ headers, socket: req.socket, url: req.url, method: 'GET' });
}

function deviceFor(key, sn) {
  const d = db.get('SELECT * FROM devices WHERE sn = ? AND deleted = 0', sn);
  if (!d || !apiKeys.canAccessDevice(key, d)) return null;
  return d;
}

function latestBinding(deviceId) {
  return db.get(
    `SELECT b.*, p.name AS persona_name, p.system_prompt, p.profile, p.tts_voice, p.realtime_voice, p.speech_rate, p.volume,
            s.code AS scene_code, s.name AS scene_name, s.feature_flags
     FROM bindings b JOIN personas p ON p.id = b.persona_id JOIN scenes s ON s.id = b.scene_id
     WHERE b.device_id = ? ORDER BY b.version DESC LIMIT 1`, deviceId
  );
}

function buildInstructions(device, personContext = '') {
  const b = latestBinding(device.id);
  const persona = b
    ? personaPrompt.buildPersonaPrompt({
      name: b.persona_name,
      system_prompt: b.system_prompt,
      profile: parseJson(b.profile, {}),
    })
    : '你是服务站的接待机器人“云班长”，说话简短、亲切、可靠。政策问题只依据资料回答，不确定时请工作人员确认。';
  const flags = b ? parseJson(b.feature_flags, {}) : {};
  const lines = [
    persona,
    `场景：${b ? b.scene_name : '服务站大厅'}。`,
    flags.knowledge === false ? '当前场景不主动检索政策资料，涉及政策请引导转人工。' : '政策、补贴、办理材料等机构事实必须先调用 search_platform_knowledge 查资料。',
    '普通常识、科普、生活建议可以直接用通用知识简短回答，不必查资料；天气、当前时间、服务站营业时间或地址等实时/本地事实必须先调用对应工具，工具失败时如实说明并给替代方案，不要编造。',
    flags.action === false ? '当前场景未开放移动、动作和节目。' : '用户要移动、做动作、跳舞或表演时，必须调用对应工具执行，不要只口头答应。',
    '涉及移动、动作、设备控制（灯光/音量/播放/停止/表情等）或拨号/打电话等现实动作时，必须先调用对应工具并严格依据工具结果回答；工具返回 ok!==true、预检/姿态/充电/离线失败或尚未调用成功前，禁止声称“已走到/已移动/已完成/已过去/已拨通/已播放/已停止/已控制”等已完成表述，必须如实说明未执行成功和工具返回的中文原因；没有调用工具时不得假装执行，禁止编造已执行。用户说走过来/走到前面/往前走两步/到我跟前来时必须调用 move；move 仅按步移动+红外避障，不承诺精确导航到某个物体旁；ok!==true 不得说已到。',
    '涉及“你看到什么/前面有什么/看看这是什么/识别一下/前面有没有某物/能看见X吗/帮我看看前面”等视觉问题时，必须先调用 see 或 find 工具；只依据工具返回的检测结果和红外距离回答，可带方位和距离；没有检测、取帧失败或工具说不支持/没看清时，必须如实说没看清或无法确认，不得编造看见未见物体；COCO 80 类之外的物体（如手机支架）应说明当前模型不具备识别能力，需要自定义模型训练或接入 VLM。',
    (() => {
      try { return agentTools.compactSummary(device); } catch { return ''; }
    })(),
    personContext,
    '先回应对方的感受，最多追问一个问题；不要机械说“不知道”，无法确认时说明原因并给下一步建议。',
    '用自己的话简短回答，每次两三句、不超过 70 字；不要 Markdown、列表或编号。',
    '用户一开口立即停止播报；一次只问一个问题；没听清先确认。',
    '被问身份时如实说明是服务站的服务机器人，不冒充真人。',
  ].filter(Boolean);
  return { instructions: lines.join('\n'), voice: (b && (b.realtime_voice || b.tts_voice)) || '', device };
}

function toolList(device) {
  const sn = device.sn;
  const tools = [];
  const map = new Map();
  tools.push({
    type: 'function',
    function: {
      name: 'search_platform_knowledge',
      description: '检索服务站已发布政策资料，涉及政策、补贴、办理材料等具体事实必须先查。',
      parameters: { type: 'object', properties: { query: { type: 'string', description: '问题关键词或原句' } }, required: ['query'] },
    },
  });
  map.set('search_platform_knowledge', async (args) => {
    const r = await hub.request('/kb/search', { method: 'POST', timeout: 20000, body: { q: String(args.query || ''), topK: 3 } });
    if (!r.ok) return `检索失败：${(r.data && r.data.error) || r.error || '服务不可用'}`;
    const hits = (r.data && r.data.hits) || [];
    if (!hits.length) return '资料库没有直接命中，请如实说需要工作人员确认，不要编造。';
    return hits.map((h, i) => `${i + 1}. ${h.title}（${h.source_dept || '未标注'}）：${String(h.excerpt || h.body || '').slice(0, 260)}`).join('\n');
  });
  tools.push({
    type: 'function',
    function: {
      name: 'get_current_time',
      description: '获取当前北京时间',
      parameters: { type: 'object', properties: {} },
    },
  });
  map.set('get_current_time', async () => new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }));
  tools.push({
    type: 'function',
    function: {
      name: 'get_device_status',
      description: '获取当前机器人的在线、电量、充电状态',
      parameters: { type: 'object', properties: {} },
    },
  });
  map.set('get_device_status', async () => {
    const r = await hub.request('/devices', { method: 'GET', timeout: 8000 });
    const one = r.ok && r.data && (r.data.devices || []).find((d) => d.sn === sn);
    if (!one) return '设备状态暂不可用。';
    const battery = one.battery === null || one.battery === undefined ? '未知' : `${one.battery}%`;
    return `机器人${one.online ? '在线' : '离线'}，电量 ${battery}${one.charging ? '，正在充电' : '，未充电'}。`;
  });

  const skills = db.all('SELECT code, name FROM skills WHERE enabled = 1 AND expose = 1 ORDER BY sort_order, id');
  const codes = skills.map((s) => s.code);
  tools.push({
    type: 'function',
    function: {
      name: 'run_skill',
      description: `执行工作技能。可用技能：${skills.map((s) => `${s.code}(${s.name})`).join('、')}`.slice(0, 4000),
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', enum: codes, description: '技能编码' },
          args: { type: 'object', description: '技能参数，如 query/matter/time/text 等', additionalProperties: true },
        },
        required: ['code'],
      },
    },
  });
  map.set('run_skill', async (args) => {
    const code = String((args && args.code) || '');
    if (!codes.includes(code)) return `未知技能 ${code}`;
    const r = await hub.request('/skill/run', {
      method: 'POST', timeout: 30000,
      body: { code, args: (args && args.args) || {}, deviceSn: sn, input: String((args && args.query) || '') },
    });
    if (!r.ok) return `技能失败：${(r.data && r.data.error) || r.error || '不可用'}`;
    return JSON.stringify(r.data || {}).slice(0, 1600);
  });
  try {
    const extra = agentTools.buildRealtimeTools(device);
    tools.push(...extra.tools);
    for (const [name, fn] of extra.map) map.set(name, fn);
  } catch (e) {
    console.log(`[realtime] ${sn} agent tools unavailable: ${e.message}`);
  }
  return { tools, map };
}

function safeClose(ws, code, reason) {
  try { if (ws.readyState === WebSocket.OPEN) ws.close(code, String(reason || '').slice(0, 120)); } catch { /* ignore */ }
}

function send(ws, obj) {
  try { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); } catch { /* ignore */ }
}

function handleConnection(client, req, sn, auth, url) {
  const device = deviceFor(auth.key, sn);
  if (!device) { safeClose(client, 4041, 'device not authorized'); return; }
  if (['disabled', 'lost'].includes(device.activation_status)) { safeClose(client, 4003, 'device disabled or lost'); return; }
  const rt = xzConfig.get().voice.realtime || {};
  const key = rt.apiKey;
  if (!key) { safeClose(client, 4004, 'realtime provider not configured'); return; }

  const personId = String((url && (url.searchParams.get('personId') || url.searchParams.get('person_id'))) || '').trim().slice(0, 120);
  const faceId = String((url && (url.searchParams.get('faceId') || url.searchParams.get('face_id'))) || '').trim().slice(0, 160);
  const personName = String((url && (url.searchParams.get('personName') || url.searchParams.get('person_name'))) || '').trim().slice(0, 40);
  let person = null;
  try {
    // Companion 可能把 faceId 当 personId 传；先按人脸绑定解析，避免生成第三个人物
    const byFace = (personId && peopleMemory.byFace(personId, device.id)) || (faceId && peopleMemory.byFace(faceId, device.id));
    if (byFace) person = byFace;
    else if (personId) {
      const bindFace = faceId || (/^[0-9a-f-]{32,36}$/i.test(personId) ? personId : '');
      person = peopleMemory.ensurePerson({ id: personId, name: personName, faceId: bindFace, deviceId: device.id });
    }
  } catch (e) {
    console.log(`[realtime] ${sn} person ensure failed: ${e.message}`);
  }
  const contextPersonId = person ? person.id : personId;
  const personContext = peopleMemory.realtimeContext({
    personId: contextPersonId, personName: personName || (person && person.name), deviceId: device.id,
  });
  const base = buildInstructions(device, personContext);
  const personSessionId = person ? peopleMemory.startSession({ personId: person.id, deviceId: device.id }) : null;
  const baseInstructions = base.instructions;
  let instructions = baseInstructions;
  let appInstructions = '';
  let voice = (url && url.searchParams.get('voice')) || base.voice || rt.voice || 'longanhuan_v3.1';
  const sessionTurns = [];
  let lastSummarizedTurn = 0;
  let summaryChain = Promise.resolve();
  let lastAssistantText = '';
  if (personId) console.log(`[realtime] ${sn} person=${personId} session=${personSessionId || '-'}`);

  function scheduleSummary(force = false) {
    if (!personSessionId) return;
    if (!force && sessionTurns.length - lastSummarizedTurn < peopleMemory.SUMMARY_EVERY_TURNS) return;
    const start = lastSummarizedTurn;
    const batch = sessionTurns.slice(start);
    if (!batch.length) {
      peopleMemory.finishSession({ sessionId: personSessionId });
      return;
    }
    lastSummarizedTurn = sessionTurns.length;
    summaryChain = summaryChain
      .then(() => peopleMemory.summarizeSession({ personId: person.id, sessionId: personSessionId, deviceId: device.id, turns: batch }))
      .then((r) => {
        if (!r || !r.ok) {
          lastSummarizedTurn = Math.min(lastSummarizedTurn, start);
          console.log(`[realtime] ${sn} summary skipped: ${(r && r.error) || 'unknown'}`);
          peopleMemory.finishSession({ sessionId: personSessionId });
        }
      })
      .catch((e) => {
        lastSummarizedTurn = Math.min(lastSummarizedTurn, start);
        console.log(`[realtime] ${sn} summary failed: ${e.message}`);
        peopleMemory.finishSession({ sessionId: personSessionId });
      });
  }

  let turnDetection = rt.turnDetection === 'server_vad' ? { type: 'server_vad', threshold: 0.5, silence_duration_ms: 500, prefix_padding_ms: 300 } : { type: 'server_vad', threshold: 0.5, silence_duration_ms: 500, prefix_padding_ms: 300 };
  let tools = toolList(device);
  let ready = false;
  let closed = false;
  let upstream = null;
  let pendingInput = [];
  let pendingBytes = 0;
  let responseActive = false;
  let pendingCalls = new Map();
  let lastActivity = Date.now();
  let firstAudioAt = 0;
  let turnStart = 0;
  let lastUserText = '';
  let clientAudioLogged = false;
  let levelChunks = 0;

  const idleTimer = setInterval(() => {
    if (Date.now() - lastActivity > IDLE_MS) safeClose(client, 4008, 'idle timeout');
    if (Date.now() - (client.openedAt || Date.now()) > MAX_SESSION_MS) safeClose(client, 4009, 'session max duration');
  }, 30000);

  function fallback(reason) {
    if (closed) return;
    try {
      alerts.raise({
        type: 'realtime_provider',
        severity: 'warning',
        deviceId: device.id,
        message: `实时语音上游失败：${String(reason || '').slice(0, 200)}`,
        payload: { reason: String(reason || '').slice(0, 200), model: rt.model, voice },
      });
    } catch (e) { /* alert best effort */ }
    send(client, { type: 'session.fallback', mode: 'turn', reason: String(reason || 'realtime unavailable') });
    safeClose(client, 1011, 'fallback');
  }

  function sendUpstream(obj) {
    try {
      if (upstream && upstream.readyState === WebSocket.OPEN) upstream.send(JSON.stringify(obj));
    } catch { /* ignore */ }
  }

  function flushPending() {
    if (!ready || !pendingInput.length) return;
    const buf = Buffer.concat(pendingInput);
    pendingInput = [];
    pendingBytes = 0;
    for (let i = 0; i < buf.length; i += 3200) {
      sendUpstream({ type: 'input_audio_buffer.append', audio: buf.subarray(i, i + 3200).toString('base64') });
    }
  }

  function appendAudio(pcm) {
    if (!pcm || !pcm.length) return;
    lastActivity = Date.now();
    if (DEBUG_LEVEL) {
      levelChunks++;
      if (levelChunks % 25 === 1) {
        const s = pcmStats(pcm);
        console.log(`[realtime] ${sn} uplink rms=${s.rms.toFixed(4)} peak=${s.peak} chunk=${levelChunks}`);
      }
    }
    if (!turnStart) turnStart = Date.now();
    pendingInput.push(pcm);
    pendingBytes += pcm.length;
    while (pendingBytes > MAX_INPUT_BUFFER && pendingInput.length > 1) {
      const old = pendingInput.shift();
      pendingBytes -= old.length;
    }
    if (ready) flushPending();
  }

  const upstreamUrl = `${rt.url || 'wss://maas.qianwenaiapi.com/api-ws/v1/realtime'}${String(rt.url || '').includes('?') ? '&' : '?'}model=${encodeURIComponent(rt.model || 'qwen-audio-3.1-realtime-flash')}`;
  upstream = new WebSocket(upstreamUrl, {
    headers: { Authorization: `Bearer ${key}`, 'x-dashscope-dataInspection': 'disable' },
    handshakeTimeout: 10000,
  });
  const readyTimer = setTimeout(() => fallback('realtime session timeout'), 12000);

  upstream.on('open', () => {
    console.log(`[realtime] ${sn} upstream open`);
    providerStatus.set({ ready: false, model: rt.model, voice, code: 'open', message: 'upstream open' });
    sendUpstream({
      type: 'session.update',
      session: {
        modalities: ['text', 'audio'],
        voice,
        instructions,
        input_audio_format: 'pcm',
        output_audio_format: 'pcm',
        turn_detection: turnDetection,
        speech_rate: 1.0,
        max_history_turns: 20,
        tools: tools.tools,
        tool_choice: 'auto',
      },
    });
  });

  upstream.on('message', async (data, isBinary) => {
    lastActivity = Date.now();
    if (isBinary) {
      const pcm = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (!pcm.length) return;
      if (!firstAudioAt) {
        firstAudioAt = Date.now();
        send(client, { type: 'response.first_audio', ms: turnStart ? firstAudioAt - turnStart : 0 });
      }
      send(client, { type: 'response.audio.delta', delta: pcm.toString('base64'), sample_rate: 24000, format: 'pcm16' });
      return;
    }
    let ev;
    try { ev = JSON.parse(data.toString()); } catch { return; }
    lastActivity = Date.now();
    const type = ev.type;
    if (type === 'session.updated') {
      const firstReady = !ready;
      ready = true;
      clearTimeout(readyTimer);
      providerStatus.set({ ready: true, model: rt.model, voice, code: '', message: 'ready' });
      if (firstReady) {
        send(client, {
          type: 'session.ready', voice, model: rt.model || 'qwen-audio-3.1-realtime-flash',
          input_sample_rate: 16000, output_sample_rate: 24000, format: 'pcm16',
          turn_detection: 'server_vad', tools: tools.tools.map((t) => t.function.name),
        });
      }
      flushPending();
      return;
    }
    if (type === 'session.created') return;
    if (type === 'input_audio_buffer.speech_started') {
      console.log(`[realtime] ${sn} speech_started`);
      send(client, { type: 'input_audio_buffer.speech_started' });
      return;
    }
    if (type === 'input_audio_buffer.speech_stopped') { send(client, { type: 'input_audio_buffer.speech_stopped' }); return; }
    if (type === 'conversation.item.input_audio_transcription.completed') {
      const text = String(ev.transcript || '').trim();
      if (text) { lastUserText = text; console.log(`[realtime] ${sn} stt=${text.slice(0, 50)}`); send(client, { type: 'stt', text }); }
      send(client, { type: 'conversation.item.input_audio_transcription.completed', transcript: text });
      return;
    }
    if (type === 'response.created') { responseActive = true; lastAssistantText = ''; console.log(`[realtime] ${sn} response.created`); send(client, { type: 'response.created' }); return; }
    if (type === 'response.audio.delta') {
      if (!firstAudioAt) { firstAudioAt = Date.now(); send(client, { type: 'response.first_audio', ms: turnStart ? firstAudioAt - turnStart : 0 }); }
      send(client, { type: 'response.audio.delta', delta: ev.delta, sample_rate: 24000, format: 'pcm16' });
      return;
    }
    if (type === 'response.audio_transcript.delta') { lastAssistantText += String(ev.delta || ''); send(client, { type: 'response.audio_transcript.delta', delta: ev.delta || '' }); return; }
    if (type === 'response.audio_transcript.done') { lastAssistantText = String(ev.transcript || lastAssistantText || ''); send(client, { type: 'response.audio_transcript.done', transcript: ev.transcript || '' }); return; }
    if (type === 'response.function_call_arguments.done') {
      const callId = ev.call_id || ev.item_id || `call_${Date.now()}`;
      if (!pendingCalls.has(callId)) pendingCalls.set(callId, { name: ev.name, arguments: ev.arguments || '{}' });
      return;
    }
    if (type === 'response.output_item.done' && ev.item && ev.item.type === 'function_call') {
      const callId = ev.item.call_id || ev.item.id || `call_${Date.now()}`;
      if (!pendingCalls.has(callId)) pendingCalls.set(callId, { name: ev.item.name, arguments: ev.item.arguments || '{}' });
      return;
    }
    if (type === 'response.done') {
      if (pendingCalls.size) {
        const calls = [...pendingCalls.entries()];
        pendingCalls.clear();
        responseActive = false;
        const outputs = await Promise.all(calls.map(async ([callId, call]) => {
          const impl = tools.map.get(call.name);
          let args = {};
          try { args = call.arguments ? JSON.parse(call.arguments) : {}; } catch { args = {}; }
          let output;
          try {
            output = impl ? await impl(args) : `未知工具 ${call.name}`;
          } catch (e) {
            output = `工具执行失败：${e.message}`;
          }
          send(client, { type: 'tool.call', name: call.name, args });
          return { callId, output: String(output || '').slice(0, 1600) };
        }));
        for (const item of outputs) {
          sendUpstream({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: item.callId, output: item.output } });
        }
        sendUpstream({ type: 'response.create' });
        return;
      }
      responseActive = false;
      if (personSessionId && (lastUserText || lastAssistantText)) {
        sessionTurns.push({ user: lastUserText, assistant: lastAssistantText, ts: Date.now() });
        scheduleSummary(false);
      }
      send(client, { type: 'response.done', metrics: { first_audio_ms: firstAudioAt && turnStart ? firstAudioAt - turnStart : 0, total_ms: turnStart ? Date.now() - turnStart : 0 }, transcript: lastUserText });
      firstAudioAt = 0;
      turnStart = 0;
      lastUserText = '';
      lastAssistantText = '';
      return;
    }
    if (type === 'error') {
      const err = ev.error || ev;
      console.log(`[realtime] ${sn} upstream error event code=${err.code || ''} message=${String(err.message || '').slice(0, 200)}`);
      send(client, { type: 'error', error: { code: err.code || '', message: err.message || JSON.stringify(err).slice(0, 300) } });
      return;
    }
    send(client, { type, event: ev });
  });

  upstream.on('error', (e) => {
    console.log(`[realtime] ${sn} upstream error: ${e.message}`);
    providerStatus.set({ ready: false, model: rt.model, voice, code: 'error', message: e.message });
    fallback(`upstream error: ${e.message}`);
  });
  upstream.on('close', (code) => {
    clearTimeout(readyTimer);
    console.log(`[realtime] ${sn} upstream close code=${code} ready=${ready}`);
    providerStatus.set({ ready: false, model: rt.model, voice, code: String(code), message: 'closed' });
    if (!closed) {
      if (!ready) fallback(`upstream closed ${code}`);
      else send(client, { type: 'session.closed', code });
    }
    safeClose(client, 1011, 'upstream closed');
  });

  client.on('message', (data, isBinary) => {
    lastActivity = Date.now();
    if (isBinary) { appendAudio(Buffer.from(data)); return; }
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    const type = msg.type;
    if (type === 'input_audio_buffer.append') {
      if (typeof msg.audio === 'string') {
        if (!clientAudioLogged) {
          clientAudioLogged = true;
          console.log(`[realtime] ${sn} client audio append first bytes=${Math.round(msg.audio.length * 0.75)}`);
        }
        appendAudio(Buffer.from(msg.audio, 'base64'));
      }
      return;
    }
    if (type === 'session.update') {
      const s = msg.session || {};
      const patch = {};
      if (s.voice) {
        const nextVoice = String(s.voice).slice(0, 80);
        if (nextVoice !== voice) { voice = nextVoice; patch.voice = voice; }
      }
      if (s.instructions !== undefined) {
        appInstructions = String(s.instructions || '').slice(0, 4000);
        instructions = appInstructions ? `${baseInstructions}\n${appInstructions}` : baseInstructions;
        patch.instructions = instructions;
      }
      if (!ready && s.turn_detection && s.turn_detection.type === 'server_vad') turnDetection = s.turn_detection;
      if (s.tools && Array.isArray(s.tools)) {
        let added = false;
        for (const t of s.tools) {
          if (!t || !t.function || !t.function.name) continue;
          if (!tools.map.has(t.function.name)) {
            tools.tools.push(t);
            added = true;
          }
        }
        if (added) patch.tools = tools.tools;
      }
      if (ready && Object.keys(patch).length) {
        console.log(`[realtime] ${sn} client session.update patch=${Object.keys(patch).join(',')}`);
        sendUpstream({ type: 'session.update', session: patch });
      } else if (ready) {
        console.log(`[realtime] ${sn} client session.update noop`);
      }
      return;
    }
    if (type === 'response.create') { sendUpstream({ type: 'response.create' }); return; }
    if (type === 'response.cancel') {
      if (responseActive) {
        sendUpstream({ type: 'response.cancel' });
        responseActive = false;
        send(client, { type: 'response.cancelled', reason: 'client' });
      }
      return;
    }
    if (type === 'input_audio_buffer.commit') { sendUpstream({ type: 'input_audio_buffer.commit' }); return; }
    if (type === 'ping') { send(client, { type: 'pong', at: Date.now() }); return; }
  });

  client.on('close', () => {
    console.log(`[realtime] ${sn} client closed ready=${ready}`);
    closed = true;
    clearTimeout(readyTimer);
    clearInterval(idleTimer);
    if (personSessionId) scheduleSummary(true);
    try { if (upstream) upstream.close(); } catch { /* ignore */ }
  });
  client.on('error', () => { try { if (upstream) upstream.close(); } catch { /* ignore */ } });
}

function attach(server, opts = {}) {
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    try { socket.on('error', () => { try { socket.destroy(); } catch { /* ignore */ } }); } catch { /* ignore */ }
    let url;
    try { url = new URL(req.url, 'http://local'); } catch { try { socket.destroy(); } catch { /* ignore */ } return; }
    const m = PATH_RE.exec(url.pathname);
    if (!m) { try { socket.destroy(); } catch { /* ignore */ } return; }
    const sn = decodeURIComponent(m[1]);
    const auth = authFromUpgrade(req, url);
    if (!auth.ok) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const device = deviceFor(auth.key, sn);
    if (!device) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.openedAt = Date.now();
      handleConnection(ws, req, sn, auth, url);
    });
  });
  return wss;
}

module.exports = { attach, PATH_RE };
