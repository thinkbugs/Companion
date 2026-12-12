package com.ubt.companion;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.AutomaticGainControl;
import android.media.audiofx.NoiseSuppressor;
import android.os.Build;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.util.ArrayDeque;

/**
 * Continuous 16k mono capture with hardware AEC, adaptive VAD, endpointing
 * and semantic barge-in detection. One AudioRecord session for the lifetime
 * of the engine so AEC stays effective across turns.
 */
public final class VoiceEngine {
    private static final String TAG = "UbVoice";
    private static final int RATE = 16000;
    private static final int FRAME = 800; // 50 ms

    public interface Listener {
        void onUtterance(byte[] pcm, int durationMs);

        /** Candidate speech captured while TTS is playing; caller must confirm it is not echo. */
        void onBargeCandidate(byte[] pcm, int durationMs);
    }

    public interface PcmTap {
        void onPcm(byte[] pcm);
    }

    private volatile PcmTap pcmTap;

    public void setPcmTap(PcmTap tap) {
        this.pcmTap = tap;
    }

    private final Listener listener;
    private volatile int vadRms;
    private volatile int endSilenceMs = 600;
    private volatile int bargeEndSilenceMs = 350;
    private volatile int bargeMinRms = 900;
    private volatile int bargeInMs = 200;
    private volatile int maxUtteranceMs = 12000;
    private volatile int minUtteranceMs = 500;
    private volatile boolean running;
    private volatile boolean paused;
    private volatile int forcedSource = 0;
    private volatile String aecMode = "soft";
    private volatile boolean speaking;
    private volatile double noiseFloor = 220;
    private volatile double lastRms = -1;
    private volatile int lastPeak = 0;
    private volatile int lastSilentReopens = 0;
    private volatile int lastSource = 0;
    private Thread thread;
    private AudioRecord rec;
    private AcousticEchoCanceler aec;
    private NoiseSuppressor ns;
    private AutomaticGainControl agc;
    private volatile boolean aecEnabled;
    private long spokenAt;
    private volatile long ignoreUntil;
    private volatile KwsEngine kws;
    private volatile KwsEngine kwsExtra;
    private volatile KwsEngine kwsStop;
    private volatile boolean musicMode;
    private final ByteArrayOutputStream sampleBuffer = new ByteArrayOutputStream();
    private volatile boolean sampling;
    private volatile int sampleSavedBytes;
    private File sampleFile;
    private int sampleTarget;

    public void setKws(KwsEngine engine) {
        this.kws = engine;
    }

    public KwsEngine getKws() {
        return kws;
    }

    public void setKwsExtra(KwsEngine engine) {
        kwsExtra = engine;
    }

    public KwsEngine getKwsExtra() {
        return kwsExtra;
    }

    public void setKwsStop(KwsEngine engine) {
        kwsStop = engine;
    }

    public void setMusicMode(boolean value) {
        if (musicMode != value) {
            musicMode = value;
            Log.i(TAG, "music mode=" + value);
        }
    }

    public boolean isMusicMode() {
        return musicMode;
    }

    /** Tee the live microphone (same AEC/VAD stream) into a 16k mono WAV for voice cloning. */
    public synchronized boolean startSample(File out, int seconds) {
        if (sampling || out == null) {
            return false;
        }
        int sec = Math.max(5, Math.min(30, seconds));
        sampleFile = out;
        sampleTarget = sec * RATE * 2;
        sampleBuffer.reset();
        sampleSavedBytes = 0;
        sampling = true;
        Log.i(TAG, "sample start " + sec + "s -> " + out);
        return true;
    }

    public boolean isSampling() {
        return sampling;
    }

    public int sampleBytes() {
        return sampling ? sampleBuffer.size() : sampleSavedBytes;
    }

    private void appendSample(byte[] bytes) {
        if (!sampling) {
            return;
        }
        try {
            sampleBuffer.write(bytes);
        } catch (Exception ignored) {
        }
        if (sampleBuffer.size() >= sampleTarget) {
            finishSample();
        }
    }

    private synchronized void finishSample() {
        if (!sampling) {
            return;
        }
        sampling = false;
        try {
            byte[] pcm = sampleBuffer.toByteArray();
            if (pcm.length > sampleTarget) {
                pcm = java.util.Arrays.copyOf(pcm, sampleTarget);
            }
            FileOutputStream fos = new FileOutputStream(sampleFile);
            fos.write(wavHeader(pcm.length));
            fos.write(pcm);
            fos.close();
            sampleSavedBytes = pcm.length;
            Log.i(TAG, "sample saved " + pcm.length + "B -> " + sampleFile);
            CompanionService.setScreen("音色样本已录制，可下载");
        } catch (Throwable e) {
            Log.w(TAG, "sample save failed: " + e);
        }
        sampleBuffer.reset();
    }

