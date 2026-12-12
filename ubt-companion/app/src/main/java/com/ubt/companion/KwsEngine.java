package com.ubt.companion;

import android.content.Context;
import android.util.Log;

import com.k2fsa.sherpa.onnx.FeatureConfig;
import com.k2fsa.sherpa.onnx.KeywordSpotter;
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig;
import com.k2fsa.sherpa.onnx.KeywordSpotterResult;
import com.k2fsa.sherpa.onnx.OnlineModelConfig;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;

/** On-device streaming keyword spotting (sherpa-onnx zipformer KWS). */
public final class KwsEngine {
    private static final String TAG = "UbKws";
    private static final String[] FILES = {
            "encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt", "keywords.txt"
    };

    static {
        try {
            System.loadLibrary("onnxruntime");
        } catch (Throwable ignored) {
        }
        try {
            System.loadLibrary("sherpa-onnx-c-api");
        } catch (Throwable ignored) {
        }
        try {
            System.loadLibrary("sherpa-onnx-cxx-api");
        } catch (Throwable ignored) {
        }
    }

    public interface Listener {
        void onWake(String keyword);
    }

    private final Listener listener;
    private final KeywordSpotter spotter;
    private final OnlineStream stream;
    private volatile long lastWakeAt;

    public KwsEngine(Context ctx, Listener listener) {
        this(ctx, listener, null, "kws");
    }

    public KwsEngine(Context ctx, Listener listener, String keywords) {
        this(ctx, listener, keywords, "kws");
    }

    public KwsEngine(Context ctx, Listener listener, String keywords, String assetDir) {
        this(ctx, listener, keywords, assetDir, 0.08f);
    }

    public KwsEngine(Context ctx, Listener listener, String keywords, String assetDir, float threshold) {
        this(ctx, listener, keywords, assetDir, threshold, "keywords.txt");
    }

    public KwsEngine(Context ctx, Listener listener, String keywords, String assetDir,
                     float threshold, String kwName) {
        this.listener = listener;
        KeywordSpotter s = null;
        OnlineStream st = null;
        String dirName = assetDir == null || assetDir.isEmpty() ? "kws" : assetDir;
        String fileName = kwName == null || kwName.isEmpty() ? "keywords.txt" : kwName;
        try {
            File dir = new File(ctx.getFilesDir(), dirName);
            if (!dir.exists() && !dir.mkdirs()) {
                throw new IllegalStateException("mkdir " + dirName + " failed");
            }
            for (String name : FILES) {
                if (!"keywords.txt".equals(fileName) && "keywords.txt".equals(name)) {
                    continue;
                }
                File out = new File(dir, name);
                if (!out.exists() || out.length() == 0 || "keywords.txt".equals(name)) {
                    copy(ctx, dirName + "/" + name, out);
                }
            }
            if (keywords != null && !keywords.trim().isEmpty()) {
                FileOutputStream fos = new FileOutputStream(new File(dir, fileName));
                try {
                    fos.write(keywords.getBytes("UTF-8"));
                } finally {
                    fos.close();
                }
                Log.i(TAG, "kws custom keywords " + fileName + " lines=" + keywords.split("\n").length);
            }
            FeatureConfig feat = FeatureConfig.builder()
                    .setSampleRate(16000)
                    .setFeatureDim(80)
                    .build();
            OnlineTransducerModelConfig transducer = OnlineTransducerModelConfig.builder()
                    .setEncoder(new File(dir, "encoder.onnx").getAbsolutePath())
                    .setDecoder(new File(dir, "decoder.onnx").getAbsolutePath())
                    .setJoiner(new File(dir, "joiner.onnx").getAbsolutePath())
                    .build();
            OnlineModelConfig.Builder modelBuilder = OnlineModelConfig.builder()
                    .setTransducer(transducer)
                    .setTokens(new File(dir, "tokens.txt").getAbsolutePath())
                    .setNumThreads(1)
                    .setProvider("cpu")
                    .setModelType("zipformer2")
                    .setDebug(false);
            if ("kws_en".equals(dirName)) {
                modelBuilder.setModelingUnit("cjkchar").setBpeVocab("");
            }
            OnlineModelConfig model = modelBuilder.build();
            KeywordSpotterConfig config = KeywordSpotterConfig.builder()
                    .setFeatureConfig(feat)
                    .setOnlineModelConfig(model)
                    .setKeywordsFile(new File(dir, fileName).getAbsolutePath())
                    .setKeywordsScore(1.0f)
                    .setKeywordsThreshold(threshold)
                    .setMaxActivePaths(4)
                    .setNumTrailingBlanks("kws_en".equals(dirName) ? 1 : 2)
                    .build();
            s = new KeywordSpotter(config);
            st = s.createStream();
            Log.i(TAG, "kws ready dir=" + dir.getAbsolutePath());
        } catch (Throwable e) {
            Log.e(TAG, "kws init failed: " + e, e);
            if (s != null) {
                try {
                    s.release();
                } catch (Throwable ignored) {
                }
                s = null;
            }
        }
        spotter = s;
        stream = st;
    }

    private static void copy(Context ctx, String asset, File out) throws Exception {
        InputStream in = ctx.getAssets().open(asset);
        FileOutputStream fos = new FileOutputStream(out);
        byte[] buf = new byte[65536];
        int n;
        while ((n = in.read(buf)) > 0) {
            fos.write(buf, 0, n);
        }
        fos.close();
        in.close();
        Log.i(TAG, "copied " + asset + " -> " + out.length() + "B");
    }

    public boolean isReady() {
        return spotter != null && stream != null;
    }

    /** Feed 16k mono PCM frames; wakes the listener when a keyword is detected. */
    public synchronized void accept(short[] buf, int n) {
        if (spotter == null || stream == null || n <= 0) {
            return;
        }
        try {
            float[] samples = new float[n];
            for (int i = 0; i < n; i++) {
                samples[i] = buf[i] / 32768.0f;
            }
            stream.acceptWaveform(samples, 16000);
            while (spotter.isReady(stream)) {
                spotter.decode(stream);
            }
            KeywordSpotterResult result = spotter.getResult(stream);
            String keyword = result == null ? "" : result.getKeyword();
            if (keyword != null) {
                keyword = keyword.trim();
            }
            if (keyword != null && !keyword.isEmpty()) {
                long now = System.currentTimeMillis();
                if (now - lastWakeAt > 1500) {
                    lastWakeAt = now;
                    Log.i(TAG, "wake: " + keyword);
                    listener.onWake(keyword);
                }
                spotter.reset(stream);
            }
        } catch (Throwable e) {
            Log.w(TAG, "kws accept: " + e.getMessage());
        }
    }

    public synchronized void close() {
        try {
            if (stream != null) {
                stream.release();
            }
        } catch (Throwable ignored) {
        }
        try {
            if (spotter != null) {
                spotter.release();
            }
        } catch (Throwable ignored) {
        }
    }
}
