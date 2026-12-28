package com.ubt.companion.job;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** Pure rules for non-realtime chat resilience (0.9.149). */
public final class ChatResiliencePolicy {
    public static final long FIRST_TOKEN_TIMEOUT_MS = 12000L;
    public static final long TOTAL_TURN_TIMEOUT_MS = 40000L;
    public static final long CHAT_CALL_TIMEOUT_MS = 15000L;
    public static final long FOLLOWUP_AFTER_FAIL_MS = 20000L;
    public static final String SLOW_NETWORK_PROMPT = "刚才网络有点慢，您再说一遍好吗？";

    private static final Set<String> RESET_PHRASES = new HashSet<String>(Arrays.asList(
            "重新开始", "换个话题", "清空对话", "重新聊", "重新聊天", "清空上下文", "忘掉之前的话"));

    private static final Set<String> AMBIENT_FILLERS = new HashSet<String>(Arrays.asList(
            "嗯", "嗯嗯", "嗯嗯嗯", "啊", "啊啊", "哦", "哦哦", "噢", "哎", "诶", "唉", "哎哎",
            "对", "对对", "好", "好的", "行", "好嘞", "是的", "咳", "咳咳", "喂", "嗯哼",
            "嗯好", "啊嗯", "呃", "额", "哦好"));

    private ChatResiliencePolicy() {
    }

    public static String normalize(String s) {
        if (s == null) {
            return "";
        }
        return s.replaceAll("[\\s\\p{P}\\p{S}]+", "");
    }

    /**
     * Short ambient interjections must not start a cloud chat turn. Explicit
     * questions (with ?/？ or longer content) are never classified as filler.
     * Ask answers ("嗯") are consumed earlier by offerAskAnswer and do not pass
     * through this filter.
     */
    public static boolean isAmbientFiller(String text) {
        if (text == null) {
            return true;
        }
        String raw = text.trim();
        if (raw.isEmpty()) {
            return true;
        }
        if (raw.contains("?") || raw.contains("？")) {
            return false;
        }
        String n = normalize(raw);
        if (n.isEmpty()) {
            return true;
        }
        if (n.length() > 3) {
            return false;
        }
        return AMBIENT_FILLERS.contains(n);
    }

    /** True when the stream has exceeded first-token or total-turn limits. */
    public static boolean isStreamTimedOut(long elapsedMs, boolean firstDeltaSeen) {
        if (!firstDeltaSeen) {
            return elapsedMs >= FIRST_TOKEN_TIMEOUT_MS;
        }
        return elapsedMs >= TOTAL_TURN_TIMEOUT_MS;
    }

    /** Exactly one retry after the first failed attempt. */
    public static boolean canRetry(int attempt) {
        return attempt == 0;
    }

    /**
     * Voice commands that explicitly reset the conversation context.
     * Formal questions (with ?/？) or long sentences containing the phrase are not reset commands.
     */
    public static boolean isContextResetCommand(String text) {
        if (text == null) {
            return false;
        }
        String raw = text.trim();
        if (raw.isEmpty() || raw.contains("?") || raw.contains("？")) {
            return false;
        }
        String n = normalize(raw);
        if (n.isEmpty()) {
            return false;
        }
        for (String p : RESET_PHRASES) {
            if (n.equals(p) || (n.contains(p) && n.length() <= p.length() + 3)) {
                return true;
            }
        }
        return false;
    }
}
