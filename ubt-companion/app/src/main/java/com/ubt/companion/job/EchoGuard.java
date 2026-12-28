package com.ubt.companion.job;

import java.util.Locale;

/**
 * Follow-up echo guard (E-07 soak defect): compares an ASR transcript against the
 * accumulated TTS text of the recent reply turn (not just the last streamed sentence)
 * and covers short utterances / repeated residual transcripts while keeping genuine
 * short user answers that do not match the robot's own speech.
 */
public final class EchoGuard {
    public static final long SPEECH_WINDOW_MS = 30000L;
    public static final long SHORT_MATCH_WINDOW_MS = 15000L;
    public static final long SHORT_REPEAT_WINDOW_MS = 8000L;
    private static final int MAX_SPEECH_CHARS = 2000;

    private final StringBuilder speech = new StringBuilder();
    private long speechAt;
    private long ttsEndAt;
    private String lastAcceptedShort = "";
    private long lastAcceptedShortAt;

    public static String normalize(String s) {
        if (s == null) {
            return "";
        }
        return s.replaceAll("[\\s\\p{P}\\p{S}]+", "").toLowerCase(Locale.ROOT);
    }

    /** Appends spoken text of a reply turn (each sentence may be appended separately). */
    public synchronized void addSpeech(String text, long now) {
        String n = normalize(text);
        if (n.isEmpty()) {
            return;
        }
        if (speech.length() > 0 && now - speechAt > SPEECH_WINDOW_MS) {
            speech.setLength(0);
        }
        speech.append(n);
        if (speech.length() > MAX_SPEECH_CHARS) {
            speech.delete(0, speech.length() - MAX_SPEECH_CHARS);
        }
        speechAt = now;
    }

    public synchronized void noteTtsEnd(long now) {
        ttsEndAt = now;
    }

    public synchronized boolean isEcho(String transcript, long now) {
        String n = normalize(transcript);
        if (n.isEmpty() || speech.length() == 0) {
            return false;
        }
        if (now - speechAt > SPEECH_WINDOW_MS) {
            return false;
        }
        String spoken = speech.toString();
        if (n.length() < 3) {
            boolean backchannel = n.length() == 1 && "好行嗯啊哦对是".contains(n);
            if (!backchannel && now - speechAt <= SHORT_MATCH_WINDOW_MS && spoken.contains(n)) {
                return true;
            }
            return !lastAcceptedShort.isEmpty() && n.equals(lastAcceptedShort)
                    && now - lastAcceptedShortAt <= SHORT_REPEAT_WINDOW_MS;
        }
        int need = Math.max(3, n.length() * 2 / 5);
        if (lcs(n, spoken) >= need) {
            return true;
        }
        return spoken.contains(n);
    }

    /**
     * Records an utterance that passed all gates and will be answered. Only short
     * utterances are tracked so a real "嗯" passes once but repeated residual copies
     * right afterwards are dropped as echo.
     */
    public synchronized void noteAcceptedInput(String transcript, long now) {
        String n = normalize(transcript);
        if (!n.isEmpty() && n.length() < 3) {
            lastAcceptedShort = n;
            lastAcceptedShortAt = now;
        } else {
            lastAcceptedShort = "";
        }
    }

    public synchronized String recentSpeech() {
        return speech.toString();
    }

    public synchronized void reset() {
        speech.setLength(0);
        speechAt = 0;
        lastAcceptedShort = "";
        lastAcceptedShortAt = 0;
    }

    static int lcs(String a, String b) {
        int[] prev = new int[b.length() + 1];
        int best = 0;
        for (int i = 0; i < a.length(); i++) {
            int[] cur = new int[b.length() + 1];
            for (int j = 0; j < b.length(); j++) {
                if (a.charAt(i) == b.charAt(j)) {
                    cur[j + 1] = prev[j] + 1;
                    if (cur[j + 1] > best) {
                        best = cur[j + 1];
                    }
                }
            }
            prev = cur;
        }
        return best;
    }
}
