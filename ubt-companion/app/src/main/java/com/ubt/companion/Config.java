package com.ubt.companion;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;

public final class Config {
    private static final String PREFS = "ubt_companion";
    private static final String KEY_PORT = "ws_port";
    private static final String KEY_CLOUD_BASE = "cloud_base";
    private static final String KEY_ROBOT_SN = "robot_sn";
    private static final String KEY_DEVICE_KEY = "device_key";
    private static final String KEY_DEV_IGNORE_LOW_BATTERY = "dev_ignore_low_battery";
    private static final String KEY_WEB_TOKEN = "web_token";
    private static final String KEY_REMOTE_TOKEN = "remote_token";
    private static final String KEY_UPDATE_URL = "update_url";
    private static final String KEY_PLUGIN_WHITELIST = "plugin_whitelist";
    private static final String KEY_IR_THRESHOLD = "ir_threshold";
    private static final String KEY_OBSTACLE_MM = "obstacle_mm";
    private static final String KEY_MOTION_MIN_BATTERY = "motion_min_battery";
    private static final String KEY_MOTION_ALLOW_CHARGING = "motion_allow_charging";
    private static final String KEY_LOCAL_CONTACTS = "local_contacts";
    private static final String KEY_CALL_WHITELIST = "call_whitelist";
    private static final String KEY_CALL_BLACKLIST = "call_blacklist";
    private static final String KEY_CALL_FALLBACK_URL = "call_fallback_url";
    private static final String KEY_EMERGENCY_CONFIG = "emergency_config";
    private static final String KEY_CALL_MEDIA_CONFIG = "call_media_config";
    private static final String KEY_VISION_DETECT_URL = "vision_detect_url";
    private static final String KEY_VISION_DETECT_FALLBACK_URL = "vision_detect_fallback_url";
    public static final String DEFAULT_CALL_FALLBACK_URL = "";
    private static final String KEY_AUTO_STAND = "auto_stand";
    private static final String KEY_AVOIDANCE = "avoidance";
    private static final String KEY_FACE_GREET = "face_greet";
    private static final String KEY_AGENT_HUB_URL = "agent_hub_url";
    private static final String KEY_MARKET_URL = "market_url";
    private static final String KEY_WUKONG_BASE = "wukong_base";
    private static final String KEY_WUKONG_KEY = "wukong_key";
    private static final String KEY_WUKONG_DEVICE = "wukong_device";
    private static final String KEY_WUKONG_CHAT = "wukong_chat";
    private static final String KEY_AGENT_HUB_TOKEN = "agent_hub_token";
    private static final String KEY_REALTIME_ENABLED = "realtime_enabled";
    public static final int DEFAULT_PORT = 7788;

    private Config() {
    }

