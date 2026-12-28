package com.ubt.companion.job;

/** Posture freshness rules for K-11 (cmd 13 events may go silent while charging) + manual stale reset. */
public final class PosturePolicy {
    public static final long REFRESH_WAIT_MS = 3000L;
    /** Single-attempt re-subscribe timeout; bounded so the channel gate is never held long. */
    public static final long SUBSCRIBE_TIMEOUT_MS = 1500L;
    /** Minimum spacing between refresh attempts. */
    public static final long REFRESH_COOLDOWN_MS = 30000L;
    /** A fall posture event older than this is treated as stale sensor data. */
    public static final long STALE_AGE_MS = 120000L;
    public static final String STALE_BLOCK = "姿态传感器可能没更新；如果我已经站好，请说‘我已经站好了’复位姿态，或重启我";

    private static final String[] RESET_PHRASES = {
            "我已经站好了", "我站好了", "我站直了", "站直了", "姿态复位", "复位姿态",
            "重置姿态", "请复位姿态", "帮我复位姿态", "把我的姿态复位", "把我的姿态重置"
    };

    private PosturePolicy() {
    }

    public static boolean fallen(int posture) {
        return posture == 7 || posture == 8;
    }

    /** Manual reset is only permitted while the sensor reports a fallen posture (7/8). */
    public static boolean canManualReset(int posture) {
        return fallen(posture);
    }

    /**
     * Parses an explicit user confirmation to reset a stuck fall posture.
     * Questions ("我站好了吗"/"怎么复位姿态") and non-confirmations never match.
     */
    public static String resetReason(String text) {
        if (text == null) {
            return null;
        }
        String raw = text.trim();
        if (raw.isEmpty()) {
            return null;
        }
        if (raw.contains("?") || raw.contains("？")) {
            return null;
        }
        String compact = raw.replaceAll("[\\s\\p{P}\\p{S}]+", "");
        if (compact.endsWith("吗") || compact.endsWith("么") || compact.endsWith("呢")) {
            return null;
        }
        String[] q = {"怎么", "如何", "为什么", "怎样", "什么", "是否", "能不能", "可不可以", "要不要"};
        for (String w : q) {
            if (compact.contains(w)) {
                return null;
            }
        }
        String s = compact.replaceFirst("^(请问|请|帮我|麻烦你|麻烦)+", "");
        s = s.replaceAll("(吧|啊|呀|哦|谢谢)+$", "");
        for (String p : RESET_PHRASES) {
            if (s.equals(p)) {
                return p;
            }
        }
        return null;
    }

    public static boolean isResetCommand(String text) {
        return resetReason(text) != null;
    }

    /**
     * True when a fall posture is likely stale sensor data: no fresh posture event after a failed
     * refresh request, or the fall event is older than STALE_AGE_MS.
     */
    public static boolean isStale(int posture, long lastPostureAt, long lastRefreshFailedAt, long now) {
        if (!fallen(posture)) {
            return false;
        }
        if (lastRefreshFailedAt > 0 && lastPostureAt < lastRefreshFailedAt) {
            return true;
        }
        if (lastPostureAt <= 0) {
            return false;
        }
        return now - lastPostureAt > STALE_AGE_MS;
    }

    public static boolean inCooldown(long lastRefreshAt, long now) {
        return lastRefreshAt > 0 && now - lastRefreshAt < REFRESH_COOLDOWN_MS;
    }

    public static long cooldownRemaining(long lastRefreshAt, long now) {
        if (lastRefreshAt <= 0) {
            return 0;
        }
        return Math.max(0, REFRESH_COOLDOWN_MS - Math.max(0, now - lastRefreshAt));
    }

    /** Fresh means a posture event was recorded at or after the refresh request started. */
    public static boolean refreshed(long lastPostureAt, long refreshStartedAt) {
        return lastPostureAt > 0 && lastPostureAt >= refreshStartedAt;
    }

    public static long ageMs(long lastPostureAt, long now) {
        if (lastPostureAt <= 0) {
            return -1;
        }
        return Math.max(0, now - lastPostureAt);
    }
}
