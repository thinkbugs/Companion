package com.ubt.companion;

import android.util.Base64;

import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;

import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSession;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * Android 7 lacks the public backend's root CA, so pin the backend's public key
 * (SPKI-SHA256) instead of trusting everything.
 */
public final class Tls {
    public static final String HOST = "yunbanzhang.tingxin.love";
    private static final String[] PINS = {
            "ZIrJ1fWn4o2KpnP4PK3D+ozCkwaWpbsb7MT5+jn/2MA="
    };
    private static volatile SSLSocketFactory factory;

    private Tls() {
    }

    public static SSLSocketFactory factory() {
        SSLSocketFactory f = factory;
        if (f != null) {
            return f;
        }
        synchronized (Tls.class) {
            if (factory == null) {
                try {
                    SSLContext ctx = SSLContext.getInstance("TLS");
                    ctx.init(null, new TrustManager[]{new PinTrust()}, null);
                    factory = ctx.getSocketFactory();
                } catch (Exception e) {
                    factory = (SSLSocketFactory) SSLSocketFactory.getDefault();
                }
            }
            return factory;
        }
    }

    private static final class PinTrust implements X509TrustManager {
        @Override
        public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            throw new CertificateException("client certs not accepted");
        }

        @Override
        public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            if (chain == null || chain.length == 0) {
                throw new CertificateException("no server certificate");
            }
            try {
                byte[] spki = chain[0].getPublicKey().getEncoded();
                byte[] digest = MessageDigest.getInstance("SHA-256").digest(spki);
                String pin = Base64.encodeToString(digest, Base64.NO_WRAP);
                for (String p : PINS) {
                    if (p.equals(pin)) {
                        return;
                    }
                }
                throw new CertificateException("backend SPKI pin mismatch");
            } catch (CertificateException e) {
                throw e;
            } catch (Exception e) {
                throw new CertificateException("pin check failed: " + e);
            }
        }

        @Override
        public X509Certificate[] getAcceptedIssuers() {
            return new X509Certificate[0];
        }
    }

    public static HostnameVerifier verifier() {
        return new HostnameVerifier() {
            @Override
            public boolean verify(String hostname, SSLSession session) {
                return HOST.equalsIgnoreCase(hostname);
            }
        };
    }

    /** Apply pinned TLS to an HTTPS connection to the backend host. */
    public static void apply(HttpsURLConnection c) {
        if (c == null) {
            return;
        }
        try {
            c.setSSLSocketFactory(factory());
            c.setHostnameVerifier(verifier());
        } catch (Throwable ignored) {
        }
    }
}
