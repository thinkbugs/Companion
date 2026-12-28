package com.ubt.companion.mini;

import android.util.Base64;
import android.util.Log;

import com.ubt.companion.job.ActionAckPolicy;
import com.ubt.companion.job.CommandGate;
import com.ubt.companion.ws.Ws;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/** Client for the on-device Alpha Mini channel server (127.0.0.1:8800). */
public final class MiniChannel {

    private static final String TAG = "UbMini";
    private static final int CMD_PLAY_ACTION = 1;
    private static final int CMD_MOVE_ROBOT = 2;
    private static final int CMD_STOP_ACTION = 3;
    private static final int CMD_PLAY_TTS = 4;
    private static final int CMD_FACE_DETECT = 5;
    private static final int CMD_FACE_ANALYZE = 6;
    private static final int CMD_RECOGNISE_OBJECT = 7;
    private static final int CMD_FACE_RECOGNISE = 8;
    private static final int CMD_PLAY_EXPRESSION = 10;
    private static final int CMD_SET_LIGHT = 11;
    private static final int CMD_SET_LIGHT2 = 22;
    private static final int CMD_STOP_AUDIO = 24;
    private static final int CMD_SOUND = 25;
    private static final int CMD_SOUND_PLAY = 23;
    private static final int CMD_ACTION_LIST = 33;
    private static final int CMD_SCREEN = 36;
    private static final int CMD_IDLE = 40;
    private static final int CMD_WIKI = 27;
    private static final int CMD_TRANSLATE = 26;
    private static final int CMD_CONTROL_BEHAVIOR = 15;
    private static final int CMD_GET_VERSION = 16;
    private static final int CMD_SET_VOLUME = 28;
    private static final int CMD_SPEECH_RECOGNISE = 35;
    private static final int CMD_PLAY_CUSTOM_ACTION = 37;
    private static final int CMD_SUBSCRIBE_IR = 12;
    private static final int CMD_SUBSCRIBE_POSTURE = 13;
    private static final int CMD_SUBSCRIBE_HEAD = 14;
    private static final int CMD_GET_IR = 19;
    private static final int CMD_REVERT_ORIGIN = 20;
    private static final int CMD_GET_REGISTER_FACES = 31;

    public interface EventListener {
        void onEvent(int command, MiniProto.Frame frame);
    }

    public static final class FaceInfo {
        public String id = "";
        public String name = "";
        public int gender;
        public int age;
        public int width;
        public int height;

        static FaceInfo parse(byte[] data) {
            FaceInfo f = new FaceInfo();
            f.id = MiniProto.fieldString(data, 1, "");
            f.name = MiniProto.fieldString(data, 2, "");
            f.gender = (int) MiniProto.fieldLong(data, 3, 0);
            f.age = (int) MiniProto.fieldLong(data, 4, 0);
            f.width = (int) MiniProto.fieldLong(data, 5, 0);
            f.height = (int) MiniProto.fieldLong(data, 6, 0);
            return f;
        }
    }

    public static final class Result {        public final boolean ok;
        public final int target;
        public final long code;
        public final MiniProto.Frame frame;
        /** True only when no reply frame arrived before the timeout (not an SDK failure). */
        public final boolean timedOut;
        /** True when the channel connection dropped while waiting for the reply. */
        public final boolean dropped;

        Result(boolean ok, int target, long code, MiniProto.Frame frame) {
            this(ok, target, code, frame, false, false);
        }

        Result(boolean ok, int target, long code, MiniProto.Frame frame, boolean timedOut) {
            this(ok, target, code, frame, timedOut, false);
        }

        Result(boolean ok, int target, long code, MiniProto.Frame frame, boolean timedOut, boolean dropped) {
            this.ok = ok;
            this.target = target;
            this.code = code;
            this.frame = frame;
            this.timedOut = timedOut;
            this.dropped = dropped;
        }

        static Result droppedResult() {
            return new Result(false, 0, -1, null, false, true);
        }
    }

    private static final class WaitOutcome {
        final MiniProto.Frame frame;
        final boolean dropped;

        WaitOutcome(MiniProto.Frame frame, boolean dropped) {
            this.frame = frame;
            this.dropped = dropped;
        }
    }

    private static final class Pending {
        final Object lock = new Object();
        final long at = System.currentTimeMillis();
        int command;
        boolean done;
        MiniProto.Frame frame;

