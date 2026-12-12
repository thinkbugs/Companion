'use strict';

const { EventEmitter } = require('events');
const { abbreviate } = require('./util');

const LEVEL_ORDER = { debug: 10, info: 20, warn: 30, error: 40 };

class Logger extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(200);
    this.ring = [];
    this.ringMax = 600;
    this.level = process.env.LOG_LEVEL || 'info';
  }

  _log(level, args) {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.level]) return;
    const text = args.map((a) => {
      if (a instanceof Error) return a.stack || a.message;
      if (typeof a === 'string') return a;
      try { return JSON.stringify(a); } catch { return String(a); }
    }).join(' ');
    const entry = {
      ts: Date.now(),
      iso: new Date().toISOString(),
      level,
      text: abbreviate(text, 4000),
    };
    this.ring.push(entry);
    if (this.ring.length > this.ringMax) this.ring.shift();
    const stamp = entry.iso.slice(11, 23);
    const line = `[${stamp}] ${level.toUpperCase().padEnd(5)} ${entry.text}`;
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
    this.emit('log', entry);
  }

  debug(...args) { this._log('debug', args); }
  info(...args) { this._log('info', args); }
  warn(...args) { this._log('warn', args); }
  error(...args) { this._log('error', args); }

  recent(n) {
    return this.ring.slice(-(n || 100));
  }
}

module.exports = new Logger();
