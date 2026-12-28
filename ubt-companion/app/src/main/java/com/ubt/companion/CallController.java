package com.ubt.companion;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;
import android.telecom.TelecomManager;
import android.telephony.PhoneStateListener;
import android.telephony.TelephonyManager;
import android.util.Log;

import com.ubt.companion.job.CallPolicy;
import com.ubt.companion.job.TelephonyPolicy;

import org.json.JSONObject;

import java.io.File;
import java.lang.reflect.Method;

/** Native call controller: dial route, call-state monitor, speaker routing, hangup (0.9.157). */
public final class CallController {
    private static final String TAG = "UbCall";

    public interface Listener {
        void onCallEnded(String label, String number, boolean wasConnected);
    }

    private static Context appCtx;
    private static TelephonyManager tm;
    private static TelecomManager telecom;
    private static AudioManager audio;
    private static PhoneStateListener stateListener;
    private static volatile Listener listener;

    private static volatile boolean active;
    private static volatile boolean dialing;
    private static volatile boolean everOffhook;
    private static volatile boolean endNotified;
    private static volatile boolean audioRouted;
    private static volatile int callState = TelephonyManager.CALL_STATE_IDLE;
    private static volatile String callNumber = "";
    private static volatile String callLabel = "";
    private static volatile long startedAt = 0;
    private static volatile long endedAt = 0;
    private static volatile String lastError = "";
    private static volatile String lastCallMethod = "";
    private static volatile String lastHangupMethod = "";
    private static volatile String callId = "";
    private static volatile int prevAudioMode = -1;
    private static volatile boolean prevSpeakerOn = false;
    private static volatile long callGeneration = 0;

    private CallController() {
    }

    private static boolean hasPermission(Context ctx, String perm) {
        try {
            return ctx.checkPermission(perm, android.os.Process.myPid(),
                    android.os.Process.myUid()) == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable e) {
            return false;
        }
    }

    private static String safeError(Throwable e) {
        if (e == null) {
            return "unknown";
        }
        Throwable c = e.getCause() == null ? e : e.getCause();
        return c.getClass().getSimpleName() + ": " + String.valueOf(c.getMessage());
    }

    public static synchronized void init(Context ctx, Listener l) {
        if (ctx != null) {
            appCtx = ctx.getApplicationContext();
        }
        if (l != null) {
            listener = l;
        }
        if (appCtx == null) {
            return;
        }
        try {
            if (audio == null) {
                audio = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
            }
            if (tm == null) {
                tm = (TelephonyManager) appCtx.getSystemService(Context.TELEPHONY_SERVICE);
            }
            if (telecom == null) {
                telecom = (TelecomManager) appCtx.getSystemService(Context.TELECOM_SERVICE);
            }
            if (tm != null && stateListener == null) {
                final Runnable reg = new Runnable() {
                    @Override
                    public void run() {
                        try {
                            if (stateListener != null) {
                                return;
                            }
                            stateListener = new PhoneStateListener() {
                                @Override
                                public void onCallStateChanged(int state, String phoneNumber) {
                                    handleCallState(state);
                                }
                            };
                            tm.listen(stateListener, PhoneStateListener.LISTEN_CALL_STATE);
                            callState = currentCallState();
                            Log.i(TAG, "call listener registered state=" + callState);
                        } catch (Throwable e) {
                            lastError = safeError(e);
                            Log.w(TAG, "listener reg: " + lastError);
                        }
                    }
                };
                if (Looper.myLooper() == Looper.getMainLooper()) {
                    reg.run();
                } else {
                    new android.os.Handler(Looper.getMainLooper()).post(reg);
                }
            }
        } catch (Throwable e) {
            lastError = safeError(e);
            Log.w(TAG, "init: " + lastError);
        }
    }

    private static int currentCallState() {
        try {
            if (tm != null) {
                callState = tm.getCallState();
            }
        } catch (Throwable e) {
            lastError = safeError(e);
        }
        return callState;
    }

