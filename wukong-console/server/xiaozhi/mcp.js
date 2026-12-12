'use strict';

const log = require('./logger');

function sanitizeToolName(name, used) {
  let base = String(name || 'tool').replace(/[^A-Za-z0-9_-]/g, '_');
  if (!base || /^[0-9]/.test(base)) base = 't_' + base;
  let candidate = base.slice(0, 60);
  let i = 2;
  while (used.has(candidate)) {
    candidate = `${base.slice(0, 55)}_${i++}`;
  }
  used.add(candidate);
  return candidate;
}

class McpClient {
  constructor(session) {
    this.session = session;
    this.nextId = 1;
    this.pending = new Map();
    this.tools = [];
    this.ready = false;
    this.initPromise = null;
    this.disposed = false;
  }

  start() {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this._handshake().catch((e) => {
      if (!this.disposed) log.info(`[${this.session.mac}] MCP 初始化失败: ${e.message}`);
    });
    return this.initPromise;
  }

  async _handshake() {
    const init = await this._request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'xiaozhi-local-server', version: '1.0.0' },
    }, 8000);
    if (this.disposed) return;
    this._notify('notifications/initialized', {});
    const list = await this._request('tools/list', {}, 8000);
    if (this.disposed) return;
    this._setTools(list);
    this.ready = true;
    this.session.log(`MCP 就绪，设备工具 ${this.tools.length} 个: ${this.tools.map((t) => t.originalName).join(', ') || '无'}`);
    void init;
  }

  _setTools(list) {
    const tools = (list && Array.isArray(list.tools)) ? list.tools : [];
    const used = new Set();
    this.tools = tools
      .filter((t) => t && t.name)
      .map((t) => ({
        name: sanitizeToolName(t.name, used),
        originalName: t.name,
        description: t.description || '',
        inputSchema: t.inputSchema || t.parameters || { type: 'object', properties: {} },
      }));
  }

  async refreshTools() {
    if (this.disposed) return;
    try {
      const list = await this._request('tools/list', {}, 8000);
      if (this.disposed) return;
      this._setTools(list);
      this.session.log(`MCP 工具已刷新：${this.tools.map((t) => t.originalName).join(', ') || '无'}`);
    } catch (e) {
      this.session.log(`MCP 工具刷新失败: ${e.message}`);
    }
  }

  _sendPayload(payload) {
    try {
      this.session.sendMcp(payload);
    } catch { /* ignore */ }
  }

  _request(method, params, timeoutMs) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 超时`));
      }, timeoutMs || 8000);
      this.pending.set(id, { resolve, reject, timer, method });
      this._sendPayload({ jsonrpc: '2.0', id, method, params });
    });
  }

  _notify(method, params) {
    this._sendPayload({ jsonrpc: '2.0', method, params });
  }

  handlePayload(payload) {
    if (!payload || typeof payload !== 'object') return false;
    if (payload.method) {
      if (payload.id !== undefined && payload.id !== null) {
        if (payload.method === 'ping') {
          this._sendPayload({ jsonrpc: '2.0', id: payload.id, result: {} });
          return true;
        }
        if (payload.method === 'initialize') {
          this._sendPayload({
            jsonrpc: '2.0',
            id: payload.id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: { name: 'xiaozhi-local-server', version: '1.0.0' },
            },
          });
          return true;
        }
      } else if (payload.method === 'notifications/tools/list_changed') {
        this.refreshTools().catch(() => {});
        return true;
      }
    }
    if (payload.id === undefined || payload.id === null) return true;
    const entry = this.pending.get(payload.id);
    if (!entry) return false;
    this.pending.delete(payload.id);
    clearTimeout(entry.timer);
    if (payload.error) {
      entry.reject(new Error(payload.error.message || JSON.stringify(payload.error)));
    } else {
      entry.resolve(payload.result);
    }
    return true;
  }

  async callTool(originalName, args, timeoutMs) {
    if (!this.ready && this.initPromise) await this.initPromise;
    const result = await this._request('tools/call', {
      name: originalName,
      arguments: args || {},
    }, timeoutMs || 20000);
    return this._resultToText(result);
  }

  _resultToText(result) {
    if (!result) return '';
    if (typeof result === 'string') return result;
    if (Array.isArray(result.content)) {
      return result.content.map((c) => {
        if (typeof c === 'string') return c;
        if (c && typeof c.text === 'string') return c.text;
        try { return JSON.stringify(c); } catch { return ''; }
      }).filter(Boolean).join('\n');
    }
    try { return JSON.stringify(result); } catch { return String(result); }
  }

  toOpenAiTools(extraTools) {
    const out = [...(extraTools || [])];
    for (const t of this.tools) {
      const schema = JSON.parse(JSON.stringify(t.inputSchema || { type: 'object', properties: {} }));
      delete schema.$schema;
      if (schema.type !== 'object') schema.type = 'object';
      if (!schema.properties || typeof schema.properties !== 'object') schema.properties = {};
      out.push({
        type: 'function',
        function: {
          name: t.name,
          description: (t.description || t.originalName).slice(0, 1024),
          parameters: schema,
        },
      });
    }
    return out;
  }

  findTool(sanitizedName) {
    return this.tools.find((t) => t.name === sanitizedName);
  }

  describePayloadSize() {
    return this.tools.length;
  }

  dispose() {
    this.disposed = true;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('会话已关闭'));
    }
    this.pending.clear();
  }
}

module.exports = { McpClient };
