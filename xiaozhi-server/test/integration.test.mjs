import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xz-int-'));
const PORT = 19002;
const MQTT_PORT = 19883;
const UDP_PORT = 19884;
const BASE = `http://127.0.0.1:${PORT}`;
const MAC = 'c5:71:81:19:ac:77';

let server = null;
let token = '';

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`${BASE}/healthz`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error('server did not become healthy');
}

function runSim(script, args, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, 'tools', script), ...args], {
      cwd: root,
      env: { ...process.env },
    });
    let output = '';
    child.stdout.on('data', (d) => { output += d.toString(); });
    child.stderr.on('data', (d) => { output += d.toString(); });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
    }, timeoutMs);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

async function admin(pathname, options = {}) {
  const res = await fetch(`${BASE}${pathname}`, {
    ...options,
    headers: { 'x-admin-token': token, 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  return res;
}

test('integration: OTA, WS, MQTT/UDP, memory, knowledge, conversations, settings', async (t) => {
  server = spawn(process.execPath, [path.join(root, 'server.js')], {
    cwd: root,
    env: {
      ...process.env,
      XIAOZHI_DATA_DIR: tmp,
      XIAOZHI_HTTP_PORT: String(PORT),
      XIAOZHI_MQTT_PORT: String(MQTT_PORT),
      XIAOZHI_UDP_PORT: String(UDP_PORT),
      XIAOZHI_MOCK_PROVIDERS: '1',
      XIAOZHI_MOCK_TOOL_CALL: '2',
      XIAOZHI_MOCK_ASR_TEXT: '优抚金需要带什么材料',
    },
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', () => {});

  t.after(async () => {
    if (server) {
      try { server.kill(); } catch { /* ignore */ }
      await sleep(300);
      try { if (!server.killed) process.kill(server.pid, 'SIGKILL'); } catch { /* ignore */ }
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  await waitHealth();
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
  token = cfg.admin.token;
  assert.match(token, /^\d{6}$/);

  const otaRes = await fetch(`${BASE}/xiaozhi/ota/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Device-Id': MAC },
    body: JSON.stringify({ application: { version: '6.6.8' } }),
  });
  const ota = await otaRes.json();
  assert.ok(ota.websocket.url.includes(String(PORT)));
  assert.ok(ota.mqtt.endpoint.includes(String(MQTT_PORT)));
  assert.equal(ota.firmware.url, '');

  const ws = await runSim('sim-ws-device.js', ['--port', String(PORT), '--version', '3', '--mac', MAC, '--tail', '900', '--out', path.join(tmp, 'ws.wav')]);
  assert.equal(ws.code, 0, ws.output);
  assert.ok(ws.output.includes('TTS stop'));
  assert.ok(fs.statSync(path.join(tmp, 'ws.wav')).size > 100000);

  const state = await (await admin('/admin/api/state')).json();
  assert.ok(state.devices.some((d) => d.mac === MAC));
  assert.ok(state.recentTurns.length >= 1);
  assert.ok(state.metrics.turns24h >= 1);

  const memRes = await (await admin(`/admin/api/memories?mac=${encodeURIComponent(MAC)}`)).json();
  assert.ok(memRes.memories.some((m) => m.text.includes('红歌')));

  const convFile = path.join(tmp, 'conversations', `${MAC.replace(/[^0-9a-zA-Z.-]/g, '_')}.jsonl`);
  const turns = fs.readFileSync(convFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(turns.length >= 1);
  assert.ok(turns[0].metrics.firstAudioMs > 0);
  assert.ok(turns[0].assistant.length > 0);

  const addKb = await (await admin('/admin/api/knowledge', {
    method: 'POST',
    body: JSON.stringify({ title: '优抚金办理', tags: ['优抚'], text: '办理优抚金需要身份证、退伍证和户口簿，到服务站窗口提交。' }),
  })).json();
  assert.equal(addKb.ok, true);
  const search = await (await admin('/admin/api/knowledge/search', {
    method: 'POST',
    body: JSON.stringify({ query: '优抚金带什么' }),
  })).json();
  assert.ok(search.hits.length >= 1);
  assert.equal(search.hits[0].title, '优抚金办理');

  const chat = await (await admin('/admin/api/test-chat', {
    method: 'POST',
    body: JSON.stringify({ text: '优抚金需要什么材料' }),
  })).json();
  assert.ok(chat.reply.length > 0);
  assert.ok(chat.sources.length >= 1);

  const off = await (await admin('/admin/api/device/settings', {
    method: 'POST',
    body: JSON.stringify({ mac: MAC, settings: { enabled: false } }),
  })).json();
  assert.equal(off.ok, true);
  const blocked = await runSim('sim-ws-device.js', ['--port', String(PORT), '--version', '3', '--mac', MAC, '--tail', '400', '--out', path.join(tmp, 'blocked.wav')], 15000);
  assert.ok(blocked.output.includes('goodbye'), blocked.output);

  await admin('/admin/api/device/settings', {
    method: 'POST',
    body: JSON.stringify({ mac: MAC, settings: { enabled: true } }),
  });

  const mqttSim = await runSim('sim-mqtt-device.js', ['--port', String(PORT), '--mac', MAC, '--out', path.join(tmp, 'mqtt.wav')]);
  assert.equal(mqttSim.code, 0, mqttSim.output);
  assert.ok(mqttSim.output.includes('probe=ok'));
  assert.ok(fs.statSync(path.join(tmp, 'mqtt.wav')).size > 100000);

  const convs = await (await admin(`/admin/api/conversations?mac=${encodeURIComponent(MAC)}`)).json();
  assert.ok(convs.turns.length >= 2);

  const exp = await admin(`/admin/api/conversations/export?mac=${encodeURIComponent(MAC)}`);
  assert.equal(exp.status, 200);
  assert.ok((await exp.text()).includes('优抚金'));

  const knowledgeList = await (await admin('/admin/api/knowledge')).json();
  assert.equal(knowledgeList.stats.docs, 1);
});
