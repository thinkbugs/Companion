'use strict';

const db = require('./db');
const config = require('./config');
const hubConfig = require('../hub/config');
const apiKeys = require('./api-keys');
const hub = require('./hub-client');
const catalog = require('./catalog');
const orchestration = require('./orchestration-engine');
const releases = require('./releases');
const { now, parseJson, toJson } = require('./util');

const PROTOCOL = '2024-11-05';

const DEFAULTS = [
  {
    name: 'device.status', description: '读取机器人/设备的在线、电量、SDK/伴侣状态',
    scopes: ['devices:read'], input: { type: 'object', properties: { sn: { type: 'string', description: '设备 SN，留空返回全部' } } },
  },
  {
    name: 'device.command', description: '下发播报、动作、表情或停止指令',
    scopes: ['devices:command'], input: {
      type: 'object', properties: {
        sn: { type: 'string' }, type: { type: 'string', enum: ['say', 'action', 'expression', 'behavior', 'stop'] },
        payload: { type: 'object', description: '如 {"text":"你好"} 或 {"name":"011"}' },
      }, required: ['sn', 'type'],
    },
  },
  {
    name: 'skill.run', description: '执行一个工作技能（迎宾、政策检索、材料清单、工单等）',
    scopes: ['orchestrations:invoke', 'devices:command'], input: {
      type: 'object', properties: {
        code: { type: 'string' }, args: { type: 'object' }, sn: { type: 'string' }, input: { type: 'string' },
      }, required: ['code'],
    },
  },
  {
    name: 'kb.search', description: '检索已发布政策资料',
    scopes: ['devices:read', 'orchestrations:invoke'], input: {
      type: 'object', properties: { q: { type: 'string' }, topK: { type: 'number' } }, required: ['q'],
    },
  },
  {
    name: 'orchestration.run', description: '按编码运行一个已发布的能力编排',
    scopes: ['orchestrations:invoke'], input: {
      type: 'object', properties: {
        code: { type: 'string' }, sn: { type: 'string' }, deviceId: { type: 'number' },
        dryRun: { type: 'boolean' }, event: { type: 'object' },
      }, required: ['code'],
    },
  },
  {
    name: 'catalog.list', description: '查询合并后的动作/行为/表情目录',
    scopes: ['devices:read'], input: {
      type: 'object', properties: {
        kind: { type: 'string', enum: ['action', 'behavior', 'expression'] },
        q: { type: 'string' }, page: { type: 'number' }, pageSize: { type: 'number' },
      },
    },
  },
  {
    name: 'release.status', description: '查询 Companion 发布版本与灰度状态',
    scopes: ['devices:read'], input: { type: 'object', properties: {} },
  },
];

function seedDefaults() {
  let created = 0;
  for (const t of DEFAULTS) {
    const exists = db.get('SELECT id FROM mcp_tools WHERE name = ?', t.name);
    if (exists) {
      db.run('UPDATE mcp_tools SET description=?, scopes=?, input_schema=?, updated_at=? WHERE id=?',
        t.description, toJson(t.scopes), toJson(t.input), now(), exists.id);
    } else {
      db.run('INSERT INTO mcp_tools (name, description, kind, scopes, input_schema, config, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
        t.name, t.description, 'builtin', toJson(t.scopes), toJson(t.input), '{}', 1, now(), now());
      created += 1;
    }
  }
  return { ok: true, created, total: DEFAULTS.length };
}

