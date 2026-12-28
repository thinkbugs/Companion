package com.ubt.companion;

import android.content.Context;
import android.util.Log;

import com.ubt.companion.job.CallPolicy;
import com.ubt.companion.job.CallRoutePolicy;
import com.ubt.companion.job.EmergencyPolicy;
import com.ubt.companion.job.EmergencyStateMachine;
import com.ubt.companion.job.TelephonyPolicy;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/** Emergency auto-call orchestrator: voice/fall/API trigger, countdown, cancel, escalation, AI script (0.9.164). */
public final class EmergencyManager {
    private static final String TAG = "UbEmergency";
    private static volatile EmergencyManager instance;
    private static final Object LOCK = new Object();

    private final Context ctx;
    private EmergencyStateMachine sm;
    private volatile boolean active;
    private volatile String trigger = "";
    private volatile String lastEvent = "";
    private volatile long lastEventAt = 0;
    private volatile String lastCue = "";
    private volatile String summary = "";
    private volatile String transcript = "";
    private volatile boolean aiSpoken = false;
    private volatile long endedAt = 0;
    private volatile int countdownSec = 10;
    private volatile int callTimeoutSec = 20;
    private volatile String currentRoute = "";
    private volatile String currentCallId = "";
    private volatile EmergencyPolicy.Contact activeContact;
    private volatile boolean bridgeEnded = false;
    private volatile String bridgeEndReason = "";
    private final Object bridgeLock = new Object();
    private final AtomicBoolean uplinkBusy = new AtomicBoolean(false);
    private Thread worker;
    private volatile String lastScript = "";

    private EmergencyManager(Context ctx) {
        this.ctx = ctx.getApplicationContext();
    }

    public static void init(Context ctx) {
        if (ctx == null) {
            return;
        }
        synchronized (LOCK) {
            if (instance == null) {
                instance = new EmergencyManager(ctx);
            } else {
                // keep latest application context
            }
        }
    }

    public static EmergencyManager get() {
        return instance;
    }

    public static boolean isActive() {
        EmergencyManager m = instance;
        if (m == null) {
            return false;
        }
        synchronized (LOCK) {
            return m.active || (m.sm != null && m.sm.isActive());
        }
    }

    public static boolean isCountdown() {
        EmergencyManager m = instance;
        if (m == null) {
            return false;
        }
        synchronized (LOCK) {
            return m.active && m.sm != null && m.sm.isCountdown();
        }
    }

