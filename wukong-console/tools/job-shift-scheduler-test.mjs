#!/usr/bin/env node
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const db = require(root + '/server/db');
const { now } = require(root + '/server/util');
const scheduler = require(root + '/server/job-scheduler');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UTC = (y, mo, d, h, mi, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s, 0);

function cleanupSession(sessionId) {
  if (!sessionId) return;
  for (const table of ['job_events', 'job_observations', 'job_artifacts', 'job_tool_calls', 'job_steps', 'job_approvals']) {
    db.run(`DELETE FROM ${table} WHERE session_id = ?`, sessionId);
  }
  db.run('DELETE FROM job_sessions WHERE id = ?', sessionId);
}

(async () => {
  const ts = Date.now();
  const tempCode = `schedtest_${ts}`;
  const tempSn = `SCHEDSTUB-${ts}`;
  const tempShiftIds = [];
  const tempSessionIds = [];
  let tempJobId = null;
  let tempDeviceId = null;
  const report = { ok: false, status: 'FAIL', fakeClock: null, pure: {}, integration: {}, checks: {}, cleanup: {} };
  try {
    // 1) Pure cron/timezone computation tests
    const fakeNow = UTC(2030, 1, 7, 2, 0, 0); // 2030-01-07 10:00:00 Asia/Shanghai (Monday)
    report.fakeClock = { epochMs: fakeNow, iso: new Date(fakeNow).toISOString() };
    assert.equal(scheduler.timezoneOffsetMinutes('Asia/Shanghai'), 480);
    assert.equal(scheduler.timezoneOffsetMinutes('UTC'), 0);
    assert.equal(scheduler.timezoneOffsetMinutes('UTC+08:00'), 480);
    assert.equal(scheduler.timezoneOffsetMinutes('UTC-05:00'), -300);

    const next15 = scheduler.computeNextRun('*/15 * * * *', 'Asia/Shanghai', UTC(2030, 1, 7, 2, 7, 30));
    assert.equal(next15, UTC(2030, 1, 7, 2, 15, 0));
    const nextListRange = scheduler.computeNextRun('0,30 9-10 * * *', 'Asia/Shanghai', UTC(2030, 1, 7, 2, 15, 0));
    assert.equal(nextListRange, UTC(2030, 1, 7, 2, 30, 0));
    const nextAfterWindow = scheduler.computeNextRun('0,30 9-10 * * *', 'Asia/Shanghai', UTC(2030, 1, 7, 2, 30, 0));
    assert.equal(nextAfterWindow, UTC(2030, 1, 8, 1, 0, 0));
    const nextWeekday = scheduler.computeNextRun('0 9 * * 1-5', 'Asia/Shanghai', UTC(2030, 1, 7, 1, 0, 0));
    assert.equal(nextWeekday, UTC(2030, 1, 8, 1, 0, 0));
    const nextUtc = scheduler.computeNextRun('0 9 * * *', 'UTC', UTC(2030, 1, 7, 9, 0, 0));
    assert.equal(nextUtc, UTC(2030, 1, 8, 9, 0, 0));
    const nextOffsetTz = scheduler.computeNextRun('*/15 * * * *', 'UTC+08:00', UTC(2030, 1, 7, 2, 7, 30));
    assert.equal(nextOffsetTz, next15);
    const parsed = scheduler.parseCron('0,30 9-10 */2 1,6 1-5');
    assert.deepEqual(parsed.minute, [0, 30]);
    assert.deepEqual(parsed.hour, [9, 10]);
    assert.equal(parsed.dom.length > 0, true);
    assert.deepEqual(parsed.month, [1, 6]);
    assert.deepEqual(parsed.dow, [1, 2, 3, 4, 5]);
    for (const bad of ['60 * * * *', '* * * *', '*/0 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8']) {
      assert.throws(() => scheduler.parseCron(bad), (e) => e.code === 'invalid_cron', `invalid cron ${bad}`);
    }
    report.pure = {
      pass: true,
      next15: new Date(next15).toISOString(),
      nextListRange: new Date(nextListRange).toISOString(),
      nextAfterWindow: new Date(nextAfterWindow).toISOString(),
      nextWeekday: new Date(nextWeekday).toISOString(),
      nextUtc: new Date(nextUtc).toISOString(),
      invalidCronRejected: 7,
    };

    // 2) Isolated fixtures (future fake time keeps running 8801 scheduler from racing these shifts)
    const dr = db.run(
      'INSERT INTO devices (sn,name,ip,org_id,deleted,activation_status,owner_type,protocol,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      tempSn, '调度测试设备', '127.0.0.1', 1, 0, 'active', 'org', 'companion', now(), now()
    );
    tempDeviceId = Number(dr.lastInsertRowid);
    const jr = db.run(
      'INSERT INTO job_definitions (code,name,role,description,status,current_version,config_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      tempCode, '调度器测试岗位', 'test', '本脚本临时岗位，仅用于调度器测试', 'published', 1, '{}', now(), now()
    );
    tempJobId = Number(jr.lastInsertRowid);
    const manifest = {
      code: tempCode,
      name: '调度器测试岗位',
      role: 'test',
      tools: ['log'],
      steps: [{ seq: 1, kind: 'note', title: '记录调度测试', tool: 'log', args: { event: 'scheduler_shift_test', payload: { source: 'job-shift-scheduler-test' } } }],
    };
    db.run(
      'INSERT INTO job_versions (job_id,version,manifest_json,prompt,tools_json,guards_json,changelog,created_by,created_at,published_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      tempJobId, 1, JSON.stringify(manifest), '', JSON.stringify(['log']), '{}', 'scheduler-test', 'job-shift-scheduler-test', now(), now()
    );

    function addShift({ name, cron, enabled = 1, timezone = 'Asia/Shanghai', params = {}, next_run_at = null, last_run_at = null }) {
      const id = crypto.randomUUID();
      db.run(
        'INSERT INTO job_shifts (id,job_id,device_id,name,cron,timezone,enabled,params_json,last_run_at,next_run_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        id, tempJobId, tempDeviceId, name, cron, timezone, enabled ? 1 : 0, JSON.stringify(params), last_run_at, next_run_at, now(), now()
      );
      tempShiftIds.push(id);
      return id;
    }
    function shiftRow(id) { return db.get('SELECT * FROM job_shifts WHERE id = ?', id); }
    function runAudits(id) {
      return db.all("SELECT * FROM audit_logs WHERE action = 'job.shift.run' AND target = ? ORDER BY id", id)
        .map((a) => ({ id: a.id, detail: JSON.parse(a.detail || '{}') }));
    }
    function tempDeviceSessions() {
      return db.all('SELECT * FROM job_sessions WHERE device_id = ? ORDER BY started_at', tempDeviceId);
    }

    const dueShift = addShift({ name: '到期班次', cron: '* * * * *', params: { mock: true, marker: 'due' }, next_run_at: fakeNow });
    const disabledShift = addShift({ name: '禁用班次', cron: '* * * * *', enabled: 0, params: { mock: true, marker: 'disabled' }, next_run_at: fakeNow });
    const nullShift = addShift({ name: '空next班次', cron: '*/15 * * * *', params: { mock: true, marker: 'null-next' }, next_run_at: null });

    // 3) initShifts fills enabled shifts with NULL next_run_at
    const initRes = scheduler.initShifts(fakeNow);
    const expectedNullNext = UTC(2030, 1, 7, 2, 15, 0);
    assert.ok(initRes.updated.some((u) => u.shiftId === nullShift && u.nextRunAt === expectedNullNext), 'initShifts updates null next');
    assert.equal(shiftRow(nullShift).next_run_at, expectedNullNext);
    assert.equal(shiftRow(dueShift).next_run_at, fakeNow, 'due shift next_run_at unchanged by init');
    report.integration.init = { pass: true, updated: initRes.updated, nullShiftNext: new Date(expectedNullNext).toISOString() };

    // 4) Due tick creates session once, persists last/next and audit
    const tick1 = scheduler.tick(fakeNow);
    assert.equal(tick1.started.length, 1, 'one shift started');
    assert.equal(tick1.started[0].shiftId, dueShift);
    const dueSessionId = tick1.started[0].sessionId;
    assert.ok(dueSessionId);
    tempSessionIds.push(dueSessionId);
    const nextMinute = UTC(2030, 1, 7, 2, 1, 0);
    assert.equal(tick1.started[0].nextRunAt, nextMinute);
    const sRow = shiftRow(dueShift);
    assert.equal(sRow.last_run_at, fakeNow);
    assert.equal(sRow.next_run_at, nextMinute);
    let sess = null;
    for (let i = 0; i < 80; i++) {
      sess = db.get('SELECT * FROM job_sessions WHERE id = ?', dueSessionId);
      if (sess && ['completed', 'failed', 'aborted'].includes(sess.status)) break;
      await sleep(50);
    }
    assert.equal(sess.status, 'completed', 'triggered session completed');
    const sParams = JSON.parse(sess.params_json || '{}');
    assert.equal(sParams.marker, 'due');
    assert.equal(sParams.mock, true);
    assert.equal(sess.job_id, tempJobId);
    assert.equal(sess.goal, '调度器测试岗位');
    const dueCalls = db.get('SELECT COUNT(*) c FROM job_tool_calls WHERE session_id = ?', dueSessionId).c;
    const dueEvents = db.get('SELECT COUNT(*) c FROM job_events WHERE session_id = ?', dueSessionId).c;
    assert.equal(dueCalls, 1);
    assert.ok(dueEvents >= 4);
    const audits1 = runAudits(dueShift);
    assert.equal(audits1.length, 1);
    assert.equal(audits1[0].detail.outcome, 'started');
    assert.equal(audits1[0].detail.sessionId, dueSessionId);
    assert.equal(audits1[0].detail.nextRunAt, nextMinute);
    report.integration.due = {
      pass: true, sessionId: dueSessionId, sessionStatus: sess.status, params: sParams,
      lastRunAt: sRow.last_run_at, nextRunAt: sRow.next_run_at, toolCalls: dueCalls, events: dueEvents,
      audit: audits1[0],
    };

    // 5) Idempotency: same minute does not start duplicate (next_run_at future; stale next_run_at guarded by last_run minute)
    const tickIdle = scheduler.tick(fakeNow + 1000);
    assert.equal(tickIdle.started.length, 0, 'no duplicate on next tick');
    assert.equal(tempDeviceSessions().length, 1);
    db.run('UPDATE job_shifts SET next_run_at = ? WHERE id = ?', fakeNow, dueShift);
    const tickDup = scheduler.tick(fakeNow + 5000);
    assert.equal(tickDup.started.length, 0, 'same-minute duplicate skipped');
    assert.ok(tickDup.skipped.some((x) => x.shiftId === dueShift && x.reason === 'duplicate_minute'));
    assert.equal(tempDeviceSessions().length, 1, 'still one session');
    assert.equal(shiftRow(dueShift).next_run_at, nextMinute);
    assert.equal(runAudits(dueShift).some((a) => a.detail.reason === 'duplicate_minute' && a.detail.outcome === 'skipped'), true);
    report.integration.idempotent = {
      pass: true, tickIdleStarted: tickIdle.started.length, tickDupStarted: tickDup.started.length,
      tickDupSkipped: tickDup.skipped.filter((x) => x.shiftId === dueShift),
      sessionCount: tempDeviceSessions().length, nextRunAt: shiftRow(dueShift).next_run_at,
    };

    // 6) Disabled shift not triggered
    const tickDisabled = scheduler.tick(fakeNow + 10000);
    assert.equal(tickDisabled.started.some((x) => x.shiftId === disabledShift), false);
    assert.equal(tickDisabled.skipped.some((x) => x.shiftId === disabledShift), false);
    assert.equal(shiftRow(disabledShift).next_run_at, fakeNow);
    assert.equal(runAudits(disabledShift).length, 0);
    report.integration.disabled = { pass: true, nextRunAt: shiftRow(disabledShift).next_run_at, audits: 0 };

    // 7) Device busy skip + reschedule + audit
    const busySid = crypto.randomUUID();
    tempSessionIds.push(busySid);
    db.run(
      'INSERT INTO job_sessions (id,job_id,job_version,device_id,app_user_id,status,goal,params_json,context_json,plan_json,started_at,last_heartbeat_at,resume_count) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0)',
      busySid, tempJobId, 1, tempDeviceId, null, 'running', '忙碌会话', '{"marker":"busy-holder"}', '{}', '{}', now(), now()
    );
    const busyNow = fakeNow + 60000;
    db.run('UPDATE job_shifts SET next_run_at = ? WHERE id = ?', busyNow, dueShift);
    const tickBusy = scheduler.tick(busyNow);
    assert.equal(tickBusy.started.length, 0, 'busy device no new session');
    const busySkip = tickBusy.skipped.find((x) => x.shiftId === dueShift);
    assert.ok(busySkip && busySkip.reason === 'device_busy', 'device_busy skip reported');
    assert.equal(busySkip.activeSessionId, busySid);
    assert.equal(shiftRow(dueShift).last_run_at, busyNow);
    assert.equal(shiftRow(dueShift).next_run_at, UTC(2030, 1, 7, 2, 2, 0));
    assert.equal(tempDeviceSessions().length, 2, 'no third session created while busy');
    const busyAudit = runAudits(dueShift).find((a) => a.detail.reason === 'device_busy');
    assert.ok(busyAudit && busyAudit.detail.outcome === 'skipped');
    report.integration.device_busy = {
      pass: true, skipped: busySkip, lastRunAt: shiftRow(dueShift).last_run_at,
      nextRunAt: shiftRow(dueShift).next_run_at, sessionCount: tempDeviceSessions().length,
      audit: busyAudit,
    };
    cleanupSession(busySid);

    // 8) Job offline skip
    db.run('UPDATE job_shifts SET enabled = 0 WHERE id = ?', dueShift);
    db.run("UPDATE job_definitions SET status = 'offline' WHERE id = ?", tempJobId);
    const offlineShift = addShift({ name: '下线岗位班次', cron: '* * * * *', params: { mock: true, marker: 'offline' }, next_run_at: fakeNow + 120000 });
    const tickOffline = scheduler.tick(fakeNow + 120000);
    assert.equal(tickOffline.started.length, 0);
    const offlineSkip = tickOffline.skipped.find((x) => x.shiftId === offlineShift);
    assert.ok(offlineSkip && offlineSkip.reason === 'job_offline');
    assert.equal(shiftRow(offlineShift).next_run_at, UTC(2030, 1, 7, 2, 3, 0));
    assert.equal(runAudits(offlineShift).some((a) => a.detail.outcome === 'skipped' && a.detail.reason === 'job_offline'), true);
    assert.equal(tempDeviceSessions().length, 1, 'no new session for offline job');
    report.integration.job_offline = { pass: true, skipped: offlineSkip, nextRunAt: shiftRow(offlineShift).next_run_at, sessionCount: tempDeviceSessions().length };

    // 9) Device disabled skip
    db.run("UPDATE job_definitions SET status = 'published' WHERE id = ?", tempJobId);
    db.run("UPDATE devices SET activation_status = 'disabled' WHERE id = ?", tempDeviceId);
    const devDisabledShift = addShift({ name: '禁用设备班次', cron: '* * * * *', params: { mock: true, marker: 'dev-disabled' }, next_run_at: fakeNow + 180000 });
    const tickDevDisabled = scheduler.tick(fakeNow + 180000);
    assert.equal(tickDevDisabled.started.length, 0);
    const devDisabledSkip = tickDevDisabled.skipped.find((x) => x.shiftId === devDisabledShift);
    assert.ok(devDisabledSkip && devDisabledSkip.reason === 'device_disabled');
    assert.equal(shiftRow(devDisabledShift).next_run_at, UTC(2030, 1, 7, 2, 4, 0));
    assert.equal(runAudits(devDisabledShift).some((a) => a.detail.outcome === 'skipped' && a.detail.reason === 'device_disabled'), true);
    report.integration.device_disabled = { pass: true, skipped: devDisabledSkip, nextRunAt: shiftRow(devDisabledShift).next_run_at };

    // 10) Bad cron isolated (does not throw / does not stop other shifts)
    const badCronShift = addShift({ name: '非法cron班次', cron: '60 * * * *', params: { mock: true, marker: 'bad-cron' }, next_run_at: fakeNow + 240000 });
    const tickBad = scheduler.tick(fakeNow + 240000);
    assert.ok(tickBad.errors.some((x) => x.shiftId === badCronShift && x.code === 'invalid_cron'));
    assert.equal(shiftRow(badCronShift).next_run_at, fakeNow + 240000, 'invalid cron row untouched/isolated');
    report.integration.error_isolation = { pass: true, errors: tickBad.errors.filter((x) => x.shiftId === badCronShift), started: tickBad.started.length };

    // 11) recomputeShift for enable + cron change + disable
    db.run('UPDATE job_shifts SET enabled = 1 WHERE id = ?', disabledShift);
    const recEnabled = scheduler.recomputeShift(disabledShift, fakeNow);
    assert.equal(recEnabled.ok, true);
    assert.equal(recEnabled.nextRunAt, nextMinute);
    assert.equal(shiftRow(disabledShift).next_run_at, nextMinute);
    db.run("UPDATE job_shifts SET cron = '*/15 * * * *', enabled = 1 WHERE id = ?", disabledShift);
    const recCron = scheduler.recomputeShift(disabledShift, fakeNow);
    assert.equal(recCron.nextRunAt, UTC(2030, 1, 7, 2, 15, 0));
    db.run('UPDATE job_shifts SET enabled = 0 WHERE id = ?', disabledShift);
    const recDisabled = scheduler.recomputeShift(disabledShift, fakeNow);
    assert.equal(recDisabled.ok, true);
    assert.equal(recDisabled.nextRunAt, null);
    assert.equal(shiftRow(disabledShift).next_run_at, null);
    report.integration.recompute = { pass: true, enabledNext: new Date(recEnabled.nextRunAt).toISOString(), cronNext: new Date(recCron.nextRunAt).toISOString(), disabledNext: recDisabled.nextRunAt };

    report.ok = true;
    report.status = 'PASS';
  } catch (e) {
    report.error = e.stack || e.message;
  } finally {
    for (const sid of tempSessionIds) cleanupSession(sid);
    if (tempShiftIds.length) {
      const placeholders = tempShiftIds.map(() => '?').join(',');
      db.run(`DELETE FROM audit_logs WHERE action = 'job.shift.run' AND target IN (${placeholders})`, ...tempShiftIds);
      db.run(`DELETE FROM job_shifts WHERE id IN (${placeholders})`, ...tempShiftIds);
    }
    if (tempJobId) {
      db.run('DELETE FROM job_versions WHERE job_id = ?', tempJobId);
      db.run('DELETE FROM job_definitions WHERE id = ?', tempJobId);
    }
    if (tempDeviceId) db.run('DELETE FROM devices WHERE id = ?', tempDeviceId);
    report.cleanup = {
      sessionsRemaining: tempSessionIds.reduce((n, id) => n + db.get('SELECT COUNT(*) c FROM job_sessions WHERE id = ?', id).c, 0),
      eventsRemaining: tempSessionIds.reduce((n, id) => n + db.get('SELECT COUNT(*) c FROM job_events WHERE session_id = ?', id).c, 0),
      shiftsRemaining: tempShiftIds.length ? db.get(`SELECT COUNT(*) c FROM job_shifts WHERE id IN (${tempShiftIds.map(() => '?').join(',')})`, ...tempShiftIds).c : 0,
      auditRemaining: tempShiftIds.length ? db.get(`SELECT COUNT(*) c FROM audit_logs WHERE action = 'job.shift.run' AND target IN (${tempShiftIds.map(() => '?').join(',')})`, ...tempShiftIds).c : 0,
      tempJobRemaining: tempJobId ? db.get('SELECT COUNT(*) c FROM job_definitions WHERE id = ?', tempJobId).c : 0,
      tempDeviceRemaining: tempDeviceId ? db.get('SELECT COUNT(*) c FROM devices WHERE id = ?', tempDeviceId).c : 0,
      publishedJobs: db.get("SELECT COUNT(*) c FROM job_definitions WHERE status = 'published'").c,
      existingEvidenceSessions: ['f4667ac0-e5b8-4de6-87f2-f5a3c50b087a', 'ddaca1f4-0358-47ed-9344-8f38b8b0b6b2', 'e8f750e6-e0be-4745-81db-56c138efbbc6']
        .every((id) => !!db.get('SELECT 1 x FROM job_sessions WHERE id = ?', id)),
    };
    if (Object.entries(report.cleanup).some(([k, v]) => !['publishedJobs', 'existingEvidenceSessions'].includes(k) && v !== 0)) {
      report.ok = false;
      report.status = 'FAIL';
      report.error = (report.error ? report.error + '; ' : '') + 'cleanup incomplete';
    }
  }
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
})();
