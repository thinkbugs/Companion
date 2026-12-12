window.__APP_CFG={"pages":["pages/home/index","pages/chat/index","pages/control/index","pages/shows/index","pages/market/index","pages/ticket/index","pages/messages/index","pages/voice/index","pages/rituals/index","pages/appointment/index","pages/mine/index","pages/account/index","pages/login/index","pages/bind/index","pages/reminders/index","pages/faces/index","pages/members/index","pages/staff/index","pages/favorites/index","pages/guide/index","pages/about/index","pages/feedback/index","pages/contact/index","pages/people/index","pages/people/detail/index","pages/music/index"],"window":{"navigationBarBackgroundColor":"#12241f","navigationBarTextStyle":"white","navigationBarTitleText":"云班长","backgroundColor":"#f4f0e6","backgroundTextStyle":"dark","enablePullDownRefresh":false},"tabBar":{"color":"#6b7a73","selectedColor":"#2f6b57","backgroundColor":"#ffffff","borderStyle":"white","list":[{"pagePath":"pages/home/index","text":"首页","iconPath":"assets/icons/home-muted.png","selectedIconPath":"assets/icons/home-jade.png"},{"pagePath":"pages/chat/index","text":"对话","iconPath":"assets/icons/message-circle-muted.png","selectedIconPath":"assets/icons/message-circle-jade.png"},{"pagePath":"pages/control/index","text":"遥控","iconPath":"assets/icons/gamepad-2-muted.png","selectedIconPath":"assets/icons/gamepad-2-jade.png"},{"pagePath":"pages/shows/index","text":"表演","iconPath":"assets/icons/drama-muted.png","selectedIconPath":"assets/icons/drama-jade.png"},{"pagePath":"pages/mine/index","text":"我的","iconPath":"assets/icons/user-round-muted.png","selectedIconPath":"assets/icons/user-round-jade.png"}]},"version":"0.20.0"};
window.__MODS={};
window.__PAGES={};
var __def=function(id,fn){window.__MODS[id]=fn;};
var __page=function(route,def){window.__PAGES[route]=def;};

__def("app.js",function(module,exports,require){
const api = require('./utils/api');

App({
  globalData: {
    user: null,
    devices: [],
    deviceId: 0,
    redirecting: false,
  },
  onLaunch() {
    this.globalData.user = wx.getStorageSync('appUser') || null;
    this.globalData.deviceId = wx.getStorageSync('deviceId') || 0;
    if (!api.getToken()) {
      const pages = getCurrentPages();
      const current = pages.length ? pages[pages.length - 1].route : '';
      if (current && current.indexOf('pages/login/index') < 0) {
        wx.reLaunch({ url: '/pages/login/index' });
      }
    }
  },
  setUser(user) {
    this.globalData.user = user || null;
    if (user) wx.setStorageSync('appUser', user);
  },
  setDevices(devices) {
    this.globalData.devices = devices || [];
    if (!this.globalData.deviceId && this.globalData.devices.length) {
      this.setDevice(this.globalData.devices[0].id);
    }
  },
  setDevice(id) {
    this.globalData.deviceId = Number(id) || 0;
    wx.setStorageSync('deviceId', this.globalData.deviceId);
  },
});

});
__def("utils/api.js",function(module,exports,require){
const DEFAULT_BASE = 'https://yunbanzhang.tingxin.love';

function getBase() {
  return String(wx.getStorageSync('apiBase') || DEFAULT_BASE).replace(/\/+$/, '');
}

function setBase(base) {
  wx.setStorageSync('apiBase', String(base || '').replace(/\/+$/, ''));
}

function getToken() {
  return wx.getStorageSync('appToken') || '';
}

function setSession(token, user) {
  if (token) wx.setStorageSync('appToken', token);
  if (user) wx.setStorageSync('appUser', user);
}

function clearSession() {
  wx.removeStorageSync('appToken');
  wx.removeStorageSync('appUser');
  wx.removeStorageSync('deviceId');
}

function redirectLogin() {
  const app = getApp();
  if (app.globalData.redirecting) return;
  app.globalData.redirecting = true;
  setTimeout(() => { app.globalData.redirecting = false; }, 1200);
  wx.reLaunch({ url: '/pages/login/index' });
}

function request(path, options) {
  const opts = options || {};
  const token = getToken();
  return new Promise((resolve, reject) => {
    wx.request({
      url: getBase() + path,
      method: opts.method || 'GET',
      data: opts.data,
      timeout: opts.timeout || 20000,
      header: Object.assign(
        { 'Content-Type': 'application/json' },
        token ? { Authorization: 'Bearer ' + token } : {},
        token && opts.appTokenHeader ? { 'x-app-token': token } : {},
        opts.header || {}
      ),
      success(res) {
        const data = res.data || {};
        if (res.statusCode === 401) {
          if (!opts.noAuthRedirect) {
            clearSession();
            const pages = getCurrentPages();
            const route = pages.length ? pages[pages.length - 1].route : '';
            if (route.indexOf('pages/login/index') < 0) redirectLogin();
          }
          reject({ status: 401, message: data.error || '登录已过期', data });
          return;
        }
        if (res.statusCode === 428 && data.code === 'password_change_required') {
          const pages = getCurrentPages();
          const route = pages.length ? pages[pages.length - 1].route : '';
          if (route.indexOf('pages/account/index') < 0) {
            wx.reLaunch({ url: '/pages/account/index?force=1' });
          }
          reject({ status: 428, message: data.error || '请先修改密码', data });
          return;
        }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(data);
          return;
        }
        reject({ status: res.statusCode, message: data.detail || data.error || ('请求失败 HTTP ' + res.statusCode), data });
      },
      fail(err) {
        reject({ status: 0, message: (err && err.errMsg) || '网络不可达', error: err });
      },
    });
  });
}

function devOpenid() {
  let id = wx.getStorageSync('devOpenid');
  if (!id) {
    id = 'miniapp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    wx.setStorageSync('devOpenid', id);
  }
  return id;
}

async function authConfig() {
  return request('/api/app/v1/auth/config');
}

async function login(payload) {
  const data = await request('/api/app/v1/auth/login', { method: 'POST', data: payload, timeout: 15000 });
  if (data.token) setSession(data.token, data.user);
  return data;
}

async function autoLogin(profile) {
  const cfg = await authConfig().catch(() => ({ devMode: true }));
  if (cfg.devMode) {
    return login(Object.assign({ devOpenid: devOpenid() }, profile || {}));
  }
  const code = await new Promise((resolve, reject) => {
    wx.login({ success: (r) => (r.code ? resolve(r.code) : reject(new Error('微信登录失败'))), fail: reject });
  });
  return login(Object.assign({ code }, profile || {}));
}

async function passwordLogin(loginName, password) {
  const data = await request('/api/app/v1/auth/password/login', {
    method: 'POST', data: { loginName, password }, timeout: 20000,
  });
  if (data.token) setSession(data.token, data.user);
  return data;
}

function setPassword(data) { return request('/api/app/v1/auth/password', { method: 'POST', data }); }
function resetPassword(data) { return request('/api/app/v1/auth/password/reset', { method: 'POST', data }); }
function sessions() { return request('/api/app/v1/auth/sessions'); }
function revokeSession(id) { return request('/api/app/v1/auth/sessions/' + encodeURIComponent(id) + '/revoke', { method: 'POST' }); }
function logoutOtherSessions() { return request('/api/app/v1/auth/sessions/logout-others', { method: 'POST' }); }
function requestDeletion(reason) { return request('/api/app/v1/auth/deletion-request', { method: 'POST', data: { reason } }); }

function logout() {
  return request('/api/app/v1/auth/logout', { method: 'POST' }).catch(() => null).then(() => clearSession());
}

function me() { return request('/api/app/v1/me'); }
function overview(deviceId) { return request('/api/app/v1/me/overview' + (deviceId ? '?deviceId=' + deviceId : '')); }
function updateMe(data) { return request('/api/app/v1/me', { method: 'PATCH', data }); }
function devices() { return request('/api/app/v1/devices'); }
function device(id) { return request('/api/app/v1/devices/' + id); }
function bind(code) { return request('/api/app/v1/bind', { method: 'POST', data: { code } }); }

function command(id, type, payload, timeout) {
  return request('/api/app/v1/devices/' + id + '/command', {
    method: 'POST', data: { type, payload: payload || {} }, timeout: timeout || 60000,
  });
}

function turn(id, text, speak) {
  return request('/api/app/v1/devices/' + id + '/turns', {
    method: 'POST', data: { text, speak: !!speak }, timeout: 120000,
  });
}

function turns(id) { return request('/api/app/v1/devices/' + id + '/turns'); }
function actions(id) { return request('/api/app/v1/devices/' + id + '/actions'); }
function expressions(id, params) {
  const q = [];
  const p = params || {};
  if (p.page) q.push('page=' + p.page);
  if (p.pageSize) q.push('pageSize=' + p.pageSize);
  if (p.category) q.push('category=' + encodeURIComponent(p.category));
  if (p.q) q.push('q=' + encodeURIComponent(p.q));
  return request('/api/app/v1/devices/' + id + '/expressions' + (q.length ? '?' + q.join('&') : ''));
}

function reminders(id) { return request('/api/app/v1/devices/' + id + '/reminders'); }
function addReminder(id, data) { return request('/api/app/v1/devices/' + id + '/reminders', { method: 'POST', data }); }
function deleteReminder(id, reminderId) { return request('/api/app/v1/devices/' + id + '/reminders/' + reminderId, { method: 'DELETE' }); }

function faces(id) { return request('/api/app/v1/devices/' + id + '/faces'); }
function registerFace(id, name) { return request('/api/app/v1/devices/' + id + '/faces/register', { method: 'POST', data: { name }, timeout: 40000 }); }
function forgetFace(id, faceId) { return request('/api/app/v1/devices/' + id + '/faces/' + encodeURIComponent(faceId), { method: 'DELETE' }); }

function sensor(id) { return request('/api/app/v1/devices/' + id + '/sensor'); }

function visionSnapshot(id, timeout) {
  return new Promise((resolve, reject) => {
    const token = getToken();
    wx.request({
      url: getBase() + '/api/app/v1/devices/' + id + '/vision/snapshot?t=' + Date.now(),
      method: 'GET',
      responseType: 'arraybuffer',
      timeout: timeout || 15000,
      header: token ? { Authorization: 'Bearer ' + token } : {},
      success(res) {
        if (res.statusCode === 200 && res.data && res.data.byteLength) { resolve(res.data); return; }
        reject({ status: res.statusCode, message: res.statusCode === 429 ? '画面刷新太频繁' : '读取设备画面失败' });
      },
      fail(err) { reject({ status: 0, message: (err && err.errMsg) || '画面不可达' }); },
    });
  });
}

function members(id) { return request('/api/app/v1/devices/' + id + '/members'); }
function createMemberCode(id, data) { return request('/api/app/v1/devices/' + id + '/members/code', { method: 'POST', data }); }
function removeMember(id, userId) { return request('/api/app/v1/devices/' + id + '/members/' + userId, { method: 'DELETE' }); }
function unbindMe(id) { return request('/api/app/v1/devices/' + id + '/members/me', { method: 'DELETE' }); }

function alerts() { return request('/api/app/v1/alerts'); }
function handoffs() { return request('/api/app/v1/handoffs'); }
function staffOverview() { return request('/api/app/v1/staff/overview'); }
function runStaffSchedule(id) { return request('/api/app/v1/staff/schedules/' + id + '/run', { method: 'POST', timeout: 20000 }); }
function resolveStaffHandoff(id) { return request('/api/app/v1/staff/handoffs/' + id + '/resolve', { method: 'POST' }); }
function resolveStaffAlert(id) { return request('/api/app/v1/staff/alerts/' + id + '/resolve', { method: 'POST' }); }
function memories() { return request('/api/app/v1/memories'); }
function deleteMemory(id) { return request('/api/app/v1/memories/' + id, { method: 'DELETE' }); }
function people() { return request('/openapi/v1/people', { noAuthRedirect: true, appTokenHeader: true }); }
function personMemory(id) { return request('/openapi/v1/people/' + encodeURIComponent(id) + '/memory', { noAuthRedirect: true, appTokenHeader: true }); }
function updatePersonMemory(personId, memoryId, content) {
  return request('/openapi/v1/people/' + encodeURIComponent(personId) + '/memory/' + encodeURIComponent(memoryId), {
    method: 'PATCH', data: { content }, noAuthRedirect: true, appTokenHeader: true,
  });
}
function deletePersonMemory(personId, memoryId) {
  return request('/openapi/v1/people/' + encodeURIComponent(personId) + '/memory/' + encodeURIComponent(memoryId), {
    method: 'DELETE', noAuthRedirect: true, appTokenHeader: true,
  });
}
function exportPersonMemory(id) {
  return request('/openapi/v1/people/' + encodeURIComponent(id) + '/memory/export?format=json', { noAuthRedirect: true, appTokenHeader: true });
}
function togglePersonMemory(id, enabled) {
  return request('/openapi/v1/people/' + encodeURIComponent(id), {
    method: 'PATCH', data: { memory_enabled: !!enabled }, noAuthRedirect: true, appTokenHeader: true,
  });
}
function deviceMusic(id) {
  return request('/openapi/v1/devices/' + encodeURIComponent(id) + '/music', { noAuthRedirect: true, appTokenHeader: true });
}
function stopDeviceMusic(id) {
  return request('/openapi/v1/devices/' + encodeURIComponent(id) + '/music/stop', {
    method: 'POST', noAuthRedirect: true, appTokenHeader: true,
  });
}
function media() { return request('/api/app/v1/media'); }
function favorites(kind) { return request('/api/app/v1/favorites' + (kind ? '?kind=' + encodeURIComponent(kind) : '')); }
function addFavorite(kind, refId, label) { return request('/api/app/v1/favorites', { method: 'POST', data: { kind, refId, label } }); }
function removeFavorite(id) { return request('/api/app/v1/favorites/' + id, { method: 'DELETE' }); }

function remoteMove(deviceId, dir, step) { return request('/api/app/v1/devices/' + deviceId + '/remote/move', { method: 'POST', data: { dir, step }, timeout: 12000 }); }
function remoteStop(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/remote/stop', { method: 'POST', timeout: 12000 }); }
function remoteStatus(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/remote/status', { timeout: 8000 }); }

function performances(deviceId) { return request('/api/app/v1/performances?deviceId=' + deviceId); }
function previewPerformance(deviceId, code) { return request('/api/app/v1/devices/' + deviceId + '/performances/' + code + '/preview', { method: 'POST', timeout: 20000 }); }
function startPerformance(deviceId, code) { return request('/api/app/v1/devices/' + deviceId + '/performances/' + code + '/start', { method: 'POST', timeout: 20000 }); }
function downloadPerformance(deviceId, code) { return request('/api/app/v1/devices/' + deviceId + '/performances/' + code + '/download', { method: 'POST', timeout: 15000 }); }
function removePerformanceDownload(deviceId, code) { return request('/api/app/v1/devices/' + deviceId + '/performances/' + code + '/download', { method: 'DELETE', timeout: 15000 }); }
function requestHandoff(deviceId, reason, summary) { return request('/api/app/v1/devices/' + deviceId + '/handoff', { method: 'POST', data: { reason, summary }, timeout: 15000 }); }
function performanceRun(deviceId, runId) { return request('/api/app/v1/devices/' + deviceId + '/performances/runs/' + runId); }
function activePerformance(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/performances/active'); }
function stopPerformance(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/performances/stop', { method: 'POST' }); }


function takeTicket(deviceId, data) { return request('/api/app/v1/devices/' + deviceId + '/tickets', { method: 'POST', data, timeout: 15000 }); }
function currentTicket(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/tickets/current'); }
function cancelTicket(deviceId, ticketId) { return request('/api/app/v1/devices/' + deviceId + '/tickets/' + ticketId + '/cancel', { method: 'POST' }); }
function submitReview(deviceId, data) { return request('/api/app/v1/devices/' + deviceId + '/reviews', { method: 'POST', data, timeout: 15000 }); }
function myReview(deviceId, ticketId) { return request('/api/app/v1/devices/' + deviceId + '/reviews/mine?ticketId=' + (ticketId || 0)); }
function staffTickets(deviceId, status) { return request('/api/app/v1/staff/tickets?deviceId=' + (deviceId || 0) + '&status=' + encodeURIComponent(status || '')); }
function callTicket(ticketId, data) { return request('/api/app/v1/staff/tickets/' + ticketId + '/call', { method: 'POST', data: data || {}, timeout: 20000 }); }
function ticketAction(ticketId, action) { return request('/api/app/v1/staff/tickets/' + ticketId + '/' + action, { method: 'POST' }); }
function staffReviews(deviceId, days) { return request('/api/app/v1/staff/reviews?deviceId=' + (deviceId || 0) + '&days=' + (days || 7)); }
function staffJourney(days) { return request('/api/app/v1/staff/journey?days=' + (days || 7)); }


function familyMessages(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/messages'); }
function sendFamilyMessage(deviceId, data) { return request('/api/app/v1/devices/' + deviceId + '/messages', { method: 'POST', data, timeout: 90000 }); }
function playFamilyMessage(deviceId, messageId) { return request('/api/app/v1/devices/' + deviceId + '/messages/' + messageId + '/play', { method: 'POST', timeout: 90000 }); }
function rituals(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/rituals'); }
function createRitual(deviceId, data) { return request('/api/app/v1/devices/' + deviceId + '/rituals', { method: 'POST', data }); }
function deleteRitual(deviceId, id) { return request('/api/app/v1/devices/' + deviceId + '/rituals/' + id, { method: 'DELETE' }); }
function toggleRitual(deviceId, id, enabled) { return request('/api/app/v1/devices/' + deviceId + '/rituals/' + id + '/toggle', { method: 'POST', data: { enabled } }); }


function appointmentSlots(deviceId, date, serviceType) { return request('/api/app/v1/devices/' + deviceId + '/appointments/slots?date=' + encodeURIComponent(date) + '&serviceType=' + encodeURIComponent(serviceType || 'other')); }
function createAppointment(deviceId, data) { return request('/api/app/v1/devices/' + deviceId + '/appointments', { method: 'POST', data }); }
function myAppointments(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/appointments/mine'); }
function cancelAppointment(deviceId, id) { return request('/api/app/v1/devices/' + deviceId + '/appointments/' + id + '/cancel', { method: 'POST' }); }
function checkinAppointment(deviceId, id) { return request('/api/app/v1/devices/' + deviceId + '/appointments/' + id + '/checkin', { method: 'POST' }); }
function staffAppointments(date, deviceId) { return request('/api/app/v1/staff/appointments?date=' + encodeURIComponent(date) + '&deviceId=' + (deviceId || 0)); }
function staffAppointmentAction(id, action) { return request('/api/app/v1/staff/appointments/' + id + '/' + action, { method: 'POST' }); }
function staffWindows() { return request('/api/app/v1/staff/windows'); }


function anniversaries(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/anniversaries'); }
function createAnniversary(deviceId, data) { return request('/api/app/v1/devices/' + deviceId + '/anniversaries', { method: 'POST', data }); }
function deleteAnniversary(deviceId, id) { return request('/api/app/v1/devices/' + deviceId + '/anniversaries/' + id, { method: 'DELETE' }); }
function toggleAnniversary(deviceId, id, enabled) { return request('/api/app/v1/devices/' + deviceId + '/anniversaries/' + id + '/toggle', { method: 'POST', data: { enabled } }); }

function marketPackages(deviceId) { return request('/api/app/v1/market/packages?deviceId=' + (deviceId || 0)); }
function marketPackage(id, deviceId) { return request('/api/app/v1/market/packages/' + id + '?deviceId=' + (deviceId || 0)); }
function claimMarketPackage(id, deviceId) { return request('/api/app/v1/market/packages/' + id + '/claim', { method: 'POST', data: { deviceId }, timeout: 20000 }); }
function marketClaimed(deviceId) { return request('/api/app/v1/market/claimed?deviceId=' + (deviceId || 0)); }

function familyVoice() { return request('/api/app/v1/family-voice'); }
function enrollFamilyVoice(data) { return request('/api/app/v1/family-voice', { method: 'POST', data, timeout: 60000 }); }
function previewFamilyVoice(text) { return request('/api/app/v1/family-voice/preview', { method: 'POST', data: { text }, timeout: 120000 }); }
function deleteFamilyVoice() { return request('/api/app/v1/family-voice', { method: 'DELETE' }); }

module.exports = {
  DEFAULT_BASE, getBase, setBase, getToken, setSession, clearSession,
  authConfig, login, autoLogin, passwordLogin, setPassword, resetPassword, sessions, revokeSession, logoutOtherSessions, requestDeletion, logout, devOpenid,
  me, updateMe, devices, device, bind, command, turn, turns,
  overview,
  actions, expressions, reminders, addReminder, deleteReminder,
  faces, registerFace, forgetFace, sensor, visionSnapshot,
  members, createMemberCode, removeMember, unbindMe,
  alerts, handoffs, staffOverview, runStaffSchedule, resolveStaffHandoff, resolveStaffAlert, memories, deleteMemory,
  people, personMemory, updatePersonMemory, deletePersonMemory, exportPersonMemory, togglePersonMemory,
  media, deviceMusic, stopDeviceMusic, favorites, addFavorite, removeFavorite, remoteMove, remoteStop, remoteStatus,
  performances, previewPerformance, startPerformance, performanceRun, activePerformance, stopPerformance, downloadPerformance, removePerformanceDownload, marketPackages, marketPackage, claimMarketPackage, marketClaimed, requestHandoff, appointmentSlots, createAppointment, myAppointments, cancelAppointment, checkinAppointment, staffAppointments, staffAppointmentAction, staffWindows, anniversaries, createAnniversary, deleteAnniversary, toggleAnniversary, familyMessages, sendFamilyMessage, playFamilyMessage, rituals, createRitual, deleteRitual, toggleRitual, takeTicket, currentTicket, cancelTicket, submitReview, myReview, staffTickets, callTicket, ticketAction, staffReviews, staffJourney, familyVoice, enrollFamilyVoice, previewFamilyVoice, deleteFamilyVoice,
};

});
__def("utils/people-mock.js",function(module,exports,require){
/*
 * Development-only demo data while the people/memory API is not deployed.
 * Pages must surface the "演示数据" banner whenever this module is used.
 */

const people = [
  {
    id: 'demo_self',
    name: '戎耀会',
    relation: '本人',
    firstTalkAt: new Date('2026-11-28T10:20:00+08:00').getTime(),
    memoryEnabled: true,
  },
  {
    id: 'demo_mother',
    name: '王秀兰',
    relation: '母亲',
    firstTalkAt: new Date('2026-12-02T16:05:00+08:00').getTime(),
    memoryEnabled: false,
  },
];

const memories = {
  demo_self: [
    { id: 'demo_m1', type: 'fact', content: '本人是退役军人，曾在陆军服役。', sourceAt: new Date('2026-11-28T10:21:00+08:00').getTime() },
    { id: 'demo_m2', type: 'pref', content: '喜欢听军旅歌曲，尤其是《驼铃》。', sourceAt: new Date('2026-12-01T09:12:00+08:00').getTime() },
    { id: 'demo_m3', type: 'event', content: '12 月 5 日咨询过优待证补办进度。', sourceAt: new Date('2026-12-05T14:30:00+08:00').getTime() },
  ],
  demo_mother: [
    { id: 'demo_m4', type: 'pref', content: '喜欢越剧，下午常听收音机。', sourceAt: new Date('2026-12-02T16:08:00+08:00').getTime() },
    { id: 'demo_m5', type: 'fact', content: '对花生过敏，饮食需要避开。', sourceAt: new Date('2026-12-03T11:20:00+08:00').getTime() },
  ],
};

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function list() {
  return clone(people.map((p) => Object.assign({}, p, { memoryCount: (memories[p.id] || []).length })));
}

function get(id) {
  const found = people.find((p) => p.id === id);
  return found ? clone(Object.assign({}, found, { memoryCount: (memories[id] || []).length })) : null;
}

function listMemories(id) {
  return clone(memories[id] || []);
}

function update(personId, memoryId, content) {
  const list = memories[personId] || [];
  const item = list.find((m) => m.id === memoryId);
  if (!item) throw new Error('记忆不存在');
  item.content = String(content || '').trim();
  return clone(item);
}

function remove(personId, memoryId) {
  const list = memories[personId] || [];
  const index = list.findIndex((m) => m.id === memoryId);
  if (index >= 0) list.splice(index, 1);
  return { ok: index >= 0 };
}

function toggle(personId, enabled) {
  const person = people.find((p) => p.id === personId);
  if (!person) throw new Error('人物不存在');
  person.memoryEnabled = !!enabled;
  return clone(person);
}

function exportPayload(personId) {
  const person = get(personId);
  return {
    exportedAt: new Date().toISOString(),
    person,
    memories: listMemories(personId),
    demo: true,
  };
}

module.exports = { list, get, listMemories, update, remove, toggle, exportPayload };

});
__def("utils/util.js",function(module,exports,require){
function pad(n) { return n < 10 ? '0' + n : '' + n; }

function fmtTime(ts) {
  if (!ts) return '—';
  const d = new Date(Number(ts));
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(Number(ts));
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function relative(ts) {
  if (!ts) return '暂无记录';
  const diff = Date.now() - Number(ts);
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
  if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
  return Math.floor(diff / 86400000) + ' 天前';
}

function relationLabel(relation) {
  return { owner: '主人', family: '家人', visitor: '访客', staff: '服务站' }[relation] || relation || '成员';
}

function batteryText(battery, charging) {
  if (battery === null || battery === undefined) return '电量未知';
  return battery + '%' + (charging ? ' · 充电中' : '');
}

function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

const CHAT_PREFIX = 'chat_';

function loadChat(deviceId) {
  try { return wx.getStorageSync(CHAT_PREFIX + deviceId) || []; } catch (e) { return []; }
}

function saveChat(deviceId, messages) {
  try { wx.setStorageSync(CHAT_PREFIX + deviceId, (messages || []).slice(-40)); } catch (e) { /* ignore */ }
}

function toastError(err) {
  wx.showToast({ title: (err && err.message) || '操作失败', icon: 'none', duration: 2600 });
}

module.exports = {
  pad, fmtTime, fmtDate, relative, relationLabel, batteryText, clone, loadChat, saveChat, toastError,
};

});
__def("pages/home/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

const ICON = {
  迎宾接待: 'medal', 分流引导: 'map-pin', 政策服务: 'clipboard-list', 招聘就业: 'graduation-cap',
  军体拳: 'swords', 仪式活动: 'theater', 讲解导览: 'map-pin', 安全反诈: 'shield-alert',
  等候服务: 'timer', 满意度: 'heart', 活动暖场: 'party-popper', 日常陪伴: 'moon',
  节日祝福: 'gift', 生日纪念: 'cake', 音乐律动: 'music-4', 健康提醒: 'stethoscope',
  学习助老: 'notebook-pen', 亲子互动: 'baby', 睡前陪伴: 'moon', 合影互动: 'camera',
};

Page({
  data: {
    user: null,
    devices: [],
    current: null,
    mode: 'owner',
    degree: 0,
    loading: true,
    busy: '',
    greeting: '您好',
    dateText: '',
    relationText: '',
    alert: null,
    lastTurn: null,
    nextReminder: null,
    memberCount: 0,
    memberNames: '',
    members: [],
    ritual: null,
    ritualEligible: false,
    ritualReason: '',
    recommended: [],
    health: [],
    isStaff: false,
    staff: null,
    schedules: [],
    expiresText: '',
    quick: [
      { key: 'hello', label: '打个招呼', icon: 'hand', tone: '' },
      { key: 'salute', label: '敬礼', icon: 'medal', tone: 'copper' },
      { key: 'martial', label: '军体拳', icon: 'swords', tone: 'ink' },
      { key: 'shows', label: '看节目', icon: 'drama', tone: 'copper' },
    ],
    services: [
      { key: 'policy', label: '政策咨询', icon: 'clipboard-list', desc: '优待证/补助' },
      { key: 'guide', label: '办事指南', icon: 'map-pin', desc: '材料与流程' },
      { key: 'job', label: '找工作', icon: 'graduation-cap', desc: '岗位与培训' },
      { key: 'human', label: '人工服务', icon: 'user-round', desc: '转服务站' },
    ],
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.refresh();
  },
  onShow() {
    if (api.getToken()) this.refresh();
  },
  onPullDownRefresh() {
    this.refresh().then(() => wx.stopPullDownRefresh());
  },
  greetingOf(hour) {
    if (hour < 6) return '夜深了';
    if (hour < 11) return '早上好';
    if (hour < 14) return '中午好';
    if (hour < 18) return '下午好';
    return '晚上好';
  },
  dateText() {
    const d = new Date();
    const w = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    return `${d.getMonth() + 1}月${d.getDate()}日 · 周${w}`;
  },
  ritualForHour(hour) {
    if (hour >= 5 && hour < 11) return { code: 'personal_morning', name: '专属早安', sub: '称呼 · 日期 · 一句鼓励', icon: 'sun' };
    if (hour >= 20 || hour < 5) return { code: 'lullaby_breath', name: '睡前放松', sub: '呼吸引导 · 纯语音不移动', icon: 'moon' };
    return { code: 'story_time', name: '老兵故事会', sub: '一段军旅故事 · 陪您坐会儿', icon: 'notebook-pen' };
  },
  async refresh() {
    try {
      const me = await api.me();
      const app = getApp();
      app.setUser(me.user);
      app.setDevices(me.devices || []);
      const devices = me.devices || [];
      let current = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      const mode = me.user.role === 'staff' ? 'staff' : ((current && current.relation) || 'owner');
      const hour = new Date().getHours();
      const ritual = this.ritualForHour(hour);
      this.setData({
        user: me.user,
        devices,
        current,
        mode,
        degree: current && typeof current.battery === 'number' ? Math.max(0, Math.min(100, current.battery)) * 3.6 : 0,
        greeting: this.greetingOf(hour),
        dateText: this.dateText(),
        relationText: current ? util.relationLabel(current.relation) : '',
        isStaff: me.user.role === 'staff',
        loading: false,
        alert: null,
        lastTurn: null,
        nextReminder: null,
        memberCount: 0,
        memberNames: '',
        members: [],
        ritual,
        ritualEligible: false,
        ritualReason: '',
        recommended: [],
        health: [],
        staff: null,
        schedules: [],
        expiresText: '',
      });
      if (current) {
        app.setDevice(current.id);
        await this.loadDevice(current, mode, ritual);
        await this.loadPrograms(current, ritual, mode);
      }
      if (me.user.role === 'staff') await this.loadStaff();
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  async loadDevice(device, mode, ritual) {
    try {
      const detail = await api.device(device.id);
      const d = detail.device || device;
      const members = detail.members || [];
      this.setData({
        current: d,
        degree: typeof d.battery === 'number' ? Math.max(0, Math.min(100, d.battery)) * 3.6 : 0,
        alert: (detail.alerts && detail.alerts[0]) || null,
        memberCount: detail.memberCount || members.length || 0,
        members,
        memberNames: members.slice(0, 3).map((m) => m.nickname || '家人').join('、'),
        expiresText: d.expiresAt ? util.fmtDate(d.expiresAt) : (device.expiresAt ? util.fmtDate(device.expiresAt) : ''),
        health: [
          { icon: 'battery-charging', tone: 'jade', label: '电量', value: d.battery === null ? '未知' : d.battery + '%' + (d.charging ? ' · 充电中' : '') },
          { icon: d.online ? 'wifi' : 'wifi-off', tone: d.online ? 'jade' : 'muted', label: '连接', value: d.online ? (d.companionOnline ? '伴侣在线' : '在线') : '离线' },
          { icon: 'server', tone: 'jade', label: '固件', value: d.firmware || '未知' },
          { icon: 'history', tone: 'jade', label: '最近心跳', value: d.lastSeen ? util.relative(d.lastSeen) : '无记录' },
        ],
      });
      this.setData({
        ritualEligible: !!d.online,
        ritualReason: d.online ? '' : '机器人离线，暂时不能开演',
      });
    } catch (e) { /* ignore */ }
    try {
      const t = await api.turns(device.id);
      if (t.turns && t.turns.length) this.setData({ lastTurn: t.turns[0] });
    } catch (e) { /* ignore */ }
    try {
      const r = await api.reminders(device.id);
      const list = (r.reminders || []).filter((x) => x && x.at && x.at > Date.now()).sort((a, b) => a.at - b.at);
      if (list.length) this.setData({ nextReminder: Object.assign({}, list[0], { timeText: util.fmtDate(list[0].at) }) });
    } catch (e) { /* ignore */ }
    try {
      const m = await api.alerts();
      const open = (m.alerts || []).find((a) => a.deviceId === device.id) || null;
      if (open) this.setData({ alert: open });
    } catch (e) { /* ignore */ }
  },
  async loadPrograms(device, ritual, mode) {
    try {
      const r = await api.performances(device.id);
      const all = (r.programs || []).filter((p) => mode === 'staff' || (p.audiences || []).includes('c'));
      const hour = new Date().getHours();
      const prefer = hour < 11
        ? ['good_morning', 'elder_phone_class', 'morning_open', 'story_time']
        : (hour >= 20
          ? ['lullaby_breath', 'goodnight_story', 'story_time', 'old_song_time']
          : ['photo_pose', 'riddle_game', 'old_song_time', 'anti_fraud_home']);
      const picked = [];
      for (const code of prefer) {
        const p = all.find((x) => x.code === code && x.code !== ritual.code);
        if (p && !picked.some((x) => x.code === code)) picked.push(this.decorateProgram(p));
      }
      for (const p of all) {
        if (picked.length >= 4) break;
        if (p.code !== ritual.code && !picked.some((x) => x.code === p.code)) picked.push(this.decorateProgram(p));
      }
      this.setData({ recommended: picked.slice(0, 4) });
    } catch (e) { /* ignore */ }
  },
  decorateProgram(p) {
    const sec = Math.round((p.durationMs || 0) / 1000);
    return Object.assign({}, p, {
      durationText: Math.floor(sec / 60) + ':' + util.pad(sec % 60),
      icon: ICON[p.category] || 'drama',
      eligible: !!(p.eligibility && p.eligibility.eligible),
      reason: (p.eligibility && p.eligibility.reason) || '',
    });
  },
  async loadStaff() {
    try {
      const s = await api.staffOverview();
      this.setData({ staff: s, schedules: s.schedules || [] });
    } catch (e) { /* ignore */ }
  },
  selectDevice(e) {
    const id = Number(e.currentTarget.dataset.id);
    const d = this.data.devices.find((x) => x.id === id);
    if (!d) return;
    getApp().setDevice(id);
    if (this.data.mode === 'staff') { wx.switchTab({ url: '/pages/control/index' }); return; }
    this.setData({ current: d, degree: typeof d.battery === 'number' ? Math.max(0, Math.min(100, d.battery)) * 3.6 : 0, alert: null, lastTurn: null, nextReminder: null });
    this.refresh();
  },
  async runQuick(e) {
    const key = e.currentTarget.dataset.key;
    if (key === 'shows') { wx.switchTab({ url: '/pages/shows/index' }); return; }
    const d = this.data.current;
    if (!d) return;
    const map = {
      hello: { type: 'say', payload: { text: '老班长您好，我是云班长。' }, busy: '正在打招呼' },
      salute: { type: 'custom-action', payload: { name: 'cer_salute' }, busy: '正在敬礼' },
      martial: { type: 'custom-action', payload: { name: 'jq_01' }, busy: '正在打军体拳', timeout: 120000 },
    };
    if (key === 'martial') {
      wx.showModal({
        title: '军体拳第一式',
        content: '将让机器人起身演示 jq_01，请确认周围空间安全。低电量时机器人会拒绝动作。',
        success: (r) => { if (r.confirm) this.fire(map[key]); },
      });
      return;
    }
    this.fire(map[key]);
  },
  async fire(cmd) {
    const d = this.data.current;
    if (!d) return;
    this.setData({ busy: cmd.busy });
    try {
      const r = await api.command(d.id, cmd.type, cmd.payload, cmd.timeout || 60000);
      if (!r.ok) throw new Error(r.error || '执行失败');
      wx.showToast({ title: '已执行', icon: 'success' });
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ busy: '' });
    }
  },
  startRitual() {
    const d = this.data.current;
    const ritual = this.data.ritual;
    if (!d || !ritual) return;
    if (!this.data.ritualEligible) {
      wx.showToast({ title: this.data.ritualReason || '暂时不能开演', icon: 'none' });
      return;
    }
    wx.showModal({
      title: ritual.name,
      content: '将让机器人用语音陪伴您完成这段仪式，可随时停止。',
      confirmText: '开始',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ busy: '准备中' });
        try {
          const out = await api.startPerformance(d.id, ritual.code);
          wx.showToast({ title: '已开始', icon: 'success' });
          if (out.run) { setTimeout(() => wx.switchTab({ url: '/pages/shows/index' }), 500); }
        } catch (e) {
          util.toastError(e);
        } finally {
          this.setData({ busy: '' });
        }
      },
    });
  },
  openService(e) {
    const key = e.currentTarget.dataset.key;
    const d = this.data.current;
    if (!d) { wx.navigateTo({ url: '/pages/bind/index' }); return; }
    if (key === 'human') {
      wx.showModal({
        title: '转人工服务',
        content: '将登记一条服务站工单，员工会尽快联系您。',
        confirmText: '登记',
        success: async (r) => {
          if (!r.confirm) return;
          try {
            const out = await api.requestHandoff(d.id, '小程序请求人工协助', '来自首页服务入口');
            wx.showToast({ title: '已登记 #' + out.handoffId, icon: 'success' });
          } catch (err) { util.toastError(err); }
        },
      });
      return;
    }
    const prompts = {
      policy: '我想咨询优待证和抚恤补助政策。',
      guide: '请告诉我优待证办理需要哪些材料、走哪些流程。',
      job: '我想找工作，帮我看看适合退役军人的岗位和培训。',
    };
    wx.setStorageSync('chatPrompt', prompts[key] || '');
    wx.switchTab({ url: '/pages/chat/index' });
  },
  openRecommended(e) {
    const p = e.currentTarget.dataset.item;
    if (!p) return;
    wx.setStorageSync('showFocus', p.code);
    wx.switchTab({ url: '/pages/shows/index' });
  },
  goChat() { wx.switchTab({ url: '/pages/chat/index' }); },
  goControl() { wx.switchTab({ url: '/pages/control/index' }); },
  goShows() { wx.switchTab({ url: '/pages/shows/index' }); },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  goReminders() { wx.navigateTo({ url: '/pages/reminders/index' }); },
  goFaces() { wx.navigateTo({ url: '/pages/faces/index' }); },
  goMembers() { wx.navigateTo({ url: '/pages/members/index' }); },
  goStaff() { wx.navigateTo({ url: '/pages/staff/index' }); },
  goMine() { wx.switchTab({ url: '/pages/mine/index' }); },
  goTicket() { wx.navigateTo({ url: '/pages/ticket/index' }); },
  goAppointment() { wx.navigateTo({ url: '/pages/appointment/index' }); },
  goMarket() { wx.navigateTo({ url: '/pages/market/index' }); },
  goMessages() { wx.navigateTo({ url: '/pages/messages/index' }); },
  goRituals() { wx.navigateTo({ url: '/pages/rituals/index' }); },
  dismissAlert() { this.setData({ alert: null }); },
});

});
__def("pages/chat/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    deviceName: '',
    messages: [],
    input: '',
    speak: false,
    sending: false,
    scrollTo: '',
    quick: ['优待证怎么申领？', '服务站今天上班吗？', '给我讲讲老兵故事', '帮我定个吃药的提醒'],
    plusPanel: false,
    userAvatar: '',
    userInitial: '微',
    loading: true,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    const user = wx.getStorageSync('appUser') || {};
    this.setData({ userAvatar: user.avatar || '', userInitial: (user.nickname || '微').slice(0, 1) });
    this.load();
  },
  onShow() {
    if (!api.getToken()) return;
    const app = getApp();
    const id = app.globalData.deviceId;
    if (id && (!this.data.device || this.data.device.id !== id)) this.load();
    this.consumePrompt();
  },
  onHide() { this.setData({ plusPanel: false }); },
  decorate(list) {
    let prev = 0;
    return (list || []).map((m) => {
      const showTime = !prev || (m.ts - prev > 5 * 60 * 1000);
      prev = m.ts;
      return Object.assign({}, m, { showTime, timeText: util.fmtTime(m.ts) });
    });
  },
  async load() {
    const app = getApp();
    let id = app.globalData.deviceId;
    try {
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === id) || devices[0] || null;
      if (!device) { this.setData({ loading: false }); return; }
      app.setDevice(device.id);
      id = device.id;
      let messages = util.loadChat(id);
      if (!messages.length) {
        const r = await api.turns(id);
        const turns = (r.turns || []).slice().reverse();
        turns.forEach((t) => {
          if (t.user) messages.push({ id: 'u' + t.id, role: 'user', text: t.user, ts: t.ts });
          if (t.assistant) messages.push({ id: 'a' + t.id, role: 'assistant', text: t.assistant, sources: t.sources || [], ts: t.ts });
        });
      }
      if (!messages.length) {
        messages.push({ id: 'welcome', role: 'assistant', text: '老班长您好，我是云班长。可以问我政策、办事和站内服务。', ts: Date.now() });
      }
      messages = this.decorate(messages);
      util.saveChat(id, messages);
      wx.setNavigationBarTitle({ title: device.name || '云班长' });
      this.setData({ device, deviceName: device.name, messages, loading: false });
      if (this.pendingPrompt) this.consumePrompt();
      this.scrollBottom();
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  consumePrompt() {
    let prompt = '';
    try { prompt = wx.getStorageSync('chatPrompt') || ''; } catch (e) { prompt = ''; }
    if (!prompt) return;
    if (!this.data.device) { this.pendingPrompt = prompt; return; }
    wx.removeStorageSync('chatPrompt');
    this.pendingPrompt = '';
    this.setData({ input: prompt });
    setTimeout(() => { if (this.data.device && !this.data.sending) this.send(); }, 600);
  },
  onInput(e) { this.setData({ input: e.detail.value }); },
  toggleSpeak() { this.setData({ speak: !this.data.speak }); },
  togglePlus() { this.setData({ plusPanel: !this.data.plusPanel }); },
  useQuick(e) {
    this.setData({ input: e.currentTarget.dataset.text, plusPanel: false });
    this.send();
  },
  micHint() {
    wx.showModal({
      title: '语音对话',
      content: '语音请直接在机器人旁说“云班长”。手机上目前只支持文字，避免与机器人麦克风互相抢占。',
      showCancel: false,
    });
  },
  goShows() { this.setData({ plusPanel: false }); wx.switchTab({ url: '/pages/shows/index' }); },
  goReminders() { this.setData({ plusPanel: false }); wx.navigateTo({ url: '/pages/reminders/index' }); },
  goMembers() { this.setData({ plusPanel: false }); wx.navigateTo({ url: '/pages/members/index' }); },
  goFaces() { this.setData({ plusPanel: false }); wx.navigateTo({ url: '/pages/faces/index' }); },
  goMessages() { this.setData({ plusPanel: false }); wx.navigateTo({ url: '/pages/messages/index' }); },
  scrollBottom() {
    setTimeout(() => this.setData({ scrollTo: 'bottom-anchor' }), 60);
  },
  async send() {
    const text = String(this.data.input || '').trim();
    const device = this.data.device;
    if (!text || this.data.sending || !device) return;
    let messages = this.data.messages.concat([{ id: 'u' + Date.now(), role: 'user', text, ts: Date.now() }]);
    messages = this.decorate(messages);
    this.setData({ messages, input: '', sending: true, plusPanel: false });
    util.saveChat(device.id, messages);
    this.scrollBottom();
    try {
      const r = await api.turn(device.id, text, this.data.speak);
      if (!r.ok) throw new Error(r.error || '对话失败');
      const reply = r.reply || '我暂时没有查到相关内容，可以换个说法再问我。';
      messages.push({ id: 'a' + Date.now(), role: 'assistant', text: reply, sources: r.sources || [], spoken: !!r.spoken, ts: Date.now() });
      messages = this.decorate(messages);
      this.setData({ messages });
      util.saveChat(device.id, messages);
    } catch (e) {
      messages.push({ id: 'e' + Date.now(), role: 'error', text: e.message || '网络异常，请稍后再试', ts: Date.now() });
      messages = this.decorate(messages);
      this.setData({ messages });
      util.saveChat(device.id, messages);
    } finally {
      this.setData({ sending: false });
      this.scrollBottom();
    }
  },
  clearHistory() {
    const device = this.data.device;
    if (!device) return;
    wx.showModal({
      title: '清空本机对话',
      content: '只清除小程序本地缓存，不影响后台对话审计。',
      success: (r) => {
        if (!r.confirm) return;
        const messages = this.decorate([{ id: 'welcome', role: 'assistant', text: '对话已清空。老班长，想问点什么？', ts: Date.now() }]);
        util.saveChat(device.id, messages);
        this.setData({ messages });
      },
    });
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
});

});
__def("pages/control/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    steps: [1, 3, 5],
    step: 3,
    turnSteps: [{ step: 1, label: '小转' }, { step: 2, label: '大转' }],
    turnStep: 1,
    volume: 70,
    screenText: '',
    voiceText: '',
    busy: '',
    loading: true,
    framePath: '',
    frameError: '',
    frameUpdatedText: '',
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.frameSlot = 0;
    this.load();
  },
  onShow() {
    if (!api.getToken()) return;
    const id = getApp().globalData.deviceId;
    if (id && (!this.data.device || this.data.device.id !== id)) {
      this.load();
    } else if (this.data.device) {
      this.startFrames();
    }
  },
  onHide() { this.stopFrames(); },
  onUnload() { this.stopFrames(); },
  async load() {
    const app = getApp();
    const id = app.globalData.deviceId;
    try {
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === id) || devices[0] || null;
      if (!device) { this.stopFrames(); this.setData({ loading: false, device: null }); return; }
      app.setDevice(device.id);
      this.setData({ device, loading: false });
      this.startFrames();
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  startFrames() {
    this.stopFrames();
    const d = this.data.device;
    if (!d) return;
    this.captureFrame();
    this.frameTimer = setInterval(() => this.captureFrame(), 2500);
  },
  stopFrames() {
    if (this.frameTimer) { clearInterval(this.frameTimer); this.frameTimer = null; }
    this.frameBusy = false;
  },
  async captureFrame() {
    const d = this.data.device;
    if (!d || this.frameBusy) return;
    this.frameBusy = true;
    try {
      const buf = await api.visionSnapshot(d.id);
      const slot = this.frameSlot ? 0 : 1;
      this.frameSlot = slot;
      const file = `${wx.env.USER_DATA_PATH}/robot-frame-${slot}.jpg`;
      await new Promise((resolve, reject) => {
        wx.getFileSystemManager().writeFile({
          filePath: file, data: buf,
          success: resolve,
          fail: (err) => reject(new Error((err && err.errMsg) || '画面写入失败')),
        });
      });
      this.setData({ framePath: file, frameError: '', frameUpdatedText: '刚刚' });
    } catch (e) {
      const message = (e && e.message) || '画面暂不可用';
      if (this.data.framePath) this.setData({ frameError: '画面更新失败，显示上一帧' });
      else this.setData({ frameError: message });
    } finally {
      this.frameBusy = false;
    }
  },
  refreshFrame() {
    this.setData({ frameError: '' });
    this.captureFrame();
  },
  pickStep(e) { this.setData({ step: Number(e.currentTarget.dataset.step) }); },
  pickTurnStep(e) { this.setData({ turnStep: Number(e.currentTarget.dataset.step) }); },
  move(e) {
    const dir = e.currentTarget.dataset.dir;
    const step = Number(dir === 'forward' || dir === 'backward' ? this.data.step : this.data.turnStep);
    this.moveOnce(dir, step, dir === 'forward' ? '正在前进' : dir === 'backward' ? '正在后退' : dir === 'left' ? '正在左转' : '正在右转');
  },
  turn(e) {
    const dir = e.currentTarget.dataset.dir === 'left' ? 'left' : 'right';
    this.moveOnce(dir, this.data.turnStep, dir === 'left' ? '正在左转' : '正在右转');
  },
  async moveOnce(dir, step, label) {
    const d = this.data.device;
    if (!d || this.data.busy) return;
    this.setData({ busy: label });
    try {
      const r = await api.remoteMove(d.id, dir, step);
      if (!r.ok) throw new Error(r.detail || r.error || '移动失败');
      wx.showToast({ title: '已执行', icon: 'success' });
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ busy: '' });
    }
  },
  async stop() {
    const d = this.data.device;
    if (!d) return;
    try {
      await api.remoteStop(d.id);
      wx.showToast({ title: '已停止', icon: 'success' });
    } catch (e) {
      util.toastError(e);
    }
  },
  onVolume(e) { this.setData({ volume: e.detail.value }); },
  commitVolume(e) {
    const v = Number(e.detail.value);
    this.command('volume', { value: v }, '正在调节音量', 12000);
  },
  onVoiceText(e) { this.setData({ voiceText: e.detail.value }); },
  sendSay() {
    const text = String(this.data.voiceText || '').trim();
    if (!text) { wx.showToast({ title: '请输入播报内容', icon: 'none' }); return; }
    this.command('say', { text }, '正在播报', 20000);
  },
  onScreen(e) { this.setData({ screenText: e.detail.value }); },
  sendScreen() {
    const text = String(this.data.screenText || '').trim();
    if (!text) { wx.showToast({ title: '请输入字幕', icon: 'none' }); return; }
    this.command('screen', { text }, '正在显示字幕', 12000);
  },
  async command(type, payload, label, timeout) {
    const d = this.data.device;
    if (!d || this.data.busy) return;
    this.setData({ busy: label });
    try {
      const r = await api.command(d.id, type, payload, timeout);
      if (!r.ok) throw new Error(r.error || '执行失败');
      wx.showToast({ title: '已执行', icon: 'success' });
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ busy: '' });
    }
  },
  noop() {},
});

});
__def("pages/shows/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

const ICON = { 迎宾接待: 'medal', 分流引导: 'map-pin', 政策服务: 'clipboard-list', 招聘就业: 'graduation-cap', 军体拳: 'swords', 仪式活动: 'theater', 讲解导览: 'map-pin', 安全反诈: 'shield-alert', 等候服务: 'timer', 满意度: 'heart', 活动暖场: 'party-popper', 日常陪伴: 'moon', 节日祝福: 'gift', 生日纪念: 'cake', 音乐律动: 'music-4', 健康提醒: 'stethoscope', 学习助老: 'notebook-pen', 亲子互动: 'baby', 睡前陪伴: 'moon', 合影互动: 'camera' };

Page({
  data: {
    device: null,
    user: null,
    programs: [],
    visible: [],
    categories: [],
    activeCat: '',
    loading: true,
    run: null,
    polling: false,
    preview: null,
    previewVisible: false,
    starting: false,
    stopping: false,
    scope: 'all',
    downloadedCount: 0,
    downloadingCode: '',
    marketCount: 0,
    marketUnclaimed: 0,
    marketSub: '暂无授权内容，服务站上架后会显示',
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.timer = null;
    this.load();
  },
  onShow() {
    if (!api.getToken()) return;
    let scope = '';
    try { scope = wx.getStorageSync('showScope') || ''; } catch (e) { scope = ''; }
    if (scope === 'downloaded' || scope === 'all') {
      wx.removeStorageSync('showScope');
      this.setData({ scope, activeCat: '' });
    }
    this.load();
  },
  onHide() { this.clearTimer(); },
  onUnload() { this.clearTimer(); },
  clearTimer() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
  async load() {
    try {
      const app = getApp();
      let id = app.globalData.deviceId;
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === id) || devices[0] || null;
      if (!device) { this.setData({ loading: false, device: null }); return; }
      app.setDevice(device.id);
      const me = await api.me();
      app.setUser(me.user);
      const perf = await api.performances(device.id);
      let favMap = {};
      try {
        const fv = await api.favorites('program');
        (fv.favorites || []).forEach((f) => { favMap[f.refId] = f.id; });
      } catch (e) { /* favorites optional */ }
      this.favMap = favMap;
      const programs = (perf.programs || []).map((p) => {
        const one = this.decorate(p);
        one.fav = !!favMap[one.code];
        return one;
      });
      const cats = [];
      programs.forEach((p) => { if (p.category && cats.indexOf(p.category) < 0) cats.push(p.category); });
      let marketCount = 0;
      let marketUnclaimed = 0;
      try {
        const mk = await api.marketPackages(device.id);
        const pkgs = mk.packages || [];
        marketCount = pkgs.length;
        marketUnclaimed = pkgs.filter((p) => !p.claimed && !p.licenseExpired).length;
      } catch (e) { /* market optional */ }
      const marketSub = marketCount
        ? `授权节目与音频 · ${marketCount} 个内容包${marketUnclaimed ? ` · ${marketUnclaimed} 个可领取` : ''}`
        : '暂无授权内容，服务站上架后会显示';
      this.setData({
        device: perf.device || device,
        user: me.user,
        programs,
        visible: this.filter(programs),
        categories: cats,
        downloadedCount: programs.filter((p) => p.downloaded).length,
        marketCount,
        marketUnclaimed,
        marketSub,
        loading: false,
      });
      if (perf.activeRun) this.resume(perf.activeRun);
      this.consumeFocus(programs);
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  consumeFocus(programs) {
    let code = '';
    try { code = wx.getStorageSync('showFocus') || ''; } catch (e) { code = ''; }
    if (!code) return;
    wx.removeStorageSync('showFocus');
    const p = (programs || []).find((x) => x.code === code);
    if (p) setTimeout(() => this.doPreview(p), 500);
  },
  decorate(p) {
    const sec = Math.round((p.durationMs || 0) / 1000);
    return Object.assign({}, p, {
      durationText: Math.floor(sec / 60) + ':' + util.pad(sec % 60),
      icon: ICON[p.category] || 'drama',
      audienceText: p.audiences && p.audiences.indexOf('b') >= 0 && p.audiences.indexOf('c') >= 0
        ? '服务站 · 家庭' : (p.audiences && p.audiences.indexOf('b') >= 0 ? '服务站' : '家庭'),
      eligible: !!(p.eligibility && p.eligibility.eligible),
      downloaded: !!p.downloaded,
      reason: (p.eligibility && p.eligibility.reason) || '',
      traceText: (p.eligibility && p.eligibility.battery !== null && p.eligibility.battery !== undefined)
        ? `电量 ${p.eligibility.battery}% · 需 ≥${p.minBattery}%` : '',
    });
  },
  filter(programs) {
    const scope = this.data.scope;
    const cat = this.data.activeCat;
    let list = programs || [];
    if (scope === 'downloaded') list = list.filter((p) => p.downloaded);
    if (cat) list = list.filter((p) => p.category === cat);
    return list;
  },
  syncPrograms(programs) {
    const list = programs || this.data.programs;
    this.setData({
      programs: list,
      visible: this.filter(list),
      downloadedCount: list.filter((p) => p.downloaded).length,
    });
  },
  pickCat(e) {
    const cat = e.currentTarget.dataset.cat || '';
    this.setData({ activeCat: cat });
    this.setData({ visible: this.filter(this.data.programs) });
  },
  switchScope(e) {
    const scope = e.currentTarget.dataset.scope === 'downloaded' ? 'downloaded' : 'all';
    this.setData({ scope, activeCat: '' });
    this.setData({ visible: this.filter(this.data.programs) });
  },
  async toggleFavorite(e) {
    const item = e.currentTarget.dataset.item;
    if (!item || !item.code) return;
    try {
      if (this.favMap[item.code]) {
        await api.removeFavorite(this.favMap[item.code]);
        delete this.favMap[item.code];
      } else {
        const r = await api.addFavorite('program', item.code, item.name);
        this.favMap[item.code] = r.favorite.id;
      }
      const programs = this.data.programs.map((p) => (p.code === item.code
        ? Object.assign({}, p, { fav: !!this.favMap[p.code] })
        : p));
      this.setData({ programs, visible: this.filter(programs) });
      wx.showToast({ title: this.favMap[item.code] ? '已收藏' : '已取消收藏', icon: 'none' });
    } catch (err) {
      util.toastError(err);
    }
  },

  toggleDownload(e) {
    const p = e.currentTarget.dataset.item;
    const d = this.data.device;
    if (!d || !p || this.data.downloadingCode) return;
    if (p.downloaded) {
      wx.showModal({
        title: '删除下载',
        content: `从“我的下载”移除《${p.name}》？不会影响节目库里的原节目。`,
        confirmText: '删除',
        confirmColor: '#a8423a',
        success: async (r) => {
          if (!r.confirm) return;
          this.setData({ downloadingCode: p.code });
          try {
            await api.removePerformanceDownload(d.id, p.code);
            this.syncPrograms(this.data.programs.map((x) => (x.code === p.code ? Object.assign({}, x, { downloaded: false }) : x)));
            wx.showToast({ title: '已删除', icon: 'success' });
          } catch (err) {
            util.toastError(err);
          } finally {
            this.setData({ downloadingCode: '' });
          }
        },
      });
      return;
    }
    this.setData({ downloadingCode: p.code });
    api.downloadPerformance(d.id, p.code).then((r) => {
      const saved = this.decorate(Object.assign({}, p, r.program || {}, { downloaded: true }));
      this.syncPrograms(this.data.programs.map((x) => (x.code === p.code ? saved : x)));
      wx.showToast({ title: '已下载', icon: 'success' });
    }).catch((err) => util.toastError(err)).finally(() => this.setData({ downloadingCode: '' }));
  },
  async previewProgram(e) {
    return this.doPreview(e.currentTarget.dataset.item);
  },
  async doPreview(p) {
    const d = this.data.device;
    if (!d || !p || this.data.starting) return;
    try {
      wx.showLoading({ title: '准备预览', mask: true });
      const r = await api.previewPerformance(d.id, p.code);
      const trace = (r.run.trace || []).map((x, i) => {
        const sec = Math.round((x.at || 0) / 1000);
        return Object.assign({}, x, { atText: Math.floor(sec / 60) + ':' + util.pad(sec % 60), key: i + '-' + (x.at || 0) });
      });
      this.setData({ preview: { name: p.name, trace }, previewVisible: true });
    } catch (err) {
      util.toastError(err);
    } finally {
      wx.hideLoading();
    }
  },
  closePreview() { this.setData({ previewVisible: false, preview: null }); },
  startProgram(e) {
    const p = e.currentTarget.dataset.item;
    const d = this.data.device;
    if (!d || this.data.starting) return;
    if (this.data.run) { wx.showToast({ title: '已有节目在演', icon: 'none' }); return; }
    if (!p.eligible) {
      wx.showModal({
        title: '暂时不能开演',
        content: (p.reason || '设备当前不满足开演条件') + '。可以先看节目预览，或稍后再试。',
        confirmText: '看预览',
        success: (r) => { if (r.confirm) this.previewProgram(e); },
      });
      return;
    }
    const steps = Array.isArray(p.steps) ? p.steps : [];
    const hasMotion = !!p.needSpace || steps.some((s) => ['action', 'behavior', 'custom-action'].includes(s.type));
    const chargeWarn = d.charging && hasMotion ? '\n\n注意：机器人正在充电，动作类环节会被拒绝，建议断开充电线后再开演。' : '';
    wx.showModal({
      title: '开演 · ' + p.name,
      content: `约 ${p.durationText}，${p.needSpace ? '请确认周围有足够空间' : '纯语音，无需移动'}。演出中可以随时停止。${chargeWarn}`,
      confirmText: '开演',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ starting: true });
        try {
          const out = await api.startPerformance(d.id, p.code);
          this.resume(out.run);
          wx.showToast({ title: '开演', icon: 'success' });
        } catch (err) {
          util.toastError(err);
        } finally {
          this.setData({ starting: false });
        }
      },
    });
  },
  resume(run) {
    if (!run) return;
    this.setData({ run: this.decorateRun(run) });
    if (run.status === 'running') this.poll();
  },
  decorateRun(run) {
    const trace = Array.isArray(run.trace) ? run.trace : [];
    const failedSteps = trace.filter((x) => x.status === 'error').map((x, i) => ({
      key: `${x.at || 0}-${x.type || 'step'}-${i}`,
      type: x.type || '',
      label: x.label || x.type || '环节',
      detail: this.explainStepError(x),
    }));
    return Object.assign({}, run, {
      progress: Math.max(0, Math.min(100, Number(run.progress) || 0)),
      elapsedText: run.startedAt ? util.fmtTime(run.startedAt) + ' 开演' : '',
      statusText: { running: '演出中', success: '演出完成', partial: '部分完成', error: '演出失败', cancelled: '已停止', preview: '预览' }[run.status] || run.status,
      failedSteps,
      notice: this.runNotice(run, failedSteps),
    });
  },
  explainStepError(step) {
    const detail = String(step.detail || '').trim();
    const generic = /^HTTP\s*200\b/.test(detail) || detail.indexOf('设备未返回错误详情') >= 0;
    if (detail && !generic) return detail;
    if (step.type === 'audio') return '节目音频未下发到机器人';
    if (step.type === 'action' || step.type === 'behavior') return '动作通道未返回有效结果';
    if (step.type === 'expression') return '表情未播放，请稍后重试';
    return '设备返回失败';
  },
  runNotice(run, failedSteps) {
    if (!failedSteps.length) return run.status === 'error' ? '演出失败，请稍后重试。' : '';
    const charging = failedSteps.some((x) => x.detail.indexOf('充电') >= 0);
    const audio = failedSteps.some((x) => x.type === 'audio');
    const motion = failedSteps.some((x) => x.type === 'action' || x.type === 'behavior');
    const expression = failedSteps.some((x) => x.type === 'expression');
    if (charging && expression) return '机器人正在充电，动作类环节未执行；另有表情未播放，请展开查看。';
    if (charging) return '机器人正在充电，动作类环节未执行；建议断开充电线后重试。';
    if (audio && motion) return '节目音频未下发，且动作通道有环节未完成；请展开查看原因。';
    if (audio) return '节目音频未下发，部分环节未完成；请检查节目音频。';
    if (motion) return '动作通道有环节未完成，请检查机器人状态后重试。';
    return `有 ${failedSteps.length} 个环节未完成，原因见下方。`;
  },
  poll() {
    this.clearTimer();
    this.timer = setInterval(async () => {
      const d = this.data.device;
      const run = this.data.run;
      if (!d || !run || run.status !== 'running') { this.clearTimer(); return; }
      try {
        const r = await api.performanceRun(d.id, run.id);
        const next = this.decorateRun(r.run);
        this.setData({ run: next });
        if (next.status !== 'running') {
          this.clearTimer();
          const label = next.status === 'success' ? '演出完成' : (next.status === 'partial' ? '部分环节未完成' : (next.status === 'cancelled' ? '已停止' : '演出失败'));
          wx.showToast({ title: label, icon: 'none' });
          this.load();
        }
      } catch (e) {
        this.clearTimer();
      }
    }, 1200);
  },
  stop() {
    const d = this.data.device;
    if (!d) return;
    wx.showModal({
      title: '停止演出',
      content: '机器人会立即停止当前动作与音乐。',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ stopping: true });
        try {
          const out = await api.stopPerformance(d.id);
          this.setData({ run: out.run ? this.decorateRun(out.run) : null });
          this.clearTimer();
          wx.showToast({ title: '已停止', icon: 'success' });
        } catch (e) {
          util.toastError(e);
        } finally {
          this.setData({ stopping: false });
        }
      },
    });
  },
  dismissRun() { this.setData({ run: null }); this.load(); },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  goMarket() { wx.navigateTo({ url: '/pages/market/index' }); },
  noop() {},
  goControl() { wx.switchTab({ url: '/pages/control/index' }); },
});

});
__def("pages/market/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

const ICON = { jade: 'drama', ink: 'medal', copper: 'music-4', sand: 'gift' };

function secText(ms) {
  const sec = Math.round((Number(ms) || 0) / 1000);
  if (!sec) return '';
  return Math.floor(sec / 60) + ':' + util.pad(sec % 60);
}

Page({
  data: {
    loading: true,
    device: null,
    devices: [],
    relation: '',
    relationText: '',
    orgLabel: '',
    packages: [],
    visible: [],
    scope: 'all',
    allCount: 0,
    claimedCount: 0,
    unclaimedCount: 0,
    canClaim: false,
    selected: null,
    detailVisible: false,
    claiming: false,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this._shown = false;
  },
  onShow() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    if (!this._shown) { this._shown = true; this.load(); return; }
    this.load();
  },
  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  },
  async load() {
    try {
      const app = getApp();
      let device = null;
      let devices = [];
      try {
        const list = await api.devices();
        devices = list.devices || [];
        app.setDevices(devices);
        device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
        if (device) app.setDevice(device.id);
      } catch (e) { /* ignore */ }
      if (!device) {
        this.setData({ loading: false, device: null, packages: [], visible: [], allCount: 0, claimedCount: 0, unclaimedCount: 0 });
        return;
      }
      const r = await api.marketPackages(device.id);
      const relation = (r.device && r.device.relation) || '';
      const canClaim = relation === 'owner' || relation === 'staff';
      const packages = (r.packages || []).map((p) => this.decorate(p, canClaim));
      const counts = this.counts(packages);
      this.setData(Object.assign({
        loading: false,
        device: r.device || device,
        devices,
        relation,
        relationText: util.relationLabel(relation),
        orgLabel: (r.device && r.device.orgName) || (packages.find((p) => p.orgName) || {}).orgName || '本站',
        canClaim,
        packages,
        scope: this.data.scope,
      }, counts));
      this.refreshVisible(packages, counts);
      if (this.data.detailVisible && this.data.selected) {
        const fresh = packages.find((p) => p.id === this.data.selected.id);
        if (fresh) this.setData({ selected: fresh });
      }
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  decorate(p, canClaim) {
    const items = (p.items || []).map((i) => Object.assign({}, i, {
      typeLabel: i.type === 'program' ? '节目' : '音频',
      durationText: secText(i.snapshot && i.snapshot.durationMs),
      icon: i.type === 'program' ? 'drama-jade' : 'volume-2-jade',
    }));
    const expired = !!p.licenseExpired;
    const claimed = !!p.claimed;
    const statusText = expired ? '授权已到期' : claimed ? '已领取' : '可领取';
    const statusTone = expired ? 'danger' : claimed ? 'jade' : 'copper';
    const licenseText = p.licenseExpiresAt
      ? (expired ? `授权已于 ${p.licenseExpiresAt} 到期` : `授权至 ${p.licenseExpiresAt}`)
      : '长期授权';
    return Object.assign({}, p, {
      items,
      itemCount: p.itemCount || items.length,
      claimed,
      expired,
      statusText,
      statusTone,
      licenseText,
      orgLabel: p.orgName || '全平台',
      free: !p.priceCents,
      claimable: canClaim && !claimed && !expired,
      cover: ['jade', 'ink', 'copper', 'sand'].includes(p.cover) ? p.cover : 'jade',
      icon: ICON[p.cover] || 'drama',
      itemNames: items.map((i) => i.name).filter(Boolean).slice(0, 2).join(' · '),
    });
  },
  counts(packages) {
    const all = packages || [];
    const claimed = all.filter((p) => p.claimed).length;
    const unclaimed = all.filter((p) => !p.claimed && !p.expired).length;
    return { allCount: all.length, claimedCount: claimed, unclaimedCount: unclaimed };
  },
  refreshVisible(packages, counts) {
    const list = packages || this.data.packages || [];
    const scope = this.data.scope;
    const visible = scope === 'claimed' ? list.filter((p) => p.claimed)
      : scope === 'unclaimed' ? list.filter((p) => !p.claimed && !p.expired) : list;
    const c = counts || this.counts(list);
    this.setData(Object.assign({ visible, packages: list }, c));
  },
  pickScope(e) {
    const scope = e.currentTarget.dataset.scope || 'all';
    this.setData({ scope });
    this.refreshVisible(this.data.packages);
  },
  refresh() { this.load(); },
  openDetail(e) {
    const item = e.currentTarget.dataset.item;
    if (!item) return;
    this.setData({ selected: item, detailVisible: true });
  },
  closeDetail() { this.setData({ detailVisible: false }); },
  noop() {},
  chooseDevice() {
    const list = this.data.devices || [];
    if (list.length < 2) return;
    wx.showActionSheet({
      itemList: list.map((d) => `${d.name} · ${util.relationLabel(d.relation)}`),
      success: (r) => {
        const d = list[r.tapIndex];
        if (!d) return;
        getApp().setDevice(d.id);
        this.load();
      },
    });
  },
  async claim() {
    const p = this.data.selected;
    const d = this.data.device;
    if (!p || !d || this.data.claiming) return;
    if (!this.data.canClaim) { wx.showToast({ title: '仅设备主人或服务站员工可领取', icon: 'none' }); return; }
    if (p.claimed) { this.goShows(); return; }
    if (p.expired) { wx.showToast({ title: '该授权已到期，请联系服务站', icon: 'none' }); return; }
    this.setData({ claiming: true });
    try {
      await api.claimMarketPackage(p.id, d.id);
      wx.showToast({ title: '已领取授权', icon: 'success' });
      await this.load();
      const fresh = this.data.packages.find((x) => x.id === p.id);
      if (fresh) this.setData({ selected: fresh });
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ claiming: false });
    }
  },
  goShows() {
    this.setData({ detailVisible: false });
    wx.switchTab({ url: '/pages/shows/index' });
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
});

});
__def("pages/ticket/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    user: null,
    types: [
      { key: 'policy', label: '政策咨询', icon: 'clipboard-list' },
      { key: 'benefit', label: '优待证办理', icon: 'medal' },
      { key: 'job', label: '就业服务', icon: 'graduation-cap' },
      { key: 'other', label: '其他事项', icon: 'user-round' },
    ],
    serviceType: 'policy',
    name: '',
    phone: '',
    ticket: null,
    loading: true,
    submitting: false,
    lastDone: null,
    review: { rating: 0, tags: [], comment: '' },
    ratingValues: [1, 2, 3, 4, 5],
    reviewTags: ['态度好', '讲解清楚', '办事高效', '环境舒适', '等待时间短'].map((label) => ({ label, active: false })),
    reviewed: false,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    const user = wx.getStorageSync('appUser') || {};
    this.setData({ name: user.nickname || '', user });
    this.load();
  },
  onShow() { if (api.getToken()) this.load(); },
  onHide() { this.clearTimer(); },
  onUnload() { this.clearTimer(); },
  clearTimer() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
  statusText(s) {
    return { waiting: '排队中', called: '请到窗口', serving: '办理中', done: '已完成', missed: '已过号', cancelled: '已取消' }[s] || s;
  },
  async load() {
    try {
      const app = getApp();
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (!device) { this.setData({ loading: false, device: null }); return; }
      app.setDevice(device.id);
      const cur = await api.currentTicket(device.id);
      const ticket = cur.ticket ? Object.assign({}, cur.ticket, { statusText: this.statusText(cur.ticket.status) }) : null;
      let lastDone = cur.lastDone ? Object.assign({}, cur.lastDone, { statusText: '已完成' }) : null;
      if (!lastDone) {
        try { lastDone = wx.getStorageSync('lastTicket_' + device.id) || null; } catch (e) { lastDone = null; }
      }
      let reviewed = false;
      if (!ticket && lastDone) {
        try {
          const r = await api.myReview(device.id, lastDone.id);
          reviewed = !!r.review;
        } catch (e) { reviewed = false; }
      }
      this.setData({ device, ticket, lastDone, reviewed, loading: false });
      if (ticket && ['waiting', 'called', 'serving'].includes(ticket.status)) this.poll();
      if (ticket && ticket.status === 'done') this.finish(ticket);
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  poll() {
    this.clearTimer();
    this.timer = setInterval(async () => {
      const d = this.data.device;
      if (!d) return;
      try {
        const r = await api.currentTicket(d.id);
        if (!r.ticket) {
          this.clearTimer();
          let lastDone = r.lastDone ? Object.assign({}, r.lastDone, { statusText: '已完成' }) : null;
          if (lastDone) {
            let reviewed = false;
            try { const rv = await api.myReview(d.id, lastDone.id); reviewed = !!rv.review; } catch (e) { reviewed = false; }
            this.setData({ ticket: null, lastDone, reviewed });
          } else {
            this.setData({ ticket: null });
          }
          return;
        }
        const ticket = Object.assign({}, r.ticket, { statusText: this.statusText(r.ticket.status) });
        this.setData({ ticket });
        if (ticket.status === 'done') this.finish(ticket);
        if (['missed', 'cancelled'].includes(ticket.status)) this.clearTimer();
      } catch (e) { /* keep polling */ }
    }, 5000);
  },
  finish(ticket) {
    this.clearTimer();
    if (this.data.device) {
      try { wx.setStorageSync('lastTicket_' + this.data.device.id, ticket); } catch (e) { /* ignore */ }
    }
    this.setData({ lastDone: ticket, ticket: null, reviewed: false });
  },
  pickType(e) { this.setData({ serviceType: e.currentTarget.dataset.key }); },
  onName(e) { this.setData({ name: e.detail.value }); },
  onPhone(e) { this.setData({ phone: e.detail.value }); },
  async take() {
    const d = this.data.device;
    if (!d || this.data.submitting) return;
    this.setData({ submitting: true });
    try {
      const r = await api.takeTicket(d.id, {
        serviceType: this.data.serviceType, name: this.data.name, phone: this.data.phone,
      });
      const ticket = Object.assign({}, r.ticket, { statusText: this.statusText(r.ticket.status) });
      this.setData({ ticket, lastDone: null, reviewed: false });
      wx.showToast({ title: '取号成功', icon: 'success' });
      this.poll();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ submitting: false });
    }
  },
  cancel() {
    const d = this.data.device;
    const t = this.data.ticket;
    if (!d || !t) return;
    wx.showModal({
      title: '取消排队',
      content: '取消后需要重新取号。',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await api.cancelTicket(d.id, t.id);
          this.clearTimer();
          this.setData({ ticket: null });
          wx.showToast({ title: '已取消', icon: 'success' });
        } catch (e) { util.toastError(e); }
      },
    });
  },
  setRating(e) { this.setData({ 'review.rating': Number(e.currentTarget.dataset.value) }); },
  toggleTag(e) {
    const tag = e.currentTarget.dataset.tag;
    const tags = (this.data.review.tags || []).slice();
    const i = tags.indexOf(tag);
    if (i >= 0) tags.splice(i, 1); else tags.push(tag);
    const options = this.data.reviewTags.map((x) => ({ label: x.label, active: tags.indexOf(x.label) >= 0 }));
    this.setData({ 'review.tags': tags, reviewTags: options });
  },
  onComment(e) { this.setData({ 'review.comment': e.detail.value }); },
  async submitReview() {
    const d = this.data.device;
    const t = this.data.lastDone;
    const rating = Number(this.data.review.rating);
    if (!d || !t) return;
    if (!rating) { wx.showToast({ title: '请选择评分', icon: 'none' }); return; }
    try {
      await api.submitReview(d.id, {
        ticketId: t.id, rating, tags: this.data.review.tags, comment: this.data.review.comment,
      });
      this.setData({ reviewed: true, 'review.rating': 0, 'review.tags': [], 'review.comment': '', reviewTags: this.data.reviewTags.map((x) => ({ label: x.label, active: false })) });
      wx.showToast({ title: '感谢评价', icon: 'success' });
    } catch (e) { util.toastError(e); }
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
});

});
__def("pages/messages/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    messages: [],
    text: '',
    loading: true,
    sending: false,
    recording: false,
    recordSeconds: 0,
    playing: 0,
    replyTo: null,
    voiceSub: '复刻后，文字留言会用您的语气说给家人听',
    voiceTag: '设置 ›',
    voiceTone: 'jade',
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.recorder = wx.getRecorderManager();
    this.recorder.onStop((res) => this.onRecordStop(res));
    this.recorder.onError(() => { this.stopTimer(); this.setData({ recording: false }); util.toastError({ message: '录音失败，请检查麦克风权限' }); });
    this.load();
  },
  onShow() { if (api.getToken()) this.load(); },
  onHide() { this.stopTimer(); },
  onUnload() { this.stopTimer(); },
  async load() {
    try {
      const app = getApp();
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (!device) { this.setData({ loading: false, device: null }); return; }
      app.setDevice(device.id);
      const [r, vr] = await Promise.all([
        api.familyMessages(device.id),
        api.familyVoice().catch(() => ({ voice: null })),
      ]);
      const messages = (r.messages || []).map((m) => Object.assign({}, m, {
        timeText: util.fmtDate(m.createdAt),
        statusText: m.status === 'played' ? '已播放' : '待播放',
        initial: (m.fromName || '家人').slice(0, 1),
      }));
      const voice = vr.voice || null;
      const voiceSub = !voice ? '复刻后，文字留言会用您的语气说给家人听'
        : voice.status === 'active' ? '已启用，文字留言会用您的语气'
          : voice.status === 'enrolling' ? '正在复刻，约 20–60 秒'
            : '复刻失败，可重新录制';
      const voiceTag = !voice ? '设置 ›' : voice.status === 'active' ? '已启用' : voice.status === 'enrolling' ? '复刻中' : '需重录';
      const voiceTone = voice && voice.status === 'failed' ? 'danger' : voice && voice.status === 'enrolling' ? 'copper' : 'jade';
      this.setData({ device, messages, voiceSub, voiceTag, voiceTone, loading: false });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  onText(e) { this.setData({ text: e.detail.value }); },
  async sendText() {
    const d = this.data.device;
    const text = String(this.data.text || '').trim();
    if (!d || !text) { wx.showToast({ title: '写一句想说的话', icon: 'none' }); return; }
    const payload = { text, playNow: true };
    if (this.data.replyTo) payload.parentId = this.data.replyTo.id;
    await this.send(payload);
  },
  async send(payload) {
    const d = this.data.device;
    if (!d || this.data.sending) return;
    this.setData({ sending: true });
    try {
      const r = await api.sendFamilyMessage(d.id, payload);
      if (!r.ok) throw new Error(r.error || '发送失败');
      if (r.voiceUsed === 'family') wx.showToast({ title: '已用你的声音转达', icon: 'success' });
      else if (r.delivered) wx.showToast({ title: '已让云班长转达', icon: 'success' });
      else wx.showToast({ title: r.deliveryError || '已保存，待机器人上线后播放', icon: 'none', duration: 2600 });
      this.setData({ text: '', replyTo: null });
      await this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ sending: false });
    }
  },
  toggleRecord() { if (this.data.recording) this.stopRecord(); else this.startRecord(); },
  startRecord() {
    if (this.data.recording || this.data.sending) return;
    wx.getSetting({
      success: (res) => {
        if (res.authSetting['scope.record'] === false) {
          wx.showModal({
            title: '需要麦克风权限',
            content: '请在设置中允许录音，录下的声音会由机器人播放给家人听。',
            confirmText: '去设置',
            success: (r) => { if (r.confirm) wx.openSetting(); },
          });
          return;
        }
        this.beginRecord();
      },
      fail: () => this.beginRecord(),
    });
  },
  beginRecord() {
    this.setData({ recording: true, recordSeconds: 0 });
    this.recordTimer = setInterval(() => {
      const s = this.data.recordSeconds + 1;
      if (s >= 60) { this.stopRecord(); return; }
      this.setData({ recordSeconds: s });
    }, 1000);
    this.recorder.start({ duration: 60000, sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 48000, format: 'mp3' });
  },
  stopRecord() {
    if (!this.data.recording) return;
    this.stopTimer();
    this.setData({ recording: false });
    this.recorder.stop();
  },
  stopTimer() { if (this.recordTimer) { clearInterval(this.recordTimer); this.recordTimer = null; } },
  onRecordStop(res) {
    const path = res && res.tempFilePath;
    if (!path) return;
    if ((res.duration || 0) < 800) { wx.showToast({ title: '录音太短了', icon: 'none' }); return; }
    wx.getFileSystemManager().readFile({
      filePath: path,
      encoding: 'base64',
      success: (r) => this.send({ audioBase64: r.data, audioFormat: 'mp3', text: this.data.text || '', playNow: true, parentId: this.data.replyTo ? this.data.replyTo.id : null }),
      fail: () => util.toastError({ message: '读取录音失败' }),
    });
  },
  replyTo(e) {
    const item = e.currentTarget.dataset.item;
    if (!item) return;
    this.setData({ replyTo: { id: item.id, name: item.fromName || '家人' } });
  },
  cancelReply() { this.setData({ replyTo: null }); },
  async play(e) {
    const d = this.data.device;
    const item = e.currentTarget.dataset.item;
    if (!d || !item || this.data.playing) return;
    this.setData({ playing: item.id });
    try {
      const r = await api.playFamilyMessage(d.id, item.id);
      if (!r.delivered) throw new Error(r.deliveryError || '机器人暂时不在线');
      wx.showToast({ title: r.voiceUsed === 'family' ? '正在用你的声音播放' : '正在播放', icon: 'success' });
      this.load();
    } catch (err) {
      util.toastError(err);
    } finally {
      this.setData({ playing: 0 });
    }
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  goVoice() { wx.navigateTo({ url: '/pages/voice/index' }); },
});

});
__def("pages/voice/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

const MAX_SECONDS = 20;
const SAMPLE_TEXT = '老班长您好，我是小云。天气凉了，记得添衣，按时吃药，我晚上回家陪您吃饭。';

Page({
  data: {
    loading: true,
    voice: null,
    recording: false,
    seconds: 0,
    consent: false,
    uploading: false,
    polling: false,
    previewText: '老班长，天气凉了，记得添衣。',
    previewing: false,
    sampleText: SAMPLE_TEXT,
    statusText: '未复刻',
    statusTone: 'muted',
    active: false,
    profile: null,
    profileDurationText: '—',
    denied: false,
  },

  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this._shown = false;
    this.recorder = wx.getRecorderManager();
    this.recorder.onStop((res) => this.onRecordStop(res));
    this.recorder.onError(() => {
      this.stopTimer();
      this.setData({ recording: false });
      util.toastError({ message: '录音失败，请检查麦克风权限' });
    });
    this.audio = wx.createInnerAudioContext();
    this.audio.onEnded(() => this.setData({ previewing: false }));
    this.audio.onError(() => { this.setData({ previewing: false }); util.toastError({ message: '试听播放失败' }); });
    this.load();
  },

  onShow() {
    if (!this._shown) { this._shown = true; return; }
    if (api.getToken()) this.load();
  },

  onHide() {
    this.stopPoll();
  },

  onUnload() {
    this.stopTimer();
    this.stopPoll();
    if (this.audio) {
      try { this.audio.stop(); } catch (e) { /* already released */ }
      try { this.audio.destroy(); } catch (e) { /* already released */ }
      this.audio = null;
    }
  },

  async load() {
    try {
      const [r, deviceList] = await Promise.all([
        api.familyVoice(),
        api.devices().catch(() => ({ devices: [] })),
      ]);
      const allowed = (deviceList.devices || []).some((d) => d.relation === 'owner' || d.relation === 'family');
      if (!allowed) {
        this.setData({
          loading: false, denied: true, voice: null, active: false,
          statusText: '仅设备主人或家人可用', statusTone: 'copper',
        });
        return;
      }
      this.setData({ denied: false });
      this.applyVoice(r.voice);
      if (r.voice && r.voice.status === 'enrolling') this.poll();
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },

  reloadVoice() { this.load(); },
  goBack() { wx.navigateBack({ delta: 1, fail: () => wx.switchTab({ url: '/pages/mine/index' }) }); },

  applyVoice(voice) {
    const v = voice || null;
    const status = v && v.status;
    const profile = v && v.profile;
    const usable = status === 'active' && !!profile;
    const statusText = usable
      ? (v.error ? '已恢复原音色，仍可正常使用' : '已可用来播报文字留言')
      : status === 'active' ? '音色未就绪，请重新录制'
        : status === 'enrolling' ? '正在复刻，大约 20–60 秒…'
          : status === 'failed' ? '复刻失败，请重新录制' : '未复刻';
    const statusTone = usable ? 'jade' : status === 'active' || status === 'failed' ? 'copper' : 'muted';
    this.setData({
      loading: false, voice: v, profile: profile || null, active: usable,
      statusText, statusTone, recording: status === 'enrolling' ? false : this.data.recording,
      seconds: status === 'enrolling' ? 0 : this.data.seconds,
      consent: v ? true : this.data.consent,
      profileDurationText: profile && profile.durationMs ? Math.round(profile.durationMs / 1000) + ' 秒' : '—',
    });
  },

  poll() {
    if (this.data.polling) return;
    this.setData({ polling: true });
    this.pollTimer = setInterval(async () => {
      try {
        const r = await api.familyVoice();
        this.applyVoice(r.voice);
        if (!r.voice || r.voice.status !== 'enrolling') this.stopPoll();
      } catch (e) { /* keep polling */ }
    }, 3000);
  },

  stopPoll() {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    if (this.data.polling) this.setData({ polling: false });
  },

  toggleConsent() { this.setData({ consent: !this.data.consent }); },

  toggleRecord() {
    if (this.data.recording) { this.stopRecord(); return; }
    if (!this.data.consent) { wx.showToast({ title: '请先授权使用您的声音', icon: 'none' }); return; }
    if (this.data.uploading) return;
    this.startRecord();
  },

  startRecord() {
    wx.getSetting({
      success: (res) => {
        if (res.authSetting['scope.record'] === false) {
          wx.showModal({
            title: '需要麦克风权限', content: '录音仅用于复刻您的声音来播报文字留言，可随时删除。',
            confirmText: '去设置', success: (r) => { if (r.confirm) wx.openSetting(); },
          });
          return;
        }
        this.beginRecord();
      },
      fail: () => this.beginRecord(),
    });
  },

  beginRecord() {
    this.setData({ recording: true, seconds: 0 });
    this.timer = setInterval(() => {
      const s = this.data.seconds + 1;
      if (s >= MAX_SECONDS) { this.stopRecord(); return; }
      this.setData({ seconds: s });
    }, 1000);
    this.recorder.start({ duration: MAX_SECONDS * 1000, sampleRate: 16000, numberOfChannels: 1, format: 'wav' });
  },

  stopRecord() {
    if (!this.data.recording) return;
    this.stopTimer();
    this.setData({ recording: false });
    this.recorder.stop();
  },

  stopTimer() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },

  onRecordStop(res) {
    const path = res && res.tempFilePath;
    if (!path) return;
    if ((res.duration || 0) < 5000) { wx.showToast({ title: '请至少录 5 秒', icon: 'none' }); return; }
    this.setData({ uploading: true });
    wx.getFileSystemManager().readFile({
      filePath: path,
      encoding: 'base64',
      success: async (r) => {
        try {
          const out = await api.enrollFamilyVoice({
            audioBase64: r.data, audioFormat: 'wav', consent: true, name: '我的声音',
          });
          this.applyVoice(out.voice);
          this.poll();
          wx.showToast({ title: '正在复刻，请稍候', icon: 'none', duration: 2400 });
        } catch (e) { util.toastError(e); }
        finally { this.setData({ uploading: false }); }
      },
      fail: () => { this.setData({ uploading: false }); util.toastError({ message: '读取录音失败' }); },
    });
  },

  onPreviewText(e) { this.setData({ previewText: e.detail.value }); },

  async preview() {
    if (this.data.previewing) return;
    const text = String(this.data.previewText || '').trim();
    if (!text) { wx.showToast({ title: '写一句话再试听', icon: 'none' }); return; }
    this.setData({ previewing: true });
    wx.showLoading({ title: '合成中' });
    try {
      const r = await api.previewFamilyVoice(text);
      const file = `${wx.env.USER_DATA_PATH}/voice-preview.mp3`;
      wx.getFileSystemManager().writeFile({
        filePath: file, data: r.audioBase64, encoding: 'base64',
        success: () => {
          if (this.audio) { this.audio.src = file; this.audio.play(); }
        },
        fail: () => { this.setData({ previewing: false }); util.toastError({ message: '试听文件写入失败' }); },
      });
    } catch (e) {
      this.setData({ previewing: false });
      util.toastError(e);
    } finally { wx.hideLoading(); }
  },

  async remove() {
    try {
      await new Promise((resolve, reject) => {
        wx.showModal({
          title: '删除我的声音', content: '删除后文字留言将改用云班长音色，直到您重新复刻。',
          confirmText: '删除', confirmColor: '#a24b3a',
          success: (r) => (r.confirm ? resolve() : reject(new Error('cancel'))),
          fail: reject,
        });
      });
      await api.deleteFamilyVoice();
      this.applyVoice(null);
      wx.showToast({ title: '已删除', icon: 'success' });
    } catch (e) { if (e.message !== 'cancel') util.toastError(e); }
  },
});

});
__def("pages/rituals/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    rituals: [],
    loading: true,
    creating: false,
    presets: [
      { code: 'personal_morning', name: '专属早安', time: '07:30', icon: 'sun', desc: '称呼 · 日期 · 鼓励' },
      { code: 'story_time', name: '老兵故事会', time: '15:00', icon: 'notebook-pen', desc: '一段军旅故事' },
      { code: 'medicine_ritual', name: '用药提醒', time: '20:00', icon: 'stethoscope', desc: '提醒 · 确认' },
      { code: 'lullaby_breath', name: '睡前放松', time: '21:30', icon: 'moon', desc: '呼吸 · 晚安' },
    ],
    programCode: 'personal_morning',
    timeOfDay: '07:30',
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    anniversaries: [],
    annivTitle: '',
    annivPerson: '',
    annivDate: '',
    annivKind: 'birthday',
    annivKinds: [
      { key: 'birthday', label: '生日', program: 'birthday_wish' },
      { key: 'enlistment', label: '入伍纪念', program: 'anniversary_memory' },
      { key: 'marriage', label: '结婚纪念', program: 'anniversary_memory' },
      { key: 'memory', label: '家庭纪念', program: 'anniversary_memory' },
    ],
    annivKindLabel: '生日',
    weekOptions: [
      { value: 1, label: '一', active: true }, { value: 2, label: '二', active: true }, { value: 3, label: '三', active: true },
      { value: 4, label: '四', active: true }, { value: 5, label: '五', active: true }, { value: 6, label: '六', active: true }, { value: 7, label: '日', active: true },
    ],
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  onShow() { if (api.getToken()) this.load(); },
  async load() {
    try {
      const app = getApp();
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (!device) { this.setData({ loading: false, device: null }); return; }
      app.setDevice(device.id);
      const r = await api.rituals(device.id);
      const ann = await api.anniversaries(device.id);
      const anniversaries = (ann.anniversaries || []).map((x) => Object.assign({}, x, { dateText: x.month + '月' + x.day + '日' }));
      const today = new Date(); const def = new Date(today.getTime() + 30 * 86400000);
      const annivDate = def.getFullYear() + '-' + util.pad(def.getMonth() + 1) + '-' + util.pad(def.getDate());
      const rituals = (r.rituals || []).map((x) => Object.assign({}, x, {
        weekdayText: (x.weekdays || []).map((d) => ['一', '二', '三', '四', '五', '六', '日'][d - 1] || d).join('、'),
        statusText: { running: '已开演', blocked: '未开演', '': '待执行' }[x.lastStatus] || (x.lastStatus || '待执行'),
      }));
      this.setData({ device, rituals, anniversaries, annivDate, loading: false });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  onAnnivTitle(e) { this.setData({ annivTitle: e.detail.value }); },
  onAnnivPerson(e) { this.setData({ annivPerson: e.detail.value }); },
  onAnnivDate(e) { this.setData({ annivDate: e.detail.value }); },
  pickAnnivKind(e) {
    const k = this.data.annivKinds[Number(e.detail.value)];
    this.setData({ annivKind: k.key, annivKindLabel: k.label });
  },
  async addAnniversary() {
    const d = this.data.device;
    if (!d) return;
    const title = String(this.data.annivTitle || '').trim();
    if (!title) { wx.showToast({ title: '请填写纪念日名称', icon: 'none' }); return; }
    const date = new Date(this.data.annivDate + 'T00:00:00');
    const kind = this.data.annivKinds.find((x) => x.key === this.data.annivKind) || this.data.annivKinds[0];
    try {
      await api.createAnniversary(d.id, {
        title, personName: this.data.annivPerson, kind: kind.key,
        month: date.getMonth() + 1, day: date.getDate(), year: date.getFullYear(), programCode: kind.program,
      });
      wx.showToast({ title: '纪念日已添加', icon: 'success' });
      this.setData({ annivTitle: '', annivPerson: '' });
      this.load();
    } catch (e) { util.toastError(e); }
  },
  deleteAnniversary(e) {
    const item = e.currentTarget.dataset.item;
    wx.showModal({
      title: '删除纪念日',
      content: '删除「' + item.title + '」？',
      success: async (r) => {
        if (!r.confirm) return;
        try { await api.deleteAnniversary(this.data.device.id, item.id); this.load(); }
        catch (err) { util.toastError(err); }
      },
    });
  },
  pickPreset(e) {
    const p = e.currentTarget.dataset.item;
    this.setData({ programCode: p.code, timeOfDay: p.time });
  },
  onTime(e) { this.setData({ timeOfDay: e.detail.value }); },
  toggleWeek(e) {
    const day = Number(e.currentTarget.dataset.day);
    const options = this.data.weekOptions.map((x) => (x.value === day ? Object.assign({}, x, { active: !x.active }) : x));
    const weekdays = options.filter((x) => x.active).map((x) => x.value);
    this.setData({ weekOptions: options, weekdays });
  },
  async create() {
    const d = this.data.device;
    if (!d || this.data.creating) return;
    if (!this.data.weekdays.length) { wx.showToast({ title: '至少选一天', icon: 'none' }); return; }
    this.setData({ creating: true });
    try {
      await api.createRitual(d.id, { programCode: this.data.programCode, timeOfDay: this.data.timeOfDay, weekdays: this.data.weekdays });
      wx.showToast({ title: '仪式已设置', icon: 'success' });
      this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ creating: false });
    }
  },
  async toggle(e) {
    const item = e.currentTarget.dataset.item;
    try { await api.toggleRitual(this.data.device.id, item.id, !item.enabled); this.load(); }
    catch (err) { util.toastError(err); }
  },
  remove(e) {
    const item = e.currentTarget.dataset.item;
    wx.showModal({
      title: '删除仪式',
      content: `删除「${item.programName} ${item.timeOfDay}」？`,
      success: async (r) => {
        if (!r.confirm) return;
        try { await api.deleteRitual(this.data.device.id, item.id); this.load(); }
        catch (err) { util.toastError(err); }
      },
    });
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
});

});
__def("pages/appointment/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

function todayStr(offset = 0) {
  const d = new Date(Date.now() + offset * 86400000);
  return d.getFullYear() + '-' + util.pad(d.getMonth() + 1) + '-' + util.pad(d.getDate());
}

Page({
  data: {
    device: null,
    types: [
      { key: 'policy', label: '政策咨询', icon: 'clipboard-list' },
      { key: 'benefit', label: '优待证', icon: 'medal' },
      { key: 'job', label: '就业服务', icon: 'graduation-cap' },
      { key: 'other', label: '其他', icon: 'user-round' },
    ],
    serviceType: 'policy',
    date: todayStr(0),
    minDate: todayStr(0),
    maxDate: todayStr(30),
    slots: [],
    slot: '',
    name: '',
    phone: '',
    mine: [],
    loading: true,
    booking: false,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    const user = wx.getStorageSync('appUser') || {};
    this.setData({ name: user.nickname || '' });
    this.load();
  },
  onShow() { if (api.getToken()) this.load(); },
  async load() {
    try {
      const app = getApp();
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (!device) { this.setData({ loading: false, device: null }); return; }
      app.setDevice(device.id);
      const mine = await api.myAppointments(device.id);
      const statusText = { booked: '已预约', confirmed: '已确认', checked_in: '已签到', completed: '已完成', cancelled: '已取消', missed: '已爽约' };
      const appointments = (mine.appointments || []).map((a) => Object.assign({}, a, {
        statusText: statusText[a.status] || a.status,
        canCancel: ['booked', 'confirmed'].includes(a.status),
        canCheckin: ['booked', 'confirmed'].includes(a.status) && a.date === todayStr(0),
      }));
      this.setData({ device, mine: appointments, loading: false });
      await this.loadSlots();
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  async loadSlots() {
    const d = this.data.device;
    if (!d) return;
    try {
      const r = await api.appointmentSlots(d.id, this.data.date, this.data.serviceType);
      this.setData({ slots: r.slots || [] });
    } catch (e) { util.toastError(e); }
  },
  pickType(e) { this.setData({ serviceType: e.currentTarget.dataset.key, slot: '' }); this.loadSlots(); },
  onDate(e) { this.setData({ date: e.detail.value, slot: '' }); this.loadSlots(); },
  pickSlot(e) {
    const item = e.currentTarget.dataset.item;
    if (!item.available) { wx.showToast({ title: '该时段已约满', icon: 'none' }); return; }
    this.setData({ slot: item.slot });
  },
  onName(e) { this.setData({ name: e.detail.value }); },
  onPhone(e) { this.setData({ phone: e.detail.value }); },
  async book() {
    const d = this.data.device;
    if (!d || this.data.booking) return;
    if (!this.data.slot) { wx.showToast({ title: '请选择时段', icon: 'none' }); return; }
    this.setData({ booking: true });
    try {
      const r = await api.createAppointment(d.id, {
        date: this.data.date, slot: this.data.slot, serviceType: this.data.serviceType,
        name: this.data.name, phone: this.data.phone,
      });
      wx.showToast({ title: r.existing ? '已有同时段预约' : '预约成功', icon: 'success' });
      this.setData({ slot: '' });
      await this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ booking: false });
    }
  },
  cancel(e) {
    const item = e.currentTarget.dataset.item;
    wx.showModal({
      title: '取消预约',
      content: `取消 ${item.date} ${item.slot} 的预约？`,
      success: async (r) => {
        if (!r.confirm) return;
        try { await api.cancelAppointment(this.data.device.id, item.id); this.load(); }
        catch (err) { util.toastError(err); }
      },
    });
  },
  async checkin(e) {
    const item = e.currentTarget.dataset.item;
    try {
      const r = await api.checkinAppointment(this.data.device.id, item.id);
      wx.showModal({ title: '签到成功', content: `已生成现场号 ${r.ticket.ticketNo}，请留意叫号。`, showCancel: false, success: () => wx.navigateTo({ url: '/pages/ticket/index' }) });
      this.load();
    } catch (err) { util.toastError(err); }
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
});

});
__def("pages/mine/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

const TICKET_STATUS = { waiting: '排队中', called: '已叫号', serving: '办理中', done: '已完成', missed: '已过号', cancelled: '已取消' };
const APPT_STATUS = { booked: '待确认', confirmed: '已确认', checked_in: '已签到', completed: '已完成', cancelled: '已取消', missed: '已过号' };

function dayText(ts) {
  if (!ts) return '—';
  const d = new Date(Number(ts));
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
}

function weekdayText(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  return '周' + ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
}

Page({
  data: {
    user: null,
    devices: [],
    current: null,
    relation: '',
    capabilities: {},
    stats: null,
    staff: null,
    loading: true,
    editing: false,
    showAdvanced: false,
    nickname: '',
    avatar: '',
    phone: '',
    initial: '云',
    identityLabel: '',
    roleSub: '',
    memberSinceText: '—',
    phoneText: '未绑定手机号',
    consentText: '未授权',
    relationText: '',
    deviceBatteryText: '',
    statsCards: [],
    nextAppointment: null,
    activeTicket: null,
    lastService: null,
    familyMembers: [],
    familyMemberText: '还没有家人',
    nextAnniversary: null,
    nextRitualText: '还没有设置',
    downloadNames: '',
    messageSub: '',
    voiceSub: '复刻后，文字留言用您的语气说给家人听',
    ttsSpeak: false,
    base: api.getBase(),
    showServer: false,
    version: '0.20.0',
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
  },
  onShow() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  },
  async load() {
    try {
      const app = getApp();
      let ov;
      try {
        ov = await api.overview(app.globalData.deviceId || 0);
      } catch (e) {
        if (app.globalData.deviceId && (e.status === 403 || e.status === 404)) {
          ov = await api.overview(0);
        } else {
          throw e;
        }
      }
      const voiceRes = await api.familyVoice().catch(() => ({ voice: null }));
      const voice = voiceRes.voice || null;
      const voiceSub = !voice ? '复刻后，文字留言用您的语气说给家人听'
        : voice.status === 'active' ? '已启用，文字留言会用您的语气'
          : voice.status === 'enrolling' ? '正在复刻，约 20–60 秒'
            : '复刻失败，可重新录制';
      const user = ov.user || {};
      const current = ov.current || null;
      const relation = ov.relation || '';
      const stats = ov.stats || {};
      const service = ov.service || {};
      const family = ov.family || {};
      const isStaff = !!(ov.capabilities && ov.capabilities.isStaff);

      app.setUser(user);
      app.setDevices(ov.devices || []);
      if (current) app.setDevice(current.id);

      const members = (family.members || []).map((m) => Object.assign({}, m, {
        initial: (m.nickname || '家').slice(0, 1),
        relationLabel: util.relationLabel(m.relation),
      }));
      const nextAppointment = this.decorateAppointment(service.nextAppointment);
      const activeTicket = this.decorateTicket(service.activeTicket);
      const lastService = this.decorateLastService(service.lastService);
      const latestMessage = (family.messages || [])[0];
      const messageSub = latestMessage
        ? `${latestMessage.fromName}：${latestMessage.text}`
        : `${stats.messages || 0} 条记录${stats.pendingMessages ? ' · ' + stats.pendingMessages + ' 条待送达' : ''}`;
      const statsCards = isStaff && ov.staff
        ? [
          { value: `${ov.staff.onlineDevices}/${ov.staff.totalDevices}`, label: '在线设备' },
          { value: ov.staff.waitingTickets, label: '待服务' },
          { value: ov.staff.openAlerts, label: '告警' },
          { value: ov.staff.pendingHandoffs, label: '转人工' },
        ]
        : (ov.capabilities && ov.capabilities.canInvite)
          ? [
            { value: stats.family || 0, label: '家人' },
            { value: (stats.appointments || 0) + (stats.activeTickets || 0), label: '待办服务' },
            { value: stats.memories || 0, label: '人物记忆' },
            { value: stats.downloads || 0, label: '已下载' },
          ]
          : (ov.capabilities && ov.capabilities.canFamily)
            ? [
              { value: stats.messages || 0, label: '家庭留言' },
              { value: (stats.appointments || 0) + (stats.activeTickets || 0), label: '待办服务' },
              { value: stats.memories || 0, label: '人物记忆' },
              { value: stats.downloads || 0, label: '已下载' },
            ]
            : [
              { value: (stats.appointments || 0) + (stats.activeTickets || 0), label: '待办服务' },
              { value: stats.appointments || 0, label: '我的预约' },
              { value: stats.reviews || 0, label: '服务评价' },
              { value: stats.downloads || 0, label: '已下载' },
            ];

      this.setData({
        user,
        devices: ov.devices || [],
        current,
        relation,
        capabilities: ov.capabilities || {},
        stats,
        staff: ov.staff || null,
        nickname: user.nickname || '',
        avatar: user.avatar || '',
        phone: '',
        initial: (user.nickname || '云').slice(0, 1),
        identityLabel: isStaff ? '服务站员工' : (util.relationLabel(relation) || user.roleLabel || '用户'),
        roleSub: isStaff
          ? `${(ov.staff && ov.staff.orgName) || '服务站'} · 可管理本站设备`
          : (current ? `${current.name} · ${current.persona ? current.persona.name : '未配置角色'}` : '绑定机器人后开始使用'),
        memberSinceText: user.memberSince ? dayText(user.memberSince) : '—',
        phoneText: user.phone || '未绑定手机号',
        consentText: user.consent ? '已授权' : '未授权',
        relationText: current ? util.relationLabel(relation) : '未绑定',
        deviceBatteryText: current ? util.batteryText(current.battery, current.charging) : '',
        statsCards,
        nextAppointment,
        activeTicket,
        lastService,
        familyMembers: members,
        familyMemberText: members.length ? members.map((m) => m.nickname || '家人').slice(0, 4).join('、') : '还没有家人',
        nextAnniversary: family.nextAnniversary || null,
        nextRitualText: family.nextRitual ? `${family.nextRitual.timeOfDay} · ${family.nextRitual.programName}` : '还没有设置',
        downloadNames: (family.downloads || []).map((x) => x.name).join(' · '),
        messageSub,
        voiceSub,
        ttsSpeak: !!wx.getStorageSync('ttsSpeak'),
        base: api.getBase(),
        loading: false,
        editing: false,
      });
      wx.setNavigationBarTitle({ title: isStaff ? '我的 · 服务站' : '我的' });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  decorateAppointment(a) {
    if (!a) return null;
    const parts = String(a.date || '').split('-');
    const month = Number(parts[1]) || 0;
    const day = Number(parts[2]) || 0;
    return Object.assign({}, a, {
      monthText: `${Number(parts[1])}月`,
      dayText: String(parts[2] || '').padStart(2, '0'),
      weekdayText: weekdayText(a.date),
      dateText: `${Number(parts[1])}月${Number(parts[2])}日`,
      statusText: APPT_STATUS[a.status] || a.status,
      windowText: a.windowName || '到站分配窗口',
    });
  },
  decorateTicket(t) {
    if (!t) return null;
    let positionText = '等待叫号';
    if (t.status === 'waiting') positionText = t.position > 0 ? `前面还有 ${Math.max(0, t.position - 1)} 位` : '等待叫号';
    if (t.status === 'called') positionText = `请到 ${t.counter || '服务窗口'}`;
    if (t.status === 'serving') positionText = '正在为您办理';
    return Object.assign({}, t, {
      statusText: TICKET_STATUS[t.status] || t.status,
      positionText,
      counterText: t.counter || '—',
    });
  },
  decorateLastService(t) {
    if (!t) return null;
    return Object.assign({}, t, {
      statusText: '已完成',
      doneText: dayText(t.doneAt),
      ratingText: t.review ? '★'.repeat(t.review.rating) : '',
    });
  },
  toggleEdit() { this.setData({ editing: !this.data.editing }); },
  onChooseAvatar(e) { this.setData({ avatar: e.detail.avatarUrl || '' }); },
  onNickname(e) { this.setData({ nickname: e.detail.value }); },
  onPhone(e) { this.setData({ phone: e.detail.value }); },
  async saveProfile() {
    const nickname = String(this.data.nickname || '').trim();
    if (!nickname) { wx.showToast({ title: '请填写昵称', icon: 'none' }); return; }
    const phone = String(this.data.phone || '').replace(/[^\d+]/g, '');
    if (phone && phone.replace(/\D/g, '').length < 6) {
      wx.showToast({ title: '手机号格式不正确', icon: 'none' });
      return;
    }
    try {
      const payload = { nickname, avatar: this.data.avatar };
      if (phone) payload.phone = phone;
      await api.updateMe(payload);
      wx.showToast({ title: '已保存', icon: 'success' });
      this.load();
    } catch (e) { util.toastError(e); }
  },
  chooseDevice() {
    const devices = this.data.devices || [];
    if (devices.length < 2) {
      wx.showToast({ title: '当前只有一个设备', icon: 'none' });
      return;
    }
    wx.showActionSheet({
      itemList: devices.map((d) => `${d.name} · ${util.relationLabel(d.relation)}`),
      success: (r) => {
        const d = devices[r.tapIndex];
        if (!d) return;
        getApp().setDevice(d.id);
        wx.showToast({ title: '已切换设备', icon: 'success' });
        this.load();
      },
    });
  },
  unbind(e) {
    const id = Number(e.currentTarget.dataset.id);
    const name = e.currentTarget.dataset.name;
    wx.showModal({
      title: '解绑设备',
      content: '解绑后“' + name + '”将从您的账号移除，可再次使用绑定码重新绑定。',
      confirmText: '解绑',
      confirmColor: '#a8423a',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await api.unbindMe(id);
          const app = getApp();
          const devices = this.data.devices.filter((d) => d.id !== id);
          app.setDevices(devices);
          if (app.globalData.deviceId === id) app.setDevice(devices.length ? devices[0].id : 0);
          this.load();
        } catch (err) { util.toastError(err); }
      },
    });
  },
  goPeople() { wx.navigateTo({ url: '/pages/people/index' }); },
  goMusic() { wx.navigateTo({ url: '/pages/music/index' }); },
  toggleTts(e) {
    const v = e.detail.value;
    wx.setStorageSync('ttsSpeak', v);
    this.setData({ ttsSpeak: v });
  },
  toggleAdvanced() { this.setData({ showAdvanced: !this.data.showAdvanced }); },
  toggleServer() { this.setData({ showServer: !this.data.showServer }); },
  onBaseInput(e) { this.setData({ base: e.detail.value }); },
  resetBase() {
    api.setBase(api.DEFAULT_BASE);
    this.setData({ base: api.getBase() });
    wx.showToast({ title: '已恢复公网地址', icon: 'none' });
  },
  saveBase() {
    let base = String(this.data.base || '').trim();
    if (!base) return;
    if (!/^https?:\/\//.test(base)) base = 'http://' + base;
    api.setBase(base);
    this.setData({ base: api.getBase() });
    wx.showToast({ title: '已保存', icon: 'success' });
  },
  showPrivacy() {
    wx.showModal({
      title: '隐私与授权',
      content: `当前授权：${this.data.consentText}。\n\n• 记忆只在本人授权后注入对话，可逐条删除；\n• 家人留言与声音仅用于本设备播报；\n• 服务记录用于排队、预约与满意度改进；\n• 后台操作均有审计记录。`,
      showCancel: false,
      confirmText: '我知道了',
    });
  },
  showGuide() {
    wx.navigateTo({ url: '/pages/guide/index' });
  },
  showAbout() {
    wx.navigateTo({ url: '/pages/about/index' });
  },
  contactStaff() {
    wx.navigateTo({ url: '/pages/contact/index' });
  },
  feedback() {
    wx.navigateTo({ url: '/pages/feedback/index' });
  },
  clearChatCache() {
    const d = this.data.current;
    if (!d) return;
    wx.showModal({
      title: '清理本机对话',
      content: '只清理这台手机上的对话缓存，不影响后台审计和机器人记录。',
      success: (r) => {
        if (!r.confirm) return;
        wx.removeStorageSync('chat_' + d.id);
        wx.showToast({ title: '已清理', icon: 'success' });
      },
    });
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  goReminders() { wx.navigateTo({ url: '/pages/reminders/index' }); },
  goFaces() { wx.navigateTo({ url: '/pages/faces/index' }); },
  goMembers() { wx.navigateTo({ url: '/pages/members/index' }); },
  goMessages() { wx.navigateTo({ url: '/pages/messages/index' }); },
  goVoice() { wx.navigateTo({ url: '/pages/voice/index' }); },
  goRituals() { wx.navigateTo({ url: '/pages/rituals/index' }); },
  goAppointment() { wx.navigateTo({ url: '/pages/appointment/index' }); },
  goTicket() { wx.navigateTo({ url: '/pages/ticket/index' }); },
  goStaff() { wx.navigateTo({ url: '/pages/staff/index' }); },
  goFavorites() { wx.navigateTo({ url: '/pages/favorites/index' }); },
  goDownloads() {
    wx.setStorageSync('showScope', 'downloaded');
    wx.switchTab({ url: '/pages/shows/index' });
  },
  goAccount() { wx.navigateTo({ url: '/pages/account/index' }); },
  logout() {
    wx.showModal({
      title: '退出登录',
      content: '退出后需要重新登录才能管理设备。',
      success: async (r) => {
        if (!r.confirm) return;
        await api.logout();
        getApp().setUser(null);
        getApp().setDevices([]);
        wx.reLaunch({ url: '/pages/login/index' });
      },
    });
  },
});

});
__def("pages/account/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    loading: true,
    user: null,
    loginName: '',
    hasPassword: false,
    phoneText: '未绑定手机号',
    consentText: '未授权',
    authMethod: 'wechat',
    sessions: [],
    currentSession: null,
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
    showPassword: false,
    saving: false,
    resetting: false,
    revokingId: '',
    loggingOut: false,
    forceChange: false,
    mustChangePassword: false,
    deletionRequestedAt: null,
    deletionReason: '',
  },
  onLoad(options) {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.setData({ forceChange: !!(options && options.force === '1') });
    this.load();
  },
  onShow() {
    if (api.getToken() && !this.data.loading) this.load();
  },
  async load() {
    try {
      const [me, ss] = await Promise.all([
        api.me(),
        api.sessions().catch(() => ({ sessions: [] })),
      ]);
      const app = getApp();
      app.setUser(me.user);
      app.setDevices(me.devices || []);
      const sessions = (ss.sessions || []).map((s) => Object.assign({}, s, {
        timeText: util.fmtDate(s.createdAt),
        expiresText: util.fmtDate(s.expiresAt),
      }));
      const current = sessions.find((s) => s.current) || null;
      this.setData({
        loading: false,
        user: me.user,
        loginName: me.user.loginName || '',
        hasPassword: !!me.user.hasPassword,
        phoneText: me.user.phone || '未绑定手机号',
        consentText: me.user.consent ? '已授权' : '未授权',
        authMethod: (current && current.authMethod) || 'wechat',
        sessions,
        currentSession: current,
        mustChangePassword: !!me.user.mustChangePassword,
        deletionRequestedAt: me.user.deletionRequestedAt || null,
        deletionReason: me.user.deletionReason || '',
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
      });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  onLoginName(e) { this.setData({ loginName: e.detail.value }); },
  onCurrentPassword(e) { this.setData({ currentPassword: e.detail.value }); },
  onNewPassword(e) { this.setData({ newPassword: e.detail.value }); },
  onConfirmPassword(e) { this.setData({ confirmPassword: e.detail.value }); },
  togglePassword() { this.setData({ showPassword: !this.data.showPassword }); },
  validatePassword(requireCurrent = true) {
    const loginName = String(this.data.loginName || '').trim().toLowerCase();
    const pwd = String(this.data.newPassword || '');
    const confirm = String(this.data.confirmPassword || '');
    if (!/^[a-z0-9_.-]{4,24}$/.test(loginName)) {
      wx.showToast({ title: '登录账号需为 4–24 位字母、数字、下划线或短横线', icon: 'none' });
      return null;
    }
    if (pwd.length < 8) { wx.showToast({ title: '密码至少 8 位', icon: 'none' }); return null; }
    if (!/[a-z]/i.test(pwd) || !/\d/.test(pwd)) {
      wx.showToast({ title: '密码需同时包含字母和数字', icon: 'none' });
      return null;
    }
    if (pwd !== confirm) { wx.showToast({ title: '两次输入的密码不一致', icon: 'none' }); return null; }
    if (requireCurrent && this.data.hasPassword && !this.data.currentPassword) {
      wx.showToast({ title: '请输入当前密码', icon: 'none' });
      return null;
    }
    return { loginName, newPassword: pwd };
  },
  async savePassword() {
    const data = this.validatePassword();
    if (!data) return;
    if (this.data.hasPassword) data.currentPassword = this.data.currentPassword;
    this.setData({ saving: true });
    try {
      const r = await api.setPassword(data);
      getApp().setUser(r.user);
      try { wx.setStorageSync('lastLoginName', data.loginName); } catch (e) { /* ignore */ }
      wx.showToast({ title: '账号密码已保存', icon: 'success' });
      if (this.data.forceChange || this.data.mustChangePassword) {
        setTimeout(() => wx.switchTab({ url: '/pages/home/index' }), 500);
        return;
      }
      await this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ saving: false });
    }
  },
  async resetByWechat() {
    if (this.data.authMethod !== 'wechat') {
      wx.showModal({
        title: '需要微信验证',
        content: '当前是账号密码登录。请退出后使用微信登录，再到“账号与安全”重置密码。',
        showCancel: false,
      });
      return;
    }
    const data = this.validatePassword(false);
    if (!data) return;
    const ok = await new Promise((resolve) => {
      wx.showModal({
        title: '用微信身份重置密码',
        content: '将使用当前已登录的微信身份重置密码，其他设备会被退出。',
        confirmText: '重置',
        success: (r) => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!ok) return;
    this.setData({ resetting: true });
    try {
      const r = await api.resetPassword(data);
      getApp().setUser(r.user);
      try { wx.setStorageSync('lastLoginName', data.loginName); } catch (e) { /* ignore */ }
      wx.showToast({ title: '密码已重置', icon: 'success' });
      if (this.data.forceChange || this.data.mustChangePassword) {
        setTimeout(() => wx.switchTab({ url: '/pages/home/index' }), 500);
        return;
      }
      await this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ resetting: false });
    }
  },
  revokeSession(e) {
    const item = e.currentTarget.dataset.item;
    if (!item || item.current) return;
    wx.showModal({
      title: '退出该设备',
      content: `将退出「${item.device || '其他设备'}」上的登录。`,
      confirmText: '退出',
      confirmColor: '#a8423a',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ revokingId: item.id });
        try {
          await api.revokeSession(item.id);
          wx.showToast({ title: '已退出', icon: 'success' });
          await this.load();
        } catch (err) { util.toastError(err); }
        finally { this.setData({ revokingId: '' }); }
      },
    });
  },
  logoutOthers() {
    wx.showModal({
      title: '退出其他设备',
      content: '除当前设备外，其他登录会话会立即失效。',
      confirmText: '全部退出',
      confirmColor: '#a8423a',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          const out = await api.logoutOtherSessions();
          wx.showToast({ title: `已退出 ${out.removed || 0} 个会话`, icon: 'none' });
          await this.load();
        } catch (e) { util.toastError(e); }
      },
    });
  },
  showPrivacy() {
    wx.showModal({
      title: '隐私与授权',
      content: `当前授权：${this.data.consentText}。\n\n• 记忆只在本人授权后注入对话，可逐条删除；\n• 家人留言与声音仅用于本设备播报；\n• 服务记录用于排队、预约与满意度改进；\n• 后台操作均有审计记录。`,
      showCancel: false,
      confirmText: '我知道了',
    });
  },
  requestDeletion() {
    if (this.data.deletionRequestedAt) {
      wx.showToast({ title: '已提交注销申请', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '申请注销账号',
      editable: true,
      placeholderText: '请说明注销原因（可选）',
      confirmText: '提交申请',
      confirmColor: '#a8423a',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await api.requestDeletion(String(r.content || '').slice(0, 200));
          wx.showToast({ title: '已提交申请', icon: 'success' });
          await this.load();
        } catch (e) { util.toastError(e); }
      },
    });
  },
  logout() {
    wx.showModal({
      title: '退出登录',
      content: '退出后需要重新登录才能管理设备。',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ loggingOut: true });
        await api.logout();
        getApp().setUser(null);
        getApp().setDevices([]);
        wx.reLaunch({ url: '/pages/login/index' });
      },
    });
  },
});

});
__def("pages/login/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    nickname: '',
    avatar: '',
    consent: true,
    base: api.getBase(),
    devMode: true,
    loading: false,
    passwordLoading: false,
    showServer: false,
    checking: true,
    mode: 'wechat',
    loginName: '',
    password: '',
    showPassword: false,
  },
  onLoad() {
    let lastLoginName = '';
    try { lastLoginName = wx.getStorageSync('lastLoginName') || ''; } catch (e) { lastLoginName = ''; }
    this.setData({ loginName: lastLoginName });
    this.bootstrap();
  },
  async bootstrap() {
    const token = api.getToken();
    if (token) {
      try {
        const me = await api.me();
        const app = getApp();
        app.setUser(me.user);
        app.setDevices(me.devices || []);
        wx.switchTab({ url: '/pages/home/index' });
        return;
      } catch (e) {
        api.clearSession();
      }
    }
    try {
      const cfg = await api.authConfig();
      this.setData({ devMode: !!cfg.devMode });
    } catch (e) {
      this.setData({ devMode: true });
    }
    this.setData({ checking: false, base: api.getBase() });
  },
  onNickname(e) {
    this.setData({ nickname: e.detail.value });
  },
  onChooseAvatar(e) {
    this.setData({ avatar: e.detail.avatarUrl || '' });
  },
  toggleConsent() {
    this.setData({ consent: !this.data.consent });
  },
  switchMode(e) {
    const mode = e.currentTarget.dataset.mode === 'password' ? 'password' : 'wechat';
    this.setData({ mode });
  },
  onLoginName(e) { this.setData({ loginName: e.detail.value }); },
  onPassword(e) { this.setData({ password: e.detail.value }); },
  togglePassword() { this.setData({ showPassword: !this.data.showPassword }); },
  toggleServer() {
    this.setData({ showServer: !this.data.showServer });
  },
  onBaseInput(e) {
    this.setData({ base: e.detail.value });
  },
  resetBase() {
    api.setBase(api.DEFAULT_BASE);
    this.setData({ base: api.getBase() });
    wx.showToast({ title: '已恢复公网地址', icon: 'none' });
  },
  saveBase() {
    let base = String(this.data.base || '').trim();
    if (!base) { wx.showToast({ title: '请填写服务器地址', icon: 'none' }); return; }
    if (!/^https?:\/\//.test(base)) base = 'http://' + base;
    api.setBase(base);
    this.setData({ base: api.getBase() });
    wx.request({
      url: api.getBase() + '/healthz',
      success: (r) => wx.showToast({ title: r.statusCode === 200 ? '连接正常' : '返回异常', icon: 'none' }),
      fail: () => wx.showToast({ title: '无法连接', icon: 'none' }),
    });
  },
  async doWechatLogin() {
    if (!this.data.consent) {
      wx.showToast({ title: '请先同意隐私说明', icon: 'none' });
      return;
    }
    this.setData({ loading: true });
    try {
      const res = await api.autoLogin({
        nickname: this.data.nickname || '微信用户',
        avatar: this.data.avatar || '',
        consent: true,
      });
      const app = getApp();
      app.setUser(res.user);
      app.setDevices(res.devices || []);
      if (res.devices && res.devices.length) app.setDevice(res.devices[0].id);
      if (res.user && res.user.mustChangePassword) {
        wx.showToast({ title: '请先设置新密码', icon: 'none' });
        setTimeout(() => wx.reLaunch({ url: '/pages/account/index?force=1' }), 400);
        return;
      }
      wx.showToast({ title: '登录成功', icon: 'success' });
      setTimeout(() => wx.switchTab({ url: '/pages/home/index' }), 400);
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ loading: false });
    }
  },
  async doPasswordLogin() {
    const loginName = String(this.data.loginName || '').trim();
    const password = String(this.data.password || '');
    if (!loginName || !password) {
      wx.showToast({ title: '请输入登录账号和密码', icon: 'none' });
      return;
    }
    this.setData({ passwordLoading: true });
    try {
      const res = await api.passwordLogin(loginName, password);
      const app = getApp();
      app.setUser(res.user);
      app.setDevices(res.devices || []);
      if (res.devices && res.devices.length) app.setDevice(res.devices[0].id);
      try { wx.setStorageSync('lastLoginName', String(res.user.loginName || loginName).toLowerCase()); } catch (e) { /* ignore */ }
      if (res.user && res.user.mustChangePassword) {
        wx.showToast({ title: '请先设置新密码', icon: 'none' });
        setTimeout(() => wx.reLaunch({ url: '/pages/account/index?force=1' }), 400);
        return;
      }
      wx.showToast({ title: '登录成功', icon: 'success' });
      setTimeout(() => wx.switchTab({ url: '/pages/home/index' }), 400);
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ passwordLoading: false });
    }
  },
});

});
__def("pages/bind/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: { code: '', loading: false },
  onInput(e) {
    const v = String(e.detail.value || '').replace(/\D/g, '').slice(0, 6);
    this.setData({ code: v });
  },
  async submit() {
    const code = this.data.code;
    if (!/^\d{6}$/.test(code)) { wx.showToast({ title: '请输入 6 位绑定码', icon: 'none' }); return; }
    this.setData({ loading: true });
    try {
      const r = await api.bind(code);
      const app = getApp();
      app.setDevices([r.device].concat(app.globalData.devices.filter((d) => d.id !== r.device.id)));
      app.setDevice(r.device.id);
      wx.showToast({ title: '绑定成功', icon: 'success' });
      setTimeout(() => wx.switchTab({ url: '/pages/home/index' }), 500);
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ loading: false });
    }
  },
  goLogin() { wx.reLaunch({ url: '/pages/login/index' }); },
});

});
__def("pages/reminders/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    reminders: [],
    loading: true,
    text: '',
    date: '',
    time: '08:00',
    repeat: 'none',
    repeatLabel: '仅一次',
    repeatOptions: [
      { key: 'none', label: '仅一次' },
      { key: 'daily', label: '每天' },
      { key: 'weekdays', label: '工作日' },
    ],
    saving: false,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    const t = new Date(Date.now() + 60 * 60 * 1000);
    const date = t.getFullYear() + '-' + util.pad(t.getMonth() + 1) + '-' + util.pad(t.getDate());
    this.setData({ date, time: util.pad(t.getHours()) + ':' + util.pad(t.getMinutes()) });
    this.load();
  },
  async load() {
    const app = getApp();
    try {
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (!device) { this.setData({ loading: false }); return; }
      app.setDevice(device.id);
      const r = await api.reminders(device.id);
      const reminders = (r.reminders || []).map((x) => Object.assign({}, x, {
        timeText: util.fmtDate(x.at),
        repeatLabel: { none: '仅一次', daily: '每天', weekdays: '工作日' }[x.repeat] || '仅一次',
      })).sort((a, b) => a.at - b.at);
      this.setData({ device, reminders, loading: false });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  onText(e) { this.setData({ text: e.detail.value }); },
  onDate(e) { this.setData({ date: e.detail.value }); },
  onTime(e) { this.setData({ time: e.detail.value }); },
  pickRepeat(e) { const r = this.data.repeatOptions[Number(e.detail.value)]; this.setData({ repeat: r.key, repeatLabel: r.label }); },
  async add() {
    const d = this.data.device;
    const text = String(this.data.text || '').trim();
    if (!d) return;
    if (!text) { wx.showToast({ title: '请输入提醒内容', icon: 'none' }); return; }
    const at = new Date(this.data.date + 'T' + this.data.time + ':00').getTime();
    if (!Number.isFinite(at) || at < Date.now() + 5000) { wx.showToast({ title: '请选择未来时间', icon: 'none' }); return; }
    this.setData({ saving: true });
    try {
      const r = await api.addReminder(d.id, { text, at, repeat: this.data.repeat });
      if (!r.ok) throw new Error(r.error || '新增失败');
      wx.showToast({ title: '已设置', icon: 'success' });
      this.setData({ text: '' });
      this.load();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ saving: false });
    }
  },
  remove(e) {
    const id = e.currentTarget.dataset.id;
    const d = this.data.device;
    if (!d) return;
    wx.showModal({
      title: '删除提醒',
      content: '删除后机器人将不再提醒。',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await api.deleteReminder(d.id, id);
          this.load();
        } catch (err) { util.toastError(err); }
      },
    });
  },
});

});
__def("pages/faces/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    faces: [],
    name: '',
    loading: true,
    registering: false,
    error: '',
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  async load() {
    const app = getApp();
    try {
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (!device) { this.setData({ loading: false }); return; }
      app.setDevice(device.id);
      this.setData({ device });
      await this.loadFaces();
      this.setData({ loading: false });
    } catch (e) {
      this.setData({ loading: false, error: e.message });
      util.toastError(e);
    }
  },
  async loadFaces() {
    const d = this.data.device;
    if (!d) return;
    try {
      const r = await api.faces(d.id);
      this.setData({ faces: r.faces || [], error: r.ok === false ? (r.error || '读取失败') : '' });
    } catch (e) {
      this.setData({ error: e.message });
    }
  },
  onName(e) { this.setData({ name: e.detail.value }); },
  register() {
    const name = String(this.data.name || '').trim();
    const d = this.data.device;
    if (!d) return;
    if (!name) { wx.showToast({ title: '请填写称呼', icon: 'none' }); return; }
    wx.showModal({
      title: '人脸录入说明',
      content: '请本人站在机器人正前方约 1–2 米，保持光线充足。点击开始后，按机器人提示缓慢转头完成三姿态录入。',
      confirmText: '开始录入',
      success: (r) => { if (r.confirm) this.doRegister(name); },
    });
  },
  async doRegister(name) {
    const d = this.data.device;
    this.setData({ registering: true });
    wx.showLoading({ title: '等待机器人提示…', mask: true });
    try {
      const r = await api.registerFace(d.id, name);
      if (!r.ok) throw new Error(r.detail || r.error || '录入失败');
      wx.showToast({ title: '录入成功', icon: 'success' });
      this.setData({ name: '' });
      await this.loadFaces();
    } catch (e) {
      util.toastError(e);
    } finally {
      wx.hideLoading();
      this.setData({ registering: false });
    }
  },
  forget(e) {
    const id = e.currentTarget.dataset.id;
    const name = e.currentTarget.dataset.name;
    const d = this.data.device;
    wx.showModal({
      title: '删除人脸',
      content: '删除后云班长将不再识别“' + name + '”。',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await api.forgetFace(d.id, id);
          wx.showToast({ title: '已删除', icon: 'success' });
          this.loadFaces();
        } catch (err) { util.toastError(err); }
      },
    });
  },
});

});
__def("pages/members/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    device: null,
    members: [],
    codes: [],
    relation: 'family',
    relations: [
      { key: 'family', label: '家人' },
      { key: 'visitor', label: '临时访客' },
    ],
    ttl: 60,
    ttls: [
      { value: 30, label: '30 分钟' },
      { value: 60, label: '60 分钟' },
      { value: 120, label: '120 分钟' },
    ],
    relationLabel: '家人',
    ttlLabel: '60 分钟',
    note: '',
    loading: true,
    creating: false,
    denied: false,
    modal: null,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  async load() {
    const app = getApp();
    try {
      const list = await api.devices();
      const devices = list.devices || [];
      app.setDevices(devices);
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (!device) { this.setData({ loading: false }); return; }
      app.setDevice(device.id);
      this.setData({ device });
      await this.loadMembers();
      this.setData({ loading: false });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  async loadMembers() {
    const d = this.data.device;
    if (!d) return;
    try {
      const r = await api.members(d.id);
      const members = (r.members || []).map((m) => Object.assign({}, m, {
        relationLabel: util.relationLabel(m.relation),
        expiryText: m.expiresAt ? '有效至 ' + util.fmtDate(m.expiresAt) : '长期有效',
      }));
      const codes = (r.codes || []).map((c) => Object.assign({}, c, {
        relationLabel: util.relationLabel(c.relation),
        expiryText: util.fmtDate(c.expiresAt),
      }));
      this.setData({ members, codes, denied: false });
    } catch (e) {
      this.setData({ denied: e.status === 403 });
    }
  },
  pickRelation(e) { const r = this.data.relations[Number(e.detail.value)]; this.setData({ relation: r.key, relationLabel: r.label }); },
  pickTtl(e) { const t = this.data.ttls[Number(e.detail.value)]; this.setData({ ttl: t.value, ttlLabel: t.label }); },
  onNote(e) { this.setData({ note: e.detail.value }); },
  async create() {
    const d = this.data.device;
    if (!d) return;
    this.setData({ creating: true });
    try {
      const r = await api.createMemberCode(d.id, {
        relation: this.data.relation,
        ttlSeconds: this.data.relation === 'visitor' ? this.data.ttl * 60 : 600,
        note: this.data.note,
      });
      const code = r.code;
      this.setData({
        modal: {
          code: code.code,
          relationLabel: util.relationLabel(code.relation),
          expiryText: util.fmtDate(code.expiresAt),
        },
      });
      this.setData({ note: '' });
      this.loadMembers();
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ creating: false });
    }
  },
  copyCode() {
    if (!this.data.modal) return;
    wx.setClipboardData({ data: this.data.modal.code });
  },
  closeModal() { this.setData({ modal: null }); },
  noop() {},
  remove(e) {
    const userId = e.currentTarget.dataset.id;
    const nickname = e.currentTarget.dataset.name;
    const d = this.data.device;
    wx.showModal({
      title: '移除成员',
      content: '移除后“' + nickname + '”将不能再控制该设备。',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await api.removeMember(d.id, userId);
          wx.showToast({ title: '已移除', icon: 'success' });
          this.loadMembers();
        } catch (err) { util.toastError(err); }
      },
    });
  },
});

});
__def("pages/staff/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    loading: true,
    denied: false,
    overview: null,
    journey: null,
    recentReviews: [],
    appointments: [],
    windows: [],
    tickets: [],
    runningSchedule: 0,
    deviceIndex: 0,
    relation: 'family',
    relations: [
      { key: 'family', label: '家人' },
      { key: 'visitor', label: '临时访客' },
      { key: 'owner', label: '主人' },
    ],
    ttl: 60,
    ttls: [
      { value: 30, label: '30 分钟' },
      { value: 60, label: '60 分钟' },
      { value: 120, label: '120 分钟' },
    ],
    note: '',
    relationLabel: '家人',
    ttlLabel: '60 分钟',
    selectedDeviceName: '',
    issuing: false,
    modal: null,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  onShow() {
    if (!api.getToken()) return;
    this.load();
    if (!this.timer) this.timer = setInterval(() => this.load(), 15000);
  },
  onHide() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
  onUnload() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
  async load() {
    try {
      const o = await api.staffOverview();
      const devices = (o.devices || []).map((d) => Object.assign({}, d, {
        stateText: (d.online ? '在线' : '离线') + (d.battery === null ? '' : ' · ' + d.battery + '%'),
      }));
      const alerts = (o.alerts || []).map((a) => Object.assign({}, a, {
        timeText: util.relative(a.createdAt),
        severityLabel: { low: '提示', medium: '关注', high: '重要', critical: '紧急' }[a.severity] || a.severity,
      }));
      const handoffs = (o.handoffs || []).map((h) => Object.assign({}, h, { timeText: util.relative(h.createdAt) }));
      const statusText = { waiting: '等待', called: '已叫号', serving: '办理中', done: '完成', missed: '过号', cancelled: '取消' };
      const tickets = (o.tickets || []).filter((t) => ['waiting', 'called', 'serving'].includes(t.status)).map((t) => Object.assign({}, t, { statusText: statusText[t.status] || t.status }));
      this.setData({ overview: Object.assign({}, o, { devices, alerts, handoffs }), tickets, loading: false, selectedDeviceName: devices.length ? devices[0].name : '' });
      this.loadJourney();
      this.loadAppointments();
    } catch (e) {
      this.setData({ loading: false, denied: e.status === 403 });
      if (e.status !== 403) util.toastError(e);
    }
  },
  runSchedule(e) {
    const item = e.currentTarget.dataset.item;
    if (!item) return;
    wx.showModal({
      title: '立即开演',
      content: `《${item.programName}》将在 ${item.deviceName} 开演；电量/空间不满足时会记录为未开演。`,
      confirmText: '开演',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ runningSchedule: item.id });
        try {
          const out = await api.runStaffSchedule(item.id);
          if (out.blocked) throw new Error(out.reason || '设备当前不满足开演条件');
          wx.showToast({ title: '已开演', icon: 'success' });
          this.load();
        } catch (err) {
          util.toastError(err);
        } finally {
          this.setData({ runningSchedule: 0 });
        }
      },
    });
  },
  resolveHandoff(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '处理工单',
      content: '确认该转人工工单已由员工跟进处理？',
      success: async (r) => {
        if (!r.confirm) return;
        try { await api.resolveStaffHandoff(id); wx.showToast({ title: '已处理', icon: 'success' }); this.load(); }
        catch (err) { util.toastError(err); }
      },
    });
  },
  resolveAlert(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '处理告警',
      content: '确认该告警已经处理？',
      success: async (r) => {
        if (!r.confirm) return;
        try { await api.resolveStaffAlert(id); wx.showToast({ title: '已处理', icon: 'success' }); this.load(); }
        catch (err) { util.toastError(err); }
      },
    });
  },
  async loadAppointments() {
    try {
      const today = new Date();
      const date = today.getFullYear() + '-' + util.pad(today.getMonth() + 1) + '-' + util.pad(today.getDate());
      const r = await api.staffAppointments(date);
      const statusText = { booked: '已预约', confirmed: '已确认', checked_in: '已签到', completed: '已完成', cancelled: '已取消', missed: '已爽约' };
      const appointments = (r.appointments || []).map((a) => Object.assign({}, a, { statusText: statusText[a.status] || a.status }));
      const w = await api.staffWindows();
      this.setData({ appointments, windows: w.windows || [] });
    } catch (e) { /* ignore */ }
  },
  appointmentAction(e) {
    const item = e.currentTarget.dataset.item;
    const action = e.currentTarget.dataset.action;
    const labels = { confirm: '确认', cancel: '取消', checkin: '签到', done: '完成' };
    wx.showModal({
      title: labels[action] + '预约',
      content: `${item.name || '用户'} ${item.slot} ${item.serviceLabel}`,
      success: async (r) => {
        if (!r.confirm) return;
        try {
          const out = await api.staffAppointmentAction(item.id, action);
          if (action === 'checkin' && out.ticket) wx.showToast({ title: '已取号 ' + out.ticket.ticketNo, icon: 'none', duration: 2600 });
          else wx.showToast({ title: '已更新', icon: 'success' });
          this.loadAppointments();
        } catch (err) { util.toastError(err); }
      },
    });
  },
  async loadJourney() {
    try {
      const j = await api.staffJourney(7);
      const recentReviews = (j.reviews && j.reviews.recent ? j.reviews.recent : []).slice(0, 3).map((r) => Object.assign({}, r, { stars: '★★★★★'.slice(0, r.rating) }));
      this.setData({ journey: j, recentReviews });
    } catch (e) { /* ignore */ }
  },
  callTicket(e) {
    const item = e.currentTarget.dataset.item;
    if (!item) return;
    const names = (this.data.windows || []).map((w) => w.name);
    if (names.length) {
      wx.showActionSheet({
        itemList: names,
        success: (r) => this.doCall(item, names[r.tapIndex]),
      });
      return;
    }
    wx.showModal({
      title: '叫号 ' + item.ticketNo,
      content: '请输入窗口名称（可选）',
      editable: true,
      placeholderText: '例如：1号窗口',
      success: (r) => { if (r.confirm) this.doCall(item, (r.content || '1号窗口').trim()); },
    });
  },
  async doCall(item, counter) {
    try {
      await api.callTicket(item.id, { counter, announce: true });
      wx.showToast({ title: '已叫号', icon: 'success' });
      this.load();
    } catch (err) { util.toastError(err); }
  },
  ticketAction(e) {
    const item = e.currentTarget.dataset.item;
    const action = e.currentTarget.dataset.action;
    if (!item) return;
    const labels = { done: '完成', miss: '过号', serve: '开始办理' };
    wx.showModal({
      title: labels[action] + ' ' + item.ticketNo,
      content: '确认将该号标记为“' + labels[action] + '”？',
      success: async (r) => {
        if (!r.confirm) return;
        try { await api.ticketAction(item.id, action); wx.showToast({ title: '已更新', icon: 'success' }); this.load(); }
        catch (err) { util.toastError(err); }
      },
    });
  },
  pickDevice(e) {
    const i = Number(e.detail.value);
    const d = this.data.overview.devices[i];
    this.setData({ deviceIndex: i, selectedDeviceName: d ? d.name : '' });
  },
  pickRelation(e) { const r = this.data.relations[Number(e.detail.value)]; this.setData({ relation: r.key, relationLabel: r.label }); },
  pickTtl(e) { const t = this.data.ttls[Number(e.detail.value)]; this.setData({ ttl: t.value, ttlLabel: t.label }); },
  onNote(e) { this.setData({ note: e.detail.value }); },
  async issue() {
    const o = this.data.overview;
    if (!o || !o.devices.length) { wx.showToast({ title: '没有可用设备', icon: 'none' }); return; }
    const device = o.devices[this.data.deviceIndex];
    this.setData({ issuing: true });
    try {
      const r = await api.createMemberCode(device.id, {
        relation: this.data.relation,
        ttlSeconds: this.data.relation === 'visitor' ? this.data.ttl * 60 : 600,
        note: this.data.note,
      });
      this.setData({
        modal: {
          code: r.code.code,
          relationLabel: util.relationLabel(r.code.relation),
          deviceName: device.name,
          expiryText: util.fmtDate(r.code.expiresAt),
        },
        note: '',
      });
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ issuing: false });
    }
  },
  copyCode() {
    if (!this.data.modal) return;
    wx.setClipboardData({ data: this.data.modal.code });
  },
  closeModal() { this.setData({ modal: null }); },
  controlDevice(e) {
    const id = Number(e.currentTarget.dataset.id);
    getApp().setDevice(id);
    wx.switchTab({ url: '/pages/control/index' });
  },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  noop() {},
});

});
__def("pages/favorites/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

const KIND = { program: '节目', expression: '表情', action: '动作' };

Page({
  data: { favorites: [], device: null, loading: true, busy: '' },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
  },
  onShow() { this.load(); },
  async load() {
    try {
      const app = getApp();
      const [fav, dev] = await Promise.all([
        api.favorites(),
        api.devices().catch(() => ({ devices: [] })),
      ]);
      const devices = dev.devices || [];
      const device = devices.find((d) => d.id === app.globalData.deviceId) || devices[0] || null;
      if (device) app.setDevice(device.id);
      const favorites = (fav.favorites || []).map((f) => Object.assign({}, f, {
        kindLabel: KIND[f.kind] || f.kind,
        title: f.label || f.refId,
      }));
      this.setData({ favorites, device, loading: false });
    } catch (e) {
      this.setData({ loading: false });
      util.toastError(e);
    }
  },
  async use(e) {
    const id = Number(e.currentTarget.dataset.id);
    const item = this.data.favorites.find((f) => f.id === id);
    if (!item || this.data.busy) return;
    const d = this.data.device;
    if (!d) { wx.showToast({ title: '还没有可用设备', icon: 'none' }); return; }
    this.setData({ busy: item.title });
    try {
      if (item.kind === 'program') {
        await api.startPerformance(d.id, item.refId);
        wx.showToast({ title: '开始表演', icon: 'success' });
      } else {
        await api.command(d.id, item.kind, { name: item.refId });
        wx.showToast({ title: '已执行', icon: 'success' });
      }
    } catch (err) {
      util.toastError(err);
    } finally {
      this.setData({ busy: '' });
    }
  },
  async remove(e) {
    const id = Number(e.currentTarget.dataset.id);
    try {
      await api.removeFavorite(id);
      this.setData({ favorites: this.data.favorites.filter((f) => f.id !== id) });
    } catch (err) {
      util.toastError(err);
    }
  },
  goShows() { wx.switchTab({ url: '/pages/shows/index' }); },
});

});
__def("pages/guide/index.js",function(module,exports,require){
Page({
  data: {
    active: 0,
    starters: [
      { step: '01', title: '绑定设备', desc: '向服务站索取 6 位绑定码，在“绑定云班长”输入。' },
      { step: '02', title: '唤醒对话', desc: '在机器人旁说“云班长”或“班长”，直接说问题。' },
      { step: '03', title: '遥控与表演', desc: '在“遥控”移动与播报；在“表演”选节目、预览、开演。' },
      { step: '04', title: '站内服务', desc: '预约、取号、家人留言、提醒与每日仪式都在小程序完成。' },
    ],
    links: [
      { url: '/pages/account/index', icon: '/assets/icons/shield-check-jade.png', title: '账号与安全', desc: '密码、登录设备与隐私' },
      { url: '/pages/faces/index', icon: '/assets/icons/scan-face-jade.png', title: '家人与人脸', desc: '让云班长记住家人' },
      { url: '/pages/appointment/index', icon: '/assets/icons/calendar-clock-jade.png', title: '预约与取号', desc: '到站少排队' },
      { url: '/pages/contact/index', icon: '/assets/icons/building-2-jade.png', title: '联系服务站', desc: '人工协助与投诉建议' },
    ],
    sections: [
      {
        title: '唤醒与对话',
        summary: '怎么叫醒云班长，怎么把问题说清楚',
        tips: [
          '在机器人旁清楚地说“云班长”或“班长”，听到回应后直接说问题。唤醒词由服务站配置，现场不同以实际为准。',
          '可以直接问：“优待证怎么申领？”“最近有什么政策？”“帮我预约明天上午的咨询。”',
          '云班长播报时可以随时插话打断；没听清时会说“请再说一遍”。',
          '手机“对话”页只支持文字，避免和机器人麦克风互相抢占；语音请直接在机器人旁说。',
        ],
      },
      {
        title: '绑定与连接',
        summary: '换手机、换设备、机器人离线怎么办',
        tips: [
          '绑定需要服务站提供的 6 位绑定码；一个账号可以绑定多台有权限的设备，在“我的”顶部切换。',
          '机器人显示离线时，先确认设备通电、联网；仍不可用时联系服务站检查 Companion 服务。',
          '画面由平台代理转发，机器人令牌不会下发到手机；画面超时会如实提示，不会用旧图冒充实时。',
          '如需解绑，在“我的 → 高级设置 → 解绑当前设备”操作；解绑后可再次用绑定码绑定。',
        ],
      },
      {
        title: '遥控与表演',
        summary: '移动、转向、播报、节目下载',
        tips: [
          '移动与转向走 Companion 本地通道；充电或低电量时机器人会拒绝执行，并提示原因。',
          '遥控页可以发语音播报、设置屏幕字幕、调节音量；动作、表情和人脸能力由 Companion 提供。',
          '“表演”页可预览节目、开演和停止；喜欢的节目可以下载，下载内容在“我的下载”里查看。',
          '节目需要一定电量和空间，开演前请确认机器人周围安全；紧急情况随时点停止。',
        ],
      },
      {
        title: '预约、取号与评价',
        summary: '到站办理的完整流程',
        tips: [
          '在“预约”选择日期、时段和服务类型；到站后在预约详情里签到，系统会分配排队号。',
          '也可以直接“现场取号”，按叫号到对应窗口办理；过号后需要重新取号。',
          '办理完成后可以在服务记录里评价，评价会进入服务站改进流程。',
          '预约名额与窗口由服务站配置，满员或截止后不会再显示可预约。',
        ],
      },
      {
        title: '家人、声音与记忆',
        summary: '留言、声音复刻、纪念日与提醒',
        tips: [
          '家人留言支持文字和录音；机器人离线时先保存，上线后可以重播。',
          '声音复刻需要本人在安静环境录制约 20 秒；复刻失败会保留原来的声音，不会静默替换。',
          '纪念日、每日仪式和提醒由您主动设置；到点由云班长按配置执行。',
          '记忆只在您明确说“记住我……”并授权后保存，可在“我的记忆”逐条删除。',
        ],
      },
      {
        title: '隐私与安全',
        summary: '哪些数据会被使用，怎么撤回',
        tips: [
          '人脸只保存在机器人本机，用于识别已录入的家人；删除后立即失效。',
          '机器人令牌不下发到手机；敏感操作、后台查看和账号变更都会写入审计。',
          '政策与办事回答只依据服务站已发布资料；不确定时会明确说明，不编造事实。',
          '如需注销账号或撤回授权，在“账号与安全”提交申请，服务站按流程处理。',
        ],
      },
    ],
  },
  toggle(e) {
    const index = Number(e.currentTarget.dataset.index);
    this.setData({ active: this.data.active === index ? -1 : index });
  },
  goLink(e) {
    const url = e.currentTarget.dataset.url;
    if (url) wx.navigateTo({ url });
  },
  goContact() { wx.navigateTo({ url: '/pages/contact/index' }); },
});

});
__def("pages/about/index.js",function(module,exports,require){
const api = require('../../utils/api');

function appVersion() {
  try {
    const info = wx.getAccountInfoSync();
    const mp = info && info.miniProgram ? info.miniProgram : {};
    if (mp.version) return mp.version;
    return mp.envVersion === 'release' ? '正式版' : '开发版';
  } catch (e) {
    return '开发版';
  }
}

Page({
  data: {
    version: appVersion(),
    user: null,
    current: null,
    stationName: '示例服务站',
    deviceText: '未绑定设备',
    capabilities: [
      { icon: '/assets/icons/clipboard-list-jade.png', title: '政策咨询', desc: '只依据服务站已发布资料回答，事实可追溯。' },
      { icon: '/assets/icons/calendar-clock-jade.png', title: '办事引导', desc: '预约、取号、材料提醒与转人工登记。' },
      { icon: '/assets/icons/heart-jade.png', title: '陪伴与家庭', desc: '家人留言、声音复刻、纪念日与每日仪式。' },
      { icon: '/assets/icons/building-2-jade.png', title: '站内协同', desc: '把用户诉求送进服务站待办，员工跟进处理。' },
    ],
    principles: [
      '政策与办事事实只引用已发布资料，不确定时明确说明。',
      '不冒充真人，也不把合成语音说成真人录音。',
      '记忆只在本人授权后使用，可逐条查看和删除。',
      '机器人令牌不下发到手机，敏感操作写入审计。',
    ],
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  async load() {
    try {
      const app = getApp();
      let ov;
      try {
        ov = await api.overview(app.globalData.deviceId || 0);
      } catch (e) {
        if (app.globalData.deviceId && (e.status === 403 || e.status === 404)) {
          ov = await api.overview(0);
        } else {
          throw e;
        }
      }
      const current = ov.current || null;
      this.setData({
        user: ov.user || null,
        current,
        stationName: (ov.staff && ov.staff.orgName) || this.data.stationName,
        deviceText: current
          ? `${current.name} · ${current.online ? '在线' : '离线'}${current.persona ? ' · ' + current.persona.name : ''}`
          : '未绑定设备',
      });
    } catch (e) {
      /* 关于页保留基础说明，不阻断 */
    }
  },
  goHelp() { wx.navigateTo({ url: '/pages/guide/index' }); },
  goContact() { wx.navigateTo({ url: '/pages/contact/index' }); },
});

});
__def("pages/feedback/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    user: null,
    current: null,
    categories: [
      { key: 'suggestion', label: '功能建议', desc: '希望增加或改进的能力' },
      { key: 'problem', label: '使用问题', desc: '按钮、页面或设备异常' },
      { key: 'content', label: '内容纠错', desc: '政策、办事或播报内容有误' },
      { key: 'service', label: '服务投诉', desc: '对服务站处理不满意' },
      { key: 'other', label: '其他', desc: '以上都不属于' },
    ],
    activeCategory: '',
    categoryLabel: '',
    text: '',
    contact: '',
    phoneHint: '',
    deviceText: '',
    submitting: false,
    submitted: false,
    handoffId: 0,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  async load() {
    try {
      const app = getApp();
      let ov;
      try {
        ov = await api.overview(app.globalData.deviceId || 0);
      } catch (e) {
        if (app.globalData.deviceId && (e.status === 403 || e.status === 404)) {
          ov = await api.overview(0);
        } else {
          throw e;
        }
      }
      const user = ov.user || null;
      const current = ov.current || null;
      this.setData({
        user,
        current,
        phoneHint: user && user.phone ? `已绑定 ${user.phone}` : '未绑定手机号',
        deviceText: current ? `${current.name} · ${current.online ? '在线' : '离线'}` : '未绑定设备',
      });
    } catch (e) {
      util.toastError(e);
    }
  },
  pickCategory(e) {
    const key = e.currentTarget.dataset.key;
    const one = this.data.categories.find((x) => x.key === key);
    this.setData({ activeCategory: key, categoryLabel: one ? one.label : '' });
  },
  onText(e) { this.setData({ text: e.detail.value }); },
  onContact(e) { this.setData({ contact: e.detail.value }); },
  resetForm() {
    this.setData({
      activeCategory: '', categoryLabel: '', text: '', contact: '',
      submitting: false, submitted: false, handoffId: 0,
    });
  },
  async submit() {
    const d = this.data.current;
    if (!d) { wx.showToast({ title: '请先绑定设备', icon: 'none' }); return; }
    if (!this.data.activeCategory) { wx.showToast({ title: '请选择反馈类型', icon: 'none' }); return; }
    const text = String(this.data.text || '').trim();
    if (text.length < 5) { wx.showToast({ title: '请至少写 5 个字', icon: 'none' }); return; }
    if (this.data.submitting) return;
    const contact = String(this.data.contact || '').replace(/[^\d+]/g, '');
    if (contact && contact.replace(/\D/g, '').length < 6) {
      wx.showToast({ title: '回访号码格式不正确', icon: 'none' });
      return;
    }
    const contactLine = contact
      ? `回访号码：${contact}`
      : (this.data.user && this.data.user.phone ? '回访号码：按账号绑定手机号' : '回访号码：未填写');
    const summary = `类型：${this.data.categoryLabel}\n内容：${text}\n${contactLine}`.slice(0, 500);
    this.setData({ submitting: true });
    try {
      const r = await api.requestHandoff(d.id, `意见反馈 · ${this.data.categoryLabel}`, summary);
      this.setData({ submitting: false, submitted: true, handoffId: r.handoffId || 0 });
      wx.pageScrollTo({ scrollTop: 0, duration: 240 });
    } catch (e) {
      this.setData({ submitting: false });
      util.toastError(e);
    }
  },
  goMine() { wx.switchTab({ url: '/pages/mine/index' }); },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  noop() {},
});

});
__def("pages/contact/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    user: null,
    current: null,
    stationName: '示例服务站',
    onlineText: '状态未知',
    deviceName: '',
    deviceText: '未绑定设备',
    reasons: [
      { key: 'policy', label: '政策咨询', desc: '优待、抚恤、就业等政策' },
      { key: 'guide', label: '办事材料', desc: '流程、材料与窗口指引' },
      { key: 'service', label: '预约取号', desc: '到站时段与现场排队' },
      { key: 'device', label: '设备使用', desc: '机器人、语音或小程序问题' },
      { key: 'complaint', label: '投诉建议', desc: '服务态度或处理结果' },
    ],
    activeReason: '',
    reasonLabel: '',
    message: '',
    contact: '',
    phoneHint: '',
    submitting: false,
    submitted: false,
    handoffId: 0,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  async load() {
    try {
      const app = getApp();
      let ov;
      try {
        ov = await api.overview(app.globalData.deviceId || 0);
      } catch (e) {
        if (app.globalData.deviceId && (e.status === 403 || e.status === 404)) {
          ov = await api.overview(0);
        } else {
          throw e;
        }
      }
      const user = ov.user || null;
      const current = ov.current || null;
      this.setData({
        user,
        current,
        stationName: (ov.staff && ov.staff.orgName) || this.data.stationName,
        onlineText: current ? (current.online ? '机器人在线' : '机器人离线') : '未绑定设备',
        deviceName: current ? current.name : '',
        deviceText: current ? `${current.name} · ${current.online ? '在线' : '离线'}` : '未绑定设备',
        phoneHint: user && user.phone ? `已绑定 ${user.phone}` : '未绑定手机号',
      });
    } catch (e) {
      util.toastError(e);
    }
  },
  pickReason(e) {
    const key = e.currentTarget.dataset.key;
    const one = this.data.reasons.find((x) => x.key === key);
    this.setData({ activeReason: key, reasonLabel: one ? one.label : '' });
  },
  onMessage(e) { this.setData({ message: e.detail.value }); },
  onContact(e) { this.setData({ contact: e.detail.value }); },
  resetForm() {
    this.setData({
      activeReason: '', reasonLabel: '', message: '', contact: '',
      submitting: false, submitted: false, handoffId: 0,
    });
  },
  async submit() {
    const d = this.data.current;
    if (!d) { wx.showToast({ title: '请先绑定设备', icon: 'none' }); return; }
    if (!this.data.activeReason) { wx.showToast({ title: '请选择协助类型', icon: 'none' }); return; }
    const message = String(this.data.message || '').trim();
    if (message.length < 2) { wx.showToast({ title: '请简单说明需要协助的事项', icon: 'none' }); return; }
    if (this.data.submitting) return;
    const contact = String(this.data.contact || '').replace(/[^\d+]/g, '');
    if (contact && contact.replace(/\D/g, '').length < 6) {
      wx.showToast({ title: '回访号码格式不正确', icon: 'none' });
      return;
    }
    const contactLine = contact
      ? `回访号码：${contact}`
      : (this.data.user && this.data.user.phone ? '回访号码：按账号绑定手机号' : '回访号码：未填写');
    const summary = `协助类型：${this.data.reasonLabel}\n事项：${message}\n${contactLine}`.slice(0, 500);
    this.setData({ submitting: true });
    try {
      const r = await api.requestHandoff(d.id, `联系服务站 · ${this.data.reasonLabel}`, summary);
      this.setData({ submitting: false, submitted: true, handoffId: r.handoffId || 0 });
      wx.pageScrollTo({ scrollTop: 0, duration: 240 });
    } catch (e) {
      this.setData({ submitting: false });
      util.toastError(e);
    }
  },
  goAppointment() { wx.navigateTo({ url: '/pages/appointment/index' }); },
  goTicket() { wx.navigateTo({ url: '/pages/ticket/index' }); },
  goHelp() { wx.navigateTo({ url: '/pages/guide/index' }); },
  goBind() { wx.navigateTo({ url: '/pages/bind/index' }); },
  goMine() { wx.switchTab({ url: '/pages/mine/index' }); },
});

});
__def("pages/people/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');
const mock = require('../../utils/people-mock');

const RELATION = {
  self: '本人', owner: '本人', mother: '母亲', father: '父亲', spouse: '伴侣',
  son: '儿子', daughter: '女儿', family: '家人', friend: '朋友', other: '其他',
};

function isDevelop() {
  try {
    const info = wx.getAccountInfoSync();
    return info && info.miniProgram && info.miniProgram.envVersion === 'develop';
  } catch (e) {
    return false;
  }
}

function whenText(value) {
  if (!value) return '暂无记录';
  if (typeof value === 'number' || /^\d+$/.test(String(value))) return util.fmtDate(value);
  const text = String(value).replace('T', ' ');
  return text.length > 16 ? text.slice(0, 16) : text;
}

function relationText(value) {
  const raw = String(value || '').trim();
  return RELATION[raw] || raw || '未标注关系';
}

function normalizePerson(p) {
  const count = p.memory_count !== undefined ? p.memory_count
    : p.memoryCount !== undefined ? p.memoryCount : (Array.isArray(p.memories) ? p.memories.length : 0);
  const enabled = p.memory_enabled !== undefined ? p.memory_enabled : p.memoryEnabled;
  return {
    id: String(p.id !== undefined ? p.id : (p.person_id || p.personId)),
    name: p.name || p.display_name || p.displayName || '未命名人物',
    initial: (p.name || p.display_name || p.displayName || '人').slice(0, 1),
    relation: relationText(p.relation || p.relationship),
    firstTalkText: whenText(p.first_talk_at || p.firstTalkAt || p.first_chat_at || p.first_seen_at || p.firstSeenAt || p.created_at),
    memoryCount: Number(count) || 0,
    memoryEnabled: enabled !== false,
  };
}

Page({
  data: {
    loading: true,
    error: '',
    demo: false,
    canToggle: true,
    people: [],
    stats: { people: 0, memories: 0, enabled: 0 },
    togglingId: '',
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  },
  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const res = await api.people();
      const list = Array.isArray(res) ? res : (res.people || res.data || []);
      const canToggle = !res || res.memoryEnabledToggle !== false;
      this.apply(list.map(normalizePerson), false, canToggle);
    } catch (e) {
      if (isDevelop() && [0, 401, 404, 503].indexOf(Number(e.status)) >= 0) {
        this.apply(mock.list().map(normalizePerson), true, true);
      } else {
        this.setData({
          loading: false,
          error: e.status === 401 ? '人物档案接口未就绪，请稍后再试' : (e.message || '人物档案加载失败'),
        });
      }
    }
  },
  apply(people, demo, canToggle) {
    const memories = people.reduce((sum, p) => sum + p.memoryCount, 0);
    this.setData({
      loading: false,
      error: '',
      demo,
      canToggle: canToggle !== false,
      people,
      stats: {
        people: people.length,
        memories,
        enabled: people.filter((p) => p.memoryEnabled).length,
      },
    });
  },
  retry() { this.load(); },
  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/people/detail/index?id=' + encodeURIComponent(id) });
  },
  noop() {},
  async togglePerson(e) {
    if (!this.data.canToggle) {
      wx.showToast({ title: '当前版本记忆默认开启', icon: 'none' });
      return;
    }
    const id = String(e.currentTarget.dataset.id || '');
    const enabled = !!e.detail.value;
    const people = this.data.people.map((p) => (p.id === id ? Object.assign({}, p, { memoryEnabled: enabled }) : p));
    this.setData({ people, togglingId: id });
    try {
      if (this.data.demo) {
        mock.toggle(id, enabled);
      } else {
        await api.togglePersonMemory(id, enabled);
      }
      const stats = Object.assign({}, this.data.stats, {
        enabled: people.filter((p) => p.memoryEnabled).length,
      });
      this.setData({ stats });
      wx.showToast({ title: enabled ? '已开启记忆' : '已关闭记忆', icon: 'none' });
    } catch (err) {
      this.setData({
        people: this.data.people.map((p) => (p.id === id ? Object.assign({}, p, { memoryEnabled: !enabled }) : p)),
        togglingId: '',
      });
      util.toastError(err);
      return;
    }
    this.setData({ togglingId: '' });
  },
  goFaces() { wx.navigateTo({ url: '/pages/faces/index' }); },
  goHelp() { wx.navigateTo({ url: '/pages/guide/index' }); },
});

});
__def("pages/people/detail/index.js",function(module,exports,require){
const api = require('../../../utils/api');
const util = require('../../../utils/util');
const mock = require('../../../utils/people-mock');

const RELATION = {
  self: '本人', owner: '本人', mother: '母亲', father: '父亲', spouse: '伴侣',
  son: '儿子', daughter: '女儿', family: '家人', friend: '朋友', other: '其他',
};
const TYPE_LABEL = { fact: '事实', pref: '偏好', event: '事件' };
const TYPE_CLASS = { fact: 'type-fact', pref: 'type-pref', event: 'type-event' };

function isDevelop() {
  try {
    const info = wx.getAccountInfoSync();
    return info && info.miniProgram && info.miniProgram.envVersion === 'develop';
  } catch (e) {
    return false;
  }
}

function whenText(value) {
  if (!value) return '来源时间未知';
  if (typeof value === 'number' || /^\d+$/.test(String(value))) return util.fmtDate(value);
  const text = String(value).replace('T', ' ');
  return text.length > 16 ? text.slice(0, 16) : text;
}

function relationText(value) {
  const raw = String(value || '').trim();
  return RELATION[raw] || raw || '未标注关系';
}

function normalizePerson(p, fallbackId) {
  return {
    id: String(p.id !== undefined ? p.id : (p.person_id || fallbackId)),
    name: p.name || p.display_name || p.displayName || '未命名人物',
    initial: (p.name || p.display_name || p.displayName || '人').slice(0, 1),
    relation: relationText(p.relation || p.relationship),
    firstTalkText: whenText(p.first_talk_at || p.firstTalkAt || p.first_chat_at || p.first_seen_at || p.firstSeenAt || p.created_at),
    memoryCount: Number(p.memory_count !== undefined ? p.memory_count : p.memoryCount) || 0,
    memoryEnabled: (p.memory_enabled !== undefined ? p.memory_enabled : p.memoryEnabled) !== false,
  };
}

function normalizeMemory(m) {
  const type = String(m.type || m.kind || 'fact').toLowerCase();
  return {
    id: String(m.id !== undefined ? m.id : (m.mid || m.memory_id || m.memoryId)),
    type,
    typeLabel: TYPE_LABEL[type] || '记忆',
    typeClass: TYPE_CLASS[type] || 'type-fact',
    content: m.content || m.text || '',
    sourceAtText: whenText(m.source_at || m.sourceAt || m.source_time || m.sourceTime || m.created_at || m.createdAt || m.updated_at),
  };
}

Page({
  data: {
    id: '',
    loading: true,
    error: '',
    demo: false,
    canToggle: true,
    person: null,
    memories: [],
    visible: [],
    filter: 'all',
    counts: { all: 0, fact: 0, pref: 0, event: 0 },
    toggling: false,
    exporting: false,
    editing: false,
    editingMemory: null,
    editText: '',
  },
  onLoad(options) {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    const id = options && options.id ? decodeURIComponent(options.id) : '';
    if (!id) { this.setData({ loading: false, error: '缺少人物标识' }); return; }
    this.setData({ id });
    this.load();
  },
  async load() {
    this.setData({ loading: true, error: '' });
    const id = this.data.id;
    let demo = false;
    let canToggle = true;
    let person = null;
    try {
      const res = await api.people();
      const list = Array.isArray(res) ? res : (res.people || res.data || []);
      canToggle = !res || res.memoryEnabledToggle !== false;
      const found = list.find((p) => String(p.id !== undefined ? p.id : (p.person_id || p.personId)) === id);
      if (!found) throw { status: 404, message: '人物不存在或已删除' };
      person = normalizePerson(found, id);
    } catch (e) {
      if (isDevelop() && [0, 401, 404, 503].indexOf(Number(e.status)) >= 0) {
        person = mock.get(id);
        demo = !!person;
        canToggle = true;
      }
      if (!person) {
        this.setData({
          loading: false,
          error: e.status === 401 ? '人物档案功能正在接入，请稍后再试' : (e.message || '人物档案加载失败'),
        });
        return;
      }
    }
    let memories = [];
    try {
      const res = await api.personMemory(id);
      const list = Array.isArray(res) ? res : (res.memories || res.data || []);
      memories = list.map(normalizeMemory);
    } catch (e) {
      if (demo) {
        memories = mock.listMemories(id).map(normalizeMemory);
      } else {
        this.setData({ loading: false, error: e.status === 401 ? '记忆接口未就绪，请稍后再试' : (e.message || '记忆加载失败') });
        return;
      }
    }
    this.setPerson(person, memories, demo, canToggle);
  },
  setPerson(person, memories, demo, canToggle) {
    const nextPerson = Object.assign({}, person, { memoryCount: memories.length });
    const counts = {
      all: memories.length,
      fact: memories.filter((m) => m.type === 'fact').length,
      pref: memories.filter((m) => m.type === 'pref').length,
      event: memories.filter((m) => m.type === 'event').length,
    };
    this.setData({
      loading: false,
      error: '',
      demo,
      canToggle: canToggle === undefined ? this.data.canToggle : canToggle !== false,
      person: nextPerson,
      memories,
      counts,
      visible: this.filterMemories(memories, this.data.filter),
    });
    wx.setNavigationBarTitle({ title: nextPerson.name || '人物档案' });
  },
  filterMemories(memories, filter) {
    return filter === 'all' ? memories : memories.filter((m) => m.type === filter);
  },
  pickFilter(e) {
    const filter = e.currentTarget.dataset.type || 'all';
    this.setData({ filter, visible: this.filterMemories(this.data.memories, filter) });
  },
  retry() { this.load(); },
  async toggleMemoryEnabled(e) {
    if (!this.data.canToggle) {
      wx.showToast({ title: '当前版本记忆默认开启', icon: 'none' });
      return;
    }
    const enabled = !!e.detail.value;
    const person = Object.assign({}, this.data.person, { memoryEnabled: enabled });
    this.setData({ person, toggling: true });
    try {
      if (this.data.demo) {
        mock.toggle(this.data.id, enabled);
      } else {
        await api.togglePersonMemory(this.data.id, enabled);
      }
      wx.showToast({ title: enabled ? '已开启记忆授权' : '已关闭记忆授权', icon: 'none' });
    } catch (err) {
      this.setData({ person: Object.assign({}, this.data.person, { memoryEnabled: !enabled }) });
      util.toastError(err);
    } finally {
      this.setData({ toggling: false });
    }
  },
  openEdit(e) {
    const id = e.currentTarget.dataset.id;
    const memory = this.data.memories.find((m) => m.id === id);
    if (!memory) return;
    this.setData({ editing: true, editingMemory: memory, editText: memory.content });
  },
  closeEdit() { this.setData({ editing: false, editingMemory: null, editText: '' }); },
  onEditText(e) { this.setData({ editText: e.detail.value }); },
  noop() {},
  async saveEdit() {
    const memory = this.data.editingMemory;
    const content = String(this.data.editText || '').trim();
    if (!memory) return;
    if (content.length < 2) { wx.showToast({ title: '记忆内容至少 2 个字', icon: 'none' }); return; }
    try {
      if (this.data.demo) {
        mock.update(this.data.id, memory.id, content);
      } else {
        await api.updatePersonMemory(this.data.id, memory.id, content);
      }
      const memories = this.data.memories.map((m) => (m.id === memory.id ? Object.assign({}, m, { content }) : m));
      this.setPerson(Object.assign({}, this.data.person, { memoryCount: memories.length }), memories, this.data.demo);
      this.setData({ editing: false, editingMemory: null, editText: '' });
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch (e) {
      util.toastError(e);
    }
  },
  deleteMemory(e) {
    const id = e.currentTarget.dataset.id;
    const memory = this.data.memories.find((m) => m.id === id);
    if (!memory) return;
    wx.showModal({
      title: '删除这条记忆',
      content: '删除后云班长不会再使用这条信息，操作会写入审计。',
      confirmText: '删除',
      confirmColor: '#a8423a',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          if (this.data.demo) {
            mock.remove(this.data.id, id);
          } else {
            await api.deletePersonMemory(this.data.id, id);
          }
          const memories = this.data.memories.filter((m) => m.id !== id);
          this.setPerson(Object.assign({}, this.data.person, { memoryCount: memories.length }), memories, this.data.demo);
          wx.showToast({ title: '已删除', icon: 'success' });
        } catch (err) {
          util.toastError(err);
        }
      },
    });
  },
  async exportJson() {
    if (this.data.exporting) return;
    this.setData({ exporting: true });
    try {
      let payload;
      if (this.data.demo) {
        payload = mock.exportPayload(this.data.id);
      } else {
        const res = await api.exportPersonMemory(this.data.id);
        payload = (res && (res.export || res.data)) || res;
      }
      const json = JSON.stringify(payload, null, 2);
      const safeId = String(this.data.id).replace(/[^\w-]/g, '');
      const filePath = `${wx.env.USER_DATA_PATH}/people-memory-${safeId}.json`;
      await new Promise((resolve, reject) => {
        wx.getFileSystemManager().writeFile({
          filePath, data: json, encoding: 'utf8',
          success: resolve,
          fail: reject,
        });
      });
      if (typeof wx.shareFileMessage === 'function') {
        wx.shareFileMessage({
          filePath,
          fileName: `人物记忆-${this.data.person.name}.json`,
          fail: () => this.copyExport(json),
        });
      } else {
        this.copyExport(json);
      }
    } catch (e) {
      util.toastError(e);
    } finally {
      this.setData({ exporting: false });
    }
  },
  copyExport(json) {
    wx.setClipboardData({
      data: json,
      success: () => wx.showModal({
        title: '已导出 JSON',
        content: '当前环境不支持直接发送文件，内容已复制到剪贴板。',
        showCancel: false,
      }),
    });
  },
});

});
__def("pages/music/index.js",function(module,exports,require){
const api = require('../../utils/api');
const util = require('../../utils/util');

function audioName(fileName) {
  return String(fileName || '').replace(/\.[^.]+$/, '');
}

function durationText(ms) {
  const total = Math.round((Number(ms) || 0) / 1000);
  if (!total) return '';
  return clockText(ms);
}

function clockText(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${util.pad(s)}`;
}

function normalizeMusic(item, index) {
  return {
    id: `m_${item.id}`,
    rawId: item.id,
    kind: 'music',
    title: item.title || '未命名歌曲',
    artist: item.artist || '云班长曲库',
    album: item.album || '',
    category: item.category || '其他',
    tags: Array.isArray(item.tags) ? item.tags : [],
    language: item.language || '',
    mood: item.mood || '',
    bpm: Number(item.bpm) || 0,
    durationMs: Number(item.durationMs) || 0,
    duration: durationText(item.durationMs),
    fileUrl: item.fileUrl || '',
    robotName: item.robotName || audioName(item.fileName),
    tone: index % 3,
    synced: null,
  };
}

function normalizeAudio(item, index) {
  return {
    id: `a_${item.id}`,
    rawId: item.id,
    kind: 'audio',
    title: item.title || '未命名音频',
    artist: item.source || '音频素材',
    album: '',
    category: item.category || '其他',
    tags: Array.isArray(item.tags) ? item.tags : [],
    language: '',
    mood: '',
    bpm: 0,
    durationMs: Number(item.durationMs) || 0,
    duration: durationText(item.durationMs),
    fileUrl: item.audioUrl || '',
    robotName: audioName(item.fileName),
    tone: (index + 1) % 3,
    synced: null,
  };
}

Page({
  data: {
    loading: true,
    error: '',
    tab: 'music',
    q: '',
    categories: [],
    activeCategory: '',
    music: [],
    audio: [],
    visible: [],
    stats: { songs: 0, audio: 0, syncedText: '—' },
    syncKnown: false,
    syncNote: '',
    playback: null,
    playbackError: '',
    playbackLoading: true,
    stopping: false,
    stopError: '',
    robotPlayLoading: '',
    robotPlayingFile: '',
    robotPlayingTitle: '',
    robotStopLoading: false,
  },
  onLoad() {
    if (!api.getToken()) { wx.reLaunch({ url: '/pages/login/index' }); return; }
    this.load();
  },
  onShow() {
    if (!api.getToken()) return;
    this.startPlaybackPoll(true);
  },
  onHide() { this.stopPlaybackPoll(); },
  onUnload() { this.stopPlaybackPoll(); },
  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const res = await api.media();
      const music = (res.music || []).map(normalizeMusic);
      const audio = (res.audio || []).map(normalizeAudio);
      this._categories = res.categories || {};
      const cats = (this._categories[this.data.tab]) || [];
      this.setData({
        loading: false,
        music,
        audio,
        categories: cats,
        stats: { songs: music.length, audio: audio.length, syncedText: '—' },
      });
      this.applyFilter();
      this.loadRobotSync();
    } catch (e) {
      this.setData({ loading: false, error: e.message || '音乐库加载失败' });
    }
  },
  async resolveDeviceId() {
    if (this._deviceId) return this._deviceId;
    let id = getApp().globalData.deviceId || 0;
    if (!id) {
      const list = await api.devices();
      const first = (list.devices || [])[0];
      id = first ? first.id : 0;
    }
    this._deviceId = id;
    return id;
  },
  async loadRobotSync() {
    try {
      const deviceId = await this.resolveDeviceId();
      if (!deviceId) {
        this.setData({ syncKnown: false, syncNote: '绑定机器人后可显示可播状态' });
        return;
      }
      const res = await api.command(deviceId, 'music-list', {}, 8000);
      const result = res.result || {};
      const names = Array.isArray(result.music) ? result.music : [];
      const set = {};
      names.forEach((n) => { set[String(n)] = true; });
      const mark = (list) => list.map((item) => Object.assign({}, item, { synced: !!set[item.robotName] }));
      const music = mark(this.data.music);
      const audio = mark(this.data.audio);
      const all = music.concat(audio);
      this.setData({
        music,
        audio,
        syncKnown: true,
        syncNote: '',
        stats: Object.assign({}, this.data.stats, {
          syncedText: String(all.filter((x) => x.synced).length),
        }),
      });
      this.applyFilter();
    } catch (e) {
      this.setData({ syncKnown: false, syncNote: '机器人同步状态暂不可用' });
    }
  },
  startPlaybackPoll(immediate) {
    this.stopPlaybackPoll();
    this.playbackTimer = setInterval(() => this.refreshPlayback(), 2000);
    if (immediate) this.refreshPlayback();
  },
  stopPlaybackPoll() {
    if (this.playbackTimer) {
      clearInterval(this.playbackTimer);
      this.playbackTimer = null;
    }
  },
  titleForFile(file) {
    const key = String(file || '');
    const found = this.data.music.concat(this.data.audio).find((x) => x.robotName === key);
    return found ? found.title : '';
  },
  playbackView(res) {
    const position = Math.max(0, Number(res.positionMs) || 0);
    const duration = Math.max(0, Number(res.durationMs) || 0);
    return {
      playing: true,
      title: res.title || this.titleForFile(res.file) || '正在播放',
      file: res.file || '',
      positionMs: position,
      durationMs: duration,
      positionText: clockText(position),
      durationText: duration ? clockText(duration) : '--:--',
      percent: duration ? Math.min(100, Math.round((position / duration) * 100)) : 0,
      ducked: !!res.ducked,
    };
  },
  async refreshPlayback() {
    if (this._pollBusy) return;
    this._pollBusy = true;
    try {
      const deviceId = await this.resolveDeviceId();
      if (!deviceId) {
        this.setData({ playback: null, playbackError: '未绑定机器人', playbackLoading: false });
        return;
      }
      const res = await api.deviceMusic(deviceId);
      this.setData({
        playback: res && res.playing ? this.playbackView(res) : null,
        playbackError: '',
        playbackLoading: false,
        stopError: '',
      });
      if (!this.playbackTimer) {
        this.playbackTimer = setInterval(() => this.refreshPlayback(), 2000);
      }
    } catch (e) {
      if ([401, 404, 503].indexOf(Number(e.status)) >= 0) {
        this.stopPlaybackPoll();
      }
      this.setData({
        playbackLoading: false,
        playbackError: this.playbackErrorText(e),
      });
    } finally {
      this._pollBusy = false;
    }
  },
  playbackErrorText(e) {
    const status = Number(e && e.status);
    if ([401, 404, 503].indexOf(status) >= 0) return '音乐状态接口未就绪，实时进度暂不可用';
    if ([0, 502].indexOf(status) >= 0) return '机器人离线或不可达，请检查后重试';
    return (e && e.message) || '读取播放状态失败';
  },
  retryPlayback() {
    this.setData({ playbackError: '', playbackLoading: true });
    this.refreshPlayback();
  },
  confirmStopPlayback() {
    if (!this.data.playback || this.data.stopping) return;
    wx.showModal({
      title: '停止音乐',
      content: `停止机器人当前播放的《${this.data.playback.title}》？`,
      confirmText: '停止',
      confirmColor: '#a8423a',
      success: (r) => { if (r.confirm) this.doStopPlayback(); },
    });
  },
  async doStopPlayback() {
    this.setData({ stopping: true, stopError: '' });
    let deviceId = 0;
    try {
      deviceId = await this.resolveDeviceId();
      await api.stopDeviceMusic(deviceId);
      this.setData({
        stopping: false, playback: null, playbackError: '',
        robotPlayingFile: '', robotPlayingTitle: '',
      });
      wx.showToast({ title: '已停止', icon: 'success' });
      setTimeout(() => this.refreshPlayback(), 600);
    } catch (e) {
      try {
        if (deviceId) await api.command(deviceId, 'music-stop', {}, 10000);
        this.setData({
          stopping: false, playback: null, playbackError: '', stopError: '',
          robotPlayingFile: '', robotPlayingTitle: '',
        });
        wx.showToast({ title: '已停止', icon: 'success' });
      } catch (fallbackError) {
        const message = this.playbackErrorText(e);
        this.setData({ stopping: false, stopError: message });
        wx.showToast({ title: message, icon: 'none' });
      }
    }
  },
  async playOnRobot(e) {
    const item = e.currentTarget.dataset.item;
    if (!item || this.data.robotPlayLoading) return;
    if (!item.synced) {
      wx.showToast({ title: '该曲目尚未同步到机器人', icon: 'none' });
      return;
    }
    if (this.data.robotPlayingFile === item.robotName) {
      this.stopRobotPlayback();
      return;
    }
    this.setData({ robotPlayLoading: item.id });
    try {
      const deviceId = await this.resolveDeviceId();
      await api.command(deviceId, 'music-play', { name: item.robotName }, 15000);
      this.setData({
        robotPlayLoading: '',
        robotPlayingFile: item.robotName,
        robotPlayingTitle: item.title,
        playbackError: '',
      });
      wx.showToast({ title: '已让机器人播放', icon: 'success' });
      setTimeout(() => this.refreshPlayback(), 1000);
    } catch (err) {
      this.setData({ robotPlayLoading: '' });
      wx.showToast({ title: '机器人播放失败', icon: 'none' });
    }
  },
  async stopRobotPlayback() {
    if (this.data.robotStopLoading) return;
    this.setData({ robotStopLoading: true });
    try {
      const deviceId = await this.resolveDeviceId();
      await api.command(deviceId, 'music-stop', {}, 10000);
      this.setData({
        robotStopLoading: false, robotPlayingFile: '', robotPlayingTitle: '',
        playback: null, stopError: '',
      });
      wx.showToast({ title: '已停止', icon: 'success' });
      setTimeout(() => this.refreshPlayback(), 600);
    } catch (e) {
      this.setData({ robotStopLoading: false });
      wx.showToast({ title: '停止失败，请稍后重试', icon: 'none' });
    }
  },
  switchTab(e) {
    const tab = e.currentTarget.dataset.tab === 'audio' ? 'audio' : 'music';
    if (tab === this.data.tab) return;
    const cats = (this._categories && this._categories[tab]) || [];
    this.setData({ tab, activeCategory: '', categories: cats }, () => this.applyFilter());
  },
  pickCategory(e) {
    const category = e.currentTarget.dataset.category || '';
    this.setData({ activeCategory: category }, () => this.applyFilter());
  },
  onSearch(e) { this.setData({ q: e.detail.value }, () => this.applyFilter()); },
  applyFilter() {
    const source = this.data.tab === 'music' ? this.data.music : this.data.audio;
    const q = String(this.data.q || '').trim().toLowerCase();
    const category = this.data.activeCategory;
    const visible = source.filter((item) => {
      if (category && item.category !== category) return false;
      if (!q) return true;
      return [item.title, item.artist, item.album, item.category, item.language, ...(item.tags || [])]
        .join(' ').toLowerCase().indexOf(q) >= 0;
    });
    this.setData({ visible });
  },
  retry() { this.load(); },
});

});

__page("pages/home/index",{
cfg:{"navigationBarTitleText":"云班长","enablePullDownRefresh":true,"usingComponents":{}},
css:".hero-status {\r\n  margin-top: calc(var(--rpx) * 22);\r\n  padding-top: calc(var(--rpx) * 18);\r\n  border-top: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.1);\r\n  font-size: calc(var(--rpx) * 22);\r\n  color: #a9bdb3;\r\n}\r\n.ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\r\n.mini-foot {\r\n  margin-top: calc(var(--rpx) * 14);\r\n  padding-top: calc(var(--rpx) * 12);\r\n  border-top: calc(var(--rpx) * 1) solid #edf0ea;\r\n  font-size: calc(var(--rpx) * 21);\r\n  color: #2f6b57;\r\n  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;\r\n}\r\n.stat { text-align: center; padding: calc(var(--rpx) * 12) 0; background: #f7f5ee; border-radius: calc(var(--rpx) * 16); }\r\n.stat-value { font-size: calc(var(--rpx) * 32); font-weight: 700; color: #24483c; }\r\n.stat-label { font-size: calc(var(--rpx) * 21); color: #6b7a73; margin-top: calc(var(--rpx) * 2); }\r\n\r\n.staff-badge {\r\n  width: calc(var(--rpx) * 84); height: calc(var(--rpx) * 84); border-radius: calc(var(--rpx) * 24); flex: 0 0 calc(var(--rpx) * 84);\r\n  background: rgba(255, 255, 255, 0.12); border: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.16);\r\n  display: flex; align-items: center; justify-content: center;\r\n}\r\n.staff-stats {\r\n  display: grid; grid-template-columns: repeat(4, 1fr); gap: calc(var(--rpx) * 10);\r\n  margin-top: calc(var(--rpx) * 24); padding-top: calc(var(--rpx) * 20); border-top: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.1);\r\n}\r\n.staff-stat { text-align: center; }\r\n.staff-value { font-size: calc(var(--rpx) * 30); font-weight: 700; color: #f0d9b5; }\r\n.staff-label { font-size: calc(var(--rpx) * 19); color: #a9bdb3; margin-top: calc(var(--rpx) * 2); }\r\n.small-empty { padding: calc(var(--rpx) * 30) calc(var(--rpx) * 20); }\r\n.quick-card { padding: calc(var(--rpx) * 24) calc(var(--rpx) * 22); }\r\n.quick-line { display: flex; align-items: center; gap: calc(var(--rpx) * 12); }\r\n.quick-title { font-size: calc(var(--rpx) * 26); font-weight: 650; color: #24483c; }\r\n.quick-sub { font-size: calc(var(--rpx) * 21); color: #6b7a73; margin-top: calc(var(--rpx) * 8); }\r\n\r\n.care-card {\r\n  background: linear-gradient(180deg, #ffffff 0%, #fbf7ee 100%);\r\n  border: calc(var(--rpx) * 1) solid rgba(168, 115, 47, 0.18);\r\n  border-radius: calc(var(--rpx) * 26); padding: calc(var(--rpx) * 28);\r\n  box-shadow: 0 calc(var(--rpx) * 2) calc(var(--rpx) * 6) rgba(18, 36, 31, 0.03), 0 calc(var(--rpx) * 16) calc(var(--rpx) * 36) rgba(18, 36, 31, 0.05);\r\n}\r\n.care-date { font-size: calc(var(--rpx) * 21); color: #8a5f27; letter-spacing: calc(var(--rpx) * 1); }\r\n.care-title { font-size: calc(var(--rpx) * 36); font-weight: 700; margin-top: calc(var(--rpx) * 6); color: #1b3129; }\r\n.care-sub { font-size: calc(var(--rpx) * 23); color: #6b7a73; margin-top: calc(var(--rpx) * 4); }\r\n.care-icon {\r\n  width: calc(var(--rpx) * 96); height: calc(var(--rpx) * 96); border-radius: calc(var(--rpx) * 28); flex: 0 0 calc(var(--rpx) * 96);\r\n  background: #f5ead8; display: flex; align-items: center; justify-content: center;\r\n}\r\n.care-row { display: grid; grid-template-columns: 1fr 1fr; gap: calc(var(--rpx) * 14); margin-top: calc(var(--rpx) * 22); }\r\n.care-mini { background: rgba(255, 255, 255, 0.75); border: calc(var(--rpx) * 1) solid #efe8d8; border-radius: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 16); }\r\n.care-mini-label { font-size: calc(var(--rpx) * 19); color: #8a5f27; }\r\n.care-mini-value { font-size: calc(var(--rpx) * 24); font-weight: 600; color: #24483c; margin-top: calc(var(--rpx) * 4); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\r\n.care-mini-sub { font-size: calc(var(--rpx) * 19); color: #98a39d; margin-top: calc(var(--rpx) * 2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\r\n\r\n.service {\r\n  background: #ffffff; border-radius: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 18) calc(var(--rpx) * 8);\r\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06); text-align: center;\r\n  box-shadow: 0 calc(var(--rpx) * 2) calc(var(--rpx) * 8) rgba(18, 36, 31, 0.03);\r\n}\r\n.service-icon {\r\n  width: calc(var(--rpx) * 60); height: calc(var(--rpx) * 60); border-radius: calc(var(--rpx) * 18); margin: 0 auto calc(var(--rpx) * 8);\r\n  background: #e3efe9; display: flex; align-items: center; justify-content: center;\r\n}\r\n.service-label { font-size: calc(var(--rpx) * 23); font-weight: 600; color: #24483c; }\r\n.service-desc { font-size: calc(var(--rpx) * 18); color: #98a39d; margin-top: calc(var(--rpx) * 2); }\r\n\r\n.rec-scroll { white-space: nowrap; }\r\n.rec-card {\r\n  display: inline-block; width: calc(var(--rpx) * 214); margin-right: calc(var(--rpx) * 14); vertical-align: top;\r\n  background: #ffffff; border-radius: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 14);\r\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06); box-shadow: 0 calc(var(--rpx) * 2) calc(var(--rpx) * 8) rgba(18, 36, 31, 0.03);\r\n}\r\n.rec-cover {\r\n  height: calc(var(--rpx) * 132); border-radius: calc(var(--rpx) * 16); display: flex; align-items: center; justify-content: center;\r\n}\r\n.cover-jade { background: linear-gradient(150deg, #2f6b57, #12241f); }\r\n.cover-copper { background: linear-gradient(150deg, #c69350, #7a5322); }\r\n.cover-ink { background: linear-gradient(150deg, #2c4a40, #101f1a); }\r\n.cover-sand { background: linear-gradient(150deg, #d9c9a6, #a8732f); }\r\n.rec-name { font-size: calc(var(--rpx) * 23); font-weight: 600; color: #24483c; margin-top: calc(var(--rpx) * 10); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\r\n.rec-meta { font-size: calc(var(--rpx) * 19); color: #98a39d; margin-top: calc(var(--rpx) * 2); }\r\n\r\n.health-grid { display: grid; grid-template-columns: 1fr 1fr; gap: calc(var(--rpx) * 14); }\r\n.health-item { background: #f8f5ee; border-radius: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 18); }\r\n.health-label { font-size: calc(var(--rpx) * 19); color: #8a9a92; margin-top: calc(var(--rpx) * 8); }\r\n.health-value { font-size: calc(var(--rpx) * 23); font-weight: 600; color: #24483c; margin-top: calc(var(--rpx) * 2); }\r\n.last-answer {\r\n  font-size: calc(var(--rpx) * 23); color: #4d5d55; line-height: 1.6; margin-top: calc(var(--rpx) * 8);\r\n  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;\r\n}\r\n.ticket-entry { padding: calc(var(--rpx) * 22) calc(var(--rpx) * 24); }\r\n.ticket-entry-icon { width: calc(var(--rpx) * 72); height: calc(var(--rpx) * 72); border-radius: calc(var(--rpx) * 20); background: #e3efe9; display: flex; align-items: center; justify-content: center; flex: 0 0 calc(var(--rpx) * 72); }\r\n.market-home-icon { background: linear-gradient(150deg, #c69350, #a8732f); }\r\n.care-manage { text-align: center; font-size: calc(var(--rpx) * 21); color: #2f6b57; margin-top: calc(var(--rpx) * 10); }\r\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__fl([((__x[0](__d,{})) ? __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["云"]),null),__h("view",{class:"empty-title"},__fl(["正在读取…"]),null)]),null)]),null) : ((__x[1](__d,{})) ? __fl([__h("view",{class:"hero staff-hero"},__fl([__h("view",{class:"between"},__fl([__h("view",{class:"flex1"},__fl([__h("view",{class:"hero-sub"},__fl([(__s(__x[23](__d,{})) + " · " + __s(__x[24](__d,{})))]),null),__h("view",{class:"hero-title mt-8"},__fl([(__s(__x[62](__d,{})))]),null),__h("view",{class:"hero-meta mt-8"},__fl([(__s(__x[60](__d,{})) + " · 服务站员工")]),null)]),null),__h("view",{class:"staff-badge"},__fl([__h("image",{class:"ico-md",src:"assets/icons/building-2-white.png"},__fl([]),null)]),null)]),null),__fl([((__x[63](__d,{})) ? __h("view",{class:"staff-stats"},__fl([__h("view",{class:"staff-stat"},__fl([__h("view",{class:"staff-value"},__fl([(__s(__x[64](__d,{})) + "/" + __s(__x[65](__d,{})))]),null),__h("view",{class:"staff-label"},__fl(["在线设备"]),null)]),null),__h("view",{class:"staff-stat"},__fl([__h("view",{class:"staff-value"},__fl([(__s(__x[66](__d,{})))]),null),__h("view",{class:"staff-label"},__fl(["待处理告警"]),null)]),null),__h("view",{class:"staff-stat"},__fl([__h("view",{class:"staff-value"},__fl([(__s(__x[67](__d,{})))]),null),__h("view",{class:"staff-label"},__fl(["转人工"]),null)]),null),__h("view",{class:"staff-stat"},__fl([__h("view",{class:"staff-value"},__fl([(__s(__x[68](__d,{})))]),null),__h("view",{class:"staff-label"},__fl(["今日对话"]),null)]),null)]),null) : null)])]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["今日节目单"]),null),__h("view",{class:"section-more","onTap":"goStaff"},__fl(["全部"]),null)]),null),__fl([((__x[69](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[70](__d,{}),function(item,index,__s6){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/calendar-clock-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[71](__d,__s6)) + " · " + __s(__x[72](__d,__s6)))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[73](__d,__s6)) + " · " + __s(__x[74](__d,__s6)))]),null)]),null),__h("view",{class:"tag " + __s(__x[75](__d,__s6))},__fl([(__s(__x[76](__d,__s6)))]),null)]),String(item["id"]));},function(item,index,__s6){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty small-empty"},__fl([__h("view",{class:"empty-title"},__fl(["今天还没有排期"]),null),__h("view",{class:"empty-sub"},__fl(["在后台节目库新增定时节目单"]),null)]),null)]),null))])]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["本站设备"]),null),__h("view",{class:"section-more","onTap":"goStaff"},__fl(["管理"]),null)]),null),__fl([((__x[77](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[78](__d,{}),function(item,index,__s7){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/" + __s(__x[79](__d,__s7)) + "-" + __s(__x[80](__d,__s7)) + ".png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[19](__d,__s7)))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[81](__d,__s7)) + " · " + __s(__x[82](__d,__s7)) + " · " + __s(__x[83](__d,__s7)))]),null)]),null),__h("view",{class:"tag tag-jade","data-id":__x[18](__d,__s7),"onTap":"selectDevice"},__fl(["控制"]),null)]),String(item["id"]));},function(item,index,__s7){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty small-empty"},__fl([__h("view",{class:"empty-title"},__fl(["本站还没有设备"]),null)]),null)]),null))])]),null),__h("view",{class:"section grid-3"},__fl([__h("view",{class:"card quick-card","onTap":"goStaff"},__fl([__h("view",{class:"quick-line"},__fl([__h("image",{class:"ico-md",src:"assets/icons/ticket-jade.png"},__fl([]),null),__h("view",{class:"quick-title"},__fl(["发码 / 访客"]),null)]),null),__h("view",{class:"quick-sub"},__fl(["主人、家人、访客"]),null)]),null),__h("view",{class:"card quick-card","onTap":"goStaff"},__fl([__h("view",{class:"quick-line"},__fl([__h("image",{class:"ico-md",src:"assets/icons/alert-triangle-copper.png"},__fl([]),null),__h("view",{class:"quick-title"},__fl(["告警 / 工单"]),null)]),null),__h("view",{class:"quick-sub"},__fl([(__s(__x[84](__d,{})) + " 条待处理")]),null)]),null),__h("view",{class:"card quick-card","onTap":"goStaff"},__fl([__h("view",{class:"quick-line"},__fl([__h("image",{class:"ico-md",src:"assets/icons/users-jade.png"},__fl([]),null),__h("view",{class:"quick-title"},__fl(["排队叫号"]),null)]),null),__h("view",{class:"quick-sub"},__fl([(__s(__x[85](__d,{})) + " 人等待")]),null)]),null)]),null),__h("view",{class:"footer-note"},__fl([("服务站工作台 · " + __s(__x[60](__d,{})))]),null)]) : ((__x[2](__d,{})) ? __fl([__h("view",{class:"hero"},__fl([__h("view",{class:"hero-sub"},__fl([(__s(__x[23](__d,{})) + " · " + __s(__x[24](__d,{})))]),null),__h("view",{class:"hero-title mt-8"},__fl([("欢迎，" + __s(__x[60](__d,{})))]),null),__h("view",{class:"hero-meta mt-8"},__fl([(__s(__x[61](__d,{})))]),null)]),null),__h("view",{class:"card mt-24"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-xl",src:"assets/icons/plus-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有绑定机器人"]),null),__h("view",{class:"empty-sub"},__fl(["向服务站索取 6 位绑定码，或由员工在小程序内生成"]),null)]),null),__h("button",{class:"btn btn-primary btn-block","onTap":"goBind"},__fl(["输入绑定码"]),null),__fl([((__x[56](__d,{})) ? __h("button",{class:"btn btn-ghost btn-block mt-16","onTap":"goStaff"},__fl(["进入服务站工作台"]),null) : null)])]),null)]) : __fl([__h("view",{class:"hero"},__fl([__h("view",{class:"between"},__fl([__h("view",{class:"flex1"},__fl([__h("view",{class:"row gap-8"},__fl([__h("view",{class:"dot " + __s(__x[3](__d,{}))},__fl([]),null),__h("text",{class:"hero-meta"},__fl([(__s(__x[4](__d,{})))]),null),__h("text",{class:"tag tag-muted"},__fl([(__s(__x[5](__d,{})))]),null)]),null),__h("view",{class:"hero-title mt-12"},__fl([(__s(__x[6](__d,{})))]),null),__h("view",{class:"hero-sub"},__fl([(__s(__x[7](__d,{})) + " · " + __s(__x[8](__d,{})))]),null),__h("view",{class:"hero-meta mt-8"},__fl([(__s(__x[9](__d,{})) + " · " + __s(__x[10](__d,{})))]),null)]),null),__h("view",{class:"battery",style:"--deg: " + __s(__x[11](__d,{})) + "deg"},__fl([__h("view",{class:"battery-inner"},__fl([__h("view",{class:"battery-value"},__fl([(__s(__x[12](__d,{})))]),null),__h("view",{class:"battery-label"},__fl([(__s(__x[13](__d,{})))]),null)]),null)]),null)]),null),__fl([((__x[14](__d,{})) ? __h("view",{class:"hero-status"},__fl([(__s(__x[14](__d,{})))]),null) : null)])]),null),__fl([((__x[15](__d,{})) ? __h("scroll-view",{class:"chip-scroll mt-20",scrollX:true},__fl([__each(__x[16](__d,{}),function(item,index,__s1){return __h("view",{class:"chip " + __s(__x[17](__d,__s1)),"data-id":__x[18](__d,__s1),"onTap":"selectDevice"},__fl([(__s(__x[19](__d,__s1)))]),String(item["id"]));},function(item,index,__s1){return String(item["id"]);},{},"item","index")]),null) : null)]),__fl([((__x[20](__d,{})) ? __h("view",{class:"banner danger mt-20"},__fl([__h("view",{class:"flex1"},__fl([__h("view",{class:"bold"},__fl([(__s(__x[21](__d,{})))]),null),__h("view",{class:"tiny mt-8"},__fl([(__s(__x[22](__d,{})) + " · 需要关注")]),null)]),null),__h("view",{class:"tag tag-danger","onTap":"dismissAlert"},__fl(["知道了"]),null)]),null) : null)]),__h("view",{class:"care-card mt-24"},__fl([__h("view",{class:"between"},__fl([__h("view",{},__fl([__h("view",{class:"care-date"},__fl([(__s(__x[23](__d,{})) + " · " + __s(__x[24](__d,{})))]),null),__h("view",{class:"care-title"},__fl([(__s(__x[25](__d,{})))]),null),__h("view",{class:"care-sub"},__fl([(__s(__x[26](__d,{})))]),null)]),null),__h("view",{class:"care-icon"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/" + __s(__x[27](__d,{})) + "-jade.png"},__fl([]),null)]),null)]),null),__h("view",{class:"care-row"},__fl([__h("view",{class:"care-mini"},__fl([__h("view",{class:"care-mini-label"},__fl(["下一个提醒"]),null),__h("view",{class:"care-mini-value"},__fl([(__s(__x[28](__d,{})))]),null),__h("view",{class:"care-mini-sub"},__fl([(__s(__x[29](__d,{})))]),null)]),null),__h("view",{class:"care-mini"},__fl([__h("view",{class:"care-mini-label"},__fl(["最近对话"]),null),__h("view",{class:"care-mini-value"},__fl([(__s(__x[30](__d,{})))]),null),__h("view",{class:"care-mini-sub"},__fl([(__s(__x[31](__d,{})))]),null)]),null)]),null),__fl([((__x[32](__d,{})) ? __h("button",{class:"btn btn-primary btn-block mt-16","onTap":"startRitual"},__fl([("开始" + __s(__x[25](__d,{})))]),null) : null)]),__fl([((__x[32](__d,{})) ? __h("view",{class:"care-manage","onTap":"goRituals"},__fl(["管理每日仪式 ›"]),null) : null)]),__fl([((__x[33](__d,{})) ? __h("view",{class:"tiny muted mt-12"},__fl(["访客可使用对话与节目预览；动作与仪式需主人授权。"]),null) : null)]),__fl([((__x[34](__d,{})) ? __h("view",{class:"tiny muted mt-8"},__fl([(__s(__x[35](__d,{})))]),null) : null)])]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["直接办事"]),null),__h("view",{class:"section-more","onTap":"goChat"},__fl(["问云班长"]),null)]),null),__h("view",{class:"grid-4"},__fl([__each(__x[36](__d,{}),function(item,index,__s2){return __h("view",{class:"service","data-key":__x[37](__d,__s2),"onTap":"openService"},__fl([__h("view",{class:"service-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/" + __s(__x[38](__d,__s2)) + "-jade.png"},__fl([]),null)]),null),__h("view",{class:"service-label"},__fl([(__s(__x[39](__d,__s2)))]),null),__h("view",{class:"service-desc"},__fl([(__s(__x[40](__d,__s2)))]),null)]),String(item["key"]));},function(item,index,__s2){return String(item["key"]);},{},"item","index")]),null)]),null),__h("view",{class:"card ticket-entry mt-16","onTap":"goTicket"},__fl([__h("view",{class:"row gap-16"},__fl([__h("view",{class:"ticket-entry-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/ticket-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"card-title"},__fl(["现场取号"]),null),__h("view",{class:"card-sub"},__fl(["政策、优待证、就业业务排队与叫号"]),null)]),null),__h("view",{class:"tag tag-copper"},__fl(["去取号"]),null)]),null)]),null),__h("view",{class:"card ticket-entry mt-16","onTap":"goAppointment"},__fl([__h("view",{class:"row gap-16"},__fl([__h("view",{class:"ticket-entry-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/calendar-clock-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"card-title"},__fl(["预约服务"]),null),__h("view",{class:"card-sub"},__fl(["提前选日期和时段，到站签到少排队"]),null)]),null),__h("view",{class:"tag tag-jade"},__fl(["去预约"]),null)]),null)]),null),__h("view",{class:"card ticket-entry mt-16","onTap":"goMarket"},__fl([__h("view",{class:"row gap-16"},__fl([__h("view",{class:"ticket-entry-icon market-home-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/gift-white.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"card-title"},__fl(["内容市场"]),null),__h("view",{class:"card-sub"},__fl(["授权节目与音频，领取后在表演页使用"]),null)]),null),__h("view",{class:"tag tag-copper"},__fl(["去看看"]),null)]),null)]),null),__fl([((__x[32](__d,{})) ? __h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["快捷动作"]),null),__h("view",{class:"section-more","onTap":"goControl"},__fl(["全部控制"]),null)]),null),__h("view",{class:"grid-4"},__fl([__each(__x[41](__d,{}),function(item,index,__s3){return __h("view",{class:"quick","data-key":__x[37](__d,__s3),"onTap":"runQuick"},__fl([__h("view",{class:"quick-glyph " + __s(__x[42](__d,__s3))},__fl([__h("image",{class:"ico ico-md",src:"assets/icons/" + __s(__x[38](__d,__s3)) + "-white.png"},__fl([]),null)]),null),__h("view",{class:"quick-label"},__fl([(__s(__x[39](__d,__s3)))]),null)]),String(item["key"]));},function(item,index,__s3){return String(item["key"]);},{},"item","index")]),null)]),null) : null)]),__fl([((__x[33](__d,{})) ? __h("view",{class:"card mt-24"},__fl([__h("view",{class:"between"},__fl([__h("view",{},__fl([__h("view",{class:"card-title"},__fl(["访客模式"]),null),__h("view",{class:"card-sub"},__fl(["可使用对话、节目预览；动作控制需主人授权"]),null)]),null),__h("view",{class:"tag tag-copper"},__fl([(__s(__x[43](__d,{})))]),null)]),null),__h("view",{class:"row gap-12 mt-16"},__fl([__h("button",{class:"btn btn-primary btn-sm flex1","onTap":"goChat"},__fl(["去对话"]),null),__h("button",{class:"btn btn-ghost btn-sm flex1","onTap":"goShows"},__fl(["看节目"]),null)]),null)]),null) : null)]),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["推荐节目"]),null),__h("view",{class:"section-more","onTap":"goShows"},__fl(["节目库"]),null)]),null),__h("scroll-view",{scrollX:true,class:"rec-scroll"},__fl([__each(__x[44](__d,{}),function(item,index,__s4){return __h("view",{class:"rec-card","data-item":__x[45](__d,__s4),"onTap":"openRecommended"},__fl([__h("view",{class:"rec-cover cover-" + __s(__x[46](__d,__s4))},__fl([__h("image",{class:"ico-lg",src:"assets/icons/" + __s(__x[38](__d,__s4)) + "-white.png"},__fl([]),null)]),null),__h("view",{class:"rec-name"},__fl([(__s(__x[19](__d,__s4)))]),null),__h("view",{class:"rec-meta"},__fl([(__s(__x[47](__d,__s4)) + " · " + __s(__x[48](__d,__s4)))]),null)]),String(item["id"]));},function(item,index,__s4){return String(item["id"]);},{},"item","index")]),null)]),null),__h("view",{class:"section card"},__fl([__h("view",{class:"between"},__fl([__h("view",{},__fl([__h("view",{class:"card-title"},__fl(["家人共同照护"]),null),__h("view",{class:"card-sub"},__fl([(__s(__x[49](__d,{})) + __s(__x[50](__d,{})))]),null)]),null),__fl([((__x[51](__d,{})) ? __h("view",{class:"tag tag-jade","onTap":"goMembers"},__fl(["管理"]),null) : null)])]),null),__fl([((__x[32](__d,{})) ? __h("view",{class:"row gap-12 mt-16"},__fl([__h("button",{class:"btn btn-primary btn-sm flex1","onTap":"goMessages"},__fl(["写一句留言"]),null),__h("button",{class:"btn btn-ghost btn-sm flex1","onTap":"goRituals"},__fl(["每日仪式"]),null)]),null) : null)])]),null),__h("view",{class:"section card"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["设备健康"]),null),__h("view",{class:"section-more","onTap":"goControl"},__fl(["控制"]),null)]),null),__h("view",{class:"health-grid"},__fl([__each(__x[52](__d,{}),function(item,index,__s5){return __h("view",{class:"health-item"},__fl([__h("image",{class:"ico-md",src:"assets/icons/" + __s(__x[38](__d,__s5)) + "-" + __s(__x[42](__d,__s5)) + ".png"},__fl([]),null),__h("view",{class:"health-label"},__fl([(__s(__x[39](__d,__s5)))]),null),__h("view",{class:"health-value"},__fl([(__s(__x[53](__d,__s5)))]),null)]),String(item["label"]));},function(item,index,__s5){return String(item["label"]);},{},"item","index")]),null)]),null),__h("view",{class:"section card"},__fl([__h("view",{class:"list-item","onTap":"goReminders"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/clock-3-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["提醒事项"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[54](__d,{})))]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null),__fl([((__x[32](__d,{})) ? __h("view",{class:"list-item","onTap":"goFaces"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/scan-face-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["人脸记忆"]),null),__h("view",{class:"list-sub"},__fl(["让云班长认识家人，主动问候"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null) : null)]),__fl([((__x[51](__d,{})) ? __h("view",{class:"list-item","onTap":"goMembers"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/users-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["家人与访客"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[55](__d,{})))]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null) : null)]),__fl([((__x[56](__d,{})) ? __h("view",{class:"list-item","onTap":"goStaff"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/building-2-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["服务站工作台"]),null),__h("view",{class:"list-sub"},__fl(["本站设备、告警、节目单"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null) : null)]),__h("view",{class:"list-item","onTap":"goBind"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/plus-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["绑定新设备"]),null),__h("view",{class:"list-sub"},__fl(["输入 6 位绑定码"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null),__h("view",{class:"section card","onTap":"goChat"},__fl([__h("view",{class:"card-title"},__fl(["最近对话"]),null),__fl([((__x[57](__d,{})) ? __h("view",{class:"card-sub"},__fl([(__s(__x[58](__d,{})))]),null) : null)]),__fl([((__x[57](__d,{})) ? __h("view",{class:"last-answer"},__fl([(__s(__x[59](__d,{})))]),null) : __h("view",{class:"card-sub"},__fl(["还没有对话，问我政策、办事或陪您聊聊"]),null))])]),null),__h("view",{class:"footer-note"},__fl([("云班长 · " + __s(__x[60](__d,{})) + " · " + __s(__x[23](__d,{})))]),null)]))))]),__fl([((__x[86](__d,{})) ? __h("view",{class:"loading-mask"},__fl([__h("view",{class:"loading-card"},__fl([(__s(__x[86](__d,{})) + "…")]),null)]),null) : null)])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (mode === 'staff');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!current);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.online ? 'dot-on' : 'dot-off');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.online ? (current.companionOnline ? '伴侣在线' : '在线') : '离线');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (relationText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.persona ? current.persona.name : '未配置角色');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.scene ? current.scene.name : '未配置场景');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.firmware || '固件未知');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.sn);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (degree);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.battery === null ? '—' : current.battery + '%');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.charging ? '充电中' : '电量');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.statusText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (devices.length > 1);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (devices);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.id === current.id ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.id);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (alert);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (alert.message);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (alert.deviceName || current.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (dateText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (greeting);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ritual.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ritual.sub);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ritual.icon);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextReminder ? nextReminder.text : '还没有提醒');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextReminder ? nextReminder.timeText : '可以让我提醒您');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastTurn ? lastTurn.user : '还没有对话');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastTurn ? lastTurn.assistant : '问我政策、办事或陪您聊聊');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (mode !== 'visitor');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (mode === 'visitor');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (mode !== 'visitor' && !ritualEligible);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ritualReason);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (services);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.key);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.icon);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.label);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.desc);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (quick);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.tone);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (expiresText ? '至 ' + expiresText : '临时');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (recommended);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.cover);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.durationText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.eligible ? '可开演' : '需充电');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (memberCount ? memberCount + ' 位成员' : '还没有家人加入');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (memberNames ? ' · ' + memberNames : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (mode === 'owner');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (health);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.value);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextReminder ? nextReminder.timeText : '吃药、活动、家人联络');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (memberCount ? memberCount + ' 位成员' : '生成邀请码、临时访客');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (isStaff);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastTurn);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastTurn.user);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastTurn.assistant);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (user.nickname);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (user.roleLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff && staff.org ? staff.org.name : '服务站工作台');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff.stats.online);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff.devices.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff.stats.openAlerts);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff.stats.pendingHandoffs);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff.stats.todayTurns);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (schedules.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (schedules);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.timeOfDay);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.programName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.deviceName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.statusText || '待执行');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.lastStatus === 'blocked' ? 'tag-danger' : 'tag-jade');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.lastStatus === 'blocked' ? '未开演' : '排期');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff && staff.devices.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff.devices);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.online ? 'cpu' : 'wifi-off');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.online ? 'jade' : 'muted');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.online ? '在线' : '离线');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.battery === null ? '电量未知' : item.battery + '%');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.persona ? item.persona.name : '未配置角色');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff ? staff.stats.openAlerts : 0);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff && staff.service ? staff.service.tickets.waiting : 0);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (busy);}}}catch(err){return '';}}]
});
__page("pages/chat/index",{
cfg:{"navigationBarTitleText":"云班长","navigationBarBackgroundColor":"#ededed","navigationBarTextStyle":"black","backgroundColor":"#ededed","usingComponents":{}},
css:".wx-chat {\r\n  height: 100vh;\r\n  display: flex;\r\n  flex-direction: column;\r\n  background: #ededed;\r\n}\r\n.wx-head {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: calc(var(--rpx) * 14);\r\n  padding: calc(var(--rpx) * 16) calc(var(--rpx) * 24);\r\n  background: #f7f7f7;\r\n  border-bottom: calc(var(--rpx) * 1) solid #e5e5e5;\r\n  flex: 0 0 auto;\r\n}\r\n.wx-title { font-size: calc(var(--rpx) * 28); font-weight: 600; color: #111; }\r\n.wx-sub { font-size: calc(var(--rpx) * 21); color: #9a9a9a; margin-top: calc(var(--rpx) * 2); }\r\n.wx-speak {\r\n  display: flex; align-items: center; gap: calc(var(--rpx) * 6);\r\n  height: calc(var(--rpx) * 52); padding: 0 calc(var(--rpx) * 16); border-radius: calc(var(--rpx) * 26);\r\n  background: #ececec; color: #666; font-size: calc(var(--rpx) * 21);\r\n}\r\n.wx-speak.on { background: #d9f2e1; color: #078a42; }\r\n.wx-clear { font-size: calc(var(--rpx) * 21); color: #576b95; padding: calc(var(--rpx) * 8) calc(var(--rpx) * 4); }\r\n\r\n.wx-scroll { flex: 1 1 0; padding: calc(var(--rpx) * 18) calc(var(--rpx) * 24); box-sizing: border-box; overflow: hidden; }\r\n.wx-time { text-align: center; font-size: calc(var(--rpx) * 21); color: #b2b2b2; margin: calc(var(--rpx) * 18) 0; }\r\n.wx-row { display: flex; align-items: flex-start; gap: calc(var(--rpx) * 16); margin-bottom: calc(var(--rpx) * 24); }\r\n.wx-row.me { flex-direction: row-reverse; }\r\n.wx-avatar-wrap { flex: 0 0 calc(var(--rpx) * 76); }\r\n.wx-avatar {\r\n  width: calc(var(--rpx) * 76); height: calc(var(--rpx) * 76); border-radius: calc(var(--rpx) * 10); overflow: hidden;\r\n  background: #d9b071; color: #12241f; font-size: calc(var(--rpx) * 30); font-weight: 700;\r\n  display: flex; align-items: center; justify-content: center;\r\n}\r\n.wx-avatar.user { background: #a8732f; color: #fff; }\r\n.wx-avatar.error { background: #fde2e0; color: #d93a3a; }\r\n.wx-avatar.assistant { background: #24483c; color: #f4f0e6; }\r\n.wx-bubble-wrap { max-width: 72%; display: flex; flex-direction: column; }\r\n.wx-row.me .wx-bubble-wrap { align-items: flex-end; }\r\n.wx-bubble {\r\n  position: relative;\r\n  padding: calc(var(--rpx) * 18) calc(var(--rpx) * 22);\r\n  border-radius: calc(var(--rpx) * 10);\r\n  font-size: calc(var(--rpx) * 29);\r\n  line-height: 1.55;\r\n  color: #111;\r\n  background: #ffffff;\r\n  word-break: break-word;\r\n  box-shadow: 0 calc(var(--rpx) * 1) calc(var(--rpx) * 2) rgba(0, 0, 0, 0.04);\r\n}\r\n.wx-bubble.assistant::before {\r\n  content: \"\";\r\n  position: absolute; left: calc(var(--rpx) * -10); top: calc(var(--rpx) * 24);\r\n  border-width: calc(var(--rpx) * 10) calc(var(--rpx) * 12) calc(var(--rpx) * 10) 0;\r\n  border-style: solid;\r\n  border-color: transparent #ffffff transparent transparent;\r\n}\r\n.wx-bubble.user { background: #95ec69; }\r\n.wx-bubble.user::after {\r\n  content: \"\";\r\n  position: absolute; right: calc(var(--rpx) * -10); top: calc(var(--rpx) * 24);\r\n  border-width: calc(var(--rpx) * 10) 0 calc(var(--rpx) * 10) calc(var(--rpx) * 12);\r\n  border-style: solid;\r\n  border-color: transparent transparent transparent #95ec69;\r\n}\r\n.wx-bubble.error { background: #fde2e0; color: #b42318; }\r\n.wx-bubble.error::before { border-right-color: #fde2e0; }\r\n.wx-sources { display: flex; flex-wrap: wrap; gap: calc(var(--rpx) * 8); margin-top: calc(var(--rpx) * 10); }\r\n.wx-source {\r\n  font-size: calc(var(--rpx) * 20); color: #7a7a7a; background: #e4e4e4;\r\n  padding: calc(var(--rpx) * 4) calc(var(--rpx) * 12); border-radius: calc(var(--rpx) * 6);\r\n}\r\n.wx-note { font-size: calc(var(--rpx) * 20); color: #9a9a9a; margin-top: calc(var(--rpx) * 8); }\r\n.wx-typing { display: flex; gap: calc(var(--rpx) * 8); align-items: center; min-width: calc(var(--rpx) * 96); justify-content: center; }\r\n.wx-dot { width: calc(var(--rpx) * 10); height: calc(var(--rpx) * 10); border-radius: 50%; background: #b0b0b0; animation: wxblink 1.2s infinite ease-in-out; }\r\n.wx-dot:nth-child(2) { animation-delay: .2s; }\r\n.wx-dot:nth-child(3) { animation-delay: .4s; }\r\n@keyframes wxblink { 0%, 80%, 100% { opacity: .3; } 40% { opacity: 1; } }\r\n\r\n.wx-empty { padding: calc(var(--rpx) * 120) calc(var(--rpx) * 30); text-align: center; }\r\n.wx-empty-mark { width: calc(var(--rpx) * 120); height: calc(var(--rpx) * 120); border-radius: calc(var(--rpx) * 60); background: #e1e1e1; display: flex; align-items: center; justify-content: center; margin: 0 auto calc(var(--rpx) * 20); }\r\n.wx-empty-title { font-size: calc(var(--rpx) * 30); color: #333; font-weight: 600; }\r\n.wx-empty-sub { font-size: calc(var(--rpx) * 23); color: #999; margin-top: calc(var(--rpx) * 8); }\r\n.wx-empty-btn { margin-top: calc(var(--rpx) * 28); background: #07c160; color: #fff; border-radius: calc(var(--rpx) * 10); font-size: calc(var(--rpx) * 27); width: calc(var(--rpx) * 300); }\r\n.wx-empty-btn::after { border: none; }\r\n\r\n.wx-quick { flex: 0 0 auto; padding: calc(var(--rpx) * 8) calc(var(--rpx) * 20) calc(var(--rpx) * 10); white-space: nowrap; background: #ededed; }\r\n.wx-quick-chip {\r\n  display: inline-block; margin-right: calc(var(--rpx) * 12); padding: calc(var(--rpx) * 12) calc(var(--rpx) * 22);\r\n  background: #ffffff; border-radius: calc(var(--rpx) * 32); font-size: calc(var(--rpx) * 23); color: #555;\r\n  box-shadow: 0 calc(var(--rpx) * 1) calc(var(--rpx) * 2) rgba(0, 0, 0, 0.04);\r\n}\r\n.wx-plus {\r\n  flex: 0 0 auto; display: grid; grid-template-columns: repeat(5, 1fr);\r\n  gap: calc(var(--rpx) * 8); padding: calc(var(--rpx) * 26) calc(var(--rpx) * 20); background: #f7f7f7; border-top: calc(var(--rpx) * 1) solid #e5e5e5;\r\n}\r\n.wx-plus-item { text-align: center; }\r\n.wx-plus-icon {\r\n  width: calc(var(--rpx) * 84); height: calc(var(--rpx) * 84); border-radius: calc(var(--rpx) * 18); background: #ffffff;\r\n  margin: 0 auto calc(var(--rpx) * 10); display: flex; align-items: center; justify-content: center;\r\n  border: calc(var(--rpx) * 1) solid #e7e7e7;\r\n}\r\n.wx-plus-label { font-size: calc(var(--rpx) * 21); color: #666; }\r\n.wx-composer {\r\n  display: flex; align-items: center; gap: calc(var(--rpx) * 12);\r\n  padding: calc(var(--rpx) * 14) calc(var(--rpx) * 20) calc(var(--rpx) * 12);\r\n  background: #f7f7f7; border-top: calc(var(--rpx) * 1) solid #e5e5e5; flex: 0 0 auto;\r\n  box-sizing: border-box;\r\n}\r\n.wx-tool { width: calc(var(--rpx) * 64); height: calc(var(--rpx) * 64); display: flex; align-items: center; justify-content: center; border-radius: 50%; }\r\n.wx-tool.on { background: #e4e4e4; }\r\n.wx-input {\r\n  flex: 1; height: calc(var(--rpx) * 76); padding: 0 calc(var(--rpx) * 22); border-radius: calc(var(--rpx) * 10);\r\n  background: #ffffff; font-size: calc(var(--rpx) * 28); color: #111;\r\n}\r\n.wx-send {\r\n  height: calc(var(--rpx) * 68); padding: 0 calc(var(--rpx) * 26); border-radius: calc(var(--rpx) * 10);\r\n  background: #d8d8d8; color: #ffffff; font-size: calc(var(--rpx) * 26);\r\n  display: flex; align-items: center; justify-content: center; flex: 0 0 auto;\r\n}\r\n.wx-send.ready { background: #07c160; }\r\n.wx-send.ready:active { background: #06ad56; }\r\n",
render:function(__d){return __fl([__h("view",{class:"wx-chat"},__fl([__h("view",{class:"wx-head"},__fl([__h("view",{class:"flex1"},__fl([__h("view",{class:"wx-title"},__fl([(__s(__x[0](__d,{})))]),null),__h("view",{class:"wx-sub"},__fl([(__s(__x[1](__d,{})))]),null)]),null),__h("view",{class:"wx-speak " + __s(__x[2](__d,{})),"onTap":"toggleSpeak"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/volume-2-" + __s(__x[3](__d,{})) + ".png"},__fl([]),null),("\r\n      " + __s(__x[4](__d,{})) + "\r\n    ")]),null),__h("view",{class:"wx-clear","onTap":"clearHistory"},__fl(["清空"]),null)]),null),__h("scroll-view",{class:"wx-scroll",scrollY:true,scrollIntoView:__x[5](__d,{}),scrollWithAnimation:true},__fl([__fl([((__x[6](__d,{})) ? __h("view",{class:"wx-empty"},__fl([__h("view",{class:"wx-empty-mark"},__fl([__h("image",{class:"ico-xl",src:"assets/icons/drama-jade.png"},__fl([]),null)]),null),__h("view",{class:"wx-empty-title"},__fl(["还没有可用设备"]),null),__h("view",{class:"wx-empty-sub"},__fl(["先绑定机器人再开始对话"]),null),__h("button",{class:"wx-empty-btn","onTap":"goBind"},__fl(["去绑定"]),null)]),null) : null)]),__each(__x[7](__d,{}),function(item,index,__s1){return __fl([__fl([((__x[8](__d,__s1)) ? __h("view",{class:"wx-time"},__fl([(__s(__x[9](__d,__s1)))]),null) : null)]),__h("view",{class:"wx-row " + __s(__x[10](__d,__s1))},__fl([__h("view",{class:"wx-avatar-wrap"},__fl([__fl([((__x[11](__d,__s1)) ? __h("image",{class:"wx-avatar",src:__x[14](__d,__s1),mode:"aspectFill"},__fl([]),null) : __h("view",{class:"wx-avatar " + __s(__x[12](__d,__s1))},__fl([(__s(__x[13](__d,__s1)))]),null))])]),null),__h("view",{class:"wx-bubble-wrap"},__fl([__h("view",{class:"wx-bubble " + __s(__x[12](__d,__s1))},__fl([(__s(__x[15](__d,__s1)))]),null),__fl([((__x[16](__d,__s1)) ? __h("view",{class:"wx-sources"},__fl([__each(__x[17](__d,__s1),function(src,index,__s2){return __h("text",{class:"wx-source"},__fl([(__s(__x[18](__d,__s2)))]),String(src["title"]));},function(src,index,__s2){return String(src["title"]);},__s1,"src","index")]),null) : null)]),__fl([((__x[19](__d,__s1)) ? __h("view",{class:"wx-note"},__fl(["机器人已同步播报"]),null) : null)])]),null)]),null)]);},function(item,index,__s1){return String(item["id"]);},{},"item","index"),__fl([((__x[20](__d,{})) ? __h("view",{class:"wx-row"},__fl([__h("view",{class:"wx-avatar-wrap"},__fl([__h("view",{class:"wx-avatar assistant"},__fl(["云"]),null)]),null),__h("view",{class:"wx-bubble assistant wx-typing"},__fl([__h("view",{class:"wx-dot"},__fl([]),null),__h("view",{class:"wx-dot"},__fl([]),null),__h("view",{class:"wx-dot"},__fl([]),null)]),null)]),null) : null)]),__h("view",{id:"bottom-anchor",style:"height: calc(var(--rpx) * 16);"},__fl([]),null)]),null),__fl([((__x[21](__d,{})) ? __h("scroll-view",{scrollX:true,class:"wx-quick"},__fl([__each(__x[22](__d,{}),function(item,index,__s3){return __h("view",{class:"wx-quick-chip","data-text":__x[23](__d,__s3),"onTap":"useQuick"},__fl([(__s(__x[23](__d,__s3)))]),String(item));},function(item,index,__s3){return String(item);},{},"item","index")]),null) : null)]),__fl([((__x[24](__d,{})) ? __h("view",{class:"wx-plus"},__fl([__h("view",{class:"wx-plus-item","onTap":"goShows"},__fl([__h("view",{class:"wx-plus-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/drama-jade.png"},__fl([]),null)]),null),__h("view",{class:"wx-plus-label"},__fl(["节目"]),null)]),null),__h("view",{class:"wx-plus-item","onTap":"goReminders"},__fl([__h("view",{class:"wx-plus-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/clock-3-jade.png"},__fl([]),null)]),null),__h("view",{class:"wx-plus-label"},__fl(["提醒"]),null)]),null),__h("view",{class:"wx-plus-item","onTap":"goMembers"},__fl([__h("view",{class:"wx-plus-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/users-jade.png"},__fl([]),null)]),null),__h("view",{class:"wx-plus-label"},__fl(["家人"]),null)]),null),__h("view",{class:"wx-plus-item","onTap":"goMessages"},__fl([__h("view",{class:"wx-plus-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/mic-2-jade.png"},__fl([]),null)]),null),__h("view",{class:"wx-plus-label"},__fl(["留言"]),null)]),null),__h("view",{class:"wx-plus-item","onTap":"micHint"},__fl([__h("view",{class:"wx-plus-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/mic-2-ink.png"},__fl([]),null)]),null),__h("view",{class:"wx-plus-label"},__fl(["语音"]),null)]),null)]),null) : null)]),__h("view",{class:"wx-composer"},__fl([__h("view",{class:"wx-tool " + __s(__x[25](__d,{})),"onTap":"togglePlus"},__fl([__h("image",{class:"ico-md",src:"assets/icons/plus-ink.png"},__fl([]),null)]),null),__h("input",{class:"wx-input",value:__x[26](__d,{}),placeholder:__x[27](__d,{}),confirmType:"send",cursorSpacing:"20","onInput":"onInput","onConfirm":"send",disabled:__x[28](__d,{})},__fl([]),null),__h("view",{class:"wx-send " + __s(__x[29](__d,{})),"onTap":"send"},__fl(["发送"]),null)]),null)]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (deviceName || '云班长');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device ? (device.online ? '在线 · ' + (device.persona ? device.persona.name : '云班长') : '离线，回复可能失败') : '未绑定设备');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (speak ? 'on' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (speak ? 'jade' : 'ink');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (speak ? '播报' : '静音');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (scrollTo);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!device && !loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (messages);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.showTime);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.timeText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.role === 'user' ? 'me' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.role === 'user' && userAvatar);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.role);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.role === 'user' ? userInitial : (item.role === 'error' ? '!' : '云'));}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (userAvatar);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.text);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.sources && item.sources.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.sources);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (src.title);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.spoken);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (sending);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device && !plusPanel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (quick);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (plusPanel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (plusPanel ? 'on' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (input);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device ? '输入问题' : '请先绑定设备');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!device || sending);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (input && !sending ? 'ready' : '');}}}catch(err){return '';}}]
});
__page("pages/control/index",{
cfg:{"navigationBarTitleText":"遥控","usingComponents":{}},
css:".sensor-row {\r\n  display: grid; grid-template-columns: repeat(4, 1fr); gap: calc(var(--rpx) * 10);\r\n  margin-top: calc(var(--rpx) * 20); padding-top: calc(var(--rpx) * 18); border-top: calc(var(--rpx) * 1) solid #edf0ea;\r\n}\r\n.sensor-item { text-align: center; }\r\n.sensor-label { display: block; font-size: calc(var(--rpx) * 20); color: #8fa096; }\r\n.sensor-value { display: block; font-size: calc(var(--rpx) * 23); color: #24483c; font-weight: 600; margin-top: calc(var(--rpx) * 2); }\r\n\r\n.step-chip {\r\n  height: calc(var(--rpx) * 48); padding: 0 calc(var(--rpx) * 16); border-radius: calc(var(--rpx) * 24); font-size: calc(var(--rpx) * 21);\r\n  background: #f1f3ef; color: #6b7a73; display: flex; align-items: center;\r\n}\r\n.step-chip.active { background: #24483c; color: #f4f0e6; }\r\n\r\n.dpad {\r\n  width: calc(var(--rpx) * 420); height: calc(var(--rpx) * 420); margin: calc(var(--rpx) * 24) auto calc(var(--rpx) * 6);\r\n  display: grid; grid-template-columns: repeat(3, 1fr); grid-template-rows: repeat(3, 1fr); gap: calc(var(--rpx) * 10);\r\n}\r\n.pad-btn {\r\n  border-radius: calc(var(--rpx) * 24);\r\n  background: linear-gradient(180deg, #f7f5ee, #ece9df);\r\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.08);\r\n  color: #24483c; font-size: calc(var(--rpx) * 30); font-weight: 650;\r\n  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: calc(var(--rpx) * 2);\r\n  box-shadow: 0 calc(var(--rpx) * 6) calc(var(--rpx) * 14) rgba(18, 36, 31, 0.05);\r\n}\r\n.pad-btn:active { background: #e3efe9; transform: translateY(calc(var(--rpx) * 2)); }\r\n.pad-ico { width: calc(var(--rpx) * 48); height: calc(var(--rpx) * 48); }\r\n.pad-label { font-size: calc(var(--rpx) * 19); line-height: 1.2; color: #6b7a73; font-weight: 500; }\r\n.center .pad-ico { width: calc(var(--rpx) * 52); height: calc(var(--rpx) * 52); }\r\n.title-ico { width: calc(var(--rpx) * 34); height: calc(var(--rpx) * 34); }\r\n.tab-ico { width: calc(var(--rpx) * 32); height: calc(var(--rpx) * 32); margin-right: calc(var(--rpx) * 8); }\r\n.pad-btn.up { grid-column: 2; grid-row: 1; }\r\n.pad-btn.left { grid-column: 1; grid-row: 2; }\r\n.pad-btn.center { grid-column: 2; grid-row: 2; background: linear-gradient(180deg, #b4843f, #a8732f); color: #fff; border: none; }\r\n.pad-btn.right { grid-column: 3; grid-row: 2; }\r\n.pad-btn.down { grid-column: 2; grid-row: 3; }\r\n\r\n.turn-bar {\r\n  display: flex; justify-content: space-between; align-items: center;\r\n  margin-top: calc(var(--rpx) * 18); padding-top: calc(var(--rpx) * 16); border-top: calc(var(--rpx) * 1) solid #edf0ea;\r\n}\r\n.turn-title { font-size: calc(var(--rpx) * 23); font-weight: 600; color: #24483c; }\r\n.stage-link { display: flex; align-items: center; gap: calc(var(--rpx) * 16); }\r\n\r\n.tab-btn {\r\n  flex: 1; height: calc(var(--rpx) * 70); border-radius: calc(var(--rpx) * 18); background: #ffffff;\r\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.08); color: #4d5d55; font-size: calc(var(--rpx) * 26);\r\n  display: flex; align-items: center; justify-content: center;\r\n}\r\n.tab-btn.active { background: #24483c; color: #f4f0e6; border-color: #24483c; }\r\n\r\n.expr-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: calc(var(--rpx) * 14); }\r\n.expr-card {\r\n  background: #ffffff; border-radius: calc(var(--rpx) * 18); padding: calc(var(--rpx) * 18) calc(var(--rpx) * 12);\r\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06); text-align: center;\r\n  box-shadow: 0 calc(var(--rpx) * 2) calc(var(--rpx) * 8) rgba(18, 36, 31, 0.03);\r\n}\r\n.expr-card:active { background: #f1f6f2; }\r\n.expr-img { width: 100%; height: calc(var(--rpx) * 100); margin: 0 auto calc(var(--rpx) * 8); display: block; border-radius: calc(var(--rpx) * 12); background: #f4f2ec; }\r\n.expr-empty { height: calc(var(--rpx) * 100); margin: 0 auto calc(var(--rpx) * 8); display: flex; align-items: center; justify-content: center; border-radius: calc(var(--rpx) * 12); background: #f4f2ec; color: #a8b2ac; font-size: calc(var(--rpx) * 19); }\r\n.expr-name { font-size: calc(var(--rpx) * 21); color: #33463d; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\r\n.expr-meta { font-size: calc(var(--rpx) * 19); color: #98a39d; margin-top: calc(var(--rpx) * 2); }\r\n\n.body-banner {\n  display: flex; align-items: flex-start; gap: calc(var(--rpx) * 14);\n  padding: calc(var(--rpx) * 20) calc(var(--rpx) * 22); border-radius: calc(var(--rpx) * 18);\n  background: #f8e7e4; color: #8d332c; border: calc(var(--rpx) * 1) solid #f0d3cf;\n}\n.body-banner-icon { width: calc(var(--rpx) * 36); height: calc(var(--rpx) * 36); flex: 0 0 calc(var(--rpx) * 36); margin-top: calc(var(--rpx) * 2); }\n.body-banner-title { font-size: calc(var(--rpx) * 25); font-weight: 700; }\n.body-banner-sub { font-size: calc(var(--rpx) * 21); line-height: 1.65; margin-top: calc(var(--rpx) * 4); color: #8d5a54; }\n\n.video-stage {\n  margin-top: calc(var(--rpx) * 18); height: calc(var(--rpx) * 420); border-radius: calc(var(--rpx) * 22);\n  background: #12241f; overflow: hidden; display: flex; align-items: center; justify-content: center;\n}\n.video-frame { width: 100%; height: 100%; }\n.video-empty { text-align: center; padding: calc(var(--rpx) * 30); color: #a9bdb3; }\n.video-empty-icon { width: calc(var(--rpx) * 64); height: calc(var(--rpx) * 64); opacity: .7; }\n.video-empty-title { font-size: calc(var(--rpx) * 24); color: #dce8e1; margin-top: calc(var(--rpx) * 14); }\n.video-empty-sub { font-size: calc(var(--rpx) * 19); color: #8fa69a; margin-top: calc(var(--rpx) * 6); line-height: 1.5; }\n.video-foot { display: flex; align-items: center; justify-content: space-between; margin-top: calc(var(--rpx) * 14); }\n.video-refresh { font-size: calc(var(--rpx) * 22); color: #2f6b57; }\n\n.disabled-card { border-color: #eadfda; }\n.step-chip.disabled { opacity: .45; }\n.dpad.disabled { opacity: .45; }\n.pad-btn.disabled { background: #f0f0ec; color: #9aa39d; box-shadow: none; }\n.pad-btn.disabled:active { transform: none; background: #f0f0ec; }\n.turn-bar.disabled { opacity: .45; }\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__fl([((__x[0](__d,{})) ? __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["＋"]),null),__h("view",{class:"empty-title"},__fl(["未绑定设备"]),null),__h("view",{class:"empty-sub"},__fl(["绑定后可查看画面、调节音量与字幕"]),null)]),null)]),null) : __fl([__h("view",{class:"card"},__fl([__h("view",{class:"between"},__fl([__h("view",{},__fl([__h("view",{class:"card-title"},__fl([(__s(__x[1](__d,{})))]),null),__h("view",{class:"card-sub"},__fl([(__s(__x[2](__d,{})) + " · " + __s(__x[3](__d,{})) + __s(__x[4](__d,{})))]),null)]),null),__h("view",{class:"tag " + __s(__x[5](__d,{}))},__fl([(__s(__x[2](__d,{})))]),null)]),null)]),null),__h("view",{class:"section card"},__fl([__h("view",{class:"between"},__fl([__h("view",{class:"card-title row gap-8"},__fl([__h("image",{class:"title-ico",src:"assets/icons/scan-face-jade.png"},__fl([]),null),"设备画面"]),null),__h("view",{class:"tag " + __s(__x[6](__d,{}))},__fl([(__s(__x[7](__d,{})))]),null)]),null),__h("view",{class:"video-stage"},__fl([__fl([((__x[8](__d,{})) ? __h("image",{class:"video-frame",src:__x[8](__d,{}),mode:"aspectFit","onError":"noop"},__fl([]),null) : __h("view",{class:"video-empty"},__fl([__h("image",{class:"video-empty-icon",src:"assets/icons/camera-white.png"},__fl([]),null),__h("view",{class:"video-empty-title"},__fl([(__s(__x[9](__d,{})))]),null),__h("view",{class:"video-empty-sub"},__fl(["画面由服务站机器人实时提供，不会下发机器人令牌"]),null)]),null))])]),null),__h("view",{class:"video-foot"},__fl([__h("text",{class:"tiny muted"},__fl([(__s(__x[10](__d,{})))]),null),__h("text",{class:"video-refresh","onTap":"refreshFrame"},__fl(["刷新画面"]),null)]),null)]),null),__h("view",{class:"section card"},__fl([__h("view",{class:"between"},__fl([__h("view",{class:"card-title"},__fl(["移动与转向"]),null),__h("view",{class:"tag tag-jade"},__fl(["可用"]),null)]),null),__h("view",{class:"row gap-8 mt-12"},__fl([__h("text",{class:"tiny muted"},__fl(["步数"]),null),__each(__x[11](__d,{}),function(item,index,__s1){return __h("view",{class:"step-chip " + __s(__x[12](__d,__s1)),"data-step":__x[13](__d,__s1),"onTap":"pickStep"},__fl([(__s(__x[13](__d,__s1)) + " 步")]),String(item));},function(item,index,__s1){return String(item);},{},"item","index")]),null),__h("view",{class:"dpad"},__fl([__h("view",{class:"pad-btn up","data-dir":"forward","onTap":"move"},__fl([__h("image",{class:"pad-ico",src:"assets/icons/arrow-up-ink.png"},__fl([]),null),__h("text",{class:"pad-label"},__fl(["前进"]),null)]),null),__h("view",{class:"pad-btn left","data-dir":"left","onTap":"turn"},__fl([__h("image",{class:"pad-ico",src:"assets/icons/arrow-left-ink.png"},__fl([]),null),__h("text",{class:"pad-label"},__fl(["左转"]),null)]),null),__h("view",{class:"pad-btn center","onTap":"stop"},__fl([__h("image",{class:"pad-ico",src:"assets/icons/square-white.png"},__fl([]),null)]),null),__h("view",{class:"pad-btn right","data-dir":"right","onTap":"turn"},__fl([__h("image",{class:"pad-ico",src:"assets/icons/arrow-right-ink.png"},__fl([]),null),__h("text",{class:"pad-label"},__fl(["右转"]),null)]),null),__h("view",{class:"pad-btn down","data-dir":"backward","onTap":"move"},__fl([__h("image",{class:"pad-ico",src:"assets/icons/arrow-down-ink.png"},__fl([]),null),__h("text",{class:"pad-label"},__fl(["后退"]),null)]),null)]),null),__h("view",{class:"turn-bar"},__fl([__h("view",{class:"row gap-8"},__fl([__h("image",{class:"title-ico",src:"assets/icons/refresh-cw-jade.png"},__fl([]),null),__h("text",{class:"turn-title"},__fl(["原地转向"]),null)]),null),__h("view",{class:"row gap-8"},__fl([__each(__x[14](__d,{}),function(item,index,__s2){return __h("view",{class:"step-chip " + __s(__x[15](__d,__s2)),"data-step":__x[16](__d,__s2),"onTap":"pickTurnStep"},__fl([(__s(__x[17](__d,__s2)))]),String(item["step"]));},function(item,index,__s2){return String(item["step"]);},{},"item","index")]),null)]),null),__h("view",{class:"tiny muted mt-12"},__fl(["每次按所选步数执行一次；随时可点中间停止。移动与转向走 Companion 本地通道。"]),null)]),null),__h("view",{class:"section card"},__fl([__h("view",{class:"between"},__fl([__h("view",{class:"card-title row gap-8"},__fl([__h("image",{class:"title-ico",src:"assets/icons/volume-2-ink.png"},__fl([]),null),"语音与音量"]),null),__h("view",{class:"tag tag-copper"},__fl([(__s(__x[18](__d,{})) + "%")]),null)]),null),__h("slider",{class:"mt-16",min:"0",max:"100",step:"5",value:__x[18](__d,{}),activeColor:"#2f6b57",backgroundColor:"#e3e8e2",blockSize:"22","onChanging":"onVolume","onChange":"commitVolume"},__fl([]),null),__h("view",{class:"divider"},__fl([]),null),__h("view",{class:"card-title row gap-8"},__fl([__h("image",{class:"title-ico",src:"assets/icons/mic-2-jade.png"},__fl([]),null),"语音播报"]),null),__h("view",{class:"row gap-12 mt-12"},__fl([__h("input",{class:"input flex1",value:__x[19](__d,{}),maxlength:"120",placeholder:"输入让云班长说的话","onInput":"onVoiceText"},__fl([]),null),__h("button",{class:"btn btn-ghost btn-field","onTap":"sendSay"},__fl(["播报"]),null)]),null),__h("view",{class:"divider"},__fl([]),null),__h("view",{class:"card-title row gap-8"},__fl([__h("image",{class:"title-ico",src:"assets/icons/monitor-ink.png"},__fl([]),null),"屏幕字幕"]),null),__h("view",{class:"row gap-12 mt-12"},__fl([__h("input",{class:"input flex1",value:__x[20](__d,{}),maxlength:"40",placeholder:"屏幕字幕（最多40字）","onInput":"onScreen"},__fl([]),null),__h("button",{class:"btn btn-ghost btn-field","onTap":"sendScreen"},__fl(["显示"]),null)]),null),__h("button",{class:"btn btn-ghost btn-block mt-16","onTap":"stop"},__fl(["停止当前语音 / 动作"]),null),__h("view",{class:"tiny muted mt-8"},__fl(["语音、播报、字幕与停止均由 Companion 本地通道执行。"]),null)]),null),__h("view",{class:"footer-note"},__fl(["动作、表情、人脸与移动均由 Companion 本地通道执行；画面失败时如实提示，不伪造。"]),null)]))]),__fl([((__x[21](__d,{})) ? __h("view",{class:"loading-mask"},__fl([__h("view",{class:"loading-card"},__fl([(__s(__x[21](__d,{})) + "…")]),null)]),null) : null)])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (!device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.online ? '在线' : '离线');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.battery === null ? '电量未知' : device.battery + '%');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.charging ? ' · 充电中' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.online ? 'tag-jade' : 'tag-danger');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (frameError ? 'tag-copper' : 'tag-jade');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (frameError ? '重连中' : '画面');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (framePath);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (frameError || '正在连接机器人画面…');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (frameError || (frameUpdatedText ? '最近更新：' + frameUpdatedText : '等待画面'));}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (steps);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (step === item ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (turnSteps);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (turnStep === item.step ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.step);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.label);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (volume);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (voiceText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (screenText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (busy);}}}catch(err){return '';}}]
});
__page("pages/shows/index",{
cfg:{"navigationBarTitleText":"表演","usingComponents":{}},
css:".stage {\r\n  position: relative;\r\n  overflow: hidden;\r\n  border-radius: calc(var(--rpx) * 30);\r\n  padding: calc(var(--rpx) * 34) calc(var(--rpx) * 32) calc(var(--rpx) * 30);\r\n  color: #f4f0e6;\r\n  background:\r\n    radial-gradient(calc(var(--rpx) * 520) calc(var(--rpx) * 300) at 88% -10%, rgba(217, 176, 113, 0.28), rgba(217, 176, 113, 0) 62%),\r\n    linear-gradient(155deg, #101f1a 0%, #17332a 55%, #24503f 100%);\r\n  box-shadow: 0 calc(var(--rpx) * 20) calc(var(--rpx) * 50) rgba(18, 36, 31, 0.24);\r\n}\r\n.stage-top { display: flex; justify-content: space-between; align-items: flex-start; position: relative; z-index: 2; }\r\n.stage-eyebrow { font-size: calc(var(--rpx) * 19); letter-spacing: calc(var(--rpx) * 4); color: #b9a37d; }\r\n.stage-title { font-size: calc(var(--rpx) * 46); font-weight: 700; letter-spacing: calc(var(--rpx) * 2); margin-top: calc(var(--rpx) * 10); }\r\n.stage-sub { font-size: calc(var(--rpx) * 23); color: #a9bdb3; margin-top: calc(var(--rpx) * 8); letter-spacing: calc(var(--rpx) * 1); }\r\n.stage-badge {\r\n  height: calc(var(--rpx) * 48); padding: 0 calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 24); display: flex; align-items: center;\r\n  background: rgba(255, 255, 255, 0.12); color: #dce8e1; font-size: calc(var(--rpx) * 21);\r\n}\r\n.stage-meta {\r\n  position: relative; z-index: 2; margin-top: calc(var(--rpx) * 24); padding-top: calc(var(--rpx) * 18);\r\n  border-top: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.1); font-size: calc(var(--rpx) * 22); color: #b7c9c0;\r\n}\r\n.stage-orbs { position: absolute; inset: 0; z-index: 1; }\r\n.orb { position: absolute; border-radius: 50%; border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.22); }\r\n.orb.o1 { width: calc(var(--rpx) * 220); height: calc(var(--rpx) * 220); right: calc(var(--rpx) * -60); bottom: calc(var(--rpx) * -80); }\r\n.orb.o2 { width: calc(var(--rpx) * 140); height: calc(var(--rpx) * 140); right: calc(var(--rpx) * 90); bottom: calc(var(--rpx) * 12); border-color: rgba(255, 255, 255, 0.12); }\r\n.orb.o3 { width: calc(var(--rpx) * 60); height: calc(var(--rpx) * 60); right: calc(var(--rpx) * 40); top: calc(var(--rpx) * 40); background: rgba(217, 176, 113, 0.18); border: none; }\r\n\r\n.running-card { border-color: rgba(47, 107, 87, 0.25); }\r\n.running-title { font-size: calc(var(--rpx) * 30); font-weight: 650; }\r\n.running-sub { font-size: calc(var(--rpx) * 23); color: #6b7a73; margin-top: calc(var(--rpx) * 4); }\r\n.running-status {\r\n  height: calc(var(--rpx) * 48); padding: 0 calc(var(--rpx) * 16); border-radius: calc(var(--rpx) * 24); display: flex; align-items: center;\r\n  font-size: calc(var(--rpx) * 21); background: #e3efe9; color: #2f6b57;\r\n}\r\n.running-status.error, .running-status.partial { background: #f8e7e4; color: #a8423a; }\r\n.running-status.cancelled { background: #eef2ee; color: #6b7a73; }\r\n.progress { height: calc(var(--rpx) * 14); border-radius: calc(var(--rpx) * 7); background: #edf0ea; margin-top: calc(var(--rpx) * 22); overflow: hidden; }\r\n.progress-bar { height: 100%; border-radius: calc(var(--rpx) * 7); background: linear-gradient(90deg, #357a63, #a8732f); transition: width .4s; }\r\n.run-issues {\r\n  margin-top: calc(var(--rpx) * 14); padding: calc(var(--rpx) * 16) calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 16);\r\n  background: #fbf5f3; border: calc(var(--rpx) * 1) solid rgba(168, 66, 58, 0.12);\r\n}\r\n.run-issue-title { font-size: calc(var(--rpx) * 21); font-weight: 650; color: #8f352e; margin-bottom: calc(var(--rpx) * 8); }\r\n.run-issue-row { display: flex; align-items: flex-start; gap: calc(var(--rpx) * 14); padding: calc(var(--rpx) * 6) 0; }\r\n.run-issue-label { flex: 0 0 calc(var(--rpx) * 150); font-size: calc(var(--rpx) * 21); color: #6b5a56; }\r\n.run-issue-detail { flex: 1; font-size: calc(var(--rpx) * 21); line-height: 1.45; color: #8f352e; }\r\n\r\n.show-list { margin-top: calc(var(--rpx) * 20); }\r\n.market-entry {\r\n  display: flex; align-items: center; gap: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 20) calc(var(--rpx) * 22);\r\n  background: #ffffff; border-radius: calc(var(--rpx) * 22);\r\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06);\r\n  box-shadow: 0 calc(var(--rpx) * 8) calc(var(--rpx) * 24) rgba(18, 36, 31, 0.05);\r\n}\r\n.market-entry:active { background: #f6f8f4; }\r\n.market-entry-icon {\r\n  width: calc(var(--rpx) * 72); height: calc(var(--rpx) * 72); border-radius: calc(var(--rpx) * 20); flex: 0 0 calc(var(--rpx) * 72);\r\n  display: flex; align-items: center; justify-content: center;\r\n  background: linear-gradient(150deg, #c69350, #a8732f);\r\n}\r\n.market-entry-title { font-size: calc(var(--rpx) * 27); font-weight: 650; color: #17332a; }\r\n.market-entry-sub { font-size: calc(var(--rpx) * 20); color: #8a958f; margin-top: calc(var(--rpx) * 3); }\r\n.scope-tabs {\r\n  display: flex; gap: calc(var(--rpx) * 10); padding: calc(var(--rpx) * 8); border-radius: calc(var(--rpx) * 20);\r\n  background: #e9ebe5;\r\n}\r\n.scope-tab {\r\n  flex: 1; height: calc(var(--rpx) * 66); border-radius: calc(var(--rpx) * 15); display: flex; align-items: center; justify-content: center;\r\n  font-size: calc(var(--rpx) * 24); color: #5d6b63;\r\n}\r\n.scope-tab.active {\r\n  background: #ffffff; color: #17332a; font-weight: 650;\r\n  box-shadow: 0 calc(var(--rpx) * 2) calc(var(--rpx) * 8) rgba(18, 36, 31, 0.08);\r\n}\r\n.show-dl {\r\n  display: flex; align-items: center; gap: calc(var(--rpx) * 4); height: calc(var(--rpx) * 46); padding: 0 calc(var(--rpx) * 14);\r\n  border-radius: calc(var(--rpx) * 23); background: #f1f3ef; color: #5d6b63; font-size: calc(var(--rpx) * 20); flex: 0 0 auto;\r\n}\r\n.show-dl.on { background: #e3efe9; color: #2f6b57; }\r\n.show-right { display: flex; align-items: center; }\r\n.show-fav { font-size: calc(var(--rpx) * 36); line-height: 1; color: #b9ab93; padding: 0 calc(var(--rpx) * 10); }\r\n.show-fav.on { color: #c9a45c; }\r\n.show-dl:active { opacity: 0.7; }\r\n.dl-ico { width: calc(var(--rpx) * 24); height: calc(var(--rpx) * 24); }\r\n.show-card {\r\n  display: flex; gap: calc(var(--rpx) * 22); padding: calc(var(--rpx) * 22); margin-bottom: calc(var(--rpx) * 20);\r\n  background: #ffffff; border-radius: calc(var(--rpx) * 24); border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06);\r\n  box-shadow: 0 calc(var(--rpx) * 2) calc(var(--rpx) * 6) rgba(18, 36, 31, 0.03), 0 calc(var(--rpx) * 16) calc(var(--rpx) * 36) rgba(18, 36, 31, 0.05);\r\n}\r\n.show-cover {\r\n  position: relative; width: calc(var(--rpx) * 156); height: calc(var(--rpx) * 156); border-radius: calc(var(--rpx) * 22); flex: 0 0 calc(var(--rpx) * 156);\r\n  display: flex; align-items: center; justify-content: center; overflow: hidden;\r\n}\r\n.cover-jade { background: linear-gradient(150deg, #2f6b57, #12241f); }\r\n.cover-copper { background: linear-gradient(150deg, #c69350, #7a5322); }\r\n.cover-ink { background: linear-gradient(150deg, #2c4a40, #101f1a); }\r\n.cover-sand { background: linear-gradient(150deg, #d9c9a6, #a8732f); }\r\n.show-ico { width: calc(var(--rpx) * 64); height: calc(var(--rpx) * 64); }\r\n.btn-ico { width: calc(var(--rpx) * 28); height: calc(var(--rpx) * 28); margin-right: calc(var(--rpx) * 6); }\r\n.show-duration {\r\n  position: absolute; right: calc(var(--rpx) * 10); bottom: calc(var(--rpx) * 10); padding: calc(var(--rpx) * 2) calc(var(--rpx) * 10); border-radius: calc(var(--rpx) * 10);\r\n  background: rgba(0, 0, 0, 0.35); color: #fff; font-size: calc(var(--rpx) * 18); letter-spacing: calc(var(--rpx) * 1);\r\n}\r\n.show-body { flex: 1; min-width: 0; }\r\n.show-name { font-size: calc(var(--rpx) * 29); font-weight: 650; }\r\n.show-sub { font-size: calc(var(--rpx) * 22); color: #6b7a73; margin-top: calc(var(--rpx) * 4); }\r\n.show-tags { display: flex; flex-wrap: wrap; gap: calc(var(--rpx) * 8); margin-top: calc(var(--rpx) * 12); }\r\n.mini-tag {\r\n  font-size: calc(var(--rpx) * 19); color: #4d5d55; background: #f1f3ef;\r\n  padding: calc(var(--rpx) * 3) calc(var(--rpx) * 12); border-radius: calc(var(--rpx) * 10);\r\n}\r\n.mini-tag.ok { color: #2f6b57; background: #e3efe9; }\r\n.mini-tag.warn { color: #a8732f; background: #f6ecdc; }\r\n.show-reason { font-size: calc(var(--rpx) * 20); color: #a8732f; margin-top: calc(var(--rpx) * 10); }\r\n.show-actions { display: flex; gap: calc(var(--rpx) * 12); justify-content: flex-end; margin-top: calc(var(--rpx) * 14); }\r\n\r\n.modal-mask {\r\n  position: fixed; inset: 0; z-index: 60; background: rgba(18, 36, 31, 0.48);\r\n  display: flex; align-items: flex-end; justify-content: center;\r\n}\r\n.preview-card {\r\n  width: 100%; max-height: 80vh; background: #f4f0e6; border-radius: calc(var(--rpx) * 30) calc(var(--rpx) * 30) 0 0;\r\n  padding: calc(var(--rpx) * 30) calc(var(--rpx) * 30) calc(calc(var(--rpx) * 30) + env(safe-area-inset-bottom)); box-sizing: border-box;\r\n}\r\n.preview-head { display: flex; justify-content: space-between; align-items: flex-start; }\r\n.preview-eyebrow { font-size: calc(var(--rpx) * 19); color: #8a5f27; letter-spacing: calc(var(--rpx) * 3); }\r\n.preview-title { font-size: calc(var(--rpx) * 36); font-weight: 700; margin-top: calc(var(--rpx) * 6); }\r\n.preview-note { font-size: calc(var(--rpx) * 22); color: #6b7a73; margin: calc(var(--rpx) * 14) 0 calc(var(--rpx) * 16); }\r\n.preview-list { max-height: 46vh; background: #ffffff; border-radius: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 8) calc(var(--rpx) * 22); box-sizing: border-box; }\r\n.preview-item { display: flex; align-items: center; gap: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 18) 0; border-bottom: calc(var(--rpx) * 1) solid #edf0ea; }\r\n.preview-item:last-child { border-bottom: none; }\r\n.preview-at { width: calc(var(--rpx) * 76); font-size: calc(var(--rpx) * 21); color: #8fa096; font-family: \"SF Mono\", Menlo, monospace; }\r\n.preview-dot { width: calc(var(--rpx) * 14); height: calc(var(--rpx) * 14); border-radius: 50%; background: #2f6b57; flex: 0 0 calc(var(--rpx) * 14); }\r\n.preview-dot.say { background: #2f6b57; }\r\n.preview-dot.action { background: #a8732f; }\r\n.preview-dot.audio { background: #4a6fa5; }\r\n.preview-dot.expression { background: #b8843f; }\r\n.preview-dot.screen { background: #6b7a73; }\r\n.preview-label { font-size: calc(var(--rpx) * 26); color: #24483c; font-weight: 560; }\r\n.preview-type { font-size: calc(var(--rpx) * 19); color: #98a39d; margin-top: calc(var(--rpx) * 2); }\r\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__h("view",{class:"stage"},__fl([__h("view",{class:"stage-top"},__fl([__h("view",{},__fl([__h("view",{class:"stage-eyebrow"},__fl(["YUNBANZHANG · STAGE"]),null),__h("view",{class:"stage-title"},__fl(["云班长舞台"]),null),__h("view",{class:"stage-sub"},__fl(["音乐 · 军体拳 · 问候 · 节日祝福"]),null)]),null),__fl([((__x[0](__d,{})) ? __h("view",{class:"stage-badge"},__fl([(__s(__x[1](__d,{})))]),null) : null)])]),null),__fl([((__x[0](__d,{})) ? __h("view",{class:"stage-meta"},__fl([("\r\n      " + __s(__x[2](__d,{})) + " · " + __s(__x[3](__d,{})) + __s(__x[4](__d,{})) + "\r\n    ")]),null) : null)]),__h("view",{class:"stage-orbs"},__fl([__h("view",{class:"orb o1"},__fl([]),null),__h("view",{class:"orb o2"},__fl([]),null),__h("view",{class:"orb o3"},__fl([]),null)]),null)]),null),__fl([((__x[5](__d,{})) ? __h("view",{class:"card mt-24"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["演"]),null),__h("view",{class:"empty-title"},__fl(["正在布置舞台…"]),null)]),null)]),null) : ((__x[6](__d,{})) ? __fl([__h("view",{class:"card mt-24"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["＋"]),null),__h("view",{class:"empty-title"},__fl(["还没有绑定机器人"]),null),__h("view",{class:"empty-sub"},__fl(["绑定后即可让云班长表演节目"]),null)]),null),__h("button",{class:"btn btn-primary btn-block","onTap":"goBind"},__fl(["去绑定"]),null)]),null)]) : __fl([__fl([((__x[7](__d,{})) ? __h("view",{class:"card running-card mt-24"},__fl([__h("view",{class:"between"},__fl([__h("view",{},__fl([__h("view",{class:"running-title"},__fl([(__s(__x[8](__d,{})))]),null),__h("view",{class:"running-sub"},__fl([(__s(__x[9](__d,{})))]),null)]),null),__h("view",{class:"running-status " + __s(__x[10](__d,{}))},__fl([(__s(__x[11](__d,{})))]),null)]),null),__h("view",{class:"progress"},__fl([__h("view",{class:"progress-bar",style:"width: " + __s(__x[12](__d,{})) + "%"},__fl([]),null)]),null),__h("view",{class:"between mt-12"},__fl([__h("view",{class:"tiny muted"},__fl([("进度 " + __s(__x[12](__d,{})) + "% · " + __s(__x[13](__d,{})))]),null),__fl([((__x[14](__d,{})) ? __h("button",{class:"btn btn-danger btn-sm",loading:__x[15](__d,{}),"onTap":"stop"},__fl(["停止演出"]),null) : __h("button",{class:"btn btn-ghost btn-sm","onTap":"dismissRun"},__fl(["收起"]),null))])]),null),__fl([((__x[16](__d,{})) ? __h("view",{class:"banner danger mt-12"},__fl([(__s(__x[16](__d,{})))]),null) : null)]),__fl([((__x[17](__d,{})) ? __h("view",{class:"run-issues"},__fl([__h("view",{class:"run-issue-title"},__fl(["未完成环节"]),null),__each(__x[18](__d,{}),function(item,index,__s1){return __h("view",{class:"run-issue-row"},__fl([__h("view",{class:"run-issue-label"},__fl([(__s(__x[19](__d,__s1)))]),null),__h("view",{class:"run-issue-detail"},__fl([(__s(__x[20](__d,__s1)))]),null)]),String(item["key"]));},function(item,index,__s1){return String(item["key"]);},{},"item","index")]),null) : null)])]),null) : null)]),__h("view",{class:"market-entry mt-24","onTap":"goMarket"},__fl([__h("view",{class:"market-entry-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/gift-white.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"market-entry-title"},__fl(["内容市场"]),null),__h("view",{class:"market-entry-sub"},__fl([(__s(__x[21](__d,{})))]),null)]),null),__h("view",{class:"tag " + __s(__x[22](__d,{}))},__fl([(__s(__x[23](__d,{})) + " ›")]),null)]),null),__h("view",{class:"scope-tabs mt-24"},__fl([__h("view",{id:"scope-all",class:"scope-tab " + __s(__x[24](__d,{})),"data-scope":"all","onTap":"switchScope"},__fl([("节目库 " + __s(__x[25](__d,{})))]),null),__h("view",{id:"scope-downloaded",class:"scope-tab " + __s(__x[26](__d,{})),"data-scope":"downloaded","onTap":"switchScope"},__fl([("我的下载 " + __s(__x[27](__d,{})))]),null)]),null),__h("scroll-view",{scrollX:true,class:"chip-scroll mt-16"},__fl([__h("view",{class:"chip " + __s(__x[28](__d,{})),"data-cat":"","onTap":"pickCat"},__fl(["全部"]),null),__each(__x[29](__d,{}),function(item,index,__s2){return __h("view",{class:"chip " + __s(__x[30](__d,__s2)),"data-cat":__x[31](__d,__s2),"onTap":"pickCat"},__fl([(__s(__x[31](__d,__s2)))]),String(item));},function(item,index,__s2){return String(item);},{},"item","index")]),null),__fl([((__x[32](__d,{})) ? __h("view",{class:"card mt-16"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["下"]),null),__h("view",{class:"empty-title"},__fl([(__s(__x[33](__d,{})))]),null),__h("view",{class:"empty-sub"},__fl([(__s(__x[34](__d,{})))]),null),__fl([((__x[35](__d,{})) ? __h("button",{class:"btn btn-ghost btn-sm mt-16","data-scope":"all","onTap":"switchScope"},__fl(["去节目库"]),null) : null)])]),null)]),null) : null)]),__h("view",{class:"show-list"},__fl([__each(__x[36](__d,{}),function(item,index,__s3){return __h("view",{class:"show-card"},__fl([__h("view",{class:"show-cover cover-" + __s(__x[37](__d,__s3))},__fl([__h("image",{class:"show-ico",src:"assets/icons/" + __s(__x[38](__d,__s3)) + "-white.png"},__fl([]),null),__h("view",{class:"show-duration"},__fl([(__s(__x[39](__d,__s3)))]),null)]),null),__h("view",{class:"show-body"},__fl([__h("view",{class:"between"},__fl([__h("view",{class:"show-name"},__fl([(__s(__x[40](__d,__s3)))]),null),__h("view",{class:"show-right"},__fl([__h("view",{class:"show-fav " + __s(__x[41](__d,__s3)),"onTap":"toggleFavorite",stop:true,"data-item":__x[31](__d,__s3)},__fl([(__s(__x[42](__d,__s3)))]),null),__h("view",{id:"dl-" + __s(__x[43](__d,__s3)),class:"show-dl " + __s(__x[44](__d,__s3)),"onTap":"toggleDownload",stop:true,"data-item":__x[31](__d,__s3)},__fl([__h("image",{class:"dl-ico",src:"assets/icons/" + __s(__x[45](__d,__s3)) + ".png"},__fl([]),null),("\r\n                " + __s(__x[46](__d,__s3)) + "\r\n              ")]),null)]),null)]),null),__h("view",{class:"show-sub"},__fl([(__s(__x[47](__d,__s3)))]),null),__h("view",{class:"show-tags"},__fl([__h("text",{class:"mini-tag " + __s(__x[48](__d,__s3))},__fl([(__s(__x[49](__d,__s3)))]),null),__h("text",{class:"mini-tag"},__fl([(__s(__x[50](__d,__s3)))]),null),__h("text",{class:"mini-tag"},__fl([(__s(__x[51](__d,__s3)))]),null),__h("text",{class:"mini-tag"},__fl([("≥" + __s(__x[52](__d,__s3)) + "%")]),null)]),null),__fl([((__x[53](__d,__s3)) ? __h("view",{class:"show-reason"},__fl([(__s(__x[54](__d,__s3)))]),null) : null)]),__h("view",{class:"show-actions"},__fl([__h("button",{class:"btn btn-ghost btn-sm","data-item":__x[31](__d,__s3),"onTap":"previewProgram"},__fl([__h("image",{class:"btn-ico",src:"assets/icons/eye-jade.png"},__fl([]),null),"预览"]),null),__h("button",{class:"btn btn-primary btn-sm","data-item":__x[31](__d,__s3),loading:__x[55](__d,__s3),"onTap":"startProgram"},__fl([__h("image",{class:"btn-ico",src:"assets/icons/play-white.png"},__fl([]),null),"开演"]),null)]),null)]),null)]),String(item["id"]));},function(item,index,__s3){return String(item["id"]);},{},"item","index")]),null),__h("view",{class:"footer-note"},__fl(["下载会把节目固定到“我的下载”，即使节目库调整也还能开演；演出前请确认空间与电量。"]),null)])))]),__fl([((__x[56](__d,{})) ? __h("view",{class:"modal-mask","onTap":"closePreview"},__fl([__h("view",{class:"preview-card","onTap":"noop",stop:true},__fl([__h("view",{class:"preview-head"},__fl([__h("view",{},__fl([__h("view",{class:"preview-eyebrow"},__fl(["节目预览"]),null),__h("view",{class:"preview-title"},__fl([(__s(__x[57](__d,{})))]),null)]),null),__h("view",{class:"tag","onTap":"closePreview"},__fl(["关闭"]),null)]),null),__h("view",{class:"preview-note"},__fl(["预览只展示节目流程，不会让机器人执行动作。"]),null),__h("scroll-view",{scrollY:true,class:"preview-list"},__fl([__each(__x[58](__d,{}),function(item,index,__s4){return __h("view",{class:"preview-item"},__fl([__h("view",{class:"preview-at"},__fl([(__s(__x[59](__d,__s4)))]),null),__h("view",{class:"preview-dot " + __s(__x[60](__d,__s4))},__fl([]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"preview-label"},__fl([(__s(__x[19](__d,__s4)))]),null),__h("view",{class:"preview-type"},__fl([(__s(__x[60](__d,__s4)))]),null)]),null)]),String(item["key"]));},function(item,index,__s4){return String(item["key"]);},{},"item","index")]),null),__h("button",{class:"btn btn-ghost btn-block mt-16","onTap":"closePreview"},__fl(["我知道了"]),null)]),null)]),null) : null)])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.online ? '在线' : '离线');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.battery === null ? '电量未知' : device.battery + '%');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.charging ? ' · 充电中' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (run);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (run.status === 'running' ? '正在演出' : run.statusText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (run.currentLabel || '准备中');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (run.status);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (run.statusText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (run.progress);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (run.elapsedText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (run.status === 'running');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (stopping);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (run.notice || run.error);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (run.failedSteps.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (run.failedSteps);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.label);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.detail);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (marketSub);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (marketUnclaimed ? 'tag-copper' : 'tag-jade');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (marketUnclaimed ? '去领取' : '查看');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (scope === 'all' ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (programs.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (scope === 'downloaded' ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (downloadedCount);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!activeCat ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (categories);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeCat === item ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!visible.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (scope === 'downloaded' ? '还没有下载节目' : '这个分类暂时没有节目');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (scope === 'downloaded' ? '在节目库点“下载”，喜欢的节目就会固定在这里，节目库调整也不影响。' : '换个分类看看，或回到节目库。');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (scope === 'downloaded');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (visible);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.cover);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.icon);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.durationText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.fav ? 'on' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.fav ? '★' : '☆');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.code);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.downloaded ? 'on' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.downloaded ? 'circle-check-jade' : 'arrow-down-ink');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.downloaded ? '已下载' : (downloadingCode === item.code ? '处理中' : '下载'));}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.subtitle);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.eligible ? 'ok' : 'warn');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.eligible ? '可开演' : '需充电');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.audienceText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.needSpace ? '需空间' : '纯语音');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.minBattery);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!item.eligible);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.reason);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (starting);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (previewVisible);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (preview.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (preview.trace);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.atText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.type);}}}catch(err){return '';}}]
});
__page("pages/market/index",{
cfg:{"navigationBarTitleText":"内容市场","enablePullDownRefresh":true,"backgroundTextStyle":"dark","usingComponents":{}},
css:".market-page { padding-bottom: calc(var(--rpx) * 40); }\n.market-hero {\n  position: relative; overflow: hidden; border-radius: calc(var(--rpx) * 32);\n  padding: calc(var(--rpx) * 34) calc(var(--rpx) * 32) calc(var(--rpx) * 28); color: #f4f0e6;\n  background:\n    radial-gradient(calc(var(--rpx) * 460) calc(var(--rpx) * 260) at 92% -10%, rgba(217, 176, 113, 0.28), rgba(217, 176, 113, 0) 62%),\n    linear-gradient(155deg, #101f1a 0%, #17332a 56%, #285541 100%);\n  box-shadow: 0 calc(var(--rpx) * 20) calc(var(--rpx) * 50) rgba(18, 36, 31, 0.24);\n}\n.market-orb { position: absolute; border-radius: 50%; pointer-events: none; }\n.market-orb-a { width: calc(var(--rpx) * 230); height: calc(var(--rpx) * 230); right: calc(var(--rpx) * -80); bottom: calc(var(--rpx) * -110); border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.24); }\n.market-orb-b { width: calc(var(--rpx) * 110); height: calc(var(--rpx) * 110); right: calc(var(--rpx) * 90); bottom: calc(var(--rpx) * 16); border: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.12); }\n.market-top { position: relative; z-index: 2; display: flex; align-items: flex-start; gap: calc(var(--rpx) * 20); }\n.market-eyebrow { font-size: calc(var(--rpx) * 19); letter-spacing: calc(var(--rpx) * 4); color: #c69350; font-weight: 700; }\n.market-title { font-size: calc(var(--rpx) * 46); font-weight: 800; letter-spacing: calc(var(--rpx) * 2); margin-top: calc(var(--rpx) * 10); }\n.market-sub { font-size: calc(var(--rpx) * 23); line-height: 1.65; color: #b7c9c0; margin-top: calc(var(--rpx) * 10); }\n.market-hero-icon {\n  width: calc(var(--rpx) * 92); height: calc(var(--rpx) * 92); border-radius: calc(var(--rpx) * 26); flex: 0 0 calc(var(--rpx) * 92);\n  background: rgba(255, 255, 255, 0.12); display: flex; align-items: center; justify-content: center;\n}\n.market-device {\n  position: relative; z-index: 2; display: flex; align-items: center; gap: calc(var(--rpx) * 10);\n  margin-top: calc(var(--rpx) * 24); padding: calc(var(--rpx) * 14) calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 16);\n  background: rgba(255, 255, 255, 0.08); font-size: calc(var(--rpx) * 22); color: #e8e0cf;\n}\n.market-device-meta { font-size: calc(var(--rpx) * 20); color: #a7bbb0; }\n.market-switch { margin-left: auto; font-size: calc(var(--rpx) * 21); color: #e2c796; }\n\n.market-summary { display: flex; align-items: center; gap: calc(var(--rpx) * 8); padding: calc(var(--rpx) * 20) calc(var(--rpx) * 16); }\n.summary-stat { flex: 1; text-align: center; border-right: calc(var(--rpx) * 1) solid #edf0ea; }\n.summary-stat:nth-child(3) { border-right: none; }\n.summary-value { font-size: calc(var(--rpx) * 34); font-weight: 750; color: #24483c; line-height: 1.2; }\n.summary-label { font-size: calc(var(--rpx) * 19); color: #8a9a92; margin-top: calc(var(--rpx) * 2); }\n.summary-refresh {\n  flex: 0 0 auto; display: flex; align-items: center; gap: calc(var(--rpx) * 4);\n  padding: 0 calc(var(--rpx) * 8) 0 calc(var(--rpx) * 16); font-size: calc(var(--rpx) * 21); color: #2f6b57;\n}\n\n.scope-tabs {\n  display: flex; gap: calc(var(--rpx) * 8); padding: calc(var(--rpx) * 8); border-radius: calc(var(--rpx) * 20); background: #e9ebe5;\n}\n.scope-tab {\n  flex: 1; height: calc(var(--rpx) * 64); border-radius: calc(var(--rpx) * 15);\n  display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 22); color: #5d6b63;\n}\n.scope-tab.active {\n  background: #ffffff; color: #17332a; font-weight: 650;\n  box-shadow: 0 calc(var(--rpx) * 2) calc(var(--rpx) * 8) rgba(18, 36, 31, 0.08);\n}\n\n.pkg-list { margin-top: calc(var(--rpx) * 18); }\n.pkg-card {\n  display: flex; gap: calc(var(--rpx) * 22); padding: calc(var(--rpx) * 22); margin-bottom: calc(var(--rpx) * 18);\n  background: #ffffff; border-radius: calc(var(--rpx) * 24);\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06);\n  box-shadow: 0 calc(var(--rpx) * 2) calc(var(--rpx) * 6) rgba(18, 36, 31, 0.03), 0 calc(var(--rpx) * 14) calc(var(--rpx) * 32) rgba(18, 36, 31, 0.045);\n}\n.pkg-card:active { background: #f6f8f4; }\n.pkg-cover {\n  position: relative; flex: 0 0 calc(var(--rpx) * 150); width: calc(var(--rpx) * 150); height: calc(var(--rpx) * 168); border-radius: calc(var(--rpx) * 20);\n  display: flex; align-items: center; justify-content: center; overflow: hidden;\n}\n.cover-jade { background: linear-gradient(150deg, #2f6b57, #12241f); }\n.cover-ink { background: linear-gradient(150deg, #2c4a40, #101f1a); }\n.cover-copper { background: linear-gradient(150deg, #c69350, #7a5322); }\n.cover-sand { background: linear-gradient(150deg, #d9c9a6, #a8732f); }\n.pkg-ico { width: calc(var(--rpx) * 56); height: calc(var(--rpx) * 56); }\n.pkg-count {\n  position: absolute; right: calc(var(--rpx) * 10); bottom: calc(var(--rpx) * 10);\n  font-size: calc(var(--rpx) * 18); color: #fff; background: rgba(0, 0, 0, 0.32);\n  padding: calc(var(--rpx) * 2) calc(var(--rpx) * 10); border-radius: calc(var(--rpx) * 10);\n}\n.pkg-body { flex: 1; min-width: 0; display: flex; flex-direction: column; }\n.pkg-head { display: flex; align-items: flex-start; justify-content: space-between; gap: calc(var(--rpx) * 10); }\n.pkg-title { font-size: calc(var(--rpx) * 28); font-weight: 700; line-height: 1.35; color: #17332a; }\n.pkg-sub { font-size: calc(var(--rpx) * 21); color: #6b7a73; margin-top: calc(var(--rpx) * 4); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.pkg-meta { font-size: calc(var(--rpx) * 20); color: #8a9a92; margin-top: calc(var(--rpx) * 6); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.pkg-foot { display: flex; align-items: center; gap: calc(var(--rpx) * 10); margin-top: auto; padding-top: calc(var(--rpx) * 12); }\n.pkg-free { font-size: calc(var(--rpx) * 20); color: #2f6b57; background: #e3efe9; padding: calc(var(--rpx) * 2) calc(var(--rpx) * 10); border-radius: calc(var(--rpx) * 8); flex: 0 0 auto; }\n.pkg-items { font-size: calc(var(--rpx) * 19); color: #9aa69f; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.pkg-open { font-size: calc(var(--rpx) * 20); color: #8a5f27; flex: 0 0 auto; }\n.market-note {\n  margin: calc(var(--rpx) * 24) calc(var(--rpx) * 8) 0; font-size: calc(var(--rpx) * 21); line-height: 1.7;\n  color: #8a958f; text-align: center;\n}\n\n.modal-mask {\n  position: fixed; inset: 0; z-index: 70; background: rgba(18, 36, 31, 0.5);\n  display: flex; align-items: flex-end; justify-content: center;\n}\n.detail-sheet {\n  width: 100%; max-height: 88vh; box-sizing: border-box;\n  background: #f4f0e6; border-radius: calc(var(--rpx) * 32) calc(var(--rpx) * 32) 0 0;\n  padding: calc(var(--rpx) * 28) calc(var(--rpx) * 28) calc(calc(var(--rpx) * 20) + env(safe-area-inset-bottom));\n  display: flex; flex-direction: column;\n}\n.detail-head { display: flex; align-items: center; gap: calc(var(--rpx) * 16); flex: 0 0 auto; }\n.detail-cover {\n  width: calc(var(--rpx) * 78); height: calc(var(--rpx) * 78); border-radius: calc(var(--rpx) * 20); flex: 0 0 calc(var(--rpx) * 78);\n  display: flex; align-items: center; justify-content: center;\n}\n.detail-title { font-size: calc(var(--rpx) * 32); font-weight: 750; color: #17332a; line-height: 1.3; }\n.detail-sub { font-size: calc(var(--rpx) * 20); color: #7c8b83; margin-top: calc(var(--rpx) * 3); }\n.detail-close { flex: 0 0 auto; font-size: calc(var(--rpx) * 22); color: #6b7a73; padding: calc(var(--rpx) * 8) calc(var(--rpx) * 10); }\n.detail-scroll { height: 54vh; margin-top: calc(var(--rpx) * 18); }\n.detail-tags { display: flex; flex-wrap: wrap; gap: calc(var(--rpx) * 8); }\n.detail-desc { font-size: calc(var(--rpx) * 24); line-height: 1.7; color: #4d5d55; margin-top: calc(var(--rpx) * 16); }\n.detail-section-title { font-size: calc(var(--rpx) * 23); font-weight: 700; color: #17332a; margin: calc(var(--rpx) * 24) 0 calc(var(--rpx) * 10); }\n.license-card { background: #ffffff; border-radius: calc(var(--rpx) * 18); padding: calc(var(--rpx) * 8) calc(var(--rpx) * 20); border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06); }\n.license-row { display: flex; align-items: flex-start; justify-content: space-between; gap: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 14) 0; border-bottom: calc(var(--rpx) * 1) solid #f0f2ed; font-size: calc(var(--rpx) * 22); color: #6b7a73; }\n.license-row:last-child { border-bottom: none; }\n.license-row text:last-child { color: #33463d; text-align: right; max-width: 70%; }\n.item-list { background: #ffffff; border-radius: calc(var(--rpx) * 18); padding: calc(var(--rpx) * 4) calc(var(--rpx) * 20); border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06); }\n.item-row { display: flex; align-items: center; gap: calc(var(--rpx) * 14); padding: calc(var(--rpx) * 16) 0; border-bottom: calc(var(--rpx) * 1) solid #f0f2ed; }\n.item-row:last-child { border-bottom: none; }\n.item-icon { width: calc(var(--rpx) * 52); height: calc(var(--rpx) * 52); border-radius: calc(var(--rpx) * 14); background: #e3efe9; display: flex; align-items: center; justify-content: center; flex: 0 0 calc(var(--rpx) * 52); }\n.item-icon.copper { background: #f5ead8; }\n.item-name { font-size: calc(var(--rpx) * 24); font-weight: 600; color: #24483c; }\n.item-sub { font-size: calc(var(--rpx) * 20); color: #8a9a92; margin-top: calc(var(--rpx) * 2); }\n.license-note { margin-top: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 16) calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 14); background: #f7f3e9; color: #7a6242; font-size: calc(var(--rpx) * 21); line-height: 1.6; }\n.payment-note { margin: calc(var(--rpx) * 18) 0 calc(var(--rpx) * 8); text-align: center; font-size: calc(var(--rpx) * 20); color: #98a39d; }\n.detail-actions { flex: 0 0 auto; padding-top: calc(var(--rpx) * 16); border-top: calc(var(--rpx) * 1) solid #e5e8e0; }\n.detail-actions-row { display: flex; gap: calc(var(--rpx) * 12); }\n.detail-actions-row .btn { flex: 1; }\n.detail-disabled, .detail-readonly {\n  text-align: center; padding: calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 16);\n  font-size: calc(var(--rpx) * 22); line-height: 1.5;\n}\n.detail-disabled { background: #f8e7e4; color: #a8423a; }\n.detail-readonly { background: #f1f3ef; color: #6b7a73; }\n",
render:function(__d){return __fl([__h("view",{class:"page market-page"},__fl([__h("view",{class:"market-hero"},__fl([__h("view",{class:"market-orb market-orb-a"},__fl([]),null),__h("view",{class:"market-orb market-orb-b"},__fl([]),null),__h("view",{class:"market-top"},__fl([__h("view",{class:"flex1"},__fl([__h("view",{class:"market-eyebrow"},__fl(["CONTENT MARKET"]),null),__h("view",{class:"market-title"},__fl(["内容市场"]),null),__h("view",{class:"market-sub"},__fl(["授权节目与音频，领取后在“表演”页使用。当前为免费授权内容，支付未接入。"]),null)]),null),__h("view",{class:"market-hero-icon"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/gift-white.png"},__fl([]),null)]),null)]),null),__fl([((__x[0](__d,{})) ? __h("view",{class:"market-device"},__fl([__h("view",{class:"dot " + __s(__x[1](__d,{}))},__fl([]),null),__h("text",{},__fl([(__s(__x[2](__d,{})))]),null),__h("text",{class:"market-device-meta"},__fl([(__s(__x[3](__d,{})) + " · " + __s(__x[4](__d,{})))]),null),__fl([((__x[5](__d,{})) ? __h("text",{class:"market-switch","onTap":"chooseDevice",stop:true},__fl(["切换"]),null) : null)])]),null) : null)])]),null),__fl([((__x[6](__d,{})) ? __h("view",{class:"card mt-20"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["市"]),null),__h("view",{class:"empty-title"},__fl(["正在读取内容市场…"]),null)]),null)]),null) : ((__x[7](__d,{})) ? __h("view",{class:"card mt-20"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/gift-white.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有绑定设备"]),null),__h("view",{class:"empty-sub"},__fl(["绑定后即可查看本站已授权的内容包"]),null),__h("button",{class:"btn btn-primary btn-block mt-16","onTap":"goBind"},__fl(["去绑定"]),null)]),null)]),null) : __fl([__h("view",{class:"market-summary card"},__fl([__h("view",{class:"summary-stat"},__fl([__h("view",{class:"summary-value"},__fl([(__s(__x[8](__d,{})))]),null),__h("view",{class:"summary-label"},__fl(["内容包"]),null)]),null),__h("view",{class:"summary-stat"},__fl([__h("view",{class:"summary-value"},__fl([(__s(__x[9](__d,{})))]),null),__h("view",{class:"summary-label"},__fl(["可领取"]),null)]),null),__h("view",{class:"summary-stat"},__fl([__h("view",{class:"summary-value"},__fl([(__s(__x[10](__d,{})))]),null),__h("view",{class:"summary-label"},__fl(["已领取"]),null)]),null),__h("view",{class:"summary-refresh","onTap":"refresh"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/refresh-cw-jade.png"},__fl([]),null),"刷新"]),null)]),null),__h("view",{class:"scope-tabs mt-16"},__fl([__h("view",{id:"mkt-scope-all",class:"scope-tab " + __s(__x[11](__d,{})),"data-scope":"all","onTap":"pickScope"},__fl([("全部 " + __s(__x[8](__d,{})))]),null),__h("view",{id:"mkt-scope-unclaimed",class:"scope-tab " + __s(__x[12](__d,{})),"data-scope":"unclaimed","onTap":"pickScope"},__fl([("可领取 " + __s(__x[9](__d,{})))]),null),__h("view",{id:"mkt-scope-claimed",class:"scope-tab " + __s(__x[13](__d,{})),"data-scope":"claimed","onTap":"pickScope"},__fl([("已领取 " + __s(__x[10](__d,{})))]),null)]),null),__h("view",{class:"pkg-list"},__fl([__each(__x[14](__d,{}),function(item,index,__s1){return __h("view",{id:"pkg-" + __s(__x[15](__d,__s1)),class:"pkg-card","data-item":__x[16](__d,__s1),"onTap":"openDetail"},__fl([__h("view",{class:"pkg-cover cover-" + __s(__x[17](__d,__s1))},__fl([__h("image",{class:"pkg-ico",src:"assets/icons/" + __s(__x[18](__d,__s1)) + "-white.png"},__fl([]),null),__h("view",{class:"pkg-count"},__fl([(__s(__x[19](__d,__s1)) + " 项")]),null)]),null),__h("view",{class:"pkg-body"},__fl([__h("view",{class:"pkg-head"},__fl([__h("view",{class:"pkg-title"},__fl([(__s(__x[20](__d,__s1)))]),null),__h("view",{class:"tag tag-" + __s(__x[21](__d,__s1))},__fl([(__s(__x[22](__d,__s1)))]),null)]),null),__h("view",{class:"pkg-sub"},__fl([(__s(__x[23](__d,__s1)))]),null),__h("view",{class:"pkg-meta"},__fl([(__s(__x[24](__d,__s1)))]),null),__h("view",{class:"pkg-meta"},__fl([(__s(__x[25](__d,__s1)) + " · " + __s(__x[26](__d,__s1)))]),null),__h("view",{class:"pkg-foot"},__fl([__h("text",{class:"pkg-free"},__fl(["免费"]),null),__h("text",{class:"pkg-items"},__fl([(__s(__x[27](__d,__s1)))]),null),__h("text",{class:"pkg-open"},__fl(["详情 ›"]),null)]),null)]),null)]),String(item["id"]));},function(item,index,__s1){return String(item["id"]);},{},"item","index")]),null),__fl([((__x[28](__d,{})) ? __h("view",{class:"card mt-16"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/drama-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl([(__s(__x[29](__d,{})))]),null),__h("view",{class:"empty-sub"},__fl([(__s(__x[30](__d,{})))]),null)]),null)]),null) : null)]),__h("view",{class:"market-note"},__fl(["内容包由服务站统一授权；当前为免费授权内容，支付未接入。内容包下架或授权到期后，节目会立即从表演页隐藏。"]),null)])))]),__fl([((__x[31](__d,{})) ? __h("view",{class:"modal-mask","onTap":"closeDetail"},__fl([__h("view",{class:"detail-sheet","onTap":"noop",stop:true},__fl([__h("view",{class:"detail-head"},__fl([__h("view",{class:"detail-cover cover-" + __s(__x[32](__d,{}))},__fl([__h("image",{class:"ico-md",src:"assets/icons/" + __s(__x[33](__d,{})) + "-white.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"detail-title"},__fl([(__s(__x[34](__d,{})))]),null),__h("view",{class:"detail-sub"},__fl([(__s(__x[35](__d,{})) + " · " + __s(__x[36](__d,{})) + " 项 · " + __s(__x[37](__d,{})))]),null)]),null),__h("view",{class:"detail-close","onTap":"closeDetail"},__fl(["关闭"]),null)]),null),__h("scroll-view",{scrollY:true,class:"detail-scroll",style:"height: 54vh;"},__fl([__h("view",{class:"detail-tags"},__fl([__h("view",{class:"tag tag-" + __s(__x[38](__d,{}))},__fl([(__s(__x[39](__d,{})))]),null),__h("view",{class:"tag"},__fl([(__s(__x[40](__d,{})))]),null),__h("view",{class:"tag tag-copper"},__fl(["免费"]),null)]),null),__h("view",{class:"detail-desc"},__fl([(__s(__x[41](__d,{})))]),null),__h("view",{class:"detail-section-title"},__fl(["授权信息"]),null),__h("view",{class:"license-card"},__fl([__h("view",{class:"license-row"},__fl([__h("text",{},__fl(["授权名称"]),null),__h("text",{},__fl([(__s(__x[40](__d,{})))]),null)]),null),__h("view",{class:"license-row"},__fl([__h("text",{},__fl(["授权到期"]),null),__h("text",{class:__x[42](__d,{})},__fl([(__s(__x[43](__d,{})))]),null)]),null),__h("view",{class:"license-row"},__fl([__h("text",{},__fl(["适用范围"]),null),__h("text",{},__fl([(__s(__x[37](__d,{})))]),null)]),null),__h("view",{class:"license-row"},__fl([__h("text",{},__fl(["费用"]),null),__h("text",{},__fl(["免费 · 支付未接入"]),null)]),null)]),null),__h("view",{class:"detail-section-title"},__fl(["内容条目"]),null),__h("view",{class:"item-list"},__fl([__each(__x[44](__d,{}),function(item,index,__s2){return __h("view",{class:"item-row"},__fl([__h("view",{class:"item-icon " + __s(__x[45](__d,__s2))},__fl([__h("image",{class:"ico-sm",src:"assets/icons/" + __s(__x[18](__d,__s2))},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"item-name"},__fl([(__s(__x[46](__d,__s2)))]),null),__h("view",{class:"item-sub"},__fl([(__s(__x[47](__d,__s2)) + __s(__x[48](__d,__s2)))]),null)]),null),__h("view",{class:"tag tag-jade"},__fl([(__s(__x[47](__d,__s2)))]),null)]),String(item["id"]));},function(item,index,__s2){return String(item["id"]);},{},"item","index")]),null),__fl([((__x[49](__d,{})) ? __h("view",{class:"license-note"},__fl([(__s(__x[49](__d,{})))]),null) : null)]),__h("view",{class:"payment-note"},__fl(["当前内容包为免费授权内容，支付/订单功能未接入。"]),null)]),null),__h("view",{class:"detail-actions"},__fl([__fl([((__x[50](__d,{})) ? __h("view",{class:"detail-disabled"},__fl(["授权已到期，请联系服务站续期"]),null) : ((__x[51](__d,{})) ? __h("view",{class:"detail-readonly"},__fl(["家庭/访客只读，领取需设备主人或服务站员工"]),null) : ((__x[52](__d,{})) ? __h("view",{class:"detail-actions-row"},__fl([__h("button",{class:"btn btn-ghost","onTap":"closeDetail"},__fl(["关闭"]),null),__h("button",{class:"btn btn-primary","onTap":"goShows"},__fl(["去表演页使用"]),null)]),null) : __h("button",{class:"btn btn-primary btn-block",loading:__x[53](__d,{}),"onTap":"claim"},__fl(["领取授权（免费）"]),null))))])]),null)]),null)]),null) : null)])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.online ? 'dot-on' : 'dot-off');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (orgLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (relationText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (devices.length > 1);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (allCount);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (unclaimedCount);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (claimedCount);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (scope === 'all' ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (scope === 'unclaimed' ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (scope === 'claimed' ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (visible);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.id);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.cover);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.icon);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.itemCount);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.title);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.statusTone);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.statusText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.subtitle || item.category);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.licenseName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.licenseText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.orgLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.itemNames);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!visible.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (scope === 'claimed' ? '还没有领取内容包' : scope === 'unclaimed' ? '当前没有可领取内容包' : '内容市场暂时为空');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (scope === 'claimed' ? '领取后，授权节目会出现在表演页' : '内容包由服务站统一授权，上架后会显示在这里');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (detailVisible && selected);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.cover);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.icon);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.title);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.category);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.itemCount);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.orgLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.statusTone);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.statusText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.licenseName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.description || selected.subtitle || '该内容包包含已授权的节目与音频。');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.expired ? 'danger-text' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.licenseText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.items);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.type === 'audio' ? 'copper' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.typeLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.durationText ? ' · ' + item.durationText : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.licenseNote);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.expired);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!canClaim && !selected.claimed);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selected.claimed);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (claiming);}}}catch(err){return '';}}]
});
__page("pages/ticket/index",{
cfg:{"navigationBarTitleText":"现场取号","usingComponents":{}},
css:".ticket-hero {\n  border-radius: calc(var(--rpx) * 28); padding: calc(var(--rpx) * 32);\n  color: #f4f0e6;\n  background: linear-gradient(155deg, #12241f 0%, #1c3a2f 60%, #24503f 100%);\n  box-shadow: 0 calc(var(--rpx) * 18) calc(var(--rpx) * 44) rgba(18, 36, 31, 0.22);\n}\n.ticket-eyebrow { font-size: calc(var(--rpx) * 19); letter-spacing: calc(var(--rpx) * 4); color: #b9a37d; }\n.ticket-title { font-size: calc(var(--rpx) * 44); font-weight: 700; margin-top: calc(var(--rpx) * 8); }\n.ticket-sub { font-size: calc(var(--rpx) * 22); color: #a9bdb3; margin-top: calc(var(--rpx) * 6); }\n.ticket-hero-icon {\n  width: calc(var(--rpx) * 88); height: calc(var(--rpx) * 88); border-radius: calc(var(--rpx) * 24); background: rgba(255,255,255,.12);\n  display: flex; align-items: center; justify-content: center;\n}\n.ticket-device { margin-top: calc(var(--rpx) * 22); padding-top: calc(var(--rpx) * 16); border-top: calc(var(--rpx) * 1) solid rgba(255,255,255,.1); font-size: calc(var(--rpx) * 21); color: #b7c9c0; }\n\n.ticket-card { border-color: rgba(47,107,87,.24); }\n.ticket-service { font-size: calc(var(--rpx) * 23); color: #6b7a73; }\n.ticket-status { height: calc(var(--rpx) * 46); padding: 0 calc(var(--rpx) * 16); border-radius: calc(var(--rpx) * 23); background: #e3efe9; color: #2f6b57; font-size: calc(var(--rpx) * 21); display: flex; align-items: center; }\n.ticket-status.called { background: #f5ead8; color: #8a5f27; }\n.ticket-status.done { background: #e3efe9; color: #2f6b57; }\n.ticket-status.missed, .ticket-status.cancelled { background: #f8e7e4; color: #a8423a; }\n.ticket-number {\n  font-size: calc(var(--rpx) * 96); font-weight: 800; letter-spacing: calc(var(--rpx) * 8); color: #24483c;\n  text-align: center; margin: calc(var(--rpx) * 18) 0 calc(var(--rpx) * 8); font-family: \"SF Mono\", Menlo, monospace;\n}\n.ticket-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: calc(var(--rpx) * 10); margin-top: calc(var(--rpx) * 12); padding-top: calc(var(--rpx) * 16); border-top: calc(var(--rpx) * 1) solid #edf0ea; }\n.ticket-stat { text-align: center; }\n.ticket-stat-value { font-size: calc(var(--rpx) * 34); font-weight: 700; color: #24483c; }\n.ticket-stat-label { font-size: calc(var(--rpx) * 20); color: #8fa096; }\n.ticket-call { margin-top: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 14); border-radius: calc(var(--rpx) * 14); background: #f5ead8; color: #8a5f27; text-align: center; font-size: calc(var(--rpx) * 24); font-weight: 600; }\n.ticket-hint { margin-top: calc(var(--rpx) * 14); text-align: center; font-size: calc(var(--rpx) * 21); color: #98a39d; }\n\n.type-card { background: #ffffff; border-radius: calc(var(--rpx) * 18); padding: calc(var(--rpx) * 16) calc(var(--rpx) * 8); text-align: center; border: calc(var(--rpx) * 1) solid rgba(18,36,31,.06); }\n.type-card.active { border-color: #2f6b57; background: #eef6f1; }\n.type-icon { width: calc(var(--rpx) * 56); height: calc(var(--rpx) * 56); border-radius: calc(var(--rpx) * 16); margin: 0 auto calc(var(--rpx) * 8); background: #e3efe9; display: flex; align-items: center; justify-content: center; }\n.type-label { font-size: calc(var(--rpx) * 21); color: #33463d; }\n\n.stars { text-align: center; margin: calc(var(--rpx) * 22) 0 calc(var(--rpx) * 8); }\n.star { font-size: calc(var(--rpx) * 56); color: #d9d9d9; margin: 0 calc(var(--rpx) * 8); }\n.star.on { color: #d9a441; }\n.review-tags { display: flex; flex-wrap: wrap; gap: calc(var(--rpx) * 10); justify-content: center; }\n.review-tag { padding: calc(var(--rpx) * 8) calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 24); background: #f2f3ef; color: #5d6b64; font-size: calc(var(--rpx) * 22); }\n.review-tag.on { background: #e3efe9; color: #2f6b57; }\n.small-empty { padding: calc(var(--rpx) * 36) calc(var(--rpx) * 20); }\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__h("view",{class:"ticket-hero"},__fl([__h("view",{class:"between"},__fl([__h("view",{},__fl([__h("view",{class:"ticket-eyebrow"},__fl(["SERVICE QUEUE"]),null),__h("view",{class:"ticket-title"},__fl(["现场取号"]),null),__h("view",{class:"ticket-sub"},__fl(["取号后可在手机上查看排队进度与叫号"]),null)]),null),__h("view",{class:"ticket-hero-icon"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/ticket-white.png"},__fl([]),null)]),null)]),null),__fl([((__x[0](__d,{})) ? __h("view",{class:"ticket-device"},__fl([(__s(__x[1](__d,{})) + " · " + __s(__x[2](__d,{})))]),null) : null)])]),null),__fl([((__x[3](__d,{})) ? __h("view",{class:"card mt-24"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-title"},__fl(["正在读取…"]),null)]),null)]),null) : ((__x[4](__d,{})) ? __h("view",{class:"card mt-24"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-xl",src:"assets/icons/ticket-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有绑定设备"]),null)]),null),__h("button",{class:"btn btn-primary btn-block","onTap":"goBind"},__fl(["去绑定"]),null)]),null) : __fl([__fl([((__x[5](__d,{})) ? __h("view",{class:"card mt-24 ticket-card"},__fl([__h("view",{class:"between"},__fl([__h("view",{class:"ticket-service"},__fl([(__s(__x[6](__d,{})) + " · " + __s(__x[7](__d,{})))]),null),__h("view",{class:"ticket-status " + __s(__x[8](__d,{}))},__fl([(__s(__x[9](__d,{})))]),null)]),null),__h("view",{class:"ticket-number"},__fl([(__s(__x[10](__d,{})))]),null),__h("view",{class:"ticket-stats"},__fl([__h("view",{class:"ticket-stat"},__fl([__h("view",{class:"ticket-stat-value"},__fl([(__s(__x[11](__d,{})))]),null),__h("view",{class:"ticket-stat-label"},__fl(["您前面"]),null)]),null),__h("view",{class:"ticket-stat"},__fl([__h("view",{class:"ticket-stat-value"},__fl([(__s(__x[12](__d,{})))]),null),__h("view",{class:"ticket-stat-label"},__fl(["当前等待"]),null)]),null),__h("view",{class:"ticket-stat"},__fl([__h("view",{class:"ticket-stat-value"},__fl([(__s(__x[13](__d,{})))]),null),__h("view",{class:"ticket-stat-label"},__fl(["窗口"]),null)]),null)]),null),__fl([((__x[14](__d,{})) ? __h("view",{class:"ticket-call"},__fl([("请到 " + __s(__x[15](__d,{})) + " 办理")]),null) : __h("view",{class:"ticket-hint"},__fl(["页面每 5 秒自动刷新；请留意机器人叫号。"]),null))]),__fl([((__x[16](__d,{})) ? __h("button",{class:"btn btn-ghost btn-block mt-16","onTap":"cancel"},__fl(["取消排队"]),null) : null)])]),null) : null)]),__fl([((__x[17](__d,{})) ? __h("view",{class:"card mt-24"},__fl([__h("view",{class:"between"},__fl([__h("view",{},__fl([__h("view",{class:"card-title"},__fl(["为本次服务打分"]),null),__h("view",{class:"card-sub"},__fl([(__s(__x[18](__d,{})) + " · " + __s(__x[19](__d,{})))]),null)]),null),__h("view",{class:"tag tag-jade"},__fl(["已完成"]),null)]),null),__h("view",{class:"stars"},__fl([__each(__x[20](__d,{}),function(item,index,__s1){return __h("text",{class:"star " + __s(__x[21](__d,__s1)),"data-value":__x[22](__d,__s1),"onTap":"setRating"},__fl(["★"]),String(item));},function(item,index,__s1){return String(item);},{},"item","index")]),null),__h("view",{class:"review-tags"},__fl([__each(__x[23](__d,{}),function(item,index,__s2){return __h("view",{class:"review-tag " + __s(__x[24](__d,__s2)),"data-tag":__x[25](__d,__s2),"onTap":"toggleTag"},__fl([(__s(__x[25](__d,__s2)))]),String(item["label"]));},function(item,index,__s2){return String(item["label"]);},{},"item","index")]),null),__h("textarea",{class:"textarea mt-16",value:__x[26](__d,{}),maxlength:"200",placeholder:"还有什么想告诉我们（可选）","onInput":"onComment"},__fl([]),null),__h("button",{class:"btn btn-primary btn-block mt-16","onTap":"submitReview"},__fl(["提交评价"]),null)]),null) : null)]),__fl([((__x[27](__d,{})) ? __h("view",{class:"card mt-24"},__fl([__h("view",{class:"empty small-empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/circle-check-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["感谢您的评价"]),null),__h("view",{class:"empty-sub"},__fl(["我们会把意见反馈给服务站"]),null)]),null)]),null) : null)]),__fl([((__x[28](__d,{})) ? __fl([__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["选择业务"]),null)]),null),__h("view",{class:"grid-4"},__fl([__each(__x[29](__d,{}),function(item,index,__s3){return __h("view",{class:"type-card " + __s(__x[30](__d,__s3)),"data-key":__x[31](__d,__s3),"onTap":"pickType"},__fl([__h("view",{class:"type-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/" + __s(__x[32](__d,__s3)) + "-jade.png"},__fl([]),null)]),null),__h("view",{class:"type-label"},__fl([(__s(__x[25](__d,__s3)))]),null)]),String(item["key"]));},function(item,index,__s3){return String(item["key"]);},{},"item","index")]),null)]),null),__h("view",{class:"card mt-24"},__fl([__h("view",{class:"field-label"},__fl(["称呼"]),null),__h("input",{class:"input",value:__x[33](__d,{}),maxlength:"20",placeholder:"怎么称呼您","onInput":"onName"},__fl([]),null),__h("view",{class:"field-label"},__fl(["手机号（可选，用于服务站联系）"]),null),__h("input",{class:"input",type:"number",value:__x[34](__d,{}),maxlength:"20",placeholder:"选填","onInput":"onPhone"},__fl([]),null),__h("button",{class:"btn btn-primary btn-block mt-24",loading:__x[35](__d,{}),"onTap":"take"},__fl(["取号"]),null),__h("view",{class:"banner mt-16"},__fl(["取号免费；过号后可重新取号。叫号会同步到机器人屏幕与语音。"]),null)]),null)]) : null)])])))]),__h("view",{class:"footer-note"},__fl(["取号数据仅用于本站排队与服务改进。"]),null)]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.online ? '在线' : '离线');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ticket);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ticket.serviceLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ticket.deviceName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ticket.status);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ticket.statusText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ticket.ticketNo);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ticket.position > 0 ? ticket.position : '—');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ticket.waiting);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ticket.counter || '—');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ticket.status === 'called');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ticket.counter || '服务窗口');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ticket.status === 'waiting' || ticket.status === 'called');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastDone && !reviewed);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastDone.serviceLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastDone.ticketNo);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ratingValues);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (review.rating >= item ? 'on' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (reviewTags);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.active ? 'on' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.label);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (review.comment);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastDone && reviewed);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!ticket);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (types);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (serviceType === item.key ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.key);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.icon);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (phone);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (submitting);}}}catch(err){return '';}}]
});
__page("pages/messages/index",{
cfg:{"navigationBarTitleText":"家人留言","usingComponents":{}},
css:".msg-hero {\r\n  border-radius: calc(var(--rpx) * 28); padding: calc(var(--rpx) * 32); color: #f4f0e6;\r\n  background: linear-gradient(155deg, #12241f 0%, #1c3a2f 60%, #24503f 100%);\r\n  box-shadow: 0 calc(var(--rpx) * 18) calc(var(--rpx) * 44) rgba(18, 36, 31, 0.22);\r\n}\r\n.msg-eyebrow { font-size: calc(var(--rpx) * 19); letter-spacing: calc(var(--rpx) * 4); color: #b9a37d; }\r\n.msg-title { font-size: calc(var(--rpx) * 44); font-weight: 700; margin-top: calc(var(--rpx) * 8); }\r\n.msg-sub { font-size: calc(var(--rpx) * 22); color: #a9bdb3; margin-top: calc(var(--rpx) * 6); }\r\n.msg-hero-icon { width: calc(var(--rpx) * 88); height: calc(var(--rpx) * 88); border-radius: calc(var(--rpx) * 24); background: rgba(255,255,255,.12); display: flex; align-items: center; justify-content: center; }\r\n.msg-device { margin-top: calc(var(--rpx) * 22); padding-top: calc(var(--rpx) * 16); border-top: calc(var(--rpx) * 1) solid rgba(255,255,255,.1); font-size: calc(var(--rpx) * 21); color: #b7c9c0; }\r\n.voice-entry { margin: calc(var(--rpx) * 20) calc(var(--rpx) * 24) 0; padding: calc(var(--rpx) * 22) calc(var(--rpx) * 24); display: flex; align-items: center; gap: calc(var(--rpx) * 16); border-radius: calc(var(--rpx) * 22); background: #fff; border: calc(var(--rpx) * 1) solid #ece6d8; box-shadow: 0 calc(var(--rpx) * 8) calc(var(--rpx) * 24) rgba(18,36,31,.05); }\r\n.voice-entry-main { flex: 1; }\r\n.voice-entry-title { font-size: calc(var(--rpx) * 26); font-weight: 700; color: #24483c; }\r\n.voice-entry-sub { margin-top: calc(var(--rpx) * 6); font-size: calc(var(--rpx) * 21); color: #8a958f; }\r\n\r\n.message-item { display: flex; gap: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 22) 0; border-bottom: calc(var(--rpx) * 1) solid #edf0ea; }\r\n.message-item:last-child { border-bottom: none; }\r\n.message-avatar { width: calc(var(--rpx) * 68); height: calc(var(--rpx) * 68); border-radius: calc(var(--rpx) * 18); background: #e3efe9; color: #2f6b57; font-size: calc(var(--rpx) * 28); font-weight: 700; display: flex; align-items: center; justify-content: center; flex: 0 0 calc(var(--rpx) * 68); }\r\n.message-from { font-size: calc(var(--rpx) * 26); font-weight: 600; color: #24483c; }\r\n.message-time { font-size: calc(var(--rpx) * 20); color: #98a39d; }\r\n.message-text { font-size: calc(var(--rpx) * 26); color: #33463d; line-height: 1.55; margin-top: calc(var(--rpx) * 8); }\r\n.message-foot { display: flex; align-items: center; gap: calc(var(--rpx) * 10); margin-top: calc(var(--rpx) * 12); flex-wrap: wrap; }\r\n.tag-muted-light { background: #eef2ee; color: #6b7a73; }\r\n.message-play { margin-left: auto; display: flex; align-items: center; gap: calc(var(--rpx) * 6); font-size: calc(var(--rpx) * 21); color: #2f6b57; }\r\n.msg-composer { padding: calc(var(--rpx) * 26); }\r\n.composer-actions { display: flex; gap: calc(var(--rpx) * 12); align-items: center; margin-top: calc(var(--rpx) * 14); }\r\n.record-btn { flex: 1; height: calc(var(--rpx) * 68); border-radius: calc(var(--rpx) * 14); background: #24483c; color: #f4f0e6; display: flex; align-items: center; justify-content: center; gap: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 24); }\r\n.record-btn.on { background: #a8423a; }\r\n.reply-ref { font-size: calc(var(--rpx) * 21); color: #8a5f27; background: #f5ead8; padding: calc(var(--rpx) * 6) calc(var(--rpx) * 12); border-radius: calc(var(--rpx) * 8); display: inline-block; margin-top: calc(var(--rpx) * 6); }\r\n.message-reply { margin-left: auto; font-size: calc(var(--rpx) * 21); color: #2f6b57; }\r\n.message-play { margin-left: calc(var(--rpx) * 12); }\r\n.reply-bar { font-size: calc(var(--rpx) * 21); color: #8a5f27; background: #f5ead8; border-radius: calc(var(--rpx) * 10); padding: calc(var(--rpx) * 10) calc(var(--rpx) * 14); margin-bottom: calc(var(--rpx) * 10); display: flex; justify-content: space-between; }\r\n.reply-cancel { color: #a8423a; }\r\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__h("view",{class:"msg-hero"},__fl([__h("view",{class:"between"},__fl([__h("view",{},__fl([__h("view",{class:"msg-eyebrow"},__fl(["FAMILY VOICE"]),null),__h("view",{class:"msg-title"},__fl(["家人留言"]),null),__h("view",{class:"msg-sub"},__fl(["说一句话或录一段声音，让云班长转达给家人"]),null)]),null),__h("view",{class:"msg-hero-icon"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/mic-2-white.png"},__fl([]),null)]),null)]),null),__fl([((__x[0](__d,{})) ? __h("view",{class:"msg-device"},__fl([(__s(__x[1](__d,{})) + " · " + __s(__x[2](__d,{})))]),null) : null)])]),null),__fl([((__x[3](__d,{})) ? __h("view",{id:"msg-voice",class:"voice-entry","onTap":"goVoice"},__fl([__h("view",{class:"voice-entry-main"},__fl([__h("view",{class:"voice-entry-title"},__fl(["我的声音"]),null),__h("view",{class:"voice-entry-sub"},__fl([(__s(__x[4](__d,{})))]),null)]),null),__h("view",{class:"tag tag-" + __s(__x[5](__d,{}))},__fl([(__s(__x[6](__d,{})))]),null)]),null) : null)]),__fl([((__x[7](__d,{})) ? __h("view",{class:"card mt-24"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-title"},__fl(["正在读取…"]),null)]),null)]),null) : ((__x[8](__d,{})) ? __h("view",{class:"card mt-24"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-xl",src:"assets/icons/mic-2-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有绑定设备"]),null)]),null),__h("button",{class:"btn btn-primary btn-block","onTap":"goBind"},__fl(["去绑定"]),null)]),null) : __fl([__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["最近留言"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[9](__d,{})) + " 条")]),null)]),null),__fl([((__x[9](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[10](__d,{}),function(item,index,__s1){return __h("view",{class:"message-item"},__fl([__h("view",{class:"message-avatar"},__fl([(__s(__x[11](__d,__s1)))]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"between"},__fl([__h("view",{class:"message-from"},__fl([(__s(__x[12](__d,__s1)))]),null),__h("view",{class:"message-time"},__fl([(__s(__x[13](__d,__s1)))]),null)]),null),__fl([((__x[14](__d,__s1)) ? __h("view",{class:"reply-ref"},__fl([("回复 " + __s(__x[14](__d,__s1)))]),null) : null)]),__fl([((__x[15](__d,__s1)) ? __h("view",{class:"message-text"},__fl([(__s(__x[15](__d,__s1)))]),null) : null)]),__h("view",{class:"message-foot"},__fl([__h("view",{class:"tag " + __s(__x[16](__d,__s1))},__fl([(__s(__x[17](__d,__s1)))]),null),__fl([((__x[18](__d,__s1)) ? __h("view",{class:"tag tag-muted-light"},__fl(["语音"]),null) : null)]),__h("view",{class:"message-reply","data-item":__x[19](__d,__s1),"onTap":"replyTo"},__fl(["回复"]),null),__h("view",{class:"message-play","data-item":__x[19](__d,__s1),"onTap":"play"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/play-jade.png"},__fl([]),null),("\r\n                " + __s(__x[20](__d,__s1)) + "\r\n              ")]),null)]),null)]),null)]),String(item["id"]));},function(item,index,__s1){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/mic-2-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有留言"]),null),__h("view",{class:"empty-sub"},__fl(["录一段声音，让云班长替您说出来"]),null)]),null)]),null))])]),null),__h("view",{class:"card msg-composer"},__fl([__fl([((__x[21](__d,{})) ? __h("view",{class:"reply-bar"},__fl([("回复 " + __s(__x[22](__d,{})) + " "),__h("text",{class:"reply-cancel","onTap":"cancelReply"},__fl(["取消"]),null)]),null) : null)]),__h("view",{class:"field-label"},__fl(["写一句想说的话"]),null),__h("textarea",{class:"textarea",value:__x[23](__d,{}),maxlength:"200",placeholder:"例如：爸，今天降温，记得多穿点。","onInput":"onText"},__fl([]),null),__h("view",{class:"composer-actions"},__fl([__h("view",{class:"record-btn " + __s(__x[24](__d,{})),"onTap":"toggleRecord"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/mic-2-white.png"},__fl([]),null),("\r\n          " + __s(__x[25](__d,{})) + "\r\n        ")]),null),__h("button",{class:"btn btn-primary btn-sm",loading:__x[26](__d,{}),"onTap":"sendText"},__fl(["发送"]),null)]),null),__h("view",{class:"tiny muted mt-12"},__fl(["文字会由云班长播报；录音会保存并由机器人播放给家人听。机器人离线时留言先保存，上线后可重播。"]),null)]),null)])))]),__h("view",{class:"footer-note"},__fl(["家人留言仅绑定设备的家人可见。"]),null)]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.online ? '在线' : '离线，留言会先保存');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device && (device.relation === 'owner' || device.relation === 'family'));}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (voiceSub);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (voiceTone);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (voiceTag);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (messages.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (messages);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.initial);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.fromName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.timeText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.parentName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.text);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.status === 'played' ? 'tag-jade' : 'tag-copper');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.statusText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.hasAudio);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.hasAudio ? '重播声音' : '再播一次');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (replyTo);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (replyTo.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (text);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (recording ? 'on' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (recording ? '停止录音 ' + recordSeconds + 's' : '录一段声音');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (sending);}}}catch(err){return '';}}]
});
__page("pages/voice/index",{
cfg:{"navigationBarTitleText":"我的声音","usingComponents":{}},
css:".voice-page { padding-bottom: calc(var(--rpx) * 40); }\n.voice-hero {\n  position: relative;\n  overflow: hidden;\n  padding: calc(var(--rpx) * 44) calc(var(--rpx) * 36) calc(var(--rpx) * 36);\n  border-radius: calc(var(--rpx) * 32);\n  background: linear-gradient(150deg, #1c3d33 0%, #12241f 100%);\n  color: #f4f0e6;\n  box-shadow: 0 calc(var(--rpx) * 18) calc(var(--rpx) * 44) rgba(18, 36, 31, 0.22);\n}\n.voice-orb { position: absolute; border-radius: 50%; filter: blur(calc(var(--rpx) * 2)); opacity: .55; }\n.voice-orb-a { width: calc(var(--rpx) * 260); height: calc(var(--rpx) * 260); right: calc(var(--rpx) * -60); top: calc(var(--rpx) * -80); background: radial-gradient(circle, rgba(198,147,80,.5), rgba(198,147,80,0)); }\n.voice-orb-b { width: calc(var(--rpx) * 220); height: calc(var(--rpx) * 220); left: calc(var(--rpx) * -80); bottom: calc(var(--rpx) * -100); background: radial-gradient(circle, rgba(120,180,150,.35), rgba(120,180,150,0)); }\n.voice-eyebrow { position: relative; font-size: calc(var(--rpx) * 20); letter-spacing: calc(var(--rpx) * 6); color: #c69350; font-weight: 700; }\n.voice-title { position: relative; margin-top: calc(var(--rpx) * 14); font-size: calc(var(--rpx) * 52); font-weight: 800; letter-spacing: calc(var(--rpx) * 2); }\n.voice-sub { position: relative; margin-top: calc(var(--rpx) * 14); font-size: calc(var(--rpx) * 25); line-height: 1.7; color: rgba(244,240,230,.76); }\n.voice-status { position: relative; display: flex; align-items: center; gap: calc(var(--rpx) * 10); margin-top: calc(var(--rpx) * 26); font-size: calc(var(--rpx) * 24); color: rgba(244,240,230,.9); }\n.dot { width: calc(var(--rpx) * 14); height: calc(var(--rpx) * 14); border-radius: 50%; }\n.dot-on { background: #7bd3a8; box-shadow: 0 0 0 calc(var(--rpx) * 6) rgba(123,211,168,.16); }\n.dot-off { background: #c69350; box-shadow: 0 0 0 calc(var(--rpx) * 6) rgba(198,147,80,.14); }\n.voice-card { padding: calc(var(--rpx) * 30); border-radius: calc(var(--rpx) * 28); }\n.voice-preview { margin-top: calc(var(--rpx) * 22); padding-top: calc(var(--rpx) * 20); border-top: calc(var(--rpx) * 1) solid #eceae2; }\n.voice-preview-note { margin-top: calc(var(--rpx) * 10); font-size: calc(var(--rpx) * 20); color: #8a958f; }\n.voice-recovery {\n  display: flex; align-items: center; gap: calc(var(--rpx) * 10);\n  margin-top: calc(var(--rpx) * 18); padding: calc(var(--rpx) * 16) calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 14);\n  background: #f5ead8; color: #7a5322; font-size: calc(var(--rpx) * 22); line-height: 1.5;\n}\n.voice-actions { display: flex; justify-content: space-between; align-items: center; margin-top: calc(var(--rpx) * 24); }\n.btn-text { background: transparent; border: none; color: #6b7a73; padding: 0 calc(var(--rpx) * 8); }\n.btn-text.danger { color: #a24b3a; }\n.voice-enrolling { display: flex; align-items: center; gap: calc(var(--rpx) * 20); }\n.enrolling-foot {\n  display: flex; align-items: center; justify-content: space-between; gap: calc(var(--rpx) * 16);\n  margin-top: calc(var(--rpx) * 22); padding-top: calc(var(--rpx) * 18); border-top: calc(var(--rpx) * 1) solid #edf0ea;\n  font-size: calc(var(--rpx) * 21); color: #8a958f; line-height: 1.5;\n}\n.pulse { width: calc(var(--rpx) * 22); height: calc(var(--rpx) * 22); border-radius: 50%; background: #2f6b57; animation: pulse 1.4s infinite; }\n@keyframes pulse {\n  0% { box-shadow: 0 0 0 0 rgba(47,107,87,.35); }\n  70% { box-shadow: 0 0 0 calc(var(--rpx) * 22) rgba(47,107,87,0); }\n  100% { box-shadow: 0 0 0 0 rgba(47,107,87,0); }\n}\n.voice-step { display: flex; align-items: center; gap: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 18) 0; }\n.voice-step + .voice-step { border-top: calc(var(--rpx) * 1) solid #f1eee6; }\n.step-no { width: calc(var(--rpx) * 44); height: calc(var(--rpx) * 44); border-radius: 50%; display: flex; align-items: center; justify-content: center; background: rgba(47,107,87,.1); color: #2f6b57; font-weight: 800; font-size: calc(var(--rpx) * 24); }\n.sample-box { margin-top: calc(var(--rpx) * 22); padding: calc(var(--rpx) * 22); border-radius: calc(var(--rpx) * 20); background: #f7f3e9; border: calc(var(--rpx) * 1) solid #ece2cf; }\n.sample-label { font-size: calc(var(--rpx) * 20); letter-spacing: calc(var(--rpx) * 2); color: #9a7d4e; font-weight: 700; }\n.sample-text { margin-top: calc(var(--rpx) * 10); font-size: calc(var(--rpx) * 26); line-height: 1.75; color: #4d4538; }\n.voice-note { margin-top: calc(var(--rpx) * 18); font-size: calc(var(--rpx) * 21); line-height: 1.6; color: #8a958f; }\n.voice-foot { margin: calc(var(--rpx) * 26) calc(var(--rpx) * 8) 0; font-size: calc(var(--rpx) * 21); line-height: 1.7; color: #8a958f; text-align: center; }\n",
render:function(__d){return __fl([__h("view",{class:"page voice-page"},__fl([__h("view",{class:"voice-hero"},__fl([__h("view",{class:"voice-orb voice-orb-a"},__fl([]),null),__h("view",{class:"voice-orb voice-orb-b"},__fl([]),null),__h("view",{class:"voice-eyebrow"},__fl(["FAMILY VOICE"]),null),__h("view",{class:"voice-title"},__fl(["我的声音"]),null),__h("view",{class:"voice-sub"},__fl(["复刻您的声音，文字留言也能用您的语气说给家人听。仅您本人可用，可随时删除。"]),null),__h("view",{class:"voice-status"},__fl([__h("view",{class:"dot " + __s(__x[0](__d,{}))},__fl([]),null),__h("text",{},__fl([(__s(__x[1](__d,{})))]),null)]),null)]),null),__fl([((__x[2](__d,{})) ? __h("view",{class:"card mt-20"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["云"]),null),__h("view",{class:"empty-title"},__fl(["正在读取…"]),null)]),null)]),null) : ((__x[3](__d,{})) ? __h("view",{class:"card mt-20"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/shield-check-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["仅设备主人或家人可复刻声音"]),null),__h("view",{class:"empty-sub"},__fl(["访客或未绑定设备时不能上传声音样本。"]),null),__h("button",{class:"btn btn-ghost btn-sm mt-16","onTap":"goBack"},__fl(["返回"]),null)]),null)]),null) : __fl([__fl([((__x[4](__d,{})) ? __h("view",{class:"card voice-card mt-20"},__fl([__h("view",{class:"between"},__fl([__h("view",{},__fl([__h("view",{class:"card-title"},__fl([(__s(__x[5](__d,{})))]),null),__h("view",{class:"card-sub"},__fl([("已绑定到您的文字留言 · " + __s(__x[6](__d,{})) + "样本")]),null)]),null),__h("view",{class:"tag tag-jade"},__fl(["可用"]),null)]),null),__fl([((__x[7](__d,{})) ? __h("view",{class:"voice-recovery"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/refresh-cw-jade.png"},__fl([]),null),__h("text",{},__fl([(__s(__x[7](__d,{})))]),null)]),null) : null)]),__h("view",{class:"voice-preview"},__fl([__h("view",{class:"field-label"},__fl(["试听一句话"]),null),__h("input",{class:"input",value:__x[8](__d,{}),maxlength:"60",placeholder:"写一句话","onInput":"onPreviewText"},__fl([]),null),__h("view",{class:"voice-preview-note"},__fl(["最多 60 字；试听每分钟限 6 次。"]),null),__h("button",{class:"btn btn-primary btn-block mt-16",loading:__x[9](__d,{}),"onTap":"preview"},__fl(["用我的声音试听"]),null)]),null),__h("view",{class:"voice-actions"},__fl([__h("button",{class:"btn btn-ghost btn-sm","onTap":"toggleRecord"},__fl([(__s(__x[10](__d,{})))]),null),__h("button",{class:"btn btn-text btn-sm danger","onTap":"remove"},__fl(["删除我的声音"]),null)]),null)]),null) : null)]),__fl([((__x[11](__d,{})) ? __h("view",{class:"card voice-card mt-20"},__fl([__h("view",{class:"voice-enrolling"},__fl([__h("view",{class:"pulse"},__fl([]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"card-title"},__fl(["正在复刻您的声音"]),null),__h("view",{class:"card-sub"},__fl(["通常需要 20–60 秒；完成后文字留言会自动使用您的音色。"]),null)]),null)]),null),__h("view",{class:"enrolling-foot"},__fl([__h("text",{},__fl(["复刻期间可以先去做别的，回到此页会自动刷新。"]),null),__h("button",{class:"btn btn-ghost btn-sm","onTap":"reloadVoice"},__fl(["刷新状态"]),null)]),null)]),null) : null)]),__fl([((__x[12](__d,{})) ? __h("view",{class:"card voice-card mt-20"},__fl([__h("view",{class:"card-title"},__fl(["复刻未完成"]),null),__h("view",{class:"card-sub"},__fl([(__s(__x[13](__d,{})))]),null)]),null) : null)]),__fl([((__x[14](__d,{})) ? __h("view",{class:"card voice-card mt-20"},__fl([__h("view",{class:"voice-step"},__fl([__h("view",{class:"step-no"},__fl(["1"]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["授权使用声音"]),null),__h("view",{class:"list-sub"},__fl(["仅用于您发出的文字留言播报；不会用于人脸或身份识别。"]),null)]),null),__h("switch",{checked:__x[15](__d,{}),color:"#2f6b57","onChange":"toggleConsent"},__fl([]),null)]),null),__h("view",{class:"voice-step"},__fl([__h("view",{class:"step-no"},__fl(["2"]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["安静环境下朗读"]),null),__h("view",{class:"list-sub"},__fl(["保持自然语速，约 20 秒；请读满一整段。"]),null)]),null)]),null),__h("view",{class:"sample-box"},__fl([__h("view",{class:"sample-label"},__fl(["建议朗读"]),null),__h("view",{class:"sample-text"},__fl([(__s(__x[16](__d,{})))]),null)]),null),__h("button",{class:"btn btn-primary btn-block mt-16",loading:__x[17](__d,{}),"onTap":"toggleRecord"},__fl([("\n        " + __s(__x[18](__d,{})) + "\n      ")]),null),__h("view",{class:"voice-note"},__fl(["录音采用 WAV 16kHz；样本经加密上传，复刻完成后原始样本会随删除一起清理。"]),null)]),null) : null)])])))]),__h("view",{class:"voice-foot"},__fl(["文字留言优先使用您的音色；未复刻或合成失败时回退为云班长音色，并在留言状态中如实体现。"]),null)]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (statusTone === 'jade' ? 'dot-on' : 'dot-off');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (statusText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (denied);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (active && profile);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (profile.name || '我的声音');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (profileDurationText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (voice.error);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (previewText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (previewing);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (recording ? '停止录音' : '重新录音');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (voice && voice.status === 'enrolling');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (voice && voice.status === 'failed');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (voice.error || '请换一个安静环境，重新录制 20 秒。');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!active && (!voice || voice.status !== 'enrolling'));}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (consent);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (sampleText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (uploading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (recording ? '停止录音（' + seconds + 's）' : (uploading ? '上传中…' : '录制 20 秒'));}}}catch(err){return '';}}]
});
__page("pages/rituals/index",{
cfg:{"navigationBarTitleText":"每日仪式","usingComponents":{}},
css:".ritual-hero {\n  border-radius: calc(var(--rpx) * 28); padding: calc(var(--rpx) * 32); color: #f4f0e6;\n  background: linear-gradient(155deg, #12241f 0%, #1c3a2f 60%, #24503f 100%);\n  box-shadow: 0 calc(var(--rpx) * 18) calc(var(--rpx) * 44) rgba(18, 36, 31, 0.22);\n}\n.ritual-eyebrow { font-size: calc(var(--rpx) * 19); letter-spacing: calc(var(--rpx) * 4); color: #b9a37d; }\n.ritual-title { font-size: calc(var(--rpx) * 44); font-weight: 700; margin-top: calc(var(--rpx) * 8); }\n.ritual-sub { font-size: calc(var(--rpx) * 22); color: #a9bdb3; margin-top: calc(var(--rpx) * 6); }\n.ritual-hero-icon { width: calc(var(--rpx) * 88); height: calc(var(--rpx) * 88); border-radius: calc(var(--rpx) * 24); background: rgba(255,255,255,.12); display: flex; align-items: center; justify-content: center; }\n.ritual-device { margin-top: calc(var(--rpx) * 22); padding-top: calc(var(--rpx) * 16); border-top: calc(var(--rpx) * 1) solid rgba(255,255,255,.1); font-size: calc(var(--rpx) * 21); color: #b7c9c0; }\n.preset { background: #ffffff; border-radius: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 20); border: calc(var(--rpx) * 1) solid rgba(18,36,31,.06); }\n.preset.active { border-color: #2f6b57; background: #eef6f1; }\n.preset-icon { width: calc(var(--rpx) * 56); height: calc(var(--rpx) * 56); border-radius: calc(var(--rpx) * 16); background: #e3efe9; display: flex; align-items: center; justify-content: center; }\n.preset-name { font-size: calc(var(--rpx) * 26); font-weight: 650; color: #24483c; margin-top: calc(var(--rpx) * 10); }\n.preset-desc { font-size: calc(var(--rpx) * 20); color: #8a9a92; margin-top: calc(var(--rpx) * 2); }\n.preset-time { font-size: calc(var(--rpx) * 22); color: #a8732f; margin-top: calc(var(--rpx) * 8); font-weight: 600; }\n.week-row {\n  display: grid; grid-template-columns: repeat(7, 1fr); gap: calc(var(--rpx) * 8); margin-top: calc(var(--rpx) * 8);\n}\n.week-chip {\n  height: calc(var(--rpx) * 64); padding: 0; border-radius: calc(var(--rpx) * 14);\n  display: flex; align-items: center; justify-content: center;\n  background: #f7f5ee; color: #6b7a73; font-size: calc(var(--rpx) * 20);\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.08);\n}\n.week-chip.active {\n  background: #24483c; color: #f4f0e6; border-color: #24483c;\n  box-shadow: 0 calc(var(--rpx) * 6) calc(var(--rpx) * 14) rgba(36, 72, 60, 0.18);\n}\n.tag-muted-light { background: #eef2ee; color: #6b7a73; }\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__h("view",{class:"ritual-hero"},__fl([__h("view",{class:"between"},__fl([__h("view",{},__fl([__h("view",{class:"ritual-eyebrow"},__fl(["DAILY RITUAL"]),null),__h("view",{class:"ritual-title"},__fl(["每日仪式"]),null),__h("view",{class:"ritual-sub"},__fl(["到点由云班长主动陪伴，不需要您开口"]),null)]),null),__h("view",{class:"ritual-hero-icon"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/sun-white.png"},__fl([]),null)]),null)]),null),__fl([((__x[0](__d,{})) ? __h("view",{class:"ritual-device"},__fl([(__s(__x[1](__d,{})) + " · " + __s(__x[2](__d,{})))]),null) : null)])]),null),__fl([((__x[3](__d,{})) ? __h("view",{class:"card mt-24"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-title"},__fl(["正在读取…"]),null)]),null)]),null) : ((__x[4](__d,{})) ? __h("view",{class:"card mt-24"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-xl",src:"assets/icons/sun-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有绑定设备"]),null)]),null),__h("button",{class:"btn btn-primary btn-block","onTap":"goBind"},__fl(["去绑定"]),null)]),null) : __fl([__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["新建仪式"]),null)]),null),__h("view",{class:"grid-2"},__fl([__each(__x[5](__d,{}),function(item,index,__s1){return __h("view",{class:"preset " + __s(__x[6](__d,__s1)),"data-item":__x[7](__d,__s1),"onTap":"pickPreset"},__fl([__h("view",{class:"preset-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/" + __s(__x[8](__d,__s1)) + "-jade.png"},__fl([]),null)]),null),__h("view",{class:"preset-name"},__fl([(__s(__x[9](__d,__s1)))]),null),__h("view",{class:"preset-desc"},__fl([(__s(__x[10](__d,__s1)))]),null),__h("view",{class:"preset-time"},__fl([(__s(__x[11](__d,__s1)))]),null)]),String(item["code"]));},function(item,index,__s1){return String(item["code"]);},{},"item","index")]),null),__h("view",{class:"card mt-16"},__fl([__h("view",{class:"field-label"},__fl(["时间"]),null),__h("picker",{mode:"time",value:__x[12](__d,{}),"onChange":"onTime"},__fl([__h("view",{class:"picker-field"},__fl([__h("text",{},__fl([(__s(__x[12](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null),__h("view",{class:"field-label"},__fl(["重复"]),null),__h("view",{class:"week-row"},__fl([__each(__x[13](__d,{}),function(item,index,__s2){return __h("view",{class:"week-chip " + __s(__x[14](__d,__s2)),"data-day":__x[15](__d,__s2),"onTap":"toggleWeek"},__fl([("周" + __s(__x[16](__d,__s2)))]),String(item["value"]));},function(item,index,__s2){return String(item["value"]);},{},"item","index")]),null),__h("button",{class:"btn btn-primary btn-block mt-20",loading:__x[17](__d,{}),"onTap":"create"},__fl(["保存仪式"]),null)]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["已设置"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[18](__d,{})) + " 个")]),null)]),null),__fl([((__x[18](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[19](__d,{}),function(item,index,__s3){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/calendar-clock-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[20](__d,__s3)) + " · " + __s(__x[21](__d,__s3)))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[22](__d,__s3)) + " · " + __s(__x[23](__d,__s3)))]),null)]),null),__h("view",{class:"tag " + __s(__x[24](__d,__s3)),"data-item":__x[7](__d,__s3),"onTap":"toggle"},__fl([(__s(__x[25](__d,__s3)))]),null),__h("view",{class:"tag tag-danger","data-item":__x[7](__d,__s3),"onTap":"remove"},__fl(["删除"]),null)]),String(item["id"]));},function(item,index,__s3){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/sun-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有每日仪式"]),null),__h("view",{class:"empty-sub"},__fl(["早上问好、晚上放松、按时吃药"]),null)]),null)]),null))])]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["纪念日"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[26](__d,{})) + " 个")]),null)]),null),__fl([((__x[26](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[27](__d,{}),function(item,index,__s4){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/cake-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[28](__d,__s4)))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[29](__d,__s4)) + " · " + __s(__x[30](__d,__s4)) + __s(__x[31](__d,__s4)))]),null)]),null),__h("view",{class:"tag tag-danger","data-item":__x[7](__d,__s4),"onTap":"deleteAnniversary"},__fl(["删除"]),null)]),String(item["id"]));},function(item,index,__s4){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty small-empty"},__fl([__h("view",{class:"empty-title"},__fl(["还没有纪念日"]),null),__h("view",{class:"empty-sub"},__fl(["生日、入伍、结婚纪念，到点主动陪伴"]),null)]),null)]),null))]),__h("view",{class:"card mt-16"},__fl([__h("view",{class:"card-title"},__fl(["添加纪念日"]),null),__h("view",{class:"field-label"},__fl(["名称"]),null),__h("input",{class:"input",value:__x[32](__d,{}),maxlength:"40",placeholder:"例如：老班长生日","onInput":"onAnnivTitle"},__fl([]),null),__h("view",{class:"field-label"},__fl(["家人称呼"]),null),__h("input",{class:"input",value:__x[33](__d,{}),maxlength:"20",placeholder:"例如：爸爸","onInput":"onAnnivPerson"},__fl([]),null),__h("view",{class:"row gap-12 mt-12"},__fl([__h("picker",{class:"flex1",mode:"date",value:__x[34](__d,{}),"onChange":"onAnnivDate"},__fl([__h("view",{class:"picker-field"},__fl([__h("text",{},__fl([(__s(__x[34](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null),__h("picker",{class:"flex1",mode:"selector",range:__x[35](__d,{}),rangeKey:"label","onChange":"pickAnnivKind"},__fl([__h("view",{class:"picker-field"},__fl([__h("text",{},__fl([(__s(__x[36](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null)]),null),__h("button",{class:"btn btn-copper btn-block mt-16","onTap":"addAnniversary"},__fl(["添加纪念日"]),null)]),null)]),null),__h("view",{class:"banner mt-24"},__fl(["仪式到点自动开演；电量不足或离线时会在后台记录“未开演”，不会伪造成功。"]),null)])))]),__h("view",{class:"footer-note"},__fl(["每日仪式保存在设备排期，可在后台查看执行记录。"]),null)]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.online ? '在线' : '离线，仪式会记录未开演');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (presets);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (programCode === item.code ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.icon);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.desc);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.time);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (timeOfDay);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (weekOptions);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.active ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.value);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.label);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (creating);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (rituals.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (rituals);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.timeOfDay);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.programName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.weekdayText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.statusText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.enabled ? 'tag-jade' : 'tag-muted-light');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.enabled ? '启用' : '停用');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (anniversaries.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (anniversaries);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.title);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.dateText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.kindLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.personName ? ' · ' + item.personName : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (annivTitle);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (annivPerson);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (annivDate);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (annivKinds);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (annivKindLabel);}}}catch(err){return '';}}]
});
__page("pages/appointment/index",{
cfg:{"navigationBarTitleText":"预约服务","usingComponents":{}},
css:".appt-hero {\n  border-radius: calc(var(--rpx) * 28); padding: calc(var(--rpx) * 32); color: #f4f0e6;\n  background: linear-gradient(155deg, #12241f 0%, #1c3a2f 60%, #24503f 100%);\n  box-shadow: 0 calc(var(--rpx) * 18) calc(var(--rpx) * 44) rgba(18, 36, 31, 0.22);\n}\n.appt-eyebrow { font-size: calc(var(--rpx) * 19); letter-spacing: calc(var(--rpx) * 4); color: #b9a37d; }\n.appt-title { font-size: calc(var(--rpx) * 44); font-weight: 700; margin-top: calc(var(--rpx) * 8); }\n.appt-sub { font-size: calc(var(--rpx) * 22); color: #a9bdb3; margin-top: calc(var(--rpx) * 6); }\n.appt-hero-icon { width: calc(var(--rpx) * 88); height: calc(var(--rpx) * 88); border-radius: calc(var(--rpx) * 24); background: rgba(255,255,255,.12); display: flex; align-items: center; justify-content: center; }\n.appt-device { margin-top: calc(var(--rpx) * 22); padding-top: calc(var(--rpx) * 16); border-top: calc(var(--rpx) * 1) solid rgba(255,255,255,.1); font-size: calc(var(--rpx) * 21); color: #b7c9c0; }\n.appt-type { background: #f8f6f0; border-radius: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 14) calc(var(--rpx) * 6); text-align: center; border: calc(var(--rpx) * 1) solid transparent; }\n.appt-type.active { background: #eef6f1; border-color: #2f6b57; }\n.appt-type-label { font-size: calc(var(--rpx) * 20); color: #33463d; margin-top: calc(var(--rpx) * 6); }\n.slot-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: calc(var(--rpx) * 10); }\n.slot { background: #f8f6f0; border-radius: calc(var(--rpx) * 14); padding: calc(var(--rpx) * 12) calc(var(--rpx) * 8); text-align: center; border: calc(var(--rpx) * 1) solid transparent; }\n.slot.active { background: #24483c; border-color: #24483c; }\n.slot.active .slot-time, .slot.active .slot-left, .slot.active .slot-window { color: #f4f0e6; }\n.slot.full { opacity: .45; }\n.slot-time { font-size: calc(var(--rpx) * 24); font-weight: 600; color: #24483c; }\n.slot-left { font-size: calc(var(--rpx) * 18); color: #8a9a92; margin-top: calc(var(--rpx) * 2); }\n.slot-window { font-size: calc(var(--rpx) * 16); color: #a8732f; margin-top: calc(var(--rpx) * 2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.appt-actions { display: flex; flex-direction: column; gap: calc(var(--rpx) * 6); align-items: flex-end; }\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__h("view",{class:"appt-hero"},__fl([__h("view",{class:"between"},__fl([__h("view",{},__fl([__h("view",{class:"appt-eyebrow"},__fl(["APPOINTMENT"]),null),__h("view",{class:"appt-title"},__fl(["预约服务"]),null),__h("view",{class:"appt-sub"},__fl(["选日期与时段，到站签到后自动取号"]),null)]),null),__h("view",{class:"appt-hero-icon"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/calendar-clock-white.png"},__fl([]),null)]),null)]),null),__fl([((__x[0](__d,{})) ? __h("view",{class:"appt-device"},__fl([(__s(__x[1](__d,{})) + " · " + __s(__x[2](__d,{})))]),null) : null)])]),null),__fl([((__x[3](__d,{})) ? __h("view",{class:"card mt-24"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-title"},__fl(["正在读取…"]),null)]),null)]),null) : ((__x[4](__d,{})) ? __h("view",{class:"card mt-24"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-xl",src:"assets/icons/calendar-clock-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有绑定设备"]),null)]),null),__h("button",{class:"btn btn-primary btn-block","onTap":"goBind"},__fl(["去绑定"]),null)]),null) : __fl([__h("view",{class:"section card"},__fl([__h("view",{class:"field-label"},__fl(["预约日期"]),null),__h("picker",{mode:"date",value:__x[5](__d,{}),start:__x[6](__d,{}),end:__x[7](__d,{}),"onChange":"onDate"},__fl([__h("view",{class:"picker-field"},__fl([__h("text",{},__fl([(__s(__x[5](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null),__h("view",{class:"field-label"},__fl(["业务类型"]),null),__h("view",{class:"grid-4"},__fl([__each(__x[8](__d,{}),function(item,index,__s1){return __h("view",{class:"appt-type " + __s(__x[9](__d,__s1)),"data-key":__x[10](__d,__s1),"onTap":"pickType"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/" + __s(__x[11](__d,__s1)) + "-jade.png"},__fl([]),null),__h("view",{class:"appt-type-label"},__fl([(__s(__x[12](__d,__s1)))]),null)]),String(item["key"]));},function(item,index,__s1){return String(item["key"]);},{},"item","index")]),null),__h("view",{class:"field-label"},__fl(["时段"]),null),__h("view",{class:"slot-grid"},__fl([__each(__x[13](__d,{}),function(item,index,__s2){return __h("view",{class:"slot " + __s(__x[14](__d,__s2)) + " " + __s(__x[15](__d,__s2)),"data-item":__x[16](__d,__s2),"onTap":"pickSlot"},__fl([__h("view",{class:"slot-time"},__fl([(__s(__x[17](__d,__s2)))]),null),__h("view",{class:"slot-left"},__fl([(__s(__x[18](__d,__s2)))]),null),__fl([((__x[19](__d,__s2)) ? __h("view",{class:"slot-window"},__fl([(__s(__x[19](__d,__s2)))]),null) : null)])]),String(item["slot"]));},function(item,index,__s2){return String(item["slot"]);},{},"item","index")]),null),__h("view",{class:"field-label"},__fl(["称呼"]),null),__h("input",{class:"input",value:__x[20](__d,{}),maxlength:"20",placeholder:"怎么称呼您","onInput":"onName"},__fl([]),null),__h("view",{class:"field-label"},__fl(["手机号（可选，用于服务站联系）"]),null),__h("input",{class:"input",type:"number",value:__x[21](__d,{}),maxlength:"20",placeholder:"选填","onInput":"onPhone"},__fl([]),null),__h("button",{class:"btn btn-primary btn-block mt-16",loading:__x[22](__d,{}),"onTap":"book"},__fl([("预约 " + __s(__x[23](__d,{})))]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["我的预约"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[24](__d,{})) + " 条")]),null)]),null),__fl([((__x[24](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[25](__d,{}),function(item,index,__s3){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/calendar-clock-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[26](__d,__s3)) + " " + __s(__x[17](__d,__s3)) + " · " + __s(__x[27](__d,__s3)))]),null),__h("view",{class:"list-sub"},__fl([("预约码 " + __s(__x[28](__d,__s3)) + " · " + __s(__x[29](__d,__s3)))]),null)]),null),__h("view",{class:"appt-actions"},__fl([__fl([((__x[30](__d,__s3)) ? __h("view",{class:"tag tag-jade","data-item":__x[16](__d,__s3),"onTap":"checkin"},__fl(["签到"]),null) : null)]),__fl([((__x[31](__d,__s3)) ? __h("view",{class:"tag tag-danger","data-item":__x[16](__d,__s3),"onTap":"cancel"},__fl(["取消"]),null) : null)])]),null)]),String(item["id"]));},function(item,index,__s3){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/calendar-clock-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有预约"]),null),__h("view",{class:"empty-sub"},__fl(["提前选好时段，到站少排队"]),null)]),null)]),null))])]),null),__h("view",{class:"banner mt-24"},__fl(["每个时段限 5 人；预约后请按时到站，在“我的预约”签到生成现场号。"]),null)])))]),__h("view",{class:"footer-note"},__fl(["预约数据仅用于本站排队与服务安排。"]),null)]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.online ? '在线' : '离线');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (date);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (minDate);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (maxDate);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (types);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (serviceType === item.key ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.key);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.icon);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.label);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (slots);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (slot === item.slot ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.available ? '' : 'full');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.slot);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.available ? '余 ' + item.available : '已满');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.window);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (phone);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (booking);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (slot || '请选择时段');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (mine.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (mine);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.date);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.serviceLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.code);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.statusText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.canCheckin);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.canCancel);}}}catch(err){return '';}}]
});
__page("pages/mine/index",{
cfg:{"navigationBarTitleText":"我的","enablePullDownRefresh":true,"backgroundTextStyle":"dark","usingComponents":{}},
css:".music-entry-icon { background: linear-gradient(145deg, #2f6b57, #1b3e31); }\n\n.mine-hero {\n  position: relative;\n  overflow: hidden;\n  border-radius: calc(var(--rpx) * 32);\n  padding: calc(var(--rpx) * 32) calc(var(--rpx) * 30) 0;\n  color: #f4f0e6;\n  background:\n    radial-gradient(calc(var(--rpx) * 420) calc(var(--rpx) * 240) at 92% -4%, rgba(217, 176, 113, 0.26), rgba(217, 176, 113, 0) 62%),\n    linear-gradient(155deg, #10211b 0%, #1c3a2f 56%, #285541 100%);\n  box-shadow: 0 calc(var(--rpx) * 20) calc(var(--rpx) * 50) rgba(18, 36, 31, 0.24);\n}\n.hero-orb { position: absolute; border-radius: 50%; pointer-events: none; }\n.hero-orb-a { width: calc(var(--rpx) * 220); height: calc(var(--rpx) * 220); right: calc(var(--rpx) * -80); bottom: calc(var(--rpx) * -100); border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.22); }\n.hero-orb-b { width: calc(var(--rpx) * 120); height: calc(var(--rpx) * 120); right: calc(var(--rpx) * 70); bottom: calc(var(--rpx) * 10); border: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.12); }\n.hero-top { position: relative; z-index: 2; display: flex; align-items: flex-start; gap: calc(var(--rpx) * 20); }\n.hero-avatar-wrap { position: relative; flex: 0 0 calc(var(--rpx) * 116); }\n.hero-avatar,\n.hero-avatar-img {\n  width: calc(var(--rpx) * 116); height: calc(var(--rpx) * 116); border-radius: calc(var(--rpx) * 32); display: block;\n  background: radial-gradient(circle at 30% 25%, #d9b071, #a8732f 72%);\n  color: #12241f; font-size: calc(var(--rpx) * 44); font-weight: 800;\n  display: flex; align-items: center; justify-content: center;\n  box-shadow: inset 0 0 0 calc(var(--rpx) * 2) rgba(255, 255, 255, 0.28);\n}\n.hero-avatar-edit {\n  position: absolute; left: 50%; bottom: calc(var(--rpx) * -8); transform: translateX(-50%);\n  font-size: calc(var(--rpx) * 18); color: #f4f0e6; background: rgba(18, 36, 31, 0.72);\n  border: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.18); padding: calc(var(--rpx) * 2) calc(var(--rpx) * 12);\n  border-radius: calc(var(--rpx) * 14); white-space: nowrap;\n}\n.hero-name-row { display: flex; align-items: center; gap: calc(var(--rpx) * 12); flex-wrap: wrap; }\n.hero-name { font-size: calc(var(--rpx) * 38); font-weight: 700; letter-spacing: calc(var(--rpx) * 1); }\n.hero-role {\n  font-size: calc(var(--rpx) * 20); color: #d9c29a; background: rgba(217, 176, 113, 0.16);\n  border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.28); padding: calc(var(--rpx) * 2) calc(var(--rpx) * 12); border-radius: calc(var(--rpx) * 14);\n}\n.hero-line { font-size: calc(var(--rpx) * 22); color: #b7c9c0; margin-top: calc(var(--rpx) * 6); }\n.hero-line-soft { color: #94a89e; font-size: calc(var(--rpx) * 20); }\n.hero-edit {\n  flex: 0 0 auto; font-size: calc(var(--rpx) * 21); color: #e8d5b0; padding: calc(var(--rpx) * 8) calc(var(--rpx) * 16);\n  border-radius: calc(var(--rpx) * 18); background: rgba(255, 255, 255, 0.1);\n}\n.hero-device {\n  position: relative; z-index: 2; display: flex; align-items: center; gap: calc(var(--rpx) * 10);\n  margin-top: calc(var(--rpx) * 24); padding: calc(var(--rpx) * 14) calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 16);\n  background: rgba(255, 255, 255, 0.08);\n}\n.hero-device-name { font-size: calc(var(--rpx) * 23); color: #f0e8d8; font-weight: 550; }\n.hero-device-meta { font-size: calc(var(--rpx) * 20); color: #a7bbb0; }\n.hero-switch { margin-left: auto; font-size: calc(var(--rpx) * 21); color: #e2c796; }\n.hero-stats {\n  position: relative; z-index: 2;\n  display: grid; grid-template-columns: repeat(4, 1fr);\n  margin: calc(var(--rpx) * 24) calc(var(--rpx) * -30) 0; padding: calc(var(--rpx) * 20) calc(var(--rpx) * 10) calc(var(--rpx) * 24);\n  border-top: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.1);\n  background: rgba(0, 0, 0, 0.1);\n}\n.hero-stat { text-align: center; border-right: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.08); }\n.hero-stat:last-child { border-right: none; }\n.hero-stat-value { font-size: calc(var(--rpx) * 34); font-weight: 700; color: #f0d9b5; line-height: 1.2; }\n.hero-stat-label { font-size: calc(var(--rpx) * 19); color: #9fb3a8; margin-top: calc(var(--rpx) * 4); }\n\n.edit-card { border-color: rgba(47, 107, 87, 0.16); }\n.edit-head { display: flex; align-items: flex-start; justify-content: space-between; gap: calc(var(--rpx) * 16); }\n.edit-avatar-row { display: flex; align-items: center; gap: calc(var(--rpx) * 20); margin-top: calc(var(--rpx) * 20); }\n.avatar-btn {\n  width: calc(var(--rpx) * 120); height: calc(var(--rpx) * 120); padding: 0; border-radius: calc(var(--rpx) * 30);\n  background: #f4f2ec; overflow: hidden; display: flex; align-items: center; justify-content: center;\n  flex: 0 0 calc(var(--rpx) * 120);\n}\n.avatar-btn::after { border: none; }\n.avatar-preview { width: calc(var(--rpx) * 120); height: calc(var(--rpx) * 120); }\n\n.staff-overview { border-color: rgba(168, 115, 47, 0.22); }\n.staff-grid {\n  display: grid; grid-template-columns: repeat(4, 1fr); gap: calc(var(--rpx) * 10);\n  margin-top: calc(var(--rpx) * 22); padding: calc(var(--rpx) * 18) 0; border-top: calc(var(--rpx) * 1) solid #edf0ea; border-bottom: calc(var(--rpx) * 1) solid #edf0ea;\n}\n.staff-cell { text-align: center; }\n.staff-value { font-size: calc(var(--rpx) * 32); font-weight: 700; color: #24483c; line-height: 1.2; }\n.staff-label { font-size: calc(var(--rpx) * 19); color: #7c8b83; margin-top: calc(var(--rpx) * 4); }\n\n.service-live {\n  position: relative; overflow: hidden; border: none;\n  background: linear-gradient(150deg, #2b2117 0%, #4a331c 62%, #6b4722 100%);\n  color: #f8f2e6; box-shadow: 0 calc(var(--rpx) * 16) calc(var(--rpx) * 36) rgba(74, 51, 28, 0.24);\n}\n.service-live::after {\n  content: \"\"; position: absolute; right: calc(var(--rpx) * -60); top: calc(var(--rpx) * -70);\n  width: calc(var(--rpx) * 220); height: calc(var(--rpx) * 220); border-radius: 50%;\n  background: radial-gradient(circle, rgba(217, 176, 113, 0.3), rgba(217, 176, 113, 0) 68%);\n}\n.live-top { position: relative; z-index: 2; display: flex; align-items: center; justify-content: space-between; }\n.live-label { font-size: calc(var(--rpx) * 22); color: #d8c3a1; }\n.live-status { font-size: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 3) calc(var(--rpx) * 14); border-radius: calc(var(--rpx) * 14); background: rgba(255, 255, 255, 0.14); color: #f4e6cd; }\n.live-status.called { background: #d9b071; color: #3a2a15; }\n.live-number { position: relative; z-index: 2; font-size: calc(var(--rpx) * 62); font-weight: 800; letter-spacing: calc(var(--rpx) * 5); color: #f0d9b5; margin-top: calc(var(--rpx) * 10); font-family: \"SF Mono\", Menlo, monospace; }\n.live-meta { position: relative; z-index: 2; font-size: calc(var(--rpx) * 23); color: #e2d3bd; }\n.live-cta { position: relative; z-index: 2; margin-top: calc(var(--rpx) * 16); font-size: calc(var(--rpx) * 22); color: #d9b071; }\n\n.appt-card { display: flex; align-items: center; gap: calc(var(--rpx) * 20); }\n.appt-date {\n  flex: 0 0 calc(var(--rpx) * 104); height: calc(var(--rpx) * 116); border-radius: calc(var(--rpx) * 20);\n  background: #e3efe9; color: #2f6b57; display: flex; flex-direction: column;\n  align-items: center; justify-content: center; line-height: 1.1;\n}\n.appt-month { font-size: calc(var(--rpx) * 19); color: #5d7d6e; }\n.appt-day { font-size: calc(var(--rpx) * 42); font-weight: 800; }\n.appt-week { font-size: calc(var(--rpx) * 18); color: #7c9488; margin-top: calc(var(--rpx) * 2); }\n.last-service { display: flex; align-items: center; gap: calc(var(--rpx) * 18); }\n.last-rated { text-align: right; color: #a8732f; font-size: calc(var(--rpx) * 24); letter-spacing: calc(var(--rpx) * 2); }\n.last-rated-label { font-size: calc(var(--rpx) * 18); color: #8fa096; letter-spacing: 0; margin-top: calc(var(--rpx) * 2); }\n.service-empty { padding: calc(var(--rpx) * 34) calc(var(--rpx) * 20); }\n.service-empty .btn { min-width: calc(var(--rpx) * 160); }\n\n.service-tile {\n  background: #ffffff; border-radius: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 22) calc(var(--rpx) * 6) calc(var(--rpx) * 18);\n  text-align: center; border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06);\n  box-shadow: 0 calc(var(--rpx) * 2) calc(var(--rpx) * 8) rgba(18, 36, 31, 0.03);\n}\n.service-tile:active { background: #f1f6f2; }\n.service-tile-icon {\n  width: calc(var(--rpx) * 64); height: calc(var(--rpx) * 64); margin: 0 auto calc(var(--rpx) * 10); border-radius: calc(var(--rpx) * 18);\n  background: #e3efe9; display: flex; align-items: center; justify-content: center;\n}\n.service-tile-label { font-size: calc(var(--rpx) * 21); color: #33463d; }\n\n.mini-count {\n  min-width: calc(var(--rpx) * 40); height: calc(var(--rpx) * 40); padding: 0 calc(var(--rpx) * 10); border-radius: calc(var(--rpx) * 20);\n  background: #eef2ee; color: #5d6d64; font-size: calc(var(--rpx) * 20);\n  display: flex; align-items: center; justify-content: center;\n}\n.setting-row { padding: calc(var(--rpx) * 8) 0 calc(var(--rpx) * 4); }\n.advanced-panel {\n  margin-top: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 20); border-radius: calc(var(--rpx) * 18); background: #f7f5ee;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06);\n}\n.advanced-row { display: flex; align-items: center; justify-content: space-between; gap: calc(var(--rpx) * 12); }\n.advanced-danger {\n  margin-top: calc(var(--rpx) * 18); padding-top: calc(var(--rpx) * 18); border-top: calc(var(--rpx) * 1) solid #edf0ea;\n  text-align: center; color: #a8423a; font-size: calc(var(--rpx) * 24);\n}\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__fl([((__x[0](__d,{})) ? __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["云"]),null),__h("view",{class:"empty-title"},__fl(["正在整理您的页面…"]),null)]),null)]),null) : ((__x[1](__d,{})) ? __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["!"]),null),__h("view",{class:"empty-title"},__fl(["资料没有加载成功"]),null),__h("view",{class:"empty-sub"},__fl(["下拉刷新，或退出后重新登录"]),null)]),null)]),null) : __fl([__h("view",{class:"mine-hero"},__fl([__h("view",{class:"hero-orb hero-orb-a"},__fl([]),null),__h("view",{class:"hero-orb hero-orb-b"},__fl([]),null),__h("view",{class:"hero-top"},__fl([__h("view",{class:"hero-avatar-wrap","onTap":"toggleEdit"},__fl([__fl([((__x[2](__d,{})) ? __h("image",{class:"hero-avatar-img",src:__x[2](__d,{}),mode:"aspectFill"},__fl([]),null) : __h("view",{class:"hero-avatar"},__fl([(__s(__x[3](__d,{})))]),null))]),__h("view",{class:"hero-avatar-edit"},__fl(["编辑"]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"hero-name-row"},__fl([__h("view",{class:"hero-name"},__fl([(__s(__x[4](__d,{})))]),null),__h("view",{class:"hero-role"},__fl([(__s(__x[5](__d,{})))]),null)]),null),__h("view",{class:"hero-line"},__fl([(__s(__x[6](__d,{})))]),null),__h("view",{class:"hero-line hero-line-soft"},__fl([(__s(__x[7](__d,{})) + " · 加入于 " + __s(__x[8](__d,{})))]),null)]),null),__h("view",{class:"hero-edit","onTap":"toggleEdit"},__fl([(__s(__x[9](__d,{})))]),null)]),null),__fl([((__x[10](__d,{})) ? __h("view",{class:"hero-device"},__fl([__h("view",{class:"dot " + __s(__x[11](__d,{}))},__fl([]),null),__h("text",{class:"hero-device-name"},__fl([(__s(__x[12](__d,{})))]),null),__h("text",{class:"hero-device-meta"},__fl([(__s(__x[13](__d,{})) + " · " + __s(__x[14](__d,{})))]),null),__fl([((__x[15](__d,{})) ? __h("text",{class:"hero-switch","onTap":"chooseDevice",stop:true},__fl(["切换"]),null) : null)])]),null) : null)]),__h("view",{class:"hero-stats"},__fl([__each(__x[16](__d,{}),function(item,index,__s1){return __h("view",{class:"hero-stat"},__fl([__h("view",{class:"hero-stat-value"},__fl([(__s(__x[17](__d,__s1)))]),null),__h("view",{class:"hero-stat-label"},__fl([(__s(__x[18](__d,__s1)))]),null)]),String(item["label"]));},function(item,index,__s1){return String(item["label"]);},{},"item","index")]),null)]),null),__fl([((__x[19](__d,{})) ? __h("view",{class:"card edit-card mt-20"},__fl([__h("view",{class:"edit-head"},__fl([__h("view",{},__fl([__h("view",{class:"card-title"},__fl(["编辑个人资料"]),null),__h("view",{class:"card-sub"},__fl(["称呼会用于欢迎语、表演与家人留言"]),null)]),null),__h("view",{class:"tag " + __s(__x[20](__d,{}))},__fl([(__s(__x[21](__d,{})))]),null)]),null),__h("view",{class:"edit-avatar-row"},__fl([__h("button",{class:"avatar-btn",openType:"chooseAvatar","onChooseavatar":"onChooseAvatar"},__fl([__fl([((__x[2](__d,{})) ? __h("image",{class:"avatar-preview",src:__x[2](__d,{}),mode:"aspectFill"},__fl([]),null) : __h("text",{class:"muted small"},__fl(["选择头像"]),null))])]),null),__h("view",{class:"tiny muted flex1"},__fl(["头像仅用于小程序内身份展示；不用于人脸识别。"]),null)]),null),__h("view",{class:"field-label"},__fl(["昵称 / 称呼"]),null),__h("input",{class:"input",type:"nickname",value:__x[22](__d,{}),maxlength:"20",placeholder:"怎么称呼您","onInput":"onNickname"},__fl([]),null),__h("view",{class:"field-label"},__fl(["手机号（预约、取号时使用）"]),null),__h("input",{class:"input",type:"number",value:__x[23](__d,{}),maxlength:"20",placeholder:__x[24](__d,{}),"onInput":"onPhone"},__fl([]),null),__h("view",{class:"tiny muted mt-12"},__fl(["留空不会覆盖已有手机号；手机号在页面中始终脱敏显示。"]),null),__h("button",{class:"btn btn-primary btn-block mt-20","onTap":"saveProfile"},__fl(["保存资料"]),null)]),null) : null)]),__fl([((__x[25](__d,{})) ? __h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["服务站工作台"]),null),__h("view",{class:"section-more","onTap":"goStaff"},__fl(["进入工作台 ›"]),null)]),null),__h("view",{class:"card staff-overview"},__fl([__h("view",{class:"between"},__fl([__h("view",{},__fl([__h("view",{class:"card-title"},__fl([(__s(__x[26](__d,{})))]),null),__h("view",{class:"card-sub"},__fl(["员工视角 · 今日站内运营"]),null)]),null),__h("view",{class:"tag tag-copper"},__fl(["员工"]),null)]),null),__h("view",{class:"staff-grid"},__fl([__h("view",{class:"staff-cell"},__fl([__h("view",{class:"staff-value"},__fl([(__s(__x[27](__d,{})) + "/" + __s(__x[28](__d,{})))]),null),__h("view",{class:"staff-label"},__fl(["在线设备"]),null)]),null),__h("view",{class:"staff-cell"},__fl([__h("view",{class:"staff-value"},__fl([(__s(__x[29](__d,{})))]),null),__h("view",{class:"staff-label"},__fl(["待服务"]),null)]),null),__h("view",{class:"staff-cell"},__fl([__h("view",{class:"staff-value"},__fl([(__s(__x[30](__d,{})))]),null),__h("view",{class:"staff-label"},__fl(["待处理告警"]),null)]),null),__h("view",{class:"staff-cell"},__fl([__h("view",{class:"staff-value"},__fl([(__s(__x[31](__d,{})))]),null),__h("view",{class:"staff-label"},__fl(["转人工"]),null)]),null)]),null),__h("button",{class:"btn btn-primary btn-block mt-16","onTap":"goStaff"},__fl(["打开工作台"]),null)]),null)]),null) : null)]),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["我的服务"]),null),__h("view",{class:"section-more","onTap":"goAppointment"},__fl(["全部预约 ›"]),null)]),null),__fl([((__x[32](__d,{})) ? __h("view",{class:"card service-live","onTap":"goTicket"},__fl([__h("view",{class:"live-top"},__fl([__h("view",{class:"live-label"},__fl([("正在服务 · " + __s(__x[33](__d,{})))]),null),__h("view",{class:"live-status " + __s(__x[34](__d,{}))},__fl([(__s(__x[35](__d,{})))]),null)]),null),__h("view",{class:"live-number"},__fl([(__s(__x[36](__d,{})))]),null),__h("view",{class:"live-meta"},__fl([(__s(__x[37](__d,{}))),__fl([((__x[38](__d,{})) ? __h("text",{},__fl([(" · 窗口 " + __s(__x[38](__d,{})))]),null) : null)])]),null),__h("view",{class:"live-cta"},__fl(["查看排队与叫号 ›"]),null)]),null) : null)]),__fl([((__x[39](__d,{})) ? __h("view",{class:"card appt-card mt-16","onTap":"goAppointment"},__fl([__h("view",{class:"appt-date"},__fl([__h("view",{class:"appt-month"},__fl([(__s(__x[40](__d,{})))]),null),__h("view",{class:"appt-day"},__fl([(__s(__x[41](__d,{})))]),null),__h("view",{class:"appt-week"},__fl([(__s(__x[42](__d,{})))]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"card-title"},__fl([(__s(__x[43](__d,{})))]),null),__h("view",{class:"card-sub"},__fl([(__s(__x[44](__d,{})) + " · " + __s(__x[45](__d,{})))]),null),__h("view",{class:"tiny muted mt-8"},__fl([(__s(__x[46](__d,{})) + " · 到站后可直接签到取号")]),null)]),null),__h("view",{class:"tag tag-jade"},__fl(["查看"]),null)]),null) : null)]),__fl([((__x[47](__d,{})) ? __h("view",{class:"card last-service mt-16","onTap":"goTicket"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/heart-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([("上次服务 · " + __s(__x[48](__d,{})))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[49](__d,{})) + " · " + __s(__x[50](__d,{})) + " 办结")]),null)]),null),__fl([((__x[51](__d,{})) ? __h("view",{class:"last-rated"},__fl([(__s(__x[52](__d,{}))),__h("view",{class:"last-rated-label"},__fl(["已评价"]),null)]),null) : __h("view",{class:"tag tag-copper"},__fl(["去评价"]),null))])]),null) : null)]),__fl([((__x[53](__d,{})) ? __h("view",{class:"card mt-16"},__fl([__h("view",{class:"empty service-empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/calendar-clock-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有服务记录"]),null),__h("view",{class:"empty-sub"},__fl(["提前预约一个时段，或直接到站取号"]),null),__h("view",{class:"row gap-12 mt-16"},__fl([__h("button",{class:"btn btn-primary btn-sm","onTap":"goAppointment"},__fl(["去预约"]),null),__h("button",{class:"btn btn-ghost btn-sm","onTap":"goTicket"},__fl(["现场取号"]),null)]),null)]),null)]),null) : null)]),__h("view",{class:"grid-4 mt-16"},__fl([__h("view",{class:"service-tile","onTap":"goAppointment"},__fl([__h("view",{class:"service-tile-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/calendar-clock-jade.png"},__fl([]),null)]),null),__h("view",{class:"service-tile-label"},__fl(["我的预约"]),null)]),null),__h("view",{class:"service-tile","onTap":"goTicket"},__fl([__h("view",{class:"service-tile-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/ticket-jade.png"},__fl([]),null)]),null),__h("view",{class:"service-tile-label"},__fl(["现场取号"]),null)]),null),__fl([((__x[54](__d,{})) ? __h("view",{class:"service-tile","onTap":"goMessages"},__fl([__h("view",{class:"service-tile-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/message-circle-jade.png"},__fl([]),null)]),null),__h("view",{class:"service-tile-label"},__fl(["家人留言"]),null)]),null) : __h("view",{class:"service-tile","onTap":"contactStaff"},__fl([__h("view",{class:"service-tile-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/user-round-jade.png"},__fl([]),null)]),null),__h("view",{class:"service-tile-label"},__fl(["人工服务"]),null)]),null))]),__fl([((__x[54](__d,{})) ? __h("view",{class:"service-tile","onTap":"goRituals"},__fl([__h("view",{class:"service-tile-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/sun-jade.png"},__fl([]),null)]),null),__h("view",{class:"service-tile-label"},__fl(["每日仪式"]),null)]),null) : __h("view",{class:"service-tile","onTap":"showGuide"},__fl([__h("view",{class:"service-tile-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/clipboard-list-jade.png"},__fl([]),null)]),null),__h("view",{class:"service-tile-label"},__fl(["使用指南"]),null)]),null))])]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["家庭与设备"]),null),__fl([((__x[55](__d,{})) ? __h("view",{class:"section-more","onTap":"goMembers"},__fl(["管理家人 ›"]),null) : ((__x[54](__d,{})) ? __h("view",{class:"section-more","onTap":"goMessages"},__fl(["家人留言 ›"]),null) : null))])]),null),__h("view",{class:"card"},__fl([__fl([((__x[10](__d,{})) ? __h("view",{class:"list-item","onTap":"chooseDevice"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/" + __s(__x[56](__d,{})) + "-" + __s(__x[57](__d,{})) + ".png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[12](__d,{})))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[13](__d,{})) + " · " + __s(__x[58](__d,{})) + " · " + __s(__x[14](__d,{})))]),null)]),null),__fl([((__x[15](__d,{})) ? __h("view",{class:"tag tag-jade"},__fl(["切换"]),null) : __h("text",{class:"chevron"},__fl(["›"]),null))])]),null) : __h("view",{class:"list-item","onTap":"goBind"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/plus-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["还没有绑定设备"]),null),__h("view",{class:"list-sub"},__fl(["输入服务站提供的 6 位绑定码"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null))]),__fl([((__x[55](__d,{})) ? __h("view",{class:"list-item","onTap":"goMembers"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/users-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["家人与访客"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[59](__d,{})))]),null)]),null),__h("view",{class:"mini-count"},__fl([(__s(__x[60](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null) : null)]),__fl([((__x[54](__d,{})) ? __h("view",{class:"list-item","onTap":"goMessages"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/message-circle-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["家人留言与声音"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[61](__d,{})))]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null) : null)]),__fl([((__x[54](__d,{})) ? __h("view",{id:"mine-voice",class:"list-item","onTap":"goVoice"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/mic-2-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["我的声音"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[62](__d,{})))]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null) : null)]),__fl([((__x[54](__d,{})) ? __h("view",{class:"list-item","onTap":"goRituals"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/sun-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["每日仪式与纪念日"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[63](__d,{}))),__fl([((__x[64](__d,{})) ? __h("text",{},__fl([(" · " + __s(__x[65](__d,{})) + " " + __s(__x[66](__d,{})))]),null) : null)])]),null)]),null),__h("view",{class:"mini-count"},__fl([(__s(__x[67](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null) : null)]),__fl([((__x[68](__d,{})) ? __h("view",{class:"list-item","onTap":"goFaces"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/scan-face-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["人脸记忆"]),null),__h("view",{class:"list-sub"},__fl(["录入、查看与删除家人称呼"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null) : null)]),__fl([((__x[68](__d,{})) ? __h("view",{class:"list-item","onTap":"goReminders"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/clock-3-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["提醒事项"]),null),__h("view",{class:"list-sub"},__fl(["吃药、活动与家人联络"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null) : null)])]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["我的内容"]),null)]),null),__h("view",{class:"card"},__fl([__h("view",{id:"mine-downloads",class:"list-item","onTap":"goDownloads"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/drama-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["我的下载"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[69](__d,{})))]),null)]),null),__h("view",{class:"mini-count"},__fl([(__s(__x[70](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null),__h("view",{id:"mine-music",class:"list-item","onTap":"goMusic"},__fl([__h("view",{class:"list-icon music-entry-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/music-4-white.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["音乐"]),null),__h("view",{class:"list-sub"},__fl(["歌曲与氛围音频 · 只读试听"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null),__h("view",{id:"mine-people",class:"list-item","onTap":"goPeople"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/scan-face-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["人物档案"]),null),__h("view",{class:"list-sub"},__fl(["按人物查看、授权、编辑与导出记忆"]),null)]),null),__h("view",{class:"mini-count"},__fl([(__s(__x[71](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null),__h("view",{class:"list-item","onTap":"goFavorites"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/heart-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["我的收藏"]),null),__h("view",{class:"list-sub"},__fl(["节目、表情与动作，一处直达"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null),__h("view",{class:"list-item","onTap":"goTicket"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/heart-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["服务评价"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[72](__d,{})) + " 次评价 · 在办结后为服务站打分")]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["偏好与安全"]),null)]),null),__h("view",{class:"card"},__fl([__h("view",{class:"between setting-row"},__fl([__h("view",{},__fl([__h("view",{class:"list-title"},__fl(["机器人同步播报"]),null),__h("view",{class:"list-sub"},__fl(["关闭后只在手机上显示文字，机器人不出声"]),null)]),null),__h("switch",{checked:__x[73](__d,{}),color:"#2f6b57","onChange":"toggleTts"},__fl([]),null)]),null),__h("view",{class:"divider"},__fl([]),null),__h("view",{class:"list-item","onTap":"goAccount"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/shield-check-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["账号与安全"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[74](__d,{})))]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null),__h("view",{class:"list-item","onTap":"showPrivacy"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/shield-check-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["隐私与授权"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[21](__d,{})) + " · " + __s(__x[7](__d,{})) + " · 记忆可逐条删除")]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null),__h("view",{class:"list-item","onTap":"clearChatCache"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/trash-2-ink.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["清理本机对话"]),null),__h("view",{class:"list-sub"},__fl(["不影响后台审计与机器人记录"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null),__h("view",{class:"list-item","onTap":"toggleAdvanced"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/settings-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["高级设置"]),null),__h("view",{class:"list-sub"},__fl(["服务器地址与设备解绑"]),null)]),null),__h("text",{class:"chevron"},__fl([(__s(__x[75](__d,{})))]),null)]),null),__fl([((__x[76](__d,{})) ? __h("view",{class:"advanced-panel"},__fl([__h("view",{class:"advanced-row","onTap":"toggleServer"},__fl([__h("view",{},__fl([__h("view",{class:"list-title"},__fl(["服务器地址"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[77](__d,{})))]),null)]),null),__h("text",{class:"chevron"},__fl([(__s(__x[78](__d,{})))]),null)]),null),__fl([((__x[79](__d,{})) ? __h("view",{class:"mt-12"},__fl([__h("input",{class:"input",value:__x[77](__d,{}),"onInput":"onBaseInput",placeholder:"https://yunbanzhang.tingxin.love"},__fl([]),null),__h("view",{class:"row gap-8 mt-12"},__fl([__h("button",{class:"btn btn-ghost btn-sm","onTap":"saveBase"},__fl(["保存地址"]),null),__h("button",{class:"btn btn-ghost btn-sm","onTap":"resetBase"},__fl(["恢复公网"]),null)]),null),__h("view",{class:"tiny muted mt-8"},__fl(["仅用于内网调试；正式环境保持公网地址。"]),null)]),null) : null)]),__fl([((__x[80](__d,{})) ? __h("view",{class:"advanced-danger","data-id":__x[81](__d,{}),"data-name":__x[12](__d,{}),"onTap":"unbind"},__fl(["解绑当前设备"]),null) : null)])]),null) : null)])]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["帮助与关于"]),null)]),null),__h("view",{class:"card"},__fl([__h("view",{class:"list-item","onTap":"showGuide"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/clipboard-list-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["使用帮助"]),null),__h("view",{class:"list-sub"},__fl(["快速上手、常见问题与服务入口"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null),__h("view",{id:"mine-contact",class:"list-item","onTap":"contactStaff"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/user-round-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["联系服务站"]),null),__h("view",{class:"list-sub"},__fl(["在线转人工、预约与现场取号"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null),__h("view",{class:"list-item","onTap":"feedback"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/message-circle-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["意见反馈"]),null),__h("view",{class:"list-sub"},__fl(["提交后进入服务站待办"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null),__h("view",{class:"list-item","onTap":"showAbout"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/building-2-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["关于云班长"]),null),__h("view",{class:"list-sub"},__fl([("ubt-Companion 用户端 v" + __s(__x[82](__d,{})))]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null)]),null),__h("button",{class:"btn btn-danger btn-block mt-32","onTap":"logout"},__fl(["退出登录"]),null),__h("view",{class:"footer-note"},__fl([("云班长 · ubt-Companion 用户端 v" + __s(__x[82](__d,{})))]),null)])))])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!user);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (avatar);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (initial);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (user.nickname);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (identityLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (roleSub);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (phoneText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (memberSinceText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (editing ? '收起' : '编辑');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.online ? 'dot-on' : 'dot-off');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (relationText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (deviceBatteryText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (devices.length > 1);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (statsCards);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.value);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.label);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (editing);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (consentText === '已授权' ? 'tag-jade' : 'tag-copper');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (consentText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nickname);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (phone);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (phoneText === '未绑定手机号' ? '选填' : phoneText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (capabilities.isStaff && staff);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff.orgName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff.onlineDevices);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff.totalDevices);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff.waitingTickets);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff.openAlerts);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (staff.pendingHandoffs);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeTicket);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeTicket.serviceLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeTicket.status);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeTicket.statusText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeTicket.ticketNo);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeTicket.positionText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeTicket.counter);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextAppointment);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextAppointment.monthText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextAppointment.dayText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextAppointment.weekdayText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextAppointment.serviceLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextAppointment.slot);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextAppointment.windowText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextAppointment.statusText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastService);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastService.serviceLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastService.ticketNo);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastService.doneText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastService.reviewed);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (lastService.ratingText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!activeTicket && !nextAppointment && !lastService);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (capabilities.canFamily);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (capabilities.canInvite);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.online ? 'cpu' : 'wifi-off');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.online ? 'jade' : 'muted');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.online ? '在线' : '离线');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (familyMemberText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (stats.family || 0);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (messageSub);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (voiceSub);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextRitualText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextAnniversary);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextAnniversary.title);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (nextAnniversary.daysText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (stats.rituals || 0);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (capabilities.canFamily || capabilities.isStaff);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (downloadNames || '喜欢的节目可以下载到我的节目单');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (stats.downloads || 0);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (stats.memories || 0);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (stats.reviews || 0);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ttsSpeak);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (user && user.loginName ? '登录账号 ' + user.loginName : '设置登录账号、密码与登录设备');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (showAdvanced ? '˄' : '›');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (showAdvanced);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (base);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (showServer ? '˄' : '›');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (showServer);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current && relation !== 'staff');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current.id);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (version);}}}catch(err){return '';}}]
});
__page("pages/account/index",{
cfg:{"navigationBarTitleText":"账号与安全","enablePullDownRefresh":true,"backgroundTextStyle":"dark","usingComponents":{}},
css:".account-page { padding-bottom: calc(var(--rpx) * 40); }\n.account-hero {\n  position: relative; overflow: hidden; border-radius: calc(var(--rpx) * 32);\n  padding: calc(var(--rpx) * 34) calc(var(--rpx) * 32) calc(var(--rpx) * 30); color: #f4f0e6;\n  background:\n    radial-gradient(calc(var(--rpx) * 420) calc(var(--rpx) * 240) at 92% -10%, rgba(217, 176, 113, 0.26), rgba(217, 176, 113, 0) 62%),\n    linear-gradient(155deg, #10211b 0%, #1c3a2f 56%, #285541 100%);\n  box-shadow: 0 calc(var(--rpx) * 20) calc(var(--rpx) * 50) rgba(18, 36, 31, 0.24);\n}\n.account-orb { position: absolute; right: calc(var(--rpx) * -80); bottom: calc(var(--rpx) * -100); width: calc(var(--rpx) * 220); height: calc(var(--rpx) * 220); border-radius: 50%; border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.22); }\n.account-top { position: relative; z-index: 2; display: flex; align-items: flex-start; gap: calc(var(--rpx) * 20); }\n.account-eyebrow { font-size: calc(var(--rpx) * 19); letter-spacing: calc(var(--rpx) * 4); color: #c69350; font-weight: 700; }\n.account-title { font-size: calc(var(--rpx) * 44); font-weight: 800; letter-spacing: calc(var(--rpx) * 2); margin-top: calc(var(--rpx) * 10); }\n.account-sub { font-size: calc(var(--rpx) * 22); line-height: 1.65; color: #b7c9c0; margin-top: calc(var(--rpx) * 10); }\n.account-hero-icon {\n  width: calc(var(--rpx) * 88); height: calc(var(--rpx) * 88); border-radius: calc(var(--rpx) * 24); flex: 0 0 calc(var(--rpx) * 88);\n  background: rgba(255, 255, 255, 0.12); display: flex; align-items: center; justify-content: center;\n}\n.account-status {\n  position: relative; z-index: 2; display: grid; grid-template-columns: repeat(3, 1fr);\n  gap: calc(var(--rpx) * 10); margin-top: calc(var(--rpx) * 24); padding-top: calc(var(--rpx) * 18); border-top: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.1);\n}\n.status-item { text-align: center; }\n.status-label { font-size: calc(var(--rpx) * 19); color: #9fb3a8; }\n.status-value { font-size: calc(var(--rpx) * 24); color: #f0d9b5; font-weight: 600; margin-top: calc(var(--rpx) * 4); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n\n.password-row { display: flex; align-items: center; gap: calc(var(--rpx) * 10); }\n.password-eye {\n  flex: 0 0 auto; height: calc(var(--rpx) * 92); padding: 0 calc(var(--rpx) * 16);\n  display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 23); color: #2f6b57;\n}\n.account-note {\n  margin-top: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 16) calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 14);\n  background: #f7f5ee; color: #6b7a73; font-size: calc(var(--rpx) * 21); line-height: 1.65;\n}\n.account-reset { margin-top: calc(var(--rpx) * 18); text-align: center; font-size: calc(var(--rpx) * 22); color: #8a5f27; }\n\n.session-row { display: flex; align-items: center; gap: calc(var(--rpx) * 14); padding: calc(var(--rpx) * 18) 0; border-bottom: calc(var(--rpx) * 1) solid #edf0ea; }\n.session-row:last-of-type { border-bottom: none; }\n.session-icon {\n  width: calc(var(--rpx) * 56); height: calc(var(--rpx) * 56); border-radius: calc(var(--rpx) * 16); background: #e3efe9;\n  display: flex; align-items: center; justify-content: center; flex: 0 0 calc(var(--rpx) * 56);\n}\n.session-title { font-size: calc(var(--rpx) * 24); font-weight: 600; color: #24483c; }\n.session-sub { font-size: calc(var(--rpx) * 20); color: #8a958f; margin-top: calc(var(--rpx) * 3); }\n\n.account-alert {\n  display: flex; align-items: flex-start; gap: calc(var(--rpx) * 12);\n  margin-top: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 18) calc(var(--rpx) * 20); border-radius: calc(var(--rpx) * 16);\n  background: #f5ead8; color: #7a5322; border: calc(var(--rpx) * 1) solid #ecd9ba;\n}\n.account-alert-title { font-size: calc(var(--rpx) * 24); font-weight: 650; }\n.account-alert-sub { font-size: calc(var(--rpx) * 21); line-height: 1.6; margin-top: calc(var(--rpx) * 4); }\n",
render:function(__d){return __fl([__h("view",{class:"page account-page"},__fl([__h("view",{class:"account-hero"},__fl([__h("view",{class:"account-orb"},__fl([]),null),__h("view",{class:"account-top"},__fl([__h("view",{class:"flex1"},__fl([__h("view",{class:"account-eyebrow"},__fl(["ACCOUNT & SECURITY"]),null),__h("view",{class:"account-title"},__fl(["账号与安全"]),null),__h("view",{class:"account-sub"},__fl(["管理登录账号、密码、手机号与登录设备。微信登录始终可用。"]),null)]),null),__h("view",{class:"account-hero-icon"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/shield-check-white.png"},__fl([]),null)]),null)]),null),__h("view",{class:"account-status"},__fl([__h("view",{class:"status-item"},__fl([__h("view",{class:"status-label"},__fl(["登录账号"]),null),__h("view",{class:"status-value"},__fl([(__s(__x[0](__d,{})))]),null)]),null),__h("view",{class:"status-item"},__fl([__h("view",{class:"status-label"},__fl(["密码"]),null),__h("view",{class:"status-value"},__fl([(__s(__x[1](__d,{})))]),null)]),null),__h("view",{class:"status-item"},__fl([__h("view",{class:"status-label"},__fl(["微信"]),null),__h("view",{class:"status-value"},__fl(["已绑定"]),null)]),null)]),null)]),null),__fl([((__x[2](__d,{})) ? __h("view",{class:"card mt-20"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["安"]),null),__h("view",{class:"empty-title"},__fl(["正在读取账号信息…"]),null)]),null)]),null) : __fl([__fl([((__x[3](__d,{})) ? __h("view",{class:"account-alert"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/shield-check-jade.png"},__fl([]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"account-alert-title"},__fl(["管理员已重置密码，请先设置新密码"]),null),__fl([((__x[4](__d,{})) ? __h("view",{class:"account-alert-sub"},__fl(["当前微信身份已验证，可直接设置新登录账号和新密码。"]),null) : __h("view",{class:"account-alert-sub"},__fl(["请输入管理员提供的临时密码作为“当前密码”，再设置新密码。"]),null))])]),null)]),null) : null)]),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl([(__s(__x[5](__d,{})))]),null)]),null),__h("view",{class:"card"},__fl([__h("view",{class:"field-label"},__fl(["登录账号"]),null),__h("input",{class:"input",value:__x[6](__d,{}),maxlength:"24",placeholder:"4–24 位字母、数字、下划线或短横线","onInput":"onLoginName"},__fl([]),null),__fl([((__x[7](__d,{})) ? __h("view",{class:"field-label"},__fl(["当前密码"]),null) : null)]),__fl([((__x[7](__d,{})) ? __h("input",{class:"input",password:__x[8](__d,{}),value:__x[9](__d,{}),maxlength:"64",placeholder:"修改前需验证当前密码","onInput":"onCurrentPassword"},__fl([]),null) : null)]),__h("view",{class:"field-label"},__fl(["新密码"]),null),__h("view",{class:"password-row"},__fl([__h("input",{class:"input flex1",password:__x[8](__d,{}),value:__x[10](__d,{}),maxlength:"64",placeholder:"至少 8 位，含字母和数字","onInput":"onNewPassword"},__fl([]),null),__h("view",{class:"password-eye","onTap":"togglePassword"},__fl([(__s(__x[11](__d,{})))]),null)]),null),__h("view",{class:"field-label"},__fl(["确认新密码"]),null),__h("input",{class:"input",password:__x[8](__d,{}),value:__x[12](__d,{}),maxlength:"64",placeholder:"再次输入新密码","onInput":"onConfirmPassword"},__fl([]),null),__h("view",{class:"account-note"},__fl(["密码仅用于“账号密码登录”；微信登录不受影响。修改密码会退出其他设备。"]),null),__fl([((__x[13](__d,{})) ? __h("button",{class:"btn btn-primary btn-block mt-20",loading:__x[16](__d,{}),"onTap":"resetByWechat"},__fl(["用微信身份设置新密码"]),null) : __h("button",{class:"btn btn-primary btn-block mt-20",loading:__x[14](__d,{}),"onTap":"savePassword"},__fl([(__s(__x[15](__d,{})))]),null))]),__fl([((__x[7](__d,{})) ? __h("view",{class:"account-reset","onTap":"resetByWechat"},__fl([("\r\n          " + __s(__x[17](__d,{})) + "\r\n        ")]),null) : null)])]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["账号信息"]),null)]),null),__h("view",{class:"card"},__fl([__h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/user-round-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["昵称"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[18](__d,{})))]),null)]),null)]),null),__h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/clipboard-list-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["手机号"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[19](__d,{})) + " · 用于预约/取号联系")]),null)]),null)]),null),__h("view",{class:"list-item","onTap":"showPrivacy"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/shield-check-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["隐私与授权"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[20](__d,{})) + " · 记忆可逐条删除")]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["登录设备"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[21](__d,{})) + " 个会话")]),null)]),null),__h("view",{class:"card"},__fl([__each(__x[22](__d,{}),function(item,index,__s1){return __h("view",{class:"session-row"},__fl([__h("view",{class:"session-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/" + __s(__x[23](__d,__s1)) + ".png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"session-title"},__fl([(__s(__x[24](__d,__s1)) + " "),__fl([((__x[25](__d,__s1)) ? __h("text",{class:"tag tag-jade"},__fl(["当前"]),null) : null)])]),null),__h("view",{class:"session-sub"},__fl([(__s(__x[26](__d,__s1)) + "登录 · " + __s(__x[27](__d,__s1)) + __s(__x[28](__d,__s1)))]),null)]),null),__fl([((__x[29](__d,__s1)) ? __h("view",{class:"tag tag-danger","data-item":__x[30](__d,__s1),"onTap":"revokeSession"},__fl([(__s(__x[31](__d,__s1)))]),null) : null)])]),String(item["id"]));},function(item,index,__s1){return String(item["id"]);},{},"item","index"),__fl([((__x[32](__d,{})) ? __h("button",{class:"btn btn-ghost btn-block mt-16","onTap":"logoutOthers"},__fl(["退出其他设备"]),null) : null)])]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["安全与注销"]),null)]),null),__h("view",{class:"card"},__fl([__h("view",{class:"list-item","onTap":"requestDeletion"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/building-2-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["账号注销"]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[33](__d,{})) + __s(__x[34](__d,{})))]),null)]),null),__h("view",{class:"tag " + __s(__x[35](__d,{}))},__fl([(__s(__x[36](__d,{})))]),null)]),null),__h("view",{class:"list-item","onTap":"showPrivacy"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/shield-check-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["数据使用说明"]),null),__h("view",{class:"list-sub"},__fl(["对话、服务记录与家人留言的用途"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null)]),null),__h("button",{class:"btn btn-danger btn-block mt-32",loading:__x[37](__d,{}),"onTap":"logout"},__fl(["退出登录"]),null),__h("view",{class:"footer-note"},__fl(["账号与服务记录由云班长统一管理"]),null)]))])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (loginName || '未设置');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (hasPassword ? '已设置' : '未设置');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (forceChange || mustChangePassword);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (authMethod === 'wechat');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (hasPassword ? '修改登录账号与密码' : '设置登录账号与密码');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loginName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (hasPassword);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!showPassword);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (currentPassword);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (newPassword);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (showPassword ? '隐藏' : '显示');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (confirmPassword);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (forceChange && hasPassword && authMethod === 'wechat');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (saving);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (hasPassword ? '保存修改' : '设置账号密码');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (resetting);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (authMethod === 'wechat' ? '忘记当前密码？用当前微信身份重置' : '忘记当前密码？请退出后用微信登录重置');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (user.nickname || '微信用户');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (phoneText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (consentText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (sessions.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (sessions);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.device === 'Android' || item.device === 'iPhone / iPad' ? 'wifi-jade' : 'server-jade');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.current);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.authMethodLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.timeText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.ip ? ' · ' + item.ip : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!item.current);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (revokingId === item.id ? '退出中' : '退出');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (sessions.length > 1);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (deletionRequestedAt ? '已提交申请，等待服务站处理' : '提交注销申请，由服务站核验身份后办理');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (deletionReason ? ' · ' + deletionReason : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (deletionRequestedAt ? 'tag-copper' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (deletionRequestedAt ? '已申请' : '申请');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loggingOut);}}}catch(err){return '';}}]
});
__page("pages/login/index",{
cfg:{"navigationBarTitleText":"登录","navigationBarBackgroundColor":"#12241f","navigationBarTextStyle":"white","usingComponents":{}},
css:".login-page {\n  min-height: 100vh;\n  padding: calc(var(--rpx) * 40) calc(var(--rpx) * 36) calc(var(--rpx) * 60);\n  box-sizing: border-box;\n  background:\n    radial-gradient(calc(var(--rpx) * 900) calc(var(--rpx) * 520) at 82% -10%, rgba(217, 176, 113, 0.22), rgba(217, 176, 113, 0) 62%),\n    linear-gradient(176deg, #12241f 0%, #17332a 38%, #f4f0e6 38.2%, #f4f0e6 100%);\n}\n.brand-block { color: #f4f0e6; padding: calc(var(--rpx) * 34) calc(var(--rpx) * 8) calc(var(--rpx) * 44); }\n.brand-mark {\n  width: calc(var(--rpx) * 92); height: calc(var(--rpx) * 92); border-radius: calc(var(--rpx) * 26);\n  background: radial-gradient(circle at 30% 25%, #d9b071, #a8732f 72%);\n  color: #12241f; font-size: calc(var(--rpx) * 44); font-weight: 800;\n  display: flex; align-items: center; justify-content: center;\n  box-shadow: inset 0 0 0 calc(var(--rpx) * 2) rgba(255,255,255,.35), 0 calc(var(--rpx) * 16) calc(var(--rpx) * 40) rgba(0,0,0,.25);\n}\n.brand-title { font-size: calc(var(--rpx) * 52); font-weight: 700; letter-spacing: calc(var(--rpx) * 4); margin-top: calc(var(--rpx) * 24); }\n.brand-sub { font-size: calc(var(--rpx) * 24); color: #a9bdb3; margin-top: calc(var(--rpx) * 6); letter-spacing: calc(var(--rpx) * 1); }\n.brand-line { width: calc(var(--rpx) * 72); height: calc(var(--rpx) * 4); background: #a8732f; margin: calc(var(--rpx) * 26) 0 calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 2); }\n.brand-note { font-size: calc(var(--rpx) * 23); color: #8fa69a; letter-spacing: calc(var(--rpx) * 1); }\n.login-card { margin-top: calc(var(--rpx) * 6); padding: calc(var(--rpx) * 34) calc(var(--rpx) * 30); }\n.profile-row { display: flex; gap: calc(var(--rpx) * 20); align-items: center; margin: calc(var(--rpx) * 24) 0 calc(var(--rpx) * 8); }\n.avatar-btn {\n  width: calc(var(--rpx) * 108); height: calc(var(--rpx) * 108); padding: 0; border-radius: calc(var(--rpx) * 26);\n  background: #e3efe9; color: #2f6b57; overflow: hidden;\n  display: flex; align-items: center; justify-content: center; flex: 0 0 calc(var(--rpx) * 108);\n}\n.avatar-btn::after { border: none; }\n.avatar-img { width: calc(var(--rpx) * 108); height: calc(var(--rpx) * 108); }\n.avatar-holder { font-size: calc(var(--rpx) * 24); }\n.consent-row { display: flex; gap: calc(var(--rpx) * 14); align-items: flex-start; margin: calc(var(--rpx) * 26) 0 calc(var(--rpx) * 22); }\n.checkbox {\n  width: calc(var(--rpx) * 36); height: calc(var(--rpx) * 36); border-radius: calc(var(--rpx) * 10); flex: 0 0 calc(var(--rpx) * 36);\n  border: calc(var(--rpx) * 2) solid #b7c4bc; color: #fff; font-size: calc(var(--rpx) * 24); line-height: calc(var(--rpx) * 32);\n  text-align: center; margin-top: calc(var(--rpx) * 2);\n}\n.checkbox.checked { background: #2f6b57; border-color: #2f6b57; }\n.consent-text { font-size: calc(var(--rpx) * 22); color: #6b7a73; line-height: 1.6; }\n.dev-hint {\n  margin-top: calc(var(--rpx) * 18); padding: calc(var(--rpx) * 16) calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 14);\n  background: #f5ead8; color: #7a5322; font-size: calc(var(--rpx) * 21); line-height: 1.6;\n}\n.server-toggle { margin-top: calc(var(--rpx) * 26); font-size: calc(var(--rpx) * 22); color: #6b7a73; display: flex; justify-content: space-between; }\n.server-box { margin-top: calc(var(--rpx) * 14); }\n\n.login-tabs {\n  display: flex; gap: calc(var(--rpx) * 8); padding: calc(var(--rpx) * 8); margin-bottom: calc(var(--rpx) * 24);\n  border-radius: calc(var(--rpx) * 18); background: #eef0ea;\n}\n.login-tab {\n  flex: 1; height: calc(var(--rpx) * 64); border-radius: calc(var(--rpx) * 13);\n  display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 25); color: #6b7a73;\n}\n.login-tab.active {\n  background: #ffffff; color: #17332a; font-weight: 650;\n  box-shadow: 0 calc(var(--rpx) * 2) calc(var(--rpx) * 8) rgba(18, 36, 31, 0.08);\n}\n.password-row { display: flex; align-items: center; gap: calc(var(--rpx) * 10); }\n.password-eye {\n  flex: 0 0 auto; height: calc(var(--rpx) * 92); padding: 0 calc(var(--rpx) * 16);\n  display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 23); color: #2f6b57;\n}\n.login-help {\n  margin-top: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 16) calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 14);\n  background: #f7f5ee; color: #6b7a73; font-size: calc(var(--rpx) * 21); line-height: 1.65;\n}\n\n.brand-mark-logo{width:calc(var(--rpx) * 136);height:calc(var(--rpx) * 136);border-radius:calc(var(--rpx) * 34);box-shadow:0 calc(var(--rpx) * 16) calc(var(--rpx) * 34) rgba(0,0,0,.28);}\n.wx-login-alt{margin-top:calc(var(--rpx) * 22);height:calc(var(--rpx) * 86);border-radius:calc(var(--rpx) * 16);border:calc(var(--rpx) * 1) solid rgba(47,107,87,.32);background:rgba(255,255,255,.72);display:flex;align-items:center;justify-content:center;font-size:calc(var(--rpx) * 28);color:#2f6b57;font-weight:600;}\n.wx-login-alt:active{opacity:.8;}\n",
render:function(__d){return __fl([__h("view",{class:"login-page"},__fl([__h("view",{class:"brand-block"},__fl([__h("image",{class:"brand-mark-logo",src:"assets/app-logo.png",mode:"aspectFill"},__fl([]),null),__h("view",{class:"brand-title"},__fl(["云班长"]),null),__h("view",{class:"brand-sub"},__fl(["云班长 · 服务站智能助手"]),null),__h("view",{class:"brand-line"},__fl([]),null),__h("view",{class:"brand-note"},__fl(["政策咨询 · 接待引导 · 陪伴提醒 · 远程照护"]),null)]),null),__fl([((__x[0](__d,{})) ? __h("view",{class:"card login-card"},__fl([__h("view",{class:"card-title"},__fl(["账号密码登录"]),null),__h("view",{class:"card-sub"},__fl(["已设置登录账号的用户可直接登录；账号由本人在“账号与安全”中设置。"]),null),__h("view",{class:"field-label"},__fl(["登录账号"]),null),__h("input",{id:"login-name",class:"input",value:__x[1](__d,{}),maxlength:"24",placeholder:"4–24 位字母、数字、下划线","onInput":"onLoginName"},__fl([]),null),__h("view",{class:"field-label"},__fl(["登录密码"]),null),__h("view",{class:"password-row"},__fl([__h("input",{id:"login-password",class:"input flex1",password:__x[2](__d,{}),value:__x[3](__d,{}),maxlength:"64",placeholder:"请输入密码","onInput":"onPassword"},__fl([]),null),__h("view",{class:"password-eye","onTap":"togglePassword"},__fl([(__s(__x[4](__d,{})))]),null)]),null),__h("button",{class:"btn btn-primary btn-block mt-20",loading:__x[5](__d,{}),"onTap":"doPasswordLogin"},__fl(["账号密码登录"]),null),__h("view",{class:"wx-login-alt","onTap":"doWechatLogin"},__fl(["微信一键登录"]),null),__h("view",{class:"login-help"},__fl(["忘记密码？可在“账号与安全”中重置，或联系服务站协助。"]),null)]),null) : null)]),__h("view",{class:"footer-note"},__fl(["云班长 · 示例服务站"]),null)]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (!checking);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loginName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!showPassword);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (password);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (showPassword ? '隐藏' : '显示');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (passwordLoading);}}}catch(err){return '';}}]
});
__page("pages/bind/index",{
cfg:{"navigationBarTitleText":"绑定设备","usingComponents":{}},
css:".code-input {\n  margin: calc(var(--rpx) * 28) 0;\n  height: calc(var(--rpx) * 112);\n  border-radius: calc(var(--rpx) * 20);\n  background: #f7f5ee;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.1);\n  text-align: center;\n  font-size: calc(var(--rpx) * 52);\n  font-weight: 700;\n  letter-spacing: calc(var(--rpx) * 16);\n  color: #24483c;\n}\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__h("view",{class:"hero"},__fl([__h("view",{class:"hero-title"},__fl(["绑定云班长"]),null),__h("view",{class:"hero-sub"},__fl(["向服务站索取 6 位绑定码"]),null),__h("view",{class:"hero-meta mt-8"},__fl(["绑定码一次性有效，默认 10 分钟内使用"]),null)]),null),__h("view",{class:"card mt-24"},__fl([__h("view",{class:"card-title"},__fl(["输入绑定码"]),null),__h("view",{class:"card-sub"},__fl(["绑定后可对话、遥控、设置提醒并授权家人"]),null),__h("input",{class:"code-input",type:"number",maxlength:"6",value:__x[0](__d,{}),placeholder:"000000","onInput":"onInput"},__fl([]),null),__h("button",{class:"btn btn-primary btn-block",loading:__x[1](__d,{}),"onTap":"submit"},__fl(["确认绑定"]),null)]),null),__h("view",{class:"card mt-24"},__fl([__h("view",{class:"card-title"},__fl(["从哪里获取？"]),null),__h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/building-2-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["服务站员工"]),null),__h("view",{class:"list-sub"},__fl(["员工在小程序“服务站工作台”生成绑定码"]),null)]),null)]),null),__h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/user-round-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["设备主人"]),null),__h("view",{class:"list-sub"},__fl(["主人在“家人与访客”中生成邀请码"]),null)]),null)]),null),__h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/settings-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl(["管理后台"]),null),__h("view",{class:"list-sub"},__fl(["管理员在设备页生成绑定码后转告您"]),null)]),null)]),null)]),null),__h("view",{class:"footer-note"},__fl(["绑定码错误次数过多会被临时限制"]),null)]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (code);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}}]
});
__page("pages/reminders/index",{
cfg:{"navigationBarTitleText":"提醒事项","usingComponents":{}},
css:"/* 使用全局样式与通用布局 */\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__fl([((__x[0](__d,{})) ? __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["＋"]),null),__h("view",{class:"empty-title"},__fl(["未绑定设备"]),null),__h("view",{class:"empty-sub"},__fl(["绑定后可让云班长按时提醒"]),null)]),null)]),null) : __fl([__h("view",{class:"card"},__fl([__h("view",{class:"between"},__fl([__h("view",{},__fl([__h("view",{class:"card-title"},__fl(["新增提醒"]),null),__h("view",{class:"card-sub"},__fl([(__s(__x[1](__d,{})) + " 会按时播报")]),null)]),null),__h("view",{class:"tag " + __s(__x[2](__d,{}))},__fl([(__s(__x[3](__d,{})))]),null)]),null),__h("view",{class:"field-label"},__fl(["提醒内容"]),null),__h("input",{class:"input",value:__x[4](__d,{}),maxlength:"120",placeholder:"例如：八点吃药、给女儿回电话","onInput":"onText"},__fl([]),null),__h("view",{class:"row gap-12 mt-16"},__fl([__h("picker",{mode:"date",value:__x[5](__d,{}),"onChange":"onDate"},__fl([__h("view",{class:"picker-field flex1"},__fl([(__s(__x[5](__d,{})) + " "),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null),__h("picker",{mode:"time",value:__x[6](__d,{}),"onChange":"onTime"},__fl([__h("view",{class:"picker-field flex1"},__fl([(__s(__x[6](__d,{})) + " "),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null)]),null),__h("view",{class:"field-label"},__fl(["重复"]),null),__h("picker",{mode:"selector",range:__x[7](__d,{}),rangeKey:"label","onChange":"pickRepeat"},__fl([__h("view",{class:"picker-field"},__fl([__h("text",{},__fl([(__s(__x[8](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null),__h("button",{class:"btn btn-primary btn-block mt-24",loading:__x[9](__d,{}),"onTap":"add"},__fl(["设置提醒"]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["已设置"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[10](__d,{})) + " 条")]),null)]),null),__fl([((__x[10](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[11](__d,{}),function(item,index,__s1){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/clock-3-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[12](__d,__s1)))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[13](__d,__s1)) + " · " + __s(__x[14](__d,__s1)))]),null)]),null),__h("view",{class:"tag tag-danger","data-id":__x[15](__d,__s1),"onTap":"remove"},__fl(["删除"]),null)]),String(item["id"]));},function(item,index,__s1){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/clock-3-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有提醒"]),null),__h("view",{class:"empty-sub"},__fl(["吃药、活动、家人联络都可以交给云班长"]),null)]),null)]),null))])]),null),__h("view",{class:"footer-note"},__fl(["提醒保存在机器人本机；设备离线时无法读取或新增。"]),null)]))])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (!device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.online ? 'tag-jade' : 'tag-danger');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.online ? '在线' : '离线');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (text);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (date);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (time);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (repeatOptions);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (repeatLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (saving);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (reminders.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (reminders);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.text);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.timeText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.repeatLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.id);}}}catch(err){return '';}}]
});
__page("pages/faces/index",{
cfg:{"navigationBarTitleText":"人脸记忆","usingComponents":{}},
css:"/* 使用全局样式与通用布局 */\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__fl([((__x[0](__d,{})) ? __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["＋"]),null),__h("view",{class:"empty-title"},__fl(["未绑定设备"]),null),__h("view",{class:"empty-sub"},__fl(["绑定后可录入家人人脸"]),null)]),null)]),null) : __fl([__h("view",{class:"hero"},__fl([__h("view",{class:"hero-title"},__fl(["让云班长记住家人"]),null),__h("view",{class:"hero-sub"},__fl(["识别成功后，云班长会主动叫出称呼并问候"]),null),__h("view",{class:"hero-meta mt-8"},__fl([(__s(__x[1](__d,{})) + " · " + __s(__x[2](__d,{})))]),null)]),null),__h("view",{class:"card mt-24"},__fl([__h("view",{class:"card-title"},__fl(["录入新的人脸"]),null),__h("view",{class:"card-sub"},__fl(["本人站在机器人正前方 1–2 米，按提示缓慢转头"]),null),__h("view",{class:"row gap-12 mt-16"},__fl([__h("input",{class:"input flex1",value:__x[3](__d,{}),maxlength:"20",placeholder:"称呼，例如：戎耀会","onInput":"onName"},__fl([]),null),__h("button",{class:"btn btn-copper btn-field",loading:__x[4](__d,{}),"onTap":"register"},__fl(["开始录入"]),null)]),null),__fl([((__x[5](__d,{})) ? __h("view",{class:"banner mt-16"},__fl([(__s(__x[5](__d,{})))]),null) : null)])]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["已录入"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[6](__d,{})) + " 人")]),null)]),null),__fl([((__x[6](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[7](__d,{}),function(item,index,__s1){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/scan-face-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[8](__d,__s1)))]),null),__h("view",{class:"list-sub"},__fl([("ID " + __s(__x[9](__d,__s1)))]),null)]),null),__h("view",{class:"tag tag-danger","data-id":__x[9](__d,__s1),"data-name":__x[10](__d,__s1),"onTap":"forget"},__fl(["删除"]),null)]),String(item["id"]));},function(item,index,__s1){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/scan-face-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有录入人脸"]),null),__h("view",{class:"empty-sub"},__fl(["录入后云班长可以主动问候家人"]),null)]),null)]),null))])]),null),__h("view",{class:"footer-note"},__fl(["人脸数据保存在机器人本机；删除后立即失效。"]),null)]))])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (!device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (device.online ? '在线' : '离线');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (registering);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (error);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (faces.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (faces);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.name || '未命名');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.id);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.name);}}}catch(err){return '';}}]
});
__page("pages/members/index",{
cfg:{"navigationBarTitleText":"家人与访客","usingComponents":{}},
css:".modal-mask {\n  position: fixed; inset: 0; z-index: 60;\n  background: rgba(18, 36, 31, 0.45);\n  display: flex; align-items: center; justify-content: center;\n  padding: calc(var(--rpx) * 48);\n}\n.modal-card {\n  width: 100%; max-width: calc(var(--rpx) * 560);\n  background: #ffffff; border-radius: calc(var(--rpx) * 28); padding: calc(var(--rpx) * 40) calc(var(--rpx) * 34) calc(var(--rpx) * 30);\n  box-shadow: 0 calc(var(--rpx) * 30) calc(var(--rpx) * 80) rgba(0, 0, 0, 0.24);\n}\n.modal-eyebrow { font-size: calc(var(--rpx) * 22); color: #8a5f27; letter-spacing: calc(var(--rpx) * 4); text-align: center; }\n.modal-code {\n  font-size: calc(var(--rpx) * 72); font-weight: 800; letter-spacing: calc(var(--rpx) * 14);\n  color: #24483c; text-align: center; margin: calc(var(--rpx) * 18) 0 calc(var(--rpx) * 8);\n  font-family: \"SF Mono\", Menlo, Consolas, monospace;\n}\n.modal-sub { text-align: center; color: #6b7a73; font-size: calc(var(--rpx) * 23); }\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__fl([((__x[0](__d,{})) ? __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["＋"]),null),__h("view",{class:"empty-title"},__fl(["未绑定设备"]),null),__h("view",{class:"empty-sub"},__fl(["绑定后可授权家人与访客"]),null)]),null)]),null) : __fl([__fl([((__x[1](__d,{})) ? __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/shield-check-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["仅主人或服务站员工可管理成员"]),null),__h("view",{class:"empty-sub"},__fl(["如需授权，请联系设备主人或服务站"]),null)]),null)]),null) : __fl([__h("view",{class:"card"},__fl([__h("view",{class:"card-title"},__fl(["生成邀请码"]),null),__h("view",{class:"card-sub"},__fl(["家人长期有效；访客到期自动失效，只能播报与字幕"]),null),__h("view",{class:"field-label"},__fl(["关系"]),null),__h("picker",{mode:"selector",range:__x[2](__d,{}),rangeKey:"label","onChange":"pickRelation"},__fl([__h("view",{class:"picker-field"},__fl([__h("text",{},__fl([(__s(__x[3](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null),__fl([((__x[4](__d,{})) ? __fl([__h("view",{class:"field-label"},__fl(["有效期"]),null),__h("picker",{mode:"selector",range:__x[5](__d,{}),rangeKey:"label","onChange":"pickTtl"},__fl([__h("view",{class:"picker-field"},__fl([__h("text",{},__fl([(__s(__x[6](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null)]) : null)]),__h("view",{class:"field-label"},__fl(["备注（可选）"]),null),__h("input",{class:"input",value:__x[7](__d,{}),maxlength:"40",placeholder:"例如：李师傅来访","onInput":"onNote"},__fl([]),null),__h("button",{class:"btn btn-primary btn-block mt-24",loading:__x[8](__d,{}),"onTap":"create"},__fl(["生成邀请码"]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["当前成员"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[9](__d,{})) + " 人")]),null)]),null),__fl([((__x[9](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[10](__d,{}),function(item,index,__s1){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/users-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[11](__d,__s1)) + " "),__h("text",{class:"tag tag-jade"},__fl([(__s(__x[12](__d,__s1)))]),null)]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[13](__d,__s1)))]),null)]),null),__fl([((__x[14](__d,__s1)) ? __h("view",{class:"tag tag-danger","data-id":__x[15](__d,__s1),"data-name":__x[16](__d,__s1),"onTap":"remove"},__fl(["移除"]),null) : null)])]),String(item["userId"]));},function(item,index,__s1){return String(item["userId"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/users-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["只有您一位成员"]),null),__h("view",{class:"empty-sub"},__fl(["生成邀请码邀请家人一起照护"]),null)]),null)]),null))])]),null),__fl([((__x[17](__d,{})) ? __h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["未使用邀请码"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[17](__d,{})) + " 个")]),null)]),null),__h("view",{class:"card"},__fl([__each(__x[18](__d,{}),function(item,index,__s2){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/ticket-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title mono"},__fl([(__s(__x[19](__d,__s2)))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[12](__d,__s2)) + " · " + __s(__x[13](__d,__s2)) + " 前有效")]),null)]),null)]),String(item["id"]));},function(item,index,__s2){return String(item["id"]);},{},"item","index")]),null)]),null) : null)])]))])]))]),__fl([((__x[20](__d,{})) ? __h("view",{class:"modal-mask","onTap":"closeModal"},__fl([__h("view",{class:"modal-card","onTap":"noop",stop:true},__fl([__h("view",{class:"modal-eyebrow"},__fl(["邀请码"]),null),__h("view",{class:"modal-code"},__fl([(__s(__x[21](__d,{})))]),null),__h("view",{class:"modal-sub"},__fl([(__s(__x[22](__d,{})) + " · " + __s(__x[23](__d,{})) + " 前有效")]),null),__h("button",{class:"btn btn-primary btn-block mt-24","onTap":"copyCode"},__fl(["复制邀请码"]),null),__h("button",{class:"btn btn-ghost btn-block mt-12","onTap":"closeModal"},__fl(["关闭"]),null)]),null)]),null) : null)])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (!device);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (denied);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (relations);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (relationLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (relation === 'visitor');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ttls);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ttlLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (note);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (creating);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (members.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (members);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.nickname || '微信用户');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.relationLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.expiryText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!item.isSelf);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.userId);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.nickname);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (codes.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (codes);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.code);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (modal);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (modal.code);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (modal.relationLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (modal.expiryText);}}}catch(err){return '';}}]
});
__page("pages/staff/index",{
cfg:{"navigationBarTitleText":"服务站工作台","usingComponents":{}},
css:".stat { text-align: center; padding: calc(var(--rpx) * 16) 0; background: #ffffff; border-radius: calc(var(--rpx) * 16); border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06); }\r\n.stat-value { font-size: calc(var(--rpx) * 34); font-weight: 700; color: #24483c; }\r\n.stat-label { font-size: calc(var(--rpx) * 20); color: #6b7a73; margin-top: calc(var(--rpx) * 2); }\r\n.modal-mask {\r\n  position: fixed; inset: 0; z-index: 60;\r\n  background: rgba(18, 36, 31, 0.45);\r\n  display: flex; align-items: center; justify-content: center; padding: calc(var(--rpx) * 48);\r\n}\r\n.modal-card { width: 100%; max-width: calc(var(--rpx) * 560); background: #ffffff; border-radius: calc(var(--rpx) * 28); padding: calc(var(--rpx) * 40) calc(var(--rpx) * 34) calc(var(--rpx) * 30); }\r\n.modal-eyebrow { font-size: calc(var(--rpx) * 22); color: #8a5f27; letter-spacing: calc(var(--rpx) * 2); text-align: center; }\r\n.modal-code {\r\n  font-size: calc(var(--rpx) * 72); font-weight: 800; letter-spacing: calc(var(--rpx) * 14); color: #24483c;\r\n  text-align: center; margin: calc(var(--rpx) * 18) 0 calc(var(--rpx) * 8); font-family: \"SF Mono\", Menlo, Consolas, monospace;\r\n}\r\n.modal-sub { text-align: center; color: #6b7a73; font-size: calc(var(--rpx) * 23); }\r\n.ticket-actions { display: flex; flex-direction: column; align-items: flex-end; gap: calc(var(--rpx) * 6); }\r\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__fl([((__x[0](__d,{})) ? __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/building-2-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["正在读取本站数据…"]),null)]),null)]),null) : ((__x[1](__d,{})) ? __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/shield-check-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["仅服务站员工可访问"]),null),__h("view",{class:"empty-sub"},__fl(["请联系管理员将账号设为员工并关联机构"]),null)]),null)]),null) : __fl([__h("view",{class:"hero"},__fl([__h("view",{class:"hero-title"},__fl([(__s(__x[2](__d,{})))]),null),__h("view",{class:"hero-sub"},__fl([(__s(__x[3](__d,{})) + " 台设备 · " + __s(__x[4](__d,{})) + " 台在线")]),null),__h("view",{class:"hero-meta mt-8"},__fl([("今日对话 " + __s(__x[5](__d,{})) + " · 待转人工 " + __s(__x[6](__d,{})))]),null)]),null),__h("view",{class:"grid-4 mt-24"},__fl([__h("view",{class:"stat"},__fl([__h("view",{class:"stat-value"},__fl([(__s(__x[4](__d,{})))]),null),__h("view",{class:"stat-label"},__fl(["在线"]),null)]),null),__h("view",{class:"stat"},__fl([__h("view",{class:"stat-value"},__fl([(__s(__x[7](__d,{})))]),null),__h("view",{class:"stat-label"},__fl(["待处理告警"]),null)]),null),__h("view",{class:"stat"},__fl([__h("view",{class:"stat-value"},__fl([(__s(__x[6](__d,{})))]),null),__h("view",{class:"stat-label"},__fl(["转人工"]),null)]),null),__h("view",{class:"stat"},__fl([__h("view",{class:"stat-value"},__fl([(__s(__x[8](__d,{})))]),null),__h("view",{class:"stat-label"},__fl(["有效邀请码"]),null)]),null)]),null),__fl([((__x[9](__d,{})) ? __h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["近 7 天服务旅程"]),null),__h("view",{class:"section-more"},__fl([("访客 " + __s(__x[10](__d,{})) + " 人")]),null)]),null),__h("view",{class:"card"},__fl([__h("view",{class:"grid-4"},__fl([__h("view",{class:"stat"},__fl([__h("view",{class:"stat-value"},__fl([(__s(__x[11](__d,{})))]),null),__h("view",{class:"stat-label"},__fl(["取号"]),null)]),null),__h("view",{class:"stat"},__fl([__h("view",{class:"stat-value"},__fl([(__s(__x[12](__d,{})))]),null),__h("view",{class:"stat-label"},__fl(["办结"]),null)]),null),__h("view",{class:"stat"},__fl([__h("view",{class:"stat-value"},__fl([(__s(__x[13](__d,{})))]),null),__h("view",{class:"stat-label"},__fl(["评价"]),null)]),null),__h("view",{class:"stat"},__fl([__h("view",{class:"stat-value"},__fl([(__s(__x[14](__d,{})))]),null),__h("view",{class:"stat-label"},__fl(["平均分"]),null)]),null)]),null),__h("view",{class:"tiny muted mt-12"},__fl([("取号→叫号 " + __s(__x[15](__d,{})) + "% · 叫号→办结 " + __s(__x[16](__d,{})) + "% · 办结→评价 " + __s(__x[17](__d,{})) + "%")]),null)]),null)]),null) : null)]),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["今日预约"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[18](__d,{})) + " 人")]),null)]),null),__fl([((__x[18](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[19](__d,{}),function(item,index,__s1){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/calendar-clock-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[20](__d,__s1)) + " · " + __s(__x[21](__d,__s1)) + " · " + __s(__x[22](__d,__s1)))]),null),__h("view",{class:"list-sub"},__fl([("预约码 " + __s(__x[23](__d,__s1)) + " · " + __s(__x[24](__d,__s1)))]),null)]),null),__h("view",{class:"ticket-actions"},__fl([__fl([((__x[25](__d,__s1)) ? __h("view",{class:"tag tag-jade","data-item":__x[26](__d,__s1),"data-action":"confirm","onTap":"appointmentAction"},__fl(["确认"]),null) : null)]),__fl([((__x[27](__d,__s1)) ? __h("view",{class:"tag tag-copper","data-item":__x[26](__d,__s1),"data-action":"checkin","onTap":"appointmentAction"},__fl(["签到"]),null) : null)]),__fl([((__x[28](__d,__s1)) ? __h("view",{class:"tag tag-jade","data-item":__x[26](__d,__s1),"data-action":"done","onTap":"appointmentAction"},__fl(["完成"]),null) : null)]),__fl([((__x[27](__d,__s1)) ? __h("view",{class:"tag tag-danger","data-item":__x[26](__d,__s1),"data-action":"cancel","onTap":"appointmentAction"},__fl(["取消"]),null) : null)])]),null)]),String(item["id"]));},function(item,index,__s1){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty small-empty"},__fl([__h("view",{class:"empty-title"},__fl(["今天还没有预约"]),null),__h("view",{class:"empty-sub"},__fl(["用户可在小程序“预约服务”提前选时段"]),null)]),null)]),null))])]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["排队叫号"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[29](__d,{})) + " 人进行中")]),null)]),null),__fl([((__x[29](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[30](__d,{}),function(item,index,__s2){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/ticket-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[31](__d,__s2)) + " · " + __s(__x[22](__d,__s2)))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[32](__d,__s2)) + " · " + __s(__x[24](__d,__s2)) + " · 前面 " + __s(__x[33](__d,__s2)) + " 位")]),null)]),null),__h("view",{class:"ticket-actions"},__fl([__fl([((__x[34](__d,__s2)) ? __h("view",{class:"tag tag-jade","data-item":__x[26](__d,__s2),"onTap":"callTicket"},__fl(["叫号"]),null) : null)]),__fl([((__x[35](__d,__s2)) ? __h("view",{class:"tag tag-jade","data-item":__x[26](__d,__s2),"data-action":"done","onTap":"ticketAction"},__fl(["完成"]),null) : null)]),__h("view",{class:"tag tag-danger","data-item":__x[26](__d,__s2),"data-action":"miss","onTap":"ticketAction"},__fl(["过号"]),null)]),null)]),String(item["id"]));},function(item,index,__s2){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty small-empty"},__fl([__h("view",{class:"empty-title"},__fl(["当前无人排队"]),null),__h("view",{class:"empty-sub"},__fl(["用户可在小程序“现场取号”"]),null)]),null)]),null))])]),null),__fl([((__x[36](__d,{})) ? __h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["最近评价"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[37](__d,{})) + " 条 · " + __s(__x[14](__d,{})) + " 分")]),null)]),null),__h("view",{class:"card"},__fl([__each(__x[38](__d,{}),function(item,index,__s3){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/heart-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[39](__d,__s3)))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[40](__d,__s3)))]),null)]),null)]),String(item["id"]));},function(item,index,__s3){return String(item["id"]);},{},"item","index")]),null)]),null) : null)]),__fl([((__x[41](__d,{})) ? __h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["今日节目单"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[41](__d,{})) + " 场")]),null)]),null),__h("view",{class:"card"},__fl([__each(__x[42](__d,{}),function(item,index,__s4){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/calendar-clock-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[43](__d,__s4)) + " · " + __s(__x[44](__d,__s4)))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[45](__d,__s4)) + " · " + __s(__x[24](__d,__s4)) + __s(__x[46](__d,__s4)))]),null)]),null),__h("button",{class:"btn btn-primary btn-sm","data-item":__x[26](__d,__s4),loading:__x[47](__d,__s4),"onTap":"runSchedule"},__fl(["开演"]),null)]),String(item["id"]));},function(item,index,__s4){return String(item["id"]);},{},"item","index")]),null)]),null) : null)]),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["本站设备"]),null),__h("view",{class:"section-more","onTap":"goBind"},__fl(["绑定新设备"]),null)]),null),__fl([((__x[3](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[48](__d,{}),function(item,index,__s5){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/" + __s(__x[49](__d,__s5)) + "-" + __s(__x[50](__d,__s5)) + ".png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[51](__d,__s5)))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[52](__d,__s5)) + " · " + __s(__x[53](__d,__s5)))]),null)]),null),__h("view",{class:"tag tag-jade","data-id":__x[54](__d,__s5),"onTap":"controlDevice"},__fl(["控制"]),null)]),String(item["id"]));},function(item,index,__s5){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/plus-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["本站还没有设备"]),null),__h("view",{class:"empty-sub"},__fl(["请管理员在后台登记并关联机构"]),null)]),null)]),null))])]),null),__h("view",{class:"section card"},__fl([__h("view",{class:"card-title"},__fl(["发放绑定码"]),null),__h("view",{class:"card-sub"},__fl(["主人长期有效；访客到期自动失效"]),null),__h("view",{class:"field-label"},__fl(["设备"]),null),__h("picker",{mode:"selector",range:__x[48](__d,{}),rangeKey:"name","onChange":"pickDevice"},__fl([__h("view",{class:"picker-field"},__fl([__h("text",{},__fl([(__s(__x[55](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null),__h("view",{class:"field-label"},__fl(["关系"]),null),__h("picker",{mode:"selector",range:__x[56](__d,{}),rangeKey:"label","onChange":"pickRelation"},__fl([__h("view",{class:"picker-field"},__fl([__h("text",{},__fl([(__s(__x[57](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null),__fl([((__x[58](__d,{})) ? __fl([__h("view",{class:"field-label"},__fl(["有效期"]),null),__h("picker",{mode:"selector",range:__x[59](__d,{}),rangeKey:"label","onChange":"pickTtl"},__fl([__h("view",{class:"picker-field"},__fl([__h("text",{},__fl([(__s(__x[60](__d,{})))]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null)]) : null)]),__h("view",{class:"field-label"},__fl(["备注（可选）"]),null),__h("input",{class:"input",value:__x[61](__d,{}),maxlength:"40",placeholder:"例如：新到访老兵","onInput":"onNote"},__fl([]),null),__h("button",{class:"btn btn-primary btn-block mt-24",loading:__x[62](__d,{}),"onTap":"issue"},__fl(["生成绑定码"]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["待处理告警"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[63](__d,{})))]),null)]),null),__fl([((__x[63](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[64](__d,{}),function(item,index,__s6){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/alert-triangle-copper.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[65](__d,__s6)))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[45](__d,__s6)) + " · " + __s(__x[66](__d,__s6)))]),null)]),null),__h("view",{class:"tag tag-danger"},__fl([(__s(__x[67](__d,__s6)))]),null),__h("view",{class:"tag tag-jade","data-id":__x[54](__d,__s6),"onTap":"resolveAlert"},__fl(["处理"]),null)]),String(item["id"]));},function(item,index,__s6){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["安"]),null),__h("view",{class:"empty-title"},__fl(["暂无待处理告警"]),null)]),null)]),null))])]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["转人工工单"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[68](__d,{})))]),null)]),null),__fl([((__x[68](__d,{})) ? __h("view",{class:"card"},__fl([__each(__x[69](__d,{}),function(item,index,__s7){return __h("view",{class:"list-item"},__fl([__h("view",{class:"list-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/clipboard-list-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"list-title"},__fl([(__s(__x[70](__d,__s7)))]),null),__h("view",{class:"list-sub"},__fl([(__s(__x[45](__d,__s7)) + " · " + __s(__x[66](__d,__s7)) + __s(__x[71](__d,__s7)))]),null)]),null),__h("view",{class:"tag tag-jade","data-id":__x[54](__d,__s7),"onTap":"resolveHandoff"},__fl(["处理"]),null)]),String(item["id"]));},function(item,index,__s7){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["单"]),null),__h("view",{class:"empty-title"},__fl(["暂无待处理工单"]),null)]),null)]),null))])]),null)])))]),__fl([((__x[72](__d,{})) ? __h("view",{class:"modal-mask","onTap":"closeModal"},__fl([__h("view",{class:"modal-card","onTap":"noop",stop:true},__fl([__h("view",{class:"modal-eyebrow"},__fl([("邀请码 · " + __s(__x[73](__d,{})))]),null),__h("view",{class:"modal-code"},__fl([(__s(__x[74](__d,{})))]),null),__h("view",{class:"modal-sub"},__fl([(__s(__x[75](__d,{})) + " · " + __s(__x[76](__d,{})) + " 前有效")]),null),__h("button",{class:"btn btn-primary btn-block mt-24","onTap":"copyCode"},__fl(["复制邀请码"]),null),__h("button",{class:"btn btn-ghost btn-block mt-12","onTap":"closeModal"},__fl(["关闭"]),null)]),null)]),null) : null)])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (denied);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.org ? overview.org.name : '服务站工作台');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.devices.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.stats.online);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.stats.todayTurns);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.stats.pendingHandoffs);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.stats.openAlerts);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.stats.activeCodes);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (journey);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (journey.funnel.visitors);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (journey.funnel.tickets);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (journey.funnel.completed);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (journey.funnel.reviewed);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (journey.reviews.avg);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (journey.conversion.ticketToCall);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (journey.conversion.callToDone);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (journey.conversion.doneToReview);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (appointments.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (appointments);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.slot);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.name || '未留姓名');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.serviceLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.code);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.statusText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.status === 'booked');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.status === 'booked' || item.status === 'confirmed');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.status === 'checked_in');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (tickets.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (tickets);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.ticketNo);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.personName || '未留姓名');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.position);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.status === 'waiting');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.status === 'called' || item.status === 'serving');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (journey && journey.reviews.count);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (journey.reviews.count);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (recentReviews);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.stars);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.comment || '未填写文字评价');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.schedules.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.schedules);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.timeOfDay);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.programName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.deviceName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.lastRunDate ? ' · 今日已触发' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (runningSchedule === item.id);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.devices);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.online ? 'cpu' : 'wifi-off');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.online ? 'jade' : 'muted');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.stateText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.persona ? item.persona.name : '未配置角色');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.id);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (selectedDeviceName || '请选择设备');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (relations);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (relationLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (relation === 'visitor');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ttls);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (ttlLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (note);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (issuing);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.alerts.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.alerts);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.message);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.timeText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.severityLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.handoffs.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (overview.handoffs);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.reason || '需要人工协助');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.ticket ? ' · ' + item.ticket : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (modal);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (modal.deviceName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (modal.code);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (modal.relationLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (modal.expiryText);}}}catch(err){return '';}}]
});
__page("pages/favorites/index",{
cfg:{"navigationBarTitleText":"我的收藏"},
css:".fav-head { display: flex; align-items: flex-end; justify-content: space-between; padding: calc(var(--rpx) * 8) calc(var(--rpx) * 4) calc(var(--rpx) * 20); }\n.fav-title-main { font-size: calc(var(--rpx) * 40); font-weight: 700; color: #213a30; letter-spacing: calc(var(--rpx) * 1); }\n.fav-sub-main { margin-top: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 24); color: #7b8a82; }\n.fav-link { font-size: calc(var(--rpx) * 24); color: #2f6b57; }\n.fav-row { display: flex; align-items: center; padding: calc(var(--rpx) * 22) calc(var(--rpx) * 4); border-bottom: calc(var(--rpx) * 1) solid #eee7d8; }\n.fav-row:last-child { border-bottom: none; }\n.fav-main { flex: 1; min-width: 0; margin-right: calc(var(--rpx) * 16); }\n.fav-title { font-size: calc(var(--rpx) * 28); color: #2b3f36; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.fav-sub { margin-top: calc(var(--rpx) * 6); font-size: calc(var(--rpx) * 22); color: #8b9891; }\n",
render:function(__d){return __fl([__h("view",{class:"page"},__fl([__h("view",{class:"fav-head"},__fl([__h("view",{},__fl([__h("view",{class:"fav-title-main"},__fl(["我的收藏"]),null),__h("view",{class:"fav-sub-main"},__fl(["节目、表情与动作，一处直达"]),null)]),null),__h("view",{class:"fav-link","onTap":"goShows"},__fl(["去节目库 ›"]),null)]),null),__fl([((__x[0](__d,{})) ? __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-title"},__fl(["正在整理收藏…"]),null)]),null)]),null) : ((__x[1](__d,{})) ? __h("view",{class:"card"},__fl([__h("view",{class:"empty"},__fl([__h("view",{class:"empty-mark"},__fl(["藏"]),null),__h("view",{class:"empty-title"},__fl(["还没有收藏"]),null),__h("view",{class:"empty-sub"},__fl(["在节目库点亮星标，或从控制台收藏常用表情与动作"]),null),__h("button",{class:"btn btn-primary btn-sm",style:"margin-top: calc(var(--rpx) * 24)","onTap":"goShows"},__fl(["去节目库"]),null)]),null)]),null) : __h("view",{class:"card"},__fl([__each(__x[2](__d,{}),function(item,index,__s1){return __h("view",{class:"fav-row"},__fl([__h("view",{class:"fav-main"},__fl([__h("view",{class:"fav-title"},__fl([(__s(__x[3](__d,__s1)))]),null),__h("view",{class:"fav-sub"},__fl([(__s(__x[4](__d,__s1)) + " · " + __s(__x[5](__d,__s1)))]),null)]),null),__h("view",{class:"tag tag-jade","data-id":__x[6](__d,__s1),"onTap":"use"},__fl([(__s(__x[7](__d,__s1)))]),null),__h("view",{class:"tag tag-danger","data-id":__x[6](__d,__s1),"onTap":"remove"},__fl(["删除"]),null)]),String(item["id"]));},function(item,index,__s1){return String(item["id"]);},{},"item","index")]),null)))])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!favorites.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (favorites);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.title);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.kindLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.refId);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.id);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (busy === item.title ? '执行中' : '使用');}}}catch(err){return '';}}]
});
__page("pages/guide/index",{
cfg:{"navigationBarTitleText":"使用帮助"},
css:".help-page { padding-bottom: calc(var(--rpx) * 68); }\n\n.help-hero {\n  position: relative;\n  overflow: hidden;\n  padding: calc(var(--rpx) * 34) calc(var(--rpx) * 30) calc(var(--rpx) * 28);\n  border-radius: calc(var(--rpx) * 30);\n  color: #f5f1e7;\n  background:\n    radial-gradient(calc(var(--rpx) * 380) calc(var(--rpx) * 240) at 94% -10%, rgba(217, 176, 113, 0.28), rgba(217, 176, 113, 0) 68%),\n    linear-gradient(150deg, #11251e 0%, #1d3b30 60%, #2d5845 100%);\n  box-shadow: 0 calc(var(--rpx) * 18) calc(var(--rpx) * 44) rgba(18, 36, 31, 0.22);\n}\n.help-orbit {\n  position: absolute; width: calc(var(--rpx) * 240); height: calc(var(--rpx) * 240); right: calc(var(--rpx) * -90); bottom: calc(var(--rpx) * -120);\n  border-radius: 50%; border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.22);\n}\n.help-kicker { position: relative; z-index: 2; font-size: calc(var(--rpx) * 17); letter-spacing: calc(var(--rpx) * 2); color: #a9bfb4; }\n.help-title { position: relative; z-index: 2; margin-top: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 44); font-weight: 750; letter-spacing: calc(var(--rpx) * 2); }\n.help-sub { position: relative; z-index: 2; margin-top: calc(var(--rpx) * 12); font-size: calc(var(--rpx) * 24); line-height: 1.65; color: #c7d8ce; }\n.help-meta { position: relative; z-index: 2; display: flex; align-items: center; gap: calc(var(--rpx) * 10); margin-top: calc(var(--rpx) * 22); font-size: calc(var(--rpx) * 20); color: #d8c6a4; }\n.help-dot { color: #7b9487; }\n\n.section { margin-top: calc(var(--rpx) * 28); }\n.starter-list {\n  padding: calc(var(--rpx) * 4) calc(var(--rpx) * 22); border-radius: calc(var(--rpx) * 22); background: #ffffff;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.07);\n  box-shadow: 0 calc(var(--rpx) * 8) calc(var(--rpx) * 22) rgba(18, 36, 31, 0.04);\n}\n.starter-row { display: flex; align-items: flex-start; gap: calc(var(--rpx) * 14); padding: calc(var(--rpx) * 20) 0; position: relative; }\n.starter-no {\n  flex: 0 0 calc(var(--rpx) * 52); height: calc(var(--rpx) * 44); border-radius: calc(var(--rpx) * 14);\n  display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 21); font-weight: 700; color: #a8732f; background: #f6eddd;\n  font-family: \"SF Mono\", Menlo, monospace;\n}\n.starter-line { position: absolute; left: calc(var(--rpx) * 47); top: calc(var(--rpx) * 64); bottom: calc(var(--rpx) * -6); width: calc(var(--rpx) * 1); background: #ede4d3; }\n.starter-row:last-child .starter-line { display: none; }\n.starter-title { font-size: calc(var(--rpx) * 26); font-weight: 650; color: #243d32; }\n.starter-desc { margin-top: calc(var(--rpx) * 3); font-size: calc(var(--rpx) * 22); line-height: 1.55; color: #74827a; }\n\n.quick-grid { display: grid; grid-template-columns: 1fr 1fr; gap: calc(var(--rpx) * 14); }\n.quick-card {\n  padding: calc(var(--rpx) * 22) calc(var(--rpx) * 20); border-radius: calc(var(--rpx) * 22); background: #ffffff;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06);\n  box-shadow: 0 calc(var(--rpx) * 8) calc(var(--rpx) * 22) rgba(18, 36, 31, 0.04);\n}\n.quick-icon {\n  width: calc(var(--rpx) * 56); height: calc(var(--rpx) * 56); border-radius: calc(var(--rpx) * 17); margin-bottom: calc(var(--rpx) * 12);\n  display: flex; align-items: center; justify-content: center; background: #e9f1ec;\n}\n.quick-title { font-size: calc(var(--rpx) * 26); font-weight: 650; color: #1d362c; }\n.quick-sub { margin-top: calc(var(--rpx) * 3); font-size: calc(var(--rpx) * 21); line-height: 1.45; color: #7c8981; }\n\n.faq-list { display: flex; flex-direction: column; gap: calc(var(--rpx) * 12); }\n.faq-card {\n  border-radius: calc(var(--rpx) * 22); background: #ffffff; overflow: hidden;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.07);\n  box-shadow: 0 calc(var(--rpx) * 6) calc(var(--rpx) * 18) rgba(18, 36, 31, 0.04);\n}\n.faq-card.open { border-color: rgba(47, 107, 87, 0.22); box-shadow: 0 calc(var(--rpx) * 12) calc(var(--rpx) * 28) rgba(47, 107, 87, 0.08); }\n.faq-head { display: flex; align-items: center; gap: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 22) calc(var(--rpx) * 22); }\n.faq-title { font-size: calc(var(--rpx) * 27); font-weight: 650; color: #243d32; }\n.faq-summary { margin-top: calc(var(--rpx) * 3); font-size: calc(var(--rpx) * 21); color: #7d8a82; }\n.faq-chevron {\n  flex: 0 0 calc(var(--rpx) * 44); height: calc(var(--rpx) * 44); border-radius: calc(var(--rpx) * 14);\n  display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 26); color: #2f6b57; background: #eef4f0;\n}\n.faq-body { padding: 0 calc(var(--rpx) * 22) calc(var(--rpx) * 18); border-top: calc(var(--rpx) * 1) solid #eef1ec; }\n.faq-tip { display: flex; align-items: flex-start; gap: calc(var(--rpx) * 12); padding-top: calc(var(--rpx) * 16); }\n.faq-bullet { width: calc(var(--rpx) * 10); height: calc(var(--rpx) * 10); margin-top: calc(var(--rpx) * 14); border-radius: 50%; background: #c9a45c; flex: none; }\n.faq-text { flex: 1; font-size: calc(var(--rpx) * 23); line-height: 1.7; color: #40554a; }\n\n.help-contact {\n  margin-top: calc(var(--rpx) * 30); padding: calc(var(--rpx) * 28); border-radius: calc(var(--rpx) * 24);\n  background: linear-gradient(150deg, #2b2117, #4a331c 68%, #63421f);\n  color: #f8f2e6;\n  box-shadow: 0 calc(var(--rpx) * 16) calc(var(--rpx) * 36) rgba(74, 51, 28, 0.22);\n}\n.help-contact-title { font-size: calc(var(--rpx) * 30); font-weight: 700; }\n.help-contact-sub { margin-top: calc(var(--rpx) * 6); font-size: calc(var(--rpx) * 23); line-height: 1.6; color: #dfcbb0; }\n.help-contact .btn-primary {\n  background: #f0d9b5; color: #3a2a15;\n  box-shadow: 0 calc(var(--rpx) * 10) calc(var(--rpx) * 22) rgba(20, 12, 4, 0.18);\n}\n.help-foot { margin-top: calc(var(--rpx) * 24); padding: 0 calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 21); line-height: 1.65; color: #95a19a; }\n",
render:function(__d){return __fl([__h("view",{class:"page help-page"},__fl([__h("view",{class:"help-hero"},__fl([__h("view",{class:"help-orbit"},__fl([]),null),__h("view",{class:"help-kicker"},__fl(["HELP CENTER · 云班长"]),null),__h("view",{class:"help-title"},__fl(["使用帮助"]),null),__h("view",{class:"help-sub"},__fl(["从第一次绑定到日常使用，按场景找到答案；不确定时可以直接联系服务站。"]),null),__h("view",{class:"help-meta"},__fl([__h("text",{},__fl(["6 类场景"]),null),__h("text",{class:"help-dot"},__fl(["·"]),null),__h("text",{},__fl(["操作步骤"]),null),__h("text",{class:"help-dot"},__fl(["·"]),null),__h("text",{},__fl(["隐私说明"]),null)]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["快速上手"]),null),__h("view",{class:"section-more"},__fl(["4 步开始"]),null)]),null),__h("view",{class:"starter-list"},__fl([__each(__x[0](__d,{}),function(item,index,__s1){return __h("view",{class:"starter-row"},__fl([__h("view",{class:"starter-no"},__fl([(__s(__x[1](__d,__s1)))]),null),__h("view",{class:"starter-line"},__fl([]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"starter-title"},__fl([(__s(__x[2](__d,__s1)))]),null),__h("view",{class:"starter-desc"},__fl([(__s(__x[3](__d,__s1)))]),null)]),null)]),String(item["step"]));},function(item,index,__s1){return String(item["step"]);},{},"item","index")]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["常用入口"]),null)]),null),__h("view",{class:"quick-grid"},__fl([__each(__x[4](__d,{}),function(item,index,__s2){return __h("view",{class:"quick-card","data-url":__x[5](__d,__s2),"onTap":"goLink"},__fl([__h("view",{class:"quick-icon"},__fl([__h("image",{class:"ico-md",src:__x[6](__d,__s2)},__fl([]),null)]),null),__h("view",{class:"quick-title"},__fl([(__s(__x[2](__d,__s2)))]),null),__h("view",{class:"quick-sub"},__fl([(__s(__x[3](__d,__s2)))]),null)]),String(item["title"]));},function(item,index,__s2){return String(item["title"]);},{},"item","index")]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["按场景查找"]),null),__h("view",{class:"section-more"},__fl(["点开查看"]),null)]),null),__h("view",{class:"faq-list"},__fl([__each(__x[7](__d,{}),function(item,index,__s3){return __h("view",{class:"faq-card " + __s(__x[8](__d,__s3))},__fl([__h("view",{class:"faq-head","data-index":__x[9](__d,__s3),"onTap":"toggle"},__fl([__h("view",{class:"flex1"},__fl([__h("view",{class:"faq-title"},__fl([(__s(__x[2](__d,__s3)))]),null),__h("view",{class:"faq-summary"},__fl([(__s(__x[10](__d,__s3)))]),null)]),null),__h("view",{class:"faq-chevron"},__fl([(__s(__x[11](__d,__s3)))]),null)]),null),__fl([((__x[12](__d,__s3)) ? __h("view",{class:"faq-body"},__fl([__each(__x[13](__d,__s3),function(tip,index,__s4){return __h("view",{class:"faq-tip"},__fl([__h("view",{class:"faq-bullet"},__fl([]),null),__h("view",{class:"faq-text"},__fl([(__s(__x[14](__d,__s4)))]),null)]),String(tip));},function(tip,index,__s4){return String(tip);},__s3,"tip","index")]),null) : null)])]),String(item["title"]));},function(item,index,__s3){return String(item["title"]);},{},"item","index")]),null)]),null),__h("view",{class:"help-contact"},__fl([__h("view",{class:"help-contact-title"},__fl(["仍然找不到答案？"]),null),__h("view",{class:"help-contact-sub"},__fl(["在线登记后进入服务站待办，员工可按站内流程跟进。"]),null),__h("button",{class:"btn btn-primary btn-block mt-16","onTap":"goContact"},__fl(["联系服务站"]),null)]),null),__h("view",{class:"help-foot"},__fl(["不同服务站的唤醒词、角色与可用功能可能不同，以现场设置和后台配置为准。"]),null)]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (starters);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.step);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.title);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.desc);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (links);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.url);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.icon);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (sections);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (active === index ? 'open' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (index);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.summary);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (active === index ? '−' : '+');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (active === index);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.tips);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (tip);}}}catch(err){return '';}}]
});
__page("pages/about/index",{
cfg:{"navigationBarTitleText":"关于云班长"},
css:".about-page { padding-bottom: calc(var(--rpx) * 64); }\n\n.about-hero {\n  position: relative;\n  overflow: hidden;\n  padding: calc(var(--rpx) * 36) calc(var(--rpx) * 32) calc(var(--rpx) * 32);\n  border-radius: calc(var(--rpx) * 32);\n  color: #f4f0e6;\n  background:\n    radial-gradient(calc(var(--rpx) * 420) calc(var(--rpx) * 260) at 92% -8%, rgba(217, 176, 113, 0.28), rgba(217, 176, 113, 0) 64%),\n    linear-gradient(150deg, #0f211b 0%, #1a382d 58%, #285541 100%);\n  box-shadow: 0 calc(var(--rpx) * 20) calc(var(--rpx) * 48) rgba(18, 36, 31, 0.24);\n}\n.about-orbit { position: absolute; border-radius: 50%; pointer-events: none; }\n.orbit-a { width: calc(var(--rpx) * 260); height: calc(var(--rpx) * 260); right: calc(var(--rpx) * -110); bottom: calc(var(--rpx) * -120); border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.22); }\n.orbit-b { width: calc(var(--rpx) * 150); height: calc(var(--rpx) * 150); right: calc(var(--rpx) * 56); bottom: calc(var(--rpx) * 10); border: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.12); }\n.about-brand { position: relative; z-index: 2; display: flex; align-items: center; gap: calc(var(--rpx) * 18); }\n.about-mark {\n  width: calc(var(--rpx) * 92); height: calc(var(--rpx) * 92); border-radius: calc(var(--rpx) * 28); flex: none;\n  display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 40); font-weight: 800; color: #12241f;\n  background: linear-gradient(145deg, #e4c184, #b77d38);\n  box-shadow: inset 0 0 0 calc(var(--rpx) * 2) rgba(255, 255, 255, 0.3);\n}\n.about-kicker { font-size: calc(var(--rpx) * 17); letter-spacing: calc(var(--rpx) * 2); color: #9db5a9; }\n.about-title { font-size: calc(var(--rpx) * 44); font-weight: 750; letter-spacing: calc(var(--rpx) * 2); margin-top: calc(var(--rpx) * 2); }\n.about-lede { position: relative; z-index: 2; margin-top: calc(var(--rpx) * 26); font-size: calc(var(--rpx) * 25); line-height: 1.7; color: #c9d9d0; }\n.about-tags { position: relative; z-index: 2; display: flex; flex-wrap: wrap; gap: calc(var(--rpx) * 10); margin-top: calc(var(--rpx) * 24); }\n.about-tag {\n  padding: calc(var(--rpx) * 6) calc(var(--rpx) * 16); border-radius: calc(var(--rpx) * 18); font-size: calc(var(--rpx) * 20);\n  color: #e8d5b0; background: rgba(255, 255, 255, 0.1);\n  border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.22);\n}\n\n.capability-grid { display: grid; grid-template-columns: 1fr 1fr; gap: calc(var(--rpx) * 14); }\n.capability-card {\n  padding: calc(var(--rpx) * 22) calc(var(--rpx) * 20) calc(var(--rpx) * 20); border-radius: calc(var(--rpx) * 22); background: #ffffff;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06);\n  box-shadow: 0 calc(var(--rpx) * 10) calc(var(--rpx) * 26) rgba(18, 36, 31, 0.05);\n}\n.capability-icon {\n  width: calc(var(--rpx) * 58); height: calc(var(--rpx) * 58); border-radius: calc(var(--rpx) * 18);\n  display: flex; align-items: center; justify-content: center;\n  background: #e9f1ec; margin-bottom: calc(var(--rpx) * 14);\n}\n.capability-title { font-size: calc(var(--rpx) * 28); font-weight: 680; color: #1d362c; }\n.capability-desc { margin-top: calc(var(--rpx) * 6); font-size: calc(var(--rpx) * 22); line-height: 1.55; color: #74827a; }\n\n.principle-card { padding: calc(var(--rpx) * 10) calc(var(--rpx) * 26); }\n.principle-row { display: flex; align-items: flex-start; gap: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 20) 0; border-bottom: calc(var(--rpx) * 1) solid #eef1ec; }\n.principle-row:last-child { border-bottom: none; }\n.principle-index {\n  flex: 0 0 calc(var(--rpx) * 40); height: calc(var(--rpx) * 40); border-radius: calc(var(--rpx) * 12);\n  display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 21); font-weight: 700; color: #a8732f; background: #f6eddd;\n}\n.principle-text { flex: 1; font-size: calc(var(--rpx) * 24); line-height: 1.65; color: #40554a; }\n\n.info-card { padding: calc(var(--rpx) * 8) calc(var(--rpx) * 26); }\n.info-row { display: flex; align-items: flex-start; gap: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 18) 0; border-bottom: calc(var(--rpx) * 1) solid #eef1ec; }\n.info-row:last-child { border-bottom: none; }\n.info-label { flex: 0 0 calc(var(--rpx) * 150); font-size: calc(var(--rpx) * 23); color: #849188; }\n.info-value { flex: 1; font-size: calc(var(--rpx) * 24); line-height: 1.55; color: #253d33; text-align: right; }\n\n.about-actions { display: flex; gap: calc(var(--rpx) * 16); margin-top: calc(var(--rpx) * 30); }\n.about-actions .btn { flex: 1; }\n.about-foot { margin-top: calc(var(--rpx) * 26); padding: 0 calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 21); line-height: 1.65; color: #95a19a; }\n",
render:function(__d){return __fl([__h("view",{class:"page about-page"},__fl([__h("view",{class:"about-hero"},__fl([__h("view",{class:"about-orbit orbit-a"},__fl([]),null),__h("view",{class:"about-orbit orbit-b"},__fl([]),null),__h("view",{class:"about-brand"},__fl([__h("view",{class:"about-mark"},__fl(["云"]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"about-kicker"},__fl(["UBT COMPANION · SERVICE STATION"]),null),__h("view",{class:"about-title"},__fl(["云班长"]),null)]),null)]),null),__h("view",{class:"about-lede"},__fl(["面向退役军人服务站的数字员工，把政策咨询、办事引导、陪伴互动和站内协同放在一个入口里。"]),null),__h("view",{class:"about-tags"},__fl([__h("view",{class:"about-tag"},__fl(["服务站数字员工"]),null),__h("view",{class:"about-tag"},__fl(["事实可追溯"]),null),__h("view",{class:"about-tag"},__fl([("v" + __s(__x[0](__d,{})))]),null)]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["云班长能做什么"]),null)]),null),__h("view",{class:"capability-grid"},__fl([__each(__x[1](__d,{}),function(item,index,__s1){return __h("view",{class:"capability-card"},__fl([__h("view",{class:"capability-icon"},__fl([__h("image",{class:"ico-md",src:__x[2](__d,__s1)},__fl([]),null)]),null),__h("view",{class:"capability-title"},__fl([(__s(__x[3](__d,__s1)))]),null),__h("view",{class:"capability-desc"},__fl([(__s(__x[4](__d,__s1)))]),null)]),String(item["title"]));},function(item,index,__s1){return String(item["title"]);},{},"item","index")]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["我们坚持的边界"]),null),__h("view",{class:"section-more"},__fl(["诚实、可用、可撤回"]),null)]),null),__h("view",{class:"card principle-card"},__fl([__each(__x[5](__d,{}),function(item,index,__s2){return __h("view",{class:"principle-row"},__fl([__h("view",{class:"principle-index"},__fl([(__s(__x[6](__d,__s2)))]),null),__h("view",{class:"principle-text"},__fl([(__s(__x[7](__d,__s2)))]),null)]),String(item));},function(item,index,__s2){return String(item);},{},"item","index")]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["当前连接"]),null)]),null),__h("view",{class:"card info-card"},__fl([__h("view",{class:"info-row"},__fl([__h("text",{class:"info-label"},__fl(["当前服务站"]),null),__h("text",{class:"info-value"},__fl([(__s(__x[8](__d,{})))]),null)]),null),__h("view",{class:"info-row"},__fl([__h("text",{class:"info-label"},__fl(["绑定设备"]),null),__h("text",{class:"info-value"},__fl([(__s(__x[9](__d,{})))]),null)]),null),__h("view",{class:"info-row"},__fl([__h("text",{class:"info-label"},__fl(["客户端"]),null),__h("text",{class:"info-value"},__fl(["云班长 · ubt-Companion 用户端"]),null)]),null),__h("view",{class:"info-row"},__fl([__h("text",{class:"info-label"},__fl(["版本"]),null),__h("text",{class:"info-value"},__fl([("v" + __s(__x[0](__d,{})))]),null)]),null),__h("view",{class:"info-row"},__fl([__h("text",{class:"info-label"},__fl(["数据说明"]),null),__h("text",{class:"info-value"},__fl(["账号、服务与审计由服务站统一管理"]),null)]),null)]),null)]),null),__h("view",{class:"about-actions"},__fl([__h("button",{class:"btn btn-primary flex1","onTap":"goHelp"},__fl(["使用帮助"]),null),__h("button",{class:"btn btn-ghost flex1","onTap":"goContact"},__fl(["联系服务站"]),null)]),null),__h("view",{class:"about-foot"},__fl(["云班长不会替代工作人员作出最终办理决定；具体政策与材料以服务站现场和正式文件为准。"]),null)]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (version);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (capabilities);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.icon);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.title);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.desc);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (principles);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (index + 1);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (stationName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (deviceText);}}}catch(err){return '';}}]
});
__page("pages/feedback/index",{
cfg:{"navigationBarTitleText":"意见反馈"},
css:".feedback-page { padding-bottom: calc(var(--rpx) * 68); }\n\n.feedback-hero {\n  position: relative;\n  overflow: hidden;\n  padding: calc(var(--rpx) * 34) calc(var(--rpx) * 30) calc(var(--rpx) * 28);\n  border-radius: calc(var(--rpx) * 30);\n  color: #f5f1e7;\n  background:\n    radial-gradient(calc(var(--rpx) * 360) calc(var(--rpx) * 220) at 92% -10%, rgba(217, 176, 113, 0.3), rgba(217, 176, 113, 0) 68%),\n    linear-gradient(150deg, #11251e 0%, #1f3d31 62%, #305c48 100%);\n  box-shadow: 0 calc(var(--rpx) * 18) calc(var(--rpx) * 44) rgba(18, 36, 31, 0.22);\n}\n.feedback-kicker { font-size: calc(var(--rpx) * 17); letter-spacing: calc(var(--rpx) * 2); color: #a9bfb4; }\n.feedback-title { margin-top: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 44); font-weight: 750; letter-spacing: calc(var(--rpx) * 2); }\n.feedback-sub { margin-top: calc(var(--rpx) * 10); font-size: calc(var(--rpx) * 24); line-height: 1.65; color: #c7d8ce; }\n.feedback-steps { display: flex; align-items: center; gap: calc(var(--rpx) * 8); margin-top: calc(var(--rpx) * 26); }\n.feedback-step { display: flex; align-items: center; gap: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 20); color: #d7e3dc; white-space: nowrap; }\n.step-no {\n  width: calc(var(--rpx) * 34); height: calc(var(--rpx) * 34); border-radius: 50%; display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 19); font-weight: 700; color: #3a2a15; background: #d9b071;\n}\n.step-line { flex: 1; height: calc(var(--rpx) * 1); background: rgba(255, 255, 255, 0.16); }\n\n.section { margin-top: calc(var(--rpx) * 28); }\n.counter { font-size: calc(var(--rpx) * 21); color: #8a978f; }\n.counter.warn { color: #a8732f; }\n\n.category-grid { display: grid; grid-template-columns: 1fr 1fr; gap: calc(var(--rpx) * 12); }\n.category-card {\n  display: flex; align-items: flex-start; gap: calc(var(--rpx) * 12);\n  padding: calc(var(--rpx) * 20) calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 20); background: #ffffff;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.08);\n  box-shadow: 0 calc(var(--rpx) * 6) calc(var(--rpx) * 18) rgba(18, 36, 31, 0.04);\n}\n.category-card.active { border-color: #2f6b57; background: #f4f9f6; box-shadow: 0 calc(var(--rpx) * 10) calc(var(--rpx) * 24) rgba(47, 107, 87, 0.12); }\n.category-radio {\n  flex: 0 0 calc(var(--rpx) * 32); height: calc(var(--rpx) * 32); margin-top: calc(var(--rpx) * 2); border-radius: 50%;\n  border: calc(var(--rpx) * 1) solid #c7d1ca; display: flex; align-items: center; justify-content: center;\n}\n.category-card.active .category-radio { border-color: #2f6b57; }\n.category-dot { width: calc(var(--rpx) * 16); height: calc(var(--rpx) * 16); border-radius: 50%; background: #2f6b57; }\n.category-label { font-size: calc(var(--rpx) * 25); font-weight: 650; color: #263e33; }\n.category-desc { margin-top: calc(var(--rpx) * 4); font-size: calc(var(--rpx) * 20); line-height: 1.45; color: #7b8981; }\n\n.form-card { padding: calc(var(--rpx) * 22); }\n.feedback-textarea { width: 100%; min-height: calc(var(--rpx) * 230); box-sizing: border-box; }\n.contact-hint { margin-top: calc(var(--rpx) * 10); font-size: calc(var(--rpx) * 21); color: #8d9a92; }\n.submit-card { margin-top: calc(var(--rpx) * 28); padding: calc(var(--rpx) * 24); }\n.submit-line { display: flex; justify-content: space-between; gap: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 10) 0; font-size: calc(var(--rpx) * 23); color: #738078; }\n.submit-value { color: #2c473b; text-align: right; max-width: 65%; }\n\n.empty-card { margin-top: calc(var(--rpx) * 26); padding: calc(var(--rpx) * 48) calc(var(--rpx) * 28); text-align: center; }\n.empty-card .empty-mark { margin: 0 auto calc(var(--rpx) * 12); }\n.empty-card .empty-title { font-size: calc(var(--rpx) * 30); font-weight: 650; color: #263e33; }\n.empty-card .empty-sub { margin-top: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 23); color: #7c8981; }\n\n.success-card {\n  margin-top: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 44) calc(var(--rpx) * 30) calc(var(--rpx) * 32); border-radius: calc(var(--rpx) * 30);\n  background: #ffffff; text-align: center;\n  border: calc(var(--rpx) * 1) solid rgba(47, 107, 87, 0.14);\n  box-shadow: 0 calc(var(--rpx) * 20) calc(var(--rpx) * 50) rgba(18, 36, 31, 0.08);\n}\n.success-mark {\n  width: calc(var(--rpx) * 94); height: calc(var(--rpx) * 94); margin: 0 auto; border-radius: 50%;\n  display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 46); font-weight: 800; color: #ffffff;\n  background: linear-gradient(145deg, #3b846b, #2f6b57);\n  box-shadow: 0 calc(var(--rpx) * 12) calc(var(--rpx) * 28) rgba(47, 107, 87, 0.24);\n}\n.success-title { margin-top: calc(var(--rpx) * 20); font-size: calc(var(--rpx) * 36); font-weight: 720; color: #1d362c; }\n.success-sub { margin-top: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 24); line-height: 1.6; color: #6f7e75; }\n.success-ref { margin-top: calc(var(--rpx) * 18); font-size: calc(var(--rpx) * 24); color: #a8732f; font-family: \"SF Mono\", Menlo, monospace; }\n.success-meta { margin-top: calc(var(--rpx) * 10); font-size: calc(var(--rpx) * 22); color: #8b9890; }\n.success-actions { display: flex; gap: calc(var(--rpx) * 14); margin-top: calc(var(--rpx) * 30); }\n.success-actions .btn { flex: 1; }\n",
render:function(__d){return __fl([__h("view",{class:"page feedback-page"},__fl([__fl([((__x[0](__d,{})) ? __h("view",{class:"feedback-hero"},__fl([__h("view",{class:"feedback-kicker"},__fl(["FEEDBACK · SERVICE DESK"]),null),__h("view",{class:"feedback-title"},__fl(["意见反馈"]),null),__h("view",{class:"feedback-sub"},__fl(["不是聊天占位。提交后会生成服务站待办，员工可按类型跟进。"]),null),__h("view",{class:"feedback-steps"},__fl([__h("view",{class:"feedback-step"},__fl([__h("text",{class:"step-no"},__fl(["1"]),null),__h("text",{},__fl(["选择类型"]),null)]),null),__h("view",{class:"step-line"},__fl([]),null),__h("view",{class:"feedback-step"},__fl([__h("text",{class:"step-no"},__fl(["2"]),null),__h("text",{},__fl(["描述问题"]),null)]),null),__h("view",{class:"step-line"},__fl([]),null),__h("view",{class:"feedback-step"},__fl([__h("text",{class:"step-no"},__fl(["3"]),null),__h("text",{},__fl(["服务站处理"]),null)]),null)]),null)]),null) : null)]),__fl([((__x[1](__d,{})) ? __h("view",{class:"success-card"},__fl([__h("view",{class:"success-mark"},__fl(["✓"]),null),__h("view",{class:"success-title"},__fl(["反馈已提交"]),null),__h("view",{class:"success-sub"},__fl(["已进入服务站待办，员工会按站内流程处理。"]),null),__fl([((__x[17](__d,{})) ? __h("view",{class:"success-ref"},__fl([("反馈编号 #" + __s(__x[17](__d,{})))]),null) : null)]),__h("view",{class:"success-meta"},__fl([("类型：" + __s(__x[18](__d,{})) + " · 设备：" + __s(__x[15](__d,{})))]),null),__h("view",{class:"success-actions"},__fl([__h("button",{class:"btn btn-primary flex1","onTap":"goMine"},__fl(["返回我的"]),null),__h("button",{class:"btn btn-ghost flex1","onTap":"resetForm"},__fl(["再提一条"]),null)]),null)]),null) : ((__x[2](__d,{})) ? __fl([__h("view",{class:"card empty-card"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/building-2-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有绑定设备"]),null),__h("view",{class:"empty-sub"},__fl(["反馈会关联当前服务站与设备，绑定后再提交。"]),null),__h("button",{class:"btn btn-primary mt-20","onTap":"goBind"},__fl(["去绑定"]),null)]),null)]) : __fl([__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["反馈类型"]),null),__h("view",{class:"section-more"},__fl(["必选"]),null)]),null),__h("view",{class:"category-grid"},__fl([__each(__x[3](__d,{}),function(item,index,__s1){return __h("view",{class:"category-card " + __s(__x[4](__d,__s1)),"data-key":__x[5](__d,__s1),"onTap":"pickCategory"},__fl([__h("view",{class:"category-radio"},__fl([__fl([((__x[6](__d,__s1)) ? __h("view",{class:"category-dot"},__fl([]),null) : null)])]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"category-label"},__fl([(__s(__x[7](__d,__s1)))]),null),__h("view",{class:"category-desc"},__fl([(__s(__x[8](__d,__s1)))]),null)]),null)]),String(item["key"]));},function(item,index,__s1){return String(item["key"]);},{},"item","index")]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["具体描述"]),null),__h("view",{class:"counter " + __s(__x[9](__d,{}))},__fl([(__s(__x[10](__d,{})) + " / 300")]),null)]),null),__h("view",{class:"card form-card"},__fl([__h("textarea",{class:"textarea feedback-textarea",value:__x[11](__d,{}),maxlength:"300",placeholder:"请描述发生了什么、在哪个页面、你期望怎样改进。信息越具体，服务站越容易处理。","onInput":"onText"},__fl([]),null),__h("view",{class:"tiny muted mt-12"},__fl(["请勿填写身份证号、银行卡号等敏感信息。"]),null)]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["回访方式"]),null),__h("view",{class:"section-more"},__fl(["选填"]),null)]),null),__h("view",{class:"card form-card"},__fl([__h("input",{class:"input",type:"number",maxlength:"20",value:__x[12](__d,{}),placeholder:__x[13](__d,{}),"onInput":"onContact"},__fl([]),null),__h("view",{class:"contact-hint"},__fl([(__s(__x[14](__d,{})) + " · 仅用于本次反馈回访")]),null)]),null)]),null),__h("view",{class:"card submit-card"},__fl([__h("view",{class:"submit-line"},__fl([__h("text",{},__fl(["反馈对象"]),null),__h("text",{class:"submit-value"},__fl([(__s(__x[15](__d,{})))]),null)]),null),__h("view",{class:"submit-line"},__fl([__h("text",{},__fl(["处理方式"]),null),__h("text",{class:"submit-value"},__fl(["进入服务站待办"]),null)]),null),__h("button",{class:"btn btn-primary btn-block mt-20",loading:__x[16](__d,{}),"onTap":"submit"},__fl(["提交反馈"]),null),__h("view",{class:"tiny muted mt-12"},__fl(["提交后不跳聊天；如需即时人工协助，请到“联系服务站”。"]),null)]),null)])))])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (!submitted);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (submitted);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!current);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (categories);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeCategory === item.key ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.key);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeCategory === item.key);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.label);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.desc);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (text.length > 280 ? 'warn' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (text.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (text);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (contact);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (user && user.phone ? '留空则按 ' + user.phone + ' 回访' : '填写手机号便于回访');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (phoneHint);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (deviceText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (submitting);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (handoffId);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (categoryLabel);}}}catch(err){return '';}}]
});
__page("pages/contact/index",{
cfg:{"navigationBarTitleText":"联系服务站"},
css:".contact-page { padding-bottom: calc(var(--rpx) * 68); }\n\n.contact-hero {\n  position: relative;\n  overflow: hidden;\n  padding: calc(var(--rpx) * 36) calc(var(--rpx) * 30) calc(var(--rpx) * 28);\n  border-radius: calc(var(--rpx) * 30);\n  color: #f5f1e7;\n  background:\n    radial-gradient(calc(var(--rpx) * 400) calc(var(--rpx) * 240) at 94% -8%, rgba(217, 176, 113, 0.3), rgba(217, 176, 113, 0) 68%),\n    linear-gradient(150deg, #10231c 0%, #1d3b30 58%, #2d5845 100%);\n  box-shadow: 0 calc(var(--rpx) * 18) calc(var(--rpx) * 44) rgba(18, 36, 31, 0.22);\n}\n.contact-orbit {\n  position: absolute; right: calc(var(--rpx) * -90); bottom: calc(var(--rpx) * -110); width: calc(var(--rpx) * 250); height: calc(var(--rpx) * 250);\n  border-radius: 50%; border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.22);\n}\n.contact-kicker { position: relative; z-index: 2; font-size: calc(var(--rpx) * 17); letter-spacing: calc(var(--rpx) * 2); color: #a9bfb4; }\n.contact-title { position: relative; z-index: 2; margin-top: calc(var(--rpx) * 10); font-size: calc(var(--rpx) * 38); line-height: 1.35; font-weight: 740; letter-spacing: calc(var(--rpx) * 1); }\n.contact-sub { position: relative; z-index: 2; margin-top: calc(var(--rpx) * 12); font-size: calc(var(--rpx) * 24); line-height: 1.65; color: #c5d6cd; }\n.contact-status {\n  position: relative; z-index: 2; display: flex; align-items: center; flex-wrap: wrap; gap: calc(var(--rpx) * 8);\n  margin-top: calc(var(--rpx) * 22); padding: calc(var(--rpx) * 12) calc(var(--rpx) * 16); border-radius: calc(var(--rpx) * 16);\n  font-size: calc(var(--rpx) * 21); color: #e5efe9; background: rgba(255, 255, 255, 0.09);\n}\n.contact-divider { color: #8fa69a; }\n\n.quick-grid { display: grid; grid-template-columns: 1fr 1fr; gap: calc(var(--rpx) * 14); margin-top: calc(var(--rpx) * 18); }\n.quick-card {\n  padding: calc(var(--rpx) * 22) calc(var(--rpx) * 20); border-radius: calc(var(--rpx) * 22); background: #ffffff;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.06);\n  box-shadow: 0 calc(var(--rpx) * 10) calc(var(--rpx) * 26) rgba(18, 36, 31, 0.05);\n}\n.quick-icon {\n  width: calc(var(--rpx) * 56); height: calc(var(--rpx) * 56); border-radius: calc(var(--rpx) * 17); margin-bottom: calc(var(--rpx) * 12);\n  display: flex; align-items: center; justify-content: center; background: #e9f1ec;\n}\n.quick-title { font-size: calc(var(--rpx) * 27); font-weight: 680; color: #1d362c; }\n.quick-sub { margin-top: calc(var(--rpx) * 4); font-size: calc(var(--rpx) * 21); color: #7e8b83; }\n\n.section { margin-top: calc(var(--rpx) * 28); }\n.counter { font-size: calc(var(--rpx) * 21); color: #8a978f; }\n\n.reason-list {\n  border-radius: calc(var(--rpx) * 22); background: #ffffff; overflow: hidden;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.07);\n  box-shadow: 0 calc(var(--rpx) * 8) calc(var(--rpx) * 22) rgba(18, 36, 31, 0.04);\n}\n.reason-row {\n  display: flex; align-items: center; gap: calc(var(--rpx) * 14);\n  padding: calc(var(--rpx) * 20) calc(var(--rpx) * 20); border-bottom: calc(var(--rpx) * 1) solid #eef1ec;\n}\n.reason-row:last-child { border-bottom: none; }\n.reason-row.active { background: #f4f9f6; }\n.reason-radio {\n  flex: 0 0 calc(var(--rpx) * 32); height: calc(var(--rpx) * 32); border-radius: 50%;\n  border: calc(var(--rpx) * 1) solid #c7d1ca; display: flex; align-items: center; justify-content: center;\n}\n.reason-row.active .reason-radio { border-color: #2f6b57; }\n.reason-dot { width: calc(var(--rpx) * 16); height: calc(var(--rpx) * 16); border-radius: 50%; background: #2f6b57; }\n.reason-label { font-size: calc(var(--rpx) * 25); font-weight: 640; color: #263e33; }\n.reason-desc { margin-top: calc(var(--rpx) * 2); font-size: calc(var(--rpx) * 20); color: #7d8a82; }\n.reason-row .chevron { color: #b4beb8; }\n\n.form-card { padding: calc(var(--rpx) * 22); }\n.contact-textarea { width: 100%; min-height: calc(var(--rpx) * 220); box-sizing: border-box; }\n.contact-hint { margin-top: calc(var(--rpx) * 10); font-size: calc(var(--rpx) * 21); color: #8d9a92; }\n.submit-card { margin-top: calc(var(--rpx) * 28); padding: calc(var(--rpx) * 24); }\n.submit-line { display: flex; justify-content: space-between; gap: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 10) 0; font-size: calc(var(--rpx) * 23); color: #738078; }\n.submit-value { color: #2c473b; text-align: right; max-width: 66%; }\n\n.empty-card { margin-top: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 48) calc(var(--rpx) * 28); text-align: center; }\n.empty-card .empty-mark { margin: 0 auto calc(var(--rpx) * 12); }\n.empty-card .empty-title { font-size: calc(var(--rpx) * 30); font-weight: 650; color: #263e33; }\n.empty-card .empty-sub { margin-top: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 23); color: #7c8981; }\n\n.success-card {\n  margin-top: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 44) calc(var(--rpx) * 30) calc(var(--rpx) * 32); border-radius: calc(var(--rpx) * 30);\n  background: #ffffff; text-align: center;\n  border: calc(var(--rpx) * 1) solid rgba(47, 107, 87, 0.14);\n  box-shadow: 0 calc(var(--rpx) * 20) calc(var(--rpx) * 50) rgba(18, 36, 31, 0.08);\n}\n.success-mark {\n  width: calc(var(--rpx) * 94); height: calc(var(--rpx) * 94); margin: 0 auto; border-radius: 50%;\n  display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 46); font-weight: 800; color: #ffffff;\n  background: linear-gradient(145deg, #3b846b, #2f6b57);\n  box-shadow: 0 calc(var(--rpx) * 12) calc(var(--rpx) * 28) rgba(47, 107, 87, 0.24);\n}\n.success-title { margin-top: calc(var(--rpx) * 20); font-size: calc(var(--rpx) * 36); font-weight: 720; color: #1d362c; }\n.success-sub { margin-top: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 24); line-height: 1.6; color: #6f7e75; }\n.success-ref { margin-top: calc(var(--rpx) * 18); font-size: calc(var(--rpx) * 24); color: #a8732f; font-family: \"SF Mono\", Menlo, monospace; }\n.success-meta { margin-top: calc(var(--rpx) * 10); font-size: calc(var(--rpx) * 22); color: #8b9890; }\n.success-actions { display: flex; gap: calc(var(--rpx) * 14); margin-top: calc(var(--rpx) * 30); }\n.success-actions .btn { flex: 1; }\n\n.link-card { padding: calc(var(--rpx) * 4) calc(var(--rpx) * 24); }\n.link-row { display: flex; align-items: center; gap: calc(var(--rpx) * 14); padding: calc(var(--rpx) * 20) 0; border-bottom: calc(var(--rpx) * 1) solid #eef1ec; }\n.link-row:last-child { border-bottom: none; }\n.link-icon {\n  width: calc(var(--rpx) * 52); height: calc(var(--rpx) * 52); border-radius: calc(var(--rpx) * 16); flex: none;\n  display: flex; align-items: center; justify-content: center; background: #f3f6f2;\n}\n.link-title { font-size: calc(var(--rpx) * 25); font-weight: 620; color: #263e33; }\n.link-sub { margin-top: calc(var(--rpx) * 2); font-size: calc(var(--rpx) * 21); color: #7e8b83; }\n.link-row .chevron { color: #b4beb8; }\n",
render:function(__d){return __fl([__h("view",{class:"page contact-page"},__fl([__h("view",{class:"contact-hero"},__fl([__h("view",{class:"contact-orbit"},__fl([]),null),__h("view",{class:"contact-kicker"},__fl(["CONTACT · STATION DESK"]),null),__h("view",{class:"contact-title"},__fl([(__s(__x[0](__d,{})))]),null),__h("view",{class:"contact-sub"},__fl(["需要人工协助时，在线登记会进入服务站待办；到站办理可直接预约或取号。"]),null),__h("view",{class:"contact-status"},__fl([__h("view",{class:"dot " + __s(__x[1](__d,{}))},__fl([]),null),__h("text",{},__fl([(__s(__x[2](__d,{})))]),null),__fl([((__x[3](__d,{})) ? __fl([__h("text",{class:"contact-divider"},__fl(["·"]),null),__h("text",{},__fl([(__s(__x[3](__d,{})))]),null)]) : null)])]),null)]),null),__fl([((__x[4](__d,{})) ? __h("view",{class:"quick-grid"},__fl([__h("view",{class:"quick-card","onTap":"goAppointment"},__fl([__h("view",{class:"quick-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/calendar-clock-jade.png"},__fl([]),null)]),null),__h("view",{class:"quick-title"},__fl(["预约到站"]),null),__h("view",{class:"quick-sub"},__fl(["选择日期与时段"]),null)]),null),__h("view",{class:"quick-card","onTap":"goTicket"},__fl([__h("view",{class:"quick-icon"},__fl([__h("image",{class:"ico-md",src:"assets/icons/clipboard-list-jade.png"},__fl([]),null)]),null),__h("view",{class:"quick-title"},__fl(["现场取号"]),null),__h("view",{class:"quick-sub"},__fl(["到站后排队叫号"]),null)]),null)]),null) : null)]),__fl([((__x[5](__d,{})) ? __h("view",{class:"success-card"},__fl([__h("view",{class:"success-mark"},__fl(["✓"]),null),__h("view",{class:"success-title"},__fl(["已登记人工协助"]),null),__h("view",{class:"success-sub"},__fl(["事项已进入服务站待办，员工会按站内流程处理。"]),null),__fl([((__x[19](__d,{})) ? __h("view",{class:"success-ref"},__fl([("登记编号 #" + __s(__x[19](__d,{})))]),null) : null)]),__h("view",{class:"success-meta"},__fl([(__s(__x[20](__d,{})) + " · " + __s(__x[21](__d,{})))]),null),__h("view",{class:"success-actions"},__fl([__h("button",{class:"btn btn-primary flex1","onTap":"goMine"},__fl(["返回我的"]),null),__h("button",{class:"btn btn-ghost flex1","onTap":"resetForm"},__fl(["再提一条"]),null)]),null)]),null) : ((__x[6](__d,{})) ? __fl([__h("view",{class:"card empty-card"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/building-2-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有绑定设备"]),null),__h("view",{class:"empty-sub"},__fl(["绑定后可登记人工协助，也可以到站现场办理。"]),null),__h("button",{class:"btn btn-primary mt-20","onTap":"goBind"},__fl(["去绑定"]),null)]),null)]) : __fl([__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["需要什么协助"]),null),__h("view",{class:"section-more"},__fl(["必选"]),null)]),null),__h("view",{class:"reason-list"},__fl([__each(__x[7](__d,{}),function(item,index,__s1){return __h("view",{class:"reason-row " + __s(__x[8](__d,__s1)),"data-key":__x[9](__d,__s1),"onTap":"pickReason"},__fl([__h("view",{class:"reason-radio"},__fl([__fl([((__x[10](__d,__s1)) ? __h("view",{class:"reason-dot"},__fl([]),null) : null)])]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"reason-label"},__fl([(__s(__x[11](__d,__s1)))]),null),__h("view",{class:"reason-desc"},__fl([(__s(__x[12](__d,__s1)))]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),String(item["key"]));},function(item,index,__s1){return String(item["key"]);},{},"item","index")]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["事项说明"]),null),__h("view",{class:"counter"},__fl([(__s(__x[13](__d,{})) + " / 300")]),null)]),null),__h("view",{class:"card form-card"},__fl([__h("textarea",{class:"textarea contact-textarea",value:__x[14](__d,{}),maxlength:"300",placeholder:"例如：想咨询优待证补办需要哪些材料，希望工作人员回电。","onInput":"onMessage"},__fl([]),null),__h("view",{class:"tiny muted mt-12"},__fl(["请勿填写身份证号、银行卡号等敏感信息。"]),null)]),null)]),null),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["回访号码"]),null),__h("view",{class:"section-more"},__fl(["选填"]),null)]),null),__h("view",{class:"card form-card"},__fl([__h("input",{class:"input",type:"number",maxlength:"20",value:__x[15](__d,{}),placeholder:__x[16](__d,{}),"onInput":"onContact"},__fl([]),null),__h("view",{class:"contact-hint"},__fl([(__s(__x[17](__d,{})) + " · 仅用于本次协助回访")]),null)]),null)]),null),__h("view",{class:"card submit-card"},__fl([__h("view",{class:"submit-line"},__fl([__h("text",{},__fl(["登记去向"]),null),__h("text",{class:"submit-value"},__fl(["服务站待办"]),null)]),null),__h("view",{class:"submit-line"},__fl([__h("text",{},__fl(["服务时间"]),null),__h("text",{class:"submit-value"},__fl(["以服务站现场公示为准"]),null)]),null),__h("button",{class:"btn btn-primary btn-block mt-20",loading:__x[18](__d,{}),"onTap":"submit"},__fl(["登记人工协助"]),null),__h("view",{class:"tiny muted mt-12"},__fl(["紧急事项请直接到站或联系现场工作人员；在线登记按站内流程排队处理。"]),null)]),null)])))]),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["其他入口"]),null)]),null),__h("view",{class:"card link-card"},__fl([__h("view",{class:"link-row","onTap":"goHelp"},__fl([__h("view",{class:"link-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/clipboard-list-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"link-title"},__fl(["使用帮助"]),null),__h("view",{class:"link-sub"},__fl(["先看看常见问题与操作步骤"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null),__h("view",{class:"link-row","onTap":"goAppointment"},__fl([__h("view",{class:"link-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/clock-3-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"link-title"},__fl(["预约到站"]),null),__h("view",{class:"link-sub"},__fl(["减少现场等待时间"]),null)]),null),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),null)]),null)]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (stationName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (current && current.online ? 'dot-on' : 'dot-off');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (onlineText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (deviceName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!submitted);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (submitted);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!current);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (reasons);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeReason === item.key ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.key);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeReason === item.key);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.label);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.desc);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (message.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (message);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (contact);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (user && user.phone ? '留空则按 ' + user.phone + ' 回访' : '填写手机号便于回访');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (phoneHint);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (submitting);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (handoffId);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (reasonLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (deviceText);}}}catch(err){return '';}}]
});
__page("pages/people/index",{
cfg:{"navigationBarTitleText":"人物档案","enablePullDownRefresh":true,"backgroundTextStyle":"dark"},
css:".people-page { padding-bottom: calc(var(--rpx) * 64); }\n\n.people-hero {\n  position: relative;\n  overflow: hidden;\n  padding: calc(var(--rpx) * 34) calc(var(--rpx) * 30) 0;\n  border-radius: calc(var(--rpx) * 30);\n  color: #f5f1e7;\n  background:\n    radial-gradient(calc(var(--rpx) * 380) calc(var(--rpx) * 240) at 94% -10%, rgba(217, 176, 113, 0.3), rgba(217, 176, 113, 0) 68%),\n    linear-gradient(150deg, #10231c 0%, #1d3b30 58%, #2d5845 100%);\n  box-shadow: 0 calc(var(--rpx) * 18) calc(var(--rpx) * 44) rgba(18, 36, 31, 0.22);\n}\n.people-orbit {\n  position: absolute; width: calc(var(--rpx) * 240); height: calc(var(--rpx) * 240); right: calc(var(--rpx) * -90); bottom: calc(var(--rpx) * -110);\n  border-radius: 50%; border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.22);\n}\n.people-kicker { position: relative; z-index: 2; font-size: calc(var(--rpx) * 17); letter-spacing: calc(var(--rpx) * 2); color: #a9bfb4; }\n.people-title { position: relative; z-index: 2; margin-top: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 44); font-weight: 750; letter-spacing: calc(var(--rpx) * 2); }\n.people-sub { position: relative; z-index: 2; margin-top: calc(var(--rpx) * 10); font-size: calc(var(--rpx) * 24); line-height: 1.65; color: #c7d8ce; }\n.people-hero-stats {\n  position: relative; z-index: 2; display: grid; grid-template-columns: repeat(3, 1fr);\n  margin: calc(var(--rpx) * 26) calc(var(--rpx) * -30) 0; padding: calc(var(--rpx) * 18) calc(var(--rpx) * 10) calc(var(--rpx) * 22);\n  border-top: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.1);\n  background: rgba(0, 0, 0, 0.1);\n}\n.hero-stat { text-align: center; border-right: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.08); }\n.hero-stat:last-child { border-right: none; }\n.hero-value { font-size: calc(var(--rpx) * 34); font-weight: 750; color: #f0d9b5; line-height: 1.2; }\n.hero-label { margin-top: calc(var(--rpx) * 2); font-size: calc(var(--rpx) * 19); color: #9fb3a8; }\n\n.demo-banner {\n  display: flex; align-items: flex-start; gap: calc(var(--rpx) * 12); margin-top: calc(var(--rpx) * 18);\n  padding: calc(var(--rpx) * 18) calc(var(--rpx) * 20); border-radius: calc(var(--rpx) * 18);\n  font-size: calc(var(--rpx) * 22); line-height: 1.55; color: #7b5a26;\n  background: #f6eddd; border: calc(var(--rpx) * 1) solid rgba(168, 115, 47, 0.16);\n}\n.demo-tag {\n  flex: none; padding: calc(var(--rpx) * 2) calc(var(--rpx) * 12); border-radius: calc(var(--rpx) * 12);\n  font-size: calc(var(--rpx) * 19); font-weight: 650; color: #ffffff; background: #a8732f;\n}\n\n.section { margin-top: calc(var(--rpx) * 28); }\n.people-list { display: flex; flex-direction: column; gap: calc(var(--rpx) * 14); }\n.person-card {\n  display: flex; align-items: center; gap: calc(var(--rpx) * 18);\n  padding: calc(var(--rpx) * 24) calc(var(--rpx) * 22); border-radius: calc(var(--rpx) * 24); background: #ffffff;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.07);\n  box-shadow: 0 calc(var(--rpx) * 8) calc(var(--rpx) * 22) rgba(18, 36, 31, 0.04);\n}\n.person-avatar {\n  flex: 0 0 calc(var(--rpx) * 94); height: calc(var(--rpx) * 94); border-radius: calc(var(--rpx) * 30);\n  display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 36); font-weight: 700; color: #2f5c49;\n  background: linear-gradient(145deg, #e5f0ea, #d7e7df);\n  box-shadow: inset 0 0 0 calc(var(--rpx) * 1) rgba(47, 107, 87, 0.08);\n}\n.person-name-row { display: flex; align-items: center; gap: calc(var(--rpx) * 10); }\n.person-name { font-size: calc(var(--rpx) * 30); font-weight: 680; color: #1e372c; }\n.person-relation {\n  padding: calc(var(--rpx) * 2) calc(var(--rpx) * 12); border-radius: calc(var(--rpx) * 12); font-size: calc(var(--rpx) * 19);\n  color: #8a5f27; background: #f6eddd;\n}\n.person-meta { margin-top: calc(var(--rpx) * 5); font-size: calc(var(--rpx) * 21); color: #7c8981; }\n.person-state { margin-top: calc(var(--rpx) * 7); font-size: calc(var(--rpx) * 20); }\n.person-state.on { color: #2f6b57; }\n.person-state.off { color: #a8423a; }\n.person-side { display: flex; align-items: center; gap: calc(var(--rpx) * 4); flex: none; }\n.person-side .chevron { color: #b6c0ba; font-size: calc(var(--rpx) * 30); }\n.locked-tag {\n  padding: calc(var(--rpx) * 4) calc(var(--rpx) * 12); border-radius: calc(var(--rpx) * 12); font-size: calc(var(--rpx) * 19);\n  color: #6b7a73; background: #eef2ee;\n}\n.toggle-note {\n  margin-top: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 14) calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 16);\n  font-size: calc(var(--rpx) * 21); line-height: 1.55; color: #6f7e75; background: #eef4f0;\n}\n\n.stranger-note {\n  display: flex; align-items: flex-start; gap: calc(var(--rpx) * 14); margin-top: calc(var(--rpx) * 24);\n  padding: calc(var(--rpx) * 22); border-radius: calc(var(--rpx) * 22);\n  background: #eef4f0; border: calc(var(--rpx) * 1) solid rgba(47, 107, 87, 0.12);\n}\n.stranger-icon {\n  width: calc(var(--rpx) * 52); height: calc(var(--rpx) * 52); border-radius: calc(var(--rpx) * 16); flex: none;\n  display: flex; align-items: center; justify-content: center; background: #ffffff;\n}\n.stranger-title { font-size: calc(var(--rpx) * 25); font-weight: 650; color: #24483c; }\n.stranger-sub { margin-top: calc(var(--rpx) * 4); font-size: calc(var(--rpx) * 21); line-height: 1.55; color: #6f7e75; }\n\n.people-foot { margin-top: calc(var(--rpx) * 24); text-align: center; font-size: calc(var(--rpx) * 22); color: #2f6b57; }\n\n.state-card { margin-top: calc(var(--rpx) * 24); padding: calc(var(--rpx) * 46) calc(var(--rpx) * 28); text-align: center; }\n.state-card .empty-mark { margin: 0 auto calc(var(--rpx) * 12); }\n.state-card .empty-title { font-size: calc(var(--rpx) * 30); font-weight: 650; color: #263e33; }\n.state-card .empty-sub { margin-top: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 23); line-height: 1.6; color: #7c8981; }\n\n.people-loading { margin-top: calc(var(--rpx) * 22); display: flex; flex-direction: column; gap: calc(var(--rpx) * 14); }\n.skeleton-card {\n  display: flex; align-items: center; gap: calc(var(--rpx) * 18); padding: calc(var(--rpx) * 24) calc(var(--rpx) * 22);\n  border-radius: calc(var(--rpx) * 24); background: #ffffff; border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.05);\n}\n.skeleton-avatar { width: calc(var(--rpx) * 94); height: calc(var(--rpx) * 94); border-radius: calc(var(--rpx) * 30); background: #eef1ec; }\n.skeleton-line { height: calc(var(--rpx) * 20); border-radius: calc(var(--rpx) * 10); background: #eef1ec; margin: calc(var(--rpx) * 10) 0; }\n.skeleton-line.w60 { width: 60%; }\n.skeleton-line.w40 { width: 40%; }\n",
render:function(__d){return __fl([__h("view",{class:"page people-page"},__fl([__h("view",{class:"people-hero"},__fl([__h("view",{class:"people-orbit"},__fl([]),null),__h("view",{class:"people-kicker"},__fl(["PEOPLE · MEMORY ARCHIVE"]),null),__h("view",{class:"people-title"},__fl(["人物档案"]),null),__h("view",{class:"people-sub"},__fl(["云班长只在识别到已登记人物时，按授权读取和使用记忆。"]),null),__h("view",{class:"people-hero-stats"},__fl([__h("view",{class:"hero-stat"},__fl([__h("view",{class:"hero-value"},__fl([(__s(__x[0](__d,{})))]),null),__h("view",{class:"hero-label"},__fl(["人物"]),null)]),null),__h("view",{class:"hero-stat"},__fl([__h("view",{class:"hero-value"},__fl([(__s(__x[1](__d,{})))]),null),__h("view",{class:"hero-label"},__fl(["条记忆"]),null)]),null),__h("view",{class:"hero-stat"},__fl([__h("view",{class:"hero-value"},__fl([(__s(__x[2](__d,{})))]),null),__h("view",{class:"hero-label"},__fl(["已授权"]),null)]),null)]),null)]),null),__fl([((__x[3](__d,{})) ? __h("view",{class:"demo-banner"},__fl([__h("view",{class:"demo-tag"},__fl(["演示数据"]),null),__h("view",{class:"flex1"},__fl(["后台人物接口尚未就绪，当前仅用于界面验收，不代表真实用户数据。"]),null)]),null) : null)]),__fl([((__x[4](__d,{})) ? __h("view",{class:"toggle-note"},__fl(["\n    当前版本记忆默认开启；人物记忆授权开关将在后续版本开放。\n  "]),null) : null)]),__fl([((__x[5](__d,{})) ? __h("view",{class:"people-loading"},__fl([__each(__x[19](__d,{}),function(item,index,__s2){return __h("view",{class:"skeleton-card"},__fl([__h("view",{class:"skeleton-avatar"},__fl([]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"skeleton-line w60"},__fl([]),null),__h("view",{class:"skeleton-line w40"},__fl([]),null)]),null)]),String(item));},function(item,index,__s2){return String(item);},{},"item","index")]),null) : ((__x[6](__d,{})) ? __h("view",{class:"card state-card"},__fl([__h("view",{class:"empty-mark"},__fl(["!"]),null),__h("view",{class:"empty-title"},__fl(["人物档案暂时不可用"]),null),__h("view",{class:"empty-sub"},__fl([(__s(__x[6](__d,{})))]),null),__h("button",{class:"btn btn-ghost btn-sm mt-20","onTap":"retry"},__fl(["重新加载"]),null)]),null) : ((__x[7](__d,{})) ? __h("view",{class:"card state-card"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/scan-face-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有人物档案"]),null),__h("view",{class:"empty-sub"},__fl(["先在机器人旁录入人脸与称呼，云班长认识家人后才能建立记忆。"]),null),__h("button",{class:"btn btn-primary mt-20","onTap":"goFaces"},__fl(["去录入人脸"]),null)]),null) : __fl([__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["已登记人物"]),null),__h("view",{class:"section-more"},__fl([("记忆总量 " + __s(__x[1](__d,{})))]),null)]),null),__h("view",{class:"people-list"},__fl([__each(__x[8](__d,{}),function(item,index,__s1){return __h("view",{class:"person-card","data-id":__x[9](__d,__s1),"onTap":"goDetail"},__fl([__h("view",{class:"person-avatar"},__fl([(__s(__x[10](__d,__s1)))]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"person-name-row"},__fl([__h("view",{class:"person-name"},__fl([(__s(__x[11](__d,__s1)))]),null),__h("view",{class:"person-relation"},__fl([(__s(__x[12](__d,__s1)))]),null)]),null),__h("view",{class:"person-meta"},__fl([("首次对话 " + __s(__x[13](__d,__s1)) + " · " + __s(__x[14](__d,__s1)) + " 条记忆")]),null),__h("view",{class:"person-state " + __s(__x[15](__d,__s1))},__fl([(__s(__x[16](__d,__s1)))]),null)]),null),__h("view",{class:"person-side","onTap":"noop",stop:true},__fl([__fl([((__x[17](__d,__s1)) ? __h("switch",{checked:__x[18](__d,__s1),color:"#2f6b57","data-id":__x[9](__d,__s1),"onChange":"togglePerson"},__fl([]),null) : __h("view",{class:"locked-tag"},__fl(["默认开启"]),null))]),__h("text",{class:"chevron"},__fl(["›"]),null)]),null)]),String(item["id"]));},function(item,index,__s1){return String(item["id"]);},{},"item","index")]),null)]),null),__h("view",{class:"stranger-note"},__fl([__h("view",{class:"stranger-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/shield-check-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"stranger-title"},__fl(["陌生人不会读取任何记忆"]),null),__h("view",{class:"stranger-sub"},__fl(["未登记人脸只能进行普通对话，不关联人物档案，也不会注入已有记忆。"]),null)]),null)]),null),__h("view",{class:"people-foot"},__fl([__h("text",{"onTap":"goHelp"},__fl(["了解记忆与隐私规则"]),null)]),null)]))))])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (stats.people);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (stats.memories);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (stats.enabled);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (demo);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!canToggle && !loading && !error);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (error);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!people.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (people);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.id);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.initial);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.relation);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.firstTalkText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.memoryCount);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.memoryEnabled ? 'on' : 'off');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.memoryEnabled ? '记忆已授权' : '记忆已关闭');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (canToggle);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.memoryEnabled);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return ([1,2,3]);}}}catch(err){return '';}}]
});
__page("pages/people/detail/index",{
cfg:{"navigationBarTitleText":"人物档案"},
css:".detail-page { padding-bottom: calc(var(--rpx) * 64); }\n\n.person-hero {\n  position: relative;\n  overflow: hidden;\n  padding: calc(var(--rpx) * 30) calc(var(--rpx) * 30) calc(var(--rpx) * 20);\n  border-radius: calc(var(--rpx) * 30);\n  color: #f5f1e7;\n  background:\n    radial-gradient(calc(var(--rpx) * 380) calc(var(--rpx) * 240) at 94% -10%, rgba(217, 176, 113, 0.3), rgba(217, 176, 113, 0) 68%),\n    linear-gradient(150deg, #10231c 0%, #1d3b30 58%, #2d5845 100%);\n  box-shadow: 0 calc(var(--rpx) * 18) calc(var(--rpx) * 44) rgba(18, 36, 31, 0.22);\n}\n.person-orbit {\n  position: absolute; width: calc(var(--rpx) * 230); height: calc(var(--rpx) * 230); right: calc(var(--rpx) * -90); bottom: calc(var(--rpx) * -110);\n  border-radius: 50%; border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.22);\n}\n.person-hero-top { position: relative; z-index: 2; display: flex; align-items: flex-start; gap: calc(var(--rpx) * 20); }\n.person-avatar-lg {\n  flex: 0 0 calc(var(--rpx) * 108); height: calc(var(--rpx) * 108); border-radius: calc(var(--rpx) * 32);\n  display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 44); font-weight: 750; color: #12241f;\n  background: linear-gradient(145deg, #e4c184, #b77d38);\n  box-shadow: inset 0 0 0 calc(var(--rpx) * 2) rgba(255, 255, 255, 0.3);\n}\n.person-name-row { display: flex; align-items: center; gap: calc(var(--rpx) * 12); flex-wrap: wrap; }\n.person-name { font-size: calc(var(--rpx) * 38); font-weight: 740; letter-spacing: calc(var(--rpx) * 1); }\n.person-relation {\n  padding: calc(var(--rpx) * 3) calc(var(--rpx) * 14); border-radius: calc(var(--rpx) * 14); font-size: calc(var(--rpx) * 20);\n  color: #3a2a15; background: #d9b071;\n}\n.person-line { margin-top: calc(var(--rpx) * 6); font-size: calc(var(--rpx) * 22); color: #c6d7ce; }\n.person-line.soft { color: #9db4a8; }\n.hero-switch { position: relative; z-index: 2; }\n.locked-switch {\n  padding: calc(var(--rpx) * 5) calc(var(--rpx) * 14); border-radius: calc(var(--rpx) * 14); white-space: nowrap;\n  font-size: calc(var(--rpx) * 19); color: #f0d9b5; background: rgba(255, 255, 255, 0.1);\n  border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.24);\n}\n.toggle-note {\n  margin-top: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 14) calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 16);\n  font-size: calc(var(--rpx) * 21); line-height: 1.55; color: #6f7e75; background: #eef4f0;\n}\n.person-hero-actions {\n  position: relative; z-index: 2; display: flex; justify-content: flex-end;\n  margin-top: calc(var(--rpx) * 18); padding-top: calc(var(--rpx) * 16); border-top: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.1);\n}\n.hero-action {\n  display: inline-flex; align-items: center; gap: calc(var(--rpx) * 8);\n  height: calc(var(--rpx) * 58); padding: 0 calc(var(--rpx) * 20); border-radius: calc(var(--rpx) * 16);\n  font-size: calc(var(--rpx) * 22); color: #f0d9b5; background: rgba(255, 255, 255, 0.1);\n  border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.24);\n}\n.hero-action::after { border: none; }\n.hero-action-icon { width: calc(var(--rpx) * 30); height: calc(var(--rpx) * 30); }\n\n.demo-banner {\n  display: flex; align-items: flex-start; gap: calc(var(--rpx) * 12); margin-top: calc(var(--rpx) * 18);\n  padding: calc(var(--rpx) * 18) calc(var(--rpx) * 20); border-radius: calc(var(--rpx) * 18);\n  font-size: calc(var(--rpx) * 22); line-height: 1.55; color: #7b5a26;\n  background: #f6eddd; border: calc(var(--rpx) * 1) solid rgba(168, 115, 47, 0.16);\n}\n.demo-tag {\n  flex: none; padding: calc(var(--rpx) * 2) calc(var(--rpx) * 12); border-radius: calc(var(--rpx) * 12);\n  font-size: calc(var(--rpx) * 19); font-weight: 650; color: #ffffff; background: #a8732f;\n}\n.disabled-banner {\n  margin-top: calc(var(--rpx) * 18); padding: calc(var(--rpx) * 20) calc(var(--rpx) * 22); border-radius: calc(var(--rpx) * 18);\n  background: #f8e7e4; border: calc(var(--rpx) * 1) solid rgba(168, 66, 58, 0.14);\n}\n.disabled-title { font-size: calc(var(--rpx) * 25); font-weight: 650; color: #8f352e; }\n.disabled-sub { margin-top: calc(var(--rpx) * 4); font-size: calc(var(--rpx) * 21); line-height: 1.55; color: #8a5f59; }\n\n.section { margin-top: calc(var(--rpx) * 28); }\n.section-more { font-size: calc(var(--rpx) * 22); color: #7d8a82; }\n.filter-row { display: flex; gap: calc(var(--rpx) * 10); overflow-x: auto; padding: calc(var(--rpx) * 2) calc(var(--rpx) * 2) calc(var(--rpx) * 12); white-space: nowrap; }\n.filter-chip {\n  flex: none; padding: calc(var(--rpx) * 10) calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 18);\n  font-size: calc(var(--rpx) * 22); color: #6b7a73; background: #ffffff;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.08);\n}\n.filter-chip.active { color: #ffffff; background: #2f6b57; border-color: #2f6b57; }\n\n.memory-list { display: flex; flex-direction: column; gap: calc(var(--rpx) * 14); }\n.memory-card {\n  padding: calc(var(--rpx) * 22) calc(var(--rpx) * 22) calc(var(--rpx) * 16); border-radius: calc(var(--rpx) * 22); background: #ffffff;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.07);\n  box-shadow: 0 calc(var(--rpx) * 8) calc(var(--rpx) * 22) rgba(18, 36, 31, 0.04);\n}\n.memory-top { display: flex; align-items: center; justify-content: space-between; gap: calc(var(--rpx) * 12); }\n.type-tag { padding: calc(var(--rpx) * 3) calc(var(--rpx) * 12); border-radius: calc(var(--rpx) * 12); font-size: calc(var(--rpx) * 19); font-weight: 620; }\n.type-fact { color: #2f6b57; background: #e3efe9; }\n.type-pref { color: #8a5f27; background: #f6eddd; }\n.type-event { color: #526b7d; background: #e8eef2; }\n.memory-time { font-size: calc(var(--rpx) * 20); color: #95a19a; }\n.memory-content { margin-top: calc(var(--rpx) * 12); font-size: calc(var(--rpx) * 25); line-height: 1.65; color: #2f473b; }\n.memory-actions {\n  display: flex; justify-content: flex-end; gap: calc(var(--rpx) * 22);\n  margin-top: calc(var(--rpx) * 12); padding-top: calc(var(--rpx) * 12); border-top: calc(var(--rpx) * 1) solid #f0f2ed;\n}\n.memory-action { font-size: calc(var(--rpx) * 22); color: #2f6b57; padding: calc(var(--rpx) * 4) 0; }\n.memory-action.danger { color: #a8423a; }\n\n.stranger-note {\n  display: flex; align-items: flex-start; gap: calc(var(--rpx) * 14); margin-top: calc(var(--rpx) * 24);\n  padding: calc(var(--rpx) * 22); border-radius: calc(var(--rpx) * 22);\n  background: #eef4f0; border: calc(var(--rpx) * 1) solid rgba(47, 107, 87, 0.12);\n}\n.stranger-icon {\n  width: calc(var(--rpx) * 52); height: calc(var(--rpx) * 52); border-radius: calc(var(--rpx) * 16); flex: none;\n  display: flex; align-items: center; justify-content: center; background: #ffffff;\n}\n.stranger-title { font-size: calc(var(--rpx) * 25); font-weight: 650; color: #24483c; }\n.stranger-sub { margin-top: calc(var(--rpx) * 4); font-size: calc(var(--rpx) * 21); line-height: 1.55; color: #6f7e75; }\n.detail-foot { margin-top: calc(var(--rpx) * 22); padding: 0 calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 20); line-height: 1.6; color: #95a19a; }\n\n.state-card { margin-top: calc(var(--rpx) * 22); padding: calc(var(--rpx) * 46) calc(var(--rpx) * 28); text-align: center; }\n.state-card.small { padding: calc(var(--rpx) * 34) calc(var(--rpx) * 24); }\n.state-card .empty-mark { margin: 0 auto calc(var(--rpx) * 12); }\n.state-card .empty-title { font-size: calc(var(--rpx) * 29); font-weight: 650; color: #263e33; }\n.state-card .empty-sub { margin-top: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 22); line-height: 1.6; color: #7c8981; }\n\n.detail-loading { display: flex; flex-direction: column; gap: calc(var(--rpx) * 16); }\n.skeleton-hero { height: calc(var(--rpx) * 250); border-radius: calc(var(--rpx) * 30); background: #e8ede7; }\n.skeleton-card { height: calc(var(--rpx) * 170); border-radius: calc(var(--rpx) * 22); background: #eef1ec; }\n\n.sheet-mask {\n  position: fixed; left: 0; right: 0; top: 0; bottom: 0; z-index: 90;\n  background: rgba(18, 36, 31, 0.45);\n  display: flex; align-items: flex-end;\n}\n.edit-sheet {\n  width: 100%; padding: calc(var(--rpx) * 16) calc(var(--rpx) * 28) calc(calc(var(--rpx) * 28) + env(safe-area-inset-bottom));\n  border-radius: calc(var(--rpx) * 30) calc(var(--rpx) * 30) 0 0; background: #ffffff; box-sizing: border-box;\n}\n.sheet-handle { width: calc(var(--rpx) * 70); height: calc(var(--rpx) * 8); margin: 0 auto calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 4); background: #d8ded9; }\n.sheet-head { display: flex; align-items: flex-start; justify-content: space-between; gap: calc(var(--rpx) * 16); }\n.sheet-title { font-size: calc(var(--rpx) * 31); font-weight: 700; color: #1e372c; }\n.sheet-sub { margin-top: calc(var(--rpx) * 4); font-size: calc(var(--rpx) * 21); color: #7c8981; }\n.sheet-close { font-size: calc(var(--rpx) * 38); color: #95a19a; line-height: 1; padding: 0 calc(var(--rpx) * 6); }\n.edit-textarea { width: 100%; min-height: calc(var(--rpx) * 210); margin-top: calc(var(--rpx) * 18); box-sizing: border-box; }\n.sheet-counter { margin-top: calc(var(--rpx) * 8); text-align: right; font-size: calc(var(--rpx) * 20); color: #9aa69f; }\n.sheet-actions { display: flex; gap: calc(var(--rpx) * 14); margin-top: calc(var(--rpx) * 20); }\n.sheet-actions .btn { flex: 1; }\n",
render:function(__d){return __fl([__h("view",{class:"page detail-page"},__fl([__fl([((__x[0](__d,{})) ? __h("view",{class:"detail-loading"},__fl([__h("view",{class:"skeleton-hero"},__fl([]),null),__h("view",{class:"skeleton-card"},__fl([]),null),__h("view",{class:"skeleton-card"},__fl([]),null)]),null) : ((__x[1](__d,{})) ? __h("view",{class:"card state-card"},__fl([__h("view",{class:"empty-mark"},__fl(["!"]),null),__h("view",{class:"empty-title"},__fl(["人物档案暂时不可用"]),null),__h("view",{class:"empty-sub"},__fl([(__s(__x[1](__d,{})))]),null),__h("button",{class:"btn btn-ghost btn-sm mt-20","onTap":"retry"},__fl(["重新加载"]),null)]),null) : __fl([__h("view",{class:"person-hero"},__fl([__h("view",{class:"person-orbit"},__fl([]),null),__h("view",{class:"person-hero-top"},__fl([__h("view",{class:"person-avatar-lg"},__fl([(__s(__x[2](__d,{})))]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"person-name-row"},__fl([__h("view",{class:"person-name"},__fl([(__s(__x[3](__d,{})))]),null),__h("view",{class:"person-relation"},__fl([(__s(__x[4](__d,{})))]),null)]),null),__h("view",{class:"person-line"},__fl([("首次对话 " + __s(__x[5](__d,{})))]),null),__h("view",{class:"person-line soft"},__fl([(__s(__x[6](__d,{})) + " 条记忆 · " + __s(__x[7](__d,{})))]),null)]),null),__h("view",{class:"hero-switch","onTap":"noop",stop:true},__fl([__fl([((__x[8](__d,{})) ? __h("switch",{checked:__x[9](__d,{}),color:"#d9b071",disabled:__x[10](__d,{}),"onChange":"toggleMemoryEnabled"},__fl([]),null) : __h("view",{class:"locked-switch"},__fl(["默认开启"]),null))])]),null)]),null),__h("view",{class:"person-hero-actions"},__fl([__h("button",{class:"hero-action",loading:__x[11](__d,{}),"onTap":"exportJson"},__fl([__h("image",{class:"hero-action-icon",src:"assets/icons/notebook-pen-jade.png"},__fl([]),null),"\n          导出 JSON\n        "]),null)]),null)]),null),__fl([((__x[12](__d,{})) ? __h("view",{class:"demo-banner"},__fl([__h("view",{class:"demo-tag"},__fl(["演示数据"]),null),__h("view",{class:"flex1"},__fl(["后台人物接口尚未就绪；编辑、删除和开关仅在本机演示中生效。"]),null)]),null) : null)]),__fl([((__x[13](__d,{})) ? __h("view",{class:"toggle-note"},__fl(["\n      当前版本记忆默认开启；人物记忆授权开关将在后续版本开放。\n    "]),null) : null)]),__fl([((__x[14](__d,{})) ? __h("view",{class:"disabled-banner"},__fl([__h("view",{class:"disabled-title"},__fl(["记忆授权已关闭"]),null),__h("view",{class:"disabled-sub"},__fl([("机器人不会为 " + __s(__x[3](__d,{})) + " 写入新记忆，也不会在对话中注入已有记忆。历史记忆仍可查看和删除。")]),null)]),null) : null)]),__h("view",{class:"section"},__fl([__h("view",{class:"section-head"},__fl([__h("view",{class:"section-title"},__fl(["记忆列表"]),null),__h("view",{class:"section-more"},__fl([(__s(__x[15](__d,{})) + " 条")]),null)]),null),__h("view",{class:"filter-row"},__fl([__h("view",{class:"filter-chip " + __s(__x[16](__d,{})),"data-type":"all","onTap":"pickFilter"},__fl([("全部 " + __s(__x[15](__d,{})))]),null),__h("view",{class:"filter-chip " + __s(__x[17](__d,{})),"data-type":"fact","onTap":"pickFilter"},__fl([("事实 " + __s(__x[18](__d,{})))]),null),__h("view",{class:"filter-chip " + __s(__x[19](__d,{})),"data-type":"pref","onTap":"pickFilter"},__fl([("偏好 " + __s(__x[20](__d,{})))]),null),__h("view",{class:"filter-chip " + __s(__x[21](__d,{})),"data-type":"event","onTap":"pickFilter"},__fl([("事件 " + __s(__x[22](__d,{})))]),null)]),null),__fl([((__x[23](__d,{})) ? __h("view",{class:"memory-list"},__fl([__each(__x[24](__d,{}),function(item,index,__s1){return __h("view",{class:"memory-card"},__fl([__h("view",{class:"memory-top"},__fl([__h("view",{class:"type-tag " + __s(__x[25](__d,__s1))},__fl([(__s(__x[26](__d,__s1)))]),null),__h("view",{class:"memory-time"},__fl([(__s(__x[27](__d,__s1)))]),null)]),null),__h("view",{class:"memory-content"},__fl([(__s(__x[28](__d,__s1)))]),null),__h("view",{class:"memory-actions"},__fl([__h("view",{class:"memory-action","data-id":__x[29](__d,__s1),"onTap":"openEdit"},__fl(["编辑"]),null),__h("view",{class:"memory-action danger","data-id":__x[29](__d,__s1),"onTap":"deleteMemory"},__fl(["删除"]),null)]),null)]),String(item["id"]));},function(item,index,__s1){return String(item["id"]);},{},"item","index")]),null) : ((__x[15](__d,{})) ? __h("view",{class:"card state-card small"},__fl([__h("view",{class:"empty-title"},__fl(["这个类型下还没有记忆"]),null),__h("view",{class:"empty-sub"},__fl(["切换上方分类查看其他记忆。"]),null)]),null) : __h("view",{class:"card state-card small"},__fl([__h("view",{class:"empty-mark"},__fl([__h("image",{class:"ico-lg",src:"assets/icons/history-jade.png"},__fl([]),null)]),null),__h("view",{class:"empty-title"},__fl(["还没有保存记忆"]),null),__h("view",{class:"empty-sub"},__fl(["云班长只在明确说“记住我……”并获授权后保存。"]),null)]),null)))])]),null),__h("view",{class:"stranger-note"},__fl([__h("view",{class:"stranger-icon"},__fl([__h("image",{class:"ico-sm",src:"assets/icons/shield-check-jade.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"stranger-title"},__fl(["未登记人脸不会读取记忆"]),null),__h("view",{class:"stranger-sub"},__fl(["陌生人只能普通对话，不关联人物档案；关闭开关后，该人物的记忆也不会被写入或注入。"]),null)]),null)]),null),__h("view",{class:"detail-foot"},__fl(["删除为软删除并写入审计；导出包含人物信息与全部记忆。"]),null)])))]),__fl([((__x[30](__d,{})) ? __h("view",{class:"sheet-mask","onTap":"closeEdit",stop:true},__fl([__h("view",{class:"edit-sheet","onTap":"noop",stop:true},__fl([__h("view",{class:"sheet-handle"},__fl([]),null),__h("view",{class:"sheet-head"},__fl([__h("view",{},__fl([__h("view",{class:"sheet-title"},__fl(["编辑记忆"]),null),__h("view",{class:"sheet-sub"},__fl(["修改后会同步到机器人可使用的记忆。"]),null)]),null),__h("view",{class:"sheet-close","onTap":"closeEdit"},__fl(["×"]),null)]),null),__h("textarea",{class:"textarea edit-textarea",value:__x[31](__d,{}),maxlength:"300",placeholder:"请输入记忆内容","onInput":"onEditText"},__fl([]),null),__h("view",{class:"sheet-counter"},__fl([(__s(__x[32](__d,{})) + " / 300")]),null),__h("view",{class:"sheet-actions"},__fl([__h("button",{class:"btn btn-ghost flex1","onTap":"closeEdit"},__fl(["取消"]),null),__h("button",{class:"btn btn-primary flex1","onTap":"saveEdit"},__fl(["保存"]),null)]),null)]),null)]),null) : null)])]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (error);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (person.initial);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (person.name);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (person.relation);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (person.firstTalkText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (person.memoryCount);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (person.memoryEnabled ? '记忆已授权' : '记忆已关闭');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (canToggle);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (person.memoryEnabled);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (toggling);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (exporting);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (demo);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!canToggle);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!person.memoryEnabled);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (counts.all);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (filter === 'all' ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (filter === 'fact' ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (counts.fact);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (filter === 'pref' ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (counts.pref);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (filter === 'event' ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (counts.event);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (visible.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (visible);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.typeClass);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.typeLabel);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.sourceAtText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.content);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.id);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (editing);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (editText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (editText.length);}}}catch(err){return '';}}]
});
__page("pages/music/index",{
cfg:{"navigationBarTitleText":"音乐"},
css:".music-page { padding-bottom: calc(var(--rpx) * 64); }\n\n.music-hero {\n  position: relative;\n  overflow: hidden;\n  padding: calc(var(--rpx) * 34) calc(var(--rpx) * 30) 0;\n  border-radius: calc(var(--rpx) * 30);\n  color: #f5f1e7;\n  background:\n    radial-gradient(calc(var(--rpx) * 420) calc(var(--rpx) * 260) at 94% -10%, rgba(217, 176, 113, 0.3), rgba(217, 176, 113, 0) 66%),\n    linear-gradient(150deg, #0f211b 0%, #1c3a2e 58%, #2a5543 100%);\n  box-shadow: 0 calc(var(--rpx) * 18) calc(var(--rpx) * 44) rgba(18, 36, 31, 0.22);\n}\n.music-orbit {\n  position: absolute; width: calc(var(--rpx) * 240); height: calc(var(--rpx) * 240); right: calc(var(--rpx) * -90); bottom: calc(var(--rpx) * -110);\n  border-radius: 50%; border: calc(var(--rpx) * 1) solid rgba(217, 176, 113, 0.22);\n}\n.music-kicker { position: relative; z-index: 2; font-size: calc(var(--rpx) * 17); letter-spacing: calc(var(--rpx) * 2); color: #a9bfb4; }\n.music-title { position: relative; z-index: 2; margin-top: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 46); font-weight: 760; letter-spacing: calc(var(--rpx) * 3); }\n.music-sub { position: relative; z-index: 2; margin-top: calc(var(--rpx) * 10); font-size: calc(var(--rpx) * 24); line-height: 1.65; color: #c7d8ce; }\n.music-stats {\n  position: relative; z-index: 2; display: grid; grid-template-columns: repeat(3, 1fr);\n  margin: calc(var(--rpx) * 26) calc(var(--rpx) * -30) 0; padding: calc(var(--rpx) * 18) calc(var(--rpx) * 10) calc(var(--rpx) * 22);\n  border-top: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.1);\n  background: rgba(0, 0, 0, 0.1);\n}\n.m-stat { text-align: center; border-right: calc(var(--rpx) * 1) solid rgba(255, 255, 255, 0.08); }\n.m-stat:last-child { border-right: none; }\n.m-value { font-size: calc(var(--rpx) * 34); font-weight: 750; color: #f0d9b5; line-height: 1.2; }\n.m-label { margin-top: calc(var(--rpx) * 2); font-size: calc(var(--rpx) * 19); color: #9fb3a8; }\n\n.playback-card {\n  margin-top: calc(var(--rpx) * 18); padding: calc(var(--rpx) * 22) calc(var(--rpx) * 22) calc(var(--rpx) * 18);\n  border-radius: calc(var(--rpx) * 24); background: #ffffff;\n  border: calc(var(--rpx) * 1) solid rgba(47, 107, 87, 0.2);\n  box-shadow: 0 calc(var(--rpx) * 10) calc(var(--rpx) * 28) rgba(18, 36, 31, 0.06);\n}\n.muted-card { border-color: rgba(18, 36, 31, 0.08); }\n.playback-loading { font-size: calc(var(--rpx) * 23); color: #8b9890; }\n.playback-head { display: flex; align-items: center; justify-content: space-between; gap: calc(var(--rpx) * 12); }\n.playback-label { font-size: calc(var(--rpx) * 20); letter-spacing: calc(var(--rpx) * 1); color: #2f6b57; }\n.playback-tags { display: flex; gap: calc(var(--rpx) * 8); }\n.demo-pill, .duck-pill {\n  padding: calc(var(--rpx) * 2) calc(var(--rpx) * 10); border-radius: calc(var(--rpx) * 10); font-size: calc(var(--rpx) * 18);\n  color: #8a5f27; background: #f6eddd;\n}\n.duck-pill { color: #516b7d; background: #e8eef2; }\n.playback-title { margin-top: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 32); font-weight: 700; color: #1d362c; line-height: 1.3; }\n.robot-progress {\n  height: calc(var(--rpx) * 14); margin-top: calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 7);\n  background: #edf0ea; overflow: hidden;\n}\n.robot-bar {\n  height: 100%; border-radius: calc(var(--rpx) * 7);\n  background: linear-gradient(90deg, #357a63, #a8732f);\n  transition: width .5s linear;\n}\n.playback-foot { display: flex; align-items: center; justify-content: space-between; gap: calc(var(--rpx) * 16); margin-top: calc(var(--rpx) * 12); }\n.playback-time { font-size: calc(var(--rpx) * 22); color: #7d8a82; font-family: \"SF Mono\", Menlo, monospace; }\n.stop-music-btn {\n  height: calc(var(--rpx) * 56); padding: 0 calc(var(--rpx) * 22); border-radius: calc(var(--rpx) * 14);\n  font-size: calc(var(--rpx) * 22); font-weight: 650; color: #a8423a;\n  background: #f8e7e4; border: calc(var(--rpx) * 1) solid rgba(168, 66, 58, 0.16);\n}\n.stop-music-btn::after { border: none; }\n.playback-error { margin-top: calc(var(--rpx) * 12); padding: calc(var(--rpx) * 12) calc(var(--rpx) * 14); border-radius: calc(var(--rpx) * 12); font-size: calc(var(--rpx) * 21); line-height: 1.5; color: #8f352e; background: #fbf1ef; }\n.error-card { border-color: rgba(168, 66, 58, 0.16); }\n.robot-sent-card { border-color: rgba(168, 115, 47, 0.2); }\n.robot-sent-hint { margin-top: calc(var(--rpx) * 6); font-size: calc(var(--rpx) * 20); color: #8b9890; }\n.empty-playback { display: flex; align-items: center; gap: calc(var(--rpx) * 14); padding: calc(var(--rpx) * 20) calc(var(--rpx) * 22); border-color: rgba(18, 36, 31, 0.08); }\n.empty-playback-mark {\n  width: calc(var(--rpx) * 58); height: calc(var(--rpx) * 58); border-radius: calc(var(--rpx) * 18); flex: none;\n  display: flex; align-items: center; justify-content: center;\n  font-size: calc(var(--rpx) * 28); color: #7f9186; background: #f0f3ee;\n}\n.empty-playback-title { font-size: calc(var(--rpx) * 25); font-weight: 620; color: #3b4f45; }\n.empty-playback-sub { margin-top: calc(var(--rpx) * 2); font-size: calc(var(--rpx) * 20); color: #8b9890; }\n\n.music-search {\n  display: flex; align-items: center; gap: calc(var(--rpx) * 10);\n  margin-top: calc(var(--rpx) * 20); padding: 0 calc(var(--rpx) * 20); height: calc(var(--rpx) * 84);\n  border-radius: calc(var(--rpx) * 20); background: #ffffff;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.07);\n  box-shadow: 0 calc(var(--rpx) * 6) calc(var(--rpx) * 18) rgba(18, 36, 31, 0.04);\n}\n.search-mark { font-size: calc(var(--rpx) * 30); color: #8aa095; }\n.search-input { flex: 1; height: calc(var(--rpx) * 84); font-size: calc(var(--rpx) * 25); color: #243d32; }\n\n.music-tabs {\n  display: flex; gap: calc(var(--rpx) * 8); margin-top: calc(var(--rpx) * 18); padding: calc(var(--rpx) * 7);\n  border-radius: calc(var(--rpx) * 19); background: #e9ebe5;\n}\n.music-tab {\n  flex: 1; height: calc(var(--rpx) * 68); border-radius: calc(var(--rpx) * 14);\n  display: flex; align-items: center; justify-content: center; gap: calc(var(--rpx) * 8);\n  font-size: calc(var(--rpx) * 25); color: #5d6b63;\n}\n.music-tab.active { background: #ffffff; color: #17332a; font-weight: 650; box-shadow: 0 calc(var(--rpx) * 2) calc(var(--rpx) * 8) rgba(18, 36, 31, 0.08); }\n.tab-count { font-size: calc(var(--rpx) * 19); color: #8d9991; }\n.music-tab.active .tab-count { color: #2f6b57; }\n\n.chip-scroll { margin-top: calc(var(--rpx) * 16); white-space: nowrap; width: 100%; }\n.chip {\n  display: inline-flex; align-items: center; height: calc(var(--rpx) * 60); padding: 0 calc(var(--rpx) * 20);\n  margin-right: calc(var(--rpx) * 10); border-radius: calc(var(--rpx) * 30); font-size: calc(var(--rpx) * 22);\n  color: #627168; background: #ffffff; border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.07);\n}\n.chip.active { color: #ffffff; background: #2f6b57; border-color: #2f6b57; }\n.sync-note { margin-top: calc(var(--rpx) * 14); font-size: calc(var(--rpx) * 21); color: #8b9890; }\n\n.music-list { margin-top: calc(var(--rpx) * 16); display: flex; flex-direction: column; gap: calc(var(--rpx) * 12); }\n.track-card {\n  padding: calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 22); background: #ffffff;\n  border: calc(var(--rpx) * 1) solid rgba(18, 36, 31, 0.07);\n  box-shadow: 0 calc(var(--rpx) * 8) calc(var(--rpx) * 22) rgba(18, 36, 31, 0.04);\n}\n.track-card.playing { border-color: rgba(47, 107, 87, 0.3); box-shadow: 0 calc(var(--rpx) * 12) calc(var(--rpx) * 28) rgba(47, 107, 87, 0.09); }\n.track-main { display: flex; align-items: center; gap: calc(var(--rpx) * 16); }\n.cover {\n  width: calc(var(--rpx) * 96); height: calc(var(--rpx) * 96); border-radius: calc(var(--rpx) * 22); flex: none;\n  display: flex; align-items: center; justify-content: center;\n  box-shadow: inset 0 0 0 calc(var(--rpx) * 1) rgba(255, 255, 255, 0.22);\n}\n.tone-0 { background: linear-gradient(145deg, #2f6b57, #1b3e31); }\n.tone-1 { background: linear-gradient(145deg, #b8843f, #7e5323); }\n.tone-2 { background: linear-gradient(145deg, #516b7d, #2f4352); }\n.cover-icon { width: calc(var(--rpx) * 46); height: calc(var(--rpx) * 46); opacity: .95; }\n.track-title { font-size: calc(var(--rpx) * 28); font-weight: 660; color: #1d362c; line-height: 1.35; }\n.track-artist { margin-top: calc(var(--rpx) * 4); font-size: calc(var(--rpx) * 22); color: #75837a; }\n.track-tags { display: flex; flex-wrap: wrap; gap: calc(var(--rpx) * 7); margin-top: calc(var(--rpx) * 9); }\n.track-tag {\n  padding: calc(var(--rpx) * 2) calc(var(--rpx) * 10); border-radius: calc(var(--rpx) * 10); font-size: calc(var(--rpx) * 18);\n  color: #577064; background: #eef4f0;\n}\n.track-tag.soft { color: #7b8a82; background: #f3f5f1; }\n.track-tag.sync-ok { color: #2f6b57; background: #e3efe9; }\n.track-tag.sync-off { color: #8a6a3e; background: #f6eddd; }\n.play-btn {\n  flex: none; min-width: calc(var(--rpx) * 112); height: calc(var(--rpx) * 60); padding: 0 calc(var(--rpx) * 14);\n  border-radius: calc(var(--rpx) * 16); font-size: calc(var(--rpx) * 22); font-weight: 650;\n  color: #2f6b57; background: #e8f1ec; border: calc(var(--rpx) * 1) solid rgba(47, 107, 87, 0.18);\n  display: flex; align-items: center; justify-content: center;\n}\n.play-btn::after { border: none; }\n.play-btn.stop { color: #a8423a; background: #f8e7e4; border-color: rgba(168, 66, 58, 0.16); }\n.play-btn[disabled] { opacity: .5; }\n.player-row { display: flex; align-items: center; gap: calc(var(--rpx) * 14); margin-top: calc(var(--rpx) * 14); }\n.player-progress { flex: 1; height: calc(var(--rpx) * 8); border-radius: calc(var(--rpx) * 4); background: #edf0ea; overflow: hidden; }\n.player-bar { height: 100%; border-radius: calc(var(--rpx) * 4); background: linear-gradient(90deg, #357a63, #a8732f); transition: width .2s linear; }\n.player-time { flex: none; font-size: calc(var(--rpx) * 19); color: #85928a; font-family: \"SF Mono\", Menlo, monospace; }\n\n.music-loading { margin-top: calc(var(--rpx) * 18); display: flex; flex-direction: column; gap: calc(var(--rpx) * 12); }\n.skeleton-row { display: flex; align-items: center; gap: calc(var(--rpx) * 16); padding: calc(var(--rpx) * 18); border-radius: calc(var(--rpx) * 22); background: #ffffff; }\n.skeleton-cover { width: calc(var(--rpx) * 96); height: calc(var(--rpx) * 96); border-radius: calc(var(--rpx) * 22); background: #eef1ec; }\n.skeleton-line { height: calc(var(--rpx) * 20); border-radius: calc(var(--rpx) * 10); background: #eef1ec; margin: calc(var(--rpx) * 10) 0; }\n.skeleton-line.w60 { width: 60%; }\n.skeleton-line.w40 { width: 40%; }\n\n.state-card { margin-top: calc(var(--rpx) * 20); padding: calc(var(--rpx) * 46) calc(var(--rpx) * 28); text-align: center; }\n.state-card.small { padding: calc(var(--rpx) * 34) calc(var(--rpx) * 24); }\n.state-card .empty-mark { margin: 0 auto calc(var(--rpx) * 12); }\n.state-card .empty-title { font-size: calc(var(--rpx) * 29); font-weight: 650; color: #263e33; }\n.state-card .empty-sub { margin-top: calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 22); line-height: 1.6; color: #7c8981; }\n\n.music-foot { margin-top: calc(var(--rpx) * 26); padding: 0 calc(var(--rpx) * 8); font-size: calc(var(--rpx) * 20); line-height: 1.65; color: #95a19a; }\n",
render:function(__d){return __fl([__h("view",{class:"page music-page"},__fl([__h("view",{class:"music-hero"},__fl([__h("view",{class:"music-orbit"},__fl([]),null),__h("view",{class:"music-kicker"},__fl(["MUSIC · 云班长曲库"]),null),__h("view",{class:"music-title"},__fl(["音乐"]),null),__h("view",{class:"music-sub"},__fl(["歌曲与氛围音频，只读浏览；已同步曲目可直接让机器人播放。"]),null),__h("view",{class:"music-stats"},__fl([__h("view",{class:"m-stat"},__fl([__h("view",{class:"m-value"},__fl([(__s(__x[0](__d,{})))]),null),__h("view",{class:"m-label"},__fl(["歌曲"]),null)]),null),__h("view",{class:"m-stat"},__fl([__h("view",{class:"m-value"},__fl([(__s(__x[1](__d,{})))]),null),__h("view",{class:"m-label"},__fl(["音频"]),null)]),null),__h("view",{class:"m-stat"},__fl([__h("view",{class:"m-value"},__fl([(__s(__x[2](__d,{})))]),null),__h("view",{class:"m-label"},__fl(["机器人可播"]),null)]),null)]),null)]),null),__fl([((__x[3](__d,{})) ? __h("view",{class:"playback-card muted-card"},__fl([__h("view",{class:"playback-loading"},__fl(["正在读取机器人播放状态…"]),null)]),null) : ((__x[4](__d,{})) ? __h("view",{class:"playback-card"},__fl([__h("view",{class:"playback-head"},__fl([__h("view",{class:"playback-label"},__fl(["机器人正在播放"]),null),__h("view",{class:"playback-tags"},__fl([__fl([((__x[6](__d,{})) ? __h("view",{class:"duck-pill"},__fl(["已降低音量"]),null) : null)])]),null)]),null),__h("view",{class:"playback-title"},__fl([(__s(__x[7](__d,{})))]),null),__h("view",{class:"robot-progress"},__fl([__h("view",{class:"robot-bar",style:"width: " + __s(__x[8](__d,{})) + "%"},__fl([]),null)]),null),__h("view",{class:"playback-foot"},__fl([__h("view",{class:"playback-time"},__fl([(__s(__x[9](__d,{})) + " / " + __s(__x[10](__d,{})))]),null),__h("button",{class:"stop-music-btn",loading:__x[11](__d,{}),"onTap":"confirmStopPlayback"},__fl(["停止"]),null)]),null),__fl([((__x[12](__d,{})) ? __h("view",{class:"playback-error"},__fl([(__s(__x[12](__d,{})))]),null) : null)])]),null) : ((__x[5](__d,{})) ? __h("view",{class:"playback-card error-card"},__fl([__h("view",{class:"playback-error"},__fl([(__s(__x[5](__d,{})))]),null),__h("button",{class:"btn btn-ghost btn-sm mt-12","onTap":"retryPlayback"},__fl(["重试"]),null)]),null) : __h("view",{class:"playback-card empty-playback"},__fl([__h("view",{class:"empty-playback-mark"},__fl(["♪"]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"empty-playback-title"},__fl(["当前未播放音乐"]),null),__h("view",{class:"empty-playback-sub"},__fl(["在机器人旁点歌或让云班长播放"]),null)]),null)]),null))))]),__fl([((__x[13](__d,{})) ? __h("view",{class:"playback-card error-card"},__fl([__h("view",{class:"playback-error"},__fl([(__s(__x[5](__d,{})))]),null),__h("button",{class:"btn btn-ghost btn-sm mt-12","onTap":"retryPlayback"},__fl(["重试"]),null)]),null) : null)]),__fl([((__x[14](__d,{})) ? __h("view",{class:"playback-card robot-sent-card"},__fl([__h("view",{class:"playback-head"},__fl([__h("view",{class:"playback-label"},__fl(["已发送到机器人播放"]),null),__h("view",{class:"duck-pill"},__fl(["本地状态"]),null)]),null),__h("view",{class:"playback-title"},__fl([(__s(__x[15](__d,{})))]),null),__h("view",{class:"robot-sent-hint"},__fl(["实时进度以后台音乐状态接口开放为准"]),null),__h("view",{class:"playback-foot"},__fl([__h("view",{class:"playback-time"},__fl(["机器人音乐"]),null),__h("button",{class:"stop-music-btn",loading:__x[16](__d,{}),"onTap":"stopRobotPlayback"},__fl(["停止"]),null)]),null)]),null) : null)]),__h("view",{class:"music-search"},__fl([__h("view",{class:"search-mark"},__fl(["⌕"]),null),__h("input",{class:"search-input",value:__x[17](__d,{}),placeholder:"搜索歌名、歌手或音频名称","onInput":"onSearch"},__fl([]),null)]),null),__h("view",{class:"music-tabs"},__fl([__h("view",{class:"music-tab " + __s(__x[18](__d,{})),"data-tab":"music","onTap":"switchTab"},__fl([__h("text",{},__fl(["歌曲"]),null),__h("text",{class:"tab-count"},__fl([(__s(__x[0](__d,{})))]),null)]),null),__h("view",{class:"music-tab " + __s(__x[19](__d,{})),"data-tab":"audio","onTap":"switchTab"},__fl([__h("text",{},__fl(["音频"]),null),__h("text",{class:"tab-count"},__fl([(__s(__x[1](__d,{})))]),null)]),null)]),null),__fl([((__x[20](__d,{})) ? __h("view",{class:"music-loading"},__fl([__each(__x[48](__d,{}),function(item,index,__s3){return __h("view",{class:"skeleton-row"},__fl([__h("view",{class:"skeleton-cover"},__fl([]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"skeleton-line w60"},__fl([]),null),__h("view",{class:"skeleton-line w40"},__fl([]),null)]),null)]),String(item));},function(item,index,__s3){return String(item);},{},"item","index")]),null) : ((__x[21](__d,{})) ? __h("view",{class:"card state-card"},__fl([__h("view",{class:"empty-mark"},__fl(["!"]),null),__h("view",{class:"empty-title"},__fl(["音乐库暂时不可用"]),null),__h("view",{class:"empty-sub"},__fl([(__s(__x[21](__d,{})))]),null),__h("button",{class:"btn btn-ghost btn-sm mt-20","onTap":"retry"},__fl(["重新加载"]),null)]),null) : __fl([__fl([((__x[22](__d,{})) ? __h("view",{class:"sync-note"},__fl([(__s(__x[22](__d,{})))]),null) : null)]),__fl([((__x[23](__d,{})) ? __h("scroll-view",{scrollX:true,class:"chip-scroll"},__fl([__h("view",{class:"chip " + __s(__x[24](__d,{})),"data-category":"","onTap":"pickCategory"},__fl(["全部"]),null),__each(__x[25](__d,{}),function(item,index,__s1){return __h("view",{class:"chip " + __s(__x[26](__d,__s1)),"data-category":__x[27](__d,__s1),"onTap":"pickCategory"},__fl([(__s(__x[27](__d,__s1)))]),String(item));},function(item,index,__s1){return String(item);},{},"item","index")]),null) : null)]),__fl([((__x[28](__d,{})) ? __h("view",{class:"music-list"},__fl([__each(__x[31](__d,{}),function(item,index,__s2){return __h("view",{class:"track-card " + __s(__x[32](__d,__s2))},__fl([__h("view",{class:"track-main"},__fl([__h("view",{class:"cover tone-" + __s(__x[33](__d,__s2))},__fl([__h("image",{class:"cover-icon",src:"assets/icons/music-4-white.png"},__fl([]),null)]),null),__h("view",{class:"flex1"},__fl([__h("view",{class:"track-title"},__fl([(__s(__x[34](__d,__s2)))]),null),__h("view",{class:"track-artist"},__fl([(__s(__x[35](__d,__s2)) + __s(__x[36](__d,__s2)))]),null),__h("view",{class:"track-tags"},__fl([__h("text",{class:"track-tag"},__fl([(__s(__x[37](__d,__s2)))]),null),__fl([((__x[38](__d,__s2)) ? __h("text",{class:"track-tag soft"},__fl([(__s(__x[38](__d,__s2)))]),null) : null)]),__fl([((__x[39](__d,__s2)) ? __h("text",{class:"track-tag soft"},__fl([(__s(__x[39](__d,__s2)) + " BPM")]),null) : null)]),__fl([((__x[40](__d,__s2)) ? __h("text",{class:"track-tag soft"},__fl([(__s(__x[40](__d,__s2)))]),null) : null)]),__fl([((__x[41](__d,__s2)) ? __h("text",{class:"track-tag " + __s(__x[42](__d,__s2))},__fl([(__s(__x[43](__d,__s2)))]),null) : null)])]),null)]),null),__h("button",{class:"play-btn " + __s(__x[44](__d,__s2)),"data-item":__x[27](__d,__s2),disabled:__x[45](__d,__s2),loading:__x[46](__d,__s2),"onTap":"playOnRobot"},__fl([__fl([((__x[45](__d,__s2)) ? __h("text",{},__fl(["未同步"]),null) : ((__x[47](__d,__s2)) ? __h("text",{},__fl(["停止"]),null) : __h("text",{},__fl(["机器人播放"]),null)))])]),null)]),null)]),String(item["id"]));},function(item,index,__s2){return String(item["id"]);},{},"item","index")]),null) : __h("view",{class:"card state-card small"},__fl([__h("view",{class:"empty-mark"},__fl(["♪"]),null),__h("view",{class:"empty-title"},__fl([(__s(__x[29](__d,{})))]),null),__h("view",{class:"empty-sub"},__fl([(__s(__x[30](__d,{})))]),null)]),null))])])))]),__h("view",{class:"music-foot"},__fl(["只读曲库：不提供上传、编辑或删除；“机器人可播”按 Companion 音乐目录实时比对。手机试听需后台开放 App 音频流，当前请直接让机器人播放。"]),null)]),null)]);},
x:[function(__d,__s){try{with(__d||{}){with(__s||{}){return (stats.songs);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (stats.audio);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (stats.syncedText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (playbackLoading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (playback);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (playbackError);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (playback.ducked);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (playback.title);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (playback.percent);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (playback.positionText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (playback.durationText);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (stopping);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (stopError);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (playback && playbackError);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (robotPlayingTitle && !playback);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (robotPlayingTitle);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (robotStopLoading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (q);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (tab === 'music' ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (tab === 'audio' ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (loading);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (error);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (syncNote);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (categories.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeCategory === '' ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (categories);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (activeCategory === item ? 'active' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (visible.length);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (q || activeCategory ? '没有匹配的音乐' : '暂无音乐');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (q || activeCategory ? '换个关键词或分类试试。' : '后台发布歌曲或音频后会显示在这里。');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (visible);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (robotPlayingFile === item.robotName ? 'playing' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.tone);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.title);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.artist);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.album ? ' · ' + item.album : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.category);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.language);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.bpm);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.duration);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (syncKnown);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.synced ? 'sync-ok' : 'sync-off');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (item.synced ? '机器人可播' : '未同步');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (robotPlayingFile === item.robotName ? 'stop' : '');}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (!item.synced);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (robotPlayLoading === item.id);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return (robotPlayingFile === item.robotName);}}}catch(err){return '';}},function(__d,__s){try{with(__d||{}){with(__s||{}){return ([1,2,3]);}}}catch(err){return '';}}]
});
