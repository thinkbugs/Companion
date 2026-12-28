'use strict';

const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const { now, hashPassword, parseJson, toJson } = require('./util');

const DB_PATH = path.join(config.DATA_DIR, 'console.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const RESTORE_MARKER = path.join(config.DATA_DIR, 'restore-pending.json');
const RESTORE_DB = path.join(config.DATA_DIR, 'console.restore.db');
const BACKUP_DIR = path.join(config.DATA_DIR, 'backups');

function sqliteFileOk(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(16);
    fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    return buf.toString('utf8').startsWith('SQLite format 3');
  } catch {
    return false;
  }
}

function applyPendingRestore() {
  if (!fs.existsSync(RESTORE_MARKER)) return;
  try {
    const marker = JSON.parse(fs.readFileSync(RESTORE_MARKER, 'utf8'));
    if (!fs.existsSync(RESTORE_DB) || !sqliteFileOk(RESTORE_DB)) {
      console.log(`恢复文件无效，跳过恢复：${marker.name || RESTORE_DB}`);
      fs.rmSync(RESTORE_MARKER, { force: true });
      fs.rmSync(RESTORE_DB, { force: true });
      return;
    }
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    if (fs.existsSync(DB_PATH)) {
      const cur = new DatabaseSync(DB_PATH);
      try { cur.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
      cur.close();
      const pre = path.join(BACKUP_DIR, `pre-restore-${Date.now()}.db`);
      fs.copyFileSync(DB_PATH, pre);
      console.log(`恢复前已备份当前库：${pre}`);
    }
    for (const suffix of ['-wal', '-shm']) fs.rmSync(DB_PATH + suffix, { force: true });
    fs.copyFileSync(RESTORE_DB, DB_PATH);
    fs.rmSync(RESTORE_DB, { force: true });
    fs.rmSync(RESTORE_MARKER, { force: true });
    console.log(`已应用恢复备份：${marker.name || ''}（请求人 ${marker.requestedBy || '-'}）`);
  } catch (e) {
    console.log(`恢复失败：${e.message}`);
  }
}
applyPendingRestore();

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA foreign_keys = ON;');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS orgs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  code TEXT,
  type TEXT NOT NULL DEFAULT 'service_station',
  parent_id INTEGER REFERENCES orgs(id),
  level INTEGER NOT NULL DEFAULT 1,
  path TEXT,
  region TEXT,
  contact_name TEXT,
  contact_phone TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL,
  org_id INTEGER REFERENCES orgs(id),
  status TEXT NOT NULL DEFAULT 'active',
  must_change INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_login INTEGER
);
CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  ip TEXT,
  ua TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  relation TEXT DEFAULT '',
  face_id TEXT,
  device_id INTEGER,
  owner_app_user_id INTEGER,
  org_id INTEGER,
  memory_enabled INTEGER NOT NULL DEFAULT 1,
  consent_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_people_face ON people(device_id, face_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_people_device_face_uniq ON people(device_id, face_id) WHERE face_id IS NOT NULL AND face_id <> '';
CREATE TABLE IF NOT EXISTS memory_items (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'fact',
  content TEXT NOT NULL,
  confidence REAL DEFAULT 0.7,
  source_session TEXT,
  valid_from INTEGER,
  valid_to INTEGER,
  device_id INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_memory_person ON memory_items(person_id, valid_to, updated_at);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  person_id TEXT,
  device_id INTEGER,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  summary TEXT,
  topics TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_person ON sessions(person_id, started_at);
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sn TEXT NOT NULL UNIQUE,
  mac TEXT,
  name TEXT NOT NULL,
  model TEXT,
  ip TEXT,
  sdk_port INTEGER DEFAULT 8800,
  org_id INTEGER REFERENCES orgs(id),
  owner_type TEXT NOT NULL DEFAULT 'none',
  owner_app_user_id INTEGER,
  advisor_user_id INTEGER,
  activation_status TEXT NOT NULL DEFAULT 'inactive',
  activated_at INTEGER,
  asset_no TEXT,
  purchase_at INTEGER,
  warranty_until INTEGER,
  lost_at INTEGER,
  disabled_reason TEXT,
  group_name TEXT,
  capability TEXT,
  notes TEXT,
  updated_at INTEGER,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS device_state (
  device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  online INTEGER NOT NULL DEFAULT 0,
  sdk_online INTEGER NOT NULL DEFAULT 0,
  battery INTEGER,
  charging INTEGER,
  firmware TEXT,
  status_text TEXT,
  last_seen INTEGER,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS scenes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  category TEXT DEFAULT 'service',
  tags TEXT DEFAULT '[]',
  package TEXT DEFAULT '{}',
  org_id INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  published_at INTEGER,
  published_by TEXT,
  feature_flags TEXT,
  vision TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS personas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  scene_id INTEGER REFERENCES scenes(id),
  system_prompt TEXT NOT NULL,
  tts_voice TEXT,
  speech_rate REAL DEFAULT 1,
  volume REAL DEFAULT 0.6,
  greeting TEXT,
  action_bindings TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bindings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES devices(id),
  scene_id INTEGER NOT NULL REFERENCES scenes(id),
  persona_id INTEGER NOT NULL REFERENCES personas(id),
  version INTEGER NOT NULL,
  snapshot TEXT,
  published_by TEXT,
  published_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS config_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES devices(id),
  version INTEGER NOT NULL,
  snapshot TEXT,
  status TEXT NOT NULL DEFAULT 'published',
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kb_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  source_dept TEXT NOT NULL,
  publish_date TEXT,
  region TEXT,
  expires_at TEXT,
  category TEXT,
  tags TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  created_by TEXT,
  reviewed_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS phrases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT,
  keywords TEXT,
  reply TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  priority INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS turns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER,
  session_id TEXT,
  user_text TEXT,
  assistant_text TEXT,
  model TEXT,
  kb_hit INTEGER DEFAULT 0,
  kb_sources TEXT,
  asr_ms INTEGER,
  ttft_ms INTEGER,
  total_ms INTEGER,
  error TEXT,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_turns_ts ON turns(ts);
CREATE INDEX IF NOT EXISTS idx_turns_device ON turns(device_id, ts);
CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES devices(id),
  person_key TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'episodic',
  text TEXT NOT NULL,
  source TEXT,
  consented INTEGER NOT NULL DEFAULT 0,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_person ON memories(device_id, person_key, revoked);
CREATE TABLE IF NOT EXISTS user_favorites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  label TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, kind, ref_id)
);
CREATE TABLE IF NOT EXISTS device_emotions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  expression_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(device_id, name)
);
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  severity TEXT NOT NULL,
  device_id INTEGER,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  payload TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER,
  actor_name TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  ip TEXT,
  ua TEXT,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(ts);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS skills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'builtin',
  description TEXT,
  category TEXT DEFAULT '',
  group_name TEXT DEFAULT '',
  tags TEXT DEFAULT '[]',
  risk_level TEXT NOT NULL DEFAULT 'low',
  examples TEXT DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  input_schema TEXT,
  config TEXT,
  expose INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workflows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT DEFAULT '',
  tags TEXT DEFAULT '[]',
  trigger_keywords TEXT,
  steps TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS content_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT DEFAULT '',
  description TEXT DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  UNIQUE(scope, code),
  UNIQUE(scope, name)
);
CREATE TABLE IF NOT EXISTS voice_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  voice_id TEXT NOT NULL,
  realtime_voice_id TEXT DEFAULT '',
  target_model TEXT NOT NULL DEFAULT 'qwen-audio-3.1-tts-plus',
  realtime_model TEXT NOT NULL DEFAULT 'qwen-audio-3.1-realtime-flash',
  status TEXT NOT NULL DEFAULT 'OK',
  provider TEXT NOT NULL DEFAULT 'qwen',
  file_name TEXT DEFAULT '',
  duration_ms INTEGER DEFAULT 0,
  preview_text TEXT DEFAULT '',
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  published_persona_id INTEGER,
  published_at INTEGER,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS catalog_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  name TEXT DEFAULT '',
  danger INTEGER NOT NULL DEFAULT 0,
  executable INTEGER NOT NULL DEFAULT 1,
  meta TEXT DEFAULT '{}',
  updated_at INTEGER NOT NULL,
  UNIQUE(kind, source, external_id)
);
CREATE TABLE IF NOT EXISTS app_releases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_code INTEGER NOT NULL,
  version_name TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'stable',
  file_name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL,
  signer_sha256 TEXT DEFAULT '',
  changelog TEXT DEFAULT '',
  gray INTEGER NOT NULL DEFAULT 100,
  status TEXT NOT NULL DEFAULT 'draft',
  created_by TEXT,
  created_at INTEGER NOT NULL,
  published_at INTEGER,
  rolled_back_at INTEGER,
  rollback_reason TEXT
);
CREATE TABLE IF NOT EXISTS mcp_tools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'builtin',
  scopes TEXT DEFAULT '[]',
  input_schema TEXT DEFAULT '{}',
  config TEXT DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS skill_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_code TEXT,
  device_id INTEGER,
  input TEXT,
  output TEXT,
  status TEXT,
  latency_ms INTEGER,
  error TEXT,
  ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS handoffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER,
  person_key TEXT,
  reason TEXT,
  summary TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS action_packs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  display_name TEXT,
  file_name TEXT,
  sha256 TEXT,
  bytes INTEGER,
  tags TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS orchestrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'flow',
  description TEXT,
  source_doc TEXT,
  trigger_type TEXT NOT NULL DEFAULT 'manual',
  trigger_config TEXT DEFAULT '{}',
  conditions TEXT DEFAULT '{}',
  steps TEXT DEFAULT '[]',
  timeline TEXT DEFAULT '{}',
  guardrails TEXT DEFAULT '',
  prompt TEXT DEFAULT '',
  persona_id INTEGER,
  scene_id INTEGER,
  target_type TEXT NOT NULL DEFAULT 'device',
  target_config TEXT DEFAULT '{}',
  priority INTEGER DEFAULT 50,
  cooldown_sec INTEGER DEFAULT 0,
  tags TEXT DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft',
  version INTEGER DEFAULT 0,
  published_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS orchestration_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  orchestration_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  snapshot TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS orchestration_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  orchestration_id INTEGER NOT NULL,
  version INTEGER,
  device_id INTEGER,
  trigger_type TEXT,
  input TEXT,
  status TEXT NOT NULL,
  trace TEXT,
  error TEXT,
  latency_ms INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS orchestration_cooldowns (
  device_id INTEGER NOT NULL,
  orchestration_code TEXT NOT NULL,
  last_run_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, orchestration_code)
);
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT DEFAULT '[]',
  device_ids TEXT DEFAULT '[]',
  org_id INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  expires_at INTEGER,
  last_used_at INTEGER,
  last_used_ip TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS api_key_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key_id INTEGER NOT NULL,
  method TEXT,
  path TEXT,
  status INTEGER,
  ip TEXT,
  latency_ms INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS expressions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  expression_key TEXT DEFAULT '',
  category TEXT DEFAULT '未分类',
  mood TEXT DEFAULT 'neutral',
  tags TEXT DEFAULT '[]',
  description TEXT DEFAULT '',
  asset_type TEXT DEFAULT 'robot_builtin',
  file_name TEXT,
  mime TEXT,
  bytes INTEGER,
  status TEXT NOT NULL DEFAULT 'published',
  sort_order INTEGER DEFAULT 0,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS audio_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT DEFAULT '未分类',
  tags TEXT DEFAULT '[]',
  file_name TEXT NOT NULL,
  mime TEXT,
  bytes INTEGER,
  duration_ms INTEGER DEFAULT 0,
  sha256 TEXT,
  source TEXT DEFAULT '',
  license TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'published',
  sort_order INTEGER DEFAULT 0,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS music_tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  artist TEXT DEFAULT '',
  album TEXT DEFAULT '',
  category TEXT DEFAULT '未分类',
  tags TEXT DEFAULT '[]',
  language TEXT DEFAULT '',
  mood TEXT DEFAULT '',
  bpm INTEGER DEFAULT 0,
  file_name TEXT NOT NULL,
  mime TEXT,
  bytes INTEGER,
  duration_ms INTEGER DEFAULT 0,
  sha256 TEXT,
  lyrics TEXT DEFAULT '',
  source TEXT DEFAULT '',
  license TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'published',
  sort_order INTEGER DEFAULT 0,
  robot_synced INTEGER DEFAULT 0,
  robot_synced_at INTEGER,
  robot_file_name TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_music_cat ON music_tracks(category, status, sort_order);
