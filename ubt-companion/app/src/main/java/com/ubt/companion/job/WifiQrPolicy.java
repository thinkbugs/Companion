package com.ubt.companion.job;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Pure WiFi QR payload parser, provisioning intent parser and Chinese copy (0.9.176). */
public final class WifiQrPolicy {
    public static final class Intent {
        public final boolean matched;
        public final boolean cancel;
        public final String raw;

        Intent(boolean matched, boolean cancel, String raw) {
            this.matched = matched;
            this.cancel = cancel;
            this.raw = raw == null ? "" : raw;
        }
    }

    public static final class Result {
        public final boolean ok;
        public final boolean isWifi;
        public final String code;
        public final String message;
        public final String ssid;
        public final char[] password;
        public final String security;
        public final boolean hidden;

        Result(boolean ok, boolean isWifi, String code, String message, String ssid,
               char[] password, String security, boolean hidden) {
            this.ok = ok;
            this.isWifi = isWifi;
            this.code = code == null ? "" : code;
            this.message = message == null ? "" : message;
            this.ssid = ssid == null ? "" : ssid;
            this.password = password == null ? new char[0] : password;
            this.security = security == null ? "" : security;
            this.hidden = hidden;
        }

        public void clearPassword() {
            Arrays.fill(password, '\0');
        }
    }

    private static final Intent NONE = new Intent(false, false, "");
    private static final Intent CANCEL = new Intent(false, true, "cancel");
    private static final String[] PHRASES = {
            "配网", "网络配置", "连接wifi", "连接无线网", "扫码配网", "扫二维码配网",
            "扫一扫配网", "无线网配置", "配置wifi", "wifi配置", "wifi配网", "配wifi",
            "扫码连接wifi", "扫一扫连接wifi"
    };
    private static final String[] CANCEL_PHRASES = {
            "取消", "取消配网", "取消扫码", "退出配网", "退出扫码", "停止配网",
            "不配了", "不扫码了", "不用配网", "算了"
    };
    private static final String[] QUESTION_MARKERS = {
            "怎么", "如何", "怎样", "什么", "为什么", "能不能", "可不可以", "可以吗",
            "是不是", "有没有", "要不要", "哪", "吗", "？", "?"
    };

    private WifiQrPolicy() {
    }

    private static String compact(String text) {
        if (text == null) {
            return "";
        }
        return text.trim().replaceAll("[\\s\\p{P}\\p{S}]+", "").toLowerCase(Locale.ROOT);
    }

    public static boolean isQuestion(String text) {
        if (text == null) {
            return false;
        }
        String raw = text.trim();
        if (raw.isEmpty()) {
            return false;
        }
        String lower = raw.toLowerCase(Locale.ROOT);
        for (String q : QUESTION_MARKERS) {
            if (lower.contains(q)) {
                return true;
            }
        }
        return false;
    }

    public static boolean isCancelPhrase(String text) {
        String c = compact(text);
        if (c.isEmpty()) {
            return false;
        }
        for (String p : CANCEL_PHRASES) {
            if (c.equals(p)) {
                return true;
            }
        }
        return false;
    }

    public static Intent parseIntent(String text) {
        if (text == null || text.trim().isEmpty()) {
            return NONE;
        }
        String raw = text.trim();
        if (isCancelPhrase(raw)) {
            return NONE;
        }
        String c = compact(raw);
        if (c.isEmpty() || isQuestion(raw)) {
            return NONE;
        }
        for (String p : PHRASES) {
            if (c.contains(p)) {
                return new Intent(true, false, raw);
            }
        }
        return NONE;
    }

    private static Result fail(boolean isWifi, String code, String message) {
        return new Result(false, isWifi, code, message, "", null, "", false);
    }

    /** Parses standard WiFi QR: WIFI:T:WPA;S:ssid;P:pass;H:true;; */
    public static Result parseWifiQr(String payload) {
        if (payload == null) {
            return fail(false, "not_wifi", "这个二维码不是 WiFi 配网码，请重新生成");
        }
        String text = payload.trim();
        if (text.length() < 5 || !text.regionMatches(true, 0, "WIFI:", 0, 5)) {
            return fail(false, "not_wifi", "这个二维码不是 WiFi 配网码，请重新生成");
        }
        String body = text.substring(5);
        List<String> rawFields = splitFields(body);
        Map<String, String> fields = new LinkedHashMap<String, String>();
        for (String rf : rawFields) {
            if (rf == null || rf.isEmpty()) {
                continue;
            }
            int colon = firstUnescapedColon(rf);
            if (colon <= 0) {
                return fail(true, "invalid_wifi_qr", "WiFi 二维码格式不正确，请重新生成");
            }
            String key = unescape(rf.substring(0, colon)).trim().toUpperCase(Locale.ROOT);
            String val = unescape(rf.substring(colon + 1));
            if (!key.isEmpty()) {
                fields.put(key, val);
            }
        }
        if (!fields.containsKey("S")) {
            return fail(true, "invalid_wifi_qr", "WiFi 二维码格式不正确，请重新生成");
        }
        String ssid = fields.get("S");
        String ssidErr = WifiPolicy.validateSsid(ssid);
        if (ssidErr != null) {
            return new Result(false, true, ssidErr, WifiPolicy.message(ssidErr), ssid, null, "", false);
        }
        String type = fields.containsKey("T") ? fields.get("T").trim() : "";
        String passwordStr = fields.containsKey("P") ? fields.get("P") : "";
        String resolved;
        String tu = type.toUpperCase(Locale.ROOT);
        if (tu.isEmpty()) {
            resolved = WifiPolicy.resolveSecurity("auto", passwordStr);
            if (resolved == null) {
                resolved = "WPA";
            }
        } else if (tu.startsWith("WPA") || "SAE".equals(tu)) {
            resolved = "WPA";
        } else if ("WEP".equals(tu)) {
            resolved = "WEP";
        } else if ("NOPASS".equals(tu) || "NONE".equals(tu) || "OPEN".equals(tu)) {
            resolved = "OPEN";
        } else {
            return fail(true, "invalid_security", WifiPolicy.message("invalid_security"));
        }
        WifiPolicy.Validation v = WifiPolicy.validate(ssid, passwordStr, resolved);
        if (!v.ok) {
            return new Result(false, true, v.code, v.message, ssid, null, resolved, false);
        }
        boolean hidden = "true".equalsIgnoreCase(fields.get("H"))
                || "1".equals(fields.get("H")) || "yes".equalsIgnoreCase(fields.get("H"));
        char[] pass = passwordStr.toCharArray();
        return new Result(true, true, "", "", ssid, pass, v.security, hidden);
    }

    private static List<String> splitFields(String body) {
        List<String> out = new ArrayList<String>();
        StringBuilder cur = new StringBuilder();
        for (int i = 0; i < body.length(); i++) {
            char c = body.charAt(i);
            if (c == '\\' && i + 1 < body.length()) {
                cur.append(c).append(body.charAt(i + 1));
                i++;
            } else if (c == ';') {
                out.add(cur.toString());
                cur.setLength(0);
            } else {
                cur.append(c);
            }
        }
        if (cur.length() > 0) {
            out.add(cur.toString());
        }
        return out;
    }

    private static int firstUnescapedColon(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\' && i + 1 < s.length()) {
                i++;
                continue;
            }
            if (c == ':') {
                return i;
            }
        }
        return -1;
    }

    private static String unescape(String s) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\' && i + 1 < s.length()) {
                sb.append(s.charAt(i + 1));
                i++;
            } else {
                sb.append(c);
            }
        }
        return sb.toString();
    }
}
