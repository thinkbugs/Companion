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
