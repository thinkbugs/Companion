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
          const sessionInvalid = data.code === 'app_session_invalid'
            || (!data.code && /登录已过期|未登录/.test(String(data.error || '')));
          if (!opts.noAuthRedirect && sessionInvalid) {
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
        reject({
          status: res.statusCode,
          code: data.code || '',
          message: data.detail || data.error || data.message || data.hint || ('请求失败 HTTP ' + res.statusCode),
          hint: data.hint || '',
          retryable: !!data.retryable,
          data,
        });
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
function overview(deviceId) {
  const qs = [];
  if (deviceId) qs.push('deviceId=' + deviceId);
  qs.push('_t=' + Date.now());
  return request('/api/app/v1/me/overview?' + qs.join('&'), {
    header: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
  });
}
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

function arrayBufferText(buf) {
  try {
    const bytes = new Uint8Array(buf);
    let str = '';
    for (let i = 0; i < bytes.length; i += 1) {
      str += '%' + ('00' + bytes[i].toString(16)).slice(-2);
    }
    return decodeURIComponent(str);
  } catch (e) { return ''; }
}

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
        let detail = '';
        if (res.data && res.data.byteLength) {
          try {
            const body = JSON.parse(arrayBufferText(res.data) || '{}');
            detail = body.error || body.message || '';
          } catch (e) { detail = ''; }
        }
        reject({
          status: res.statusCode,
          message: res.statusCode === 429 ? '画面刷新太频繁' : (detail || ('读取设备画面失败（HTTP ' + res.statusCode + '）')),
        });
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
function staffHome() { return request('/api/app/v1/staff/home', { timeout: 15000 }); }
function runStaffSchedule(id) { return request('/api/app/v1/staff/schedules/' + id + '/run', { method: 'POST', timeout: 20000 }); }
function resolveStaffHandoff(id) { return request('/api/app/v1/staff/handoffs/' + id + '/resolve', { method: 'POST' }); }
function resolveStaffAlert(id) { return request('/api/app/v1/staff/alerts/' + id + '/resolve', { method: 'POST' }); }
function memories() { return request('/api/app/v1/memories'); }
function deleteMemory(id) { return request('/api/app/v1/memories/' + id, { method: 'DELETE' }); }
function people() { return request('/openapi/v1/people', { noAuthRedirect: true, appTokenHeader: true }); }
function personMemory(id) { return request('/openapi/v1/people/' + encodeURIComponent(id) + '/memory', { noAuthRedirect: true, appTokenHeader: true }); }
function addPersonMemory(id, content, type) {
  return request('/openapi/v1/people/' + encodeURIComponent(id) + '/memory', {
    method: 'POST', data: { content, type: type || 'fact' }, noAuthRedirect: true, appTokenHeader: true,
  });
}
function updatePersonMemory(personId, memoryId, content, type) {
  const data = { content };
  if (type) data.type = type;
  return request('/openapi/v1/people/' + encodeURIComponent(personId) + '/memory/' + encodeURIComponent(memoryId), {
    method: 'PATCH', data, noAuthRedirect: true, appTokenHeader: true,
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
function openDevices() {
  return request('/openapi/v1/devices', { noAuthRedirect: true, appTokenHeader: true });
}
function openDeviceStatus(id) {
  return request('/openapi/v1/devices/' + encodeURIComponent(id) + '/status', { noAuthRedirect: true, appTokenHeader: true, timeout: 12000 });
}
function openDeviceCommand(id, body, timeout) {
  return request('/openapi/v1/devices/' + encodeURIComponent(id) + '/command', {
    method: 'POST', data: body, noAuthRedirect: true, appTokenHeader: true, timeout: timeout || 20000,
  });
}
function media() { return request('/api/app/v1/media'); }
function favorites(kind) { return request('/api/app/v1/favorites' + (kind ? '?kind=' + encodeURIComponent(kind) : '')); }
function addFavorite(kind, refId, label) { return request('/api/app/v1/favorites', { method: 'POST', data: { kind, refId, label } }); }
function removeFavorite(id) { return request('/api/app/v1/favorites/' + id, { method: 'DELETE' }); }

function remoteMove(deviceId, dir, step) { return request('/api/app/v1/devices/' + deviceId + '/remote/move', { method: 'POST', data: { dir, step }, timeout: 12000 }); }
function remoteStop(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/remote/stop', { method: 'POST', timeout: 12000 }); }
function remoteStatus(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/remote/status', { timeout: 8000 }); }
function wifiStatus(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/wifi/status', { timeout: 12000 }); }
function wifiScan(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/wifi/scan', { method: 'POST', timeout: 20000 }); }
function wifiConnect(deviceId, data) {
  return request('/api/app/v1/devices/' + deviceId + '/wifi/connect', {
    method: 'POST', data: data || {}, timeout: 30000,
  });
}
function wifiForget(deviceId, data) {
  return request('/api/app/v1/devices/' + deviceId + '/wifi/forget', {
    method: 'POST', data: data || {}, timeout: 15000,
  });
}
function deviceVoice(deviceId) { return request('/api/app/v1/devices/' + deviceId + '/voice', { timeout: 8000 }); }
function deviceVoiceSilence(deviceId, on) {
  return request('/api/app/v1/devices/' + deviceId + '/voice/silence', {
    method: 'POST', data: { on: !!on }, timeout: 15000,
  });
}
function devicePrivacyEvents(deviceId, limit) {
  return request('/api/app/v1/devices/' + deviceId + '/privacy/events?limit=' + encodeURIComponent(limit || 50), { timeout: 10000 });
}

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
function notifications(limit, unread) {
  const qs = ['limit=' + encodeURIComponent(limit || 50)];
  if (unread) qs.push('unread=1');
  return request('/api/app/v1/notifications?' + qs.join('&'), { timeout: 12000 });
}
function readNotification(id) {
  return request('/api/app/v1/notifications/' + encodeURIComponent(id) + '/read', { method: 'POST', timeout: 12000 });
}
function readAllNotifications() {
  return request('/api/app/v1/notifications/read-all', { method: 'POST', timeout: 12000 });
}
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

function isDevelopEnv() {
  try {
    const info = wx.getAccountInfoSync();
    return info && info.miniProgram && info.miniProgram.envVersion === 'develop';
  } catch (e) {
    return false;
  }
}
function jobs() {
  if (isDevelopEnv()) {
    return request('/api/app/v1/jobs?develop=1', { header: { 'x-job-develop': '1' } });
  }
  return request('/api/app/v1/jobs');
}
function startJob(code, deviceId, params) {
  return request('/api/app/v1/jobs/' + encodeURIComponent(code) + '/start', {
    method: 'POST', data: { deviceId, params: params || {} }, timeout: 30000,
  });
}
function jobSessions(query) {
  const q = [];
  const p = query || {};
  if (p.deviceId) q.push('deviceId=' + p.deviceId);
  if (p.status) q.push('status=' + encodeURIComponent(p.status));
  if (p.limit) q.push('limit=' + p.limit);
  return request('/api/app/v1/job-sessions' + (q.length ? '?' + q.join('&') : ''));
}
function jobSession(id) { return request('/api/app/v1/job-sessions/' + encodeURIComponent(id)); }
function jobSessionAction(id, action) {
  return request('/api/app/v1/job-sessions/' + encodeURIComponent(id) + '/' + action, { method: 'POST', timeout: 15000 });
}
function jobEvents(id, since) {
  return request('/api/app/v1/job-sessions/' + encodeURIComponent(id) + '/events?since=' + (since || 0), { timeout: 12000 });
}
function jobArtifacts(id) { return request('/api/app/v1/job-sessions/' + encodeURIComponent(id) + '/artifacts'); }
function downloadJobArtifact(id, timeout) {
  return new Promise((resolve, reject) => {
    const token = getToken();
    wx.downloadFile({
      url: getBase() + '/api/app/v1/job-artifacts/' + encodeURIComponent(id) + '/raw',
      timeout: timeout || 15000,
      header: token ? { Authorization: 'Bearer ' + token, 'x-app-token': token } : {},
      success(res) {
        if (res.statusCode === 200 && res.tempFilePath) { resolve(res.tempFilePath); return; }
        reject({
          status: res.statusCode,
          message: res.statusCode === 404 ? '证据文件不存在或已清理' : ('证据下载失败（HTTP ' + res.statusCode + '）'),
        });
      },
      fail(err) { reject({ status: 0, message: (err && err.errMsg) || '证据下载失败' }); },
    });
  });
}
function jobApprovals(status) {
  return request('/api/app/v1/job-approvals?status=' + encodeURIComponent(status || 'pending'));
}
function decideApproval(id, decision, note) {
  return request('/api/app/v1/job-approvals/' + encodeURIComponent(id) + '/decide', {
    method: 'POST', data: { decision, note: note || '' }, timeout: 15000,
  });
}
function jobShifts() { return request('/api/app/v1/job-shifts'); }
function createJobShift(data) { return request('/api/app/v1/job-shifts', { method: 'POST', data }); }
function updateJobShift(id, data) {
  return request('/api/app/v1/job-shifts/' + encodeURIComponent(id), { method: 'PATCH', data });
}

function skillMarketCatalog(deviceId) {
  return request('/api/app/v1/skill-market/catalog?deviceId=' + encodeURIComponent(deviceId), { timeout: 15000 });
}
function skillMarketAction(deviceId, skillKey, action) {
  return request('/api/app/v1/skill-market/devices/' + encodeURIComponent(deviceId) + '/skills/' + encodeURIComponent(skillKey) + '/' + encodeURIComponent(action), { method: 'POST', timeout: 20000 });
}
function rateSkill(deviceId, skillKey, rating, comment) {
  return request('/api/app/v1/skill-market/devices/' + encodeURIComponent(deviceId) + '/skills/' + encodeURIComponent(skillKey) + '/rating', { method: 'POST', data: { rating, comment: comment || '' }, timeout: 15000 });
}
function skillMarketVersions(deviceId, skillKey) {
  return request('/api/app/v1/skill-market/catalog/' + encodeURIComponent(skillKey) + '/versions?deviceId=' + encodeURIComponent(deviceId), { timeout: 15000 });
}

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
  alerts, handoffs, staffOverview, staffHome, runStaffSchedule, resolveStaffHandoff, resolveStaffAlert, memories, deleteMemory,
  people, personMemory, addPersonMemory, updatePersonMemory, deletePersonMemory, exportPersonMemory, togglePersonMemory,
  media, deviceMusic, stopDeviceMusic, openDevices, openDeviceStatus, openDeviceCommand,
  favorites, addFavorite, removeFavorite, remoteMove, remoteStop, remoteStatus, wifiStatus, wifiScan, wifiConnect, wifiForget, deviceVoice, deviceVoiceSilence, devicePrivacyEvents,
  performances, previewPerformance, startPerformance, performanceRun, activePerformance, stopPerformance, downloadPerformance, removePerformanceDownload, marketPackages, marketPackage, claimMarketPackage, marketClaimed, requestHandoff, appointmentSlots, createAppointment, myAppointments, cancelAppointment, checkinAppointment, staffAppointments, staffAppointmentAction, staffWindows, anniversaries, createAnniversary, deleteAnniversary, toggleAnniversary, familyMessages, sendFamilyMessage, playFamilyMessage, notifications, readNotification, readAllNotifications, rituals, createRitual, deleteRitual, toggleRitual, takeTicket, currentTicket, cancelTicket, submitReview, myReview, staffTickets, callTicket, ticketAction, staffReviews, staffJourney, familyVoice, enrollFamilyVoice, previewFamilyVoice, deleteFamilyVoice, skillMarketCatalog, skillMarketAction, rateSkill, skillMarketVersions,
  jobs, startJob, jobSessions, jobSession, jobSessionAction, jobEvents, jobArtifacts, downloadJobArtifact, jobApprovals, decideApproval, jobShifts, createJobShift, updateJobShift,
};
