package com.ubt.companion.job;

import java.util.ArrayList;
import java.util.List;

/** Pure emergency call lifecycle state machine: countdown -> dialing -> escalation -> terminal (0.9.164). */
public final class EmergencyStateMachine {
    public static final String IDLE = "idle";
    public static final String COUNTDOWN = "countdown";
    public static final String DIALING = "dialing";
    public static final String ESCALATED = "escalated";
    public static final String COMPLETED = "completed";
    public static final String CANCELLED = "cancelled";
    public static final String FAILED = "failed";

    private final List<EmergencyPolicy.Contact> contacts;
    private final String trigger;
    private String state = IDLE;
    private long startedAt;
    private long deadlineAt;
    private long endedAt;
    private int activeIndex = -1;
    private final List<EmergencyPolicy.Contact> contactsTried = new ArrayList<EmergencyPolicy.Contact>();
    private boolean connected;
    private boolean aiSpoken;
    private String transcript = "";
    private String summary = "";

    public EmergencyStateMachine(List<EmergencyPolicy.Contact> contacts, String trigger) {
        this.contacts = EmergencyPolicy.sortByPriority(contacts);
        this.trigger = trigger == null ? "" : trigger;
    }

    public synchronized void startCountdown(long now, int countdownSec) {
        state = COUNTDOWN;
        startedAt = now;
        deadlineAt = now + Math.max(1, countdownSec) * 1000L;
        endedAt = 0;
        activeIndex = -1;
        contactsTried.clear();
        connected = false;
        aiSpoken = false;
        transcript = "";
        summary = "";
    }

    public synchronized boolean isCountdown() {
        return COUNTDOWN.equals(state);
    }

    public synchronized boolean isDialing() {
        return DIALING.equals(state);
    }

    public synchronized boolean isTerminal() {
        return COMPLETED.equals(state) || CANCELLED.equals(state) || FAILED.equals(state);
    }

    public synchronized boolean isActive() {
        return COUNTDOWN.equals(state) || DIALING.equals(state) || ESCALATED.equals(state);
    }

    public synchronized long remainingMs(long now) {
        if (!COUNTDOWN.equals(state)) {
            return 0;
        }
        return Math.max(0, deadlineAt - now);
    }

    public synchronized boolean cancel(long now) {
        if (!COUNTDOWN.equals(state) && !DIALING.equals(state) && !ESCALATED.equals(state)) {
            return false;
        }
        state = CANCELLED;
        endedAt = now;
        summary = "cancelled";
        return true;
    }

    public synchronized EmergencyPolicy.Contact beginDialing(long now) {
        if (contacts.isEmpty()) {
            state = FAILED;
            endedAt = now;
            summary = "no_contacts";
            return null;
        }
        state = DIALING;
        if (activeIndex < 0) {
            activeIndex = 0;
            EmergencyPolicy.Contact c = contacts.get(0);
            contactsTried.add(c);
            return c;
        }
        return currentContact();
    }

    public synchronized EmergencyPolicy.Contact currentContact() {
        if (activeIndex < 0 || activeIndex >= contacts.size()) {
            return null;
        }
        return contacts.get(activeIndex);
    }

    /**
     * Marks current attempt failed and returns the next contact (state ESCALATED), or null when
     * all contacts are exhausted (state FAILED).
     */
    public synchronized EmergencyPolicy.Contact onAttemptFailed(long now) {
        int next = activeIndex + 1;
        if (next < contacts.size()) {
            activeIndex = next;
            EmergencyPolicy.Contact c = contacts.get(next);
            contactsTried.add(c);
            state = ESCALATED;
            return c;
        }
        state = FAILED;
        endedAt = now;
        summary = "all_contacts_failed";
        return null;
    }

    /** Called immediately after reporting escalation; transitions ESCALATED -> DIALING. */
    public synchronized void resumeDialing() {
        if (ESCALATED.equals(state)) {
            state = DIALING;
        }
    }

    public synchronized void markConnected(long now) {
        if (DIALING.equals(state) || ESCALATED.equals(state)) {
            state = DIALING;
            connected = true;
        }
    }

    public synchronized void markCompleted(long now, String summary) {
        state = COMPLETED;
        endedAt = now;
        this.summary = summary == null ? "" : summary;
    }

    public synchronized void markFailed(long now, String summary) {
        state = FAILED;
        endedAt = now;
        this.summary = summary == null ? "" : summary;
    }

    public synchronized void markAiSpoken(String transcript) {
        aiSpoken = true;
        if (transcript != null && !transcript.trim().isEmpty()) {
            this.transcript = transcript.trim();
        }
    }

    public synchronized void setTranscript(String transcript) {
        this.transcript = transcript == null ? "" : transcript.trim();
    }

    public synchronized String state() {
        return state;
    }

    public synchronized String trigger() {
        return trigger;
    }

    public synchronized long startedAt() {
        return startedAt;
    }

    public synchronized long deadlineAt() {
        return deadlineAt;
    }

    public synchronized long endedAt() {
        return endedAt;
    }

    public synchronized int activeIndex() {
        return activeIndex;
    }

    public synchronized List<EmergencyPolicy.Contact> contactsTried() {
        return new ArrayList<EmergencyPolicy.Contact>(contactsTried);
    }

    public synchronized List<EmergencyPolicy.Contact> contacts() {
        return new ArrayList<EmergencyPolicy.Contact>(contacts);
    }

    public synchronized boolean connected() {
        return connected;
    }

    public synchronized boolean aiSpoken() {
        return aiSpoken;
    }

    public synchronized String transcript() {
        return transcript;
    }

    public synchronized String summary() {
        return summary;
    }
}
