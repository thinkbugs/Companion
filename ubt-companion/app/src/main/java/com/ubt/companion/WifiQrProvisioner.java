package com.ubt.companion;

import android.content.Context;
import android.util.Log;

import com.ubt.companion.job.VisionFrameService;
import com.ubt.companion.job.WifiQrPolicy;
import com.ubt.companion.job.WifiQrSessionPolicy;

import org.json.JSONObject;

import java.util.concurrent.atomic.AtomicLong;

/** Local camera QR WiFi provisioning session (0.9.176): scan frames, decode offline, connect, report. */
public final class WifiQrProvisioner {
    private static final String TAG = "UbWifiQr";
    private static volatile WifiQrProvisioner INSTANCE;

    public static final class StartError {
        public final String code;
        public final String message;

        StartError(String code, String message) {
            this.code = code;
            this.message = message;
        }
    }

    private final Context ctx;
    private final WifiQrSessionPolicy.Session session = new WifiQrSessionPolicy.Session();
    private final Object lock = new Object();
    private final AtomicLong generation = new AtomicLong();
    private volatile String sessionId = "";
    private volatile JSONObject lastDecoded;
    private volatile JSONObject lastResult;
    private volatile Thread scanThread;

    private WifiQrProvisioner(Context ctx) {
        this.ctx = ctx.getApplicationContext();
    }

    public static WifiQrProvisioner get(Context ctx) {
        WifiQrProvisioner m = INSTANCE;
        if (m == null || m.ctx != ctx.getApplicationContext()) {
            synchronized (WifiQrProvisioner.class) {
                m = INSTANCE;
                if (m == null || m.ctx != ctx.getApplicationContext()) {
                    m = new WifiQrProvisioner(ctx);
                    INSTANCE = m;
                }
            }
        }
        return m;
    }

    public boolean isScanning() {
        return session.isScanning();
    }

    public boolean isConnecting() {
        return session.isConnecting();
    }

    public boolean isActive() {
        return session.isActive();
    }

    /** Starts a scan session; returns null on success, or a StartError. Announces prompt on success. */
    public StartError start(String sid) {
        long now = System.currentTimeMillis();
        if (CompanionService.isPrivacy()) {
            return new StartError("privacy_mode", "隐私模式开着，先关闭");
        }
        if (CallManager.isActive() || EmergencyManager.isActive()
                || CallAudioBridge.isActive() || CallController.isActive()) {
            return new StartError("busy_call", "正在通话或紧急处理中，暂时不能配网");
        }
        synchronized (lock) {
            if (session.isConnecting()) {
                return new StartError("busy", "正在连接 WiFi，请稍候");
            }
            long gen = generation.incrementAndGet();
            session.start(now);
            sessionId = sid == null || sid.trim().isEmpty() ? "qr-" + now : sid.trim();
            lastDecoded = null;
            lastResult = null;
            final long myGen = gen;
            Thread t = new Thread(new Runnable() {
                @Override
                public void run() {
                    scanLoop(myGen);
                }
            }, "wifi-qr-scan");
            t.setDaemon(true);
            scanThread = t;
            t.start();
        }
        CloudAgent.onWifiQrPrompt();
        Log.i(TAG, "qr scan start session=" + sessionId);
        return null;
    }

    /** Cancels an active scan; returns status JSON. */
    public JSONObject cancel() {
        boolean was;
        long now = System.currentTimeMillis();
        synchronized (lock) {
            if (session.isConnecting()) {
                JSONObject r = statusJsonInternal();
                try {
                    r.put("ok", false);
                    r.put("code", "busy");
                    r.put("error", "正在连接 WiFi，请稍候");
                    r.put("message", "正在连接 WiFi，请稍候");
                } catch (Exception ignored) {
                }
                return r;
            }
            was = session.cancel(now);
            if (was) {
                generation.incrementAndGet();
                lastResult = resultJson(false, "cancelled", WifiQrSessionPolicy.CANCEL_TEXT,
                        "", "", now);
            }
        }
        if (was) {
            VisionFrameService.releaseNow();
            CloudAgent.onWifiQrResult(WifiQrSessionPolicy.CANCEL_TEXT);
            Log.i(TAG, "qr scan cancelled");
        }
        JSONObject r = statusJson();
        try {
            r.put("ok", true);
            if (!was) {
                r.put("message", "当前没有进行中的扫码配网");
            }
        } catch (Exception ignored) {
        }
        return r;
    }

    /** Local test hook: inject a QR payload into the active scanning session. */
    public JSONObject inject(String payload) {
        long now = System.currentTimeMillis();
        boolean active;
        synchronized (lock) {
            active = session.isScanning();
            if (active) {
                generation.incrementAndGet();
            }
        }
        if (!active) {
            JSONObject r = statusJson();
            try {
                r.put("ok", false);
                r.put("code", "not_scanning");
                r.put("error", "当前不在扫码配网模式");
                r.put("message", "当前不在扫码配网模式");
            } catch (Exception ignored) {
            }
            return r;
        }
        VisionFrameService.releaseNow();
        return handleDecoded(payload);
    }

