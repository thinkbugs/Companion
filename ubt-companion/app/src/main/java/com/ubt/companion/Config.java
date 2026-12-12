package com.ubt.companion;

import android.content.Context;
import android.content.SharedPreferences;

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
        return sp(ctx).getString(KEY_AGENT_HUB_TOKEN, "change-me");
    }

    public static void setAgentHubToken(Context ctx, String value) {
        sp(ctx).edit().putString(KEY_AGENT_HUB_TOKEN, value == null ? "change-me" : value).apply();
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
