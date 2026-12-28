package com.ubt.companion.job;

/** Length-prefixed PCM16 frame codec: 2-byte big-endian length + raw PCM16LE bytes (0.9.164). */
public final class AudioFrameCodec {
    public static final int MAX_FRAME_BYTES = 8192;
    public static final int FRAME_BYTES_20MS_16K = 640;

    private AudioFrameCodec() {
    }

    public static byte[] encode(byte[] pcm) {
        if (pcm == null) {
            pcm = new byte[0];
        }
        if (pcm.length > MAX_FRAME_BYTES) {
            throw new IllegalArgumentException("pcm frame too large: " + pcm.length);
        }
        byte[] out = new byte[2 + pcm.length];
        out[0] = (byte) ((pcm.length >> 8) & 0xff);
        out[1] = (byte) (pcm.length & 0xff);
        if (pcm.length > 0) {
            System.arraycopy(pcm, 0, out, 2, pcm.length);
        }
        return out;
    }

    public static double rms(byte[] pcm) {
        if (pcm == null || pcm.length < 2) {
            return 0.0;
        }
        int n = pcm.length / 2;
        double sum = 0.0;
        for (int i = 0; i < n; i++) {
            int lo = pcm[i * 2] & 0xff;
            int hi = pcm[i * 2 + 1];
            short s = (short) ((hi << 8) | lo);
            sum += (double) s * (double) s;
        }
        return Math.sqrt(sum / n);
    }

    public static final class Decoder {
        private byte[] buf = new byte[4096];
        private int len = 0;
        public int malformed = 0;

        public void append(byte[] data) {
            if (data == null || data.length == 0) {
                return;
            }
            ensure(len + data.length);
            System.arraycopy(data, 0, buf, len, data.length);
            len += data.length;
        }

        private void ensure(int cap) {
            if (cap <= buf.length) {
                return;
            }
            int n = buf.length;
            while (n < cap) {
                n *= 2;
            }
            byte[] next = new byte[n];
            System.arraycopy(buf, 0, next, 0, len);
            buf = next;
        }

        /** Returns the next complete PCM frame, or null when more bytes are needed. */
        public byte[] next() {
            if (len < 2) {
                return null;
            }
            int size = ((buf[0] & 0xff) << 8) | (buf[1] & 0xff);
            if (size <= 0 || size > MAX_FRAME_BYTES) {
                malformed++;
                len = 0;
                return null;
            }
            if (len < 2 + size) {
                return null;
            }
            byte[] out = new byte[size];
            System.arraycopy(buf, 2, out, 0, size);
            int rest = len - (2 + size);
            if (rest > 0) {
                System.arraycopy(buf, 2 + size, buf, 0, rest);
            }
            len = rest;
            return out;
        }

        public int buffered() {
            return len;
        }

        public void reset() {
            len = 0;
        }
    }
}
