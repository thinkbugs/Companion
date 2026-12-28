package com.ubt.companion;

import android.content.Context;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.atomic.AtomicInteger;

/** Best-effort async reporter for robot emergency-events (0.9.164). */
public final class EmergencyReporter {
    private static final String TAG = "UbEmergencyEv";
    private static final ExecutorService EVENTS = Executors.newSingleThreadExecutor(
            new ThreadFactory() {
                @Override
                public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "emergency-events");
                    t.setDaemon(true);
                    return t;
                }
            });
    private static final AtomicInteger count = new AtomicInteger();
    private static final AtomicInteger failCount = new AtomicInteger();
    private static volatile JSONObject lastBody = new JSONObject();
    private static volatile String lastEvent = "";
    private static volatile long lastEventAt = 0;
    private static volatile boolean lastOk = false;
    private static volatile int lastHttp = 0;
    private static volatile String lastError = "";

    private EmergencyReporter() {
    }

    public static void reportAsync(final Context ctx, final String event, final JSONObject fields) {
        if (ctx == null || event == null || event.trim().isEmpty()) {
            return;
        }
        final Context app = ctx.getApplicationContext();
        final JSONObject body;
        try {
            body = fields == null ? new JSONObject() : new JSONObject(fields.toString());
        } catch (Exception e) {
            return;
        }
        try {
            body.put("event", event);
            body.put("device_sn", Config.robotSn(app));
            if (!body.has("ts")) {
                body.put("ts", System.currentTimeMillis());
            }
        } catch (Exception ignored) {
        }
        EVENTS.execute(new Runnable() {
            @Override
            public void run() {
                sendSync(app, event, body);
            }
        });
    }

    private static synchronized void sendSync(Context ctx, String event, JSONObject body) {
        HttpURLConnection c = null;
        int http = 0;
        boolean ok = false;
        String err = "";
        try {
            String base = Config.cloudBase(ctx);
            if (base == null || base.trim().isEmpty()) {
                err = "cloud_base_empty";
            } else {
                base = base.trim();
                while (base.endsWith("/")) {
                    base = base.substring(0, base.length() - 1);
                }
                String url = base + "/devices/"
                        + URLEncoder.encode(Config.robotSn(ctx), "UTF-8") + "/emergency-events";
                c = (HttpURLConnection) new URL(url).openConnection();
                if (c instanceof javax.net.ssl.HttpsURLConnection) {
                    Tls.apply((javax.net.ssl.HttpsURLConnection) c);
                }
                c.setConnectTimeout(2500);
                c.setReadTimeout(4000);
                c.setRequestMethod("POST");
                c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                c.setRequestProperty("Accept-Encoding", "identity");
                String key = Config.deviceKey(ctx);
                c.setRequestProperty("Authorization", "Bearer " + key);
                c.setRequestProperty("x-api-key", key);
                c.setDoOutput(true);
                OutputStream os = c.getOutputStream();
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                os.close();
                http = c.getResponseCode();
                InputStream in = http >= 200 && http < 300 ? c.getInputStream() : c.getErrorStream();
                StringBuilder sb = new StringBuilder();
                if (in != null) {
                    BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
                    String line;
                    while ((line = r.readLine()) != null) {
                        sb.append(line);
                    }
                    r.close();
                }
                ok = http >= 200 && http < 300;
                if (!ok) {
                    err = "http_" + http;
                    Log.w(TAG, "emergency event " + event + " http " + http + " " + sb);
                }
            }
        } catch (Throwable e) {
            err = String.valueOf(e.getClass().getSimpleName() + ": " + e.getMessage());
            Log.w(TAG, "emergency event " + event + " error: " + err);
        } finally {
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
        count.incrementAndGet();
        if (!ok) {
            failCount.incrementAndGet();
        }
        lastBody = body;
        lastEvent = event;
        lastEventAt = System.currentTimeMillis();
        lastOk = ok;
        lastHttp = http;
        lastError = err;
        Log.i(TAG, "emergency event " + event + " ok=" + ok + " http=" + http);
    }

    public static JSONObject statusJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", true);
            o.put("count", count.get());
            o.put("failCount", failCount.get());
            o.put("lastEvent", lastEvent);
            o.put("lastEventAt", lastEventAt);
            o.put("lastEventOk", lastOk);
            o.put("lastEventHttp", lastHttp);
            o.put("lastEventError", lastError);
            o.put("lastEventBody", lastBody);
        } catch (Exception ignored) {
        }
        return o;
    }
}
