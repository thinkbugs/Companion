'use strict';

if (process.env.XIAOZHI_ALLOW_LEGACY !== '1') {
  console.error('xiaozhi-server 已整体迁入 wukong-console（:8801），不再启动 8002。');
  process.exit(1);
}

const http = require('http');
const config = require('./src/config');
const log = require('./src/logger');
const runtime = require('./src/runtime');
const { attachWs } = require('./src/ws-server');
const { MqttBroker } = require('./src/mqtt-broker');
const { UdpAudio } = require('./src/udp-audio');
const { Session } = require('./src/session');
const ota = require('./src/ota');
const admin = require('./src/admin');
const { lanIPs } = require('./src/util');

const pkg = require('./package.json');

const cfg = config.get();
const startedAt = Date.now();

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  let pathname = '/';
  try { pathname = new URL(req.url, 'http://local').pathname; } catch { /* ignore */ }

  try {
    if (pathname === '/xiaozhi/ota' || pathname === '/xiaozhi/ota/' ||
        pathname === '/ota' || pathname === '/ota/') {
      let body = Buffer.alloc(0);
      if (req.method === 'POST' || req.method === 'PUT') {
        body = await readBody(req, 1024 * 1024).catch(() => Buffer.alloc(0));
      }
      ota.handleOta(req, res, body);
      return;
    }
    if (pathname === '/xiaozhi/ota/activate' || pathname === '/ota/activate') {
      ota.handleActivate(req, res);
      return;
    }
    if (pathname.startsWith('/firmware/')) {
      ota.handleFirmwareDownload(req, res, decodeURIComponent(pathname.slice('/firmware/'.length)));
      return;
    }
    if (pathname === '/healthz') {
      const state = admin.state();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        ok: true,
        version: pkg.version,
        mock: state.mock,
        uptimeMs: Date.now() - startedAt,
        online: state.sessions.length,
        devices: state.devices.length,
      }));
      return;
    }
    if (pathname === '/' || pathname === '/admin' || pathname === '/admin/') {
      if (pathname === '/') {
        res.writeHead(302, { Location: '/admin/' });
        res.end();
        return;
      }
      admin.serveIndex(res);
      return;
    }
    if (pathname.startsWith('/admin/api/')) {
      await admin.handle(req, res, pathname);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  } catch (e) {
    log.error(`${req.method} ${pathname} 处理失败:`, e);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end('{"error":"internal"}');
    } else {
      try { res.end(); } catch { /* ignore */ }
    }
  }
});

const wsLayer = attachWs(server);

const udp = new UdpAudio(cfg.server.udpPort);
const broker = new MqttBroker({ port: cfg.server.mqttPort });

function wireMqttHello() {
  broker.onHello = (conn, hello) => {
    const c = config.get();
    if (conn.session) {
      const old = conn.session;
      conn.setSession(null);
      try { old.dispose('hello-restart'); } catch { /* ignore */ }
    }
    udp.dropByMac(conn.mac);
    const probeRequested = !!(hello.features && hello.features.udp_probe === true);
    const channel = udp.createChannel({ mac: conn.mac, probe: probeRequested });
    const transport = {
      sendJson(obj) {
        conn.publishObject(obj);
      },
      sendAudio(opus) {
        udp.sendAudio(channel, opus);
      },
      close() {
        udp.dropChannel(channel);
        if (conn.session) {
          const s = conn.session;
          conn.setSession(null);
          if (s && !s.disposed) {
            try { s.dispose('transport-close'); } catch { /* ignore */ }
          }
        }
      },
    };
    const session = new Session({
      mac: conn.mac,
      clientId: conn.clientId,
      transportName: 'mqtt',
      transport,
      frameMs: hello.audio_params && hello.audio_params.frame_duration,
    });
    channel.session = session;
    conn.setSession(session);
    const reply = {
      type: 'hello',
      version: 3,
      session_id: session.sessionId,
      transport: 'udp',
      audio_params: {
        format: 'opus',
        sample_rate: 16000,
        channels: 1,
        frame_duration: 60,
      },
      udp: {
        server: ota.publicHost(),
        port: c.server.udpPort,
        encryption: 'aes-128-ctr',
        key: channel.keyHex,
        nonce: channel.nonceHex,
      },
    };
    if (probeRequested) reply.features = { udp_probe: true };
    conn.publishObject(reply);
    log.info(`MQTT 音频通道建立 ${conn.mac} udp=${ota.publicHost()}:${c.server.udpPort} probe=${probeRequested}`);
    session.start();
  };
}

function gcUdpChannels() {
  setInterval(() => {
    const now = Date.now();
    for (const ch of [...udp.channels.values()]) {
      if (now - ch.lastSeen > 10 * 60 * 1000) {
        log.info(`回收闲置 UDP 通道 ${ch.mac}`);
        if (ch.session) {
          try { ch.session.dispose('udp-idle'); } catch { /* ignore */ }
        }
        udp.dropChannel(ch);
      }
    }
  }, 60 * 1000).unref();
}

async function main() {
  const mock = config.isMockMode();
  const host = ota.publicHost();
  const endpoint = ota.publicEndpoint();
  const hostOnly = host.split(':')[0];
  const ips = lanIPs();

  console.log('');
  console.log('  云班长 · 小智本地服务端  v' + pkg.version);
  console.log('  ----------------------------------------');
  console.log(`  HTTP / WS : http://${endpoint}`);
  console.log(`  OTA       : http://${endpoint}/xiaozhi/ota/`);
  console.log(`  MQTT      : ${hostOnly}:${cfg.server.mqttPort}（公网反代未暴露）`);
  console.log(`  UDP 音频  : ${hostOnly}:${cfg.server.udpPort}（公网反代未暴露）`);
  console.log(`  管理台    : http://${endpoint}/admin/`);
  console.log(`  管理口令  : ${cfg.admin.token}`);
  if (ips.length > 1) console.log(`  其它网卡  : ${ips.map((i) => i.address).join(', ')}`);
  if (mock) console.log('  !!! 模拟模式：ASR/TTS/LLM 为本地测试实现，不调用真实厂商 !!!');
  console.log('');

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.server.httpPort, '0.0.0.0', resolve);
  });
  log.info(`HTTP 监听 0.0.0.0:${cfg.server.httpPort}`);

  await udp.start((channel, opus) => {
    if (channel.session && !channel.session.disposed) {
      channel.session.handleAudio(opus);
    }
  }).catch((e) => log.error('UDP 启动失败:', e.message));

  wireMqttHello();
  await broker.start().catch((e) => log.error('MQTT 启动失败:', e.message));
  broker.startSweeper();
  gcUdpChannels();

  if (runtime.listSessions().length === 0) {
    log.info('等待设备连接：把 AIControl 的自定义服务器 OTA 地址设为上面的 OTA 地址即可');
  }
}

function shutdown(signal) {
  log.info(`收到 ${signal}，正在关闭...`);
  try { broker.close(); } catch { /* ignore */ }
  try { udp.close(); } catch { /* ignore */ }
  try { wsLayer.close(); } catch { /* ignore */ }
  try { server.close(); } catch { /* ignore */ }
  setTimeout(() => process.exit(0), 300);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (e) => log.error('未处理的 Promise 拒绝:', e));
process.on('uncaughtException', (e) => log.error('未捕获异常:', e));

main().catch((e) => {
  log.error('启动失败:', e);
  process.exit(1);
});
