package com.ubt.companion;

import android.content.Context;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.wifi.ScanResult;
import android.net.wifi.SupplicantState;
import android.net.wifi.WifiConfiguration;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import com.ubt.companion.job.WifiPolicy;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Android API24 WifiManager wrapper for Companion WiFi configuration (0.9.174). */
public final class WifiConfigManager {
    private static final String TAG = "UbWifi";
    public static final long CONNECT_TIMEOUT_MS = 18000L;
    public static final long ROLLBACK_TIMEOUT_MS = 8000L;
    public static final long SCAN_TIMEOUT_MS = 8000L;
    private static final long POLL_MS = 500L;

    private static volatile WifiConfigManager INSTANCE;
    private final Context ctx;
    private final WifiManager wm;
    private final Object lock = new Object();
    private volatile JSONObject lastAction;

    private WifiConfigManager(Context context) {
        this.ctx = context.getApplicationContext();
        WifiManager m = null;
        try {
            m = (WifiManager) this.ctx.getSystemService(Context.WIFI_SERVICE);
        } catch (Throwable ignored) {
        }
        this.wm = m;
    }

    public static WifiConfigManager get(Context ctx) {
        WifiConfigManager m = INSTANCE;
        if (m == null || m.ctx != ctx.getApplicationContext()) {
            synchronized (WifiConfigManager.class) {
                m = INSTANCE;
                if (m == null || m.ctx != ctx.getApplicationContext()) {
                    m = new WifiConfigManager(ctx);
                    INSTANCE = m;
                }
            }
        }
        return m;
    }

    private boolean granted(String permission) {
        try {
            if (Build.VERSION.SDK_INT >= 23) {
                return ctx.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
            }
            return ctx.checkPermission(permission, android.os.Process.myPid(), android.os.Process.myUid())
                    == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable e) {
            return false;
        }
    }

