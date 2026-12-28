'use strict';

const crypto = require('crypto');
const config = require('./config');
const companion = require('./companion-direct');
const visionRegistry = require('./vision-registry');

const DEFAULT_HFOV_DEG = 60;
const DEFAULT_TRACK_IOU = 0.3;
const DEFAULT_TRACK_TTL_MS = 30000;
const MAX_IMAGE_BYTES = Number(process.env.VISION_MAX_IMAGE_BYTES) || 2 * 1024 * 1024;
const UPLOAD_CACHE_MS = Number(process.env.VISION_UPLOAD_CACHE_MS) || 30000;
const tracksBySession = new Map();
const uploadedFrames = new Map();
const LABEL_ZH = {
  person: '人', bicycle: '自行车', car: '汽车', motorcycle: '摩托车', bus: '公交车', train: '火车', truck: '卡车',
  boat: '船', 'traffic light': '红绿灯', bench: '长椅', bird: '鸟', cat: '猫', dog: '狗', backpack: '背包',
  umbrella: '雨伞', handbag: '手提包', suitcase: '行李箱', bottle: '瓶子', 'wine glass': '酒杯', cup: '杯子',
  fork: '叉子', knife: '刀', spoon: '勺子', bowl: '碗', banana: '香蕉', apple: '苹果', sandwich: '三明治',
  orange: '橙子', broccoli: '西兰花', 'hot dog': '热狗', pizza: '披萨', donut: '甜甜圈', cake: '蛋糕',
  chair: '椅子', couch: '沙发', 'potted plant': '盆栽', bed: '床', 'dining table': '餐桌', toilet: '马桶',
  tv: '电视/显示器', laptop: '笔记本电脑', mouse: '鼠标', remote: '遥控器', keyboard: '键盘', 'cell phone': '手机',
  microwave: '微波炉', oven: '烤箱', toaster: '烤面包机', sink: '水槽', refrigerator: '冰箱', book: '书',
  clock: '时钟', vase: '花瓶', scissors: '剪刀', 'teddy bear': '玩具熊', 'hair drier': '吹风机', toothbrush: '牙刷',
  phone_stand: '手机支架',
};
const LABEL_ALIASES = {
  person: ['人', '人员', '人形', '我', '有人'], bicycle: ['自行车', '单车'], car: ['汽车', '小汽车', '车'], motorcycle: ['摩托车'],
  bus: ['公交车', '巴士'], train: ['火车'], truck: ['卡车', '货车'], boat: ['船'], 'traffic light': ['红绿灯', '交通灯'],
  bench: ['长椅', '长凳'], bird: ['鸟'], cat: ['猫', '猫咪'], dog: ['狗', '小狗'], backpack: ['背包', '书包'],
  umbrella: ['雨伞', '伞'], handbag: ['手提包', '包'], suitcase: ['行李箱', '箱子'], bottle: ['瓶子', '水瓶'],
  'wine glass': ['酒杯', '高脚杯'], cup: ['杯子', '水杯', '杯'], fork: ['叉子'], knife: ['刀'], spoon: ['勺子'],
  bowl: ['碗'], banana: ['香蕉'], apple: ['苹果'], orange: ['橙子', '橘子'], cake: ['蛋糕'], chair: ['椅子', '凳子'],
  couch: ['沙发'], 'potted plant': ['盆栽', '绿植'], bed: ['床'], 'dining table': ['餐桌', '桌子', '桌面'],
  toilet: ['马桶'], tv: ['电视', '电视机', '显示器', '屏幕'], laptop: ['笔记本电脑', '笔记本', '电脑'],
  mouse: ['鼠标'], remote: ['遥控器'], keyboard: ['键盘'], 'cell phone': ['手机', '电话', '智能手机'],
  microwave: ['微波炉'], oven: ['烤箱'], refrigerator: ['冰箱'], sink: ['水槽'], book: ['书', '书本'],
  clock: ['时钟', '钟'], vase: ['花瓶'], scissors: ['剪刀'], 'teddy bear': ['玩具熊', '毛绒玩具'],
  phone_stand: ['手机支架', '支架', '手机架'],
};

