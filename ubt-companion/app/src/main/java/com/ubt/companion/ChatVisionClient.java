package com.ubt.companion;

import android.content.Context;
import android.util.Base64;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Device vision detect HTTP client: POST {cloudBase}/devices/{sn}/vision/detect (0.9.170+). */
public final class ChatVisionClient {
    private static final String TAG = "UbChatVision";

    private ChatVisionClient() {
    }

    /**
     * Tries primary Config.visionDetectUrl then optional Config.visionDetectFallbackUrl.
     * Returns {ok, http, body, via} or {ok:false, http, code, error}. Never fabricates detections.
     */
    public static JSONObject detect(Context ctx, byte[] jpeg, double conf) {
        String primary = Config.visionDetectUrl(ctx);
        JSONObject r = tryUrl(ctx, primary, jpeg, conf);
        if (r.optBoolean("ok", false)) {
            try {
                r.put("via", "primary");
            } catch (Exception ignored) {
            }
            return r;
        }
        String fb = Config.visionDetectFallbackUrl(ctx);
        if (fb != null && !fb.trim().isEmpty() && !fb.trim().equals(primary == null ? "" : primary.trim())) {
            Log.i(TAG, "primary vision failed code=" + r.optString("code", "")
                    + " http=" + r.optInt("http", 0) + ", trying fallback");
            JSONObject r2 = tryUrl(ctx, fb.trim(), jpeg, conf);
            if (r2.optBoolean("ok", false)) {
                try {
                    r2.put("via", "fallback");
                } catch (Exception ignored) {
                }
                return r2;
            }
            try {
                r2.put("primaryHttp", r.optInt("http", 0));
                r2.put("primaryCode", r.optString("code", ""));
            } catch (Exception ignored) {
            }
            return r2;
        }
        return r;
    }

    private static JSONObject tryUrl(Context ctx, String url, byte[] jpeg, double conf) {
        JSONObject out = new JSONObject();
        HttpURLConnection c = null;
        try {
            if (url == null || url.trim().isEmpty()) {
                out.put("ok", false);
                out.put("http", 0);
                out.put("code", "vision_unconfigured");
                out.put("error", "vision url empty");
                return out;
            }
            JSONObject body = new JSONObject();
            body.put("imageBase64", Base64.encodeToString(jpeg, Base64.NO_WRAP));
            body.put("conf", conf);
            c = (HttpURLConnection) new URL(url.trim()).openConnection();
            if (c instanceof javax.net.ssl.HttpsURLConnection) {
                Tls.apply((javax.net.ssl.HttpsURLConnection) c);
            }
            c.setConnectTimeout(3500);
            c.setReadTimeout(15000);
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            c.setRequestProperty("Accept-Encoding", "identity");
            String key = Config.deviceKey(ctx);
            c.setRequestProperty("Authorization", "Bearer " + key);
            c.setRequestProperty("x-api-key", key);
            c.setDoOutput(true);
            byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
            OutputStream os = c.getOutputStream();
            os.write(data);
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
            out.put("http", code);
            if (code < 200 || code >= 300) {
                Log.w(TAG, "vision detect http " + code + " " + sb);
                out.put("ok", false);
                out.put("code", "http_" + code);
                out.put("error", "http_" + code);
                return out;
            }
            JSONObject resp = sb.toString().trim().isEmpty() ? new JSONObject() : new JSONObject(sb.toString());
            out.put("ok", true);
            out.put("body", resp);
            return out;
        } catch (java.net.SocketTimeoutException te) {
            Log.w(TAG, "vision detect timeout: " + te.getMessage());
            try {
                out.put("ok", false);
                out.put("http", 0);
                out.put("code", "timeout");
                out.put("error", "timeout");
            } catch (Exception ignored) {
            }
            return out;
        } catch (Throwable e) {
            Log.w(TAG, "vision detect error: " + e.getMessage());
            try {
                out.put("ok", false);
                out.put("http", 0);
                out.put("code", "network_error");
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
}