    private boolean locationEnabled() {
        try {
            LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
            if (lm != null) {
                if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
                        || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                    return true;
                }
            }
        } catch (Throwable ignored) {
        }
        try {
            int mode = Settings.Secure.getInt(ctx.getContentResolver(), Settings.Secure.LOCATION_MODE, 0);
            return mode != 0;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private JSONObject permissionJson() {
        JSONObject p = new JSONObject();
        try {
            boolean aw = granted("android.permission.ACCESS_WIFI_STATE");
            boolean cw = granted("android.permission.CHANGE_WIFI_STATE");
            boolean an = granted("android.permission.ACCESS_NETWORK_STATE");
            boolean fine = granted("android.permission.ACCESS_FINE_LOCATION");
            boolean coarse = granted("android.permission.ACCESS_COARSE_LOCATION");
            p.put("accessWifiState", aw);
            p.put("changeWifiState", cw);
            p.put("accessNetworkState", an);
            p.put("fineLocation", fine);
            p.put("coarseLocation", coarse);
            p.put("scanPermissionOk", fine || coarse);
            p.put("locationEnabled", locationEnabled());
        } catch (Throwable ignored) {
        }
        return p;
    }

    private String networkInterfaceIpv4() {
        String fallback = "";
        try {
            Enumeration<NetworkInterface> ifs = NetworkInterface.getNetworkInterfaces();
            while (ifs != null && ifs.hasMoreElements()) {
                NetworkInterface nif = ifs.nextElement();
                if (!nif.isUp() || nif.isLoopback()) {
                    continue;
                }
                String name = nif.getName() == null ? "" : nif.getName();
                Enumeration<InetAddress> addrs = nif.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (!(a instanceof Inet4Address) || a.isLoopbackAddress()) {
                        continue;
                    }
                    String ip = a.getHostAddress();
                    if (ip == null || ip.isEmpty()) {
                        continue;
                    }
                    if (name.startsWith("wlan") || name.startsWith("wifi") || name.startsWith("eth")) {
                        return ip;
                    }
                    if (fallback.isEmpty()) {
                        fallback = ip;
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        return fallback;
    }

    private String currentIp(WifiInfo info) {
        String ip = "";
        if (info != null) {
            try {
                ip = WifiPolicy.formatIpv4(info.getIpAddress());
            } catch (Throwable ignored) {
            }
        }
        if (ip.isEmpty()) {
            ip = networkInterfaceIpv4();
        }
        return ip;
    }

    private Set<String> savedSsids(JSONArray errors) {
        Set<String> set = new LinkedHashSet<String>();
        if (wm == null) {
            return set;
        }
        try {
            List<WifiConfiguration> list = wm.getConfiguredNetworks();
            if (list != null) {
                for (WifiConfiguration c : list) {
                    if (c == null) {
                        continue;
                    }
                    String s = WifiPolicy.stripSsidQuotes(c.SSID);
                    if (!s.isEmpty()) {
                        set.add(s);
                    }
                }
            }
        } catch (SecurityException se) {
            putError(errors, "读取已保存网络失败：缺少权限或系统限制");
        } catch (Throwable t) {
            putError(errors, "读取已保存网络失败：" + t.getClass().getSimpleName());
        }
        return set;
    }

    private static void putError(JSONArray errors, String msg) {
        if (errors == null || msg == null || msg.isEmpty()) {
            return;
        }
        try {
            errors.put(msg);
        } catch (Throwable ignored) {
        }
    }

    private JSONObject baseJson() {
        JSONObject o = new JSONObject();
        JSONObject perms = permissionJson();
        try {
            o.put("ok", true);
            o.put("supported", wm != null);
            o.put("enabled", wm != null && wm.isWifiEnabled());
            o.put("connected", false);
            o.put("ssid", "");
            o.put("ip", "");
            o.put("rssi", 0);
            o.put("linkSpeed", 0);
            o.put("frequency", 0);
            o.put("savedNetworks", new JSONArray());
            o.put("permissions", perms);
            o.put("scanPermissionOk", perms.optBoolean("scanPermissionOk", false));
            o.put("errors", new JSONArray());
        } catch (Throwable ignored) {
        }
        return o;
    }

    /** Full status for GET /api/wifi/status; never includes passwords. */
    public JSONObject statusJson() {
        JSONObject o = baseJson();
        JSONArray errors = new JSONArray();
        JSONObject perms = o.optJSONObject("permissions");
        try {
            if (wm == null) {
                o.put("ok", false);
                o.put("code", "not_supported");
                o.put("error", WifiPolicy.message("not_supported"));
                putError(errors, WifiPolicy.message("not_supported"));
                o.put("errors", errors);
                return o;
            }
            boolean enabled = false;
            try {
                enabled = wm.isWifiEnabled();
            } catch (Throwable t) {
                putError(errors, "读取 WiFi 开关失败");
            }
            o.put("enabled", enabled);
            WifiInfo info = null;
            try {
                info = wm.getConnectionInfo();
            } catch (SecurityException se) {
                putError(errors, "读取 WiFi 状态失败：缺少权限");
            } catch (Throwable t) {
                putError(errors, "读取 WiFi 状态失败");
            }
            String ssid = WifiPolicy.stripSsidQuotes(info == null ? "" : info.getSSID());
            String ip = currentIp(info);
            boolean connected = info != null && info.getNetworkId() != -1 && !ssid.isEmpty();
            o.put("ssid", ssid);
            o.put("ip", ip);
            o.put("connected", connected);
            if (info != null) {
                o.put("rssi", info.getRssi());
                o.put("linkSpeed", info.getLinkSpeed());
                o.put("frequency", info.getFrequency());
                try {
                    SupplicantState st = info.getSupplicantState();
                    o.put("supplicantState", st == null ? "" : st.toString());
                } catch (Throwable ignored) {
                }
            }
            if (info != null && ssid.isEmpty()) {
                putError(errors, "无法读取当前 SSID（可能缺少定位权限或系统限制）");
            }
            JSONArray saved = new JSONArray();
            try {
                List<WifiConfiguration> list = wm.getConfiguredNetworks();
                if (list != null) {
                    List<WifiConfiguration> sorted = new ArrayList<WifiConfiguration>(list);
                    Collections.sort(sorted, new Comparator<WifiConfiguration>() {
                        @Override
                        public int compare(WifiConfiguration a, WifiConfiguration b) {
                            int pa = a == null ? 0 : a.priority;
                            int pb = b == null ? 0 : b.priority;
                            return Integer.compare(pb, pa);
                        }
                    });
                    for (WifiConfiguration c : sorted) {
                        if (c == null) {
                            continue;
                        }
                        String s = WifiPolicy.stripSsidQuotes(c.SSID);
                        if (s.isEmpty()) {
                            continue;
                        }
                        JSONObject item = new JSONObject();
                        item.put("ssid", s);
                        item.put("priority", c.priority);
                        saved.put(item);
                    }
                }
            } catch (SecurityException se) {
                putError(errors, "读取已保存网络失败：缺少权限或系统限制");
            } catch (Throwable t) {
                putError(errors, "读取已保存网络失败");
            }
            o.put("savedNetworks", saved);
            o.put("errors", errors);
            JSONObject last = lastAction;
            o.put("lastWifiAction", last == null ? JSONObject.NULL : last);
        } catch (Throwable t) {
            try {
                o.put("ok", false);
                o.put("code", "status_failed");
                o.put("error", "读取 WiFi 状态失败");
            } catch (Throwable ignored) {
            }
        }
        return o;
    }

    /** Lightweight WiFi summary for /api/health and /api/status (no saved list / no secrets). */
    public JSONObject summaryJson() {
        JSONObject o = new JSONObject();
        try {
            JSONObject st = statusJson();
            o.put("supported", st.optBoolean("supported", false));
            o.put("enabled", st.optBoolean("enabled", false));
            o.put("connected", st.optBoolean("connected", false));
            o.put("ssid", st.optString("ssid", ""));
            o.put("ip", st.optString("ip", ""));
            o.put("scanPermissionOk", st.optBoolean("scanPermissionOk", false));
            o.put("lastWifiAction", st.opt("lastWifiAction"));
        } catch (Throwable ignored) {
        }
        return o;
    }

    /** Each scan item shape: {ssid, rssi, secured, capabilities, saved}. */
    public JSONObject scanJson() {
        synchronized (lock) {
            long t0 = System.currentTimeMillis();
            JSONObject o = baseJson();
            JSONObject perms = o.optJSONObject("permissions");
            try {
                o.remove("savedNetworks");
                if (wm == null) {
                    return failScan(o, "not_supported", WifiPolicy.message("not_supported"), perms, false);
                }
                boolean scanPerm = perms != null && perms.optBoolean("scanPermissionOk", false);
                if (!scanPerm) {
                    return failScan(o, "scan_unavailable",
                            "无法扫描 WiFi：缺少定位权限（ACCESS_FINE_LOCATION/ACCESS_COARSE_LOCATION），请在系统设置中授权后重试",
                            perms, false);
                }
                if (!locationEnabled()) {
                    return failScan(o, "scan_unavailable",
                            "无法扫描 WiFi：系统定位未开启，请开启定位后重试",
                            perms, true);
                }
                boolean enabled;
                try {
                    enabled = wm.isWifiEnabled();
                } catch (Throwable t) {
                    enabled = false;
                }
                o.put("enabled", enabled);
                if (!enabled) {
                    return failScan(o, "scan_unavailable", "WiFi 未开启，请先打开 WiFi 再扫描",
                            perms, true);
                }
                boolean started = false;
                try {
                    started = wm.startScan();
                } catch (SecurityException se) {
                    return failScan(o, "scan_unavailable",
                            "无法扫描 WiFi：系统拒绝权限（缺少定位权限）", perms, true);
                } catch (Throwable t) {
                    return failScan(o, "scan_unavailable", "系统限制，无法启动 WiFi 扫描", perms, true);
                }
                if (!started) {
                    return failScan(o, "scan_unavailable",
                            "系统限制：startScan 返回 false（可能未授权定位或扫描被限流）",
                            perms, true);
                }
                long deadline = t0 + SCAN_TIMEOUT_MS;
                List<ScanResult> results = null;
                while (true) {
                    try {
                        results = wm.getScanResults();
                    } catch (SecurityException se) {
                        return failScan(o, "scan_unavailable",
                                "无法读取扫描结果：缺少定位权限", perms, true);
                    } catch (Throwable t) {
                        results = null;
                    }
                    if (results != null && !results.isEmpty()) {
                        break;
                    }
                    if (System.currentTimeMillis() >= deadline) {
                        break;
                    }
                    sleep(POLL_MS);
                }
                if (results == null || results.isEmpty()) {
                    return failScan(o, "scan_timeout", "扫描 WiFi 超时，请稍后重试", perms, true);
                }
                Set<String> savedSet = savedSsids(null);
                Map<String, JSONObject> best = new LinkedHashMap<String, JSONObject>();
                for (ScanResult sr : results) {
                    if (sr == null) {
                        continue;
                    }
                    String ssid = WifiPolicy.stripSsidQuotes(sr.SSID);
                    if (ssid.isEmpty()) {
                        continue;
                    }
                    JSONObject prev = best.get(ssid);
                    if (prev != null && prev.optInt("rssi", -999) >= sr.level) {
                        continue;
                    }
                    JSONObject item = new JSONObject();
                    item.put("ssid", ssid);
                    item.put("rssi", sr.level);
                    String caps = sr.capabilities == null ? "" : sr.capabilities;
                    item.put("capabilities", caps);
                    item.put("secured", WifiPolicy.isSecuredCapabilities(caps));
                    item.put("saved", savedSet.contains(ssid));
                    best.put(ssid, item);
                }
                List<JSONObject> sorted = new ArrayList<JSONObject>(best.values());
                Collections.sort(sorted, new Comparator<JSONObject>() {
                    @Override
                    public int compare(JSONObject a, JSONObject b) {
                        return Integer.compare(b.optInt("rssi", -999), a.optInt("rssi", -999));
                    }
                });
                JSONArray arr = new JSONArray();
                for (JSONObject it : sorted) {
                    arr.put(it);
                }
                o.put("ok", true);
                o.put("results", arr);
                o.put("networks", arr);
                o.put("count", arr.length());
                o.put("scannedAt", System.currentTimeMillis());
                long ms = System.currentTimeMillis() - t0;
                recordAction("scan", "", true, "", "扫描完成，共 " + arr.length() + " 个网络", ms, WifiPolicy.ROLLBACK_NONE, false);
                return o;
            } catch (Throwable t) {
                return failScan(o, "scan_unavailable", "扫描 WiFi 失败：" + t.getClass().getSimpleName(),
                        perms, false);
            }
        }
    }

    private JSONObject failScan(JSONObject o, String code, String error, JSONObject perms, boolean permOk) {
        try {
            o.put("ok", false);
            o.put("code", code);
            o.put("error", error);
            o.put("message", error);
            o.put("permission", perms);
            o.put("scanPermissionOk", permOk);
            o.put("results", new JSONArray());
            o.put("networks", new JSONArray());
        } catch (Throwable ignored) {
        }
        JSONObject last = lastAction;
        recordAction("scan", "", false, code, error, 0, WifiPolicy.ROLLBACK_NONE, false);
        return o;
    }

    private WifiConfiguration findConfigured(String ssid) {
        try {
            List<WifiConfiguration> list = wm.getConfiguredNetworks();
            if (list != null) {
                for (WifiConfiguration c : list) {
                    if (c != null && ssid.equals(WifiPolicy.stripSsidQuotes(c.SSID))) {
                        return c;
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    private WifiConfiguration buildConfiguration(String ssid, String password, String resolvedSecurity,
                                                 boolean hidden) {
        WifiConfiguration cfg = new WifiConfiguration();
        cfg.SSID = WifiPolicy.quoteSsid(ssid);
        cfg.hiddenSSID = hidden;
        if ("WPA".equals(resolvedSecurity)) {
            cfg.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.WPA_PSK);
            cfg.preSharedKey = WifiPolicy.wpaKeyField(password);
        } else if ("WEP".equals(resolvedSecurity)) {
            cfg.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.NONE);
            cfg.allowedAuthAlgorithms.set(WifiConfiguration.AuthAlgorithm.OPEN);
            cfg.allowedAuthAlgorithms.set(WifiConfiguration.AuthAlgorithm.SHARED);
            cfg.wepKeys[0] = WifiPolicy.wepKeyField(password);
            cfg.wepTxKeyIndex = 0;
        } else {
            cfg.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.NONE);
        }
        return cfg;
    }

    private static final class WaitResult {
        boolean ok;
        String ssid = "";
        String ip = "";
        int rssi;
        int linkSpeed;
        int frequency;

        JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("connected", ok);
                o.put("ssid", ssid);
                o.put("ip", ip);
                o.put("rssi", rssi);
                o.put("linkSpeed", linkSpeed);
                o.put("frequency", frequency);
            } catch (Throwable ignored) {
            }
            return o;
        }
    }

    private WaitResult waitForSsid(String targetSsid, long timeoutMs) {
        WaitResult res = new WaitResult();
        long deadline = System.currentTimeMillis() + Math.max(500L, timeoutMs);
        while (true) {
            try {
                WifiInfo info = wm.getConnectionInfo();
                if (info != null) {
                    String ssid = WifiPolicy.stripSsidQuotes(info.getSSID());
                    String ip = currentIp(info);
                    res.ssid = ssid;
                    res.ip = ip;
                    res.rssi = info.getRssi();
                    res.linkSpeed = info.getLinkSpeed();
                    res.frequency = info.getFrequency();
                    boolean match = targetSsid == null || targetSsid.isEmpty() || targetSsid.equals(ssid);
                    if (info.getNetworkId() != -1 && match && !ip.isEmpty()) {
                        res.ok = true;
                        return res;
                    }
                }
            } catch (Throwable ignored) {
            }
            if (System.currentTimeMillis() >= deadline) {
                return res;
            }
            sleep(POLL_MS);
        }
    }

    /** POST /api/wifi/connect body {ssid, password?, security?, hidden?}; password never leaves this method. */
    public JSONObject connectJson(JSONObject req) {
        return connectJson(req, "local");
    }

    public JSONObject connectJson(JSONObject req, String source) {
        synchronized (lock) {
            final String reportSource = WifiReporter.normalizeSource(source);
            long t0 = System.currentTimeMillis();
            String ssid = req == null ? "" : req.optString("ssid", "");
            String password = "";
            if (req != null && req.has("password") && !req.isNull("password")) {
                password = req.optString("password", "");
            }
            String security = req == null ? "auto" : req.optString("security", "auto");
            boolean hidden = req != null && req.optBoolean("hidden", false);

            JSONObject resp = new JSONObject();
            try {
                String ssidErr = WifiPolicy.validateSsid(ssid);
                if (ssidErr != null) {
                    return failAction(resp, "connect", ssid, ssidErr, WifiPolicy.message(ssidErr),
                            WifiPolicy.ROLLBACK_NONE, false, t0, password);
                }
                if (wm == null) {
                    return failAction(resp, "connect", ssid, "not_supported",
                            WifiPolicy.message("not_supported"), WifiPolicy.ROLLBACK_NONE, false, t0, password);
                }
                JSONObject perms = permissionJson();
                if (!perms.optBoolean("changeWifiState", false) || !perms.optBoolean("accessWifiState", false)) {
                    return failAction(resp, "connect", ssid, "permission_denied",
                            WifiPolicy.message("permission_denied"), WifiPolicy.ROLLBACK_NONE, false, t0, password);
                }
                boolean wifiEnabled = false;
                try {
                    wifiEnabled = wm.isWifiEnabled();
                } catch (Throwable ignored) {
                }
                if (!wifiEnabled) {
                    return failAction(resp, "connect", ssid, "wifi_disabled",
                            WifiPolicy.message("wifi_disabled"), WifiPolicy.ROLLBACK_NONE, false, t0, password);
                }

                WifiConfiguration existing = null;
                try {
                    existing = findConfigured(ssid);
                } catch (Throwable ignored) {
                }
                boolean savedNoPass = existing != null && WifiPolicy.isOpenPassword(password);
                WifiPolicy.Validation v = WifiPolicy.validate(ssid, password, security);
                if (!v.ok && !(savedNoPass && "invalid_password".equals(v.code))) {
                    return failAction(resp, "connect", ssid, v.code, v.message,
                            WifiPolicy.ROLLBACK_NONE, false, t0, password);
                }

                WifiInfo before = null;
                try {
                    before = wm.getConnectionInfo();
                } catch (Throwable ignored) {
                }
                int oldNetworkId = before == null ? -1 : before.getNetworkId();
                String oldSsid = WifiPolicy.stripSsidQuotes(before == null ? "" : before.getSSID());
                WifiConfiguration oldConfig = null;
                int targetId = -1;
                boolean newlyAdded = false;
                String resolvedSecurity = savedNoPass ? "SAVED" : v.security;

                try {
                    if (savedNoPass) {
                        targetId = existing.networkId;
                        if (before != null && before.getNetworkId() == existing.networkId
                                && ssid.equals(oldSsid) && !currentIp(before).isEmpty()) {
                            try {
                                wm.enableNetwork(targetId, true);
                            } catch (Throwable ignored) {
                            }
                            long ms = System.currentTimeMillis() - t0;
                            String ip = currentIp(before);
                            resp.put("ok", true);
                            resp.put("connected", true);
                            resp.put("ssid", ssid);
                            resp.put("ip", ip);
                            resp.put("rssi", before.getRssi());
                            resp.put("linkSpeed", before.getLinkSpeed());
                            resp.put("frequency", before.getFrequency());
                            resp.put("security", "SAVED");
                            resp.put("saved", true);
                            resp.put("rollback", WifiPolicy.ROLLBACK_NONE);
                            resp.put("rolledBack", false);
                            resp.put("durationMs", ms);
                            resp.put("message", "已连接 WiFi（保持当前连接）");
                            recordAction("connect", ssid, true, "", "已连接 WiFi", ms,
                                    WifiPolicy.ROLLBACK_NONE, false);
                            WifiReporter.reportAsync(ctx, reportSource, resp);
                            return resp;
                        }
                    } else {
                        WifiConfiguration cfg = buildConfiguration(ssid, password, v.security, hidden);
                        if (existing != null) {
                            oldConfig = existing;
                            cfg.networkId = existing.networkId;
                            int id = wm.updateNetwork(cfg);
                            if (id == -1) {
                                return failAction(resp, "connect", ssid, "save_failed",
                                        WifiPolicy.message("save_failed"), WifiPolicy.ROLLBACK_NONE,
                                        false, t0, password);
                            }
                            targetId = id;
                        } else {
                            int id = wm.addNetwork(cfg);
                            if (id == -1) {
                                return failAction(resp, "connect", ssid, "save_failed",
                                        WifiPolicy.message("save_failed"), WifiPolicy.ROLLBACK_NONE,
                                        false, t0, password);
                            }
                            targetId = id;
                            newlyAdded = true;
                        }
                        try {
                            wm.saveConfiguration();
                        } catch (Throwable ignored) {
                        }
                    }
                } catch (SecurityException se) {
                    return failAction(resp, "connect", ssid, "permission_denied",
                            WifiPolicy.message("permission_denied"), WifiPolicy.ROLLBACK_NONE,
                            false, t0, password);
                } catch (Throwable t) {
                    return failAction(resp, "connect", ssid, "save_failed",
                            WifiPolicy.message("save_failed"), WifiPolicy.ROLLBACK_NONE,
                            false, t0, password);
                }

                boolean enableOk = false;
                try {
                    enableOk = wm.enableNetwork(targetId, true);
                    if (enableOk) {
                        try {
                            wm.disconnect();
                        } catch (Throwable ignored) {
                        }
                        try {
                            wm.reconnect();
                        } catch (Throwable ignored) {
                        }
                    }
                } catch (SecurityException se) {
                    enableOk = false;
                } catch (Throwable ignored) {
                }
                if (!enableOk) {
                    String rb = rollback(ssid, oldNetworkId, oldSsid, oldConfig, newlyAdded, targetId);
                    String msg = WifiPolicy.message("enable_failed")
                            + rollbackSuffix(rb, oldNetworkId);
                    return failAction(resp, "connect", ssid, "enable_failed", msg, rb,
                            rb.endsWith("ok"), t0, password);
                }

                WaitResult wr = waitForSsid(ssid, CONNECT_TIMEOUT_MS);
                if (wr.ok) {
                    long ms = System.currentTimeMillis() - t0;
                    resp.put("ok", true);
                    resp.put("connected", true);
                    resp.put("ssid", wr.ssid);
                    resp.put("ip", wr.ip);
                    resp.put("rssi", wr.rssi);
                    resp.put("linkSpeed", wr.linkSpeed);
                    resp.put("frequency", wr.frequency);
                    resp.put("security", resolvedSecurity);
                    resp.put("saved", true);
                    resp.put("rollback", WifiPolicy.ROLLBACK_NONE);
                    resp.put("rolledBack", false);
                    resp.put("durationMs", ms);
                    resp.put("message", "已连接 WiFi");
                    recordAction("connect", ssid, true, "", "已连接 WiFi", ms,
                            WifiPolicy.ROLLBACK_NONE, false);
                    WifiReporter.reportAsync(ctx, reportSource, resp);
                    Log.i(TAG, "wifi connect ok ssid=" + ssid + " ms=" + ms);
                    return resp;
                }

                String rb = rollback(ssid, oldNetworkId, oldSsid, oldConfig, newlyAdded, targetId);
                boolean rolledBack = rb.endsWith("restored");
                boolean cleanupOnly = WifiPolicy.ROLLBACK_NONE.equals(rb);
                String msg;
                if (cleanupOnly && WifiPolicy.shouldCleanupNewConfig(newlyAdded, false)) {
                    msg = WifiPolicy.message("connect_timeout") + "，已移除新配置";
                } else {
                    msg = WifiPolicy.message("connect_timeout") + rollbackSuffix(rb, oldNetworkId);
                }
                long ms = System.currentTimeMillis() - t0;
                return failAction(resp, "connect", ssid, "connect_timeout", msg, rb,
                        rolledBack, t0, password);
            } catch (Throwable t) {
                return failAction(resp, "connect", ssid, "connect_failed",
                        WifiPolicy.message("connect_failed"), WifiPolicy.ROLLBACK_NONE,
                        false, t0, password);
            }
        }
    }

    private String rollback(String targetSsid, int oldNetworkId, String oldSsid,
                            WifiConfiguration oldConfig, boolean newlyAdded, int targetId) {
        try {
            String strategy = WifiPolicy.rollbackStrategy(false, oldNetworkId);
            if (WifiPolicy.shouldCleanupNewConfig(newlyAdded, false)) {
                try {
                    if (targetId >= 0) {
                        wm.removeNetwork(targetId);
                    }
                } catch (Throwable ignored) {
                }
            } else if (oldConfig != null) {
                try {
                    wm.updateNetwork(oldConfig);
                } catch (Throwable ignored) {
                }
            }
            if (!WifiPolicy.ROLLBACK_RESTORE_OLD.equals(strategy)) {
                try {
                    wm.saveConfiguration();
                } catch (Throwable ignored) {
                }
                return WifiPolicy.ROLLBACK_NONE;
            }
            boolean enableOk = false;
            try {
                enableOk = wm.enableNetwork(oldNetworkId, true);
                if (enableOk) {
                    try {
                        wm.disconnect();
                    } catch (Throwable ignored) {
                    }
                    try {
                        wm.reconnect();
                    } catch (Throwable ignored) {
                    }
                }
            } catch (Throwable ignored) {
            }
            if (!enableOk) {
                return WifiPolicy.ROLLBACK_RESTORE_OLD + "_failed";
            }
            WaitResult oldWait = waitForSsid(oldSsid, ROLLBACK_TIMEOUT_MS);
            return WifiPolicy.ROLLBACK_RESTORE_OLD + (oldWait.ok ? "_restored" : "_failed");
        } catch (Throwable t) {
            return WifiPolicy.ROLLBACK_RESTORE_OLD + "_failed";
        }
    }

    private static String rollbackSuffix(String rollback, int oldNetworkId) {
        if (rollback == null) {
            return "";
        }
        if (rollback.endsWith("_restored")) {
            return "，已恢复原网络";
        }
        if (rollback.endsWith("_failed")) {
            return "，恢复原网络失败";
        }
        return "";
    }

    private JSONObject failAction(JSONObject resp, String action, String ssid, String code, String message,
                                  String rollback, boolean rolledBack, long t0, String password) {
        long ms = System.currentTimeMillis() - t0;
        String safeMsg = WifiPolicy.redact(message, password);
        try {
            resp.put("ok", false);
            resp.put("connected", false);
            resp.put("code", code);
            resp.put("error", safeMsg);
            resp.put("message", safeMsg);
            resp.put("ssid", ssid == null ? "" : ssid);
            resp.put("rollback", rollback == null ? WifiPolicy.ROLLBACK_NONE : rollback);
            resp.put("rolledBack", rolledBack);
            resp.put("durationMs", ms);
        } catch (Throwable ignored) {
        }
        recordAction(action, ssid, false, code, safeMsg, ms,
                rollback == null ? WifiPolicy.ROLLBACK_NONE : rollback, rolledBack);
        Log.i(TAG, "wifi " + action + " failed ssid=" + ssid + " code=" + code + " ms=" + ms
                + " rollback=" + rollback);
        return resp;
    }

    /** POST /api/wifi/forget body {ssid}. */
    public JSONObject forgetJson(JSONObject req) {
        synchronized (lock) {
            long t0 = System.currentTimeMillis();
            String ssid = req == null ? "" : req.optString("ssid", "");
            JSONObject resp = new JSONObject();
            try {
                String err = WifiPolicy.validateSsid(ssid);
                if (err != null) {
                    return failAction(resp, "forget", ssid, err, WifiPolicy.message(err),
                            WifiPolicy.ROLLBACK_NONE, false, t0, "");
                }
                if (wm == null) {
                    return failAction(resp, "forget", ssid, "not_supported",
                            WifiPolicy.message("not_supported"), WifiPolicy.ROLLBACK_NONE, false, t0, "");
                }
                JSONObject perms = permissionJson();
                if (!perms.optBoolean("changeWifiState", false)) {
                    return failAction(resp, "forget", ssid, "permission_denied",
                            WifiPolicy.message("permission_denied"), WifiPolicy.ROLLBACK_NONE, false, t0, "");
                }
                String current = "";
                try {
                    WifiInfo info = wm.getConnectionInfo();
                    current = WifiPolicy.stripSsidQuotes(info == null ? "" : info.getSSID());
                } catch (Throwable ignored) {
                }
                List<WifiConfiguration> list = null;
                try {
                    list = wm.getConfiguredNetworks();
                } catch (SecurityException se) {
                    return failAction(resp, "forget", ssid, "permission_denied",
                            WifiPolicy.message("permission_denied"), WifiPolicy.ROLLBACK_NONE, false, t0, "");
                }
                int removed = 0;
                if (list != null) {
                    for (WifiConfiguration c : list) {
                        if (c == null) {
                            continue;
                        }
                        String s = WifiPolicy.stripSsidQuotes(c.SSID);
                        if (!ssid.equals(s)) {
                            continue;
                        }
                        try {
                            if (wm.removeNetwork(c.networkId)) {
                                removed++;
                            }
                        } catch (Throwable ignored) {
                        }
                    }
                }
                if (removed == 0) {
                    return failAction(resp, "forget", ssid, "not_found",
                            WifiPolicy.message("not_found"), WifiPolicy.ROLLBACK_NONE, false, t0, "");
                }
                if (ssid.equals(current)) {
                    try {
                        wm.disconnect();
                    } catch (Throwable ignored) {
                    }
                }
                try {
                    wm.saveConfiguration();
                } catch (Throwable ignored) {
                }
                long ms = System.currentTimeMillis() - t0;
                resp.put("ok", true);
                resp.put("ssid", ssid);
                resp.put("removed", removed);
                resp.put("connected", false);
                resp.put("message", "已移除该 WiFi 的保存配置");
                resp.put("durationMs", ms);
                recordAction("forget", ssid, true, "", "已移除 WiFi 配置", ms,
                        WifiPolicy.ROLLBACK_NONE, false);
                return resp;
            } catch (Throwable t) {
                return failAction(resp, "forget", ssid, "forget_failed",
                        WifiPolicy.message("forget_failed"), WifiPolicy.ROLLBACK_NONE, false, t0, "");
            }
        }
    }

    private void recordAction(String action, String ssid, boolean ok, String code, String message,
                              long durationMs, String rollback, boolean rolledBack) {
        try {
            JSONObject a = new JSONObject();
            a.put("action", action == null ? "" : action);
            a.put("ssid", ssid == null ? "" : ssid);
            a.put("ok", ok);
            a.put("code", code == null ? "" : code);
            a.put("message", message == null ? "" : message);
            a.put("at", System.currentTimeMillis());
            a.put("durationMs", Math.max(0L, durationMs));
            a.put("rollback", rollback == null ? WifiPolicy.ROLLBACK_NONE : rollback);
            a.put("rolledBack", rolledBack);
            lastAction = a;
        } catch (Throwable ignored) {
        }
    }

    public JSONObject lastActionJson() {
        JSONObject a = lastAction;
        return a == null ? new JSONObject() : a;
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
