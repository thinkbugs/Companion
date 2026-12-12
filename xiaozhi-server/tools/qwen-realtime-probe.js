'use strict';

// Probe Qwen-Audio-Realtime: sends a 16k WAV question and saves the 24k reply.
// Usage: KEY=sk-... node tools/qwen-realtime-probe.js [wav] [voice]

const fs = require('fs');
const WebSocket = require('ws');

const KEY = process.env.KEY;
const WAV = process.argv[2] || 'C:/temp/q16.wav';
const VOICE = process.argv[3] || 'longanhuan_v3.1';
const MODEL = process.env.MODEL || 'qwen-audio-3.1-realtime-flash';
const URL = `wss://maas.qianwenaiapi.com/api-ws/v1/realtime?model=${MODEL}`;

if (!KEY) {
  console.error('missing KEY');
  process.exit(1);
}

function wavPCm(file) {
  const buf = fs.readFileSync(file);
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.slice(off, off + 4).toString();
    const size = buf.readUInt32LE(off + 4);
    if (id === 'data') return buf.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size % 2);
  }
  throw new Error('no data chunk');
}

const instructions = [
  '你叫云班长，是退役军人服务站的接待员，声音温暖、亲切，带着自然的笑意，像真人朋友一样聊天。',
  '回答用口语，简短自然，每次两三句话；不要使用 Markdown、列表、emoji 或括号注释；不要自称机器人或 AI。',
  '先把用户当前问题答好，再自然地追问一个相关的问题，推动聊天继续；不要连续追问。',
  '遇到不确定的政策细节，不要编造，说明需要向服务站确认。',
  '用户问现在几点时，必须调用 get_current_time，不要猜。',
].join('\n');

const started = Date.now();
const log = (...a) => console.log(`[${String(Date.now() - started).padStart(5)}ms]`, ...a);
const ws = new WebSocket(URL, {
  headers: {
    Authorization: `Bearer ${KEY}`,
    'x-dashscope-dataInspection': 'disable',
  },
});

let audio = [];
let firstAudioAt = 0;
let transcript = '';
let inputTranscript = '';
let responded = false;
let responseActive = false;
let sessionReady = false;

function send(obj) {
  ws.send(JSON.stringify(obj));
}

ws.on('open', () => {
  log('connected', MODEL, VOICE);
  send({
    type: 'session.update',
    session: {
      modalities: ['text', 'audio'],
      voice: VOICE,
      instructions,
      input_audio_format: 'pcm',
      output_audio_format: 'pcm',
      turn_detection: { type: 'smart_turn_v2' },
      speech_rate: 1.0,
      max_history_turns: 10,
      tools: [{
        type: 'function',
        function: {
          name: 'get_current_time',
          description: '获取当前北京时间',
          parameters: { type: 'object', properties: {} },
        },
      }],
    },
  });
  setTimeout(() => {
    sessionReady = true;
    const pcm = wavPCm(WAV);
    log('send audio', pcm.length, 'bytes');
    let off = 0;
    let silent = 0;
    const timer = setInterval(() => {
      if (off < pcm.length) {
        const chunk = pcm.subarray(off, off + 3200);
        off += chunk.length;
        send({ type: 'input_audio_buffer.append', audio: chunk.toString('base64') });
        return;
      }
      if (silent < 100) {
        silent += 1;
        send({ type: 'input_audio_buffer.append', audio: Buffer.alloc(3200).toString('base64') });
        return;
      }
      clearInterval(timer);
      log('audio+s i lent sent');
      setTimeout(() => {
        if (!responseActive && !responded) {
          log('manual commit + response.create');
          send({ type: 'input_audio_buffer.commit' });
          send({ type: 'response.create' });
        }
      }, 800);
    }, 20);
  }, 800);
});

ws.on('message', (data, isBinary) => {
  if (isBinary) return;
  let ev;
  try { ev = JSON.parse(data.toString()); } catch { return; }
  const t = ev.type;
  if (t === 'response.audio.delta') {
    if (!firstAudioAt) {
      firstAudioAt = Date.now() - started;
      log('first audio delta', firstAudioAt + 'ms');
    }
    audio.push(Buffer.from(ev.delta, 'base64'));
  } else if (t === 'conversation.item.input_audio_transcription.completed') {
    inputTranscript = ev.transcript || '';
    log('ASR:', inputTranscript);
  } else if (t === 'response.audio_transcript.delta') {
    transcript += ev.delta || '';
  } else if (t === 'response.audio_transcript.done') {
    log('reply:', transcript);
  } else if (t === 'response.created') {
    responseActive = true;
    log('response created');
  } else if (t === 'response.function_call_arguments.done') {
    log('function call', ev.name, ev.arguments, 'call_id=', ev.call_id);
  } else if (t === 'response.output_item.done' && ev.item && ev.item.type === 'function_call') {
    log('function item', ev.item.name, ev.item.arguments, 'call_id=', ev.item.call_id);
  } else if (t === 'response.done') {
    responded = true;
    responseActive = false;
    log('response done');
    setTimeout(finish, 300);
  } else if (t === 'input_audio_buffer.speech_started') {
    log('speech started');
  } else if (t === 'input_audio_buffer.speech_stopped') {
    log('speech stopped');
  } else if (t === 'session.updated') {
    log('session updated');
  } else if (t === 'error') {
    log('ERROR', JSON.stringify(ev.error || ev));
    finish(1);
  } else {
    log('event', t);
  }
});

ws.on('error', (e) => { log('ws error', e.message); finish(1); });
ws.on('close', () => { log('closed'); if (!responded) finish(1); });

function wav24(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

function finish(code) {
  if (finish.done) return;
  finish.done = true;
  const pcm = Buffer.concat(audio);
  if (pcm.length) {
    fs.writeFileSync('C:/temp/realtime-out.wav', wav24(pcm, 24000));
    log('saved C:/temp/realtime-out.wav', pcm.length, 'bytes', (pcm.length / 2 / 24000).toFixed(2) + 's');
  }
  log('ASR=', inputTranscript, 'REPLY=', transcript);
  try { ws.close(); } catch { /* ignore */ }
  setTimeout(() => process.exit(code || 0), 100);
}

setTimeout(() => { log('timeout'); finish(1); }, 40000);
