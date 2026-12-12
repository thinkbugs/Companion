package com.ubt.companion;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;
import android.util.Log;

import com.ubt.companion.mini.MiniChannel;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.HttpURLConnection;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/** Tiny authenticated HTTP console for LAN control. */
public final class WebConsole {
    private static final String TAG = "UbWeb";
    public static volatile String URL = "";

    private final Context ctx;
    private final MiniChannel channel;
    private final MusicPlayer music;
    private final String token;
    private volatile ServerSocket server;
    private volatile boolean running;

    public WebConsole(Context ctx, MiniChannel channel, MusicPlayer music) {
        this.ctx = ctx;
        this.channel = channel;
        this.music = music;
        this.token = Config.webToken(ctx);
    }

    public void start(int port) {
        for (int p = port; p < port + 4; p++) {
            try {
                ServerSocket ss = new ServerSocket(p);
                ss.setReuseAddress(true);
                server = ss;
                running = true;
                URL = "http://" + ip() + ":" + p + "/?t=" + token;
                Log.i(TAG, "console " + URL);
                Thread t = new Thread(new Runnable() {
                    @Override
                    public void run() {
                        acceptLoop();
                    }
                }, "web-console");
                t.setDaemon(true);
                t.start();
                return;
            } catch (Exception e) {
                Log.w(TAG, "bind " + p + " failed: " + e.getMessage());
            }
        }
    }

    public void stop() {
        running = false;
        try {
            if (server != null) {
                server.close();
            }
        } catch (Exception ignored) {
        }
        server = null;
    }

    private void acceptLoop() {
        while (running) {
            try {
                final Socket socket = server.accept();
                Thread t = new Thread(new Runnable() {
                    @Override
                    public void run() {
                        handle(socket);
                    }
                }, "web-conn");
                t.setDaemon(true);
                t.start();
            } catch (Exception e) {
                if (running) {
                    Log.w(TAG, "accept: " + e.getMessage());
                }
            }
        }
    }

    private void handle(Socket socket) {
        try {
            socket.setSoTimeout(8000);
            InputStream in = socket.getInputStream();
            BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
            String request = reader.readLine();
            if (request == null) {
                return;
            }
            String[] parts = request.split(" ");
            String method = parts.length > 0 ? parts[0] : "GET";
            String path = parts.length > 1 ? parts[1] : "/";
            Map<String, String> headers = new HashMap<String, String>();
            String line;
            int length = 0;
            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx > 0) {
                    String key = line.substring(0, idx).trim().toLowerCase();
                    String value = line.substring(idx + 1).trim();
                    headers.put(key, value);
                    if ("content-length".equals(key)) {
                        try {
                            length = Integer.parseInt(value);
                        } catch (Exception ignored) {
                        }
                    }
                }
            }
            String query = "";
            int q = path.indexOf('?');
            if (q >= 0) {
                query = path.substring(q + 1);
                path = path.substring(0, q);
            }
            String body = "";
            String transferEncoding = headers.get("transfer-encoding");
            if (transferEncoding != null && transferEncoding.toLowerCase().contains("chunked")) {
                body = readChunked(reader);
            } else if (length > 0) {
                StringBuilder sb = new StringBuilder();
                int chars = 0;
                while (chars < length) {
                    int ch = reader.read();
                    if (ch < 0) {
                        break;
                    }
                    sb.append((char) ch);
                    chars++;
                    if (sb.toString().getBytes(StandardCharsets.UTF_8).length >= length) {
                        break;
                    }
                }
                body = sb.toString();
            }
            Map<String, String> params = parse(query);
            String tokenGiven = params.get("t");
            if (tokenGiven == null) {
                tokenGiven = headers.get("x-token");
            }
            String remoteGiven = params.get("rt");
            boolean remotePath = path.equals("/stream.mjpg") || path.equals("/api/move")
                    || path.equals("/api/stop") || path.equals("/api/status")
                    || path.equals("/api/custom-actions") || path.equals("/api/custom-action")
                    || path.equals("/api/mic") || path.equals("/api/health")
                    || path.equals("/api/say") || path.equals("/api/volume");
            String remoteExpected = Config.remoteToken(ctx);
            boolean remoteOk = remoteGiven != null && !remoteGiven.isEmpty()
                    && remoteGiven.equals(remoteExpected);
            if (!token.equals(tokenGiven) && !(remoteOk && remotePath)) {
                respond(socket, 401, "application/json; charset=utf-8",
                        "{\"ok\":false,\"error\":\"unauthorized\"}");
                return;
            }

