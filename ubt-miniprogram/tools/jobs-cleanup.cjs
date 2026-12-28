#!/usr/bin/env node
// 精确清理岗位联调测试数据：只删本轮创建的测试用户/会话/班次，不触碰其他账号。
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const dbPath = path.join(__dirname, '..', '..', 'wukong-console', 'data', 'console.db');
const db = new DatabaseSync(dbPath);

const testUsers = db.prepare("SELECT id, nickname FROM app_users WHERE nickname IN ('岗位联调','探针')").all();
const userIds = testUsers.map((u) => u.id);
const sessionIds = userIds.length
  ? db.prepare(`SELECT id FROM job_sessions WHERE app_user_id IN (${userIds.map(() => '?').join(',')})`).all(...userIds).map((s) => s.id)
  : [];
const shiftIds = db.prepare("SELECT id FROM job_shifts WHERE name = 'UI 验收早班' AND device_id = 1").all().map((s) => s.id);

console.log('待清理用户', JSON.stringify(testUsers.map((u) => u.id)));
console.log('待清理会话', sessionIds.length, '待清理班次', shiftIds.length);

db.exec('BEGIN');
try {
  if (sessionIds.length) {
    const marks = sessionIds.map(() => '?').join(',');
    for (const table of ['job_events', 'job_steps', 'job_tool_calls', 'job_observations', 'job_approvals', 'job_artifacts']) {
      db.prepare(`DELETE FROM ${table} WHERE session_id IN (${marks})`).run(...sessionIds);
    }
    db.prepare(`DELETE FROM job_sessions WHERE id IN (${marks})`).run(...sessionIds);
  }
  if (shiftIds.length) {
    db.prepare(`DELETE FROM job_shifts WHERE id IN (${shiftIds.map(() => '?').join(',')})`).run(...shiftIds);
  }
  if (userIds.length) {
    const marks = userIds.map(() => '?').join(',');
    db.prepare(`DELETE FROM handoffs WHERE person_key IN (${marks})`).run(...userIds.map((id) => 'appu_' + id));
    db.prepare(`DELETE FROM app_device_members WHERE user_id IN (${marks})`).run(...userIds);
    db.prepare(`DELETE FROM app_users WHERE id IN (${marks})`).run(...userIds);
  }
  db.prepare("DELETE FROM app_bind_codes WHERE note = 'jobs-e2e'").run();
  db.exec('COMMIT');
  console.log('清理完成');
} catch (e) {
  db.exec('ROLLBACK');
  console.error('清理失败，已回滚：' + e.message);
  process.exitCode = 1;
} finally {
  const left = db.prepare("SELECT COUNT(*) n FROM app_users WHERE nickname IN ('岗位联调','探针')").get().n;
  const leftSessions = sessionIds.length
    ? db.prepare(`SELECT COUNT(*) n FROM job_sessions WHERE id IN (${sessionIds.map(() => '?').join(',')})`).get(...sessionIds).n
    : 0;
  const otherSessions = db.prepare('SELECT COUNT(*) n FROM job_sessions').get().n;
  console.log(`复核：测试用户 ${left}，测试会话 ${leftSessions}，其余会话保留 ${otherSessions}`);
  db.close();
}
