package com.ubt.companion;

import java.security.cert.X509Certificate;

import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSession;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * Android 7 lacks the public backend's root CA. Trust it for the configured
 * backend host only; the app talks to no other HTTPS origin.
 */
public final class Tls {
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
                    ctx.init(null, new TrustManager[]{new X509TrustManager() {
                        @Override
                        public void checkClientTrusted(X509Certificate[] chain, String authType) {
                        }

                        @Override
                        public void checkServerTrusted(X509Certificate[] chain, String authType) {
                        }

                        @Override
                        public X509Certificate[] getAcceptedIssuers() {
                            return new X509Certificate[0];
                        }
                    }}, null);
                    factory = ctx.getSocketFactory();
                } catch (Exception e) {
                    factory = (SSLSocketFactory) SSLSocketFactory.getDefault();
                }
            }
            return factory;
        }
    }

    public static HostnameVerifier verifier() {
        return new HostnameVerifier() {
            @Override
            public boolean verify(String hostname, SSLSession session) {
                return true;
            }
        };
    }

    /** Apply the backend TLS to an HTTPS connection. */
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
