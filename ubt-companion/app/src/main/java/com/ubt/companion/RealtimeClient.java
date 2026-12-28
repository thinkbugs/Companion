package com.ubt.companion;

import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.util.Base64;
import android.util.Log;

import com.ubt.companion.ws.Ws;

import org.json.JSONObject;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Full-duplex voice client for the wukong realtime bridge.
 *
 * Uplink: base64 PCM16 mono 16 kHz from the VoiceEngine tap.
 * Downlink: base64 PCM16 mono 24 kHz played through AudioTrack.
 * Barge-in: the bridge VAD reports speech_started; we stop playback and cancel.
 */
public final class RealtimeClient {

    public interface Listener {
        void onReady(String voice, String model);

        void onStt(String text);

        void onAssistant(String text);

        void onAssistantFinal(String text);

        void onSpeechStarted();

        void onTool(String name, String args);

        void onFallback(String reason);

        void onClosed(String reason);

        void onError(String message);
    }

    private static final String TAG = "RealtimeClient";
    private static final int IN_RATE = 16000;
    private static final int OUT_RATE = 24000;
    // Alpha Mini's Java AudioTrack rejects 24k on this firmware; play 24k PCM through a 48k track.
    private static final int TRACK_RATE = 48000;
    private volatile int trackRate = TRACK_RATE;

    private final String url;
    private final Listener listener;
    private final AtomicBoolean stopped = new AtomicBoolean(false);
    private final java.util.concurrent.LinkedBlockingQueue<byte[]> audioQueue =
            new java.util.concurrent.LinkedBlockingQueue<byte[]>();
    private volatile Ws.Conn conn;
    private volatile AudioTrack track;
    private volatile boolean ready;
    private volatile boolean speaking;
    private volatile boolean playbackRun;
    private Thread playbackThread;
    private volatile long uplinkFrames;
    private volatile long uplinkBytes;
    private volatile long uplinkAttempts;
    private volatile long lastUplinkAt;
    private volatile long lastAudioAt;
    private volatile boolean uploadAllowed;
    private volatile boolean responseActive;
    private volatile long lastResponseAt;
    private volatile long responseStartedAt;
    private volatile long firstAudioMs = -1;
    private final java.util.ArrayDeque<byte[]> pendingUp = new java.util.ArrayDeque<byte[]>();

    public RealtimeClient(String url, Listener listener) {
        this.url = url;
        this.listener = listener;
    }

    public boolean isReady() {
        return ready;
    }

    public static String buildUrl(String cloudBase, String sn, String token) {
        return buildUrl(cloudBase, sn, token, "");
    }

    public static String buildUrl(String cloudBase, String sn, String token, String voice) {
        return buildUrl(cloudBase, sn, token, voice, null, null);
    }

    public static String buildUrl(String cloudBase, String sn, String token, String voice,
                                  String personId, String personName) {
        if (cloudBase == null || sn == null || token == null) {
            return null;
        }
        String base = cloudBase.trim();
        while (base.endsWith("/")) {
            base = base.substring(0, base.length() - 1);
        }
        String ws;
        if (base.startsWith("https://")) {
            ws = "wss://" + base.substring(8);
        } else if (base.startsWith("http://")) {
            ws = "ws://" + base.substring(7);
        } else {
            return null;
        }
        try {
            String u = ws + "/devices/" + sn + "/realtime?token="
                    + URLEncoder.encode(token, "UTF-8");
            if (voice != null && !voice.trim().isEmpty()) {
                u += "&voice=" + URLEncoder.encode(voice.trim(), "UTF-8");
            }
            if (personId != null && !personId.trim().isEmpty()) {
                u += "&personId=" + URLEncoder.encode(personId.trim(), "UTF-8");
            }
            if (personName != null && !personName.trim().isEmpty()) {
                u += "&personName=" + URLEncoder.encode(personName.trim(), "UTF-8");
            }
            return u;
        } catch (Exception e) {
            return null;
        }
    }

