package com.ubt.companion.job;

import java.util.PriorityQueue;

/**
 * Serial command gate extracted from MiniChannel (Wave2 action lock).
 * Lower priority number = higher priority; priority <= 0 (stop) bypasses the
 * gate completely so a stop never waits behind a long action/timeout.
 * Waiters with the same priority are served FIFO.
 */
public final class CommandGate {
    private final Object lock = new Object();
    private final PriorityQueue<Waiter> queue =
            new PriorityQueue<Waiter>(16, new java.util.Comparator<Waiter>() {
                @Override
                public int compare(Waiter a, Waiter b) {
                    if (a.priority != b.priority) {
                        return a.priority - b.priority;
                    }
                    return Long.compare(a.seq, b.seq);
                }
            });
    private boolean busy;
    private long seqCounter;

    private static final class Waiter {
        final int priority;
        final long seq;
        boolean granted;

        Waiter(int priority, long seq) {
            this.priority = priority;
            this.seq = seq;
        }
    }

    public static boolean bypass(int priority) {
        return priority <= 0;
    }

    public void acquire(int priority) {
        if (bypass(priority)) {
            return;
        }
        synchronized (lock) {
            if (!busy && queue.isEmpty()) {
                busy = true;
                return;
            }
            Waiter w = new Waiter(priority, seqCounter++);
            queue.add(w);
            while (!w.granted) {
                try {
                    lock.wait();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    queue.remove(w);
                    return;
                }
            }
        }
    }

    public void release(int priority) {
        if (bypass(priority)) {
            return;
        }
        synchronized (lock) {
            Waiter w = queue.poll();
            if (w != null) {
                w.granted = true;
                lock.notifyAll();
            } else {
                busy = false;
            }
        }
    }

    public int queued() {
        synchronized (lock) {
            return queue.size();
        }
    }

    public boolean isBusy() {
        synchronized (lock) {
            return busy;
        }
    }
}
