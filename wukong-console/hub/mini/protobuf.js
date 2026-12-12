'use strict';

function varint(value) {
  const out = [];
  let v = Number(value) || 0;
  if (v < 0) v = 0;
  while (v > 127) {
    out.push((v & 127) | 128);
    v = Math.floor(v / 128);
  }
  out.push(v & 127);
  return Buffer.from(out);
}

function key(field, wire) {
  return varint((field << 3) | wire);
}

function fVarint(field, value) {
  return Buffer.concat([key(field, 0), varint(value)]);
}

function fString(field, value) {
  const body = Buffer.from(String(value), 'utf8');
  return Buffer.concat([key(field, 2), varint(body.length), body]);
}

function fBytes(field, body) {
  return Buffer.concat([key(field, 2), varint(body.length), body]);
}

function fFloat(field, value) {
  const b = Buffer.alloc(4);
  b.writeFloatLE(Number(value) || 0, 0);
  return Buffer.concat([key(field, 5), b]);
}

function readVarint(buf, offset) {
  let value = 0;
  let shift = 1;
  let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++];
    value += (b & 127) * shift;
    shift *= 128;
    if ((b & 128) === 0) return { value, offset: pos };
  }
  throw new Error('protobuf varint 截断');
}

function decodeFields(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const k = readVarint(buf, pos);
    pos = k.offset;
    const field = Math.floor(k.value / 8);
    const wire = k.value & 7;
    if (wire === 0) {
      const v = readVarint(buf, pos);
      out.push({ field, wire, value: v.value });
      pos = v.offset;
    } else if (wire === 2) {
      const len = readVarint(buf, pos);
      pos = len.offset;
      const body = buf.subarray(pos, pos + len.value);
      out.push({ field, wire, value: body });
      pos += len.value;
    } else if (wire === 5) {
      out.push({ field, wire, value: buf.readFloatLE(pos) });
      pos += 4;
    } else if (wire === 1) {
      out.push({ field, wire, value: buf.subarray(pos, pos + 8) });
      pos += 8;
    } else {
      throw new Error(`protobuf 不支持的 wire type ${wire}`);
    }
  }
  return out;
}

function first(fields, field) {
  const hit = fields.find((f) => f.field === field);
  return hit ? hit.value : undefined;
}

function strValue(value) {
  return value === undefined ? '' : Buffer.from(value).toString('utf8');
}

function encodeMessage({ id, command, target = 0 }, body) {
  const header = Buffer.concat([
    fString(1, String(id)),
    fVarint(2, target),
    fVarint(3, command),
  ]);
  return Buffer.concat([fBytes(1, header), fBytes(2, body || Buffer.alloc(0))]);
}

function decodeMessage(buf) {
  const fields = decodeFields(buf);
  const headerBuf = first(fields, 1);
  const body = first(fields, 2) || Buffer.alloc(0);
  let header = { id: '', target: 0, command: 0 };
  if (headerBuf) {
    const hf = decodeFields(Buffer.from(headerBuf));
    header = {
      id: strValue(first(hf, 1)),
      target: Number(first(hf, 2) || 0),
      command: Number(first(hf, 3) || 0),
    };
  }
  return { header, body, fields };
}

function encodeBase64(buf) {
  return buf.toString('base64') + '&';
}

function decodeBase64(text) {
  const s = String(text || '').trim();
  return Buffer.from(s.endsWith('&') ? s.slice(0, -1) : s, 'base64');
}

const CMD = {
  PLAY_ACTION: 1,
  MOVE: 2,
  STOP_ACTION: 3,
  PLAY_TTS: 4,
  FACE_DETECT: 5,
  FACE_ANALYSE: 6,
  OBJECT_RECOGNISE: 7,
  FACE_RECOGNISE: 8,
  TAKE_PICTURE: 9,
  PLAY_EXPRESSION: 10,
  SET_MOUTH_LAMP: 11,
  CONTROL_BEHAVIOR: 15,
  GET_VERSION: 16,
  GET_INFRARED: 19,
  SWITCH_MOUTH_LAMP: 22,
  PLAY_AUDIO: 23,
  STOP_AUDIO: 24,
  CHANGE_VOLUME: 28,
  FACE_RECOGNISE_TASK: 8,
  PLAY_CUSTOM_ACTION: 37,
  SPEECH_RECOGNISE: 35,
  STOP_SPEECH: 39,
};

const body = {
  tts(text, type = 1) {
    const parts = [];
    if (text !== undefined && text !== null && text !== '') parts.push(fString(1, text));
    parts.push(fVarint(2, type));
    return Buffer.concat(parts);
  },
  speakUrl(url, volume = 1) {
    const cloud = Buffer.concat([fString(1, url), fVarint(2, 2)]);
    return Buffer.concat([fBytes(1, cloud), fFloat(2, volume)]);
  },
  action(name) {
    return fString(1, name);
  },
  expression(name, dirType = 0) {
    return Buffer.concat([fString(1, name), fVarint(2, dirType)]);
  },
  behavior(name, eventType = 1) {
    return Buffer.concat([fString(1, name), fVarint(2, eventType)]);
  },
  volume(value) {
    return fFloat(1, Math.max(0, Math.min(1, Number(value) || 0)));
  },
  speech(timeLimitMs, asrText = '') {
    const parts = [fVarint(1, Math.max(1000, Number(timeLimitMs) || 8000))];
    if (asrText) parts.push(fString(2, asrText));
    return Buffer.concat(parts);
  },
  faceDetect(timeoutMs) {
    return fVarint(1, Math.max(1000, Number(timeoutMs) || 5000));
  },
  customAction(name) {
    return fString(1, name);
  },
  empty() {
    return Buffer.alloc(0);
  },
};

function parseBoolResponse(buf) {
  const f = decodeFields(buf);
  return { isSuccess: !!first(f, 1), resultCode: Number(first(f, 2) || 0) };
}

function parseSpeechResponse(buf) {
  const f = decodeFields(buf);
  return { isSuccess: !!first(f, 1), resultCode: Number(first(f, 2) || 0), text: strValue(first(f, 3)) };
}

function parseFaceCount(buf) {
  const f = decodeFields(buf);
  return { count: Number(first(f, 1) || 0), isSuccess: !!first(f, 2), resultCode: Number(first(f, 3) || 0) };
}

function parseFaceRecognise(buf) {
  const f = decodeFields(buf);
  const faces = [];
  for (const item of f.filter((x) => x.field === 1 && x.wire === 2)) {
    const ff = decodeFields(Buffer.from(item.value));
    faces.push({
      id: strValue(first(ff, 1)),
      name: strValue(first(ff, 2)),
      gender: Number(first(ff, 3) || 0),
      age: Number(first(ff, 4) || 0),
    });
  }
  return { faces, isSuccess: !!first(f, 2), resultCode: Number(first(f, 3) || 0) };
}

function parseRunWheel(buf) {
  const f = decodeFields(buf);
  return { resultCode: Number(first(f, 1) || 0), message: strValue(first(f, 2)) };
}

module.exports = {
  CMD, encodeMessage, decodeMessage, encodeBase64, decodeBase64, decodeFields, first, strValue,
  body, parseBoolResponse, parseSpeechResponse, parseFaceCount, parseFaceRecognise, parseRunWheel,
  fString, fVarint, fBytes, fFloat,
};
