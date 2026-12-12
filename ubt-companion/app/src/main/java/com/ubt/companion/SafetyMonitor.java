package com.ubt.companion;

import android.content.Context;
import android.util.Log;

import com.ubt.companion.mini.MiniChannel;
import com.ubt.companion.mini.MiniProto;

/** Infrared avoidance, fall detection and auto stand-up. */
public final class SafetyMonitor implements MiniChannel.EventListener {
    private static final String TAG = "UbSafety";

    public static final int DIR_LEFT = 1;
    public static final int DIR_RIGHT = 2;
    public static final int DIR_FORWARD = 3;
    public static final int DIR_BACKWARD = 4;

    private final Context ctx;
    private final MiniChannel channel;
    private volatile boolean running;
    private volatile int lastDistance = -1;
    private volatile int lastPosture = -1;
    private volatile long lastForwardAt;
    private volatile long lastAvoidAt;
    private volatile long lastStandAt;
    private volatile long lastHeadAt;
    private Thread thread;

    public SafetyMonitor(Context ctx, MiniChannel channel) {
        this.ctx = ctx;
        this.channel = channel;
    }

    // Movement and IR/posture safety run through Companion's local Alpha Mini channel.
    public synchronized void start() {
        if (running) {
            return;
        }
        running = true;
        channel.setEventListener(this);
        thread = new Thread(new Runnable() {
            @Override
            public void run() {
                subscribeLoop();
            }
        }, "safety-sub");
        thread.setDaemon(true);
        thread.start();
    }

    public synchronized void stop() {
        running = false;
        channel.setEventListener(null);
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    channel.subscribePosture(false);
                } catch (Throwable ignored) {
                }
                try {
                    channel.subscribeInfrared(false, 1000);
                } catch (Throwable ignored) {
                }
                try {
                    channel.subscribeHeadRacket(false);
                } catch (Throwable ignored) {
                }
            }
        }, "safety-stop");
        t.setDaemon(true);
        t.start();
    }

    private void subscribeLoop() {
        while (running) {
            try {
                MiniChannel.Result program = channel.enterProgram();
                Log.i(TAG, "enterProgram target=" + program.target + " code=" + program.code);
                sleep(6000);
                MiniChannel.Result posture = channel.subscribePosture(true);
                MiniChannel.Result ir = channel.subscribeInfrared(true, 1000);
                MiniChannel.Result head = channel.subscribeHeadRacket(true);
                Log.i(TAG, "subscribed posture ok=" + posture.ok + " target=" + posture.target + " code=" + posture.code
                        + " ir ok=" + ir.ok + " target=" + ir.target + " code=" + ir.code
                        + " head ok=" + head.ok + " target=" + head.target + " code=" + head.code);
                return;
            } catch (Exception e) {
                Log.w(TAG, "subscribe failed: " + e.getMessage());
                sleep(15000);
            }
        }
    }

    public int lastDistance() {
        return lastDistance;
    }

    public int lastPosture() {
        return lastPosture;
    }

    public void debugPosture(int status) {
        int previous = lastPosture;
        lastPosture = status;
        maybeStand(previous, status);
    }

    public String move(int direction, int step) {
        try {
            int s = Math.max(1, Math.min(30, step));
            if (direction == DIR_FORWARD) {
                lastForwardAt = System.currentTimeMillis();
            }
            MiniChannel.Result r = channel.move(direction, s);
            return r.ok ? "ok" : "failed";
        } catch (Exception e) {
            return String.valueOf(e.getMessage());
        }
    }

    @Override
    public void onEvent(int command, MiniProto.Frame frame) {
        if (command == 12) {
            int distance = (int) frame.getLong(1, -1);
            if (distance >= 0) {
                lastDistance = distance;
            }
            maybeAvoid(distance);
            return;
        }
        if (command == 13) {
            int status = (int) frame.getLong(1, -1);
            int previous = lastPosture;
            lastPosture = status;
            maybeStand(previous, status);
            return;
        }
        if (command == 14) {
            long now = System.currentTimeMillis();
            if (now - lastHeadAt > 3000) {
                lastHeadAt = now;
                CloudAgent.sayNow("别拍我的头");
            }
        }
    }

    private void maybeAvoid(int distance) {
        if (!Config.safetyAvoidanceEnabled(ctx)) {
            return;
        }
        long now = System.currentTimeMillis();
        int threshold = Config.irThreshold(ctx);
        if (distance <= 0 || distance >= threshold) {
            return;
        }
        if (now - lastForwardAt > 8000 || now - lastAvoidAt < 4000) {
            return;
        }
        lastAvoidAt = now;
        CompanionService.setScreen("避障：前方" + distance + "mm，后退");
        thread("safety-avoid", new Runnable() {
            @Override
            public void run() {
                move(DIR_BACKWARD, 3);
                CloudAgent.sayNow("前面有障碍，我后退一下");
            }
        });
    }

    private void maybeStand(int previous, int status) {
        if (!Config.autoStandEnabled(ctx)) {
            return;
        }
        final boolean fallen = status == 7 || status == 8;
        boolean wasFallen = previous == 7 || previous == 8;
        long now = System.currentTimeMillis();
        if (fallen && !wasFallen && now - lastStandAt > 15000) {
            lastStandAt = now;
            CompanionService.setScreen("检测到跌倒，准备站起");
            thread("safety-stand", new Runnable() {
                @Override
                public void run() {
                    sleep(800);
                    try {
                        MiniChannel.Result r = channel.revertOrigin();
                        Log.i(TAG, "revertOrigin ok=" + r.ok);
                        CloudAgent.sayNow("我摔倒了，正在站起来");
                        boolean stood = false;
                        for (int i = 0; i < 10; i++) {
                            sleep(1000);
                            if (lastPosture == 1) {
                                stood = true;
                                break;
                            }
                        }
                        if (!stood && (lastPosture == 7 || lastPosture == 8)) {
                            MiniChannel.Result fallback = channel.action("stand_up");
                            Log.i(TAG, "stand_up fallback ok=" + fallback.ok + " code=" + fallback.code);
                            for (int i = 0; i < 8; i++) {
                                sleep(1000);
                                if (lastPosture == 1) {
                                    stood = true;
                                    break;
                                }
                            }
                        }
                        if (!stood) {
                            CloudAgent.sayNow("我站不起来，请帮帮我");
                        }
                    } catch (Exception e) {
                        CloudAgent.sayNow("我摔倒了，但站不起来，请帮帮我");
                    }
                }
            });
        } else if (status == 1 && wasFallen) {
            CloudAgent.sayNow("我站起来了");
        }
    }

    public static String postureName(int status) {
        switch (status) {
            case 1: return "站立";
            case 2: return "左弓步";
            case 3: return "右弓步";
            case 4: return "坐下";
            case 5: return "蹲下";
            case 6: return "跪下";
            case 7: return "侧躺";
            case 8: return "平躺";
            case 9: return "左劈叉";
            case 10: return "右劈叉";
            case 11: return "弯腰";
            default: return "未知";
        }
    }

    private static void thread(String name, Runnable r) {
        Thread t = new Thread(r, name);
        t.setDaemon(true);
        t.start();
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }
}
