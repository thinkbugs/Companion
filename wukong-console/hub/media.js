'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const DIR = path.join(config.DATA_DIR, 'media');
fs.mkdirSync(DIR, { recursive: true });

function wavFromPcm16(pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function saveWav(pcm, sampleRate) {
  const id = crypto.randomUUID();
  const file = path.join(DIR, `${id}.wav`);
  fs.writeFileSync(file, wavFromPcm16(pcm, sampleRate || 24000));
  return { id, file, urlPath: `/media/${id}.wav` };
}

function saveBytes(ext, bytes) {
  const id = crypto.randomUUID();
  const file = path.join(DIR, `${id}.${ext}`);
  fs.writeFileSync(file, bytes);
  return { id, file, urlPath: `/media/${id}.${ext}` };
}

function serve(req, res, pathname) {
  const name = path.basename(decodeURIComponent(pathname));
  if (!/^[0-9a-f-]{36}\.(wav|mp3|amr)$/i.test(name)) {
    res.writeHead(404); res.end('not found'); return;
  }
  const file = path.join(DIR, name);
  if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  const ext = path.extname(name).toLowerCase();
  const type = ext === '.wav' ? 'audio/wav' : ext === '.mp3' ? 'audio/mpeg' : 'audio/amr';
  const stat = fs.statSync(file);
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': 'private, max-age=300',
    'Accept-Ranges': 'none',
  });
  fs.createReadStream(file).pipe(res);
}

function cleanup(maxAgeMs = 24 * 3600 * 1000) {
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(DIR)) {
      const file = path.join(DIR, name);
      const stat = fs.statSync(file);
      if (now - stat.mtimeMs > maxAgeMs) fs.unlinkSync(file);
    }
  } catch { /* ignore */ }
}

module.exports = { saveWav, saveBytes, serve, cleanup, DIR };
