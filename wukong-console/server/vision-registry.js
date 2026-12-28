'use strict';

const fs = require('fs');
const path = require('path');
const config = require('./config');

const DEFAULT_COCO_CLASSES = [
  'person', 'bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'boat', 'traffic light',
  'fire hydrant', 'stop sign', 'parking meter', 'bench', 'bird', 'cat', 'dog', 'horse', 'sheep', 'cow',
  'elephant', 'bear', 'zebra', 'giraffe', 'backpack', 'umbrella', 'handbag', 'tie', 'suitcase', 'frisbee',
  'skis', 'snowboard', 'sports ball', 'kite', 'baseball bat', 'baseball glove', 'skateboard', 'surfboard',
  'tennis racket', 'bottle', 'wine glass', 'cup', 'fork', 'knife', 'spoon', 'bowl', 'banana', 'apple',
  'sandwich', 'orange', 'broccoli', 'carrot', 'hot dog', 'pizza', 'donut', 'cake', 'chair', 'couch',
  'potted plant', 'bed', 'dining table', 'toilet', 'tv', 'laptop', 'mouse', 'remote', 'keyboard',
  'cell phone', 'microwave', 'oven', 'toaster', 'sink', 'refrigerator', 'book', 'clock', 'vase',
  'scissors', 'teddy bear', 'hair drier', 'toothbrush',
];

const DEFAULT_MODEL_PATH = path.join(config.ROOT, 'vision', 'yolov8n.onnx');

function registryError(message, code) {
  return Object.assign(new Error(message), { code });
}

function normalizeClasses(data) {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    if (data.classes !== undefined) data = data.classes;
    else if (data.names !== undefined) data = data.names;
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const keys = Object.keys(data);
    if (!keys.length || keys.some((k) => !/^\d+$/.test(k))) throw registryError('classes JSON 映射键必须为数字字符串', 'invalid_classes');
    data = keys.sort((a, b) => Number(a) - Number(b)).map((k) => data[k]);
  }
  if (!Array.isArray(data) || !data.length) throw registryError('classes 必须为非空字符串数组', 'invalid_classes');
  const names = [];
  const seen = new Set();
  for (const item of data) {
    if (typeof item !== 'string' || !item.trim()) throw registryError('classes 项必须为非空字符串', 'invalid_classes');
    const name = item.trim();
    if (seen.has(name)) throw registryError(`classes 重复：${name}`, 'invalid_classes');
    seen.add(name);
    names.push(name);
  }
  return names;
}

function resolveLocalFile(input, exts, label = '文件') {
  const raw = String(input || '').trim();
  if (!raw) throw registryError(`${label}路径必填`, 'invalid_path');
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(config.ROOT, raw);
  let st = null;
  try { st = fs.statSync(abs); } catch { st = null; }
  if (!st || !st.isFile()) throw registryError(`${label}不存在：${raw}`, 'file_not_found');
  const ext = path.extname(abs).toLowerCase();
  if (Array.isArray(exts) && exts.length && !exts.includes(ext)) {
    throw registryError(`${label}扩展名必须为 ${exts.join('/')}`, 'invalid_extension');
  }
  return abs;
}

function parseClassesFile(filePath) {
  let data;
  try { data = JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch (e) { throw registryError(`classes 文件解析失败：${e.message}`, 'invalid_classes'); }
  return normalizeClasses(data);
}

function parseClassesJson(text) {
  let data;
  try { data = JSON.parse(String(text || '[]')); }
  catch (e) { throw registryError(`classes_json 解析失败：${e.message}`, 'invalid_classes'); }
  return normalizeClasses(data);
}

function ensureDefaultModel(db, settings = {}) {
  const ts = Date.now();
  const endpoint = String(settings.endpoint || '').trim().replace(/\/+$/, '');
  let row = db.get("SELECT * FROM vision_models WHERE name = 'yolov8n'");
  if (!row) {
    db.run(
      'INSERT INTO vision_models (name,version,classes_json,endpoint,status,model_path,classes_file,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'yolov8n', '8n', JSON.stringify(DEFAULT_COCO_CLASSES), endpoint, endpoint ? 'active' : 'disabled', DEFAULT_MODEL_PATH, '', ts, ts
    );
    row = db.get("SELECT * FROM vision_models WHERE name = 'yolov8n'");
  } else if (!row.model_path) {
    db.run(
      "UPDATE vision_models SET model_path=?, classes_json=?, updated_at=? WHERE id=?",
      DEFAULT_MODEL_PATH, JSON.stringify(DEFAULT_COCO_CLASSES), ts, row.id
    );
    row = db.get('SELECT * FROM vision_models WHERE id = ?', row.id);
  } else if (!row.updated_at) {
    db.run('UPDATE vision_models SET updated_at=? WHERE id=?', ts, row.id);
    row = db.get('SELECT * FROM vision_models WHERE id = ?', row.id);
  }
  return row;
}

function modelView(row) {
  if (!row) return null;
  let classes = [];
  try { classes = normalizeClasses(JSON.parse(row.classes_json || '[]')); } catch { classes = []; }
  return Object.assign({}, row, {
    classes,
    classesCount: classes.length,
    active: row.status === 'active',
    model_path: row.model_path || '',
    classes_file: row.classes_file || '',
  });
}

module.exports = {
  DEFAULT_COCO_CLASSES, DEFAULT_MODEL_PATH,
  normalizeClasses, resolveLocalFile, parseClassesFile, parseClassesJson,
  ensureDefaultModel, modelView,
};
