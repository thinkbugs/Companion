#!/usr/bin/env node
// C8 v2 小程序验证：真实 8801 只读 GET 版本历史（临时设备/用户）+ 临时代理模拟空/403/404/502。
// 不触碰主设备 #1，不写真实 C8 数据；结束后精确清理临时设备/用户/成员/会话。
const fs = require('fs');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');

const REAL_BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = path.join(SHOTS, 'jobs-skill-market-v2-evidence.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

let tempDeviceId = 0;
let tempDeviceName = 'C8v2临时测试设备';
let overrideVersions = '';
let versionsDelay = 0;
let versionCalls = [];

function check(name, ok, detail, consoleErrs) {
  const errs = consoleErrs || [];
  results.push({ name, ok, detail: detail || '', consoleErrors: errs });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}${errs.length ? '  · consoleError=' + errs[0] : ''}`);
}
function dbOpen() { return new DatabaseSync(path.join(ROOT, '..', 'wukong-console', 'data', 'console.db')); }
async function dataOf(page) {
  if (!page) return {};
  return (typeof page.data === 'function' ? await page.data() : page.data) || {};
}
async function realApi(token, method, p, data) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(REAL_BASE + p, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
}
async function appLogin(devOpenid, nickname) {
  const res = await fetch(REAL_BASE + '/api/app/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid, nickname, consent: true }),
  });
  const body = await res.json();
  if (!body.token || !body.user) throw new Error('dev login failed ' + res.status);
  return { token: body.token, user: body.user };
}
async function forwardReal(req, res, raw) {
  const headers = {};
  if (req.headers.authorization) headers.Authorization = req.headers.authorization;
  if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
  const fr = await fetch(REAL_BASE + req.url, {
    method: req.method, headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : raw,
  });
  const buf = Buffer.from(await fr.arrayBuffer());
  res.writeHead(fr.status, { 'Content-Type': fr.headers.get('content-type') || 'application/json' });
  res.end(buf);
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;
    const method = req.method || 'GET';
    const sendJson = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
    try {
      const mV = /^\/api\/app\/v1\/skill-market\/catalog\/([^/]+)\/versions$/.exec(p);
      if (mV && method === 'GET' && tempDeviceId) {
        const skillKey = decodeURIComponent(mV[1]);
        versionCalls.push({ skillKey, deviceId: u.searchParams.get('deviceId'), query: u.search || '' });
        if (versionsDelay) await sleep(versionsDelay);
        if (overrideVersions === 'empty') {
          sendJson(200, {
            ok: true, deviceId: tempDeviceId, deviceName: tempDeviceName, skillKey,
            current: { version: '1.0.0', changelog: '', compatibility: '', category: '', icon: '', updatedAt: Date.now() },
            versions: [],
          });
          return;
        }
        if (overrideVersions === '403') {
          sendJson(403, { ok: false, error: '无权访问该设备' });
          return;
        }
        if (overrideVersions === '404') {
          sendJson(404, { ok: false, code: 'skill_not_found', error: '技能不存在' });
          return;
        }
        if (overrideVersions === '502') {
          sendJson(502, { ok: false, code: 'versions_unavailable', error: '版本历史服务暂不可用（模拟 502）' });
          return;
        }
      }
      await forwardReal(req, res, raw);
    } catch (e) {
      sendJson(502, { ok: false, error: '代理转发失败：' + e.message });
    }
  });
});

async function waitForData(mini, predicate, timeout, label) {
  const start = Date.now();
  let last = {};
  while (Date.now() - start < timeout) {
    const page = await mini.currentPage();
    last = await dataOf(page);
    if (predicate(last)) return { page, data: last };
    await sleep(240);
  }
  return { page: await mini.currentPage(), data: last, timedOut: label || '' };
}

let cleanupContext = null;
function cleanupPrecise() {
  if (!cleanupContext || cleanupContext.done) return null;
  cleanupContext.done = true;
  const { ownerId, outsiderId, deviceId, baselineSessions } = cleanupContext;
  const cdb = dbOpen();
  const del = (sql, ...args) => Number(cdb.prepare(sql).run(...args).changes || 0);
  const changes = {};
  changes.skillInstalls = del('DELETE FROM skill_installs WHERE device_id = ?', deviceId);
  changes.skillRatings = del('DELETE FROM skill_ratings WHERE device_id = ?', deviceId);
  changes.auditLogs = del("DELETE FROM audit_logs WHERE app_user_id IN (?,?) AND action LIKE 'app.skill_market.%'", ownerId, outsiderId);
  changes.members = del('DELETE FROM app_device_members WHERE device_id = ?', deviceId);
  changes.sessions = del('DELETE FROM app_sessions WHERE user_id IN (?,?)', ownerId, outsiderId);
  changes.users = del('DELETE FROM app_users WHERE id IN (?,?)', ownerId, outsiderId);
  changes.device = del('DELETE FROM devices WHERE id = ?', deviceId);
  const verify = {
    deviceLeft: cdb.prepare('SELECT COUNT(*) n FROM devices WHERE id = ?').get(deviceId).n,
    usersLeft: cdb.prepare('SELECT COUNT(*) n FROM app_users WHERE id IN (?,?)').get(ownerId, outsiderId).n,
    membersLeft: cdb.prepare('SELECT COUNT(*) n FROM app_device_members WHERE device_id = ?').get(deviceId).n,
    installsLeft: cdb.prepare('SELECT COUNT(*) n FROM skill_installs WHERE device_id = ?').get(deviceId).n,
    ratingsLeft: cdb.prepare('SELECT COUNT(*) n FROM skill_ratings WHERE device_id = ?').get(deviceId).n,
    auditLeft: cdb.prepare("SELECT COUNT(*) n FROM audit_logs WHERE app_user_id IN (?,?) AND action LIKE 'app.skill_market.%'").get(ownerId, outsiderId).n,
    sessionsLeft: cdb.prepare('SELECT COUNT(*) n FROM app_sessions WHERE user_id IN (?,?)').get(ownerId, outsiderId).n,
    baselineSessions,
    sessionsTotal: cdb.prepare('SELECT COUNT(*) n FROM app_sessions').get().n,
    device1Intact: !!cdb.prepare('SELECT id FROM devices WHERE id = 1 AND deleted = 0').get(),
    skillVersionsCount: cdb.prepare('SELECT COUNT(*) n FROM skill_versions').get().n,
  };
  cdb.close();
  return { changes, verify };
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  const ts = Date.now();
  const tempSn = 'C8V2MINI-' + ts;
  const db = dbOpen();
  const baselineSessions = db.prepare('SELECT COUNT(*) n FROM app_sessions').get().n;
  const baselineVersions = db.prepare('SELECT COUNT(*) n FROM skill_versions').get().n;
  const ins = db.prepare('INSERT INTO devices (sn,name,org_id,deleted,created_at,protocol,settings,owner_type,activation_status) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(tempSn, tempDeviceName, 1, 0, ts, 'mini', '{}', 'org', 'active');
  tempDeviceId = Number(ins.lastInsertRowid);
  db.close();
  const owner = await appLogin('miniapp_c8v2_owner_' + ts, 'C8v2主人');
  const outsider = await appLogin('miniapp_c8v2_outsider_' + ts, 'C8v2非成员');
  cleanupContext = { ownerId: owner.user.id, outsiderId: outsider.user.id, deviceId: tempDeviceId, baselineSessions, done: false };
  const db2 = dbOpen();
  db2.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(owner.user.id, tempDeviceId, 'owner', null, ts);
  db2.close();
  check('setup 临时设备/用户', true, `device=${tempDeviceId}(${tempDeviceName}) owner=${owner.user.id} outsider=${outsider.user.id} baselineVersions=${baselineVersions}`);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const proxyBase = 'http://127.0.0.1:' + port;

  // ---------- A) 真实 8801 只读 GET 版本列表 + 鉴权/错误码 ----------
  const versionsPath = (key, dev) => `/api/app/v1/skill-market/catalog/${encodeURIComponent(key)}/versions${dev === undefined ? '' : '?deviceId=' + dev}`;
  const anon = await realApi('', 'GET', versionsPath('get_weather', tempDeviceId));
  check('真实 API versions 未登录 401', anon.status === 401, `status=${anon.status}`);
  const noDevice = await realApi(owner.token, 'GET', versionsPath('get_weather'));
  check('真实 API versions 缺 deviceId 400 device_required', noDevice.status === 400 && noDevice.body.code === 'device_required',
    `status=${noDevice.status} code=${noDevice.body.code || ''}`);
  const nonMember = await realApi(outsider.token, 'GET', versionsPath('get_weather', tempDeviceId));
  check('真实 API versions 非成员 403', nonMember.status === 403, `status=${nonMember.status} code=${nonMember.body.code || ''}`);
  const missingSkill = await realApi(owner.token, 'GET', versionsPath('no_such_skill_c8v2', tempDeviceId));
  check('真实 API versions 技能不存在 404 skill_not_found', missingSkill.status === 404 && missingSkill.body.code === 'skill_not_found',
    `status=${missingSkill.status} code=${missingSkill.body.code || ''} error=${missingSkill.body.error || ''}`);
  const realVersions = await realApi(owner.token, 'GET', versionsPath('get_weather', tempDeviceId));
  const rv = realVersions.body || {};
  const realList = Array.isArray(rv.versions) ? rv.versions : [];
  const realCur = rv.current || {};
  const rowFieldsOk = realList.every((row) => row && typeof row.version === 'string' && typeof row.action === 'string' &&
    typeof row.changelog === 'string' && typeof row.compatibility === 'string' && Number(row.createdAt) > 0 && row.id !== undefined);
  check('真实 API versions owner 200 契约结构（只读）',
    realVersions.status === 200 && rv.ok === true && rv.deviceId === tempDeviceId && rv.skillKey === 'get_weather' && !!rv.deviceName &&
    !!realCur.version && typeof realCur.changelog === 'string' && typeof realCur.compatibility === 'string' &&
    realList.length >= 1 && rowFieldsOk && realList.some((x) => x.version === realCur.version),
    `status=${realVersions.status} current=${realCur.version || ''} versions=${realList.length} actions=${realList.map((x) => x.action).join(',')} rowFieldsOk=${rowFieldsOk}`);
  const realCatalog = await realApi(owner.token, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${tempDeviceId}`);
  const catItems = Array.isArray(realCatalog.body.catalog) ? realCatalog.body.catalog : [];
  const catWeather = catItems.find((x) => x.skillKey === 'get_weather');
  check('真实 catalog 契约保持（26 项 + 最新版本/评分字段）',
    realCatalog.status === 200 && catItems.length === 26 && !!catWeather && typeof catWeather.version === 'string' &&
    typeof catWeather.changelog === 'string' && typeof catWeather.compatibility === 'string' && catWeather.rating && catWeather.deviceRating &&
    typeof catWeather.rating.count === 'number' && typeof catWeather.deviceRating.count === 'number',
    `catalog=${catItems.length} weatherVersion=${catWeather && catWeather.version} rating=${JSON.stringify(catWeather && catWeather.rating)}`);

  // ---------- B) 开发者工具 UI ----------
  const mini = await automator.connect({ wsEndpoint: WS });
  const consoleErrors = [];
  mini.on('console', (m) => { if (m && m.type === 'error') consoleErrors.push(String((m.args || []).join(' ')).slice(0, 220)); });
  mini.on('exception', (m) => consoleErrors.push('EXCEPTION ' + JSON.stringify(m).slice(0, 220)));
  try { await mini.mockWxMethod('showModal', { confirm: true, cancel: false }); } catch (e) { /* ignore */ }
  await mini.callWxMethod('setStorageSync', 'apiBase', proxyBase);
  await mini.callWxMethod('setStorageSync', 'appToken', owner.token);
  await mini.callWxMethod('setStorageSync', 'appUser', owner.user || null);
  await mini.callWxMethod('setStorageSync', 'deviceId', tempDeviceId);
  const openMarket = async () => {
    await mini.reLaunch('/pages/home/index'); await sleep(750);
    await mini.reLaunch('/pages/skills/market/index'); await sleep(1200);
    return waitForData(mini, (x) => x.loading === false && (x.catalog || []).length > 0, 15000, 'market-load');
  };
  const refreshUi = async (fn, predicate, timeout) => {
    if (fn) await fn();
    return waitForData(mini, predicate, timeout || 9000, 'market-refresh');
  };
  const itemOf = (data, key) => (data.catalog || []).find((x) => x.skillKey === key) || (data.filtered || []).find((x) => x.skillKey === key) || null;
  const cardOf = async (r, key) => {
    const idx = (r.data.filtered || []).findIndex((x) => x.skillKey === key);
    if (idx < 0) return null;
    const cards = await r.page.$$('.skill-card');
    return cards[idx] || null;
  };
  const toggleOf = async (r, key) => {
    const card = await cardOf(r, key);
    return card ? await card.$('.version-toggle') : null;
  };
  const refreshLinkOf = async (r, key) => {
    const card = await cardOf(r, key);
    if (!card) return null;
    const links = await card.$$('.version-link');
    for (const l of links) {
      let t = ''; try { t = await l.text(); } catch (e) { t = ''; }
      if (String(t || '').indexOf('刷新') >= 0) return l;
    }
    return null;
  };
  const retryLinkOf = async (r, key) => {
    const card = await cardOf(r, key);
    if (!card) return null;
    const links = await card.$$('.version-error .version-link');
    return links[0] || null;
  };
  const search = async (r, kw) => {
    const inp = await r.page.$('.skill-search');
    if (inp && typeof inp.input === 'function') await inp.input(kw);
    else if (inp) await inp.trigger('input', { detail: { value: kw } });
    await sleep(500);
    r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  };
  const cardText = async (r, key) => {
    const c = await cardOf(r, key);
    if (!c) return '';
    try { return await c.text(); } catch (e) { return ''; }
  };
  let mark = consoleErrors.length;
  const errsSince = (n) => consoleErrors.slice(n);

  // 1) 目录加载：不预取版本接口；入口/原控件保留
  versionCalls = [];
  let r = await openMarket();
  let d = r.data;
  let page = r.page;
  const cards = await page.$$('.skill-card');
  const toggles = await page.$$('.version-toggle');
  const weatherCardText = await cardText(r, 'get_weather');
  check('UI 目录加载且不预取版本历史（按需）',
    d.loading === false && !d.error && (d.catalog || []).length === 26 && versionCalls.length === 0 && cards.length === 26 && toggles.length === 26,
    `catalog=${(d.catalog || []).length} cards=${cards.length} toggles=${toggles.length} versionCalls=${versionCalls.length}`, errsSince(mark)); mark = consoleErrors.length;
  const getWeather0 = itemOf(d, 'get_weather');
  check('UI 原卡片契约/控件保持（状态、操作、评分）',
    !!getWeather0 && getWeather0.installed === true && getWeather0.effectiveEnabled === true && getWeather0.stateText === '生效中' &&
    /查看版本历史/.test(weatherCardText) && /当前 v/.test(weatherCardText) &&
    (await page.$$('.skill-rate-box')).length > 0 && (await page.$$('.star')).length >= 5 && (await page.$$('.skill-comment')).length > 0,
    `state=${getWeather0 && getWeather0.stateText} hasToggle=${/查看版本历史/.test(weatherCardText)} hasRateBox=${(await page.$$('.skill-rate-box')).length > 0}`, errsSince(mark)); mark = consoleErrors.length;

  // 2) 原有搜索/分类筛选回归
  await search(r, '天气');
  let filtered = r.data.filtered || [];
  check('UI 原搜索筛选保持', r.data.searchKeyword === '天气' && filtered.length === 1 && filtered[0].skillKey === 'get_weather',
    `filtered=${filtered.map((x) => x.name).join(',')}`, errsSince(mark)); mark = consoleErrors.length;
  await search(r, '');
  const chips = await r.page.$$('.chip');
  let catName = '';
  for (const c of chips) {
    let t = ''; try { t = await c.text(); } catch (e) { t = ''; }
    if (t && t.indexOf('全部') !== 0) { catName = t.split(' ')[0]; await c.tap(); break; }
  }
  await sleep(450); page = await mini.currentPage(); d = await dataOf(page);
  const catFiltered = d.filtered || [];
  check('UI 原分类筛选保持', !!catName && d.activeCategory === catName && catFiltered.length > 0 && catFiltered.every((x) => x.category === catName),
    `category=${catName} filtered=${catFiltered.length}`, errsSince(mark)); mark = consoleErrors.length;
  for (const c of await page.$$('.chip')) {
    let t = ''; try { t = await c.text(); } catch (e) { t = ''; }
    if (t.indexOf('全部') === 0) { await c.tap(); break; }
  }
  await sleep(400); page = await mini.currentPage(); d = await dataOf(page);
  r = { page, data: d };
  await search(r, '天气');

  // 3) 展开天气查询版本历史（真实 8801 转发）
  versionCalls = [];
  let toggle = await toggleOf(r, 'get_weather');
  if (toggle) await toggle.tap();
  r = await refreshUi(null, (x) => {
    const it = itemOf(x, 'get_weather');
    return !!it && it.versionOpen === true && it.versionsLoading === false;
  }, 12000);
  d = r.data; page = r.page;
  let gw = itemOf(d, 'get_weather');
  const list = (gw && gw.versions) || [];
  const cur = gw && gw.versionCurrent;
  const first = list[0] || {};
  const panelText = await cardText(r, 'get_weather');
  check('UI 展开版本历史按需调用 + 真实当前/历史列表',
    versionCalls.length >= 1 && versionCalls[versionCalls.length - 1].skillKey === 'get_weather' &&
    versionCalls[versionCalls.length - 1].deviceId === String(tempDeviceId) &&
    !!gw && gw.versionOpen === true && !gw.versionsError && !!cur && cur.version === realCur.version &&
    list.length === realList.length && list.every((x, i) => x.version === realList[i].version && x.action === realList[i].action) &&
    first.isCurrent === true && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(first.timeText || '') && gw.versionCount === list.length,
    `calls=${versionCalls.length} last=${JSON.stringify(versionCalls[versionCalls.length - 1] || {})} current=${cur && cur.version} list=${list.map((x) => x.version + ':' + x.action).join(',')} real=${realList.map((x) => x.version + ':' + x.action).join(',')}`, errsSince(mark)); mark = consoleErrors.length;
  check('UI 版本文案/当前版本/历史行/只读说明展示',
    /当前版本 v/.test(panelText) && panelText.indexOf('共 ' + list.length + ' 条版本记录') >= 0 &&
    panelText.indexOf('版本历史只读') >= 0 && panelText.indexOf('回滚与评分审核由后台管理员操作') >= 0 &&
    panelText.indexOf(first.version) >= 0 && (first.action === 'seed' ? panelText.indexOf('初始版本') >= 0 : true),
    `panelHasCurrent=${/当前版本 v/.test(panelText)} countText=${panelText.indexOf('共 ' + list.length + ' 条版本记录') >= 0} readonly=${panelText.indexOf('版本历史只读') >= 0}`, errsSince(mark)); mark = consoleErrors.length;

  // 4) 收起 -> 再展开（重新按需请求）
  toggle = await toggleOf(r, 'get_weather');
  if (toggle) await toggle.tap();
  await sleep(450); page = await mini.currentPage(); d = await dataOf(page); r = { page, data: d };
  gw = itemOf(d, 'get_weather');
  const panelGone = await (async () => { const c = await cardOf(r, 'get_weather'); return c ? await c.$('.version-panel') : null; })();
  check('UI 收起版本历史', !!gw && gw.versionOpen === false && !panelGone, `versionOpen=${gw && gw.versionOpen} panel=${!!panelGone}`, errsSince(mark)); mark = consoleErrors.length;
  const callsBeforeReopen = versionCalls.length;
  toggle = await toggleOf(r, 'get_weather');
  if (toggle) await toggle.tap();
  r = await refreshUi(null, (x) => { const it = itemOf(x, 'get_weather'); return !!it && it.versionOpen === true && it.versionsLoading === false && (it.versions || []).length > 0; }, 12000);
  d = r.data; page = r.page;
  check('UI 再次展开重新按需请求', versionCalls.length === callsBeforeReopen + 1, `calls ${callsBeforeReopen}->${versionCalls.length}`, errsSince(mark)); mark = consoleErrors.length;

  // 5) 加载中态（代理延迟）
  toggle = await toggleOf(r, 'get_weather'); if (toggle) await toggle.tap(); // 收起
  await sleep(400); page = await mini.currentPage(); d = await dataOf(page); r = { page, data: d };
  versionsDelay = 1500;
  toggle = await toggleOf(r, 'get_weather'); if (toggle) await toggle.tap();
  let loadingSeen = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 900) {
    const pg = await mini.currentPage(); const dd = await dataOf(pg);
    const it = itemOf(dd, 'get_weather');
    if (it && it.versionOpen === true && it.versionsLoading === true) { loadingSeen = true; break; }
    await sleep(60);
  }
  await sleep(120);
  page = await mini.currentPage(); d = await dataOf(page); r = { page, data: d };
  const loadingTextBest = loadingSeen ? await cardText(r, 'get_weather') : '';
  check('UI 版本历史加载中态', loadingSeen && /正在读取版本历史/.test(loadingTextBest),
    `loadingSeen=${loadingSeen} textHas=${/正在读取版本历史/.test(loadingTextBest)}`, errsSince(mark)); mark = consoleErrors.length;
  versionsDelay = 0;
  r = await refreshUi(null, (x) => { const it = itemOf(x, 'get_weather'); return !!it && it.versionOpen === true && it.versionsLoading === false && (it.versions || []).length > 0; }, 12000);
  d = r.data; page = r.page;

  // 6) 空列表 -> 刷新恢复
  overrideVersions = 'empty';
  let refreshLink = await refreshLinkOf(r, 'get_weather');
  if (refreshLink) await refreshLink.tap();
  r = await refreshUi(null, (x) => { const it = itemOf(x, 'get_weather'); return !!it && it.versionsLoading === false && (it.versions || []).length === 0 && !!it.versionCurrent; }, 9000);
  d = r.data; page = r.page;
  gw = itemOf(d, 'get_weather');
  const emptyPanelText = await cardText(r, 'get_weather');
  check('UI 版本历史空态（无伪造历史）',
    !!gw && !gw.versionsError && gw.versions.length === 0 && gw.versionCount === 0 && gw.versionCurrent && gw.versionCurrent.version === '1.0.0' &&
    /暂无历史版本记录/.test(emptyPanelText) && /当前版本 v1.0.0/.test(emptyPanelText),
    `versions=${gw && gw.versions.length} current=${gw && gw.versionCurrent && gw.versionCurrent.version} emptyText=${/暂无历史版本记录/.test(emptyPanelText)}`, errsSince(mark)); mark = consoleErrors.length;
  overrideVersions = '';
  refreshLink = await refreshLinkOf(r, 'get_weather');
  if (refreshLink) await refreshLink.tap();
  r = await refreshUi(null, (x) => { const it = itemOf(x, 'get_weather'); return !!it && it.versionsLoading === false && (it.versions || []).length > 0 && !it.versionsError; }, 10000);
  d = r.data; page = r.page;
  check('UI 空态刷新恢复真实历史', (itemOf(d, 'get_weather').versions || []).length === realList.length && !itemOf(d, 'get_weather').versionsError,
    `versions=${(itemOf(d, 'get_weather').versions || []).length}`, errsSince(mark)); mark = consoleErrors.length;

  // 7) 403 / 404 / 502 持久错误 + 重试
  const runVersionError = async (mode, expectedSubstrings, name) => {
    overrideVersions = mode;
    const link = await refreshLinkOf(r, 'get_weather');
    if (link) await link.tap();
    const rr = await refreshUi(null, (x) => { const it = itemOf(x, 'get_weather'); return !!it && it.versionsLoading === false && /版本|无权限|技能不存在|模拟/.test(it.versionsError || ''); }, 9000);
    const dd = rr.data; const pp = rr.page;
    const gwErr = itemOf(dd, 'get_weather');
    const cardTxt = await (async () => { const c = await (async () => { const idx = (pp && dd.filtered || []).findIndex((x) => x.skillKey === 'get_weather'); if (idx < 0) return null; const cs = await pp.$$('.skill-card'); return cs[idx] || null; })(); if (!c) return ''; try { return await c.text(); } catch (e) { return ''; } })();
    const ok = !!gwErr && expectedSubstrings.every((s) => String(gwErr.versionsError || '').indexOf(s) >= 0) &&
      (gwErr.versions || []).length === 0 && gwErr.versionCurrent === null && expectedSubstrings.every((s) => cardTxt.indexOf(s) >= 0) &&
      /重试/.test(cardTxt);
    check(name, ok, `versionsError="${gwErr && gwErr.versionsError}" code="${gwErr && gwErr.versionErrorCode}" versions=${gwErr && (gwErr.versions || []).length}`, errsSince(mark));
    mark = consoleErrors.length;
    return rr;
  };
  r = await runVersionError('403', ['无权限查看版本历史（403）', '无权访问该设备'], 'UI 版本历史 403 持久错误 + 重试入口');
  overrideVersions = '';
  let retryLink = await retryLinkOf(r, 'get_weather');
  if (retryLink) await retryLink.tap();
  r = await refreshUi(null, (x) => { const it = itemOf(x, 'get_weather'); return !!it && it.versionsLoading === false && (it.versions || []).length > 0 && !it.versionsError; }, 10000);
  check('UI 403 重试恢复', !itemOf(r.data, 'get_weather').versionsError && (itemOf(r.data, 'get_weather').versions || []).length === realList.length,
    `error="${itemOf(r.data, 'get_weather').versionsError}" versions=${(itemOf(r.data, 'get_weather').versions || []).length}`, errsSince(mark)); mark = consoleErrors.length;

  r = await runVersionError('404', ['技能不存在或已下架（404）', 'skill_not_found'], 'UI 版本历史 404 持久错误（skill_not_found）');
  overrideVersions = '';
  retryLink = await retryLinkOf(r, 'get_weather');
  if (retryLink) await retryLink.tap();
  r = await refreshUi(null, (x) => { const it = itemOf(x, 'get_weather'); return !!it && it.versionsLoading === false && (it.versions || []).length > 0 && !it.versionsError; }, 10000);
  check('UI 404 重试恢复', !itemOf(r.data, 'get_weather').versionsError && (itemOf(r.data, 'get_weather').versions || []).length === realList.length,
    `error="${itemOf(r.data, 'get_weather').versionsError}" versions=${(itemOf(r.data, 'get_weather').versions || []).length}`, errsSince(mark)); mark = consoleErrors.length;

  r = await runVersionError('502', ['版本历史服务暂不可用（模拟 502）', 'versions_unavailable'], 'UI 版本历史 502 持久错误 + 重试入口');
  overrideVersions = '';
  retryLink = await retryLinkOf(r, 'get_weather');
  if (retryLink) await retryLink.tap();
  r = await refreshUi(null, (x) => { const it = itemOf(x, 'get_weather'); return !!it && it.versionsLoading === false && (it.versions || []).length > 0 && !it.versionsError; }, 10000);
  check('UI 502 重试恢复', !itemOf(r.data, 'get_weather').versionsError && (itemOf(r.data, 'get_weather').versions || []).length === realList.length,
    `error="${itemOf(r.data, 'get_weather').versionsError}" versions=${(itemOf(r.data, 'get_weather').versions || []).length}`, errsSince(mark)); mark = consoleErrors.length;

  // 8) 原有评分表单/操作按钮仍在（不改写真实数据）
  const finalCardText = await cardText(r, 'get_weather');
  check('UI 展开版本后原评分/安装启停控件仍在',
    /禁用|启用/.test(finalCardText) && /卸载/.test(finalCardText) && /更新我的评分|给这个技能评分/.test(finalCardText) &&
    (await r.page.$$('.skill-card .star')).length === 5,
    `hasAction=${/禁用|启用/.test(finalCardText)} hasRating=${/更新我的评分|给这个技能评分/.test(finalCardText)} stars=${(await r.page.$$('.skill-card .star')).length}`, errsSince(mark)); mark = consoleErrors.length;

  check('全流程 console error 0', consoleErrors.length === 0, `total=${consoleErrors.length}${consoleErrors[0] ? ' first=' + consoleErrors[0] : ''}`);

  const evidence = {
    at: new Date().toISOString(),
    tempDevice: { id: tempDeviceId, sn: tempSn, name: tempDeviceName },
    users: { owner: owner.user.id, outsider: outsider.user.id },
    realApi: {
      versionsStatus: realVersions.status,
      currentVersion: realCur.version || '',
      versions: realList.map((x) => ({ id: x.id, version: x.version, action: x.action, createdAt: x.createdAt })),
      catalogCount: catItems.length,
      errors: { anon: anon.status, noDevice: noDevice.status, nonMember: nonMember.status, missingSkill: missingSkill.status },
    },
    proxyPort: port,
    versionCalls,
    results,
    consoleErrors,
    screenshots: [],
    cleanup: null,
  };
  try { await mini.disconnect(); } catch (e) { /* ignore */ }

  // ---------- C) 截图 ----------
  const shotName = 'jobs-skill-market-versions.png';
  let shotOk = false;
  for (let attempt = 0; attempt < 3 && !shotOk; attempt += 1) {
    if (attempt) await sleep(8500);
    overrideVersions = ''; versionsDelay = 0;
    const m2 = await automator.connect({ wsEndpoint: WS });
    try {
      await m2.callWxMethod('setStorageSync', 'apiBase', proxyBase);
      await m2.callWxMethod('setStorageSync', 'appToken', owner.token);
      await m2.callWxMethod('setStorageSync', 'appUser', owner.user || null);
      await m2.callWxMethod('setStorageSync', 'deviceId', tempDeviceId);
      await m2.reLaunch('/pages/home/index'); await sleep(850);
      await m2.reLaunch('/pages/skills/market/index'); await sleep(1200);
      const loaded = await waitForData(m2, (x) => x.loading === false && (x.catalog || []).length > 0, 15000, 'shot-load');
      if (loaded.timedOut) throw new Error('market not loaded');
      const pg = await m2.currentPage();
      const inp = await pg.$('.skill-search');
      if (inp && typeof inp.input === 'function') await inp.input('天气');
      else if (inp) await inp.trigger('input', { detail: { value: '天气' } });
      await sleep(600);
      const pg2 = await m2.currentPage();
      const cards2 = await pg2.$$('.skill-card');
      const toggle2 = cards2.length ? await cards2[0].$('.version-toggle') : null;
      if (toggle2) await toggle2.tap();
      await waitForData(m2, (x) => { const it = (x.catalog || []).find((z) => z.skillKey === 'get_weather'); return !!it && it.versionOpen === true && it.versionsLoading === false && !it.versionsError; }, 12000, 'shot-versions');
      try { await m2.callWxMethod('pageScrollTo', { selector: '.version-panel', duration: 0 }); await sleep(650); } catch (e) { /* ignore */ }
      await m2.screenshot({ path: path.join(SHOTS, shotName) });
      shotOk = true;
    } catch (e) {
      console.log('SHOT-RETRY', shotName, e && e.message);
    } finally {
      try { await m2.disconnect(); } catch (e) { /* ignore */ }
    }
  }
  results.push({ name: '截图 ' + shotName, ok: shotOk, detail: shotName, consoleErrors: [] });
  console.log(`${shotOk ? 'PASS' : 'FAIL'}  截图 ${shotName}`);
  evidence.screenshots = [{ file: shotName, ok: shotOk }];
  evidence.results = results;
  try { server.close(); } catch (e) { /* ignore */ }
  evidence.cleanup = cleanupPrecise();
  evidence.cleanup.verify.baselineVersions = baselineVersions;
  evidence.cleanup.verify.versionsReadOnly = evidence.cleanup.verify.skillVersionsCount === baselineVersions;
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));

  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  console.log('清理复核', JSON.stringify(evidence.cleanup.verify));
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error('skill market v2 test error:', e && e.message ? e.message : e);
  try { server.close(); } catch (x) { /* ignore */ }
  try { cleanupPrecise(); } catch (x) { /* ignore */ }
  process.exit(2);
});
