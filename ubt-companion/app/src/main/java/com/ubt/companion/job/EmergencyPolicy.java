package com.ubt.companion.job;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;

/** Pure emergency trigger/cancel intent parsing and Chinese copy (0.9.164). */
public final class EmergencyPolicy {
    public static final class Trigger {
        public final boolean matched;
        public final boolean cancel;
        public final boolean explicit120;
        public final String phrase;

        Trigger(boolean matched, boolean cancel, boolean explicit120, String phrase) {
            this.matched = matched;
            this.cancel = cancel;
            this.explicit120 = explicit120;
            this.phrase = phrase == null ? "" : phrase;
        }
    }

    public static final class Contact {
        public final String name;
        public final String number;
        public final int priority;
        public final String relation;

        public Contact(String name, String number, int priority, String relation) {
            this.name = name == null ? "" : name.trim();
            this.number = number == null ? "" : number.trim();
            this.priority = priority;
            this.relation = relation == null ? "" : relation.trim();
        }
    }

    private static final Trigger NONE = new Trigger(false, false, false, "");
    private static final Trigger CANCEL = new Trigger(false, true, false, "cancel");

    private static final String[] CANCEL_WORDS = {
            "取消", "取消呼叫", "取消紧急呼叫", "取消报警", "我没事", "我没事了", "不用打",
            "不用打了", "别打", "别打了", "别打电话", "不要打", "不要打电话", "不用叫",
            "不用叫了", "别叫", "不用求助", "算了"
    };

    private static final String[] EMERGENCY_WORDS = {
            "我摔倒了", "摔倒了", "我摔了", "摔了一跤", "跌倒", "我跌倒了", "救命",
            "紧急求助", "紧急呼叫", "紧急情况", "快来人", "快叫人", "叫人来",
            "帮我叫人", "叫人帮忙", "找人来帮我", "求助"
    };

    private EmergencyPolicy() {
    }

    public static boolean isQuestion(String text) {
        if (text == null) {
            return false;
        }
        String raw = text.trim();
        String compact = raw.replaceAll("[\\s\\p{P}\\p{S}]+", "");
        if (raw.contains("?") || raw.contains("？")) {
            return true;
        }
        if (compact.endsWith("吗") || compact.endsWith("么") || compact.endsWith("呢")) {
            return true;
        }
        String[] q = {"怎么", "如何", "为什么", "怎样", "什么", "啥意思", "什么意思",
                "能不能", "可不可以", "要不要", "会不会", "是不是", "哪里", "哪儿"};
        for (String w : q) {
            if (compact.contains(w)) {
                return true;
            }
        }
        return false;
    }

    /** Parses emergency trigger/cancel intent. Questions and normal calls are not matched. */
    public static Trigger parse(String text) {
        if (text == null) {
            return NONE;
        }
        String raw = text.trim();
        if (raw.isEmpty()) {
            return NONE;
        }
        if (isQuestion(raw)) {
            return NONE;
        }
        String compact = raw.replaceAll("[\\s\\p{P}\\p{S}]+", "");
        if (compact.isEmpty()) {
            return NONE;
        }
        for (String w : CANCEL_WORDS) {
            if (compact.equals(w) || (compact.length() <= 8 && compact.startsWith(w)
                    && (compact.length() == w.length() || "啊呀吧哦".contains(
                    compact.substring(w.length(), w.length() + 1))))) {
                return CANCEL;
            }
        }
        if (compact.equals("取消呼叫") || compact.startsWith("取消")) {
            return CANCEL;
        }
        boolean explicit120 = false;
        if (compact.contains("救护车") || compact.contains("急救电话")
                || compact.contains("一二零")
                || (compact.contains("120") && (compact.contains("打") || compact.contains("拨")
                || compact.contains("叫") || compact.contains("呼叫")))) {
            explicit120 = true;
        }
        if (explicit120) {
            return new Trigger(true, false, true, "120");
        }
        for (String w : EMERGENCY_WORDS) {
            if (compact.equals(w) || compact.contains(w)) {
                return new Trigger(true, false, false, w);
            }
        }
        return NONE;
    }

    public static boolean isEmergencyTrigger(String text) {
        Trigger t = parse(text);
        return t.matched && !t.cancel;
    }

