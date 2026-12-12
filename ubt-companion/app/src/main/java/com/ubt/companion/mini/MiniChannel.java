package com.ubt.companion.mini;

import android.util.Base64;
import android.util.Log;

import com.ubt.companion.ws.Ws;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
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

        Result(boolean ok, int target, long code, MiniProto.Frame frame) {
            this.ok = ok;
            this.target = target;
            this.code = code;
            this.frame = frame;
        }
    }

    private static final class Pending {
        final Object lock = new Object();
        final long at = System.currentTimeMillis();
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

    public boolean isConnected() {
        Ws.Conn c = conn;
        return c != null && c.isOpen();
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
        Result r = callOnce(command, body, timeoutMs);
        // The robot's channel serves one client at a time; another client may
        // have silently taken our slot. Retry once on a fresh socket, but only
        // for idempotent commands so motions are never executed twice.
        if (r.frame == null && (command == CMD_PLAY_TTS || command == CMD_PLAY_EXPRESSION
                || command == CMD_GET_VERSION || command == CMD_STOP_ACTION)) {
            resetConnection();
            r = callOnce(command, body, timeoutMs);
        }
        return r;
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
        Ws.Conn c = ensure();
        String id = String.valueOf(seq.incrementAndGet());
        Pending p = new Pending();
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
        MiniProto.Frame frame = p.await(timeoutMs);
        if (frame == null) {
            pending.remove(id);
            return new Result(false, 0, -1, null);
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
        MiniProto.Frame frame = p.await(ackMs);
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

    public Result action(String name) throws IOException {
        return callAck(CMD_PLAY_ACTION, MiniProto.str(1, name), 2500);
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
        return call(CMD_STOP_ACTION, new byte[0], 10000);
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

    public Result subscribeHeadRacket(boolean on) throws IOException {
        return call(CMD_SUBSCRIBE_HEAD, MiniProto.bool(1, on), 8000);
    }

    public long infraredDistanceOnce() throws IOException {
        Result r = call(CMD_GET_IR, new byte[0], 8000);
        return r.frame == null ? -1 : r.frame.getLong(1, -1);
    }

    public int faceCount(int timeoutMs) throws IOException {
        Result r = call(CMD_FACE_DETECT, MiniProto.int32(1, timeoutMs), timeoutMs + 8000L);
        if (r.frame == null) {
            return -1;
        }
        if (r.frame.getLong(2, 0) == 0) {
            return -2;
        }
        return (int) r.frame.getLong(1, 0);
    }

    public List<FaceInfo> faceRecognise(int timeoutMs) throws IOException {
        Result r = call(CMD_FACE_RECOGNISE, MiniProto.int32(1, timeoutMs), timeoutMs + 8000L);
        return parseFaces(r.frame);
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