    private static void reportEvent(String event, String code, String detail) {
        try {
            JSONObject o = new JSONObject();
            if (callId != null && !callId.isEmpty()) {
                o.put("callId", callId);
                o.put("call_id", callId);
            }
            o.put("number", callNumber == null ? "" : callNumber);
            o.put("label", callLabel == null ? "" : callLabel);
            o.put("name", callLabel == null ? "" : callLabel);
            o.put("call_state", TelephonyPolicy.callStateName(callState));
            if (code != null && !code.isEmpty()) {
                o.put("code", code);
            }
            if (detail != null && !detail.isEmpty()) {
                o.put("detail", detail);
            }
            CallGateway.reportAsync(appCtx, event, o);
        } catch (Throwable ignored) {
        }
    }

    private static synchronized void handleCallState(int state) {
        callState = state;
        if (state == TelephonyManager.CALL_STATE_OFFHOOK
                || state == TelephonyManager.CALL_STATE_RINGING) {
            if (!dialing && !active && endedAt > 0
                    && System.currentTimeMillis() - endedAt < 3000) {
                Log.i(TAG, "stale offhook ignored after end");
                return;
            }
            dialing = false;
            active = true;
            everOffhook = true;
            applyCallRoute();
            Log.i(TAG, "call state=" + TelephonyPolicy.callStateName(state));
            reportEvent(state == TelephonyManager.CALL_STATE_RINGING ? "ringing" : "connected",
                    null, null);
        } else if (state == TelephonyManager.CALL_STATE_IDLE) {
            if (dialing && !everOffhook) {
                Log.i(TAG, "stale idle ignored while dialing");
                return;
            }
            boolean was = active || dialing;
            boolean connected = everOffhook;
            dialing = false;
            active = false;
            restoreCallRoute();
            endedAt = System.currentTimeMillis();
            Log.i(TAG, "call idle was=" + was + " connected=" + connected);
            if (was) {
                notifyEndOnce(connected);
            }
        }
    }

    private static synchronized void notifyEndOnce(boolean connected) {
        if (endNotified) {
            return;
        }
        endNotified = true;
        everOffhook = false;
        try {
            JSONObject ev = new JSONObject();
            ev.put("callId", callId);
            ev.put("call_id", callId);
            ev.put("number", callNumber == null ? "" : callNumber);
            ev.put("label", callLabel == null ? "" : callLabel);
            ev.put("name", callLabel == null ? "" : callLabel);
            ev.put("connected", connected);
            ev.put("durationMs", startedAt > 0 && endedAt >= startedAt ? endedAt - startedAt : 0);
            ev.put("durationSec", startedAt > 0 && endedAt >= startedAt
                    ? Math.max(0, (endedAt - startedAt) / 1000) : 0);
            ev.put("startedAt", startedAt);
            ev.put("endedAt", endedAt);
            ev.put("method", lastCallMethod == null ? "" : lastCallMethod);
            ev.put("lastError", lastError == null ? "" : lastError);
            CallGateway.reportAsync(appCtx, "ended", ev);
        } catch (Throwable ignored) {
        }
        Listener l = listener;
        if (l != null) {
            try {
                l.onCallEnded(callLabel, callNumber, connected);
            } catch (Throwable e) {
                Log.w(TAG, "listener end: " + safeError(e));
            }
        }
    }

    private static void applyCallRoute() {
        try {
            if (audio == null || audioRouted) {
                return;
            }
            prevAudioMode = audio.getMode();
            prevSpeakerOn = audio.isSpeakerphoneOn();
            audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
            audio.setSpeakerphoneOn(true);
            audioRouted = true;
            Log.i(TAG, "call audio route mode=IN_COMMUNICATION speaker=true prevMode="
                    + prevAudioMode + " prevSpeaker=" + prevSpeakerOn);
        } catch (Throwable e) {
            lastError = "audio_route:" + safeError(e);
            Log.w(TAG, lastError);
        }
    }

    private static void restoreCallRoute() {
        try {
            if (audio == null || !audioRouted) {
                return;
            }
            int restoreMode = prevAudioMode >= 0 ? prevAudioMode : AudioManager.MODE_NORMAL;
            if (restoreMode == AudioManager.MODE_IN_CALL
                    || restoreMode == AudioManager.MODE_IN_COMMUNICATION) {
                restoreMode = AudioManager.MODE_NORMAL;
            }
            audio.setMode(restoreMode);
            audio.setSpeakerphoneOn(prevSpeakerOn);
            audioRouted = false;
            Log.i(TAG, "call audio route restored");
        } catch (Throwable e) {
            lastError = "audio_restore:" + safeError(e);
            Log.w(TAG, lastError);
        }
    }

