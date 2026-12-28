package com.ubt.companion;

import android.content.Context;

import org.json.JSONObject;

/** Unified call state facade for human / emergency_ai routes (0.9.164). */
public final class CallManager {
    private static final Object LOCK = new Object();
    private static volatile String mode = "idle";
    private static volatile String route = "";
    private static volatile boolean active = false;
    private static volatile String callId = "";
    private static volatile String number = "";
    private static volatile String label = "";
    private static volatile String trigger = "";
    private static volatile long startedAt = 0;
    private static volatile long endedAt = 0;
    private static volatile boolean aiSpoken = false;
    private static volatile String summary = "";
    private static volatile String lastEvent = "";
    private static volatile String lastError = "";

    private CallManager() {
    }

    public static void noteStart(String callMode, String callRoute, String cid, String num,
                                 String lbl, String trig) {
        synchronized (LOCK) {
            mode = callMode == null || callMode.isEmpty() ? "human" : callMode;
            route = callRoute == null ? "" : callRoute;
            active = true;
            callId = cid == null ? "" : cid;
            number = num == null ? "" : num;
            label = lbl == null ? "" : lbl;
            trigger = trig == null ? "" : trig;
            startedAt = System.currentTimeMillis();
            endedAt = 0;
            aiSpoken = false;
            summary = "";
            lastError = "";
        }
    }

    public static void noteCountdown(String trig, String cid, String num, String lbl) {
        synchronized (LOCK) {
            mode = "emergency_ai";
            route = "";
            active = true;
            callId = cid == null ? "" : cid;
            number = num == null ? "" : num;
            label = lbl == null ? "" : lbl;
            trigger = trig == null ? "" : trig;
            startedAt = System.currentTimeMillis();
            endedAt = 0;
            aiSpoken = false;
            summary = "";
            lastError = "";
        }
    }

    public static void noteBridgeConnected(String cid) {
        synchronized (LOCK) {
            active = true;
            if (cid != null && !cid.isEmpty()) {
                callId = cid;
            }
            if (startedAt <= 0) {
                startedAt = System.currentTimeMillis();
            }
        }
    }

    public static void noteAiSpoken(boolean spoken, String sum) {
        synchronized (LOCK) {
            aiSpoken = spoken;
            if (sum != null && !sum.isEmpty()) {
                summary = sum;
            }
        }
    }

    public static void noteLastEvent(String ev) {
        synchronized (LOCK) {
            lastEvent = ev == null ? "" : ev;
        }
    }

    public static void noteEnded(String reason) {
        synchronized (LOCK) {
            active = false;
            endedAt = System.currentTimeMillis();
            if (reason != null && !reason.isEmpty()) {
                summary = reason;
            }
        }
    }

    public static void noteError(String err) {
        synchronized (LOCK) {
            lastError = err == null ? "" : err;
        }
    }

    public static boolean isActive() {
        return active || CallAudioBridge.isActive() || CallController.isActive();
    }

    public static JSONObject hangup(Context ctx) {
        JSONObject o;
        if (EmergencyManager.isActive()) {
            return EmergencyManager.hangup(ctx);
        }
        if (CallAudioBridge.isActive()) {
            o = CallAudioBridge.stop(ctx, "hangup");
            if (o.optBoolean("ok", false)) {
                noteEnded("hung_up");
            }
            return o;
        }
        o = CallController.hangup(ctx);
        if (o.optBoolean("ok", false)) {
            noteEnded("hung_up");
        }
        return o;
    }

    public static JSONObject statusJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", true);
            o.put("mode", mode);
            o.put("route", route);
            o.put("active", active || CallAudioBridge.isActive() || CallController.isActive());
            o.put("callId", callId);
            o.put("number", number);
            o.put("label", label);
            o.put("trigger", trigger);
            o.put("startedAt", startedAt);
            o.put("endedAt", endedAt);
            o.put("aiSpoken", aiSpoken);
            o.put("summary", summary);
            o.put("lastEvent", lastEvent);
            o.put("lastError", lastError);
            o.put("routeNote", CallRoutePolicy_routeNote(route));
        } catch (Exception ignored) {
        }
        return o;
    }

    private static String CallRoutePolicy_routeNote(String r) {
        return com.ubt.companion.job.CallRoutePolicy.routeNote(r == null ? "" : r);
    }
}
