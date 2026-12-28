package com.ubt.companion;

import android.content.Context;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Log;

import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Offline fallback speech via the platform TextToSpeech engine (A10/A8 reminder speech).
 * Lazily initialized only when cloud TTS fails or status is queried; the online
 * Qwen path is untouched.
 */
public final class LocalTts {
    private static final String TAG = "UbLocalTts";
    private static LocalTts instance;

    private final Object lock = new Object();
    private final Object speakLock = new Object();
    private TextToSpeech tts;
    private volatile boolean initDone;
    private volatile boolean ready;
    private volatile boolean failed;
    private volatile String error = "";
    private volatile long lastSpeakAt;
    private volatile boolean lastSpeakOk;
    private volatile CountDownLatch speakLatch;
    private volatile AtomicBoolean speakOk;
    private final AtomicInteger uttSeq = new AtomicInteger(0);

    private LocalTts(Context ctx) {
        try {
            final Context app = ctx.getApplicationContext();
            tts = new TextToSpeech(app, new TextToSpeech.OnInitListener() {
                @Override
                public void onInit(int status) {
                    synchronized (lock) {
                        initDone = true;
                        if (status != TextToSpeech.SUCCESS) {
                            failed = true;
                            error = "init_status_" + status;
                        } else {
                            try {
                                int r = tts.setLanguage(Locale.CHINA);
                                if (r == TextToSpeech.LANG_MISSING_DATA
                                        || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                                    r = tts.setLanguage(Locale.SIMPLIFIED_CHINESE);
                                }
                                if (r == TextToSpeech.LANG_MISSING_DATA
                                        || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                                    failed = true;
                                    error = "lang_not_supported_" + r;
                                } else {
                                    ready = true;
                                }
                            } catch (Throwable e) {
                                failed = true;
                                error = "lang_error: " + e.getMessage();
                            }
                        }
                        lock.notifyAll();
                    }
                }
            });
            try {
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override
                    public void onStart(String utteranceId) {
                    }

                    @Override
                    public void onDone(String utteranceId) {
                        AtomicBoolean ok = speakOk;
                        CountDownLatch l = speakLatch;
                        if (ok != null) {
                            ok.set(true);
                        }
                        if (l != null) {
                            l.countDown();
                        }
                    }

                    @Override
                    public void onError(String utteranceId) {
                        AtomicBoolean ok = speakOk;
                        CountDownLatch l = speakLatch;
                        if (ok != null) {
                            ok.set(false);
                        }
                        if (l != null) {
                            l.countDown();
                        }
                    }
                });
            } catch (Throwable e) {
                Log.w(TAG, "listener error: " + e.getMessage());
            }
        } catch (Throwable e) {
            failed = true;
            error = "engine_error: " + e.getMessage();
            initDone = true;
        }
    }

    public static synchronized LocalTts get(Context ctx) {
        if (instance == null && ctx != null) {
            instance = new LocalTts(ctx);
        }
        return instance;
    }

    private boolean awaitInit(long timeoutMs) {
        long deadline = System.currentTimeMillis() + timeoutMs;
        synchronized (lock) {
            while (!initDone) {
                long left = deadline - System.currentTimeMillis();
                if (left <= 0) {
                    return false;
                }
                try {
                    lock.wait(Math.min(100, left));
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return false;
                }
            }
        }
        return ready;
    }

    public boolean isReady() {
        awaitInit(2000);
        return ready;
    }

    public String statusJson() {
        boolean ok = awaitInit(2000);
        try {
            org.json.JSONObject o = new org.json.JSONObject();
            o.put("ok", true);
            o.put("available", ok);
            o.put("initDone", initDone);
            o.put("failed", failed);
            o.put("error", error);
            o.put("lastSpeakOk", lastSpeakOk);
            o.put("lastSpeakAt", lastSpeakAt);
            o.put("engine", tts == null ? "" : String.valueOf(tts.getDefaultEngine()));
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":true,\"available\":" + ok + "}";
        }
    }

    /** Speaks synchronously, waiting for the engine's onDone callback or timeout. */
    public boolean speak(String text, long timeoutMs) {
        if (text == null || text.trim().isEmpty()) {
            return false;
        }
        if (!awaitInit(2000)) {
            Log.i(TAG, "local tts unavailable: " + error);
            lastSpeakOk = false;
            return false;
        }
        synchronized (speakLock) {
            final CountDownLatch latch = new CountDownLatch(1);
            final AtomicBoolean ok = new AtomicBoolean(false);
            speakLatch = latch;
            speakOk = ok;
            try {
                String id = "lt-" + uttSeq.incrementAndGet();
                int r = tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, id);
                if (r != TextToSpeech.SUCCESS) {
                    error = "speak_status_" + r;
                    lastSpeakOk = false;
                    return false;
                }
                long wait = Math.max(3000L, Math.min(25000L,
                        timeoutMs > 0 ? timeoutMs : 3000L + text.length() * 150L));
                boolean done = latch.await(wait, TimeUnit.MILLISECONDS);
                if (!done) {
                    error = "speak_timeout";
                    try {
                        tts.stop();
                    } catch (Throwable ignored) {
                    }
                    lastSpeakOk = false;
                    return false;
                }
                lastSpeakOk = ok.get();
                lastSpeakAt = System.currentTimeMillis();
                if (!lastSpeakOk) {
                    error = "utterance_error";
                }
                return lastSpeakOk;
            } catch (Throwable e) {
                error = "speak_error: " + e.getMessage();
                lastSpeakOk = false;
                return false;
            } finally {
                speakLatch = null;
                speakOk = null;
            }
        }
    }

    public void stop() {
        try {
            if (tts != null) {
                tts.stop();
            }
        } catch (Throwable ignored) {
        }
    }
}
