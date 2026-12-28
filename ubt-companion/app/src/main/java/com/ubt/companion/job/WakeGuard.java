package com.ubt.companion.job;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/**
 * KWS self-wake guard (E-07 soak defect): ignores wake events while TTS is playing
 * or within a short tail/debounce window, and neutralizes wake words in TTS output
 * so the robot never speaks its own wake word. Stop keywords use a separate path
 * and are not affected by these rules.
 */
public final class WakeGuard {
    public static final long TTS_TAIL_MS = 3000L;
    public static final long DEBOUNCE_MS = 5000L;

    private WakeGuard() {
    }

    public static boolean shouldIgnoreWake(boolean ttsSpeaking, long lastTtsEndAt,
                                           long lastAcceptedWakeAt, long now,
                                           long tailMs, long debounceMs) {
        if (ttsSpeaking) {
            return true;
        }
        if (lastTtsEndAt > 0 && now >= lastTtsEndAt && now - lastTtsEndAt < tailMs) {
            return true;
        }
        return lastAcceptedWakeAt > 0 && now >= lastAcceptedWakeAt
                && now - lastAcceptedWakeAt < debounceMs;
    }

    /**
     * Neutralizes standalone wake words in TTS output so the robot never speaks its own
     * wake word. The title "班长" is only replaced when it is a standalone wake token
     * (bounded by start/end/punctuation/space, or followed by wake suffixes 你好/在吗等);
     * normal address terms such as 老班长 / 退役班长 / 副班长 / 班长您好 / 班长，您… keep
     * their original wording. Longer wake words (e.g. 云班长) are always neutralized.
     */
    public static String neutralizeWakeWords(String text, Collection<String> wakeWords) {
        if (text == null || text.isEmpty()) {
            return "";
        }
        List<String> words = new ArrayList<String>();
        if (wakeWords != null) {
            for (String w : wakeWords) {
                if (w != null && !w.isEmpty() && !words.contains(w)) {
                    words.add(w);
                }
            }
        }
        if (words.isEmpty()) {
            return text;
        }
        Collections.sort(words, new Comparator<String>() {
            @Override
            public int compare(String a, String b) {
                return b.length() - a.length();
            }
        });
        String neutral = chooseNeutral(words);
        if (neutral == null) {
            neutral = "";
        }
        List<int[]> spans = new ArrayList<int[]>();
        for (String w : words) {
            int from = 0;
            while (from < text.length()) {
                int idx = text.indexOf(w, from);
                if (idx < 0) {
                    break;
                }
                boolean replace = true;
                if ("班长".equals(w)) {
                    replace = isStandaloneBanZhang(text, idx);
                }
                if (replace) {
                    spans.add(new int[]{idx, idx + w.length()});
                }
                from = idx + Math.max(1, w.length());
            }
        }
        if (spans.isEmpty()) {
            return text;
        }
        Collections.sort(spans, new Comparator<int[]>() {
            @Override
            public int compare(int[] a, int[] b) {
                if (a[0] != b[0]) {
                    return a[0] - b[0];
                }
                return b[1] - a[1];
            }
        });
        StringBuilder out = new StringBuilder();
        int pos = 0;
        for (int[] sp : spans) {
            if (sp[0] < pos) {
                continue;
            }
            out.append(text, pos, sp[0]);
            out.append(neutral);
            pos = sp[1];
        }
        out.append(text, pos, text.length());
        return out.toString();
    }

    /**
     * "班长" as a standalone wake token:
     *   - previous char must be boundary/start (so 老班长/退役班长/副班长/我们的班长 are kept);
     *   - 班长您好 / 班长，您… are polite address terms and kept;
     *   - 班长你好/班长在吗/班长在不在/班长在么 are wake phrases and neutralized;
     *   - otherwise only when immediately bounded by end/punctuation/space.
     */
    private static boolean isStandaloneBanZhang(String text, int idx) {
        int len = "班长".length();
        if (idx > 0) {
            if (idx >= len && text.regionMatches(idx - len, "班长", 0, len)) {
                if (!isStandaloneBanZhang(text, idx - len)) {
                    return false;
                }
            } else {
                char prev = text.charAt(idx - 1);
                if (isWordChar(prev)) {
                    return false;
                }
            }
        }
        int after = idx + len;
        int j = after;
        while (j < text.length() && (Character.isWhitespace(text.charAt(j)) || isPunct(text.charAt(j)))) {
            j++;
        }
        if (j < text.length()) {
            String tail = text.substring(j);
            if (tail.startsWith("您好") || tail.startsWith("您")) {
                return false;
            }
            if (tail.startsWith("你好") || tail.startsWith("在吗")
                    || tail.startsWith("在不在") || tail.startsWith("在么")
                    || tail.startsWith("班长")) {
                return true;
            }
        }
        if (after >= text.length()) {
            return true;
        }
        char next = text.charAt(after);
        return Character.isWhitespace(next) || isPunct(next);
    }

    private static boolean isWordChar(char c) {
        if (Character.isLetterOrDigit(c)) {
            return true;
        }
        return c >= 0x3400 && c <= 0x9fff;
    }

    private static boolean isPunct(char c) {
        if (Character.isWhitespace(c)) {
            return true;
        }
        int t = Character.getType(c);
        return t == Character.OTHER_PUNCTUATION || t == Character.CONNECTOR_PUNCTUATION
                || t == Character.DASH_PUNCTUATION || t == Character.START_PUNCTUATION
                || t == Character.END_PUNCTUATION || t == Character.INITIAL_QUOTE_PUNCTUATION
                || t == Character.FINAL_QUOTE_PUNCTUATION || t == Character.MATH_SYMBOL
                || t == Character.OTHER_SYMBOL;
    }

    private static String chooseNeutral(List<String> wakeWords) {
        String[] candidates = {"小助手", "助手", "机器人", "小云", "助理"};
        for (String c : candidates) {
            boolean clash = false;
            for (String w : wakeWords) {
                if (w.contains(c) || c.contains(w)) {
                    clash = true;
                    break;
                }
            }
            if (!clash) {
                return c;
            }
        }
        return "";
    }
}
