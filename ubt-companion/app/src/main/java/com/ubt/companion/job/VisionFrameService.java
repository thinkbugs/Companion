package com.ubt.companion.job;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Log;

import com.ubt.companion.CompanionService;

import java.io.ByteArrayOutputStream;

/**
 * Serves the latest camera JPEG for edge YOLO with frame metadata.
 * Holds the camera for a short idle lease so 1-2 fps pulls do not thrash it.
 */
public final class VisionFrameService {
    private static final String TAG = "UbVisionFrame";
    private static final long IDLE_RELEASE_MS = 6000;
    private static final long MAX_FRAME_AGE_MS = 2000;

    public static final class Frame {
        public byte[] jpeg;
        public long ts;
        public String frameId;
        public int width;
        public int height;
    }

    private static final Object LOCK = new Object();
    private static boolean holding;
    private static long lastPullAt;

    private VisionFrameService() {
    }

    /** Returns a frame or null; never fabricates pixels. */
    public static Frame next(long waitMs) {
        synchronized (LOCK) {
            if (!holding) {
                CompanionService.cameraAcquire();
                holding = true;
            }
            lastPullAt = System.currentTimeMillis();
        }
        scheduleIdleRelease();
        long deadline = System.currentTimeMillis() + Math.max(200, Math.min(3000, waitMs));
        while (System.currentTimeMillis() < deadline) {
            byte[] b = CompanionService.cameraFrame(MAX_FRAME_AGE_MS);
            if (b != null && b.length > 0) {
                Frame f = new Frame();
                f.jpeg = b;
                f.ts = CompanionService.cameraLatestAt();
                if (f.ts <= 0) {
                    f.ts = System.currentTimeMillis();
                }
                f.width = CompanionService.cameraWidth();
                f.height = CompanionService.cameraHeight();
                f.frameId = "f-" + f.ts + "-" + b.length;
                return f;
            }
            try {
                Thread.sleep(80);
            } catch (InterruptedException ignored) {
                break;
            }
        }
        Log.w(TAG, "no camera frame before deadline");
        return null;
    }

    /**
     * Scales and/or recompresses a frame (A1). With reqWidth==0 && quality==0 the
     * original JPEG bytes and 640x480 metadata are returned unchanged.
     */
    public static Frame transform(Frame src, int reqWidth, int quality) {
        if (src == null) {
            return null;
        }
        if (reqWidth <= 0 && quality <= 0) {
            return src;
        }
        int q = quality > 0 ? quality : VisionParams.DEFAULT_QUALITY;
        Bitmap decoded = null;
        Bitmap scaled = null;
        try {
            decoded = BitmapFactory.decodeByteArray(src.jpeg, 0, src.jpeg.length);
            if (decoded == null) {
                return null;
            }
            int sw = decoded.getWidth();
            int sh = decoded.getHeight();
            int tw = reqWidth > 0 ? reqWidth : sw;
            int th = reqWidth > 0 ? VisionParams.scaledHeight(sw, sh, tw) : sh;
            Bitmap outBmp = decoded;
            if (tw != sw || th != sh) {
                scaled = Bitmap.createScaledBitmap(decoded, tw, th, true);
                outBmp = scaled;
            }
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            if (!outBmp.compress(Bitmap.CompressFormat.JPEG, Math.max(1, Math.min(100, q)), bos)) {
                return null;
            }
            byte[] jpg = bos.toByteArray();
            Frame f = new Frame();
            f.jpeg = jpg;
            f.ts = src.ts;
            f.width = outBmp.getWidth();
            f.height = outBmp.getHeight();
            f.frameId = VisionParams.frameId(f.ts, f.width, f.height, q, jpg.length);
            return f;
        } catch (Throwable e) {
            Log.w(TAG, "transform failed: " + e.getMessage());
            return null;
        } finally {
            try {
                if (scaled != null && scaled != decoded) {
                    scaled.recycle();
                }
                if (decoded != null) {
                    decoded.recycle();
                }
            } catch (Throwable ignored) {
            }
        }
    }

    /** Drops the frame service's camera lease immediately (e.g. after QR scan finishes). */
    public static void releaseNow() {
        synchronized (LOCK) {
            if (holding) {
                holding = false;
                lastPullAt = 0;
                CompanionService.cameraRelease();
            }
        }
    }

    private static void scheduleIdleRelease() {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    Thread.sleep(IDLE_RELEASE_MS);
                } catch (InterruptedException ignored) {
                    return;
                }
                synchronized (LOCK) {
                    if (holding && System.currentTimeMillis() - lastPullAt >= IDLE_RELEASE_MS) {
                        CompanionService.cameraRelease();
                        holding = false;
                    }
                }
            }
        }, "vision-frame-release");
        t.setDaemon(true);
        t.start();
    }
}
