'use strict';

const http = require('http');
const remoteAccess = require('./remote-access');

function base(device) {
  return device && device.ip ? `http://${device.ip}:8081` : '';
}

function request(device, pathQuery, opts = {}) {
  const method = opts.method || 'GET';
  const timeoutMs = opts.timeoutMs || 8000;
  const body = opts.body || null;
  return new Promise((resolve, reject) => {
    const b = base(device);
    if (!b) {
      reject(new Error('设备未上报 IP，请先在设备信息中填写局域网 IP'));
      return;
    }
    const sep = pathQuery.includes('?') ? '&' : '?';
    const url = `${b}${pathQuery}${sep}rt=${encodeURIComponent(remoteAccess.tokenFor(device))}`;
    const req = http.request(url, {
      method,
      timeout: timeoutMs,
      headers: body ? { 'Content-Type': 'application/json' } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, text, data });
      });
    });
    req.on('timeout', () => req.destroy(new Error('机器人响应超时')));
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function stream(device, clientReq, res) {
  const b = base(device);
  if (!b) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: '设备未上报 IP' }));
    return;
  }
  const url = `${b}/stream.mjpg?rt=${encodeURIComponent(remoteAccess.tokenFor(device))}`;
  console.log(`[remote] stream start device=${device.sn} base=${b}`);
  const up = http.request(url, { method: 'GET', timeout: 15000 }, (ur) => {
    console.log(`[remote] stream upstream status=${ur.statusCode} ct=${ur.headers['content-type']}`);
    if (ur.statusCode !== 200) {
      res.writeHead(ur.statusCode === 401 ? 401 : 502, { 'Content-Type': 'application/json; charset=utf-8' });
      ur.pipe(res);
      return;
    }
    res.writeHead(200, {
      'Content-Type': ur.headers['content-type'] || 'multipart/x-mixed-replace; boundary=frame',
      'Cache-Control': 'no-store',
      'Connection': 'close',
    });
    ur.pipe(res);
  });
  up.on('timeout', () => up.destroy(new Error('视频超时')));
  up.on('error', (e) => {
    try {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      if (!res.writableEnded) res.end(JSON.stringify({ ok: false, error: e.message }));
    } catch { /* ignore */ }
  });
  clientReq.on('close', () => { try { up.destroy(); } catch { /* ignore */ } });
  up.end();
}

function snapshot(device, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const b = base(device);
    if (!b) { reject(new Error('设备未上报 IP')); return; }
    const url = `${b}/stream.mjpg?rt=${encodeURIComponent(remoteAccess.tokenFor(device))}`;
    let chunks = [];
    let settled = false;
    const finish = (err, buf) => {
      if (settled) return;
      settled = true;
      try { up.destroy(); } catch { /* ignore */ }
      if (err) reject(err); else resolve(buf);
    };
    const up = http.request(url, { method: 'GET', timeout: timeoutMs }, (ur) => {
      if (ur.statusCode !== 200) {
        finish(new Error(`画面通道 HTTP ${ur.statusCode}`));
        return;
      }
      ur.on('data', (chunk) => {
        chunks.push(chunk);
        const buf = Buffer.concat(chunks);
        const soi = buf.indexOf(Buffer.from([0xff, 0xd8]));
        if (soi < 0) return;
        const eoi = buf.indexOf(Buffer.from([0xff, 0xd9]), soi + 2);
        if (eoi < 0) return;
        finish(null, buf.subarray(soi, eoi + 2));
      });
      ur.on('end', () => finish(new Error('画面流已结束')));
      ur.on('error', (e) => finish(e));
    });
    up.on('timeout', () => finish(new Error('画面超时')));
    up.on('error', (e) => finish(e));
    up.end();
  });
}

module.exports = { request, stream, snapshot, base };