    private static byte[] wavHeader(int dataLen) {
        byte[] h = new byte[44];
        int rate = RATE;
        int channels = 1;
        int bits = 16;
        h[0] = 'R'; h[1] = 'I'; h[2] = 'F'; h[3] = 'F';
        putInt(h, 4, 36 + dataLen);
        h[8] = 'W'; h[9] = 'A'; h[10] = 'V'; h[11] = 'E';
        h[12] = 'f'; h[13] = 'm'; h[14] = 't'; h[15] = ' ';
        putInt(h, 16, 16);
        putShort(h, 20, 1);
        putShort(h, 22, channels);
        putInt(h, 24, rate);
        putInt(h, 28, rate * channels * bits / 8);
        putShort(h, 32, channels * bits / 8);
        putShort(h, 34, bits);
        h[36] = 'd'; h[37] = 'a'; h[38] = 't'; h[39] = 'a';
        putInt(h, 40, dataLen);
        return h;
    }

    private static void putInt(byte[] b, int off, int v) {
        b[off] = (byte) (v & 0xFF);
        b[off + 1] = (byte) ((v >>> 8) & 0xFF);
        b[off + 2] = (byte) ((v >>> 16) & 0xFF);
        b[off + 3] = (byte) ((v >>> 24) & 0xFF);
    }

    private static void putShort(byte[] b, int off, int v) {
        b[off] = (byte) (v & 0xFF);
        b[off + 1] = (byte) ((v >>> 8) & 0xFF);
    }

    public VoiceEngine(int vadRms, Listener listener) {
        this.vadRms = Math.max(120, vadRms);
        this.listener = listener;
    }

    public void setVadRms(int value) {
        this.vadRms = Math.max(120, value);
    }

    public void setEndSilenceMs(int value) {
        this.endSilenceMs = Math.max(300, Math.min(1500, value));
    }

    public void setMaxUtteranceMs(int value) {
        this.maxUtteranceMs = Math.max(1500, Math.min(20000, value));
    }

    public void setBargeInMs(int value) {
        this.bargeInMs = Math.max(100, Math.min(800, value));
    }

    public void setBargeMinRms(int value) {
        this.bargeMinRms = Math.max(400, Math.min(3000, value));
    }

    public boolean isAecEnabled() {
        return aecEnabled;
    }

    public boolean isSpeaking() {
        return speaking;
    }

    public boolean isPaused() {
        return paused;
    }

    public void setSpeaking(boolean value) {
        speaking = value;
        long now = System.currentTimeMillis();
        if (value) {
            spokenAt = now;
            ignoreUntil = now + 250;
        } else {
            ignoreUntil = now + 600;
        }
    }

    public void setPaused(boolean value) {
        paused = value;
        if (value) {
            Log.i(TAG, "capture paused");
        }
    }

    public void setForcedSource(int source) {
        forcedSource = source;
    }

    public void setAecMode(String mode) {
        aecMode = "soft".equals(mode) || "off".equals(mode) ? mode : "hard";
    }

    public String getAecMode() {
        return aecMode;
    }

    public double getLastRms() {
        return lastRms;
    }

    public int getLastPeak() {
        return lastPeak;
    }

    public int getLastSilentReopens() {
        return lastSilentReopens;
    }

    public int getLastSource() {
        return lastSource;
    }

    public synchronized void start() {
        if (running) {
            return;
        }
        running = true;
        thread = new Thread(new Runnable() {
            @Override
            public void run() {
                captureLoop();
            }
        }, "voice-engine");
        thread.setDaemon(true);
        thread.start();
    }

    public synchronized void stop() {
        running = false;
        Thread t = thread;
        if (t != null) {
            try {
                t.join(1200);
            } catch (InterruptedException ignored) {
            }
        }
        release();
        KwsEngine k = kws;
        kws = null;
        if (k != null) {
            k.close();
        }
        KwsEngine k2 = kwsExtra;
        kwsExtra = null;
        if (k2 != null) {
            k2.close();
        }
        KwsEngine k3 = kwsStop;
        kwsStop = null;
        if (k3 != null) {
            k3.close();
        }
    }

    private void release() {
        try {
            if (aec != null) {
                aec.release();
            }
        } catch (Throwable ignored) {
        }
        try {
            if (ns != null) {
                ns.release();
            }
        } catch (Throwable ignored) {
        }
        try {
            if (agc != null) {
                agc.release();
            }
        } catch (Throwable ignored) {
        }
        aec = null;
        ns = null;
        agc = null;
        aecEnabled = false;
        try {
            if (rec != null) {
                rec.release();
            }
        } catch (Throwable ignored) {
        }
        rec = null;
    }

