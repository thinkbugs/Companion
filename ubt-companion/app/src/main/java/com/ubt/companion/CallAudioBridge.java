package com.ubt.companion;

import android.content.Context;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.util.Log;

import com.ubt.companion.job.AudioFrameCodec;
import com.ubt.companion.job.PcmResampler;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Arrays;

/** Raw TCP length-prefixed PCM16 16k mono duplex audio bridge (0.9.164). */
public final class CallAudioBridge {
    private static final String TAG = "UbAudioBridge";
    public static final int RATE_UP = 16000;
    public static final int RATE_DOWN = 48000;
    private static final int PEER_RATE = 16000;

    public interface Listener {
        void onBridgeConnected(String callId, String mode);

        void onBridgeEnded(String reason, String callId, String mode);

        void onUplinkWindow(byte[] pcm16k, String callId, String mode);
    }

    private static final Object LOCK = new Object();
    private static volatile CallAudioBridge current;
    private static volatile boolean active;
    private static volatile boolean connected;
    private static volatile String host = "";
    private static volatile int port = 0;
    private static volatile String token = "";
    private static volatile String number = "";
    private static volatile String label = "";
    private static volatile String callId = "";
    private static volatile String bridgeMode = "";
    private static volatile String trigger = "";
    private static volatile String lastError = "";
    private static volatile String recordSource = "";
    private static volatile long startedAt = 0;
    private static volatile long connectedAt = 0;
    private static volatile long framesUp = 0;
    private static volatile long framesDown = 0;
    private static volatile long bytesUp = 0;
    private static volatile long bytesDown = 0;
    private static volatile long injectedFrames = 0;
    private static volatile long injectedBytes = 0;
    private static volatile double rmsUp = 0;
    private static volatile double rmsDown = 0;

    private final Context ctx;
    private final Listener listener;
    private Socket socket;
    private InputStream in;
    private OutputStream out;
    private AudioRecord rec;
    private AudioTrack track;
    private volatile boolean running;
    private volatile boolean endedNotified;
    private Thread upThread;
    private Thread readThread;
    private Thread playThread;
    private final ArrayDeque<byte[]> downQ = new ArrayDeque<byte[]>();
    private final ArrayDeque<byte[]> injectQ = new ArrayDeque<byte[]>();
    private final Object injectLock = new Object();
    private final Object sendLock = new Object();
    private final ByteArrayOutputStream downAccum = new ByteArrayOutputStream();

    private CallAudioBridge(Context ctx, Listener listener) {
        this.ctx = ctx.getApplicationContext();
        this.listener = listener;
    }

    public static boolean isActive() {
        return active;
    }

    public static boolean isConnected() {
        return connected;
    }

    public static String currentCallId() {
        return callId;
    }

    public static String currentMode() {
        return bridgeMode;
    }

    public static JSONObject start(Context ctx, String num, String lbl, String cid, String mode,
                                   String trig, Listener l) {
        JSONObject o = new JSONObject();
        synchronized (LOCK) {
            if (active || current != null) {
                try {
                    o.put("ok", false);
                    o.put("code", "call_in_progress");
                    o.put("message", "现在已有通话进行中");
                } catch (Exception ignored) {
                }
                return o;
            }
            JSONObject media = Config.mediaConfig(ctx);
            String h = media.optString("host", "").trim();
            int p = media.optInt("port", 0);
            if (!media.optBoolean("enabled", false) || h.isEmpty() || p <= 0 || p > 65535) {
                try {
                    o.put("ok", false);
                    o.put("code", "media_unconfigured");
                    o.put("message", "音频桥未配置或未开启");
                } catch (Exception ignored) {
                }
                return o;
            }
            CallAudioBridge b = new CallAudioBridge(ctx, l);
            b.running = true;
            current = b;
            active = true;
            connected = false;
            host = h;
            port = p;
            token = media.optString("token", "");
            number = num == null ? "" : num;
            label = lbl == null ? "" : lbl;
            callId = cid == null ? "" : cid;
            bridgeMode = mode == null ? "human" : mode;
            trigger = trig == null ? "" : trig;
            lastError = "";
            recordSource = "";
            framesUp = framesDown = bytesUp = bytesDown = injectedFrames = injectedBytes = 0;
            rmsUp = rmsDown = 0;
            startedAt = System.currentTimeMillis();
            connectedAt = 0;
            CallAudioBridge.LOG("bridge start host=" + h + ":" + p + " mode=" + bridgeMode + " call=" + callId);
            CloudAgent.onCallAudioBridgeState(true);
            try {
                b.connectAndStart();
                o.put("ok", true);
                o.put("code", "connected");
                o.put("callId", callId);
                o.put("host", h);
                o.put("port", p);
                o.put("rateUp", RATE_UP);
                o.put("rateDown", RATE_DOWN);
                return o;
            } catch (Throwable e) {
                lastError = String.valueOf(e.getMessage());
                CloudAgent.onCallAudioBridgeState(false);
                b.running = false;
                b.closeAll();
                active = false;
                connected = false;
                current = null;
                try {
                    o.put("ok", false);
                    o.put("code", "bridge_failed");
                    o.put("message", "音频桥连接失败：" + lastError);
                } catch (Exception ignored) {
                }
                return o;
            }
        }
    }

