package com.ubt.companion.job;

/** Pure 16-bit mono PCM linear resampler / downmix helpers (0.9.164). */
public final class PcmResampler {
    private PcmResampler() {
    }

    public static byte[] resample16kTo48k(byte[] pcm16k) {
        return resampleMono(pcm16k, 16000, 48000);
    }

    public static byte[] resampleMono(byte[] pcm, int inRate, int outRate) {
        if (pcm == null || pcm.length < 2 || inRate <= 0 || outRate <= 0) {
            return new byte[0];
        }
        int inSamples = pcm.length / 2;
        if (inRate == outRate) {
            byte[] out = new byte[inSamples * 2];
            System.arraycopy(pcm, 0, out, 0, out.length);
            return out;
        }
        int outSamples = (int) Math.round((double) inSamples * outRate / inRate);
        if (outSamples <= 0) {
            return new byte[0];
        }
        byte[] out = new byte[outSamples * 2];
        for (int i = 0; i < outSamples; i++) {
            double pos = (double) i * inRate / outRate;
            int idx = (int) Math.floor(pos);
            double frac = pos - idx;
            int s0 = sample(pcm, Math.min(idx, inSamples - 1));
            int s1 = sample(pcm, Math.min(idx + 1, inSamples - 1));
            int v = (int) Math.round(s0 + (s1 - s0) * frac);
            if (v > 32767) {
                v = 32767;
            } else if (v < -32768) {
                v = -32768;
            }
            out[i * 2] = (byte) (v & 0xff);
            out[i * 2 + 1] = (byte) ((v >> 8) & 0xff);
        }
        return out;
    }

    /** Downmixes interleaved PCM16 to mono. */
    public static byte[] downmixToMono(byte[] pcm, int channels) {
        if (pcm == null || channels <= 1) {
            return pcm == null ? new byte[0] : pcm;
        }
        int frame = channels * 2;
        int frames = pcm.length / frame;
        byte[] out = new byte[frames * 2];
        for (int i = 0; i < frames; i++) {
            int sum = 0;
            for (int c = 0; c < channels; c++) {
                sum += sample(pcm, i * channels + c);
            }
            int v = sum / channels;
            out[i * 2] = (byte) (v & 0xff);
            out[i * 2 + 1] = (byte) ((v >> 8) & 0xff);
        }
        return out;
    }

    private static int sample(byte[] pcm, int sampleIndex) {
        int i = sampleIndex * 2;
        if (i < 0 || i + 1 >= pcm.length) {
            return 0;
        }
        int lo = pcm[i] & 0xff;
        int hi = pcm[i + 1];
        return (short) ((hi << 8) | lo);
    }
}
