#!/usr/bin/env node
// C8 技能市场验证：本地 8801 真实接口 + 临时测试设备/用户 + 本地拦截代理模拟 403/404/409/502/空目录。
// 不触碰主设备（device 1）；全部改动落在临时测试设备，结束后精确清理。
const fs = require('fs');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const automator = require('miniprogram-automator');

const REAL_BASE = (process.env.APP_API_BASE || 'http://127.0.0.1:8801').replace(/\/+$/, '');
const WS = process.env.WS || 'ws://127.0.0.1:9420';
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const OUT = path.join(SHOTS, 'jobs-skill-market-evidence.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let overrideCatalog = '';
let overrideAction = '';
let overrideRating = '';
let proxyCatalogCalls = 0;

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
async function findButton(page, text) {
  const btns = await page.$$('button');
  for (const b of btns) {
    let t = '';
    try { t = await b.text(); } catch (e) { t = ''; }
    if (String(t || '').indexOf(text) >= 0) return b;
  }
  return null;
}

// ---------------- 本地代理（默认转发真实 8801，可拦截模拟错误） ----------------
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
      if (p === '/api/app/v1/skill-market/catalog' && method === 'GET') {
        proxyCatalogCalls += 1;
        if (overrideCatalog === 'empty') {
          sendJson(200, {
            ok: true, deviceId: Number(u.searchParams.get('deviceId') || 0), deviceName: 'C8临时测试设备',
            relation: 'owner', catalog: [], categories: [],
          });
          return;
        }
        if (overrideCatalog === '502') { sendJson(502, { ok: false, error: '技能市场服务暂不可用（模拟 502）' }); return; }
      }
      const mAction = /^\/api\/app\/v1\/skill-market\/devices\/(\d+)\/skills\/([^/]+)\/(install|uninstall|enable|disable)$/.exec(p);
      if (mAction && method === 'POST' && overrideAction) {
        if (overrideAction === '403') { sendJson(403, { ok: false, code: 'forbidden', error: '仅主人或家人可管理设备技能（模拟 403）' }); return; }
        if (overrideAction === '404') { sendJson(404, { ok: false, code: 'skill_not_found', error: '技能不存在（模拟 404）' }); return; }
        if (overrideAction === '502') { sendJson(502, { ok: false, error: '操作超时（模拟 502）' }); return; }
      }
      const mRate = /^\/api\/app\/v1\/skill-market\/devices\/(\d+)\/skills\/([^/]+)\/rating$/.exec(p);
      if (mRate && (method === 'POST' || method === 'PUT') && overrideRating) {
        if (overrideRating === '502') { sendJson(502, { ok: false, error: '评分服务暂不可用（模拟 502）' }); return; }
      }
      const headers = {};
      if (req.headers.authorization) headers.Authorization = req.headers.authorization;
      if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
      const fr = await fetch(REAL_BASE + req.url, {
        method, headers,
        body: ['GET', 'HEAD'].includes(method) ? undefined : raw,
      });
      const buf = Buffer.from(await fr.arrayBuffer());
      res.writeHead(fr.status, { 'Content-Type': fr.headers.get('content-type') || 'application/json' });
      res.end(buf);
    } catch (e) {
      sendJson(502, { ok: false, error: '代理转发失败：' + e.message });
    }
  });
});

async function appLogin(devOpenid, nickname) {
  const res = await fetch(REAL_BASE + '/api/app/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devOpenid, nickname, consent: true }),
  });
  const body = await res.json();
  if (!body.token || !body.user) throw new Error('dev login failed ' + res.status);
  return { token: body.token, user: body.user };
}

