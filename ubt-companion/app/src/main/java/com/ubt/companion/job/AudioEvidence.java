package com.ubt.companion.job;

/** Pure helpers for A8 ask audio evidence (16k mono 16-bit PCM -> WAV). */
public final class AudioEvidence {
    public static final int SAMPLE_RATE = 16000;
    public static final int CHANNELS = 1;
    public static final int BITS = 16;

    private AudioEvidence() {
    }

    public static byte[] pcmToWav(byte[] pcm, int sampleRate, int channels, int bits) {
        int dataLen = pcm == null ? 0 : pcm.length;
        byte[] out = new byte[44 + dataLen];
        writeAscii(out, 0, "RIFF");
        writeIntLE(out, 4, 36 + dataLen);
        writeAscii(out, 8, "WAVE");
        writeAscii(out, 12, "fmt ");
        writeIntLE(out, 16, 16);
        writeShortLE(out, 20, 1);
        writeShortLE(out, 22, channels);
        writeIntLE(out, 24, sampleRate);
        writeIntLE(out, 28, sampleRate * channels * (bits / 8));
        writeShortLE(out, 32, channels * (bits / 8));
        writeShortLE(out, 34, bits);
        writeAscii(out, 36, "data");
        writeIntLE(out, 40, dataLen);
        if (dataLen > 0) {
            System.arraycopy(pcm, 0, out, 44, dataLen);
        }
        return out;
    }

    public static int durationMs(int pcmBytes, int sampleRate, int channels, int bits) {
        if (pcmBytes <= 0 || sampleRate <= 0 || channels <= 0 || bits <= 0) {
            return 0;
        }
        float bytesPerSec = sampleRate * channels * (bits / 8f);
        return Math.round(pcmBytes * 1000f / bytesPerSec);
    }

    public static String newId(long now, String suffix) {
        String s = suffix == null ? "" : suffix.replaceAll("[^A-Za-z0-9]", "");
        if (s.isEmpty()) {
            s = "0";
        }
        if (s.length() > 4) {
            s = s.substring(0, 4);
        }
        return "ask-" + now + "-" + s;
    }

    /** Only generated ids are accepted; prevents path traversal on download. */
    public static boolean validId(String id) {
        return id != null && id.matches("ask-[0-9]{1,20}-[A-Za-z0-9]{1,8}");
    }

    private static void writeAscii(byte[] out, int off, String s) {
        for (int i = 0; i < s.length(); i++) {
            out[off + i] = (byte) s.charAt(i);
        }
    }

    private static void writeIntLE(byte[] out, int off, int v) {
        out[off] = (byte) (v & 0xff);
        out[off + 1] = (byte) ((v >> 8) & 0xff);
        out[off + 2] = (byte) ((v >> 16) & 0xff);
        out[off + 3] = (byte) ((v >> 24) & 0xff);
    }

    private static void writeShortLE(byte[] out, int off, int v) {
        out[off] = (byte) (v & 0xff);
        out[off + 1] = (byte) ((v >> 8) & 0xff);
    }
}
