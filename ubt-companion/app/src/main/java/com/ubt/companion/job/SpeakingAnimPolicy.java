package com.ubt.companion.job;

/**
 * Speaking lip/face animation rotation for non-realtime TTS playback (0.9.154).
 * Uses real device expression IDs verified on Alpha Mini:
 *   speakingAct1..17, speaking_0001_1..7, speaking_0002_1..5, speaking_0003_1..0007_1.
 */
public final class SpeakingAnimPolicy {
    public static final long INTERVAL_MS = 1500L;
    public static final long FIRST_DELAY_MS = 180L;
    public static final long SDK_BACKOFF_MS = 15000L;
    public static final int RECENT_MAX = 16;

    private static final String[] IDS = buildIds();

    private SpeakingAnimPolicy() {
    }

    private static String[] buildIds() {
        java.util.ArrayList<String> list = new java.util.ArrayList<String>();
        for (int i = 1; i <= 17; i++) {
            list.add("speakingAct" + i);
        }
        for (int i = 1; i <= 7; i++) {
            list.add("speaking_0001_" + i);
        }
        for (int i = 1; i <= 5; i++) {
            list.add("speaking_0002_" + i);
        }
        for (int i = 3; i <= 7; i++) {
            list.add("speaking_000" + i + "_1");
        }
        return list.toArray(new String[0]);
    }

    public static int size() {
        return IDS.length;
    }

    /** Rotates through the real speaking animation IDs without repeating inside a full cycle. */
    public static String idAt(int counter) {
        if (IDS.length == 0) {
            return "";
        }
        int idx = counter % IDS.length;
        if (idx < 0) {
            idx += IDS.length;
        }
        return IDS[idx];
    }

    public static String nextAfter(String lastId) {
        if (lastId == null || lastId.isEmpty()) {
            return IDS[0];
        }
        for (int i = 0; i < IDS.length; i++) {
            if (IDS[i].equals(lastId)) {
                return IDS[(i + 1) % IDS.length];
            }
        }
        return IDS[0];
    }

    public static boolean isKnownId(String id) {
        if (id == null) {
            return false;
        }
        for (String s : IDS) {
            if (s.equals(id)) {
                return true;
            }
        }
        return false;
    }
}
