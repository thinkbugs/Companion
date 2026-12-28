import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';

const endpoint = String(process.argv[2] || 'http://127.0.0.1:8090').replace(/\/+$/, '');
const dbPath = process.env.WC_DB_PATH || '/www/wwwroot/yunbanzhang/data/console.db';
if (!/^https?:\/\//.test(endpoint)) {
  console.error('endpoint 必须以 http(s):// 开头');
  process.exit(2);
}
if (!fs.existsSync(dbPath)) {
  console.error(`数据库不存在：${dbPath}`);
  process.exit(2);
}
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 5000');
const settings = JSON.stringify({ endpoint, conf: 0.35 });
db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('vision', settings);
const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='vision_models'").get();
if (table) {
  const now = Date.now();
  const row = db.prepare("SELECT id FROM vision_models WHERE name = 'yolov8n'").get();
  if (row) {
    db.prepare("UPDATE vision_models SET endpoint=?, status='active', classes_json=? WHERE id=?")
      .run(endpoint, JSON.stringify(['person', 'bottle', 'cup', 'chair', 'cell phone']), row.id);
  } else {
    db.prepare('INSERT INTO vision_models (name, version, classes_json, endpoint, status, created_at) VALUES (?,?,?,?,?,?)')
      .run('yolov8n', '8n', JSON.stringify(['person', 'bottle', 'cup', 'chair', 'cell phone']), endpoint, 'active', now);
  }
}
console.log(JSON.stringify({ ok: true, settings: { endpoint, conf: 0.35 }, db: dbPath }));