    private static void LOG(String s) {
        Log.i(TAG, s);
    }

    private void connectAndStart() throws Exception {
        Socket s = new Socket();
        s.connect(new InetSocketAddress(host, port), 3500);
        s.setTcpNoDelay(true);
        s.setSoTimeout(4000);
        in = s.getInputStream();
        out = s.getOutputStream();
        socket = s;
        JSONObject hello = new JSONObject();
        hello.put("type", "hello");
        hello.put("token", token == null ? "" : token);
        hello.put("device_sn", Config.robotSn(ctx));
        hello.put("call_id", callId);
        hello.put("number", number);
        hello.put("mode", bridgeMode);
        hello.put("trigger", trigger);
        hello.put("sampleRate", RATE_UP);
        hello.put("channels", 1);
        byte[] hb = (hello.toString() + "\n").getBytes(StandardCharsets.UTF_8);
        out.write(hb);
        out.flush();
        String line = readLine(in, 1024);
        if (line == null || line.trim().isEmpty()) {
            throw new IllegalStateException("peer_closed_handshake");
        }
        JSONObject resp = new JSONObject(line.trim());
        if (!"ready".equals(resp.optString("type", ""))) {
            throw new IllegalStateException("handshake_rejected:" + line.trim());
        }
        s.setSoTimeout(0);
        initAudio();
        connected = true;
        connectedAt = System.currentTimeMillis();
        active = true;
        CallAudioBridge.LOG("bridge connected call=" + callId + " audio=" + recordSource);
        if (listener != null) {
            try {
                listener.onBridgeConnected(callId, bridgeMode);
            } catch (Throwable e) {
                Log.w(TAG, "onConnected: " + e.getMessage());
            }
        }
        startThreads();
    }

    private static String readLine(InputStream in, int max) throws Exception {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        while (buf.size() < max) {
            int c = in.read();
            if (c < 0) {
                return buf.size() == 0 ? null : new String(buf.toByteArray(), StandardCharsets.UTF_8);
            }
            if (c == '\n') {
                break;
            }
            if (c != '\r') {
                buf.write(c);
            }
        }
        return new String(buf.toByteArray(), StandardCharsets.UTF_8);
    }

