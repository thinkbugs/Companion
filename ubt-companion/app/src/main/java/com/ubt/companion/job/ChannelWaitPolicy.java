package com.ubt.companion.job;

/** Pure bounded wait for the vendor MiniChannel reconnect window (0.9.172). */
public final class ChannelWaitPolicy {
    public static final long MAX_WAIT_MS = 1500L;
    public static final long POLL_MS = 100L;

    public interface Probe {
        boolean isConnected();

        void sleep(long ms);
    }

    public static final class Result {
        public final boolean connected;
        public final int waits;
        public final long waitedMs;

        Result(boolean connected, int waits, long waitedMs) {
            this.connected = connected;
            this.waits = waits;
            this.waitedMs = waitedMs;
        }
    }

    private ChannelWaitPolicy() {
    }

    /** True when an in-flight reply wait should abort early because the channel dropped. */
    public static boolean shouldAbortWait(boolean connected, boolean hasFrame) {
        return !connected && !hasFrame;
    }

    public static Result awaitConnected(Probe probe, long maxWaitMs) {
        if (probe == null) {
            return new Result(false, 0, 0L);
        }
        if (probe.isConnected()) {
            return new Result(true, 0, 0L);
        }
        long max = Math.max(0L, Math.min(MAX_WAIT_MS, maxWaitMs));
        int waits = 0;
        long waited = 0L;
        while (waited < max) {
            long step = Math.min(POLL_MS, max - waited);
            probe.sleep(step);
            waited += step;
            waits++;
            if (probe.isConnected()) {
                return new Result(true, waits, waited);
            }
        }
        return new Result(false, waits, waited);
    }
}
