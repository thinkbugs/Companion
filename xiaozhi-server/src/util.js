'use strict';

const os = require('os');
const crypto = require('crypto');

function nowMs() {
  return Date.now();
}

function maskKey(key) {
  if (!key) return '';
  const s = String(key);
  if (s.length <= 8) return '****';
  return `${s.slice(0, 3)}****${s.slice(-4)}`;
}

function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

function randomToken6() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

const VIRTUAL_IFACE = /vethernet|hyper-?v|wsl|vmware|virtualbox|vbox|loopback|docker|tailscale|zerotier|tap|tun|本地连接\s*\*/i;
const WIFI_IFACE = /wlan|wi-?fi|ethernet|以太网|无线/i;

function lanIPs() {
  const all = [];
  const physical = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const addr of ifaces[name] || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const item = { name, address: addr.address };
      all.push(item);
      if (!VIRTUAL_IFACE.test(name)) physical.push(item);
    }
  }
  const pool = physical.length ? physical : all;
  const score = (ip) => {
    if (ip.startsWith('192.168.')) return 3;
    if (ip.startsWith('10.')) return 2;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
    if (ip.startsWith('169.254.')) return 0;
    return 1;
  };
  const ifaceScore = (name) => (WIFI_IFACE.test(name) ? 10 : 0);
  pool.sort((a, b) => (score(b.address) + ifaceScore(b.name)) - (score(a.address) + ifaceScore(a.name)));
  return pool;
}

function pickLanIP(preferred) {
  if (preferred) return preferred;
  const list = lanIPs();
  return list.length ? list[0].address : '127.0.0.1';
}

function wavFromPcm16(pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function pcm16Resample(pcm, fromRate, toRate) {
  if (fromRate === toRate) return pcm;
  const inSamples = Math.floor(pcm.length / 2);
  const outSamples = Math.floor(inSamples * toRate / fromRate);
  const out = Buffer.alloc(outSamples * 2);
  for (let i = 0; i < outSamples; i++) {
    const pos = i * fromRate / toRate;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, inSamples - 1);
    const frac = pos - i0;
    const s0 = pcm.readInt16LE(i0 * 2);
    const s1 = pcm.readInt16LE(i1 * 2);
    const v = Math.max(-32768, Math.min(32767, Math.round(s0 * (1 - frac) + s1 * frac)));
    out.writeInt16LE(v, i * 2);
  }
  return out;
}

class SentenceStreamer {
  constructor(onSentence, opts) {
    this.onSentence = onSentence;
    this.buffer = '';
    this.maxLen = (opts && opts.maxLen) || 48;
  }

  push(text) {
    this.buffer += text || '';
    let emitted = [];
    let idx;
    const stop = /[。！？!?；;\n]/g;
    while ((idx = this._firstStop(stop)) >= 0) {
      const sentence = this.buffer.slice(0, idx + 1).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (sentence) emitted.push(sentence);
    }
    while (this.buffer.length > this.maxLen) {
      let cut = -1;
      for (const ch of ['，', ',', '、', ' ']) {
        const p = this.buffer.lastIndexOf(ch, this.maxLen);
        if (p > 8) { cut = p + 1; break; }
      }
      if (cut < 0) cut = this.maxLen;
      const sentence = this.buffer.slice(0, cut).trim();
      this.buffer = this.buffer.slice(cut);
      if (sentence) emitted.push(sentence);
    }
    return emitted;
  }

  _firstStop(re) {
    re.lastIndex = 0;
    const m = re.exec(this.buffer);
    return m ? m.index : -1;
  }

  flush() {
    const rest = this.buffer.trim();
    this.buffer = '';
    return rest ? [rest] : [];
  }
}

function abbreviate(text, n) {
  const s = String(text || '').replace(/\s+/g, ' ');
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function sanitizeForSpeech(text) {
  let s = String(text || '');
  s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  s = s.replace(/\[资料\s*\d+\]/g, '').replace(/【资料\s*\d+】/g, '').replace(/（资料\s*\d+）/g, '');
  s = s.replace(/https?:\/\/\S+/g, '');
  s = s.replace(/\*\*|__|`/g, '');
  s = s.replace(/^\s*#{1,6}\s*/gm, '');
  s = s.replace(/^\s*[-*•]\s+/gm, '');
  s = s.replace(/^\s*\d+[.、)]\s+/gm, '');
  s = s.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '');
  s = s.replace(/[\r\n]+/g, '，');
  s = s.replace(/[ \t]+/g, ' ');
  s = s.replace(/[，,]{2,}/g, '，');
  s = s.replace(/^[，,。.：:\s]+/, '').trim();
  return s;
}

function normalizeMac(mac) {
  if (!mac) return '';
  const s = String(mac).trim().toLowerCase().replace(/-/g, ':');
  if (/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(s)) return s;
  const hex = s.replace(/[^0-9a-f]/g, '');
  if (hex.length === 12) return hex.match(/.{2}/g).join(':');
  return s;
}

function macUnderscored(mac) {
  return normalizeMac(mac).replace(/:/g, '_');
}

module.exports = {
  maskKey,
  randomHex,
  randomToken6,
  lanIPs,
  pickLanIP,
  wavFromPcm16,
  pcm16Resample,
  SentenceStreamer,
  abbreviate,
  sanitizeForSpeech,
  normalizeMac,
  macUnderscored,
  nowMs,
};