    public static boolean isActive() {
        return active || dialing || currentCallState() != TelephonyManager.CALL_STATE_IDLE;
    }

    public static JSONObject dial(Context ctx, String number, String label) {
        JSONObject o = new JSONObject();
        try {
            init(ctx, null);
            String num = CallPolicy.normalizeNumber(number);
            if (!TelephonyPolicy.isValidNumber(num)) {
                o.put("ok", false);
                o.put("code", "bad_number");
                o.put("message", CallPolicy.failureSpeech("bad_number", null));
                return o;
            }
            JSONObject gate = TelephonyProbe.gateJson(ctx, num);
            if (!gate.optBoolean("allowed", false)) {
                o.put("ok", false);
                o.put("code", gate.optString("code", "telephony_unavailable"));
                o.put("message", gate.optString("reason",
                        CallPolicy.failureSpeech(gate.optString("code", ""), null)));
                o.put("hasTelephony", gate.optBoolean("hasTelephony", false));
                o.put("voiceCapable", gate.optBoolean("voiceCapable", false));
                o.put("callPermission", gate.optBoolean("callPermission", false));
                return o;
            }
            int st = currentCallState();
            if (active || dialing || st != TelephonyManager.CALL_STATE_IDLE) {
                o.put("ok", false);
                o.put("code", "call_in_progress");
                o.put("message", CallPolicy.failureSpeech("call_in_progress", null));
                return o;
            }
            String lbl = label == null || label.trim().isEmpty() ? num : label.trim();
            long gen;
            synchronized (CallController.class) {
                gen = ++callGeneration;
                dialing = true;
                active = true;
                everOffhook = false;
                endNotified = false;
                callNumber = num;
                callLabel = lbl;
                startedAt = System.currentTimeMillis();
                callId = "call_" + startedAt + "_" + (int) (Math.random() * 9000 + 1000);
                endedAt = 0;
                lastError = "";
            }
            applyCallRoute();
            String method;
            try {
                Uri uri = Uri.fromParts("tel", num, null);
                TelecomManager t = telecom != null ? telecom
                        : (TelecomManager) ctx.getSystemService(Context.TELECOM_SERVICE);
                if (t != null) {
                    t.placeCall(uri, new Bundle());
                    method = "TelecomManager.placeCall";
                } else {
                    Intent i = new Intent(Intent.ACTION_CALL, uri);
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(i);
                    method = "ACTION_CALL";
                }
                lastCallMethod = method;
            } catch (SecurityException e) {
                failDial("permission_denied", e);
                o.put("ok", false);
                o.put("code", "permission_denied");
                o.put("message", CallPolicy.failureSpeech("permission_denied", null));
                return o;
            } catch (Throwable e) {
                failDial("dial_failed", e);
                o.put("ok", false);
                o.put("code", "dial_failed");
                o.put("message", CallPolicy.failureSpeech("dial_failed", null));
                return o;
            }
            o.put("ok", true);
            o.put("code", "dialing");
            o.put("method", method);
            o.put("number", num);
            o.put("label", lbl);
            o.put("call_id", callId);
            reportEvent("dialing", null, method);
            watchCallStart(gen);
            return o;
        } catch (Throwable e) {
            lastError = safeError(e);
            try {
                o.put("ok", false);
                o.put("code", "dial_failed");
                o.put("message", CallPolicy.failureSpeech("dial_failed", null));
            } catch (Exception ignored) {
            }
            return o;
        }
    }

    private static synchronized void failDial(String code, Throwable e) {
        lastError = code + ":" + safeError(e);
        Log.w(TAG, "dial failed " + lastError);
        dialing = false;
        active = false;
        restoreCallRoute();
        reportEvent("failed", code, safeError(e));
    }