    private void scanLoop(long gen) {
        try {
            while (true) {
                if (generation.get() != gen || !session.isScanning()) {
                    break;
                }
                long now = System.currentTimeMillis();
                if (session.tick(now)) {
                    onTimeout(now);
                    break;
                }
                VisionFrameService.Frame frame = VisionFrameService.next(WifiQrSessionPolicy.FRAME_WAIT_MS);
                if (generation.get() != gen || !session.isScanning()) {
                    break;
                }
                if (frame != null && frame.jpeg != null && frame.jpeg.length > 0) {
                    String payload = WifiQrDecoder.decodeJpeg(frame.jpeg);
                    if (payload != null) {
                        if (generation.get() == gen && session.isScanning()) {
                            generation.compareAndSet(gen, gen + 1);
                            VisionFrameService.releaseNow();
                            handleDecoded(payload);
                        }
                        break;
                    }
                }
                if (generation.get() != gen) {
                    break;
                }
                sleep(WifiQrSessionPolicy.FRAME_INTERVAL_MS);
            }
        } catch (Throwable t) {
            Log.w(TAG, "qr scan loop error: " + t.getClass().getSimpleName());
            long now = System.currentTimeMillis();
            session.failBeforeConnect("scan_error", "扫码配网失败，请重试", now);
            lastResult = resultJson(false, "scan_error", "扫码配网失败，请重试", "", "", now);
        } finally {
            long now = System.currentTimeMillis();
            if (session.isScanning() && session.tick(now)) {
                onTimeout(now);
            }
            VisionFrameService.releaseNow();
        }
    }

    private void onTimeout(long now) {
        if (lastResult == null || !"timeout".equals(optString(lastResult, "code", ""))) {
            lastResult = resultJson(false, "timeout", WifiQrSessionPolicy.TIMEOUT_TEXT, "", "", now);
            CloudAgent.onWifiQrResult(WifiQrSessionPolicy.TIMEOUT_TEXT);
            Log.i(TAG, "qr scan timeout");
        }
        VisionFrameService.releaseNow();
    }

    private JSONObject handleDecoded(String payload) {
        long now = System.currentTimeMillis();
        WifiQrPolicy.Result pr = WifiQrPolicy.parseWifiQr(payload);
        try {
            recordDecoded(pr, now);
            if (!pr.ok) {
                String msg = pr.message;
                boolean changed = session.failBeforeConnect(pr.code, msg, now);
                if (changed) {
                    lastResult = resultJson(false, pr.code, msg, pr.ssid, "", now);
                    CloudAgent.onWifiQrResult(msg);
                    Log.i(TAG, "qr rejected code=" + pr.code);
                } else {
                    JSONObject st = statusJson();
                    return st;
                }
                VisionFrameService.releaseNow();
                return resultOrStatus();
            }
            if (!session.beginConnect(now)) {
                // Session timed out or was cancelled before connecting.
                if (session.tick(now)) {
                    onTimeout(now);
                }
                VisionFrameService.releaseNow();
                return resultOrStatus();
            }
            VisionFrameService.releaseNow();
            String ssid = pr.ssid;
            String security = pr.security;
            boolean hidden = pr.hidden;
            JSONObject req = new JSONObject();
            try {
                req.put("ssid", ssid);
                req.put("password", new String(pr.password));
                req.put("security", security);
                req.put("hidden", hidden);
            } catch (Exception e) {
                pr.clearPassword();
                String msg = "连接 WiFi 失败";
                long done = System.currentTimeMillis();
                session.finish(false, "connect_failed", msg, done);
                lastResult = resultJson(false, "connect_failed", msg, ssid, "", done);
                CloudAgent.onWifiQrResult(msg);
                return resultOrStatus();
            }
            pr.clearPassword();
            JSONObject cr;
            try {
                cr = WifiConfigManager.get(ctx).connectJson(req, "qr");
            } catch (Throwable t) {
                cr = new JSONObject();
                try {
                    cr.put("ok", false);
                    cr.put("code", "connect_failed");
                    cr.put("error", "连接 WiFi 失败");
                } catch (Exception ignored) {
                }
            }
            try {
                req.put("password", "");
            } catch (Exception ignored) {
            }
            long done = System.currentTimeMillis();
            String outSsid = cr.optString("ssid", ssid);
            if (cr.optBoolean("ok", false)) {
                String msg = "已连接 " + outSsid;
                session.finish(true, "connected", msg, done);
                lastResult = resultJson(true, "connected", msg, outSsid, cr.optString("ip", ""), done);
                CloudAgent.onWifiQrResult(msg);
                Log.i(TAG, "qr connect ok ssid=" + outSsid);
            } else {
                String code = cr.optString("code", "connect_failed");
                String msg = cr.optString("error", cr.optString("message", "连接 WiFi 失败"));
                session.finish(false, code, msg, done);
                lastResult = resultJson(false, code, msg, outSsid, "", done);
                CloudAgent.onWifiQrResult(msg);
                Log.i(TAG, "qr connect failed code=" + code);
            }
            return resultOrStatus();
        } finally {
            pr.clearPassword();
            VisionFrameService.releaseNow();
        }
    }

