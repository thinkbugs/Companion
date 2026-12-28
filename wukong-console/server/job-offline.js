'use strict';

const OFFLINE_CODES = new Set([
  'companion_offline',
  'companion_timeout',
  'companion_unreachable',
  'hub_offline',
  'hub_timeout',
  'hub_unreachable',
  'hub_network',
  'device_unreachable',
  'device_offline',
  'device_state_unreachable',
  'network_error',
  'network_unreachable',
  'timeout',
  'etimedout',
  'econnrefused',
  'econnreset',
  'enotfound',
  'ehostunreach',
  'eai_again',
  'fetch_failed',
]);

function isOfflineFailure(result) {
  if (!result || result.ok) return false;
  const code = String(result.code || '').toLowerCase();
  const msg = String(result.error || '');
  if (OFFLINE_CODES.has(code)) return true;
  if (/(^|_)(unreachable|offline|network|timeout)($|_)/.test(code)) return true;
  if (code === 'companion_http' && /HTTP (502|503|504)\b/i.test(msg)) return true;
  if (/(Hub 不可达|Hub 请求超时|伴侣 HTTP 超时|伴侣 HTTP 不可达|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH)/i.test(msg)) return true;
  return false;
}

module.exports = { OFFLINE_CODES: [...OFFLINE_CODES], isOfflineFailure };
