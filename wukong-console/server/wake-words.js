'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { pinyin } = require('pinyin-pro');
const TOKENS = new Set(require('./data/kws-tokens.json'));
const EN_MODEL = path.join(__dirname, 'data', 'kws-en', 'bpe.model');
const EN_TOKENS = new Set(
  fs.readFileSync(path.join(__dirname, 'data', 'kws-en', 'tokens.txt'), 'utf8')
    .trim().split(/\r?\n/).map((line) => line.split(/\s+/)[0])
);
const DEFAULT_EN = ['HI ALPHA', 'HI JARVIS', 'HI CINDY'];
const enCache = new Map();

const INITIALS = ['zh', 'ch', 'sh', 'b', 'p', 'm', 'f', 'd', 't', 'n', 'l', 'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's', 'y', 'w'];

function tokensForWord(word) {
  const syllables = pinyin(word, { toneType: 'symbol', type: 'array', v: true });
  const out = [];
  for (const syl of syllables) {
    const ini = INITIALS.find((i) => syl.startsWith(i)) || '';
    const fin = syl.slice(ini.length) || syl;
    if (ini) out.push(ini);
    out.push(fin);
  }
  const bad = out.filter((t) => !TOKENS.has(t));
  if (bad.length) {
    throw new Error(`“${word}”含唤醒模型不支持的拼音：${bad.join('、')}`);
  }
  return out;
}

function buildWakeWords(words) {
  const list = [];
  const seen = new Set();
  for (const raw of Array.isArray(words) ? words : []) {
    const w = String(raw || '').trim();
    if (!w || seen.has(w)) continue;
    if (!/^[\u4e00-\u9fa5]{2,8}$/.test(w)) {
      throw new Error(`唤醒词“${w}”需为 2–8 个汉字`);
    }
    seen.add(w);
    list.push(w);
  }
  if (list.length > 5) {
    throw new Error('最多设置 5 个唤醒词');
  }
  return {
    words: list,
    tokens: list.map((w) => `${tokensForWord(w).join(' ')} @${w}`),
  };
}

function buildEnglishWakeWords(words) {
  const list = [];
  const seen = new Set();
  for (const raw of Array.isArray(words) ? words : []) {
    const w = String(raw || '').trim().replace(/\s+/g, ' ').toUpperCase();
    if (!w || seen.has(w)) continue;
    if (!/^[A-Z][A-Z ]{1,23}$/.test(w)) {
      throw new Error(`英文唤醒词“${w}”仅支持 2–24 个英文字母与空格`);
    }
    seen.add(w);
    list.push(w);
  }
  if (!list.length) {
    return { words: [], tokens: [] };
  }
  if (list.length > 5) {
    throw new Error('最多设置 5 个英文唤醒词');
  }
  const key = list.join('|');
  if (enCache.has(key)) return enCache.get(key);
  const py = [
    'import sys, sentencepiece as spm',
    'sp = spm.SentencePieceProcessor(model_proto=sys.stdin.buffer.read())',
    'for w in sys.argv[1:]:',
    "    print(' '.join(sp.encode(w, out_type=str)))",
  ].join('\n');
  let out;
  try {
    out = execFileSync('python', ['-c', py, ...list], {
      input: fs.readFileSync(EN_MODEL),
      encoding: 'utf8',
      timeout: 25000,
    });
  } catch (e) {
    throw new Error('英文唤醒词生成失败：后台需要 Python + sentencepiece');
  }
  const lines = out.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length !== list.length) {
    throw new Error('英文唤醒词生成结果不完整');
  }
  const tokens = lines.map((line, i) => {
    const pieces = line.trim().split(/\s+/);
    const bad = pieces.filter((p) => !EN_TOKENS.has(p));
    if (bad.length) {
      throw new Error(`“${list[i]}”含模型不支持的词片：${bad.join(' ')}`);
    }
    return `${pieces.join(' ')} @${list[i].replace(/ /g, '_')}`;
  });
  const result = { words: list, tokens };
  enCache.set(key, result);
  return result;
}

module.exports = { buildWakeWords, buildEnglishWakeWords, tokensForWord, DEFAULT_EN };
