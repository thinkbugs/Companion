package com.ubt.companion.app;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.util.Base64;

import java.io.ByteArrayOutputStream;
import java.util.concurrent.atomic.AtomicBoolean;

/** Records 16bit mono PCM and returns a standards-compliant WAV as base64. */
public class WavRecorder {
    public interface Callback {
        void onStarted();
        void onStopped(String base64, long durationMs);
        void onError(String message);
    }

    private AudioRecord record;
    private Thread worker;
    private volatile boolean running;
    private final AtomicBoolean finished = new AtomicBoolean(true);
    private ByteArrayOutputStream pcm;
    private int sampleRate = 16000;
    private Callback callback;

    public synchronized void start(int rate, int maxMs, Callback cb) {
        stop();
        this.sampleRate = rate > 0 ? rate : 16000;
        this.callback = cb;
        finished.set(false);
        int min = AudioRecord.getMinBufferSize(this.sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (min <= 0) min = this.sampleRate;
        int bufSize = Math.max(min * 2, this.sampleRate);
        try {
            record = new AudioRecord(MediaRecorder.AudioSource.MIC, this.sampleRate,
                    AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize);
        } catch (Exception e) {
            record = null;
        }
        if (record == null || record.getState() != AudioRecord.STATE_INITIALIZED) {
            release();
            finished.set(true);
            if (cb != null) cb.onError("无法打开麦克风");
            return;
        }
        pcm = new ByteArrayOutputStream(Math.max(this.sampleRate * 2, 4096));
        running = true;
        try {
            record.startRecording();
        } catch (Exception e) {
            running = false;
            release();
            finished.set(true);
            if (cb != null) cb.onError("录音启动失败");
            return;
        }
        final long limit = maxMs > 0 ? maxMs : 60000;
        final long startedAt = System.currentTimeMillis();
        worker = new Thread(new Runnable() {
            public void run() {
                byte[] buf = new byte[4096];
                while (running) {
                    int n;
                    try {
                        n = record.read(buf, 0, buf.length);
                    } catch (Exception e) {
                        break;
                    }
                    if (n > 0) {
                        synchronized (WavRecorder.this) {
                            if (pcm != null) pcm.write(buf, 0, n);
                        }
                    } else if (n < 0) {
                        break;
                    }
                    if (System.currentTimeMillis() - startedAt >= limit) break;
                }
                finish(false);
            }
        }, "ubt-wav-recorder");
        worker.start();
        if (cb != null) cb.onStarted();
    }

    public void stop() {
        running = false;
        finish(true);
    }

    private void finish(boolean fromUi) {
        if (!finished.compareAndSet(false, true)) return;
        running = false;
        try {
            if (record != null && record.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) record.stop();
        } catch (Exception e) { /* already stopped */ }
        if (fromUi && worker != null && Thread.currentThread() != worker) {
            try { worker.join(800); } catch (Exception e) { /* ignore */ }
        }
        release();
        byte[] raw = new byte[0];
        synchronized (this) {
            if (pcm != null) raw = pcm.toByteArray();
            pcm = null;
        }
        if (callback != null) {
            if (raw.length < 320) {
                callback.onError("录音时间太短");
            } else {
                byte[] wav = wrapWav(raw);
                String b64 = Base64.encodeToString(wav, Base64.NO_WRAP);
                long duration = (long) raw.length * 1000L / (sampleRate * 2L);
                callback.onStopped(b64, duration);
            }
        }
        callback = null;
    }

    private void release() {
        if (record != null) {
            try { record.release(); } catch (Exception e) { /* ignore */ }
            record = null;
        }
    }

    private byte[] wrapWav(byte[] data) {
        int len = data.length;
        byte[] out = new byte[44 + len];
        ascii(out, 0, "RIFF");
        int32(out, 4, 36 + len);
        ascii(out, 8, "WAVE");
        ascii(out, 12, "fmt ");
        int32(out, 16, 16);
        int16(out, 20, 1);
        int16(out, 22, 1);
        int32(out, 24, sampleRate);
        int32(out, 28, sampleRate * 2);
        int16(out, 32, 2);
        int16(out, 34, 16);
        ascii(out, 36, "data");
        int32(out, 40, len);
        System.arraycopy(data, 0, out, 44, len);
        return out;
    }

    private static void ascii(byte[] b, int off, String s) {
        for (int i = 0; i < s.length(); i++) b[off + i] = (byte) s.charAt(i);
    }

    private static void int32(byte[] b, int off, int v) {
        b[off] = (byte) (v & 0xff);
        b[off + 1] = (byte) ((v >> 8) & 0xff);
        b[off + 2] = (byte) ((v >> 16) & 0xff);
        b[off + 3] = (byte) ((v >> 24) & 0xff);
    }

    private static void int16(byte[] b, int off, int v) {
        b[off] = (byte) (v & 0xff);
        b[off + 1] = (byte) ((v >> 8) & 0xff);
    }
}