function dto(r) {
  return {
    id: r.id, name: r.name, description: r.description || '', kind: r.kind,
    scopes: parseJson(r.scopes, []), inputSchema: parseJson(r.input_schema, {}),
    config: parseJson(r.config, {}), enabled: !!r.enabled, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function list() {
  seedDefaults();
  return db.all('SELECT * FROM mcp_tools ORDER BY id').map(dto);
}

function createTool(input) {
  const name = String(input.name || '').trim();
  if (!/^[a-zA-Z0-9_.-]{2,64}$/.test(name)) throw new Error('工具名需为 2-64 位字母数字点线');
  if (db.get('SELECT id FROM mcp_tools WHERE name = ?', name)) throw new Error('工具名已存在');
  const kind = input.kind === 'http' ? 'http' : 'builtin';
  if (kind === 'http') {
    const url = String((input.config && input.config.url) || '');
    if (!/^https?:\/\//.test(url)) throw new Error('HTTP 工具必须配置 http(s) url');
  }
  const r = db.run('INSERT INTO mcp_tools (name, description, kind, scopes, input_schema, config, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    name, String(input.description || '').slice(0, 500), kind, toJson(input.scopes || ['devices:read']),
    toJson(input.inputSchema || { type: 'object', properties: {} }), toJson(input.config || {}), 1, now(), now());
  return dto(db.get('SELECT * FROM mcp_tools WHERE id = ?', Number(r.lastInsertRowid)));
}

function updateTool(id, patch) {
  const r = db.get('SELECT * FROM mcp_tools WHERE id = ?', Number(id));
  if (!r) throw new Error('工具不存在');
  db.run('UPDATE mcp_tools SET description=?, scopes=?, input_schema=?, config=?, enabled=?, updated_at=? WHERE id=?',
    patch.description !== undefined ? String(patch.description) : r.description,
    patch.scopes !== undefined ? toJson(patch.scopes) : r.scopes,
    patch.inputSchema !== undefined ? toJson(patch.inputSchema) : r.input_schema,
    patch.config !== undefined ? toJson(patch.config) : r.config,
    patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : r.enabled,
    now(), r.id);
  return dto(db.get('SELECT * FROM mcp_tools WHERE id = ?', r.id));
}

function hasScope(key, scopes) {
  if (!key) return false;
  if ((key.scopes || []).includes('*')) return true;
  return scopes.length === 0 || scopes.some((s) => key.scopes.includes(s));
}

function deviceBySn(sn) {
  return db.get('SELECT * FROM devices WHERE sn = ? AND deleted = 0', String(sn || ''));
}

async function callBuiltin(name, args, key) {
  if (name === 'device.status') {
    const r = await hub.request('/devices', { timeout: 15000 });
    if (!r.ok) throw new Error((r.data && r.data.error) || 'Hub 不可用');
    const list = (r.data.devices || []).filter((d) => !args.sn || d.sn === args.sn);
    return { devices: list.map((d) => ({ sn: d.sn, name: d.name, online: d.online, battery: d.battery, charging: d.charging, companionOnline: d.companionOnline, sdkOnline: d.sdkOnline, statusText: d.statusText })) };
  }
  if (name === 'device.command') {
    const d = deviceBySn(args.sn);
    if (!d) throw new Error('设备不存在');
    if (!apiKeys.canAccessDevice(key, d)) throw new Error('密钥无权访问该设备');
    const r = await hub.command(d.sn, args.type, args.payload || {});
    return { ok: r.ok && (!r.data || r.data.ok !== false), channel: r.via || 'hub', result: r.data || r };
  }
  if (name === 'skill.run') {
    if (args.sn) {
      const d = deviceBySn(args.sn);
      if (!d || !apiKeys.canAccessDevice(key, d)) throw new Error('设备不存在或未授权');
    }
    const r = await hub.request('/skill/run', {
      method: 'POST', timeout: 30000,
      body: { code: args.code, args: args.args || {}, deviceSn: args.sn || '', input: args.input || '' },
    });
    return r.ok ? (r.data || {}) : { ok: false, error: (r.data && r.data.error) || '技能失败' };
  }
  if (name === 'kb.search') {
    const r = await hub.request('/kb/search', { method: 'POST', timeout: 20000, body: { q: args.q, topK: Number(args.topK) || 3 } });
    if (!r.ok) throw new Error((r.data && r.data.error) || '检索失败');
    return r.data;
  }
  if (name === 'orchestration.run') {
    const orch = orchestration.getByCode(args.code);
    if (!orch) throw new Error('编排不存在');
    if (orch.status !== 'published') throw new Error('编排未发布');
    const d = args.sn ? deviceBySn(args.sn) : db.get('SELECT * FROM devices WHERE id = ? AND deleted = 0', Number(args.deviceId));
    if (!d || !apiKeys.canAccessDevice(key, d)) throw new Error('设备不存在或未授权');
    const r = await orchestration.execute(orch, {
      device: d, event: args.event || { type: 'manual' }, dryRun: !!args.dryRun,
      allowDraft: false, triggerType: 'api', recordCooldown: false,
    });
    return { ok: r.ok, status: r.status, runId: r.runId, latencyMs: r.latencyMs, trace: r.trace };
  }
  if (name === 'catalog.list') {
    return catalog.list(['action', 'behavior', 'expression'].includes(args.kind) ? args.kind : 'action', {
      q: args.q || '', page: args.page, pageSize: args.pageSize,
    });
  }
  if (name === 'release.status') {
    return { releases: releases.list().slice(0, 20) };
  }
  throw new Error(`未知内置工具 ${name}`);
}

async function callHttp(tool, args) {
  const cfg = tool.config || {};
  const url = String(cfg.url || '');
  const allow = (hubConfig.get().skills && hubConfig.get().skills.allowHosts) || [];
  let host;
  try { host = new URL(url).hostname; } catch { throw new Error('HTTP 工具 url 无效'); }
  if (!allow.includes(host)) throw new Error(`目标主机不在允许列表：${host}`);
  const method = String(cfg.method || 'POST').toUpperCase();
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cfg.headers || {}) },
    body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify({ arguments: args, tool: tool.name }),
    signal: AbortSignal.timeout(Number(cfg.timeoutMs) || 10000),
  });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* text */ }
  return { ok: res.ok, status: res.status, data };
}

