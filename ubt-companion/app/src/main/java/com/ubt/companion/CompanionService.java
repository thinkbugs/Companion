package com.ubt.companion;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import com.ubt.companion.job.ChannelWaitPolicy;
import com.ubt.companion.job.MotionPolicy;
import com.ubt.companion.mini.MiniChannel;
import com.ubt.companion.ws.Ws;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

public class CompanionService extends Service {

    private static final String TAG = "UbCompanion";
    private static final String CHANNEL_ID = "companion";
    private static final int NOTIFICATION_ID = 1;

    public static final String ACTION_START = "com.ubt.companion.START";
    public static final String ACTION_STOP = "com.ubt.companion.STOP";

    public static volatile boolean RUNNING = false;
    public static volatile String STATUS = "未启动";
    public static volatile String SCREEN_TEXT = "等待连接…";
    public static volatile String CLIENT_INFO = "";

    private final AtomicBoolean started = new AtomicBoolean(false);
    private static volatile CompanionService INSTANCE;
    private static final AtomicLong SDK_OFFLINE_MOVES = new AtomicLong();
    private static final AtomicLong SDK_WAIT_CALLS = new AtomicLong();
    private static final AtomicLong SDK_WAIT_POLLS = new AtomicLong();
    private static final AtomicLong SDK_WAIT_TIMEOUTS = new AtomicLong();
    private static final AtomicLong SDK_WAIT_RECOVERED = new AtomicLong();
    private static final AtomicLong SDK_LAST_WAIT_MS = new AtomicLong();
    private static volatile boolean SDK_LAST_WAIT_OK = false;
    private static final AtomicLong SDK_WAIT_DROP = new AtomicLong();
    private static final AtomicLong SDK_DROP_DURING_MOVE = new AtomicLong();
    private static final AtomicLong SDK_MOVE_ATTEMPTS = new AtomicLong();
    private static final AtomicLong SDK_MOVED_OK = new AtomicLong();
    private static final AtomicLong SDK_MOVE_RETRIES = new AtomicLong();
    private volatile ServerSocket serverSocket;
    private volatile Ws.Conn client;
    private MiniChannel channel;
    private CloudAgent cloud;
    private WebConsole web;
    private MusicPlayer music;
    private VisionService vision;
    private VisionWatcher watcher;
    private SafetyMonitor safety;
    private WebRtcServer rtc;
    private MjpegCamera camera;
    private ExecutorService worker;
    private ScheduledExecutorService heartbeat;
    private volatile String firmware = "?";
    private volatile boolean privacy;

