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

import com.ubt.companion.mini.MiniChannel;
import com.ubt.companion.ws.Ws;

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

    @Override
    public void onCreate() {
        super.onCreate();
        INSTANCE = this;
        channel = new MiniChannel();
        music = new MusicPlayer(this, channel);
        vision = new VisionService(this);
        watcher = new VisionWatcher(vision);
        safety = new SafetyMonitor(this, channel);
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
                    MiniChannel.Result r = withRetry(new Callable<MiniChannel.Result>() {
                        @Override
                        public MiniChannel.Result call() throws Exception {
                            return channel.action(o.optString("name", ""));
                        }
                    });
                    ack(id, r.ok, r.ok ? null : err("action", r));
                    break;
                }
                case "behavior": {
                    MiniChannel.Result r = withRetry(new Callable<MiniChannel.Result>() {
                        @Override
                        public MiniChannel.Result call() throws Exception {
                            return channel.behavior(o.optString("name", ""), o.optBoolean("start", true));
                        }
                    });
                    ack(id, r.ok, r.ok ? null : err("behavior", r));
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
                    MiniChannel.Result r = withRetry(new Callable<MiniChannel.Result>() {
                        @Override
                        public MiniChannel.Result call() throws Exception {
                            return channel.stopAction();
                        }
                    });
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

    public static String builtinAction(String name) {
        CompanionService s = INSTANCE;
        if (s == null || s.channel == null) {
            return "机器人通道未就绪";
        }
        try {
            MiniChannel.Result r = s.channel.action(name);
            return r.ok ? "ok" : ("动作执行失败 code=" + r.code);
        } catch (Exception e) {
            return "动作执行失败：" + e.getMessage();
        }
    }

    public static String behavior(String id, boolean start) {
        CompanionService s = INSTANCE;
        if (s == null || s.channel == null) {
            return "机器人通道未就绪";
        }
        try {
            MiniChannel.Result r = s.channel.behavior(id, start);
            return r.ok ? "ok" : ("动作执行失败 code=" + r.code);
        } catch (Exception e) {
            return "动作执行失败：" + e.getMessage();
        }
    }

    public static String stopMotion() {
        CompanionService s = INSTANCE;
        if (s == null || s.channel == null) {
            return "机器人通道未就绪";
        }
        try {
            MiniChannel.Result r = s.channel.stopAction();
            return r.ok ? "ok" : ("停止失败 code=" + r.code);
        } catch (Exception e) {
            return "停止失败：" + e.getMessage();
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

    public static int batteryNow() {
        CompanionService s = INSTANCE;
        return s == null ? -1 : s.batteryLevel();
    }

    public static String move(int direction, int step) {
        CompanionService s = INSTANCE;
        if (s == null || s.safety == null) {
            return "not ready";
        }
        if (s.isCharging()) {
            return "充电中，请断开充电线后再遥控";
        }
        int level = s.batteryLevel();
        if (level >= 0 && level < 20 && !Config.devIgnoreLowBattery(s)) {
            return "电量过低，已禁止移动";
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
        boolean stand = true;
        boolean avoid = true;
        boolean greet = true;
        int threshold = 300;
        if (s != null && s.safety != null) {
            ir = s.safety.lastDistance();
            posture = s.safety.lastPosture();
            stand = Config.autoStandEnabled(s);
            avoid = Config.safetyAvoidanceEnabled(s);
            greet = Config.faceGreetEnabled(s);
            threshold = Config.irThreshold(s);
        }
        try {
            o.put("ir", ir);
            o.put("posture", posture);
            o.put("posture_name", SafetyMonitor.postureName(posture));
            o.put("auto_stand", stand);
            o.put("avoidance", avoid);
            o.put("face_greet", greet);
            o.put("threshold", threshold);
        } catch (Exception ignored) {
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