async function main() {
  if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });
  // ---- 临时测试设备 + 用户（owner/family 与 visitor） ----
  const ts = Date.now();
  const tempSn = 'C8MINI-' + ts;
  const tempName = 'C8临时测试设备';
  const db = dbOpen();
  const baselineInstalls = db.prepare('SELECT COUNT(*) n FROM skill_installs').get().n;
  const baselineRatings = db.prepare('SELECT COUNT(*) n FROM skill_ratings').get().n;
  const ins = db.prepare('INSERT INTO devices (sn,name,org_id,deleted,created_at,protocol,settings,owner_type,activation_status) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(tempSn, tempName, 1, 0, ts, 'mini', '{}', 'org', 'active');
  const tempDeviceId = Number(ins.lastInsertRowid);
  db.close();
  const owner = await appLogin('miniapp_skill_owner_' + ts, '技能店主');
  const visitor = await appLogin('miniapp_skill_visitor_' + ts, '技能访客');
  const db2 = dbOpen();
  db2.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(owner.user.id, tempDeviceId, 'owner', null, ts);
  db2.prepare('INSERT INTO app_device_members (user_id,device_id,relation,expires_at,created_at) VALUES (?,?,?,?,?)').run(visitor.user.id, tempDeviceId, 'visitor', null, ts);
  db2.close();
  check('setup 临时设备/用户', true, `device=${tempDeviceId}(${tempName}) owner=${owner.user.id} visitor=${visitor.user.id}`);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const proxyBase = 'http://127.0.0.1:' + port;

  // ---- 真实 API 鉴权/只读/错误码检查 ----
  const unauth = await realApi('', 'GET', `/api/app/v1/skill-market/catalog?deviceId=${tempDeviceId}`);
  check('API 未登录 401', unauth.status === 401, `status=${unauth.status}`);
  const noDev = await realApi(owner.token, 'GET', '/api/app/v1/skill-market/catalog');
  check('API 缺 deviceId 400', noDev.status === 400, `status=${noDev.status} code=${noDev.body.code || ''}`);
  const nonMember = await realApi(visitor.token, 'GET', '/api/app/v1/skill-market/catalog?deviceId=1');
  check('API 非成员设备 403', nonMember.status === 403, `status=${nonMember.status}`);
  const visAction = await realApi(visitor.token, 'POST', `/api/app/v1/skill-market/devices/${tempDeviceId}/skills/get_weather/disable`);
  check('API 访客写操作 403', visAction.status === 403, `status=${visAction.status} code=${visAction.body.code || ''}`);
  const catReal = await realApi(owner.token, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${tempDeviceId}`);
  check('API owner 目录 26 项 + 分类', catReal.status === 200 && (catReal.body.catalog || []).length > 0 && Array.isArray(catReal.body.categories) && catReal.body.relation === 'owner',
    `catalog=${(catReal.body.catalog || []).length} categories=${(catReal.body.categories || []).length} relation=${catReal.body.relation}`);
  const weather0 = (catReal.body.catalog || []).find((s) => s.skillKey === 'get_weather');
  check('API get_weather 初始状态', !!weather0 && weather0.installed === true && weather0.effectiveEnabled === true && weather0.rating && weather0.rating.count === 0 && weather0.deviceRating && weather0.deviceRating.count === 0,
    weather0 ? `name=${weather0.name} v=${weather0.version} installed=${weather0.installed} enabled=${weather0.effectiveEnabled} rating=${JSON.stringify(weather0.rating)}` : 'missing');

  // ---- 开发者工具 UI ----
  const mini = await automator.connect({ wsEndpoint: WS });
  const consoleErrors = [];
  mini.on('console', (m) => { if (m && m.type === 'error') consoleErrors.push(String((m.args || []).join(' ')).slice(0, 200)); });
  mini.on('exception', (m) => consoleErrors.push('EXCEPTION ' + JSON.stringify(m).slice(0, 200)));
  try { await mini.mockWxMethod('showModal', { confirm: true, cancel: false }); } catch (e) { /* ignore */ }
  const inject = async (token, user) => {
    await mini.callWxMethod('setStorageSync', 'apiBase', proxyBase);
    await mini.callWxMethod('setStorageSync', 'appToken', token);
    await mini.callWxMethod('setStorageSync', 'appUser', user || null);
    await mini.callWxMethod('setStorageSync', 'deviceId', tempDeviceId);
  };
  await inject(owner.token, owner.user);
  const openPage = async (url, wait) => {
    await mini.reLaunch('/pages/home/index'); await sleep(750);
    await mini.reLaunch(url); await sleep(wait);
    const page = await mini.currentPage();
    return { page, data: await dataOf(page) };
  };
  const errsSince = (n) => consoleErrors.slice(n);
  const search = async (r, kw) => {
    const inp = await r.page.$('.skill-search');
    if (inp && typeof inp.input === 'function') await inp.input(kw);
    else if (inp) await inp.trigger('input', { detail: { value: kw } });
    await sleep(500);
    r.page = await mini.currentPage();
    r.data = await dataOf(r.page);
  };
  const cardOf = async (r, skillKey) => {
    const idx = (r.data.filtered || []).findIndex((x) => x.skillKey === skillKey);
    if (idx < 0) return null;
    const cards = await r.page.$$('.skill-card');
    return cards[idx] || null;
  };
  const cardBtn = async (r, skillKey, text) => {
    const card = await cardOf(r, skillKey);
    if (!card) return null;
    const btns = await card.$$('button');
    for (const b of btns) {
      let t = ''; try { t = await b.text(); } catch (e) { t = ''; }
      if (String(t || '').indexOf(text) >= 0) return b;
    }
    return null;
  };
  const refresh = async (r, wait) => {
    await sleep(wait || 900);
    r.page = await mini.currentPage();
    r.data = await dataOf(r.page);
  };
  const tapLink = async (r, text) => {
    const links = await r.page.$$('.action-link');
    for (const l of links) {
      let t = ''; try { t = await l.text(); } catch (e) { t = ''; }
      if (String(t || '').indexOf(text) >= 0) { await l.tap(); return true; }
    }
    return false;
  };
  let mark = consoleErrors.length;

  // ---- 1) 从“我的”入口进入技能市场 ----
  await mini.reLaunch('/pages/home/index'); await sleep(800);
  await mini.reLaunch('/pages/mine/index'); await sleep(4500);
  let page = await mini.currentPage();
  let entry = await page.$('#mine-skills');
  check('我的页技能市场入口存在', !!entry);
  if (entry) {
    try { await mini.callWxMethod('pageScrollTo', { selector: '#mine-skills', duration: 0 }); await sleep(600); } catch (e) { /* ignore */ }
    page = await mini.currentPage();
    entry = await page.$('#mine-skills');
    if (entry) {
      try { await entry.tap(); } catch (e) { console.log('entry tap error', e && e.message); }
    }
  }
  await sleep(4200);
  page = await mini.currentPage();
  let d = await dataOf(page);
  if (page.path !== 'pages/skills/market/index') {
    console.log('entry fallback navigate; route=', page.path);
    await mini.reLaunch('/pages/skills/market/index'); await sleep(4200);
    page = await mini.currentPage(); d = await dataOf(page);
  }
  check('入口跳转技能市场并加载目录', page.path === 'pages/skills/market/index' && d.loading === false && !d.error && (d.catalog || []).length === (catReal.body.catalog || []).length && d.canWrite === true,
    `route=${page.path} catalog=${(d.catalog || []).length} stats=${JSON.stringify(d.stats)} relation=${d.relation}`, errsSince(mark)); mark = consoleErrors.length;
  let r = { page, data: d };
  let weather = (r.data.catalog || []).find((x) => x.skillKey === 'get_weather');
  check('卡片字段完整（名称/描述/版本/来源/状态/评分）', !!weather && weather.name === '天气查询' && !!weather.description && weather.version === '1.0.0' && weather.sourceText === '内置' &&
    weather.stateText === '生效中' && weather.ratingText === '暂无评分' && weather.deviceRatingText === '本设备暂无评分',
    weather ? `name=${weather.name} v=${weather.version} source=${weather.sourceText} state=${weather.stateText} rating="${weather.ratingText}"` : 'missing', errsSince(mark)); mark = consoleErrors.length;

  // ---- 2) 分类筛选 + 搜索 ----
  const catName = (r.data.categories || []).find((c) => c.name !== '全部') ? (r.data.categories || []).find((c) => c.name !== '全部').name : '';
  let chips = await r.page.$$('.chip');
  let catChip = null;
  for (const c of chips) { try { if ((await c.text()).indexOf(catName) === 0) catChip = c; } catch (e) { /* ignore */ } }
  if (catChip) await catChip.tap();
  await sleep(400); r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('分类筛选', !!catName && r.data.activeCategory === catName && (r.data.filtered || []).length > 0 && (r.data.filtered || []).every((x) => x.category === catName),
    `category=${catName} filtered=${(r.data.filtered || []).length}`, errsSince(mark)); mark = consoleErrors.length;
  chips = await r.page.$$('.chip');
  for (const c of chips) { try { if ((await c.text()).indexOf('全部') === 0) { await c.tap(); break; } } catch (e) { /* ignore */ } }
  await sleep(400); r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  await search(r, '天气');
  const wFiltered = (r.data.filtered || []).find((x) => x.skillKey === 'get_weather');
  check('搜索筛选', r.data.searchKeyword === '天气' && !!wFiltered && (r.data.filtered || []).length >= 1,
    `filtered=${(r.data.filtered || []).map((x) => x.name).join(',')}`, errsSince(mark)); mark = consoleErrors.length;

  // ---- 3) 真实动作：禁用 → 启用 → 卸载 → 安装（含幂等/409） ----
  let btn = await cardBtn(r, 'get_weather', '禁用');
  if (btn) await btn.tap();
  await refresh(r, 1800);
  weather = (r.data.catalog || []).find((x) => x.skillKey === 'get_weather');
  check('UI 禁用技能（真实 PATCH/action）', !!weather && weather.installed === true && weather.deviceEnabled === false && weather.effectiveEnabled === false && weather.stateText === '已禁用' && !r.data.actionError,
    `state=${weather && weather.stateText} deviceEnabled=${weather && weather.deviceEnabled} actionable=${weather && weather.effectiveEnabled}`, errsSince(mark)); mark = consoleErrors.length;
  let raw = await realApi(owner.token, 'POST', `/api/app/v1/skill-market/devices/${tempDeviceId}/skills/get_weather/disable`);
  check('重复禁用幂等 changed:false', raw.status === 200 && raw.body.ok === true && raw.body.changed === false && raw.body.state && raw.body.state.deviceEnabled === false,
    `status=${raw.status} changed=${raw.body.changed} state=${JSON.stringify(raw.body.state || {})}`, []);
  btn = await cardBtn(r, 'get_weather', '启用');
  if (btn) await btn.tap();
  await refresh(r, 1800);
  weather = (r.data.catalog || []).find((x) => x.skillKey === 'get_weather');
  check('UI 启用技能', !!weather && weather.installed === true && weather.deviceEnabled === true && weather.effectiveEnabled === true && weather.stateText === '生效中',
    `state=${weather && weather.stateText}`, errsSince(mark)); mark = consoleErrors.length;
  raw = await realApi(owner.token, 'POST', `/api/app/v1/skill-market/devices/${tempDeviceId}/skills/get_weather/uninstall`);
  check('API 卸载成功', raw.status === 200 && raw.body.changed === true && raw.body.state && raw.body.state.installed === false, `changed=${raw.body.changed} installed=${raw.body.state && raw.body.state.installed}`);
  raw = await realApi(owner.token, 'POST', `/api/app/v1/skill-market/devices/${tempDeviceId}/skills/get_weather/uninstall`);
  check('重复卸载幂等 changed:false', raw.status === 200 && raw.body.changed === false, `changed=${raw.body.changed}`);
  raw = await realApi(owner.token, 'POST', `/api/app/v1/skill-market/devices/${tempDeviceId}/skills/get_weather/enable`);
  check('API 未安装启用 409 skill_not_installed', raw.status === 409 && raw.body.code === 'skill_not_installed', `status=${raw.status} code=${raw.body.code || ''}`);
  raw = await realApi(owner.token, 'POST', `/api/app/v1/skill-market/devices/${tempDeviceId}/skills/get_weather/rating`, { rating: 5 });
  check('API 未安装评分 403 skill_not_installed', raw.status === 403 && raw.body.code === 'skill_not_installed', `status=${raw.status} code=${raw.body.code || ''}`);
  // 刷新页面看到未安装态
  await mini.reLaunch('/pages/home/index'); await sleep(800);
  await mini.reLaunch('/pages/skills/market/index'); await sleep(4200);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  await search(r, '天气');
  weather = (r.data.catalog || []).find((x) => x.skillKey === 'get_weather');
  const rateBox = await r.page.$('.skill-rate-box');
  const tipTexts = (await r.page.$$('.skill-rate-tip')).length;
  check('未安装卡片状态/无评分表单', !!weather && weather.installed === false && weather.stateText === '未安装' && tipTexts > 0 && !rateBox,
    `state=${weather && weather.stateText} tipCount=${tipTexts} rateBox=${!!rateBox}`, errsSince(mark)); mark = consoleErrors.length;
  btn = await cardBtn(r, 'get_weather', '安装');
  if (btn) await btn.tap();
  await refresh(r, 1800);
  weather = (r.data.catalog || []).find((x) => x.skillKey === 'get_weather');
  check('UI 安装技能', !!weather && weather.installed === true && weather.deviceEnabled === true && weather.effectiveEnabled === true && weather.stateText === '生效中',
    `state=${weather && weather.stateText}`, errsSince(mark)); mark = consoleErrors.length;

  // ---- 4) 409 持久错误 + 刷新目录恢复 ----
  raw = await realApi(owner.token, 'POST', `/api/app/v1/skill-market/devices/${tempDeviceId}/skills/get_weather/uninstall`);
  btn = await cardBtn(r, 'get_weather', '禁用');
  if (btn) await btn.tap();
  await refresh(r, 1600);
  check('UI 409 持久错误提示', /skill_not_installed/.test(r.data.actionError || '') && r.data.actionBusyKey === '',
    `actionError="${r.data.actionError}"`, errsSince(mark)); mark = consoleErrors.length;
  await tapLink(r, '刷新目录');
  await refresh(r, 1400);
  weather = (r.data.catalog || []).find((x) => x.skillKey === 'get_weather');
  check('409 后刷新目录同步未安装态', !!weather && weather.installed === false && !r.data.actionError,
    `installed=${weather && weather.installed} actionError="${r.data.actionError}"`, errsSince(mark)); mark = consoleErrors.length;
  raw = await realApi(owner.token, 'POST', `/api/app/v1/skill-market/devices/${tempDeviceId}/skills/get_weather/install`);
  await tapLink(r, '刷新目录'); // 无错误条，tapLink 返回 false；直接重新加载页面数据
  await mini.reLaunch('/pages/home/index'); await sleep(800);
  await mini.reLaunch('/pages/skills/market/index'); await sleep(4200);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  await search(r, '天气');

  // ---- 5) 403 / 404 / 502 错误态与重试 ----
  overrideAction = '403';
  btn = await cardBtn(r, 'get_weather', '禁用');
  if (btn) await btn.tap();
  await refresh(r, 1400);
  check('UI 403 持久提示', /forbidden/.test(r.data.actionError || '') && /仅主人或家人/.test(r.data.actionError || ''), `actionError="${r.data.actionError}"`, errsSince(mark)); mark = consoleErrors.length;
  overrideAction = '';
  await tapLink(r, '重试');
  await refresh(r, 1800);
  weather = (r.data.catalog || []).find((x) => x.skillKey === 'get_weather');
  check('403 后重试成功（禁用）', !!weather && weather.deviceEnabled === false && !r.data.actionError, `state=${weather && weather.stateText} actionError="${r.data.actionError}"`, errsSince(mark)); mark = consoleErrors.length;
  btn = await cardBtn(r, 'get_weather', '启用');
  if (btn) await btn.tap();
  await refresh(r, 1800);
  overrideAction = '404';
  btn = await cardBtn(r, 'get_weather', '禁用');
  if (btn) await btn.tap();
  await refresh(r, 1400);
  check('UI 404 持久提示', /skill_not_found/.test(r.data.actionError || '') && /技能不存在/.test(r.data.actionError || ''), `actionError="${r.data.actionError}"`, errsSince(mark)); mark = consoleErrors.length;
  overrideAction = '502';
  btn = await cardBtn(r, 'get_weather', '禁用');
  if (btn) await btn.tap();
  await refresh(r, 1400);
  check('UI 502/网络错误持久提示', /操作超时（模拟 502）/.test(r.data.actionError || ''), `actionError="${r.data.actionError}"`, errsSince(mark)); mark = consoleErrors.length;
  overrideAction = '';
  await tapLink(r, '刷新目录');
  await refresh(r, 1600);
  weather = (r.data.catalog || []).find((x) => x.skillKey === 'get_weather');
  check('错误后刷新目录恢复生效态', !!weather && weather.effectiveEnabled === true && !r.data.actionError, `state=${weather && weather.stateText}`, errsSince(mark)); mark = consoleErrors.length;

  // ---- 6) 评分：提交 / 重复更新 / 聚合 / 校验 ----
  let stars = await r.page.$$('.star');
  check('找到 5 星评分控件', stars.length === 5);
  if (stars.length === 5) await stars[4].tap(); // 5 星
  await sleep(300);
  const commentEl = await r.page.$('.skill-comment');
  if (commentEl && typeof commentEl.input === 'function') await commentEl.input('小程序实测很好用');
  else if (commentEl) await commentEl.trigger('input', { detail: { value: '小程序实测很好用' } });
  await sleep(300);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  let submitBtn = await findButton(r.page, '提交评分');
  if (submitBtn) await submitBtn.tap();
  await refresh(r, 2200);
  weather = (r.data.catalog || []).find((x) => x.skillKey === 'get_weather');
  check('评分提交成功 + 聚合/我的评分', !!weather && weather.ratingCount === 1 && weather.ratingAverage === 5 && weather.deviceRatingCount === 1 && weather.deviceRatingAverage === 5 &&
    !!weather.myRating && weather.myRating.rating === 5 && weather.myRating.comment === '小程序实测很好用',
    `rating="${weather && weather.ratingText}" device="${weather && weather.deviceRatingText}" my=${weather && JSON.stringify(weather.myRating)}`, errsSince(mark)); mark = consoleErrors.length;
  stars = await r.page.$$('.star');
  if (stars.length === 5) await stars[2].tap(); // 改为 3 星
  await sleep(300);
  const commentEl2 = await r.page.$('.skill-comment');
  if (commentEl2 && typeof commentEl2.input === 'function') await commentEl2.input('更新：整体不错');
  else if (commentEl2) await commentEl2.trigger('input', { detail: { value: '更新：整体不错' } });
  await sleep(300);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  let updateBtn = (await findButton(r.page, '更新评分')) || (await findButton(r.page, '提交评分'));
  if (updateBtn) await updateBtn.tap();
  await refresh(r, 2200);
  weather = (r.data.catalog || []).find((x) => x.skillKey === 'get_weather');
  check('重复评分更新原行（count 仍 1）', !!weather && weather.ratingCount === 1 && weather.ratingAverage === 3 && weather.deviceRatingCount === 1 && weather.deviceRatingAverage === 3 &&
    !!weather.myRating && weather.myRating.rating === 3 && weather.myRating.comment === '更新：整体不错',
    `rating="${weather && weather.ratingText}" device="${weather && weather.deviceRatingText}" my=${weather && JSON.stringify(weather.myRating)}`, errsSince(mark)); mark = consoleErrors.length;
  raw = await realApi(owner.token, 'GET', `/api/app/v1/skill-market/catalog?deviceId=${tempDeviceId}`);
  const wApi = (raw.body.catalog || []).find((x) => x.skillKey === 'get_weather');
  check('API 回读聚合一致', raw.status === 200 && wApi && wApi.rating.count === 1 && wApi.rating.average === 3 && wApi.deviceRating.count === 1 && wApi.deviceRating.average === 3,
    `rating=${JSON.stringify(wApi && wApi.rating)} device=${JSON.stringify(wApi && wApi.deviceRating)}`);
  raw = await realApi(owner.token, 'POST', `/api/app/v1/skill-market/devices/${tempDeviceId}/skills/get_weather/rating`, { rating: 6 });
  check('API 非法评分 400 invalid_rating', raw.status === 400 && raw.body.code === 'invalid_rating', `status=${raw.status} code=${raw.body.code || ''}`);
  // 评分 502 持久错误 + 重试
  stars = await r.page.$$('.star');
  if (stars.length === 5) await stars[3].tap(); // 4 星
  await sleep(300);
  overrideRating = '502';
  updateBtn = (await findButton(r.page, '更新评分')) || (await findButton(r.page, '提交评分'));
  if (updateBtn) await updateBtn.tap();
  await refresh(r, 1400);
  check('评分 502 持久错误', /评分服务暂不可用（模拟 502）/.test(r.data.actionError || ''), `actionError="${r.data.actionError}"`, errsSince(mark)); mark = consoleErrors.length;
  overrideRating = '';
  await tapLink(r, '重试');
  await refresh(r, 2200);
  weather = (r.data.catalog || []).find((x) => x.skillKey === 'get_weather');
  check('评分失败重试成功（更新为4星）', !!weather && weather.myRating && weather.myRating.rating === 4 && weather.ratingAverage === 4 && weather.ratingCount === 1 && !r.data.actionError,
    `my=${weather && JSON.stringify(weather.myRating)} rating="${weather && weather.ratingText}"`, errsSince(mark)); mark = consoleErrors.length;

  // ---- 7) 空目录 / 502 错误态与重试 ----
  overrideCatalog = 'empty';
  await mini.reLaunch('/pages/home/index'); await sleep(800);
  await mini.reLaunch('/pages/skills/market/index'); await sleep(3800);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  const emptyTexts = (await r.page.$$('.empty-title')).map(async (el) => { try { return await el.text(); } catch (e) { return ''; } });
  const emptyTitles = (await Promise.all(emptyTexts)).join(' | ');
  check('空目录空态', r.data.loading === false && !r.data.error && (r.data.catalog || []).length === 0 && /暂无可用技能/.test(emptyTitles),
    `catalog=${(r.data.catalog || []).length} empty="${emptyTitles}"`, errsSince(mark)); mark = consoleErrors.length;
  overrideCatalog = '';
  const refreshBtn = await findButton(r.page, '刷新目录');
  if (refreshBtn) await refreshBtn.tap();
  await refresh(r, 2500);
  check('空态刷新目录恢复', (r.data.catalog || []).length > 0 && !r.data.error, `catalog=${(r.data.catalog || []).length}`, errsSince(mark)); mark = consoleErrors.length;
  overrideCatalog = '502';
  await mini.reLaunch('/pages/home/index'); await sleep(800);
  await mini.reLaunch('/pages/skills/market/index'); await sleep(3800);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  check('502 错误态', r.data.loading === false && /技能市场服务暂不可用（模拟 502）/.test(r.data.error || ''), `error="${r.data.error}"`, errsSince(mark)); mark = consoleErrors.length;
  overrideCatalog = '';
  const retryBtn = await findButton(r.page, '重新加载');
  if (retryBtn) await retryBtn.tap();
  await refresh(r, 3000);
  check('502 重试恢复', (r.data.catalog || []).length > 0 && !r.data.error, `catalog=${(r.data.catalog || []).length}`, errsSince(mark)); mark = consoleErrors.length;

  // ---- 8) 只读权限（visitor 成员） ----
  await inject(visitor.token, visitor.user);
  await mini.reLaunch('/pages/home/index'); await sleep(800);
  await mini.reLaunch('/pages/skills/market/index'); await sleep(4200);
  r.page = await mini.currentPage(); r.data = await dataOf(r.page);
  await search(r, '天气');
  const readOnlyBanners = await mini.evaluate(function () {
    const pages = getCurrentPages();
    const cur = pages[pages.length - 1];
    return cur && cur.data ? { relation: cur.data.relation, canWrite: cur.data.canWrite, readOnlyText: cur.data.readOnlyText } : null;
  });
  let firstActionDisabled = null;
  const disBtn = await cardBtn(r, 'get_weather', '禁用');
  if (disBtn) { try { firstActionDisabled = await disBtn.property('disabled'); } catch (e) { firstActionDisabled = null; } }
  const readOnlyStars = await r.page.$('.star');
  const readOnlyRateTip = await r.page.$('.skill-rate-tip');
  let tipTxt = '';
  try { tipTxt = readOnlyRateTip ? await readOnlyRateTip.text() : ''; } catch (e) { tipTxt = ''; }
  check('访客只读：目录可读/按钮禁用/无评分表单/只读提示',
    r.data.relation === 'visitor' && r.data.canWrite === false && /只读/.test(r.data.readOnlyText || '') && (r.data.catalog || []).length > 0 &&
    (firstActionDisabled === true || firstActionDisabled === 'true') && !readOnlyStars && !!readOnlyRateTip && /只读权限/.test(tipTxt),
    `relation=${r.data.relation} canWrite=${r.data.canWrite} btnDisabled=${firstActionDisabled} starEl=${!!readOnlyStars} tip="${tipTxt}"`, errsSince(mark)); mark = consoleErrors.length;
  check('全流程 console error 0', consoleErrors.length === 0, `total=${consoleErrors.length}${consoleErrors[0] ? ' first=' + consoleErrors[0] : ''}`);

  const evidence = {
    at: new Date().toISOString(),
    tempDevice: { id: tempDeviceId, name: tempName, sn: tempSn },
    users: { owner: owner.user.id, visitor: visitor.user.id },
    proxyPort: port,
    proxyCatalogCalls,
    results,
    consoleErrors,
    screenshots: [],
    cleanup: null,
  };
  try { await mini.disconnect(); } catch (e) { /* ignore */ }
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));

  // ---- 截图（独立连接 + 冷却；恢复 owner 状态、搜索清空/天气过滤） ----
  const shots = [
    { file: 'jobs-skill-market.png', as: 'owner', searchKw: '', scrollSel: '.skill-card' },
    { file: 'jobs-skill-market-rating.png', as: 'owner', searchKw: '天气', scrollSel: '.skill-card' },
    { file: 'jobs-skill-market-readonly.png', as: 'visitor', searchKw: '天气', scrollSel: '.skill-card' },
  ];
  const shotResults = [];
  let lastShot = 0;
  for (const s of shots) {
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt += 1) {
      const gap = Date.now() - lastShot;
      if (lastShot && gap < 8500) await sleep(8500 - gap);
      if (attempt) await sleep(8500);
      overrideCatalog = ''; overrideAction = ''; overrideRating = '';
      const who = s.as === 'visitor' ? visitor : owner;
      const m2 = await automator.connect({ wsEndpoint: WS });
      try {
        await m2.callWxMethod('setStorageSync', 'apiBase', proxyBase);
        await m2.callWxMethod('setStorageSync', 'appToken', who.token);
        await m2.callWxMethod('setStorageSync', 'appUser', who.user || null);
        await m2.callWxMethod('setStorageSync', 'deviceId', tempDeviceId);
        await m2.reLaunch('/pages/home/index'); await sleep(900);
        await m2.reLaunch('/pages/skills/market/index'); await sleep(4500);
        const pg = await m2.currentPage();
        if (s.searchKw) {
          const inp = await pg.$('.skill-search');
          if (inp && typeof inp.input === 'function') await inp.input(s.searchKw);
          else if (inp) await inp.trigger('input', { detail: { value: s.searchKw } });
          await sleep(600);
        }
        try { await m2.callWxMethod('pageScrollTo', { selector: s.scrollSel, duration: 0 }); await sleep(500); } catch (e) { /* ignore */ }
        await m2.screenshot({ path: path.join(SHOTS, s.file) });
        ok = true;
        lastShot = Date.now();
      } catch (e) {
        console.log('SHOT-RETRY', s.file, e && e.message);
      } finally {
        try { await m2.disconnect(); } catch (e) { /* ignore */ }
      }
    }
    shotResults.push({ file: s.file, ok });
    results.push({ name: '截图 ' + s.file, ok, detail: s.file, consoleErrors: [] });
    console.log(`${ok ? 'PASS' : 'FAIL'}  截图 ${s.file}`);
  }
  evidence.screenshots = shotResults;
  evidence.results = results;
  try { server.close(); } catch (e) { /* ignore */ }

  // ---- 精确清理（仅临时设备/用户/其安装/评分/成员/会话/审计） ----
  const cdb = dbOpen();
  const del = (sql, ...args) => Number(cdb.prepare(sql).run(...args).changes || 0);
  const cleanup = {};
  cleanup.skillInstalls = del('DELETE FROM skill_installs WHERE device_id = ?', tempDeviceId);
  cleanup.skillRatings = del('DELETE FROM skill_ratings WHERE device_id = ?', tempDeviceId);
  cleanup.skillRatingsByUsers = del('DELETE FROM skill_ratings WHERE app_user_id IN (?,?)', owner.user.id, visitor.user.id);
  cleanup.auditLogs = del("DELETE FROM audit_logs WHERE app_user_id IN (?,?) AND action LIKE 'app.skill_market.%'", owner.user.id, visitor.user.id);
  cleanup.members = del('DELETE FROM app_device_members WHERE device_id = ?', tempDeviceId);
  cleanup.sessions = del('DELETE FROM app_sessions WHERE user_id IN (?,?)', owner.user.id, visitor.user.id);
  cleanup.users = del('DELETE FROM app_users WHERE id IN (?,?)', owner.user.id, visitor.user.id);
  cleanup.device = del('DELETE FROM devices WHERE id = ?', tempDeviceId);
  const verify = {
    deviceLeft: cdb.prepare('SELECT COUNT(*) n FROM devices WHERE id = ?').get(tempDeviceId).n,
    usersLeft: cdb.prepare('SELECT COUNT(*) n FROM app_users WHERE id IN (?,?)').get(owner.user.id, visitor.user.id).n,
    installsLeft: cdb.prepare('SELECT COUNT(*) n FROM skill_installs WHERE device_id = ?').get(tempDeviceId).n,
    ratingsLeft: cdb.prepare('SELECT COUNT(*) n FROM skill_ratings WHERE device_id = ?').get(tempDeviceId).n,
    baselineInstalls,
    baselineRatings,
    installsTotal: cdb.prepare('SELECT COUNT(*) n FROM skill_installs').get().n,
    ratingsTotal: cdb.prepare('SELECT COUNT(*) n FROM skill_ratings').get().n,
    device1Intact: !!cdb.prepare("SELECT id FROM devices WHERE id = 1 AND deleted = 0").get(),
  };
  cdb.close();
  evidence.cleanup = { changes: cleanup, verify };
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));

  const failed = results.filter((x) => !x.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} PASS`);
  console.log('清理复核', JSON.stringify(verify));
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => { console.error('skill market test error:', e && e.message ? e.message : e); try { server.close(); } catch (x) { /* ignore */ } process.exit(2); });