    public static void onFallDetected() {
        final EmergencyManager m = instance;
        if (m == null) {
            return;
        }
        if (!Config.emergencyConfig(m.ctx).optBoolean("enabled", false)) {
            return;
        }
        if (isActive()) {
            return;
        }
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    trigger("fall", new JSONObject().put("detail", "posture_fall"));
                } catch (Exception ignored) {
                }
            }
        }, "emergency-fall").start();
    }

    public static JSONObject trigger(String trig, JSONObject detail) {
        EmergencyManager m = instance;
        if (m == null) {
            JSONObject o = new JSONObject();
            try {
                o.put("ok", false);
                o.put("code", "emergency_off");
                o.put("message", "紧急呼叫服务未启动");
            } catch (Exception ignored) {
            }
            return o;
        }
        return m.startTrigger(trig, detail);
    }

    public static JSONObject cancel(String source) {
        EmergencyManager m = instance;
        if (m == null) {
            JSONObject o = new JSONObject();
            try {
                o.put("ok", false);
                o.put("code", "no_emergency");
            } catch (Exception ignored) {
            }
            return o;
        }
        return m.cancelCall(source);
    }

    public static JSONObject hangup(Context ctx2) {
        EmergencyManager m = instance;
        if (m == null) {
            JSONObject o = new JSONObject();
            try {
                o.put("ok", false);
                o.put("code", "no_emergency");
            } catch (Exception ignored) {
            }
            return o;
        }
        return m.hangupEmergency();
    }

    public static JSONObject refreshRemoteContacts() {
        EmergencyManager m = instance;
        JSONObject out = new JSONObject();
        if (m == null) {
            try {
                out.put("ok", false);
                out.put("code", "emergency_off");
            } catch (Exception ignored) {
            }
            return out;
        }
        JSONObject r = CallGateway.fetchEmergencyContacts(m.ctx);
        try {
            if (r.optBoolean("ok", false) && r.optJSONArray("contacts") != null
                    && r.optJSONArray("contacts").length() > 0) {
                JSONObject cfg = Config.emergencyConfig(m.ctx);
                cfg.put("contacts", r.optJSONArray("contacts"));
                Config.setEmergencyConfig(m.ctx, cfg);
                out.put("ok", true);
                out.put("count", r.optJSONArray("contacts").length());
                out.put("source", "backend");
                return out;
            }
            out.put("ok", false);
            out.put("code", r.optString("code", "remote_empty"));
            out.put("http", r.optInt("http", 0));
            if (r.optJSONArray("contacts") != null) {
                out.put("count", r.optJSONArray("contacts").length());
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    private String normalizeTrigger(String t) {
        String s = t == null ? "" : t.trim().toLowerCase();
        if ("voice".equals(s) || "fall".equals(s) || "button".equals(s)
                || "admin".equals(s) || "test".equals(s)) {
            return s;
        }
        return "test";
    }

    private List<EmergencyPolicy.Contact> parseContacts(JSONArray arr, boolean explicit120, boolean allow120) {
        List<EmergencyPolicy.Contact> list = new ArrayList<EmergencyPolicy.Contact>();
        if (explicit120) {
            list.add(new EmergencyPolicy.Contact("120急救", "120", 0, "emergency"));
        }
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) {
                    continue;
                }
                String num = CallPolicy.normalizeNumber(o.optString("number",
                        o.optString("phone", "")));
                if (!TelephonyPolicy.isValidNumber(num)) {
                    continue;
                }
                String name = o.optString("name", o.optString("label", num)).trim();
                if (name.isEmpty()) {
                    name = num;
                }
                int pr = o.optInt("priority", i + 1);
                String rel = o.optString("relation", o.optString("tag", ""));
                list.add(new EmergencyPolicy.Contact(name, num, pr, rel));
            }
        }
        if (allow120 && !explicit120) {
            boolean has120 = false;
            for (EmergencyPolicy.Contact c : list) {
                if ("120".equals(c.number)) {
                    has120 = true;
                    break;
                }
            }
            if (!has120) {
                list.add(new EmergencyPolicy.Contact("120急救", "120", 999, "emergency"));
            }
        }
        return EmergencyPolicy.sortByPriority(list);
    }

    private String buildScript(EmergencyPolicy.Contact contact) {
        JSONObject cfg = Config.emergencyConfig(ctx);
        JSONObject script = cfg.optJSONObject("script");
        String title = script == null ? "紧急求助" : script.optString("title", "紧急求助").trim();
        String body = script == null ? "" : script.optString("body", "").trim();
        String name = contact == null ? "" : (contact.name == null ? "" : contact.name);
        return EmergencyPolicy.renderScript(title, body, name, "云班长");
    }

    private void speakCue(String text, boolean force) {
        if (text == null || text.trim().isEmpty()) {
            return;
        }
        lastCue = text;
        CloudAgent.captionExternal("紧急：" + text);
        if (force) {
            CloudAgent.sayForce(text);
        } else {
            CloudAgent.sayNow(text);
        }
    }

    private void reportEmergency(String event, EmergencyPolicy.Contact contact, String message,
                                 String detail) {
        lastEvent = event;
        lastEventAt = System.currentTimeMillis();
        CallManager.noteLastEvent(event);
        JSONObject body = new JSONObject();
        try {
            body.put("event", event);
            body.put("trigger", trigger);
            body.put("mode", "ai");
            body.put("aiSpoken", aiSpoken);
            if (summary != null && !summary.isEmpty()) {
                body.put("summary", summary);
            }
            if (currentCallId != null && !currentCallId.isEmpty()) {
                body.put("callId", currentCallId);
            }
            if (contact != null) {
                JSONObject c = new JSONObject();
                c.put("name", contact.name);
                c.put("number", contact.number);
                c.put("priority", contact.priority);
                body.put("contact", c);
            }
            if (message != null && !message.trim().isEmpty()) {
                body.put("message", message);
            }
            if (detail != null && !detail.trim().isEmpty()) {
                body.put("detail", detail);
            }
        } catch (Exception ignored) {
        }
        EmergencyReporter.reportAsync(ctx, event, body);
    }

    private void reportCallEvent(String event, String callId, EmergencyPolicy.Contact contact,
                                 String route, boolean spoken, String sum) {
        JSONObject b = new JSONObject();
        try {
            if (callId != null && !callId.isEmpty()) {
                b.put("callId", callId);
                b.put("call_id", callId);
            }
            if (contact != null) {
                b.put("number", contact.number);
                b.put("name", contact.name);
                b.put("label", contact.name);
                b.put("priority", contact.priority);
            }
            b.put("mode", "ai");
            b.put("trigger", trigger);
            b.put("emergency", true);
            b.put("aiSpoken", spoken);
            b.put("summary", sum == null ? "" : sum);
            b.put("route", route == null ? "" : route);
            if (transcript != null && !transcript.isEmpty()) {
                b.put("transcript", transcript);
            }
        } catch (Exception ignored) {
        }
        CallGateway.reportAsync(ctx, event, b);
    }

    private JSONObject startTrigger(String trigRaw, JSONObject detail) {
        JSONObject out = new JSONObject();
        String trig = normalizeTrigger(trigRaw);
        JSONObject cfg = Config.emergencyConfig(ctx);
        boolean enabled = cfg.optBoolean("enabled", false);
        boolean allow120 = cfg.optBoolean("allow120", false);
        boolean explicit120 = detail != null && detail.optBoolean("explicit120", false);
        String phrase = detail == null ? "" : detail.optString("phrase", "");
        if (phrase != null && (phrase.contains("120") || phrase.contains("救护车"))) {
            explicit120 = true;
        }
        List<EmergencyPolicy.Contact> contacts = parseContacts(cfg.optJSONArray("contacts"),
                explicit120, allow120);
        synchronized (LOCK) {
            if (active || (sm != null && sm.isActive())) {
                try {
                    out.put("ok", false);
                    out.put("code", "emergency_active");
                    out.put("state", sm == null ? "active" : sm.state());
                    out.put("message", "紧急呼叫正在进行中");
                } catch (Exception ignored) {
                }
                return out;
            }
        }
        if (!enabled) {
            String msg = EmergencyPolicy.disabledText();
            trigger = trig;
            currentCallId = "";
            lastCue = msg;
            reportEmergency("failed", contacts.isEmpty() ? null : contacts.get(0), msg, "emergency_disabled");
            speakCue(msg, true);
            try {
                out.put("ok", false);
                out.put("code", "emergency_disabled");
                out.put("message", msg);
            } catch (Exception ignored) {
            }
            return out;
        }
        if (contacts.isEmpty()) {
            String msg = EmergencyPolicy.noContactsText();
            trigger = trig;
            currentCallId = "";
            lastCue = msg;
            reportEmergency("failed", null, msg, "no_contacts");
            speakCue(msg, true);
            try {
                out.put("ok", false);
                out.put("code", "no_contacts");
                out.put("message", msg);
            } catch (Exception ignored) {
            }
            return out;
        }
        countdownSec = Math.max(1, Math.min(120, cfg.optInt("countdownSec", 10)));
        callTimeoutSec = Math.max(3, Math.min(300, cfg.optInt("callTimeoutSec", 20)));
        long now = System.currentTimeMillis();
        String cid = "emg_" + now + "_" + (int) (Math.random() * 9000 + 1000);
        synchronized (LOCK) {
            trigger = trig;
            modeReset();
            sm = new EmergencyStateMachine(contacts, trig);
            sm.startCountdown(now, countdownSec);
            active = true;
            currentRoute = "";
            currentCallId = cid;
            activeContact = contacts.get(0);
            summary = "";
            transcript = "";
            aiSpoken = false;
            bridgeEnded = false;
            bridgeEndReason = "";
            endedAt = 0;
            CallManager.noteCountdown(trig, cid, contacts.get(0).number, contacts.get(0).name);
        }
        String cue = EmergencyPolicy.countdownText("fall".equals(trig) || "test".equals(trig),
                contacts.get(0).name, countdownSec);
        reportEmergency("detected", contacts.get(0), cue, detail == null ? null : detail.toString());
        reportEmergency("countdown", contacts.get(0), cue, "seconds=" + countdownSec);
        speakCue(cue, true);
        final Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                runSession();
            }
        }, "emergency-session");
        worker = t;
        t.setDaemon(true);
        t.start();
        try {
            out.put("ok", true);
            out.put("state", EmergencyStateMachine.COUNTDOWN);
            out.put("trigger", trig);
            out.put("countdownSec", countdownSec);
            out.put("callTimeoutSec", callTimeoutSec);
            out.put("callId", cid);
            out.put("contact", contacts.get(0).name);
            out.put("contactNumber", contacts.get(0).number);
            out.put("message", cue);
        } catch (Exception ignored) {
        }
        return out;
    }

    private void modeReset() {
        // placeholder for future hooks
    }

    private void runSession() {
        try {
            while (true) {
                synchronized (LOCK) {
                    if (sm == null || !sm.isCountdown() || !active) {
                        return;
                    }
                    long rem = sm.remainingMs(System.currentTimeMillis());
                    if (rem <= 0) {
                        break;
                    }
                    try {
                        LOCK.wait(Math.min(200, Math.max(10, rem)));
                    } catch (InterruptedException e) {
                        return;
                    }
                }
            }
            EmergencyPolicy.Contact contact;
            synchronized (LOCK) {
                if (sm == null || !sm.isCountdown() || !active) {
                    return;
                }
                contact = sm.beginDialing(System.currentTimeMillis());
                activeContact = contact;
            }
            if (contact == null) {
                finishFailed("no_contacts", null);
                return;
            }
            reportEmergency("dialing", contact, EmergencyPolicy.dialingText(contact.name), null);
            speakCue(EmergencyPolicy.dialingText(contact.name), true);
            while (active) {
                boolean handled = attemptContact(contact);
                if (handled) {
                    return;
                }
                if (!active) {
                    return;
                }
                long now = System.currentTimeMillis();
                EmergencyPolicy.Contact next;
                synchronized (LOCK) {
                    if (sm == null || !active) {
                        return;
                    }
                    next = sm.onAttemptFailed(now);
                }
                if (next == null) {
                    finishFailed("all_contacts_failed", contact);
                    return;
                }
                activeContact = next;
                reportEmergency("escalated", next, EmergencyPolicy.escalatedText(next.name), null);
                speakCue(EmergencyPolicy.escalatedText(next.name), true);
                synchronized (LOCK) {
                    if (sm != null && active) {
                        sm.resumeDialing();
                    }
                }
                reportEmergency("dialing", next, EmergencyPolicy.dialingText(next.name), null);
                contact = next;
            }
        } catch (Throwable e) {
            Log.w(TAG, "session error: " + e.getMessage());
            finishFailed("error:" + e.getMessage(), activeContact);
        }
    }

    private void finishFailed(String why, EmergencyPolicy.Contact contact) {
        boolean report;
        synchronized (LOCK) {
            report = active || (sm != null && !sm.isTerminal());
            if (sm != null && !sm.isTerminal()) {
                sm.markFailed(System.currentTimeMillis(), why);
            }
            active = false;
            endedAt = System.currentTimeMillis();
            summary = why == null ? "failed" : why;
            LOCK.notifyAll();
        }
        if (!report) {
            return;
        }
        if (currentCallId != null && !currentCallId.isEmpty()) {
            reportCallEvent("ended", currentCallId, contact, currentRoute, aiSpoken, summary);
        }
        reportEmergency("failed", contact, EmergencyPolicy.failedText(), summary);
        CallManager.noteEnded(summary);
        CallManager.noteError(summary);
        speakCue(EmergencyPolicy.failedText(), true);
    }

    private JSONObject cancelCall(String source) {
        JSONObject out = new JSONObject();
        EmergencyPolicy.Contact c;
        String cid;
        boolean wasActive;
        synchronized (LOCK) {
            if (sm == null || !sm.isActive()) {
                try {
                    out.put("ok", false);
                    out.put("code", "no_emergency");
                    out.put("message", "现在没有进行中的紧急呼叫");
                } catch (Exception ignored) {
                }
                return out;
            }
            c = sm.currentContact();
            cid = currentCallId;
            wasActive = active;
            sm.cancel(System.currentTimeMillis());
            active = false;
            endedAt = System.currentTimeMillis();
            summary = "cancelled";
            LOCK.notifyAll();
        }
        CloudAgent.abortSpeech();
        if (CallAudioBridge.isActive()) {
            CallAudioBridge.stop(ctx, "cancelled");
        }
        if (CallController.isActive()) {
            try {
                CallController.hangup(ctx);
            } catch (Throwable ignored) {
            }
        }
        reportEmergency("cancelled", c, EmergencyPolicy.cancelledText(),
                source == null ? "cancel" : source);
        if (wasActive && cid != null && !cid.isEmpty()) {
            reportCallEvent("ended", cid, c, currentRoute, aiSpoken, "cancelled");
        }
        CallManager.noteEnded("cancelled");
        speakCue(EmergencyPolicy.cancelledText(), true);
        try {
            out.put("ok", true);
            out.put("state", EmergencyStateMachine.CANCELLED);
            out.put("message", EmergencyPolicy.cancelledText());
        } catch (Exception ignored) {
        }
        return out;
    }

    private JSONObject hangupEmergency() {
        JSONObject out = new JSONObject();
        boolean wasCountdown;
        EmergencyPolicy.Contact c;
        String cid;
        synchronized (LOCK) {
            if (sm == null || !sm.isActive()) {
                try {
                    out.put("ok", false);
                    out.put("code", "no_emergency");
                    out.put("message", "现在没有进行中的紧急呼叫");
                } catch (Exception ignored) {
                }
                return out;
            }
            wasCountdown = sm.isCountdown();
            c = sm.currentContact();
            cid = currentCallId;
            if (!wasCountdown) {
                sm.markCompleted(System.currentTimeMillis(), "hung_up");
                active = false;
                endedAt = System.currentTimeMillis();
                summary = "hung_up";
                LOCK.notifyAll();
            }
        }
        if (wasCountdown) {
            return cancelCall("hangup");
        }
        CloudAgent.abortSpeech();
        if (CallAudioBridge.isActive()) {
            CallAudioBridge.stop(ctx, "hangup");
        }
        if (CallController.isActive()) {
            try {
                CallController.hangup(ctx);
            } catch (Throwable ignored) {
            }
        }
        if (cid != null && !cid.isEmpty()) {
            reportCallEvent("ended", cid, c, currentRoute, aiSpoken, "hung_up");
        }
        reportEmergency("ended", c, "hung_up", null);
        reportEmergency("completed", c, "hung_up", null);
        CallManager.noteEnded("hung_up");
        speakCue("通话已挂断", true);
        try {
            out.put("ok", true);
            out.put("code", "hung_up");
            out.put("method", "emergency_manager");
            out.put("message", "通话已挂断");
        } catch (Exception ignored) {
        }
        return out;
    }

    private boolean attemptContact(EmergencyPolicy.Contact contact) {
        long now = System.currentTimeMillis();
        String cid = "emg_" + now + "_" + (int) (Math.random() * 9000 + 1000);
        currentCallId = cid;
        activeContact = contact;
        JSONObject gate = TelephonyProbe.gateJson(ctx, contact.number);
        boolean nativeOk = gate.optBoolean("allowed", false);
        boolean bridgeReady = Config.mediaEnabled(ctx) && !Config.mediaHost(ctx).isEmpty()
                && Config.mediaPort(ctx) > 0;
        boolean gatewayReady = Config.callFallbackUrl(ctx) != null
                && !Config.callFallbackUrl(ctx).isEmpty();
        String route = CallRoutePolicy.choose(nativeOk, bridgeReady, gatewayReady);
        currentRoute = route;
        CallManager.noteStart("emergency_ai", route, cid, contact.number, contact.name, trigger);
        Log.i(TAG, "attempt contact=" + contact.name + " route=" + route + " nativeOk=" + nativeOk
                + " bridge=" + bridgeReady + " gateway=" + gatewayReady);
        if (CallRoutePolicy.NATIVE.equals(route)) {
            return attemptNative(contact, cid);
        }
        if (CallRoutePolicy.BRIDGE.equals(route)) {
            return attemptBridge(contact, cid);
        }
        if (CallRoutePolicy.GATEWAY.equals(route)) {
            return attemptGateway(contact, cid);
        }
        reportEmergency("failed", contact, EmergencyPolicy.failedText(), "no_route");
        return false;
    }

    private boolean attemptNative(EmergencyPolicy.Contact contact, String cid) {
        reportCallEvent("dialing", cid, contact, CallRoutePolicy.NATIVE, false, "");
        JSONObject r = CallController.dial(ctx, contact.number, contact.name);
        if (!r.optBoolean("ok", false)) {
            reportEmergency("failed", contact, "原生拨号失败", r.optString("code", "dial_failed"));
            reportCallEvent("failed", cid, contact, CallRoutePolicy.NATIVE, false,
                    r.optString("code", "dial_failed"));
            return false;
        }
        long deadline = System.currentTimeMillis() + (long) callTimeoutSec * 1000L;
        boolean connected = false;
        while (active && System.currentTimeMillis() < deadline) {
            JSONObject st = CallController.statusJson();
            int cs = st.optInt("callState", 0);
            if (cs != 0 || st.optBoolean("active", false)) {
                connected = true;
                break;
            }
            if (!CallController.isActive()) {
                break;
            }
            sleep(200);
        }
        if (!connected) {
            try {
                if (CallController.isActive()) {
                    CallController.hangup(ctx);
                }
            } catch (Throwable ignored) {
            }
            reportCallEvent("failed", cid, contact, CallRoutePolicy.NATIVE, false, "not_connected");
            reportEmergency("failed", contact, "原生电话没有接通", "not_connected");
            return false;
        }
        reportEmergency("connected", contact, "native_connected", null);
        reportCallEvent("connected", cid, contact, CallRoutePolicy.NATIVE, false, "native_no_bridge");
        summary = "native_no_bridge";
        long endAt = System.currentTimeMillis() + (long) callTimeoutSec * 1000L;
        while (active && System.currentTimeMillis() < endAt && CallController.isActive()) {
            sleep(250);
        }
        if (CallController.isActive()) {
            try {
                CallController.hangup(ctx);
            } catch (Throwable ignored) {
            }
        }
        synchronized (LOCK) {
            if (!active) {
                return true;
            }
            if (sm != null && !sm.isTerminal()) {
                sm.markCompleted(System.currentTimeMillis(), summary);
            }
            active = false;
            endedAt = System.currentTimeMillis();
        }
        reportCallEvent("ended", cid, contact, CallRoutePolicy.NATIVE, false, summary);
        reportEmergency("ended", contact, summary, null);
        reportEmergency("completed", contact, summary, null);
        CallManager.noteEnded(summary);
        return true;
    }

    private boolean attemptBridge(final EmergencyPolicy.Contact contact, final String cid) {
        reportCallEvent("dialing", cid, contact, CallRoutePolicy.BRIDGE, false, "");
        bridgeEnded = false;
        bridgeEndReason = "";
        JSONObject br = CallAudioBridge.start(ctx, contact.number, contact.name, cid,
                "emergency_ai", trigger, new CallAudioBridge.Listener() {
                    @Override
                    public void onBridgeConnected(String callId, String mode) {
                    }

                    @Override
                    public void onBridgeEnded(String reason, String callId, String mode) {
                        bridgeEndReason = reason == null ? "" : reason;
                        bridgeEnded = true;
                        synchronized (bridgeLock) {
                            bridgeLock.notifyAll();
                        }
                    }

                    @Override
                    public void onUplinkWindow(byte[] pcm16k, final String callId, String mode) {
                        if (!active || pcm16k == null || pcm16k.length < 3200) {
                            return;
                        }
                        if (!uplinkBusy.compareAndSet(false, true)) {
                            return;
                        }
                        new Thread(new Runnable() {
                            @Override
                            public void run() {
                                try {
                                    String tr = CloudAgent.transcribePcmPublic(pcm16k);
                                    if (tr != null && EmergencyPolicy.isCancelCommand(tr)) {
                                        cancelCall("voice_cancel");
                                    }
                                } finally {
                                    uplinkBusy.set(false);
                                }
                            }
                        }, "emergency-uplink-asr").start();
                    }
                });
        if (!br.optBoolean("ok", false)) {
            String msg = br.optString("message", EmergencyPolicy.bridgeFailedText());
            reportEmergency("failed", contact, msg, br.optString("code", "bridge_failed"));
            reportCallEvent("failed", cid, contact, CallRoutePolicy.BRIDGE, false,
                    br.optString("code", "bridge_failed"));
            return false;
        }
        reportEmergency("connected", contact, "audio_bridge_connected", null);
        CallManager.noteBridgeConnected(cid);
        CloudAgent.captionExternal("紧急：音频桥已接通" + contact.name);
        String script = buildScript(contact);
        lastScript = script;
        AiCallSession.Result ar = AiCallSession.playScript(script);
        aiSpoken = ar.spoken;
        summary = ar.spoken ? "ai_script_spoken" : ("ai_script_failed:" + ar.error);
        CallManager.noteAiSpoken(aiSpoken, summary);
        synchronized (LOCK) {
            if (sm != null && aiSpoken) {
                sm.markAiSpoken("");
            }
        }
        reportCallEvent("connected", cid, contact, CallRoutePolicy.BRIDGE, aiSpoken, summary);
        CaptionHolder.caption(ar.spoken ? EmergencyPolicy.aiSpokenText()
                : ("紧急播报未成功：" + ar.error));
        long maxUntil = System.currentTimeMillis() + (long) callTimeoutSec * 1000L;
        long nextAsr = System.currentTimeMillis() + 2500;
        boolean confirmed = false;
        boolean declinedPeer = false;
        String confirmText = "";
        while (active && !bridgeEnded && System.currentTimeMillis() < maxUntil) {
            sleep(250);
            if (!active) {
                break;
            }
            if (System.currentTimeMillis() >= nextAsr) {
                nextAsr = System.currentTimeMillis() + 3000;
                String tr = AiCallSession.pollDownlinkTranscript();
                if (tr != null && !tr.isEmpty()) {
                    transcript = tr;
                    synchronized (LOCK) {
                        if (sm != null) {
                            sm.setTranscript(tr);
                        }
                    }
                    boolean declined = AiCallSession.isDecline(tr);
                    boolean confirmedWord = AiCallSession.isConfirm(tr);
                    if (declined || confirmedWord) {
                        declinedPeer = declined && !confirmedWord;
                        confirmed = !declinedPeer;
                        confirmText = tr;
                        break;
                    }
                }
            }
        }
        boolean halted;
        synchronized (LOCK) {
            halted = !active || sm == null || EmergencyStateMachine.CANCELLED.equals(sm.state());
        }
        if (halted) {
            if (CallAudioBridge.isActive()) {
                CallAudioBridge.stop(ctx, "cancelled");
            }
            if (!smTerminatedCancelled()) {
                return true;
            }
            return true;
        }
        if (CallAudioBridge.isActive()) {
            CallAudioBridge.stop(ctx, confirmed ? "confirmed" : "completed");
        }
        String endSummary = declinedPeer ? ("ai_declined:" + confirmText)
                : (confirmed ? ("ai_confirmed:" + confirmText) : summary);
        summary = endSummary;
        synchronized (LOCK) {
            if (sm != null && !sm.isTerminal()) {
                sm.markCompleted(System.currentTimeMillis(), endSummary);
            }
            active = false;
            endedAt = System.currentTimeMillis();
        }
        reportCallEvent("ended", cid, contact, CallRoutePolicy.BRIDGE, aiSpoken, endSummary);
        reportEmergency("ended", contact, endSummary, null);
        reportEmergency("completed", contact, endSummary, null);
        CallManager.noteEnded(endSummary);
        CallManager.noteAiSpoken(aiSpoken, endSummary);
        speakCue(EmergencyPolicy.completedText() + (confirmText.isEmpty() ? "" : "，对方说" + confirmText), true);
        return true;
    }

    private boolean smTerminatedCancelled() {
        return false;
    }

    private boolean attemptGateway(EmergencyPolicy.Contact contact, String cid) {
        reportCallEvent("dialing", cid, contact, CallRoutePolicy.GATEWAY, false, "");
        JSONObject fb = CallGateway.dial(ctx, contact.number, contact.name, "emergency");
        boolean ok = fb.optBoolean("ok", false);
        if (!ok) {
            String code = fb.optString("code", "gateway_failed");
            reportEmergency("failed", contact, "手机网关呼叫失败", code);
            reportCallEvent("failed", cid, contact, CallRoutePolicy.GATEWAY, false, code);
            return false;
        }
        String msg = EmergencyPolicy.gatewayFallbackText(contact.name);
        summary = "gateway_audio_on_phone";
        reportEmergency("connected", contact, msg, "gateway_audio_on_phone");
        reportCallEvent("connected", cid, contact, CallRoutePolicy.GATEWAY, false, summary);
        reportEmergency("ended", contact, summary, null);
        reportEmergency("completed", contact, summary, null);
        reportCallEvent("ended", cid, contact, CallRoutePolicy.GATEWAY, false, summary);
        synchronized (LOCK) {
            if (sm != null && !sm.isTerminal()) {
                sm.markCompleted(System.currentTimeMillis(), summary);
            }
            active = false;
            endedAt = System.currentTimeMillis();
        }
        CallManager.noteEnded(summary);
        speakCue(msg, true);
        return true;
    }

    private static final class CaptionHolder {
        static void caption(String text) {
            CloudAgent.captionExternal("紧急：" + text);
        }
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }

    public static JSONObject statusJson() {
        EmergencyManager m = instance;
        Context ctx = m == null ? null : m.ctx;
        JSONObject o = new JSONObject();
        try {
            JSONObject cfg = ctx == null ? Config.defaultEmergencyConfig() : Config.emergencyConfig(ctx);
            boolean enabled = cfg.optBoolean("enabled", false);
            o.put("ok", true);
            o.put("enabled", enabled);
            o.put("countdownSec", ctx == null ? 10 : Math.max(1, cfg.optInt("countdownSec", 10)));
            o.put("callTimeoutSec", ctx == null ? 20 : Math.max(3, cfg.optInt("callTimeoutSec", 20)));
            o.put("allow120", cfg.optBoolean("allow120", false));
            o.put("script", cfg.optJSONObject("script"));
            JSONArray contactsOut = new JSONArray();
            JSONArray src = cfg.optJSONArray("contacts");
            if (src != null) {
                contactsOut = src;
            }
            o.put("contacts", contactsOut);
            if (m == null) {
                o.put("active", false);
                o.put("state", EmergencyStateMachine.IDLE);
                o.put("audioBridge", CallAudioBridge.statusJson());
                o.put("events", EmergencyReporter.statusJson());
                return o;
            }
            synchronized (LOCK) {
                EmergencyStateMachine sm = m.sm;
                boolean act = m.active || (sm != null && sm.isActive());
                o.put("active", act);
                o.put("state", sm == null ? EmergencyStateMachine.IDLE : sm.state());
                o.put("trigger", m.trigger == null ? "" : m.trigger);
                o.put("mode", "emergency_ai");
                long now = System.currentTimeMillis();
                long remMs = sm == null ? 0 : sm.remainingMs(now);
                o.put("countdownRemainingMs", remMs);
                o.put("countdownRemainingSec", (int) Math.ceil(remMs / 1000.0));
                o.put("contactsTried", contactsJson(sm == null ? null : sm.contactsTried()));
                JSONObject ac = null;
                EmergencyPolicy.Contact cur = m.activeContact != null ? m.activeContact : (sm == null ? null : sm.currentContact());
                if (cur != null) {
                    ac = new JSONObject();
                    ac.put("name", cur.name);
                    ac.put("number", cur.number);
                    ac.put("priority", cur.priority);
                }
                o.put("activeContact", ac == null ? JSONObject.NULL : ac);
                o.put("route", m.currentRoute == null ? "" : m.currentRoute);
                o.put("callId", m.currentCallId == null ? "" : m.currentCallId);
                o.put("aiSpoken", m.aiSpoken || (sm != null && sm.aiSpoken()));
                o.put("lastEvent", m.lastEvent == null ? "" : m.lastEvent);
                o.put("lastEventAt", m.lastEventAt);
                o.put("lastCue", m.lastCue == null ? "" : m.lastCue);
                o.put("summary", m.summary == null ? "" : m.summary);
                o.put("transcript", sm != null && !sm.transcript().isEmpty() ? sm.transcript() : m.transcript);
                o.put("lastScript", m.lastScript == null ? "" : m.lastScript);
                o.put("startedAt", sm == null ? 0 : sm.startedAt());
                o.put("deadlineAt", sm == null ? 0 : sm.deadlineAt());
                o.put("endedAt", m.endedAt);
                o.put("connected", sm != null && sm.connected());
                o.put("contactsTriedCount", sm == null ? 0 : sm.contactsTried().size());
            }
            o.put("audioBridge", CallAudioBridge.statusJson());
            o.put("events", EmergencyReporter.statusJson());
            o.put("callManager", CallManager.statusJson());
        } catch (Exception ignored) {
        }
        return o;
    }

    private static JSONArray contactsJson(List<EmergencyPolicy.Contact> list) throws Exception {
        JSONArray arr = new JSONArray();
        if (list != null) {
            for (EmergencyPolicy.Contact c : list) {
                JSONObject one = new JSONObject();
                one.put("name", c.name);
                one.put("number", c.number);
                one.put("priority", c.priority);
                arr.put(one);
            }
        }
        return arr;
    }
}