            if (path.equals("/stream.mjpg")) {
                socket.setSoTimeout(0);
                OutputStream out = socket.getOutputStream();
                out.write(("HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\n"
                        + "Cache-Control: no-store\r\nConnection: close\r\n\r\n")
                        .getBytes(StandardCharsets.US_ASCII));
                out.flush();
                CompanionService.rtcStop();
                boolean greetWas = Config.faceGreetEnabled(ctx);
                Config.setFaceGreetEnabled(ctx, false);
                try {
                    Thread.sleep(300);
                } catch (InterruptedException ignored) {
                }
                CompanionService.cameraAcquire();
                long start = System.currentTimeMillis();
                long lastFrame = start;
                try {
                    while (System.currentTimeMillis() - start < 600000) {
                        byte[] frame = CompanionService.cameraFrame(3000);
                        long now = System.currentTimeMillis();
                        if (frame != null) {
                            lastFrame = now;
                            String head = "--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                                    + frame.length + "\r\n\r\n";
                            out.write(head.getBytes(StandardCharsets.US_ASCII));
                            out.write(frame);
                            out.write("\r\n".getBytes(StandardCharsets.US_ASCII));
                            out.flush();
                        } else if (now - lastFrame > 10000) {
                            break;
                        }
                        try {
                            Thread.sleep(80);
                        } catch (InterruptedException e) {
                            break;
                        }
                    }
                } catch (Exception ignored) {
                } finally {
                    CompanionService.cameraRelease();
                    Config.setFaceGreetEnabled(ctx, greetWas);
                }
                return;
            }
            if (path.equals("/remote")) {
                respond(socket, 200, "text/html; charset=utf-8", remotePage());
                return;
            }
            if (path.equals("/live")) {
                respond(socket, 200, "text/html; charset=utf-8", livePage());
                return;
            }
            if (path.equals("/api/webrtc/offer")) {
                String sdp = body.isEmpty() ? params.get("sdp") : body;
                if (sdp == null || sdp.isEmpty()) {
                    respond(socket, 400, "application/json; charset=utf-8", "{\"ok\":false}");
                    return;
                }
                String answer;
                try {
                    answer = CompanionService.rtcOffer(sdp);
                } catch (Throwable e) {
                    Log.w(TAG, "rtc offer failed: " + e);
                    answer = "error: " + e;
                }
                respond(socket, 200, "application/sdp; charset=utf-8", answer);
                return;
            }
            if (path.equals("/api/webrtc/stop")) {
                CompanionService.rtcStop();
                respond(socket, 200, "application/json; charset=utf-8", "{\"ok\":true}");
                return;
            }
            if (path.equals("/api/status")) {
                JSONObject o = new JSONObject();
                o.put("ok", true);
                o.put("battery", battery());
                o.put("charging", charging());
                o.put("caption", CompanionService.SCREEN_TEXT);
                o.put("status", CompanionService.STATUS);
                o.put("caps", CloudAgent.capsStatus());
                try {
                    android.content.pm.PackageInfo pi = ctx.getPackageManager()
                            .getPackageInfo(ctx.getPackageName(), 0);
                    o.put("versionCode", pi.versionCode);
                    o.put("versionName", pi.versionName);
                } catch (Exception ignored) {
                }
                respond(socket, 200, "application/json; charset=utf-8", o.toString());
                return;
            }
            if (path.equals("/api/say")) {
                String text = params.get("text");
                if (text == null || text.trim().isEmpty()) {
                    respond(socket, 400, "application/json; charset=utf-8", "{\"ok\":false}");
                    return;
                }
                CloudAgent.sayNow(text.trim());
                respond(socket, 200, "application/json; charset=utf-8", "{\"ok\":true}");
                return;
            }
            if (path.equals("/api/intent")) {
                String text = params.get("text");
                if ((text == null || text.trim().isEmpty()) && body != null && !body.trim().isEmpty()) {
                    try {
                        text = new JSONObject(body).optString("text", "");
                    } catch (Exception ignored) {
                    }
                }
                if (text == null || text.trim().isEmpty()) {
                    respond(socket, 400, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"text required\"}");
                    return;
                }
                String handled = CloudAgent.debugIntent(text.trim());
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":true,\"handled\":\"" + handled + "\"}");
                return;
            }
            if (path.equals("/api/volume")) {
                double v = -1;
                try {
                    v = Double.parseDouble(params.get("value"));
                } catch (Exception ignored) {
                }
                if (v < 0 || v > 1) {
                    respond(socket, 400, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"value must be 0-1\"}");
                    return;
                }
                try {
                    android.media.AudioManager am = (android.media.AudioManager)
                            ctx.getSystemService(Context.AUDIO_SERVICE);
                    int max = am.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC);
                    int idx = (int) Math.round(v * max);
                    am.setStreamVolume(android.media.AudioManager.STREAM_MUSIC, idx, 0);
                    respond(socket, 200, "application/json; charset=utf-8",
                            "{\"ok\":true,\"idx\":" + idx + ",\"max\":" + max + "}");
                } catch (Exception e) {
                    respond(socket, 200, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"" + e.getMessage() + "\"}");
                }
                return;
            }
            if (path.equals("/api/emotion")) {
                String name = params.get("name");
                String expressionId = CloudAgent.playEmotion(name);
                if (expressionId == null) {
                    respond(socket, 404, "application/json; charset=utf-8", "{\"ok\":false,\"error\":\"emotion not found\"}");
                } else {
                    respond(socket, 200, "application/json; charset=utf-8",
                            "{\"ok\":true,\"expression\":" + org.json.JSONObject.quote(expressionId) + "}");
                }
                return;
            }
            if (path.equals("/api/voice/sample")) {
                int sec = 20;
                try {
                    sec = Integer.parseInt(params.get("sec"));
                } catch (Exception ignored) {
                }
                boolean ok = CloudAgent.startVoiceSample(sec);
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":" + ok + ",\"seconds\":" + sec + "}");
                return;
            }
            if (path.equals("/api/voice/sample/status")) {
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":true,\"sampling\":" + CloudAgent.isVoiceSampling()
                                + ",\"bytes\":" + CloudAgent.voiceSampleBytes() + "}");
                return;
            }
            if (path.equals("/api/voice/sample.wav")) {
                File f = CloudAgent.voiceSampleFile();
                if (f == null || !f.isFile()) {
                    respond(socket, 404, "application/json; charset=utf-8", "{\"ok\":false}");
                    return;
                }
                byte[] data;
                FileInputStream fin = null;
                try {
                    fin = new FileInputStream(f);
                    ByteArrayOutputStream out = new ByteArrayOutputStream((int) f.length());
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = fin.read(buf)) > 0) {
                        out.write(buf, 0, n);
                    }
                    data = out.toByteArray();
                } catch (Exception e) {
                    respond(socket, 500, "application/json; charset=utf-8", "{\"ok\":false}");
                    return;
                } finally {
                    if (fin != null) {
                        try {
                            fin.close();
                        } catch (Exception ignored) {
                        }
                    }
                }
                respondBytes(socket, 200, "audio/wav", data);
                return;
            }
            if (path.equals("/api/voice/enroll")) {
                File f = CloudAgent.voiceSampleFile();
                if (f == null || !f.isFile() || f.length() < 32000) {
                    respond(socket, 400, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"请先录制至少 1 秒的音色样本\"}");
                    return;
                }
                String key = Config.deviceKey(ctx);
                String base = Config.cloudBase(ctx);
                if (key == null || key.isEmpty() || base == null || base.isEmpty()) {
                    respond(socket, 400, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"设备未配置后台密钥\"}");
                    return;
                }
                byte[] wav;
                try {
                    wav = readAll(f);
                } catch (Exception e) {
                    respond(socket, 500, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"样本读取失败\"}");
                    return;
                }
                String url = base.endsWith("/") ? base.substring(0, base.length() - 1) : base;
                url = url + "/devices/" + Config.robotSn(ctx) + "/voice/enroll";
                int code = 0;
                String respBody = "";
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                    c.setRequestMethod("POST");
                    c.setDoOutput(true);
                    c.setConnectTimeout(8000);
                    c.setReadTimeout(180000);
                    c.setRequestProperty("Content-Type", "application/octet-stream");
                    c.setRequestProperty("Authorization", "Bearer " + key);
                    c.setFixedLengthStreamingMode(wav.length);
                    OutputStream out = c.getOutputStream();
                    out.write(wav);
                    out.flush();
                    out.close();
                    code = c.getResponseCode();
                    InputStream ris = code >= 400 ? c.getErrorStream() : c.getInputStream();
                    respBody = readText(ris);
                    c.disconnect();
                } catch (Exception e) {
                    Log.w(TAG, "voice enroll failed: " + e);
                    respond(socket, 502, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"后台连接失败\"}");
                    return;
                }
                respond(socket, 200, "application/json; charset=utf-8",
                        respBody == null || respBody.isEmpty()
                                ? "{\"ok\":false,\"error\":\"后台无响应\",\"status\":" + code + "}"
                                : respBody);
                return;
            }
            if (path.equals("/api/mic")) {
                android.media.AudioManager am = (android.media.AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
                String muteParam = params.get("mute");
                if (muteParam != null && am != null) {
                    am.setMicrophoneMute("1".equals(muteParam));
                }
                String result = "";
                String src = params.get("src");
                if (src != null) {
                    int s = 0;
                    try {
                        s = Integer.parseInt(src);
                    } catch (Exception ignored) {
                    }
                    result = CloudAgent.restartMic(s);
                }
                boolean micMute = am != null && am.isMicrophoneMute();
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":true,\"micMute\":" + micMute + ",\"result\":" + JSONObject.quote(result) + "}");
                return;
            }
            if (path.equals("/api/realtime")) {
                String on = params.get("on");
                if (on != null) {
                    boolean enabled = "1".equals(on) || "true".equalsIgnoreCase(on);
                    Config.setRealtimeEnabled(ctx, enabled);
                    if (enabled) {
                        CloudAgent.startRealtimeNow();
                    } else {
                        CloudAgent.stopRealtimeNow();
                    }
                }
                JSONObject o = new JSONObject();
                o.put("ok", true);
                o.put("enabled", Config.realtimeEnabled(ctx));
                o.put("status", CloudAgent.realtimeStatus());
                respond(socket, 200, "application/json; charset=utf-8", o.toString());
                return;
            }
            if (path.equals("/api/realtime/status")) {
                JSONObject o = new JSONObject();
                o.put("ok", true);
                o.put("enabled", Config.realtimeEnabled(ctx));
                o.put("status", CloudAgent.realtimeStatus());
                respond(socket, 200, "application/json; charset=utf-8", o.toString());
                return;
            }
            if (path.equals("/api/realtime/stop")) {
                CloudAgent.stopRealtimeNow();
                JSONObject o = new JSONObject();
                o.put("ok", true);
                o.put("enabled", Config.realtimeEnabled(ctx));
                o.put("status", CloudAgent.realtimeStatus());
                respond(socket, 200, "application/json; charset=utf-8", o.toString());
                return;
            }
            if (path.equals("/api/health")) {
                respond(socket, 200, "application/json; charset=utf-8",
                        CloudAgent.healthJson().toString());
                return;
            }
            if (path.equals("/api/custom-actions")) {
                respond(socket, 200, "application/json; charset=utf-8",
                        CloudAgent.customActionsJson().toString());
                return;
            }
            if (path.equals("/api/custom-action")) {
                JSONObject r = CloudAgent.playCustomAction(params.get("name"), "1".equals(params.get("dry")));
                respond(socket, r.optBoolean("ok") ? 200 : 409, "application/json; charset=utf-8", r.toString());
                return;
            }
            if (path.equals("/api/action")) {
                String name = params.get("name");
                if (name == null || name.trim().isEmpty()) {
                    respond(socket, 400, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"name required\"}");
                    return;
                }
                String trimmed = name.trim();
                File custom = new File("/sdcard/customize/actions/" + trimmed + ".ubx");
                if (custom.isFile() && custom.length() > 0) {
                    JSONObject r = CloudAgent.playCustomAction(trimmed, false);
                    respond(socket, r.optBoolean("ok") ? 200 : 409,
                            "application/json; charset=utf-8", r.toString());
                    return;
                }
                try {
                    MiniChannel.Result r = channel.action(trimmed);
                    String err = r.ok ? "" : ",\"error\":\"动作执行失败 code=" + r.code + "\"";
                    respond(socket, 200, "application/json; charset=utf-8",
                            "{\"ok\":" + r.ok + ",\"code\":" + r.code + err + "}");
                } catch (Exception e) {
                    respond(socket, 502, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}");
                }
                return;
            }
            if (path.equals("/api/library")) {
                String type = params.get("type");
                if (type == null || type.isEmpty()) {
                    type = "action";
                }
                JSONArray arr = ResourceLibrary.list(ctx, type, params.get("q"));
                respond(socket, 200, "application/json; charset=utf-8", arr.toString());
                return;
            }
            if (path.equals("/api/library/file")) {
                String id = params.get("id");
                File f = ResourceLibrary.fileFor(ctx, "express", id);
                if (f == null || f.length() <= 0 || f.length() > 12 * 1024 * 1024) {
                    respond(socket, 404, "application/json; charset=utf-8", "{\"ok\":false,\"error\":\"file not found\"}");
                    return;
                }
                byte[] data = new byte[(int) f.length()];
                FileInputStream fin = new FileInputStream(f);
                int off = 0;
                while (off < data.length) {
                    int n = fin.read(data, off, data.length - off);
                    if (n <= 0) break;
                    off += n;
                }
                fin.close();
                String mime = f.getName().toLowerCase().endsWith(".gif") ? "image/gif" : "application/octet-stream";
                respondBytes(socket, 200, mime, data);
                return;
            }
            if (path.equals("/api/library/play")) {
                String type = params.get("type");
                String id = params.get("id");
                if (type == null || type.isEmpty()) {
                    type = "action";
                }
                if (id == null || id.trim().isEmpty()) {
                    respond(socket, 400, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"id required\"}");
                    return;
                }
                try {
                    MiniChannel.Result r;
                    if ("behavior".equals(type)) {
                        r = channel.behavior(id.trim(), true);
                    } else if ("express".equals(type) || "expression".equals(type)) {
                        r = channel.expression(id.trim());
                    } else {
                        r = channel.action(id.trim());
                    }
                    String kind = ("behavior".equals(type) || "express".equals(type)
                            || "expression".equals(type)) ? "表情/动作" : "动作";
                    String err = r.ok ? ""
                            : ",\"error\":\"" + kind + "执行失败 code=" + r.code + "\"";
                    respond(socket, 200, "application/json; charset=utf-8",
                            "{\"ok\":" + r.ok + ",\"code\":" + r.code + err + "}");
                } catch (Exception e) {
                    respond(socket, 502, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}");
                }
                return;
            }
            if (path.equals("/api/screen")) {
                CompanionService.SCREEN_TEXT = params.get("text") == null ? "" : params.get("text");
                respond(socket, 200, "application/json; charset=utf-8", "{\"ok\":true}");
                return;
            }
            if (path.equals("/api/stop")) {
                CloudAgent.stopOutput();
                respond(socket, 200, "application/json; charset=utf-8", "{\"ok\":true}");
                return;
            }
            if (path.equals("/api/reminders")) {
                JSONArray arr = new JSONArray();
                for (Reminder r : ReminderStore.list(ctx)) {
                    arr.put(r.toJson());
                }
                respond(socket, 200, "application/json; charset=utf-8", arr.toString());
                return;
            }
            if (path.equals("/api/reminder/add")) {
                long at = 0;
                try {
                    at = Long.parseLong(params.get("at"));
                } catch (Exception ignored) {
                }
                String text = params.get("text");
                if (at <= System.currentTimeMillis() || text == null || text.trim().isEmpty()) {
                    respond(socket, 400, "application/json; charset=utf-8", "{\"ok\":false}");
                    return;
                }
                String repeat = params.get("repeat");
                if (repeat == null || repeat.isEmpty()) {
                    repeat = Reminder.REPEAT_NONE;
                }
                Reminder r = new Reminder(System.currentTimeMillis() * 1000L + (long) (Math.random() * 1000),
                        at, text.trim(), repeat);
                ReminderStore.put(ctx, r);
                ReminderScheduler.schedule(ctx, r);
                respond(socket, 200, "application/json; charset=utf-8", "{\"ok\":true,\"id\":" + r.id + "}");
                return;
            }
            if (path.equals("/api/reminder/delete")) {
                long id = 0;
                try {
                    id = Long.parseLong(params.get("id"));
                } catch (Exception ignored) {
                }
                boolean removed = ReminderStore.delete(ctx, id);
                ReminderScheduler.cancel(ctx, id);
                respond(socket, 200, "application/json; charset=utf-8", "{\"ok\":" + removed + "}");
                return;
            }
            if (path.equals("/api/music/list")) {
                JSONArray arr = new JSONArray();
                for (String name : music.list()) {
                    arr.put(name);
                }
                respond(socket, 200, "application/json; charset=utf-8", arr.toString());
                return;
            }
            if (path.equals("/api/music/play-title")) {
                String title = params.get("title");
                if (title == null || title.trim().isEmpty()) {
                    respond(socket, 400, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"title required\"}");
                    return;
                }
                String file = CompanionService.resolveMusic(title.trim());
                if (file == null) {
                    respond(socket, 404, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"没有找到这首歌\"}");
                    return;
                }
                String r = CompanionService.playMusic(file);
                JSONObject o = new JSONObject();
                try {
                    o.put("ok", "ok".equals(r));
                    o.put("file", file);
                    o.put("title", CompanionService.musicTitle(file));
                    if (!"ok".equals(r)) {
                        o.put("error", r);
                    }
                } catch (Exception ignored) {
                }
                respond(socket, 200, "application/json; charset=utf-8", o.toString());
                return;
            }
            if (path.equals("/api/music/index")) {
                File idx = new File(music.dir(), "index.json");
                if ("POST".equalsIgnoreCase(method)) {
                    if (body == null || body.trim().isEmpty()) {
                        respond(socket, 400, "application/json; charset=utf-8",
                                "{\"ok\":false,\"error\":\"json body required\"}");
                        return;
                    }
                    if (body.length() > 65536) {
                        respond(socket, 413, "application/json; charset=utf-8",
                                "{\"ok\":false,\"error\":\"index too large\"}");
                        return;
                    }
                    try {
                        new JSONObject(body);
                    } catch (Exception e) {
                        respond(socket, 400, "application/json; charset=utf-8",
                                "{\"ok\":false,\"error\":\"invalid json\"}");
                        return;
                    }
                    File tmp = new File(music.dir(), "index.json.tmp");
                    java.io.FileOutputStream fos = new java.io.FileOutputStream(tmp);
                    try {
                        fos.write(body.getBytes(StandardCharsets.UTF_8));
                    } finally {
                        fos.close();
                    }
                    if (idx.exists()) {
                        idx.delete();
                    }
                    boolean ok = tmp.renameTo(idx);
                    respond(socket, ok ? 200 : 500, "application/json; charset=utf-8",
                            "{\"ok\":" + ok + ",\"bytes\":" + body.length() + "}");
                    return;
                }
                String text = "{\"tracks\":[]}";
                if (idx.isFile()) {
                    byte[] data = new byte[(int) idx.length()];
                    FileInputStream fin = new FileInputStream(idx);
                    int off = 0;
                    while (off < data.length) {
                        int n = fin.read(data, off, data.length - off);
                        if (n <= 0) break;
                        off += n;
                    }
                    fin.close();
                    text = new String(data, 0, off, StandardCharsets.UTF_8);
                }
                respond(socket, 200, "application/json; charset=utf-8", text);
                return;
            }
            if (path.equals("/api/music/status")) {
                JSONObject o = new JSONObject();
                try {
                    boolean playing = CompanionService.isMusicPlaying();
                    String file = CompanionService.currentMusic();
                    o.put("ok", true);
                    o.put("playing", playing);
                    o.put("file", file);
                    o.put("title", file.isEmpty() ? "" : CompanionService.musicTitle(file));
                    o.put("positionMs", playing ? CompanionService.musicPositionMs() : 0);
                    o.put("durationMs", playing ? CompanionService.musicDurationMs() : 0);
                    o.put("ducked", CompanionService.musicDucked());
                } catch (Exception e) {
                    try {
                        o.put("ok", false);
                        o.put("error", e.getMessage());
                    } catch (Exception ignored) {
                    }
                }
                respond(socket, 200, "application/json; charset=utf-8", o.toString());
                return;
            }
            if (path.equals("/api/music/play")) {
                String name = params.get("name");
                String result = music.play(name);
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":" + ("ok".equals(result)) + ",\"detail\":\"" + result + "\"}");
                return;
            }
            if (path.equals("/api/music/stop")) {
                music.stop();
                respond(socket, 200, "application/json; charset=utf-8", "{\"ok\":true}");
                return;
            }
            if (path.equals("/api/music/fetch")) {
                String name = params.get("name");
                String url = params.get("url");
                if (name != null) {
                    name = name.trim();
                }
                if (name == null || !name.matches("[A-Za-z0-9_.-]{1,80}")
                        || url == null
                        || !(url.startsWith("http://") || url.startsWith("https://"))) {
                    respond(socket, 400, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"name/url required\"}");
                    return;
                }
                if (name.toLowerCase().endsWith(".mp3")) {
                    name = name.substring(0, name.length() - 4);
                }
                File target = new File(music.dir(), name + ".mp3");
                File tmp = new File(music.dir(), name + ".part");
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                    if (c instanceof javax.net.ssl.HttpsURLConnection) {
                        Tls.apply((javax.net.ssl.HttpsURLConnection) c);
                    }
                    c.setConnectTimeout(10000);
                    c.setReadTimeout(30000);
                    c.setInstanceFollowRedirects(true);
                    int code = c.getResponseCode();
                    if (code < 200 || code >= 300) {
                        respond(socket, 502, "application/json; charset=utf-8",
                                "{\"ok\":false,\"error\":\"fetch http " + code + "\"}");
                        return;
                    }
                    long total = 0;
                    InputStream is = new java.io.BufferedInputStream(c.getInputStream());
                    java.io.FileOutputStream fos = new java.io.FileOutputStream(tmp);
                    byte[] buf = new byte[16384];
                    try {
                        int n;
                        while ((n = is.read(buf)) > 0) {
                            total += n;
                            if (total > 20L * 1024 * 1024) {
                                throw new IllegalStateException("audio too large");
                            }
                            fos.write(buf, 0, n);
                        }
                    } finally {
                        try { fos.close(); } catch (Exception ignored) {}
                        try { is.close(); } catch (Exception ignored) {}
                    }
                    if (total <= 0 || !tmp.isFile()) {
                        tmp.delete();
                        respond(socket, 502, "application/json; charset=utf-8",
                                "{\"ok\":false,\"error\":\"empty audio\"}");
                        return;
                    }
                    if (target.exists()) {
                        target.delete();
                    }
                    if (!tmp.renameTo(target)) {
                        tmp.delete();
                        respond(socket, 500, "application/json; charset=utf-8",
                                "{\"ok\":false,\"error\":\"save failed\"}");
                        return;
                    }
                    respond(socket, 200, "application/json; charset=utf-8",
                            "{\"ok\":true,\"bytes\":" + total + ",\"name\":\"" + name + "\"}");
                } catch (Exception e) {
                    tmp.delete();
                    respond(socket, 502, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}");
                }
                return;
            }
            if (path.equals("/api/vision/photo")) {
                VisionService.Result r = CompanionService.capturePhoto();
                JSONObject o = new JSONObject();
                try {
                    o.put("ok", r.error == null || r.error.isEmpty());
                    o.put("faces", r.faces);
                    o.put("path", r.path);
                    o.put("error", r.error);
                } catch (Exception ignored) {
                }
                respond(socket, 200, "application/json; charset=utf-8", o.toString());
                return;
            }
            if (path.equals("/api/vision/watch")) {
                boolean on = "1".equals(params.get("on")) || "true".equalsIgnoreCase(params.get("on"));
                if (on) {
                    CompanionService.startWatch();
                } else {
                    CompanionService.stopWatch();
                }
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":true,\"watching\":" + CompanionService.isWatching() + "}");
                return;
            }
            if (path.equals("/api/vision/state")) {
                JSONObject o = new JSONObject();
                try {
                    o.put("watching", CompanionService.isWatching());
                    o.put("faces", CompanionService.lastFaces());
                } catch (Exception ignored) {
                }
                respond(socket, 200, "application/json; charset=utf-8", o.toString());
                return;
            }
            if (path.equals("/api/face/list")) {
                JSONObject o = new JSONObject();
                JSONArray a = new JSONArray();
                try {
                    for (MiniChannel.FaceInfo f : channel.getRegisterFaces()) {
                        JSONObject item = new JSONObject();
                        item.put("id", f.id);
                        item.put("name", f.name);
                        a.put(item);
                    }
                    o.put("ok", true);
                } catch (Exception e) {
                    o.put("ok", false);
                    o.put("error", e.getMessage());
                }
                o.put("faces", a);
                respond(socket, 200, "application/json; charset=utf-8", o.toString());
                return;
            }
            if (path.equals("/api/face/count")) {
                int n = channel.faceCount(6000);
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":" + (n >= 0) + ",\"count\":" + n + "}");
                return;
            }
            if (path.equals("/api/face/who")) {
                JSONObject o = new JSONObject();
                JSONArray a = new JSONArray();
                try {
                    for (MiniChannel.FaceInfo f : channel.faceRecognise(6000)) {
                        JSONObject item = new JSONObject();
                        item.put("id", f.id);
                        item.put("name", f.name);
                        a.put(item);
                    }
                    o.put("ok", true);
                } catch (Exception e) {
                    o.put("ok", false);
                    o.put("error", e.getMessage());
                }
                o.put("faces", a);
                respond(socket, 200, "application/json; charset=utf-8", o.toString());
                return;
            }
            if (path.equals("/api/face/register")) {
                String name = params.get("name");
                if (name == null || name.trim().isEmpty()) {
                    respond(socket, 400, "application/json; charset=utf-8", "{\"ok\":false,\"error\":\"name required\"}");
                    return;
                }
                FaceStore.Result r = FaceStore.register(ctx, name.trim());
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":" + (r.code == 0) + ",\"code\":" + r.code
                                + ",\"detail\":\"" + r.describe() + "\",\"id\":\"" + r.id + "\"}");
                return;
            }
            if (path.equals("/api/face/forget")) {
                String id = params.get("id");
                if (id == null || id.trim().isEmpty()) {
                    respond(socket, 400, "application/json; charset=utf-8", "{\"ok\":false,\"error\":\"id required\"}");
                    return;
                }
                FaceStore.Result r = FaceStore.delete(ctx, id.trim());
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":" + (r.code == 0) + ",\"code\":" + r.code + "}");
                return;
            }
            if (path.equals("/api/update/url")) {
                String u = params.get("u");
                Config.setUpdateUrl(ctx, u);
                respond(socket, 200, "application/json; charset=utf-8", "{\"ok\":true}");
                return;
            }
            if (path.equals("/api/update/check")) {
                Updater.Result r = Updater.check(ctx);
                JSONObject o = new JSONObject();
                String detail = "";
                try {
                    o.put("ok", r.ok);
                    o.put("status", r.status);
                    o.put("version", r.version);
                    o.put("path", r.path);
                    o.put("error", r.error);
                    if (r.ok && ("1".equals(params.get("install")) || "true".equals(params.get("install")))) {
                        detail = Updater.install(ctx, new java.io.File(r.path), r.code);
                        o.put("install", detail);
                    }
                } catch (Exception ignored) {
                }
                respond(socket, 200, "application/json; charset=utf-8", o.toString());
                return;
            }
            if (path.equals("/api/plugin/list")) {
                respond(socket, 200, "application/json; charset=utf-8", PluginManager.list(ctx).toString());
                return;
            }
            if (path.equals("/api/plugin/install")) {
                String name = params.get("name");
                String result = PluginManager.install(ctx, name);
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":" + "launch".equals(result) + ",\"detail\":\"" + result + "\"}");
                return;
            }
            if (path.equals("/api/plugin/delete")) {
                boolean ok = PluginManager.delete(ctx, params.get("name"));
                respond(socket, 200, "application/json; charset=utf-8", "{\"ok\":" + ok + "}");
                return;
            }
            if (path.equals("/api/market")) {
                String out;
                try {
                    out = Market.list(ctx).toString();
                } catch (Exception e) {
                    JSONObject o = new JSONObject();
                    try {
                        o.put("ok", false);
                        o.put("error", String.valueOf(e.getMessage()));
                    } catch (Exception ignored) {
                    }
                    out = o.toString();
                }
                respond(socket, 200, "application/json; charset=utf-8", out);
                return;
            }
            if (path.equals("/api/market/url")) {
                Config.setMarketUrl(ctx, params.get("u"));
                respond(socket, 200, "application/json; charset=utf-8", "{\"ok\":true}");
                return;
            }
            if (path.equals("/api/market/install")) {
                String result = Market.install(ctx, params.get("id"));
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":" + "launch".equals(result) + ",\"detail\":\"" + result + "\"}");
                return;
            }
            if (path.equals("/api/wukong")) {
                if (params.get("base") != null) {
                    Config.setWukongBase(ctx, params.get("base"));
                }
                if (params.get("key") != null) {
                    Config.setWukongKey(ctx, params.get("key"));
                }
                if (params.get("device") != null) {
                    Config.setWukongDevice(ctx, params.get("device"));
                }
                String on = params.get("on");
                if (on != null && !on.isEmpty()) {
                    Config.setWukongChatEnabled(ctx, "1".equals(on) || "true".equals(on));
                }
                JSONObject o = new JSONObject();
                try {
                    String key = Config.wukongKey(ctx);
                    o.put("ok", true);
                    o.put("base", Config.wukongBase(ctx));
                    o.put("device", Config.wukongDevice(ctx));
                    o.put("chat", Config.wukongChatEnabled(ctx));
                    o.put("keyMasked", key.length() > 10
                            ? key.substring(0, 4) + "…" + key.substring(key.length() - 4)
                            : (key.isEmpty() ? "" : "…"));
                } catch (Exception ignored) {
                }
                respond(socket, 200, "application/json; charset=utf-8", o.toString());
                return;
            }
            if (path.equals("/api/cloud")) {
                String base = params.get("base");
                String key = params.get("key");
                String sn = params.get("sn");
                Config.setCloud(ctx,
                        base != null ? base : Config.cloudBase(ctx),
                        sn != null ? sn : Config.robotSn(ctx),
                        key != null ? key : Config.deviceKey(ctx));
                JSONObject o = new JSONObject();
                try {
                    String k = Config.deviceKey(ctx);
                    o.put("ok", true);
                    o.put("base", Config.cloudBase(ctx));
                    o.put("sn", Config.robotSn(ctx));
                    o.put("keyMasked", k.length() > 10
                            ? k.substring(0, 4) + "…" + k.substring(k.length() - 4)
                            : (k.isEmpty() ? "" : "…"));
                } catch (Exception ignored) {
                }
                respond(socket, 200, "application/json; charset=utf-8", o.toString());
                return;
            }
            if (path.equals("/api/motion/stop")) {
                String r = CompanionService.stopMotion();
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":" + "ok".equals(r) + ",\"detail\":" + JSONObject.quote(r) + "}");
                return;
            }
            if (path.equals("/api/move")) {
                String dir = params.get("dir");
                int direction = 0;
                if ("left".equals(dir)) {
                    direction = SafetyMonitor.DIR_LEFT;
                } else if ("right".equals(dir)) {
                    direction = SafetyMonitor.DIR_RIGHT;
                } else if ("forward".equals(dir)) {
                    direction = SafetyMonitor.DIR_FORWARD;
                } else if ("backward".equals(dir)) {
                    direction = SafetyMonitor.DIR_BACKWARD;
                }
                int step = 3;
                try {
                    step = Integer.parseInt(params.get("step"));
                } catch (Exception ignored) {
                }
                String result = direction == 0 ? "bad direction" : CompanionService.move(direction, step);
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":" + "ok".equals(result) + ",\"detail\":\"" + result + "\"}");
                return;
            }
            if (path.equals("/api/safety")) {
                String avoid = params.get("avoid");
                String stand = params.get("stand");
                String greet = params.get("greet");
                String threshold = params.get("threshold");
                if (avoid != null && !avoid.isEmpty()) {
                    Config.setSafetyAvoidanceEnabled(ctx, "1".equals(avoid) || "true".equals(avoid));
                }
                if (stand != null && !stand.isEmpty()) {
                    Config.setAutoStandEnabled(ctx, "1".equals(stand) || "true".equals(stand));
                }
                if (greet != null && !greet.isEmpty()) {
                    Config.setFaceGreetEnabled(ctx, "1".equals(greet) || "true".equals(greet));
                }
                if (threshold != null && !threshold.isEmpty()) {
                    try {
                        Config.setIrThreshold(ctx, Integer.parseInt(threshold));
                    } catch (Exception ignored) {
                    }
                }
                respond(socket, 200, "application/json; charset=utf-8", CompanionService.sensorState().toString());
                return;
            }
            if (path.equals("/api/sensor")) {
                respond(socket, 200, "application/json; charset=utf-8", CompanionService.sensorState().toString());
                return;
            }
            if (path.equals("/api/agents")) {
                try {
                    respond(socket, 200, "application/json; charset=utf-8",
                            AgentHubClient.listAgents(ctx).toString());
                } catch (Exception e) {
                    respond(socket, 200, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"" + e.getMessage() + "\"}");
                }
                return;
            }
            if (path.equals("/api/agent/tasks")) {
                try {
                    respond(socket, 200, "application/json; charset=utf-8",
                            AgentHubClient.listTasks(ctx).toString());
                } catch (Exception e) {
                    respond(socket, 200, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"" + e.getMessage() + "\"}");
                }
                return;
            }
            if (path.equals("/api/agent/task")) {
                try {
                    JSONObject r = AgentHubClient.createTask(ctx,
                            params.get("agent"), params.get("prompt"));
                    respond(socket, 200, "application/json; charset=utf-8", r.toString());
                } catch (Exception e) {
                    respond(socket, 200, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"" + e.getMessage() + "\"}");
                }
                return;
            }
            if (path.equals("/api/agent/cancel")) {
                try {
                    JSONObject r = AgentHubClient.cancelTask(ctx, params.get("id"));
                    respond(socket, 200, "application/json; charset=utf-8", r.toString());
                } catch (Exception e) {
                    respond(socket, 200, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"" + e.getMessage() + "\"}");
                }
                return;
            }
            if (path.equals("/api/volume")) {
                float v = 0.7f;
                try {
                    v = Float.parseFloat(params.containsKey("v") ? params.get("v") : "0.7");
                } catch (Exception ignored) {
                }
                MiniChannel.Result r = channel.setVolume(Math.max(0f, Math.min(1f, v)));
                respond(socket, 200, "application/json; charset=utf-8",
                        "{\"ok\":" + r.ok + ",\"code\":" + r.code + "}");
                return;
            }
            if (path.equals("/") || path.equals("/index.html")) {
                respond(socket, 200, "text/html; charset=utf-8", page());
                return;
            }
            respond(socket, 404, "application/json; charset=utf-8", "{\"ok\":false,\"error\":\"not found\"}");
        } catch (Exception e) {
            Log.w(TAG, "handle: " + e.getMessage());
        } finally {
            try {
                socket.close();
            } catch (Exception ignored) {
            }
        }
    }

    private String page() {
        String html = PAGE;
        return html.replace("%TOKEN%", token).replace("%TITLE%", "云班长控制台");
    }

    private String remotePage() {
        return REMOTE_PAGE.replace("%TOKEN%", token);
    }

    private String livePage() {
        return LIVE_PAGE.replace("%TOKEN%", token);
    }

    private static final String LIVE_PAGE = "<!DOCTYPE html><html lang=zh><head><meta charset=utf-8>"
            + "<meta name=viewport content='width=device-width,initial-scale=1'><title>云班长实时画面</title>"
            + "<style>body{margin:0;background:#0b0e14;color:#e8ecf4;font-family:system-ui,sans-serif;display:flex;flex-direction:column;align-items:center}"
            + "#v{width:100vw;max-height:78vh;background:#000;object-fit:contain}"
            + "#st{margin:10px;font-size:14px;color:#9fb3c8}"
            + ".bar{display:flex;gap:10px;padding:6px 0 14px}"
            + "button{padding:12px 18px;font-size:16px;border-radius:10px;border:0;background:#2f6fed;color:#fff;cursor:pointer}"
            + "a{color:#8fb6ff;font-size:13px}</style></head><body>"
            + "<video id=v autoplay playsinline muted></video><div id=st>正在建立 WebRTC 连接…</div>"
            + "<div class=bar><button onclick='start()'>重连</button><a href='/remote?t=%TOKEN%'>改用 MJPEG</a></div>"
            + "<script>const T='%TOKEN%';const v=document.getElementById('v');const st=document.getElementById('st');let pc=null;"
            + "function log(s){st.textContent=s}"
            + "async function start(){try{if(pc){pc.close();pc=null}v.srcObject=null;log('正在建立 WebRTC 连接…');"
            + "pc=new RTCPeerConnection({iceServers:[]});"
            + "pc.ontrack=(e)=>{v.srcObject=e.streams[0]||new MediaStream([e.track]);v.play().catch(()=>{});log('已连接（WebRTC 局域网）')};"
            + "pc.oniceconnectionstatechange=()=>{const s=pc?pc.iceConnectionState:'';if(s==='failed'||s==='disconnected')log('连接中断：'+s);else if(s==='connected')log('已连接（WebRTC 局域网）')};"
            + "pc.addTransceiver('video',{direction:'recvonly'});"
            + "const offer=await pc.createOffer();await pc.setLocalDescription(offer);"
            + "const ans=await fetch('/api/webrtc/offer?t='+T,{method:'POST',headers:{'content-type':'application/sdp'},body:offer.sdp}).then(r=>r.text());"
            + "if(ans.indexOf('error')===0){log('建立失败：'+ans);return}"
            + "await pc.setRemoteDescription({type:'answer',sdp:ans});"
            + "}catch(e){log('建立失败：'+(e&&e.message?e.message:e))}}"
            + "addEventListener('pagehide',()=>{try{navigator.sendBeacon('/api/webrtc/stop?t='+T)}catch(e){}});"
            + "start();</script></body></html>";

    private int battery() {
        try {
            Intent i = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (i == null) {
                return -1;
            }
            int level = i.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
            int scale = i.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
            return scale > 0 ? level * 100 / scale : -1;
        } catch (Exception e) {
            return -1;
        }
    }

    private boolean charging() {
        try {
            Intent i = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (i == null) {
                return false;
            }
            int status = i.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
            return status == BatteryManager.BATTERY_STATUS_CHARGING
                    || status == BatteryManager.BATTERY_STATUS_FULL;
        } catch (Exception e) {
            return false;
        }
    }

    private static String ip() {
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) {
                    continue;
                }
                for (InetAddress addr : Collections.list(ni.getInetAddresses())) {
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        String host = addr.getHostAddress();
                        if (host != null && !host.startsWith("127.")) {
                            return host;
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return "127.0.0.1";
    }

    private static byte[] readAll(File f) throws java.io.IOException {
        FileInputStream in = new FileInputStream(f);
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream((int) f.length());
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        } finally {
            try {
                in.close();
            } catch (Exception ignored) {
            }
        }
    }

    private static String readText(InputStream in) throws java.io.IOException {
        if (in == null) {
            return "";
        }
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            try {
                in.close();
            } catch (Exception ignored) {
            }
        }
    }

    private static String readChunked(BufferedReader reader) throws java.io.IOException {
        StringBuilder sb = new StringBuilder();
        while (true) {
            String line = reader.readLine();
            if (line == null) {
                break;
            }
            int size;
            try {
                size = Integer.parseInt(line.trim(), 16);
            } catch (Exception e) {
                break;
            }
            if (size <= 0) {
                reader.readLine();
                break;
            }
            char[] buf = new char[size];
            int read = 0;
            while (read < size) {
                int r = reader.read(buf, read, size - read);
                if (r < 0) {
                    break;
                }
                read += r;
            }
            sb.append(buf, 0, read);
            reader.readLine();
        }
        return sb.toString();
    }

    private static Map<String, String> parse(String query) {
        Map<String, String> map = new HashMap<String, String>();
        if (query == null || query.isEmpty()) {
            return map;
        }
        for (String pair : query.split("&")) {
            int idx = pair.indexOf('=');
            try {
                if (idx > 0) {
                    map.put(URLDecoder.decode(pair.substring(0, idx), "UTF-8"),
                            URLDecoder.decode(pair.substring(idx + 1), "UTF-8"));
                } else {
                    map.put(URLDecoder.decode(pair, "UTF-8"), "");
                }
            } catch (Exception ignored) {
            }
        }
        return map;
    }

    private static void respond(Socket socket, int code, String type, String body) {
        try {
            byte[] data = body.getBytes(StandardCharsets.UTF_8);
            OutputStream out = socket.getOutputStream();
            String head = "HTTP/1.1 " + code + " OK\r\n"
                    + "Content-Type: " + type + "\r\n"
                    + "Content-Length: " + data.length + "\r\n"
                    + "Cache-Control: no-store\r\n"
                    + "Connection: close\r\n\r\n";
            out.write(head.getBytes(StandardCharsets.US_ASCII));
            out.write(data);
            out.flush();
        } catch (Exception ignored) {
        }
    }

    private static void respondBytes(Socket socket, int code, String type, byte[] data) {
        try {
            OutputStream out = socket.getOutputStream();
            String head = "HTTP/1.1 " + code + " OK\r\n"
                    + "Content-Type: " + type + "\r\n"
                    + "Content-Length: " + data.length + "\r\n"
                    + "Cache-Control: no-store\r\n"
                    + "Connection: close\r\n\r\n";
            out.write(head.getBytes(StandardCharsets.US_ASCII));
            out.write(data);
            out.flush();
        } catch (Exception ignored) {
        }
    }

    private static final String REMOTE_PAGE = "<!DOCTYPE html><html lang=zh><head><meta charset=utf-8>"
            + "<meta name=viewport content='width=device-width,initial-scale=1'><title>云班长遥控</title>"
            + "<style>body{margin:0;background:#000;color:#fff;font-family:sans-serif;overflow:hidden}"
            + "#v{width:100vw;height:70vh;object-fit:contain;background:#111}"
            + "#st{position:fixed;top:8px;left:8px;font-size:13px;color:#8f8}"
            + ".bar{display:flex;flex-wrap:wrap;gap:10px;padding:12px;justify-content:center}"
            + "button{padding:14px 18px;font-size:17px;border-radius:10px;border:0;background:#2f6fed;color:#fff}</style></head><body>"
            + "<img id=v src='/stream.mjpg?t=%TOKEN%'><div id=st>连接中…（局域网 MJPEG）</div>"
            + "<div class=bar><button data-d=forward onclick='mvD(this)'>前进</button>"
            + "<button data-d=backward onclick='mvD(this)'>后退</button>"
            + "<button data-d=left onclick='mvD(this)'>左转</button>"
            + "<button data-d=right onclick='mvD(this)'>右转</button>"
            + "<button onclick='stopAll()'>停止</button><button onclick='reload()'>刷新画面</button></div>"
            + "<script>const T='%TOKEN%';const v=document.getElementById('v');const st=document.getElementById('st');"
            + "v.onload=()=>{st.textContent='视频已连接（局域网 MJPEG）'};"
            + "v.onerror=()=>{st.textContent='视频加载失败，2秒后重试';setTimeout(reload,2000)};"
            + "function reload(){v.src='/stream.mjpg?t='+T+'&r='+Date.now()}"
            + "function mvD(b){fetch('/api/move?dir='+b.dataset.d+'&step=2&t='+T,{method:'POST'}).then(r=>r.text()).then(t=>st.textContent=t).catch(()=>{st.textContent='移动失败'})}"
            + "function stopAll(){fetch('/api/stop?t='+T,{method:'POST'})}</script></body></html>";

    private static final String PAGE = "<!DOCTYPE html><html lang=zh><head><meta charset=utf-8>"            + "<meta name=viewport content='width=device-width,initial-scale=1'><title>%TITLE%</title>"
            + "<style>body{background:#0b0b0b;color:#eee;font-family:-apple-system,Segoe UI,sans-serif;margin:0;padding:18px}"
            + "h1{font-size:20px;margin:0 0 12px}.card{background:#171717;border-radius:14px;padding:14px;margin-bottom:12px}"
            + "button{background:#2f6fed;color:#fff;border:0;border-radius:10px;padding:10px 14px;font-size:15px;margin:4px}"
            + ".row{display:flex;flex-wrap:wrap;gap:6px}.muted{color:#999;font-size:13px}"
            + "input[type=text]{width:100%;padding:10px;border-radius:10px;border:1px solid #333;background:#0f0f0f;color:#eee;font-size:15px}"
            + "input[type=range]{width:100%} .cap{font-size:18px;min-height:28px;color:#fff}"
            + ".liblist{max-height:340px;overflow:auto;margin-top:8px;border:1px solid #2a2a2a;border-radius:10px}"
            + ".librow{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;border-bottom:1px solid #222;font-size:13px}"
            + ".librow:last-child{border-bottom:0}.libname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}"
            + ".librow button{padding:6px 10px;font-size:13px;margin:0}"
            + ".tag{font-size:11px;color:#f0a;border:1px solid #633;border-radius:6px;padding:1px 5px;margin-left:6px}</style></head><body>"
            + "<h1>%TITLE%</h1><div class=card><div class=cap id=cap>—</div><div class=muted id=meta></div></div>"
            + "<div class=card><b>语音</b><div class=row><button onclick=\"say('我在，请讲')\">唤醒</button>"
            + "<button onclick=\"post('/api/stop')\">停止</button><button onclick=\"post('/api/action?name=009')\">复位</button></div>"
            + "<div class=row style='margin-top:8px'><input id=txt type=text placeholder='输入要说的话'>"
            + "<button onclick=\"say(document.getElementById('txt').value)\">播报</button></div></div>"
            + "<div class=card><b>音色样本（克隆）</b><div class=muted>点击后清晰朗读约 20 秒，不要喊唤醒词。</div>"
            + "<div class=row style='margin-top:8px'><button onclick=recVoice()>录制 20 秒</button>"
            + "<a style='color:#8fb6ff;font-size:13px;align-self:center' href='/api/voice/sample.wav?t=%TOKEN%'>下载 WAV</a>"
            + "<button onclick=enrollVoice()>上传并克隆</button></div>"
            + "<div id=voiceSampleState class=muted style='margin-top:6px'>未录制</div></div>"
            + "<div class=card><b>全双工实时语音（实验）</b><div class=muted>克隆音色 · 可打断 · 唤醒后直接对话</div>"
            + "<div class=row style='margin-top:8px'><button onclick=rt(1)>开启</button>"
            + "<button onclick=rt(0)>关闭</button>"
            + "<span id=rtState class=muted style='align-self:center'>未开启</span></div></div>"
            + "<div class=card><b>军体拳 / 仪式</b><div class=row>"
            + "<button onclick=\"act('jq_start')\">起势</button><button onclick=\"act('jq_01')\">弓步冲拳</button>"
            + "<button onclick=\"act('jq_02')\">穿喉弹踢</button><button onclick=\"act('jq_03')\">马步横打</button>"
            + "<button onclick=\"act('cer_salute')\">敬礼</button><button onclick=\"act('cer_bow')\">鞠躬</button>"
            + "<button onclick=\"act('cer_wave')\">挥手</button><button onclick=\"act('cer_clap')\">鼓掌</button></div></div>"
            + "<div class=card><b>音量</b><input type=range min=0 max=100 value=70 onchange=\"post('/api/volume?v='+this.value/100)\"></div>"
            + "<div class=card><b>动作库</b><div class=row>"
            + "<button onclick=\"act('dance_0001')\">健康歌</button><button onclick=\"act('dance_0002')\">少林英雄</button>"
            + "<button onclick=\"act('dance_0003')\">青春修炼手册</button><button onclick=\"act('dance_0006')\">海草舞</button></div></div>"
            + "<div class=card><b>全量资源库（动作 / 行为 / 表情）</b><div class=row style='margin-top:8px'>"
            + "<select id=libtype onchange=loadLib()><option value=action>动作</option><option value=behavior>行为</option><option value=express>表情</option></select>"
            + "<input id=libq type=text placeholder='搜索名称 / ID' style='width:auto;flex:1;min-width:180px'>"
            + "<button onclick=loadLib()>搜索</button></div>"
            + "<div id=libstate class=muted style='margin-top:6px'>选择类型后加载</div>"
            + "<div id=liblist class=liblist></div></div>"
            + "<div class=card><b>提醒</b><div id=remlist class=muted>加载中…</div>"
            + "<input id=remtext type=text placeholder='提醒内容' style='margin-top:8px'>"
            + "<input id=remtime type=datetime-local style='margin-top:6px;width:100%'>"
            + "<button style='margin-top:8px' onclick=addRem()>添加提醒</button></div>"
            + "<div class=card><b>音乐</b><div id=musiclist class=muted>加载中…</div>"
            + "<button style='margin-top:8px' onclick=\"post('/api/music/stop').then(loadMusic)\">停止音乐</button></div>"
            + "<div class=card><b>视觉</b><div id=vision_state class=muted>看护关闭</div>"
            + "<div class=row style='margin-top:8px'><button onclick=photo()>拍照</button>"
            + "<button onclick=who()>看看我是谁</button>"
            + "<button onclick=watch(1)>开启看护</button><button onclick=watch(0)>关闭看护</button></div></div>"
            + "<div class=card><b>更新 / 插件</b>"
            + "<input id=upurl type=text placeholder='更新 manifest URL' style='margin-top:8px'>"
            + "<div class=row style='margin-top:8px'><button onclick=saveUp()>保存地址</button><button onclick=checkUp(0)>检查更新</button><button onclick=checkUp(1)>下载并安装</button></div>"
            + "<div id=upstate class=muted style='margin-top:6px'>未检查</div>"
            + "<div id=pluginlist class=muted style='margin-top:8px'>插件加载中…</div></div>"
            + "<div class=card><b>插件市场</b>"
            + "<input id=mkurl type=text placeholder='市场目录 URL（JSON）' style='margin-top:8px'>"
            + "<div class=row style='margin-top:8px'><button onclick=saveMk()>保存地址</button><button onclick=loadMarket()>刷新市场</button></div>"
            + "<div id=mkstate class=muted style='margin-top:6px'>市场未加载</div>"
            + "<div id=marketlist class=liblist></div></div>"
            + "<div class=card><b>运动 / 安全</b><div id=sensor class=muted>红外 - · 姿态 -</div>"
            + "<div class=row style='margin-top:8px'><button onclick=moveBtn('forward')>前进</button>"
            + "<button onclick=moveBtn('backward')>后退</button><button onclick=moveBtn('left')>左转</button>"
            + "<button onclick=moveBtn('right')>右转</button><button onclick=\"post('/api/action?name=009')\">复位</button></div>"
            + "<div class=row style='margin-top:6px'><button onclick=setSafety('avoid',1)>开避障</button>"
            + "<button onclick=setSafety('avoid',0)>关避障</button><button onclick=setSafety('stand',1)>开自动站起</button>"
            + "<button onclick=setSafety('stand',0)>关自动站起</button></div>"
            + "<button style='margin-top:8px' onclick=\"location.href='/remote?t='+T\">打开遥控视频</button>"
            + "<button style='margin-top:8px' onclick=\"location.href='/live?t='+T\">实时画面（WebRTC）</button></div>"
            + "<div class=card><b>智能体 / 派活</b>"
            + "<select id=agentselect style='width:100%;padding:10px;border-radius:10px;background:#0f0f0f;color:#eee;border:1px solid #333'></select>"
            + "<input id=agentprompt type=text placeholder='任务描述，例如：写一份总结' style='margin-top:8px'>"
            + "<button style='margin-top:8px' onclick=delegate()>派活</button>"
            + "<div id=agenttasks class=muted style='margin-top:8px'>暂无任务</div></div>"
            + "<script>const T='%TOKEN%';function post(u){return fetch(u+(u.includes('?')?'&':'?')+'t='+T,{method:'POST'}).then(r=>r.text()).then(t=>console.log(t))}"
            + "function say(x){if(x)post('/api/say?text='+encodeURIComponent(x))}function act(n){post('/api/action?name='+encodeURIComponent(n))}"
            + "function loadRem(){fetch('/api/reminders?t='+T).then(r=>r.json()).then(a=>{const b=document.getElementById('remlist');if(!a.length){b.textContent='暂无提醒';return;}"
            + "b.innerHTML=a.map(x=>'<div style=\\\"margin:6px 0\\\">'+new Date(x.at).toLocaleString()+' '+x.text+' <button onclick=\\\"delRem('+x.id+')\\\">删除</button></div>').join('')}).catch(()=>{})}"
            + "function addRem(){const t=document.getElementById('remtext').value,v=document.getElementById('remtime').value;const at=v?new Date(v).getTime():0;"
            + "if(!t||!at){alert('请填写内容和时间');return}post('/api/reminder/add?at='+at+'&text='+encodeURIComponent(t)).then(()=>{document.getElementById('remtext').value='';loadRem()})}"
            + "function delRem(id){post('/api/reminder/delete?id='+id).then(()=>loadRem())}"
            + "function loadMusic(){fetch('/api/music/list?t='+T).then(r=>r.json()).then(a=>{const b=document.getElementById('musiclist');if(!a.length){b.textContent='暂无音乐（放入 files/music）';return;}"
            + "b.innerHTML=a.map(n=>'<div style=\\\"margin:6px 0\\\">'+n+' <button data-n=\\\"'+encodeURIComponent(n)+'\\\" onclick=\\\"playMusic(decodeURIComponent(this.dataset.n))\\\">播放</button></div>').join('')}).catch(()=>{})}"
            + "function playMusic(n){post('/api/music/play?name='+encodeURIComponent(n))}"
            + "function photo(){post('/api/vision/photo').then(t=>{try{const d=JSON.parse(t);document.getElementById('vision_state').textContent=d.error?('拍照失败: '+d.error):('照片: '+d.faces+'人');}catch(e){}})}"
            + "function who(){fetch('/api/face/who?t='+T).then(r=>r.json()).then(d=>{const a=d.faces||[];document.getElementById('vision_state').textContent=a.length?('看到：'+a.map(f=>f.name||'陌生人').join('、')):'没看到人脸'}).catch(()=>{document.getElementById('vision_state').textContent='识别失败'})}"
            + "function watch(on){post('/api/vision/watch?on='+on);document.getElementById('vision_state').textContent=on?'看护开启中':'看护已关闭'}"
            + "function loadVision(){fetch('/api/vision/state?t='+T).then(r=>r.json()).then(d=>{document.getElementById('vision_state').textContent=(d.watching?'看护中':'看护关闭')+(d.faces>=0?' · 最近'+d.faces+'人':'')}).catch(()=>{})}"
            + "function saveUp(){const u=document.getElementById('upurl').value;return post('/api/update/url?u='+encodeURIComponent(u)).then(()=>{document.getElementById('upstate').textContent='地址已保存'})}"
            + "function checkUp(install){document.getElementById('upstate').textContent='检查中…';return fetch('/api/update/check?'+(install?'install=1&':'')+'t='+T).then(r=>r.json()).then(d=>{document.getElementById('upstate').textContent=(d.ok?'可更新 '+d.version+'（'+d.status+'）'+((d.install)?(' · 已拉起安装: '+d.install):''):'状态 '+d.status)+' '+(d.error||'')}).catch(()=>{document.getElementById('upstate').textContent='检查失败'})}"
            + "function loadPlugins(){fetch('/api/plugin/list?t='+T).then(r=>r.json()).then(a=>{const b=document.getElementById('pluginlist');if(!a.length){b.textContent='暂无插件';return;}"
            + "b.innerHTML=a.map(x=>'<div style=\\\"margin:6px 0\\\">'+x.name+(x.trusted?' 可信':' 不可信')+' <button data-n=\\\"'+encodeURIComponent(x.name)+'\\\" onclick=\\\"installPlugin(decodeURIComponent(this.dataset.n))\\\">安装</button></div>').join('')}).catch(()=>{})}"
            + "function installPlugin(n){post('/api/plugin/install?name='+encodeURIComponent(n)).then(t=>{document.getElementById('upstate').textContent=t;loadPlugins()})}"
            + "function moveBtn(d){post('/api/move?dir='+d+'&step=3').then(t=>{document.getElementById('sensor').textContent=t})}"
            + "function setSafety(k,v){post('/api/safety?'+k+'='+v).then(loadSensor)}"
            + "function loadSensor(){fetch('/api/sensor?t='+T).then(r=>r.json()).then(d=>{document.getElementById('sensor').textContent='红外 '+d.ir+'mm · 姿态 '+(d.posture_name||'-')+' · 避障'+(d.avoidance?'开':'关')+' · 站起'+(d.auto_stand?'开':'关')+' · 问候'+(d.face_greet?'开':'关')}).catch(()=>{})}"
            + "function loadAgents(){fetch('/api/agents?t='+T).then(r=>r.json()).then(d=>{const s=document.getElementById('agentselect');if(!s)return;s.innerHTML='';(d.agents||[]).forEach(a=>{const o=document.createElement('option');o.value=a.id;o.textContent=a.name+(a.description?'（'+a.description+'）':'');s.appendChild(o)})}).catch(()=>{})}"
            + "function delegate(){const s=document.getElementById('agentselect');const p=document.getElementById('agentprompt');if(!s||!s.value||!p.value){alert('请选择智能体并填写任务');return}"
            + "post('/api/agent/task?agent='+encodeURIComponent(s.value)+'&prompt='+encodeURIComponent(p.value)).then(()=>{p.value='';loadAgentTasks()})}"
            + "function loadAgentTasks(){fetch('/api/agent/tasks?t='+T).then(r=>r.json()).then(d=>{const b=document.getElementById('agenttasks');if(!b)return;const a=d.tasks||[];if(!a.length){b.textContent='暂无任务';return;}"
            + "b.innerHTML=a.slice(0,5).map(x=>'<div style=\\\"margin:6px 0\\\">'+x.agent+' · '+x.status+' · '+x.prompt+'<br><span class=muted>'+x.last+'</span> <button data-id=\\\"'+encodeURIComponent(x.id)+'\\\" onclick=\\\"cancelTask(decodeURIComponent(this.dataset.id))\\\">取消</button></div>').join('')}).catch(()=>{})}"
            + "function cancelTask(id){post('/api/agent/cancel?id='+encodeURIComponent(id)).then(()=>loadAgentTasks())}"
            + "function libId(o,t){if(t==='action')return o.action_id||o._id||'';if(t==='behavior')return o.behavior_id||o._id||'';return o.express_id||o.expression_id||o.id||o._id||''}"
            + "function libName(o,t){if(t==='action')return o.action_name||o.action_desc||'';if(t==='behavior')return o.behavior_name||'';return o.express_name||o.expression_name||o.name||''}"
            + "function libDanger(o,t){if(t==='action')return o.unsafe_action===1;if(t==='behavior')return o.dangerous===1;return false}"
            + "function loadLib(){const ty=document.getElementById('libtype').value;const q=document.getElementById('libq').value;const st=document.getElementById('libstate');st.textContent='加载中…';fetch('/api/library?type='+ty+'&q='+encodeURIComponent(q)+'&t='+T).then(r=>r.json()).then(a=>{const box=document.getElementById('liblist');box.innerHTML='';if(a.length&&a[0].error){st.textContent='读取失败：'+a[0].error;return}const n=Math.min(a.length,300);st.textContent='共 '+a.length+' 条'+(a.length>n?'，显示前 '+n+' 条':'');for(let i=0;i<n;i++){const o=a[i];const id=libId(o,ty);const name=libName(o,ty);const row=document.createElement('div');row.className='librow';const lab=document.createElement('div');lab.className='libname';lab.textContent=name&&name!==id?name+'  ·  '+id:(id||'未命名');if(libDanger(o,ty)){const tg=document.createElement('span');tg.className='tag';tg.textContent='危险';lab.appendChild(tg)}const btn=document.createElement('button');btn.textContent='播放';btn.onclick=()=>playLib(ty,id);row.appendChild(lab);row.appendChild(btn);box.appendChild(row)}}).catch(e=>{st.textContent='加载失败'})}"
            + "function playLib(ty,id){if(!id)return;const st=document.getElementById('libstate');st.textContent='播放中 '+id;fetch('/api/library/play?type='+ty+'&id='+encodeURIComponent(id)+'&t='+T,{method:'POST'}).then(r=>r.json()).then(d=>{st.textContent=(d.ok?'已播放 ':'播放失败 ')+id+'（code '+d.code+'）'}).catch(()=>{st.textContent='播放失败'})}"
            + "function saveMk(){const u=document.getElementById('mkurl').value;post('/api/market/url?u='+encodeURIComponent(u)).then(loadMarket)}"
            + "function loadMarket(){const b=document.getElementById('marketlist');const st=document.getElementById('mkstate');st.textContent='加载中…';fetch('/api/market?t='+T).then(r=>r.json()).then(d=>{b.innerHTML='';if(!Array.isArray(d)){st.textContent=d.error?('市场不可用：'+d.error):'市场不可用';return}if(!d.length){st.textContent='暂无插件';return}st.textContent='共 '+d.length+' 个插件';d.forEach(x=>{const row=document.createElement('div');row.className='librow';const lab=document.createElement('div');lab.className='libname';const title=document.createElement('div');title.textContent=(x.name||x.id)+' v'+(x.version||'');const tag=document.createElement('span');tag.className='tag';tag.textContent=x.installed?('已安装 '+(x.installedVersion||'')):(x.downloaded?'已下载':'未安装');title.appendChild(tag);const desc=document.createElement('div');desc.className='muted';desc.textContent=x.description||'';lab.appendChild(title);lab.appendChild(desc);const btn=document.createElement('button');btn.textContent=x.installed?'已安装':'安装';btn.disabled=!!x.installed;btn.onclick=()=>marketInstall(x.id);row.appendChild(lab);row.appendChild(btn);b.appendChild(row)})}).catch(()=>{st.textContent='市场加载失败'})}"
            + "function marketInstall(id){const st=document.getElementById('mkstate');st.textContent='下载并安装 '+id+'…';fetch('/api/market/install?id='+encodeURIComponent(id)+'&t='+T,{method:'POST'}).then(r=>r.json()).then(d=>{st.textContent=(d.ok?'已拉起安装：':'安装失败：')+d.detail;if(d.ok)setTimeout(loadMarket,9000)}).catch(()=>{st.textContent='安装请求失败'})}"
            + "function recVoice(){fetch('/api/voice/sample?sec=20&t='+T,{method:'POST'}).then(r=>r.json()).then(d=>{document.getElementById('voiceSampleState').textContent=d.ok?'录音中，请朗读 20 秒…':'启动失败'});setTimeout(()=>{fetch('/api/voice/sample/status?t='+T).then(r=>r.json()).then(d=>{document.getElementById('voiceSampleState').textContent=d.sampling?('录音中 '+Math.round(d.bytes/32000)+' 秒'):(d.bytes>1000?'录制完成，可下载':'未录制')})},21500)}"
            + "function enrollVoice(){const s=document.getElementById('voiceSampleState');s.textContent='上传并克隆中（约 30-90 秒）…';fetch('/api/voice/enroll?t='+T,{method:'POST'}).then(r=>r.json()).then(d=>{if(d.ok&&d.data){s.textContent='克隆成功：'+(d.data.voice_id||'')+'（实时：'+(d.data.realtime_voice_id||'未生成')+'）；重新开启实时语音或下一次唤醒后生效'}else{s.textContent='克隆失败：'+((d.error)||JSON.stringify(d).slice(0,140))}}).catch(()=>{s.textContent='克隆请求失败'})}"
            + "function rt(on){const s=document.getElementById('rtState');s.textContent=on?'开启中…':'关闭中…';fetch('/api/realtime?on='+on+'&t='+T,{method:'POST'}).then(r=>r.json()).then(d=>{s.textContent=(d.enabled?'已开启 · ':'已关闭 · ')+(d.status||'')}).catch(()=>{s.textContent='操作失败'})}"
            + "function rtStatus(){fetch('/api/realtime/status?t='+T).then(r=>r.json()).then(d=>{const s=document.getElementById('rtState');if(s)s.textContent=(d.enabled?'已开启 · ':'已关闭 · ')+(d.status||'')}).catch(()=>{})}"
            + "function tick(){fetch('/api/status?t='+T).then(r=>r.json()).then(d=>{document.getElementById('cap').textContent=d.caption||'—';"
            + "document.getElementById('meta').textContent=(d.versionName?('v'+d.versionName+'  '):'')+'电量 '+d.battery+'%'+(d.charging?' 充电中':'')+'  |  '+d.status}).catch(()=>{})}setInterval(tick,2000);tick();loadRem();setInterval(loadRem,5000);loadMusic();setInterval(loadMusic,10000);loadVision();setInterval(loadVision,5000);loadPlugins();setInterval(loadPlugins,15000);loadSensor();setInterval(loadSensor,3000);loadAgents();loadAgentTasks();setInterval(loadAgentTasks,3000);loadLib();loadMarket();rtStatus();setInterval(rtStatus,5000);</script></body></html>";
}