    private static SharedPreferences sp(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static int port(Context ctx) {
        return sp(ctx).getInt(KEY_PORT, DEFAULT_PORT);
    }

    public static void setPort(Context ctx, int port) {
        sp(ctx).edit().putInt(KEY_PORT, port).apply();
    }

    public static String cloudBase(Context ctx) {
        return sp(ctx).getString(KEY_CLOUD_BASE, "https://yunbanzhang.tingxin.love/robot/v1");
    }

    public static String robotSn(Context ctx) {
        return sp(ctx).getString(KEY_ROBOT_SN, "EAA000UBT00000000");
    }

    public static String deviceKey(Context ctx) {
        return sp(ctx).getString(KEY_DEVICE_KEY, "");
    }

    public static void setDeviceKey(Context ctx, String key) {
        sp(ctx).edit().putString(KEY_DEVICE_KEY, key).apply();
    }

    public static boolean devIgnoreLowBattery(Context ctx) {
        return sp(ctx).getBoolean(KEY_DEV_IGNORE_LOW_BATTERY, false);
    }

    public static void setDevIgnoreLowBattery(Context ctx, boolean value) {
        sp(ctx).edit().putBoolean(KEY_DEV_IGNORE_LOW_BATTERY, value).apply();
    }

    public static String webToken(Context ctx) {
        String token = sp(ctx).getString(KEY_WEB_TOKEN, "");
        if (token == null || token.isEmpty()) {
            token = String.format("%06d", new java.util.Random().nextInt(1000000));
            sp(ctx).edit().putString(KEY_WEB_TOKEN, token).apply();
        }
        return token;
    }

    public static void setWebToken(Context ctx, String token) {
        sp(ctx).edit().putString(KEY_WEB_TOKEN, token).apply();
    }

    public static String remoteToken(Context ctx) {
        return sp(ctx).getString(KEY_REMOTE_TOKEN, "");
    }

    public static void setRemoteToken(Context ctx, String token) {
        sp(ctx).edit().putString(KEY_REMOTE_TOKEN, token == null ? "" : token).apply();
    }

    public static String updateUrl(Context ctx) {
        return sp(ctx).getString(KEY_UPDATE_URL, "");
    }

    public static void setUpdateUrl(Context ctx, String url) {
        sp(ctx).edit().putString(KEY_UPDATE_URL, url == null ? "" : url).apply();
    }

    public static String pluginWhitelist(Context ctx) {
        return sp(ctx).getString(KEY_PLUGIN_WHITELIST, "");
    }

    public static void setPluginWhitelist(Context ctx, String list) {
        sp(ctx).edit().putString(KEY_PLUGIN_WHITELIST, list == null ? "" : list).apply();
    }

    public static int irThreshold(Context ctx) {
        return sp(ctx).getInt(KEY_IR_THRESHOLD, 300);
    }

    public static void setIrThreshold(Context ctx, int mm) {
        sp(ctx).edit().putInt(KEY_IR_THRESHOLD, Math.max(50, Math.min(1500, mm))).apply();
    }

    /** Obstacle threshold used by /api/vision/local and /api/safety (default 500mm). */
    public static int obstacleThresholdMm(Context ctx) {
        return sp(ctx).getInt(KEY_OBSTACLE_MM, 500);
    }

    public static void setObstacleThresholdMm(Context ctx, int mm) {
        sp(ctx).edit().putInt(KEY_OBSTACLE_MM, Math.max(50, Math.min(3000, mm))).apply();
    }

    /** Minimum battery percent allowed for movement/body actions (default 25). */
    public static int motionMinBattery(Context ctx) {
        return sp(ctx).getInt(KEY_MOTION_MIN_BATTERY, 25);
    }

    public static void setMotionMinBattery(Context ctx, int percent) {
        sp(ctx).edit().putInt(KEY_MOTION_MIN_BATTERY, Math.max(5, Math.min(100, percent))).apply();
    }

    /** Whether motion/body actions are allowed while charging (backend cfg.motion.allow_charging, default false). */
    public static boolean motionAllowCharging(Context ctx) {
        return sp(ctx).getBoolean(KEY_MOTION_ALLOW_CHARGING, false);
    }

    public static void setMotionAllowCharging(Context ctx, boolean value) {
        sp(ctx).edit().putBoolean(KEY_MOTION_ALLOW_CHARGING, value).apply();
    }

    public static Map<String, String> getContacts(Context ctx) {
        Map<String, String> out = new LinkedHashMap<String, String>();
        try {
            JSONObject o = new JSONObject(sp(ctx).getString(KEY_LOCAL_CONTACTS, "{}"));
            Iterator<String> it = o.keys();
            while (it.hasNext()) {
                String k = it.next();
                String v = o.optString(k, "");
                if (k != null && !k.trim().isEmpty() && v != null && !v.trim().isEmpty()) {
                    out.put(k.trim(), v.trim());
                }
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    public static void putContact(Context ctx, String name, String number) {
        if (name == null || name.trim().isEmpty() || number == null || number.trim().isEmpty()) {
            return;
        }
        Map<String, String> contacts = getContacts(ctx);
        contacts.put(name.trim(), number.trim());
        saveContacts(ctx, contacts);
    }

    public static boolean deleteContact(Context ctx, String name) {
        if (name == null || name.trim().isEmpty()) {
            return false;
        }
        Map<String, String> contacts = getContacts(ctx);
        boolean removed = contacts.remove(name.trim()) != null;
        if (removed) {
            saveContacts(ctx, contacts);
        }
        return removed;
    }

    private static void saveContacts(Context ctx, Map<String, String> contacts) {
        JSONObject o = new JSONObject();
        try {
            for (Map.Entry<String, String> e : contacts.entrySet()) {
                o.put(e.getKey(), e.getValue());
            }
        } catch (Exception ignored) {
        }
        sp(ctx).edit().putString(KEY_LOCAL_CONTACTS, o.toString()).apply();
    }

    public static String callWhitelist(Context ctx) {
        String v = sp(ctx).getString(KEY_CALL_WHITELIST, "");
        return v == null ? "" : v;
    }

    public static void setCallWhitelist(Context ctx, String value) {
        sp(ctx).edit().putString(KEY_CALL_WHITELIST, value == null ? "" : value.trim()).apply();
    }

    public static String callBlacklist(Context ctx) {
        String v = sp(ctx).getString(KEY_CALL_BLACKLIST, "");
        return v == null ? "" : v;
    }

    public static void setCallBlacklist(Context ctx, String value) {
        sp(ctx).edit().putString(KEY_CALL_BLACKLIST, value == null ? "" : value.trim()).apply();
    }

    public static String defaultVisionDetectUrl(Context ctx) {
        String base = cloudBase(ctx);
        if (base == null) {
            base = "";
        }
        base = base.trim();
        while (base.endsWith("/")) {
            base = base.substring(0, base.length() - 1);
        }
        return base + "/devices/" + robotSn(ctx) + "/vision/detect";
    }

    public static String visionDetectUrl(Context ctx) {
        String v = sp(ctx).getString(KEY_VISION_DETECT_URL, "");
        if (v == null || v.trim().isEmpty()) {
            return defaultVisionDetectUrl(ctx);
        }
        return v.trim();
    }

    public static void setVisionDetectUrl(Context ctx, String value) {
        sp(ctx).edit().putString(KEY_VISION_DETECT_URL, value == null ? "" : value.trim()).apply();
    }

    public static String visionDetectFallbackUrl(Context ctx) {
        String v = sp(ctx).getString(KEY_VISION_DETECT_FALLBACK_URL, "");
        return v == null ? "" : v.trim();
    }

    public static void setVisionDetectFallbackUrl(Context ctx, String value) {
        sp(ctx).edit().putString(KEY_VISION_DETECT_FALLBACK_URL,
                value == null ? "" : value.trim()).apply();
    }

    public static String defaultCallFallbackUrl(Context ctx) {
        String base = cloudBase(ctx);
        if (base == null) {
            base = "";
        }
        base = base.trim();
        while (base.endsWith("/")) {
            base = base.substring(0, base.length() - 1);
        }
        return base + "/devices/" + robotSn(ctx) + "/calls/dial";
    }

    public static String callFallbackUrl(Context ctx) {
        String v = sp(ctx).getString(KEY_CALL_FALLBACK_URL, "");
        if (v == null || v.trim().isEmpty()) {
            return defaultCallFallbackUrl(ctx);
        }
        return v.trim();
    }

    public static void setCallFallbackUrl(Context ctx, String value) {
        sp(ctx).edit().putString(KEY_CALL_FALLBACK_URL, value == null ? "" : value.trim()).apply();
    }

    public static JSONObject defaultEmergencyConfig() {
        JSONObject o = new JSONObject();
        try {
            o.put("enabled", false);
            o.put("countdownSec", 10);
            o.put("callTimeoutSec", 20);
            o.put("allow120", false);
            o.put("contacts", new JSONArray());
            JSONObject script = new JSONObject();
            script.put("title", "紧急求助");
            script.put("body", "我是云班长，检测到紧急情况，请尽快联系使用者或服务站。");
            o.put("script", script);
        } catch (Exception ignored) {
        }
        return o;
    }

    public static JSONObject emergencyConfig(Context ctx) {
        JSONObject base = defaultEmergencyConfig();
        try {
            String raw = sp(ctx).getString(KEY_EMERGENCY_CONFIG, "");
            if (raw != null && !raw.trim().isEmpty()) {
                JSONObject stored = new JSONObject(raw);
                if (stored.has("enabled")) {
                    base.put("enabled", stored.optBoolean("enabled", false));
                }
                if (stored.has("countdownSec")) {
                    base.put("countdownSec", Math.max(1, Math.min(120,
                            stored.optInt("countdownSec", 10))));
                }
                if (stored.has("callTimeoutSec")) {
                    base.put("callTimeoutSec", Math.max(3, Math.min(300,
                            stored.optInt("callTimeoutSec", 20))));
                }
                if (stored.has("allow120")) {
                    base.put("allow120", stored.optBoolean("allow120", false));
                }
                if (stored.has("contacts")) {
                    JSONArray arr = stored.optJSONArray("contacts");
                    base.put("contacts", arr == null ? new JSONArray() : arr);
                }
                JSONObject sd = stored.optJSONObject("script");
                if (sd != null) {
                    JSONObject script = base.optJSONObject("script");
                    if (script == null) {
                        script = new JSONObject();
                    }
                    script.put("title", sd.optString("title", script.optString("title", "紧急求助")));
                    script.put("body", sd.optString("body", script.optString("body", "")));
                    if (sd.has("audioUrl")) {
                        script.put("audioUrl", sd.optString("audioUrl", ""));
                    }
                    base.put("script", script);
                }
            }
        } catch (Exception ignored) {
        }
        return base;
    }

    public static void setEmergencyConfig(Context ctx, JSONObject cfg) {
        JSONObject merged = emergencyConfig(ctx);
        if (cfg == null) {
            return;
        }
        try {
            if (cfg.has("enabled")) {
                merged.put("enabled", cfg.optBoolean("enabled", false));
            }
            if (cfg.has("countdownSec")) {
                merged.put("countdownSec", Math.max(1, Math.min(120,
                        cfg.optInt("countdownSec", 10))));
            }
            if (cfg.has("callTimeoutSec")) {
                merged.put("callTimeoutSec", Math.max(3, Math.min(300,
                        cfg.optInt("callTimeoutSec", 20))));
            }
            if (cfg.has("allow120")) {
                merged.put("allow120", cfg.optBoolean("allow120", false));
            }
            if (cfg.has("contacts")) {
                JSONArray arr = cfg.optJSONArray("contacts");
                merged.put("contacts", arr == null ? new JSONArray() : arr);
            }
            if (cfg.has("script")) {
                JSONObject sd = cfg.optJSONObject("script");
                if (sd != null) {
                    JSONObject script = merged.optJSONObject("script");
                    if (script == null) {
                        script = new JSONObject();
                    }
                    if (sd.has("title")) {
                        script.put("title", sd.optString("title", "紧急求助"));
                    }
                    if (sd.has("body")) {
                        script.put("body", sd.optString("body", ""));
                    }
                    if (sd.has("audioUrl")) {
                        script.put("audioUrl", sd.optString("audioUrl", ""));
                    }
                    merged.put("script", script);
                }
            }
        } catch (Exception ignored) {
        }
        sp(ctx).edit().putString(KEY_EMERGENCY_CONFIG, merged.toString()).apply();
    }

    public static JSONObject defaultMediaConfig() {
        JSONObject o = new JSONObject();
        try {
            o.put("enabled", false);
            o.put("mode", "tcp");
            o.put("host", "");
            o.put("port", 0);
            o.put("token", "");
        } catch (Exception ignored) {
        }
        return o;
    }

    public static JSONObject mediaConfig(Context ctx) {
        JSONObject o = defaultMediaConfig();
        try {
            String raw = sp(ctx).getString(KEY_CALL_MEDIA_CONFIG, "");
            if (raw != null && !raw.trim().isEmpty()) {
                JSONObject s = new JSONObject(raw);
                o.put("enabled", s.optBoolean("enabled", false));
                String mode = s.optString("mode", "tcp").trim().toLowerCase();
                o.put("mode", "tcp".equals(mode) ? "tcp" : "tcp");
                o.put("host", s.optString("host", "").trim());
                o.put("port", Math.max(0, Math.min(65535, s.optInt("port", 0))));
                o.put("token", s.optString("token", ""));
            }
        } catch (Exception ignored) {
        }
        return o;
    }

    public static void setMediaConfig(Context ctx, JSONObject cfg) {
        JSONObject merged = mediaConfig(ctx);
        if (cfg == null) {
            return;
        }
        try {
            if (cfg.has("enabled")) {
                merged.put("enabled", cfg.optBoolean("enabled", false));
            }
            if (cfg.has("mode")) {
                merged.put("mode", "tcp");
            }
            if (cfg.has("host")) {
                merged.put("host", cfg.optString("host", "").trim());
            }
            if (cfg.has("port")) {
                merged.put("port", Math.max(0, Math.min(65535, cfg.optInt("port", 0))));
            }
            if (cfg.has("token")) {
                merged.put("token", cfg.optString("token", ""));
            }
        } catch (Exception ignored) {
        }
        sp(ctx).edit().putString(KEY_CALL_MEDIA_CONFIG, merged.toString()).apply();
    }

    public static boolean mediaEnabled(Context ctx) {
        return mediaConfig(ctx).optBoolean("enabled", false);
    }

    public static String mediaHost(Context ctx) {
        return mediaConfig(ctx).optString("host", "");
    }

    public static int mediaPort(Context ctx) {
        return mediaConfig(ctx).optInt("port", 0);
    }

    public static String mediaToken(Context ctx) {
        return mediaConfig(ctx).optString("token", "");
    }

    public static boolean autoStandEnabled(Context ctx) {
        return sp(ctx).getBoolean(KEY_AUTO_STAND, true);
    }

    public static void setAutoStandEnabled(Context ctx, boolean value) {
        sp(ctx).edit().putBoolean(KEY_AUTO_STAND, value).apply();
    }

    public static boolean safetyAvoidanceEnabled(Context ctx) {
        return sp(ctx).getBoolean(KEY_AVOIDANCE, true);
    }
    public static void setSafetyAvoidanceEnabled(Context ctx, boolean value) {
        sp(ctx).edit().putBoolean(KEY_AVOIDANCE, value).apply();
    }

    public static boolean faceGreetEnabled(Context ctx) {
        return sp(ctx).getBoolean(KEY_FACE_GREET, true);
    }

    public static void setFaceGreetEnabled(Context ctx, boolean value) {
        sp(ctx).edit().putBoolean(KEY_FACE_GREET, value).apply();
    }

    public static String agentHubUrl(Context ctx) {
        return sp(ctx).getString(KEY_AGENT_HUB_URL, "http://127.0.0.1:9000");
    }

    public static void setAgentHubUrl(Context ctx, String value) {
        sp(ctx).edit().putString(KEY_AGENT_HUB_URL, value == null ? "http://127.0.0.1:9000" : value).apply();
    }

    public static String agentHubToken(Context ctx) {
        return sp(ctx).getString(KEY_AGENT_HUB_TOKEN, "dev-token");
    }

    public static void setAgentHubToken(Context ctx, String value) {
        sp(ctx).edit().putString(KEY_AGENT_HUB_TOKEN, value == null ? "dev-token" : value).apply();
    }

    public static String marketUrl(Context ctx) {
        return sp(ctx).getString(KEY_MARKET_URL, "");
    }

    public static void setMarketUrl(Context ctx, String value) {
        sp(ctx).edit().putString(KEY_MARKET_URL, value == null ? "" : value).apply();
    }

    public static String wukongBase(Context ctx) {
        return sp(ctx).getString(KEY_WUKONG_BASE, "https://yunbanzhang.tingxin.love/openapi/v1");
    }

    public static void setWukongBase(Context ctx, String value) {
        sp(ctx).edit().putString(KEY_WUKONG_BASE, value == null ? "" : value).apply();
    }

    public static String wukongKey(Context ctx) {
        return sp(ctx).getString(KEY_WUKONG_KEY, "");
    }

    public static void setWukongKey(Context ctx, String value) {
        sp(ctx).edit().putString(KEY_WUKONG_KEY, value == null ? "" : value).apply();
    }

    public static String wukongDevice(Context ctx) {
        return sp(ctx).getString(KEY_WUKONG_DEVICE, "1");
    }

    public static void setWukongDevice(Context ctx, String value) {
        sp(ctx).edit().putString(KEY_WUKONG_DEVICE, value == null ? "1" : value).apply();
    }

    public static boolean wukongChatEnabled(Context ctx) {
        return sp(ctx).getBoolean(KEY_WUKONG_CHAT, false);
    }

    public static void setWukongChatEnabled(Context ctx, boolean value) {
        sp(ctx).edit().putBoolean(KEY_WUKONG_CHAT, value).apply();
    }

    public static boolean realtimeEnabled(Context ctx) {
        return sp(ctx).getBoolean(KEY_REALTIME_ENABLED, false);
    }

    public static void setRealtimeEnabled(Context ctx, boolean value) {
        sp(ctx).edit().putBoolean(KEY_REALTIME_ENABLED, value).apply();
    }

    public static void setCloud(Context ctx, String base, String sn, String key) {
        sp(ctx).edit()
                .putString(KEY_CLOUD_BASE, base)
                .putString(KEY_ROBOT_SN, sn)
                .putString(KEY_DEVICE_KEY, key)
                .apply();
    }
}
