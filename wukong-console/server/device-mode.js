'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const db = require('./db');

const ADB = process.env.ADB_PATH || 'D:/AndroidSdk/platform-tools/adb.exe';

function run(args, timeout = 20000) {
  return new Promise((resolve) => {
    execFile(ADB, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? err.code : 0, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() });
    });
  });
}

async function findRobot() {
  const r = await run(['devices', '-l'], 10000);
  if (!r.ok) return { ok: false, error: `adb 不可用：${r.stderr || r.stdout}` };
  const lines = r.stdout.split(/\r?\n/).filter((x) => /\bdevice\b/.test(x) && !/List of devices/.test(x));
  const line = lines.find((x) => /model:Alpha_Mini/i.test(x)) || null;
  if (!line) return { ok: false, error: '未检测到 USB 连接的 Alpha Mini（adb devices 无 Alpha_Mini）' };
  const serial = line.split(/\s+/)[0];
  return { ok: true, serial, line };
}

async function companionStatus(tokenOverride) {
  const robot = (config.get().robots || [])[0];
  if (!robot || !robot.ip) return { ok: false, error: '未配置机器人 IP' };
  const cfg = config.get();
  const port = Number(cfg.companionPort) || 8081;
  const token = tokenOverride || cfg.companionToken || '';
  try {
    const url = new URL(`http://${robot.ip}:${port}/api/status`);
    if (token) url.searchParams.set('t', token);
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    const data = await res.json();
    return { ok: res.ok && data.ok, data, port, token };
  } catch (e) {
    return { ok: false, error: e.message, port, token };
  }
}

async function extractCompanionConsole(serial) {
  const r = await run([`-s`, serial, 'logcat', '-d'], 15000);
  if (!r.ok) return null;
  const lines = r.stdout.split(/\r?\n/).filter((x) => /console http/i.test(x));
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /(http:\/\/[^:\s]+:(\d+)\/\?t=(\d+))/.exec(lines[i]);
    if (m) return { port: Number(m[2]), token: m[3] };
  }
  return null;
}

function writeHubCompanion(port, token) {
  try {
    const file = path.join(config.DATA_DIR, 'hub.config.json');
    const raw = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    raw.companionPort = port;
    raw.companionToken = token;
    fs.writeFileSync(file, JSON.stringify(raw, null, 2), 'utf8');
  } catch { /* ignore */ }
}

async function switchToCompanion(actor) {
  const found = await findRobot();
  if (!found.ok) return { ok: false, error: found.error };
  const s = found.serial;
  const steps = [];
  const doStep = async (label, args, timeout) => {
    const r = await run([`-s`, s, ...args], timeout);
    steps.push({ label, ok: r.ok, detail: r.stderr || r.stdout || '' });
    return r;
  };

  await doStep('force-stop AIControl', ['shell', 'am', 'force-stop', 'com.xiaofang.aicontrol']);
  const disable = await doStep('disable AIControl', ['shell', 'pm', 'disable-user', '--user', '0', 'com.xiaofang.aicontrol']);
  if (!disable.ok) return { ok: false, error: `禁用 AIControl 失败：${disable.stderr || disable.stdout}`, steps };
  await doStep('force-stop PC assistant', ['shell', 'am', 'force-stop', 'com.ubtrobot.mini.pcassistant']);
  await doStep('enable Companion', ['shell', 'pm', 'enable', 'com.ubt.companion']);
  await doStep('restart Companion', ['shell', 'am', 'force-stop', 'com.ubt.companion']);
  await doStep('start Companion', ['shell', 'am', 'start', '-n', 'com.ubt.companion/.DisplayActivity']);

  let companion = null;
  const consoleInfo = await extractCompanionConsole(s);
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    companion = await companionStatus(consoleInfo && consoleInfo.token);
    if (companion.ok) break;
  }
  if (!companion || !companion.ok) {
    return { ok: false, error: 'Companion 已尝试启动，但 WebConsole 未就绪', steps, companion: companion || null, consoleInfo };
  }

  const port = (consoleInfo && consoleInfo.port) || companion.port || 8081;
  const token = (consoleInfo && consoleInfo.token) || companion.token || '';
  config.update({ controlMode: 'companion', companionPort: port, companionToken: token });
  writeHubCompanion(port, token);
  const soft = db.run("UPDATE devices SET deleted = 1 WHERE protocol = 'aicontrol'");
  db.audit({ actorName: actor || 'system', action: 'runtime.switch.companion', target: s, detail: { steps, companion: companion.data, consoleInfo, hidden: soft.changes } });
  return { ok: true, controlMode: 'companion', restartRequired: true, steps, companion: companion.data, consoleInfo, aicontrolDevicesHidden: soft.changes };
}

async function mode() {
  const cfg = config.get();
  return { controlMode: cfg.controlMode || 'aicontrol', companion: await companionStatus() };
}

module.exports = { switchToCompanion, mode, findRobot, companionStatus };