CREATE TABLE IF NOT EXISTS face_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_key TEXT NOT NULL UNIQUE,
  display_name TEXT,
  robot_face_name TEXT,
  consented INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  notes TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket TEXT UNIQUE,
  device_id INTEGER,
  person_key TEXT,
  name TEXT,
  phone TEXT,
  topic TEXT,
  intent INTEGER NOT NULL DEFAULT 1,
  source TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  owner TEXT,
  notes TEXT,
  consented INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS answer_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  turn_id INTEGER UNIQUE,
  device_id INTEGER,
  question TEXT,
  answer TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  reason TEXT,
  reviewer TEXT,
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER
);
CREATE TABLE IF NOT EXISTS call_rules (
  device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  emergency_contacts TEXT,
  whitelist TEXT,
  blacklist TEXT,
  auto_answer INTEGER NOT NULL DEFAULT 1,
  silence_minutes INTEGER NOT NULL DEFAULT 0,
  silence_enabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS call_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER,
  direction TEXT,
  peer_number TEXT,
  peer_name TEXT,
  type TEXT,
  status TEXT,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  mos REAL,
  packet_loss REAL,
  jitter_ms INTEGER,
  started_at INTEGER,
  ended_at INTEGER,
  source TEXT,
  call_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS call_contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  number TEXT NOT NULL,
  relation TEXT DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(device_id, number)
);
CREATE TABLE IF NOT EXISTS telephony_agent_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  call_id TEXT NOT NULL,
  device_id INTEGER,
  action TEXT NOT NULL,
  number TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  agent_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  claimed_at INTEGER,
  completed_at INTEGER,
  result_json TEXT DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS alert_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'webhook',
  url TEXT NOT NULL,
  secret TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS alert_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER,
  alert_id INTEGER,
  status TEXT,
  http_status INTEGER,
  response TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS speak_leases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_name TEXT NOT NULL,
  device_sn TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  openid TEXT NOT NULL UNIQUE,
  unionid TEXT,
  nickname TEXT,
  avatar TEXT,
  phone TEXT,
  role TEXT NOT NULL DEFAULT 'owner',
  org_id INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  consent_at INTEGER,
  created_at INTEGER NOT NULL,
  last_login INTEGER
);
CREATE TABLE IF NOT EXISTS app_user_voices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_user_id INTEGER NOT NULL UNIQUE,
  voice_profile_id INTEGER,
  status TEXT NOT NULL DEFAULT 'enrolling',
  consent_at INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS app_sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  ip TEXT,
  ua TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_device_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  relation TEXT NOT NULL DEFAULT 'owner',
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, device_id)
);
CREATE TABLE IF NOT EXISTS app_bind_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  org_id INTEGER,
  purpose TEXT NOT NULL DEFAULT 'invite',
  created_by TEXT,
  created_by_name TEXT,
  advisor_user_id INTEGER,
  relation TEXT NOT NULL DEFAULT 'owner',
  ttl_seconds INTEGER NOT NULL DEFAULT 600,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  used_by INTEGER,
  used_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS content_packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  subtitle TEXT DEFAULT '',
  description TEXT DEFAULT '',
  category TEXT DEFAULT '节目',
  cover TEXT DEFAULT 'jade',
  tags TEXT DEFAULT '[]',
  org_id INTEGER,
  license_type TEXT NOT NULL DEFAULT 'authorized',
  license_name TEXT DEFAULT '',
  license_url TEXT DEFAULT '',
  license_note TEXT DEFAULT '',
  license_expires_at TEXT,
  price_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft',
  version INTEGER NOT NULL DEFAULT 1,
  submitted_at INTEGER,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  review_note TEXT DEFAULT '',
  published_at INTEGER,
  offline_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS content_package_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  package_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  ref_code TEXT DEFAULT '',
  ref_id INTEGER DEFAULT 0,
  name TEXT DEFAULT '',
  snapshot TEXT DEFAULT '{}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(package_id, type, ref_code, ref_id)
);
CREATE TABLE IF NOT EXISTS content_entitlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  package_id INTEGER NOT NULL,
  package_version INTEGER NOT NULL,
  org_id INTEGER NOT NULL,
  claimed_by TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  claimed_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoked_by TEXT,
  UNIQUE(package_id, org_id)
);
CREATE INDEX IF NOT EXISTS idx_content_items_pkg ON content_package_items(package_id);
CREATE INDEX IF NOT EXISTS idx_content_items_program ON content_package_items(type, ref_code);
CREATE INDEX IF NOT EXISTS idx_content_ent_org ON content_entitlements(org_id, status);

