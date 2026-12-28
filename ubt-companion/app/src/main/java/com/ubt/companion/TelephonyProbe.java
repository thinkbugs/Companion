package com.ubt.companion;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.telecom.TelecomManager;
import android.telephony.PhoneStateListener;
import android.telephony.ServiceState;
import android.telephony.SignalStrength;
import android.telephony.TelephonyManager;

import com.ubt.companion.job.TelephonyPolicy;

import org.json.JSONArray;
import org.json.JSONObject;

import java.lang.reflect.Method;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Read-only Android telephony probe + gated dial attempt (0.9.156). Never fakes values. */
public final class TelephonyProbe {
    private TelephonyProbe() {
    }

    private static boolean hasPermission(Context ctx, String permission) {
        try {
            return ctx.checkPermission(permission, android.os.Process.myPid(),
                    android.os.Process.myUid()) == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable e) {
            return false;
        }
    }

    private static void resolveIntent(PackageManager pm, JSONObject out, String action,
                                      String key, JSONObject errors) {
        try {
            Intent intent = new Intent(action, Uri.parse("tel:10086"));
            List<ResolveInfo> list = pm.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY);
            JSONArray arr = new JSONArray();
            if (list != null) {
                for (ResolveInfo ri : list) {
                    if (ri != null && ri.activityInfo != null) {
                        String pkg = ri.activityInfo.packageName;
                        if (pkg != null && !pkg.isEmpty() && !hasPackage(arr, pkg)) {
                            arr.put(pkg);
                        }
                    }
                }
            }
            out.put(key + "Handler", arr.length() > 0);
            out.put(key + "Handlers", arr);
        } catch (Throwable e) {
            try {
                out.put(key + "Handler", false);
                out.put(key + "Handlers", new JSONArray());
                errors.put(key + "Resolver", safeError(e));
            } catch (Exception ignored) {
            }
        }
    }

    private static boolean hasPackage(JSONArray arr, String pkg) {
        for (int i = 0; i < arr.length(); i++) {
            if (pkg.equals(arr.optString(i, ""))) {
                return true;
            }
        }
        return false;
    }

    private static String safeError(Throwable e) {
        if (e == null) {
            return "unknown";
        }
        return e.getClass().getSimpleName() + ": " + String.valueOf(e.getMessage());
    }

    /** Real TelephonyManager/TelecomManager status; missing/unavailable fields are null + error. */
    public static JSONObject statusJson(Context ctx) {
        JSONObject o = new JSONObject();
        JSONObject errors = new JSONObject();
        try {
            o.put("ok", true);
            o.put("timestamp", System.currentTimeMillis());
            o.put("device", (Build.MANUFACTURER == null ? "" : Build.MANUFACTURER)
                    + " " + (Build.MODEL == null ? "" : Build.MODEL));
            o.put("android", Build.VERSION.RELEASE);
            o.put("sdkInt", Build.VERSION.SDK_INT);

            PackageManager pm = ctx.getPackageManager();
            boolean hasFeature = false;
            try {
                hasFeature = pm.hasSystemFeature(PackageManager.FEATURE_TELEPHONY);
            } catch (Throwable e) {
                errors.put("telephonyFeature", safeError(e));
            }
            o.put("telephonyFeature", hasFeature);

            TelephonyManager tm = null;
            try {
                tm = (TelephonyManager) ctx.getSystemService(Context.TELEPHONY_SERVICE);
            } catch (Throwable e) {
                errors.put("telephonyService", safeError(e));
            }
            o.put("telephonyServicePresent", tm != null);
            boolean hasTelephony = hasFeature && tm != null;
            o.put("hasTelephony", hasTelephony);

            TelecomManager telecom = null;
            try {
                telecom = (TelecomManager) ctx.getSystemService(Context.TELECOM_SERVICE);
            } catch (Throwable e) {
                errors.put("telecomService", safeError(e));
            }
            o.put("telecomServicePresent", telecom != null);

            boolean voiceCapable = false;
            boolean voiceKnown = false;
            if (telecom != null) {
                try {
                    Method m = telecom.getClass().getMethod("isVoiceCapable");
                    boolean tv = Boolean.TRUE.equals(m.invoke(telecom));
                    o.put("telecomVoiceCapable", tv);
                    if (tv) {
                        voiceCapable = true;
                    }
                    voiceKnown = true;
                } catch (NoSuchMethodException e) {
                    errors.put("telecomVoiceCapable", "method_not_available");
                } catch (Throwable e) {
                    errors.put("telecomVoiceCapable", safeError(e));
                }
            }
            if (tm != null) {
                try {
                    boolean tv = tm.isVoiceCapable();
                    o.put("telephonyVoiceCapable", tv);
                    if (tv) {
                        voiceCapable = true;
                    }
                    voiceKnown = true;
                } catch (Throwable e) {
                    errors.put("telephonyVoiceCapable", safeError(e));
                }
            }
            o.put("voiceCapable", voiceKnown ? voiceCapable : JSONObject.NULL);
            o.put("voiceCapableKnown", voiceKnown);

            if (tm != null) {
                try {
                    int sim = tm.getSimState();
                    o.put("simState", sim);
                    o.put("simStateName", TelephonyPolicy.simStateName(sim));
                } catch (Throwable e) {
                    o.put("simState", JSONObject.NULL);
                    errors.put("simState", safeError(e));
                }
                try {
                    String son = tm.getSimOperatorName();
                    String non = tm.getNetworkOperatorName();
                    String op = (son != null && !son.trim().isEmpty()) ? son.trim()
                            : (non == null ? "" : non.trim());
                    o.put("operatorName", op);
                    o.put("simOperatorName", son == null ? "" : son.trim());
                    o.put("networkOperatorName", non == null ? "" : non.trim());
                } catch (Throwable e) {
                    o.put("operatorName", JSONObject.NULL);
                    errors.put("operatorName", safeError(e));
                }
                try {
                    String no = tm.getNetworkOperator();
                    o.put("networkOperator", no == null ? "" : no.trim());
                } catch (Throwable e) {
                    o.put("networkOperator", JSONObject.NULL);
                    errors.put("networkOperator", safeError(e));
                }
                try {
                    String so = tm.getSimOperator();
                    o.put("simOperator", so == null ? "" : so.trim());
                } catch (Throwable e) {
                    errors.put("simOperator", safeError(e));
                }
                try {
                    int pt = tm.getPhoneType();
                    o.put("phoneType", pt);
                    o.put("phoneTypeName", TelephonyPolicy.phoneTypeName(pt));
                } catch (Throwable e) {
                    o.put("phoneType", JSONObject.NULL);
                    errors.put("phoneType", safeError(e));
                }
                try {
                    int ds = tm.getDataState();
                    o.put("dataState", ds);
                    o.put("dataStateName", TelephonyPolicy.dataStateName(ds));
                } catch (Throwable e) {
                    o.put("dataState", JSONObject.NULL);
                    errors.put("dataState", safeError(e));
                }
                try {
                    int cs = tm.getCallState();
                    o.put("currentCallState", cs);
                    o.put("currentCallStateName", TelephonyPolicy.callStateName(cs));
                    o.put("callState", cs);
                    o.put("callStateName", TelephonyPolicy.callStateName(cs));
                } catch (Throwable e) {
                    o.put("currentCallState", JSONObject.NULL);
                    o.put("callState", JSONObject.NULL);
                    errors.put("currentCallState", safeError(e));
                }
                try {
                    int nt = tm.getNetworkType();
                    o.put("networkType", nt);
                    o.put("networkTypeName", TelephonyPolicy.networkTypeName(nt));
                } catch (Throwable e) {
                    o.put("networkType", JSONObject.NULL);
                    errors.put("networkType", safeError(e));
                }
                // Android 7 lacks public getServiceState(); sample via PhoneStateListener briefly.
                final int[] svc = {-1};
                final int[] vrs = {-1};
                final int[] snt = {-1};
                final int[] sigma = {-1};
                final int[] drs = {-1};
                final String[] sigRaw = {""};
                final CountDownLatch latch = new CountDownLatch(1);
                final TelephonyManager tmRef = tm;
                final PhoneStateListener[] pslRef = new PhoneStateListener[1];
                final android.os.Handler mainHandler = new android.os.Handler(Looper.getMainLooper());
                try {
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                PhoneStateListener psl = new PhoneStateListener() {
                                    @Override
                                    public void onServiceStateChanged(ServiceState ss) {
                                        try {
                                            if (ss != null) {
                                                try {
                                                    Method gs = ss.getClass().getMethod("getState");
                                                    Object v = gs.invoke(ss);
                                                    if (v instanceof Integer) {
                                                        svc[0] = (Integer) v;
                                                    }
                                                } catch (Throwable ignored) {
                                                }
                                                try {
                                                    Method gv = ss.getClass().getMethod("getVoiceRegState");
                                                    Object v = gv.invoke(ss);
                                                    if (v instanceof Integer) {
                                                        vrs[0] = (Integer) v;
                                                    }
                                                } catch (Throwable ignored) {
                                                }
                                                try {
                                                    Method gd = ss.getClass().getMethod("getDataRegState");
                                                    Object v = gd.invoke(ss);
                                                    if (v instanceof Integer) {
                                                        drs[0] = (Integer) v;
                                                    }
                                                } catch (Throwable ignored) {
                                                }
                                                try {
                                                    Method gn = ss.getClass().getMethod("getNetworkType");
                                                    Object v = gn.invoke(ss);
                                                    if (v instanceof Integer) {
                                                        snt[0] = (Integer) v;
                                                    }
                                                } catch (Throwable ignored) {
                                                }
                                            }
                                        } finally {
                                            latch.countDown();
                                        }
                                    }

                                    @Override
                                    public void onSignalStrengthsChanged(SignalStrength ss) {
                                        try {
                                            if (ss != null) {
                                                sigma[0] = ss.getLevel();
                                                sigRaw[0] = String.valueOf(ss.toString());
                                                if (sigRaw[0].length() > 240) {
                                                    sigRaw[0] = sigRaw[0].substring(0, 240);
                                                }
                                            }
                                        } catch (Throwable ignored) {
                                        }
                                    }
                                };
                                pslRef[0] = psl;
                                tmRef.listen(psl, PhoneStateListener.LISTEN_SERVICE_STATE
                                        | PhoneStateListener.LISTEN_SIGNAL_STRENGTHS);
                            } catch (Throwable e) {
                                try {
                                    errors.put("phoneStateListener", safeError(e));
                                } catch (Exception ignored) {
                                }
                                latch.countDown();
                            }
                        }
                    });
                    latch.await(1200, TimeUnit.MILLISECONDS);
                    final PhoneStateListener pslDone = pslRef[0];
                    if (pslDone != null) {
                        mainHandler.post(new Runnable() {
                            @Override
                            public void run() {
                                try {
                                    tmRef.listen(pslDone, PhoneStateListener.LISTEN_NONE);
                                } catch (Throwable ignored) {
                                }
                            }
                        });
                    }
                } catch (Throwable e) {
                    errors.put("phoneStateListener", safeError(e));
                }
                if (svc[0] >= 0) {
                    o.put("serviceStateValue", TelephonyPolicy.serviceStateName(svc[0]));
                    o.put("serviceState", TelephonyPolicy.serviceStateName(svc[0]));
                } else {
                    o.put("serviceStateValue", JSONObject.NULL);
                    try {
                        Method m = tm.getClass().getMethod("getServiceState");
                        Object ss = m.invoke(tm);
                        o.put("serviceState", ss == null ? JSONObject.NULL : String.valueOf(ss));
                    } catch (NoSuchMethodException e) {
                        o.put("serviceState", JSONObject.NULL);
                        errors.put("serviceState", "method_not_available_on_api_" + Build.VERSION.SDK_INT);
                    } catch (Throwable e) {
                        o.put("serviceState", JSONObject.NULL);
                        errors.put("serviceState", safeError(e));
                    }
                }
                if (vrs[0] >= 0) {
                    o.put("voiceRegState", vrs[0]);
                    o.put("voiceRegStateName", TelephonyPolicy.serviceStateName(vrs[0]));
                } else {
                    o.put("voiceRegState", JSONObject.NULL);
                    if (!errors.has("voiceRegState")) {
                        errors.put("voiceRegState", "service_state_not_received_within_1200ms");
                    }
                }
                if (snt[0] >= 0) {
                    o.put("voiceNetworkType", snt[0]);
                    o.put("voiceNetworkTypeName", TelephonyPolicy.networkTypeName(snt[0]));
                } else {
                    o.put("voiceNetworkType", JSONObject.NULL);
                }
                o.put("dataRegState", drs[0] >= 0 ? drs[0] : JSONObject.NULL);
                o.put("dataRegStateName", drs[0] >= 0 ? TelephonyPolicy.serviceStateName(drs[0]) : JSONObject.NULL);
                o.put("signalLevel", sigma[0] >= 0 ? sigma[0] : JSONObject.NULL);
                o.put("signalRaw", sigRaw[0] == null ? "" : sigRaw[0]);
                try {
                    o.put("voiceNetworkTypeDirect", tm.getVoiceNetworkType());
                } catch (Throwable e) {
                    o.put("voiceNetworkTypeDirect", JSONObject.NULL);
                    errors.put("voiceNetworkTypeDirect", safeError(e));
                }
            } else {
                o.put("simState", JSONObject.NULL);
                o.put("operatorName", JSONObject.NULL);
                o.put("networkOperator", JSONObject.NULL);
                o.put("phoneType", JSONObject.NULL);
                o.put("dataState", JSONObject.NULL);
                o.put("currentCallState", JSONObject.NULL);
                o.put("callState", JSONObject.NULL);
                o.put("serviceState", JSONObject.NULL);
                o.put("voiceRegState", JSONObject.NULL);
                o.put("networkType", JSONObject.NULL);
            }

            JSONObject perms = new JSONObject();
            boolean callPerm = hasPermission(ctx, Manifest.permission.CALL_PHONE);
            perms.put("CALL_PHONE", callPerm);
            perms.put("READ_PHONE_STATE", hasPermission(ctx, Manifest.permission.READ_PHONE_STATE));
            perms.put("READ_PHONE_NUMBERS", hasPermission(ctx, "android.permission.READ_PHONE_NUMBERS"));
            perms.put("MODIFY_PHONE_STATE", hasPermission(ctx, "android.permission.MODIFY_PHONE_STATE"));
            perms.put("ANSWER_PHONE_CALLS", hasPermission(ctx, "android.permission.ANSWER_PHONE_CALLS"));
            o.put("permissions", perms);
            try {
                o.put("airplaneMode", Settings.Global.getInt(ctx.getContentResolver(),
                        Settings.Global.AIRPLANE_MODE_ON, -1));
                o.put("mobileDataSetting", Settings.Global.getInt(ctx.getContentResolver(),
                        "mobile_data", -1));
                o.put("wifiOnSetting", Settings.Global.getInt(ctx.getContentResolver(),
                        Settings.Global.WIFI_ON, -1));
            } catch (Throwable e) {
                errors.put("settingsGlobal", safeError(e));
            }
            try {
                if (tm != null) {
                    o.put("networkRoaming", tm.isNetworkRoaming());
                    Method de = tm.getClass().getMethod("isDataEnabled");
                    o.put("dataEnabled", Boolean.TRUE.equals(de.invoke(tm)));
                }
            } catch (Throwable e) {
                o.put("networkRoaming", JSONObject.NULL);
                o.put("dataEnabled", JSONObject.NULL);
                errors.put("dataEnabled", safeError(e));
            }
            try {
                if (tm != null) {
                    o.put("simCountryIso", tm.getSimCountryIso());
                    o.put("networkCountryIso", tm.getNetworkCountryIso());
                }
            } catch (Throwable e) {
                errors.put("countryIso", safeError(e));
            }
            try {
                String dd = "";
                if (telecom != null && Build.VERSION.SDK_INT >= 23) {
                    Method dm = telecom.getClass().getMethod("getDefaultDialerPackage");
                    Object v = dm.invoke(telecom);
                    dd = v == null ? "" : String.valueOf(v);
                }
                o.put("defaultDialer", dd);
                o.put("isDefaultDialer", ctx.getPackageName().equals(dd));
            } catch (Throwable e) {
                o.put("defaultDialer", JSONObject.NULL);
                errors.put("defaultDialer", safeError(e));
            }
            try {
                ApplicationInfo ai = ctx.getApplicationInfo();
                int flags = ai.flags;
                o.put("appFlags", flags);
                o.put("isSystemApp", (flags & ApplicationInfo.FLAG_SYSTEM) != 0);
                o.put("isUpdatedSystemApp", (flags & ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) != 0);
                o.put("isDebuggable", (flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
                int privateFlags = 0;
                try {
                    java.lang.reflect.Field pf = ApplicationInfo.class.getField("privateFlags");
                    pf.setAccessible(true);
                    privateFlags = pf.getInt(ai);
                } catch (Throwable ignored) {
                }
                o.put("privateFlags", privateFlags);
                o.put("isPrivilegedApp", (privateFlags & 8) != 0);
                o.put("pmGrantSelfFeasible", false);
                o.put("pmGrantNote",
                        "pm grant 需要 adb shell/root 或 GRANT_RUNTIME_PERMISSIONS 系统权限；本应用非系统/特权可自行提权，权限状态以上方 permissions 为准");
            } catch (Throwable e) {
                errors.put("appFlags", safeError(e));
            }
            try {
                o.put("hangupCapability", CallController.hangupCapabilityJson(ctx));
            } catch (Throwable e) {
                errors.put("hangupCapability", safeError(e));
            }
            try {
                o.put("callController", CallController.statusJson());
            } catch (Throwable e) {
                errors.put("callController", safeError(e));
            }

            JSONObject ir = new JSONObject();
            resolveIntent(pm, ir, Intent.ACTION_CALL, "ACTION_CALL", errors);
            resolveIntent(pm, ir, Intent.ACTION_DIAL, "ACTION_DIAL", errors);
            o.put("intentResolver", ir);

            boolean voiceBool = voiceCapable;
            String block = TelephonyPolicy.dialBlockReason(hasTelephony, voiceBool, callPerm, "10086");
            boolean outOfService = false;
            try {
                Object vv = o.opt("voiceRegState");
                if (vv instanceof Integer) {
                    int vri = (Integer) vv;
                    outOfService = vri == 1 || vri == 3;
                }
            } catch (Throwable ignored) {
            }
            o.put("voiceOutOfService", outOfService);
            o.put("callDialAvailable", block == null && !outOfService);
            o.put("callDialBlockReason", block != null ? block
                    : (outOfService ? "蜂窝语音未注册（当前无服务）" : ""));
            o.put("errors", errors);
        } catch (Throwable e) {
            try {
                o.put("ok", false);
                o.put("fatalError", safeError(e));
                o.put("errors", errors);
            } catch (Exception ignored) {
            }
        }
        return o;
    }

    /** Samples current voice/data registration state + signal level from PhoneStateListener. */
    public static JSONObject sampleRegistration(Context ctx, int timeoutMs) {
        JSONObject out = new JSONObject();
        try {
            TelephonyManager tm = (TelephonyManager) ctx.getSystemService(Context.TELEPHONY_SERVICE);
            if (tm == null) {
                out.put("ok", false);
                out.put("error", "no_telephony_manager");
                return out;
            }
            final int[] svc = {-1};
            final int[] vrs = {-1};
            final int[] drs = {-1};
            final int[] level = {-1};
            final CountDownLatch latch = new CountDownLatch(1);
            final Handler main = new Handler(Looper.getMainLooper());
            final PhoneStateListener[] ref = new PhoneStateListener[1];
            final TelephonyManager tmRef = tm;
            main.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        PhoneStateListener psl = new PhoneStateListener() {
                            @Override
                            public void onServiceStateChanged(ServiceState ss) {
                                try {
                                    if (ss != null) {
                                        try {
                                            Object v = ss.getClass().getMethod("getState").invoke(ss);
                                            if (v instanceof Integer) {
                                                svc[0] = (Integer) v;
                                            }
                                        } catch (Throwable ignored) {
                                        }
                                        try {
                                            Object v = ss.getClass().getMethod("getVoiceRegState").invoke(ss);
                                            if (v instanceof Integer) {
                                                vrs[0] = (Integer) v;
                                            }
                                        } catch (Throwable ignored) {
                                        }
                                        try {
                                            Object v = ss.getClass().getMethod("getDataRegState").invoke(ss);
                                            if (v instanceof Integer) {
                                                drs[0] = (Integer) v;
                                            }
                                        } catch (Throwable ignored) {
                                        }
                                    }
                                } finally {
                                    latch.countDown();
                                }
                            }

                            @Override
                            public void onSignalStrengthsChanged(SignalStrength ss) {
                                try {
                                    if (ss != null) {
                                        level[0] = ss.getLevel();
                                    }
                                } catch (Throwable ignored) {
                                }
                            }
                        };
                        ref[0] = psl;
                        tmRef.listen(psl, PhoneStateListener.LISTEN_SERVICE_STATE
                                | PhoneStateListener.LISTEN_SIGNAL_STRENGTHS);
                    } catch (Throwable e) {
                        try {
                            out.put("error", safeError(e));
                        } catch (Exception ignored) {
                        }
                        latch.countDown();
                    }
                }
            });
            latch.await(Math.max(300, timeoutMs), TimeUnit.MILLISECONDS);
            final PhoneStateListener done = ref[0];
            if (done != null) {
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            tmRef.listen(done, PhoneStateListener.LISTEN_NONE);
                        } catch (Throwable ignored) {
                        }
                    }
                });
            }
            out.put("ok", true);
            out.put("serviceState", svc[0]);
            out.put("voiceRegState", vrs[0]);
            out.put("dataRegState", drs[0]);
            out.put("signalLevel", level[0]);
            out.put("voiceRegStateName", vrs[0] >= 0
                    ? TelephonyPolicy.serviceStateName(vrs[0]) : "unknown");
        } catch (Throwable e) {
            try {
                out.put("ok", false);
                out.put("error", safeError(e));
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    /** Lightweight dial gate used by the HTTP dial endpoint and CallController. */
    public static JSONObject gateJson(Context ctx, String number) {
        JSONObject o = new JSONObject();
        try {
            boolean hasTelephony = false;
            boolean voiceCapable = false;
            try {
                hasTelephony = ctx.getPackageManager().hasSystemFeature(PackageManager.FEATURE_TELEPHONY)
                        && ctx.getSystemService(Context.TELEPHONY_SERVICE) != null;
            } catch (Throwable ignored) {
            }
            try {
                TelephonyManager tm = (TelephonyManager) ctx.getSystemService(Context.TELEPHONY_SERVICE);
                if (tm != null) {
                    voiceCapable = tm.isVoiceCapable();
                }
            } catch (Throwable e) {
                o.put("voiceError", safeError(e));
            }
            if (!voiceCapable) {
                try {
                    TelecomManager tc = (TelecomManager) ctx.getSystemService(Context.TELECOM_SERVICE);
                    if (tc != null) {
                        Method m = tc.getClass().getMethod("isVoiceCapable");
                        if (Boolean.TRUE.equals(m.invoke(tc))) {
                            voiceCapable = true;
                        }
                    }
                } catch (Throwable ignored) {
                }
            }
            boolean callPerm = hasPermission(ctx, Manifest.permission.CALL_PHONE);
            String num = number == null ? "" : number.trim();
            String code = TelephonyPolicy.isValidNumber(num) ? "ok" : "bad_number";
            String block = TelephonyPolicy.dialBlockReason(hasTelephony, voiceCapable, callPerm, num);
            if (block != null && "bad_number".equals(code)) {
                // keep bad_number for malformed input regardless of telephony availability
            } else if (block != null) {
                code = "telephony_unavailable";
            }
            if (block == null) {
                JSONObject reg = sampleRegistration(ctx, 900);
                int vrs = reg.optInt("voiceRegState", -1);
                o.put("voiceRegState", vrs);
                o.put("voiceRegStateName", reg.optString("voiceRegStateName", ""));
                o.put("serviceState", reg.optInt("serviceState", -1));
                o.put("dataRegState", reg.optInt("dataRegState", -1));
                o.put("signalLevel", reg.optInt("signalLevel", -1));
                if (vrs == 1 || vrs == 3) {
                    block = "蜂窝语音未注册（当前无服务）";
                    code = "voice_out_of_service";
                }
            }
            o.put("allowed", block == null);
            o.put("code", block == null ? "ok" : code);
            o.put("reason", block == null ? "" : block);
            o.put("hasTelephony", hasTelephony);
            o.put("voiceCapable", voiceCapable);
            o.put("callPermission", callPerm);
        } catch (Throwable e) {
            try {
                o.put("allowed", false);
                o.put("code", "telephony_unavailable");
                o.put("reason", "电话能力检查失败：" + safeError(e));
            } catch (Exception ignored) {
            }
        }
        return o;
    }

    /** Gated dial attempt: rejects with telephony_unavailable unless telephony+voice+CALL_PHONE all hold. */
    public static JSONObject dialJson(Context ctx, String number) {
        JSONObject o = new JSONObject();
        try {
            JSONObject status = statusJson(ctx);
            boolean hasTelephony = status.optBoolean("hasTelephony", false);
            boolean voiceCapable = status.optBoolean("voiceCapable", false);
            JSONObject perms = status.optJSONObject("permissions");
            boolean callPerm = perms != null && perms.optBoolean("CALL_PHONE", false);
            String num = number == null ? "" : number.trim();
            if (!TelephonyPolicy.isValidNumber(num)) {
                o.put("ok", false);
                o.put("code", "bad_number");
                o.put("message", "号码格式无效（仅支持数字、+、*、#、逗号或分号，长度3-24）");
                return o;
            }
            String block = TelephonyPolicy.dialBlockReason(hasTelephony, voiceCapable, callPerm, num);
            if (block != null) {
                o.put("ok", false);
                o.put("code", "telephony_unavailable");
                o.put("message", block);
                o.put("hasTelephony", hasTelephony);
                o.put("voiceCapable", voiceCapable);
                o.put("callPermission", callPerm);
                return o;
            }
            Uri uri = Uri.fromParts("tel", num, null);
            TelecomManager telecom = (TelecomManager) ctx.getSystemService(Context.TELECOM_SERVICE);
            if (telecom != null) {
                telecom.placeCall(uri, new Bundle());
                o.put("ok", true);
                o.put("code", "dialing");
                o.put("method", "TelecomManager.placeCall");
                o.put("number", num);
                return o;
            }
            Intent i = new Intent(Intent.ACTION_CALL, uri);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            o.put("ok", true);
            o.put("code", "dialing");
            o.put("method", "ACTION_CALL");
            o.put("number", num);
        } catch (SecurityException e) {
            try {
                o.put("ok", false);
                o.put("code", "permission_denied");
                o.put("message", "拨号权限被拒绝：" + safeError(e));
            } catch (Exception ignored) {
            }
        } catch (Throwable e) {
            try {
                o.put("ok", false);
                o.put("code", "dial_failed");
                o.put("message", "发起拨号失败：" + safeError(e));
            } catch (Exception ignored) {
            }
        }
        return o;
    }
}