    private void initAudio() throws Exception {
        int minRec = AudioRecord.getMinBufferSize(RATE_UP, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT);
        if (minRec <= 0) {
            minRec = AudioFrameCodec.FRAME_BYTES_20MS_16K * 4;
        }
        int recBuf = Math.max(minRec, AudioFrameCodec.FRAME_BYTES_20MS_16K * 8);
        AudioRecord r = null;
        int[] sources = new int[]{MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                MediaRecorder.AudioSource.VOICE_RECOGNITION, MediaRecorder.AudioSource.MIC};
        for (int src : sources) {
            try {
                AudioRecord cand = new AudioRecord(src, RATE_UP, AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT, recBuf);
                if (cand.getState() == AudioRecord.STATE_INITIALIZED) {
                    r = cand;
                    recordSource = src == MediaRecorder.AudioSource.VOICE_COMMUNICATION
                            ? "VOICE_COMMUNICATION" : (src == MediaRecorder.AudioSource.VOICE_RECOGNITION
                            ? "VOICE_RECOGNITION" : "MIC");
                    break;
                }
                try {
                    cand.release();
                } catch (Throwable ignored) {
                }
            } catch (Throwable ignored) {
            }
        }
        if (r == null) {
            throw new IllegalStateException("audio_record_init_failed");
        }
        rec = r;
        int minTrk = AudioTrack.getMinBufferSize(RATE_DOWN, AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT);
        if (minTrk <= 0) {
            minTrk = 19200;
        }
        int trkBuf = Math.max(minTrk, 48000 / 50 * 2 * 2);
        AudioTrack t = new AudioTrack(AudioManager.STREAM_MUSIC, RATE_DOWN,
                AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT,
                trkBuf, AudioTrack.MODE_STREAM);
        if (t.getState() != AudioTrack.STATE_INITIALIZED) {
            try {
                t.release();
            } catch (Throwable ignored) {
            }
            throw new IllegalStateException("audio_track_init_failed");
        }
        track = t;
        rec.startRecording();
        if (rec.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
            throw new IllegalStateException("audio_record_start_failed");
        }
        track.play();
    }

    private void startThreads() {
        upThread = new Thread(new Runnable() {
            @Override
            public void run() {
                uplinkLoop();
            }
        }, "bridge-up");
        upThread.setDaemon(true);
        readThread = new Thread(new Runnable() {
            @Override
            public void run() {
                downlinkLoop();
            }
        }, "bridge-down");
        readThread.setDaemon(true);
        playThread = new Thread(new Runnable() {
            @Override
            public void run() {
                playbackLoop();
            }
        }, "bridge-play");
        playThread.setDaemon(true);
        upThread.start();
        readThread.start();
        playThread.start();
    }

    private void uplinkLoop() {
        byte[] buf = new byte[AudioFrameCodec.FRAME_BYTES_20MS_16K];
        ByteArrayOutputStream micWindow = new ByteArrayOutputStream();
        long winStart = System.currentTimeMillis();
        double winMaxRms = 0;
        try {
            while (running) {
                int n = rec.read(buf, 0, buf.length);
                if (n <= 0) {
                    if (!running) {
                        break;
                    }
                    if (n == AudioRecord.ERROR_DEAD_OBJECT || n == AudioRecord.ERROR_INVALID_OPERATION) {
                        end("error:record_" + n);
                        break;
                    }
                    try {
                        Thread.sleep(20);
                    } catch (InterruptedException ignored) {
                    }
                    continue;
                }
                byte[] micFrame = Arrays.copyOf(buf, n);
                byte[] inj = null;
                synchronized (injectLock) {
                    if (!injectQ.isEmpty()) {
                        inj = injectQ.poll();
                    }
                }
                byte[] send = inj != null ? inj : micFrame;
                synchronized (sendLock) {
                    if (out != null) {
                        out.write(AudioFrameCodec.encode(send));
                        out.flush();
                    }
                }
                framesUp++;
                bytesUp += send.length;
                rmsUp = AudioFrameCodec.rms(send);
                if (inj != null) {
                    injectedFrames++;
                    injectedBytes += send.length;
                } else {
                    if (AudioFrameCodec.rms(micFrame) > winMaxRms) {
                        winMaxRms = AudioFrameCodec.rms(micFrame);
                    }
                    if (micWindow.size() < 16000 * 2 * 2) {
                        micWindow.write(micFrame);
                    }
                    long now = System.currentTimeMillis();
                    if (now - winStart >= 1600) {
                        if (listener != null && winMaxRms >= 350 && micWindow.size() >= 1600) {
                            try {
                                listener.onUplinkWindow(micWindow.toByteArray(), callId, bridgeMode);
                            } catch (Throwable ignored) {
                            }
                        }
                        micWindow.reset();
                        winStart = now;
                        winMaxRms = 0;
                    }
                }
            }
        } catch (Throwable e) {
            if (running) {
                lastError = "uplink:" + e.getMessage();
                end(socketClosed(e) ? "peer_closed" : "error:uplink");
            }
        }
    }

