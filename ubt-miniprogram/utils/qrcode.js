'use strict';

// 轻量 QR Code 编码器（字节模式，ECC M，版本 1–15），纯本地运行，不依赖网络。

const TOTAL_CODEWORDS = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346, 404, 466, 532, 581, 655];
const BLOCKS_M = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 8, 9, 9, 10, 10];
const EC_TOTAL_M = [0, 10, 16, 26, 36, 48, 64, 72, 88, 110, 130, 150, 176, 198, 216, 240];
const MAX_VERSION = 15;

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(function initGF() {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
}());
function gfMul(a, b) {
  if (!a || !b) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}
function polyMul(p1, p2) {
  const out = new Uint8Array(p1.length + p2.length - 1);
  for (let i = 0; i < p1.length; i += 1) {
    for (let j = 0; j < p2.length; j += 1) out[i + j] ^= gfMul(p1[i], p2[j]);
  }
  return out;
}
function rsGenerator(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) poly = polyMul(poly, new Uint8Array([1, GF_EXP[i]]));
  return poly;
}
function rsEncode(data, ecCount) {
  const gen = rsGenerator(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i += 1) {
    const factor = res[i];
    if (!factor) continue;
    for (let j = 0; j < gen.length; j += 1) res[i + j] ^= gfMul(gen[j], factor);
  }
  return res.slice(data.length);
}

function utf8Bytes(str) {
  const out = [];
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    let code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return out;
}

function chooseVersion(byteLen) {
  for (let v = 1; v <= MAX_VERSION; v += 1) {
    const total = TOTAL_CODEWORDS[v];
    const ecTotal = EC_TOTAL_M[v];
    const dataBits = (total - ecTotal) * 8;
    const ccBits = v < 10 ? 8 : 16;
    const need = 4 + ccBits + byteLen * 8;
    if (byteLen < (1 << ccBits) && need <= dataBits) return v;
  }
  return 0;
}

function createBuffer() {
  const bytes = [];
  let length = 0;
  function putBit(bit) {
    const idx = length >> 3;
    if (bytes.length <= idx) bytes.push(0);
    if (bit) bytes[idx] |= 0x80 >> (length & 7);
    length += 1;
  }
  function put(num, len) {
    for (let i = 0; i < len; i += 1) putBit(((num >>> (len - i - 1)) & 1) === 1);
  }
  return { bytes, put, get length() { return length; } };
}

