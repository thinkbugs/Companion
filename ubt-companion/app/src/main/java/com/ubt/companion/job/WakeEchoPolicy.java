package com.ubt.companion.job;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Wake-word echo / pseudo-question filter (0.9.152).
 * ASR residual audio after KWS wake (especially during the ack/welcome TTS tail)
 * can be transcribed as wake variants or homophones (e.g. 云班长 -> 余款账) and
 * must not start a chat turn. Real questions (with ?/？, question/command keywords,
 * or longer sentences) are preserved even inside the tail window.
 */
public final class WakeEchoPolicy {
    public static final long WAKE_ECHO_TAIL_MS = 6000L;

    private static final Set<String> VARIANTS = new HashSet<String>(Arrays.asList(
            "云班长", "班长", "小助手", "老小助手", "助手",
            "余款账", "余款长", "余款帐", "余款章", "余款张", "余款掌", "余款涨",
            "云班张", "云班章", "云班帐", "云班账", "云半张", "云半章", "云板长",
            "班张", "班章", "班帐", "班账", "班涨", "半张", "半章",
            "班长你好", "云班长你好", "你好班长", "你好云班长", "班长您好", "云班长您好",
            "小助手你好", "小助手您好", "老小助手你好", "老小助手您好",
            "班长在吗", "云班长在吗", "班长在不在", "云班长在不在",
            "班长啊", "云班长啊", "班长呀", "云班长呀", "班长吧", "云班长吧"));

    private static final String[] SUFFIXES = {
            "你好", "您好", "在吗", "在不在", "在么", "哈", "呀", "啊", "吧", "喂", "呢", "吗"
    };

    private static final String[] REAL_KEYWORDS = {
            "怎么", "什么", "为什么", "如何", "哪", "谁", "几", "多少", "多久", "能不能",
            "可不可以", "可以", "请问", "帮我", "查", "办", "社保", "医保", "优待证", "退休",
            "安置", "补贴", "政策", "服务", "站内", "天气", "温度", "新闻", "时间", "几点",
            "今天", "明天", "现在", "打开", "关闭", "播放", "放首", "放个", "音乐", "歌",
            "提醒", "记住", "忘记", "我叫", "名字", "讲", "说", "写", "翻译", "算", "看",
            "拍", "照片", "视频", "故事", "笑话", "导航", "电量", "充电", "走", "转", "停",
            "别", "安静", "暂停"
    };

    private static final String[] GREETING_FRAGMENTS = {
            "我在", "在呢", "在的", "请讲", "请说", "您说", "你说", "你好", "您好",
            "小助手", "老小助手", "助手", "我是小助手", "可以问我", "政策", "办事",
            "站内服务", "欢迎", "很高兴", "随时", "陪着您", "喂"
    };

    private static final String[][] PINYIN_GROUPS = {
            {"云余于雨玉宇鱼语羽愉遇育欲予", "yun"},
            {"班半办伴般版板斑搬", "ban"},
            {"长张章掌涨账帐障丈胀仗", "zhang"},
            {"款宽", "kuan"},
            {"小晓校笑肖效", "xiao"},
            {"助主住注祝柱驻著", "zhu"},
            {"手首受收守寿售", "shou"},
            {"老劳牢捞姥", "lao"}
    };

    private static final String[] PINYIN_TARGETS = {
            "yunbanzhang", "banzhang", "xiaozhushou", "laoxiaozhushou"
    };

    private WakeEchoPolicy() {
    }

    public static String normalize(String s) {
        if (s == null) {
            return "";
        }
        return s.replaceAll("[\\s\\p{P}\\p{S}]+", "").toLowerCase(Locale.ROOT);
    }

