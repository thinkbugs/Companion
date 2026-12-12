'use strict';

const dgram = require('dgram');
const crypto = require('crypto');
const log = require('./logger');

const HEADER = 16;
const TYPE_AUDIO = 0x01;
const TYPE_PING = 0x02;
const TYPE_PONG = 0x03;

function isNewer(a, b) {
  return ((a - b) | 0) > 0;
}

function headerOf(type, payloadLen, ssrc, timestamp, sequence) {
  const h = Buffer.alloc(HEADER);
  h.writeUInt8(type, 0);
  h.writeUInt8(0, 1);
  h.writeUInt16BE(payloadLen & 0xffff, 2);
  h.writeUInt32BE(ssrc >>> 0, 4);
  h.writeUInt32BE(timestamp >>> 0, 8);
  h.writeUInt32BE(sequence >>> 0, 12);
  return h;
}

class UdpAudio {
  constructor(port, host) {
    this.port = port;
    this.host = host || '0.0.0.0';
    this.socket = null;
    this.channels = new Map(); // ssrcKey -> channel
    this.byRemote = new Map(); // `${addr}:${port}` -> channel
    this.nextSsrc = (crypto.randomInt(1, 0x7fffffff)) >>> 0;
  }

  start(onAudio) {
    this.onAudio = onAudio;
    this.socket = dgram.createSocket('udp4');
    this.socket.on('message', (msg, rinfo) => this.handleDatagram(msg, rinfo));
    this.socket.on('error', (e) => log.error('UDP 错误:', e.message));
    return new Promise((resolve) => {
      this.socket.bind(this.port, this.host, () => {
        log.info(`UDP 音频通道监听 ${this.host}:${this.port}`);
        resolve();
      });
    });
  }

  createChannel(options) {
    const ssrc = (this.nextSsrc = (this.nextSsrc + 1) >>> 0);
    const key = crypto.randomBytes(16);
    const nonce = headerOf(TYPE_AUDIO, 0, ssrc, 0, 0);
    const channel = {
      ssrc,
      key,
      keyHex: key.toString('hex'),
      nonceHex: nonce.toString('hex'),
      probe: !!options.probe,
      mac: options.mac,
      session: null,
      remote: null,
      hasSeq: false,
      lastSeq: 0,
      localSeq: 0,
      localTs: 0,
      lastSeen: Date.now(),
      createdAt: Date.now(),
    };
    this.channels.set(ssrc >>> 0, channel);
    return channel;
  }

  dropChannel(channel) {
    if (!channel) return;
    this.channels.delete(channel.ssrc >>> 0);
    if (channel.remote) this.byRemote.delete(`${channel.remote.address}:${channel.remote.port}`);
  }

  dropByMac(mac) {
    for (const ch of [...this.channels.values()]) {
      if (ch.mac === mac) this.dropChannel(ch);
    }
  }

  _findByHeader(header, rinfo) {
    if (header.length < HEADER) return null;
    const ssrc = header.readUInt32BE(4);
    const ch = this.channels.get(ssrc >>> 0);
    if (ch) return ch;
    return this.byRemote.get(`${rinfo.address}:${rinfo.port}`) || null;
  }

  handleDatagram(msg, rinfo) {
    if (msg.length < HEADER) return;
    const type = msg.readUInt8(0);
    const channel = this._findByHeader(msg, rinfo);

    if (type === TYPE_PING) {
      if (!channel || !channel.probe) return;
      channel.lastSeen = Date.now();
      const pong = Buffer.from(msg.subarray(0, HEADER));
      pong.writeUInt8(TYPE_PONG, 0);
      const mac = crypto.createHmac('sha256', channel.key).update(pong).digest().subarray(0, 16);
      this.socket.send(Buffer.concat([pong, mac]), rinfo.port, rinfo.address);
      return;
    }

    if (type !== TYPE_AUDIO) return;
    if (!channel) return;

    channel.lastSeen = Date.now();
    channel.remote = { address: rinfo.address, port: rinfo.port };
    this.byRemote.set(`${rinfo.address}:${rinfo.port}`, channel);

    const payloadLen = msg.readUInt16BE(2);
    if (msg.length < HEADER + payloadLen) return;
    const sequence = msg.readUInt32BE(12);
    if (channel.hasSeq && !isNewer(sequence, channel.lastSeq)) return;

    const header = msg.subarray(0, HEADER);
    const encrypted = msg.subarray(HEADER, HEADER + payloadLen);
    let payload;
    try {
      const decipher = crypto.createDecipheriv('aes-128-ctr', channel.key, header);
      payload = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    } catch (e) {
      log.warn(`UDP 解密失败 ${channel.mac}: ${e.message}`);
      return;
    }
    channel.hasSeq = true;
    channel.lastSeq = sequence;
    if (this.onAudio) this.onAudio(channel, payload);
  }

  sendAudio(channel, opus) {
    if (!channel || !channel.remote || !this.socket || !opus || !opus.length) return;
    channel.localSeq = (channel.localSeq + 1) >>> 0;
    channel.localTs = (channel.localTs + 60) >>> 0;
    const header = headerOf(TYPE_AUDIO, opus.length, channel.ssrc, channel.localTs, channel.localSeq);
    let encrypted;
    try {
      const cipher = crypto.createCipheriv('aes-128-ctr', channel.key, header);
      encrypted = Buffer.concat([cipher.update(opus), cipher.final()]);
    } catch (e) {
      log.warn(`UDP 加密失败 ${channel.mac}: ${e.message}`);
      return;
    }
    this.socket.send(Buffer.concat([header, encrypted]), channel.remote.port, channel.remote.address);
  }

  close() {
    if (this.socket) {
      try { this.socket.close(); } catch { /* ignore */ }
    }
    this.channels.clear();
    this.byRemote.clear();
  }
}

module.exports = { UdpAudio };