    public static boolean isCancelCommand(String text) {
        return parse(text).cancel;
    }

    public static boolean containsConfirmWord(String transcript) {
        if (transcript == null) {
            return false;
        }
        String t = transcript.trim().toLowerCase(Locale.ROOT);
        if (t.isEmpty()) {
            return false;
        }
        String[] words = {"知道了", "马上来", "明白了", "收到", "好的", "好", "恩", "嗯"};
        for (String w : words) {
            if (t.contains(w)) {
                return true;
            }
        }
        return false;
    }

    /** Peer declined / said they are fine; still ends the AI session but reported as declined. */
    public static boolean containsDeclineWord(String transcript) {
        if (transcript == null) {
            return false;
        }
        String t = transcript.trim().toLowerCase(Locale.ROOT);
        if (t.isEmpty()) {
            return false;
        }
        String[] words = {"不用了", "不需要", "我没事", "没事", "别打", "不用打", "取消", "不用"};
        for (String w : words) {
            if (t.contains(w)) {
                return true;
            }
        }
        return false;
    }

    /** Renders backend emergency script template placeholders deterministically. */
    public static String renderScript(String title, String body, String contactName, String deviceName) {
        String tt = title == null ? "" : title.trim();
        String bb = body == null ? "" : body.trim();
        String s;
        if (bb.isEmpty()) {
            s = tt;
        } else if (tt.isEmpty() || bb.startsWith(tt)) {
            s = bb;
        } else {
            s = tt + "。" + bb;
        }
        String contact = contactName == null ? "" : contactName.trim();
        String device = deviceName == null || deviceName.trim().isEmpty()
                ? "云班长" : deviceName.trim();
        s = s.replace("{device}", device)
                .replace("{contactName}", contact)
                .replace("{contact_name}", contact)
                .replace("{contact}", contact)
                .replace("{name}", contact);
        if (s.length() > 300) {
            s = s.substring(0, 300);
        }
        return s;
    }

    public static List<Contact> sortByPriority(List<Contact> contacts) {
        List<Contact> out = new ArrayList<Contact>();
        if (contacts != null) {
            for (Contact c : contacts) {
                if (c != null && !c.number.isEmpty()) {
                    out.add(c);
                }
            }
        }
        Collections.sort(out, new Comparator<Contact>() {
            @Override
            public int compare(Contact a, Contact b) {
                return Integer.compare(a.priority, b.priority);
            }
        });
        return out;
    }

    public static String countdownText(boolean fall, String contactName, int seconds) {
        String name = contactName == null || contactName.trim().isEmpty() ? "紧急联系人" : contactName.trim();
        String lead = fall ? "检测到可能摔倒" : "收到紧急求助";
        return lead + "，" + Math.max(1, seconds) + "秒后给" + name + "打电话，说取消可取消";
    }

    public static String cancelledText() {
        return "已取消紧急呼叫";
    }

    public static String disabledText() {
        return "紧急呼叫功能未开启，没有拨打电话";
    }

    public static String noContactsText() {
        return "还没有配置紧急联系人，没有拨打电话";
    }

    public static String dialingText(String name) {
        String n = name == null || name.trim().isEmpty() ? "紧急联系人" : name.trim();
        return "正在给" + n + "拨打紧急电话";
    }

    public static String escalatedText(String nextName) {
        String n = nextName == null || nextName.trim().isEmpty() ? "下一位紧急联系人" : nextName.trim();
        return "没有接通，继续给" + n + "拨打";
    }

    public static String bridgeConnectedText(String name) {
        String n = name == null || name.trim().isEmpty() ? "对方" : name.trim();
        return "音频桥已接通" + n;
    }

    public static String bridgeFailedText() {
        return "音频桥接失败";
    }

    public static String gatewayFallbackText(String name) {
        String n = name == null || name.trim().isEmpty() ? "紧急联系人" : name.trim();
        return "已改用手机网关给" + n + "拨打紧急电话，通话声音在手机那边";
    }

    public static String completedText() {
        return "紧急呼叫已完成";
    }

    public static String failedText() {
        return "紧急呼叫没有打通，请手动联系紧急联系人";
    }

    public static String aiSpokenText() {
        return "已向对方播报紧急求助信息";
    }
}