function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function settings(dbi) {
  const v = dbi.kvGet('vision', {}) || {};
  const endpoint = String(v.endpoint || process.env.VISION_ENDPOINT || 'http://127.0.0.1:8090').replace(/\/+$/, '');
  const conf = Number.isFinite(Number(v.conf)) ? Math.max(0.05, Math.min(0.95, Number(v.conf))) : 0.35;
  const labels = Array.isArray(v.labels)
    ? v.labels.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()).slice(0, 64)
    : [];
  const hfovDeg = clampNumber(v.hfovDeg, DEFAULT_HFOV_DEG, 1, 180);
  const trackIouThreshold = clampNumber(v.trackIouThreshold, DEFAULT_TRACK_IOU, 0, 1);
  const trackTtlMs = Math.round(clampNumber(v.trackTtlMs, DEFAULT_TRACK_TTL_MS, 100, 600000));
  const cameraWidth = Math.round(clampNumber(v.cameraWidth, 640, 160, 8192));
  const cameraHeight = Math.round(clampNumber(v.cameraHeight, 480, 120, 8192));
  const focalLengthPx = clampNumber(v.focalLengthPx, 0, 0, 20000);
  return { endpoint, conf, labels, hfovDeg, trackIouThreshold, trackTtlMs, cameraWidth, cameraHeight, focalLengthPx };
}

function endpoint(dbi) {
  return settings(dbi).endpoint;
}

function computeBearingDeg(bbox, width, hfovDeg = DEFAULT_HFOV_DEG, opts = {}) {
  if (!Array.isArray(bbox) || bbox.length < 4) return null;
  const [x1, , x2] = bbox.map(Number);
  let w = Number(width);
  if (!Number.isFinite(w) || w <= 0) w = Number(opts && opts.cameraWidth);
  const fov = clampNumber(hfovDeg, DEFAULT_HFOV_DEG, 1, 180);
  if (!Number.isFinite(x1) || !Number.isFinite(x2) || !Number.isFinite(w) || w <= 0) return null;
  const cx = (x1 + x2) / 2;
  const focal = Number(opts && opts.focalLengthPx);
  if (Number.isFinite(focal) && focal > 0) {
    const refW = Number(opts && opts.cameraWidth);
    const scale = Number.isFinite(refW) && refW > 0 ? w / refW : 1;
    const focalEff = focal * scale;
    const deg = Math.atan((cx - w / 2) / focalEff) * 180 / Math.PI;
    const limit = fov / 2;
    return Math.round(Math.max(-limit, Math.min(limit, deg)) * 100) / 100;
  }
  const raw = ((cx / w) - 0.5) * fov;
  const limit = fov / 2;
  const clamped = Math.max(-limit, Math.min(limit, raw));
  return Math.round(clamped * 100) / 100;
}

function bboxIou(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 4 || b.length < 4) return 0;
  const a1 = Math.min(Number(a[0]), Number(a[2]));
  const a3 = Math.max(Number(a[0]), Number(a[2]));
  const a2 = Math.min(Number(a[1]), Number(a[3]));
  const a4 = Math.max(Number(a[1]), Number(a[3]));
  const b1 = Math.min(Number(b[0]), Number(b[2]));
  const b3 = Math.max(Number(b[0]), Number(b[2]));
  const b2 = Math.min(Number(b[1]), Number(b[3]));
  const b4 = Math.max(Number(b[1]), Number(b[3]));
  if (![a1, a2, a3, a4, b1, b2, b3, b4].every(Number.isFinite)) return 0;
  const ix1 = Math.max(a1, b1);
  const iy1 = Math.max(a2, b2);
  const ix2 = Math.min(a3, b3);
  const iy2 = Math.min(a4, b4);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const union = Math.max(0, a3 - a1) * Math.max(0, a4 - a2) + Math.max(0, b3 - b1) * Math.max(0, b4 - b2) - inter;
  return union > 0 ? inter / union : 0;
}

function normalizeBox(bbox, width, height) {
  if (!Array.isArray(bbox) || bbox.length < 4) return null;
  const nums = bbox.slice(0, 4).map(Number);
  if (!nums.every(Number.isFinite)) return null;
  const w = Number(width);
  const h = Number(height);
  if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
    return [nums[0] / w, nums[1] / h, nums[2] / w, nums[3] / h];
  }
  return nums;
}

