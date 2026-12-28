package com.ubt.companion;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaPlayer;
import android.media.MediaRecorder;
import android.os.BatteryManager;
import android.os.Build;
import android.util.Log;

import com.ubt.companion.job.AudioEvidence;
import com.ubt.companion.job.BatteryPolicy;
import com.ubt.companion.job.CallPolicy;
import com.ubt.companion.job.EmergencyPolicy;
import com.ubt.companion.job.ChatResiliencePolicy;
import com.ubt.companion.job.EchoGuard;
import com.ubt.companion.job.MotionPolicy;
import com.ubt.companion.job.ReplyGesturePolicy;
import com.ubt.companion.job.SdkGesturePolicy;
import com.ubt.companion.job.SpeakingAnimPolicy;
import com.ubt.companion.job.TelephonyPolicy;
import com.ubt.companion.job.VisionChatPolicy;
import com.ubt.companion.job.VisionFrameService;
import com.ubt.companion.job.WakeEchoPolicy;
import com.ubt.companion.job.WakeGuard;
import com.ubt.companion.job.WifiQrPolicy;
import com.ubt.companion.job.WifiQrSessionPolicy;
import com.ubt.companion.mini.MiniChannel;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.List;
import java.util.Locale;
import java.text.SimpleDateFormat;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/** Cloud device agent: heartbeat, command lease/ack, and voice QA -> TTS. */
public final class CloudAgent {
    private static final String TAG = "UbCloud";
    private static final String ACTION_BASE = "https://www.rongyaohui.com.cn/robot-actions";

    private final Context ctx;
    private final MiniChannel channel;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final ExecutorService asrWorker = Executors.newSingleThreadExecutor();
    private final ExecutorService chatExecutor = Executors.newCachedThreadPool();
    private final java.util.concurrent.atomic.AtomicLong chatGeneration =
            new java.util.concurrent.atomic.AtomicLong();
    private final java.util.concurrent.atomic.AtomicInteger turnCanceled =
            new java.util.concurrent.atomic.AtomicInteger();
    private volatile HttpURLConnection activeChatConn;
    private volatile boolean chatBusy;
    private volatile long chatStartedAt;
    private volatile String lastChatError = "";
    private volatile long lastChatMs = -1;
    private volatile long lastChatFirstDeltaMs = -1;
    private volatile long lastChatFirstSpeechMs = -1;
    private volatile long lastChatTtftMs = -1;
    private volatile long lastChatResetAt = 0;
    private volatile String lastChatResetCloud = "";
    private volatile VoiceEngine voice;
    private volatile boolean engineMode;
    private volatile int pendingMicSource = 0;
    private volatile boolean wakeEnabled = true;
    private volatile String wakeTokens = "";
    private volatile boolean wakeEnEnabled = false;
    private volatile String wakeEnTokens = "";
    private volatile JSONArray wakeEnWords = new JSONArray();
    private volatile String aecMode = "soft";
    private volatile boolean idleChatEnabled = false;
    private volatile long idleSilenceMs = 600000;
    private volatile String idleQuietStart = "22:00";
    private volatile String idleQuietEnd = "08:00";
    private volatile JSONArray idleTopics = new JSONArray();
    private volatile java.util.Map<String, String> customEmotions = new java.util.HashMap<String, String>();
    private volatile long lastInteractionAt = System.currentTimeMillis();
    private volatile int idleTopicIndex = 0;
    private volatile long followUpUntil = 0;
    private int echoSuspectTurns = 0;
    private static final Object askLock = new Object();
    private static AskWait activeAsk;

    private static final class AskWait {
        String question = "";
        long deadline = 0;
        String[] choices;
        boolean answered;
        String transcript = "";
        int choiceIndex = -1;
        byte[] pcm;
        int pcmMs;
    }
    private volatile int ttsGeneration = 0;
    private volatile MediaPlayer currentPlayer;
    private volatile CountDownLatch currentLatch;
    private volatile boolean ttsAbort;
    private volatile boolean audioBridgeExclusive;
    private volatile long lastVisionAttemptAt = 0;
    private static final Object EMERGENCY_PCM_LOCK = new Object();
    private static final java.util.HashMap<String, byte[]> EMERGENCY_PCM_CACHE =
            new java.util.HashMap<String, byte[]>();
    private static volatile String lastPcmDiag = "";

    public static String lastPcmDiag() {
        return lastPcmDiag;
    }
    private static volatile CloudAgent instance;
    private static final java.util.concurrent.atomic.AtomicReference<String> pendingAsk =
            new java.util.concurrent.atomic.AtomicReference<>(null);
    private static final java.util.concurrent.atomic.AtomicReference<String> pendingSpeak =
            new java.util.concurrent.atomic.AtomicReference<>(null);
    private static volatile boolean pendingListen = false;
    private static volatile boolean debugListening = false;
    private final Object sayLock = new Object();
    private final AtomicLong lastTurn = new AtomicLong(0);

    private volatile String sessionToken;
    private volatile String lastAnswer = "";
    private volatile long lastAnswerAt = 0;
    private volatile long lastTtsEndAt = 0;
    private final EchoGuard echoGuard = new EchoGuard();
    private volatile JSONObject lastGesture;
    private volatile long lastReplyGestureAt;
    private volatile long lastReplyGestureActionAt;
    private final java.util.concurrent.atomic.AtomicInteger gestureCount =
            new java.util.concurrent.atomic.AtomicInteger();
    private final java.util.concurrent.atomic.AtomicInteger expressionCount =
            new java.util.concurrent.atomic.AtomicInteger();
    private final ReplyGesturePolicy.TurnGuard replyGestureTurn = new ReplyGesturePolicy.TurnGuard();
    private volatile long replyGestureGeneration = 0;
    private final BatteryPolicy.State batteryPolicyState = new BatteryPolicy.State();
    private volatile String lastBatteryNotice = "";
    private volatile long lastBatteryNoticeAt = 0;
    private final java.util.concurrent.atomic.AtomicInteger batteryNoticeCount =
            new java.util.concurrent.atomic.AtomicInteger();
    private final java.util.concurrent.atomic.AtomicInteger gestureSkipped =
            new java.util.concurrent.atomic.AtomicInteger();
    private final java.util.concurrent.atomic.AtomicInteger gestureFailed =
            new java.util.concurrent.atomic.AtomicInteger();
    private volatile long gestureSdkBackoffUntil = 0;
    private volatile boolean gestureWasOnline = true;
    private volatile String lastGestureSkipReason = "";
    private volatile long lastGestureSkipAt = 0;
    private volatile long lastGestureFailureShownAt = 0;
    private final java.util.concurrent.atomic.AtomicInteger speakingAnimCount =
            new java.util.concurrent.atomic.AtomicInteger();
    private final java.util.concurrent.atomic.AtomicInteger speakingAnimSkipped =
            new java.util.concurrent.atomic.AtomicInteger();
    private final java.util.concurrent.atomic.AtomicInteger speakingAnimFailed =
            new java.util.concurrent.atomic.AtomicInteger();
    private final java.util.concurrent.atomic.AtomicInteger speakingAnimIndex =
            new java.util.concurrent.atomic.AtomicInteger();
    private volatile JSONObject lastSpeakingAnim;
    private volatile String lastSpeakingAnimSkipReason = "";
    private volatile long speakingAnimGeneration = 0;
    private volatile boolean speakingAnimActive = false;
    private volatile long speakingAnimBackoffUntil = 0;
    private volatile boolean speakingAnimWasOnline = true;
    private final java.util.ArrayDeque<JSONObject> speakingAnimRecent =
            new java.util.ArrayDeque<JSONObject>();
    private volatile String welcome = "我在，请讲。";
    private volatile int asrWindowMs = 9000;
    private volatile String[] wakeWords = new String[]{"云班长", "班长"};
    private volatile boolean ttsEnabled = true;
    private volatile String asrEngine = "qwen";
    private volatile String ttsEngine = "qwen";
    private volatile int vadRms = 350;
    private volatile long lastWelcomeAt = 0;
    private volatile long lastEmptyAsrLog = 0;
    private volatile JSONArray skills = new JSONArray();
    private volatile boolean lowBatteryWarned = false;
    private volatile String voicePauseReason = "";
    private volatile boolean voicePauseApplied = false;
    private volatile boolean allowChargingMotion = false;
    private volatile long configUpdatedAt = 0;
    private volatile String lastConfigError = "";
    private volatile JSONArray agentCache = null;
    private volatile long agentCacheAt = 0;
    private volatile boolean strangerWatch = false;
    private volatile long strangerLastAlert = 0;
    private volatile long familiarLastGreet = 0;
    private volatile long wakeTestUntil = 0;
    private volatile RealtimeClient realtime;
    private volatile boolean realtimeActive;
    private volatile long realtimeStartedAt = 0;
    private volatile long realtimeLastActivity = 0;
    private volatile long realtimeLastSpokenAt = 0;
    private volatile long realtimeListenUntil = 0;
    private volatile String lastRealtimeError = "";
    private volatile String realtimeVoiceDefault = "";
    private volatile boolean realtimeRetry = false;
    private volatile long realtimeCooldownUntil = 0;
    private volatile long realtimeReconnectAt = 0;
    private volatile JSONObject lastCustomAction = new JSONObject();
    private volatile long realtimeGestureAt = 0;
    private volatile long realtimeMuteUntil = 0;
    private volatile long musicDuckUntil = 0;
    private volatile long lastMusicStopAt = 0;
    private volatile long lastRealUserAt = 0;
    private volatile int unsolicitedFinals = 0;
    private volatile int wakeCount = 0;
    private volatile long lastWakeAt = 0;
    private volatile boolean outputMuted;
    private volatile long inputGeneration;
    private final java.util.ArrayDeque<Long> firstAudioSamples = new java.util.ArrayDeque<Long>();
    private volatile long rtTapCalls = 0;
    private volatile long rtTapMuted = 0;
    private volatile boolean realtimeGestureBusy = false;
    private volatile StringBuilder realtimeTranscript = new StringBuilder();
    private volatile String faceId = "";
    private volatile String faceName = "";
    private volatile long faceAt = 0;
    private volatile String personReadyId = "";
    private volatile String personDisplayName = "";
    private volatile long personReadyAt = 0;
    private volatile String sessionFaceId = "";
    private volatile String sessionFaceName = "";
    private final java.util.Map<String, TaskWatch> agentTasks =
            new java.util.concurrent.ConcurrentHashMap<String, TaskWatch>();
    private static final int LOW_BATTERY_ACTION = 20;

    public CloudAgent(Context ctx, MiniChannel channel) {
        this.ctx = ctx;
        this.channel = channel;
        this.allowChargingMotion = Config.motionAllowCharging(ctx);
    }

    public void start() {
        if (Config.deviceKey(ctx).isEmpty()) {
            Log.w(TAG, "no device key provisioned; cloud agent idle");
            return;
        }
        if (!running.compareAndSet(false, true)) {
            return;
        }
        instance = this;
        EmergencyManager.init(ctx);
        CallController.init(ctx, new CallController.Listener() {
            @Override
            public void onCallEnded(String label, String number, boolean wasConnected) {
                String msg = wasConnected ? "通话已结束" : "电话没有接通";
                CallManager.noteEnded(wasConnected ? "ended" : "not_connected");
            Log.i(TAG, "native call ended label=" + label + " number=" + number
                        + " connected=" + wasConnected);
                caption("语音：" + msg);
                sayForce(msg);
            }
        });
        loadConfig();
        if (voice == null) {
            startVoiceEngine();
        }
        pendingSpeak.set(null);
        String queued = pendingAsk.getAndSet(null);
        if (queued != null) {
            runDebugAsk(queued);
        }
        if (pendingListen) {
            pendingListen = false;
            runDebugListen();
        }
        thread("cloud-hb", new Runnable() {
            @Override
            public void run() {
                heartbeatLoop();
            }
        });
        thread("cloud-cmd", new Runnable() {
            @Override
            public void run() {
                commandLoop();
            }
        });
        thread("cloud-voice", new Runnable() {
            @Override
            public void run() {
                voiceLoop();
            }
        });
        thread("cloud-janitor", new Runnable() {
            @Override
            public void run() {
                janitorLoop();
            }
        });
        thread("agent-prefetch", new Runnable() {
            @Override
            public void run() {
                getAgentArray(true);
            }
        });
        thread("config-watch", new Runnable() {
            @Override
            public void run() {
                while (running.get()) {
                    sleep(60000);
                    if (running.get()) {
                        loadConfig();
                    }
                }
            }
        });
        thread("idle-chat", new Runnable() {
            @Override
            public void run() {
                idleChatLoop();
            }
        });
        thread("presence-cache", new Runnable() {
            @Override
            public void run() {
                while (running.get()) {
                    sleep(60000);
                    if (!running.get() || !wakeEnabled || realtimeActive
                            || CompanionService.isPrivacy()) {
                        continue;
                    }
                    VoiceEngine v = voice;
                    if (v == null || v.isSpeaking() || v.isSampling()) {
                        continue;
                    }
                    try {
                        java.util.List<MiniChannel.FaceInfo> fs =
                                channel == null ? null : channel.faceRecognise(2500);
                        if (fs == null) {
                            continue;
                        }
                        String id = "";
                        String name = "";
                        for (MiniChannel.FaceInfo f : fs) {
                            if (f != null && f.name != null && !f.name.trim().isEmpty() && !isUnknownName(f.name)) {
                                id = f.id == null ? "" : f.id;
                                name = f.name.trim();
                                break;
                            }
                        }
                        faceId = id;
                        faceName = name;
                        faceAt = System.currentTimeMillis();
                        Log.i(TAG, "presence cache name=" + name + " id=" + id);
                        if (!name.isEmpty()) {
                            ensurePersonForFace(id, name);
                        }
                    } catch (Exception ignored) {
                    }
                }
            }
        });
        thread("music-mode", new Runnable() {
            @Override
            public void run() {
                while (running.get()) {
                    boolean playing = CompanionService.isMusicPlaying();
                    VoiceEngine v = voice;
                    if (v != null) {
                        v.setMusicMode(playing);
                        v.setMaxUtteranceMs(playing ? 2500 : 12000);
                    }
                    if (playing && realtimeActive) {
                        Log.i(TAG, "music playing, end realtime");
                        endRealtime(null);
                    }
                    sleep(1000);
                }
            }
        });
        thread("light-policy", new Runnable() {
            @Override
            public void run() {
                while (running.get()) {
                    String s;
                    if (CompanionService.isPrivacy()) {
                        s = LightPolicy.PRIVACY;
                    } else {
                        RealtimeClient rt = realtime;
                        VoiceEngine v = voice;
                        if ((rt != null && (rt.isResponseActive() || rt.isSpeaking()))
                                || (v != null && v.isSpeaking())) {
                            s = LightPolicy.SPEAKING;
                        } else if (realtimeActive
                                || System.currentTimeMillis() < followUpUntil
                                || System.currentTimeMillis() < wakeTestUntil) {
                            s = LightPolicy.LISTENING;
                        } else {
                            s = LightPolicy.IDLE;
                        }
                    }
                    LightPolicy.setState(s);
                    sleep(1000);
                }
            }
        });
        thread("battery-watch", new Runnable() {
            @Override
            public void run() {
                batteryWatchLoop();
            }
        });
        Log.i(TAG, "agent started");
    }

    public static void debugListen() {
        CloudAgent agent = instance;
        if (agent != null) {
            agent.runDebugListen();
        } else {
            pendingListen = true;
        }
    }

    private void runDebugListen() {
        Log.i(TAG, "debug listen disabled (AIControl banned)");
    }

    public static void debugAsk(String query) {
        if (query == null || query.trim().isEmpty()) {
            return;
        }
        CloudAgent agent = instance;
        if (agent != null) {
            agent.runDebugAsk(query.trim());
        } else {
            pendingAsk.set(query.trim());
        }
    }

    /** Diagnostic/Hub entry: run one recognized sentence through the local intents. */
    public static String debugIntent(String text) {
        CloudAgent a = instance;
        if (a == null || text == null || text.trim().isEmpty()) {
            return "agent=off";
        }
        String t = text.trim();
        if (a.tryPostureResetIntent(t)) {
            return "posture_reset";
        }
        if (a.tryEmergencyIntent(t)) {
            return "emergency";
        }
        if (a.tryCallIntent(t)) {
            return "call";
        }
        if (a.tryWifiProvisionIntent(t)) {
            return "wifi_qr";
        }
        if (a.tryVisionIntent(t)) {
            return "vision";
        }
        if (a.tryMotionOrActionIntent(t)) {
            return "motion";
        }
        if (a.tryPlayMusicIntent(t)) {
            return "music";
        }
        if (isStopCommand(t)) {
            a.stopAllAudio("已停止");
            return "stop";
        }
        return "unmatched";
    }

    public static void onCallAudioBridgeState(boolean active) {
        CloudAgent a = instance;
        if (a == null) {
            return;
        }
        a.applyCallAudioBridgeState(active);
    }

    private void applyCallAudioBridgeState(boolean active) {
        audioBridgeExclusive = active;
        if (active) {
            cancelChat("audio_bridge");
            ttsGeneration++;
            ttsAbort = true;
            stopPlayback();
            if (CompanionService.isMusicPlaying()) {
                CompanionService.stopMusic();
            }
            refreshVoicePause(false);
            Log.i(TAG, "call audio bridge exclusive=true voice paused");
        } else {
            refreshVoicePause(false);
            Log.i(TAG, "call audio bridge exclusive=false voice restored");
        }
    }

    public static void captionExternal(String text) {
        CloudAgent a = instance;
        if (a != null && text != null && !text.trim().isEmpty()) {
            a.caption(text.trim());
        }
    }

    public static boolean sayBlockingExternal(String text) {
        CloudAgent a = instance;
        if (a == null || text == null || text.trim().isEmpty()) {
            return false;
        }
        try {
            return a.say(text.trim(), true);
        } catch (Throwable e) {
            Log.w(TAG, "sayBlockingExternal: " + e.getMessage());
            return false;
        }
    }