    private JSONObject resultOrStatus() {
        JSONObject r = statusJson();
        JSONObject lr = lastResult;
        try {
            r.put("ok", lr != null && lr.optBoolean("ok", false));
            if (lr != null) {
                r.put("code", lr.optString("code", ""));
                r.put("error", lr.optString("message", ""));
                r.put("message", lr.optString("message", ""));
            }
        } catch (Exception ignored) {
        }
        return r;
    }

    private void recordDecoded(WifiQrPolicy.Result pr, long now) {
        try {
            JSONObject d = new JSONObject();
            d.put("isWifi", pr.isWifi);
            d.put("valid", pr.ok);
            d.put("ssid", pr.ssid);
            d.put("security", pr.security);
            d.put("hidden", pr.hidden);
            d.put("hasPassword", pr.password != null && pr.password.length > 0);
            d.put("code", pr.code);
            d.put("at", now);
            lastDecoded = d;
        } catch (Exception ignored) {
        }
    }

    private static JSONObject resultJson(boolean ok, String code, String message, String ssid,
                                         String ip, long now) {
        JSONObject r = new JSONObject();
        try {
            r.put("ok", ok);
            r.put("code", code == null ? "" : code);
            r.put("message", message == null ? "" : message);
            r.put("ssid", ssid == null ? "" : ssid);
            if (ip != null && !ip.isEmpty()) {
                r.put("ip", ip);
            }
            r.put("at", now);
        } catch (Exception ignored) {
        }
        return r;
    }

    private static String optString(JSONObject o, String key, String def) {
        return o == null ? def : o.optString(key, def);
    }

    public JSONObject statusJson() {
        synchronized (lock) {
            return statusJsonInternal();
        }
    }

    private JSONObject statusJsonInternal() {
        long now = System.currentTimeMillis();
        JSONObject o = new JSONObject();
        try {
            String st = session.state();
            if (session.isScanning() && now >= session.deadline()) {
                if (session.tick(now)) {
                    lastResult = resultJson(false, "timeout", WifiQrSessionPolicy.TIMEOUT_TEXT,
                            "", "", now);
                }
                st = session.state();
            }
            o.put("ok", true);
            o.put("state", st);
            o.put("active", session.isActive());
            o.put("sessionId", sessionId);
            o.put("remaining", session.remaining(now));
            o.put("timeoutMs", WifiQrSessionPolicy.SCAN_TIMEOUT_MS);
            o.put("startedAt", session.startedAt());
            o.put("lastDecoded", lastDecoded == null ? JSONObject.NULL : lastDecoded);
            o.put("lastResult", lastResult == null ? JSONObject.NULL : lastResult);
            o.put("lastReport", WifiReporter.lastReportJson());
        } catch (Exception ignored) {
        }
        return o;
    }

    /** Lightweight summary for health/status: no password, no full QR payload. */
    public JSONObject summaryJson() {
        long now = System.currentTimeMillis();
        JSONObject o = new JSONObject();
        try {
            String st = session.state();
            if (session.isScanning() && now >= session.deadline()) {
                if (session.tick(now)) {
                    lastResult = resultJson(false, "timeout", WifiQrSessionPolicy.TIMEOUT_TEXT,
                            "", "", now);
                }
                st = session.state();
            }
            o.put("state", st);
            o.put("active", session.isActive());
            o.put("remaining", session.remaining(now));
            JSONObject lr = lastResult;
            if (lr != null) {
                JSONObject r = new JSONObject();
                r.put("ok", lr.optBoolean("ok", false));
                r.put("code", lr.optString("code", ""));
                r.put("message", lr.optString("message", ""));
                r.put("ssid", lr.optString("ssid", ""));
                r.put("at", lr.optLong("at", 0L));
                o.put("lastResult", r);
            } else {
                o.put("lastResult", JSONObject.NULL);
            }
            JSONObject rep = WifiReporter.lastReportJson();
            o.put("lastReport", rep.length() == 0 ? JSONObject.NULL : rep);
            JSONObject ld = lastDecoded;
            if (ld != null) {
                JSONObject d = new JSONObject();
                d.put("isWifi", ld.optBoolean("isWifi", false));
                d.put("valid", ld.optBoolean("valid", false));
                d.put("ssid", ld.optString("ssid", ""));
                d.put("security", ld.optString("security", ""));
                d.put("hasPassword", ld.optBoolean("hasPassword", false));
                o.put("lastDecoded", d);
            } else {
                o.put("lastDecoded", JSONObject.NULL);
            }
        } catch (Exception ignored) {
        }
        return o;
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
