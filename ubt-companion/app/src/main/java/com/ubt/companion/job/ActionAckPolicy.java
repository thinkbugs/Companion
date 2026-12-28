package com.ubt.companion.job;

/**
 * Built-in action acknowledgement policy (K-10).
 * Built-in action acks arrive after the motion completes (017≈3.5s, 010≈2.2s,
 * 037≈2.3s), so waiting only 2.5s produced fake "-1 站起失败" errors.
 * A missing frame is a timeout, never SDK code -1.
 */
public final class ActionAckPolicy {
    public static final long ACTION_TIMEOUT_MS = 15000L;
    public static final long TIMEOUT_CODE = -10001L;

    private ActionAckPolicy() {
    }

    public static boolean isTimeout(long code) {
        return code == TIMEOUT_CODE;
    }

    /** Envelope/tool code: timeout gets its own name; a real SDK -1 stays "-1". */
    public static String failureCode(boolean timedOut, long sdkCode) {
        if (timedOut) {
            return "action_timeout";
        }
        return String.valueOf(sdkCode);
    }

    public static String timeoutMessage() {
        return "动作已发送但未收到回执";
    }

    public static String timeoutHint() {
        return "动作可能仍在执行，请稍候观察，不要立即重复下发";
    }
}
