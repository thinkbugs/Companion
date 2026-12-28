package com.ubt.companion;

import android.util.Log;

import com.ubt.companion.mini.MiniChannel;

/** Mouth-light state machine: idle green breath / listening blue / speaking white /
 * alert red flash / privacy off. All sends are fire-and-forget, coalesced. */
public final class LightPolicy {
    private static final String TAG = "UbLight";
    public static final String IDLE = "idle";
    public static final String LISTENING = "listening";
    public static final String SPEAKING = "speaking";
    public static final String ALERT = "alert";
    public static final String PRIVACY = "privacy";

    private static volatile String state = "";
    private static volatile String target = IDLE;
    private static volatile long holdUntil;
    private static volatile boolean sdkCmd;
    private static volatile int lastCommand;
    private static volatile boolean lastOk;
    private static volatile long lastCode;
    private static volatile boolean retrying;
    private static Thread worker;

    private LightPolicy() {
    }

    public static String state() {
        return state.isEmpty() ? IDLE : state;
    }

    public static boolean sdkCmd() {
        return sdkCmd;
    }

    public static int lastCommand() {
        return lastCommand;
    }

    public static long lastCode() {
        return lastCode;
    }

    public static String busySource() {
        if (lastCode == 403 && CompanionService.chargingNow()) {
            return "charging_led";
        }
        return lastCode == 403 ? "busy" : "";
    }

    public static void setState(String s) {
        if (s == null || s.isEmpty()) {
            return;
        }
        target = s;
        ensureWorker();
    }

    public static synchronized void ensureWorker() {
        if (worker != null && worker.isAlive()) {
            return;
        }
        worker = new Thread(new Runnable() {
            @Override
            public void run() {
                String last = "";
                while (true) {
                    try {
                        String want = target;
                        if (System.currentTimeMillis() < holdUntil) {
                            Thread.sleep(300);
                            continue;
                        }
                        if (want.equals(last)) {
                            Thread.sleep(300);
                            continue;
                        }
                        last = want;
                        send(want);
                    } catch (InterruptedException e) {
                        return;
                    } catch (Throwable e) {
                        Log.w(TAG, "light loop: " + e);
                    }
                }
            }
        }, "light-policy");
        worker.setDaemon(true);
        worker.start();
    }

    private static void send(String s) {
        int mode = 0, color = 4, duration = -1, breath = 1500, r = 255, g = 255, b = 255;
        if (IDLE.equals(s)) {
            mode = 1;
            color = 2;
            r = 0;
            g = 255;
            b = 0;
        } else if (LISTENING.equals(s)) {
            color = 0;
            r = 0;
            g = 0;
            b = 255;
        } else if (SPEAKING.equals(s)) {
            color = 4;
        } else if (ALERT.equals(s)) {
            mode = 1;
            color = 1;
            breath = 600;
            r = 255;
            g = 0;
            b = 0;
        } else if (PRIVACY.equals(s)) {
            try {
                MiniChannel.LightResult lr = CompanionService.lightSwitch(false);
                sdkCmd = lr.ack();
                lastCommand = lr.command;
                lastOk = lr.ok;                lastCode = lr.code;
                state = s;
                Log.i(TAG, "light " + s + " cmd=" + lr.command + " ok=" + lr.ok + " code=" + lr.code);
            } catch (Throwable e) {
                sdkCmd = false;
                lastOk = false;
                state = s;
                Log.w(TAG, "light " + s + " failed: " + e.getMessage());
            }
            return;
        }
        try {
            MiniChannel.LightResult lr = CompanionService.light(mode, color, duration, breath,
                    r, g, b, false);
            sdkCmd = lr.ack();
            lastCommand = lr.command;
            lastOk = lr.ok;            lastCode = lr.code;
            state = s;
            Log.i(TAG, "light " + s + " cmd=" + lr.command + " ok=" + lr.ok + " code=" + lr.code);
        } catch (Throwable e) {
            sdkCmd = false;
            lastOk = false;
            state = s;
            Log.w(TAG, "light " + s + " failed: " + e.getMessage());
        }
    }

    /** Manual override via /api/light. Returns the raw SDK result. */
    public static MiniChannel.LightResult manual(String mode, String color, int duration, int breath)
            throws Exception {
        holdUntil = System.currentTimeMillis() + (duration > 0 ? duration : 10000);
        state = "manual";
        if ("off".equalsIgnoreCase(mode)) {
            MiniChannel.LightResult lr = CompanionService.lightSwitch(false);
            sdkCmd = lr.ack();
            lastCommand = lr.command;
            lastOk = lr.ok;            lastCode = lr.code;
            if (lr.code == 403) {
                retrySwitch(false);
            }
            return lr;
        }
        int m = "breath".equalsIgnoreCase(mode) ? 1 : 0;
        int c = 4;
        int r = 255, g = 255, b = 255;
        if ("red".equalsIgnoreCase(color)) {
            c = 1;
            r = 255;
            g = 0;
            b = 0;
        } else if ("green".equalsIgnoreCase(color)) {
            c = 2;
            r = 0;
            g = 255;
            b = 0;
        } else if ("blue".equalsIgnoreCase(color)) {
            c = 0;
            r = 0;
            g = 0;
            b = 255;
        } else if ("white".equalsIgnoreCase(color) || color == null || color.isEmpty()) {
            c = 4;
        }
        int dur = duration > 0 ? duration : -1;
        int br = breath > 0 ? breath : 1500;
        MiniChannel.LightResult lr = CompanionService.light(m, c, dur, br, r, g, b, true);
        sdkCmd = lr.ack();
        lastCommand = lr.command;
        lastOk = lr.ok;        lastCode = lr.code;
        if (lr.code == 403) {
            retryManual(m, c, dur, br, r, g, b);
        }
        return lr;
    }

    private static void retryManual(final int m, final int c, final int dur, final int br,
                                    final int r, final int g, final int b) {
        if (retrying) {
            return;
        }
        retrying = true;
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                int[] delays = new int[]{200, 400, 800};
                try {
                    for (int d : delays) {
                        try {
                            Thread.sleep(d);
                        } catch (InterruptedException e) {
                            return;
                        }
                        try {
                            MiniChannel.LightResult lr = CompanionService.light(m, c, dur, br, r, g, b, true);
                            sdkCmd = lr.ack();
                            lastCommand = lr.command;
                            lastOk = lr.ok;
                            lastCode = lr.code;
                            if (lr.ok || lr.code != 403) {
                                break;
                            }
                        } catch (Throwable ignored) {
                        }
                    }
                } finally {
                    retrying = false;
                }
            }
        }, "light-retry");
        t.setDaemon(true);
        t.start();
    }

    private static void retrySwitch(final boolean open) {
        if (retrying) {
            return;
        }
        retrying = true;
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                int[] delays = new int[]{200, 400, 800};
                try {
                    for (int d : delays) {
                        try {
                            Thread.sleep(d);
                        } catch (InterruptedException e) {
                            return;
                        }
                        try {
                            MiniChannel.LightResult lr = CompanionService.lightSwitch(open);
                            sdkCmd = lr.ack();
                            lastCommand = lr.command;
                            lastOk = lr.ok;
                            lastCode = lr.code;
                            if (lr.ok || lr.code != 403) {
                                break;
                            }
                        } catch (Throwable ignored) {
                        }
                    }
                } finally {
                    retrying = false;
                }
            }
        }, "light-retry-switch");
        t.setDaemon(true);
        t.start();
    }
}
