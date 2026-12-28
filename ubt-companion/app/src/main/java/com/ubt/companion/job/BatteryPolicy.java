package com.ubt.companion.job;

/**
 * Pure battery / charging announcement and voice-pause state (0.9.150, tuned 0.9.151).
 * Rules:
 *   - voice capture pauses only below 15% on battery; while charging it resumes immediately at >= 10%;
 *   - low battery (< 25%) hint reminds once per discharge cycle and is suppressed while charging;
 *   - charging plug/unplug is announced once after the state stays stable for the debounce window;
 *   - first sample only seeds state (no boot announcement).
 */
public final class BatteryPolicy {
    public static final int DEFAULT_LOW_BATTERY = 25;
    public static final int LOW_BATTERY_HINT = 25;
    public static final int VOICE_PAUSE_BELOW = 15;
    public static final int CHARGE_VOICE_RESUME_MIN = 10;
    public static final long CHARGING_DEBOUNCE_MS = 4000L;
    public static final int NO_CHANGE = 0;
    public static final int PLUGGED = 1;
    public static final int UNPLUGGED = 2;

    public static final String PLUGGED_TEXT = "充电器插上了，我先充会儿电。";
    public static final String UNPLUGGED_TEXT = "充电线拔掉了，我会留意电量。";
    public static final String VOICE_PAUSED_TEXT = "电量很低，语音暂停";
    public static final String VOICE_RESUMED_TEXT = "语音恢复";

    public static final class State {
        public boolean hasSample;
        public boolean rawCharging;
        public long rawSince;
        public boolean stableCharging;
        public boolean lowWarned;
    }

    private BatteryPolicy() {
    }

    public static String lowReminderText(int battery) {
        return "电量有点低（" + Math.max(0, battery) + "%），方便的话给我充会儿电";
    }

    /**
     * True only when voice capture should be fully paused:
     *   - unknown battery (-1) never pauses;
     *   - charging and battery >= 10 resumes immediately, even below 25/15;
     *   - otherwise pause below 15%.
     */
    public static boolean shouldPauseVoice(int battery, boolean charging) {
        if (battery < 0) {
            return false;
        }
        if (charging && battery >= CHARGE_VOICE_RESUME_MIN) {
            return false;
        }
        return battery < VOICE_PAUSE_BELOW;
    }

    /** Low-battery hint eligible when battery is known, below 25%, and not charging. */
    public static boolean shouldHintLow(int battery, boolean charging) {
        return battery >= 0 && battery < LOW_BATTERY_HINT && !charging;
    }

    /** Updates debounced charging state; returns NO_CHANGE, PLUGGED or UNPLUGGED. */
    public static int updateCharging(State st, boolean charging, long now, long debounceMs) {
        if (st == null) {
            return NO_CHANGE;
        }
        if (!st.hasSample) {
            st.hasSample = true;
            st.rawCharging = charging;
            st.stableCharging = charging;
            st.rawSince = now;
            return NO_CHANGE;
        }
        if (charging != st.rawCharging) {
            st.rawCharging = charging;
            st.rawSince = now;
            return NO_CHANGE;
        }
        long wait = Math.max(0, debounceMs);
        if (st.rawCharging != st.stableCharging && now - st.rawSince >= wait) {
            st.stableCharging = st.rawCharging;
            return st.stableCharging ? PLUGGED : UNPLUGGED;
        }
        return NO_CHANGE;
    }

    /**
     * True exactly once per discharge cycle when battery is known, below minBattery,
     * not stably charging, and not ignored/muted by the caller.
     */
    public static boolean shouldRemindLow(State st, int battery, int minBattery, boolean ignore) {
        if (st == null || ignore) {
            return false;
        }
        int min = minBattery <= 0 ? DEFAULT_LOW_BATTERY : minBattery;
        if (battery < 0) {
            return false;
        }
        if (battery >= min) {
            st.lowWarned = false;
            return false;
        }
        if (st.hasSample && st.stableCharging) {
            return false;
        }
        if (!st.lowWarned) {
            st.lowWarned = true;
            return true;
        }
        return false;
    }

    public static boolean isLow(int battery, int minBattery) {
        int min = minBattery <= 0 ? DEFAULT_LOW_BATTERY : minBattery;
        return battery >= 0 && battery < min;
    }
}
