package com.ubt.companion;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaPlayer;
import android.media.MediaRecorder;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;

public class ProbeAudio {
    public static final String TAG = "UbProbe";

    public static void record(final int seconds, final String path) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                int rate = 16000;
                AudioRecord rec = null;
                try {
                    int min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                    Log.i(TAG, "minBuf=" + min);
                    rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, rate,
                            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min * 2, 6400));
                    Log.i(TAG, "state=" + rec.getState());
                    if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                        Log.i(TAG, "record init failed");
                        return;
                    }
                    rec.startRecording();
                    short[] buf = new short[1600];
                    FileOutputStream fos = new FileOutputStream(new File(path));
                    long end = System.currentTimeMillis() + seconds * 1000L;
                    int chunk = 0;
                    while (System.currentTimeMillis() < end) {
                        int n = rec.read(buf, 0, buf.length);
                        if (n <= 0) {
                            Log.i(TAG, "read=" + n);
                            break;
                        }
                        long sum = 0;
                        int peak = 0;
                        for (int i = 0; i < n; i++) {
                            sum += (long) buf[i] * buf[i];
                            int a = Math.abs(buf[i]);
                            if (a > peak) peak = a;
                        }
                        double rms = Math.sqrt(sum / (double) n);
                        chunk++;
                        if (chunk % 5 == 1) {
                            Log.i(TAG, String.format("chunk %d rms=%.1f peak=%d", chunk, rms, peak));
                        }
                        byte[] b = new byte[n * 2];
                        for (int i = 0; i < n; i++) {
                            b[i * 2] = (byte) (buf[i] & 0xff);
                            b[i * 2 + 1] = (byte) ((buf[i] >> 8) & 0xff);
                        }
                        fos.write(b);
                    }
                    fos.close();
                    rec.stop();
                    rec.release();
                    rec = null;
                    Log.i(TAG, "record done " + path + " chunks=" + chunk);
                } catch (Throwable t) {
                    Log.i(TAG, "record error " + t);
                } finally {
                    if (rec != null) {
                        try { rec.release(); } catch (Throwable ignored) { }
                    }
                }
            }
        }).start();
    }

    public static void play(final String path) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                MediaPlayer mp = null;
                try {
                    mp = new MediaPlayer();
                    final MediaPlayer player = mp;
                    mp.setDataSource(path);
                    mp.prepare();
                    Log.i(TAG, "play dur=" + mp.getDuration() + " path=" + path);
                    mp.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                        @Override
                        public void onCompletion(MediaPlayer m) {
                            Log.i(TAG, "play done");
                            try { m.release(); } catch (Throwable ignored) { }
                        }
                    });
                    mp.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                        @Override
                        public boolean onError(MediaPlayer m, int what, int extra) {
                            Log.i(TAG, "play onError what=" + what + " extra=" + extra);
                            try { m.release(); } catch (Throwable ignored) { }
                            return true;
                        }
                    });
                    mp.start();
                } catch (Throwable t) {
                    Log.i(TAG, "play error " + t);
                    if (mp != null) {
                        try { mp.release(); } catch (Throwable ignored) { }
                    }
                }
            }
        }).start();
    }
}
