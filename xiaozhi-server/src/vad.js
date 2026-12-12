'use strict';

function rmsOf(pcm) {
  if (!pcm || pcm.length < 2) return 0;
  const samples = Math.floor(pcm.length / 2);
  let sum = 0;
  for (let i = 0; i < samples; i++) {
    const v = pcm.readInt16LE(i * 2);
    sum += v * v;
  }
  return Math.sqrt(sum / samples);
}

class Vad {
  constructor(cfg, frameMs) {
    this.cfg = cfg;
    this.frameMs = frameMs || 60;
    this.noiseFloor = 90;
    this.state = 'idle';
    this.speechFrames = 0;
    this.silenceFrames = 0;
    this.utterance = [];
    this.utteranceBytes = 0;
    this.preroll = [];
    this.prerollMax = Math.max(1, Math.round((cfg.prerollMs || 240) / this.frameMs));
    this.endpointFrames = Math.max(1, Math.round((cfg.endpointSilenceMs || 600) / this.frameMs));
    this.startFrames = Math.max(1, cfg.speechStartFrames || 2);
    this.minSpeechFrames = Math.max(1, Math.round((cfg.minSpeechMs || 360) / this.frameMs));
    this.maxBytes = (cfg.maxUtteranceMs || 20000) * 32; // 16k * 2 bytes per second
  }

  get threshold() {
    return Math.max(this.cfg.minRms || 260, Math.round(this.noiseFloor * 3));
  }

  get lowThreshold() {
    return Math.max(160, Math.round(this.noiseFloor * 2));
  }

  reset() {
    this.state = 'idle';
    this.speechFrames = 0;
    this.silenceFrames = 0;
    this.utterance = [];
    this.utteranceBytes = 0;
    this.preroll = [];
  }

  /**
   * Feed one 60ms PCM frame.
   * @returns {{event: 'start'}|{event: 'end', pcm: Buffer, durationMs: number}|null}
   */
  feed(pcm) {
    const rms = rmsOf(pcm);
    if (this.state === 'idle') {
      if (rms < this.noiseFloor * 2) {
        this.noiseFloor = Math.max(40, Math.round(this.noiseFloor * 0.95 + rms * 0.05));
      }
      this.preroll.push(pcm);
      if (this.preroll.length > this.prerollMax) this.preroll.shift();

      if (rms > this.threshold) {
        this.speechFrames++;
      } else {
        this.speechFrames = 0;
      }
      if (this.speechFrames >= this.startFrames) {
        this.state = 'speech';
        this.silenceFrames = 0;
        this.speechFrames = 0;
        this.utterance = this.preroll.slice();
        this.utteranceBytes = this.utterance.reduce((n, b) => n + b.length, 0);
        this.preroll = [];
        return { event: 'start' };
      }
      return null;
    }

    this.utterance.push(pcm);
    this.utteranceBytes += pcm.length;

    if (rms < this.lowThreshold) this.silenceFrames++;
    else this.silenceFrames = 0;

    const durationMs = (this.utterance.length * this.frameMs);
    if (durationMs >= (this.cfg.maxUtteranceMs || 20000) || this.utteranceBytes > this.maxBytes) {
      return this._finish(durationMs);
    }
    if (this.silenceFrames >= this.endpointFrames) {
      return this._finish(durationMs);
    }
    return null;
  }

  /** Flush whatever is buffered (e.g. device sent listen stop). */
  flush() {
    if (this.state !== 'speech') return null;
    return this._finish(this.utterance.length * this.frameMs);
  }

  _finish(durationMs) {
    const frames = this.utterance.length - this.silenceFrames;
    const pcm = this.utterance.length ? Buffer.concat(this.utterance) : Buffer.alloc(0);
    this.reset();
    if (frames < this.minSpeechFrames) {
      return { event: 'discard', pcm: Buffer.alloc(0), durationMs };
    }
    return { event: 'end', pcm, durationMs };
  }
}

module.exports = { Vad, rmsOf };
