'use strict';

const dgram = require('dgram');

const SERVICE = '_Mini_mini_channel_server._tcp.local';

function qname(name) {
  let out = Buffer.alloc(0);
  for (const part of name.replace(/\.$/, '').split('.')) {
    out = Buffer.concat([out, Buffer.from([part.length]), Buffer.from(part)]);
  }
  return Buffer.concat([out, Buffer.from([0])]);
}

function parseName(buf, offset) {
  const labels = [];
  let pos = offset;
  let jumped = false;
  let end = 0;
  for (let guard = 0; guard < 64; guard++) {
    if (pos >= buf.length) break;
    const len = buf[pos];
    if (len === 0) {
      pos += 1;
      if (!jumped) end = pos;
      return { name: labels.join('.'), offset: end || pos };
    }
    if ((len & 0xc0) === 0xc0) {
      const ptr = ((len & 0x3f) << 8) | buf[pos + 1];
      if (!jumped) end = pos + 2;
      jumped = true;
      pos = ptr;
      continue;
    }
    labels.push(buf.subarray(pos + 1, pos + 1 + len).toString('utf8'));
    pos += 1 + len;
  }
  return { name: labels.join('.'), offset: end || pos };
}

function parsePacket(buf) {
  const qd = buf.readUInt16BE(4);
  const an = buf.readUInt16BE(6);
  const ns = buf.readUInt16BE(8);
  const ar = buf.readUInt16BE(10);
  let pos = 12;
  for (let i = 0; i < qd; i++) {
    const n = parseName(buf, pos);
    pos = n.offset + 4;
  }
  const records = [];
  for (let i = 0; i < an + ns + ar; i++) {
    const n = parseName(buf, pos);
    pos = n.offset;
    if (pos + 10 > buf.length) break;
    const type = buf.readUInt16BE(pos);
    const ttl = buf.readUInt32BE(pos + 4);
    const rdlen = buf.readUInt16BE(pos + 8);
    pos += 10;
    const rdStart = pos;
    let value = null;
    if (type === 12) {
      value = parseName(buf, rdStart).name;
    } else if (type === 33) {
      const priority = buf.readUInt16BE(rdStart);
      const weight = buf.readUInt16BE(rdStart + 2);
      const port = buf.readUInt16BE(rdStart + 4);
      const target = parseName(buf, rdStart + 6).name;
      value = { priority, weight, port, target };
    } else if (type === 1 && rdlen === 4) {
      value = `${buf[rdStart]}.${buf[rdStart + 1]}.${buf[rdStart + 2]}.${buf[rdStart + 3]}`;
    }
    records.push({ name: n.name, type, ttl, value });
    pos = rdStart + rdlen;
  }
  return records;
}

function query(ip, items, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const parts = [];
    const header = Buffer.alloc(12);
    header.writeUInt16BE(items.length, 4);
    parts.push(header);
    for (const [name, type] of items) {
      const tail = Buffer.alloc(4);
      tail.writeUInt16BE(type, 0);
      tail.writeUInt16BE(1, 2);
      parts.push(qname(name), tail);
    }
    const packet = Buffer.concat(parts);
    const sock = dgram.createSocket('udp4');
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      try { sock.close(); } catch { /* ignore */ }
      resolve(value);
    };
    const timer = setTimeout(() => finish([]), timeoutMs);
    sock.on('error', () => { clearTimeout(timer); finish([]); });
    sock.on('message', (msg) => {
      try {
        const records = parsePacket(msg);
        clearTimeout(timer);
        finish(records);
      } catch {
        finish([]);
      }
    });
    try {
      sock.send(packet, 5353, ip, (err) => { if (err) { clearTimeout(timer); finish([]); } });
    } catch {
      clearTimeout(timer);
      finish([]);
    }
  });
}

async function resolve(ip) {
  const first = await query(ip, [[SERVICE, 12]]);
  const instance = (first.find((r) => r.type === 12) || {}).value;
  const out = { ip, serial: '', port: 0, target: '' };
  if (!instance) return out;
  if (instance.startsWith('Mini_')) out.serial = instance.slice(5).split('.')[0];
  const second = await query(ip, [[instance, 33], ['Android.local', 1]]);
  for (const r of second) {
    if (r.type === 33 && r.value) {
      out.port = r.value.port;
      out.target = r.value.target;
    } else if (r.type === 1 && r.value) {
      out.ip = r.value;
    }
  }
  return out;
}

module.exports = { resolve };

if (require.main === module) {
  resolve(process.argv[2] || '192.168.1.100').then((r) => console.log(r)).catch((e) => console.error(e.message));
}
