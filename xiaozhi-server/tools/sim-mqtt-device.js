'use strict';

// Simulates AIControl's MQTT/UDP transport: OTA -> MQTT hello -> UDP probe ->
// AES-CTR Opus audio both ways. Verifies broker, probe HMAC, and audio crypto.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dgram = require('dgram');
const mqtt = require('mqtt');
const OpusScript = require('opusscript');
const { wavFromPcm16 } = require('../src/util');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.split('=').slice(1).join('=');
  return fallback;
}

const HOST = arg('host', '127.0.0.1');
const PORT = Number(arg('port', '8002'));
const MAC = arg('mac', 'c5:71:81:19:ac:42');
const OUT = arg('out', 'sim-mqtt-tts.wav');
const DURATION_MS = Number(arg('duration', '1200'));

const enc = new OpusScript(16000, 1, OpusScript.Application.VOIP);
const dec = new OpusScript(16000, 1);

const started = Date.now();
const log = (...a) => console.log(`[${String(Date.now() - started).padStart(5)}ms]`, ...a);

function header(type, len, ssrc, ts, seq) {
  const h = Buffer.alloc(16);
  h.writeUInt8(type, 0);
  h.writeUInt8(0, 1);
  h.writeUInt16BE(len & 0xffff, 2);
  h.writeUInt32BE(ssrc >>> 0, 4);
  h.writeUInt32BE(ts >>> 0, 8);
  h.writeUInt32BE(seq >>> 0, 12);
  return h;
}

function tone() {
  const samples = Math.round((DURATION_MS / 1000) * 16000);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const t = i / 16000;
    const wobble = 1 + 0.35 * Math.sin(2 * Math.PI * 3.1 * t);
    const v = Math.round(Math.sin(2 * Math.PI * 420 * t) * 5200 * wobble / 1.35);
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, v)), i * 2);
  }
  return pcm;
}

