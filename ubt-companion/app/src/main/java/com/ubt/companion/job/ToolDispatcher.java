package com.ubt.companion.job;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.os.Build;
import android.util.Log;

import com.ubt.companion.CloudAgent;
import com.ubt.companion.CompanionService;
import com.ubt.companion.SdkErrors;
import com.ubt.companion.SafetyMonitor;
import com.ubt.companion.mini.MiniChannel;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.List;
import java.util.UUID;

/**
 * POST /api/tool entry: maps the frozen P0 tool catalog onto existing Companion
 * capabilities, returning the contract envelope {ok,code,data,error,latencyMs,
 * riskLevel,approvalId}. Preflight, idempotency, pause gating and output gates
 * are enforced here.
 */
public final class ToolDispatcher {
    private static final String TAG = "UbTool";

    private ToolDispatcher() {
    }

    public static JSONObject dispatch(String name, JSONObject args, String sessionId,
                                      String stepId, String idempotencyKey) {
        long t0 = System.currentTimeMillis();
        String toolCallId = "tc-" + UUID.randomUUID().toString().substring(0, 8);
        String tool = name == null ? "" : name.trim();
        ToolCatalog.Spec spec = ToolCatalog.spec(tool);
        if (spec == null) {
            return finish(null, tool, false, "unknown_tool",
                    null, "未知工具：" + tool, sessionId, stepId, toolCallId, 0, t0);
        }
        JSONObject a = args == null ? new JSONObject() : args;
        String sid = sessionId == null ? "" : sessionId.trim();
        String key = idempotencyKey == null ? "" : idempotencyKey.trim();
        String cacheKey = JobStore.scopedKey(sid, key);
        long now = System.currentTimeMillis();

        if (spec.mutating && key.isEmpty()) {
            return finish(spec, tool, false, "bad_request", null,
                    "idempotencyKey 必填（工具 " + tool + " 会改变机器人状态）",
                    sid, stepId, toolCallId, 0, t0);
        }
        if (!cacheKey.isEmpty()) {
            String cached = JobStore.getIdem(cacheKey, now);
            if (cached != null) {
                try {
                    JSONObject replay = new JSONObject(cached);
                    replay.put("replayed", true);
                    return replay;
                } catch (Exception ignored) {
                }
            }
        }
        String gate = JobStore.gate(sid, tool, now);
        if (gate != null) {
            String msg = "session_paused".equals(gate) ? "会话已暂停，已拒绝执行 " + tool
                    : "会话已取消，不能再执行 " + tool;
            return finish(spec, tool, false, gate, null, msg, sid, stepId, toolCallId, 0, t0);
        }

        JSONObject r;
        try {
            r = execute(tool, a, sid, stepId);
        } catch (Exception e) {
            r = new JSONObject();
            try {
                r.put("ok", false);
                r.put("code", "internal_error");
                r.put("error", "工具执行异常：" + e.getMessage());
            } catch (Exception ignored) {
            }
        }
        boolean ok = r.optBoolean("ok", false);
        String code = r.optString("code", ok ? "ok" : "failed");
        String err = r.optString("error", "");
        JSONObject data = r.optJSONObject("data");
        JSONObject out = finish(spec, tool, ok, code, data, err, sid, stepId, toolCallId, 0, t0);
        if (!cacheKey.isEmpty()) {
            try {
                JobStore.putIdem(cacheKey, out.toString(), System.currentTimeMillis());
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    private static JSONObject finish(ToolCatalog.Spec spec, String tool, boolean ok, String code,
                                     JSONObject data, String error, String sid, String stepId,
                                     String callId, long latency, long t0) {
        long ms = latency > 0 ? latency : Math.max(0, System.currentTimeMillis() - t0);
        String risk = spec == null ? "low" : spec.risk;
        JSONObject o = new JSONObject();
        try {
            o.put("ok", ok);
            o.put("code", ok ? 0 : (code == null || code.isEmpty() ? "failed" : code));
            o.put("data", data == null ? JSONObject.NULL : data);
            o.put("error", error == null || error.isEmpty() ? JSONObject.NULL : error);
            o.put("latencyMs", ms);
            o.put("riskLevel", risk);
            o.put("approvalId", JSONObject.NULL);
        } catch (Exception ignored) {
        }
        JobStore.touch(sid, stepId, tool, ok, error, System.currentTimeMillis());
        JobStore.log(sid, stepId, callId, tool, ok, code == null ? "" : code, ms,
                System.currentTimeMillis());
        Log.i(TAG, "session=" + sid + " step=" + stepId + " call=" + callId + " tool=" + tool
                + " ok=" + ok + " code=" + code + " risk=" + risk + " ms=" + ms);
        return o;
    }

    private static JSONObject execute(String tool, JSONObject a, String sid, String stepId) throws Exception {
        if ("say".equals(tool)) {
            return say(a);
        }
        if ("ask".equals(tool)) {
            return ask(a);
        }
        if ("gesture".equals(tool)) {
            return gesture(a);
        }
        if ("expression".equals(tool)) {
            return expression(a);
        }
        if ("move".equals(tool)) {
            return move(a);
        }
        if ("turn_to_bearing".equals(tool)) {
            return turnToBearing(a);
        }
        if ("stop".equals(tool)) {
            return stop();
        }
        if ("get_state".equals(tool)) {
            return getState(sid);
        }
        if ("distance".equals(tool)) {
            return distance();
        }
        if ("who_is_there".equals(tool)) {
            return whoIsThere(a);
        }
        if ("see".equals(tool) || "find".equals(tool)) {
            return vision(tool, a);
        }
        if ("log".equals(tool)) {
            return logEvent(a);
        }
        if ("notify".equals(tool)) {
            return notifyBackend(a);
        }
        if ("wait".equals(tool)) {
            return waitMs(a);
        }
        return result(false, "unknown_tool", "未知工具：" + tool, null);
    }

    private static JSONObject result(boolean ok, String code, String error, JSONObject data) {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", ok);
            o.put("code", code);
            o.put("data", data == null ? JSONObject.NULL : data);
            o.put("error", error == null || error.isEmpty() ? JSONObject.NULL : error);
        } catch (Exception ignored) {
        }
        return o;
    }

    // ---- motion preflight ----

    private static Preflight.State robotState() {
        Preflight.State s = new Preflight.State();
        s.charging = CompanionService.chargingNow();
        s.battery = CompanionService.batteryNow();
        s.privacy = CompanionService.isPrivacy();
        JSONObject sensor = CompanionService.sensorState();
        s.irMm = sensor.optInt("ir", -1);
        s.posture = sensor.optInt("posture", -1);
        s.postureStale = sensor.optBoolean("postureStale", false);
        return s;
    }

    private static JSONObject preflightDenied(Preflight.Decision d) {
        JSONObject data = new JSONObject();
        try {
            data.put("preflight", d.code);
        } catch (Exception ignored) {
        }
        return result(false, d.code, d.message, data);
    }

    // ---- tool implementations ----

    private static JSONObject say(JSONObject a) throws Exception {
        String text = a.optString("text", "").trim();
        if (text.isEmpty()) {
            return result(false, "bad_request", "text 不能为空", null);
        }
        if (text.length() > 500) {
            text = text.substring(0, 500);
        }
        if (a.optBoolean("interrupt", false)) {
            CloudAgent.abortSpeech();
        }
        if (CloudAgent.isSilenced()) {
            return result(false, "silenced", "当前已静音或处于隐私模式，未播报；请先恢复语音", null);
        }
        if (!CloudAgent.saySync(text)) {
            return result(false, "not_spoken", "语音没有播报成功（TTS 失败或实时通话中）", null);
        }
        JSONObject data = new JSONObject();
        data.put("spoken", true);
        return result(true, "ok", null, data);
    }

    private static JSONObject ask(JSONObject a) throws Exception {
        String question = a.optString("question", "").trim();
        int timeout = a.optInt("timeoutMs", 8000);
        JSONArray ch = a.optJSONArray("choices");
        String[] choices = null;
        if (ch != null && ch.length() > 0) {
            choices = new String[ch.length()];
            for (int i = 0; i < ch.length(); i++) {
                choices[i] = ch.optString(i, "");
            }
        }
        JSONObject out = AskService.ask(question, timeout, choices);
        return result(out.optBoolean("ok", false), out.optString("code", "ask_failed"),
                out.optString("error", ""), out.optJSONObject("data"));
    }

    private static String sdkFailure(MiniChannel.Result r) {
        JSONObject e = SdkErrors.of(r == null ? -1 : r.code);
        String msg = e.optString("message", "动作执行失败");
        String hint = e.optString("hint", "");
        long code = r == null ? -1 : r.code;
        if (code == -1) {
            return msg + "（code -1）；建议：请拔掉充电线、扶稳机器人后重试";
        }
        return hint.isEmpty() ? msg : msg + "；" + hint;
    }

    private static JSONObject gesture(JSONObject a) throws Exception {
        String name = a.optString("name", a.optString("id", "")).trim();
        if (name.isEmpty()) {
            return result(false, "bad_request", "name 或 id 不能为空", null);
        }
        Preflight.Decision d = Preflight.checkMotion(robotState(), false);
        if (!d.ok) {
            return preflightDenied(d);
        }
        String block = CompanionService.actionBlockReason();
        if (block != null) {
            return result(false, "preflight", block, null);
        }
        File custom = new File("/sdcard/customize/actions/" + name + ".ubx");
        JSONObject data = new JSONObject();
        if (custom.isFile() && custom.length() > 0) {
            if (!name.matches("[A-Za-z0-9_\\-]{1,40}")) {
                return result(false, "bad_request", "动作名称无效", null);
            }
            JSONObject r = CloudAgent.playCustomAction(name, false);
            data.put("name", name);
            data.put("custom", true);
            data.put("sdkCode", r.optLong("code", -1));
            return result(r.optBoolean("ok", false), r.optBoolean("ok", false) ? "ok" : "action_failed",
                    r.optString("error", ""), data);
        }
        if (!CompanionService.awaitSdkReady("tool_action")) {
            return result(false, "sdk_offline", MotionPolicy.SDK_OFFLINE, null);
        }
        MiniChannel.Result r = CloudAgent.toolAction(name);
        if (r == null) {
            return result(false, "channel_not_ready", MotionPolicy.SDK_OFFLINE, null);
        }
        data.put("name", name);
        if (r.dropped) {
            data.put("dropped", true);
            return result(false, "sdk_dropped",
                    CompanionService.onSdkDrop(false, "tool_action_drop"), data);
        }
        if (r.timedOut) {
            data.put("timedOut", true);
            data.put("sent", true);
            return result(false, ActionAckPolicy.failureCode(true, 0),
                    ActionAckPolicy.timeoutMessage() + "；" + ActionAckPolicy.timeoutHint(), data);
        }
        data.put("sdkCode", r.code);
        if (!r.ok) {
            data.put("rawMessage", SdkErrors.of(r.code).optString("message", ""));
            return result(false, ActionAckPolicy.failureCode(false, r.code), sdkFailure(r), data);
        }
        return result(true, "ok", null, data);
    }

    private static String moodToCode(String mood) {
        if (mood == null) {
            return null;
        }
        String m = mood.trim().toLowerCase();
        if ("happy".equals(m) || "smile".equals(m)) return "codemao10";
        if ("sad".equals(m)) return "codemao2";
        if ("surprised".equals(m)) return "codemao8";
        if ("sleepy".equals(m)) return "codemao4";
        if ("confused".equals(m)) return "codemao7";
        if ("determined".equals(m)) return "codemao11";
        if ("playful".equals(m)) return "codemao9";
        if ("thinking".equals(m)) return "thinking_1";
        if ("blink".equals(m)) return "codemao20";
        if (m.matches("codemao\\d{1,2}") || m.startsWith("thinking")) return m;
        return null;
    }

    private static JSONObject expression(JSONObject a) throws Exception {
        String id = a.optString("id", "").trim();
        String name = a.optString("name", "").trim();
        String codeId = id.isEmpty() ? moodToCode(name) : moodToCode(id);
        if (codeId == null && !id.isEmpty()) {
            codeId = id.matches("[A-Za-z0-9_\\-]{1,40}") ? id : null;
        }
        JSONObject data = new JSONObject();
        if (codeId != null) {
            MiniChannel.Result r = CloudAgent.toolExpression(codeId);
            if (r == null) {
                return result(false, "channel_not_ready", "屏幕控制通道未就绪，稍后再试", null);
            }
            data.put("name", codeId);
            data.put("code", r.code);
            if (!r.ok) {
                return result(false, "expression_failed", sdkFailure(r), data);
            }
            return result(true, "ok", null, data);
        }
        String mapped = CloudAgent.playEmotion(name);
        if (mapped == null) {
            return result(false, "unknown_expression", "未知表情：" + (id.isEmpty() ? name : id)
                    + "（可用 codemao1-20 或 happy/sad/thinking 等）", null);
        }
        data.put("name", mapped);
        data.put("code", 0);
        return result(true, "ok", null, data);
    }

    private static JSONObject move(JSONObject a) throws Exception {
        String dir = a.optString("dir", a.optString("direction", "")).trim().toLowerCase();
        int steps = a.optInt("steps", a.optInt("step", 3));
        if (steps < 1) steps = 1;
        if (steps > 5) steps = 5;
        int direction;
        String canonical;
        if ("front".equals(dir) || "forward".equals(dir)) {
            direction = SafetyMonitor.DIR_FORWARD;
            canonical = "front";
        } else if ("back".equals(dir) || "backward".equals(dir)) {
            direction = SafetyMonitor.DIR_BACKWARD;
            canonical = "back";
        } else if ("left".equals(dir)) {
            direction = SafetyMonitor.DIR_LEFT;
            canonical = "left";
        } else if ("right".equals(dir)) {
            direction = SafetyMonitor.DIR_RIGHT;
            canonical = "right";
        } else {
            return result(false, "bad_request", "dir 只支持 front/back/left/right", null);
        }
        Preflight.State st = robotState();
        Preflight.Decision d = Preflight.checkMotion(st, direction == SafetyMonitor.DIR_FORWARD);
        if (!d.ok) {
            return preflightDenied(d);
        }
        String r = CompanionService.move(direction, steps);
        JSONObject data = new JSONObject();
        data.put("dir", canonical);
        data.put("steps", steps);
        data.put("irMm", st.irMm);
        boolean ok = "ok".equals(r);
        return result(ok, ok ? "ok" : "move_failed", ok ? null : r, data);
    }

    private static JSONObject turnToBearing(JSONObject a) throws Exception {
        if (!a.has("bearingDeg")) {
            return result(false, "bad_request", "bearingDeg 不能为空", null);
        }
        JSONObject data = new JSONObject();
        data.put("requestedBearingDeg", a.optDouble("bearingDeg", 0));
        return result(false, "bearing_unavailable",
                "机器人端没有可用的目标方位测量（边缘视觉未回传 bearing），无法闭环转向；"
                        + "请由后台视觉服务计算方位后改用 move", data);
    }

    private static JSONObject stop() throws Exception {
        JSONObject s = CloudAgent.stopAllJson();
        String motion = CompanionService.stopMotion();
        JSONObject data = new JSONObject();
        data.put("stopped", true);
        data.put("motion", "ok".equals(motion));
        data.put("sdk", s.optBoolean("ok", false));
        return result(s.optBoolean("ok", true), "ok", null, data);
    }

    private static JSONObject getState(String sid) throws Exception {
        JSONObject sensor = CompanionService.sensorState();
        JSONObject health = CloudAgent.healthJson();
        JSONObject data = new JSONObject();
        data.put("battery", CompanionService.batteryNow());
        data.put("charging", CompanionService.chargingNow());
        data.put("posture", sensor.optInt("posture", -1));
        data.put("postureName", sensor.optString("posture_name", "未知"));
        data.put("privacy", health.optBoolean("privacy", CompanionService.isPrivacy()));
        data.put("muted", health.optBoolean("muted", false));
        data.put("volume", volume());
        data.put("network", network());
        java.util.Map<String, Object> st = JobStore.state(sid, System.currentTimeMillis());
        data.put("currentSessionId", st == null ? JSONObject.NULL : st.get("sessionId"));
        data.put("lastError", st == null ? "" : st.get("lastError"));
        data.put("irMm", sensor.optInt("ir", -1));
        return result(true, "ok", null, data);
    }

    private static double volume() {
        try {
            android.media.AudioManager am = (android.media.AudioManager)
                    CompanionService.appContext().getSystemService(Context.AUDIO_SERVICE);
            if (am == null) {
                return -1;
            }
            int max = am.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC);
            int cur = am.getStreamVolume(android.media.AudioManager.STREAM_MUSIC);
            return max <= 0 ? -1 : Math.round(cur * 100.0 / max) / 100.0;
        } catch (Throwable e) {
            return -1;
        }
    }

    private static String network() {
        try {
            Context ctx = CompanionService.appContext();
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) {
                return "unknown";
            }
            if (Build.VERSION.SDK_INT >= 23) {
                android.net.Network n = cm.getActiveNetwork();
                if (n == null) {
                    return "offline";
                }
                android.net.NetworkCapabilities caps = cm.getNetworkCapabilities(n);
                if (caps == null) {
                    return "unknown";
                }
                if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI)) {
                    return "wifi";
                }
                if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR)) {
                    return "cellular";
                }
                if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET)) {
                    return "ethernet";
                }
                return "other";
            }
            NetworkInfo ni = cm.getActiveNetworkInfo();
            return ni == null || !ni.isConnected() ? "offline" : String.valueOf(ni.getTypeName());
        } catch (Throwable e) {
            return "unknown";
        }
    }

    private static JSONObject distance() throws Exception {
        JSONObject sensor = CompanionService.sensorState();
        JSONObject data = new JSONObject();
        data.put("irMm", sensor.optInt("ir", -1));
        data.put("posture", sensor.optInt("posture", -1));
        data.put("postureName", sensor.optString("posture_name", "未知"));
        data.put("charging", CompanionService.chargingNow());
        data.put("battery", CompanionService.batteryNow());
        return result(true, "ok", null, data);
    }

    private static JSONObject whoIsThere(JSONObject a) throws Exception {
        int timeout = a.optInt("timeoutMs", 4000);
        List<MiniChannel.FaceInfo> faces = CloudAgent.toolFaceRecognise(timeout);
        if (faces == null) {
            return result(false, "face_unavailable", "人脸识别暂时不可用，请确认机器人摄像头未被遮挡", null);
        }
        JSONArray arr = new JSONArray();
        for (MiniChannel.FaceInfo f : faces) {
            JSONObject item = new JSONObject();
            item.put("name", f.name);
            item.put("personId", JSONObject.NULL);
            item.put("confidence", JSONObject.NULL);
            item.put("bbox", JSONObject.NULL);
            item.put("width", f.width);
            item.put("height", f.height);
            arr.put(item);
        }
        JSONObject data = new JSONObject();
        data.put("count", arr.length());
        data.put("faces", arr);
        return result(true, "ok", null, data);
    }

    private static JSONObject vision(String tool, JSONObject a) throws Exception {
        JSONObject data = new JSONObject();
        data.put("frameEndpoint", "/api/vision/frame");
        data.put("label", "find".equals(tool) ? a.optString("label", "") : JSONObject.NULL);
        return result(false, "vision_unavailable",
                "机器人端不做视觉推理；请后台调用边缘视觉 /detect，并用 /api/vision/frame 取帧",
                data);
    }

    private static JSONObject logEvent(JSONObject a) throws Exception {
        String event = a.optString("event", "").trim();
        if (event.isEmpty()) {
            return result(false, "bad_request", "event 不能为空", null);
        }
        String eventId = "evt-" + UUID.randomUUID().toString().substring(0, 8);
        Log.i(TAG, "job_event id=" + eventId + " event=" + event
                + " payload=" + a.optJSONObject("payload"));
        JSONObject data = new JSONObject();
        data.put("eventId", eventId);
        return result(true, "ok", null, data);
    }

    private static JSONObject notifyBackend(JSONObject a) throws Exception {
        JSONObject data = new JSONObject();
        data.put("channel", a.optString("channel", ""));
        return result(false, "approval_required",
                "通知由后台发送且需要人工审批；机器人端不直接发送 notify", data);
    }

    private static JSONObject waitMs(JSONObject a) throws Exception {
        int ms = a.optInt("ms", 0);
        if (ms < 0) ms = 0;
        if (ms > 5000) ms = 5000;
        Thread.sleep(ms);
        JSONObject data = new JSONObject();
        data.put("waitedMs", ms);
        return result(true, "ok", null, data);
    }
}