async function executeTool(tool, args, key) {
  if (tool.kind === 'http') return callHttp(tool, args);
  return callBuiltin(tool.name, args, key);
}

function jsonRpc(id, result) { return { jsonrpc: '2.0', id, result }; }
function jsonRpcError(id, code, message) { return { jsonrpc: '2.0', id, error: { code, message } }; }

async function handle(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization,content-type,x-api-key', 'Access-Control-Allow-Methods': 'POST,OPTIONS' });
    res.end();
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(jsonRpcError(null, -32600, 'POST only')));
    return;
  }
  const auth = apiKeys.verify(req);
  if (!auth.ok) {
    res.writeHead(auth.status || 401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(jsonRpcError(null, -32001, auth.error || 'unauthorized')));
    return;
  }
  const body = await new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1024 * 1024) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  }).catch((e) => ({ __error: e.message }));
  if (body.__error) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(jsonRpcError(null, -32700, body.__error)));
    return;
  }
  const id = body.id === undefined ? null : body.id;
  const method = String(body.method || '');
  let out;
  try {
    if (method === 'initialize') {
      out = jsonRpc(id, {
        protocolVersion: PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'wukong-console', version: require('../package.json').version },
      });
    } else if (method === 'ping') {
      out = jsonRpc(id, {});
    } else if (method === 'tools/list') {
      out = jsonRpc(id, {
        tools: list().filter((t) => t.enabled && hasScope(auth.key, t.scopes)).map((t) => ({
          name: t.name, description: t.description, inputSchema: t.inputSchema,
        })),
      });
    } else if (method === 'tools/call') {
      const name = String((body.params && body.params.name) || '');
      const args = (body.params && body.params.arguments) || {};
      const tool = db.get('SELECT * FROM mcp_tools WHERE name = ? AND enabled = 1', name);
      const started = Date.now();
      if (!tool || !hasScope(auth.key, parseJson(tool.scopes, []))) {
        out = jsonRpcError(id, -32601, `工具不存在或无权限：${name}`);
        db.audit({ actorName: auth.key.name, action: 'mcp.call', target: name, detail: { ok: false, error: 'forbidden' } });
      } else {
        try {
          const result = await executeTool(dto(tool), args, auth.key);
          const ok = !(result && result.ok === false);
          db.audit({ actorName: auth.key.name, action: 'mcp.call', target: name, detail: { ok, latencyMs: Date.now() - started, args } });
          out = jsonRpc(id, { content: [{ type: 'text', text: JSON.stringify(result).slice(0, 8000) }], isError: !ok });
        } catch (e) {
          db.audit({ actorName: auth.key.name, action: 'mcp.call', target: name, detail: { ok: false, error: e.message, latencyMs: Date.now() - started, args } });
          out = jsonRpc(id, { content: [{ type: 'text', text: e.message }], isError: true });
        }
      }
    } else {
      out = jsonRpcError(id, -32601, `method not found: ${method}`);
    }
  } catch (e) {
    out = jsonRpcError(id, -32603, e.message);
  }
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(out));
}

module.exports = { handle, list, createTool, updateTool, seedDefaults, DEFAULTS };
