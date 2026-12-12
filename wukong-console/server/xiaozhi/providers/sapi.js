'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const WORK_DIR = 'C:/temp/xz-sapi';
const PS_SCRIPT = [
  'param([string]$TextFile, [string]$OutFile, [string]$Voice)',
  'Add-Type -AssemblyName System.Speech',
  '$text = [IO.File]::ReadAllText($TextFile, [Text.Encoding]::UTF8)',
  '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  'if ($Voice) { try { $s.SelectVoice($Voice) } catch { } }',
  '$s.Rate = 0',
  '$s.Volume = 100',
  '$s.SetOutputToWaveFile($OutFile)',
  '$s.Speak($text)',
  '$s.Dispose()',
].join('\r\n');

function parseWav(buf) {
  if (buf.length < 44 || buf.slice(0, 4).toString() !== 'RIFF' || buf.slice(8, 12).toString() !== 'WAVE') {
    throw new Error('SAPI 输出不是 WAV');
  }
  let offset = 12;
  let fmt = null;
  let data = null;
  while (offset + 8 <= buf.length) {
    const id = buf.slice(offset, offset + 4).toString();
    const size = buf.readUInt32LE(offset + 4);
    const body = buf.slice(offset + 8, offset + 8 + size);
    if (id === 'fmt ') {
      fmt = {
        format: body.readUInt16LE(0),
        channels: body.readUInt16LE(2),
        sampleRate: body.readUInt32LE(4),
        bits: body.readUInt16LE(14),
      };
    } else if (id === 'data') {
      data = body;
    }
    offset += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('WAV 缺少 fmt/data');
  if (fmt.format !== 1) throw new Error(`SAPI 非 PCM 格式: ${fmt.format}`);
  let pcm = data;
  if (fmt.bits === 8) {
    const out = Buffer.alloc(data.length * 2);
    for (let i = 0; i < data.length; i++) out.writeInt16LE((data[i] - 128) * 256, i * 2);
    pcm = out;
  } else if (fmt.bits !== 16) {
    throw new Error(`不支持的位深 ${fmt.bits}`);
  }
  if (fmt.channels === 2) {
    const frames = Math.floor(pcm.length / 4);
    const mono = Buffer.alloc(frames * 2);
    for (let i = 0; i < frames; i++) {
      const l = pcm.readInt16LE(i * 4);
      const r = pcm.readInt16LE(i * 4 + 2);
      mono.writeInt16LE(Math.round((l + r) / 2), i * 2);
    }
    pcm = mono;
  }
  return { pcm, sampleRate: fmt.sampleRate, channels: 1 };
}

class SapiTts {
  constructor(cfg) {
    this.cfg = cfg;
  }

  async synthesize(text, overrides) {
    const started = Date.now();
    fs.mkdirSync(WORK_DIR, { recursive: true });
    const script = path.join(WORK_DIR, 'sapi.ps1');
    if (!fs.existsSync(script)) fs.writeFileSync(script, PS_SCRIPT, 'utf8');
    const id = crypto.randomUUID();
    const textFile = path.join(WORK_DIR, `t-${id}.txt`);
    const wavFile = path.join(WORK_DIR, `o-${id}.wav`);
    fs.writeFileSync(textFile, String(text || ''), 'utf8');
    const configured = (overrides && overrides.voice) || this.cfg.sapiVoice || 'Microsoft Huihui Desktop';
    const voice = /v3\.1$/i.test(configured) ? 'Microsoft Huihui Desktop' : configured;
    const res = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', script,
      '-TextFile', textFile,
      '-OutFile', wavFile,
      '-Voice', voice,
    ], { timeout: 20000, encoding: 'utf8' });
    try { fs.unlinkSync(textFile); } catch { /* ignore */ }
    if (res.status !== 0 || !fs.existsSync(wavFile)) {
      try { fs.unlinkSync(wavFile); } catch { /* ignore */ }
      throw new Error(`SAPI 合成失败: ${(res.stderr || res.stdout || '').trim().slice(0, 200)}`);
    }
    const wav = fs.readFileSync(wavFile);
    try { fs.unlinkSync(wavFile); } catch { /* ignore */ }
    const parsed = parseWav(wav);
    if (!parsed.pcm.length) throw new Error('SAPI 返回空音频');
    return {
      pcm: parsed.pcm,
      sampleRate: parsed.sampleRate,
      bytes: parsed.pcm.length,
      latencyMs: Date.now() - started,
      voice,
    };
  }
}

module.exports = { SapiTts, parseWav };