function trackDetections(sessionId, detections, opts = {}) {
  const key = String(sessionId || 'global');
  const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
  const ttlMs = Math.round(clampNumber(opts.trackTtlMs, DEFAULT_TRACK_TTL_MS, 100, 600000));
  const threshold = clampNumber(opts.trackIouThreshold, DEFAULT_TRACK_IOU, 0, 1);
  const width = opts.width;
  const height = opts.height;
  const state = tracksBySession.get(key) || { tracks: [] };
  state.tracks = state.tracks.filter((t) => nowMs - t.lastSeenMs <= ttlMs);
  const claimed = new Set();
  const out = (Array.isArray(detections) ? detections : []).map((det) => {
    const box = normalizeBox(det && det.bbox, width, height);
    if (!box) return Object.assign({}, det, { trackId: null });
    let best = null;
    let bestIou = 0;
    for (const t of state.tracks) {
      if (claimed.has(t.trackId) || t.label !== det.label) continue;
      const iou = bboxIou(t.box, box);
      if (iou >= threshold && iou > bestIou) { best = t; bestIou = iou; }
    }
    let track;
    if (best) {
      best.box = box;
      best.lastSeenMs = nowMs;
      claimed.add(best.trackId);
      track = best;
    } else {
      track = {
        trackId: `trk_${crypto.randomBytes(4).toString('hex')}`,
        label: det.label,
        box,
        lastSeenMs: nowMs,
      };
      state.tracks.push(track);
      claimed.add(track.trackId);
    }
    return Object.assign({}, det, { trackId: track.trackId, trackIou: best ? Math.round(bestIou * 1000) / 1000 : null });
  });
  if (state.tracks.length) tracksBySession.set(key, state);
  else tracksBySession.delete(key);
  return out;
}

function clearTracks(sessionId) {
  if (sessionId === undefined) tracksBySession.clear();
  else tracksBySession.delete(String(sessionId || 'global'));
}

function unwrapPayload(v) {
  if (v && typeof v === 'object' && v.data && typeof v.data === 'object' && !Array.isArray(v.data)) return v.data;
  return v && typeof v === 'object' ? v : {};
}

async function readIrDistance(device) {
  try {
    const r = await companion.call(device, '/api/sensor', {}, 6000);
    const body = (r && r.data) || {};
    if (!r || !r.ok || body.ok === false) return { distanceMm: null, distanceSource: 'unavailable' };
    const d = unwrapPayload(body);
    const raw = d.irMm !== undefined ? d.irMm : d.ir;
    const n = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
    if (!Number.isFinite(n) || n <= 0) return { distanceMm: null, distanceSource: 'unavailable' };
    return { distanceMm: n, distanceSource: 'ir' };
  } catch {
    return { distanceMm: null, distanceSource: 'unavailable' };
  }
}

async function frame(device) {
  const cfg = config.get();
  const ip = String(device.ip || (cfg.robots && cfg.robots[0] && cfg.robots[0].ip) || '').trim();
  if (!ip) throw Object.assign(new Error('未配置机器人地址，无法取帧'), { code: 'vision_frame_unavailable' });
  const url = new URL('/api/vision/frame', `http://${ip}:${Number(cfg.companionPort) || 8081}`);
  if (cfg.companionToken) url.searchParams.set('t', cfg.companionToken);
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  } catch (e) {
    throw Object.assign(new Error(`机器人取帧失败：${e.message}`), { code: 'vision_frame_unavailable' });
  }
  if (res.status === 404 || res.status === 405) {
    throw Object.assign(new Error('当前 Companion 未提供 /api/vision/frame，请升级到含帧接口的版本'), { code: 'vision_frame_endpoint_missing' });
  }
  if (res.status === 403) {
    throw Object.assign(new Error('机器人当前处于隐私模式，摄像头画面不可用'), { code: 'vision_privacy_mode' });
  }
  if (!res.ok) throw Object.assign(new Error(`机器人取帧失败：HTTP ${res.status}`), { code: 'vision_frame_unavailable' });
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw Object.assign(new Error('机器人返回空帧'), { code: 'vision_frame_unavailable' });
  return {
    buffer: buf,
    frameId: res.headers.get('x-frame-id') || '',
    ts: Number(res.headers.get('x-ts')) || Date.now(),
    width: Number(res.headers.get('x-width')) || null,
    height: Number(res.headers.get('x-height')) || null,
  };
}

