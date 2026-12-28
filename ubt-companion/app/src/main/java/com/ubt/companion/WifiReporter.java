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
import java.nio.charset.StandardCharsets;

/** Best-effort device wifi report to POST {cloudBase}/devices/{sn}/wifi/report; never includes password. */
public final class WifiReporter {
    private static final String TAG = "UbWifiReport";
    private static volatile JSONObject lastReport;

    private WifiReporter() {
    }

    public static void reportAsync(final Context ctx, final String source, final JSONObject status) {
        if (ctx == null || status == null) {
            return;
        }
        final String src = normalizeSource(source);
        final String ssid = status.optString("ssid", "");
        final String ip = status.optString("ip", "");
        final boolean connected = status.optBoolean("connected", true);
        final int rssi = status.optInt("rssi", 0);
        final int linkSpeed = status.optInt("linkSpeed", 0);
        final int frequency = status.optInt("frequency", 0);
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                reportSync(ctx, src, ssid, ip, connected, rssi, linkSpeed, frequency);
            }
        }, "wifi-report");
        t.setDaemon(true);
        t.start();
    }

    public static String normalizeSource(String source) {
        if ("qr".equals(source) || "remote".equals(source)) {
            return source;
        }
        return "local";
    }

    private static void reportSync(Context ctx, String src, String ssid, String ip,
                                   boolean connected, int rssi, int linkSpeed, int frequency) {
        long t0 = System.currentTimeMillis();
        JSONObject rec = new JSONObject();
        HttpURLConnection c = null;
        int http = 0;
        String err = "";
        boolean ok = false;
        try {
            rec.put("source", src);
            rec.put("ssid", ssid);
            rec.put("ip", ip);
            String base = Config.cloudBase(ctx);
            String sn = Config.robotSn(ctx);
            String key = Config.deviceKey(ctx);
            if (base == null || base.trim().isEmpty() || sn == null || sn.trim().isEmpty()
                    || key == null || key.trim().isEmpty()) {
                throw new IllegalStateException("report_unconfigured");
            }
            String url = base.trim() + "/devices/" + sn.trim() + "/wifi/report";
            JSONObject body = new JSONObject();
            body.put("ssid", ssid);
            body.put("ip", ip);
            body.put("connected", connected);
            body.put("rssi", rssi);
            body.put("linkSpeed", linkSpeed);
            body.put("frequency", frequency);
            body.put("source", src);
            body.put("at", System.currentTimeMillis());
            c = (HttpURLConnection) new URL(url).openConnection();
            if (c instanceof javax.net.ssl.HttpsURLConnection) {
                Tls.apply((javax.net.ssl.HttpsURLConnection) c);
            }
            c.setConnectTimeout(3000);
            c.setReadTimeout(5000);
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            c.setRequestProperty("Accept-Encoding", "identity");
            c.setRequestProperty("Authorization", "Bearer " + key);
            c.setRequestProperty("x-api-key", key);
            c.setDoOutput(true);
            byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
            OutputStream os = c.getOutputStream();
            os.write(data);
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
            }
        } catch (Throwable e) {
            err = e.getClass().getSimpleName();
        } finally {
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
        try {
            rec.put("ok", ok);
            rec.put("http", http);
            rec.put("code", ok ? "" : "report_failed");
            rec.put("error", err);
            rec.put("at", System.currentTimeMillis());
            rec.put("durationMs", System.currentTimeMillis() - t0);
            lastReport = rec;
            Log.i(TAG, "wifi report source=" + src + " ok=" + ok + " http=" + http);
        } catch (Exception ignored) {
        }
    }

    public static JSONObject lastReportJson() {
        if (lastReport == null) {
            return new JSONObject();
        }
        try {
            return new JSONObject(lastReport.toString());
        } catch (Exception e) {
            return new JSONObject();
        }
    }
}