    private boolean open() {
        int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        int buf = Math.max(min * 2, FRAME * 2 * 4);
        int forced = forcedSource;
        boolean platformAec = !"soft".equals(aecMode) && !"off".equals(aecMode);
        int[] sources = forced != 0 ? new int[]{forced} : (platformAec ? new int[]{
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                MediaRecorder.AudioSource.MIC
        } : new int[]{
                MediaRecorder.AudioSource.MIC,
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                MediaRecorder.AudioSource.VOICE_COMMUNICATION
        });
        for (int source : sources) {
            AudioRecord r = new AudioRecord(source, RATE, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT, buf);
            if (r.getState() == AudioRecord.STATE_INITIALIZED) {
                rec = r;
                lastSource = source;
                Log.i(TAG, "AudioRecord source=" + source + " buf=" + buf);
                break;
            }
            r.release();
        }
        if (rec == null) {
            Log.e(TAG, "AudioRecord init failed");
            return false;
        }
        if (platformAec) {
            int session = rec.getAudioSessionId();
            try {
                if (AcousticEchoCanceler.isAvailable()) {
                    aec = AcousticEchoCanceler.create(session);
                    if (aec != null) {
                        aec.setEnabled(true);
                        aecEnabled = aec.getEnabled();
                    }
                }
            } catch (Throwable e) {
                Log.w(TAG, "aec error: " + e.getMessage());
            }
            try {
                if (NoiseSuppressor.isAvailable()) {
                    ns = NoiseSuppressor.create(session);
                    if (ns != null) {
                        ns.setEnabled(true);
                    }
                }
            } catch (Throwable ignored) {
            }
            try {
                if (AutomaticGainControl.isAvailable()) {
                    agc = AutomaticGainControl.create(session);
                    if (agc != null) {
                        agc.setEnabled(true);
                    }
                }
            } catch (Throwable ignored) {
            }
            Log.i(TAG, "aec mode=" + aecMode + " available=" + AcousticEchoCanceler.isAvailable()
                    + " enabled=" + aecEnabled + " ns=" + (ns != null) + " agc=" + (agc != null)
                    + " sdk=" + Build.VERSION.SDK_INT);
        } else {
            Log.i(TAG, "aec mode=" + aecMode + " platform effects off source=" + sources[0]);
        }
        return true;
    }