async function detect(dbi, { imageBase64, labels, conf } = {}) {
  // keeps existing detection contract; caller handles local fallback when this fails
  const base = endpoint(dbi);
  if (!base) throw Object.assign(new Error('视觉服务未配置（settings.vision.endpoint）'), { code: 'vision_unavailable' });
  const cfg = settings(dbi);
  const effLabels = Array.isArray(labels) ? labels.filter((x) => typeof x === 'string') : cfg.labels;
  const effConf = conf !== undefined && conf !== null && Number.isFinite(Number(conf)) ? Number(conf) : cfg.conf;
  let body;
  try {
    body = await fetch(`${base}/detect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ imageBase64, labels: effLabels, conf: effConf }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw Object.assign(new Error(`视觉服务不可达：${e.message}`), { code: 'vision_unavailable' });
  }
  let data = null;
  try { data = await body.json(); } catch { data = null; }
  if (!body.ok || !data) throw Object.assign(new Error(`视觉服务失败：HTTP ${body.status}`), { code: 'vision_unavailable' });
  if (data.ok === false) throw Object.assign(new Error(data.error || '视觉检测失败'), { code: data.code || 'vision_unavailable' });
  return data;
}

async function readLocalVision(device) {
  try {
    const r = await companion.call(device, '/api/vision/local', {}, 6000);
    const body = (r && r.data) || {};
    if (!r || !r.ok || body.ok === false) return null;
    const d = unwrapPayload(body);
    const pick = (v) => (v === undefined ? null : v);
    return {
      ts: Number.isFinite(Number(d.ts)) ? Number(d.ts) : Date.now(),
      irMm: pick(d.irMm !== undefined ? d.irMm : d.ir),
      faces: pick(d.faces),
      personPresent: typeof d.personPresent === 'boolean' ? d.personPresent : null,
      obstacle: typeof d.obstacle === 'boolean' ? d.obstacle : null,
    };
  } catch {
    return null;
  }
}

function localFallbackResult(local) {
  return {
    ts: local.ts,
    detections: [],
    fallback: 'ir+face',
    local: {
      irMm: local.irMm,
      faces: local.faces,
      personPresent: local.personPresent,
      obstacle: local.obstacle,
    },
    warning: '视觉服务不可用，已用本地 IR+人脸计数兜底',
  };
}

async function observe(device, args = {}, { dbi, sessionId = '', nowMs } = {}) {
  const cfg = settings(dbi);
  const optLabels = Array.isArray(args.labels) ? args.labels.filter((x) => typeof x === 'string') : cfg.labels;
  const optConf = args.conf !== undefined && args.conf !== null && Number.isFinite(Number(args.conf)) ? Number(args.conf) : cfg.conf;
  let f;
  let out;
  let sensor;
  try {
    f = await frame(device);
    [out, sensor] = await Promise.all([
      detect(dbi, { imageBase64: f.buffer.toString('base64'), labels: optLabels, conf: optConf }),
      readIrDistance(device),
    ]);
  } catch (e) {
    const local = await readLocalVision(device);
    if (!local) throw e;
    return { result: localFallbackResult(local), frame: null, fallback: true };
  }
  const width = f.width || out.width || cfg.cameraWidth || null;
  const height = f.height || out.height || cfg.cameraHeight || null;
  const bearingSource = cfg.focalLengthPx > 0 ? 'bbox_center_focal' : 'bbox_center_fov';
  let detections = (out.detections || []).map((d) => {
    const center = d.center || (Array.isArray(d.bbox) && d.bbox.length >= 4 ? [(Number(d.bbox[0]) + Number(d.bbox[2])) / 2, (Number(d.bbox[1]) + Number(d.bbox[3])) / 2] : null);
    const bearingDeg = computeBearingDeg(d.bbox, width, cfg.hfovDeg, { focalLengthPx: cfg.focalLengthPx, cameraWidth: cfg.cameraWidth });
    return {
      label: d.label,
      conf: d.conf,
      bbox: d.bbox,
      center,
      bearingDeg,
      bearingSource: bearingDeg === null ? 'unavailable' : bearingSource,
      distanceMm: sensor.distanceMm,
      distanceSource: sensor.distanceSource,
    };
  });
  if (optLabels.length) detections = detections.filter((d) => optLabels.includes(d.label));
  detections = trackDetections(sessionId, detections, {
    nowMs,
    width,
    height,
    trackIouThreshold: cfg.trackIouThreshold,
    trackTtlMs: cfg.trackTtlMs,
  });
  const result = {
    ts: out.ts || f.ts,
    frameId: f.frameId || out.frameId || '',
    width,
    height,
    w: width,
    h: height,
    detections,
    distanceMm: sensor.distanceMm,
    distanceSource: sensor.distanceSource,
    bearingSource,
    camera: { width: cfg.cameraWidth, height: cfg.cameraHeight, hfovDeg: cfg.hfovDeg, focalLengthPx: cfg.focalLengthPx },
  };
  return { result, frame: f };
}

async function see(device, args = {}, opts = {}) {
  const { result } = await observe(device, args, opts);
  return result;
}

function parseImageSize(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 10) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 && buffer.length >= 24) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buffer.length) {
      if (buffer[i] !== 0xff) { i += 1; continue; }
      const marker = buffer[i + 1];
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) };
      }
      if (marker >= 0xd0 && marker <= 0xd9) { i += 2; continue; }
      if (marker === 0xda || marker === 0xd9) break;
      const len = buffer.readUInt16BE(i + 2);
      if (len < 2) break;
      i += 2 + len;
    }
  }
  return null;
}

function validateImageBase64(input, opts = {}) {
  const maxBytes = Number(opts.maxBytes) || MAX_IMAGE_BYTES;
  let s = String(input === undefined || input === null ? '' : input).trim();
  let mime = '';
  const dataUrl = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(s);
  if (dataUrl) { mime = dataUrl[1].toLowerCase(); s = dataUrl[2]; }
  s = s.replace(/\s+/g, '');
  if (!s) return { ok: false, status: 400, code: 'invalid_image_base64', error: 'imageBase64 不能为空' };
  if (s.length > Math.ceil(maxBytes * 4 / 3) + 8) {
    return { ok: false, status: 413, code: 'image_too_large', error: `图片超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限` };
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length % 4 === 1) {
    return { ok: false, status: 400, code: 'invalid_image_base64', error: 'imageBase64 不是合法的 base64 字符串' };
  }
  let buffer;
  try { buffer = Buffer.from(s, 'base64'); } catch { buffer = null; }
  if (!buffer || !buffer.length) return { ok: false, status: 400, code: 'invalid_image_base64', error: 'imageBase64 解码为空' };
  if (buffer.length > maxBytes) {
    return { ok: false, status: 413, code: 'image_too_large', error: `图片超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限` };
  }
  const size = parseImageSize(buffer) || {};
  return { ok: true, base64: s, buffer, bytes: buffer.length, mime, width: size.width || null, height: size.height || null };
}

function activeModelInfo(dbi) {
  const raw = (dbi && typeof dbi.kvGet === 'function' ? dbi.kvGet('vision', {}) : {}) || {};
  let row = null;
  try { row = dbi && typeof dbi.get === 'function' ? dbi.get("SELECT name, version, classes_json FROM vision_models WHERE status = 'active' ORDER BY id LIMIT 1") : null; } catch { row = null; }
  let classes = [];
  if (row && row.classes_json) {
    try { const parsed = JSON.parse(row.classes_json); if (Array.isArray(parsed)) classes = parsed.filter((x) => typeof x === 'string' && x.trim()); } catch { classes = []; }
  }
  if (!classes.length) classes = visionRegistry.DEFAULT_COCO_CLASSES.slice();
  const name = String(raw.activeModelName || (row && row.name) || 'yolov8n');
  const version = String(raw.activeModelVersion || (row && row.version) || '8n');
  return {
    name,
    version,
    classes,
    classesSource: String(raw.classesFile || raw.modelPath || (name === 'yolov8n' ? 'yolov8n:coco80' : `${name}:${version}`)),
  };
}

function enrichDetection(det, cfg, width, height) {
  const d = det && typeof det === 'object' ? det : {};
  const bbox = Array.isArray(d.bbox) ? d.bbox.slice(0, 4).map(Number) : d.bbox;
  const center = Array.isArray(d.center) && d.center.length >= 2
    ? [Number(d.center[0]), Number(d.center[1])]
    : (Array.isArray(bbox) && bbox.length >= 4 ? [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2] : null);
  const w = Number(width) || Number(cfg.cameraWidth) || null;
  const bearingDeg = computeBearingDeg(bbox, w, cfg.hfovDeg, { focalLengthPx: cfg.focalLengthPx, cameraWidth: cfg.cameraWidth });
  const label = String(d.label || '');
  return {
    label,
    labelZh: LABEL_ZH[label] || label,
    conf: Number(d.conf),
    bbox,
    center,
    bearingDeg,
    bearingSource: bearingDeg === null ? 'unavailable' : (cfg.focalLengthPx > 0 ? 'bbox_center_focal' : 'bbox_center_fov'),
  };
}

async function detectNormalized(dbi, { imageBase64, labels, conf, width, height } = {}) {
  const cfg = settings(dbi);
  const out = await detect(dbi, { imageBase64, labels, conf });
  const w = Number(width) || Number(out.width) || cfg.cameraWidth;
  const h = Number(height) || Number(out.height) || cfg.cameraHeight;
  const info = activeModelInfo(dbi);
  const detections = (Array.isArray(out.detections) ? out.detections : []).map((d) => enrichDetection(d, cfg, w, h));
  return {
    ok: true,
    ts: out.ts || Date.now(),
    detections,
    classesSource: String(out.classesSource || info.classesSource),
    model: String(out.model || info.name),
    auxModel: String(out.auxModel || ''),
    auxClasses: Array.isArray(out.auxClasses) ? out.auxClasses.filter((x) => typeof x === 'string' && x.trim()) : [],
    auxReady: out.auxReady !== undefined ? !!out.auxReady : (Array.isArray(out.auxClasses) && out.auxClasses.length > 0),
    auxError: out.auxError || null,
    width: w,
    height: h,
  };
}

async function fetchVisionHealthAux(dbi) {
  try {
    const base = endpoint(dbi);
    if (!base) return { auxClasses: [], auxModel: '', auxReady: false };
    const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1500) });
    const d = await r.json().catch(() => null);
    if (!d || d.ok === false) return { auxClasses: [], auxModel: '', auxReady: false };
    const raw = Array.isArray(d.auxClasses) ? d.auxClasses : (d.auxModel && Array.isArray(d.auxModel.classes) ? d.auxModel.classes : []);
    const classes = raw.filter((x) => typeof x === 'string' && x.trim());
    const auxModel = typeof d.auxModel === 'string' ? d.auxModel : ((d.auxModel && d.auxModel.model) || '');
    return { auxClasses: classes, auxModel, auxReady: d.auxReady === true || classes.length > 0 };
  } catch {
    return { auxClasses: [], auxModel: '', auxReady: false };
  }
}

function cacheUploadedFrame(deviceId, buffer, meta = {}) {
  const did = Number(deviceId);
  if (!did || !Buffer.isBuffer(buffer) || !buffer.length) return null;
  const size = parseImageSize(buffer) || {};
  const item = {
    buffer: Buffer.from(buffer),
    ts: Date.now(),
    width: Number(meta.width) || size.width || null,
    height: Number(meta.height) || size.height || null,
    bytes: buffer.length,
    mime: String(meta.mime || ''),
  };
  uploadedFrames.set(did, item);
  if (uploadedFrames.size > 64) {
    const oldest = [...uploadedFrames.entries()].sort((a, b) => a[1].ts - b[1].ts).slice(0, uploadedFrames.size - 64);
    for (const [key] of oldest) uploadedFrames.delete(key);
  }
  return { ts: item.ts, width: item.width, height: item.height, bytes: item.bytes };
}

function latestUploadedFrame(deviceId, maxAgeMs = UPLOAD_CACHE_MS) {
  const did = Number(deviceId);
  const item = uploadedFrames.get(did);
  if (!item) return null;
  if (Date.now() - item.ts > maxAgeMs) { uploadedFrames.delete(did); return null; }
  return item;
}

function clearUploadedFrames() {
  uploadedFrames.clear();
}

function cleanVisionTarget(query) {
  return String(query || '')
    .replace(/(你有没有|有没有|你能|能不能|可以|帮我看看|帮我|看一下|看看|看见|看到|识别一下|识别|找一下|找找|前面|这是什么|这是|什么东西|什么|你|能|看|见|有|吗|么|呢|在哪儿|在哪里|在哪|哪儿|哪里|的|是|一下|东西|物体|了|吗|？|\?|，|,|。|\.|\s)/g, '')
    .trim();
}

function resolveVisionTarget(query, classes) {
  const raw = String(query || '').trim();
  const cleaned = cleanVisionTarget(raw);
  if (!raw || !cleaned) return { query: raw, cleaned: '', targetLabel: null, supported: false };
  const lowerClasses = new Map((classes || []).map((c) => [String(c).toLowerCase(), String(c)]));
  if (lowerClasses.has(cleaned.toLowerCase())) return { query: raw, cleaned, targetLabel: lowerClasses.get(cleaned.toLowerCase()), supported: true };
  for (const [label, aliases] of Object.entries(LABEL_ALIASES)) {
    if (!lowerClasses.has(String(label).toLowerCase())) continue;
    if (aliases.includes(cleaned)) return { query: raw, cleaned, targetLabel: lowerClasses.get(String(label).toLowerCase()), supported: true };
  }
  return { query: raw, cleaned, targetLabel: null, supported: false };
}

function bearingText(deg) {
  if (deg === null || deg === undefined || !Number.isFinite(Number(deg))) return '';
  const n = Number(deg);
  if (Math.abs(n) <= 5) return '正前方';
  return n < 0 ? `偏左约 ${Math.abs(Math.round(n))}°` : `偏右约 ${Math.round(n)}°`;
}

function detectionText(d) {
  const zh = d.labelZh && d.labelZh !== d.label ? `${d.labelZh}(${d.label})` : d.label;
  const conf = Number.isFinite(Number(d.conf)) ? `置信度 ${Number(d.conf).toFixed(2)}` : '';
  const bearing = bearingText(d.bearingDeg);
  return [zh, conf, bearing].filter(Boolean).join('，');
}

function buildVisionText({ detections, distanceMm, distanceSource, findInfo, queryRaw, cap }) {
  const dist = distanceMm ? `红外距离约 ${Math.round(distanceMm)}mm` : '红外距离不可用';
  if (findInfo) {
    if (!findInfo.supported) {
      return `当前视觉模型不支持识别“${queryRaw}”（不在当前模型类别中），无法确认它是否存在；需要采集数据训练自定义模型或接入 VLM。${dist}。`;
    }
    if (!findInfo.found) {
      return `没有识别到“${queryRaw}”（类别 ${findInfo.targetLabel}）；${dist}。可能没看清或目标不在画面里。`;
    }
    return `识别到“${queryRaw}”：${detectionText(findInfo.detection)}；${dist}。`;
  }
  if (!detections.length) {
    return `画面里没有识别到当前模型支持的物体（0 个检测），可能没看清或画面中没有常见物体；${dist}。`;
  }
  const parts = detections.slice(0, cap || 12).map(detectionText).filter(Boolean);
  return `画面识别到 ${detections.length} 个目标：${parts.join('；')}；${dist}。`;
}

async function seeForChat(device, args = {}, { dbi, sessionId = '', imageBase64 = '', imageSource = '' } = {}) {
  if (!dbi) throw Object.assign(new Error('视觉配置不可用'), { code: 'vision_unavailable' });
  const cfg = settings(dbi);
  const labels = Array.isArray(args.labels) ? args.labels.filter((x) => typeof x === 'string') : cfg.labels;
  const conf = args.conf !== undefined && args.conf !== null && Number.isFinite(Number(args.conf)) ? Number(args.conf) : cfg.conf;
  const cap = Math.max(1, Math.min(50, Number(args.max) || 12));
  let image = null;
  let frameSource = '';
  let frameAgeMs = null;
  let directError = null;
  if (imageBase64) {
    const v = validateImageBase64(imageBase64);
    if (!v.ok) throw Object.assign(new Error(v.error), { code: v.code, status: v.status });
    image = { buffer: v.buffer, width: v.width, height: v.height, ts: Date.now() };
    frameSource = imageSource || 'request_image';
  } else {
    try {
      const f = await frame(device);
      image = { buffer: f.buffer, width: f.width, height: f.height, ts: f.ts };
      frameSource = 'companion';
    } catch (e) {
      directError = e;
      if (e.code === 'vision_privacy_mode') throw e;
      const cached = latestUploadedFrame(device.id);
      if (cached) {
        image = { buffer: cached.buffer, width: cached.width, height: cached.height, ts: cached.ts };
        frameSource = 'uploaded_frame';
        frameAgeMs = Date.now() - cached.ts;
      } else {
        throw Object.assign(new Error(`无法获取机器人画面：${e.message}。请确认 Companion /api/vision/frame 可达，或由 App/Companion 调用 POST /robot/v1/devices/${device.sn}/vision/detect 上传当前帧（30 秒内有效）后重试`), {
          code: e.code === 'vision_frame_endpoint_missing' ? e.code : 'vision_frame_unavailable',
          status: 503,
        });
      }
    }
  }
  const [detOut, sensor] = await Promise.all([
    detectNormalized(dbi, { imageBase64: image.buffer.toString('base64'), labels, conf, width: image.width, height: image.height }),
    readIrDistance(device).catch(() => ({ distanceMm: null, distanceSource: 'unavailable' })),
  ]);
  let detections = detOut.detections.slice();
  if (labels.length) detections = detections.filter((d) => labels.includes(d.label));
  detections = detections.map((d) => Object.assign({}, d, { distanceMm: sensor.distanceMm, distanceSource: sensor.distanceSource }));
  const info = activeModelInfo(dbi);
  let auxClasses = Array.isArray(detOut.auxClasses) ? detOut.auxClasses.slice() : [];
  let auxModel = detOut.auxModel || '';
  let auxReady = detOut.auxReady === true;
  if (!auxClasses.length) {
    const ah = await fetchVisionHealthAux(dbi);
    if (ah.auxClasses.length) { auxClasses = ah.auxClasses; if (!auxModel) auxModel = ah.auxModel; auxReady = true; }
  }
  const supportedClasses = [...new Set([...info.classes, ...auxClasses].map((x) => String(x)))];
  const queryRaw = String(args.label !== undefined ? args.label : (args.target !== undefined ? args.target : (args.query !== undefined ? args.query : ''))).trim();
  let findInfo = null;
  if (queryRaw) {
    const target = resolveVisionTarget(queryRaw, supportedClasses);
    if (!target.supported) {
      findInfo = { query: queryRaw, target: queryRaw, targetLabel: null, supported: false, found: null, matchCount: 0, detection: null, matches: [] };
    } else {
      const matches = detections.filter((d) => String(d.label).toLowerCase() === String(target.targetLabel).toLowerCase());
      findInfo = {
        query: queryRaw, target: queryRaw, targetLabel: target.targetLabel, supported: true,
        found: matches.length > 0, matchCount: matches.length,
        detection: matches[0] || null, matches: matches.slice(0, cap),
      };
    }
  }
  const outDetections = detections.slice(0, cap);
  const text = buildVisionText({ detections, distanceMm: sensor.distanceMm, distanceSource: sensor.distanceSource, findInfo, queryRaw, cap });
  return {
    ok: true,
    ts: detOut.ts || image.ts || Date.now(),
    frameSource,
    frameAgeMs,
    ...(directError && frameSource === 'uploaded_frame' ? { frameFallbackReason: directError.message } : {}),
    width: image.width || detOut.width || cfg.cameraWidth,
    height: image.height || detOut.height || cfg.cameraHeight,
    model: detOut.model,
    classesSource: detOut.classesSource,
    modelName: info.name,
    supportedClassesCount: supportedClasses.length,
    supportedClasses,
    auxModel,
    auxClasses,
    auxReady,
    detections: outDetections,
    totalDetections: detections.length,
    distanceMm: sensor.distanceMm,
    distanceSource: sensor.distanceSource,
    camera: { width: cfg.cameraWidth, height: cfg.cameraHeight, hfovDeg: cfg.hfovDeg, focalLengthPx: cfg.focalLengthPx },
    ...(findInfo || {}),
    text,
  };
}

async function health(dbi) {
  const base = endpoint(dbi);
  if (!base) return { ok: false, error: 'vision endpoint 未配置' };
  try {
    const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(4000) });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d) return { ok: false, error: `HTTP ${r.status}` };
    return d;
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = {
  DEFAULT_HFOV_DEG, DEFAULT_TRACK_IOU, DEFAULT_TRACK_TTL_MS, MAX_IMAGE_BYTES, UPLOAD_CACHE_MS,
  settings, endpoint, frame, detect, see, observe, readIrDistance, readLocalVision, health,
  computeBearingDeg, bboxIou, trackDetections, clearTracks,
  validateImageBase64, activeModelInfo, detectNormalized, parseImageSize,
  cacheUploadedFrame, latestUploadedFrame, clearUploadedFrames,
  resolveVisionTarget, seeForChat, LABEL_ZH,
};