function makeDataCodewords(bytes, version) {
  const total = TOTAL_CODEWORDS[version];
  const blocks = BLOCKS_M[version];
  const ecTotal = EC_TOTAL_M[version];
  const ecPer = ecTotal / blocks;
  const dataTotal = total - ecTotal;
  const dataBits = dataTotal * 8;
  const buf = createBuffer();
  buf.put(4, 4); // byte mode
  buf.put(bytes.length, version < 10 ? 8 : 16);
  for (let i = 0; i < bytes.length; i += 1) buf.put(bytes[i], 8);
  if (buf.length + 4 <= dataBits) buf.put(0, 4);
  while (buf.length % 8 !== 0) buf.put(0, 1);
  const remaining = (dataBits - buf.length) / 8;
  for (let i = 0; i < remaining; i += 1) buf.put(i % 2 ? 0x11 : 0xec, 8);
  const data = new Uint8Array(buf.bytes.slice(0, dataTotal));
  const group2 = total % blocks;
  const group1 = blocks - group2;
  const totalInGroup1 = Math.floor(total / blocks);
  const dataInGroup1 = Math.floor(dataTotal / blocks);
  const dataInGroup2 = dataInGroup1 + 1;
  const ecCount = totalInGroup1 - dataInGroup1;
  const dc = [];
  const ec = [];
  let offset = 0;
  let maxSize = 0;
  for (let b = 0; b < blocks; b += 1) {
    const size = b < group1 ? dataInGroup1 : dataInGroup2;
    const block = data.slice(offset, offset + size);
    dc.push(block);
    ec.push(rsEncode(block, ecCount));
    offset += size;
    if (size > maxSize) maxSize = size;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (let i = 0; i < maxSize; i += 1) {
    for (let b = 0; b < blocks; b += 1) {
      if (i < dc[b].length) out[pos++] = dc[b][i];
    }
  }
  for (let i = 0; i < ecCount; i += 1) {
    for (let b = 0; b < blocks; b += 1) out[pos++] = ec[b][i];
  }
  return out;
}

function bchDigit(data) {
  let d = 0;
  let n = data;
  while (n !== 0) { d += 1; n >>>= 1; }
  return d;
}
function formatBits(mask) {
  const G15 = (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | 1;
  const G15_MASK = (1 << 14) | (1 << 12) | (1 << 10) | (1 << 4) | (1 << 1);
  const data = mask; // ECC M bit = 0
  let d = data << 10;
  while (bchDigit(d) - bchDigit(G15) >= 0) d ^= G15 << (bchDigit(d) - bchDigit(G15));
  return ((data << 10) | d) ^ G15_MASK;
}
function versionBits(version) {
  const G18 = (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | 1;
  let d = version << 12;
  while (bchDigit(d) - bchDigit(G18) >= 0) d ^= G18 << (bchDigit(d) - bchDigit(G18));
  return (version << 12) | d;
}

function alignmentPositions(version) {
  if (version === 1) return [];
  const size = version * 4 + 17;
  const count = Math.floor(version / 7) + 2;
  const intervals = size === 145 ? 26 : Math.ceil((size - 13) / (2 * count - 2)) * 2;
  const pos = [size - 7];
  for (let i = 1; i < count - 1; i += 1) pos[i] = pos[i - 1] - intervals;
  pos.push(6);
  return pos.reverse();
}

function applyPenalty(matrix, size) {
  let penalty = 0;
  let dark = 0;
  for (let r = 0; r < size; r += 1) {
    let runRow = 1;
    let runCol = 1;
    for (let c = 0; c < size; c += 1) {
      const v = matrix[r * size + c];
      if (v) dark += 1;
      if (c > 0) {
        if (matrix[r * size + c] === matrix[r * size + c - 1]) runRow += 1;
        else { if (runRow >= 5) penalty += 3 + (runRow - 5); runRow = 1; }
        if (matrix[c * size + r] === matrix[(c - 1) * size + r]) runCol += 1;
        else { if (runCol >= 5) penalty += 3 + (runCol - 5); runCol = 1; }
      }
    }
    if (runRow >= 5) penalty += 3 + (runRow - 5);
    if (runCol >= 5) penalty += 3 + (runCol - 5);
  }
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const a = matrix[r * size + c] + matrix[r * size + c + 1] + matrix[(r + 1) * size + c] + matrix[(r + 1) * size + c + 1];
      if (a === 0 || a === 4) penalty += 3;
    }
  }
  for (let r = 0; r < size; r += 1) {
    let bitsRow = 0;
    let bitsCol = 0;
    for (let c = 0; c < size; c += 1) {
      bitsRow = ((bitsRow << 1) & 0x7ff) | matrix[r * size + c];
      bitsCol = ((bitsCol << 1) & 0x7ff) | matrix[c * size + r];
      if (c >= 10 && (bitsRow === 0x5d0 || bitsRow === 0x05d)) penalty += 40;
      if (c >= 10 && (bitsCol === 0x5d0 || bitsCol === 0x05d)) penalty += 40;
    }
  }
  const ratio = Math.floor(Math.abs((dark * 100 / (size * size)) - 50) / 5);
  penalty += ratio * 10;
  return penalty;
}

function maskBit(pattern, r, c) {
  switch (pattern) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r * c) % 3) + ((r + c) % 2)) % 2 === 0;
    default: return false;
  }
}