    private void downlinkLoop() {
        byte[] tmp = new byte[4096];
        AudioFrameCodec.Decoder dec = new AudioFrameCodec.Decoder();
        try {
            while (running) {
                int n = in.read(tmp);
                if (n < 0) {
                    if (running) {
                        end("peer_closed");
                    }
                    break;
                }
                if (n == 0) {
                    continue;
                }
                dec.append(Arrays.copyOf(tmp, n));
                byte[] frame;
                while (running && (frame = dec.next()) != null) {
                    framesDown++;
                    bytesDown += frame.length;
                    rmsDown = AudioFrameCodec.rms(frame);
                    synchronized (downAccum) {
                        if (downAccum.size() < 320000) {
                            downAccum.write(frame);
                        }
                    }
                    synchronized (downQ) {
                        if (downQ.size() >= 25) {
                            downQ.pollFirst();
                        }
                        downQ.addLast(frame);
                        downQ.notifyAll();
                    }
                }
            }
        } catch (Throwable e) {
            if (running) {
                lastError = "downlink:" + e.getMessage();
                end(socketClosed(e) ? "peer_closed" : "error:downlink");
            }
        }
    }

    private boolean socketClosed(Throwable e) {
        if (!running) {
            return true;
        }
        String m = String.valueOf(e.getMessage()).toLowerCase();
        return m.contains("closed") || m.contains("reset") || m.contains("broken pipe")
                || m.contains("socket closed");
    }

    private void playbackLoop() {
        try {
            while (running) {
                byte[] frame = null;
                synchronized (downQ) {
                    while (running && downQ.isEmpty()) {
                        downQ.wait(200);
                    }
                    if (!running) {
                        break;
                    }
                    frame = downQ.pollFirst();
                }
                if (frame == null || frame.length == 0) {
                    continue;
                }
                byte[] up = PcmResampler.resampleMono(frame, PEER_RATE, RATE_DOWN);
                if (up.length > 0 && track != null) {
                    track.write(up, 0, up.length);
                }
            }
        } catch (Throwable e) {
            if (running) {
                lastError = "playback:" + e.getMessage();
                end("error:playback");
            }
        }
    }

    /** Queues PCM16 16k mono bytes for injection into the uplink (replaces mic while sending). */
    public static int injectPcm(byte[] pcm) {
        CallAudioBridge b = current;
        if (b == null || !active || pcm == null || pcm.length == 0) {
            return 0;
        }
        int frameSize = AudioFrameCodec.FRAME_BYTES_20MS_16K;
        int frames = 0;
        for (int off = 0; off < pcm.length; off += frameSize) {
            int len = Math.min(frameSize, pcm.length - off);
            byte[] f = new byte[frameSize];
            System.arraycopy(pcm, off, f, 0, len);
            synchronized (b.injectLock) {
                if (b.injectQ.size() < 1600) {
                    b.injectQ.addLast(f);
                    frames++;
                }
            }
        }
        return frames;
    }

    public static boolean waitInjected(long timeoutMs) {
        CallAudioBridge b = current;
        if (b == null) {
            return true;
        }
        long end = System.currentTimeMillis() + Math.max(100, timeoutMs);
        while (System.currentTimeMillis() < end) {
            synchronized (b.injectLock) {
                if (b.injectQ.isEmpty()) {
                    return true;
                }
            }
            try {
                Thread.sleep(40);
            } catch (InterruptedException ignored) {
                return false;
            }
        }
        synchronized (b.injectLock) {
            return b.injectQ.isEmpty();
        }
    }

    public static int pendingInjectFrames() {
        CallAudioBridge b = current;
        if (b == null) {
            return 0;
        }
        synchronized (b.injectLock) {
            return b.injectQ.size();
        }
    }

