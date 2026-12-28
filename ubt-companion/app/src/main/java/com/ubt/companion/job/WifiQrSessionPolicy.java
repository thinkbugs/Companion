package com.ubt.companion.job;

/** Pure local WiFi QR provisioning state machine (0.9.176). */
public final class WifiQrSessionPolicy {
    public static final String IDLE = "idle";
    public static final String SCANNING = "scanning";
    public static final String CONNECTING = "connecting";
    public static final String SUCCEEDED = "succeeded";
    public static final String FAILED = "failed";
    public static final String CANCELLED = "cancelled";
    public static final String TIMEOUT = "timeout";

    public static final long SCAN_TIMEOUT_MS = 75000L;
    public static final long FRAME_INTERVAL_MS = 350L;
    public static final long FRAME_WAIT_MS = 1200L;
    public static final String PROMPT = "请把手机上的 WiFi 二维码对着我的眼睛，我来看；说取消可以退出";
    public static final String CANCEL_TEXT = "已取消配网";
    public static final String TIMEOUT_TEXT = "扫码超时，已退出配网模式";

    public static final class Session {
        private String state = IDLE;
        private long startedAt;
        private long deadline;
        private boolean lastOk;
        private String lastCode = "";
        private String lastMessage = "";
        private long lastAt;

        public synchronized void start(long now) {
            state = SCANNING;
            startedAt = now;
            deadline = now + SCAN_TIMEOUT_MS;
            lastOk = false;
            lastCode = "";
            lastMessage = "";
            lastAt = now;
        }

        public synchronized boolean cancel(long now) {
            if (!SCANNING.equals(state)) {
                return false;
            }
            state = CANCELLED;
            lastOk = false;
            lastCode = "cancelled";
            lastMessage = CANCEL_TEXT;
            lastAt = now;
            return true;
        }

        public synchronized boolean tick(long now) {
            if (SCANNING.equals(state) && now >= deadline) {
                state = TIMEOUT;
                lastOk = false;
                lastCode = "timeout";
                lastMessage = TIMEOUT_TEXT;
                lastAt = now;
                return true;
            }
            return false;
        }

        public synchronized boolean beginConnect(long now) {
            if (!SCANNING.equals(state)) {
                return false;
            }
            if (now >= deadline) {
                tick(now);
                return false;
            }
            state = CONNECTING;
            lastAt = now;
            return true;
        }

        public synchronized void finish(boolean ok, String code, String message, long now) {
            state = ok ? SUCCEEDED : FAILED;
            lastOk = ok;
            lastCode = code == null ? "" : code;
            lastMessage = message == null ? "" : message;
            lastAt = now;
        }

        public synchronized boolean failBeforeConnect(String code, String message, long now) {
            if (!SCANNING.equals(state) && !CONNECTING.equals(state)) {
                return false;
            }
            state = FAILED;
            lastOk = false;
            lastCode = code == null ? "" : code;
            lastMessage = message == null ? "" : message;
            lastAt = now;
            return true;
        }

        public synchronized long remaining(long now) {
            if (!SCANNING.equals(state)) {
                return 0L;
            }
            return Math.max(0L, deadline - now);
        }

        public synchronized boolean isScanning() {
            return SCANNING.equals(state);
        }

        public synchronized boolean isConnecting() {
            return CONNECTING.equals(state);
        }

        public synchronized boolean isActive() {
            return SCANNING.equals(state) || CONNECTING.equals(state);
        }

        public synchronized String state() {
            return state;
        }

        public synchronized long startedAt() {
            return startedAt;
        }

        public synchronized long deadline() {
            return deadline;
        }

        public synchronized boolean lastOk() {
            return lastOk;
        }

        public synchronized String lastCode() {
            return lastCode;
        }

        public synchronized String lastMessage() {
            return lastMessage;
        }

        public synchronized long lastAt() {
            return lastAt;
        }
    }
}