    /** Downloads Qwen TTS audio to a cache file (mp3) without playing it. */
    private File downloadQwenTtsFile(String spoken) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(base() + "/devices/" + sn() + "/tts").openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) {
            Tls.apply((javax.net.ssl.HttpsURLConnection) c);
        }
        c.setConnectTimeout(5000);
        c.setReadTimeout(40000);
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        c.setRequestProperty("Authorization", "Bearer " + Config.deviceKey(ctx));
        c.setRequestProperty("x-api-key", Config.deviceKey(ctx));
        c.setRequestProperty("Accept-Encoding", "identity");
        JSONObject body = new JSONObject();
        body.put("text", spoken);
        OutputStream os = c.getOutputStream();
        os.write(body.toString().getBytes(StandardCharsets.UTF_8));
        os.close();
        int code = c.getResponseCode();
        InputStream in = code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream();
        StringBuilder sb = new StringBuilder();
        if (in != null) {
            BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
            String line;
            while ((line = r.readLine()) != null) {
                sb.append(line);
            }
            r.close();
        }
        if (code < 200 || code >= 300) {
            throw new IllegalStateException("tts http " + code);
        }
        JSONObject resp = new JSONObject(sb.toString());
        JSONObject data = resp.optJSONObject("data");
        String b64 = data == null ? "" : data.optString("audio", "");
        if (b64.isEmpty()) {
            throw new IllegalStateException("tts_no_audio");
        }
        String format = data == null ? "mp3" : data.optString("format", "mp3");
        byte[] bytes = android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
        File f = new File(ctx.getCacheDir(), "wav".equals(format) ? "tts_emergency.wav" : "tts_emergency.mp3");
        FileOutputStream fos = new FileOutputStream(f);
        fos.write(bytes);
        fos.close();
        return f;
    }

    /** Synthesizes TTS to PCM16 16k mono (cached) for audio-bridge AI script injection. */
    public static byte[] synthesizeSpeechPcm(String text) {
        String t = text == null ? "" : text.trim();
        if (t.isEmpty()) {
            return new byte[0];
        }
        synchronized (EMERGENCY_PCM_LOCK) {
            byte[] cached = EMERGENCY_PCM_CACHE.get(t);
            if (cached != null && cached.length > 0) {
                return cached;
            }
        }
        CloudAgent a = instance;
        if (a == null) {
            lastPcmDiag = "agent_null";
            return new byte[0];
        }
        byte[] pcm = new byte[0];
        String cloudDiag = "";
        try {
            File f = a.downloadQwenTtsFile(t);
            cloudDiag = "downloaded file=" + f.length();
            pcm = PcmDecoder.decodeToMonoPcm16(f, 16000);
            cloudDiag += " pcm=" + pcm.length + " decErr=" + PcmDecoder.lastError;
        } catch (Throwable e) {
            cloudDiag = "error=" + e.getClass().getSimpleName() + ": " + e.getMessage();
            Log.w(TAG, "cloud tts failed, trying script audioUrl: " + cloudDiag);
        }
        lastPcmDiag = cloudDiag;
        if (pcm.length == 0) {
            JSONObject ecfg = Config.emergencyConfig(a.ctx);
            JSONObject scriptCfg = ecfg.optJSONObject("script");
            String audioUrl = scriptCfg == null ? "" : scriptCfg.optString("audioUrl", "").trim();
            if (!audioUrl.isEmpty()) {
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(audioUrl).openConnection();
                    c.setConnectTimeout(3000);
                    c.setReadTimeout(12000);
                    c.setRequestMethod("GET");
                    int code = c.getResponseCode();
                    if (code >= 200 && code < 300) {
                        InputStream in = c.getInputStream();
                        ByteArrayOutputStream bo = new ByteArrayOutputStream();
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            bo.write(buf, 0, n);
                        }
                        in.close();
                        c.disconnect();
                        byte[] wav = bo.toByteArray();
                        byte[] fb = PcmDecoder.decodeBytesToMonoPcm16(a.ctx, wav, 16000);
                        lastPcmDiag += " fallbackUrl=" + audioUrl + " wavBytes=" + wav.length
                                + " fbPcm=" + fb.length + " fbErr=" + PcmDecoder.lastError;
                        if (fb.length > 0) {
                            pcm = fb;
                        }
                    } else {
                        lastPcmDiag += " fallbackUrlHttp=" + code;
                    }
                } catch (Throwable fe) {
                    lastPcmDiag += " fallbackUrlErr=" + fe.getMessage();
                }
            }
        }
        if (pcm.length == 0) {
            Log.w(TAG, "synthesizeSpeechPcm failed: " + lastPcmDiag);
            return new byte[0];
        }
        synchronized (EMERGENCY_PCM_LOCK) {
            if (EMERGENCY_PCM_CACHE.size() >= 8) {
                EMERGENCY_PCM_CACHE.clear();
            }
            EMERGENCY_PCM_CACHE.put(t, pcm);
        }
        Log.i(TAG, "emergency tts pcm chars=" + t.length() + " bytes=" + pcm.length
                + " ms=" + AudioEvidence.durationMs(pcm.length, 16000, 1, 16)
                + " diag=" + lastPcmDiag);
        return pcm;
    }

    public static String transcribePcmPublic(byte[] pcm) {
        CloudAgent a = instance;
        if (a == null || pcm == null || pcm.length < 1600) {
            return "";
        }
        try {
            String t = a.transcribe(pcm);
            return t == null ? "" : t.trim();
        } catch (Throwable e) {
            Log.w(TAG, "transcribePcmPublic failed: " + e.getMessage());
            return "";
        }
    }

    public static void sayForce(final String text) {        if (text == null || text.trim().isEmpty()) {
            return;
        }
        CloudAgent agent = instance;
        if (agent == null) {
            return;
        }
        agent.lastInteractionAt = System.currentTimeMillis();
        thread("cloud-say-force", new Runnable() {
            @Override
            public void run() {
                CloudAgent a = instance;
                if (a == null) {
                    return;
                }
                try {
                    a.say(text.trim(), true);
                } catch (Exception e) {
                    Log.w(TAG, "sayForce failed: " + e.getMessage());
                }
            }
        });
    }

    public static void sayNow(final String text) {        if (text == null || text.trim().isEmpty()) {
            return;
        }
        CloudAgent agent = instance;
        if (agent == null) {
            pendingSpeak.set(text.trim());
            return;
        }
        agent.lastInteractionAt = System.currentTimeMillis();
        thread("cloud-say", new Runnable() {
            @Override
            public void run() {
                CloudAgent agent = instance;
                if (agent == null) {
                    return;
                }
                try {
                    agent.say(text.trim());
                } catch (Exception e) {
                    Log.w(TAG, "sayNow failed: " + e.getMessage());
                }
            }
        });
    }

    public static boolean sayAsync(String text) {
        if (instance == null || text == null || text.trim().isEmpty()) {
            return false;
        }
        sayNow(text.trim());
        return true;
    }

    public static boolean startVoiceSample(int seconds) {
        CloudAgent a = instance;
        if (a == null || a.voice == null) {
            return false;
        }
        File dir = new File(a.ctx.getFilesDir(), "samples");
        if (!dir.exists() && !dir.mkdirs()) {
            return false;
        }
        return a.voice.startSample(new File(dir, "sample.wav"), seconds);
    }

    public static File voiceSampleFile() {
        CloudAgent a = instance;
        if (a == null) {
            return null;
        }
        return new File(new File(a.ctx.getFilesDir(), "samples"), "sample.wav");
    }

    public static boolean isVoiceSampling() {
        CloudAgent a = instance;
        return a != null && a.voice != null && a.voice.isSampling();
    }

    public static int voiceSampleBytes() {
        CloudAgent a = instance;
        return a == null || a.voice == null ? 0 : a.voice.sampleBytes();
    }

    public static String restartMic(int source) {
        CloudAgent a = instance;
        if (a == null) {
            return "agent=off";
        }
        VoiceEngine old = a.voice;
        if (old == null) {
            a.pendingMicSource = source;
            a.startVoiceEngine();
            return "src=" + source + (a.voice != null ? " ok" : " failed");
        }
        if (a.realtimeActive) {
            a.endRealtime("切换麦克风");
        }
        a.pendingMicSource = source;
        a.voice = null;
        old.stop();
        a.startVoiceEngine();
        return "src=" + source + (a.voice != null ? " ok" : " failed");
    }

    private String resolveEmotion(String name) {
        if (name == null) {
            return null;
        }
        String n = name.trim();
        if (n.isEmpty()) {
            return null;
        }
        String id = customEmotions.get(n);
        return id != null ? id : n;
    }

    public static String playEmotion(String name) {
        CloudAgent a = instance;
        if (a == null || a.channel == null) {
            return null;
        }
        final String expressionId = a.resolveEmotion(name);
        if (expressionId == null) {
            return null;
        }
        try {
            MiniChannel.Result r = a.channel.expression(expressionId);
            return r.ok ? expressionId : null;
        } catch (Exception e) {
            Log.w(TAG, "expression failed: " + e.getMessage());
            return null;
        }
    }

    public static JSONObject customActionsJson() {
        JSONObject res = new JSONObject();
        try {
            JSONArray arr = new JSONArray();
            File dir = new File("/sdcard/customize/actions");
            File[] files = dir.listFiles();
            if (files != null) {
                java.util.Arrays.sort(files, new java.util.Comparator<File>() {
                    @Override
                    public int compare(File a, File b) {
                        return a.getName().compareToIgnoreCase(b.getName());
                    }
                });
                for (File f : files) {
                    String n = f.getName();
                    if (!n.toLowerCase().endsWith(".ubx") || f.length() <= 0) {
                        continue;
                    }
                    JSONObject one = new JSONObject();
                    one.put("name", n.substring(0, n.length() - 4));
                    one.put("size", f.length());
                    boolean ubx = false;
                    try {
                        byte[] head = new byte[16];
                        java.io.FileInputStream fis = new java.io.FileInputStream(f);
                        int hn = fis.read(head);
                        fis.close();
                        ubx = hn > 0 && new String(head, 0, hn, "ISO-8859-1").startsWith("ubx-mini");
                    } catch (Exception ignored) {
                    }
                    one.put("ubx", ubx);
                    one.put("playable", true);
                    arr.put(one);
                }
            }
            res.put("ok", true);
            res.put("note", "动作由机器人自定义目录加载；试播前请确认周围空间安全");
            res.put("actions", arr);
        } catch (Exception e) {
            try {
                res.put("ok", false);
                res.put("error", e.getMessage());
            } catch (Exception ignored) {
            }
        }
        return res;
    }

    /** Tool-gateway adapters: same channel calls the HTTP routes use. */
    public static MiniChannel.Result toolAction(String name) {
        CloudAgent a = instance;
        if (a == null || a.channel == null || name == null || name.trim().isEmpty()) {
            return null;
        }
        try {
            return a.channel.action(name.trim());
        } catch (Exception e) {
            return null;
        }
    }

    public static MiniChannel.Result toolExpression(String id) {
        CloudAgent a = instance;
        if (a == null || a.channel == null || id == null || id.trim().isEmpty()) {
            return null;
        }
        try {
            return a.channel.expression(id.trim());
        } catch (Exception e) {
            return null;
        }
    }

    public static java.util.List<MiniChannel.FaceInfo> toolFaceRecognise(int timeoutMs) {
        CloudAgent a = instance;
        if (a == null || a.channel == null) {
            return null;
        }
        try {
            return a.channel.faceRecognise(timeoutMs);
        } catch (Exception e) {
            return null;
        }
    }

    public static JSONObject playCustomAction(String name, boolean dry) {        JSONObject res = new JSONObject();
        try {
            if (name == null || !name.matches("[A-Za-z0-9_\\-]{1,40}")) {
                res.put("ok", false);
                res.put("error", "动作名称无效");
                return res;
            }
            File f = new File("/sdcard/customize/actions/" + name + ".ubx");
            if (!f.isFile() || f.length() <= 0) {
                res.put("ok", false);
                res.put("error", "动作文件不存在");
                return res;
            }
            boolean ubx = false;
            try {
                byte[] head = new byte[16];
                java.io.FileInputStream fis = new java.io.FileInputStream(f);
                int hn = fis.read(head);
                fis.close();
                ubx = hn > 0 && new String(head, 0, hn, "ISO-8859-1").startsWith("ubx-mini");
            } catch (Exception ignored) {
            }
            res.put("name", name);
            res.put("format", ubx ? "ubx-mini" : "legacy");
            if (dry) {
                res.put("ok", true);
                res.put("dry", true);
                return res;
            }
            String block = CompanionService.actionBlockReason();
            if (block != null) {
                res.put("ok", false);
                res.put("preflight", true);
                res.put("error", block);
                res.put("message", block);
                return res;
            }
            CloudAgent a = instance;
            if (a == null || a.channel == null) {
                res.put("ok", false);
                res.put("error", MotionPolicy.NOT_READY);
                return res;
            }
            MiniChannel.Result r = a.channel.customAction(name);
            res.put("ok", r.ok);
            res.put("code", r.code);
            if (r.ok) {
                res.put("message", "好，动作完成");
            } else {
                String msg = MotionPolicy.actionFailure(r.timedOut, r.code);
                res.put("error", msg);
                res.put("message", msg);
                Log.i(TAG, "customAction " + name + " code=" + r.code + " timedOut=" + r.timedOut);
            }
            JSONObject la = new JSONObject();
            la.put("name", name);
            la.put("ok", r.ok);
            la.put("code", r.code);
            la.put("at", System.currentTimeMillis());
            a.lastCustomAction = la;
        } catch (Exception e) {
            try {
                Log.w(TAG, "customAction " + name + " error: " + e.getMessage());
                res.put("ok", false);
                res.put("error", MotionPolicy.actionFailure(false, -1));
            } catch (Exception ignored) {
            }
        }
        return res;
    }

    public static JSONObject healthJson() {
        JSONObject o = new JSONObject();
        try {
            CloudAgent a = instance;
            VoiceEngine v = a == null ? null : a.voice;
            o.put("ok", a != null);
            try {
                JSONObject sensor = CompanionService.sensorState();
                o.put("posture", sensor.opt("posture"));
                o.put("postureName", sensor.optString("posture_name", ""));
                o.put("postureStale", sensor.optBoolean("postureStale", false));
                o.put("postureSource", sensor.optString("postureSource", "unknown"));
                o.put("postureAt", sensor.opt("postureAt"));
                o.put("postureAgeMs", sensor.opt("postureAgeMs"));
                o.put("postureResetAt", sensor.opt("postureResetAt"));
                o.put("postureResetReason", sensor.optString("postureResetReason", ""));
                o.put("fallDetected", sensor.opt("fallDetected"));
                o.put("lastFallAt", sensor.opt("lastFallAt"));
            } catch (Exception ignored) {
            }
            if (v != null) {
                o.put("micRms", Math.round(v.getLastRms() * 10000) / 10000.0);
                o.put("micDb", Math.round(20 * Math.log10(Math.max(v.getLastRms(), 1) / 32768.0) * 10) / 10.0);
                o.put("micPeak", v.getLastPeak());
                o.put("micSource", v.getLastSource());
                o.put("silentReopens", v.getLastSilentReopens());
                o.put("speaking", v.isSpeaking());
                o.put("sampling", v.isSampling());
                o.put("kwsZh", v.getKws() != null && v.getKws().isReady());
                o.put("kwsEn", v.getKwsExtra() != null && v.getKwsExtra().isReady());
                o.put("aec", v.getAecMode());
            }
            o.put("wake", a == null || a.wakeEnabled);
            o.put("realtime", a != null && a.realtimeActive);
            o.put("realtimeReady", a != null && a.realtime != null && a.realtime.isReady());
            o.put("windowMs", a == null ? 0 : Math.max(0, a.realtimeListenUntil - System.currentTimeMillis()));
            o.put("lastRealtimeError", a == null ? "" : a.lastRealtimeError);
            o.put("gestureCount", a == null ? 0 : a.gestureCount.get());
            o.put("expressionCount", a == null ? 0 : a.expressionCount.get());
            o.put("lastGesture", a == null || a.lastGesture == null
                    ? JSONObject.NULL : a.lastGesture);
            o.put("chatBusy", a != null && a.chatBusy);
            o.put("chatStartedAt", a == null ? 0 : a.chatStartedAt);
            o.put("lastChatError", a == null ? "" : a.lastChatError);
            o.put("lastChatMs", a == null ? -1 : a.lastChatMs);
            o.put("lastChatFirstDeltaMs", a == null ? -1 : a.lastChatFirstDeltaMs);
            o.put("lastChatFirstSpeechMs", a == null ? -1 : a.lastChatFirstSpeechMs);
            o.put("lastChatTtftMs", a == null ? -1 : a.lastChatTtftMs);
            o.put("lastChatResetAt", a == null ? 0 : a.lastChatResetAt);
            o.put("lastChatResetCloud", a == null ? "" : a.lastChatResetCloud);
            o.put("turnCanceled", a == null ? 0 : a.turnCanceled.get());
            o.put("lastBatteryNotice", a == null ? "" : a.lastBatteryNotice);
            o.put("lastBatteryNoticeAt", a == null ? 0 : a.lastBatteryNoticeAt);
            o.put("batteryNoticeCount", a == null ? 0 : a.batteryNoticeCount.get());
            o.put("motionMinBattery", a == null ? 25 : Config.motionMinBattery(a.ctx));
            o.put("person", a == null ? "" : a.faceName);
            o.put("faceId", a == null ? "" : a.faceId);
            o.put("faceAge", a == null || a.faceAt == 0 ? -1 : (System.currentTimeMillis() - a.faceAt) / 1000);
            o.put("wakeCount", a == null ? 0 : a.wakeCount);
            o.put("lastWakeAge", a == null || a.lastWakeAt == 0 ? -1
                    : (System.currentTimeMillis() - a.lastWakeAt) / 1000);
            o.put("lastCustomAction", a == null ? new JSONObject() : a.lastCustomAction);
            o.put("battery", CompanionService.batteryNow());
            o.put("charging", CompanionService.chargingNow());
            o.put("voicePaused", v != null && v.isPaused());
            o.put("voicePauseReason", a == null ? "" : a.voicePauseReason);
            o.put("voicePauseThreshold", BatteryPolicy.VOICE_PAUSE_BELOW);
            o.put("chargeVoiceResumeMin", BatteryPolicy.CHARGE_VOICE_RESUME_MIN);
            o.put("lowBatteryHintThreshold", BatteryPolicy.LOW_BATTERY_HINT);
            o.put("lowBatteryHintEligible", BatteryPolicy.shouldHintLow(
                    CompanionService.batteryNow(), CompanionService.chargingNow()));
            int lvl = CompanionService.batteryNow();
            boolean allowMotionCharging = a != null && a.allowChargingMotion;
            o.put("motionAllowed", (!CompanionService.chargingNow() || allowMotionCharging) && lvl >= 20);
            o.put("allowChargingMotion", allowMotionCharging);
            o.put("chargingMotionPolicy", allowMotionCharging ? "allow" : "block");
            o.put("configUpdatedAt", a == null ? 0 : a.configUpdatedAt);
            o.put("lastConfigError", a == null ? "" : a.lastConfigError);
            o.put("sdk", a != null && a.channel != null && a.channel.isConnected());
            o.put("sdkOnline", a != null && a.channel != null && a.channel.isConnected());
            try {
                android.content.Context wctx = a != null && a.ctx != null ? a.ctx : CompanionService.appContext();
                if (wctx != null) {
                    JSONObject wsum = WifiConfigManager.get(wctx).summaryJson();
                    o.put("wifi", wsum);
                    o.put("wifiSsid", wsum.optString("ssid", ""));
                    o.put("wifiIp", wsum.optString("ip", ""));
                    o.put("wifiConnected", wsum.optBoolean("connected", false));
                    o.put("wifiQr", WifiQrProvisioner.get(wctx).summaryJson());
                }
            } catch (Exception ignored) {
            }
            JSONObject sdkWait = CompanionService.sdkWaitJson();
            java.util.Iterator<String> sdkWaitKeys = sdkWait.keys();
            while (sdkWaitKeys.hasNext()) {
                String k = sdkWaitKeys.next();
                o.put(k, sdkWait.opt(k));
            }
            o.put("gestureSkippedCount", a == null ? 0 : a.gestureSkipped.get());
            o.put("gestureFailedCount", a == null ? 0 : a.gestureFailed.get());
            o.put("lastGestureSkipReason", a == null ? "" : a.lastGestureSkipReason);
            o.put("lastGestureSkipAt", a == null ? 0 : a.lastGestureSkipAt);
            o.put("speakingAnimCount", a == null ? 0 : a.speakingAnimCount.get());
            o.put("speakingAnimSkippedCount", a == null ? 0 : a.speakingAnimSkipped.get());
            o.put("speakingAnimFailedCount", a == null ? 0 : a.speakingAnimFailed.get());
            o.put("lastSpeakingAnimSkipReason", a == null ? "" : a.lastSpeakingAnimSkipReason);
            o.put("lastSpeakingAnim", a == null || a.lastSpeakingAnim == null
                    ? JSONObject.NULL : a.lastSpeakingAnim);
            o.put("speakingAnimRecent", a == null ? new JSONArray() : a.speakingAnimRecentJson());
            JSONObject callSt = CallController.statusJson();
            o.put("callActive", callSt.optBoolean("active", false));
            o.put("callDialing", callSt.optBoolean("dialing", false));
            o.put("callId", callSt.optString("callId", ""));
            o.put("callState", callSt.optInt("callState", 0));
            o.put("callStateName", callSt.optString("callStateName", "CALL_STATE_IDLE"));
            o.put("callNumber", callSt.optString("callNumber", ""));
            o.put("callLabel", callSt.optString("callLabel", ""));
            o.put("callAudioRouted", callSt.optBoolean("audioRouted", false));
            o.put("lastCallMethod", callSt.optString("lastCallMethod", ""));
            o.put("lastCallError", callSt.optString("lastError", ""));
            JSONObject callEvents = CallGateway.eventsStatusJson();
            o.put("callEventCount", callEvents.optInt("count", 0));
            o.put("callEventFailCount", callEvents.optInt("failCount", 0));
            o.put("lastCallEvent", callEvents.optString("lastEvent", ""));
            o.put("lastCallEventAt", callEvents.optLong("lastEventAt", 0));
            o.put("lastCallEventOk", callEvents.optBoolean("lastEventOk", false));
            o.put("lastCallEventHttp", callEvents.optInt("lastEventHttp", 0));
            o.put("lastCallEventError", callEvents.optString("lastEventError", ""));
            JSONObject cmSt = CallManager.statusJson();
            JSONObject brSt = CallAudioBridge.statusJson();
            JSONObject emSt = EmergencyManager.statusJson();
            o.put("callManager", cmSt);
            o.put("audioBridge", brSt);
            o.put("emergency", emSt);
            o.put("callMode", cmSt.optString("mode", "idle"));
            o.put("callRoute", cmSt.optString("route", ""));
            o.put("callManagerActive", cmSt.optBoolean("active", false));
            o.put("audioBridgeActive", brSt.optBoolean("active", false));
            o.put("audioBridgeConnected", brSt.optBoolean("connected", false));
            o.put("emergencyActive", emSt.optBoolean("active", false));
            o.put("emergencyState", emSt.optString("state", "idle"));
            o.put("emergencyCountdownRemainingMs", emSt.optLong("countdownRemainingMs", 0));
            o.put("emergencyTrigger", emSt.optString("trigger", ""));
            o.put("emergencyContactsTried", emSt.opt("contactsTried"));
            o.put("lastEmergencyEvent", emSt.optString("lastEvent", ""));
            o.put("emergencyAiSpoken", emSt.optBoolean("aiSpoken", false));
            JSONObject emEv = emSt.optJSONObject("events");
            o.put("emergencyEventHttp", emEv == null ? 0 : emEv.optInt("lastEventHttp", 0));
            o.put("emergencyEventError", emEv == null ? "" : emEv.optString("lastEventError", ""));
            o.put("privacy", CompanionService.isPrivacy());
            o.put("muted", a != null && a.outputMuted);
            JSONObject light = new JSONObject();
            light.put("state", LightPolicy.state());
            light.put("sdk_cmd", LightPolicy.sdkCmd());
            light.put("cmd", LightPolicy.lastCommand());
            light.put("code", LightPolicy.lastCode());
            light.put("busy_source", LightPolicy.busySource());
            o.put("light", light);
            o.put("capabilities", capabilitiesJson(a));
            if (a != null) {
                try {
                    o.put("version", a.ctx.getPackageManager()
                            .getPackageInfo(a.ctx.getPackageName(), 0).versionName);
                } catch (Exception ignored) {
                }
            }
        } catch (Exception e) {
            try {
                o.put("ok", false);
                o.put("error", e.getMessage());
            } catch (Exception ignored) {
            }
        }
        return o;
    }

    public static JSONObject metricsJson() {
        JSONObject o = new JSONObject();
        try {
            CloudAgent a = instance;
            o.put("ok", a != null);
            if (a == null) {
                return o;
            }
            o.put("wakeCount", a.wakeCount);
            o.put("gestureCount", a.gestureCount.get());
            o.put("expressionCount", a.expressionCount.get());
            o.put("lastGesture", a.lastGesture == null ? JSONObject.NULL : a.lastGesture);
            o.put("sdkOnline", a.channel != null && a.channel.isConnected());
            JSONObject sdkWaitM = CompanionService.sdkWaitJson();
            java.util.Iterator<String> sdkWaitMKeys = sdkWaitM.keys();
            while (sdkWaitMKeys.hasNext()) {
                String k = sdkWaitMKeys.next();
                o.put(k, sdkWaitM.opt(k));
            }
            o.put("gestureSkippedCount", a.gestureSkipped.get());
            o.put("gestureFailedCount", a.gestureFailed.get());
            o.put("lastGestureSkipReason", a.lastGestureSkipReason);
            o.put("lastGestureSkipAt", a.lastGestureSkipAt);
            o.put("speakingAnimCount", a.speakingAnimCount.get());
            o.put("speakingAnimSkippedCount", a.speakingAnimSkipped.get());
            o.put("speakingAnimFailedCount", a.speakingAnimFailed.get());
            o.put("lastSpeakingAnimSkipReason", a.lastSpeakingAnimSkipReason);
            o.put("lastSpeakingAnim", a.lastSpeakingAnim == null ? JSONObject.NULL : a.lastSpeakingAnim);
            o.put("speakingAnimRecent", a.speakingAnimRecentJson());
            o.put("chatBusy", a.chatBusy);
            o.put("chatStartedAt", a.chatStartedAt);
            o.put("lastChatError", a.lastChatError);
            o.put("lastChatMs", a.lastChatMs);
            o.put("lastChatFirstDeltaMs", a.lastChatFirstDeltaMs);
            o.put("lastChatFirstSpeechMs", a.lastChatFirstSpeechMs);
            o.put("lastChatTtftMs", a.lastChatTtftMs);
            o.put("lastChatResetAt", a.lastChatResetAt);
            o.put("lastChatResetCloud", a.lastChatResetCloud);
            o.put("turnCanceled", a.turnCanceled.get());
            o.put("lastBatteryNotice", a.lastBatteryNotice);
            o.put("lastBatteryNoticeAt", a.lastBatteryNoticeAt);
            o.put("batteryNoticeCount", a.batteryNoticeCount.get());
            o.put("motionMinBattery", Config.motionMinBattery(a.ctx));
            o.put("voicePaused", a.voice != null && a.voice.isPaused());
            o.put("voicePauseReason", a.voicePauseReason);
            o.put("battery", CompanionService.batteryNow());
            o.put("charging", CompanionService.chargingNow());
            int lvlMetric = CompanionService.batteryNow();
            o.put("motionAllowed", (!CompanionService.chargingNow() || a.allowChargingMotion)
                    && lvlMetric >= 20);
            o.put("allowChargingMotion", a.allowChargingMotion);
            o.put("chargingMotionPolicy", a.allowChargingMotion ? "allow" : "block");
            JSONObject callMetric = CallController.statusJson();
            o.put("callActive", callMetric.optBoolean("active", false));
            o.put("callState", callMetric.optInt("callState", 0));
            o.put("callStateName", callMetric.optString("callStateName", "CALL_STATE_IDLE"));
            o.put("callNumber", callMetric.optString("callNumber", ""));
            o.put("callLabel", callMetric.optString("callLabel", ""));
            o.put("callAudioRouted", callMetric.optBoolean("audioRouted", false));
            o.put("lastCallError", callMetric.optString("lastError", ""));
            JSONObject callEventsMetric = CallGateway.eventsStatusJson();
            o.put("callEventCount", callEventsMetric.optInt("count", 0));
            o.put("callEventFailCount", callEventsMetric.optInt("failCount", 0));
            o.put("lastCallEvent", callEventsMetric.optString("lastEvent", ""));
            o.put("lastCallEventOk", callEventsMetric.optBoolean("lastEventOk", false));
            o.put("lastCallEventHttp", callEventsMetric.optInt("lastEventHttp", 0));
            JSONObject cmM = CallManager.statusJson();
            JSONObject brM = CallAudioBridge.statusJson();
            JSONObject emM = EmergencyManager.statusJson();
            o.put("callManager", cmM);
            o.put("audioBridge", brM);
            o.put("emergency", emM);
            o.put("callMode", cmM.optString("mode", "idle"));
            o.put("callRoute", cmM.optString("route", ""));
            o.put("audioBridgeActive", brM.optBoolean("active", false));
            o.put("audioBridgeConnected", brM.optBoolean("connected", false));
            o.put("emergencyActive", emM.optBoolean("active", false));
            o.put("emergencyState", emM.optString("state", "idle"));
            o.put("emergencyCountdownRemainingMs", emM.optLong("countdownRemainingMs", 0));
            o.put("lastEmergencyEvent", emM.optString("lastEvent", ""));
            o.put("emergencyAiSpoken", emM.optBoolean("aiSpoken", false));
            o.put("configUpdatedAt", a.configUpdatedAt);
            o.put("lastConfigError", a.lastConfigError);
            o.put("lastWakeAge", a.lastWakeAt == 0 ? -1
                    : (System.currentTimeMillis() - a.lastWakeAt) / 1000);
            long[] vals;
            synchronized (a.firstAudioSamples) {
                vals = new long[a.firstAudioSamples.size()];
                int i = 0;
                for (Long v : a.firstAudioSamples) {
                    vals[i++] = v;
                }
            }
            java.util.Arrays.sort(vals);
            JSONArray arr = new JSONArray();
            for (long v : vals) {
                arr.put(v);
            }
            o.put("firstAudioMs", arr);
            o.put("firstAudioP50", vals.length == 0 ? -1 : vals[vals.length / 2]);
            o.put("firstAudioP90", vals.length == 0 ? -1
                    : vals[Math.min(vals.length - 1, (int) Math.ceil(vals.length * 0.9) - 1)]);
        } catch (Exception ignored) {
        }
        return o;
    }

    public static JSONObject capabilitiesJson() {
        return capabilitiesJson(instance);
    }

    public static JSONObject capabilitiesJson(CloudAgent a) {        JSONObject c = new JSONObject();
        try {
            c.put("sdk", a != null && a.channel != null && a.channel.isConnected());
            c.put("firmware", Build.DISPLAY == null ? "unknown" : Build.DISPLAY);
            JSONObject f = new JSONObject();
            f.put("stop", true);
            f.put("light", LightPolicy.sdkCmd());
            f.put("privacy", true);
            f.put("music", true);
            f.put("actions", true);
            f.put("custom_action", true);
            f.put("sounds", false);
            f.put("face", true);
            f.put("wiki", false);
            f.put("translate", false);
            c.put("features", f);
            if (a != null) {
                c.put("realtime", a.realtimeActive);
                c.put("voicePaused", a.voice != null && a.voice.isPaused());
                c.put("voicePauseReason", a.voicePauseReason);
            }
        } catch (Exception ignored) {
        }
        return c;
    }

    public static JSONObject capsStatus() {
        JSONObject o = new JSONObject();
        try {
            CloudAgent a = instance;
            o.put("wake", a == null || a.wakeEnabled);
            o.put("aec", a == null ? "hard" : a.aecMode);
            o.put("idle", a != null && a.idleChatEnabled);
            JSONArray words = new JSONArray();
            if (a != null) {
                for (String w : a.wakeWords) {
                    words.put(w);
                }
            }
            o.put("wakeWords", words);
            o.put("wakeTokens", a == null || a.wakeTokens.isEmpty() ? 0 : a.wakeTokens.split("\n").length);
            o.put("enWake", a != null && a.wakeEnEnabled);
            JSONArray enWords = new JSONArray();
            if (a != null && a.wakeEnWords != null) {
                for (int i = 0; i < a.wakeEnWords.length(); i++) {
                    enWords.put(a.wakeEnWords.optString(i, ""));
                }
            }
            o.put("enWords", enWords);
            JSONArray emo = new JSONArray();
            if (a != null) {
                for (String n : a.customEmotions.keySet()) {
                    emo.put(n);
                }
            }
            o.put("emotions", emo);
        } catch (Exception ignored) {
        }
        try {
            o.put("install", InstallHelperService.stateJson());
            o.put("ota", Updater.lastInstall());
        } catch (Exception ignored) {
        }
        return o;
    }

    private void applyCaps(boolean wake, String tokens, boolean enWake, String enTokens, JSONArray enWords,
                           String aec, boolean idleOn, long silence,
                           String quietStart, String quietEnd, JSONArray topics) {
        boolean audioChanged = wake != wakeEnabled || !tokens.equals(wakeTokens)
                || enWake != wakeEnEnabled || !enTokens.equals(wakeEnTokens)
                || !aec.equals(aecMode);
        wakeEnabled = wake;
        wakeTokens = tokens;
        wakeEnEnabled = enWake;
        wakeEnTokens = enTokens;
        wakeEnWords = enWords == null ? new JSONArray() : enWords;
        aecMode = aec;
        idleChatEnabled = idleOn;
        idleSilenceMs = Math.max(60000, silence);
        idleQuietStart = quietStart;
        idleQuietEnd = quietEnd;
        idleTopics = topics;
        Log.i(TAG, "caps wake=" + wake + " enWake=" + enWake + " aec=" + aec + " idle=" + idleOn
                + " tokens=" + (tokens.isEmpty() ? 0 : tokens.split("\n").length)
                + " enTokens=" + (enTokens.isEmpty() ? 0 : enTokens.split("\n").length));
        if (audioChanged && voice != null) {
            if (realtimeActive) {
                endRealtime("应用新设置");
            }
            VoiceEngine old = voice;
            voice = null;
            old.stop();
            startVoiceEngine();
        }
    }

    private void idleChatLoop() {
        while (running.get()) {
            sleep(15000);
            if (!running.get() || !idleChatEnabled || realtimeActive
                    || outputMuted || CompanionService.isPrivacy()
                    || CompanionService.isMusicPlaying()) {
                continue;
            }
            VoiceEngine v = voice;
            if (v != null && (v.isSpeaking() || v.isSampling())) {
                continue;
            }
            long now = System.currentTimeMillis();
            if (now - lastInteractionAt < idleSilenceMs || inQuietHours()) {
                continue;
            }
            int level = batteryLevel();
            if (level >= 0 && level < BatteryPolicy.LOW_BATTERY_HINT) {
                continue;
            }
            String topic = nextIdleTopic();
            lastInteractionAt = now;
            Log.i(TAG, "idle chat: " + topic);
            caption("闲时闲聊");
            sayNow(topic);
        }
    }

    private boolean inQuietHours() {
        int start = minutesOf(idleQuietStart);
        int end = minutesOf(idleQuietEnd);
        if (start < 0 || end < 0 || start == end) {
            return false;
        }
        java.util.Calendar c = java.util.Calendar.getInstance();
        int m = c.get(java.util.Calendar.HOUR_OF_DAY) * 60 + c.get(java.util.Calendar.MINUTE);
        return start < end ? (m >= start && m < end) : (m >= start || m < end);
    }

    private int minutesOf(String hhmm) {
        try {
            String[] p = String.valueOf(hhmm).split(":");
            int h = Integer.parseInt(p[0]);
            int m = Integer.parseInt(p[1]);
            if (h < 0 || h > 23 || m < 0 || m > 59) {
                return -1;
            }
            return h * 60 + m;
        } catch (Exception e) {
            return -1;
        }
    }

    private String nextIdleTopic() {
        if (idleTopics != null && idleTopics.length() > 0) {
            String t = idleTopics.optString(idleTopicIndex % idleTopics.length(), "");
            idleTopicIndex++;
            if (!t.isEmpty()) {
                return t;
            }
        }
        String[] def = {"老班长，需要我帮您查查最近的政策吗？", "我在这儿，有需要随时叫我。", "今天站里人不多，您可以慢慢办。"};
        return def[(idleTopicIndex++) % def.length];
    }

    public static boolean startRealtimeNow() {
        CloudAgent a = instance;
        if (a == null) {
            return false;
        }
        a.startRealtime();
        return true;
    }

    public static void stopRealtimeNow() {
        CloudAgent a = instance;
        if (a != null) {
            a.endRealtime("实时语音已停止");
        }
    }

    /** Stop every audible path: normal TTS, queued skill TTS and realtime. */
    public static void stopOutput() {
        CloudAgent a = instance;
        if (a == null) {
            return;
        }
        a.ttsGeneration++;
        a.ttsAbort = true;
        a.replyGestureGeneration++;
        a.replyGestureTurn.reset();
        a.stopPlayback();
        if (a.realtimeActive) {
            a.endRealtime("已停止");
        }
    }

    private static void cancelLocalOutput(CloudAgent a, boolean stopMusic, boolean endRt) {
        if (a == null) {
            return;
        }
        a.inputGeneration++;
        a.ttsGeneration++;
        a.ttsAbort = true;
        a.replyGestureGeneration++;
        a.replyGestureTurn.reset();
        a.stopPlayback();
        pendingAsk.set(null);
        pendingSpeak.set(null);
        a.cancelChat("cancel_output");
        for (TaskWatch w : a.agentTasks.values()) {
            w.cancelled = true;
        }
        a.agentTasks.clear();
        synchronized (askLock) {
            if (activeAsk != null) {
                activeAsk.answered = true;
                activeAsk.transcript = "";
                askLock.notifyAll();
            }
        }
        if (endRt && a.realtimeActive) {
            a.endRealtime(null);
        }
        if (stopMusic) {
            CompanionService.stopMusic();
        }
    }

    /** Global silence switch: no TTS, no queued ASR/skill/agent speech until wake. */
    public static void setSilence(boolean on) {
        CloudAgent a = instance;
        if (a == null) {
            return;
        }
        a.outputMuted = on;
        if (on) {
            cancelLocalOutput(a, true, true);
            a.caption("已静音，喊“云班长”恢复");
        } else {
            a.caption("语音已恢复");
        }
        CompanionService.audit("silence " + (on ? "on" : "off"));
    }

    public static boolean isSilenced() {
        CloudAgent a = instance;
        return CompanionService.isPrivacy() || (a != null && a.outputMuted);
    }

    /** Synchronous speak used by the tool gateway; true only when audio was actually produced. */
    public static boolean saySync(String text) {
        CloudAgent a = instance;
        if (a == null || text == null || text.trim().isEmpty()) {
            return false;
        }
        try {
            return a.say(text.trim());
        } catch (Exception e) {
            Log.w(TAG, "saySync failed: " + e.getMessage());
            return false;
        }
    }

    /** Aborts current speech without muting future frozen inputs (used by job pause). */
    public static void abortSpeech() {
        CloudAgent a = instance;
        if (a == null) {
            return;
        }
        a.ttsGeneration++;
        a.ttsAbort = true;
        a.replyGestureGeneration++;
        a.replyGestureTurn.reset();
        a.stopPlayback();
    }

    /**
     * Asks a question, speaks it, then waits for one recognized utterance.
     * Uses the same ASR/echo/self-talk guards as the voice loop and the output gate.
     */
    public static JSONObject askJson(String question, int timeoutMs, String[] choices) {
        JSONObject o = new JSONObject();
        CloudAgent a = instance;
        AskWait wLocal = null;
        try {
            if (question == null || question.trim().isEmpty()) {
                return toolError(o, "bad_request", "问题不能为空");
            }
            if (a == null || !a.running.get()) {
                return toolError(o, "agent_off", "语音引擎未启动，暂时无法提问");
            }
            if (CompanionService.isPrivacy() || a.outputMuted) {
                return toolError(o, "silenced", "当前处于静音或隐私模式，未提问；请先恢复语音");
            }
            if (CompanionService.isMusicPlaying()) {
                return toolError(o, "music_playing", "正在播放音乐，请先说“停止”再提问");
            }
            if (a.realtimeActive) {
                a.endRealtime(null);
                sleep(300);
            }
            VoiceEngine v = a.voice;
            if (v == null || v.isPaused() || !a.wakeEnabled) {
                return toolError(o, "voice_unavailable", "收音未就绪（唤醒或麦克风被暂停），暂时无法提问");
            }
            int timeout = Math.max(2000, Math.min(30000, timeoutMs <= 0 ? 8000 : timeoutMs));
            AskWait w = new AskWait();
            wLocal = w;
            w.question = question.trim();
            w.choices = choices;
            synchronized (askLock) {
                activeAsk = w;
            }
            boolean spoke;
            try {
                spoke = a.say(w.question);
            } catch (Exception e) {
                spoke = false;
            }
            if (!spoke) {
                synchronized (askLock) {
                    if (activeAsk == w) {
                        activeAsk = null;
                    }
                }
                return toolError(o, "silenced", "问题没有播报成功（静音、实时通话或 TTS 失败），未开始收音");
            }
            long deadline = System.currentTimeMillis() + timeout;
            synchronized (askLock) {
                w.deadline = deadline;
            }
            a.followUpUntil = deadline;
            synchronized (askLock) {
                while (!w.answered) {
                    long left = w.deadline - System.currentTimeMillis();
                    if (left <= 0) {
                        break;
                    }
                    try {
                        askLock.wait(Math.min(100, left));
                    } catch (InterruptedException ignored) {
                        break;
                    }
                    if (CompanionService.isPrivacy() || a.outputMuted) {
                        break;
                    }
                }
            }
            String transcript = w.transcript == null ? "" : w.transcript.trim();
            boolean timedOut = !w.answered || transcript.isEmpty();
            if (timedOut && (CompanionService.isPrivacy() || a.outputMuted)) {
                return toolError(o, "silenced", "收音过程中被静音或进入隐私模式，本次提问取消");
            }
            o.put("ok", true);
            o.put("code", 0);
            JSONObject data = new JSONObject();
            data.put("transcript", transcript);
            data.put("timedOut", timedOut);
            data.put("confidence", JSONObject.NULL);
            data.put("confidenceSource", "asr_provider_no_score");
            if (w.choiceIndex >= 0 && choices != null && w.choiceIndex < choices.length) {
                data.put("choice", choices[w.choiceIndex]);
                data.put("choiceIndex", w.choiceIndex);
            } else if (choices != null && choices.length > 0) {
                data.put("choice", JSONObject.NULL);
                data.put("choiceIndex", -1);
            }
            data.put("timeoutMs", timeout);
            JSONObject audioEv = null;
            if (!timedOut && w.pcm != null && w.pcm.length > 0) {
                try {
                    File dir = new File(a.ctx.getFilesDir(), "evidence");
                    if (!dir.exists()) {
                        dir.mkdirs();
                    }
                    String id = AudioEvidence.newId(System.currentTimeMillis(),
                            Integer.toHexString((int) (Math.random() * 0xffff)));
                    byte[] wav = AudioEvidence.pcmToWav(w.pcm, AudioEvidence.SAMPLE_RATE,
                            AudioEvidence.CHANNELS, AudioEvidence.BITS);
                    File outFile = new File(dir, id + ".wav");
                    FileOutputStream fos = new FileOutputStream(outFile);
                    try {
                        fos.write(wav);
                    } finally {
                        fos.close();
                    }
                    pruneAskEvidence(dir, 20);
                    audioEv = new JSONObject();
                    audioEv.put("id", id);
                    audioEv.put("url", "/api/job/evidence/audio/" + id + ".wav");
                    audioEv.put("bytes", wav.length);
                    audioEv.put("durationMs", AudioEvidence.durationMs(w.pcm.length,
                            AudioEvidence.SAMPLE_RATE, AudioEvidence.CHANNELS, AudioEvidence.BITS));
                } catch (Exception e) {
                    Log.w(TAG, "ask audio evidence save failed: " + e.getMessage());
                    audioEv = null;
                }
            }
            data.put("audioEvidence", audioEv == null ? JSONObject.NULL : audioEv);
            data.put("audioEvidenceNote", audioEv != null ? "pcm_16k_mono_wav"
                    : (timedOut ? "timed_out_no_answer" : "no_pcm_captured"));
            o.put("data", data);
            o.put("error", JSONObject.NULL);
            o.put("latencyMs", timeout - Math.max(0, w.deadline - System.currentTimeMillis()));
            o.put("riskLevel", "medium");
            o.put("approvalId", JSONObject.NULL);
            if (!transcript.isEmpty()) {
                a.caption("你：" + transcript);
                a.lastInteractionAt = System.currentTimeMillis();
            }
            return o;
        } catch (Exception e) {
            return toolError(o, "ask_failed", "提问失败：" + e.getMessage());
        } finally {
            synchronized (askLock) {
                if (wLocal != null && activeAsk == wLocal) {
                    activeAsk = null;
                }
                askLock.notifyAll();
            }
            if (a != null) {
                a.followUpUntil = 0;
            }
        }
    }

    /** Keeps at most `keep` newest ask-*.wav files in the evidence directory. */
    private static void pruneAskEvidence(File dir, int keep) {
        try {
            File[] files = dir.listFiles();
            if (files == null || files.length <= keep) {
                return;
            }
            java.util.List<File> wavs = new java.util.ArrayList<File>();
            for (File f : files) {
                if (f.isFile() && f.getName().startsWith("ask-") && f.getName().endsWith(".wav")) {
                    wavs.add(f);
                }
            }
            if (wavs.size() <= keep) {
                return;
            }
            java.util.Collections.sort(wavs, new java.util.Comparator<File>() {
                @Override
                public int compare(File x, File y) {
                    return Long.compare(x.lastModified(), y.lastModified());
                }
            });
            for (int i = 0; i < wavs.size() - keep; i++) {
                try {
                    wavs.get(i).delete();
                } catch (Exception ignored) {
                }
            }
        } catch (Exception ignored) {
        }
    }

    private static JSONObject toolError(JSONObject o, String code, String message) {
        try {
            o.put("ok", false);
            o.put("code", code);
            o.put("data", JSONObject.NULL);
            o.put("error", message);
            o.put("riskLevel", "medium");
            o.put("approvalId", JSONObject.NULL);
        } catch (Exception ignored) {
        }
        return o;
    }

    /** Called from the ASR worker; consumes the transcript while an ask is waiting. */
    private static boolean offerAskAnswer(String text, byte[] pcm, int durationMs) {
        synchronized (askLock) {
            AskWait w = activeAsk;
            if (w == null || w.answered || text == null || text.trim().isEmpty()) {
                return false;
            }
            long now = System.currentTimeMillis();
            if (now > w.deadline) {
                return false;
            }
            CloudAgent a = instance;
            boolean hasChoices = w.choices != null && w.choices.length > 0;
            if (!hasChoices && a != null && a.isEcho(text)) {
                Log.i(TAG, "ask echo ignored: " + text);
                return false;
            }
            w.transcript = text.trim();
            w.pcm = pcm;
            w.pcmMs = durationMs;
            if (hasChoices) {
                for (int i = 0; i < w.choices.length; i++) {
                    if (choiceMatches(w.choices[i], text)) {
                        w.choiceIndex = i;
                        break;
                    }
                }
            }
            w.answered = true;
            askLock.notifyAll();
            return true;
        }
    }

    private static boolean choiceMatches(String choice, String text) {
        if (choice == null || text == null) {
            return false;
        }
        String c = choice.replaceAll("[\\s\\p{P}\\p{S}]", "");
        String t = text.replaceAll("[\\s\\p{P}\\p{S}]", "");
        if (c.isEmpty() || t.isEmpty()) {
            return false;
        }
        return t.contains(c) || c.contains(t);
    }

    public static JSONObject stopAllJson() {
        JSONObject o = new JSONObject();
        CloudAgent a = instance;
        if (a == null) {
            try {
                o.put("ok", false);
                o.put("error", "agent=off");
            } catch (Exception ignored) {
            }
            return o;
        }
        a.outputMuted = true;
        cancelLocalOutput(a, false, false);
        final boolean[] res = new boolean[]{false, false, false};
        final boolean[] done = new boolean[]{false, false, false};
        Thread t1 = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    MiniChannel.Result r = instance.channel.stopTts();
                    res[0] = r.ok;
                } catch (Throwable ignored) {
                } finally {
                    done[0] = true;
                }
            }
        }, "stop-tts-sdk");
        Thread t2 = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    MiniChannel.Result r = instance.channel.stopAudio();
                    res[1] = r.ok;
                } catch (Throwable ignored) {
                } finally {
                    done[1] = true;
                }
            }
        }, "stop-audio-sdk");
        Thread t3 = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    res[2] = "ok".equals(CompanionService.stopMotion());
                } catch (Throwable ignored) {
                } finally {
                    done[2] = true;
                }
            }
        }, "stop-motion-sdk");
        long deadline = System.currentTimeMillis() + 2200;
        t1.start();
        t2.start();
        t3.start();
        for (Thread t : new Thread[]{t1, t2, t3}) {
            try {
                t.join(Math.max(1, deadline - System.currentTimeMillis()));
            } catch (InterruptedException ignored) {
            }
        }
        a.ttsGeneration++;
        a.ttsAbort = true;
        a.stopPlayback();
        boolean music = CompanionService.isMusicPlaying();
        if (music) {
            CompanionService.stopMusic();
        }
        boolean rt = a.realtimeActive;
        if (rt) {
            a.endRealtime(null);
        }
        LightPolicy.setState(LightPolicy.IDLE);
        try {
            o.put("ok", true);
            JSONObject sdkTts = new JSONObject();
            sdkTts.put("ok", res[0]);
            sdkTts.put("accepted", res[0]);
            sdkTts.put("timeout", !done[0]);
            o.put("tts_sdk", sdkTts);
            JSONObject sdkAudio = new JSONObject();
            sdkAudio.put("ok", res[1]);
            sdkAudio.put("accepted", res[1]);
            sdkAudio.put("timeout", !done[1]);
            o.put("audio_sdk", sdkAudio);
            JSONObject motion = new JSONObject();
            motion.put("ok", res[2]);
            motion.put("timeout", !done[2]);
            o.put("motion", motion);
            o.put("local_tts", true);
            o.put("music", true);
            o.put("music_was_playing", music);
            o.put("realtime", true);
            o.put("realtime_was_active", rt);
            o.put("muted", true);
        } catch (Exception ignored) {
        }
        CompanionService.audit("stop_all tts=" + res[0] + " audio=" + res[1]
                + " motion=" + res[2] + " music=" + music + " realtime=" + rt);
        a.caption("已全部停止，已静音（喊“云班长”恢复）");
        return o;
    }

    public static JSONObject setPrivacyMode(boolean on) {
        JSONObject o = new JSONObject();
        CloudAgent a = instance;
        if (a == null) {
            try {
                o.put("ok", false);
                o.put("error", "agent=off");
            } catch (Exception ignored) {
            }
            return o;
        }
        CompanionService.setPrivacyFlag(on);
        VoiceEngine v = a.voice;
        if (on) {
            a.outputMuted = true;
            cancelLocalOutput(a, true, true);
            a.ttsGeneration++;
            a.ttsAbort = true;
            a.stopPlayback();
            if (a.realtimeActive) {
                a.endRealtime(null);
            }
            a.refreshVoicePause(false);
            CompanionService.stopWatch();
            CompanionService.rtcStop();
            CompanionService.cameraRelease();
            CompanionService.setScreen("隐私模式");
            LightPolicy.setState(LightPolicy.PRIVACY);
        } else {
            a.outputMuted = false;
            a.refreshVoicePause(false);
            CompanionService.setScreen("隐私已关闭");
            LightPolicy.setState(LightPolicy.IDLE);
        }
        CompanionService.audit("privacy " + (on ? "on" : "off"));
        try {
            o.put("ok", true);
            o.put("on", on);
            o.put("voicePaused", v != null && v.isPaused());
            o.put("voicePauseReason", a.voicePauseReason);
            o.put("camera", on ? "off" : "on");
            o.put("light", on ? "off" : LightPolicy.state());
            o.put("sdk_cmd", false);
        } catch (Exception ignored) {
        }
        return o;
    }

    public static boolean realtimeActive() {
        CloudAgent a = instance;
        return a != null && a.realtimeActive;
    }

    public static String realtimeStatus() {
        CloudAgent a = instance;
        if (a == null) {
            return "agent=off";
        }
        RealtimeClient r = a.realtime;
        long sec = a.realtimeStartedAt == 0 ? 0 : (System.currentTimeMillis() - a.realtimeStartedAt) / 1000;
        return "active=" + a.realtimeActive + " ready=" + (r != null && r.isReady())
                + " speaking=" + (r != null && r.isSpeaking()) + " uptime=" + sec + "s"
                + " tap=" + a.rtTapCalls + " muted=" + a.rtTapMuted
                + (r != null ? " " + r.debugStats() : "");
    }

    private void startRealtime() {
        realtimeRetry = false;
        startRealtime(null);
    }

    private void startRealtime(String voiceOverride) {
        if (realtimeActive) {
            return;
        }
        // Single-voice rule: cut any queued/normal TTS so only the realtime
        // clone is audible.
        ttsGeneration++;
        ttsAbort = true;
        stopPlayback();
        boolean faceFresh = System.currentTimeMillis() - faceAt < 300000;
        String pid = faceFresh ? faceId : "";
        String pname = faceFresh && !faceId.equals(personReadyId) ? faceName : "";
        String url = RealtimeClient.buildUrl(Config.cloudBase(ctx), Config.robotSn(ctx),
                Config.deviceKey(ctx), voiceOverride, pid, pname);
        if (url == null) {
            caption("实时语音不可用：未配置后台");
            return;
        }
        Log.i(TAG, "realtime start person=" + faceName + " id=" + faceId);
        final VoiceEngine vv = voice;
        if (vv == null) {
            caption("实时语音不可用：麦克风未启动");
            return;
        }
        realtimeActive = true;
        realtimeStartedAt = System.currentTimeMillis();
        realtimeLastActivity = realtimeStartedAt;
        lastInteractionAt = realtimeStartedAt;
        realtimeListenUntil = realtimeStartedAt + 30000;
        rtTapCalls = 0;
        rtTapMuted = 0;
        realtimeTranscript = new StringBuilder();
        lastRealUserAt = 0;
        unsolicitedFinals = 0;
        sessionFaceId = faceFresh ? faceId : "";
        sessionFaceName = faceFresh ? faceName : "";
        vv.setPcmTap(new VoiceEngine.PcmTap() {
            @Override
            public void onPcm(byte[] pcm) {
                rtTapCalls += 1;
                long now = System.currentTimeMillis();
                if (now > realtimeListenUntil) {
                    // The realtime session owns the mic for its whole life; the
                    // server VAD decides when the user actually spoke.
                    if (realtimeActive) {
                        realtimeListenUntil = now + 30000;
                    } else {
                        return;
                    }
                }
                RealtimeClient r = realtime;
                if (r == null) {
                    return;
                }
                // Soft AEC cannot cancel our own TTS; mute uplink while the
                // reply plays (plus a short hardware tail) or the model hears itself.
                if (r.isResponseActive() || r.isSpeakingFresh()) {
                    // Only extend the tail while the reply is actually live;
                    // renewing on the tail itself would mute the mic forever.
                    realtimeMuteUntil = now + 1500;
                    rtTapMuted += 1;
                    return;
                }
                if (r.isResponseHot() || now < realtimeMuteUntil) {
                    rtTapMuted += 1;
                    return;
                }
                r.onPcm(pcm);
            }
        });
        Log.i(TAG, "realtime tap installed");
        RealtimeClient r = new RealtimeClient(url, new RealtimeClient.Listener() {
            @Override
            public void onReady(String voiceName, String model) {
                lastRealtimeError = "";
                CompanionService.STATUS = "实时语音";
                realtimeLastActivity = System.currentTimeMillis();
                applyPersonInstructions();
                RealtimeClient rr = realtime;
                if (rr != null) {
                    rr.setUploadAllowed(true);
                }
                caption("实时语音已连接" + (voiceName == null || voiceName.isEmpty() ? "" : "（" + voiceName + "）"));
            }

            @Override
            public void onStt(String text) {
                realtimeLastActivity = System.currentTimeMillis();
                realtimeListenUntil = realtimeLastActivity + 30000;
                lastInteractionAt = realtimeLastActivity;
                realtimeTranscript = new StringBuilder();
                if (isBargeEcho(text)) {
                    Log.i(TAG, "stt echo ignored: " + text);
                    RealtimeClient er = realtime;
                    if (er != null) {
                        er.cancelResponse();
                    }
                    return;
                }
                if (tryPlayMusicIntent(text)) {
                    return;
                }
                if (tryMotionOrActionIntent(text)) {
                    return;
                }
                if (isStopCommand(text)) {
                    Log.i(TAG, "realtime stop by stt: " + text);
                    stopRealtimeByUser();
                    return;
                }
                lastRealUserAt = System.currentTimeMillis();
                unsolicitedFinals = 0;
                caption("你说：" + text);
            }

            @Override
            public void onAssistant(String text) {
                if (text == null || text.isEmpty()) {
                    return;
                }
                long now = System.currentTimeMillis();
                realtimeLastActivity = now;
                realtimeLastSpokenAt = now;
                realtimeListenUntil = now + 30000;
                lastInteractionAt = now;
                boolean first = realtimeTranscript.length() == 0;
                realtimeTranscript.append(text);
                if (realtimeTranscript.length() > 240) {
                    realtimeTranscript.delete(0, realtimeTranscript.length() - 240);
                }
                lastAnswer = realtimeTranscript.toString();
                lastAnswerAt = now;
                boolean sentenceEnd = text.indexOf('。') >= 0 || text.indexOf('！') >= 0
                        || text.indexOf('？') >= 0 || text.indexOf('!') >= 0 || text.indexOf('?') >= 0;
                if ((first || sentenceEnd) && now - realtimeGestureAt > 800) {
                    realtimeGestureAt = now;
                    triggerRealtimeGesture();
                }
                caption("云班长：" + realtimeTranscript);
            }

            @Override
            public void onAssistantFinal(String text) {
                if (text == null || text.isEmpty()) {
                    return;
                }
                long now = System.currentTimeMillis();
                if (lastRealUserAt == 0 || now - lastRealUserAt > 12000) {
                    unsolicitedFinals++;
                    if (unsolicitedFinals >= 2) {
                        Log.i(TAG, "self-talk guard: ending realtime");
                        caption("我先安静陪着您，需要时喊我");
                        endRealtime(null);
                        return;
                    }
                } else {
                    unsolicitedFinals = 0;
                }
                RealtimeClient rr0 = realtime;
                if (rr0 != null) {
                    long fa = rr0.firstAudioMs();
                    if (fa >= 0) {
                        synchronized (firstAudioSamples) {
                            firstAudioSamples.addLast(fa);
                            while (firstAudioSamples.size() > 20) {
                                firstAudioSamples.removeFirst();
                            }
                        }
                    }
                }
                realtimeLastActivity = now;
                realtimeLastSpokenAt = realtimeLastActivity;
                realtimeListenUntil = realtimeLastActivity + 30000;
                lastInteractionAt = realtimeLastActivity;
                realtimeTranscript = new StringBuilder(text);
                lastAnswer = text;
                lastAnswerAt = realtimeLastActivity;
                caption("云班长：" + text);
            }

            @Override
            public void onSpeechStarted() {
                realtimeLastActivity = System.currentTimeMillis();
                realtimeListenUntil = realtimeLastActivity + 30000;
                lastInteractionAt = realtimeLastActivity;
                caption("（你在说话）");
            }

            @Override
            public void onTool(String name, String args) {
                realtimeLastActivity = System.currentTimeMillis();
                lastInteractionAt = realtimeLastActivity;
                caption("实时语音：正在执行 " + name);
            }

            @Override
            public void onFallback(String reason) {
                lastRealtimeError = "fallback:" + (reason == null ? "" : reason);
                if (!realtimeRetry && realtimeVoiceDefault != null && !realtimeVoiceDefault.isEmpty()) {
                    realtimeRetry = true;
                    Log.w(TAG, "realtime fallback, retry with default voice " + realtimeVoiceDefault);
                    endRealtime("实时语音切换备用音色");
                    startRealtime(realtimeVoiceDefault);
                    return;
                }
                endRealtime("实时语音不可用，已切回普通模式");
                realtimeCooldownUntil = System.currentTimeMillis() + 300000;
                followUpUntil = System.currentTimeMillis() + 30000;
                sayNow("实时语音暂不可用，已切回普通模式");
            }

            @Override
            public void onClosed(String reason) {
                lastRealtimeError = "closed:" + (reason == null ? "" : reason);
                endRealtime(null);
                long now = System.currentTimeMillis();
                if (running.get() && Config.realtimeEnabled(ctx) && now - realtimeReconnectAt > 60000) {
                    realtimeReconnectAt = now;
                    caption("实时语音已断开，正在重连");
                    thread("realtime-reconnect", new Runnable() {
                        @Override
                        public void run() {
                            sleep(1200);
                            if (running.get() && !realtimeActive) {
                                startRealtime();
                            }
                        }
                    });
                    return;
                }
                realtimeCooldownUntil = now + 300000;
                caption("实时语音已断开，已切回普通模式");
                followUpUntil = now + 30000;
            }

            @Override
            public void onError(String message) {
                lastRealtimeError = "error:" + (message == null ? "" : message);
                caption("实时语音错误：" + message);
            }
        });
        realtime = r;
        r.start();
        caption("实时语音连接中…");
        thread("rt-gesture-loop", new Runnable() {
            @Override
            public void run() {
                while (realtimeActive) {
                    RealtimeClient rr = realtime;
                    if (rr == null) {
                        break;
                    }
                    boolean replyLive = rr.isResponseActive() || rr.isSpeakingFresh();
                    VoiceEngine vv = voice;
                    if (vv != null) {
                        if (vv.isSpeaking() != replyLive) {
                            vv.setSpeaking(replyLive);
                        }
                        vv.setBargeMinRms(replyLive ? 500 : 900);
                    }
                    if (replyLive && System.currentTimeMillis() - realtimeGestureAt > 3500) {
                        triggerRealtimeGesture();
                    }
                    sleep(250);
                }
                VoiceEngine vv = voice;
                if (vv != null) {
                    vv.setSpeaking(false);
                }
            }
        });
        thread("realtime-idle", new Runnable() {
            @Override
            public void run() {
                while (running.get() && realtimeActive) {
                    sleep(5000);
                    if (!realtimeActive) {
                        break;
                    }
                    long now = System.currentTimeMillis();
                    if (now - realtimeLastActivity > 180000
                            || now - realtimeStartedAt > 600000) {
                        endRealtime("实时语音已结束");
                        break;
                    }
                }
            }
        });
    }

    private void endRealtime(String reason) {
        RealtimeClient r = realtime;
        sessionFaceId = "";
        sessionFaceName = "";
        realtime = null;
        realtimeActive = false;
        realtimeStartedAt = 0;
        realtimeLastActivity = 0;
        realtimeListenUntil = 0;
        VoiceEngine vv = voice;
        if (vv != null) {
            vv.setPcmTap(null);
        }
        if (r != null) {
            r.stop();
        }
        if (reason != null && !reason.isEmpty()) {
            caption(reason);
        }
    }

    private void ensurePersonForFace(final String fid, final String fname) {
        if (fid.isEmpty()) {
            return;
        }
        if (fid.equals(personReadyId)
                && System.currentTimeMillis() - personReadyAt < 600000) {
            return;
        }
        thread("person-ensure", new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject q = call("GET", "/people/by-face?face_id="
                            + java.net.URLEncoder.encode(fid, "UTF-8"), null);
                    JSONObject existing = q.optJSONObject("person");
                    if (existing != null) {
                        String nm = existing.optString("name", "");
                        personDisplayName = nm.isEmpty() ? fname : nm;
                        personReadyId = fid;
                        personReadyAt = System.currentTimeMillis();
                        Log.i(TAG, "person existing id=" + fid + " name=" + personDisplayName);
                        return;
                    }
                    JSONObject body = new JSONObject();
                    body.put("id", fid);
                    body.put("name", fname);
                    body.put("relation", "家人");
                    body.put("faceId", fid);
                    JSONObject r = call("POST", "/people", body);
                    JSONObject p = r.optJSONObject("person");
                    String nm = p == null ? "" : p.optString("name", "");
                    personDisplayName = nm.isEmpty() ? fname : nm;
                    personReadyId = fid;
                    personReadyAt = System.currentTimeMillis();
                    Log.i(TAG, "person ready id=" + fid + " name=" + personDisplayName);
                } catch (Exception e) {
                    Log.w(TAG, "person ensure failed: " + e.getMessage());
                }
            }
        });
    }

    private void refreshFaceIdentity() {
        long now = System.currentTimeMillis();
        if (now - faceAt < 60000) {
            if (!faceName.isEmpty()) {
                caption("（识别：" + faceName + "）");
            }
            applyPersonInstructions();
            return;
        }
        thread("face-who", new Runnable() {
            @Override
            public void run() {
                String id = "";
                String name = "";
                boolean ok = false;
                try {
                    java.util.List<MiniChannel.FaceInfo> fs =
                            channel == null ? null : channel.faceRecognise(2500);
                    ok = true;
                    if (fs != null) {
                        for (MiniChannel.FaceInfo f : fs) {
                            if (f != null && f.name != null && !f.name.trim().isEmpty() && !isUnknownName(f.name)) {
                                id = f.id == null ? "" : f.id;
                                name = f.name.trim();
                                break;
                            }
                        }
                    }
                } catch (Exception e) {
                    Log.w(TAG, "face who failed: " + e.getMessage());
                }
                if (!ok) {
                    return;
                }
                faceId = id;
                faceName = name;
                faceAt = System.currentTimeMillis();
                Log.i(TAG, "face who name=" + name + " id=" + id);
                if (!name.isEmpty()) {
                    ensurePersonForFace(id, name);
                }
                if (name.isEmpty()) {
                    caption("（访客）");
                } else {
                    caption("（识别：" + name + "）");
                }
                applyPersonInstructions();
            }
        });
    }

    private String personInstruction() {
        long now = System.currentTimeMillis();
        if (faceAt == 0 || now - faceAt > 120000) {
            return "";
        }
        String known = (faceId.equals(personReadyId) && !personDisplayName.isEmpty())
                ? personDisplayName : faceName;
        if (!known.isEmpty()) {
            return "系统已确认当前对话对象是" + known + "（本机人脸识别）。请直接称呼对方“"
                    + known + "”，自然亲切；不要说无法识别或看不到对方。";
        }
        return "系统未能确认当前对话对象身份；不要透露任何家庭成员的信息，先礼貌询问怎么称呼，且不要声称能看到或看不到对方。";
    }

    private void applyPersonInstructions() {
        String instr = personInstruction();
        if (instr.isEmpty()) {
            return;
        }
        if (!faceName.isEmpty()) {
            sessionFaceId = faceId;
            sessionFaceName = faceName;
        }
        RealtimeClient r = realtime;
        if (r != null) {
            r.updateInstructions(instr);
        }
    }

    private void stopAllAudio(String text) {
        try {
            if (CallController.isActive() || CallAudioBridge.isActive()) {
                CallManager.hangup(ctx);
            }
        } catch (Throwable ignored) {
        }
        cancelChat("stop_audio");
        ttsGeneration++;
        ttsAbort = true;
        replyGestureGeneration++;
        replyGestureTurn.reset();
        stopPlayback();
        if (CompanionService.isMusicPlaying()) {
            CompanionService.stopMusic();
        }
        thread("stop-motion", new Runnable() {
            @Override
            public void run() {
                try {
                    CompanionService.stopMotion();
                } catch (Exception ignored) {
                }
            }
        });
        VoiceEngine vv = voice;
        if (vv != null) {
            vv.setSpeaking(false);
            vv.setMusicMode(false);
        }
        if (text != null && !text.isEmpty()) {
            caption(text);
        }
    }

    private void onMusicStopWord(String word) {
        if (!CompanionService.isMusicPlaying()) {
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastMusicStopAt < 2000) {
            return;
        }
        lastMusicStopAt = now;
        Log.i(TAG, "music stop word: " + word);
        stopAllAudio("音乐已停止");
    }

    private void stopRealtimeByUser() {
        boolean music = CompanionService.isMusicPlaying();
        RealtimeClient r = realtime;
        if (r != null) {
            r.cancelResponse();
        }
        endRealtime(null);
        stopAllAudio(null);
        followUpUntil = 0;
        caption(music ? "音乐已停止" : "已停止，需要时再喊“云班长”");
    }

    private static final String[] PLAY_PREFIXES = {
            "播放一首", "播放音乐", "放一首", "来一首", "我想听", "想听", "放首歌", "来首歌",
            "播放", "放首", "来首", "放", "听"
    };

    private static String musicIntentQuery(String text) {
        if (text == null) {
            return null;
        }
        String t = text.trim().replaceAll("[。！？!?，,、\\s]+$", "");
        for (String p : PLAY_PREFIXES) {
            if (!t.startsWith(p)) {
                continue;
            }
            String q = t.substring(p.length()).trim();
            q = q.replaceAll("^(一首歌|一首|首歌|歌曲|音乐|歌)", "").trim();
            if (q.isEmpty()) {
                if (t.contains("音乐") || t.contains("歌") || p.contains("音乐") || p.contains("歌")) {
                    return "";
                }
                return null;
            }
            return q;
        }
        return null;
    }

    private boolean tryPlayMusicIntent(String text) {
        String q = musicIntentQuery(text);
        if (q == null) {
            return false;
        }
        String file = q.isEmpty() ? CompanionService.firstMusic() : CompanionService.resolveMusic(q);
        if (file == null) {
            return false;
        }
        RealtimeClient rr = realtime;
        if (rr != null) {
            rr.cancelResponse();
        }
        endRealtime(null);
        ttsGeneration++;
        ttsAbort = true;
        stopPlayback();
        followUpUntil = 0;
        String r = CompanionService.playMusic(file);
        String title = CompanionService.musicTitle(file);
        if ("ok".equals(r)) {
            Log.i(TAG, "voice play music q=" + q + " file=" + file);
            caption("音乐：" + title);
        } else {
            caption("播放失败：" + r);
        }
        return true;
    }

    private void cancelRealtimeReply() {
        RealtimeClient rr = realtime;
        if (rr != null) {
            rr.cancelResponse();
        }
    }

    private static int parseSteps(String text) {
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("([一二两三四五六七八九十0-9]{1,2})步").matcher(text);
        if (!m.find()) {
            return 3;
        }
        String s = m.group(1);
        String digits = "零一二三四五六七八九十";
        int v = 0;
        try {
            v = Integer.parseInt(s);
        } catch (Exception ignored) {
            for (int i = 0; i < s.length(); i++) {
                int idx = digits.indexOf(s.charAt(i));
                if (idx > 0) {
                    v = v * 10 + (idx == 10 ? 10 : idx);
                }
            }
        }
        return v <= 0 ? 3 : Math.min(10, v);
    }

    private void speakCallText(String msg) {
        String m = msg == null ? "" : msg.trim();
        if (m.isEmpty()) {
            return;
        }
        cancelRealtimeReply();
        caption("语音：" + m);
        sayForce(m);
        followUpUntil = System.currentTimeMillis() + 30000;
    }

    private void handleHangupVoice() {
        JSONObject r;
        try {
            r = CallManager.hangup(ctx);
        } catch (Throwable e) {
            speakCallText(CallPolicy.failureSpeech("hangup_failed", null));
            return;
        }
        if (r.optBoolean("ok", false)) {
            String code = r.optString("code", "");
            if ("hangup_requested".equals(code)) {
                speakCallText(CallPolicy.hangupRequestedText());
            } else {
                followUpUntil = System.currentTimeMillis() + 30000;
            }
            Log.i(TAG, "voice hangup code=" + code + " method=" + r.optString("method", ""));
        } else {
            speakCallText(CallPolicy.failureSpeech(r.optString("code", ""),
                    r.optString("message", "")));
        }
    }

    private boolean tryCallIntent(String text) {
        final CallPolicy.Intent ci = CallPolicy.parse(text);
        if (ci.action == CallPolicy.NONE) {
            return false;
        }
        if (ci.action == CallPolicy.HANGUP) {
            Log.i(TAG, "voice hangup intent");
            handleHangupVoice();
            return true;
        }
        Log.i(TAG, "voice call intent target=" + ci.target);
        if (CallManager.isActive()) {
            speakCallText(CallPolicy.failureSpeech("call_in_progress", null));
            return true;
        }
        String label = ci.target == null ? "" : ci.target.trim();
        if (label.isEmpty()) {
            speakCallText(CallPolicy.failureSpeech("bad_number", null));
            return true;
        }
        String whitelist = Config.callWhitelist(ctx);
        String blacklist = Config.callBlacklist(ctx);
        String normTarget = CallPolicy.normalizeNumber(label);
        String number;
        boolean remoteTried = false;
        boolean remoteFailed = false;
        if (TelephonyPolicy.isValidNumber(normTarget)) {
            number = normTarget;
            label = normTarget;
        } else {
            number = CallPolicy.resolveContact(label, Config.getContacts(ctx));
            if (number == null) {
                remoteTried = true;
                JSONObject rc = CallGateway.resolveRemoteContact(ctx, label);
                if (rc.optBoolean("ok", false)) {
                    if (rc.optBoolean("matched", false)) {
                        number = rc.optString("number", "");
                        if (!TelephonyPolicy.isValidNumber(number)) {
                            number = null;
                        } else {
                            Log.i(TAG, "remote contact resolved label=" + label + " number=" + number);
                        }
                    }
                } else {
                    remoteFailed = true;
                    Log.w(TAG, "remote contact lookup failed code=" + rc.optString("code", ""));
                }
            }
        }
        String rule = CallPolicy.ruleBlockReason(number == null ? "" : number, label,
                whitelist, blacklist);
        if (rule != null) {
            Log.i(TAG, "call blocked by rules target=" + label + " number=" + number);
            try {
                JSONObject ev = new JSONObject();
                ev.put("number", number == null ? "" : number);
                ev.put("label", label);
                ev.put("query", text);
                ev.put("reason", rule);
                ev.put("whitelist", whitelist == null ? "" : whitelist);
                ev.put("blacklist", blacklist == null ? "" : blacklist);
                CallGateway.reportAsync(ctx, "blocked", ev);
            } catch (Exception ignored) {
            }
            speakCallText(rule);
            return true;
        }
        if (number == null) {
            JSONObject fb = CallGateway.dial(ctx, "", label, text);
            boolean fbOk = fb.optBoolean("ok", false);
            try {
                JSONObject ev = new JSONObject();
                ev.put("number", "");
                ev.put("label", label);
                ev.put("query", text);
                ev.put("ok", fbOk);
                ev.put("code", fb.optString("code", fbOk ? "gateway_dialing" : "gateway_failed"));
                if (fb.has("call_id")) {
                    ev.put("call_id", fb.opt("call_id"));
                }
                ev.put("remoteContactFailed", remoteFailed);
                ev.put("phase", remoteTried && remoteFailed ? "contact_lookup_failed" : "contact_not_found");
                CallGateway.reportAsync(ctx, "gateway_dial", ev);
            } catch (Exception ignored) {
            }
            if (fbOk) {
                speakCallText(CallPolicy.gatewayConfirmText(label));
            } else if (remoteTried && remoteFailed) {
                speakCallText("没有找到" + label + "的电话号码，联系人服务也暂时连不上，电话没有打出去");
            } else {
                String fbMsg = CallPolicy.failureSpeech(fb.optString("code", "gateway_failed"),
                        fb.optString("message", ""));
                speakCallText("没有找到" + label + "的电话号码，" + fbMsg);
            }
            return true;
        }
        JSONObject gate = TelephonyProbe.gateJson(ctx, number);
        String gateCode = gate.optString("code", "");
        String gateReason = gate.optString("reason", "");
        if (gate.optBoolean("allowed", false)) {
            String confirm = CallPolicy.confirmText(label);
            cancelRealtimeReply();
            caption("语音：" + confirm);
            try {
                say(confirm, true);
            } catch (Exception ignored) {
            }
            CallManager.noteStart("human", "native", String.valueOf("native_" + System.currentTimeMillis()),
                    number, label, "voice");
            JSONObject r = CallController.dial(ctx, number, label);
            if (r.optBoolean("ok", false)) {
                Log.i(TAG, "native call dialing number=" + number + " label=" + label
                        + " method=" + r.optString("method", ""));
                followUpUntil = System.currentTimeMillis() + 30000;
            } else {
                Log.w(TAG, "native call failed code=" + r.optString("code", "")
                        + " number=" + number);
                speakCallText(CallPolicy.failureSpeech(r.optString("code", ""),
                        r.optString("message", "")));
            }
            return true;
        }
        if ("bad_number".equals(gateCode)) {
            speakCallText(CallPolicy.failureSpeech("bad_number", gateReason));
            return true;
        }
        Log.i(TAG, "native call unavailable code=" + gateCode + " reason=" + gateReason);
        String bridgeErr = "";
        if (Config.mediaEnabled(ctx) && !Config.mediaHost(ctx).isEmpty()
                && Config.mediaPort(ctx) > 0) {
            JSONObject br = startHumanBridge(number, label, text);
            if (br.optBoolean("ok", false)) {
                followUpUntil = System.currentTimeMillis() + 30000;
                return true;
            }
            bridgeErr = br.optString("message", "");
            Log.w(TAG, "audio bridge failed: " + bridgeErr);
        }
        JSONObject fb = CallGateway.dial(ctx, number, label, text);
        boolean fbOk = fb.optBoolean("ok", false);
        try {
            JSONObject ev = new JSONObject();
            ev.put("number", number == null ? "" : number);
            ev.put("label", label);
            ev.put("query", text);
            ev.put("ok", fbOk);
            ev.put("code", fb.optString("code", fbOk ? "gateway_dialing" : "gateway_failed"));
            ev.put("nativeCode", gateCode);
            ev.put("nativeReason", gateReason == null ? "" : gateReason);
            ev.put("mode", "human");
            ev.put("trigger", "voice");
            if (!bridgeErr.isEmpty()) {
                ev.put("bridgeError", bridgeErr);
            }
            if (fb.has("call_id")) {
                ev.put("call_id", fb.opt("call_id"));
            }
            CallGateway.reportAsync(ctx, "dialing", ev);
        } catch (Exception ignored) {
        }
        if (fbOk) {
            Log.i(TAG, "gateway call dialing number=" + number + " label=" + label);
            CallManager.noteStart("human", com.ubt.companion.job.CallRoutePolicy.GATEWAY,
                    String.valueOf("gw_" + System.currentTimeMillis()),
                    number, label, "voice");
            CallManager.noteEnded("gateway_audio_on_phone");
            speakCallText(CallPolicy.gatewayFallbackText(label, number));
        } else {
            String fbMsg = CallPolicy.failureSpeech(fb.optString("code", "gateway_failed"),
                    fb.optString("message", ""));
            String reasonPart = gateReason == null ? "" : gateReason.trim();
            String msg = (reasonPart.isEmpty() ? "本机电话不可用" : "本机电话不可用：" + reasonPart)
                    + "；" + fbMsg;
            speakCallText(msg);
        }
        return true;
    }

    private boolean isBridgeHangupText(String t) {
        if (t == null) {
            return false;
        }
        String s = t.replaceAll("[\\s，。！？、,.!?~～]", "");
        if (s.isEmpty() || s.length() > 14) {
            return false;
        }
        if (CallPolicy.isHangupCommand(t)) {
            return true;
        }
        String[] ws = {"挂断", "结束通话", "结束电话", "挂了", "挂掉", "停止通话", "结束呼叫"};
        for (String w : ws) {
            if (s.contains(w)) {
                return true;
            }
        }
        return false;
    }

    private void reportHumanEvent(String event, String cid, String number, String label, String detail) {
        try {
            JSONObject ev = new JSONObject();
            ev.put("callId", cid);
            ev.put("call_id", cid);
            ev.put("number", number == null ? "" : number);
            ev.put("label", label == null ? "" : label);
            ev.put("name", label == null ? "" : label);
            ev.put("mode", "human");
            ev.put("trigger", "voice");
            ev.put("emergency", false);
            if (detail != null && !detail.isEmpty()) {
                ev.put("summary", detail);
            }
            CallGateway.reportAsync(ctx, event, ev);
        } catch (Exception ignored) {
        }
    }

    private JSONObject startHumanBridge(final String number, final String label, String query) {
        final String cid = "bridge_" + System.currentTimeMillis() + "_" + (int) (Math.random() * 9000 + 1000);
        String confirm = CallPolicy.confirmText(label);
        cancelRealtimeReply();
        caption("语音：" + confirm);
        try {
            say(confirm, true);
        } catch (Exception ignored) {
        }
        CallManager.noteStart("human", com.ubt.companion.job.CallRoutePolicy.BRIDGE,
                cid, number, label, "voice");
        reportHumanEvent("dialing", cid, number, label, "");
        final java.util.concurrent.atomic.AtomicBoolean upBusy =
                new java.util.concurrent.atomic.AtomicBoolean(false);
        JSONObject br = CallAudioBridge.start(ctx, number, label, cid, "human", "voice",
                new CallAudioBridge.Listener() {
                    @Override
                    public void onBridgeConnected(String callId, String mode) {
                        CallManager.noteBridgeConnected(cid);
                        caption("通话中（语音桥）：" + (label == null ? number : label));
                        reportHumanEvent("connected", cid, number, label, "");
                        followUpUntil = System.currentTimeMillis() + 60000;
                    }

                    @Override
                    public void onBridgeEnded(String reason, String callId, String mode) {
                        CallManager.noteEnded(reason);
                        Log.i(TAG, "human bridge ended reason=" + reason + " call=" + cid);
                        reportHumanEvent("ended", cid, number, label, reason);
                        caption("语音：通话已结束");
                        sayForce("通话已结束");
                    }

                    @Override
                    public void onUplinkWindow(final byte[] pcm16k, String callId, String mode) {
                        if (pcm16k == null || pcm16k.length < 3200) {
                            return;
                        }
                        if (!upBusy.compareAndSet(false, true)) {
                            return;
                        }
                        thread("bridge-hangup-asr", new Runnable() {
                            @Override
                            public void run() {
                                try {
                                    String tr = CloudAgent.transcribePcmPublic(pcm16k);
                                    if (tr != null && isBridgeHangupText(tr)) {
                                        Log.i(TAG, "bridge hangup by voice: " + tr);
                                        CallManager.hangup(ctx);
                                    }
                                } finally {
                                    upBusy.set(false);
                                }
                            }
                        });
                    }
                });
        if (!br.optBoolean("ok", false)) {
            CallManager.noteEnded("bridge_failed");
            reportHumanEvent("failed", cid, number, label, br.optString("code", "bridge_failed"));
        }
        return br;
    }

    private void speakVisionText(String msg) {
        String m = msg == null ? "" : msg.trim();
        if (m.isEmpty()) {
            return;
        }
        caption("视觉：" + m);
        try {
            say(m);
        } catch (Exception e) {
            sayForce(m);
        }
        followUpUntil = System.currentTimeMillis() + 30000;
    }

    public static void onWifiQrPrompt() {
        onWifiQrResult(WifiQrSessionPolicy.PROMPT);
    }

    public static void onWifiQrResult(String text) {
        if (text == null || text.trim().isEmpty()) {
            return;
        }
        String msg = text.trim();
        captionExternal(msg);
        sayForce(msg);
    }

    private boolean tryWifiProvisionIntent(String text) {
        WifiQrProvisioner prov = WifiQrProvisioner.get(ctx);
        if (prov.isScanning() && WifiQrPolicy.isCancelPhrase(text)) {
            prov.cancel();
            return true;
        }
        WifiQrPolicy.Intent wi = WifiQrPolicy.parseIntent(text);
        if (!wi.matched) {
            return false;
        }
        boolean callActive = CallManager.isActive() || EmergencyManager.isActive()
                || CallAudioBridge.isActive() || CallController.isActive();
        if (callActive) {
            String msg = "正在通话或紧急处理中，暂时不能配网";
            caption(msg);
            sayForce(msg);
            return true;
        }
        if (CompanionService.isPrivacy()) {
            String msg = "隐私模式开着，先关闭";
            caption(msg);
            sayForce(msg);
            return true;
        }
        WifiQrProvisioner.StartError err = prov.start("voice-" + System.currentTimeMillis());
        if (err != null) {
            Log.i(TAG, "wifi qr start blocked code=" + err.code);
            caption(err.message);
            sayForce(err.message);
        }
        return true;
    }

    private boolean tryVisionIntent(String text) {
        final VisionChatPolicy.Intent vi = VisionChatPolicy.parseIntent(text);
        if (!vi.matched) {
            return false;
        }
        boolean callActive = CallManager.isActive() || CallAudioBridge.isActive()
                || CallController.isActive() || EmergencyManager.isActive();
        long now = System.currentTimeMillis();
        String block = VisionChatPolicy.captureBlockReason(CompanionService.isPrivacy(),
                callActive, lastVisionAttemptAt, now);
        if ("privacy".equals(block)) {
            Log.i(TAG, "vision intent blocked: privacy");
            speakVisionText("隐私模式开着，我现在看不到。");
            return true;
        }
        if ("call_active".equals(block)) {
            Log.i(TAG, "vision intent blocked: call active");
            speakVisionText("正在通话中，我现在不方便看。");
            return true;
        }
        if ("throttled".equals(block)) {
            Log.i(TAG, "vision intent throttled");
            speakVisionText("刚看过啦，稍等一下再看。");
            return true;
        }
        lastVisionAttemptAt = now;
        Log.i(TAG, "vision intent target=" + vi.target + " targetQuery=" + vi.targetQuery);
        VisionFrameService.Frame frame = VisionFrameService.next(1600);
        if (frame == null || frame.jpeg == null || frame.jpeg.length == 0) {
            speakVisionText("摄像头暂时没出画面，稍后再试试。");
            return true;
        }
        JSONObject dr = ChatVisionClient.detect(ctx, frame.jpeg, VisionChatPolicy.MIN_CONF);
        if (!dr.optBoolean("ok", false)) {
            int http = dr.optInt("http", 0);
            String code = dr.optString("code", "");
            String msg = VisionChatPolicy.errorSpeech(http, code);
            Log.w(TAG, "vision detect failed http=" + http + " code=" + code);
            speakVisionText(msg);
            return true;
        }
        JSONObject body = dr.optJSONObject("body");
        if (body == null || body.optBoolean("ok", false) == false) {
            Log.w(TAG, "vision detect body invalid/error");
            speakVisionText("视觉服务返回异常，我没看到内容。");
            return true;
        }
        java.util.List<VisionChatPolicy.Detection> raw = new java.util.ArrayList<VisionChatPolicy.Detection>();
        JSONArray arr = body.optJSONArray("detections");
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject d = arr.optJSONObject(i);
                if (d == null) {
                    continue;
                }
                String label = d.optString("label", "");
                double conf = d.optDouble("conf", d.optDouble("confidence", 0));
                int cx = -1;
                int cy = -1;
                boolean has = false;
                JSONArray center = d.optJSONArray("center");
                if (center != null && center.length() >= 2) {
                    cx = (int) Math.round(center.optDouble(0, 0));
                    cy = (int) Math.round(center.optDouble(1, 0));
                    has = true;
                } else {
                    JSONArray bb = d.optJSONArray("bbox");
                    if (bb != null && bb.length() >= 4) {
                        double x1 = bb.optDouble(0, 0);
                        double y1 = bb.optDouble(1, 0);
                        double x2 = bb.optDouble(2, 0);
                        double y2 = bb.optDouble(3, 0);
                        cx = (int) Math.round((x1 + x2) / 2.0);
                        cy = (int) Math.round((y1 + y2) / 2.0);
                        has = true;
                    }
                }
                raw.add(new VisionChatPolicy.Detection(label, conf, cx, cy, has));
            }
        }
        int width = body.optInt("width", frame.width);
        if (width <= 0) {
            width = frame.width;
        }
        int ir = -1;
        try {
            ir = CompanionService.sensorState().optInt("ir", -1);
        } catch (Exception ignored) {
        }
        String reply = VisionChatPolicy.formatReply(raw, width, vi.targetQuery, vi.target, ir > 0 ? ir : -1);
        Log.i(TAG, "vision reply detections=" + raw.size() + " text=" + reply);
        speakVisionText(reply);
        return true;
    }

    private boolean tryPostureResetIntent(String text) {
        String phrase = com.ubt.companion.job.PosturePolicy.resetReason(text);
        if (phrase == null) {
            return false;
        }
        Log.i(TAG, "posture reset intent phrase=" + phrase);
        JSONObject r = CompanionService.resetPostureJson("voice:" + phrase);
        if (r.optBoolean("ok", false)) {
            caption("姿态已复位，我站好了");
            sayForce("姿态已复位，我站好了");
        } else {
            String msg = r.optString("message", "姿态复位没有成功");
            caption(msg);
            sayForce(msg);
        }
        followUpUntil = System.currentTimeMillis() + 30000;
        return true;
    }

    private boolean tryEmergencyIntent(String text) {
        EmergencyPolicy.Trigger t = EmergencyPolicy.parse(text);
        if (!t.matched && !t.cancel) {
            return false;
        }
        if (t.cancel) {
            if (EmergencyManager.isActive()) {
                Log.i(TAG, "emergency cancel intent");
                EmergencyManager.cancel("voice_cancel");
                return true;
            }
            return false;
        }
        if (EmergencyManager.isActive()) {
            speakCallText("紧急呼叫正在进行中");
            return true;
        }
        Log.i(TAG, "emergency voice intent phrase=" + t.phrase + " explicit120=" + t.explicit120);
        try {
            JSONObject d = new JSONObject();
            d.put("phrase", t.phrase);
            d.put("explicit120", t.explicit120);
            d.put("query", text == null ? "" : text);
            EmergencyManager.trigger("voice", d);
        } catch (Exception ignored) {
        }
        int cd = Config.emergencyConfig(ctx).optInt("countdownSec", 10);
        followUpUntil = System.currentTimeMillis() + Math.max(10000, (cd + 5) * 1000L);
        return true;
    }

    private boolean tryMotionOrActionIntent(String text) {
        if (text == null) {
            return false;
        }
        String t = text.trim().replaceAll("[。！？!?，,、\\s]+$", "");
        if (t.isEmpty()) {
            return false;
        }
        int dir = 0;
        String label = null;
        if (t.contains("向前") || t.contains("往前") || t.contains("前进")) {
            dir = SafetyMonitor.DIR_FORWARD;
            label = "向前走";
        } else if (t.contains("后退") || t.contains("往后") || t.contains("向后")) {
            dir = SafetyMonitor.DIR_BACKWARD;
            label = "后退";
        } else if (t.contains("左转") || t.contains("向左")) {
            dir = SafetyMonitor.DIR_LEFT;
            label = "向左转";
        } else if (t.contains("右转") || t.contains("向右")) {
            dir = SafetyMonitor.DIR_RIGHT;
            label = "向右转";
        }
        if (dir != 0) {
            String block = CompanionService.moveBlockReason();
            if (block != null) {
                caption(block);
                sayForce(block);
                return true;
            }
            int steps = parseSteps(t);
            cancelRealtimeReply();
            String r = CompanionService.move(dir, steps);
            boolean ok = "ok".equals(r);
            String msg = ok ? ("好，" + label) : MotionPolicy.safeMoveFailure(r);
            caption(ok ? "动作：" + label : "动作失败：" + msg);
            sayForce(msg);
            return true;
        }

        String action = null;
        String alabel = null;
        boolean dance = false;
        boolean builtin = false;
        if (t.contains("敬礼")) {
            action = "cer_salute";
            alabel = "敬礼";
        } else if (t.contains("挥手") || t.contains("招手")) {
            action = "cer_wave";
            alabel = "挥手";
        } else if (t.contains("握手")) {
            action = "cer_handshake";
            alabel = "握手";
        } else if (t.contains("鼓掌") || t.contains("拍手")) {
            action = "cer_clap";
            alabel = "鼓掌";
        } else if (t.contains("鞠躬")) {
            action = "cer_bow";
            alabel = "鞠躬";
        } else if (t.contains("欢迎")) {
            action = "cer_welcome";
            alabel = "欢迎";
        } else if (t.contains("点头")) {
            action = "011";
            builtin = true;
            alabel = "点头";
        } else if (t.contains("摇头")) {
            action = "037";
            builtin = true;
            alabel = "摇头";
        } else if (t.contains("功夫") || t.contains("打拳") || t.contains("军体拳")) {
            action = "jq_01";
            alabel = "军体拳";
        } else if (t.contains("跳舞") || t.contains("跳个舞") || t.contains("来段舞")
                || t.contains("舞蹈")) {
            dance = true;
            alabel = "跳舞";
        }
        if (action == null && !dance) {
            return false;
        }
        String block = CompanionService.actionBlockReason();
        if (block != null) {
            caption(block);
            sayForce(block);
            return true;
        }
        cancelRealtimeReply();
        String r;
        if (dance) {
            r = CompanionService.behavior("w_stand_0001", true);
            if ("ok".equals(r)) {
                thread("dance-stop", new Runnable() {
                    @Override
                    public void run() {
                        sleep(10000);
                        try {
                            CompanionService.stopMotion();
                        } catch (Exception ignored) {
                        }
                    }
                });
            }
        } else if (builtin) {
            r = CompanionService.builtinAction(action);
        } else {
            JSONObject res = playCustomAction(action, false);
            r = res.optBoolean("ok") ? "ok" : res.optString("error", MotionPolicy.ACTION_FAILURE);
        }
        boolean ok = "ok".equals(r);
        String msg = ok ? ("好，" + alabel) : MotionPolicy.safeActionFailure(r);
        caption(ok ? "动作：" + alabel : "动作失败：" + msg);
        sayForce(msg);
        return true;
    }

    private static final String[] STOP_PHRASES = {
            "别说了", "不要说了", "别讲了", "不用说了", "安静", "闭嘴", "暂停", "停一下", "停下来", "停止"
    };

    private static boolean isStopCommand(String text) {
        if (text == null) {
            return false;
        }
        String t = text.replaceAll("[\\s，。！？、,.!?~～]", "");
        if (t.isEmpty() || t.length() > 12) {
            return false;
        }
        if (t.contains("怎么") || t.contains("如何") || t.contains("为什么") || t.contains("吗")) {
            return false;
        }
        for (String p : STOP_PHRASES) {
            if (t.contains(p)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Non-realtime replies only: fire a content-matched expression/gesture in the
     * background so TTS is never blocked. Guards: no realtime, privacy/mute/abort,
     * suppressed block/failure speech, per-turn dedupe (TurnGuard), action preflight,
     * cooldowns, stop-aware generation.
     */
    private void triggerReplyGesture(final String text, final int sentenceIndex,
                                     final boolean allowFallback) {
        if (text == null) {
            return;
        }
        final String t = text.trim();
        if (t.isEmpty() || ReplyGesturePolicy.isSuppressedSpeech(t)) {
            return;
        }
        if (realtimeActive || outputMuted || CompanionService.isPrivacy() || ttsAbort) {
            return;
        }
        ReplyGesturePolicy.Gesture g = ReplyGesturePolicy.match(t);
        if (g == null) {
            if (!allowFallback || sentenceIndex > 2) {
                return;
            }
            g = ReplyGesturePolicy.fallback(replyGestureTurn.count());
        }
        long now = System.currentTimeMillis();
        if (!ReplyGesturePolicy.shouldFire(lastReplyGestureAt, now,
                ReplyGesturePolicy.COOLDOWN_MS)) {
            return;
        }
        boolean actionKind = "action".equals(g.kind);
        if (actionKind) {
            if (CompanionService.actionBlockReason() != null) {
                return;
            }
            if (!ReplyGesturePolicy.shouldFire(lastReplyGestureActionAt, now,
                    ReplyGesturePolicy.ACTION_COOLDOWN_MS)) {
                return;
            }
        }
        if (!replyGestureTurn.allow(g.semantic, g.name, now)) {
            return;
        }
        boolean sdkOnline = channel != null && channel.isConnected();
        long backoff = SdkGesturePolicy.clearOnReconnect(gestureWasOnline, sdkOnline,
                gestureSdkBackoffUntil);
        gestureSdkBackoffUntil = backoff;
        gestureWasOnline = sdkOnline;
        if (SdkGesturePolicy.shouldSkip(sdkOnline, now, backoff)) {
            if (!sdkOnline) {
                gestureSdkBackoffUntil = SdkGesturePolicy.whileOffline(now, backoff);
            }
            gestureSkipped.incrementAndGet();
            lastGestureSkipReason = SdkGesturePolicy.skipReason(sdkOnline, now, backoff);
            lastGestureSkipAt = now;
            Log.i(TAG, "reply gesture skipped: " + lastGestureSkipReason + " name=" + g.name);
            return;
        }
        replyGestureTurn.record(g.semantic, g.name, now);
        lastReplyGestureAt = now;
        if (actionKind) {
            lastReplyGestureActionAt = now;
        }
        final ReplyGesturePolicy.Gesture fg = g;
        final long gestureGen = replyGestureGeneration;
        thread("reply-gesture", new Runnable() {
            @Override
            public void run() {
                CloudAgent a = instance;
                if (a == null || a.channel == null) {
                    return;
                }
                if (gestureGen != replyGestureGeneration || a.realtimeActive || a.outputMuted
                        || CompanionService.isPrivacy() || a.ttsAbort) {
                    return;
                }
                boolResult res = invokeReplyGesture(a, fg);
                if (gestureGen != replyGestureGeneration || a.ttsAbort) {
                    return;
                }
                long resAt = System.currentTimeMillis();
                if (res.ok) {
                    a.gestureSdkBackoffUntil = 0;
                    a.lastGestureFailureShownAt = 0;
                } else {
                    a.gestureFailed.incrementAndGet();
                    a.gestureSdkBackoffUntil = SdkGesturePolicy.afterFailure(resAt,
                            a.gestureSdkBackoffUntil);
                    boolean show = resAt - a.lastGestureFailureShownAt >= SdkGesturePolicy.BACKOFF_MS;
                    Log.i(TAG, "reply gesture failed: name=" + fg.name + " error=" + res.error
                            + (show ? "" : " (suppressed duplicate)"));
                    if (!show) {
                        return;
                    }
                    a.lastGestureFailureShownAt = resAt;
                }
                try {
                    JSONObject lg = new JSONObject();
                    lg.put("name", fg.name);
                    lg.put("kind", fg.kind);
                    lg.put("semantic", fg.semantic);
                    lg.put("at", resAt);
                    lg.put("ok", res.ok);
                    if (!res.ok && !res.error.isEmpty()) {
                        lg.put("error", res.error);
                    }
                    a.lastGesture = lg;
                } catch (Exception ignored) {
                }
                Log.i(TAG, "reply gesture kind=" + fg.kind + " name=" + fg.name
                        + " semantic=" + fg.semantic + " ok=" + res.ok + " " + res.error);
            }
        });
    }

    private static final class boolResult {
        final boolean ok;
        final String error;

        boolResult(boolean ok, String error) {
            this.ok = ok;
            this.error = error;
        }
    }

    private static boolResult invokeReplyGesture(CloudAgent a, ReplyGesturePolicy.Gesture g) {
        try {
            MiniChannel.Result r;
            if ("action".equals(g.kind)) {
                if (g.name.matches("[0-9]+")) {
                    r = a.channel.action(g.name);
                } else {
                    r = a.channel.customAction(g.name);
                }
                if (r != null && r.ok) {
                    a.gestureCount.incrementAndGet();
                    return new boolResult(true, "");
                }
                return new boolResult(false, "sdk_code_" + (r == null ? -1 : r.code));
            }
            r = a.channel.expression(g.name);
            if (r != null && r.ok) {
                a.expressionCount.incrementAndGet();
                return new boolResult(true, "");
            }
            return new boolResult(false, "sdk_code_" + (r == null ? -1 : r.code));
        } catch (Exception e) {
            return new boolResult(false, String.valueOf(e.getMessage()));
        }
    }

    private void triggerRealtimeGesture() {
        thread("rt-gesture", new Runnable() {
            @Override
            public void run() {
                CloudAgent a = instance;
                if (a == null || a.channel == null) {
                    return;
                }
                try {
                    if (Math.random() < 0.34) {
                        a.channel.action("011");
                    } else {
                        a.channel.expression("001blink");
                    }
                } catch (Exception e) {
                    Log.w(TAG, "gesture failed: " + e.getMessage());
                }
            }
        });
    }

    public static void debugKwsFile(final String path) {
        if (path == null || path.isEmpty()) {
            return;
        }
        thread("cloud-debug-kws", new Runnable() {
            @Override
            public void run() {
                CloudAgent agent = instance;
                VoiceEngine v = agent == null ? null : agent.voice;
                KwsEngine k = v == null ? null : v.getKws();
                KwsEngine k2 = v == null ? null : v.getKwsExtra();
                if (k == null && k2 == null) {
                    CompanionService.STATUS = "KWS:not-ready";
                    Log.w(TAG, "debug kws: engine not ready");
                    return;
                }
                try {
                    java.io.File f = new java.io.File(path);
                    long len = f.length();
                    java.io.DataInputStream in = new java.io.DataInputStream(new java.io.FileInputStream(f));
                    byte[] buf = new byte[1600];
                    int total = 0, wakes = 0;
                    while (true) {
                        int read = in.read(buf);
                        if (read <= 0) {
                            break;
                        }
                        int samples = read / 2;
                        short[] pcm = new short[samples];
                        for (int i = 0; i < samples; i++) {
                            pcm[i] = (short) ((buf[i * 2] & 0xff) | (buf[i * 2 + 1] << 8));
                        }
                        if (k != null) {
                            k.accept(pcm, samples);
                        }
                        if (k2 != null) {
                            k2.accept(pcm, samples);
                        }
                        total += samples;
                    }
                    in.close();
                    Log.i(TAG, "debug kws fed " + total + " samples from " + len + " bytes");
                } catch (Exception e) {
                    Log.w(TAG, "debug kws failed: " + e.getMessage());
                }
            }
        });
    }

    public static void debugAsr(final String text) {        if (text == null || text.trim().isEmpty()) {
            return;
        }
        thread("cloud-debug-asr", new Runnable() {
            @Override
            public void run() {
                CloudAgent agent = instance;
                if (agent == null) {
                    return;
                }
                try {
                    Log.i(TAG, "debug asr: " + text);
                    agent.handleRecognized(text.trim());
                } catch (Exception e) {
                    Log.w(TAG, "debug asr failed: " + e.getMessage());
                }
            }
        });
    }

    private void runDebugAsk(final String query) {
        thread("cloud-debug-ask", new Runnable() {
            @Override
            public void run() {
                Log.i(TAG, "debug ask: " + query);
                askAndSpeak(query);
            }
        });
    }

    public void stop() {
        running.set(false);
        endRealtime(null);
        VoiceEngine v = voice;
        voice = null;
        if (v != null) {
            v.stop();
        }
        stopPlayback();
        asrWorker.shutdownNow();
        try {
            cancelChat("agent_stop");
        } catch (Throwable ignored) {
        }
        chatExecutor.shutdownNow();
    }

    public static void prepareWakeTest() {
        CloudAgent a = instance;
        if (a == null) {
            return;
        }
        a.ttsGeneration++;
        a.ttsAbort = true;
        a.stopPlayback();
        a.ttsAbort = false;
        a.wakeTestUntil = System.currentTimeMillis() + 60000;
        CompanionService.setScreen("请清晰说：云班长");
        Log.i(TAG, "wake test armed");
    }

    public static void onExternalWake() {
        CloudAgent agent = instance;
        if (agent == null) {
            Log.i(TAG, "external wake (no agent)");
            return;
        }
        agent.followUpUntil = System.currentTimeMillis() + 8000;
        agent.caption("（系统唤醒）");
        Log.i(TAG, "external wake");
    }

    private void startVoiceEngine() {
        if (voice != null) {
            return;
        }
        engineMode = true;
        VoiceEngine v = new VoiceEngine(vadRms, new VoiceEngine.Listener() {
            @Override
            public void onUtterance(final byte[] pcm, final int durationMs) {
                if (!wakeEnabled) {
                    return;
                }
                RealtimeClient rt = realtime;
                boolean barge = realtimeActive && rt != null
                        && (rt.isSpeakingFresh() || rt.isResponseActive());
                boolean music = CompanionService.isMusicPlaying();
                boolean callActive = CallController.isActive() || CallAudioBridge.isActive();
                long gateAt = System.currentTimeMillis();
                if (!barge && !music && (realtimeActive
                        || (!callActive && gateAt > followUpUntil && gateAt > wakeTestUntil))) {
                    // Realtime has its own server VAD/ASR; outside a wake or
                    // follow-up window the local Qwen ASR stays silent.
                    return;
                }
                final long gen = inputGeneration;
                asrWorker.execute(new Runnable() {
                    @Override
                    public void run() {
                        if (gen != inputGeneration || outputMuted
                                || CompanionService.isPrivacy()) {
                            return;
                        }
                        String text;
                        try {
                            text = transcribe(pcm);
                        } catch (Exception e) {
                            Log.w(TAG, "engine asr failed: " + e.getMessage());
                            return;
                        }
                        Log.i(TAG, "engine asr ms=" + durationMs + " text=" + text);
                        if (text == null || text.trim().isEmpty()) {
                            return;
                        }
                        String said = text.trim();
                        if (CallController.isActive() || CallAudioBridge.isActive()) {
                            if (CallPolicy.isHangupCommand(said) || isStopCommand(said)) {
                                caption("你说：" + said);
                                CallManager.hangup(ctx);
                            } else {
                                Log.i(TAG, "call active ignored: " + said);
                            }
                            return;
                        }
                        if (offerAskAnswer(said, pcm, durationMs)) {
                            return;
                        }
                        long echoNow = System.currentTimeMillis();
                        if (!realtimeActive && WakeEchoPolicy.shouldIgnoreEcho(said, echoNow,
                                lastWakeAt, lastTtsEndAt, WakeEchoPolicy.WAKE_ECHO_TAIL_MS)) {
                            Log.i(TAG, "wake echo ignored: " + said);
                            followUpUntil = Math.max(followUpUntil, echoNow + 15000);
                            return;
                        }
                        if (!realtimeActive && ChatResiliencePolicy.isAmbientFiller(said)) {
                            Log.i(TAG, "ambient filler ignored: " + said);
                            return;
                        }
                        if (music) {
                            String compact = said.replaceAll("[\\s\\p{P}\\p{S}]", "");
                            Log.i(TAG, "music asr: " + said);
                            if (compact.length() <= 8 && isStopCommand(compact)) {
                                stopAllAudio("音乐已停止");
                            }
                            return;
                        }
                        if (tryPlayMusicIntent(said)) {
                            return;
                        }
                        if (tryMotionOrActionIntent(said)) {
                            return;
                        }
                        if (realtimeActive) {
                            if (isStopCommand(said)) {
                                Log.i(TAG, "realtime stop by voice: " + said);
                                stopRealtimeByUser();
                                return;
                            }
                            if (isBargeEcho(said)) {
                                Log.i(TAG, "realtime barge echo ignored: " + said);
                                return;
                            }
                            RealtimeClient rr = realtime;
                            if (rr != null) {
                                rr.cancelResponse();
                                rr.feedPcm(pcm);
                                realtimeMuteUntil = 0;
                                long now = System.currentTimeMillis();
                                realtimeLastActivity = now;
                                realtimeListenUntil = now + 30000;
                                lastInteractionAt = now;
                                caption("（打断）" + said);
                            }
                            return;
                        }
                        if (isStopCommand(said)) {
                            boolean music = CompanionService.isMusicPlaying();
                            stopAllAudio(music ? "音乐已停止" : "已停止");
                            return;
                        }
                        if (isEcho(said)) {
                            Log.i(TAG, "echo filtered: " + said);
                            return;
                        }
                        caption("你说：" + said);
                        try {
                            handleRecognized(said);
                        } catch (Exception e) {
                            Log.w(TAG, "engine handle failed: " + e.getMessage());
                        }
                    }
                });
            }

            @Override
            public void onBargeCandidate(final byte[] pcm, final int durationMs) {
                final long gen = inputGeneration;
                asrWorker.execute(new Runnable() {
                    @Override
                    public void run() {
                        if (gen != inputGeneration || outputMuted
                                || CompanionService.isPrivacy()) {
                            return;
                        }
                        String text;
                        try {
                            text = transcribe(pcm);
                        } catch (Exception e) {
                            Log.w(TAG, "barge asr failed: " + e.getMessage());
                            return;
                        }
                        Log.i(TAG, "barge asr ms=" + durationMs + " text=" + text);
                        if (text == null) {
                            return;
                        }
                        text = text.trim();
                        if (text.length() < 2) {
                            return;
                        }
                        if (CallController.isActive() || CallAudioBridge.isActive()) {
                            if (CallPolicy.isHangupCommand(text) || isStopCommand(text)) {
                                caption("你说：" + text);
                                CallManager.hangup(ctx);
                            }
                            return;
                        }
                        long bargeEchoAt = System.currentTimeMillis();
                        if (!realtimeActive && WakeEchoPolicy.shouldIgnoreEcho(text, bargeEchoAt,
                                lastWakeAt, lastTtsEndAt, WakeEchoPolicy.WAKE_ECHO_TAIL_MS)) {
                            Log.i(TAG, "barge wake echo ignored: " + text);
                            followUpUntil = Math.max(followUpUntil, bargeEchoAt + 15000);
                            return;
                        }
                        if (!realtimeActive && ChatResiliencePolicy.isAmbientFiller(text)) {
                            Log.i(TAG, "barge ambient filler ignored: " + text);
                            return;
                        }
                        if (isBargeEcho(text)) {
                            Log.i(TAG, "barge echo ignored: " + text);
                            return;
                        }
                        if (tryPlayMusicIntent(text)) {
                            return;
                        }
                        if (tryMotionOrActionIntent(text)) {
                            return;
                        }
                        if (realtimeActive) {
                            if (isStopCommand(text)) {
                                Log.i(TAG, "realtime stop by voice: " + text);
                                stopRealtimeByUser();
                                return;
                            }
                            RealtimeClient rr = realtime;
                            if (rr != null) {
                                rr.cancelResponse();
                                rr.feedPcm(pcm);
                                realtimeMuteUntil = 0;
                                VoiceEngine vv = voice;
                                if (vv != null) {
                                    vv.setSpeaking(false);
                                }
                                long now = System.currentTimeMillis();
                                realtimeLastActivity = now;
                                realtimeListenUntil = now + 30000;
                                lastInteractionAt = now;
                                caption("（打断）" + text);
                            }
                            return;
                        }
                        if (isStopCommand(text)) {
                            boolean music = CompanionService.isMusicPlaying();
                            stopAllAudio(music ? "音乐已停止" : "已停止");
                            return;
                        }
                        long bargeNow = System.currentTimeMillis();
                        if (bargeNow > followUpUntil && bargeNow > wakeTestUntil) {
                            Log.i(TAG, "barge ignored: no wake window " + text);
                            return;
                        }
                        ttsGeneration++;
                        ttsAbort = true;
                        stopPlayback();
                        lastTtsEndAt = System.currentTimeMillis();
                        VoiceEngine vv = voice;
                        if (vv != null) {
                            vv.setSpeaking(false);
                        }
                        followUpUntil = System.currentTimeMillis() + 8000;
                        caption("（打断）" + text);
                        try {
                            handleRecognized(text);
                        } catch (Exception e) {
                            Log.w(TAG, "barge handle failed: " + e.getMessage());
                        }
                    }
                });
            }
        });
        v.setEndSilenceMs(600);
        v.setBargeInMs(200);
        v.setForcedSource(pendingMicSource);
        v.setAecMode(aecMode);
        if (!wakeEnabled) {
            caption("唤醒已关闭");
        } else {
            KwsEngine.Listener wakeListener = new KwsEngine.Listener() {
                @Override
                public void onWake(String keyword) {
                    String label = keyword == null ? "" : keyword.replace('_', ' ').trim();
                    if (CompanionService.isMusicPlaying()) {
                        Log.i(TAG, "wake ignored: music playing");
                        return;
                    }
                    if (CallController.isActive() || CallAudioBridge.isActive()) {
                        Log.i(TAG, "wake ignored: call active");
                        return;
                    }
                    long wakeAt = System.currentTimeMillis();
                    VoiceEngine vGuard = voice;
                    boolean ttsSpeaking = vGuard != null && vGuard.isSpeaking();
                    if (WakeGuard.shouldIgnoreWake(ttsSpeaking, lastTtsEndAt, lastWakeAt,
                            wakeAt, WakeGuard.TTS_TAIL_MS, WakeGuard.DEBOUNCE_MS)) {
                        Log.i(TAG, "wake ignored: tts guard/debounce speaking=" + ttsSpeaking
                                + " sinceTtsEnd=" + (wakeAt - lastTtsEndAt)
                                + " sinceWake=" + (wakeAt - lastWakeAt));
                        return;
                    }
                    RealtimeClient rtNow = realtime;
                    if (rtNow != null && rtNow.isResponseActive()) {
                        Log.i(TAG, "wake ignored: reply active");
                        return;
                    }
                    cancelChat("wake");
                    lastInteractionAt = System.currentTimeMillis();
                    echoSuspectTurns = 0;
                    CompanionService.STATUS = "KWS:" + label;
                    if (!CompanionService.isPrivacy()) {
                        outputMuted = false;
                    }
                    caption("（唤醒）" + label);
                    wakeCount++;
                    lastWakeAt = System.currentTimeMillis();
                    if (realtimeActive) {
                        realtimeMuteUntil = 0;
                    }
                    refreshFaceIdentity();
                    if (CompanionService.isMusicPlaying()) {
                        CompanionService.duckMusic(true);
                        musicDuckUntil = System.currentTimeMillis() + 3000;
                        thread("music-unduck", new Runnable() {
                            @Override
                            public void run() {
                                sleep(3000);
                                if (System.currentTimeMillis() >= musicDuckUntil
                                        && CompanionService.isMusicPlaying()) {
                                    CompanionService.duckMusic(false);
                                }
                            }
                        });
                    }
                    try {
                        final android.media.ToneGenerator tone = new android.media.ToneGenerator(
                                android.media.AudioManager.STREAM_MUSIC, 80);
                        tone.startTone(android.media.ToneGenerator.TONE_PROP_BEEP, 150);
                        thread("wake-beep", new Runnable() {
                            @Override
                            public void run() {
                                sleep(400);
                                try {
                                    tone.release();
                                } catch (Throwable ignored) {
                                }
                            }
                        });
                    } catch (Throwable ignored) {
                    }
                    if (Config.realtimeEnabled(ctx) && System.currentTimeMillis() >= realtimeCooldownUntil) {
                        realtimeListenUntil = System.currentTimeMillis() + 30000;
                        startRealtime();
                        return;
                    }
                    followUpUntil = System.currentTimeMillis() + 30000;
                    if (System.currentTimeMillis() >= wakeTestUntil) {
                        sayNow("我在");
                    }
                }
            };
            try {
                KwsEngine kws = new KwsEngine(ctx, wakeListener, wakeTokens);
                if (kws.isReady()) {
                    v.setKws(kws);
                    caption("语音引擎启动 KWS=on");
                } else {
                    caption("语音引擎启动 KWS=off");
                    kws.close();
                }
            } catch (Throwable e) {
                Log.w(TAG, "kws unavailable: " + e);
                caption("语音引擎启动 KWS=off");
            }
            if (wakeEnEnabled) {
                try {
                    KwsEngine en = new KwsEngine(ctx, wakeListener,
                            wakeEnTokens.isEmpty() ? null : wakeEnTokens, "kws_en", 0.05f);
                    if (en.isReady()) {
                        v.setKwsExtra(en);
                        caption("英文唤醒已启用");
                    } else {
                        Log.w(TAG, "en kws not ready");
                        en.close();
                    }
                } catch (Throwable e) {
                    Log.w(TAG, "en kws unavailable: " + e);
                }
            }
            try {
                KwsEngine stop = new KwsEngine(ctx, new KwsEngine.Listener() {
                    @Override
                    public void onWake(String keyword) {
                        onMusicStopWord(keyword);
                    }
                }, "t íng zh ǐ @停止\nt íng x i à l ái @停下来\nb i é f àng l e @别放了",
                        "kws", 0.35f, "keywords_stop.txt");
                if (stop.isReady()) {
                    v.setKwsStop(stop);
                    Log.i(TAG, "music stop kws ready");
                } else {
                    Log.w(TAG, "stop kws not ready");
                    stop.close();
                }
            } catch (Throwable e) {
                Log.w(TAG, "stop kws unavailable: " + e);
            }
        }
        voice = v;
        v.start();
        refreshVoicePause(false);
        thread("voice-power", new Runnable() {
            @Override
            public void run() {
                while (running.get()) {
                    refreshVoicePause(true);
                    sleep(1000);
                }
            }
        });
    }

    /**
     * Single source of truth for voice capture pause. Reflects actual VoiceEngine state:
     * privacy always pauses; low battery pauses only below 15% unless charging at >= 10%.
     */
    private JSONArray speakingAnimRecentJson() {
        JSONArray arr = new JSONArray();
        synchronized (speakingAnimRecent) {
            for (JSONObject o : speakingAnimRecent) {
                arr.put(o);
            }
        }
        return arr;
    }

    private void stopSpeakingAnim() {
        synchronized (speakingAnimRecent) {
            speakingAnimActive = false;
            speakingAnimGeneration++;
        }
    }

    private boolean speakingAnimStillOn(long gen, int ttsGen) {
        return speakingAnimActive && gen == speakingAnimGeneration
                && ttsGen == ttsGeneration && !ttsAbort && !realtimeActive
                && !outputMuted && !CompanionService.isPrivacy() && currentPlayer != null;
    }

    private void beginSpeakingAnim() {
        if (realtimeActive || outputMuted || CompanionService.isPrivacy() || ttsAbort) {
            return;
        }
        final long gen;
        synchronized (speakingAnimRecent) {
            speakingAnimActive = true;
            gen = ++speakingAnimGeneration;
        }
        final int ttsGen = ttsGeneration;
        thread("speaking-anim", new Runnable() {
            @Override
            public void run() {
                speakingAnimLoop(gen, ttsGen);
            }
        });
    }

    private boolean speakingAnimSleep(long gen, int ttsGen, long ms) {
        long end = System.currentTimeMillis() + ms;
        while (System.currentTimeMillis() < end) {
            if (!speakingAnimStillOn(gen, ttsGen)) {
                return false;
            }
            try {
                Thread.sleep(100);
            } catch (InterruptedException e) {
                return false;
            }
        }
        return speakingAnimStillOn(gen, ttsGen);
    }

    private void speakingAnimLoop(long gen, int ttsGen) {
        try {
            Thread.sleep(SpeakingAnimPolicy.FIRST_DELAY_MS);
        } catch (InterruptedException e) {
            return;
        }
        while (speakingAnimStillOn(gen, ttsGen)) {
            long now = System.currentTimeMillis();
            boolean online = channel != null && channel.isConnected();
            long backoff = SdkGesturePolicy.clearOnReconnect(speakingAnimWasOnline, online,
                    speakingAnimBackoffUntil);
            speakingAnimBackoffUntil = backoff;
            speakingAnimWasOnline = online;
            if (SdkGesturePolicy.shouldSkip(online, now, backoff)) {
                if (!online) {
                    speakingAnimBackoffUntil = SdkGesturePolicy.whileOffline(now, backoff);
                }
                speakingAnimSkipped.incrementAndGet();
                lastSpeakingAnimSkipReason = SdkGesturePolicy.skipReason(online, now, backoff);
                if (!speakingAnimSleep(gen, ttsGen, SpeakingAnimPolicy.INTERVAL_MS)) {
                    break;
                }
                continue;
            }
            int idx = speakingAnimIndex.getAndIncrement();
            String id = SpeakingAnimPolicy.idAt(idx);
            if (!speakingAnimStillOn(gen, ttsGen)) {
                break;
            }
            MiniChannel.Result r = null;
            Exception err = null;
            try {
                r = channel.expression(id);
            } catch (Exception e) {
                err = e;
            }
            long doneAt = System.currentTimeMillis();
            if (!speakingAnimStillOn(gen, ttsGen)) {
                break;
            }
            if (r != null && r.ok) {
                speakingAnimCount.incrementAndGet();
                speakingAnimBackoffUntil = 0;
                try {
                    JSONObject o = new JSONObject();
                    o.put("name", id);
                    o.put("at", doneAt);
                    o.put("ok", true);
                    lastSpeakingAnim = o;
                    synchronized (speakingAnimRecent) {
                        speakingAnimRecent.addLast(o);
                        while (speakingAnimRecent.size() > SpeakingAnimPolicy.RECENT_MAX) {
                            speakingAnimRecent.removeFirst();
                        }
                    }
                } catch (Exception ignored) {
                }
                Log.i(TAG, "speaking anim " + id + " ok=true");
            } else {
                speakingAnimFailed.incrementAndGet();
                speakingAnimBackoffUntil = SdkGesturePolicy.afterFailure(doneAt,
                        speakingAnimBackoffUntil);
                lastSpeakingAnimSkipReason = r == null ? "sdk_call_error" : "sdk_code_" + r.code;
                Log.i(TAG, "speaking anim " + id + " failed code=" + (r == null ? -1 : r.code)
                        + (err == null ? "" : " err=" + err.getMessage()));
            }
            if (!speakingAnimSleep(gen, ttsGen, SpeakingAnimPolicy.INTERVAL_MS)) {
                break;
            }
        }
    }

    private synchronized void refreshVoicePause(boolean allowCaption) {
        VoiceEngine v = voice;
        if (v == null) {
            return;
        }
        int level = batteryLevel();
        boolean charging = CompanionService.chargingNow();
        boolean privacy = CompanionService.isPrivacy();
        boolean lowPause = BatteryPolicy.shouldPauseVoice(level, charging);
        boolean pause = privacy || lowPause || audioBridgeExclusive;
        String reason = privacy ? "privacy" : (lowPause ? "low_battery"
                : (audioBridgeExclusive ? "call_audio" : ""));
        boolean was = v.isPaused();
        boolean changed = pause != was;
        if (changed) {
            v.setPaused(pause);
        }
        voicePauseReason = reason;
        boolean stateChanged = pause != voicePauseApplied;
        voicePauseApplied = pause;
        if ((changed || stateChanged) && allowCaption && !privacy) {
            caption(pause ? BatteryPolicy.VOICE_PAUSED_TEXT : BatteryPolicy.VOICE_RESUMED_TEXT);
        }
        if (changed) {
            Log.i(TAG, "voice pause=" + pause + " reason=" + reason
                    + " battery=" + level + " charging=" + charging);
        }
    }

    private void stopPlayback() {
        stopSpeakingAnim();
        MediaPlayer mp = currentPlayer;
        CountDownLatch latch = currentLatch;
        currentPlayer = null;
        currentLatch = null;
        if (mp != null) {
            try {
                mp.stop();
            } catch (Throwable ignored) {
            }
            try {
                mp.release();
            } catch (Throwable ignored) {
            }
        }
        if (latch != null) {
            latch.countDown();
        }
    }

    private void caption(String text) {
        CompanionService.setScreen(text);
        Log.i(TAG, "caption: " + text);
    }

    private static void thread(String name, Runnable r) {
        Thread t = new Thread(r, name);
        t.setDaemon(true);
        t.start();
    }

    private String base() {
        return Config.cloudBase(ctx);
    }

    private String sn() {
        return Config.robotSn(ctx);
    }

    private JSONObject call(String method, String path, JSONObject body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(base() + path).openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) Tls.apply((javax.net.ssl.HttpsURLConnection) c);
        c.setConnectTimeout(5000);
        c.setReadTimeout(40000);
        c.setRequestMethod(method);
        c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        c.setRequestProperty("Authorization", "Bearer " + Config.deviceKey(ctx));
        c.setRequestProperty("x-api-key", Config.deviceKey(ctx));
        c.setRequestProperty("Accept-Encoding", "identity");
        if (body != null) {
            c.setDoOutput(true);
            byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
            OutputStream out = c.getOutputStream();
            out.write(data);
            out.close();
        }
        int code = c.getResponseCode();
        InputStream in = code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream();
        StringBuilder sb = new StringBuilder();
        if (in != null) {
            BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
            String line;
            while ((line = r.readLine()) != null) {
                sb.append(line);
            }
            r.close();
        }
        if (code < 200 || code >= 300) {
            throw new IllegalStateException("HTTP " + code + " " + path + " " + sb);
        }
        return new JSONObject(sb.toString());
    }

    private static final class ChatCancelledException extends Exception {
        ChatCancelledException() {
            super("chat_canceled");
        }
    }

    private boolean isChatCancelled(long gen) {
        return gen >= 0 && gen != chatGeneration.get();
    }

    /** Supersede/cancel the in-flight chat turn: disconnect HTTP + optional old TTS stop. */
    private long beginChatTurn(String reason, boolean stopOldOutput) {
        long gen = chatGeneration.incrementAndGet();
        HttpURLConnection c = activeChatConn;
        if (c != null) {
            try {
                c.disconnect();
            } catch (Throwable ignored) {
            }
        }
        if (chatBusy) {
            turnCanceled.incrementAndGet();
            Log.i(TAG, "chat canceled reason=" + reason);
        }
        chatBusy = false;
        if (stopOldOutput) {
            ttsGeneration++;
            ttsAbort = true;
            stopPlayback();
        }
        return gen;
    }

    private void cancelChat(String reason) {
        if (chatBusy || activeChatConn != null) {
            beginChatTurn(reason, false);
        } else {
            chatGeneration.incrementAndGet();
        }
    }

    private synchronized String resetLocalChatContext(String reason) {
        String oldToken = sessionToken;
        beginChatTurn("context_reset", true);
        replyGestureGeneration++;
        replyGestureTurn.reset();
        sessionToken = null;
        lastTurn.set(0);
        lastAnswer = "";
        lastAnswerAt = 0;
        echoGuard.reset();
        echoSuspectTurns = 0;
        lastChatError = "";
        lastChatFirstDeltaMs = -1;
        lastChatFirstSpeechMs = -1;
        lastChatTtftMs = -1;
        lastChatResetAt = System.currentTimeMillis();
        lastChatResetCloud = "pending";
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(CACHE_PREF, Context.MODE_PRIVATE);
            prefs.edit().remove(CACHE_KEY).apply();
        } catch (Exception ignored) {
        }
        Log.i(TAG, "local chat context reset reason=" + reason);
        return oldToken;
    }

    private String cloudChatReset(String oldToken, String reason) {
        String result;
        HttpURLConnection c = null;
        try {
            JSONObject body = new JSONObject();
            body.put("session_token", oldToken == null ? "" : oldToken);
            body.put("reason", reason == null ? "" : reason);
            c = (HttpURLConnection) new URL(base() + "/devices/" + sn() + "/chat/reset").openConnection();
            if (c instanceof javax.net.ssl.HttpsURLConnection) Tls.apply((javax.net.ssl.HttpsURLConnection) c);
            c.setConnectTimeout(2500);
            c.setReadTimeout(4000);
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            c.setRequestProperty("Authorization", "Bearer " + Config.deviceKey(ctx));
            c.setRequestProperty("x-api-key", Config.deviceKey(ctx));
            c.setRequestProperty("Accept-Encoding", "identity");
            c.setDoOutput(true);
            OutputStream out = c.getOutputStream();
            out.write(body.toString().getBytes(StandardCharsets.UTF_8));
            out.close();
            int code = c.getResponseCode();
            if (code >= 200 && code < 300) {
                result = "ok";
            } else if (code == 404) {
                result = "not_supported_404";
            } else {
                result = "http_" + code;
            }
        } catch (Exception e) {
            result = "error:" + String.valueOf(e.getMessage());
            Log.w(TAG, "cloud chat reset: " + result);
        } finally {
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
        lastChatResetCloud = result;
        Log.i(TAG, "cloud chat reset result=" + result);
        return result;
    }

    private JSONObject resetChatContextInstance(String reason, boolean asyncCloud) {
        final String old = resetLocalChatContext(reason);
        JSONObject o = new JSONObject();
        try {
            o.put("ok", true);
            o.put("localCleared", true);
            o.put("hadSession", old != null && !old.isEmpty());
            o.put("reason", reason == null ? "" : reason);
            o.put("at", lastChatResetAt);
            if (asyncCloud) {
                o.put("cloud", "async");
                thread("cloud-chat-reset", new Runnable() {
                    @Override
                    public void run() {
                        cloudChatReset(old, reason);
                    }
                });
            } else {
                o.put("cloud", cloudChatReset(old, reason));
            }
        } catch (Exception ignored) {
        }
        return o;
    }

    public static JSONObject resetChatContext(String reason) {
        CloudAgent a = instance;
        JSONObject o = new JSONObject();
        if (a == null) {
            try {
                o.put("ok", false);
                o.put("error", "agent_off");
            } catch (Exception ignored) {
            }
            return o;
        }
        return a.resetChatContextInstance(reason, false);
    }

    public static JSONObject resetChatContextVoice(String reason) {
        CloudAgent a = instance;
        JSONObject o = new JSONObject();
        if (a == null) {
            try {
                o.put("ok", false);
                o.put("error", "agent_off");
            } catch (Exception ignored) {
            }
            return o;
        }
        return a.resetChatContextInstance(reason, true);
    }

    private synchronized void invalidateSession() {
        sessionToken = null;
        Log.i(TAG, "session invalidated");
    }

    private static boolean isAuthFailure(String msg) {
        if (msg == null) {
            return false;
        }
        return msg.contains("http 401") || msg.contains("http 403")
                || msg.contains("HTTP 401") || msg.contains("HTTP 403");
    }

    /** Tracked HTTP call used by chat/session so cancel can disconnect the socket. */
    private JSONObject callTracked(String method, String path, JSONObject body,
                                   int connectMs, int readMs, long gen) throws Exception {
        if (isChatCancelled(gen)) {
            throw new ChatCancelledException();
        }
        HttpURLConnection c = (HttpURLConnection) new URL(base() + path).openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) {
            Tls.apply((javax.net.ssl.HttpsURLConnection) c);
        }
        c.setConnectTimeout(connectMs);
        c.setReadTimeout(readMs);
        c.setRequestMethod(method);
        c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        c.setRequestProperty("Authorization", "Bearer " + Config.deviceKey(ctx));
        c.setRequestProperty("x-api-key", Config.deviceKey(ctx));
        c.setRequestProperty("Accept-Encoding", "identity");
        if (gen >= 0) {
            activeChatConn = c;
        }
        try {
            if (body != null) {
                c.setDoOutput(true);
                byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
                OutputStream out = c.getOutputStream();
                out.write(data);
                out.close();
            }
            if (isChatCancelled(gen)) {
                throw new ChatCancelledException();
            }
            int code = c.getResponseCode();
            InputStream in = code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream();
            StringBuilder sb = new StringBuilder();
            if (in != null) {
                BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
                String line;
                while ((line = r.readLine()) != null) {
                    sb.append(line);
                }
                r.close();
            }
            if (code < 200 || code >= 300) {
                throw new IllegalStateException("HTTP " + code + " " + path + " " + sb);
            }
            return new JSONObject(sb.toString());
        } catch (ChatCancelledException ce) {
            throw ce;
        } catch (Exception e) {
            if (isChatCancelled(gen)) {
                throw new ChatCancelledException();
            }
            throw e;
        } finally {
            if (activeChatConn == c) {
                activeChatConn = null;
            }
        }
    }

    /** Runs one non-realtime chat turn off the ASR worker; supersedes any older turn. */
    private void startChatTurn(final String query) {
        if (query == null || query.trim().isEmpty()) {
            return;
        }
        final String q = query.trim();
        final long gen = beginChatTurn("new_turn", true);
        chatBusy = true;
        chatStartedAt = System.currentTimeMillis();
        lastChatError = "";
        lastChatFirstDeltaMs = -1;
        lastChatFirstSpeechMs = -1;
        lastChatTtftMs = -1;
        followUpUntil = System.currentTimeMillis() + 30000;
        chatExecutor.execute(new Runnable() {
            @Override
            public void run() {
                long t0 = System.currentTimeMillis();
                try {
                    askAndSpeak(q, gen);
                } catch (Throwable e) {
                    Log.w(TAG, "chat turn error: " + e.getMessage());
                    if (gen == chatGeneration.get()) {
                        lastChatError = String.valueOf(e.getMessage());
                    }
                } finally {
                    if (gen == chatGeneration.get()) {
                        chatBusy = false;
                        lastChatMs = System.currentTimeMillis() - t0;
                    }
                }
            }
        });
    }

    private boolean canSpeakBatteryNotice() {
        return !CompanionService.isPrivacy() && !outputMuted && !realtimeActive;
    }

    private void issueBatteryNotice(final String text, long now) {
        if (text == null || text.trim().isEmpty()) {
            return;
        }
        lastBatteryNotice = text;
        lastBatteryNoticeAt = now;
        batteryNoticeCount.incrementAndGet();
        Log.i(TAG, "battery notice: " + text);
        thread("battery-notice", new Runnable() {
            @Override
            public void run() {
                CloudAgent a = instance;
                if (a == null) {
                    return;
                }
                try {
                    a.say(text);
                } catch (Exception e) {
                    Log.w(TAG, "battery notice speech error: " + e.getMessage());
                }
            }
        });
    }

    /**
     * Short low-battery reminder before a reply, at most once per discharge cycle.
     * Suppressed while charging and never blocks when muted/privacy/realtime.
     */
    private boolean maybeSpeakLowBatteryHintBlocking() {
        int level = batteryLevel();
        boolean charging = CompanionService.chargingNow();
        if (!BatteryPolicy.shouldHintLow(level, charging) || !canSpeakBatteryNotice()) {
            return false;
        }
        long now = System.currentTimeMillis();
        if (!BatteryPolicy.shouldRemindLow(batteryPolicyState, level,
                BatteryPolicy.LOW_BATTERY_HINT, false)) {
            return false;
        }
        String text = BatteryPolicy.lowReminderText(level);
        lastBatteryNotice = text;
        lastBatteryNoticeAt = now;
        batteryNoticeCount.incrementAndGet();
        Log.i(TAG, "low battery hint: " + text);
        try {
            say(text);
            return true;
        } catch (Exception e) {
            Log.w(TAG, "low battery hint speech error: " + e.getMessage());
            return false;
        }
    }

    /** Proactive low-battery (once per discharge cycle) and debounced charging plug/unplug notices. */
    private void batteryWatchLoop() {
        while (running.get()) {
            try {
                int battery = CompanionService.batteryNow();
                boolean rawCharging = CompanionService.chargingNow();
                long now = System.currentTimeMillis();
                int transition = BatteryPolicy.updateCharging(batteryPolicyState, rawCharging,
                        now, BatteryPolicy.CHARGING_DEBOUNCE_MS);
                refreshVoicePause(true);
                if (transition != BatteryPolicy.NO_CHANGE && canSpeakBatteryNotice()) {
                    issueBatteryNotice(transition == BatteryPolicy.PLUGGED
                            ? BatteryPolicy.PLUGGED_TEXT : BatteryPolicy.UNPLUGGED_TEXT, now);
                }
                int min = BatteryPolicy.LOW_BATTERY_HINT;
                if (battery < min && !rawCharging) {
                    if (canSpeakBatteryNotice()
                            && BatteryPolicy.shouldRemindLow(batteryPolicyState, battery, min, false)) {
                        issueBatteryNotice(BatteryPolicy.lowReminderText(battery), now);
                    }
                } else if (battery >= min) {
                    batteryPolicyState.lowWarned = false;
                }
            } catch (Throwable e) {
                Log.w(TAG, "battery watch error: " + e.getMessage());
            }
            sleep(2000);
        }
    }

    private void heartbeatLoop() {
        while (running.get()) {
            try {
                JSONObject body = new JSONObject();
                body.put("firmware_version", Build.DISPLAY == null ? "unknown" : Build.DISPLAY);
                body.put("network_type", "wifi");
                int level = batteryLevel();
                if (level >= 0) {
                    body.put("battery", level);
                }
                body.put("charging", isCharging());
                call("POST", "/devices/" + sn() + "/heartbeat", body);
                Log.i(TAG, "heartbeat ok");
            } catch (Exception e) {
                Log.w(TAG, "heartbeat error: " + e.getMessage());
            }
            int level = batteryLevel();
            sleep(level >= 0 && level < LOW_BATTERY_ACTION ? 120000 : 60000);
        }
    }

    private int batteryLevel() {
        BatteryManager bm = (BatteryManager) ctx.getSystemService(Context.BATTERY_SERVICE);
        return bm == null ? -1 : bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
    }

    private boolean isCharging() {
        return CompanionService.chargingNow();
    }

    private void janitorLoop() {
        while (running.get()) {
            sleep(30000);
            String token = sessionToken;
            long t = lastTurn.get();
            if (token == null || t <= 0 || System.currentTimeMillis() - t < 300000) {
                continue;
            }
            try {
                JSONObject body = new JSONObject();
                body.put("session_token", token);
                body.put("reason", "idle");
                call("POST", "/devices/" + sn() + "/sessions/end", body);
                sessionToken = null;
                lastTurn.set(0);
                Log.i(TAG, "session ended idle");
            } catch (Exception e) {
                lastTurn.set(System.currentTimeMillis());
                Log.w(TAG, "janitor: " + e.getMessage());
            }
        }
    }

    private void commandLoop() {
        while (running.get()) {
            try {
                JSONObject d = call("POST", "/devices/" + sn() + "/commands/claim", new JSONObject().put("limit", 1));
                JSONObject data = d.optJSONObject("data");
                if (data != null) {
                    JSONArray cmds = data.optJSONArray("commands");
                    String lease = data.optString("lease_token", "");
                    if (cmds != null) {
                        for (int i = 0; i < cmds.length(); i++) {
                            execute(cmds.getJSONObject(i), lease);
                        }
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "claim error: " + e.getMessage());
            }
            sleep(3000);
        }
    }

    private void execute(JSONObject cmd, String lease) {
        String id = cmd.optString("id");
        String type = cmd.optString("type");
        JSONObject payload = cmd.optJSONObject("payload");
        if (payload == null) {
            payload = new JSONObject();
        }
        boolean ok = false;
        String detail = null;
        try {
            if ("volume".equals(type)) {
                double v = payload.optDouble("value", payload.optDouble("volume", -1));
                if (v >= 0 && v <= 1) {
                    android.media.AudioManager am = (android.media.AudioManager)
                            ctx.getSystemService(Context.AUDIO_SERVICE);
                    int max = am.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC);
                    int idx = (int) Math.round(v * max);
                    am.setStreamVolume(android.media.AudioManager.STREAM_MUSIC, idx, 0);
                    ok = true;
                    detail = "volume " + idx + "/" + max;
                } else {
                    detail = "invalid volume";
                }
            } else if ("stop".equals(type)) {
                stopOutput();
                ok = true;
                detail = "stopped";
            } else if ("speak".equals(type)) {
                if (CompanionService.isPrivacy() || outputMuted) {
                    detail = "muted";
                } else {
                    if (payload.optBoolean("interrupt", false)) {
                        ttsGeneration++;
                        stopPlayback();
                    }
                    say(payload.optString("text", ""));
                    ok = true;
                    detail = "spoke";
                }
            } else if ("action".equals(type)) {
                String name = payload.optString("name", payload.optString("action", ""));
                boolean internal = "probe_voice".equals(name) || "sync_actions".equals(name)
                        || "run_skill".equals(name) || "bind_code".equals(name) || "ask".equals(name);
                if (!internal) {
                    String block = CompanionService.actionBlockReason();
                    if (block != null) {
                        detail = block;
                        throw new IllegalStateException(block);
                    }
                }
                if ("probe_voice".equals(name)) {
                    String phrase = payload.optString("text", "云班长优待证怎么申领");
                    say(phrase);
                    ok = true;
                    detail = "probe spoken";
                } else if ("sync_actions".equals(name)) {
                    int n = syncActions();
                    ok = true;
                    detail = "actions " + n;
                } else if ("run_skill".equals(name)) {
                    String q = payload.optString("query", "");
                    String r = runSkill(q);
                    ok = r != null;
                    detail = r == null ? "no skill matched" : r;
                } else if ("bind_code".equals(name)) {
                    String code = payload.optString("code", "");
                    boolean bound = bindCode(code);
                    ok = bound;
                    detail = bound ? "bound" : "invalid code";
                } else if ("ask".equals(name)) {
                    String q = payload.optString("query", "");
                    askAndSpeak(q);
                    ok = true;
                } else if (!name.isEmpty()) {
                    if (!CompanionService.awaitSdkReady("payload_action")) {
                        ok = false;
                        detail = MotionPolicy.SDK_OFFLINE;
                    } else {
                        MiniChannel.Result r = channel.action(name);
                        ok = r.ok;
                        if (r.dropped) {
                            detail = CompanionService.onSdkDrop(false, "payload_action_drop");
                        } else {
                            detail = r.ok ? ("action " + name)
                                    : MotionPolicy.actionFailure(r.timedOut, r.code);
                        }
                    }
                }
            } else if ("sync_config".equals(type)) {
                JSONObject rc = loadConfigDetailed();
                ok = rc.optBoolean("ok", false);
                detail = ok ? ("config synced allowChargingMotion=" + rc.optBoolean("allowChargingMotion", false))
                        : ("配置刷新失败：" + rc.optString("error", ""));
            }
            if (!ok && detail == null) {
                detail = "unsupported: " + type;
            }
        } catch (Exception e) {
            detail = MotionPolicy.isUnsafeRawText(e.getMessage())
                    ? MotionPolicy.actionFailure(false, -1) : e.getMessage();
        }
        try {
            JSONObject ack = new JSONObject();
            ack.put("status", ok ? "succeeded" : "failed");
            if (!lease.isEmpty()) {
                ack.put("lease_token", lease);
            }
            if (ok) {
                JSONObject r = new JSONObject();
                r.put("detail", detail == null ? "ok" : detail);
                ack.put("result", r);
            } else {
                ack.put("error_message", detail == null ? "操作没成功" : detail.substring(0, Math.min(900, detail.length())));
            }
            call("POST", "/devices/" + sn() + "/commands/" + id + "/ack", ack);
            Log.i(TAG, "ack " + type + " " + (ok ? "ok" : "failed"));
        } catch (Exception e) {
            Log.w(TAG, "ack error: " + e.getMessage());
        }
    }

    private static String joinRuleList(Object v) {
        if (v == null || v == JSONObject.NULL) {
            return "";
        }
        if (v instanceof JSONArray) {
            JSONArray arr = (JSONArray) v;
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < arr.length(); i++) {
                String s = arr.optString(i, "").trim();
                if (!s.isEmpty()) {
                    if (sb.length() > 0) {
                        sb.append(',');
                    }
                    sb.append(s);
                }
            }
            return sb.toString();
        }
        return String.valueOf(v).trim();
    }

    private void loadConfig() {
        loadConfigDetailed();
    }

    /** Loads device config; on failure retains the previous allowChargingMotion value and returns an error. */
    private JSONObject loadConfigDetailed() {
        JSONObject result = new JSONObject();
        boolean loaded = false;
        try {
            JSONObject d = callTracked("GET", "/devices/" + sn() + "/config", null, 5000, 8000, -1L);
            JSONObject data = d.optJSONObject("data");
            if (data != null) {
                JSONObject cfg = data.optJSONObject("config");
                if (cfg != null) {
                    loaded = true;
                    JSONObject motionCfg = cfg.optJSONObject("motion");
                    boolean parsedAllow = MotionPolicy.parseAllowChargingMotion(
                            motionCfg != null, motionCfg != null && motionCfg.optBoolean("allow_charging", false));
                    allowChargingMotion = MotionPolicy.applyAllowChargingConfig(
                            allowChargingMotion, parsedAllow, true);
                    Config.setMotionAllowCharging(ctx, allowChargingMotion);
                    configUpdatedAt = System.currentTimeMillis();
                    lastConfigError = "";
                    Log.i(TAG, "motion cfg allow_charging=" + parsedAllow
                            + " effective=" + allowChargingMotion);
                    String w = cfg.optString("welcome_message", "");
                    if (!w.isEmpty()) {
                        welcome = w;
                    }
                    JSONArray list = cfg.optJSONArray("skills");
                    skills = list == null ? new JSONArray() : list;
                    Log.i(TAG, "skills loaded " + skills.length());
                    JSONObject voice = cfg.optJSONObject("voice");
                    if (voice != null) {
                        ttsEnabled = voice.optBoolean("tts_enabled", true);
                        ttsEngine = "qwen".equals(voice.optString("engine", "native")) ? "qwen" : "native";
                        String rvd = voice.optString("realtime_voice_default", "").trim();
                        if (!rvd.isEmpty()) {
                            realtimeVoiceDefault = rvd;
                        }
                    }
                    JSONObject asrCfg = cfg.optJSONObject("asr");
                    if (asrCfg != null) {
                        JSONArray ws = asrCfg.optJSONArray("wake_words");
                        if (ws != null && ws.length() > 0) {
                            String[] words = new String[ws.length()];
                            for (int i = 0; i < ws.length(); i++) {
                                words[i] = ws.optString(i, "").trim();
                            }
                            wakeWords = words;
                        }
                        int wm = asrCfg.optInt("window_ms", -1);
                        if (wm >= 3000 && wm <= 20000) {
                            asrWindowMs = wm;
                        }
                        asrEngine = "qwen".equals(asrCfg.optString("engine", "sdk")) ? "qwen" : "sdk";
                        int vr = asrCfg.optInt("vad_rms", -1);
                        if (vr >= 100 && vr <= 5000) {
                            vadRms = vr;
                        }
                        Log.i(TAG, "voice cfg wake=" + java.util.Arrays.toString(wakeWords)
                                + " window=" + asrWindowMs + " tts=" + ttsEnabled
                                + " asr_engine=" + asrEngine + " tts_engine=" + ttsEngine
                                + " vad=" + vadRms);
                    }
                    boolean newWake = asrCfg == null || asrCfg.optBoolean("wake_enabled", true);
                    StringBuilder tokenBuf = new StringBuilder();
                    JSONArray tk = asrCfg == null ? null : asrCfg.optJSONArray("wake_tokens");
                    if (tk != null) {
                        for (int i = 0; i < tk.length(); i++) {
                            String line = tk.optString(i, "").trim();
                            if (!line.isEmpty()) {
                                tokenBuf.append(line).append('\n');
                            }
                        }
                    }
                    boolean newEn = asrCfg != null && asrCfg.optBoolean("wake_en_enabled", false);
                    StringBuilder enBuf = new StringBuilder();
                    JSONArray et = asrCfg == null ? null : asrCfg.optJSONArray("wake_en_tokens");
                    if (et != null) {
                        for (int i = 0; i < et.length(); i++) {
                            String line = et.optString(i, "").trim();
                            if (!line.isEmpty()) {
                                enBuf.append(line).append('\n');
                            }
                        }
                    }
                    JSONArray ew = asrCfg == null ? null : asrCfg.optJSONArray("wake_en_words");
                    JSONObject audioCfg = cfg.optJSONObject("audio");
                    String newAec = audioCfg == null ? "hard" : audioCfg.optString("aec", "hard");
                    JSONObject idleCfg = cfg.optJSONObject("idle_chat");
                    boolean idleOn = idleCfg != null && idleCfg.optBoolean("enabled", false);
                    long silence = idleCfg == null ? 600000 : idleCfg.optLong("silenceMs", 600000);
                    String quietStart = idleCfg == null ? "22:00" : idleCfg.optString("quietStart", "22:00");
                    String quietEnd = idleCfg == null ? "08:00" : idleCfg.optString("quietEnd", "08:00");
                    JSONArray topics = idleCfg == null ? new JSONArray() : idleCfg.optJSONArray("topics");
                    applyCaps(newWake, tokenBuf.toString().trim(), newEn, enBuf.toString().trim(),
                            ew == null ? new JSONArray() : ew,
                            newAec, idleOn, silence, quietStart, quietEnd,
                            topics == null ? new JSONArray() : topics);
                    JSONArray emo = cfg.optJSONArray("emotions");
                    java.util.Map<String, String> nextEmotions = new java.util.HashMap<String, String>();
                    if (emo != null) {
                        for (int i = 0; i < emo.length(); i++) {
                            JSONObject one = emo.optJSONObject(i);
                            if (one == null) {
                                continue;
                            }
                            String en = one.optString("name", "").trim();
                            String eid = one.optString("expressionId", "").trim();
                            if (!en.isEmpty() && !eid.isEmpty()) {
                                nextEmotions.put(en, eid);
                            }
                        }
                    }
                    customEmotions = nextEmotions;
                    Log.i(TAG, "custom emotions " + nextEmotions.size());
                    JSONObject remoteCfg = cfg.optJSONObject("remote");
                    if (remoteCfg != null) {
                        String remoteToken = remoteCfg.optString("token", "").trim();
                        if (!remoteToken.isEmpty()) {
                            Config.setRemoteToken(ctx, remoteToken);
                        }
                    }
                    if (voice != null && voice.has("volume")) {
                        double v = voice.optDouble("volume", -1);
                        if (v >= 0 && v <= 100) {
                            try {
                                android.media.AudioManager am = (android.media.AudioManager)
                                        ctx.getSystemService(Context.AUDIO_SERVICE);
                                int max = am.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC);
                                int idx = (int) Math.round(v / 100.0 * max);
                                am.setStreamVolume(android.media.AudioManager.STREAM_MUSIC, idx, 0);
                                Log.i(TAG, "volume set " + v + " idx=" + idx + "/" + max);
                            } catch (Exception e) {
                                Log.w(TAG, "volume error: " + e.getMessage());
                            }
                        }
                    }
                    if (cfg.has("call_whitelist")) {
                        Config.setCallWhitelist(ctx, joinRuleList(cfg.opt("call_whitelist")));
                    }
                    if (cfg.has("call_blacklist")) {
                        Config.setCallBlacklist(ctx, joinRuleList(cfg.opt("call_blacklist")));
                    }
                    if (cfg.has("call_fallback_url")) {
                        Config.setCallFallbackUrl(ctx, cfg.optString("call_fallback_url", ""));
                    }
                    JSONObject callCfg = cfg.optJSONObject("call");
                    if (callCfg != null) {
                        if (callCfg.has("whitelist")) {
                            Config.setCallWhitelist(ctx, joinRuleList(callCfg.opt("whitelist")));
                        }
                        if (callCfg.has("blacklist")) {
                            Config.setCallBlacklist(ctx, joinRuleList(callCfg.opt("blacklist")));
                        }
                        if (callCfg.has("fallback_url")) {
                            Config.setCallFallbackUrl(ctx, callCfg.optString("fallback_url", ""));
                        }
                        JSONObject emergencyCfg = callCfg.optJSONObject("emergency");
                        if (emergencyCfg != null) {
                            Config.setEmergencyConfig(ctx, emergencyCfg);
                        }
                        JSONObject mediaCfg = callCfg.optJSONObject("media");
                        if (mediaCfg != null) {
                            Config.setMediaConfig(ctx, mediaCfg);
                        }
                        Object cts = callCfg.opt("contacts");
                        if (cts instanceof JSONObject) {
                            JSONObject map = (JSONObject) cts;
                            java.util.Iterator<String> it = map.keys();
                            while (it.hasNext()) {
                                String nm = it.next();
                                String num = map.optString(nm, "");
                                if (!nm.trim().isEmpty() && !num.trim().isEmpty()) {
                                    Config.putContact(ctx, nm.trim(), num.trim());
                                }
                            }
                        } else if (cts instanceof JSONArray) {
                            JSONArray arr = (JSONArray) cts;
                            for (int i = 0; i < arr.length(); i++) {
                                JSONObject one = arr.optJSONObject(i);
                                if (one == null) {
                                    continue;
                                }
                                String nm = one.optString("name", "").trim();
                                String num = one.optString("number", one.optString("phone", "")).trim();
                                if (!nm.isEmpty() && !num.isEmpty()) {
                                    Config.putContact(ctx, nm, num);
                                }
                            }
                        }
                    }
                }
            }
            if (!loaded) {
                throw new IllegalStateException("config missing");
            }
            result.put("ok", true);
            result.put("allowChargingMotion", allowChargingMotion);
            result.put("updatedAt", configUpdatedAt);
        } catch (Exception e) {
            Log.w(TAG, "config error: " + e.getMessage());
            lastConfigError = String.valueOf(e.getMessage());
            allowChargingMotion = MotionPolicy.applyAllowChargingConfig(
                    allowChargingMotion, false, false);
            try {
                result.put("ok", false);
                result.put("error", lastConfigError);
                result.put("allowChargingMotion", allowChargingMotion);
                result.put("updatedAt", configUpdatedAt);
            } catch (Exception ignored) {
            }
        }
        return result;
    }

    public static JSONObject reloadConfig() {
        CloudAgent a = instance;
        JSONObject o = new JSONObject();
        if (a == null) {
            try {
                o.put("ok", false);
                o.put("error", "agent_off");
                o.put("allowChargingMotion", false);
                o.put("updatedAt", 0);
            } catch (Exception ignored) {
            }
            return o;
        }
        return a.loadConfigDetailed();
    }

    private synchronized void ensureSession() throws Exception {
        ensureSession(-1L);
    }

    private synchronized void ensureSession(long gen) throws Exception {
        if (sessionToken != null) {
            return;
        }
        JSONObject body = new JSONObject();
        body.put("auth_mode", "anonymous");
        JSONObject d = callTracked("POST", "/devices/" + sn() + "/sessions/activate",
                body, 5000, 10000, gen);
        sessionToken = d.getJSONObject("data").optString("session_token", null);
        lastTurn.set(System.currentTimeMillis());
        Log.i(TAG, "session ok");
    }

    private String chat(String query) throws Exception {
        return chat(query, -1L);
    }

    private String chat(String query, long gen) throws Exception {
        ensureSession(gen);
        if (isChatCancelled(gen)) {
            throw new ChatCancelledException();
        }
        JSONObject body = new JSONObject();
        body.put("session_token", sessionToken);
        body.put("query", query);
        body.put("stream", false);
        JSONObject d = callTracked("POST", "/devices/" + sn() + "/chat", body, 5000,
                (int) ChatResiliencePolicy.CHAT_CALL_TIMEOUT_MS, gen);
        JSONObject data = d.optJSONObject("data");
        lastTurn.set(System.currentTimeMillis());
        String content = data == null ? "抱歉，这次没有生成回答。"
                : data.optString("content", "抱歉，这次没有生成回答。");
        postEvent(query);
        maybeHandoff(content);
        return content;
    }

    private String chatStream(String query) throws Exception {
        return chatStream(query, -1L);
    }

    private String chatStream(String query, long gen) throws Exception {
        final long tStart = System.currentTimeMillis();
        ensureSession(gen);
        if (isChatCancelled(gen)) {
            throw new ChatCancelledException();
        }
        HttpURLConnection c = (HttpURLConnection) new URL(base() + "/devices/" + sn() + "/chat").openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) Tls.apply((javax.net.ssl.HttpsURLConnection) c);
        c.setConnectTimeout(5000);
        c.setReadTimeout((int) ChatResiliencePolicy.FIRST_TOKEN_TIMEOUT_MS);
        c.setRequestMethod("POST");
        c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        c.setRequestProperty("Authorization", "Bearer " + Config.deviceKey(ctx));
        c.setRequestProperty("x-api-key", Config.deviceKey(ctx));
        c.setRequestProperty("Accept", "text/event-stream");
        c.setRequestProperty("Accept-Encoding", "identity");
        c.setDoOutput(true);
        if (gen >= 0) {
            activeChatConn = c;
        }
        final long t0 = System.currentTimeMillis();
        final long metricBase = chatStartedAt > 0 && System.currentTimeMillis() - chatStartedAt < 120000
                ? chatStartedAt : t0;
        final long[] firstDelta = {-1};
        final long[] firstSpeech = {-1};
        final int generation = ttsGeneration;
        final java.util.concurrent.LinkedBlockingQueue<String> queue = new java.util.concurrent.LinkedBlockingQueue<>();
        final String endToken = "\u0000END";
        Thread speaker = null;
        BufferedReader reader = null;
        try {
            JSONObject body = new JSONObject();
            body.put("session_token", sessionToken);
            body.put("query", query);
            body.put("stream", true);
            OutputStream out = c.getOutputStream();
            out.write(body.toString().getBytes(StandardCharsets.UTF_8));
            out.close();
            if (isChatCancelled(gen)) {
                throw new ChatCancelledException();
            }
            int code = c.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new Exception("stream http " + code);
            }
            ttsAbort = false;
            speaker = new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        int sentenceIndex = 0;
                        replyGestureTurn.reset();
                        while (true) {
                            String sentence = queue.take();
                            if (endToken.equals(sentence)) {
                                break;
                            }
                            if (sentence.isEmpty()) {
                                continue;
                            }
                            if (generation != ttsGeneration || ttsAbort) {
                                Log.i(TAG, "tts aborted by barge-in");
                                break;
                            }
                            if (firstSpeech[0] < 0) {
                                firstSpeech[0] = System.currentTimeMillis() - metricBase;
                                lastChatFirstSpeechMs = firstSpeech[0];
                                Log.i(TAG, "stream first_speech " + firstSpeech[0] + "ms");
                                VoiceEngine vv = voice;
                                if (vv != null) {
                                    vv.setSpeaking(true);
                                }
                            }
                            triggerReplyGesture(sentence, sentenceIndex, sentenceIndex == 0);
                            sentenceIndex++;
                            sayQueued(sentence);
                            if (!"qwen".equals(ttsEngine)) {
                                sleep(Math.min(6000L, Math.max(500L, sentence.length() * 200L)));
                            }
                        }
                    } catch (InterruptedException ignored) {
                    } catch (Exception e) {
                        Log.w(TAG, "speaker error: " + e.getMessage());
                    } finally {
                        VoiceEngine vv = voice;
                        if (vv != null) {
                            vv.setSpeaking(false);
                        }
                        lastTtsEndAt = System.currentTimeMillis();
                        echoGuard.noteTtsEnd(lastTtsEndAt);
                    }
                }
            }, "cloud-speak");
            speaker.setDaemon(true);
            speaker.start();
            StringBuilder full = new StringBuilder();
            StringBuilder pending = new StringBuilder();
            String lastEvent = "";
            reader = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8));
            String line;
            while ((line = reader.readLine()) != null) {
                long elapsed = System.currentTimeMillis() - tStart;
                if (isChatCancelled(gen)) {
                    throw new ChatCancelledException();
                }
                if (ChatResiliencePolicy.isStreamTimedOut(elapsed, firstDelta[0] >= 0)) {
                    throw new java.net.SocketTimeoutException(firstDelta[0] < 0
                            ? "chat first token timeout " + elapsed + "ms"
                            : "chat total timeout " + elapsed + "ms");
                }
                if (line.startsWith("event:")) {
                    lastEvent = line.substring(6).trim();
                    continue;
                }
                if (!line.startsWith("data:")) {
                    continue;
                }
                if ("done".equals(lastEvent)) {
                    break;
                }
                if (!"delta".equals(lastEvent)) {
                    continue;
                }
                String payload = line.substring(5).trim();
                if (payload.isEmpty()) {
                    continue;
                }
                String text;
                try {
                    text = new JSONObject(payload).optString("text", "");
                } catch (Exception e) {
                    continue;
                }
                if (text.isEmpty()) {
                    continue;
                }
                if (firstDelta[0] < 0) {
                    firstDelta[0] = System.currentTimeMillis() - metricBase;
                    lastChatFirstDeltaMs = firstDelta[0];
                    lastChatTtftMs = firstDelta[0];
                    Log.i(TAG, "stream first_delta " + firstDelta[0] + "ms");
                }
                full.append(text);
                pending.append(text);
                int cut;
                while ((cut = nextCut(pending)) >= 0) {
                    String sentence = pending.substring(0, cut + 1).trim();
                    pending.delete(0, cut + 1);
                    if (!sentence.isEmpty()) {
                        queue.offer(sentence);
                    }
                }
            }
            String tail = pending.toString().trim();
            if (!tail.isEmpty()) {
                queue.offer(tail);
            }
            queue.offer(endToken);
            if (speaker != null) {
                speaker.join(180000L);
            }
            if (isChatCancelled(gen)) {
                return "";
            }
            lastTurn.set(System.currentTimeMillis());
            String content = full.toString().trim();
            if (content.isEmpty()) {
                content = "抱歉，这次没有生成回答。";
                say(content);
            } else {
                cacheOfflineAnswer(query, content);
            }
            Log.i(TAG, "stream done first_delta=" + firstDelta[0] + "ms first_speech=" + firstSpeech[0]
                    + "ms total=" + (System.currentTimeMillis() - t0) + "ms chars=" + content.length());
            return content;
        } finally {
            queue.offer(endToken);
            if (reader != null) {
                try {
                    reader.close();
                } catch (Throwable ignored) {
                }
            }
            if (activeChatConn == c) {
                activeChatConn = null;
            }
            try {
                c.disconnect();
            } catch (Throwable ignored) {
            }
        }
    }

    private static int nextCut(CharSequence s) {
        int len = s.length();
        for (int i = 0; i < len; i++) {
            char ch = s.charAt(i);
            if (ch == '。' || ch == '！' || ch == '？' || ch == '!' || ch == '?' || ch == '；' || ch == ';' || ch == '\n') {
                if (i >= 4) {
                    return i;
                }
            }
            if ((ch == '，' || ch == ',' || ch == '、') && i >= 18) {
                return i;
            }
        }
        if (len >= 60) {
            return 59;
        }
        return -1;
    }

    private boolean tryWukongTurn(String query) {
        if (!Config.wukongChatEnabled(ctx)) {
            return false;
        }
        String key = Config.wukongKey(ctx);
        String base = Config.wukongBase(ctx);
        if (key.isEmpty() || base.isEmpty()) {
            return false;
        }
        while (base.endsWith("/")) {
            base = base.substring(0, base.length() - 1);
        }
        HttpURLConnection c = null;
        try {
            URL url = new URL(base + "/devices/" + Config.wukongDevice(ctx) + "/turns");
            c = (HttpURLConnection) url.openConnection();
            c.setConnectTimeout(5000);
            c.setReadTimeout((int) ChatResiliencePolicy.CHAT_CALL_TIMEOUT_MS);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            c.setRequestProperty("Authorization", "Bearer " + key);
            c.setRequestProperty("Accept-Encoding", "identity");
            JSONObject body = new JSONObject();
            body.put("text", query);
            body.put("speak", true);
            OutputStream os = c.getOutputStream();
            os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            os.close();
            int code = c.getResponseCode();
            InputStream in = code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream();
            StringBuilder sb = new StringBuilder();
            if (in != null) {
                BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
                String line;
                while ((line = reader.readLine()) != null) {
                    sb.append(line);
                }
                reader.close();
            }
            if (code < 200 || code >= 300) {
                Log.w(TAG, "wukong turn http " + code + " " + sb);
                return false;
            }
            JSONObject resp = new JSONObject(sb.toString());
            String reply = resp.optString("reply", "");
            boolean spoken = resp.optBoolean("spoken", false);
            Log.i(TAG, "wukong turn spoken=" + spoken + " reply=" + reply.length()
                    + " chars model=" + resp.optString("model"));
            if (!reply.isEmpty() && !spoken) {
                say(reply);
            }
            return true;
        } catch (Exception e) {
            Log.w(TAG, "wukong turn failed: " + e.getMessage());
            return false;
        } finally {
            if (c != null) {
                c.disconnect();
            }
        }
    }

    private String askAndSpeak(String query) {
        return askAndSpeak(query, -1L);
    }

    private String askAndSpeak(String query, long gen) {
        if (isChatCancelled(gen)) {
            return "";
        }
        try {
            if (tryWukongTurn(query)) {
                return "";
            }
        } catch (Throwable ignored) {
        }
        Exception lastErr = null;
        for (int attempt = 0; attempt < 2; attempt++) {
            if (isChatCancelled(gen)) {
                return "";
            }
            try {
                if (attempt == 0) {
                    String content = chatStream(query, gen);
                    if (isChatCancelled(gen)) {
                        return "";
                    }
                    if (content == null || content.trim().isEmpty()) {
                        content = "抱歉，这次没有生成回答。";
                    }
                    postEvent(query);
                    maybeHandoff(content);
                    followUpUntil = System.currentTimeMillis() + 30000;
                    if (gen >= 0) {
                        lastChatError = "";
                    }
                    return content;
                }
                String answer = chat(query, gen);
                if (isChatCancelled(gen)) {
                    return "";
                }
                long nowSpeak = System.currentTimeMillis();
                if (chatStartedAt > 0) {
                    if (lastChatTtftMs < 0) {
                        lastChatTtftMs = nowSpeak - chatStartedAt;
                    }
                    if (lastChatFirstSpeechMs < 0) {
                        lastChatFirstSpeechMs = nowSpeak - chatStartedAt;
                    }
                }
                say(answer);
                postEvent(query);
                maybeHandoff(answer);
                followUpUntil = System.currentTimeMillis() + 30000;
                if (gen >= 0) {
                    lastChatError = "";
                }
                return answer;
            } catch (Exception e) {
                if (e instanceof ChatCancelledException || isChatCancelled(gen)) {
                    Log.i(TAG, "chat turn canceled");
                    return "";
                }
                lastErr = e;
                String message = String.valueOf(e.getMessage());
                Log.w(TAG, "chat attempt " + attempt + " failed: " + message);
                if (isAuthFailure(message)) {
                    invalidateSession();
                }
                if (attempt == 0) {
                    ttsGeneration++;
                    ttsAbort = true;
                    stopPlayback();
                    sleep(250);
                }
            }
        }
        if (isChatCancelled(gen)) {
            return "";
        }
        String err = lastErr == null ? "unknown" : String.valueOf(lastErr.getMessage());
        if (gen >= 0) {
            lastChatError = err.length() > 200 ? err.substring(0, 200) : err;
        }
        Log.w(TAG, "chat failed after retry: " + err);
        String prompt = ChatResiliencePolicy.SLOW_NETWORK_PROMPT;
        try {
            if (!CompanionService.isPrivacy() && !outputMuted) {
                say(prompt);
            } else {
                caption(prompt);
            }
        } catch (Exception e) {
            Log.w(TAG, "chat failure prompt error: " + e.getMessage());
            caption(prompt);
        }
        followUpUntil = System.currentTimeMillis() + ChatResiliencePolicy.FOLLOWUP_AFTER_FAIL_MS;
        return "";
    }

    private static final String CACHE_PREF = "cloud_offline_cache";
    private static final String CACHE_KEY = "qas";

    private static String cacheKey(String query) {
        return query == null ? "" : query.replaceAll("[\\s，。！？、,.!?；;：:]+", "");
    }

    private void cacheOfflineAnswer(String query, String answer) {
        String key = cacheKey(query);
        if (key.isEmpty() || answer == null || answer.isEmpty()) {
            return;
        }
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(CACHE_PREF, Context.MODE_PRIVATE);
            JSONArray qas;
            try {
                qas = new JSONArray(prefs.getString(CACHE_KEY, "[]"));
            } catch (Exception e) {
                qas = new JSONArray();
            }
            JSONArray next = new JSONArray();
            for (int i = 0; i < qas.length(); i++) {
                JSONObject item = qas.optJSONObject(i);
                if (item != null && !key.equals(item.optString("k"))) {
                    next.put(item);
                }
            }
            JSONObject entry = new JSONObject();
            entry.put("k", key);
            entry.put("a", answer);
            next.put(entry);
            while (next.length() > 20) {
                next.remove(0);
            }
            prefs.edit().putString(CACHE_KEY, next.toString()).apply();
        } catch (Exception e) {
            Log.w(TAG, "offline cache save failed: " + e.getMessage());
        }
    }

    private String lookupOfflineAnswer(String query) {
        String key = cacheKey(query);
        if (key.isEmpty()) {
            return null;
        }
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(CACHE_PREF, Context.MODE_PRIVATE);
            JSONArray qas = new JSONArray(prefs.getString(CACHE_KEY, "[]"));
            for (int i = qas.length() - 1; i >= 0; i--) {
                JSONObject item = qas.optJSONObject(i);
                if (item != null && key.equals(item.optString("k"))) {
                    return item.optString("a", null);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "offline cache read failed: " + e.getMessage());
        }
        return null;
    }

    private void speakOfflineFallback(String query) {
        String cached = lookupOfflineAnswer(query);
        String text = cached != null && !cached.isEmpty()
                ? "网络暂时不可用，我先把之前查到的最新答复再给您说一遍：" + cached
                : "网络暂时不可用，请稍后再试。如需帮助，请直接联系服务站工作人员。";
        try {
            sayQueued(text);
        } catch (Exception ignored) {
        }
        Log.i(TAG, cached != null ? "offline cache hit" : "offline fallback spoken");
    }

    private void postEvent(String query) {
        try {
            JSONObject payload = new JSONObject();
            String q = query == null ? "" : query;
            payload.put("query", q.substring(0, Math.min(200, q.length())));
            JSONObject body = new JSONObject();
            body.put("event_type", "voice_turn");
            body.put("payload", payload);
            call("POST", "/devices/" + sn() + "/events", body);
        } catch (Exception e) {
            Log.w(TAG, "event error: " + e.getMessage());
        }
    }


    private boolean bindCode(String code) {
        if (code == null || code.isEmpty()) {
            return false;
        }
        try {
            JSONObject body = new JSONObject();
            body.put("code", code);
            body.put("auth_mode", "pair_code");
            JSONObject d = call("POST", "/devices/" + sn() + "/sessions/activate", body);
            JSONObject data = d.optJSONObject("data");
            sessionToken = data == null ? null : data.optString("session_token", null);
            String memberId = data == null ? "" : data.optString("member_id", "");
            lastTurn.set(System.currentTimeMillis());
            Log.i(TAG, "bound member " + (memberId.isEmpty() ? "?" : memberId));
            return sessionToken != null;
        } catch (Exception e) {
            Log.w(TAG, "bind error: " + e.getMessage());
            return false;
        }
    }

    private static String extractCode(String text) {
        if (text == null) {
            return null;
        }
        StringBuilder sb = new StringBuilder();
        for (char c : text.toCharArray()) {
            char out = c;
            if (c == '零' || c == '〇') out = '0';
            else if (c == '一') out = '1';
            else if (c == '二' || c == '两') out = '2';
            else if (c == '三') out = '3';
            else if (c == '四') out = '4';
            else if (c == '五') out = '5';
            else if (c == '六') out = '6';
            else if (c == '七') out = '7';
            else if (c == '八') out = '8';
            else if (c == '九') out = '9';
            sb.append(out);
        }
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("\\d{6}").matcher(sb.toString());
        return m.find() ? m.group() : null;
    }

    private String runSkill(String query) {
        JSONArray arr = skills;
        if (query == null || arr.length() == 0) {
            return null;
        }
        for (int i = 0; i < arr.length(); i++) {
            JSONObject skill = arr.optJSONObject(i);
            if (skill == null || !matchesTriggers(skill, query)) {
                continue;
            }
            String type = skill.optString("type", "action");
            try {
                if ("action".equals(type)) {
                    String name = skill.optString("action", "");
                    if (name.isEmpty()) {
                        continue;
                    }
                    String block = CompanionService.actionBlockReason();
                    if (block != null) {
                        return block;
                    }
                    if (!CompanionService.awaitSdkReady("skill_action")) {
                        return MotionPolicy.SDK_OFFLINE;
                    }
                    MiniChannel.Result r = channel.action(name);
                    if (r.ok) {
                        return "action: " + name;
                    }
                    if (r.dropped) {
                        return CompanionService.onSdkDrop(false, "skill_action_drop");
                    }
                    Log.i(TAG, "skill action " + name + " code=" + r.code + " timedOut=" + r.timedOut);
                    return MotionPolicy.actionFailure(r.timedOut, r.code);
                }
                if ("handoff".equals(type)) {
                    String sayText = skill.optString("say", "");
                    if (!sayText.isEmpty()) {
                        say(sayText);
                    }
                    boolean created = createHandoff(skill.optString("reason", "skill_handoff"),
                            sayText.isEmpty() ? query : sayText);
                    return created ? "handoff" : "handoff failed";
                }
                if ("http".equals(type)) {
                    String url = skill.optString("url", "");
                    if (url.isEmpty()) {
                        continue;
                    }
                    byte[] raw = httpRequest(url, skill.optString("method", "GET"), skill.optString("body", ""));
                    JSONObject json = new JSONObject(new String(raw, StandardCharsets.UTF_8));
                    String text = "";
                    String field = skill.optString("say_field", "");
                    if (!field.isEmpty()) {
                        text = jsonString(json, field);
                    }
                    int count = -1;
                    String countPath = skill.optString("count_path", "");
                    if (!countPath.isEmpty()) {
                        Object o = jsonPath(json, countPath);
                        if (o instanceof JSONArray) {
                            count = ((JSONArray) o).length();
                        }
                    }
                    String template = skill.optString("say_template", "");
                    if (!template.isEmpty()) {
                        text = template.replace("{count}", String.valueOf(Math.max(0, count)));
                    }
                    if (text.isEmpty()) {
                        text = skill.optString("say", "");
                    }
                    if (!text.isEmpty()) {
                        say(text);
                    }
                    return "http " + url + " count=" + count;
                }
            } catch (Exception e) {
                Log.w(TAG, "skill error: " + e.getMessage());
            }
        }
        return null;
    }

    private static boolean matchesTriggers(JSONObject skill, String query) {
        JSONArray triggers = skill.optJSONArray("trigger");
        if (triggers != null) {
            for (int i = 0; i < triggers.length(); i++) {
                String t = triggers.optString(i, "");
                if (!t.isEmpty() && query.contains(t)) {
                    return true;
                }
            }
            return false;
        }
        String single = skill.optString("trigger", "");
        return !single.isEmpty() && query.contains(single);
    }

    private Object jsonPath(JSONObject root, String path) {
        Object current = root;
        for (String part : path.split("\\.")) {
            if (current instanceof JSONObject) {
                current = ((JSONObject) current).opt(part);
            } else if (current instanceof JSONArray) {
                try {
                    current = ((JSONArray) current).opt(Integer.parseInt(part));
                } catch (Exception e) {
                    return null;
                }
            } else {
                return null;
            }
        }
        return current;
    }

    private String jsonString(JSONObject root, String path) {
        Object value = jsonPath(root, path);
        if (value instanceof String) {
            return (String) value;
        }
        return value == null ? "" : String.valueOf(value);
    }

    private byte[] httpRequest(String url, String method, String body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) Tls.apply((javax.net.ssl.HttpsURLConnection) c);
        c.setConnectTimeout(5000);
        c.setReadTimeout(30000);
        c.setRequestMethod(method == null || method.isEmpty() ? "GET" : method);
        if (body != null && !body.isEmpty()) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            OutputStream out = c.getOutputStream();
            out.write(body.getBytes(StandardCharsets.UTF_8));
            out.close();
        }
        int code = c.getResponseCode();
        if (code < 200 || code >= 300) {
            throw new IllegalStateException("HTTP " + code + " " + url);
        }
        InputStream in = c.getInputStream();
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        int n;
        while ((n = in.read(chunk)) > 0) {
            buf.write(chunk, 0, n);
        }
        in.close();
        return buf.toByteArray();
    }

    private boolean createHandoff(String reason, String description) {
        try {
            ensureSession();
            JSONObject body = new JSONObject();
            body.put("session_token", sessionToken);
            body.put("reason", reason);
            body.put("description", description == null ? ""
                    : description.substring(0, Math.min(300, description.length())));
            call("POST", "/devices/" + sn() + "/handoffs", body);
            Log.i(TAG, "handoff created");
            return true;
        } catch (Exception e) {
            Log.w(TAG, "handoff error: " + e.getMessage());
            return false;
        }
    }

    private static String speechText(String text) {
        if (text == null) {
            return "";
        }
        String t = text.replaceAll("[【\\[]\\s*资料\\s*\\d+\\s*[】\\]]", "");
        t = t.replaceAll("（\\s*资料\\s*\\d+\\s*）", "");
        t = t.replaceAll("\\[(\\d+)\\]", "");
        t = t.replaceAll("资料\\s*\\d+", "资料");
        t = t.replace("**", "").replace("##", "").replace("`", "");
        t = t.replaceAll("[ \\t]+", " ").replaceAll("\\n{2,}", "\n");
        return t.trim();
    }

    private boolean say(String text) throws Exception {
        return say(text, false);
    }

    private boolean say(String text, boolean force) throws Exception {
        String spoken = WakeGuard.neutralizeWakeWords(speechText(text),
                java.util.Arrays.asList(wakeWords));
        if (spoken.isEmpty()) {
            return false;
        }
        if (CompanionService.isPrivacy() || (outputMuted && !force)) {
            Log.i(TAG, "say suppressed: silenced");
            return false;
        }
        if (realtimeActive && !force) {
            Log.i(TAG, "say suppressed: realtime active");
            return false;
        }
        if (realtimeActive && force) {
            realtimeMuteUntil = Math.max(realtimeMuteUntil,
                    System.currentTimeMillis() + Math.min(8000, 1500 + spoken.length() * 260));
        }
        ttsAbort = false;
        if (!ttsEnabled) {
            lastAnswer = spoken;
            lastAnswerAt = System.currentTimeMillis();
            Log.i(TAG, "tts disabled, skip speak");
            return false;
        }
        if (!force) {
            replyGestureTurn.reset();
            triggerReplyGesture(spoken, 0, true);
        }
        VoiceEngine vv = voice;
        if (vv != null) {
            vv.setSpeaking(true);
        }
        boolean spoke = false;
        try {
        synchronized (sayLock) {
            lastAnswer = spoken;
            lastAnswerAt = System.currentTimeMillis();
            echoGuard.addSpeech(spoken, lastAnswerAt);
            caption("云班长：" + spoken);
            if ("qwen".equals(ttsEngine)) {
                try {
                    if (qwenSpeak(spoken)) {
                        lastAnswer = spoken;
                        lastAnswerAt = System.currentTimeMillis();
                        spoke = true;
                        return true;
                    }
                    Log.w(TAG, "qwen tts failed, fallback local tts");
                    try {
                        LocalTts lt = LocalTts.get(ctx);
                        if (lt != null && lt.speak(spoken, 0)) {
                            lastAnswer = spoken;
                            lastAnswerAt = System.currentTimeMillis();
                            spoke = true;
                            return true;
                        }
                        Log.w(TAG, "local tts unavailable for speech");
                    } catch (Throwable te) {
                        Log.w(TAG, "local tts error: " + te.getMessage());
                    }
                } catch (Exception e) {
                    Log.w(TAG, "qwen tts error: " + e.getMessage());
                }
            }
            Log.w(TAG, "native tts disabled (AIControl banned)");
        }
        } finally {
            if (vv != null) {
                vv.setSpeaking(false);
            }
            lastTtsEndAt = System.currentTimeMillis();
            echoGuard.noteTtsEnd(lastTtsEndAt);
        }
        return spoke;
    }

    private void sayQueued(String text) throws Exception {
        String spoken = WakeGuard.neutralizeWakeWords(speechText(text),
                java.util.Arrays.asList(wakeWords));
        if (spoken.isEmpty()) {
            return;
        }
        if (CompanionService.isPrivacy() || outputMuted) {
            Log.i(TAG, "sayQueued suppressed: silenced");
            return;
        }
        if (realtimeActive) {
            Log.i(TAG, "sayQueued suppressed: realtime active");
            return;
        }
        ttsAbort = false;
        if (!ttsEnabled) {
            lastAnswer = spoken;
            lastAnswerAt = System.currentTimeMillis();
            Log.i(TAG, "tts disabled, skip speak");
            return;
        }
        synchronized (sayLock) {
            lastAnswer = spoken;
            lastAnswerAt = System.currentTimeMillis();
            echoGuard.addSpeech(spoken, lastAnswerAt);
            caption("云班长：" + spoken);
            if ("qwen".equals(ttsEngine)) {
                try {
                    if (qwenSpeak(spoken)) {
                        lastAnswer = spoken;
                        lastAnswerAt = System.currentTimeMillis();
                        return;
                    }
                    Log.w(TAG, "qwen tts failed, fallback local tts");
                    try {
                        LocalTts lt = LocalTts.get(ctx);
                        if (lt != null && lt.speak(spoken, 0)) {
                            lastAnswer = spoken;
                            lastAnswerAt = System.currentTimeMillis();
                            return;
                        }
                        Log.w(TAG, "local tts unavailable for speech");
                    } catch (Throwable te) {
                        Log.w(TAG, "local tts error: " + te.getMessage());
                    }
                } catch (Exception e) {
                    Log.w(TAG, "qwen tts error: " + e.getMessage());
                }
            }
            Log.w(TAG, "native tts disabled (AIControl banned)");
        }
    }

    private void voiceLoop() {
        loadConfig();
        while (running.get()) {
            try {
                if (voice != null) {
                    sleep(2000);
                    continue;
                }
                if ("qwen".equals(asrEngine)) {
                    startVoiceEngine();
                    sleep(1500);
                    continue;
                }
                if (debugListening) {
                    sleep(500);
                    continue;
                }
                int battery = batteryLevel();
                if (BatteryPolicy.shouldPauseVoice(battery, CompanionService.chargingNow())) {
                    if (!lowBatteryWarned) {
                        lowBatteryWarned = true;
                        Log.w(TAG, "low battery: voice paused");
                    }
                    sleep(5000);
                    continue;
                }
                lowBatteryWarned = false;
                if ("qwen".equals(asrEngine)) {
                    qwenVoiceIteration();
                    continue;
                }
                Log.w(TAG, "sdk asr disabled (AIControl banned)");
                sleep(2000);
            } catch (Exception e) {
                Log.w(TAG, "voice error: " + e.getMessage());
                sleep(1500);
            }
        }
    }

    private void handleRecognized(String text) throws Exception {
        if (realtimeActive) {
            return;
        }
        if (EmergencyManager.isCountdown() && text != null) {
            String ct = text.trim();
            for (String w : wakeWords) {
                if (w != null && !w.isEmpty() && ct.startsWith(w)) {
                    ct = ct.substring(w.length()).replaceAll("^[\\s，。！？,.!?]+", "");
                }
            }
            if (EmergencyPolicy.isCancelCommand(ct) || EmergencyPolicy.isCancelCommand(text)) {
                lastInteractionAt = System.currentTimeMillis();
                Log.i(TAG, "emergency cancel by voice: " + text);
                EmergencyManager.cancel("voice_cancel");
                followUpUntil = System.currentTimeMillis() + 30000;
                return;
            }
        }
        long gateNow = System.currentTimeMillis();
        if (gateNow > followUpUntil && gateNow > wakeTestUntil) {
            Log.i(TAG, "asr ignored: no wake window");
            return;
        }
        if (isEcho(text)) {
            Log.i(TAG, "asr echo ignored");
            return;
        }
        if (ChatResiliencePolicy.isAmbientFiller(text)) {
            Log.i(TAG, "ambient filler ignored: " + text);
            return;
        }
        lastInteractionAt = System.currentTimeMillis();
        long wt = System.currentTimeMillis();
        if (wt < wakeTestUntil) {
            boolean hasWake = false;
            for (String w : wakeWords) {
                if (w != null && !w.isEmpty() && text.contains(w)) {
                    hasWake = true;
                    break;
                }
            }
            if (!hasWake) {
                Log.i(TAG, "wake test: ignored " + text);
                return;
            }
        }
        String query = text;
        int wake = -1;
        String matched = "";
        for (String word : wakeWords) {
            if (word == null || word.isEmpty()) {
                continue;
            }
            int idx = text.indexOf(word);
            if (idx >= 0 && (wake < 0 || idx < wake || (idx == wake && word.length() > matched.length()))) {
                wake = idx;
                matched = word;
            }
        }
        long now = System.currentTimeMillis();
        boolean followUp = now < followUpUntil;
        if (wake >= 0) {
            query = text.substring(wake + matched.length()).trim();
            query = query.replaceAll("^[ ，,。.！!？?、：:]+", "");
        } else if (followUp) {
            query = text.trim();
        } else {
            return;
        }
        if (wake >= 0 && WakeEchoPolicy.isWakeVariant(text)) {
            followUpUntil = Math.max(followUpUntil, now + 15000);
            Log.i(TAG, "wake variant ignored: " + text);
            return;
        }
        if (wake < 0 && WakeEchoPolicy.shouldIgnoreEcho(query, now,
                lastWakeAt, lastTtsEndAt, WakeEchoPolicy.WAKE_ECHO_TAIL_MS)) {
            followUpUntil = Math.max(followUpUntil, now + 15000);
            Log.i(TAG, "echo query ignored: " + text);
            return;
        }
        if (wake < 0) {
            if (now - lastTtsEndAt < 1500) {
                Log.i(TAG, "follow-up tail ignored: " + text);
                return;
            }
            String norm = query.replaceAll("[\\s，。！？、；：,.!?;:]+", "");
            if (norm.length() <= 2 && "好行嗯啊哦对是".contains(norm)) {
                Log.i(TAG, "filler ignored: " + text);
                return;
            }
            if (norm.contains("班长") && norm.length() <= 5) {
                followUpUntil = now + 15000;
                Log.i(TAG, "wake echo ignored: " + text);
                return;
            }
        }
        echoGuard.noteAcceptedInput(query, System.currentTimeMillis());
        if (ChatResiliencePolicy.isContextResetCommand(query)) {
            resetChatContextVoice("voice");
            caption("已重置对话");
            say("好的，我们重新开始。");
            followUpUntil = System.currentTimeMillis() + 30000;
            return;
        }
        if (query.length() < 2) {
            long last = lastWelcomeAt;
            if (now - last > 30000) {
                lastWelcomeAt = now;
                say(welcome);
            }
            // Keep the follow-up window open after the welcome speech finishes.
            followUpUntil = System.currentTimeMillis() + 30000;
            return;
        }
        if (tryPostureResetIntent(query)) {
            return;
        }
        if (tryEmergencyIntent(query)) {
            return;
        }
        if (tryCallIntent(query)) {
            return;
        }
        if (tryWifiProvisionIntent(query)) {
            return;
        }
        if (tryVisionIntent(query)) {
            return;
        }
        maybeSpeakLowBatteryHintBlocking();
        if (wake < 0 && now - lastTtsEndAt < 3000) {
            echoSuspectTurns++;
            if (echoSuspectTurns >= 3) {
                echoSuspectTurns = 0;
                followUpUntil = 0;
                caption("（连续自动应答已暂停，请喊“云班长”）");
                Log.i(TAG, "auto-turn guard tripped: " + query);
                return;
            }
        } else {
            echoSuspectTurns = 0;
        }
        followUpUntil = now + 8000;
        Log.i(TAG, "query: " + query);
        String code = extractCode(query);
        if (code != null) {
            boolean bound = bindCode(code);
            say(bound ? "绑定成功，我会记住你的偏好。"
                    : "服务码无效或已过期，请向服务站重新获取。");
            return;
        }
        if (query.contains("绑定") || query.contains("服务码")) {
            say("请说出服务站给你的 6 位服务码。");
            return;
        }
        if (query.contains("有哪些智能体") || query.equals("智能体列表") || query.contains("能找谁干活")) {
            listAgents();
            return;
        }
        if (query.equals("进度") || query.contains("任务怎么样") || query.contains("干得怎么样")) {
            reportAgentTasks();
            return;
        }
        if (query.contains("取消任务") || query.contains("停止任务")) {
            cancelAgentTasks();
            return;
        }
        if (tryDelegate(query)) {
            return;
        }
        if (query.contains("记住我") || query.contains("记住我的脸") || query.contains("录入我的脸") || query.contains("认识我一下")) {
            String faceName = extractFaceName(query);
            if (faceName == null || faceName.isEmpty()) {
                say("好，请说：记住我，我叫某某。");
            } else {
                registerFace(faceName);
            }
            return;
        }
        if (query.contains("忘记我") || query.contains("删除我的脸") || query.contains("忘掉我")) {
            String faceName = extractFaceName(query);
            if (faceName == null || faceName.isEmpty()) {
                say("要忘记谁？请说：忘记我的脸，我叫某某。");
            } else {
                forgetFace(faceName);
            }
            return;
        }
        if (query.contains("几个人") || query.contains("人脸检测")) {
            int n = channel.faceCount(8000);
            if (n < 0) {
                say("人脸检测失败。");
            } else {
                say(n == 0 ? "现在没有看到人。" : "现在看到" + n + "个人。");
            }
            return;
        }
        if (query.contains("开启陌生人提醒") || query.contains("开始陌生人")) {
            startStrangerWatch();
            say("陌生人提醒已开启。");
            return;
        }
        if (query.contains("关闭陌生人提醒") || query.contains("停止陌生人")) {
            stopStrangerWatch();
            say("陌生人提醒已关闭。");
            return;
        }
        if (query.contains("认识我吗") || query.contains("看看我是谁") || query.contains("这是谁")) {
            List<MiniChannel.FaceInfo> faces = channel.faceRecognise(8000);
            if (faces.isEmpty()) {
                say("我没有看清人脸。");
                return;
            }
            StringBuilder sb = new StringBuilder();
            int known = 0;
            for (MiniChannel.FaceInfo f : faces) {
                if (!isUnknownName(f.name)) {
                    if (known > 0) {
                        sb.append("、");
                    }
                    sb.append(f.name);
                    known++;
                }
            }
            say(known > 0 ? "我认识你，" + sb.toString() + "。" : "我不认识你，可能是陌生人。");
            return;
        }
        if (query.contains("熟人") || query.contains("认识谁")) {
            List<MiniChannel.FaceInfo> faces = channel.getRegisterFaces();
            if (faces.isEmpty()) {
                say("还没有录入熟人。");
                return;
            }
            StringBuilder sb = new StringBuilder("我认识：");
            int n = 0;
            for (MiniChannel.FaceInfo f : faces) {
                if (isUnknownName(f.name)) {
                    continue;
                }
                if (n > 0) {
                    sb.append("、");
                }
                sb.append(f.name);
                n++;
            }
            say(n == 0 ? "熟人库里还没有名字。" : sb.toString());
            return;
        }
        if (query.contains("手势")) {
            List<String> objs = channel.recogniseObjects(2, 8000);
            say(objs.isEmpty() ? "没有识别出手势。" : "识别到手势：" + joinNames(objs));
            return;
        }
        if (query.contains("水果")) {
            List<String> objs = channel.recogniseObjects(1, 8000);
            say(objs.isEmpty() ? "没有识别出水果。" : "识别到：" + joinNames(objs));
            return;
        }
        if (query.contains("什么花") || query.contains("识别花")) {
            List<String> objs = channel.recogniseObjects(3, 8000);
            say(objs.isEmpty() ? "没有识别出花。" : "识别到：" + joinNames(objs));
            return;
        }
        int moveDir = -1;
        String moveName = "";
        if (query.contains("前进") || query.contains("向前走")) {
            moveDir = SafetyMonitor.DIR_FORWARD;
            moveName = "前进";
        } else if (query.contains("后退") || query.contains("向后退")) {
            moveDir = SafetyMonitor.DIR_BACKWARD;
            moveName = "后退";
        } else if (query.contains("左转") || query.contains("向左转")) {
            moveDir = SafetyMonitor.DIR_LEFT;
            moveName = "左转";
        } else if (query.contains("右转") || query.contains("向右转")) {
            moveDir = SafetyMonitor.DIR_RIGHT;
            moveName = "右转";
        }
        if (moveDir > 0) {
            int step = 3;
            Matcher m = Pattern.compile("(\\d{1,2})\\s*步?").matcher(query);
            if (m.find()) {
                try {
                    step = Integer.parseInt(m.group(1));
                } catch (Exception ignored) {
                }
            }
            if (moveDir == SafetyMonitor.DIR_LEFT || moveDir == SafetyMonitor.DIR_RIGHT) {
                step = Math.max(1, Math.min(2, step));
            }
            String r = CompanionService.move(moveDir, step);
            boolean ok = "ok".equals(r);
            if (ok) {
                say("好的，" + moveName + step + "步。");
            } else {
                String msg = MotionPolicy.safeMoveFailure(r);
                caption(msg);
                sayForce(msg);
            }
            return;
        }
        if (query.contains("停止") && !query.contains("音乐") && !query.contains("看护")
                && !query.contains("提醒") && !query.contains("播放")) {
            try {
                channel.stopAction();
                say("好的，停下。");
            } catch (Exception e) {
                say("停止失败。");
            }
            return;
        }
        if (query.contains("开启避障") || query.contains("打开避障")) {
            Config.setSafetyAvoidanceEnabled(ctx, true);
            say("避障已开启。");
            return;
        }
        if (query.contains("关闭避障")) {
            Config.setSafetyAvoidanceEnabled(ctx, false);
            say("避障已关闭。");
            return;
        }
        if (query.contains("开启自动站起") || query.contains("打开自动站起")) {
            Config.setAutoStandEnabled(ctx, true);
            say("自动站起已开启。");
            return;
        }
        if (query.contains("关闭自动站起")) {
            Config.setAutoStandEnabled(ctx, false);
            say("自动站起已关闭。");
            return;
        }
        if (query.contains("拍张照") || query.equals("拍照") || query.contains("看看这是什么")) {
            VisionService.Result vr = CompanionService.capturePhoto();
            if (vr.error != null && !vr.error.isEmpty()) {
                say("拍照失败：" + vr.error);
            } else {
                say("拍好了，照片里检测到" + Math.max(0, vr.faces) + "个人。");
            }
            return;
        }
        if (query.contains("开启看护") || query.contains("开始看护")) {
            CompanionService.startWatch();
            say("看护已开启。");
            return;
        }
        if (query.contains("关闭看护") || query.contains("停止看护")) {
            CompanionService.stopWatch();
            say("看护已关闭。");
            return;
        }
        if (query.contains("停止音乐") || query.contains("别放音乐") || query.equals("停止播放")) {
            stopAllAudio("音乐已停止");
            say("好的，停止播放。");
            return;
        }
        if (query.equals("停止") || query.equals("停")) {
            stopAllAudio("已停止");
            return;
        }
        String musicQ = musicIntentQuery(query);
        if (musicQ != null) {
            String file = musicQ.isEmpty()
                    ? CompanionService.firstMusic() : CompanionService.resolveMusic(musicQ);
            if (file == null) {
                say("没有找到这首歌。");
                return;
            }
            String r = CompanionService.playMusic(file);
            String title = CompanionService.musicTitle(file);
            say("ok".equals(r) ? "好的，开始播放" + title + "。" : "播放失败：" + r);
            return;
        }
        ReminderParser.Result rem = ReminderParser.parse(query, now);
        if (rem.type != ReminderParser.NONE) {
            handleReminder(rem);
            return;
        }
        if (rem.error != null && !rem.error.isEmpty()) {
            say("请告诉我提醒的时间和内容，比如：五分钟后提醒我喝水。");
            return;
        }
        String skill = runSkill(query);
        if (skill != null) {
            Log.i(TAG, "skill done: " + skill);
            return;
        }
        startChatTurn(query);
    }

    private void handleReminder(ReminderParser.Result r) throws Exception {
        long now = System.currentTimeMillis();
        if (r.type == ReminderParser.ADD) {
            if (r.at <= now + 1000) {
                say("这个时间已经过了，请说一个将来的时间。");
                return;
            }
            long id = System.currentTimeMillis() * 1000L + (long) (Math.random() * 1000);
            Reminder rem = new Reminder(id, r.at, r.text, r.repeat);
            ReminderStore.put(ctx, rem);
            ReminderScheduler.schedule(ctx, rem);
            String when = describeDelay(r.at - now);
            String repeat = Reminder.REPEAT_DAILY.equals(r.repeat) ? "，每天重复"
                    : Reminder.REPEAT_WEEKDAYS.equals(r.repeat) ? "，工作日重复" : "";
            caption("提醒：" + when + " " + r.text);
            say("好的，" + when + "提醒你" + r.text + repeat);
            return;
        }
        if (r.type == ReminderParser.QUERY) {
            List<Reminder> all = ReminderStore.list(ctx);
            if (all.isEmpty()) {
                say("你还没有设置提醒。");
                return;
            }
            StringBuilder sb = new StringBuilder("你有" + all.size() + "个提醒：");
            SimpleDateFormat f = new SimpleDateFormat("M月d日 HH:mm", Locale.CHINA);
            for (int i = 0; i < all.size() && i < 3; i++) {
                if (i > 0) {
                    sb.append("；");
                }
                Reminder x = all.get(i);
                sb.append(f.format(new java.util.Date(x.at))).append(" ").append(x.text);
            }
            if (all.size() > 3) {
                sb.append("；等");
            }
            say(sb.toString());
            return;
        }
        if (r.type == ReminderParser.DELETE) {
            List<Reminder> all = ReminderStore.list(ctx);
            String m = r.match == null ? "" : r.match.trim();
            int removed = 0;
            for (Reminder x : all) {
                if (m.isEmpty() || x.text.contains(m)) {
                    ReminderStore.delete(ctx, x.id);
                    ReminderScheduler.cancel(ctx, x.id);
                    removed++;
                }
            }
            if (removed == 0) {
                say(m.isEmpty() ? "没有找到提醒。" : "没有找到包含" + m + "的提醒。");
            } else {
                say("已删除" + removed + "个提醒。");
            }
        }
    }

    private static String describeDelay(long ms) {
        long sec = Math.max(1, ms / 1000);
        if (sec < 60) {
            return sec + "秒后";
        }
        long min = sec / 60;
        if (min < 60) {
            return min + "分钟后";
        }
        long hour = min / 60;
        long remMin = min % 60;
        if (hour < 24) {
            return remMin > 0 ? hour + "小时" + remMin + "分钟后" : hour + "小时后";
        }
        long day = hour / 24;
        long remHour = hour % 24;
        return remHour > 0 ? day + "天" + remHour + "小时后" : day + "天后";
    }

    private static final class TaskWatch {
        final String id;
        final String agentName;
        final String prompt;
        int lastEvents;
        String lastStatus = "";
        volatile boolean cancelled;

        TaskWatch(String id, String agentName, String prompt) {
            this.id = id;
            this.agentName = agentName;
            this.prompt = prompt;
        }
    }

    private void saySafe(String text) {
        try {
            say(text);
        } catch (Exception e) {
            Log.w(TAG, "saySafe: " + e.getMessage());
        }
    }

    private JSONArray getAgentArray(boolean refresh) {
        long now = System.currentTimeMillis();
        if (!refresh && agentCache != null && now - agentCacheAt < 60000) {
            return agentCache;
        }
        try {
            JSONObject d = AgentHubClient.listAgents(ctx);
            JSONArray arr = d.optJSONArray("agents");
            if (arr != null) {
                agentCache = arr;
                agentCacheAt = now;
            }
            return arr;
        } catch (Exception e) {
            Log.w(TAG, "agent list failed: " + e.getMessage());
            return agentCache;
        }
    }

    private void listAgents() {
        JSONArray arr = getAgentArray(true);
        if (arr == null) {
            saySafe("智能体网关未连接，请检查 PC 网关和网络。");
            return;
        }
        if (arr.length() == 0) {
            saySafe("还没有配置智能体。");
            return;
        }
        StringBuilder sb = new StringBuilder("现在有" + arr.length() + "个智能体：");
        for (int i = 0; i < arr.length(); i++) {
            JSONObject a = arr.optJSONObject(i);
            if (a == null) {
                continue;
            }
            if (i > 0) {
                sb.append("；");
            }
            sb.append(a.optString("name", a.optString("id")));
            String desc = a.optString("description", "");
            if (!desc.isEmpty()) {
                sb.append("，").append(desc);
            }
        }
        saySafe(sb.toString());
    }

    private boolean tryDelegate(String query) {
        if (!(query.startsWith("让") || query.startsWith("交给")
                || query.startsWith("找") || query.startsWith("请"))) {
            return false;
        }
        JSONArray arr = getAgentArray(false);
        if (arr == null) {
            return false;
        }
        String[] verbs = {"让", "交给", "找", "请"};
        for (int i = 0; i < arr.length(); i++) {
            JSONObject a = arr.optJSONObject(i);
            if (a == null) {
                continue;
            }
            String id = a.optString("id");
            String name = a.optString("name", id);
            String[] keys = {id, name, name.replace(" ", "")};
            for (String verb : verbs) {
                if (!query.startsWith(verb)) {
                    continue;
                }
                String rest = query.substring(verb.length()).trim();
                for (String key : keys) {
                    if (key.isEmpty() || !rest.startsWith(key)) {
                        continue;
                    }
                    String prompt = rest.substring(key.length()).trim();
                    prompt = prompt.replaceAll("^(帮我|帮忙|去|来|给我|一下|，|,|\\s)+", "").trim();
                    if (prompt.isEmpty()) {
                        saySafe("要让" + name + "做什么？");
                        return true;
                    }
                    createAgentTask(id, name, prompt);
                    return true;
                }
            }
        }
        return false;
    }

    private void createAgentTask(final String agentId, final String agentName, final String prompt) {
        try {
            JSONObject d = AgentHubClient.createTask(ctx, agentId, prompt);
            final String id = d.optString("id", "");
            if (id.isEmpty()) {
                throw new IllegalStateException("no task id");
            }
            TaskWatch w = new TaskWatch(id, agentName, prompt);
            agentTasks.put(id, w);
            saySafe("已交给" + agentName + "，正在处理。");
            caption("智能体：" + agentName + " 已接单");
            thread("agent-watch", new Runnable() {
                @Override
                public void run() {
                    watchAgentTask(w);
                }
            });
        } catch (Exception e) {
            Log.w(TAG, "delegate failed: " + e.getMessage());
            saySafe("派发失败，智能体网关未连接或出错。");
        }
    }

    private void watchAgentTask(TaskWatch w) {
        int misses = 0;
        long start = System.currentTimeMillis();
        while (running.get() && !w.cancelled && !outputMuted
                && System.currentTimeMillis() - start < 30 * 60_000L) {
            try {
                JSONObject d = AgentHubClient.getTask(ctx, w.id);
                JSONObject t = d.optJSONObject("task");
                if (t == null) {
                    break;
                }
                JSONArray events = t.optJSONArray("events");
                int n = events == null ? 0 : events.length();
                if (n > w.lastEvents) {
                    JSONObject last = events.optJSONObject(n - 1);
                    if (last != null) {
                        caption("智能体：" + last.optString("message"));
                    }
                    w.lastEvents = n;
                }
                String status = t.optString("status");
                if (!status.equals(w.lastStatus)) {
                    w.lastStatus = status;
                    if ("needs_input".equals(status)) {
                        saySafe(w.agentName + "问你：" + t.optString("question", "需要你补充信息。"));
                    } else if ("done".equals(status)) {
                        String result = t.optString("result", "");
                        JSONArray arts = t.optJSONArray("artifacts");
                        int count = arts == null ? 0 : arts.length();
                        String speech = trimForSpeech(result);
                        saySafe(w.agentName + "完成了。" + speech
                                + (count > 0 ? " 生成了" + count + "个文件，可在控制台查看。" : ""));
                        caption(result.isEmpty() ? "任务完成" : result);
                        agentTasks.remove(w.id);
                        return;
                    } else if ("failed".equals(status)) {
                        saySafe(w.agentName + "失败了：" + t.optString("error", "未知错误"));
                        agentTasks.remove(w.id);
                        return;
                    } else if ("cancelled".equals(status)) {
                        saySafe(w.agentName + "任务已取消。");
                        agentTasks.remove(w.id);
                        return;
                    }
                }
                misses = 0;
            } catch (Exception e) {
                misses++;
                Log.w(TAG, "task poll failed: " + e.getMessage());
                if (misses >= 3) {
                    saySafe("智能体网关连接中断，任务停止跟踪。");
                    agentTasks.remove(w.id);
                    return;
                }
            }
            sleep(1500);
        }
    }

    private void reportAgentTasks() {
        if (agentTasks.isEmpty()) {
            saySafe("现在没有进行中的智能体任务。");
            return;
        }
        int count = 0;
        StringBuilder sb = new StringBuilder();
        for (TaskWatch w : agentTasks.values()) {
            if (count >= 3) {
                break;
            }
            try {
                JSONObject d = AgentHubClient.getTask(ctx, w.id);
                JSONObject t = d.optJSONObject("task");
                if (t == null) {
                    continue;
                }
                if (count > 0) {
                    sb.append("；");
                }
                sb.append(w.agentName).append("：").append(t.optString("status"));
                JSONArray events = t.optJSONArray("events");
                if (events != null && events.length() > 0) {
                    JSONObject last = events.optJSONObject(events.length() - 1);
                    if (last != null) {
                        sb.append("，").append(last.optString("message"));
                    }
                }
                count++;
            } catch (Exception ignored) {
            }
        }
        saySafe(count == 0 ? "任务状态暂时取不到。" : sb.toString());
    }

    private void cancelAgentTasks() {
        if (agentTasks.isEmpty()) {
            saySafe("现在没有可以取消的任务。");
            return;
        }
        int n = 0;
        for (String id : agentTasks.keySet()) {
            try {
                AgentHubClient.cancelTask(ctx, id);
                n++;
            } catch (Exception ignored) {
            }
        }
        saySafe("已发送取消，共" + n + "个任务。");
    }

    private static String extractFaceName(String query) {
        if (query == null) {
            return null;
        }
        String[] patterns = new String[]{
                "我叫([^\\s，。！？、；：,.!?;:]{1,12})",
                "名字叫([^\\s，。！？、；：,.!?;:]{1,12})",
                "叫我([^\\s，。！？、；：,.!?;:]{1,12})",
                "我是([^\\s，。！？、；：,.!?;:]{1,12})"
        };
        for (String p : patterns) {
            Matcher m = Pattern.compile(p).matcher(query);
            if (m.find()) {
                return m.group(1);
            }
        }
        return null;
    }

    private void registerFace(final String name) {
        thread("face-register", new Runnable() {
            @Override
            public void run() {
                try {
                    saySafe("好，我记住你了。请看我的眼睛，保持两秒。");
                    FaceStore.Result result = null;
                    for (int i = 0; i < 3; i++) {
                        result = FaceStore.register(ctx, name);
                        Log.i(TAG, "face register " + name + " try=" + i + " code=" + result.code);
                        if (result.code == 0 || result.code == 2 || result.code == 3 || result.code == 8) {
                            break;
                        }
                        sleep(700);
                        if (i == 1) {
                            saySafe("请正对镜头，不要晃。");
                        }
                    }
                    if (result != null && result.code == 0) {
                        caption("已记住：" + name);
                        saySafe("记住你了，" + name + "。");
                    } else if (result != null && result.code == 2) {
                        saySafe("这张脸已经录过了。");
                    } else {
                        saySafe("没有录上，" + (result == null ? "请再试一次。" : result.describe() + "。"));
                    }
                } catch (Throwable e) {
                    Log.w(TAG, "face register error: " + e);
                    saySafe("人脸录入失败，请稍后再试。");
                }
            }
        });
    }

    private void forgetFace(final String name) {
        thread("face-forget", new Runnable() {
            @Override
            public void run() {
                try {
                    List<MiniChannel.FaceInfo> faces = channel.getRegisterFaces();
                    for (MiniChannel.FaceInfo f : faces) {
                        if (name.equals(f.name)) {
                            FaceStore.Result r = FaceStore.delete(ctx, f.id);
                            saySafe(r.code == 0 ? "已忘记" + name + "。" : "删除失败：" + r.describe());
                            return;
                        }
                    }
                    saySafe("人脸库里没有" + name + "。");
                } catch (Throwable e) {
                    Log.w(TAG, "face forget error: " + e);
                    saySafe("删除失败，请稍后再试。");
                }
            }
        });
    }

    private void faceGreetLoop() {
        final java.util.Map<String, Long> greeted = new java.util.HashMap<String, Long>();
        long lastGlobal = 0;
        while (running.get()) {
            sleep(20000);
            try {
                if (!Config.faceGreetEnabled(ctx)) {
                    continue;
                }
                if (realtimeActive) {
                    continue;
                }
                int battery = batteryLevel();
                if (battery >= 0 && battery < 15) {
                    continue;
                }
                long now = System.currentTimeMillis();
                if (now < wakeTestUntil || now - lastTtsEndAt < 5000 || now < followUpUntil) {
                    continue;
                }
                if (now - lastAnswerAt < 12000 || strangerWatch || CompanionService.cameraBusy()
                        || CompanionService.isWatching()) {
                    continue;
                }
                List<MiniChannel.FaceInfo> faces = channel.faceRecognise(5000);
                if (faces.isEmpty()) {
                    continue;
                }
                for (MiniChannel.FaceInfo f : faces) {
                    if (isUnknownName(f.name)) {
                        continue;
                    }
                    Long last = greeted.get(f.name);
                    if (last != null && now - last < 600000) {
                        continue;
                    }
                    if (now - lastGlobal < 60000) {
                        continue;
                    }
                    greeted.put(f.name, now);
                    lastGlobal = now;
                    caption("看到熟人：" + f.name);
                    saySafe(f.name + "，你好！");
                    break;
                }
            } catch (Throwable e) {
                Log.w(TAG, "face greet: " + e.getMessage());
            }
        }
    }

    private static boolean isUnknownName(String name) {
        if (name == null) {
            return true;
        }
        String n = name.trim();
        return n.isEmpty() || n.equalsIgnoreCase("stranger") || n.equalsIgnoreCase("unknown") || n.contains("陌生人");
    }

    private void startStrangerWatch() {
        if (strangerWatch) {
            return;
        }
        strangerWatch = true;
        thread("stranger-watch", new Runnable() {
            @Override
            public void run() {
                while (running.get() && strangerWatch) {
                    try {
                        List<MiniChannel.FaceInfo> faces = channel.faceRecognise(6000);
                        if (!faces.isEmpty()) {
                            String known = null;
                            for (MiniChannel.FaceInfo f : faces) {
                                if (!isUnknownName(f.name)) {
                                    known = f.name;
                                    break;
                                }
                            }
                            long now = System.currentTimeMillis();
                            if (known != null) {
                                if (now - familiarLastGreet > 60000) {
                                    familiarLastGreet = now;
                                    saySafe("你好，" + known);
                                }
                            } else if (now - strangerLastAlert > 30000) {
                                strangerLastAlert = now;
                                caption("注意：有陌生人");
                                saySafe("注意，前面有陌生人。");
                            }
                        }
                    } catch (Exception e) {
                        Log.w(TAG, "stranger watch: " + e.getMessage());
                    }
                    sleep(2500);
                }
            }
        });
    }

    private void stopStrangerWatch() {
        strangerWatch = false;
    }

    private static String joinNames(List<String> names) {        StringBuilder sb = new StringBuilder();
        for (String s : names) {
            if (s == null || s.isEmpty()) {
                continue;
            }
            if (sb.length() > 0) {
                sb.append("、");
            }
            sb.append(s);
        }
        return sb.toString();
    }

    private static String trimForSpeech(String text) {        if (text == null) {
            return "";
        }
        String t = text.replaceAll("[#*`>]", "").replaceAll("\\s+", " ").trim();
        if (t.length() > 260) {
            t = t.substring(0, 260) + "……";
        }
        return t;
    }

    private void qwenVoiceIteration() throws Exception {
        if (debugListening) {
            sleep(500);
            return;
        }
        byte[] pcm = captureUtterance();
        if (pcm == null) {
            sleep(200);
            return;
        }
        long t0 = System.currentTimeMillis();
        String text;
        try {
            text = transcribe(pcm);
        } catch (Exception e) {
            Log.w(TAG, "qwen asr failed: " + e.getMessage());
            sleep(800);
            return;
        }
        Log.i(TAG, "qwen asr " + (System.currentTimeMillis() - t0) + "ms bytes=" + pcm.length
                + " text=" + text);
        if (text == null || text.trim().isEmpty()) {
            sleep(300);
            return;
        }
        handleRecognized(text.trim());
    }

    private byte[] captureUtterance() throws Exception {
        int rate = 16000;
        int min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        AudioRecord rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, rate,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min * 2, 6400));
        if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
            rec.release();
            throw new IllegalStateException("AudioRecord init failed");
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ArrayDeque<byte[]> preroll = new ArrayDeque<byte[]>();
        short[] buf = new short[800];
        boolean started = false;
        long lastVoice = 0;
        long t0 = System.currentTimeMillis();
        try {
            rec.startRecording();
            while (running.get() && "qwen".equals(asrEngine)) {
                int n = rec.read(buf, 0, buf.length);
                if (n <= 0) {
                    break;
                }
                long sum = 0;
                for (int i = 0; i < n; i++) {
                    sum += (long) buf[i] * buf[i];
                }
                double rms = Math.sqrt(sum / (double) n);
                long now = System.currentTimeMillis();
                if (realtimeActive || (now > followUpUntil && now > wakeTestUntil)) {
                    // Realtime owns the mic; outside a wake/follow-up window
                    // the normal ASR must stay idle (no room/TTS transcription).
                    started = false;
                    lastVoice = 0;
                    preroll.clear();
                    continue;
                }
                byte[] bytes = new byte[n * 2];
                for (int i = 0; i < n; i++) {
                    bytes[i * 2] = (byte) (buf[i] & 0xff);
                    bytes[i * 2 + 1] = (byte) ((buf[i] >> 8) & 0xff);
                }
                boolean voice = rms >= vadRms;
                if (!started) {
                    preroll.addLast(bytes);
                    while (preroll.size() > 8) {
                        preroll.removeFirst();
                    }
                    if (voice) {
                        started = true;
                        lastVoice = now;
                        for (byte[] b : preroll) {
                            out.write(b);
                        }
                        preroll.clear();
                        Log.i(TAG, "vad start rms=" + Math.round(rms));
                    } else if (now - t0 > 12000) {
                        return null;
                    }
                } else {
                    out.write(bytes);
                    if (voice) {
                        lastVoice = now;
                    } else if (now - lastVoice > 800) {
                        break;
                    }
                    if (now - t0 > Math.max(6000, asrWindowMs)) {
                        break;
                    }
                }
            }
        } finally {
            try { rec.stop(); } catch (Throwable ignored) { }
            rec.release();
        }
        if (!started || out.size() < 4800) {
            return null;
        }
        return out.toByteArray();
    }

    private String transcribe(byte[] pcm) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(base() + "/devices/" + sn() + "/asr").openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) Tls.apply((javax.net.ssl.HttpsURLConnection) c);
        c.setConnectTimeout(5000);
        c.setReadTimeout(30000);
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setFixedLengthStreamingMode(pcm.length);
        c.setRequestProperty("Content-Type", "application/octet-stream");
        c.setRequestProperty("Authorization", "Bearer " + Config.deviceKey(ctx));
        c.setRequestProperty("x-api-key", Config.deviceKey(ctx));
        c.setRequestProperty("Accept-Encoding", "identity");
        OutputStream os = c.getOutputStream();
        os.write(pcm);
        os.close();
        int code = c.getResponseCode();
        InputStream in = code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream();
        StringBuilder sb = new StringBuilder();
        if (in != null) {
            BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
            String line;
            while ((line = r.readLine()) != null) {
                sb.append(line);
            }
            r.close();
        }
        if (code < 200 || code >= 300) {
            throw new IllegalStateException("asr HTTP " + code + " " + sb);
        }
        JSONObject data = new JSONObject(sb.toString()).optJSONObject("data");
        return data == null ? "" : data.optString("text", "");
    }

    private boolean qwenSpeak(String spoken) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(base() + "/devices/" + sn() + "/tts").openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) Tls.apply((javax.net.ssl.HttpsURLConnection) c);
        c.setConnectTimeout(5000);
        c.setReadTimeout(40000);
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        c.setRequestProperty("Authorization", "Bearer " + Config.deviceKey(ctx));
        c.setRequestProperty("x-api-key", Config.deviceKey(ctx));
        c.setRequestProperty("Accept-Encoding", "identity");
        JSONObject body = new JSONObject();
        body.put("text", spoken);
        OutputStream os = c.getOutputStream();
        os.write(body.toString().getBytes(StandardCharsets.UTF_8));
        os.close();
        int code = c.getResponseCode();
        InputStream in = code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream();
        StringBuilder sb = new StringBuilder();
        if (in != null) {
            BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
            String line;
            while ((line = r.readLine()) != null) {
                sb.append(line);
            }
            r.close();
        }
        if (code < 200 || code >= 300) {
            Log.w(TAG, "qwen tts http " + code + " " + sb);
            return false;
        }
        JSONObject resp = new JSONObject(sb.toString());
        JSONObject data = resp.optJSONObject("data");
        String b64 = data == null ? "" : data.optString("audio", "");
        if (b64.isEmpty()) {
            Log.w(TAG, "qwen tts no audio");
            return false;
        }
        String format = data == null ? "mp3" : data.optString("format", "mp3");
        byte[] mp3 = android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
        File f = new File(ctx.getCacheDir(), "wav".equals(format) ? "tts_reply.wav" : "tts_reply.mp3");
        FileOutputStream fos = new FileOutputStream(f);
        fos.write(mp3);
        fos.close();
        long total = mp3.length;
        if (total < 1024) {
            Log.w(TAG, "qwen tts empty " + total);
            return false;
        }
        long t0 = System.currentTimeMillis();
        if (ttsAbort) {
            return false;
        }
        MediaPlayer mp = new MediaPlayer();
        final CountDownLatch done = new CountDownLatch(1);
        currentPlayer = mp;
        currentLatch = done;
        try {
            mp.setDataSource(f.getAbsolutePath());
            mp.prepare();
            mp.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override
                public void onCompletion(MediaPlayer m) {
                    done.countDown();
                }
            });
            mp.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                @Override
                public boolean onError(MediaPlayer m, int what, int extra) {
                    Log.w(TAG, "qwen play error " + what + "/" + extra);
                    done.countDown();
                    return true;
                }
            });
            if (ttsAbort) {
                return false;
            }
            beginSpeakingAnim();
            mp.start();
            done.await(Math.max(15000L, Math.min(180000L, spoken.length() * 400L)), TimeUnit.MILLISECONDS);
        } finally {
            stopSpeakingAnim();
            if (currentPlayer == mp) {
                currentPlayer = null;
                currentLatch = null;
            }
            lastTtsEndAt = System.currentTimeMillis();
            echoGuard.noteTtsEnd(lastTtsEndAt);
            try { mp.release(); } catch (Throwable ignored) { }
        }
        Log.i(TAG, "qwen tts " + spoken.length() + " chars bytes=" + total
                + " ms=" + (System.currentTimeMillis() - t0));
        return true;
    }

    private boolean isEcho(String text) {
        return echoGuard.isEcho(text, System.currentTimeMillis());
    }

    private boolean isBargeEcho(String text) {
        return echoGuard.isEcho(text, System.currentTimeMillis());
    }

    private static int lcs(String a, String b) {
        int[] prev = new int[b.length() + 1];
        int best = 0;
        for (int i = 0; i < a.length(); i++) {
            int[] cur = new int[b.length() + 1];
            for (int j = 0; j < b.length(); j++) {
                if (a.charAt(i) == b.charAt(j)) {
                    cur[j + 1] = prev[j] + 1;
                    if (cur[j + 1] > best) {
                        best = cur[j + 1];
                    }
                }
            }
            prev = cur;
        }
        return best;
    }

    private void maybeHandoff(String answer) {
        if (answer == null) {
            return;
        }
        if (!answer.contains("转人工") && !answer.contains("转接人工")) {
            return;
        }
        createHandoff("voice_escalation", answer);
    }

    private int syncActions() throws Exception {
        byte[] maniBytes = download(base() + "/devices/" + sn() + "/actions/manifest");
        JSONObject mani = new JSONObject(new String(maniBytes, StandardCharsets.UTF_8));
        JSONArray actions = mani.optJSONArray("actions");
        File dir = new File("/sdcard/customize/actions");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IllegalStateException("mkdir failed: " + dir);
        }
        int saved = 0;
        if (actions != null) {
            for (int i = 0; i < actions.length(); i++) {
                JSONObject a = actions.getJSONObject(i);
                String file = a.optString("file", "");
                String sha = a.optString("sha256", "");
                if (file.isEmpty() || !file.endsWith(".ubx") || file.contains("/")) {
                    continue;
                }
                String direct = a.optString("url", "");
                String fetchUrl;
                if (direct.startsWith("http")) {
                    fetchUrl = direct;
                } else if (!direct.isEmpty()) {
                    fetchUrl = origin() + direct;
                } else {
                    fetchUrl = ACTION_BASE + "/" + file;
                }
                byte[] data = download(fetchUrl);
                if (!sha.isEmpty() && !sha.equalsIgnoreCase(sha256(data))) {
                    Log.w(TAG, "action sha mismatch: " + file);
                    continue;
                }
                FileOutputStream out = new FileOutputStream(new File(dir, file));
                out.write(data);
                out.close();
                Log.i(TAG, "action saved " + file + " " + data.length + "B");
                saved++;
            }
        }
        return saved;
    }

    private String origin() {
        String b = base();
        int i = b.indexOf("/api/");
        return i > 0 ? b.substring(0, i) : "https://www.rongyaohui.com.cn";
    }

    private byte[] download(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) Tls.apply((javax.net.ssl.HttpsURLConnection) c);
        c.setConnectTimeout(5000);
        c.setReadTimeout(30000);
        c.setRequestProperty("Authorization", "Bearer " + Config.deviceKey(ctx));
        c.setRequestProperty("x-api-key", Config.deviceKey(ctx));
        c.setRequestProperty("Accept-Encoding", "identity");
        int code = c.getResponseCode();
        if (code < 200 || code >= 300) {
            throw new IllegalStateException("HTTP " + code + " " + url);
        }
        InputStream in = c.getInputStream();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) {
            out.write(buf, 0, n);
        }
        in.close();
        return out.toByteArray();
    }

    private static String sha256(byte[] data) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] h = md.digest(data);
            StringBuilder sb = new StringBuilder();
            for (byte b : h) {
                sb.append(String.format("%02x", b));
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }
}