    private void captureLoop() {
        if (!open()) {
            running = false;
            return;
        }
        short[] buf = new short[FRAME];
        ArrayDeque<byte[]> preroll = new ArrayDeque<byte[]>();
        ByteArrayOutputStream utterance = new ByteArrayOutputStream();
        boolean capturing = false;
        boolean duringSpeech = false;
        long captureStart = 0;
        long lastVoice = 0;
        long silentSince = System.currentTimeMillis();
        int silentReopens = 0;
        int bargeHits = 0;
        int voiceRun = 0;
        try {
            rec.startRecording();
            while (running) {
                if (paused) {
                    silentSince = System.currentTimeMillis();
                    sleep(100);
                    continue;
                }
                int n = rec.read(buf, 0, buf.length);
                if (n <= 0) {
                    sleep(50);
                    continue;
                }
                double rms = rms(buf, n);
                lastRms = rms;
                lastPeak = peak(buf, n);
                lastSilentReopens = silentReopens;
                boolean speakingNow = speaking;
                long now = System.currentTimeMillis();
                if (rms >= 60 || lastPeak >= 120) {
                    silentSince = now;
                    silentReopens = 0;
                } else if (!speakingNow && !sampling && now - silentSince > 20000) {
                    silentSince = now;
                    silentReopens++;
                    if ("hard".equals(aecMode)) {
                        aecMode = "soft";
                        Log.w(TAG, "mic silent 20s under hard AEC, switching to soft");
                    } else if (silentReopens >= 3) {
                        int current = forcedSource;
                        forcedSource = current == 1 ? 6 : current == 6 ? 7 : 1;
                        Log.w(TAG, "mic silent reopen #" + silentReopens + ", switching source to " + forcedSource);
                    }
                    Log.w(TAG, "mic input silent 20s, reopening recorder");
                    try {
                        rec.stop();
                    } catch (Throwable ignored) {
                    }
                    release();
                    if (!open()) {
                        Log.e(TAG, "mic reopen failed");
                        running = false;
                        break;
                    }
                    preroll.clear();
                    capturing = false;
                    bargeHits = 0;
                    voiceRun = 0;
                    rec.startRecording();
                    continue;
                }
                int startIgnore = speakingNow && now - spokenAt < 300 ? 2500 : 0;
                int thr = (int) Math.max(vadRms, noiseFloor * 2.4);
                int bargeThr = Math.max(Math.max(thr * 3, (int) (noiseFloor * 6)), bargeMinRms) + startIgnore;
                boolean voice = rms >= (speakingNow ? bargeThr : thr);
                if (!speakingNow && !capturing && now < ignoreUntil) {
                    preroll.clear();
                    bargeHits = 0;
                    voiceRun = 0;
                    continue;
                }
                if (!speakingNow && !capturing && rms < thr) {
                    noiseFloor = noiseFloor * 0.98 + rms * 0.02;
                }
                byte[] bytes = toBytes(buf, n);
                appendSample(bytes);
                PcmTap tap = pcmTap;
                if (tap != null) {
                    tap.onPcm(bytes);
                }
                KwsEngine k = kws;
                if (k != null && !speakingNow) {
                    k.accept(buf, n);
                }
                KwsEngine k2 = kwsExtra;
                if (k2 != null && !speakingNow) {
                    k2.accept(buf, n);
                }
                KwsEngine k3 = kwsStop;
                if (k3 != null && musicMode && !speakingNow) {
                    k3.accept(buf, n);
                }

                if (!capturing) {
                    preroll.addLast(bytes);
                    while (preroll.size() > 8) {
                        preroll.removeFirst();
                    }
                    if (voice) {
                        if (speakingNow) {
                            bargeHits++;
                        } else {
                            voiceRun++;
                        }
                    } else {
                        bargeHits = 0;
                        voiceRun = 0;
                    }
                    boolean trigger = speakingNow ? bargeHits * 50 >= bargeInMs : voiceRun >= 3;
                    if (trigger) {
                        bargeHits = 0;
                        voiceRun = 0;
                        capturing = true;
                        duringSpeech = speakingNow;
                        captureStart = now;
                        lastVoice = now;
                        utterance.reset();
                        for (byte[] b : preroll) {
                            utterance.write(b, 0, b.length);
                        }
                        preroll.clear();
                        Log.i(TAG, (duringSpeech ? "barge candidate" : "vad start")
                                + " rms=" + Math.round(rms) + " thr=" + (speakingNow ? bargeThr : thr)
                                + " floor=" + Math.round(noiseFloor));
                    }
                } else {
                    utterance.write(bytes, 0, bytes.length);
                    if (voice) {
                        lastVoice = now;
                    }
                    boolean silenceEnd = now - lastVoice >= (duringSpeech ? bargeEndSilenceMs : endSilenceMs);
                    boolean maxEnd = now - captureStart >= maxUtteranceMs;
                    if (silenceEnd || maxEnd) {
                        if (maxEnd && !silenceEnd) {
                            Log.i(TAG, "max utterance reached");
                        }
                        finish(utterance, captureStart, now, rms, duringSpeech);
                        capturing = false;
                        duringSpeech = false;
                        utterance.reset();
                    }
                }
            }
        } catch (Throwable e) {
            Log.w(TAG, "capture loop error: " + e.getMessage());
        } finally {
            try {
                if (rec != null) {
                    rec.stop();
                }
            } catch (Throwable ignored) {
            }
            release();
        }
    }

    private void finish(ByteArrayOutputStream out, long start, long end, double rms, boolean duringSpeech) {
        int ms = (int) (end - start);
        byte[] pcm = out.toByteArray();
        if (ms < minUtteranceMs || pcm.length < RATE * 2 * minUtteranceMs / 1000) {
            Log.i(TAG, "drop short utterance ms=" + ms + " bytes=" + pcm.length);
            return;
        }
        Log.i(TAG, (duringSpeech ? "barge" : "utterance") + " ms=" + ms + " bytes=" + pcm.length
                + " rms=" + Math.round(rms));
        if (duringSpeech) {
            listener.onBargeCandidate(pcm, ms);
        } else {
            listener.onUtterance(pcm, ms);
        }
    }

    private static double rms(short[] buf, int n) {
        long sum = 0;
        for (int i = 0; i < n; i++) {
            sum += (long) buf[i] * buf[i];
        }
        return Math.sqrt(sum / (double) n);
    }

    private static int peak(short[] buf, int n) {
        int p = 0;
        for (int i = 0; i < n; i++) {
            int v = buf[i] < 0 ? -buf[i] : buf[i];
            if (v > p) {
                p = v;
            }
        }
        return p;
    }

    private static byte[] toBytes(short[] buf, int n) {
        byte[] bytes = new byte[n * 2];
        for (int i = 0; i < n; i++) {
            bytes[i * 2] = (byte) (buf[i] & 0xff);
            bytes[i * 2 + 1] = (byte) ((buf[i] >> 8) & 0xff);
        }
        return bytes;
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }
}
