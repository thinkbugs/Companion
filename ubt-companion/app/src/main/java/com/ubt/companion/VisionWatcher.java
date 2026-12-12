package com.ubt.companion;

import android.util.Log;

/** Periodic face watching with entry/exit announcements. */
public final class VisionWatcher {
    private static final String TAG = "UbWatch";

    private final VisionService vision;
    private volatile boolean running;
    private volatile int lastFaces = -1;
    private long lastGreet;
    private Thread thread;

    public VisionWatcher(VisionService vision) {
        this.vision = vision;
    }

    public synchronized void start() {
        if (running) {
            return;
        }
        running = true;
        lastFaces = -1;
        thread = new Thread(new Runnable() {
            @Override
            public void run() {
                loop();
            }
        }, "vision-watch");
        thread.setDaemon(true);
        thread.start();
        CompanionService.setScreen("看护已开启");
    }

    public synchronized void stop() {
        running = false;
        Thread t = thread;
        if (t != null) {
            t.interrupt();
        }
        CompanionService.setScreen("看护已关闭");
    }

    public boolean isRunning() {
        return running;
    }

    public int lastFaces() {
        return lastFaces;
    }

    private void loop() {
        while (running) {
            VisionService.Result r = vision.captureSync(14000);
            if (!running) {
                break;
            }
            if (r.error != null && !r.error.isEmpty()) {
                Log.w(TAG, "capture error " + r.error);
                CompanionService.setScreen("视觉：" + r.error);
                sleep(8000);
                continue;
            }
            int faces = Math.max(0, r.faces);
            long now = System.currentTimeMillis();
            if (faces > 0 && lastFaces <= 0) {
                CompanionService.setScreen("看护：检测到" + faces + "人");
                if (now - lastGreet > 60000) {
                    lastGreet = now;
                    CloudAgent.sayNow("你好，欢迎光临");
                }
            } else if (faces == 0 && lastFaces > 0) {
                CompanionService.setScreen("看护：人离开了");
            }
            lastFaces = faces;
            sleep(4000);
        }
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }
}