        void complete(MiniProto.Frame f) {
            synchronized (lock) {
                if (!done) {
                    done = true;
                    frame = f;
                    lock.notifyAll();
                }
            }
        }

        MiniProto.Frame await(long timeoutMs) {
            synchronized (lock) {
                long deadline = System.currentTimeMillis() + timeoutMs;
                while (!done) {
                    long remaining = deadline - System.currentTimeMillis();
                    if (remaining <= 0) {
                        return null;
                    }
                    try {
                        lock.wait(remaining);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        return null;
                    }
                }
                return frame;
            }
        }
    }

    private final AtomicInteger seq = new AtomicInteger(100);
    private final ConcurrentHashMap<String, Pending> pending = new ConcurrentHashMap<>();
    private volatile Ws.Conn conn;
    private final CommandGate gate = new CommandGate();
    private volatile Runnable onReconnect;
    private volatile boolean everConnected;
    private volatile int lightCmd;
    private volatile long lightRetryAt;
    private volatile List<SoundInfo> soundSystem;
    private volatile List<SoundInfo> soundCustom;
    private volatile long soundCacheAt;

    public void setOnReconnect(Runnable r) {
        onReconnect = r;
    }

    /** Lower number = higher priority; 0 bypasses the gate (stop + background/read-only queries). */
    private static int priorityOf(int command) {
        if (command == CMD_STOP_ACTION || command == CMD_STOP_AUDIO) {
            return 0;
        }
        if (command == CMD_PLAY_TTS) {
            return 2;
        }
        // Background subscribe/version and read-only queries must never hold (or wait behind)
        // the action/audio gate: their vendor timeouts (8-12s) previously stalled expressions,
        // gestures and faceCount for ~11s after every reconnect.
        if (command == CMD_GET_VERSION || command == CMD_SUBSCRIBE_IR
                || command == CMD_SUBSCRIBE_POSTURE || command == CMD_SUBSCRIBE_HEAD
                || command == CMD_FACE_DETECT || command == CMD_FACE_RECOGNISE
                || command == CMD_FACE_ANALYZE || command == CMD_GET_REGISTER_FACES
                || command == CMD_GET_IR || command == CMD_SPEECH_RECOGNISE
                || command == CMD_ACTION_LIST) {
            return 0;
        }
        if (command == CMD_PLAY_ACTION || command == CMD_MOVE_ROBOT
                || command == CMD_PLAY_CUSTOM_ACTION || command == CMD_CONTROL_BEHAVIOR) {
            return 1;
        }
        if (command == CMD_SET_LIGHT || command == CMD_SET_LIGHT2 || command == CMD_SET_VOLUME
                || command == CMD_SOUND) {
            return command == CMD_SET_VOLUME ? 2 : 3;
        }
        return 3;
    }

    private void gateAcquire(int command) {
        gate.acquire(priorityOf(command));
    }

    private void gateRelease(int command) {
        gate.release(priorityOf(command));
    }

    private static final java.util.Set<Integer> IDEMPOTENT = new java.util.HashSet<Integer>();
    static {
        for (int c : new int[]{4, 11, 16, 22, 24, 25, 28, 33, 36, 40, 3}) {
            IDEMPOTENT.add(c);
        }
    }

    private static boolean isIdempotent(int command) {
        return IDEMPOTENT.contains(command);
    }

    private static void pause(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }

    public boolean isConnected() {
        Ws.Conn c = conn;
        return c != null && c.isOpen();
    }

    private final java.util.concurrent.atomic.AtomicBoolean connecting = new java.util.concurrent.atomic.AtomicBoolean(false);

