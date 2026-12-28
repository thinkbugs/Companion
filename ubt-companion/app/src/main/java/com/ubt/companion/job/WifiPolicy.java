package com.ubt.companion.job;

import java.nio.charset.StandardCharsets;
import java.util.Locale;

/** Pure validation, rollback, redaction and Chinese error mapping for WiFi config (0.9.174). */
public final class WifiPolicy {
    public static final int MAX_SSID_BYTES = 32;
    public static final String ROLLBACK_NONE = "none";
    public static final String ROLLBACK_RESTORE_OLD = "restore_old";

    public static final class Validation {
        public final boolean ok;
        public final String code;
        public final String message;
        public final String ssid;
        public final String security;

        Validation(boolean ok, String code, String message, String ssid, String security) {
            this.ok = ok;
            this.code = code == null ? "" : code;
            this.message = message == null ? "" : message;
            this.ssid = ssid == null ? "" : ssid;
            this.security = security == null ? "" : security;
        }
    }

    private WifiPolicy() {
    }

    /** Returns error code for SSID (invalid_ssid) or null when valid. */
    public static String validateSsid(String ssid) {
        if (ssid == null || ssid.trim().isEmpty()) {
            return "invalid_ssid";
        }
        if (ssid.indexOf('\0') >= 0) {
            return "invalid_ssid";
        }
        if (ssid.getBytes(StandardCharsets.UTF_8).length > MAX_SSID_BYTES) {
            return "invalid_ssid";
        }
        return null;
    }

    /** Normalizes security input to auto/WPA/WEP/OPEN, or null when unsupported. */
    public static String normalizeSecurity(String security) {
        if (security == null) {
            return "auto";
        }
        String s = security.trim().toLowerCase(Locale.ROOT);
        if (s.isEmpty() || "auto".equals(s)) {
            return "auto";
        }
        if ("wpa".equals(s) || "wpa2".equals(s) || "wpa/wpa2".equals(s) || "psk".equals(s)) {
            return "WPA";
        }
        if ("wep".equals(s)) {
            return "WEP";
        }
        if ("open".equals(s) || "none".equals(s)) {
            return "OPEN";
        }
        return null;
    }

