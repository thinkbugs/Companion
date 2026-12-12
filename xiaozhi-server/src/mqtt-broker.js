'use strict';

const net = require('net');
const crypto = require('crypto');
const log = require('./logger');
const config = require('./config');
const { normalizeMac } = require('./util');

function decodeRemainingLength(buf, offset) {
  let multiplier = 1;
  let value = 0;
  let i = offset;
  let byte;
  do {
    if (i >= buf.length) return null;
    byte = buf[i++];
    value += (byte & 0x7f) * multiplier;
    multiplier *= 128;
    if (multiplier > 128 * 128 * 128) return null;
  } while (byte & 0x80);
  return { value, bytes: i - offset };
}

function encodeRemainingLength(len) {
  const out = [];
  do {
    let byte = len % 128;
    len = Math.floor(len / 128);
    if (len > 0) byte |= 0x80;
    out.push(byte);
  } while (len > 0);
  return Buffer.from(out);
}

function readString(buf, offset) {
  if (offset + 2 > buf.length) return null;
  const len = buf.readUInt16BE(offset);
  if (offset + 2 + len > buf.length) return null;
  return { value: buf.subarray(offset + 2, offset + 2 + len).toString('utf8'), next: offset + 2 + len };
}

function parseConnect(body) {
  let offset = 0;
  const proto = readString(body, offset);
  if (!proto) return null;
  offset = proto.next;
  if (offset + 4 > body.length) return null;
  const level = body.readUInt8(offset);
  const flags = body.readUInt8(offset + 1);
  const keepalive = body.readUInt16BE(offset + 2);
  offset += 4;

  const client = readString(body, offset);
  if (!client) return null;
  offset = client.next;

  const willFlag = (flags & 0x04) !== 0;
  const usernameFlag = (flags & 0x80) !== 0;
  const passwordFlag = (flags & 0x40) !== 0;

  if (willFlag) {
    const wt = readString(body, offset);
    if (!wt) return null;
    offset = wt.next;
    if (offset + 2 > body.length) return null;
    const wlen = body.readUInt16BE(offset);
    offset += 2 + wlen;
  }
  let username = '';
  if (usernameFlag) {
    const u = readString(body, offset);
    if (!u) return null;
    username = u.value;
    offset = u.next;
  }
  let password = '';
  if (passwordFlag) {
    const p = readString(body, offset);
    if (!p) return null;
    password = p.value;
    offset = p.next;
  }
  return {
    protocol: proto.value,
    level,
    flags,
    keepalive,
    clientId: client.value,
    username,
    password,
  };
}

class MqttConnection {
  constructor(socket, broker) {
    this.socket = socket;
    this.broker = broker;
    this.buffer = Buffer.alloc(0);
    this.clientId = '';
    this.mac = '';
    this.username = '';
    this.keepalive = 240;
    this.lastActivity = Date.now();
    this.session = null;
    this.channel = null;
    this.remote = `${socket.remoteAddress}:${socket.remotePort}`;
    this.connected = false;
    this.replyTopic = '';

    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('close', () => this.onClose());
    socket.on('error', (e) => log.warn(`MQTT 连接错误 ${this.remote}: ${e.message}`));
    socket.setNoDelay(true);
  }