    /** Non-blocking nudge to rebuild a dropped channel connection; at most one attempt runs at a time. */
    public void requestReconnect() {
        if (isConnected() || !connecting.compareAndSet(false, true)) {
            return;
        }
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    ensure();
                } catch (Throwable ignored) {
                } finally {
                    connecting.set(false);
                }
            }
        }, "mini-connect");
        t.setDaemon(true);
        t.start();
    }
    private volatile boolean closed;
    private volatile EventListener eventListener;

    public void setEventListener(EventListener listener) {
        this.eventListener = listener;
    }

    /** True when the robot channel accepted a version query recently. */
    public boolean isAlive() {
        try {
            return version() != null;
        } catch (Exception e) {
            return false;
        }
    }

    public synchronized void close() {
        closed = true;
        Ws.Conn c = conn;
        conn = null;
        if (c != null) {
            c.close();
        }
    }

    private synchronized Ws.Conn ensure() throws IOException {
        if (closed) {
            throw new IOException("channel closed");
        }
        Ws.Conn c = conn;
        if (c != null && c.isOpen()) {
            return c;
        }
        c = Ws.Conn.client("127.0.0.1", 8800, "/");
        conn = c;
        final Ws.Conn reader = c;
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                reader.readLoop(new Ws.Listener() {
                    @Override
                    public void onText(String text) {
                        onFrame(text);
                    }

                    @Override
                    public void onClose() {
                        if (conn == reader) {
                            conn = null;
                        }
                    }
                });
            }
        }, "mini-reader");
        t.setDaemon(true);
        t.start();
        boolean reconnect = everConnected;
        everConnected = true;
        if (reconnect) {
            final Runnable hook = onReconnect;
            if (hook != null) {
                Thread h = new Thread(hook, "mini-reconnect");
                h.setDaemon(true);
                h.start();
            }
        }
        return c;
    }

    private void onFrame(String text) {
        try {
            String b64 = text.endsWith("&") ? text.substring(0, text.length() - 1) : text;
            byte[] raw = Base64.decode(b64, Base64.DEFAULT);
            MiniProto.Frame frame = MiniProto.parse(raw);
            Log.i(TAG, "frame id=" + frame.header.id + " cmd=" + frame.header.command
                    + " target=" + frame.header.target + " body=" + frame.body.length
                    + " vars=" + frame.varints);
            Pending p = pending.remove(frame.header.id);
            if (p == null) {
                // Some firmware replies with a different header id; accept a
                // single in-flight request for the same command.
                Pending match = null;
                String matchKey = null;
                int count = 0;
                for (Map.Entry<String, Pending> e : pending.entrySet()) {
                    Pending q = e.getValue();
                    if (!q.done && q.command == frame.header.command) {
                        count++;
                        match = q;
                        matchKey = e.getKey();
                    }
                }
                if (count == 1 && match != null) {
                    pending.remove(matchKey, match);
                    p = match;
                }
            }
            if (p != null) {
                p.complete(frame);
            } else {
                EventListener l = eventListener;
                if (l != null && frame.header.target != -1) {
                    l.onEvent(frame.header.command, frame);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "bad frame: " + e);
        }
    }

    private Result call(int command, byte[] body, long timeoutMs) throws IOException {
        int attempts = isIdempotent(command) ? 2 : 1;
        IOException last = null;
        Result r = null;
        for (int i = 0; i < attempts; i++) {
            try {
                r = callOnce(command, body, timeoutMs);
                if (r.frame != null || !isIdempotent(command)) {
                    return r;
                }
            } catch (IOException e) {
                last = e;
            }
            if (i + 1 < attempts) {
                resetConnection();
                pause(200L * (i + 1));
            }
        }
        if (r != null) {
            return r;
        }
        throw last == null ? new IOException("channel failed") : last;
    }

    private void resetConnection() {
        synchronized (this) {
            Ws.Conn c = conn;
            conn = null;
            if (c != null) {
                c.close();
            }
        }
    }

    private Result callOnce(int command, byte[] body, long timeoutMs) throws IOException {
        gateAcquire(command);
        try {
            return callOnceInner(command, body, timeoutMs);
        } finally {
            gateRelease(command);
        }
    }

    /** Waits for a reply frame in short slices so a channel drop aborts immediately. */
    private static WaitOutcome awaitOutcome(Pending p, Ws.Conn c, long timeoutMs) {
        long deadline = System.currentTimeMillis() + Math.max(1L, timeoutMs);
        while (true) {
            if (com.ubt.companion.job.ChannelWaitPolicy.shouldAbortWait(c.isOpen(), false)) {
                return new WaitOutcome(null, true);
            }
            long left = deadline - System.currentTimeMillis();
            if (left <= 0) {
                return new WaitOutcome(null, false);
            }
            MiniProto.Frame f = p.await(Math.min(com.ubt.companion.job.ChannelWaitPolicy.POLL_MS, left));
            if (f != null) {
                return new WaitOutcome(f, false);
            }
            if (!c.isOpen()) {
                return new WaitOutcome(null, true);
            }
        }
    }

    private Result callOnceInner(int command, byte[] body, long timeoutMs) throws IOException {
        Ws.Conn c = ensure();
        String id = String.valueOf(seq.incrementAndGet());
        Pending p = new Pending();
        p.command = command;
        pending.put(id, p);
        byte[] msg = MiniProto.message(id, command, body);
        String payload = Base64.encodeToString(msg, Base64.NO_WRAP) + "&";
        try {
            c.sendText(payload);
        } catch (IOException e) {
            pending.remove(id);
            conn = null;
            throw e;
        }
        WaitOutcome wo = awaitOutcome(p, c, timeoutMs);
        if (wo.dropped) {
            pending.remove(id);
            if (conn == c) {
                conn = null;
            }
            Log.i(TAG, "reply drop cmd=" + command + " waitMs=" + timeoutMs);
            return Result.droppedResult();
        }
        MiniProto.Frame frame = wo.frame;
        if (frame == null) {
            pending.remove(id);
            Log.i(TAG, "reply timeout cmd=" + command + " waitMs=" + timeoutMs);
            return new Result(false, 0, ActionAckPolicy.TIMEOUT_CODE, null, true);
        }
        if (frame.header.target == -1) {
            return new Result(false, -1, -1, frame);
        }
        long code = frame.getLong(codeField(command), -1);
        return new Result(isSuccess(command, frame, code), frame.header.target, code, frame);
    }

    /**
     * Motion commands often ack only after the move finishes (or not at all).
     * Wait a short window for an error/ack, then report accepted so callers
     * are not blocked for the whole dance.
     */
    private Result callAck(int command, byte[] body, long ackMs) throws IOException {
        gateAcquire(command);
        try {
            return callAckInner(command, body, ackMs);
        } finally {
            gateRelease(command);
        }
    }

    private Result callAckInner(int command, byte[] body, long ackMs) throws IOException {
        if (pending.size() > 128) {
            long cutoff = System.currentTimeMillis() - 60000;
            for (String key : new ArrayList<String>(pending.keySet())) {
                Pending p = pending.get(key);
                if (p != null && !p.done && p.at < cutoff) {
                    pending.remove(key, p);
                }
            }
        }
        Ws.Conn c = ensure();
        String id = String.valueOf(seq.incrementAndGet());
        Pending p = new Pending();
        p.command = command;
        pending.put(id, p);
        byte[] msg = MiniProto.message(id, command, body);
        String payload = Base64.encodeToString(msg, Base64.NO_WRAP) + "&";
        try {
            c.sendText(payload);
        } catch (IOException e) {
            pending.remove(id);
            conn = null;
            throw e;
        }
        WaitOutcome wo = awaitOutcome(p, c, ackMs);
        if (wo.dropped) {
            pending.remove(id);
            if (conn == c) {
                conn = null;
            }
            Log.i(TAG, "ack drop cmd=" + command + " waitMs=" + ackMs);
            return Result.droppedResult();
        }
        MiniProto.Frame frame = wo.frame;
        if (frame == null) {
            Log.d(TAG, "ack timeout, accepted cmd=" + command);
            return new Result(true, 0, 0, null);
        }
        if (frame.header.target == -1) {
            return new Result(false, -1, -1, frame);
        }
        long code = frame.getLong(codeField(command), -1);
        boolean ok = isSuccess(command, frame, code);
        if (ok && code < 0) {
            code = 0;
        }
        return new Result(ok, frame.header.target, code, frame);
    }

    private static int codeField(int command) {        return (command == CMD_CONTROL_BEHAVIOR) ? 3 : 2;
    }

    private static boolean isSuccess(int command, MiniProto.Frame frame, long code) {
        int successField = (command == CMD_CONTROL_BEHAVIOR) ? 2 : 1;
        long success = frame.getLong(successField, 0);
        Log.d(TAG, "resp cmd=" + command + " success=" + success + " code=" + code);
        return success != 0;
    }

    public Result say(String text) throws IOException {
        return say(text, 15000);
    }

    public Result say(String text, long timeoutMs) throws IOException {
        return call(CMD_PLAY_TTS, concat(MiniProto.str(1, text), MiniProto.int32(2, 1)), timeoutMs);
    }

    public Result sayFast(String text, long timeoutMs) throws IOException {
        return callOnce(CMD_PLAY_TTS, concat(MiniProto.str(1, text), MiniProto.int32(2, 1)), timeoutMs);
    }

    public Result speech(int windowMs) throws IOException {
        return call(CMD_SPEECH_RECOGNISE, MiniProto.int32(1, windowMs), windowMs + 8000L);
    }

    public Result setVolume(float volume) throws IOException {
        return call(CMD_SET_VOLUME, MiniProto.float32(1, volume), 10000);
    }

    /** Stop native TTS immediately (cmd4 text="", type=0). No ack by design. */
    public Result stopTts() throws IOException {
        return sendNoAck(CMD_PLAY_TTS,
                concat(MiniProto.str(1, ""), MiniProto.int32(2, 0)));
    }

    /** Stop native sound/audio channel (cmd24). No ack by design. */
    public Result stopAudio() throws IOException {
        return sendNoAck(CMD_STOP_AUDIO, new byte[0]);
    }

    /** Fire-and-forget command: the robot may close the socket afterwards. */
    private Result sendNoAck(int command, byte[] body) throws IOException {
        IOException last = null;
        for (int attempt = 0; attempt < 2; attempt++) {
            try {
                Ws.Conn c = ensure();
                String id = String.valueOf(seq.incrementAndGet());
                byte[] msg = MiniProto.message(id, command, body);
                String payload = Base64.encodeToString(msg, Base64.NO_WRAP) + "&";
                c.sendText(payload);
                // cmd4/cmd24 close the connection on the robot side.
                resetConnection();
                return new Result(true, 0, 0, null);
            } catch (IOException e) {
                last = e;
                resetConnection();
                if (attempt == 0) {
                    pause(100);
                }
            }
        }
        throw last == null ? new IOException("send failed") : last;
    }

    public static final class LightResult {
        public final boolean ok;
        public final int command;
        public final long code;

        LightResult(boolean ok, int command, long code) {
            this.ok = ok;
            this.command = command;
            this.code = code;
        }

        public boolean ack() {
            return ok || code == 403 || code == 409 || code == 500 || code == 501;
        }
    }

    private static boolean busyCode(long code) {
        return code == 403 || code == 409 || code == 500 || code == 501
                || code == 102 || code == 104 || code == 105 || code == 106;
    }

    public LightResult light(int mode, int color, int duration, int breath, int r, int g, int b)
            throws IOException {
        return light(mode, color, duration, breath, r, g, b, false);
    }

    public LightResult light(int mode, int color, int duration, int breath, int r, int g, int b,
                             boolean force) throws IOException {
        byte[] body = MiniProto.concat(MiniProto.int32(1, mode), MiniProto.int32(2, color),
                MiniProto.int32(3, duration), MiniProto.int32(4, breath),
                MiniProto.int32(5, r), MiniProto.int32(6, g), MiniProto.int32(7, b));
        Result a = callOnceInner(CMD_SET_LIGHT, body, 1200);
        if (a.frame != null && a.frame.header.target != -1) {
            long code = a.frame.getLong(2, -1);
            long success = a.frame.getLong(1, 0);
            Log.i(TAG, "light frame id=" + a.frame.header.id + " success=" + success
                    + " code=" + code);
            resetConnection();
            if (success != 0 || code == 0) {
                return new LightResult(true, CMD_SET_LIGHT, code);
            }
            return new LightResult(false, CMD_SET_LIGHT, code);
        }
        resetConnection();
        return new LightResult(false, CMD_SET_LIGHT, -1);
    }

    public LightResult lightSwitch(boolean open) throws IOException {
        Result a = callOnceInner(CMD_SET_LIGHT2, MiniProto.bool(1, open), 1200);
        if (a.frame != null && a.frame.header.target != -1) {
            long code = a.frame.getLong(2, -1);
            long success = a.frame.getLong(1, 0);
            return new LightResult(success != 0 || code == 0, CMD_SET_LIGHT2, code);
        }
        return new LightResult(false, CMD_SET_LIGHT2, -1);
    }

    public Result action(String name) throws IOException {
        // Built-in action acks arrive after the motion (action_time 2.2-3.5s+);
        // the old 2.5s window produced fake -1 "站起失败" errors (K-10).
        return call(CMD_PLAY_ACTION, MiniProto.str(1, name), ActionAckPolicy.ACTION_TIMEOUT_MS);
    }

    public Result customAction(String name) throws IOException {
        return callAck(CMD_PLAY_CUSTOM_ACTION, MiniProto.str(1, name), 3000);
    }

    public Result expression(String name) throws IOException {
        Result r = callAck(CMD_PLAY_EXPRESSION, MiniProto.str(1, name), 2500);
        if (!r.ok && r.frame != null) {
            Log.i(TAG, "expression rejected, retry once: " + name + " code=" + r.code);
            try {
                Thread.sleep(350);
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                return r;
            }
            r = callAck(CMD_PLAY_EXPRESSION, MiniProto.str(1, name), 2500);
        }
        return r;
    }

    public Result behavior(String name, boolean start) throws IOException {
        return callAck(CMD_CONTROL_BEHAVIOR,
                concat(MiniProto.str(1, name), MiniProto.int32(2, start ? 1 : 0)), 3000);
    }

    public Result stopAction() throws IOException {
        return callAck(CMD_STOP_ACTION, new byte[0], 2000);
    }

    public Result move(int direction, int step) throws IOException {
        return call(CMD_MOVE_ROBOT, concat(MiniProto.int32(1, direction), MiniProto.int32(2, step)), 20000);
    }

    public Result enterProgram() throws IOException {
        return callOnce(CMD_GET_VERSION, new byte[0], 12000);
    }

    public Result revertOrigin() throws IOException {
        return call(CMD_REVERT_ORIGIN, new byte[0], 30000);
    }

    public Result subscribeInfrared(boolean on, int periodMs) throws IOException {        return call(CMD_SUBSCRIBE_IR,
                concat(MiniProto.bool(1, on), MiniProto.int32(2, Math.max(200, periodMs))), 8000);
    }

    public Result subscribePosture(boolean on) throws IOException {
        return call(CMD_SUBSCRIBE_POSTURE, MiniProto.bool(1, on), 8000);
    }

    /** Single attempt, no retry/connection reset: bounds gate hold time (K-11 refresh). */
    public Result subscribePosture(boolean on, long timeoutMs) throws IOException {
        return callOnce(CMD_SUBSCRIBE_POSTURE, MiniProto.bool(1, on),
                Math.max(200L, Math.min(3000L, timeoutMs)));
    }

    public Result subscribeHeadRacket(boolean on) throws IOException {
        return call(CMD_SUBSCRIBE_HEAD, MiniProto.bool(1, on), 8000);
    }

    public long infraredDistanceOnce() throws IOException {
        Result r = call(CMD_GET_IR, new byte[0], 8000);
        return r.frame == null ? -1 : r.frame.getLong(1, -1);
    }

    public int faceCount(int timeoutMs) throws IOException {
        Result r = call(CMD_FACE_DETECT, MiniProto.int32(1, timeoutMs),
                Math.min(4000L, timeoutMs + 3000L));
        if (r.frame == null) {
            return -1;
        }
        if (r.frame.getLong(2, 0) == 0) {
            return -2;
        }
        return (int) r.frame.getLong(1, 0);
    }

    public List<FaceInfo> faceRecognise(int timeoutMs) throws IOException {
        Result r = call(CMD_FACE_RECOGNISE, MiniProto.int32(1, timeoutMs),
                Math.min(4000L, timeoutMs + 3000L));
        return parseFaces(r.frame);
    }

    /** cmd31 with a hard 2s budget for API fallbacks. */
    public List<FaceInfo> getRegisterFacesFast(long timeoutMs) throws IOException {
        Result r = callOnce(CMD_GET_REGISTER_FACES, new byte[0], timeoutMs);
        return parseFaces(r.frame);
    }

    /** cmd6: age/gender/bbox analysis; hard 3s budget, never blocks the channel long. */
    public List<FaceInfo> faceAnalyze(int timeoutMs) throws IOException {
        long wait = Math.min(3000L, Math.max(1000L, timeoutMs));
        Result r = callOnce(CMD_FACE_ANALYZE, MiniProto.int32(1, timeoutMs), wait);
        return parseFaces(r.frame);
    }

    public static final class SoundInfo {
        public String name = "";
        public String suffix = "";
    }

    /** cmd25: list built-in (0) or custom (1) sounds. */
    public List<SoundInfo> soundList(int searchType) throws IOException {
        long now = System.currentTimeMillis();
        if (now - soundCacheAt < 60000) {
            List<SoundInfo> cached = searchType == 1 ? soundCustom : soundSystem;
            if (cached != null) {
                return new ArrayList<SoundInfo>(cached);
            }
        }
        List<SoundInfo> out = new ArrayList<SoundInfo>();
        Result r = call(CMD_SOUND, MiniProto.int32(1, searchType), 5000);
        if (r.frame == null) {
            return out;
        }
        for (byte[] nested : MiniProto.messages(r.frame.body, 1)) {
            SoundInfo s = new SoundInfo();
            s.name = MiniProto.fieldString(nested, 1, "");
            s.suffix = MiniProto.fieldString(nested, 2, "");
            if (!s.name.isEmpty()) {
                out.add(s);
            }
        }
        if (searchType == 1) {
            soundCustom = out;
        } else {
            soundSystem = out;
        }
        soundCacheAt = now;
        return out;
    }

    /** Fire-and-forget command that keeps the socket open (cmd23). */
    private Result sendKeep(int command, byte[] body) throws IOException {
        Ws.Conn c = ensure();
        String id = String.valueOf(seq.incrementAndGet());
        byte[] msg = MiniProto.message(id, command, body);
        String payload = Base64.encodeToString(msg, Base64.NO_WRAP) + "&";
        try {
            c.sendText(payload);
            return new Result(true, 0, 0, null);
        } catch (IOException e) {
            conn = null;
            throw e;
        }
    }

    /** cmd23: play a built-in (3) or public-URL (2) sound; no reply, socket closes. */
    public Result soundPlay(String name, int type, float volume) throws IOException {
        String n = name == null ? "" : name.trim();
        if (type == 3 && n.indexOf('.') < 0) {
            List<SoundInfo> cached = soundSystem;
            if (cached != null) {
                for (SoundInfo s : cached) {
                    if (s.name.equals(n) && !s.suffix.isEmpty()) {
                        n = n + "." + s.suffix;
                        break;
                    }
                }
            }
            if (n.indexOf('.') < 0) {
                n = n + ".mp3";
            }
        }
        byte[] cloud = MiniProto.concat(MiniProto.str(1, n), MiniProto.int32(2, type));
        byte[] body = MiniProto.concat(MiniProto.bytesField(1, cloud),
                MiniProto.float32(2, volume));
        // cmd23 has no ack and closes the socket, like cmd4/cmd24.
        return sendNoAck(CMD_SOUND_PLAY, body);
    }

    /** cmd27: encyclopedia query (the robot speaks the answer). */
    public Result wiki(String query) throws IOException {
        byte[] inner = MiniProto.concat(MiniProto.str(1, query), MiniProto.str(2, ""),
                MiniProto.str(3, ""), MiniProto.int32(4, 0));
        return call(CMD_WIKI, MiniProto.bytesField(1, inner), 10000);
    }

    /** cmd26: translation (the robot speaks the result). */
    public Result translate(String query, String from, String to) throws IOException {
        byte[] inner = MiniProto.concat(MiniProto.str(1, query), MiniProto.str(2, ""),
                MiniProto.str(3, ""), MiniProto.int32(4, 0),
                MiniProto.str(5, from == null ? "" : from),
                MiniProto.str(6, to == null ? "" : to));
        return call(CMD_TRANSLATE, MiniProto.bytesField(1, inner), 10000);
    }

    public List<FaceInfo> getRegisterFaces() throws IOException {
        Result r = call(CMD_GET_REGISTER_FACES, new byte[0], 12000);
        return parseFaces(r.frame);
    }

    public List<String> recogniseObjects(int type, int timeoutMs) throws IOException {
        Result r = call(CMD_RECOGNISE_OBJECT,
                concat(MiniProto.int32(1, type), MiniProto.int32(2, timeoutMs)), timeoutMs + 8000L);
        return r.frame == null ? new ArrayList<String>() : MiniProto.strings(r.frame.body, 1);
    }

    private static List<FaceInfo> parseFaces(MiniProto.Frame frame) {
        List<FaceInfo> out = new ArrayList<FaceInfo>();
        if (frame == null) {
            return out;
        }
        for (byte[] nested : MiniProto.messages(frame.body, 1)) {
            out.add(FaceInfo.parse(nested));
        }
        return out;
    }

    public String version() {
        try {
            Result r = call(CMD_GET_VERSION, new byte[0], 8000);
            if (r.frame == null) {
                return null;
            }
            String v = r.frame.getString(1, "");
            return v.isEmpty() ? null : v;
        } catch (IOException e) {
            return null;
        }
    }

    private static byte[] concat(byte[] a, byte[] b) {
        byte[] out = new byte[a.length + b.length];
        System.arraycopy(a, 0, out, 0, a.length);
        System.arraycopy(b, 0, out, a.length, b.length);
        return out;
    }
}
