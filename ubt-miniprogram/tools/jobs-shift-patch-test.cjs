#!/usr/bin/env node
// v1.1 复测：排班 PATCH 往返、持久化、jobs schema（默认 vs develop），并准备 UI 截图用测试班次。
// 不打印 token；测试数据由 tools/jobs-cleanup.cjs 精确清理。
const fs = require('fs');
const path = require('path');

const BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const results = [];
const storage = { devOpenid: 'miniapp_jobs_owner' };
const appState = {
  globalData: { deviceId: 0, devices: [], user: null },
  setUser(u) { this.globalData.user = u; },
  setDevices(d) { this.globalData.devices = d; },
  setDevice(id) { this.globalData.deviceId = id; },
};
global.wx = {
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
  getStorageSync: (k) => storage[k],
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: (k) => { delete storage[k]; },
  request({ url, method = 'GET', data, header = {}, success, fail, timeout }) {
    const controller = new AbortController();
    const timer = timeout ? setTimeout(() => controller.abort(), timeout) : null;
    fetch(url, { method, headers: header, body: data === undefined ? undefined : JSON.stringify(data), signal: controller.signal })
      .then(async (res) => {
        const text = await res.text();
        let body = {};
        try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
        success({ statusCode: res.status, data: body, header: res.headers });
      })
      .catch((e) => fail({ errMsg: e.message }))
      .finally(() => { if (timer) clearTimeout(timer); });
  },
  showToast() {},
  reLaunch() {},
};
global.getApp = () => appState;
global.getCurrentPages = () => [{ route: 'pages/home/index' }];

const api = require(path.join(__dirname, '..', 'utils', 'api'));

function check(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

async function ensureDevice(user) {
  let devices = (await api.devices()).devices || [];
  if (!devices.length) {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(__dirname, '..', '..', 'wukong-console', 'data', 'console.db'));
    const device = db.prepare('SELECT id FROM devices WHERE deleted = 0 ORDER BY id LIMIT 1').get();
    if (!device) { db.close(); throw new Error('本地无设备'); }
    const exists = db.prepare('SELECT id FROM app_device_members WHERE user_id = ? AND device_id = ?').get(user.id, device.id);
    if (!exists) {
      db.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)')
        .run(user.id, device.id, 'owner', null, Date.now());
    }
    db.close();
    devices = (await api.devices()).devices || [];
  }
  if (!devices.length) throw new Error('测试账号无设备');
  appState.setDevices(devices);
  appState.setDevice(devices[0].id);
  return devices[0];
}

async function main() {
  api.setBase(BASE);
  const login = await api.autoLogin({ nickname: '岗位联调', consent: true });
  const device = await ensureDevice(login.user);
  check('测试账号与设备就绪', !!device.id, 'device=' + device.id);

  const created = await api.createJobShift({
    name: 'UI 验收早班', jobCode: 'receptionist', deviceId: device.id, cron: '0 9 * * *', enabled: true,
  });
  check('创建测试班次', !!created.id, created.id || '');

  const before = ((await api.jobShifts()).shifts || []).find((s) => s.id === created.id);
  check('初始 enabled=1', !!before && Number(before.enabled) === 1, before ? String(before.enabled) : 'missing');

  const off = await api.updateJobShift(created.id, { enabled: false });
  check('PATCH enabled:false 返回成功', !(off && off.ok === false), JSON.stringify(off).slice(0, 80));
  const afterOff = ((await api.jobShifts()).shifts || []).find((s) => s.id === created.id);
  check('GET 复核 enabled=0', !!afterOff && Number(afterOff.enabled) === 0, afterOff ? String(afterOff.enabled) : 'missing');

  const on = await api.updateJobShift(created.id, { enabled: true });
  check('PATCH enabled:true 返回成功', !(on && on.ok === false), JSON.stringify(on).slice(0, 80));
  const afterOn = ((await api.jobShifts()).shifts || []).find((s) => s.id === created.id);
  check('GET 复核 enabled=1', !!afterOn && Number(afterOn.enabled) === 1, afterOn ? String(afterOn.enabled) : 'missing');

  // 恢复为关闭，供 UI 截图“已关闭”状态
  await api.updateJobShift(created.id, { enabled: false });

  const token = api.getToken();
  const rawDefault = await (await fetch(BASE + '/api/app/v1/jobs', { headers: { Authorization: 'Bearer ' + token } })).json();
  const defaultProps = Object.keys((rawDefault.jobs && rawDefault.jobs[0] && rawDefault.jobs[0].paramsSchema.properties) || {});
  check('默认 jobs schema 仅 area', defaultProps.length === 1 && defaultProps[0] === 'area', JSON.stringify(defaultProps));

  const rawDevelop = await (await fetch(BASE + '/api/app/v1/jobs?develop=1', {
    headers: { Authorization: 'Bearer ' + token, 'x-job-develop': '1' },
  })).json();
  const developProps = Object.keys((rawDevelop.jobs && rawDevelop.jobs[0] && rawDevelop.jobs[0].paramsSchema.properties) || {});
  check('develop schema 含 mock', developProps.indexOf('mock') >= 0, JSON.stringify(developProps));

  const clientJobs = await api.jobs();
  const clientProps = Object.keys((clientJobs.jobs && clientJobs.jobs[0] && clientJobs.jobs[0].paramsSchema.properties) || {});
  check('小程序 develop 请求带 develop 头', clientProps.indexOf('mock') >= 0, JSON.stringify(clientProps));

  const evidence = { at: new Date().toISOString(), shiftId: created.id, deviceId: device.id, defaultProps, developProps, results };
  fs.writeFileSync(path.join(__dirname, '..', 'screenshots', 'jobs-v11-evidence.json'), JSON.stringify(evidence, null, 2));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('v1.1 test error:', e && e.message ? e.message : e); process.exit(2); });