    public static byte[] takeDownlinkPcm() {
        CallAudioBridge b = current;
        if (b == null) {
            return new byte[0];
        }
        synchronized (b.downAccum) {
            byte[] out = b.downAccum.toByteArray();
            b.downAccum.reset();
            return out;
        }
    }

    public static JSONObject stop(Context ctx, String reason) {
        JSONObject o = new JSONObject();
        CallAudioBridge b = current;
        if (b == null || !active) {
            try {
                o.put("ok", false);
                o.put("code", "no_active_call");
                o.put("message", "现在没有正在进行的通话");
            } catch (Exception ignored) {
            }
            return o;
        }
        String r = reason == null || reason.trim().isEmpty() ? "hangup" : reason.trim();
        b.end(r);
        try {
            o.put("ok", true);
            o.put("code", "hung_up");
            o.put("method", "audio_bridge");
            o.put("reason", r);
            o.put("message", "通话已挂断");
        } catch (Exception ignored) {
        }
        return o;
    }

    private void end(String reason) {
        synchronized (LOCK) {
            if (endedNotified) {
                return;
            }
            endedNotified = true;
        }
        running = false;
        active = false;
        connected = false;
        String cid = callId;
        String mode = bridgeMode;
        String rs = reason == null || reason.isEmpty() ? "ended" : reason;
        if (!"hangup".equals(rs) && lastError.isEmpty()) {
            lastError = rs;
        }
        synchronized (downQ) {
            downQ.notifyAll();
        }
        synchronized (injectLock) {
            injectQ.clear();
        }
        closeAll();
        if (current == this) {
            current = null;
        }
        CloudAgent.onCallAudioBridgeState(false);
        CallAudioBridge.LOG("bridge ended reason=" + rs + " call=" + cid
                + " up=" + framesUp + " down=" + framesDown);
        if (listener != null) {
            try {
                listener.onBridgeEnded(rs, cid, mode);
            } catch (Throwable e) {
                Log.w(TAG, "onEnded: " + e.getMessage());
            }
        }
    }

    private void closeAll() {
        running = false;
        try {
            if (rec != null) {
                if (rec.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                    try {
                        rec.stop();
                    } catch (Throwable ignored) {
                    }
                }
                rec.release();
            }
        } catch (Throwable ignored) {
        }
        rec = null;
        try {
            if (track != null) {
                try {
                    track.stop();
                } catch (Throwable ignored) {
                }
                track.release();
            }
        } catch (Throwable ignored) {
        }
        track = null;
        synchronized (sendLock) {
            try {
                if (out != null) {
                    out.close();
                }
            } catch (Throwable ignored) {
            }
            out = null;
        }
        try {
            if (in != null) {
                in.close();
            }
        } catch (Throwable ignored) {
        }
        in = null;
        try {
            if (socket != null) {
                socket.close();
            }
        } catch (Throwable ignored) {
        }
        socket = null;
    }

    public static JSONObject statusJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", true);
            o.put("active", active);
            o.put("connected", connected);
            o.put("mode", bridgeMode);
            o.put("callId", callId);
            o.put("number", number);
            o.put("label", label);
            o.put("host", host);
            o.put("port", port);
            o.put("rateUp", RATE_UP);
            o.put("rateDown", RATE_DOWN);
            o.put("recordSource", recordSource);
            o.put("framesUp", framesUp);
            o.put("framesDown", framesDown);
            o.put("bytesUp", bytesUp);
            o.put("bytesDown", bytesDown);
            o.put("injectedFrames", injectedFrames);
            o.put("injectedBytes", injectedBytes);
            o.put("pendingInjectFrames", pendingInjectFrames());
            o.put("rmsUp", Math.round(rmsUp * 10) / 10.0);
            o.put("rmsDown", Math.round(rmsDown * 10) / 10.0);
            o.put("startedAt", startedAt);
            o.put("connectedAt", connectedAt);
            o.put("lastError", lastError);
            o.put("tokenSet", !(token == null || token.isEmpty()));
        } catch (Exception ignored) {
        }
        return o;
    }
}