CREATE TABLE IF NOT EXISTS performance_programs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  subtitle TEXT,
  description TEXT,
  category TEXT NOT NULL DEFAULT '才艺',
  audiences TEXT NOT NULL DEFAULT '["c","b"]',
  tags TEXT NOT NULL DEFAULT '[]',
  cover TEXT DEFAULT 'jade',
  duration_ms INTEGER NOT NULL DEFAULT 30000,
  min_battery INTEGER NOT NULL DEFAULT 30,
  need_space INTEGER NOT NULL DEFAULT 1,
  steps TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'published',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS performance_program_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  version INTEGER NOT NULL,
  snapshot TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  note TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_perf_versions_program ON performance_program_versions(program_id, version);

CREATE TABLE IF NOT EXISTS performance_downloads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_user_id INTEGER NOT NULL,
  device_id INTEGER NOT NULL,
  program_code TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(app_user_id, device_id, program_code)
);
CREATE TABLE IF NOT EXISTS family_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL,
  org_id INTEGER,
  from_user_id INTEGER,
  from_name TEXT,
  to_name TEXT,
  text TEXT,
  audio_file TEXT,
  audio_format TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  played_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS service_windows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER,
  name TEXT NOT NULL,
  service_types TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS service_appointments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  device_id INTEGER NOT NULL,
  org_id INTEGER,
  app_user_id INTEGER,
  name TEXT,
  phone TEXT,
  service_type TEXT NOT NULL DEFAULT 'other',
  date TEXT NOT NULL,
  slot TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'booked',
  window_id INTEGER,
  ticket_id INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS family_anniversaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL,
  org_id INTEGER,
  app_user_id INTEGER,
  title TEXT NOT NULL,
  person_name TEXT,
  kind TEXT NOT NULL DEFAULT 'memory',
  month INTEGER NOT NULL,
  day INTEGER NOT NULL,
  year INTEGER,
  program_code TEXT NOT NULL DEFAULT 'birthday_wish',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS service_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_no TEXT NOT NULL,
  device_id INTEGER NOT NULL,
  org_id INTEGER,
  service_type TEXT NOT NULL DEFAULT 'other',
  person_name TEXT,
  phone TEXT,
  app_user_id INTEGER,
  status TEXT NOT NULL DEFAULT 'waiting',
  counter TEXT,
  note TEXT,
  called_at INTEGER,
  done_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS service_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL,
  org_id INTEGER,
  ticket_id INTEGER,
  app_user_id INTEGER,
  rating INTEGER NOT NULL,
  tags TEXT DEFAULT '[]',
  comment TEXT,
  source TEXT DEFAULT 'app',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_user_id INTEGER,
  device_id INTEGER,
  org_id INTEGER,
  type TEXT NOT NULL,
  payload TEXT DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS performance_schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  org_id INTEGER,
  program_code TEXT NOT NULL,
  name TEXT,
  time_of_day TEXT NOT NULL,
  weekdays TEXT NOT NULL DEFAULT '1,2,3,4,5',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_date TEXT,
  last_run_at INTEGER,
  last_status TEXT DEFAULT '',
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS performance_group_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_key TEXT NOT NULL UNIQUE,
  program_code TEXT NOT NULL,
  device_ids TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'running',
  created_by TEXT,
  started_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS performance_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL,
  program_code TEXT NOT NULL,
  device_id INTEGER NOT NULL,
  app_user_id INTEGER,
  actor_name TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  current_index INTEGER NOT NULL DEFAULT 0,
  current_label TEXT,
  progress INTEGER NOT NULL DEFAULT 0,
  trace TEXT,
  error TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS device_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  org_id INTEGER REFERENCES orgs(id),
  type TEXT NOT NULL DEFAULT 'station',
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS device_group_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES device_groups(id) ON DELETE CASCADE,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(group_id, device_id)
);
CREATE TABLE IF NOT EXISTS device_lifecycle (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  from_owner_type TEXT,
  from_org_id INTEGER,
  from_app_user_id INTEGER,
  to_owner_type TEXT,
  to_org_id INTEGER,
  to_app_user_id INTEGER,
  actor_type TEXT,
  actor_id TEXT,
  actor_name TEXT,
  reason TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL
);
`;

try {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('sessions','admin_sessions')").all().map((r) => r.name);
  const oldCols = tables.includes('sessions') ? db.prepare('PRAGMA table_info(sessions)').all() : [];
  if (tables.includes('sessions') && oldCols.some((c) => c.name === 'user_id') && !tables.includes('admin_sessions')) {
    db.exec('ALTER TABLE sessions RENAME TO admin_sessions');
    console.log('数据库迁移：sessions → admin_sessions');
  }
} catch (e) {
  console.log(`数据库迁移 sessions → admin_sessions 跳过：${e.message}`);
}

db.exec(SCHEMA);

function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}
ensureColumn('music_tracks', 'robot_synced', 'robot_synced INTEGER DEFAULT 0');
ensureColumn('music_tracks', 'robot_synced_at', 'robot_synced_at INTEGER');
ensureColumn('music_tracks', 'robot_file_name', 'robot_file_name TEXT');
ensureColumn('people', 'memory_enabled', 'memory_enabled INTEGER NOT NULL DEFAULT 1');
ensureColumn('people', 'consent_at', 'consent_at INTEGER');
ensureColumn('app_users', 'login_name', 'login_name TEXT');
ensureColumn('app_users', 'password_hash', 'password_hash TEXT');
ensureColumn('app_users', 'password_salt', 'password_salt TEXT');
ensureColumn('app_users', 'password_updated_at', 'password_updated_at INTEGER');
ensureColumn('app_sessions', 'auth_method', "auth_method TEXT NOT NULL DEFAULT 'wechat'");
ensureColumn('app_users', 'must_change_password', 'must_change_password INTEGER NOT NULL DEFAULT 0');
ensureColumn('app_users', 'status_reason', 'status_reason TEXT');
ensureColumn('app_users', 'status_changed_by', 'status_changed_by TEXT');
ensureColumn('app_users', 'status_changed_at', 'status_changed_at INTEGER');
ensureColumn('app_users', 'deletion_requested_at', 'deletion_requested_at INTEGER');
ensureColumn('app_users', 'deletion_reason', 'deletion_reason TEXT');
ensureColumn('audit_logs', 'app_user_id', 'app_user_id INTEGER');
ensureColumn('turns', 'tools', 'tools TEXT');
ensureColumn('turns', 'provider', 'provider TEXT');
ensureColumn('turns', 'failover', 'failover INTEGER DEFAULT 0');
ensureColumn('turns', 'rag_mode', 'rag_mode TEXT');
ensureColumn('handoffs', 'ticket', 'ticket TEXT');
ensureColumn('leads', 'org_id', 'org_id INTEGER');
ensureColumn('device_state', 'companion_online', 'companion_online INTEGER DEFAULT 0');
ensureColumn('call_records', 'mode', "mode TEXT NOT NULL DEFAULT 'human'");
ensureColumn('call_records', 'trigger', 'trigger TEXT');
ensureColumn('call_records', 'emergency', 'emergency INTEGER NOT NULL DEFAULT 0');
ensureColumn('call_records', 'summary', "summary TEXT DEFAULT ''");
ensureColumn('call_records', 'ai_spoken', 'ai_spoken INTEGER NOT NULL DEFAULT 0');
ensureColumn('call_records', 'alert_id', 'alert_id INTEGER');
ensureColumn('call_records', 'contact_priority', 'contact_priority INTEGER NOT NULL DEFAULT 0');
ensureColumn('devices', 'protocol', "protocol TEXT NOT NULL DEFAULT 'mini'");
ensureColumn('devices', 'settings', "settings TEXT DEFAULT '{}'");
ensureColumn('devices', 'remote_token', 'remote_token TEXT');
ensureColumn('devices', 'remote_token_at', 'remote_token_at INTEGER DEFAULT 0');
db.prepare("UPDATE devices SET remote_token_at = ? WHERE remote_token IS NOT NULL AND remote_token <> '' AND (remote_token_at IS NULL OR remote_token_at = 0)").run(Date.now());
ensureColumn('turns', 'protocol', 'protocol TEXT');
ensureColumn('turns', 'external_key', 'external_key TEXT');
ensureColumn('memories', 'external_id', 'external_id TEXT');
ensureColumn('memories', 'protocol', 'protocol TEXT');
ensureColumn('kb_docs', 'xa_doc_id', 'xa_doc_id TEXT');
ensureColumn('action_packs', 'group_name', "group_name TEXT DEFAULT ''");
ensureColumn('action_packs', 'category', "category TEXT DEFAULT ''");
ensureColumn('action_packs', 'source_type', "source_type TEXT NOT NULL DEFAULT 'ubx'");
ensureColumn('action_packs', 'action_id', "action_id TEXT DEFAULT ''");
ensureColumn('action_packs', 'description', "description TEXT DEFAULT ''");
ensureColumn('action_packs', 'duration_ms', 'duration_ms INTEGER DEFAULT 0');
ensureColumn('action_packs', 'frames', 'frames INTEGER DEFAULT 0');
ensureColumn('action_packs', 'sort_order', 'sort_order INTEGER DEFAULT 0');
ensureColumn('action_packs', 'aliases', "aliases TEXT DEFAULT '[]'");
ensureColumn('personas', 'profile', "profile TEXT DEFAULT '{}'");
ensureColumn('personas', 'updated_at', 'updated_at INTEGER');
ensureColumn('personas', 'deleted', 'deleted INTEGER DEFAULT 0');
ensureColumn('expressions', 'duration_ms', 'duration_ms INTEGER DEFAULT 0');
ensureColumn('expressions', 'frames', 'frames INTEGER DEFAULT 0');
ensureColumn('orgs', 'code', 'code TEXT');
ensureColumn('orgs', 'type', "type TEXT NOT NULL DEFAULT 'service_station'");
ensureColumn('orgs', 'parent_id', 'parent_id INTEGER');
ensureColumn('orgs', 'level', 'level INTEGER NOT NULL DEFAULT 1');
ensureColumn('orgs', 'path', 'path TEXT');
ensureColumn('orgs', 'region', 'region TEXT');
ensureColumn('orgs', 'contact_name', 'contact_name TEXT');
ensureColumn('orgs', 'contact_phone', 'contact_phone TEXT');
ensureColumn('orgs', 'status', "status TEXT NOT NULL DEFAULT 'active'");
ensureColumn('orgs', 'sort_order', 'sort_order INTEGER NOT NULL DEFAULT 0');
ensureColumn('orgs', 'updated_at', 'updated_at INTEGER');
ensureColumn('devices', 'mac', 'mac TEXT');
ensureColumn('devices', 'owner_type', "owner_type TEXT NOT NULL DEFAULT 'none'");
ensureColumn('devices', 'owner_app_user_id', 'owner_app_user_id INTEGER');
ensureColumn('devices', 'advisor_user_id', 'advisor_user_id INTEGER');
ensureColumn('devices', 'activation_status', "activation_status TEXT NOT NULL DEFAULT 'inactive'");
ensureColumn('devices', 'activated_at', 'activated_at INTEGER');
ensureColumn('devices', 'asset_no', 'asset_no TEXT');
ensureColumn('devices', 'purchase_at', 'purchase_at INTEGER');
ensureColumn('devices', 'warranty_until', 'warranty_until INTEGER');
ensureColumn('devices', 'lost_at', 'lost_at INTEGER');
ensureColumn('devices', 'disabled_reason', 'disabled_reason TEXT');
ensureColumn('devices', 'updated_at', 'updated_at INTEGER');
ensureColumn('app_bind_codes', 'purpose', "purpose TEXT NOT NULL DEFAULT 'invite'");
ensureColumn('app_bind_codes', 'advisor_user_id', 'advisor_user_id INTEGER');
ensureColumn('scenes', 'category', "category TEXT DEFAULT 'service'");
ensureColumn('scenes', 'tags', "tags TEXT DEFAULT '[]'");
ensureColumn('scenes', 'package', "package TEXT DEFAULT '{}'");
ensureColumn('scenes', 'org_id', 'org_id INTEGER');
ensureColumn('scenes', 'version', 'version INTEGER NOT NULL DEFAULT 1');
ensureColumn('scenes', 'published_at', 'published_at INTEGER');
ensureColumn('scenes', 'published_by', 'published_by TEXT');
ensureColumn('scenes', 'updated_at', 'updated_at INTEGER');
ensureColumn('orchestrations', 'target_type', "target_type TEXT NOT NULL DEFAULT 'device'");
ensureColumn('orchestrations', 'target_config', "target_config TEXT DEFAULT '{}'");
ensureColumn('skills', 'category', "category TEXT DEFAULT ''");
ensureColumn('skills', 'group_name', "group_name TEXT DEFAULT ''");
ensureColumn('skills', 'tags', "tags TEXT DEFAULT '[]'");
ensureColumn('skills', 'risk_level', "risk_level TEXT NOT NULL DEFAULT 'low'");
ensureColumn('skills', 'examples', "examples TEXT DEFAULT '[]'");
ensureColumn('skills', 'sort_order', 'sort_order INTEGER NOT NULL DEFAULT 0');
ensureColumn('workflows', 'category', "category TEXT DEFAULT ''");
ensureColumn('workflows', 'tags', "tags TEXT DEFAULT '[]'");
ensureColumn('personas', 'realtime_voice', 'realtime_voice TEXT');
ensureColumn('personas', 'voice_profile_id', 'voice_profile_id INTEGER');
ensureColumn('performance_runs', 'group_key', 'group_key TEXT');
ensureColumn('performance_runs', 'trigger_source', "trigger_source TEXT DEFAULT 'manual'");
ensureColumn('performance_programs', 'source', "source TEXT NOT NULL DEFAULT 'seed'");
ensureColumn('performance_programs', 'version', 'version INTEGER NOT NULL DEFAULT 1');
ensureColumn('family_messages', 'parent_id', 'parent_id INTEGER');
ensureColumn('family_anniversaries', 'last_run_date', 'last_run_date TEXT');
ensureColumn('family_anniversaries', 'last_run_status', "last_run_status TEXT DEFAULT ''");

db.exec(`
CREATE INDEX IF NOT EXISTS idx_devices_org ON devices(org_id, deleted);
CREATE INDEX IF NOT EXISTS idx_leads_org_status ON leads(org_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_handoffs_device ON handoffs(device_id, created_at);
CREATE INDEX IF NOT EXISTS idx_reviews_status ON answer_reviews(status, created_at);
CREATE INDEX IF NOT EXISTS idx_calls_device ON call_records(device_id, created_at);
CREATE INDEX IF NOT EXISTS idx_calls_call_id ON call_records(call_id);
CREATE INDEX IF NOT EXISTS idx_telephony_agent_jobs_status ON telephony_agent_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_telephony_agent_jobs_claim ON telephony_agent_jobs(status, claimed_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_telephony_agent_jobs_call_action ON telephony_agent_jobs(call_id, action);
CREATE INDEX IF NOT EXISTS idx_call_contacts_device ON call_contacts(device_id, enabled);
CREATE INDEX IF NOT EXISTS idx_alerts_device_type ON alerts(device_id, type, created_at);
CREATE INDEX IF NOT EXISTS idx_leases_group ON speak_leases(group_name, expires_at);
CREATE INDEX IF NOT EXISTS idx_orch_status ON orchestrations(status, priority, category);
CREATE INDEX IF NOT EXISTS idx_orch_runs_time ON orchestration_runs(created_at);
CREATE INDEX IF NOT EXISTS idx_orch_versions ON orchestration_versions(orchestration_id, version);
CREATE INDEX IF NOT EXISTS idx_api_keys_status ON api_keys(status, created_at);
CREATE INDEX IF NOT EXISTS idx_api_usage_key ON api_key_usage(key_id, created_at);
CREATE INDEX IF NOT EXISTS idx_expressions_cat ON expressions(category, status, sort_order);
CREATE INDEX IF NOT EXISTS idx_audio_cat ON audio_assets(category, status, sort_order);
CREATE UNIQUE INDEX IF NOT EXISTS idx_turns_external ON turns(external_key) WHERE external_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_mem_external ON memories(external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_app_sessions_exp ON app_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_app_members_device ON app_device_members(device_id, relation);
CREATE INDEX IF NOT EXISTS idx_app_members_user ON app_device_members(user_id);
CREATE INDEX IF NOT EXISTS idx_app_codes_device ON app_bind_codes(device_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_perf_programs ON performance_programs(status, sort_order);
CREATE INDEX IF NOT EXISTS idx_perf_runs_device ON performance_runs(device_id, started_at);
CREATE INDEX IF NOT EXISTS idx_perf_downloads_device ON performance_downloads(device_id, app_user_id);
CREATE INDEX IF NOT EXISTS idx_perf_sched_device ON performance_schedules(device_id, enabled, time_of_day);
CREATE INDEX IF NOT EXISTS idx_tickets_device_status ON service_tickets(device_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_family_msgs_device ON family_messages(device_id, created_at);
CREATE INDEX IF NOT EXISTS idx_appointments_org_date ON service_appointments(org_id, date, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_code ON service_appointments(code);
CREATE INDEX IF NOT EXISTS idx_anniversaries_device ON family_anniversaries(device_id, month, day);
CREATE INDEX IF NOT EXISTS idx_reviews_device ON service_reviews(device_id, created_at);
CREATE INDEX IF NOT EXISTS idx_app_events_user ON app_events(app_user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_perf_group_key ON performance_group_runs(group_key);
CREATE INDEX IF NOT EXISTS idx_orgs_parent ON orgs(parent_id, status);
CREATE INDEX IF NOT EXISTS idx_devices_owner ON devices(owner_type, owner_app_user_id, deleted);
CREATE INDEX IF NOT EXISTS idx_device_groups_org ON device_groups(org_id, status);
CREATE INDEX IF NOT EXISTS idx_group_members_device ON device_group_members(device_id);
CREATE INDEX IF NOT EXISTS idx_lifecycle_device ON device_lifecycle(device_id, created_at);
CREATE INDEX IF NOT EXISTS idx_scenes_category ON scenes(category, status);
CREATE INDEX IF NOT EXISTS idx_skills_category ON skills(category, enabled, sort_order);
CREATE INDEX IF NOT EXISTS idx_content_categories ON content_categories(scope, status, sort_order);
CREATE INDEX IF NOT EXISTS idx_voice_profiles ON voice_profiles(deleted, created_at);
CREATE INDEX IF NOT EXISTS idx_catalog_kind ON catalog_items(kind, source, external_id);
`);

function refreshOrgTree() {
  const rows = all('SELECT id, parent_id, code, level, path FROM orgs');
  const byId = new Map(rows.map((r) => [r.id, r]));
  const memo = new Map();
  function walk(id, seen) {
    if (memo.has(id)) return memo.get(id);
    const row = byId.get(id);
    if (!row) return { level: 1, path: `/${id}/` };
    if (seen.has(id)) return { level: 1, path: `/${id}/` };
    seen.add(id);
    const parent = row.parent_id && byId.get(row.parent_id);
    const base = parent ? walk(parent.id, seen) : { level: 0, path: '/' };
    const out = { level: base.level + 1, path: `${base.path}${id}/` };
    memo.set(id, out);
    return out;
  }
  for (const row of rows) {
    const tree = walk(row.id, new Set());
    const code = row.code || `ORG-${row.id}`;
    if (row.code !== code || row.level !== tree.level || row.path !== tree.path) {
      run('UPDATE orgs SET code=?, level=?, path=? WHERE id=?', code, tree.level, tree.path, row.id);
    }
  }
}

function migrateOrgAndDevice() {
  refreshOrgTree();
  run("UPDATE orgs SET type='service_station' WHERE type IS NULL OR type=''");
  try {
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_orgs_code ON orgs(code) WHERE code IS NOT NULL AND code <> ''");
  } catch { /* duplicate legacy codes will be repaired on next edit */ }
  run("UPDATE devices SET mac = NULL WHERE mac = ''");
  try {
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_mac ON devices(mac) WHERE mac IS NOT NULL AND mac <> ''");
  } catch { /* keep running; duplicate MAC should be fixed by operator */ }
  if (!get("SELECT value FROM settings WHERE key = 'mig:device_activation_v1'")) {
    run("UPDATE devices SET activation_status='active', activated_at=COALESCE(activated_at, created_at, ?) WHERE activation_status='inactive'", now());
    run("UPDATE devices SET owner_type=CASE WHEN org_id IS NULL THEN 'none' ELSE 'org' END WHERE owner_type='none'");
    run("UPDATE app_bind_codes SET purpose='invite' WHERE purpose IS NULL OR purpose=''");
    run("INSERT INTO settings (key, value) VALUES ('mig:device_activation_v1', '1') ON CONFLICT(key) DO UPDATE SET value='1'");
  }
  run("UPDATE scenes SET category='service' WHERE category IS NULL OR category=''");
  run("UPDATE scenes SET version=1 WHERE version IS NULL OR version=0");
  run("UPDATE scenes SET published_at=COALESCE(published_at, created_at) WHERE status='active' AND published_at IS NULL");
  for (const s of all('SELECT * FROM scenes')) {
    const pkg = parseJson(s.package, {});
    if (!pkg || !Object.keys(pkg).length) {
      const next = {
        personaId: null, skillCodes: [], orchestrationCodes: [], deviceGroupType: '',
        checklist: [], highRisk: false, source: 'legacy',
      };
      run('UPDATE scenes SET package=? WHERE id=?', toJson(next), s.id);
    }
  }
  const legacy = all("SELECT DISTINCT org_id, group_name FROM devices WHERE deleted=0 AND group_name IS NOT NULL AND group_name <> ''");
  for (const item of legacy) {
    let group = get('SELECT * FROM device_groups WHERE org_id IS ? AND name = ?', item.org_id, item.group_name);
    if (!group) {
      const r = run('INSERT INTO device_groups (code, name, org_id, type, description, status, created_at) VALUES (?,?,?,?,?,?,?)',
        `GRP-${item.org_id || 0}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        item.group_name, item.org_id || null, 'station', '由历史设备分组迁移', 'active', now());
      group = { id: Number(r.lastInsertRowid), org_id: item.org_id || null };
    }
    run(`INSERT OR IGNORE INTO device_group_members (group_id, device_id, role, sort_order, created_at)
      SELECT ?, id, 'member', 0, ? FROM devices WHERE deleted=0 AND org_id IS ? AND group_name = ?`,
    group.id, now(), item.org_id, item.group_name);
  }
}
migrateOrgAndDevice();
db.exec('UPDATE leads SET org_id = (SELECT org_id FROM devices WHERE devices.id = leads.device_id) WHERE org_id IS NULL AND device_id IS NOT NULL');

function all(sql, ...args) {
  return db.prepare(sql).all(...args);
}
function get(sql, ...args) {
  return db.prepare(sql).get(...args);
}
function run(sql, ...args) {
  return db.prepare(sql).run(...args);
}

const DEMO_KB = {
  title: '示例资料：退役军人优待证申领指南',
  source_dept: '示例·请替换为正式文件',
  publish_date: '2026-12-01',
  region: '河南省信阳市',
  expires_at: '2027-12-31',
  category: '政策口径',
  tags: JSON.stringify(['示例', '优待证']),
  body: [
    '【示例资料，仅用于验证知识库链路，不代表正式政策口径，请替换为退役军人事务部门发布的正式文件。】',
    '优待证申领一般由申请人向户籍地或常住地乡镇（街道）退役军人服务站提出，携带身份证、户口簿、退役证件等材料。',
    '受理后由县级退役军人事务部门审核、逐级上报制证；具体材料清单、办理时限以当地退役军人事务部门最新通知为准。',
    '如材料不齐，服务站应一次性告知需要补齐的材料，避免群众多次跑动。',
  ].join('\n'),
};

function seed() {
  let org = get('SELECT * FROM orgs LIMIT 1');
  if (!org) {
    const r = run('INSERT INTO orgs (name, created_at) VALUES (?, ?)', config.get().org.name, now());
    org = { id: Number(r.lastInsertRowid) };
  }
  if (!get('SELECT id FROM service_windows LIMIT 1')) {
    run('INSERT INTO service_windows (org_id, name, service_types, enabled, created_at) VALUES (?,?,?,?,?)',
      org.id, '1号窗口', toJson(['policy', 'benefit']), 1, now());
    run('INSERT INTO service_windows (org_id, name, service_types, enabled, created_at) VALUES (?,?,?,?,?)',
      org.id, '2号窗口', toJson(['job', 'other']), 1, now());
    run('INSERT INTO service_windows (org_id, name, service_types, enabled, created_at) VALUES (?,?,?,?,?)',
      org.id, '3号综合窗口', toJson([]), 1, now());
  }
  if (!get('SELECT id FROM users LIMIT 1')) {
    const admin = config.get().admin;
    run(
      'INSERT INTO users (username, password, display_name, role, org_id, status, must_change, created_at) VALUES (?,?,?,?,?,?,?,?)',
      admin.username, hashPassword(admin.password), '超级管理员', 'super_admin', org.id, 'active', 1, now()
    );
  }
  if (!get('SELECT id FROM scenes LIMIT 1')) {
    const scenes = [
      {
        code: 'station_hall', name: '服务站大厅',
        description: '面向来访退役军人，强调政策咨询、接待引导、紧急转人工。',
        flags: { knowledge: true, action: true, voice_call: false, photo: false, proactive_vision: false },
        vision: { cooldownMin: 10, nightOff: true, greet: true },
      },
      {
        code: 'home_companion', name: '家庭陪伴',
        description: '居家陪伴与提醒，弱化政策检索，保留情感关怀与家属联络。',
        flags: { knowledge: true, action: true, voice_call: false, photo: false, proactive_vision: true },
        vision: { cooldownMin: 30, nightOff: true, greet: true },
      },
    ];
    for (const s of scenes) {
      run('INSERT INTO scenes (code, name, description, feature_flags, vision, status, created_at) VALUES (?,?,?,?,?,?,?)',
        s.code, s.name, s.description, toJson(s.flags), toJson(s.vision), 'active', now());
    }
  }
  if (!get('SELECT id FROM personas LIMIT 1')) {
    const hall = get("SELECT id FROM scenes WHERE code = 'station_hall'");
    const home = get("SELECT id FROM scenes WHERE code = 'home_companion'");
    const rows = [
      {
        name: '老班长（严谨）', scene_id: hall ? hall.id : null,
        prompt: '你是退役军人服务站的“老班长”，语气沉稳、简洁、可靠。回答政策问题必须依据知识库，给出办理路径与所需材料；不确定时明确说“我帮您转服务站同事确认”，不得编造。',
        voice: 'longanhuan_v3.1', rate: 1.0, volume: 0.6,
        greeting: '老班长您好，今天想咨询点啥？',
        bindings: { salute: 'cer_salute', nod: 'nod' },
      },
      {
        name: '卫生员（温和）', scene_id: home ? home.id : null,
        prompt: '你是“卫生员”，语气温和、慢一点、像家人一样。关注老人身体与情绪，提醒按时吃药、注意保暖；涉及紧急情况先建议拨打 120 并联系家属，不做医疗诊断。',
        voice: 'longanlingxin_v3.1', rate: 0.95, volume: 0.6,
        greeting: '老班长，今天身体感觉怎么样？',
        bindings: { care: 'cer_clap' },
      },
    ];
    for (const p of rows) {
      run('INSERT INTO personas (name, scene_id, system_prompt, tts_voice, speech_rate, volume, greeting, action_bindings, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        p.name, p.scene_id, p.prompt, p.voice, p.rate, p.volume, p.greeting, toJson(p.bindings), 'active', now());
    }
  }
  if (!get('SELECT id FROM kb_docs LIMIT 1')) {
    const k = DEMO_KB;
    run('INSERT INTO kb_docs (title, body, source_dept, publish_date, region, expires_at, category, tags, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      k.title, k.body, k.source_dept, k.publish_date, k.region, k.expires_at, k.category, k.tags, 'published', 'seed', now(), now());
  }
  if (!get('SELECT id FROM skills LIMIT 1')) {
    run('INSERT INTO skills (code, name, type, description, input_schema, config, expose, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'service_hours', '服务站工作时间', 'builtin', '查询服务站工作时间与地址，回答服务时间类问题。',
      toJson({ type: 'object', properties: {} }),
      toJson({ text: '服务站工作日 9:00-17:00 受理优待证等业务，周末需提前预约。地址：信阳市浉河区退役军人服务站一楼服务大厅。', address: '信阳市浉河区退役军人服务站一楼服务大厅' }),
      1, 1, now(), now());
    run('INSERT INTO skills (code, name, type, description, input_schema, config, expose, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'handoff_staff', '转人工登记', 'builtin', '当用户要求人工协助或问题无法回答时，登记转人工工单。',
      toJson({ type: 'object', properties: { reason: { type: 'string', description: '转人工原因' } } }),
      toJson({}), 1, 1, now(), now());
    run('INSERT INTO skills (code, name, type, description, input_schema, config, expose, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'create_lead', '登记意向线索', 'builtin', '当用户表达明确的服务意向或留下联系方式时，登记一条 CRM 线索；电话仅在用户明确同意时记录。',
      toJson({
        type: 'object',
        properties: {
          name: { type: 'string', description: '称呼' },
          phone: { type: 'string', description: '联系电话（需用户同意）' },
          topic: { type: 'string', description: '意向主题' },
          intent: { type: 'string', description: '意向等级：high/medium/low' },
          consented: { type: 'boolean', description: '用户是否明确同意记录电话' },
        },
      }),
      toJson({}), 1, 1, now(), now());
  }
  if (!get("SELECT id FROM skills WHERE code = 'create_lead'")) {
    run('INSERT INTO skills (code, name, type, description, input_schema, config, expose, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'create_lead', '登记意向线索', 'builtin', '当用户表达明确的服务意向或留下联系方式时，登记一条 CRM 线索；电话仅在用户明确同意时记录。',
      toJson({
        type: 'object',
        properties: {
          name: { type: 'string', description: '称呼' },
          phone: { type: 'string', description: '联系电话（需用户同意）' },
          topic: { type: 'string', description: '意向主题' },
          intent: { type: 'string', description: '意向等级：high/medium/low' },
          consented: { type: 'boolean', description: '用户是否明确同意记录电话' },
        },
      }),
      toJson({}), 1, 1, now(), now());
  }
  if (!get('SELECT id FROM workflows LIMIT 1')) {
    run('INSERT INTO workflows (code, name, trigger_keywords, steps, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
      'handoff_flow', '转人工接待流', toJson(['转人工']),
      toJson([
        { type: 'skill', code: 'handoff_staff', args: { reason: '用户要求转人工' } },
        { type: 'reply', template: '已为您登记转人工，工单号 {{steps.0.ticket}}。服务站同事会尽快联系您。' },
      ]), 1, now(), now());
    run('INSERT INTO workflows (code, name, trigger_keywords, steps, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
      'hours_flow', '服务时间直达', toJson(['上班', '几点']),
      toJson([
        { type: 'skill', code: 'service_hours', args: {} },
        { type: 'reply', template: '{{steps.0.text}}' },
      ]), 1, now(), now());
  }
  for (const robot of config.get().robots) {
    let d = get('SELECT * FROM devices WHERE sn = ?', robot.sn);
    if (!d) {
      const r = run(`INSERT INTO devices (sn, name, model, ip, sdk_port, org_id, owner_type, activation_status, activated_at, group_name, capability, notes, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        robot.sn, robot.name || robot.sn, 'Alpha Mini', robot.ip || '', robot.sdkPort || 8800, org.id, 'org', 'active', now(), '大厅',
        toJson({ servos: 14, camera: true, face: true, sdk: true, shell: true, calls4g: true, touch: false }),
        '由初始配置导入', now());
      d = { id: Number(r.lastInsertRowid), sn: robot.sn };
      run('INSERT OR IGNORE INTO device_state (device_id, updated_at) VALUES (?, ?)', d.id, now());
    }
    run('INSERT OR IGNORE INTO call_rules (device_id, emergency_contacts, whitelist, blacklist, auto_answer, silence_minutes, silence_enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      d.id, '[]', '[]', '[]', 1, 0, 0, now(), now());
    if (!get('SELECT id FROM bindings WHERE device_id = ?', d.id)) {
      const persona = get("SELECT p.id, p.scene_id FROM personas p JOIN scenes s ON s.code = 'station_hall' WHERE p.name LIKE '老班长%'");
      if (persona) {
        run('INSERT INTO bindings (device_id, scene_id, persona_id, version, published_by, published_at) VALUES (?,?,?,?,?,?)',
          d.id, persona.scene_id, persona.id, 1, 'seed', now());
      }
    }
    const b = get('SELECT * FROM bindings WHERE device_id = ? ORDER BY version DESC LIMIT 1', d.id);
    if (b && !get('SELECT id FROM config_versions WHERE device_id = ?', d.id)) {
      run('INSERT INTO config_versions (device_id, version, snapshot, status, created_by, created_at) VALUES (?,?,?,?,?,?)',
        d.id, b.version, toJson({ sceneId: b.scene_id, personaId: b.persona_id }), 'published', 'seed', b.published_at || now());
    }
  }
}

seed();
migrateOrgAndDevice();

function audit({ actorId, actorName, action, target, detail, ip, ua, appUserId }) {
  try {
    run('INSERT INTO audit_logs (actor_id, actor_name, action, target, detail, ip, ua, ts, app_user_id) VALUES (?,?,?,?,?,?,?,?,?)',
      actorId || null, actorName || 'system', action, target || '', toJson(detail || {}), ip || '', ua || '', now(), appUserId || null);
  } catch { /* audit must never break the request */ }
}

function kvGet(key, fallback) {
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  return row ? parseJson(row.value, fallback) : fallback;
}

function kvSet(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, toJson(value));
}

try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_app_users_login_name ON app_users(login_name) WHERE login_name IS NOT NULL"); } catch { /* ignore */ }
try { db.exec('CREATE INDEX IF NOT EXISTS idx_audit_app_user ON audit_logs(app_user_id, ts)'); } catch { /* ignore */ }

function migrateV25() {
  const current = Number(kvGet('schemaVersion', 0)) || 0;
  if (current >= 25) return;
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const file = path.join(BACKUP_DIR, `pre-v25-${Date.now()}.db`);
    fs.copyFileSync(DB_PATH, file);
    console.log(`schema v25 迁移前备份：${file}`);
  } catch (e) {
    throw new Error(`schema v25 备份失败，迁移中止：${e.message}`);
  }
  db.exec(`
CREATE TABLE IF NOT EXISTS job_definitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'receptionist',
  description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  current_version INTEGER NOT NULL DEFAULT 1,
  config_json TEXT DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS job_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  manifest_json TEXT DEFAULT '{}',
  prompt TEXT DEFAULT '',
  tools_json TEXT DEFAULT '[]',
  guards_json TEXT DEFAULT '{}',
  changelog TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  published_at INTEGER,
  UNIQUE(job_id, version)
);
CREATE TABLE IF NOT EXISTS job_tools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'backend',
  description TEXT DEFAULT '',
  input_schema TEXT DEFAULT '{}',
  output_schema TEXT DEFAULT '{}',
  risk_level TEXT NOT NULL DEFAULT 'low',
  requires_approval INTEGER NOT NULL DEFAULT 0,
  timeout_ms INTEGER NOT NULL DEFAULT 15000,
  idempotent INTEGER NOT NULL DEFAULT 1,
  endpoint TEXT DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS job_sessions (
  id TEXT PRIMARY KEY,
  job_id INTEGER NOT NULL,
  job_version INTEGER NOT NULL DEFAULT 1,
  device_id INTEGER NOT NULL,
  app_user_id INTEGER,
  status TEXT NOT NULL DEFAULT 'created',
  goal TEXT DEFAULT '',
  params_json TEXT DEFAULT '{}',
  context_json TEXT DEFAULT '{}',
  plan_json TEXT DEFAULT '{}',
  started_at INTEGER,
  ended_at INTEGER,
  last_heartbeat_at INTEGER,
  resume_count INTEGER NOT NULL DEFAULT 0,
  error TEXT DEFAULT '',
  parent_session_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_job_sessions_device_status ON job_sessions(device_id, status);
CREATE INDEX IF NOT EXISTS idx_job_sessions_started ON job_sessions(started_at);
CREATE TABLE IF NOT EXISTS job_steps (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'act',
  title TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  input_json TEXT DEFAULT '{}',
  output_json TEXT DEFAULT '{}',
  error TEXT DEFAULT '',
  started_at INTEGER,
  ended_at INTEGER,
  retry_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE(session_id, seq)
);
CREATE TABLE IF NOT EXISTS job_tool_calls (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  step_id TEXT,
  tool TEXT NOT NULL,
  args_json TEXT DEFAULT '{}',
  result_json TEXT DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  risk_level TEXT NOT NULL DEFAULT 'low',
  approval_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  latency_ms INTEGER,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_job_tool_calls_session ON job_tool_calls(session_id, created_at);
CREATE TABLE IF NOT EXISTS job_observations (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  step_id TEXT,
  source TEXT NOT NULL DEFAULT 'robot',
  kind TEXT NOT NULL DEFAULT 'status',
  payload_json TEXT DEFAULT '{}',
  media_url TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_observations_session ON job_observations(session_id, created_at);
CREATE TABLE IF NOT EXISTS job_approvals (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  step_id TEXT,
  tool_call_id TEXT,
  risk_level TEXT NOT NULL DEFAULT 'high',
  title TEXT DEFAULT '',
  detail TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  requested_at INTEGER NOT NULL,
  expires_at INTEGER,
  decided_at INTEGER,
  decided_by TEXT,
  decision_note TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_job_approvals_status ON job_approvals(status, requested_at);
CREATE TABLE IF NOT EXISTS job_artifacts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  step_id TEXT,
  kind TEXT NOT NULL DEFAULT 'json',
  url TEXT DEFAULT '',
  meta_json TEXT DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT 'status',
  payload_json TEXT DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_events_session_seq ON job_events(session_id, seq);
CREATE TABLE IF NOT EXISTS job_zones (
  id TEXT PRIMARY KEY,
  device_id INTEGER,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'station',
  polygon_json TEXT DEFAULT '{}',
  config_json TEXT DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS job_waypoints (
  id TEXT PRIMARY KEY,
  zone_id TEXT,
  name TEXT NOT NULL,
  order_no INTEGER NOT NULL DEFAULT 0,
  x REAL DEFAULT 0,
  y REAL DEFAULT 0,
  heading REAL DEFAULT 0,
  marker TEXT DEFAULT '',
  meta_json TEXT DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS job_shifts (
  id TEXT PRIMARY KEY,
  job_id INTEGER NOT NULL,
  device_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  cron TEXT DEFAULT '',
  timezone TEXT DEFAULT 'Asia/Shanghai',
  enabled INTEGER NOT NULL DEFAULT 0,
  params_json TEXT DEFAULT '{}',
  last_run_at INTEGER,
  next_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS vision_models (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  version TEXT DEFAULT '',
  classes_json TEXT DEFAULT '[]',
  endpoint TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL
);
`);
  kvSet('schemaVersion', 25);
  console.log('schema v25 迁移完成：job_* + vision_models');
}
migrateV25();

try { if ((Number(kvGet('schemaVersion', 0)) || 0) < 25) kvSet('schemaVersion', 25); } catch { /* ignore */ }

try {
  db.exec(`
CREATE TABLE IF NOT EXISTS job_blocked_dates (
  date TEXT PRIMARY KEY,
  name TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS job_event_triggers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  event_code TEXT NOT NULL,
  job_id INTEGER NOT NULL,
  device_id INTEGER,
  params_json TEXT DEFAULT '{}',
  cooldown_ms INTEGER NOT NULL DEFAULT 60000,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_triggered_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_event_triggers_code ON job_event_triggers(event_code, enabled);
CREATE TABLE IF NOT EXISTS job_shift_rotations (
  shift_id TEXT PRIMARY KEY,
  job_codes_json TEXT DEFAULT '[]',
  mode TEXT NOT NULL DEFAULT 'sequence',
  position INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
`);
} catch (e) {
  console.log(`调度器表初始化跳过：${e.message}`);
}

try {
  const visionCols = db.prepare('PRAGMA table_info(vision_models)').all().map((c) => c.name);
  const addVisionCols = [
    ['model_path', "TEXT DEFAULT ''"],
    ['classes_file', "TEXT DEFAULT ''"],
    ['updated_at', 'INTEGER'],
  ];
  for (const [col, ddl] of addVisionCols) {
    if (!visionCols.includes(col)) db.exec(`ALTER TABLE vision_models ADD COLUMN ${col} ${ddl}`);
  }
} catch (e) {
  console.log(`vision_models 列初始化跳过：${e.message}`);
}

try {
  db.exec(`
CREATE TABLE IF NOT EXISTS skill_catalog (
  skill_key TEXT PRIMARY KEY,
  version TEXT NOT NULL DEFAULT '1.0.0',
  category TEXT DEFAULT '',
  icon TEXT DEFAULT '',
  changelog TEXT DEFAULT '',
  compatibility TEXT DEFAULT '',
  source TEXT NOT NULL DEFAULT 'builtin',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS skill_installs (
  device_id INTEGER NOT NULL,
  skill_key TEXT NOT NULL,
  installed INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, skill_key)
);
CREATE INDEX IF NOT EXISTS idx_skill_installs_skill ON skill_installs(skill_key, installed, enabled);
CREATE TABLE IF NOT EXISTS skill_ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_key TEXT NOT NULL,
  device_id INTEGER NOT NULL,
  app_user_id INTEGER NOT NULL,
  rating INTEGER NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  hidden INTEGER NOT NULL DEFAULT 0,
  moderated_at INTEGER NOT NULL DEFAULT 0,
  moderated_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (skill_key, device_id, app_user_id)
);
CREATE INDEX IF NOT EXISTS idx_skill_ratings_skill ON skill_ratings(skill_key, device_id);
CREATE TABLE IF NOT EXISTS skill_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_key TEXT NOT NULL,
  version TEXT NOT NULL,
  changelog TEXT NOT NULL DEFAULT '',
  compatibility TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  snapshot_json TEXT NOT NULL DEFAULT '{}',
  action TEXT NOT NULL DEFAULT 'update',
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_skill_versions_skill ON skill_versions(skill_key, version);
`);
} catch (e) {
  console.log(`技能市场表初始化跳过：${e.message}`);
}

try {
  const ratingCols = db.prepare('PRAGMA table_info(skill_ratings)').all().map((c) => c.name);
  const addRatingCols = [
    ['hidden', 'INTEGER NOT NULL DEFAULT 0'],
    ['moderated_at', 'INTEGER NOT NULL DEFAULT 0'],
    ['moderated_by', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [col, ddl] of addRatingCols) {
    if (!ratingCols.includes(col)) db.exec(`ALTER TABLE skill_ratings ADD COLUMN ${col} ${ddl}`);
  }
} catch (e) {
  console.log(`skill_ratings 列初始化跳过：${e.message}`);
}

function migrateV26() {
  const current = Number(kvGet('schemaVersion', 0)) || 0;
  try {
    db.exec(`
CREATE TABLE IF NOT EXISTS emergency_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL,
  org_id INTEGER,
  trigger TEXT NOT NULL DEFAULT 'fall',
  mode TEXT NOT NULL DEFAULT 'ai',
  status TEXT NOT NULL DEFAULT 'detected',
  contact_name TEXT DEFAULT '',
  contact_number TEXT DEFAULT '',
  contact_priority INTEGER NOT NULL DEFAULT 0,
  call_id TEXT DEFAULT '',
  call_record_id INTEGER,
  alert_id INTEGER,
  family_message_id INTEGER,
  attempt INTEGER NOT NULL DEFAULT 0,
  contacts_tried TEXT DEFAULT '[]',
  duration_sec INTEGER NOT NULL DEFAULT 0,
  summary TEXT DEFAULT '',
  reason TEXT DEFAULT '',
  detail_json TEXT DEFAULT '{}',
  ai_spoken INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_emergency_calls_device ON emergency_calls(device_id, created_at);
CREATE INDEX IF NOT EXISTS idx_emergency_calls_alert ON emergency_calls(alert_id);
CREATE TABLE IF NOT EXISTS app_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_user_id INTEGER NOT NULL,
  device_id INTEGER,
  org_id INTEGER,
  type TEXT NOT NULL DEFAULT 'emergency_call',
  title TEXT NOT NULL DEFAULT '',
  body TEXT DEFAULT '',
  payload TEXT DEFAULT '{}',
  related_type TEXT DEFAULT '',
  related_id INTEGER,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_notifications_user ON app_notifications(app_user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_app_notifications_related ON app_notifications(type, related_id);
`);
  } catch (e) {
    console.log(`schema v26 表初始化跳过：${e.message}`);
  }
  if (current < 26) {
    try { kvSet('schemaVersion', 26); } catch { /* ignore */ }
    console.log('schema v26 迁移完成：call_records 扩展 + emergency_calls + app_notifications');
  }
}
migrateV26();

function migrateV27() {
  const current = Number(kvGet('schemaVersion', 0)) || 0;
  try {
    db.exec(`
CREATE TABLE IF NOT EXISTS device_wifi_state (
  device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  ssid TEXT DEFAULT '',
  ip TEXT DEFAULT '',
  connected INTEGER NOT NULL DEFAULT 0,
  rssi INTEGER,
  link_speed INTEGER,
  frequency INTEGER,
  source TEXT DEFAULT '',
  reported_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`);
  } catch (e) {
    console.log(`schema v27 表初始化跳过：${e.message}`);
  }
  if (current < 27) {
    try { kvSet('schemaVersion', 27); } catch { /* ignore */ }
    console.log('schema v27 迁移完成：device_wifi_state（不存密码）');
  }
}
migrateV27();

module.exports = {
  db, all, get, run, audit, kvGet, kvSet, parseJson, toJson, DB_PATH,
  refreshOrgTree,
};
