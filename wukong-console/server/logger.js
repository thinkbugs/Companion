'use strict';

const util = require('util');

function line(level, args) {
  const msg = util.format(...args);
  const stamp = new Date().toISOString().slice(11, 19);
  console.log(`${stamp} [console:${level}] ${msg}`);
}

module.exports = {
  info: (...args) => line('info', args),
  warn: (...args) => line('warn', args),
  error: (...args) => line('error', args),
};