    public void start() {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                connect();
            }
        }, "realtime-connect");
        t.setDaemon(true);
        t.start();
    }

    private void connect() {
        try {
            URI u = URI.create(url);
            String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase();
            boolean tls = "wss".equals(scheme);
            if (!"ws".equals(scheme) && !tls) {
                fail("only ws:// or wss:// is supported");
                return;
            }
            String path = u.getRawPath();
            if (u.getRawQuery() != null) {
                path = path + "?" + u.getRawQuery();
            }
            int port = u.getPort() > 0 ? u.getPort() : (tls ? 443 : 80);
            conn = tls ? Ws.Conn.clientTls(u.getHost(), port, path) : Ws.Conn.client(u.getHost(), port, path);
            if (stopped.get()) {
                conn.close();
                return;
            }
            initTrack();
            Log.i(TAG, "connected " + u.getHost() + ":" + port + u.getRawPath());
            conn.readLoop(new Ws.Listener() {
                @Override
                public void onText(String text) {
                    handle(text);
                }

                @Override
                public void onClose() {
                    ready = false;
                    releaseTrack();
                    if (!stopped.get()) {
                        listener.onClosed("connection closed");
                    }
                }
            });
        } catch (Throwable e) {
            Log.w(TAG, "connect failed: " + e);
            fail(String.valueOf(e.getMessage()));
        }
    }

    private void initTrack() {
        int[] rates = new int[]{TRACK_RATE, 44100, OUT_RATE};
        AudioTrack t = null;
        for (int rate : rates) {
            int min = AudioTrack.getMinBufferSize(rate,
                    AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
            int size = Math.max(min, rate * 2);
            t = new AudioTrack(AudioManager.STREAM_MUSIC, rate,
                    AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT,
                    size, AudioTrack.MODE_STREAM);
            if (t.getState() == AudioTrack.STATE_INITIALIZED) {
                trackRate = rate;
                break;
            }
            try {
                t.release();
            } catch (Throwable ignored) {
            }
            t = null;
        }
        if (t == null) {
            throw new IllegalStateException("AudioTrack init failed (48k/44.1k/24k)");
        }
        track = t;
        Log.i(TAG, "audio track rate=" + trackRate);
        track.play();
        playbackRun = true;
        playbackThread = new Thread(new Runnable() {
            @Override
            public void run() {
                playLoop();
            }
        }, "realtime-play");
        playbackThread.setDaemon(true);
        playbackThread.start();
    }

    private void playLoop() {
        while (playbackRun) {
            byte[] pcm;
            try {
                pcm = audioQueue.take();
            } catch (InterruptedException e) {
                break;
            }
            AudioTrack t = track;
            if (t == null || pcm == null) {
                continue;
            }
            if (trackRate != OUT_RATE && pcm.length > 0) {
                pcm = resample(pcm, OUT_RATE, trackRate);
            }
            speaking = true;
            lastAudioAt = System.currentTimeMillis();
            try {
                if (t.getPlayState() != AudioTrack.PLAYSTATE_PLAYING) {
                    t.play();
                }
                int off = 0;
                while (off < pcm.length && playbackRun) {
                    int n = t.write(pcm, off, pcm.length - off);
                    if (n <= 0) {
                        Log.w(TAG, "play write failed: " + n);
                        break;
                    }
                    off += n;
                    lastAudioAt = System.currentTimeMillis();
                }
            } catch (Throwable e) {
                Log.w(TAG, "play failed: " + e);
            }
            if (audioQueue.isEmpty()) {
                speaking = false;
            }
        }
        speaking = false;
    }

    private static byte[] resample(byte[] in, int from, int to) {
        int inSamples = in.length / 2;
        if (inSamples <= 0 || from == to) {
            return in;
        }
        int outSamples = (int) Math.round(inSamples * (double) to / from);
        byte[] out = new byte[outSamples * 2];
        for (int i = 0; i < outSamples; i++) {
            double src = i * (double) from / to;
            int i0 = (int) src;
            int i1 = Math.min(inSamples - 1, i0 + 1);
            double f = src - i0;
            int s0 = (short) ((in[i0 * 2] & 0xff) | (in[i0 * 2 + 1] << 8));
            int s1 = (short) ((in[i1 * 2] & 0xff) | (in[i1 * 2 + 1] << 8));
            int v = (int) Math.round(s0 + (s1 - s0) * f);
            out[i * 2] = (byte) (v & 0xff);
            out[i * 2 + 1] = (byte) ((v >> 8) & 0xff);
        }
        return out;
    }

    private void releaseTrack() {
        playbackRun = false;
        audioQueue.clear();
        Thread pt = playbackThread;
        playbackThread = null;
        if (pt != null) {
            pt.interrupt();
        }
        AudioTrack t = track;
        track = null;
        if (t != null) {
            try {
                t.pause();
                t.flush();
            } catch (Throwable ignored) {
            }
            try {
                t.release();
            } catch (Throwable ignored) {
            }
        }
        speaking = false;
    }

    private void handle(String text) {
        JSONObject ev;
        try {
            ev = new JSONObject(text);
        } catch (Exception e) {
            return;
        }
        String type = ev.optString("type");
        if ("session.ready".equals(type)) {
            ready = true;
            Log.i(TAG, "session ready voice=" + ev.optString("voice"));
            listener.onReady(ev.optString("voice"), ev.optString("model"));
            return;
        }
        if ("session.fallback".equals(type)) {
            ready = false;
            listener.onFallback(ev.optString("reason"));
            close();
            return;
        }
        if ("session.closed".equals(type)) {
            ready = false;
            if (!stopped.get()) {
                listener.onClosed("session closed " + ev.optString("code"));
            }
            close();
            return;
        }
        if ("error".equals(type)) {
            JSONObject err = ev.optJSONObject("error");
            String msg = err == null ? ev.optString("message") : err.optString("message");
            listener.onError(msg);
            return;
        }
        if ("response.created".equals(type)) {
            responseActive = true;
            responseStartedAt = System.currentTimeMillis();
            firstAudioMs = -1;
            lastResponseAt = responseStartedAt;
            return;
        }
        if ("response.done".equals(type) || "response.completed".equals(type)) {
            responseActive = false;
            lastResponseAt = System.currentTimeMillis();
            return;
        }
        if ("stt".equals(type)) {
            String t = ev.optString("text");
            if (t != null && t.length() > 0) {
                listener.onStt(t);
            }
            return;
        }
        if ("response.audio.delta".equals(type)) {
            long now = System.currentTimeMillis();
            if (firstAudioMs < 0 && responseStartedAt > 0) {
                firstAudioMs = now - responseStartedAt;
            }
            lastResponseAt = now;
            play(ev.optString("delta"));
            return;
        }
        if ("response.audio_transcript.done".equals(type)) {
            responseActive = false;
            lastResponseAt = System.currentTimeMillis();
            String t = ev.optString("transcript");
            if (t != null && t.length() > 0) {
                listener.onAssistantFinal(t);
            }
            return;
        }
        if ("response.audio_transcript.delta".equals(type)) {
            lastResponseAt = System.currentTimeMillis();
            String d = ev.optString("delta");
            if (d != null && d.length() > 0) {
                listener.onAssistant(d);
            }
            return;
        }
        if ("input_audio_buffer.speech_started".equals(type)) {
            responseActive = false;
            stopAudio();
            sendSafe("{\"type\":\"response.cancel\"}");
            listener.onSpeechStarted();
            return;
        }
        if ("tool.call".equals(type)) {
            listener.onTool(ev.optString("name"), String.valueOf(ev.opt("args")));
            return;
        }
        if ("response.cancelled".equals(type)) {
            responseActive = false;
            stopAudio();
        }
    }

    private void play(String b64) {
        if (b64 == null || b64.length() == 0) {
            return;
        }
        byte[] pcm;
        try {
            pcm = Base64.decode(b64, Base64.DEFAULT);
        } catch (Exception e) {
            return;
        }
        if (pcm.length == 0) {
            return;
        }
        if (audioQueue.size() > 240) {
            audioQueue.poll();
        }
        lastAudioAt = System.currentTimeMillis();
        audioQueue.offer(pcm);
    }

    private void stopAudio() {
        audioQueue.clear();
        AudioTrack t = track;
        if (t != null) {
            try {
                t.pause();
                t.flush();
                t.play();
            } catch (Throwable ignored) {
            }
        }
        speaking = false;
    }

    /** Stop the current reply and tell the server to cancel it. */
    public void cancelResponse() {
        stopAudio();
        sendSafe("{\"type\":\"response.cancel\"}");
    }

    /** Re-send already captured mic audio (a barge-in phrase) as uplink. */
    public void feedPcm(byte[] pcm) {
        if (pcm == null || pcm.length == 0) {
            return;
        }
        final int step = 3200; // 100 ms of 16 kHz mono PCM16
        for (int off = 0; off < pcm.length; off += step) {
            int n = Math.min(step, pcm.length - off);
            byte[] chunk = new byte[n];
            System.arraycopy(pcm, off, chunk, 0, n);
            onPcm(chunk);
        }
    }

    public boolean isSpeaking() {
        return speaking;
    }

    /**
     * Playback is only considered live while audio actually progresses; a
     * stalled AudioTrack must not mute the uplink for the rest of the session.
     */
    public boolean isSpeakingFresh() {
        return speaking && System.currentTimeMillis() - lastAudioAt < 1500;
    }

    /** True from response.created until the reply (text+audio) is done. */
    public boolean isResponseActive() {
        return responseActive;
    }

    /** Keep the uplink muted for the whole reply and a short tail. */
    public boolean isResponseHot() {
        return responseActive || System.currentTimeMillis() - lastResponseAt < 2000;
    }

    public String debugStats() {
        long age = lastUplinkAt == 0 ? -1 : (System.currentTimeMillis() - lastUplinkAt) / 1000;
        return "frames=" + uplinkFrames + " attempts=" + uplinkAttempts + " bytes=" + uplinkBytes
                + " last=" + age + "s firstAudioMs=" + firstAudioMs;
    }

    public long firstAudioMs() {
        return firstAudioMs;
    }

    /** Hold uplink until identity/instructions are pushed at session start. */
    public void setUploadAllowed(boolean allowed) {
        uploadAllowed = allowed;
        if (!allowed) {
            return;
        }
        java.util.ArrayList<byte[]> flush = new java.util.ArrayList<byte[]>();
        synchronized (pendingUp) {
            while (!pendingUp.isEmpty()) {
                flush.add(pendingUp.removeFirst());
            }
        }
        Ws.Conn c = conn;
        if (c == null) {
            return;
        }
        for (byte[] b : flush) {
            sendPcm(c, b);
        }
    }

    /** Called from the VoiceEngine audio thread for every captured frame. */
    public void onPcm(byte[] pcm) {
        uplinkAttempts += 1;
        Ws.Conn c = conn;
        if (c == null || pcm == null || pcm.length == 0) {
            return;
        }
        if (!uploadAllowed) {
            synchronized (pendingUp) {
                pendingUp.addLast(pcm);
                while (pendingUp.size() > 20) {
                    pendingUp.removeFirst();
                }
            }
            return;
        }
        sendPcm(c, pcm);
    }

    private void sendPcm(Ws.Conn c, byte[] pcm) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "input_audio_buffer.append");
            o.put("audio", Base64.encodeToString(pcm, Base64.NO_WRAP));
            c.sendText(o.toString());
            uplinkFrames += 1;
            uplinkBytes += pcm.length;
            lastUplinkAt = System.currentTimeMillis();
            if (uplinkFrames == 1 || uplinkFrames % 50 == 0) {
                Log.i(TAG, "uplink frames=" + uplinkFrames + " bytes=" + uplinkBytes);
            }
        } catch (Exception e) {
            Log.w(TAG, "uplink failed: " + e);
        }
    }

    private void sendSafe(String json) {
        Ws.Conn c = conn;
        if (c == null) {
            return;
        }
        try {
            c.sendText(json);
        } catch (IOException ignored) {
        }
    }

    /** Merge extra personality/identity hints into the running session. */
    public void updateInstructions(String instructions) {
        if (instructions == null || instructions.trim().isEmpty()) {
            return;
        }
        try {
            JSONObject s = new JSONObject();
            s.put("type", "session.update");
            JSONObject sess = new JSONObject();
            sess.put("instructions", instructions.trim());
            s.put("session", sess);
            sendSafe(s.toString());
        } catch (Exception ignored) {
        }
    }

    private void fail(String reason) {
        ready = false;
        releaseTrack();
        if (!stopped.get()) {
            listener.onFallback(reason == null ? "realtime unavailable" : reason);
        }
        close();
    }

    public void close() {
        if (!stopped.compareAndSet(false, true)) {
            return;
        }
        ready = false;
        Ws.Conn c = conn;
        conn = null;
        if (c != null) {
            try {
                c.close();
            } catch (Throwable ignored) {
            }
        }
        releaseTrack();
    }

    public void stop() {
        close();
    }

    public static int inputRate() {
        return IN_RATE;
    }

    public static int outputRate() {
        return OUT_RATE;
    }
}
