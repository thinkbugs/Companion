'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const config = require('./config');
const db = require('./db');
const mediaLibrary = require('./media-library');
const { now } = require('./util');

const SYNC_DIR = path.join(config.DATA_DIR, 'media-sync');
const SIGN_TTL_MS = 5 * 60 * 1000;

function cfg() {
  return config.get().mediaSync || {};
}

function run(file, args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || stdout || err.message).trim().slice(0, 400)));
      else resolve(String(stdout || ''));
    });
  });
}

async function pickAdbSerial(c) {
  if (c.deviceSerial) return String(c.deviceSerial);
  const adb = c.adbPath || 'adb';
  const out = await run(adb, ['devices'], 10000);
  const serials = out.split(/\r?\n/).map((l) => l.trim()).filter((l) => /\tdevice$/.test(l)).map((l) => l.split(/\s+/)[0]);
  const pkg = c.package || 'com.ubt.companion';
  for (const serial of serials) {
    try {
      const line = await run(adb, ['-s', serial, 'shell', 'pm', 'path', pkg], 10000);
      if (line.includes('package:')) return serial;
    } catch { /* try next */ }
  }
  throw new Error('未找到已安装 Companion 的 ADB 设备');
}

async function pushLocalFile(localPath, fileName, opts = {}) {
  const c = opts.config || cfg();
  if (!fs.existsSync(localPath)) throw new Error('音乐文件不存在');
  const safe = path.basename(fileName || localPath);
  if (!/^[A-Za-z0-9._-]+\.(mp3|wav|ogg|m4a)$/i.test(safe)) throw new Error('音乐文件名不合法');
  const adb = c.adbPath || 'adb';
  const pkg = c.package || 'com.ubt.companion';
  const serial = await pickAdbSerial(c);
  const bytes = fs.statSync(localPath).size;
  const tmp = `/data/local/tmp/${Date.now()}_${safe}`;
  await run(adb, ['-s', serial, 'push', localPath, tmp], 60000);
  try {
    await run(adb, ['-s', serial, 'shell', 'run-as', pkg, 'cp', tmp, `files/music/${safe}`], 30000);
    const ls = await run(adb, ['-s', serial, 'shell', 'run-as', pkg, 'ls', '-l', `files/music/${safe}`], 10000);
    if (!ls.includes(String(bytes))) throw new Error('机器人音乐文件校验失败');
  } finally {
    try { await run(adb, ['-s', serial, 'shell', 'rm', '-f', tmp], 8000); } catch { /* ignore */ }
  }
  return { ok: true, mode: 'adb', serial, fileName: safe, bytes };
}

function streamSecret() {
  const c = cfg();
  const secret = c.token || config.get().hubToken;
  if (!secret) throw new Error('媒体签名密钥未配置');
  return String(secret);
}

function signMusicFileUrl(id, ttlMs = SIGN_TTL_MS, baseOverride = '') {
  const c = cfg();
  const base = String(baseOverride || c.publicBase || 'https://yunbanzhang.tingxin.love').replace(/\/+$/, '');
  const exp = Date.now() + Math.max(30000, Number(ttlMs) || SIGN_TTL_MS);
  const sig = crypto.createHmac('sha256', streamSecret()).update(`${id}:${exp}`).digest('hex');
  return `${base}/api/media/internal/music/${encodeURIComponent(id)}?exp=${exp}&sig=${sig}`;
}

function verifyMusicFileSignature(id, exp, sig) {
  if (!exp || !sig) return false;
  if (Number(exp) < Date.now()) return false;
  const expected = crypto.createHmac('sha256', streamSecret()).update(`${id}:${exp}`).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(sig)));
  } catch { return false; }
}

function signAudioFileUrl(id, ttlMs = SIGN_TTL_MS, baseOverride = '') {
  const c = cfg();
  const base = String(baseOverride || c.publicBase || 'https://yunbanzhang.tingxin.love').replace(/\/+$/, '');
  const exp = Date.now() + Math.max(30000, Number(ttlMs) || SIGN_TTL_MS);
  const sig = crypto.createHmac('sha256', streamSecret()).update(`audio:${id}:${exp}`).digest('hex');
  return `${base}/api/media/internal/audio/${encodeURIComponent(id)}?exp=${exp}&sig=${sig}`;
}

function verifyAudioFileSignature(id, exp, sig) {
  if (!exp || !sig) return false;
  if (Number(exp) < Date.now()) return false;
  const expected = crypto.createHmac('sha256', streamSecret()).update(`audio:${id}:${exp}`).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(sig)));
  } catch { return false; }
}

