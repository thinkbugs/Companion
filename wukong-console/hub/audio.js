'use strict';

const fs = require('fs');
const path = require('path');
const config = require('./config');

const DIR = path.join(config.DATA_DIR, 'audio');
fs.mkdirSync(DIR, { recursive: true });

function serve(req, res, pathname) {
  const name = path.basename(decodeURIComponent(pathname));
  if (!/^[a-zA-Z0-9._-]+\.(mp3|wav|ogg|m4a|amr)$/i.test(name)) {
    res.writeHead(404); res.end('not found'); return;
  }
  const file = path.join(DIR, name);
  if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  const ext = path.extname(name).toLowerCase();
  const type = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.amr': 'audio/amr' }[ext] || 'application/octet-stream';
  const stat = fs.statSync(file);
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': 'public, max-age=3600',
    'Accept-Ranges': 'none',
  });
  fs.createReadStream(file).pipe(res);
}

module.exports = { DIR, serve };
