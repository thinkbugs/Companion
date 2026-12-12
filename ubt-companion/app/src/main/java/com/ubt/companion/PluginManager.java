package com.ubt.companion;

import android.content.Context;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.List;

/** Local plugin APKs gated by signer pinning. */
public final class PluginManager {
    private static final String TAG = "UbPlugin";

    private PluginManager() {
    }

    public static File dir(Context ctx) {
        File d = new File(ctx.getFilesDir(), "plugins");
        if (!d.exists()) {
            d.mkdirs();
        }
        return d;
    }

    public static List<File> files(Context ctx) {
        List<File> out = new ArrayList<File>();
        File[] all = dir(ctx).listFiles();
        if (all != null) {
            for (File f : all) {
                if (f.isFile() && f.getName().toLowerCase().endsWith(".apk")) {
                    out.add(f);
                }
            }
        }
        return out;
    }

    public static boolean trusted(Context ctx, File apk) {
        String host = SignatureUtils.installedCertSha256(ctx);
        String signer = SignatureUtils.archiveCertSha256(ctx, apk.getAbsolutePath());
        if (host.isEmpty() || signer.isEmpty()) {
            return false;
        }
        if (host.equals(signer)) {
            return true;
        }
        String extra = Config.pluginWhitelist(ctx);
        if (extra != null) {
            for (String item : extra.split(",")) {
                if (signer.equals(item.trim().toLowerCase())) {
                    return true;
                }
            }
        }
        return false;
    }

    public static JSONArray list(Context ctx) {
        JSONArray arr = new JSONArray();
        for (File f : files(ctx)) {
            JSONObject o = new JSONObject();
            try {
                o.put("name", f.getName());
                o.put("size", f.length());
                o.put("trusted", trusted(ctx, f));
            } catch (Exception ignored) {
            }
            arr.put(o);
        }
        return arr;
    }

    public static String install(Context ctx, String name) {
        if (name == null || name.contains("/") || name.contains("..")) {
            return "bad name";
        }
        File apk = new File(dir(ctx), name);
        if (!apk.isFile()) {
            return "not found";
        }
        if (!trusted(ctx, apk)) {
            Log.w(TAG, "reject untrusted " + name);
            return "untrusted";
        }
        return Updater.install(ctx, apk);
    }

    public static boolean delete(Context ctx, String name) {
        if (name == null || name.contains("/") || name.contains("..")) {
            return false;
        }
        File apk = new File(dir(ctx), name);
        return apk.isFile() && apk.delete();
    }
}
