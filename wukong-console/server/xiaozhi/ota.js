'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const log = require('./logger');
const store = require('./store');
const { pickLanIP, normalizeMac, macUnderscored } = require('./util');

function publicHost() {
  return config.get().server.publicHost || pickLanIP();
}

function publicEndpoint() {
  const host = publicHost();
  if (host.includes(':')) return host;
  return `${host}:${config.get().server.httpPort}`;
}

function buildOtaResponse(req, body) {
  const cfg = config.get();
  const host = publicHost();
  let mac = normalizeMac(req.headers['device-id']);
  let appVersion = '';
  let board = '';
  if (body && typeof body === 'object') {
    if (!mac) mac = normalizeMac(body.mac_address || (body.board && (body.board.mac || body.board.type)) || '');
    appVersion = (body.application && body.application.version) || body.firmware_version || '';
    board = (body.board && (body.board.type || body.board.name)) || '';
  }
  if (!mac) mac = `ota-${String(req.socket.remoteAddress || '').replace(/[^0-9a-f.:]/gi, '')}`;
  const clientUuid = String(req.headers['client-id'] || '').replace(/[^0-9a-zA-Z-]/g, '') || crypto.randomUUID();

  const device = store.recordOta(mac, {
    appVersion,
    board,
    transport: cfg.transports.mqtt ? 'mqtt/ws' : 'ws',
  });

  const response = {
    server_time: {
      timestamp: Date.now(),
      timezone_offset: 480,
      timeZone: 'Asia/Shanghai',
    },
    firmware: {
      version: appVersion || '1.0.0',
      url: '',
    },
  };

  if (cfg.ota.firmwareVersion && cfg.ota.firmwareUrl) {
    response.firmware = {
      version: cfg.ota.firmwareVersion,
      url: cfg.ota.firmwareUrl.replace('{host}', host),
      force: 0,
    };
  }

  if (cfg.transports.ws) {
    response.websocket = {
      url: `ws://${publicEndpoint()}/xiaozhi/v1/`,
      token: cfg.ota.wsToken || '',
      version: 3,
    };
  }

  if (cfg.transports.mqtt) {
    const parts = ['GID_default', macUnderscored(mac), clientUuid];
    const clientId = parts.join('@@@');
    const username = Buffer.from(JSON.stringify({ ip: req.socket.remoteAddress || '' })).toString('base64');
    const signature = crypto.createHmac('sha256', cfg.mqtt.signatureKey)
      .update(`${clientId}|${username}`).digest('base64');
    response.mqtt = {
      endpoint: `${host.split(':')[0]}:${cfg.server.mqttPort}`,
      client_id: clientId,
      username,
      password: signature,
      publish_topic: 'device-server',
      subscribe_topic: `devices/p2p/${macUnderscored(mac)}`,
      keepalive: 240,
    };
  }

  if (cfg.ota.activation && device && !device.activated) {
    if (!device.activationCode) {
      device.activationCode = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    }
    response.activation = {
      code: device.activationCode,
      message: `http://${publicEndpoint()}\n${device.activationCode}`,
      challenge: mac,
    };
  }

  log.info(`OTA ${mac} app=${appVersion || '-'} board=${board || '-'} ws=${!!response.websocket} mqtt=${!!response.mqtt}`);
  return { response, mac };
}

function handleOta(req, res, bodyBuf) {
  let body = null;
  if (bodyBuf && bodyBuf.length) {
    try { body = JSON.parse(bodyBuf.toString('utf8')); } catch { /* ignore */ }
  }
  try {
    const { response } = buildOtaResponse(req, body);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(response));
  } catch (e) {
    log.error('OTA 处理失败:', e);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end('{"error":"ota failed"}');
  }
}

function handleActivate(req, res) {
  const mac = normalizeMac(req.headers['device-id']);
  if (mac) store.markActivated(mac);
  log.info(`激活请求 ${mac || '(未知设备)'}`);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end('{"ok":true}');
}

function handleFirmwareDownload(req, res, name) {
  const safe = path.basename(name || '');
  const file = path.join(config.DATA_DIR, 'firmware', safe);
  if (!safe || !fs.existsSync(file)) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  const stat = fs.statSync(file);
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': stat.size,
  });
  fs.createReadStream(file).pipe(res);
}

module.exports = {
  publicHost,
  publicEndpoint,
  buildOtaResponse,
  handleOta,
  handleActivate,
  handleFirmwareDownload,
};
