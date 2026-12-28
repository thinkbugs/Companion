'use strict';

const http = require('http');
const config = require('./config');
const remoteAccess = require('./remote-access');

function base(device) {
  const port = Number(config.get().companionPort) || 8081;
  return device && device.ip ? `http://${device.ip}:${port}` : '';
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

function frameQuery(device) {
  const token = config.get().companionToken || '';
  if (token) return `t=${encodeURIComponent(token)}`;
  return `rt=${encodeURIComponent(remoteAccess.tokenFor(device))}`;
}

const FRAME_ERRORS = {
  privacy_mode: '隐私模式已开启，禁止取帧',
  camera_unavailable: '摄像头暂未出帧，请确认未被占用或遮挡',
  unauthorized: '设备认证失败，请检查 Companion token 配置',
};

function frameUpstreamError(status, text) {
  let data = null;
  try { data = JSON.parse(text); } catch { /* not json */ }
  const code = data && data.code ? String(data.code) : '';
  const raw = data && (data.error || data.message) ? String(data.error || data.message) : '';
  const hint = data && data.hint ? String(data.hint) : '';
  let message = FRAME_ERRORS[code] || (status === 401 ? FRAME_ERRORS.unauthorized : '') || raw || `机器人画面获取失败（HTTP ${status}）`;
  if (hint && !message.includes(hint)) message += `（${hint}）`;
  const err = new Error(message);
  err.code = code || (status === 401 ? 'unauthorized' : 'vision_frame_failed');
  err.upstreamStatus = status;
  err.status = (status === 403 || status === 503) ? status : 502;
  return err;
}

function snapshot(device, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const b = base(device);
    if (!b) { reject(new Error('设备未上报 IP')); return; }
    const url = `${b}/api/vision/frame?${frameQuery(device)}`;
    let settled = false;
    let timer = null;
    let up = null;
    const timeoutError = () => {
      const err = new Error(`读取机器人画面超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）`);
      err.code = 'vision_timeout';
      err.status = 502;
      return err;
    };
    const finish = (err, buf) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { if (up) up.destroy(); } catch { /* ignore */ }
      if (err) reject(err); else resolve(buf);
    };
    timer = setTimeout(() => finish(timeoutError()), timeoutMs);
    up = http.request(url, { method: 'GET', timeout: timeoutMs }, (ur) => {
      const chunks = [];
      let size = 0;
      ur.on('data', (chunk) => {
        size += chunk.length;
        if (size > 10 * 1024 * 1024) {
          finish(Object.assign(new Error('机器人画面数据过大'), { code: 'vision_frame_too_large', status: 502 }));
          return;
        }
        chunks.push(chunk);
      });
      ur.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (ur.statusCode !== 200) {
          finish(frameUpstreamError(ur.statusCode, buf.toString('utf8')));
          return;
        }
        if (!buf.length) {
          finish(Object.assign(new Error('机器人返回空画面'), { code: 'vision_frame_empty', status: 502 }));
          return;
        }
        if (buf.length < 2 || buf[0] !== 0xff || buf[1] !== 0xd8) {
          finish(Object.assign(new Error('机器人画面格式异常（非 JPEG）'), { code: 'vision_frame_invalid', status: 502 }));
          return;
        }
        finish(null, buf);
      });
      ur.on('error', (e) => finish(e));
    });
    up.on('timeout', () => finish(timeoutError()));
    up.on('error', (e) => finish(Object.assign(new Error(`无法连接机器人：${e.message}`), { status: 502, cause: e })));
    up.end();
  });
}

module.exports = { request, stream, snapshot, base };
