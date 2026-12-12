package com.ubt.companion;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Build;
import android.util.Log;

import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.security.cert.CertificateFactory;
import java.util.Collection;
import java.util.Enumeration;
import java.util.Locale;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;

public final class SignatureUtils {
    private static final String TAG = "UbSign";

    private SignatureUtils() {
    }

    public static String installedCertSha256(Context ctx) {
        try {
            PackageManager pm = ctx.getPackageManager();
            PackageInfo pi;
            if (Build.VERSION.SDK_INT >= 28) {
                pi = pm.getPackageInfo(ctx.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
                if (pi != null && pi.signingInfo != null) {
                    SigningInfo si = pi.signingInfo;
                    Signature[] sigs = si.hasMultipleSigners()
                            ? si.getApkContentsSigners() : si.getSigningCertificateHistory();
                    return sha256(sigs);
                }
            }
            pi = pm.getPackageInfo(ctx.getPackageName(), PackageManager.GET_SIGNATURES);
            return pi == null ? "" : sha256(pi.signatures);
        } catch (Exception e) {
            Log.w(TAG, "installed cert: " + e.getMessage());
            return "";
        }
    }

    public static String archiveCertSha256(Context ctx, String path) {
        String jar = jarCertSha256(path);
        if (!jar.isEmpty()) {
            return jar;
        }
        try {
            PackageManager pm = ctx.getPackageManager();
            PackageInfo pi;
            if (Build.VERSION.SDK_INT >= 28) {
                pi = pm.getPackageArchiveInfo(path, PackageManager.GET_SIGNING_CERTIFICATES);
                if (pi != null && pi.signingInfo != null) {
                    SigningInfo si = pi.signingInfo;
                    Signature[] sigs = si.hasMultipleSigners()
                            ? si.getApkContentsSigners() : si.getSigningCertificateHistory();
                    return sha256(sigs);
                }
            }
            pi = pm.getPackageArchiveInfo(path, PackageManager.GET_SIGNATURES);
            return pi == null ? "" : sha256(pi.signatures);
        } catch (Exception e) {
            Log.w(TAG, "archive cert: " + e.getMessage());
            return "";
        }
    }

    public static int archiveVersionCode(Context ctx, String path) {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageArchiveInfo(path, 0);
            return pi == null ? -1 : pi.versionCode;
        } catch (Exception e) {
            return -1;
        }
    }

    private static String jarCertSha256(String path) {
        try (JarFile jar = new JarFile(path)) {
            Enumeration<JarEntry> entries = jar.entries();
            while (entries.hasMoreElements()) {
                JarEntry entry = entries.nextElement();
                String name = entry.getName().toUpperCase(Locale.US);
                if (name.startsWith("META-INF/")
                        && (name.endsWith(".RSA") || name.endsWith(".DSA") || name.endsWith(".EC"))) {
                    java.io.InputStream in = jar.getInputStream(entry);
                    CertificateFactory cf = CertificateFactory.getInstance("X.509");
                    Collection<? extends Certificate> certs = cf.generateCertificates(in);
                    in.close();
                    if (!certs.isEmpty()) {
                        Certificate cert = certs.iterator().next();
                        MessageDigest md = MessageDigest.getInstance("SHA-256");
                        return hex(md.digest(cert.getEncoded()));
                    }
                }
            }
        } catch (Throwable e) {
            Log.w(TAG, "jar cert: " + e.getMessage());
        }
        return "";
    }

    private static String hex(byte[] digest) {
        StringBuilder sb = new StringBuilder();
        for (byte b : digest) {
            sb.append(String.format("%02x", b));
        }
        return sb.toString();
    }

    private static String sha256(Signature[] sigs) throws Exception {
        if (sigs == null || sigs.length == 0) {
            return "";
        }
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        md.update(sigs[0].toByteArray());
        byte[] digest = md.digest();
        StringBuilder sb = new StringBuilder();
        for (byte b : digest) {
            sb.append(String.format("%02x", b));
        }
        return sb.toString();
    }
}
