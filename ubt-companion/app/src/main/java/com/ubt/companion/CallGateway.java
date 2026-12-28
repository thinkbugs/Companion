package com.ubt.companion;

import android.content.Context;
import android.util.Log;

import com.ubt.companion.job.CallPolicy;
import com.ubt.companion.job.TelephonyPolicy;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.atomic.AtomicInteger;

/** Backend call helpers: gateway fallback dial, device contacts lookup, call event reporting. */
public final class CallGateway {
    private static final String TAG = "UbCallGw";

    private static final ExecutorService EVENTS = Executors.newSingleThreadExecutor(
            new ThreadFactory() {
                @Override
                public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "call-events");
                    t.setDaemon(true);
                    return t;
                }
            });
    private static final AtomicInteger eventCount = new AtomicInteger();
    private static final AtomicInteger eventFailCount = new AtomicInteger();
    private static volatile JSONObject lastEvent = new JSONObject();
    private static volatile String lastEventName = "";
    private static volatile long lastEventAt = 0;
    private static volatile boolean lastEventOk = false;
    private static volatile int lastEventHttp = 0;
    private static volatile String lastEventError = "";

    private CallGateway() {
    }

    private static HttpURLConnection open(Context ctx, String url, String method,
                                          int connectMs, int readMs) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) {
            Tls.apply((javax.net.ssl.HttpsURLConnection) c);
        }
        c.setConnectTimeout(connectMs);
        c.setReadTimeout(readMs);
        c.setRequestMethod(method);
        c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        c.setRequestProperty("Accept-Encoding", "identity");
        String key = Config.deviceKey(ctx);
        if (key != null) {
            c.setRequestProperty("Authorization", "Bearer " + key);
            c.setRequestProperty("x-api-key", key);
        }
        return c;
    }

    private static String readAll(InputStream in) throws Exception {
        if (in == null) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
        String line;
        while ((line = r.readLine()) != null) {
            sb.append(line);
        }
        r.close();
        return sb.toString();
    }

    private static String deviceBase(Context ctx) {
        String base = Config.cloudBase(ctx);
        if (base == null) {
            base = "";
        }
        base = base.trim();
        while (base.endsWith("/")) {
            base = base.substring(0, base.length() - 1);
        }
        return base;
    }

    private static String pickContact(JSONArray arr, String query) {
        if (arr == null) {
            return null;
        }
        String q = query == null ? "" : query.trim();
        String contains = null;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject one = arr.optJSONObject(i);
            if (one == null) {
                continue;
            }
            String name = one.optString("name", one.optString("display_name",
                    one.optString("contact_name", one.optString("label", "")))).trim();
            String rawNum = one.optString("number", one.optString("phone",
                    one.optString("mobile", one.optString("phone_number", "")))).trim();
            String num = CallPolicy.normalizeNumber(rawNum);
            if (!TelephonyPolicy.isValidNumber(num)) {
                continue;
            }
            if (name.equals(q) || num.equals(CallPolicy.normalizeNumber(q))) {
                return num;
            }
            if (contains == null && !name.isEmpty() && !q.isEmpty()
                    && (name.contains(q) || q.contains(name))) {
                contains = num;
            }
        }
        return contains;
    }

    private static JSONArray contactsArray(JSONObject resp) {
        if (resp == null) {
            return null;
        }
        JSONArray arr = resp.optJSONArray("contacts");
        if (arr != null) {
            return arr;
        }
        arr = resp.optJSONArray("items");
        if (arr != null) {
            return arr;
        }
        Object data = resp.opt("data");
        if (data instanceof JSONArray) {
            return (JSONArray) data;
        }
        if (data instanceof JSONObject) {
            JSONObject d = (JSONObject) data;
            arr = d.optJSONArray("contacts");
            if (arr == null) {
                arr = d.optJSONArray("items");
            }
            if (arr == null) {
                arr = d.optJSONArray("list");
            }
            return arr;
        }
        return null;
    }

    /**
     * GET {cloudBase}/devices/{sn}/contacts?q=... contract lookup.
     * Returns {ok, number, matched, error?}; ok=false means the request failed (not "not found").
     */
    public static JSONObject resolveRemoteContact(Context ctx, String query) {
        JSONObject out = new JSONObject();
        HttpURLConnection c = null;
        try {
            String q = query == null ? "" : query.trim();
            String base = deviceBase(ctx);
            if (base.isEmpty()) {
                out.put("ok", false);
                out.put("code", "remote_unconfigured");
                out.put("error", "cloud_base_empty");
                return out;
            }
            String url = base + "/devices/" + URLEncoder.encode(Config.robotSn(ctx), "UTF-8")
                    + "/contacts?q=" + URLEncoder.encode(q, "UTF-8");
            c = open(ctx, url, "GET", 3000, 5000);
            int code = c.getResponseCode();
            String text = readAll(code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream());
            if (code < 200 || code >= 300) {
                out.put("ok", false);
                out.put("code", "remote_http_" + code);
                out.put("http", code);
                out.put("error", "http_" + code);
                Log.w(TAG, "contacts lookup http " + code + " q=" + q);
                return out;
            }
            JSONObject resp = text.trim().isEmpty() ? new JSONObject() : new JSONObject(text);
            JSONArray arr = contactsArray(resp);
            String num = pickContact(arr, q);
            out.put("ok", true);
            out.put("matched", num != null);
            out.put("number", num == null ? "" : num);
            out.put("count", arr == null ? 0 : arr.length());
            return out;
        } catch (Throwable e) {
            Log.w(TAG, "contacts lookup error: " + e.getMessage());
            try {
                out.put("ok", false);
                out.put("code", "remote_error");
                out.put("error", String.valueOf(e.getClass().getSimpleName() + ": " + e.getMessage()));
            } catch (Exception ignored) {
            }
            return out;
        } finally {
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private static String isoNow(long ms) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date(ms));
    }

    private static String mapNetworkEvent(String event) {
        if (event == null) {
            return "";
        }
        if ("offhook".equals(event)) {
            return "connected";
        }
        if ("call_ended".equals(event) || "hung_up".equals(event)) {
            return "ended";
        }
        if ("dial_failed".equals(event) || "hangup_failed".equals(event)) {
            return "failed";
        }
        if ("dialing".equals(event) || "ringing".equals(event)
                || "connected".equals(event) || "ended".equals(event) || "failed".equals(event)) {
            return event;
        }
        return "";
    }

    /**
     * GET {cloudBase}/devices/{sn}/emergency-contacts contract lookup.
     * Returns {ok, contacts:[{name,number,priority,relation}]} or {ok:false,error}.
     */
    public static JSONObject fetchEmergencyContacts(Context ctx) {
        JSONObject out = new JSONObject();
        HttpURLConnection c = null;
        try {
            String base = deviceBase(ctx);
            if (base.isEmpty()) {
                out.put("ok", false);
                out.put("code", "remote_unconfigured");
                out.put("error", "cloud_base_empty");
                return out;
            }
            String url = base + "/devices/" + URLEncoder.encode(Config.robotSn(ctx), "UTF-8")
                    + "/emergency-contacts";
            c = open(ctx, url, "GET", 3000, 5000);
            int code = c.getResponseCode();
            String text = readAll(code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream());
            if (code < 200 || code >= 300) {
                out.put("ok", false);
                out.put("code", "remote_http_" + code);
                out.put("http", code);
                out.put("error", "http_" + code);
                Log.w(TAG, "emergency contacts http " + code);
                return out;
            }
            JSONObject resp = text.trim().isEmpty() ? new JSONObject() : new JSONObject(text);
            JSONArray arr = contactsArray(resp);
            if (arr == null) {
                Object data = resp.opt("data");
                if (data instanceof JSONObject) {
                    arr = ((JSONObject) data).optJSONArray("contacts");
                }
            }
            out.put("ok", true);
            out.put("contacts", arr == null ? new JSONArray() : arr);
            return out;
        } catch (Throwable e) {
            Log.w(TAG, "emergency contacts error: " + e.getMessage());
            try {
                out.put("ok", false);
                out.put("code", "remote_error");
                out.put("error", String.valueOf(e.getClass().getSimpleName() + ": " + e.getMessage()));
            } catch (Exception ignored) {
            }
            return out;
        } finally {
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    /** Best-effort async POST {cloudBase}/devices/{sn}/calls/events. Never blocks voice/call flow. */
    public static void reportAsync(final Context ctx, final String event, final JSONObject fields) {
        final String mapped = mapNetworkEvent(event);
        if (ctx == null || mapped.isEmpty()) {
            return;
        }
        final Context app = ctx.getApplicationContext();
        final JSONObject extra;
        try {
            extra = fields == null ? new JSONObject() : new JSONObject(fields.toString());
        } catch (Exception e) {
            return;
        }
        long now = System.currentTimeMillis();
        try {
            extra.put("event", mapped);
            extra.put("device_sn", Config.robotSn(app));
            if (!extra.has("callId")) {
                String cid = extra.optString("call_id", "");
                if (!cid.isEmpty()) {
                    extra.put("callId", cid);
                }
            }
            if (!extra.has("call_id")) {
                String cid = extra.optString("callId", "");
                if (!cid.isEmpty()) {
                    extra.put("call_id", cid);
                }
            }
            if (!extra.has("name")) {
                extra.put("name", extra.optString("label", ""));
            }
            if (extra.has("durationMs")) {
                extra.put("durationSec", Math.max(0, extra.optLong("durationMs", 0) / 1000));
            }
            extra.put("source", "robot");
            if (!extra.has("ts")) {
                extra.put("ts", now);
            }
            if (!extra.has("timestamp")) {
                extra.put("timestamp", isoNow(now));
            }
        } catch (Exception ignored) {
        }
        EVENTS.execute(new Runnable() {
            @Override
            public void run() {
                sendEventSync(app, mapped, extra);
            }
        });
    }

    private static synchronized void sendEventSync(Context ctx, String event, JSONObject body) {
        HttpURLConnection c = null;
        int http = 0;
        boolean ok = false;
        String err = "";
        try {
            String base = deviceBase(ctx);
            if (base.isEmpty()) {
                err = "cloud_base_empty";
            } else {
                String url = base + "/devices/"
                        + URLEncoder.encode(Config.robotSn(ctx), "UTF-8") + "/calls/events";
                c = open(ctx, url, "POST", 2500, 4000);
                c.setDoOutput(true);
                OutputStream os = c.getOutputStream();
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                os.close();
                http = c.getResponseCode();
                String text = readAll(http >= 200 && http < 300 ? c.getInputStream() : c.getErrorStream());
                ok = http >= 200 && http < 300;
                if (!ok) {
                    err = "http_" + http;
                    Log.w(TAG, "call event " + event + " http " + http + " " + text);
                }
            }
        } catch (Throwable e) {
            err = String.valueOf(e.getClass().getSimpleName() + ": " + e.getMessage());
            Log.w(TAG, "call event " + event + " error: " + err);
        } finally {
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
        eventCount.incrementAndGet();
        if (!ok) {
            eventFailCount.incrementAndGet();
        }
        lastEvent = body;
        lastEventName = event;
        lastEventAt = System.currentTimeMillis();
        lastEventOk = ok;
        lastEventHttp = http;
        lastEventError = err;
        Log.i(TAG, "call event " + event + " ok=" + ok + " http=" + http);
    }

    public static JSONObject eventsStatusJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", true);
            o.put("count", eventCount.get());
            o.put("failCount", eventFailCount.get());
            o.put("lastEvent", lastEventName);
            o.put("lastEventAt", lastEventAt);
            o.put("lastEventOk", lastEventOk);
            o.put("lastEventHttp", lastEventHttp);
            o.put("lastEventError", lastEventError);
            o.put("lastEventBody", lastEvent);
        } catch (Exception ignored) {
        }
        return o;
    }

    public static JSONObject dial(Context ctx, String number, String label, String query) {
        JSONObject out = new JSONObject();
        HttpURLConnection c = null;
        try {
            String url = Config.callFallbackUrl(ctx);
            if (url == null || url.trim().isEmpty()) {
                out.put("ok", false);
                out.put("code", "gateway_failed");
                out.put("message", "手机网关地址未配置，电话没有打出去");
                return out;
            }
            JSONObject body = new JSONObject();
            body.put("device_sn", Config.robotSn(ctx));
            body.put("number", number == null ? "" : number.trim());
            body.put("label", label == null ? "" : label.trim());
            body.put("name", label == null ? "" : label.trim());
            body.put("contact", label == null ? "" : label.trim());
            body.put("query", query == null ? "" : query.trim());
            body.put("source", "companion");
            c = (HttpURLConnection) new URL(url.trim()).openConnection();
            if (c instanceof javax.net.ssl.HttpsURLConnection) {
                Tls.apply((javax.net.ssl.HttpsURLConnection) c);
            }
            c.setConnectTimeout(4500);
            c.setReadTimeout(9000);
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            c.setRequestProperty("Authorization", "Bearer " + Config.deviceKey(ctx));
            c.setRequestProperty("x-api-key", Config.deviceKey(ctx));
            c.setRequestProperty("Accept-Encoding", "identity");
            c.setDoOutput(true);
            OutputStream os = c.getOutputStream();
            os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            os.close();
            int code = c.getResponseCode();
            InputStream in = code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream();
            StringBuilder sb = new StringBuilder();
            if (in != null) {
                BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
                String line;
                while ((line = r.readLine()) != null) {
                    sb.append(line);
                }
                r.close();
            }
            if (code < 200 || code >= 300) {
                Log.w(TAG, "gateway http " + code + " " + sb);
                String errMsg = "";
                String errCode = "";
                try {
                    JSONObject err = new JSONObject(sb.toString());
                    errMsg = err.optString("message", err.optString("error", ""));
                    errCode = err.optString("code", "");
                } catch (Throwable ignored) {
                }
                out.put("ok", false);
                out.put("http", code);
                out.put("code", errCode.isEmpty() ? "gateway_failed" : errCode);
                if (errMsg != null && !errMsg.trim().isEmpty()
                        && !CallPolicy.containsEnglishFailure(errMsg)) {
                    out.put("message", errMsg.trim());
                } else {
                    out.put("message", "手机网关连不上，电话没有打出去");
                }
                return out;
            }
            JSONObject resp = new JSONObject(sb.toString());
            boolean ok = resp.optBoolean("ok", resp.optBoolean("success", true));
            String msg = resp.optString("message", resp.optString("error", ""));
            out.put("ok", ok);
            out.put("code", ok ? resp.optString("status", resp.optString("code", "gateway_dialing"))
                    : resp.optString("code", "gateway_failed"));
            if (msg != null && !msg.trim().isEmpty()) {
                out.put("message", msg.trim());
            }
            if (resp.has("call_id")) {
                out.put("call_id", resp.opt("call_id"));
            }
            if (resp.has("callId")) {
                out.put("callId", resp.opt("callId"));
            }
            return out;
        } catch (Throwable e) {
            Log.w(TAG, "gateway dial error: " + e.getMessage());
            try {
                out.put("ok", false);
                out.put("code", "gateway_failed");
                out.put("message", "手机网关连不上，电话没有打出去");
            } catch (Exception ignored) {
            }
            return out;
        } finally {
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
    }
}
