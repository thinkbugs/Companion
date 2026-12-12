package com.ubt.companion.app;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.Charset;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class Bridge {
    private final MainActivity act;
    private final WebView web;
    private final WavRecorder recorder;
    private final ExecutorService pool = Executors.newFixedThreadPool(4);

    Bridge(MainActivity act, WebView web, WavRecorder recorder) {
        this.act = act;
        this.web = web;
        this.recorder = recorder;
    }

    private void cb(final String js) {
        act.runOnUiThread(new Runnable() {
            public void run() {
                web.evaluateJavascript(js, null);
            }
        });
    }

    static String jsStr(String s) {
        if (s == null) return "null";
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case '\t': b.append("\\t"); break;
                case '\u2028': b.append("\\u2028"); break;
                case '\u2029': b.append("\\u2029"); break;
                default:
                    if (c < 0x20) b.append(String.format("\\u%04x", (int) c));
                    else b.append(c);
            }
        }
        return b.append('"').toString();
    }

    @JavascriptInterface
    public boolean isNative() { return true; }

    @JavascriptInterface
    public String androidVersion() { return Build.VERSION.RELEASE; }

    @JavascriptInterface
    public void setChrome(String json) { act.applyChrome(json); }

    @JavascriptInterface
    public void setTabs(String json) { act.applyTabs(json); }

    @JavascriptInterface
    public void setTab(int idx) { act.selectTab(idx); }

    @JavascriptInterface
    public void http(final String id, final String payload) {
        pool.execute(new Runnable() {
            public void run() { doHttp(id, payload); }
        });
    }

    private void doHttp(String id, String payloadJson) {
        HttpURLConnection conn = null;
        try {
            JSONObject p = new JSONObject(payloadJson);
            String url = p.getString("url");
            String method = p.optString("method", "GET");
            boolean binary = p.optBoolean("binary", false);
            int timeout = p.optInt("timeout", 20000);
            if (timeout < 5000) timeout = 5000;
            if (timeout > 180000) timeout = 180000;

            URL u = new URL(url);
            conn = (HttpURLConnection) u.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(timeout);
            conn.setInstanceFollowRedirects(true);
            conn.setUseCaches(false);

            JSONObject headers = p.optJSONObject("headers");
            if (headers != null) {
                Iterator<String> it = headers.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    String v = headers.optString(k, "");
                    if (k != null && k.length() > 0) conn.setRequestProperty(k, v);
                }
            }
            if (conn.getRequestProperty("Accept") == null) conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Connection", "close");

            String body = p.optString("body", null);
            if (body != null && !"GET".equals(method) && !"HEAD".equals(method)) {
                byte[] bytes = body.getBytes(Charset.forName("UTF-8"));
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(bytes.length);
                OutputStream out = conn.getOutputStream();
                out.write(bytes);
                out.flush();
                out.close();
            }

            int status = conn.getResponseCode();
            InputStream in = null;
            try { in = conn.getInputStream(); } catch (Exception e) { in = conn.getErrorStream(); }
            byte[] data = in == null ? new byte[0] : readAll(in);
            if (in != null) in.close();

            if (binary) {
                String b64 = Base64.encodeToString(data, Base64.NO_WRAP);
                cb("window.__httpCb(" + jsStr(id) + "," + status + ",true," + jsStr(b64) + ",\"\")");
            } else {
                String text = new String(data, Charset.forName("UTF-8"));
                cb("window.__httpCb(" + jsStr(id) + "," + status + ",false," + jsStr(text) + ",\"\")");
            }
        } catch (Exception e) {
            String msg = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
            cb("window.__httpCb(" + jsStr(id) + ",0,false,\"\", " + jsStr(msg) + ")");
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        return bos.toByteArray();
    }

    @JavascriptInterface
    public void clipboard(final String text) {
        act.runOnUiThread(new Runnable() {
            public void run() {
                ClipboardManager cm = (ClipboardManager) act.getSystemService(Context.CLIPBOARD_SERVICE);
                cm.setPrimaryClip(ClipData.newPlainText("云班长", text == null ? "" : text));
            }
        });
    }

    @JavascriptInterface
    public void share(final String base64, final String name, final String mime) {
        pool.execute(new Runnable() {
            public void run() {
                try {
                    byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                    ContentValues cv = new ContentValues();
                    cv.put(MediaStore.Downloads.DISPLAY_NAME, name);
                    cv.put(MediaStore.Downloads.MIME_TYPE, mime);
                    cv.put(MediaStore.Downloads.RELATIVE_PATH, "Download/云班长");
                    Uri uri = act.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    if (uri == null) return;
                    OutputStream out = act.getContentResolver().openOutputStream(uri);
                    out.write(bytes);
                    out.close();
                    Intent send = new Intent(Intent.ACTION_SEND);
                    send.setType(mime);
                    send.putExtra(Intent.EXTRA_STREAM, uri);
                    send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    act.startActivity(Intent.createChooser(send, "导出文件"));
                } catch (Exception e) {
                    android.util.Log.w("UbtShell", "share: " + e.getMessage());
                }
            }
        });
    }

    @JavascriptInterface
    public void pickImage(String id) { act.startPick(id); }

    @JavascriptInterface
    public void checkMic(String id) { act.checkMic(id); }

    @JavascriptInterface
    public void requestMic(String id) { act.requestMic(id); }

    @JavascriptInterface
    public void startRecord(int sampleRate, int maxMs) { act.startRecording(sampleRate, maxMs); }

    @JavascriptInterface
    public void stopRecord() { act.stopRecording(); }

    @JavascriptInterface
    public void exitApp() {
        act.runOnUiThread(new Runnable() {
            public void run() { act.finish(); }
        });
    }
}