    public static boolean isHex(String s) {
        if (s == null || s.isEmpty()) {
            return false;
        }
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            boolean hex = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
            if (!hex) {
                return false;
            }
        }
        return true;
    }

    public static boolean isWpaPassword(String password) {
        if (password == null) {
            return false;
        }
        if (password.length() == 64 && isHex(password)) {
            return true;
        }
        return password.length() >= 8 && password.length() <= 63;
    }

    public static boolean isWepPassword(String password) {
        if (password == null) {
            return false;
        }
        int n = password.length();
        if ((n == 5 || n == 13) && isPrintableAscii(password)) {
            return true;
        }
        return (n == 10 || n == 26) && isHex(password);
    }

    private static boolean isPrintableAscii(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c < 0x20 || c > 0x7e) {
                return false;
            }
        }
        return true;
    }

    public static boolean isOpenPassword(String password) {
        return password == null || password.isEmpty();
    }

    /** Resolves auto security from password; returns OPEN/WPA/WEP or null when password format unknown. */
    public static String resolveSecurity(String security, String password) {
        String norm = normalizeSecurity(security);
        if (norm == null) {
            return null;
        }
        if ("auto".equals(norm)) {
            if (isOpenPassword(password)) {
                return "OPEN";
            }
            if (isWpaPassword(password)) {
                return "WPA";
            }
            if (isWepPassword(password)) {
                return "WEP";
            }
            return null;
        }
        return norm;
    }

    public static String passwordError(String resolvedSecurity) {
        if ("OPEN".equals(resolvedSecurity)) {
            return "开放网络不需要密码";
        }
        if ("WEP".equals(resolvedSecurity)) {
            return "WEP 密码需为 5 或 13 位字符，或 10/26 位十六进制";
        }
        if ("WPA".equals(resolvedSecurity)) {
            return "WPA 密码需为 8-63 位字符，或 64 位十六进制";
        }
        return "密码格式不正确：WPA 需 8-63 位或 64 位十六进制，WEP 需 5/13 位或 10/26 位十六进制";
    }

    public static Validation validate(String ssid, String password, String security) {
        String ssidErr = validateSsid(ssid);
        if (ssidErr != null) {
            return new Validation(false, ssidErr, message(ssidErr), ssid, "");
        }
        String norm = normalizeSecurity(security);
        if (norm == null) {
            return new Validation(false, "invalid_security", message("invalid_security"), ssid, "");
        }
        String resolved = resolveSecurity(norm, password);
        if (resolved == null) {
            return new Validation(false, "invalid_password", passwordError(null), ssid, "");
        }
        if ("OPEN".equals(resolved)) {
            if (!isOpenPassword(password)) {
                return new Validation(false, "invalid_password", passwordError("OPEN"), ssid, resolved);
            }
            return new Validation(true, "", "", ssid, resolved);
        }
        if ("WPA".equals(resolved) && !isWpaPassword(password)) {
            return new Validation(false, "invalid_password", passwordError("WPA"), ssid, resolved);
        }
        if ("WEP".equals(resolved) && !isWepPassword(password)) {
            return new Validation(false, "invalid_password", passwordError("WEP"), ssid, resolved);
        }
        return new Validation(true, "", "", ssid, resolved);
    }

    public static String message(String code) {
        if ("invalid_ssid".equals(code)) {
            return "WiFi 名称不能为空，且 UTF-8 长度不能超过 32 字节";
        }
        if ("invalid_security".equals(code)) {
            return "不支持的加密方式，仅支持 auto/WPA/WEP/OPEN";
        }
        if ("invalid_password".equals(code)) {
            return passwordError(null);
        }
        if ("wifi_disabled".equals(code)) {
            return "WiFi 未开启，请先在系统设置中打开 WiFi";
        }
        if ("permission_denied".equals(code)) {
            return "缺少 WiFi 权限，无法执行该操作";
        }
        if ("not_supported".equals(code)) {
            return "此设备不支持 WiFi 配置";
        }
        if ("scan_unavailable".equals(code)) {
            return "无法扫描 WiFi：缺少定位权限或系统定位未开启，请开启后重试";
        }
        if ("scan_timeout".equals(code)) {
            return "扫描 WiFi 超时，请稍后重试";
        }
        if ("scan_failed".equals(code)) {
            return "系统拒绝启动 WiFi 扫描，请稍后重试";
        }
        if ("save_failed".equals(code)) {
            return "保存 WiFi 配置失败";
        }
        if ("enable_failed".equals(code)) {
            return "启用 WiFi 配置失败";
        }
        if ("connect_timeout".equals(code)) {
            return "连接 WiFi 超时";
        }
        if ("connect_failed".equals(code)) {
            return "连接 WiFi 失败";
        }
        if ("not_found".equals(code)) {
            return "未找到已保存的该 WiFi";
        }
        if ("forget_failed".equals(code)) {
            return "移除 WiFi 配置失败";
        }
        if ("bad_request".equals(code)) {
            return "请求格式不正确";
        }
        return "WiFi 操作失败";
    }

    /** Pure rollback decision: restore old network only on failure when an old network exists. */
    public static String rollbackStrategy(boolean connectOk, int oldNetworkId) {
        if (connectOk) {
            return ROLLBACK_NONE;
        }
        return oldNetworkId >= 0 ? ROLLBACK_RESTORE_OLD : ROLLBACK_NONE;
    }

    /** Newly added config should be removed after failed connect; an updated existing config is restored instead. */
    public static boolean shouldCleanupNewConfig(boolean newlyAdded, boolean connectOk) {
        return newlyAdded && !connectOk;
    }

    /** Removes any accidental secret from text before logging/returning. */
    public static String redact(String text, String... secrets) {
        if (text == null) {
            return "";
        }
        String out = text;
        if (secrets != null) {
            for (String s : secrets) {
                if (s != null && !s.isEmpty()) {
                    out = out.replace(s, "***");
                }
            }
        }
        return out;
    }

    /** Android WifiInfo.getIpAddress() little-endian int to dotted IPv4; 0 becomes empty. */
    public static String formatIpv4(int addr) {
        if (addr == 0) {
            return "";
        }
        return (addr & 0xff) + "." + ((addr >> 8) & 0xff) + "."
                + ((addr >> 16) & 0xff) + "." + ((addr >> 24) & 0xff);
    }

    public static String stripSsidQuotes(String raw) {
        if (raw == null) {
            return "";
        }
        String s = raw.trim();
        if (s.isEmpty() || "<unknown ssid>".equalsIgnoreCase(s)) {
            return "";
        }
        if (s.length() >= 2 && s.startsWith("\"") && s.endsWith("\"")) {
            s = s.substring(1, s.length() - 1);
        }
        return s;
    }

    public static boolean isSecuredCapabilities(String capabilities) {
        if (capabilities == null) {
            return false;
        }
        String c = capabilities.toUpperCase(Locale.ROOT);
        return c.contains("WEP") || c.contains("WPA") || c.contains("PSK")
                || c.contains("EAP") || c.contains("SAE");
    }

    public static String quoteSsid(String ssid) {
        return "\"" + ssid + "\"";
    }

    public static String wpaKeyField(String password) {
        if (password != null && password.length() == 64 && isHex(password)) {
            return password;
        }
        return "\"" + password + "\"";
    }

    public static String wepKeyField(String password) {
        if (password != null && (password.length() == 10 || password.length() == 26) && isHex(password)) {
            return password;
        }
        return "\"" + password + "\"";
    }
}