    @Override
    public void onCreate() {
        super.onCreate();
        INSTANCE = this;
        channel = new MiniChannel();
        music = new MusicPlayer(this, channel);
        vision = new VisionService(this);
        watcher = new VisionWatcher(vision);
        safety = new SafetyMonitor(this, channel);
        channel.setOnReconnect(new Runnable() {
            @Override
            public void run() {
                SafetyMonitor s = safety;
                if (s != null) {
                    s.resubscribe();
                }
            }
        });
        camera = new MjpegCamera(this);
        web = new WebConsole(this, channel, music);
        web.start(8081);
        cloud = new CloudAgent(this, channel);
        worker = Executors.newSingleThreadExecutor();
        heartbeat = Executors.newSingleThreadScheduledExecutor();
        AccessibilityHelper.ensureEnabled(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_START : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        startForeground(NOTIFICATION_ID, buildNotification());
        if (started.compareAndSet(false, true)) {
            startServer(Config.port(this));
            cloud.start();
            safety.start();
            ReminderScheduler.rescheduleAll(this);
            heartbeat.scheduleAtFixedRate(new Runnable() {
                @Override
                public void run() {
                    sendHeartbeat();
                }
            }, 5, 5, TimeUnit.SECONDS);
        }
        return START_STICKY;
    }

    private Notification buildNotification() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                nm.createNotificationChannel(new NotificationChannel(
                        CHANNEL_ID, "接待服务", NotificationManager.IMPORTANCE_LOW));
            }
        }
        PendingIntent pi = PendingIntent.getActivity(this, 0,
                new Intent(this, MainActivity.class), PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        return b.setContentTitle(getString(R.string.notif_title))
                .setContentText("WebSocket 监听中")
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setContentIntent(pi)
                .setOngoing(true)
                .build();
    }

    private void startServer(final int port) {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    ServerSocket ss = new ServerSocket();
                    ss.setReuseAddress(true);
                    ss.bind(new InetSocketAddress("0.0.0.0", port));
                    serverSocket = ss;
                    RUNNING = true;
                    STATUS = "监听 :" + port;
                    Log.i(TAG, "listening on " + port);
                    while (!ss.isClosed()) {
                        final Socket socket = ss.accept();
                        worker.execute(new Runnable() {
                            @Override
                            public void run() {
                                handshake(socket);
                            }
                        });
                    }
                } catch (IOException e) {
                    if (RUNNING) {
                        Log.e(TAG, "server stopped: " + e);
                        STATUS = "监听失败: " + e.getMessage();
                    }
                }
            }
        }, "ws-server");
        t.setDaemon(true);
        t.start();
    }

    private void handshake(Socket socket) {
        try {
            Ws.Conn conn = Ws.Conn.server(socket);
            Ws.Conn previous = client;
            client = conn;
            if (previous != null) {
                previous.close();
            }
            CLIENT_INFO = socket.getInetAddress().getHostAddress();
            STATUS = "已连接 " + CLIENT_INFO;
            Log.i(TAG, "client connected: " + CLIENT_INFO);
            sendHello();
            startReader(conn);
        } catch (IOException e) {
            Log.w(TAG, "handshake failed: " + e);
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    private void startReader(final Ws.Conn conn) {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                conn.readLoop(new Ws.Listener() {
                    @Override
                    public void onText(String text) {
                        final String line = text;
                        worker.execute(new Runnable() {
                            @Override
                            public void run() {
                                handle(line);
                            }
                        });
                    }

                    @Override
                    public void onClose() {
                        if (client == conn) {
                            client = null;
                            STATUS = "PC 已断开";
                        }
                    }
                });
            }
        }, "ws-reader");
        t.setDaemon(true);
        t.start();
    }

    private void sendHello() {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "hello");
            o.put("app", "0.1");
            o.put("model", Build.MODEL);
            o.put("device", Build.DEVICE);
            o.put("sdk", Build.VERSION.SDK_INT);
            o.put("release", Build.VERSION.RELEASE);
            o.put("serial", Build.SERIAL == null ? "" : Build.SERIAL);
            o.put("firmware", firmware);
            o.put("port", Config.port(this));
            send(o.toString());
            if ("?".equals(firmware)) {
                // reading the prop avoids the channel's version request, which
                // also enters program mode and occupies TTS for several seconds
                String v = readProp("ro.build.display.id");
                if (!v.isEmpty()) {
                    firmware = v;
                    JSONObject upd = new JSONObject();
                    upd.put("type", "hello");
                    upd.put("firmware", firmware);
                    send(upd.toString());
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "hello failed: " + e);
        }
    }

    private void handle(String line) {
        int id = 0;
        String cmd = "";
        try {
            JSONObject o = new JSONObject(line);
            id = o.optInt("id", 0);
            cmd = o.optString("cmd", "");
            switch (cmd) {
                case "say": {
                    String sayText = o.optString("text", "").trim();
                    if (sayText.isEmpty()) {
                        ack(id, false, "empty text");
                        break;
                    }
                    if (CloudAgent.sayAsync(sayText)) {
                        ack(id, true, null);
                        break;
                    }
                    MiniChannel.Result r = withRetry(new Callable<MiniChannel.Result>() {
                        @Override
                        public MiniChannel.Result call() throws Exception {
                            return channel.say(sayText);
                        }
                    });
                    ack(id, r.ok, r.ok ? null : err("say", r));
                    break;
                }
                case "action": {
                    String block = actionBlockReason();
                    if (block != null) {
                        ack(id, false, block);
                        break;
                    }
                    if (!CompanionService.awaitSdkReady("ws_action")) {
                        ack(id, false, MotionPolicy.SDK_OFFLINE);
                        break;
                    }
                    MiniChannel.Result r = withRetry(new Callable<MiniChannel.Result>() {
                        @Override
                        public MiniChannel.Result call() throws Exception {
                            return channel.action(o.optString("name", ""));
                        }
                    });
                    if (r.dropped) {
                        ack(id, false, CompanionService.onSdkDrop(false, "ws_action_drop"));
                        break;
                    }
                    ack(id, r.ok, r.ok ? null : MotionPolicy.actionFailure(r.timedOut, r.code));
                    break;
                }
                case "behavior": {
                    String block = actionBlockReason();
                    if (block != null) {
                        ack(id, false, block);
                        break;
                    }
                    if (!CompanionService.awaitSdkReady("ws_behavior")) {
                        ack(id, false, MotionPolicy.SDK_OFFLINE);
                        break;
                    }
                    MiniChannel.Result r = withRetry(new Callable<MiniChannel.Result>() {
                        @Override
                        public MiniChannel.Result call() throws Exception {
                            return channel.behavior(o.optString("name", ""), o.optBoolean("start", true));
                        }
                    });
                    if (r.dropped) {
                        ack(id, false, CompanionService.onSdkDrop(false, "ws_behavior_drop"));
                        break;
                    }
                    ack(id, r.ok, r.ok ? null : MotionPolicy.actionFailure(r.timedOut, r.code));
                    break;
                }
                case "expression": {
                    MiniChannel.Result r = withRetry(new Callable<MiniChannel.Result>() {
                        @Override
                        public MiniChannel.Result call() throws Exception {
                            return channel.expression(o.optString("name", ""));
                        }
                    });
                    ack(id, r.ok, r.ok ? null : err("expression", r));
                    break;
                }
                case "stop": {
                    if (!CompanionService.awaitSdkReady("ws_stop")) {
                        ack(id, false, MotionPolicy.SDK_OFFLINE);
                        break;
                    }
                    MiniChannel.Result r = withRetry(new Callable<MiniChannel.Result>() {
                        @Override
                        public MiniChannel.Result call() throws Exception {
                            return channel.stopAction();
                        }
                    });
                    if (r.dropped) {
                        ack(id, false, CompanionService.onSdkDrop(false, "ws_stop_drop"));
                        break;
                    }
                    ack(id, r.ok, r.ok ? null : err("stop", r));
                    break;
                }
                case "screen": {
                    SCREEN_TEXT = o.optString("text", "");
                    ack(id, true, null);
                    break;
                }
                case "status": {
                    JSONObject st = statusJson();
                    st.put("type", "ack");
                    st.put("id", id);
                    st.put("ok", true);
                    send(st.toString());
                    break;
                }
                case "ping": {
                    ack(id, true, null);
                    break;
                }
                default:
                    ack(id, false, "unknown cmd: " + cmd);
            }
        } catch (Exception e) {
            Log.w(TAG, "command failed: " + e);
            ack(id, false, e.getMessage());
        }
    }

    private MiniChannel.Result withRetry(Callable<MiniChannel.Result> action) throws Exception {
        MiniChannel.Result r = action.call();
        for (int attempt = 1; attempt <= 2 && !r.ok && isBusy(r.code); attempt++) {
            Thread.sleep(attempt == 1 ? 1000 : 2000);
            r = action.call();
        }
        return r;
    }

    private static boolean isBusy(long code) {
        return code == 102 || code == 104 || code == 105 || code == 106
                || code == 403 || code == 408 || code == 409 || code == 500;
    }

    private String err(String op, MiniChannel.Result r) {
        if (r.target == -1) {
            return op + ": unsupported by firmware";
        }
        return op + " failed (code=" + r.code + ")";
    }

    private void ack(int id, boolean ok, String error) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "ack");
            o.put("id", id);
            o.put("ok", ok);
            if (error != null) {
                o.put("error", error);
            }
            send(o.toString());
        } catch (Exception e) {
            Log.w(TAG, "ack failed: " + e);
        }
    }

    private JSONObject statusJson() throws Exception {
        JSONObject o = new JSONObject();
        o.put("battery", batteryLevel());
        o.put("charging", isCharging());
        o.put("screen", SCREEN_TEXT);
        o.put("client", CLIENT_INFO);
        o.put("firmware", firmware);
        return o;
    }

    private void sendHeartbeat() {
        Ws.Conn c = client;
        if (c == null || !c.isOpen()) {
            return;
        }
        try {
            JSONObject o = statusJson();
            o.put("type", "heartbeat");
            o.put("ts", System.currentTimeMillis());
            send(o.toString());
        } catch (Exception e) {
            Log.w(TAG, "heartbeat failed: " + e);
        }
    }

    private int batteryLevel() {
        BatteryManager bm = (BatteryManager) getSystemService(BATTERY_SERVICE);
        if (bm != null) {
            return bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
        }
        return -1;
    }

    private boolean isCharging() {
        Intent battery = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (battery != null) {
            int status = battery.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
            if (status == BatteryManager.BATTERY_STATUS_CHARGING
                    || status == BatteryManager.BATTERY_STATUS_FULL) {
                return true;
            }
            int plugged = battery.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
            if (plugged != 0) {
                return true;
            }
        }
        BatteryManager bm = (BatteryManager) getSystemService(BATTERY_SERVICE);
        return bm != null && Build.VERSION.SDK_INT >= 23 && bm.isCharging();
    }

    private String readProp(String key) {
        try {
            Process p = Runtime.getRuntime().exec(new String[]{"/system/bin/getprop", key});
            java.io.BufferedReader r = new java.io.BufferedReader(
                    new java.io.InputStreamReader(p.getInputStream()));
            String line = r.readLine();
            p.waitFor();
            return line == null ? "" : line.trim();
        } catch (Exception e) {
            return "";
        }
    }

    private void send(String text) {
        Ws.Conn c = client;
        if (c == null) {
            return;
        }
        try {
            c.sendText(text);
        } catch (IOException e) {
            Log.w(TAG, "send failed: " + e);
            c.close();
            if (client == c) {
                client = null;
            }
        }
    }

    public static void setScreen(String text) {
        SCREEN_TEXT = text == null ? "" : text;
        CompanionService s = INSTANCE;
        if (s != null) {
            s.sendScreen(SCREEN_TEXT);
        }
    }

    public static java.util.List<String> listMusic() {
        CompanionService s = INSTANCE;
        return s == null || s.music == null ? new java.util.ArrayList<String>() : s.music.list();
    }

    public static String playMusic(String name) {
        CompanionService s = INSTANCE;
        return s == null || s.music == null ? "not ready" : s.music.play(name);
    }

    public static void stopMusic() {
        CompanionService s = INSTANCE;
        if (s != null && s.music != null) {
            s.music.stop();
        }
    }

    public static boolean isMusicPlaying() {
        CompanionService s = INSTANCE;
        return s != null && s.music != null && s.music.isPlaying();
    }

    public static void duckMusic(boolean on) {
        CompanionService s = INSTANCE;
        if (s != null && s.music != null) {
            s.music.duck(on);
        }
    }

    public static String resolveMusic(String title) {
        CompanionService s = INSTANCE;
        return s == null || s.music == null ? null : s.music.resolve(title);
    }

    public static String firstMusic() {
        CompanionService s = INSTANCE;
        return s == null || s.music == null ? null : s.music.firstFile();
    }

    public static String musicTitle(String file) {
        CompanionService s = INSTANCE;
        return s == null || s.music == null ? file : s.music.titleOf(file);
    }

    public static String currentMusic() {
        CompanionService s = INSTANCE;
        return s == null || s.music == null ? "" : s.music.current();
    }

    public static long musicPositionMs() {
        CompanionService s = INSTANCE;
        return s == null || s.music == null ? 0 : s.music.positionMs();
    }

    public static long musicDurationMs() {
        CompanionService s = INSTANCE;
        return s == null || s.music == null ? 0 : s.music.durationMs();
    }

    public static boolean musicDucked() {
        CompanionService s = INSTANCE;
        return s != null && s.music != null && s.music.isDucked();
    }

    /** Waits up to ~1500ms for the vendor MiniChannel reconnect; never holds a lock while sleeping. */
    public static boolean awaitSdkReady(String op) {
        CompanionService s = INSTANCE;
        if (s == null || s.channel == null) {
            return false;
        }
        final MiniChannel ch = s.channel;
        if (ch.isConnected()) {
            return true;
        }
        SDK_OFFLINE_MOVES.incrementAndGet();
        SDK_WAIT_CALLS.incrementAndGet();
        long start = System.currentTimeMillis();
        ChannelWaitPolicy.Result r = ChannelWaitPolicy.awaitConnected(new ChannelWaitPolicy.Probe() {
            @Override
            public boolean isConnected() {
                boolean up = ch.isConnected();
                if (!up) {
                    ch.requestReconnect();
                }
                return up;
            }

            @Override
            public void sleep(long ms) {
                try {
                    Thread.sleep(ms);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            }
        }, ChannelWaitPolicy.MAX_WAIT_MS);
        long elapsed = System.currentTimeMillis() - start;
        SDK_WAIT_POLLS.addAndGet(r.waits);
        SDK_LAST_WAIT_MS.set(elapsed);
        SDK_LAST_WAIT_OK = r.connected;
        if (r.connected) {
            SDK_WAIT_RECOVERED.incrementAndGet();
        } else {
            SDK_WAIT_TIMEOUTS.incrementAndGet();
        }
        Log.i(TAG, "sdk wait op=" + op + " connected=" + r.connected + " polls=" + r.waits
                + " elapsedMs=" + elapsed);
        return r.connected;
    }

    public static void noteMoveAttempt() {
        SDK_MOVE_ATTEMPTS.incrementAndGet();
    }

    public static void noteMoveOk() {
        SDK_MOVED_OK.incrementAndGet();
    }

    /**
     * Handles a channel drop detected while waiting for a command reply: counts it,
     * tries to reconnect within the bounded wait window, and returns the Chinese hint
     * (no silent auto-retry for physical moves because execution may be ambiguous).
     */
    public static String onSdkDrop(boolean duringMove, String op) {
        SDK_WAIT_DROP.incrementAndGet();
        if (duringMove) {
            SDK_DROP_DURING_MOVE.incrementAndGet();
        }
        boolean up = awaitSdkReady(op);
        Log.i(TAG, "sdk drop op=" + op + " duringMove=" + duringMove + " reconnected=" + up);
        return duringMove ? MotionPolicy.moveDropHint(up) : MotionPolicy.actionDropHint(up);
    }

    public static JSONObject sdkWaitJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("sdkOfflineMoves", SDK_OFFLINE_MOVES.get());
            o.put("sdkReconnectWaits", SDK_WAIT_CALLS.get());
            o.put("sdkWaits", SDK_WAIT_POLLS.get());
            o.put("sdkWaitPolls", SDK_WAIT_POLLS.get());
            o.put("sdkWaitRecovered", SDK_WAIT_RECOVERED.get());
            o.put("sdkWaitTimeouts", SDK_WAIT_TIMEOUTS.get());
            o.put("sdkLastWaitMs", SDK_LAST_WAIT_MS.get());
            o.put("sdkLastWaitOk", SDK_LAST_WAIT_OK);
            o.put("sdkDropDuringMove", SDK_DROP_DURING_MOVE.get());
            o.put("sdkWaitDrop", SDK_WAIT_DROP.get());
            o.put("sdkMoves", SDK_MOVE_ATTEMPTS.get());
            o.put("sdkMoved", SDK_MOVED_OK.get());
            o.put("sdkMoveRetries", SDK_MOVE_RETRIES.get());
        } catch (Exception ignored) {
        }
        return o;
    }

    public static String moveBlockReason() {
        CompanionService s = INSTANCE;
        if (s == null || s.safety == null) {
            return MotionPolicy.NOT_READY;
        }
        return MotionPolicy.moveBlockReason(s.isCharging(), s.batteryLevel(),
                s.safety.lastDistance(), s.safety.lastPosture(),
                Config.motionMinBattery(s), Config.obstacleThresholdMm(s),
                Config.motionAllowCharging(s),
                s.safety.isPostureStale(System.currentTimeMillis()));
    }

    public static String actionBlockReason() {
        CompanionService s = INSTANCE;
        if (s == null || s.safety == null) {
            return MotionPolicy.NOT_READY;
        }
        return MotionPolicy.actionBlockReason(s.isCharging(), s.batteryLevel(),
                s.safety.lastPosture(), Config.motionMinBattery(s),
                Config.motionAllowCharging(s),
                s.safety.isPostureStale(System.currentTimeMillis()));
    }

    public static String builtinAction(String name) {
        CompanionService s = INSTANCE;
        String block = actionBlockReason();
        if (block != null) {
            return block;
        }
        if (s == null || s.channel == null) {
            return MotionPolicy.NOT_READY;
        }
        if (!awaitSdkReady("builtinAction:" + name)) {
            return MotionPolicy.SDK_OFFLINE;
        }
        try {
            MiniChannel.Result r = s.channel.action(name);
            if (r.dropped) {
                return onSdkDrop(false, "builtinAction_drop:" + name);
            }
            if (r.ok) {
                return "ok";
            }
            Log.i(TAG, "builtinAction " + name + " code=" + r.code + " timedOut=" + r.timedOut);
            return MotionPolicy.actionFailure(r.timedOut, r.code);
        } catch (Exception e) {
            Log.w(TAG, "builtinAction " + name + " error: " + e.getMessage());
            return MotionPolicy.actionFailure(false, -1);
        }
    }

    public static String behavior(String id, boolean start) {
        CompanionService s = INSTANCE;
        if (start) {
            String block = actionBlockReason();
            if (block != null) {
                return block;
            }
        }
        if (s == null || s.channel == null) {
            return MotionPolicy.NOT_READY;
        }
        if (!awaitSdkReady("behavior:" + id)) {
            return MotionPolicy.SDK_OFFLINE;
        }
        try {
            MiniChannel.Result r = s.channel.behavior(id, start);
            if (r.dropped) {
                return onSdkDrop(false, "behavior_drop:" + id);
            }
            if (r.ok) {
                return "ok";
            }
            Log.i(TAG, "behavior " + id + " code=" + r.code + " timedOut=" + r.timedOut);
            return MotionPolicy.actionFailure(r.timedOut, r.code);
        } catch (Exception e) {
            Log.w(TAG, "behavior " + id + " error: " + e.getMessage());
            return MotionPolicy.actionFailure(false, -1);
        }
    }

    public static String stopMotion() {
        CompanionService s = INSTANCE;
        if (s == null || s.channel == null) {
            return MotionPolicy.NOT_READY;
        }
        if (!awaitSdkReady("stopMotion")) {
            return MotionPolicy.SDK_OFFLINE;
        }
        try {
            MiniChannel.Result r = s.channel.stopAction();
            if (r.dropped) {
                return onSdkDrop(false, "stop_drop");
            }
            return r.ok ? "ok" : "停止指令没成功，稍后再试一次";
        } catch (Exception e) {
            Log.w(TAG, "stopMotion error: " + e.getMessage());
            return "停止指令没成功，稍后再试一次";
        }
    }

    public static MiniChannel.LightResult light(int model, int color, int duration,
                                                int breath, int r, int g, int b) throws Exception {
        return light(model, color, duration, breath, r, g, b, false);
    }

    public static MiniChannel.LightResult light(int model, int color, int duration,
                                                int breath, int r, int g, int b,
                                                boolean force) throws Exception {
        CompanionService s = INSTANCE;
        if (s == null || s.channel == null) {
            throw new IllegalStateException("机器人通道未就绪");
        }
        return s.channel.light(model, color, duration, breath, r, g, b, force);
    }

    public static MiniChannel.LightResult lightSwitch(boolean open) throws Exception {
        CompanionService s = INSTANCE;
        if (s == null || s.channel == null) {
            throw new IllegalStateException("机器人通道未就绪");
        }
        return s.channel.lightSwitch(open);
    }

    public static boolean isPrivacy() {
        CompanionService s = INSTANCE;
        return s != null && s.privacy;
    }

    public static void setPrivacyFlag(boolean on) {
        CompanionService s = INSTANCE;
        if (s != null) {
            s.privacy = on;
        }
    }

    public static void audit(String event) {
        CompanionService s = INSTANCE;
        if (s == null || event == null) {
            return;
        }
        try {
            java.io.File f = new java.io.File(s.getFilesDir(), "audit.log");
            java.io.FileWriter w = new java.io.FileWriter(f, true);
            try {
                w.write(System.currentTimeMillis() + " " + event + "\n");
            } finally {
                w.close();
            }
        } catch (Exception ignored) {
        }
    }

    public static VisionService.Result capturePhoto() {
        CompanionService s = INSTANCE;
        if (s == null || s.vision == null) {
            VisionService.Result r = new VisionService.Result();
            r.error = "not ready";
            return r;
        }
        return s.vision.captureSync(14000);
    }

    public static void startWatch() {
        CompanionService s = INSTANCE;
        if (s != null && s.watcher != null) {
            s.watcher.start();
        }
    }

    public static void stopWatch() {
        CompanionService s = INSTANCE;
        if (s != null && s.watcher != null) {
            s.watcher.stop();
        }
    }

    public static boolean isWatching() {
        CompanionService s = INSTANCE;
        return s != null && s.watcher != null && s.watcher.isRunning();
    }

    public static int lastFaces() {
        CompanionService s = INSTANCE;
        return s == null || s.watcher == null ? -1 : s.watcher.lastFaces();
    }

    public static boolean chargingNow() {
        CompanionService s = INSTANCE;
        return s != null && s.isCharging();
    }

    public static android.content.Context appContext() {
        return INSTANCE;
    }

    public static int batteryNow() {
        CompanionService s = INSTANCE;
        return s == null ? -1 : s.batteryLevel();
    }

    public static String move(int direction, int step) {
        CompanionService s = INSTANCE;
        if (s == null || s.safety == null) {
            return MotionPolicy.NOT_READY;
        }
        String block = moveBlockReason();
        if (block != null) {
            return block;
        }
        if (!awaitSdkReady("move")) {
            return MotionPolicy.SDK_OFFLINE;
        }
        return s.safety.move(direction, step);
    }

    public static void debugPosture(int status) {
        CompanionService s = INSTANCE;
        if (s != null && s.safety != null) {
            s.safety.debugPosture(status);
        }
    }

    public static String rtcOffer(String sdp) {
        CompanionService s = INSTANCE;
        if (s == null) {
            return "error: not ready";
        }
        WebRtcServer server;
        synchronized (CompanionService.class) {
            if (s.rtc == null) {
                // WebRTC's capturer opens the camera itself; let MJPEG release it first.
                if (s.camera != null) {
                    s.camera.forceStop();
                }
                try {
                    Thread.sleep(1200);
                } catch (InterruptedException ignored) {
                }
                s.rtc = new WebRtcServer(s);
            }
            server = s.rtc;
        }
        return server.offer(sdp, 9000);
    }

    public static void cameraAcquire() {
        CompanionService s = INSTANCE;
        if (s != null && s.camera != null) {
            s.camera.acquire();
        }
    }

    public static void cameraRelease() {
        CompanionService s = INSTANCE;
        if (s != null && s.camera != null) {
            s.camera.release();
        }
    }

    public static byte[] cameraFrame(long maxAgeMs) {
        CompanionService s = INSTANCE;
        return s == null || s.camera == null ? null : s.camera.latest(maxAgeMs);
    }

    public static long cameraLatestAt() {
        CompanionService s = INSTANCE;
        return s == null || s.camera == null ? 0 : s.camera.latestAt();
    }

    public static int cameraWidth() {
        return MjpegCamera.W;
    }

    public static int cameraHeight() {
        return MjpegCamera.H;
    }

    public static boolean cameraBusy() {
        CompanionService s = INSTANCE;
        if (s == null) {
            return false;
        }
        return (s.rtc != null && s.rtc.isCapturing()) || (s.camera != null && s.camera.hasClients());
    }

    public static void rtcStop() {
        CompanionService s = INSTANCE;
        if (s != null && s.rtc != null) {
            s.rtc.stop();
        }
    }

    public static JSONObject sensorState() {
        JSONObject o = new JSONObject();
        CompanionService s = INSTANCE;
        int ir = -1;
        int posture = -1;
        long postureAt = 0;
        boolean stand = true;
        boolean avoid = true;
        boolean greet = true;
        int threshold = 300;
        int obstacleThreshold = 500;
        long lastFallAt = 0;
        boolean postureStale = false;
        String postureSource = "unknown";
        long postureResetAt = 0;
        String postureResetReason = "";
        if (s != null && s.safety != null) {
            ir = s.safety.lastDistance();
            posture = s.safety.lastPosture();
            postureAt = s.safety.lastPostureAt();
            lastFallAt = s.safety.lastFallAt();
            postureStale = s.safety.isPostureStale(System.currentTimeMillis());
            postureSource = s.safety.postureSource();
            postureResetAt = s.safety.postureResetAt();
            postureResetReason = s.safety.postureResetReason();
            stand = Config.autoStandEnabled(s);
            avoid = Config.safetyAvoidanceEnabled(s);
            greet = Config.faceGreetEnabled(s);
            threshold = Config.irThreshold(s);
            obstacleThreshold = Config.obstacleThresholdMm(s);
        }
        try {
            o.put("ir", ir);
            o.put("irMm", ir);
            o.put("posture", posture);
            o.put("posture_name", SafetyMonitor.postureName(posture));
            o.put("postureAt", postureAt);
            o.put("postureAgeMs", com.ubt.companion.job.PosturePolicy.ageMs(
                    postureAt, System.currentTimeMillis()));
            o.put("postureStale", postureStale);
            o.put("postureSource", postureSource);
            o.put("postureResetAt", postureResetAt > 0 ? postureResetAt : JSONObject.NULL);
            o.put("postureResetReason", postureResetReason);
            Boolean fall = com.ubt.companion.job.VisionParams.fallDetected(posture);
            Boolean obstacle = com.ubt.companion.job.VisionParams.obstacle(ir, obstacleThreshold);
            o.put("fallDetected", fall == null ? JSONObject.NULL : fall);
            o.put("lastFallAt", lastFallAt > 0 ? lastFallAt : JSONObject.NULL);
            o.put("obstacle", obstacle == null ? JSONObject.NULL : obstacle);
            o.put("obstacleThresholdMm", obstacleThreshold);
            o.put("motionMinBattery", Config.motionMinBattery(s));
            o.put("auto_stand", stand);
            o.put("avoidance", avoid);
            o.put("face_greet", greet);
            o.put("threshold", threshold);
        } catch (Exception ignored) {
        }
        return o;
    }

    // ---- A9 privacy audit ring (queryable with sessionId via /api/privacy/events) ----

    private static final java.util.ArrayDeque<String> PRIVACY_EVENTS =
            new java.util.ArrayDeque<String>();

    public static void recordPrivacyEvent(String type, String path, String sessionId) {
        try {
            JSONObject e = new JSONObject();
            e.put("ts", System.currentTimeMillis());
            e.put("type", type == null ? "" : type);
            e.put("path", path == null ? "" : path);
            e.put("sessionId", sessionId == null ? "" : sessionId);
            synchronized (PRIVACY_EVENTS) {
                PRIVACY_EVENTS.addLast(e.toString());
                while (PRIVACY_EVENTS.size() > 200) {
                    PRIVACY_EVENTS.removeFirst();
                }
            }
        } catch (Exception ignored) {
        }
        audit("privacy_event " + type + " path=" + path + " session=" + sessionId);
    }

    public static JSONArray privacyEvents(String sessionId, int limit) {
        JSONArray arr = new JSONArray();
        int max = Math.max(1, Math.min(200, limit));
        java.util.ArrayList<JSONObject> matched = new java.util.ArrayList<JSONObject>();
        synchronized (PRIVACY_EVENTS) {
            for (String s : PRIVACY_EVENTS) {
                try {
                    JSONObject e = new JSONObject(s);
                    if (sessionId != null && !sessionId.isEmpty()
                            && !sessionId.equals(e.optString("sessionId", ""))) {
                        continue;
                    }
                    matched.add(e);
                } catch (Exception ignored) {
                }
            }
        }
        int from = Math.max(0, matched.size() - max);
        for (int i = from; i < matched.size(); i++) {
            arr.put(matched.get(i));
        }
        return arr;
    }

    /** K-11: actively re-subscribe posture and report honestly whether a fresh event arrived. */
    public static JSONObject refreshPostureJson() {
        JSONObject o = new JSONObject();
        try {
            CompanionService s = INSTANCE;
            if (s == null || s.safety == null) {
                o.put("ok", false);
                o.put("error", "not ready");
                return o;
            }
            long start = System.currentTimeMillis();
            long coolBefore = s.safety.postureRefreshCooldownRemaining();
            boolean refreshed = s.safety.refreshPosture(
                    com.ubt.companion.job.PosturePolicy.REFRESH_WAIT_MS);
            int posture = s.safety.lastPosture();
            long at = s.safety.lastPostureAt();
            o.put("ok", true);
            o.put("posture", posture);
            o.put("postureName", SafetyMonitor.postureName(posture));
            o.put("postureAt", at);
            o.put("postureAgeMs", com.ubt.companion.job.PosturePolicy.ageMs(
                    at, System.currentTimeMillis()));
            o.put("refreshed", refreshed);
            o.put("stale", !refreshed);
            o.put("postureStale", s.safety.isPostureStale(System.currentTimeMillis()));
            o.put("postureSource", s.safety.postureSource());
            Boolean fall = com.ubt.companion.job.VisionParams.fallDetected(posture);
            o.put("fallDetected", fall == null ? JSONObject.NULL : fall);
            o.put("cooldown", coolBefore > 0);
            if (coolBefore > 0) {
                o.put("cooldownRemainingMs", coolBefore);
            }
            o.put("waitedMs", System.currentTimeMillis() - start);
        } catch (Exception e) {
            try {
                o.put("ok", false);
                o.put("error", String.valueOf(e.getMessage()));
            } catch (Exception ignored) {
            }
        }
        return o;
    }

    /** Explicit manual confirmation reset for a stuck fall posture (only 7/8 -> 1). */
    public static JSONObject resetPostureJson(String reason) {
        JSONObject o = new JSONObject();
        try {
            CompanionService s = INSTANCE;
            if (s == null || s.safety == null) {
                o.put("ok", false);
                o.put("code", "not_ready");
                o.put("error", "not ready");
                o.put("message", "我现在还动不了，稍后再试一次");
                return o;
            }
            long now = System.currentTimeMillis();
            int prev = s.safety.lastPosture();
            String rs = reason == null || reason.trim().isEmpty() ? "manual_confirm" : reason.trim();
            if (!com.ubt.companion.job.PosturePolicy.canManualReset(prev)) {
                o.put("ok", false);
                o.put("code", "not_fall_posture");
                o.put("previousPosture", prev);
                o.put("posture", prev);
                o.put("postureName", SafetyMonitor.postureName(prev));
                o.put("postureSource", s.safety.postureSource());
                o.put("postureStale", s.safety.isPostureStale(now));
                o.put("message", "当前姿态是" + SafetyMonitor.postureName(prev) + "，不是摔倒状态，无需复位");
                return o;
            }
            boolean ok = s.safety.manualResetPosture(rs);
            if (!ok) {
                o.put("ok", false);
                o.put("code", "reset_failed");
                o.put("message", "姿态复位没有成功");
                return o;
            }
            o.put("ok", true);
            o.put("code", "reset");
            o.put("previousPosture", prev);
            o.put("posture", 1);
            o.put("postureName", SafetyMonitor.postureName(1));
            o.put("postureAt", s.safety.lastPostureAt());
            o.put("postureSource", s.safety.postureSource());
            o.put("postureStale", false);
            o.put("fallDetected", false);
            o.put("lastFallAt", JSONObject.NULL);
            o.put("resetAt", s.safety.postureResetAt());
            o.put("reason", s.safety.postureResetReason());
            String moveBlock = moveBlockReason();
            o.put("moveBlockReason", moveBlock == null ? "" : moveBlock);
            o.put("moveAllowed", moveBlock == null);
            o.put("message", "姿态已复位，我站好了");
            audit("posture_manual_reset prev=" + prev + " reason=" + rs);
        } catch (Exception e) {
            try {
                o.put("ok", false);
                o.put("code", "reset_error");
                o.put("message", "姿态复位没有成功");
                o.put("error", String.valueOf(e.getMessage()));
            } catch (Exception ignored) {
            }
        }
        return o;
    }

    private void sendScreen(String text) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "screen");
            o.put("text", text);
            send(o.toString());
        } catch (Exception e) {
            Log.w(TAG, "screen send failed: " + e);
        }
    }

    @Override
    public void onDestroy() {
        INSTANCE = null;
        if (rtc != null) {
            rtc.stop();
        }
        if (safety != null) {
            safety.stop();
        }
        if (watcher != null) {
            watcher.stop();
        }
        if (music != null) {
            music.stop();
        }
        if (web != null) {
            web.stop();
        }
        RUNNING = false;
        STATUS = "已停止";
        started.set(false);
        if (cloud != null) {
            cloud.stop();
        }
        try {
            ServerSocket ss = serverSocket;
            if (ss != null) {
                ss.close();
            }
        } catch (IOException ignored) {
        }
        Ws.Conn c = client;
        if (c != null) {
            c.close();
        }
        channel.close();
        heartbeat.shutdownNow();
        worker.shutdownNow();
        stopForeground(true);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
