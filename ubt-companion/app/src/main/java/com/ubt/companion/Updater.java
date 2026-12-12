package com.ubt.companion;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/** Manifest-driven self update: gray gate, SHA-256, signer pinning, installer launch. */
public final class Updater {
    private static final String TAG = "UbUpdate";
    private static final int MAX_BYTES = 120 * 1024 * 1024;

    public static final class Result {
        public boolean ok;
        public String status = "";
        public String version = "";
        public int code = 0;
        public String path = "";
        public String error = "";
    }

    private Updater() {
    }

    public static Result check(Context ctx) {
        Result r = new Result();
        String url = Config.updateUrl(ctx);
        if (url == null || url.isEmpty()) {
            r.status = "no_url";
            r.error = "未配置更新地址";
            return r;
        }
        try {
            JSONObject manifest = fetchJson(url);
            int code = manifest.optInt("versionCode", 0);
            String name = manifest.optString("versionName", "");
            PackageInfo current = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            if (code <= current.versionCode) {
                r.status = "up_to_date";
                r.version = current.versionName;
                return r;
            }
            r.version = name;
            r.code = code;
            int gray = manifest.optInt("gray", 100);
            if (gray < 100) {
                String seed = Settings.Secure.getString(ctx.getContentResolver(), Settings.Secure.ANDROID_ID)
                        + ":" + code;
                int bucket = Math.abs(seed.hashCode()) % 100;
                if (bucket >= gray) {
                    r.status = "gray_skip";
                    r.error = "未命中灰度";
                    return r;
                }
            }
            String apkUrl = manifest.optString("url", "");
            if (apkUrl.isEmpty()) {
                r.status = "error";
                r.error = "manifest 缺少 url";
                return r;
            }
            apkUrl = resolve(url, apkUrl);
            String sha = manifest.optString("sha256", "").toLowerCase();
            File dir = new File(ctx.getCacheDir(), "update");
            if (!dir.exists()) {
                dir.mkdirs();
            }
            File apk = new File(dir, "app.apk");
            String actual = download(apkUrl, apk);
            if (!sha.isEmpty() && !sha.equals(actual)) {
                apk.delete();
                r.status = "error";
                r.error = "sha256 mismatch";
                return r;
            }
            int apkCode = SignatureUtils.archiveVersionCode(ctx, apk.getAbsolutePath());
            if (apkCode > 0 && apkCode != code) {
                apk.delete();
                r.status = "error";
                r.error = "apk versionCode mismatch";
                return r;
            }
            String hostCert = SignatureUtils.installedCertSha256(ctx);
            String apkCert = SignatureUtils.archiveCertSha256(ctx, apk.getAbsolutePath());
            if (hostCert.isEmpty() || !hostCert.equals(apkCert)) {
                apk.delete();
                r.status = "error";
                r.error = "signature mismatch";
                return r;
            }
            r.ok = true;
            r.path = apk.getAbsolutePath();
            r.status = "update_ready";
            Log.i(TAG, "update ready " + name + " " + actual);
            return r;
        } catch (Exception e) {
            r.status = "error";
            r.error = String.valueOf(e.getMessage());
            Log.w(TAG, "check: " + e);
            return r;
        }
    }

    private static volatile String lastInstall = "";

    public static String lastInstall() {
        return lastInstall;
    }

    public static String install(Context ctx, File apk) {
        return install(ctx, apk, 0);
    }

    public static String install(Context ctx, File apk, int targetCode) {
        try {
            android.os.PowerManager pm = (android.os.PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                android.os.PowerManager.WakeLock wl = pm.newWakeLock(
                        android.os.PowerManager.FULL_WAKE_LOCK
                                | android.os.PowerManager.ACQUIRE_CAUSES_WAKEUP
                                | android.os.PowerManager.ON_AFTER_RELEASE, "ubt:ota");
                wl.acquire(180000);
            }
            InstallHelperService.arm(180000, targetCode);
            AccessibilityHelper.ensureEnabled(ctx);
            try {
                Thread.sleep(1500);
            } catch (InterruptedException ignored) {
            }
            if (Build.VERSION.SDK_INT >= 26
                    && !ctx.getPackageManager().canRequestPackageInstalls()) {
                Log.w(TAG, "canRequestPackageInstalls=false on " + Build.MANUFACTURER + ", trying installer anyway");
            }
            Uri uri = ApkProvider.uriFor(ctx, apk);
            Intent i = new Intent(Intent.ACTION_INSTALL_PACKAGE);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            i.putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true);
            ctx.startActivity(i);
            lastInstall = "launch " + System.currentTimeMillis();
            return "launch";
        } catch (Exception e) {
            lastInstall = "error " + e.getMessage();
            return String.valueOf(e.getMessage());
        }
    }

    private static JSONObject fetchJson(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) Tls.apply((javax.net.ssl.HttpsURLConnection) c);
        c.setConnectTimeout(8000);
        c.setReadTimeout(15000);
        c.setRequestProperty("Accept", "application/json");
        c.setRequestProperty("Accept-Encoding", "identity");
        int code = c.getResponseCode();
        if (code < 200 || code >= 300) {
            throw new IllegalStateException("manifest HTTP " + code);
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
        Exception last = null;
        for (int attempt = 0; attempt < 3; attempt++) {
            File part = new File(out.getAbsolutePath() + ".part");
            long have = part.exists() ? part.length() : 0;
            if (have > MAX_BYTES) {
                part.delete();
                have = 0;
            }
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            if (c instanceof javax.net.ssl.HttpsURLConnection) Tls.apply((javax.net.ssl.HttpsURLConnection) c);
            c.setConnectTimeout(10000);
            c.setReadTimeout(120000);
            c.setInstanceFollowRedirects(true);
            c.setRequestProperty("Accept-Encoding", "identity");
            if (have > 0) {
                c.setRequestProperty("Range", "bytes=" + have + "-");
            }
            try {
                int code = c.getResponseCode();
                if (code != 206 && code != 200) {
                    throw new IllegalStateException("apk HTTP " + code);
                }
                if (code == 200 && have > 0) {
                    have = 0;
                    part.delete();
                }
                FileOutputStream fos = new FileOutputStream(part, have > 0);
                InputStream in = c.getInputStream();
                byte[] buf = new byte[65536];
                long total = have;
                int n;
                while ((n = in.read(buf)) > 0) {
                    total += n;
                    if (total > MAX_BYTES) {
                        throw new IllegalStateException("apk too large");
                    }
                    fos.write(buf, 0, n);
                }
                fos.close();
                in.close();
                if (total != c.getContentLengthLong() + have && c.getContentLengthLong() > 0) {
                    throw new IllegalStateException("apk short read " + total);
                }
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                InputStream fin = new java.io.FileInputStream(part);
                int r;
                while ((r = fin.read(buf)) > 0) {
                    md.update(buf, 0, r);
                }
                fin.close();
                if (!part.renameTo(out)) {
                    throw new IllegalStateException("apk rename failed");
                }
                StringBuilder sb = new StringBuilder();
                for (byte b : md.digest()) {
                    sb.append(String.format("%02x", b));
                }
                return sb.toString();
            } catch (Exception e) {
                last = e;
                try {
                    c.disconnect();
                } catch (Throwable ignored) {
                }
                try {
                    Thread.sleep(1500L * (attempt + 1));
                } catch (InterruptedException ignored) {
                }
            }
        }
        throw last == null ? new IllegalStateException("apk download failed") : last;
    }

    private static String resolve(String base, String ref) {
        try {
            return new URL(new URL(base), ref).toString();
        } catch (Exception e) {
            return ref;
        }
    }
}
