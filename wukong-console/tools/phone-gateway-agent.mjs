#!/usr/bin/env node
import os from 'node:os';
import { execFile } from 'node:child_process';

const VERSION = '1.0.0';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function usage() {
  return [
    'Usage: node tools/phone-gateway-agent.mjs --token <agentToken> [options]',
    '  --base <url>             default https://yunbanzhang.tingxin.love (env PHONE_AGENT_BASE)',
    '  --token <agentToken>     required (env PHONE_AGENT_TOKEN); never printed',
    '  --adb <path>             default D:/AndroidSdk/platform-tools/adb.exe (env ADB_PATH)',
    '  --serial <adbSerial>     e.g. 2c0813eb (env PHONE_AGENT_SERIAL)',
    '  --agent-id <id>          default phone-agent-<serial|hostname>',
    '  --heartbeat-ms <ms>      default 5000',
    '  --claim-ms <ms>          default 1000',
    '  --poll-ms <ms>           default 600',
    '  --connect-timeout-ms <ms> default 30000',
    '  --dry-run                protocol-only: never executes ADB dial/end-call',
    '  --once                   run one heartbeat + one claim cycle and exit (useful for dry-run test)',
  ].join('\n');
}

function parseArgs(argv) {
  const cfg = {
    base: process.env.PHONE_AGENT_BASE || 'https://yunbanzhang.tingxin.love',
    token: process.env.PHONE_AGENT_TOKEN || '',
    adb: process.env.ADB_PATH || 'D:/AndroidSdk/platform-tools/adb.exe',
    serial: process.env.PHONE_AGENT_SERIAL || '',
    agentId: process.env.PHONE_AGENT_ID || '',
    heartbeatMs: 5000, claimMs: 1000, pollMs: 600, connectTimeoutMs: 30000,
    dryRun: false, once: false, help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => (i + 1 < argv.length ? argv[++i] : '');
    if (a === '--base') cfg.base = next();
    else if (a === '--token') cfg.token = next();
    else if (a === '--adb') cfg.adb = next();
    else if (a === '--serial') cfg.serial = next();
    else if (a === '--agent-id') cfg.agentId = next();
    else if (a === '--heartbeat-ms') cfg.heartbeatMs = Math.max(200, Number(next()) || 5000);
    else if (a === '--claim-ms') cfg.claimMs = Math.max(200, Number(next()) || 1000);
    else if (a === '--poll-ms') cfg.pollMs = Math.max(150, Number(next()) || 600);
    else if (a === '--connect-timeout-ms') cfg.connectTimeoutMs = Math.max(1000, Number(next()) || 30000);
    else if (a === '--dry-run') cfg.dryRun = true;
    else if (a === '--once') cfg.once = true;
    else if (a === '--help' || a === '-h') cfg.help = true;
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`);
  }
  cfg.base = String(cfg.base || '').replace(/\/+$/, '');
  cfg.agentId = String(cfg.agentId || `phone-agent-${cfg.serial || os.hostname()}`).slice(0, 100);
  return cfg;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) { console.log(usage()); process.exit(0); }
if (!opts.token) { console.error('missing --token <agentToken> (never logged)'); console.error(usage()); process.exit(2); }
if (!opts.base) { console.error('missing --base'); process.exit(2); }

function log(msg) {
  console.log(`[${new Date().toISOString()}] [phone-agent:${opts.agentId}] ${msg}`);
}

function maskNumber(n) {
  const s = String(n || '');
  if (s.length <= 4) return s ? '****' : '';
  return `${s.slice(0, Math.min(3, s.length - 4))}****${s.slice(-4)}`;
}

async function api(pathname, body, timeoutMs = 15000) {
  const res = await fetch(`${opts.base}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opts.token}` },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 200) }; }
  if (!res.ok) {
    const code = data && data.code ? ` [${data.code}]` : '';
    throw new Error(`${pathname} HTTP ${res.status}${code}${data && data.error ? ` ${String(data.error).slice(0, 160)}` : ''}`);
  }
  return data || {};
}

function runAdb(args, timeout = 8000) {
  const finalArgs = opts.serial ? ['-s', opts.serial, ...args] : args;
  return new Promise((resolve) => {
    execFile(opts.adb, finalArgs, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? (Number(err.code) || 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        error: err ? String(err.message || err) : '',
      });
    });
  });
}

function adbCommandOk(r) {
  if (!r || !r.ok) return false;
  const out = `${r.stdout}\n${r.stderr}`;
  if (/(Error:|Exception|Activity not started|Permission Denial|does not exist|Unknown command|SecurityException)/i.test(out)) return false;
  return true;
}

function parseTelephony(text) {
  const s = String(text || '');
  const reg = /(?:mVoiceRegState|voiceRegState)\s*[=:]\s*([A-Za-z0-9_]+)/i.exec(s);
  const regToken = reg ? reg[1] : '';
  let voiceRegistered = regToken === '0' || /IN_SERVICE/i.test(regToken);
  if (!regToken) voiceRegistered = /(?:mVoiceRegState|voiceRegState)\s*[=:]\s*0(?:\(|\b)/i.test(s) || (/IN_SERVICE/i.test(s) && !/OUT_OF_SERVICE/i.test(s));
  let operator = '';
  const opRe = /(?:mOperatorAlphaLong|operatorAlphaLong|mOperatorAlphaShort|operatorAlphaShort|mNetworkOperatorName|gsm\.operator\.alpha)\s*[=:]\s*([^\n\r,;]+)/i;
  const om = opRe.exec(s);
  if (om) operator = om[1].trim().replace(/^["']|["']$/g, '').replace(/\s*\}.*$/, '').trim();
  if (/^(null|unknown|)$/i.test(operator)) operator = '';
  const cm = /mCallState\s*=\s*([0-9]+)/i.exec(s);
  const callStateCode = cm ? Number(cm[1]) : null;
  const callState = callStateCode === 2 ? 'OFFHOOK' : callStateCode === 1 ? 'RINGING' : callStateCode === 0 ? 'IDLE' : 'UNKNOWN';
  return { voiceRegistered, operator, callStateCode, callState, regToken };
}

function parseTelecom(text) {
  const s = String(text || '');
  const states = [];
  const re = /\b(ACTIVE|DIALING|RINGING|HOLDING|DISCONNECTED|DISCONNECTING|CONNECTING|SELECT_PHONE_ACCOUNT|ABORTED|IDLE|OFFHOOK)\b/gi;
  let m;
  while ((m = re.exec(s))) states.push(m[1].toUpperCase());
  const uniq = [...new Set(states)];
  return {
    hasActive: uniq.includes('ACTIVE') || uniq.includes('OFFHOOK'),
    hasDisconnected: uniq.includes('DISCONNECTED') || uniq.includes('ABORTED'),
    states: uniq.slice(0, 12),
  };
}

async function readPhoneState() {
  const [regRes, telRes] = await Promise.all([
    runAdb(['shell', 'dumpsys', 'telephony.registry'], 6000),
    runAdb(['shell', 'dumpsys', 'telecom'], 6000),
  ]);
  const reg = parseTelephony(regRes.stdout);
  const telecom = parseTelecom(telRes.stdout);
  return {
    registryOk: regRes.ok,
    telecomOk: telRes.ok,
    ...reg,
    telecom,
  };
}

const activeCalls = new Map();
let heartbeatBusy = false;
let claimBusy = false;
let stopped = false;

async function postEvent(callId, event, extra = {}) {
  try {
    const r = await api('/api/telephony-agent/events', { agentId: opts.agentId, callId, event, ...extra });
    log(`event ${event} call=${callId} status=${r.status || ''}${extra.durationSec !== undefined ? ` duration=${extra.durationSec}s` : ''}`);
    return r;
  } catch (e) {
    log(`event ${event} call=${callId} failed: ${e.message}`);
    return null;
  }
}

async function heartbeatTick() {
  if (heartbeatBusy) return;
  heartbeatBusy = true;
  try {
    let status;
    if (opts.dryRun) {
      const current = [...activeCalls.keys()][0] || '';
      status = { adbOk: false, operator: 'DRY-RUN', voiceRegistered: false, callState: current ? 'OFFHOOK' : 'IDLE', currentCallId: current, adbSerial: opts.serial || 'dry-run' };
    } else {
      const [st, regRes] = await Promise.all([
        runAdb(['get-state'], 5000),
        runAdb(['shell', 'dumpsys', 'telephony.registry'], 6000),
      ]);
      const parsed = parseTelephony(regRes.stdout);
      const adbOk = st.ok && /^device$/i.test(st.stdout.trim()) && adbCommandOk({ ok: true, stdout: '', stderr: '' });
      status = { adbOk, operator: parsed.operator, voiceRegistered: parsed.voiceRegistered, callState: parsed.callState, currentCallId: [...activeCalls.keys()][0] || '', adbSerial: opts.serial || '' };
    }
    const r = await api('/api/telephony-agent/heartbeat', {
      agentId: opts.agentId,
      adbSerial: status.adbSerial,
      adbOk: status.adbOk,
      operator: status.operator,
      voiceRegistered: status.voiceRegistered,
      callState: status.callState,
      currentCallId: status.currentCallId,
      version: VERSION,
    });
    log(`heartbeat ok adbOk=${status.adbOk} operator=${status.operator || '-'} voiceRegistered=${status.voiceRegistered} callState=${status.callState} pending=${r.pendingJobs}`);
  } catch (e) {
    log(`heartbeat failed: ${e.message}`);
  } finally {
    heartbeatBusy = false;
  }
}

function normalizeTel(number) {
  return String(number || '').replace(/[^\d+]/g, '');
}

async function monitorOutgoingCall(callId, startedAt) {
  const state = { callId, startedAt, connectedAt: 0, reportedEnd: false, stopped: false, ringingPosted: false };
  activeCalls.set(callId, state);
  const deadline = Date.now() + opts.connectTimeoutMs;
  try {
    while (!state.stopped && !stopped) {
      await sleep(opts.pollMs);
      if (state.stopped || state.reportedEnd) break;
      const ps = await readPhoneState();
      const offhook = ps.callStateCode === 2 || (ps.callStateCode === null && ps.telecom.hasActive && !ps.telecom.hasDisconnected);
      const ringing = ps.callStateCode === 1;
      const idle = ps.callStateCode === 0 || (ps.callStateCode === null && ps.telecom.hasDisconnected && !ps.telecom.hasActive);
      if (!state.connectedAt) {
        if (offhook) {
          state.connectedAt = Date.now();
          await postEvent(callId, 'connected', { detail: { source: 'telephony.offhook', callState: ps.callState } });
          log(`call connected call=${callId}`);
        } else if (ringing && !state.ringingPosted) {
          state.ringingPosted = true;
          await postEvent(callId, 'ringing', { detail: { callState: ps.callState } });
        } else if (idle && Date.now() >= deadline) {
          state.reportedEnd = true;
          await postEvent(callId, 'failed', { detail: { stage: 'connect_timeout', callState: ps.callState, status: 'idle' } });
          log(`call failed (idle timeout) call=${callId}`);
          break;
        }
        if (Date.now() >= deadline) {
          if (!state.reportedEnd) {
            state.reportedEnd = true;
            await postEvent(callId, 'failed', { detail: { stage: 'connect_timeout', waitedMs: Date.now() - startedAt, callState: ps.callState } });
            log(`call failed (connect timeout) call=${callId}`);
          }
          break;
        }
      } else if (idle) {
        const durationSec = Math.max(0, Math.round((Date.now() - state.connectedAt) / 1000));
        if (!state.reportedEnd) {
          state.reportedEnd = true;
          await postEvent(callId, 'ended', { durationSec, detail: { source: 'telephony.idle', callState: ps.callState } });
          log(`call ended call=${callId} duration=${durationSec}s`);
        }
        break;
      }
    }
  } catch (e) {
    if (!state.reportedEnd) {
      state.reportedEnd = true;
      await postEvent(callId, 'failed', { detail: { stage: 'monitor', error: String(e.message || e).slice(0, 200) } });
      log(`call monitor failed call=${callId}: ${e.message}`);
    }
  } finally {
    activeCalls.delete(callId);
  }
}

async function startDial(job) {
  const callId = job.callId;
  const number = normalizeTel(job.number);
  if (!number) {
    await postEvent(callId, 'failed', { detail: { stage: 'dial', error: 'empty_number' } });
    return;
  }
  const startedAt = Date.now();
  log(`dial claimed call=${callId} number=${maskNumber(number)}`);
  let r = await runAdb(['shell', 'am', 'start', '-a', 'android.intent.action.CALL', '-d', `tel:${number}`], 10000);
  let ok = adbCommandOk(r);
  let fallbackOk = false;
  if (!ok) {
    log(`ACTION_CALL failed call=${callId}, trying ACTION_DIAL fallback`);
    const fb = await runAdb(['shell', 'am', 'start', '-a', 'android.intent.action.DIAL', '-d', `tel:${number}`], 10000);
    fallbackOk = adbCommandOk(fb);
    const detail = { stage: 'dial', callFailed: true, dialFallback: fallbackOk, callError: String(r.stderr || r.stdout || r.error || '').slice(0, 160), fallbackError: fallbackOk ? '' : String(fb.stderr || fb.stdout || fb.error || '').slice(0, 160) };
    await postEvent(callId, 'failed', { detail });
    log(`dial failed honestly call=${callId} fallback=${fallbackOk ? 'opened_dialer_only' : 'failed'}`);
    return;
  }
  await postEvent(callId, 'dialing', { detail: { stage: 'dial' } });
  monitorOutgoingCall(callId, startedAt).catch((e) => log(`monitor spawn error call=${callId}: ${e.message}`));
}

async function handleHangup(job) {
  const callId = job.callId;
  const state = activeCalls.get(callId);
  if (opts.dryRun) {
    if (state) { state.stopped = true; state.reportedEnd = true; }
    activeCalls.delete(callId);
    await postEvent(callId, 'ended', { durationSec: state && state.connectedAt ? Math.max(1, Math.round((Date.now() - state.connectedAt) / 1000)) : 1, detail: { hangup: true, dryRun: true } });
    log(`[dry-run] hangup posted ended call=${callId} (ADB not executed)`);
    return;
  }
  log(`hangup claimed call=${callId} number=${maskNumber(job.number)}`);
  let cmd = await runAdb(['shell', 'cmd', 'telecom', 'end-call'], 8000);
  let ok = adbCommandOk(cmd);
  let fallback = false;
  if (!ok) {
    fallback = true;
    const fb = await runAdb(['shell', 'input', 'keyevent', 'KEYCODE_ENDCALL'], 8000);
    ok = adbCommandOk(fb);
  }
  if (state) { state.stopped = true; state.reportedEnd = true; }
  activeCalls.delete(callId);
  if (!ok) {
    await postEvent(callId, 'failed', { detail: { stage: 'hangup', hangupFailed: true, fallback } });
    log(`hangup failed call=${callId} fallback=${fallback}`);
    return;
  }
  const durationSec = state && state.connectedAt ? Math.max(0, Math.round((Date.now() - state.connectedAt) / 1000)) : 0;
  await postEvent(callId, 'ended', { durationSec, detail: { hangup: true, fallback } });
  log(`hangup ok call=${callId} fallback=${fallback} duration=${durationSec}s`);
}

async function handleDryRunDial(job) {
  const callId = job.callId;
  log(`[dry-run] dial claimed call=${callId} number=${maskNumber(job.number)}; ADB skipped`);
  const state = { callId, startedAt: Date.now(), connectedAt: 0, reportedEnd: false, stopped: false, dryRun: true };
  activeCalls.set(callId, state);
  try {
    await postEvent(callId, 'dialing', { detail: { dryRun: true } });
    await sleep(250);
    if (stopped) return;
    state.connectedAt = Date.now();
    await postEvent(callId, 'connected', { detail: { dryRun: true } });
    await sleep(350);
    if (stopped) return;
    state.reportedEnd = true;
    await postEvent(callId, 'ended', { durationSec: 1, detail: { dryRun: true } });
    log(`[dry-run] dial lifecycle completed call=${callId}`);
  } finally {
    activeCalls.delete(callId);
  }
}

async function claimTick() {
  if (claimBusy) return;
  claimBusy = true;
  try {
    const r = await api('/api/telephony-agent/claim', { agentId: opts.agentId, limit: 1 });
    const jobs = Array.isArray(r.jobs) ? r.jobs : [];
    if (jobs.length) log(`claimed ${jobs.length} job(s) pending=${r.pendingJobs !== undefined ? r.pendingJobs : '?'}`);
    for (const job of jobs) {
      if (job.action === 'dial') {
        if (opts.dryRun) await handleDryRunDial(job);
        else await startDial(job);
      } else if (job.action === 'hangup') {
        await handleHangup(job);
      } else {
        log(`unknown job action=${job.action} call=${job.callId}`);
      }
    }
  } catch (e) {
    log(`claim failed: ${e.message}`);
  } finally {
    claimBusy = false;
  }
}

async function main() {
  log(`starting base=${opts.base} serial=${opts.serial || '-'} dryRun=${opts.dryRun} once=${opts.once}`);
  await heartbeatTick();
  await claimTick();
  if (opts.once) {
    if (!opts.dryRun && activeCalls.size) {
      const deadline = Date.now() + opts.connectTimeoutMs + 5000;
      while (activeCalls.size && Date.now() < deadline) await sleep(250);
    }
    await sleep(100);
    return;
  }
  const hbTimer = setInterval(heartbeatTick, opts.heartbeatMs);
  const claimTimer = setInterval(claimTick, opts.claimMs);
  const stop = () => {
    stopped = true;
    clearInterval(hbTimer);
    clearInterval(claimTimer);
    for (const st of activeCalls.values()) st.stopped = true;
    setTimeout(() => process.exit(0), 200);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => {
  console.error(`[phone-agent] fatal: ${e.message}`);
  process.exitCode = 1;
});
