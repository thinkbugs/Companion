package com.ubt.companion.job;

/**
 * Content-matched expression/gesture selection for non-realtime replies (0.9.150).
 * Real device IDs only:
 *   actions: cer_welcome / cer_wave (custom), 011 (nod), 037 (shake)
 *   expressions: 001blink, normal_1, thinking_1, boc_welcome
 * Per-turn TurnGuard dedupes by semantic and gesture name, caps gestures per reply
 * and enforces a minimum gap so long answers do not flicker the same blink every sentence.
 */
public final class ReplyGesturePolicy {
    public static final long COOLDOWN_MS = 1800L;
    public static final long ACTION_COOLDOWN_MS = 2500L;
    public static final int MAX_GESTURES_PER_TURN = 3;
    public static final long TURN_MIN_GAP_MS = 1800L;

    public static final class Gesture {
        public final String kind;
        public final String name;
        public final String semantic;

        Gesture(String kind, String name, String semantic) {
            this.kind = kind;
            this.name = name;
            this.semantic = semantic;
        }
    }

    public static final Gesture WELCOME = new Gesture("action", "cer_welcome", "greeting_welcome");
    public static final Gesture WELCOME_BOC = new Gesture("expression", "boc_welcome", "welcome_boc");
    public static final Gesture WAVE = new Gesture("action", "cer_wave", "greeting_wave");
    public static final Gesture FAREWELL = new Gesture("expression", "boc_goodbye", "farewell_bye");
    public static final Gesture NOD = new Gesture("action", "011", "affirm_nod");
    public static final Gesture SHAKE = new Gesture("action", "037", "negative_shake");
    public static final Gesture COMFORT_WARM = new Gesture("expression", "boc_welcome", "comfort_warm");
    public static final Gesture COMFORT = new Gesture("expression", "normal_1", "comfort_calm");
    public static final Gesture ATTENTIVE = new Gesture("expression", "normal_1", "attentive_normal");
    public static final Gesture EXPLAIN = new Gesture("expression", "thinking_1", "explain_think");
    public static final Gesture EXPLAIN_POLICY = new Gesture("expression", "thinking_2", "explain_policy_think");
    public static final Gesture FALLBACK = new Gesture("expression", "001blink", "fallback_blink");
    public static final Gesture FALLBACK_NORMAL = new Gesture("expression", "normal_1", "fallback_normal");

    private static final String[] SUPPRESS_PREFIXES = {
            "提醒你：", "动作：", "已", "我在", "实时语音", "充电", "电量", "前面有东西挡着",
            "我现在动不了", "我现在有点忙", "我现在还动不了", "动作没成功", "动作没收到",
            "移动没收到", "我好像摔倒", "刚才网络有点慢", "好的，我们重新开始", "已重置",
            "移动失败", "动作失败", "网络暂时不可用"
    };

    private ReplyGesturePolicy() {
    }

    public static Gesture match(String text) {
        if (text == null) {
            return null;
        }
        String t = text.trim();
        if (t.isEmpty()) {
            return null;
        }
        // farewell
        if (containsAny(t, "再见", "拜拜", "慢走", "回头见")) {
            return FAREWELL;
        }
        // strong welcome -> animated expression, generic welcome -> action
        if (containsAny(t, "欢迎光临", "欢迎您", "欢迎回来", "热烈欢迎")) {
            return WELCOME_BOC;
        }
        if (containsAny(t, "欢迎")) {
            return WELCOME;
        }
        // greeting / wave
        if (containsAny(t, "您好", "你好", "早上好", "上午好", "下午好", "晚上好",
                "见到你", "见到您", "很高兴认识")) {
            return WAVE;
        }
        // warm comfort before calm comfort / negative (e.g. "别着急" is comfort, not refusal)
        if (containsAny(t, "别担心", "不用担心", "没关系", "我陪着您", "陪着您", "放心吧", "理解您", "理解你")) {
            return COMFORT_WARM;
        }
        if (containsAny(t, "别急", "别着急", "慢慢来", "不着急", "我听着")) {
            return COMFORT;
        }
        // attentive / present
        if (containsAny(t, "我在呢", "在呢", "听着呢", "您说", "您请讲", "请讲")) {
            return ATTENTIVE;
        }
        // negative / reminder
        if (containsAny(t, "不能", "不可以", "不要", "不行", "无法", "没办法", "抱歉", "对不起",
                "请注意", "注意", "小心", "记得", "提醒您", "提醒你", "禁止", "别忘")) {
            return SHAKE;
        }
        // policy explanation -> thinking_2, then general explanation -> thinking_1
        if (containsAny(t, "政策", "办理", "材料", "流程", "条件", "对象", "地点", "申请",
                "社保", "优待证", "医保", "补贴", "安置", "退休", "窗口", "证件")) {
            return EXPLAIN_POLICY;
        }
        if (containsAny(t, "因为", "比如", "例如", "第一", "第二", "分为", "分类", "包括",
                "也就是说", "方法是", "步骤如下", "首先", "其次", "简单说", "一般分")) {
            return EXPLAIN;
        }
        // affirmation / thanks
        if (containsAny(t, "好的", "是的", "对的", "可以", "没问题", "当然", "一定",
                "行吧", "好呀", "好嘞", "明白了", "知道了", "没错", "谢谢", "感谢", "多谢", "辛苦")) {
            return NOD;
        }
        return null;
    }

    /** Rotate fallback expressions so consecutive fallbacks are not the same blink. */
    public static Gesture fallback(int usedCount) {
        return usedCount <= 0 ? FALLBACK : FALLBACK_NORMAL;
    }

    public static boolean isSuppressedSpeech(String text) {
        if (text == null) {
            return true;
        }
        String t = text.trim();
        if (t.isEmpty()) {
            return true;
        }
        for (String p : SUPPRESS_PREFIXES) {
            if (t.startsWith(p)) {
                return true;
            }
        }
        return false;
    }

    public static boolean shouldFire(long lastFireAt, long now, long cooldownMs) {
        return lastFireAt <= 0 || now - lastFireAt >= Math.max(0, cooldownMs);
    }

    /** Per-reply dedupe: cap gestures, forbid same semantic/name, enforce spacing. */
    public static final class TurnGuard {
        private int count;
        private long lastAt;
        private String lastName = "";
        private String lastSemantic = "";

        public synchronized void reset() {
            count = 0;
            lastAt = 0;
            lastName = "";
            lastSemantic = "";
        }

        public synchronized int count() {
            return count;
        }

        public synchronized boolean allow(String semantic, String name, long now) {
            if (count >= MAX_GESTURES_PER_TURN) {
                return false;
            }
            if (semantic == null || semantic.isEmpty() || name == null || name.isEmpty()) {
                return false;
            }
            if (semantic.equals(lastSemantic) || name.equals(lastName)) {
                return false;
            }
            return lastAt <= 0 || now - lastAt >= TURN_MIN_GAP_MS;
        }

        public synchronized void record(String semantic, String name, long now) {
            count++;
            lastAt = now;
            lastSemantic = semantic == null ? "" : semantic;
            lastName = name == null ? "" : name;
        }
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