function signAppMediaStreamUrl(type, id, ttlMs = 5 * 60 * 1000, baseOverride = '') {
  const c = cfg();
  const kind = type === 'audio' ? 'audio' : 'music';
  const base = String(baseOverride || c.publicBase || 'https://yunbanzhang.tingxin.love').replace(/\/+$/, '');
  const exp = Date.now() + Math.max(30000, Number(ttlMs) || 5 * 60 * 1000);
  const sig = crypto.createHmac('sha256', streamSecret()).update(`media:${kind}:${id}:${exp}`).digest('hex');
  return `${base}/api/app/v1/media/${kind}/${encodeURIComponent(id)}/stream?exp=${exp}&sig=${sig}`;
}

function verifyAppMediaStreamSignature(type, id, exp, sig) {
  if (!exp || !sig) return false;
  if (Number(exp) < Date.now()) return false;
  const kind = type === 'audio' ? 'audio' : 'music';
  const expected = crypto.createHmac('sha256', streamSecret()).update(`media:${kind}:${id}:${exp}`).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(sig)));
  } catch { return false; }
}

const MUSIC_INDEX_KEY = 'musicIndexState';
const MUSIC_INDEX_MAX_BYTES = 64000;

function textKey(value) {
  return String(value || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function withoutExt(value) {
  return String(value || '').replace(/\.[^.]+$/, '');
}

function robotTarget(deviceSn) {
  const all = config.get();
  const robots = Array.isArray(all.robots) ? all.robots : [];
  const preferred = String(deviceSn || cfg().deviceSn || '');
  const robot = robots.find((r) => String(r.sn || '') === preferred) || robots[0];
  if (!robot || !robot.ip) throw new Error('未配置机器人 IP');
  if (!all.companionToken) throw new Error('未配置 Companion WebConsole token');
  return {
    ip: String(robot.ip),
    port: Number(all.companionPort) || 8081,
    token: String(all.companionToken),
    sn: String(robot.sn || ''),
  };
}

async function robotRequest(pathname, opts = {}) {
  const target = robotTarget(opts.deviceSn);
  const url = new URL(pathname, `http://${target.ip}:${target.port}`);
  url.searchParams.set('t', target.token);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(opts.timeout) || 6000);
  try {
    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers: opts.body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    if (!res.ok) throw new Error((data && (data.error || data.detail)) || `Companion HTTP ${res.status}`);
    if (data && data.ok === false) throw new Error(data.error || data.detail || 'Companion 拒绝请求');
    return data;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Companion 请求超时');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRobotMusicIndex(deviceSn) {
  const data = await robotRequest('/api/music/index', { deviceSn, timeout: 5000 });
  return Array.isArray(data && data.tracks) ? data.tracks : [];
}

async function fetchRobotMusicLibrary(deviceSn) {
  const data = await robotRequest('/api/music/list', { deviceSn, timeout: 5000 });
  return Array.isArray(data) ? data.map((x) => withoutExt(typeof x === 'string' ? x : (x && (x.name || x.file)) || '')).filter(Boolean) : [];
}

async function localRobotFileSizes(deviceSn) {
  const c = cfg();
  if (c.mode === 'remote') return new Map();
  try {
    const adb = c.adbPath || 'adb';
    const pkg = c.package || 'com.ubt.companion';
    const serial = await pickAdbSerial(c);
    const out = await run(adb, ['-s', serial, 'shell', 'run-as', pkg, 'ls', '-l', 'files/music'], 10000);
    const sizes = new Map();
    for (const line of out.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 8 || !parts[0].startsWith('-')) continue;
      const name = parts[parts.length - 1];
      const bytes = Number(parts[4]);
      if (/\.mp3$/i.test(name) && Number.isFinite(bytes) && bytes > 0) sizes.set(withoutExt(name), bytes);
    }
    return sizes;
  } catch {
    return new Map();
  }
}

async function reconcileRobotFileNames(deviceSn, existingInput, libraryInput) {
  const rows = db.all('SELECT * FROM music_tracks ORDER BY sort_order, id');
  if (!rows.length) return 0;
  let existing = Array.isArray(existingInput) ? existingInput : null;
  let library = Array.isArray(libraryInput) ? libraryInput : null;
  if (existing === null) {
    try { existing = await fetchRobotMusicIndex(deviceSn); } catch { existing = []; }
  }
  if (library === null) {
    try { library = await fetchRobotMusicLibrary(deviceSn); } catch { library = []; }
  }
  const librarySet = new Set(library.map(withoutExt).filter(Boolean));
  const sizes = librarySet.size ? await localRobotFileSizes(deviceSn) : new Map();
  const existingByTitle = new Map();
  for (const t of existing) {
    const file = withoutExt(t && t.file);
    if (!file) continue;
    if (t.title) existingByTitle.set(textKey(t.title), file);
    for (const alias of (Array.isArray(t.aliases) ? t.aliases : [])) existingByTitle.set(textKey(alias), file);
  }
  const used = new Set(rows.map((r) => withoutExt(r.robot_file_name)).filter(Boolean));
  let changed = 0;
  for (const row of rows) {
    const current = withoutExt(row.robot_file_name);
    if (current && (librarySet.size === 0 || librarySet.has(current))) {
      used.add(current);
      if (!row.robot_synced) {
        db.run('UPDATE music_tracks SET robot_synced = 1, robot_synced_at = ?, updated_at = ? WHERE id = ?', now(), now(), row.id);
        changed += 1;
      }
      continue;
    }
    let candidate = '';
    const base = withoutExt(row.file_name);
    if (librarySet.has(base) && !used.has(base)) candidate = base;
    if (!candidate) {
      const hit = existingByTitle.get(textKey(row.title));
      if (hit && librarySet.has(hit) && !used.has(hit)) candidate = hit;
    }
    if (!candidate && row.bytes) {
      const sameSize = [...sizes.entries()].filter(([file, bytes]) => bytes === Number(row.bytes) && !used.has(file));
      if (sameSize.length === 1) candidate = sameSize[0][0];
    }
    if (!candidate) continue;
    used.add(candidate);
    db.run('UPDATE music_tracks SET robot_file_name = ?, robot_synced = 1, robot_synced_at = ?, updated_at = ? WHERE id = ?',
      `${candidate}.mp3`, now(), now(), row.id);
    changed += 1;
  }
  return changed;
}

function buildMusicIndex(deviceSn, existing, library) {
  const rows = db.all('SELECT * FROM music_tracks ORDER BY sort_order, id');
  const librarySet = new Set((library || []).map(withoutExt).filter(Boolean));
  const existingByFile = new Map();
  for (const t of existing || []) {
    const file = withoutExt(t && t.file);
    if (file) existingByFile.set(file, t);
  }
  const tracks = [];
  const emitted = new Set();
  for (const row of rows) {
    if (String(row.status || 'published') !== 'published') continue;
    const file = withoutExt(row.robot_file_name);
    if (!file || emitted.has(file)) continue;
    if (librarySet.size && !librarySet.has(file)) continue;
    const aliases = [];
    const seen = new Set();
    const add = (v) => {
      const s = String(v || '').trim();
      const k = textKey(s);
      if (!s || !k || seen.has(k)) return;
      seen.add(k);
      aliases.push(s);
    };
    add(row.title);
    add(row.title.replace(/\s+/g, ''));
    const prior = existingByFile.get(file);
    for (const alias of (prior && Array.isArray(prior.aliases) ? prior.aliases : [])) add(alias);
    const title = String(row.title || file).trim() || file;
    tracks.push({ title, file, aliases });
    emitted.add(file);
  }
  return tracks;
}

function musicIndexBody(tracks) {
  let body = JSON.stringify({ tracks });
  if (Buffer.byteLength(body, 'utf8') <= MUSIC_INDEX_MAX_BYTES) return body;
  const lean = tracks.map((t) => ({ title: t.title, file: t.file, aliases: [] }));
  body = JSON.stringify({ tracks: lean });
  if (Buffer.byteLength(body, 'utf8') > MUSIC_INDEX_MAX_BYTES) {
    throw new Error(`歌名索引超过机器人 64KB 限制（${Buffer.byteLength(body, 'utf8')}B）`);
  }
  return body;
}

async function pushMusicIndexNow(opts = {}) {
  const c = cfg();
  const all = config.get();
  const deviceSn = String(opts.deviceSn || c.deviceSn || ((all.robots || [])[0] || {}).sn || '');
  const previous = db.kvGet(MUSIC_INDEX_KEY, {}) || {};
  try {
    const [existing, library] = await Promise.all([
      fetchRobotMusicIndex(deviceSn).catch(() => []),
      fetchRobotMusicLibrary(deviceSn).catch(() => []),
    ]);
    await reconcileRobotFileNames(deviceSn, existing, library);
    const tracks = buildMusicIndex(deviceSn, existing, library);
    const publishedCount = Number((db.get("SELECT COUNT(*) AS c FROM music_tracks WHERE status = 'published'") || {}).c) || 0;
    if (!tracks.length && publishedCount > 0) {
      throw new Error('无法解析机器人实际文件名，已保留现有歌名索引');
    }
    const body = musicIndexBody(tracks);
    await robotRequest('/api/music/index', { method: 'POST', body: JSON.parse(body), deviceSn, timeout: 8000 });
    const state = {
      ok: true,
      count: tracks.length,
      deviceSn,
      syncedAt: now(),
      attemptedAt: now(),
      lastOkAt: now(),
      error: '',
    };
    db.kvSet(MUSIC_INDEX_KEY, state);
    console.log(`[music-index] 已同步歌名索引 ${tracks.length} 首（${deviceSn || 'default'}）`);
    return { ok: true, ...state };
  } catch (e) {
    const state = {
      ok: false,
      count: Number(previous.count) || 0,
      deviceSn,
      attemptedAt: now(),
      lastOkAt: previous.lastOkAt || previous.syncedAt || null,
      error: String(e.message || e).slice(0, 300),
    };
    db.kvSet(MUSIC_INDEX_KEY, state);
    console.warn(`[music-index] 歌名索引未同步：${state.error}`);
    return { ok: false, ...state };
  }
}

let musicIndexChain = Promise.resolve();

function pushMusicIndex(opts = {}) {
  const runNow = () => pushMusicIndexNow(opts);
  const pending = musicIndexChain.then(runNow, runNow);
  musicIndexChain = pending.catch(() => {});
  return pending;
}

function getMusicIndexState() {
  return db.kvGet(MUSIC_INDEX_KEY, { ok: null, count: 0, syncedAt: null, attemptedAt: null, error: '' });
}

function ensureMusicIndex(opts = {}) {
  return pushMusicIndex(opts);
}

function retryMusicIndex(opts = {}) {
  const state = getMusicIndexState();
  if (state && state.ok === false) return pushMusicIndex(opts);
  return Promise.resolve({ ok: true, skipped: true, ...state });
}

async function syncTrack(trackId, opts = {}) {
  const c = cfg();
  if (c.enabled === false) return { ok: false, error: '媒体同步未启用' };
  const track = db.get('SELECT * FROM music_tracks WHERE id = ?', Number(trackId));
  if (!track) throw new Error('音乐不存在');
  const deviceSn = String(opts.deviceSn || c.deviceSn || ((config.get().robots || [])[0] || {}).sn || '');
  let result;
  if (c.mode === 'remote') {
    if (!c.url || !c.token) throw new Error('公网 mediaSync.url/token 未配置');
    const fileUrl = signMusicFileUrl(track.id);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch(c.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-media-sync-token': c.token },
        body: JSON.stringify({ fileUrl, fileName: track.file_name, deviceSn, bytes: track.bytes }),
        signal: controller.signal,
      });
      const text = await res.text();
      let data = null;
      try { data = JSON.parse(text); } catch { data = { raw: text }; }
      if (!res.ok || !data || data.ok === false) throw new Error((data && (data.error || data.detail)) || `同步节点 HTTP ${res.status}`);
      result = data;
    } catch (e) {
      throw new Error(e.name === 'AbortError' ? '本机同步节点超时' : e.message);
    } finally {
      clearTimeout(timer);
    }
  } else {
    result = await pushLocalFile(path.join(mediaLibrary.MUSIC_DIR, track.file_name), track.file_name, { config: c });
  }
  db.run('UPDATE music_tracks SET robot_synced = 1, robot_synced_at = ?, robot_file_name = ?, updated_at = ? WHERE id = ?',
    now(), path.basename(String(result.fileName || track.robot_file_name || track.file_name)), now(), track.id);
  const index = await pushMusicIndex({ deviceSn });
  return { ok: true, ...result, fileName: path.basename(String(result.fileName || track.robot_file_name || track.file_name)), trackId: track.id, deviceSn, index };
}

function ensureSyncDir() {
  fs.mkdirSync(SYNC_DIR, { recursive: true });
  return SYNC_DIR;
}

module.exports = {
  SYNC_DIR, cfg, signMusicFileUrl, verifyMusicFileSignature, signAudioFileUrl, verifyAudioFileSignature,
  signAppMediaStreamUrl, verifyAppMediaStreamSignature,
  pushLocalFile, syncTrack, ensureSyncDir,
  pushMusicIndex, ensureMusicIndex, retryMusicIndex, getMusicIndexState, reconcileRobotFileNames,
};
