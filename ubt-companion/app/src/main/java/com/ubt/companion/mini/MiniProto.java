package com.ubt.companion.mini;

import java.io.ByteArrayOutputStream;
import java.io.UnsupportedEncodingException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Hand-rolled protobuf encoding for the few Alpha Mini messages we need. */
public final class MiniProto {

    private MiniProto() {
    }

    public static final class Header {
        public String id = "";
        public int target;
        public int command;
    }

    public static final class Frame {
        public Header header = new Header();
        public byte[] body = new byte[0];
        public Map<Integer, Long> varints = new HashMap<>();
        public Map<Integer, String> strings = new HashMap<>();

        public long getLong(int field, long def) {
            Long v = varints.get(field);
            return v == null ? def : v;
        }

        public String getString(int field, String def) {
            String v = strings.get(field);
            return v == null ? def : v;
        }
    }

    static byte[] varint(long value) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        while (true) {
            long b = value & 0x7F;
            value >>>= 7;
            if (value != 0) {
                out.write((int) (b | 0x80));
            } else {
                out.write((int) b);
                return out.toByteArray();
            }
        }
    }

    static byte[] tag(int field, int wire) {
        return varint(((long) field << 3) | wire);
    }

    public static byte[] str(int field, String value) {
        if (value == null) {
            value = "";
        }
        byte[] bytes;
        try {
            bytes = value.getBytes("UTF-8");
        } catch (UnsupportedEncodingException e) {
            bytes = value.getBytes();
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(tag(field, 2), 0, tag(field, 2).length);
        byte[] len = varint(bytes.length);
        out.write(len, 0, len.length);
        out.write(bytes, 0, bytes.length);
        return out.toByteArray();
    }

    public static byte[] int32(int field, int value) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] t = tag(field, 0);
        out.write(t, 0, t.length);
        byte[] v = varint(value);
        out.write(v, 0, v.length);
        return out.toByteArray();
    }

    public static byte[] bool(int field, boolean value) {
        return int32(field, value ? 1 : 0);
    }

    public static byte[] float32(int field, float value) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] t = tag(field, 5);
        out.write(t, 0, t.length);
        int bits = Float.floatToIntBits(value);
        out.write(bits & 0xFF);
        out.write((bits >>> 8) & 0xFF);
        out.write((bits >>> 16) & 0xFF);
        out.write((bits >>> 24) & 0xFF);
        return out.toByteArray();
    }

    static byte[] bytesField(int field, byte[] value) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] t = tag(field, 2);
        out.write(t, 0, t.length);
        byte[] len = varint(value.length);
        out.write(len, 0, len.length);
        out.write(value, 0, value.length);
        return out.toByteArray();
    }

    static byte[] concat(byte[]... parts) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (byte[] p : parts) {
            out.write(p, 0, p.length);
        }
        return out.toByteArray();
    }

    public static byte[] message(String id, int command, byte[] body) {
        byte[] header = concat(str(1, id), int32(3, command));
        return concat(bytesField(1, header), bytesField(2, body));
    }

    public static List<byte[]> messages(byte[] data, int field) {
        List<byte[]> out = new ArrayList<byte[]>();
        int[] off = {0};
        while (off[0] < data.length) {
            long key;
            try {
                key = readVarint(data, off);
            } catch (RuntimeException e) {
                break;
            }
            int f = (int) (key >>> 3);
            int wire = (int) (key & 7);
            if (wire == 0) {
                try {
                    readVarint(data, off);
                } catch (RuntimeException e) {
                    break;
                }
            } else if (wire == 2) {
                int len;
                try {
                    len = (int) readVarint(data, off);
                } catch (RuntimeException e) {
                    break;
                }
                if (len < 0 || off[0] + len > data.length) {
                    break;
                }
                if (f == field) {
                    byte[] v = new byte[len];
                    System.arraycopy(data, off[0], v, 0, len);
                    out.add(v);
                }
                off[0] += len;
            } else if (wire == 5) {
                off[0] += 4;
            } else if (wire == 1) {
                off[0] += 8;
            } else {
                break;
            }
        }
        return out;
    }

    public static List<String> strings(byte[] data, int field) {
        List<String> out = new ArrayList<String>();
        for (byte[] b : messages(data, field)) {
            out.add(new String(b));
        }
        return out;
    }

    public static String fieldString(byte[] data, int field, String def) {
        List<String> list = strings(data, field);
        return list.isEmpty() ? def : list.get(0);
    }

    public static long fieldLong(byte[] data, int field, long def) {
        int[] off = {0};
        while (off[0] < data.length) {
            long key;
            try {
                key = readVarint(data, off);
            } catch (RuntimeException e) {
                break;
            }
            int f = (int) (key >>> 3);
            int wire = (int) (key & 7);
            if (wire == 0) {
                long v;
                try {
                    v = readVarint(data, off);
                } catch (RuntimeException e) {
                    break;
                }
                if (f == field) {
                    return v;
                }
            } else if (wire == 2) {
                int len;
                try {
                    len = (int) readVarint(data, off);
                } catch (RuntimeException e) {
                    break;
                }
                if (len < 0 || off[0] + len > data.length) {
                    break;
                }
                off[0] += len;
            } else if (wire == 5) {
                off[0] += 4;
            } else if (wire == 1) {
                off[0] += 8;
            } else {
                break;
            }
        }
        return def;
    }

    public static Frame parse(byte[] data) {
        Frame frame = new Frame();
        int[] off = {0};
        while (off[0] < data.length) {
            long key = readVarint(data, off);
            int field = (int) (key >>> 3);
            int wire = (int) (key & 7);
            if (wire == 0) {
                frame.varints.put(field, readVarint(data, off));
            } else if (wire == 2) {
                int len = (int) readVarint(data, off);
                if (len < 0 || off[0] + len > data.length) {
                    break;
                }
                byte[] value = new byte[len];
                System.arraycopy(data, off[0], value, 0, len);
                off[0] += len;
                if (field == 1) {
                    parseHeader(value, frame.header);
                } else if (field == 2) {
                    frame.body = value;
                } else {
                    frame.varints.put(field, (long) len);
                }
            } else if (wire == 5) {
                off[0] += 4;
            } else if (wire == 1) {
                off[0] += 8;
            } else {
                break;
            }
        }
        parseBody(frame);
        return frame;
    }

    private static void parseHeader(byte[] data, Header header) {
        int[] off = {0};
        while (off[0] < data.length) {
            long key = readVarint(data, off);
            int field = (int) (key >>> 3);
            int wire = (int) (key & 7);
            if (wire == 0) {
                long v = readVarint(data, off);
                if (field == 2) {
                    header.target = (int) v;
                } else if (field == 3) {
                    header.command = (int) v;
                }
            } else if (wire == 2) {
                int len = (int) readVarint(data, off);
                if (len < 0 || off[0] + len > data.length) {
                    return;
                }
                if (field == 1) {
                    header.id = new String(data, off[0], len);
                }
                off[0] += len;
            } else {
                return;
            }
        }
    }

    private static void parseBody(Frame frame) {
        byte[] data = frame.body;
        int[] off = {0};
        while (off[0] < data.length) {
            long key;
            try {
                key = readVarint(data, off);
            } catch (RuntimeException e) {
                return;
            }
            int field = (int) (key >>> 3);
            int wire = (int) (key & 7);
            if (wire == 0) {
                frame.varints.put(field, readVarint(data, off));
            } else if (wire == 2) {
                int len = (int) readVarint(data, off);
                if (len < 0 || off[0] + len > data.length) {
                    return;
                }
                String s = new String(data, off[0], len);
                off[0] += len;
                if (isPrintable(s)) {
                    frame.strings.put(field, s);
                }
            } else if (wire == 5) {
                off[0] += 4;
            } else if (wire == 1) {
                off[0] += 8;
            } else {
                return;
            }
        }
    }

    private static boolean isPrintable(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c < 0x20 && c != '\n' && c != '\r' && c != '\t') {
                return false;
            }
        }
        return true;
    }

    private static long readVarint(byte[] data, int[] off) {
        long result = 0;
        int shift = 0;
        while (true) {
            if (off[0] >= data.length) {
                throw new RuntimeException("truncated varint");
            }
            int b = data[off[0]++] & 0xFF;
            result |= (long) (b & 0x7F) << shift;
            if ((b & 0x80) == 0) {
                return result;
            }
            shift += 7;
            if (shift > 63) {
                throw new RuntimeException("varint too long");
            }
        }
    }
}
