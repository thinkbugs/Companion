package com.ubt.companion;

import android.content.Context;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.util.Log;

import com.ubt.companion.job.PcmResampler;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/** Decodes an audio file (e.g. Qwen TTS mp3) to mono PCM16 at target sample rate (0.9.164). */
public final class PcmDecoder {
    private static final String TAG = "UbPcmDec";
    public static volatile String lastError = "";

    private PcmDecoder() {
    }

    /** Decodes raw bytes: RIFF/WAVE PCM16 directly, otherwise writes temp file for MediaCodec. */
    public static byte[] decodeBytesToMonoPcm16(Context ctx, byte[] data, int targetRate) {
        if (data == null || data.length < 12) {
            lastError = "bytes_short";
            return new byte[0];
        }
        if (data[0] == 'R' && data[1] == 'I' && data[2] == 'F' && data[3] == 'F') {
            return decodeWavToMonoPcm16(data, targetRate);
        }
        try {
            File f = new File(ctx.getCacheDir(), "tts_fallback.bin");
            java.io.FileOutputStream fos = new java.io.FileOutputStream(f);
            fos.write(data);
            fos.close();
            return decodeToMonoPcm16(f, targetRate);
        } catch (Throwable e) {
            lastError = "bytes_write:" + e.getMessage();
            return new byte[0];
        }
    }

    public static byte[] decodeWavToMonoPcm16(byte[] b, int targetRate) {
        lastError = "";
        try {
            int off = 12;
            int fmt = 0, channels = 1, rate = 16000, bits = 16;
            byte[] pcm = null;
            while (off + 8 <= b.length) {
                String id = new String(b, off, 4, "ISO-8859-1");
                int size = (b[off + 4] & 0xff) | ((b[off + 5] & 0xff) << 8)
                        | ((b[off + 6] & 0xff) << 16) | ((b[off + 7] & 0xff) << 24);
                int bodyOff = off + 8;
                if ("fmt ".equals(id) && bodyOff + 16 <= b.length) {
                    fmt = (b[bodyOff] & 0xff) | ((b[bodyOff + 1] & 0xff) << 8);
                    channels = (b[bodyOff + 2] & 0xff) | ((b[bodyOff + 3] & 0xff) << 8);
                    rate = (b[bodyOff + 4] & 0xff) | ((b[bodyOff + 5] & 0xff) << 8)
                            | ((b[bodyOff + 6] & 0xff) << 16) | ((b[bodyOff + 7] & 0xff) << 24);
                    bits = (b[bodyOff + 14] & 0xff) | ((b[bodyOff + 15] & 0xff) << 8);
                } else if ("data".equals(id)) {
                    int len = Math.min(size, b.length - bodyOff);
                    pcm = new byte[Math.max(0, len)];
                    System.arraycopy(b, bodyOff, pcm, 0, pcm.length);
                    break;
                }
                off = bodyOff + size + (size & 1);
            }
            if (pcm == null || pcm.length == 0) {
                lastError = "wav_no_data";
                return new byte[0];
            }
            if (fmt != 1 || bits != 16) {
                lastError = "wav_format_" + fmt + "_" + bits;
                return new byte[0];
            }
            byte[] mono = PcmResampler.downmixToMono(pcm, channels);
            if (targetRate > 0 && rate > 0 && rate != targetRate) {
                mono = PcmResampler.resampleMono(mono, rate, targetRate);
            }
            Log.i(TAG, "decoded wav bytes=" + pcm.length + " rate=" + rate + " ch=" + channels
                    + " -> " + mono.length + "@" + targetRate);
            return mono;
        } catch (Throwable e) {
            lastError = "wav_error:" + e.getMessage();
            return new byte[0];
        }
    }

    public static byte[] decodeToMonoPcm16(File file, int targetRate) {
        lastError = "";
        if (file == null || !file.isFile() || file.length() <= 0) {
            lastError = "file_missing";
            return new byte[0];
        }
        MediaExtractor extractor = null;
        MediaCodec codec = null;
        try {
            extractor = new MediaExtractor();
            extractor.setDataSource(file.getAbsolutePath());
            int track = -1;
            MediaFormat fmt = null;
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat f = extractor.getTrackFormat(i);
                String mime = f.getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("audio/")) {
                    track = i;
                    fmt = f;
                    break;
                }
            }
            if (track < 0 || fmt == null) {
                lastError = "no_audio_track";
                return new byte[0];
            }
            extractor.selectTrack(track);
            String mime = fmt.getString(MediaFormat.KEY_MIME);
            int inRate = fmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)
                    ? fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE) : 16000;
            int channels = fmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)
                    ? fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT) : 1;
            codec = MediaCodec.createDecoderByType(mime);
            codec.configure(fmt, null, null, 0);
            codec.start();
            ByteArrayOutputStream pcmOut = new ByteArrayOutputStream();
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean inputDone = false;
            boolean outputDone = false;
            int idle = 0;
            long deadline = System.currentTimeMillis() + 15000;
            while (!outputDone && System.currentTimeMillis() < deadline) {
                if (!inputDone) {
                    int inIdx = codec.dequeueInputBuffer(10000);
                    if (inIdx >= 0) {
                        ByteBuffer inBuf = codec.getInputBuffer(inIdx);
                        int size = extractor.readSampleData(inBuf, 0);
                        if (size < 0) {
                            codec.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            inputDone = true;
                        } else {
                            long pts = extractor.getSampleTime();
                            codec.queueInputBuffer(inIdx, 0, size, pts, 0);
                            extractor.advance();
                        }
                        idle = 0;
                    }
                }
                int outIdx = codec.dequeueOutputBuffer(info, 10000);
                if (outIdx >= 0) {
                    if (info.size > 0) {
                        ByteBuffer outBuf = codec.getOutputBuffer(outIdx);
                        if (outBuf != null) {
                            byte[] chunk = new byte[info.size];
                            outBuf.position(info.offset);
                            outBuf.limit(info.offset + info.size);
                            outBuf.get(chunk);
                            pcmOut.write(chunk);
                        }
                    }
                    codec.releaseOutputBuffer(outIdx, false);
                    idle = 0;
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                        outputDone = true;
                    }
                } else if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat of = codec.getOutputFormat();
                    if (of.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                        inRate = of.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                    }
                    if (of.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                        channels = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                    }
                } else if (outIdx == MediaCodec.INFO_TRY_AGAIN_LATER) {
                    idle++;
                    if (inputDone && idle > 30) {
                        break;
                    }
                }
            }
            byte[] raw = pcmOut.toByteArray();
            if (raw.length == 0) {
                lastError = "empty_pcm_in=" + inRate + " ch=" + channels + " mime=" + mime;
                return new byte[0];
            }
            byte[] mono = PcmResampler.downmixToMono(raw, channels);
            if (targetRate > 0 && targetRate != inRate) {
                mono = PcmResampler.resampleMono(mono, inRate, targetRate);
            }
            Log.i(TAG, "decoded " + file.getName() + " bytes=" + raw.length + " rate=" + inRate
                    + " ch=" + channels + " -> " + mono.length + "@" + targetRate);
            return mono;
        } catch (Throwable e) {
            lastError = e.getClass().getSimpleName() + ": " + e.getMessage();
            Log.w(TAG, "decode failed: " + lastError);
            return new byte[0];
        } finally {
            try {
                if (codec != null) {
                    codec.stop();
                    codec.release();
                }
            } catch (Throwable ignored) {
            }
            try {
                if (extractor != null) {
                    extractor.release();
                }
            } catch (Throwable ignored) {
            }
        }
    }
}