    public static boolean isWakeVariant(String text) {
        String n = normalize(text);
        if (n.isEmpty() || n.length() > 8 || isPreservedAddress(n)) {
            return false;
        }
        if (VARIANTS.contains(n)) {
            return true;
        }
        String core = n;
        for (int round = 0; round < 2; round++) {
            for (String suf : SUFFIXES) {
                if (core.length() > suf.length() && core.endsWith(suf)) {
                    core = core.substring(0, core.length() - suf.length());
                    break;
                }
            }
            if (core.startsWith("喂") && core.length() > 1) {
                core = core.substring(1);
            }
        }
        if (isPreservedAddress(core)) {
            return false;
        }
        if (VARIANTS.contains(core)) {
            return true;
        }
        if (core.length() <= 4 && containsAny(core, "班长", "小助", "助手", "余款", "款账",
                "云班", "班账", "班张", "半张", "班章", "班帐")) {
            return true;
        }
        String py = pinyinCompact(core);
        if (py.length() >= 4) {
            for (String target : PINYIN_TARGETS) {
                int threshold = target.length() >= 9 ? 2 : 1;
                if (Math.abs(py.length() - target.length()) <= threshold
                        && levenshtein(py, target) <= threshold) {
                    return true;
                }
            }
        }
        return false;
    }

    public static boolean isGreetingFragment(String text) {
        String n = normalize(text);
        if (n.isEmpty() || n.length() > 12) {
            return false;
        }
        if (containsAny(n, GREETING_FRAGMENTS)) {
            return true;
        }
        return n.length() <= 2;
    }

    public static boolean looksLikeRealQuestion(String text) {
        if (text == null) {
            return false;
        }
        String raw = text.trim();
        if (raw.isEmpty()) {
            return false;
        }
        if (raw.contains("?") || raw.contains("？")) {
            return true;
        }
        String n = normalize(raw);
        if (n.length() > 8) {
            return true;
        }
        if (containsAny(n, REAL_KEYWORDS)) {
            return true;
        }
        for (int i = 0; i < n.length(); i++) {
            if (Character.isDigit(n.charAt(i))) {
                return true;
            }
        }
        return false;
    }

    /**
     * True when this ASR fragment must be ignored as wake/ack/welcome echo.
     * Wake variants are ignored regardless of window; pseudo fragments are ignored
     * only within the echo tail window after wake/TTS end. Real questions pass.
     */
    public static boolean shouldIgnoreEcho(String text, long now, long lastWakeAt,
                                           long lastTtsEndAt, long tailMs) {
        if (text == null || normalize(text).isEmpty()) {
            return true;
        }
        if (isWakeVariant(text)) {
            return true;
        }
        long tail = tailMs <= 0 ? WAKE_ECHO_TAIL_MS : tailMs;
        boolean inWakeTail = lastWakeAt > 0 && now >= lastWakeAt && now - lastWakeAt < tail;
        boolean inTtsTail = lastTtsEndAt > 0 && now >= lastTtsEndAt && now - lastTtsEndAt < tail;
        if (!inWakeTail && !inTtsTail) {
            return false;
        }
        if (looksLikeRealQuestion(text)) {
            return false;
        }
        String n = normalize(text);
        if (isGreetingFragment(n)) {
            return true;
        }
        return n.length() <= 4;
    }

    private static boolean isPreservedAddress(String n) {
        if (n.endsWith("班长") && n.length() > 2 && !"云班长".equals(n)) {
            return true;
        }
        return n.startsWith("班长") && (n.startsWith("班长您") || n.startsWith("班长好"));
    }

    private static String pinyinCompact(String n) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < n.length(); i++) {
            char c = n.charAt(i);
            boolean mapped = false;
            for (String[] group : PINYIN_GROUPS) {
                if (group[0].indexOf(c) >= 0) {
                    sb.append(group[1]);
                    mapped = true;
                    break;
                }
            }
            if (!mapped) {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    private static int levenshtein(String a, String b) {
        int[] prev = new int[b.length() + 1];
        int[] cur = new int[b.length() + 1];
        for (int j = 0; j <= b.length(); j++) {
            prev[j] = j;
        }
        for (int i = 1; i <= a.length(); i++) {
            cur[0] = i;
            for (int j = 1; j <= b.length(); j++) {
                int cost = a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1;
                cur[j] = Math.min(Math.min(cur[j - 1] + 1, prev[j] + 1), prev[j - 1] + cost);
            }
            int[] tmp = prev;
            prev = cur;
            cur = tmp;
        }
        return prev[b.length()];
    }

    private static boolean containsAny(String text, String... keys) {
        for (String k : keys) {
            if (k != null && !k.isEmpty() && text.contains(k)) {
                return true;
            }
        }
        return false;
    }
}
