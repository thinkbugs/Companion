import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const config = require('../server/config');

if (!process.argv.includes('--yes')) {
  console.error('回滚会覆盖 data/console.db。请先停止后台服务，再执行：node tools/v25-rollback.mjs --yes');
  process.exit(2);
}

const dir = path.join(config.DATA_DIR, 'backups');
const files = fs.readdirSync(dir).filter((f) => /^pre-v25-\d+\.db$/.test(f)).sort();
if (!files.length) {
  console.error('未找到 pre-v25 备份，拒绝回滚');
  process.exit(2);
}
const source = path.join(dir, files[files.length - 1]);
const dbPath = path.join(config.DATA_DIR, 'console.db');
const header = Buffer.alloc(16);
const fd = fs.openSync(source, 'r');
fs.readSync(fd, header, 0, 16, 0);
fs.closeSync(fd);
if (!header.toString('utf8').startsWith('SQLite format 3')) {
  console.error(`备份不是有效 SQLite：${source}`);
  process.exit(2);
}
const pre = path.join(dir, `pre-rollback-${Date.now()}.db`);
if (fs.existsSync(dbPath)) fs.copyFileSync(dbPath, pre);
for (const suffix of ['-wal', '-shm']) fs.rmSync(dbPath + suffix, { force: true });
fs.copyFileSync(source, dbPath);
console.log(JSON.stringify({ ok: true, restoredFrom: source, currentBackup: pre }, null, 2));