async function fetchOta() {
  const body = JSON.stringify({
    application: { version: '6.6.8' },
    board: { type: 'alpha-mini' },
    mac_address: MAC,
  });
  const res = await fetch(`http://${HOST}:${PORT}/xiaozhi/ota/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Device-Id': MAC, 'Client-Id': 'sim-mqtt' },
    body,
  });
  if (!res.ok) throw new Error(`OTA HTTP ${res.status}`);
  return res.json();
}

async function main() {
  const ota = await fetchOta();
  const cfg = ota.mqtt;
  if (!cfg) throw new Error('OTA 未下发 mqtt 配置');
  log(`OTA mqtt endpoint=${cfg.endpoint} topic=${cfg.publish_topic}`);

  const client = mqtt.connect(`mqtt://${cfg.endpoint}`, {
    clientId: cfg.client_id,
    username: cfg.username,
    password: cfg.password,
    protocolVersion: 4,
    clean: true,
    keepalive: 60,
    reconnectPeriod: 0,
  });

  let sessionId = '';
  let udp = null;
  let key = null;
  let ssrc = 0;
  let localSeq = 0;
  let audioChunks = [];
  let serverSeq = 0;
  let hasServerSeq = false;
  let done = false;
  let probeOk = false;

  const finish = (code, reason) => {
    if (done) return;
    done = true;
    log('结束', reason || '');
    try { client.end(true); } catch { /* ignore */ }
    try { if (udp) udp.close(); } catch { /* ignore */ }
    if (audioChunks.length) {
      const pcm = Buffer.concat(audioChunks);
      fs.writeFileSync(path.resolve(OUT), wavFromPcm16(pcm, 16000));
      log(`TTS 音频已保存 ${path.resolve(OUT)} (${(pcm.length / 2 / 16000).toFixed(2)}s)`);
    } else {
      log('没有收到 TTS 音频');
    }
    setTimeout(() => process.exit(code), 100);
  };

  client.on('connect', () => {
    log('MQTT 已连接，发送 hello (transport=udp)');
    client.subscribe(cfg.subscribe_topic || 'devices/p2p/unknown');
    client.publish(cfg.publish_topic, JSON.stringify({
      type: 'hello',
      version: 3,
      transport: 'udp',
      features: { mcp: true, udp_probe: true },
      audio_params: { format: 'opus', sample_rate: 16000, channels: 1, frame_duration: 60 },
    }));
  });

  client.on('message', (topic, payload) => {
    let msg;
    try { msg = JSON.parse(payload.toString()); } catch { return; }
    if (msg.session_id) sessionId = msg.session_id;

    if (msg.type === 'hello') {
      log(`服务器 hello session=${(msg.session_id || '').slice(0, 8)} udp=${msg.udp && msg.udp.server}:${msg.udp && msg.udp.port} probe=${!!(msg.features && msg.features.udp_probe)}`);
      if (!msg.udp) return finish(2, 'hello 缺少 udp 段');
      key = Buffer.from(msg.udp.key, 'hex');
      const nonce = Buffer.from(msg.udp.nonce, 'hex');
      ssrc = nonce.readUInt32BE(4);
      udp = dgram.createSocket('udp4');
      udp.on('message', onUdp);
      udp.bind(0, () => {
        sendProbe();
        setTimeout(() => startSpeech(), 200);
      });
      return;
    }
    if (msg.type === 'stt') { log(`STT: ${JSON.stringify(msg.text)}`); return; }
    if (msg.type === 'llm') { log(`LLM emotion=${msg.emotion || ''}`); return; }
    if (msg.type === 'tts') {
      if (msg.state === 'start') log('TTS start');
      else if (msg.state === 'sentence_start') log(`TTS 句子: ${msg.text}`);
      else if (msg.state === 'stop') finish(0, `probe=${probeOk ? 'ok' : 'skip'}`);
      return;
    }
    if (msg.type === 'mcp') handleMcp(msg.payload);
    if (msg.type === 'error') log('服务器错误:', msg.message);
  });

  function sendJson(obj) {
    client.publish(cfg.publish_topic, JSON.stringify(Object.assign({ session_id: sessionId }, obj)));
  }

  function handleMcp(payload) {
    if (!payload || !payload.id) return;
    if (payload.method === 'initialize') {
      sendJson({ type: 'mcp', payload: { jsonrpc: '2.0', id: payload.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'sim-mqtt', version: '1.0.0' } } } });
    } else if (payload.method === 'tools/list') {
      sendJson({ type: 'mcp', payload: { jsonrpc: '2.0', id: payload.id, result: { tools: [{ name: 'self.AIControl', description: '控制机器人动作', inputSchema: { type: 'object', properties: { action_type: { type: 'integer' } }, required: ['action_type'] } }] } } });
    } else if (payload.method === 'tools/call') {
      log(`MCP 工具调用 ${payload.params && payload.params.name}`);
      sendJson({ type: 'mcp', payload: { jsonrpc: '2.0', id: payload.id, result: { content: [{ type: 'text', text: '{"ok":true}' }] } } });
    }
  }

  function sendProbe() {
    const ping = header(0x02, 16, ssrc, 0, 1);
    udp.send(ping, udpPort, udpHost || HOST);
  }

  let udpPort = null;
  let udpHost = null;

  function onUdp(msg, rinfo) {
    if (msg.length === 32 && msg[0] === 0x03) {
      const pong = Buffer.from(msg.subarray(0, 16));
      pong.writeUInt8(0x03, 0);
      const expect = crypto.createHmac('sha256', key).update(pong).digest().subarray(0, 16);
      const got = msg.subarray(16, 32);
      probeOk = expect.equals(got);
      log(`UDP 探测 PONG 收到，HMAC ${probeOk ? '校验通过' : '校验失败'}`);
      return;
    }
    if (msg.length < 16 || msg[0] !== 0x01) return;
    const len = msg.readUInt16BE(2);
    const seq = msg.readUInt32BE(12);
    if (hasServerSeq && !(((seq - serverSeq) | 0) > 0)) return;
    const h = msg.subarray(0, 16);
    if (!key) return;
    try {
      const d = crypto.createDecipheriv('aes-128-ctr', key, h);
      const pcm = Buffer.concat([d.update(msg.subarray(16, 16 + len)), d.final()]);
      audioChunks.push(Buffer.from(dec.decode(pcm, 960)));
      serverSeq = seq;
      hasServerSeq = true;
    } catch (e) {
      log('UDP 解密失败:', e.message);
    }
  }

  function startSpeech() {
    // learn UDP port from the latest hello (store it when hello arrives)
    const pcm = tone();
    sendJson({ type: 'listen', state: 'start', mode: 'auto' });
    log(`发送语音 ${(pcm.length / 2 / 16000).toFixed(2)}s 到 ${udpHost}:${udpPort}`);
    let ts = 0;
    for (let off = 0; off < pcm.length; off += 1920) {
      const slice = Buffer.alloc(1920);
      pcm.copy(slice, 0, off, Math.min(off + 1920, pcm.length));
      const opus = Buffer.from(enc.encode(slice, 960));
      localSeq = (localSeq + 1) >>> 0;
      const h = header(0x01, opus.length, ssrc, ts = (ts + 60) >>> 0, localSeq);
      const cipher = crypto.createCipheriv('aes-128-ctr', key, h);
      const packet = Buffer.concat([h, cipher.update(opus), cipher.final()]);
      udp.send(packet, udpPort, udpHost);
      if (off === 0) {
        const ping = header(0x02, 16, ssrc, 0, 2);
        udp.send(ping, udpPort, udpHost);
      }
    }
    setTimeout(() => {
      log('发送 listen stop');
      sendJson({ type: 'listen', state: 'stop' });
    }, 250);
  }

  // capture hello udp endpoint for probe + speech
  client.on('message', (topic, payload) => {
    let msg;
    try { msg = JSON.parse(payload.toString()); } catch { return; }
    if (msg.type === 'hello' && msg.udp) {
      udpHost = msg.udp.server;
      udpPort = msg.udp.port;
    }
  });

  client.on('error', (e) => { log('MQTT 错误:', e.message); finish(2, e.message); });
  setTimeout(() => { log('超时退出'); finish(3); }, 30000);
}

main().catch((e) => { console.error(e); process.exit(1); });
