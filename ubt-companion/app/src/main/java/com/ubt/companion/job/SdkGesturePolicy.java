package com.ubt.companion.job;

/**
 * Pure backoff gate for reply gestures when the vendor SDK channel is offline
 * (0.9.152). Offline gestures are skipped without counting as success and without
 * repeatedly retrying Connection refused; a short backoff applies, cleared as soon
 * as the channel reports online again.
 */
public final class SdkGesturePolicy {
    public static final long BACKOFF_MS = 15000L;

    private SdkGesturePolicy() {
    }

    public static boolean shouldSkip(boolean sdkOnline, long now, long backoffUntil) {
        return !sdkOnline || (backoffUntil > now);
    }

    public static String skipReason(boolean sdkOnline, long now, long backoffUntil) {
        if (!sdkOnline) {
            return "sdk_offline";
        }
        if (backoffUntil > now) {
            return "sdk_backoff";
        }
        return "";
    }

    /** Reconnect transition (offline -> online) clears backoff so gestures resume immediately. */
    public static long clearOnReconnect(boolean wasOnline, boolean online, long backoffUntil) {
        if (!wasOnline && online) {
            return 0L;
        }
        return backoffUntil;
    }

    /** Extend backoff after an attempt fails (timeout/Connection refused); keep existing if later. */
    public static long afterFailure(long now, long existingUntil) {
        return Math.max(existingUntil, now + BACKOFF_MS);
    }

    /** While still offline, extend the skip window so repeated triggers keep backing off. */
    public static long whileOffline(long now, long existingUntil) {
        return Math.max(existingUntil, now + BACKOFF_MS);
    }
}
