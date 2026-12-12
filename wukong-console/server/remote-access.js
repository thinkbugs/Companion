'use strict';

const crypto = require('crypto');
const db = require('./db');

// Remote tokens are embedded in every device config fetch and appended to
// remote-proxy URLs. Rotating them limits the blast radius of a leaked URL.
const TTL_MS = 24 * 3600 * 1000;

function tokenFor(device) {
  if (!device) return '';
  const now = Date.now();
  const issuedAt = Number(device.remote_token_at) || 0;
  if (device.remote_token && now - issuedAt < TTL_MS) return device.remote_token;
  const token = crypto.randomBytes(24).toString('hex');
  db.run('UPDATE devices SET remote_token = ?, remote_token_at = ? WHERE id = ?', token, now, device.id);
  device.remote_token = token;
  device.remote_token_at = now;
  return token;
}

module.exports = { tokenFor, TTL_MS };