    private static void watchCallStart(final long gen) {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    Thread.sleep(9000);
                } catch (InterruptedException ignored) {
                    return;
                }
                synchronized (CallController.class) {
                    if (gen != callGeneration || !active) {
                        return;
                    }
                    int st = currentCallState();
                    if (st == TelephonyManager.CALL_STATE_IDLE) {
                        active = false;
                        dialing = false;
                        restoreCallRoute();
                        lastError = "call_not_started";
                        Log.w(TAG, "call did not leave IDLE within 9s");
                        notifyEndOnce(false);
                    }
                }
            }
        }, "call-start-watch");
        t.setDaemon(true);
        t.start();
    }

    public static JSONObject hangup(Context ctx) {
        JSONObject o = new JSONObject();
        try {
            init(ctx, null);
            int st = currentCallState();
            if (!active && !dialing && st == TelephonyManager.CALL_STATE_IDLE) {
                o.put("ok", false);
                o.put("code", "no_active_call");
                o.put("message", CallPolicy.noActiveCallText());
                return o;
            }
            boolean invoked = false;
            boolean accessArmed = false;
            long armAt = System.currentTimeMillis();
            try {
                InstallHelperService.armCallHangup(6000);
                accessArmed = true;
            } catch (Throwable ignored) {
            }
            String used = "";
            String err = "";
            try {
                TelecomManager t = telecom != null ? telecom
                        : (TelecomManager) ctx.getSystemService(Context.TELECOM_SERVICE);
                if (t != null) {
                    Method m = t.getClass().getMethod("endCall");
                    m.invoke(t);
                    invoked = true;
                    used = "TelecomManager.endCall";
                }
            } catch (Throwable e) {
                err = safeError(e);
            }
            if (!invoked) {
                try {
                    Class<?> sm = Class.forName("android.os.ServiceManager");
                    Method get = sm.getMethod("getService", String.class);
                    IBinder binder = (IBinder) get.invoke(null, "phone");
                    if (binder != null) {
                        Class<?> stub = Class.forName("com.android.internal.telephony.ITelephony$Stub");
                        Object tp = stub.getMethod("asInterface", IBinder.class).invoke(null, binder);
                        Method end = tp.getClass().getMethod("endCall");
                        end.invoke(tp);
                        invoked = true;
                        used = "ITelephony.endCall";
                    } else {
                        err = "phone_binder_null";
                    }
                } catch (Throwable e) {
                    err = safeError(e);
                }
            }
            if (!invoked) {
                boolean inputTried = false;
                try {
                    if (new File("/system/bin/input").exists()) {
                        inputTried = true;
                        Process p = Runtime.getRuntime().exec(new String[]{"/system/bin/input", "keyevent", "6"});
                        int rc = p.waitFor();
                        if (rc == 0) {
                            invoked = true;
                            used = "input keyevent 6";
                        } else {
                            err = "input_rc_" + rc;
                        }
                    } else {
                        err = "input_binary_missing";
                    }
                } catch (Throwable e) {
                    err = safeError(e);
                }
                if (!invoked) {
                    if (accessArmed) {
                        used = "accessibility";
                        invoked = true;
                    } else {
                        lastError = "hangup_failed:" + err;
                        Log.w(TAG, "hangup failed " + lastError);
                        o.put("ok", false);
                        o.put("code", "hangup_failed");
                        o.put("message", CallPolicy.failureSpeech("hangup_failed", null));
                        o.put("detail", err);
                        return o;
                    }
                }
            }
            lastHangupMethod = used;
            boolean clicked = false;
            boolean sawNonIdle = st != TelephonyManager.CALL_STATE_IDLE;
            long end = System.currentTimeMillis() + 3800;
            while (System.currentTimeMillis() < end) {
                int cur = currentCallState();
                if (cur != TelephonyManager.CALL_STATE_IDLE) {
                    sawNonIdle = true;
                }
                if (InstallHelperService.lastCallHangupClickAt() >= armAt) {
                    clicked = true;
                    long extra = System.currentTimeMillis() + 700;
                    while (System.currentTimeMillis() < extra
                            && currentCallState() != TelephonyManager.CALL_STATE_IDLE) {
                        try {
                            Thread.sleep(80);
                        } catch (InterruptedException e) {
                            break;
                        }
                    }
                    break;
                }
                if (sawNonIdle && cur == TelephonyManager.CALL_STATE_IDLE) {
                    break;
                }
                if (System.currentTimeMillis() - armAt < 3500) {
                    try {
                        Thread.sleep(120);
                    } catch (InterruptedException e) {
                        break;
                    }
                } else {
                    break;
                }
            }
            clicked = clicked || InstallHelperService.lastCallHangupClickAt() >= armAt;
            int endState = currentCallState();
            boolean systemHung = invoked && !"accessibility".equals(used) && !used.startsWith("input")
                    && endState == TelephonyManager.CALL_STATE_IDLE;
            if (clicked || (sawNonIdle && endState == TelephonyManager.CALL_STATE_IDLE) || systemHung) {
                boolean connected = everOffhook;
                InstallHelperService.cancelCallHangup();
                synchronized (CallController.class) {
                    active = false;
                    dialing = false;
                    restoreCallRoute();
                    endedAt = System.currentTimeMillis();
                    lastError = "";
                }
                notifyEndOnce(connected);
                o.put("ok", true);
                o.put("code", "hung_up");
                o.put("method", clicked ? "accessibility" : used);
                o.put("message", CallPolicy.hungUpText());
                return o;
            }
            if ("accessibility".equals(used)) {
                lastError = "hangup_failed:accessibility_no_effect";
            } else {
                lastError = "hangup_failed:state_" + TelephonyPolicy.callStateName(endState);
            }
            Log.w(TAG, "hangup not confirmed " + lastError);
            reportEvent("failed", "hangup_failed", lastError);
            o.put("ok", false);
            o.put("code", "hangup_failed");
            o.put("message", CallPolicy.failureSpeech("hangup_failed", null));
            o.put("detail", err);
            return o;
        } catch (Throwable e) {
            lastError = "hangup_failed:" + safeError(e);
            try {
                o.put("ok", false);
                o.put("code", "hangup_failed");
                o.put("message", CallPolicy.failureSpeech("hangup_failed", null));
            } catch (Exception ignored) {
            }
            return o;
        }
    }

    public static JSONObject statusJson() {
        JSONObject o = new JSONObject();
        try {
            int st = currentCallState();
            o.put("ok", true);
            o.put("active", active);
            o.put("dialing", dialing);
            o.put("callId", callId);
            o.put("callState", st);
            o.put("callStateName", TelephonyPolicy.callStateName(st));
            o.put("callNumber", callNumber);
            o.put("callLabel", callLabel);
            o.put("startedAt", startedAt);
            o.put("endedAt", endedAt);
            o.put("elapsedMs", startedAt > 0 && (active || dialing || st != 0)
                    ? System.currentTimeMillis() - startedAt : 0);
            o.put("audioRouted", audioRouted);
            o.put("audioMode", prevAudioMode >= 0 ? prevAudioMode : -1);
            o.put("speakerphoneOn", audio != null && audio.isSpeakerphoneOn());
            o.put("lastCallMethod", lastCallMethod);
            o.put("lastHangupMethod", lastHangupMethod);
            o.put("lastError", lastError);
        } catch (Throwable e) {
            try {
                o.put("ok", false);
                o.put("error", safeError(e));
            } catch (Exception ignored) {
            }
        }
        return o;
    }

    public static JSONObject hangupCapabilityJson(Context ctx) {
        JSONObject o = new JSONObject();
        try {
            boolean endCallMethod = false;
            try {
                TelecomManager.class.getMethod("endCall");
                endCallMethod = true;
            } catch (Throwable ignored) {
            }
            boolean itel = false;
            try {
                Class.forName("com.android.internal.telephony.ITelephony");
                itel = true;
            } catch (Throwable ignored) {
            }
            boolean input = new File("/system/bin/input").exists();
            boolean modifyPerm = hasPermission(ctx, Manifest.permission.MODIFY_PHONE_STATE);
            boolean answerPerm = hasPermission(ctx, "android.permission.ANSWER_PHONE_CALLS");
            o.put("telecomEndCallMethod", endCallMethod);
            o.put("itelephonyClassAvailable", itel);
            o.put("inputBinaryExists", input);
            o.put("MODIFY_PHONE_STATE", modifyPerm);
            o.put("ANSWER_PHONE_CALLS", answerPerm);
            o.put("canAttemptHangup", endCallMethod || itel || input);
        } catch (Throwable e) {
            try {
                o.put("error", safeError(e));
            } catch (Exception ignored) {
            }
        }
        return o;
    }
}
