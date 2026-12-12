'use strict';

const WebSocket = require('ws');
const log = require('./logger');
const config = require('./config');
const { Session } = require('./session');
const { normalizeMac } = require('./util');

function encodeFrame(version, opus, timestamp) {
  if (version === 2) {
    const header = Buffer.alloc(16);
    header.writeUInt16BE(2, 0);
    header.writeUInt16BE(0, 2);
    header.writeUInt32BE(0, 4);
    header.writeUInt32BE(timestamp >>> 0, 8);
    header.writeUInt32BE(opus.length, 12);
    return Buffer.concat([header, opus]);
  }
  if (version === 3) {
    const header = Buffer.alloc(4);
    header.writeUInt8(0, 0);
    header.writeUInt8(0, 1);
    header.writeUInt16BE(opus.length, 2);
    return Buffer.concat([header, opus]);
  }
  return opus;
}

function decodeFrame(version, data) {
  if (version === 2) {
    if (data.length < 16) return null;
    const type = data.readUInt16BE(2);
    const size = data.readUInt32BE(12);
    const payload = data.subarray(16, Math.min(16 + size, data.length));
    return { type, payload };
  }
  if (version === 3) {
    if (data.length < 4) return null;
    const type = data.readUInt8(0);
    const size = data.readUInt16BE(2);
    const payload = data.subarray(4, Math.min(4 + size, data.length));
    return { type, payload };
  }
  return { type: 0, payload: data };
}

function attachWs(httpServer) {
  const wss = new WebSocket.Server({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try { pathname = new URL(req.url, 'http://local').pathname; } catch { /* ignore */ }
    if (pathname.startsWith('/admin')) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    const token = config.get().ota.wsToken;
    if (token) {
      const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (auth !== token) {
        log.warn(`WS 鉴权失败 ${req.socket.remoteAddress}`);
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws, req) => {
    const headers = req.headers || {};
    const mac = normalizeMac(headers['device-id']) ||
      normalizeMac(headers['x-device-id']) ||
      `ip-${String(req.socket.remoteAddress || '').replace(/[^0-9a-f.:]/gi, '')}`;
    const clientId = String(headers['client-id'] || '');
    let version = Number(headers['protocol-version']) || 3;
    if (![1, 2, 3].includes(version)) version = 3;
    let session = null;
    let audioSeq = 0;
    let closed = false;

    log.info(`WS 连接 ${mac} version=${version} client=${clientId.slice(0, 12)} ip=${req.socket.remoteAddress}`);

    const transport = {
      sendJson(obj) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
      },
      sendAudio(opus) {
        if (ws.readyState !== WebSocket.OPEN) return;
        audioSeq = (audioSeq + 1) & 0xffffffff;
        const frame = encodeFrame(version, opus, audioSeq * 60);
        ws.send(frame, { binary: true });
      },
      close() {
        try { ws.close(1000); } catch { /* ignore */ }
      },
    };

    const closeSession = (reason) => {
      if (session) {
        const s = session;
        session = null;
        try { s.dispose(reason); } catch { /* ignore */ }
      }
    };

    ws.on('message', (data, isBinary) => {
      if (closed) return;
      if (isBinary) {
        if (!session) return;
        const frame = decodeFrame(version, data);
        if (!frame) return;
        if (frame.type === 1) {
          try { session.handleJson(JSON.parse(frame.payload.toString('utf8'))); } catch { /* ignore */ }
        } else {
          session.handleAudio(frame.payload);
        }
        return;
      }
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (msg.type === 'hello') {
        version = Number(msg.version) || version;
        if (![1, 2, 3].includes(version)) version = 3;
        closeSession('hello-restart');
        session = new Session({
          mac,
          clientId,
          transportName: 'ws',
          transport,
          frameMs: msg.audio_params && msg.audio_params.frame_duration,
        });
        session.send({
          type: 'hello',
          transport: 'websocket',
          audio_params: {
            format: 'opus',
            sample_rate: 16000,
            channels: 1,
            frame_duration: 60,
          },
          features: { mcp: true },
        });
        session.start();
        return;
      }
      if (session) session.handleJson(msg);
    });

    ws.on('close', () => {
      closed = true;
      closeSession('ws-close');
    });
    ws.on('error', (e) => {
      log.warn(`WS 错误 ${mac}: ${e.message}`);
    });

    const pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }, 30000);
    ws.on('pong', () => { /* activity */ });
    ws.on('close', () => clearInterval(pingTimer));
  });

  return {
    wss,
    close() {
      for (const client of wss.clients) {
        try { client.terminate(); } catch { /* ignore */ }
      }
      wss.close();
    },
  };
}

module.exports = { attachWs, encodeFrame, decodeFrame };