  onData(chunk) {
    this.lastActivity = Date.now();
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 2) return;
      const type = this.buffer.readUInt8(0);
      const rem = decodeRemainingLength(this.buffer, 1);
      if (!rem) return;
      const total = 1 + rem.bytes + rem.value;
      if (this.buffer.length < total) return;
      const body = this.buffer.subarray(1 + rem.bytes, total);
      this.buffer = this.buffer.subarray(total);
      try {
        this.dispatch(type, body);
      } catch (e) {
        log.warn(`MQTT 包处理失败 type=${type >> 4}: ${e.message}`);
      }
      if (this.closed) return;
    }
  }

  dispatch(type, body) {
    const packetType = type >> 4;
    const flags = type & 0x0f;
    switch (packetType) {
      case 1: // CONNECT
        this.handleConnect(body);
        break;
      case 3: // PUBLISH
        this.handlePublish(flags, body);
        break;
      case 8: // SUBSCRIBE
        this.handleSubscribe(body);
        break;
      case 10: // UNSUBSCRIBE
        this.handleUnsubscribe(body);
        break;
      case 12: // PINGREQ
        this.sendRaw(Buffer.from([0xd0, 0x00]));
        break;
      case 14: // DISCONNECT
        this.close();
        break;
      default:
        break;
    }
  }

  handleConnect(body) {
    const info = parseConnect(body);
    if (!info) {
      this.close();
      return;
    }
    if (info.level !== 4 && info.level !== 3) {
      this.sendRaw(Buffer.from([0x20, 0x02, 0x00, 0x01]));
      this.close();
      return;
    }
    const mqttCfg = config.get().mqtt;
    if (mqttCfg.requireSignature) {
      const expected = crypto.createHmac('sha256', mqttCfg.signatureKey)
        .update(`${info.clientId}|${info.username}`).digest('base64');
      if (!info.password || info.password !== expected) {
        log.warn(`MQTT 签名校验失败 ${this.remote}`);
        this.sendRaw(Buffer.from([0x20, 0x02, 0x00, 0x05]));
        this.close();
        return;
      }
    }
    this.clientId = info.clientId;
    this.username = info.username;
    this.keepalive = info.keepalive || 240;
    this.connected = true;

    const parts = String(info.clientId).split('@@@');
    let mac = '';
    if (parts.length >= 2) mac = normalizeMac(parts[1]);
    if (!mac) {
      const m = String(info.clientId).match(/([0-9a-f]{2}[_:]){5}[0-9a-f]{2}/i);
      if (m) mac = normalizeMac(m[0]);
    }
    if (!mac) mac = normalizeMac(this.username) || `mqtt-${this.remote}`;
    this.mac = mac;
    this.replyTopic = `devices/p2p/${parts.length >= 2 ? parts[1] : mac.replace(/:/g, '_')}`;
    if (!this.socket.remoteAddress) this.replyTopic = 'devices/p2p/unknown';

    this.sendRaw(Buffer.from([0x20, 0x02, 0x00, 0x00]));
    log.info(`MQTT 连接 ${mac} client=${String(info.clientId).slice(0, 48)} keepalive=${this.keepalive}s`);
    this.broker.register(this);
  }

  handlePublish(flags, body) {
    const qos = (flags >> 1) & 0x03;
    let offset = 0;
    const topic = readString(body, offset);
    if (!topic) return;
    offset = topic.next;
    let packetId = null;
    if (qos > 0) {
      if (offset + 2 > body.length) return;
      packetId = body.readUInt16BE(offset);
      offset += 2;
    }
    const payload = body.subarray(offset).toString('utf8');
    if (qos === 1 && packetId !== null) {
      const ack = Buffer.alloc(4);
      ack.writeUInt8(0x40, 0);
      ack.writeUInt8(0x02, 1);
      ack.writeUInt16BE(packetId, 2);
      this.sendRaw(ack);
    }
    if (qos === 2) {
      log.warn(`MQTT ${this.mac} 使用 QoS2，未支持`);
      return;
    }
    let msg;
    try { msg = JSON.parse(payload); } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'hello') {
      this.broker.emitHello(this, msg);
      return;
    }
    if (this.session) {
      this.session.handleJson(msg);
    }
  }

  handleSubscribe(body) {
    if (body.length < 2) return;
    const packetId = body.readUInt16BE(0);
    let offset = 2;
    const granted = [];
    while (offset < body.length) {
      const topic = readString(body, offset);
      if (!topic) break;
      offset = topic.next;
      if (offset >= body.length) break;
      offset += 1; // requested QoS
      granted.push(0);
    }
    const ack = Buffer.alloc(2 + 2 + granted.length);
    ack.writeUInt8(0x90, 0);
    ack.writeUInt8(2 + granted.length, 1);
    ack.writeUInt16BE(packetId, 2);
    granted.forEach((q, i) => ack.writeUInt8(q, 4 + i));
    this.sendRaw(ack);
  }

  handleUnsubscribe(body) {
    if (body.length < 2) return;
    const packetId = body.readUInt16BE(0);
    const ack = Buffer.alloc(4);
    ack.writeUInt8(0xb0, 0);
    ack.writeUInt8(2, 1);
    ack.writeUInt16BE(packetId, 2);
    this.sendRaw(ack);
  }

  sendRaw(buf) {
    if (!this.socket.destroyed) this.socket.write(buf);
  }

  publishObject(obj) {
    const payload = Buffer.from(JSON.stringify(obj), 'utf8');
    const topic = Buffer.from(this.replyTopic || 'devices/p2p/unknown', 'utf8');
    const remaining = 2 + topic.length + payload.length;
    const head = Buffer.concat([
      Buffer.from([0x30]),
      encodeRemainingLength(remaining),
      (() => { const t = Buffer.alloc(2); t.writeUInt16BE(topic.length, 0); return t; })(),
      topic,
      payload,
    ]);
    this.sendRaw(head);
  }

  setSession(session) {
    this.session = session;
  }

  close() {
    this.closed = true;
    try { this.socket.destroy(); } catch { /* ignore */ }
  }

  onClose() {
    this.closed = true;
    this.broker.unregister(this);
    if (this.session) {
      const s = this.session;
      this.session = null;
      try { s.dispose('mqtt-close'); } catch { /* ignore */ }
    }
  }
}

class MqttBroker {
  constructor(options) {
    this.port = options.port || 1883;
    this.connections = new Set();
    this.onHello = null;
    this.server = null;
    this.sweepTimer = null;
  }

  start() {
    this.server = net.createServer((socket) => {
      const conn = new MqttConnection(socket, this);
      this.connections.add(conn);
    });
    this.server.on('error', (e) => log.error('MQTT Broker 错误:', e.message));
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, '0.0.0.0', () => {
        log.info(`MQTT Broker 监听 0.0.0.0:${this.port}`);
        resolve();
      });
    });
  }

  register(conn) {
    for (const other of this.connections) {
      if (other !== conn && other.clientId && other.clientId === conn.clientId) {
        other.close();
      }
    }
  }

  unregister(conn) {
    this.connections.delete(conn);
  }

  emitHello(conn, hello) {
    if (typeof this.onHello === 'function') {
      try {
        this.onHello(conn, hello);
      } catch (e) {
        log.error(`MQTT hello 处理失败: ${e.message}`);
        conn.close();
      }
    }
  }

  startSweeper() {
    this.sweepTimer = setInterval(() => {
      const now = Date.now();
      for (const conn of this.connections) {
        if (conn.connected && conn.keepalive > 0) {
          if (now - conn.lastActivity > conn.keepalive * 1500) {
            log.info(`MQTT ${conn.mac} 心跳超时，关闭`);
            conn.close();
          }
        }
      }
    }, 5000);
    if (this.sweepTimer.unref) this.sweepTimer.unref();
  }

  close() {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    for (const conn of this.connections) conn.close();
    this.connections.clear();
    if (this.server) {
      try { this.server.close(); } catch { /* ignore */ }
    }
  }
}

module.exports = {
  MqttBroker,
  parseConnect,
  encodeRemainingLength,
  decodeRemainingLength,
};