function encode(text) {
  const bytes = utf8Bytes(text);
  if (!bytes.length) throw new Error('二维码内容不能为空');
  const version = chooseVersion(bytes.length);
  if (!version) throw new Error('内容过长，无法生成二维码（请缩短名称或密码）');
  const size = version * 4 + 17;
  const data = makeDataCodewords(bytes, version);
  const matrix = new Uint8Array(size * size);
  const reserved = new Uint8Array(size * size);
  const set = (r, c, v, res) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    matrix[r * size + c] = v ? 1 : 0;
    if (res) reserved[r * size + c] = 1;
  };
  function setupFinder(row, col) {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        if (row + r < 0 || col + c < 0 || row + r >= size || col + c >= size) continue;
        const inPattern = (r >= 0 && r <= 6 && (c === 0 || c === 6))
          || (c >= 0 && c <= 6 && (r === 0 || r === 6))
          || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        set(row + r, col + c, inPattern, true);
      }
    }
  }
  setupFinder(0, 0);
  setupFinder(0, size - 7);
  setupFinder(size - 7, 0);
  for (let i = 8; i < size - 8; i += 1) {
    const v = i % 2 === 0;
    set(i, 6, v, true);
    set(6, i, v, true);
  }
  const pos = alignmentPositions(version);
  const last = pos.length - 1;
  for (let i = 0; i < pos.length; i += 1) {
    for (let j = 0; j < pos.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      const row = pos[i];
      const col = pos[j];
      for (let r = -2; r <= 2; r += 1) {
        for (let c = -2; c <= 2; c += 1) {
          const dark = r === -2 || r === 2 || c === -2 || c === 2 || (r === 0 && c === 0);
          set(row + r, col + c, dark, true);
        }
      }
    }
  }
  function setupFormat(mask) {
    const bits = formatBits(mask);
    for (let i = 0; i < 15; i += 1) {
      const mod = ((bits >> i) & 1) === 1;
      if (i < 6) set(i, 8, mod, true);
      else if (i < 8) set(i + 1, 8, mod, true);
      else set(size - 15 + i, 8, mod, true);
      if (i < 8) set(8, size - i - 1, mod, true);
      else if (i < 9) set(8, 15 - i, mod, true);
      else set(8, 15 - i - 1, mod, true);
    }
    set(size - 8, 8, true, true);
  }
  setupFormat(0);
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const row = Math.floor(i / 3);
      const col = (i % 3) + size - 11;
      const mod = ((bits >> i) & 1) === 1;
      set(row, col, mod, true);
      set(col, row, mod, true);
    }
  }
  let inc = -1;
  let row = size - 1;
  let bitIndex = 7;
  let byteIndex = 0;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (;;) {
      for (let c = 0; c < 2; c += 1) {
        const cc = col - c;
        if (!reserved[row * size + cc]) {
          let dark = false;
          if (byteIndex < data.length) dark = ((data[byteIndex] >>> bitIndex) & 1) === 1;
          matrix[row * size + cc] = dark ? 1 : 0;
          bitIndex -= 1;
          if (bitIndex === -1) { byteIndex += 1; bitIndex = 7; }
        }
      }
      row += inc;
      if (row < 0 || row >= size) { row -= inc; inc = -inc; break; }
    }
  }
  function applyMask(pattern) {
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!reserved[r * size + c] && maskBit(pattern, r, c)) matrix[r * size + c] ^= 1;
      }
    }
  }
  let bestMask = 0;
  let bestPenalty = Infinity;
  for (let p = 0; p < 8; p += 1) {
    setupFormat(p);
    applyMask(p);
    const score = applyPenalty(matrix, size);
    applyMask(p);
    if (score < bestPenalty) { bestPenalty = score; bestMask = p; }
  }
  applyMask(bestMask);
  setupFormat(bestMask);
  const modules = [];
  for (let r = 0; r < size; r += 1) {
    const line = [];
    for (let c = 0; c < size; c += 1) line.push(matrix[r * size + c] ? 1 : 0);
    modules.push(line);
  }
  return { version, size, mask: bestMask, modules };
}

module.exports = { encode, utf8Bytes };
