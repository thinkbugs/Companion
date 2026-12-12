package com.ubt.companion;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/** Remote plugin catalog: download, SHA-256, signer gate, installer. */
public final class Market {
    private static final String TAG = "UbMarket";
    private static final int MAX_BYTES = 120 * 1024 * 1024;

    private Market() {
    }

    public static JSONArray list(Context ctx) throws Exception {
        JSONObject root = fetch(Config.marketUrl(ctx));
        JSONArray items = root.optJSONArray("plugins");
        if (items == null) {
            items = new JSONArray();
        }
        PackageManager pm = ctx.getPackageManager();
        for (int i = 0; i < items.length(); i++) {
            JSONObject o = items.getJSONObject(i);
            String pkg = o.optString("package", "");
            boolean installed = false;
            String installedVersion = "";
            if (!pkg.isEmpty()) {
                try {
                    PackageInfo pi = pm.getPackageInfo(pkg, 0);
                    installed = true;
                    installedVersion = pi.versionName == null ? "" : pi.versionName;
                } catch (PackageManager.NameNotFoundException ignored) {
                }
            }
            o.put("installed", installed);
            o.put("installedVersion", installedVersion);
            o.put("downloaded", new File(PluginManager.dir(ctx), fileName(o)).isFile());
        }
        return items;
    }

    public static String install(Context ctx, String id) {
        try {
            if (id == null || id.trim().isEmpty()) {
                return "bad id";
            }
            JSONObject root = fetch(Config.marketUrl(ctx));
            JSONArray items = root.optJSONArray("plugins");
            JSONObject item = null;
            if (items != null) {
                for (int i = 0; i < items.length(); i++) {
                    JSONObject o = items.getJSONObject(i);
                    if (id.equals(o.optString("id"))) {
                        item = o;
                        break;
                    }
                }
            }
            if (item == null) {
                return "not found";
            }
            String pkg = item.optString("package", "");
            int wantCode = item.optInt("versionCode", 0);
            if (!pkg.isEmpty() && wantCode > 0) {
                try {
                    PackageInfo pi = ctx.getPackageManager().getPackageInfo(pkg, 0);
                    if (pi.versionCode >= wantCode) {
                        return "already installed";
                    }
                } catch (PackageManager.NameNotFoundException ignored) {
                }
            }
            String apkUrl = resolve(Config.marketUrl(ctx), item.optString("url"));
            String sha = item.optString("sha256", "").toLowerCase();
            if (sha.isEmpty()) {
                return "catalog missing sha256";
            }
            File apk = new File(PluginManager.dir(ctx), fileName(item));
            String actual = download(apkUrl, apk);
            if (!sha.equals(actual)) {
                apk.delete();
                return "sha256 mismatch";
            }
            if (!pkg.isEmpty()) {
                PackageInfo archive = ctx.getPackageManager().getPackageArchiveInfo(apk.getAbsolutePath(), 0);
                if (archive == null || !pkg.equals(archive.packageName)) {
                    apk.delete();
                    return "package mismatch";
                }
                if (wantCode > 0 && archive.versionCode != wantCode) {
                    apk.delete();
                    return "versionCode mismatch";
                }
            }
            if (!PluginManager.trusted(ctx, apk)) {
                apk.delete();
                Log.w(TAG, "reject untrusted " + id);
                return "untrusted signer";
            }
            return Updater.install(ctx, apk);
        } catch (Throwable e) {
            Log.w(TAG, "install: " + e);
            return String.valueOf(e.getMessage());
        }
    }

    private static String fileName(JSONObject o) {
        String id = o.optString("id", "item");
        StringBuilder sb = new StringBuilder("market-");
        for (int i = 0; i < id.length() && sb.length() < 48; i++) {
            char c = id.charAt(i);
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_') {
                sb.append(c);
            }
        }
        return sb.append(".apk").toString();
    }

    private static JSONObject fetch(String url) throws Exception {
        if (url == null || url.isEmpty()) {
            throw new IllegalStateException("market url not configured");
        }
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) Tls.apply((javax.net.ssl.HttpsURLConnection) c);
        c.setConnectTimeout(8000);
        c.setReadTimeout(15000);
        c.setRequestProperty("Accept", "application/json");
        c.setRequestProperty("Accept-Encoding", "identity");
        int code = c.getResponseCode();
        if (code < 200 || code >= 300) {
            throw new IllegalStateException("market HTTP " + code);
        }
        InputStream in = c.getInputStream();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) {
            out.write(buf, 0, n);
        }
        in.close();
        return new JSONObject(new String(out.toByteArray(), "UTF-8"));
    }

    private static String download(String url, File out) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) Tls.apply((javax.net.ssl.HttpsURLConnection) c);
        c.setConnectTimeout(10000);
        c.setReadTimeout(120000);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("Accept-Encoding", "identity");
        int code = c.getResponseCode();
        if (code < 200 || code >= 300) {
            throw new IllegalStateException("apk HTTP " + code);
        }
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        InputStream in = c.getInputStream();
        FileOutputStream fos = new FileOutputStream(out);
        long total = 0;
        int n;
        byte[] buf = new byte[65536];
        while ((n = in.read(buf)) > 0) {
            total += n;
            if (total > MAX_BYTES) {
                throw new IllegalStateException("apk too large");
            }
            md.update(buf, 0, n);
            fos.write(buf, 0, n);
        }
        fos.close();
        in.close();
        StringBuilder sb = new StringBuilder();
        for (byte b : md.digest()) {
            sb.append(String.format("%02x", b));
        }
        return sb.toString();
    }

    private static String resolve(String base, String ref) {
        try {
            return new URL(new URL(base), ref).toString();
        } catch (Exception e) {
            return ref;
        }
    }
}
