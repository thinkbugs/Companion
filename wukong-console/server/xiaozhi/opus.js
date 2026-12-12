'use strict';

const OpusScript = require('opusscript');

const SAMPLE_RATE = 16000;
const FRAME_MS = 60;
const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000; // 960
const FRAME_BYTES = FRAME_SAMPLES * 2;

class OpusCodec {
  constructor() {
    this.encoder = new OpusScript(SAMPLE_RATE, 1, OpusScript.Application.VOIP);
    this.decoder = new OpusScript(SAMPLE_RATE, 1);
  }

  decode(packet, frameSamples) {
    if (!packet || !packet.length) return Buffer.alloc(0);
    const size = frameSamples || FRAME_SAMPLES;
    let pcm;
    try {
      pcm = this.decoder.decode(packet, size);
    } catch {
      return Buffer.alloc(0);
    }
    return Buffer.from(pcm);
  }

  encode(pcm, frameSamples) {
    if (!pcm || !pcm.length) return null;
    const size = frameSamples || FRAME_SAMPLES;
    const bytes = size * 2;
    let frame = pcm;
    if (frame.length !== bytes) {
      const padded = Buffer.alloc(bytes);
      frame.copy(padded, 0, 0, Math.min(frame.length, bytes));
      frame = padded;
    }
    try {
      return Buffer.from(this.encoder.encode(frame, size));
    } catch {
      return null;
    }
  }

  destroy() {
    try { this.encoder.delete(); } catch { /* ignore */ }
    try { this.decoder.delete(); } catch { /* ignore */ }
  }
}

module.exports = {
  OpusCodec,
  SAMPLE_RATE,
  FRAME_MS,
  FRAME_SAMPLES,
  FRAME_BYTES,
};
