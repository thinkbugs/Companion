package com.ubt.companion.job;

/** Pure helpers for Wave1 A1/A3/A7 (frame params, local vision, safety state). */
public final class VisionParams {
    public static final int MIN_WIDTH = 160;
    public static final int MAX_WIDTH = 960;
    public static final int DEFAULT_QUALITY = 90;
    public static final int DEFAULT_OBSTACLE_MM = 500;

    private VisionParams() {
    }

    /** `w` wins over `maxWidth`; 0 means "not requested" (keep original size). */
    public static int parseWidth(Integer w, Integer maxWidth) {
        Integer v = w != null ? w : maxWidth;
        if (v == null || v <= 0) {
            return 0;
        }
        return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, v));
    }

    /** 0 means "not requested" (keep original bytes when width is also absent). */
    public static int parseQuality(Integer q) {
        if (q == null || q <= 0) {
            return 0;
        }
        return Math.max(1, Math.min(100, q));
    }

    /** Stream fps cap (1..15); 0 means keep the existing default cadence. */
    public static int parseFps(Integer fps) {
        if (fps == null || fps <= 0) {
            return 0;
        }
        return Math.max(1, Math.min(15, fps));
    }

    public static int scaledHeight(int srcW, int srcH, int targetW) {
        if (srcW <= 0 || srcH <= 0 || targetW <= 0) {
            return 0;
        }
        int h = Math.round(srcH * (targetW / (float) srcW));
        return Math.max(1, h);
    }

    public static String frameId(long ts, int w, int h, int q, int bytes) {
        return "f-" + ts + "-" + w + "x" + h + "-q" + q + "-" + bytes;
    }

    /** null = unmeasurable (IR < 0); never fakes an obstacle state. */
    public static Boolean obstacle(int irMm, int thresholdMm) {
        if (irMm < 0) {
            return null;
        }
        return irMm > 0 && irMm < thresholdMm;
    }

    /** null = unmeasurable (faces < 0); otherwise strictly faces > 0. */
    public static Boolean personPresent(int faces) {
        if (faces < 0) {
            return null;
        }
        return faces > 0;
    }

    /** null = unknown posture (-1); 7 side-lying / 8 lying on back are falls. */
    public static Boolean fallDetected(int posture) {
        if (posture < 0) {
            return null;
        }
        return posture == 7 || posture == 8;
    }
}
