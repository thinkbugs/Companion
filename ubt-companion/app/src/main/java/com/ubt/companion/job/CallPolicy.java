package com.ubt.companion.job;

import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Pure rules for robot voice calling: intent parsing, contact resolution, rules, Chinese copy (0.9.157). */
public final class CallPolicy {
    public static final int NONE = 0;
    public static final int DIAL = 1;
    public static final int HANGUP = 2;

    public static final class Intent {
        public final int action;
        public final String target;

        Intent(int action, String target) {
            this.action = action;
            this.target = target == null ? "" : target;
        }
    }

    private static final Intent NONE_INTENT = new Intent(NONE, "");
    private static final Intent HANGUP_INTENT = new Intent(HANGUP, "");

    private CallPolicy() {
    }

    public static boolean isHangupCommand(String text) {
        return parse(text).action == HANGUP;
    }

    public static Intent parse(String text) {
        if (text == null) {
            return NONE_INTENT;
        }
        String raw = text.trim();
        if (raw.isEmpty()) {
            return NONE_INTENT;
        }
        String compact = raw.replaceAll("[\\s\\p{P}\\p{S}]+", "");
        String hang = compact.replaceFirst("^(请|帮我|麻烦你|麻烦|快|赶紧|立刻|马上)+", "");
        if (hang.equals("挂断电话") || hang.equals("结束通话") || hang.equals("挂断")
                || hang.equals("挂了") || hang.equals("挂掉电话") || hang.equals("结束电话")
                || hang.equals("挂断通话") || hang.equals("把电话挂断") || hang.equals("电话挂了")
                || hang.equals("结束拨打")) {
            return HANGUP_INTENT;
        }
        if (compact.contains("怎么打") || compact.contains("如何打") || compact.contains("为什么打")
                || compact.contains("什么意思") || compact.startsWith("怎么") || compact.startsWith("如何")
                || compact.startsWith("为什么") || compact.startsWith("怎样")) {
            return NONE_INTENT;
        }
        String s = raw.replaceAll("[\\s，。！？、,.!?]+$", "").trim();
        s = s.replaceFirst("^(请|帮我|麻烦你|麻烦|我要|我想|能不能|可以)+", "").trim();
        s = s.replaceAll("(吧|啊|呀|哦|呢|好吗|可以吗|行吗|谢谢)+$", "").trim();
        if (s.isEmpty()) {
            return NONE_INTENT;
        }
        String target = null;
        Matcher m = Pattern.compile("^给?(.+?)(?:打个?电话|拨个?电话|打一个电话|打电话|拨电话|通电话)$").matcher(s);
        if (m.matches()) {
            target = m.group(1);
        }
        if (target == null) {
            m = Pattern.compile("^打电话给(.+)$").matcher(s);
            if (m.matches()) {
                target = m.group(1);
            }
        }
        if (target == null) {
            m = Pattern.compile("^(?:拨打|呼叫|打给|拨给|致电)(.+?)(?:电话)?$").matcher(s);
            if (m.matches()) {
                target = m.group(1);
            }
        }
        if (target == null) {
            m = Pattern.compile("^打(.+?)电话$").matcher(s);
            if (m.matches()) {
                target = m.group(1);
            }
        }
        if (target == null) {
            return NONE_INTENT;
        }
        target = cleanTarget(target);
        if (target.isEmpty()) {
            return NONE_INTENT;
        }
        return new Intent(DIAL, target);
    }

    public static String cleanTarget(String target) {
        if (target == null) {
            return "";
        }
        String t = target.trim();
        t = t.replaceAll("^[“”\"'《》\\s]+", "").replaceAll("[“”\"'《》\\s]+$", "");
        t = t.replaceAll("(的电话|电话)$", "").trim();
        t = t.replaceAll("^(一下|一个|一位|号码)+", "").trim();
        t = t.replaceAll("(吧|啊|呀|哦|呢)+$", "").trim();
        return t;
    }

    /** Normalizes a phone-number-like target: strips spaces/hyphens when it is otherwise a dialable number. */
    public static String normalizeNumber(String target) {
        if (target == null) {
            return "";
        }
        String t = target.trim();
        if (!t.matches("[+0-9*#,;\\-\\s]{3,30}")) {
            return t;
        }
        String n = t.replaceAll("[\\-\\s]", "");
        return TelephonyPolicy.isValidNumber(n) ? n : t;
    }

