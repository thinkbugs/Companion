'use strict';

function escapeWifiText(input) {
  return String(input === undefined || input === null ? '' : input).replace(/["\\;,:]/g, (ch) => '\\' + ch);
}

function qrSecurityType(security) {
  const s = String(security || '').trim().toLowerCase();
  if (['nopass', 'none', 'open', '开放', '无密码'].indexOf(s) >= 0) return 'nopass';
  if (s === 'wep') return 'WEP';
  return 'WPA';
}

function buildWifiQrPayload(opts) {
  const o = opts || {};
  const ssid = String(o.ssid === undefined || o.ssid === null ? '' : o.ssid);
  if (!ssid) throw new Error('请输入 WiFi 名称（SSID）');
  const type = qrSecurityType(o.security);
  const password = o.password === undefined || o.password === null ? '' : String(o.password);
  let out = 'WIFI:T:' + type + ';S:' + escapeWifiText(ssid) + ';';
  if (type !== 'nopass') out += 'P:' + escapeWifiText(password) + ';';
  out += 'H:' + (o.hidden ? 'true' : 'false') + ';;';
  return out;
}

module.exports = { escapeWifiText, qrSecurityType, buildWifiQrPayload };