    public static String resolveContact(String target, Map<String, String> contacts) {
        if (target == null) {
            return null;
        }
        String raw = target.trim();
        if (raw.isEmpty()) {
            return null;
        }
        String normNum = normalizeNumber(raw);
        if (TelephonyPolicy.isValidNumber(normNum)) {
            return normNum;
        }
        if (contacts == null || contacts.isEmpty()) {
            return null;
        }
        for (Map.Entry<String, String> e : contacts.entrySet()) {
            if (e.getKey() != null && e.getKey().trim().equals(raw)) {
                String n = normalizeNumber(e.getValue());
                return TelephonyPolicy.isValidNumber(n) ? n : null;
            }
        }
        for (Map.Entry<String, String> e : contacts.entrySet()) {
            if (e.getKey() == null) {
                continue;
            }
            String name = e.getKey().trim();
            if (!name.isEmpty() && (name.contains(raw) || raw.contains(name))) {
                String n = normalizeNumber(e.getValue());
                return TelephonyPolicy.isValidNumber(n) ? n : null;
            }
        }
        return null;
    }

    private static boolean matchesRule(String rules, String number, String name) {
        if (rules == null || rules.trim().isEmpty()) {
            return false;
        }
        String num = number == null ? "" : number.replaceAll("[\\s\\-]", "");
        String nm = name == null ? "" : name.trim().toLowerCase(Locale.ROOT);
        for (String token : rules.split("[,\\n，;；\\s]+")) {
            String t = token.trim();
            if (t.isEmpty()) {
                continue;
            }
            String tn = t.replaceAll("[\\s\\-]", "");
            if (!num.isEmpty() && tn.equals(num)) {
                return true;
            }
            if (!nm.isEmpty() && t.toLowerCase(Locale.ROOT).equals(nm)) {
                return true;
            }
            if (!nm.isEmpty() && nm.length() >= 2 && t.toLowerCase(Locale.ROOT).contains(nm)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Rule gate: blacklist has priority; a non-empty whitelist requires a match.
     * Returns a Chinese block reason, or null when allowed.
     */
    public static String ruleBlockReason(String number, String name, String whitelist, String blacklist) {
        if (matchesRule(blacklist, number, name)) {
            return "这个号码或联系人在禁止拨号名单里，不能拨打";
        }
        if (whitelist != null && !whitelist.trim().isEmpty()
                && !matchesRule(whitelist, number, name)) {
            return "这个号码或联系人不在允许拨号名单里，不能拨打";
        }
        return null;
    }

    public static String confirmText(String label) {
        String l = label == null ? "" : label.trim();
        if (l.isEmpty()) {
            l = "对方";
        }
        return "正在给" + l + "打电话";
    }

    public static String gatewayConfirmText(String label) {
        String l = label == null ? "" : label.trim();
        if (l.isEmpty()) {
            l = "对方";
        }
        return "正在通过手机网关给" + l + "打电话，通话声音在手机那边";
    }

    public static String gatewayFallbackText(String label, String number) {
        String l = label == null ? "" : label.trim();
        if (l.isEmpty()) {
            l = number == null ? "对方" : number;
        }
        return "本机电话暂时不可用，已改用手机网关给" + l + "打电话，通话声音在手机那边";
    }

    public static String hungUpText() {
        return "电话已挂断";
    }

    public static String hangupRequestedText() {
        return "正在挂断电话";
    }

    public static String noActiveCallText() {
        return "现在没有正在进行的通话";
    }

    public static boolean containsEnglishFailure(String s) {
        if (s == null) {
            return false;
        }
        String l = s.toLowerCase(Locale.ROOT);
        return l.contains("failed") || l.contains("error") || l.contains("exception")
                || l.contains("timeout") || l.contains("null") || l.contains("refused")
                || l.contains("denied") && !s.contains("权限");
    }

    private static boolean hasChinese(String s) {
        if (s == null) {
            return false;
        }
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c >= 0x4e00 && c <= 0x9fff) {
                return true;
            }
        }
        return false;
    }

    /** Safe Chinese failure speech: never reads raw English "failed/error/exception". */
    public static String failureSpeech(String code, String message) {
        if (message != null && hasChinese(message) && !containsEnglishFailure(message)) {
            return message;
        }
        if ("bad_number".equals(code)) {
            return "号码格式不对，电话没有打出去";
        }
        if ("telephony_unavailable".equals(code)) {
            return "本机电话暂时不可用，电话没有打出去";
        }
        if ("voice_out_of_service".equals(code)) {
            return "蜂窝语音未注册（当前无服务），电话没有打出去";
        }
        if ("permission_denied".equals(code)) {
            return "没有拨号权限，电话没有打出去";
        }
        if ("call_in_progress".equals(code)) {
            return "现在已经有一通电话正在进行";
        }
        if ("no_active_call".equals(code)) {
            return noActiveCallText();
        }
        if ("hangup_failed".equals(code)) {
            return "挂断没有成功，请在手机上结束通话";
        }
        if ("gateway_failed".equals(code)) {
            return "手机网关连不上，电话没有打出去";
        }
        return "电话没有打出去，请稍后再试";
    }
}
