package com.ubt.companion;

import android.content.Context;
import android.media.MediaPlayer;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import com.ubt.companion.mini.MiniChannel;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Local music playback with LRC-scheduled actions. */
public final class MusicPlayer {
    private static final String TAG = "UbMusic";
    private static final Pattern LRC = Pattern.compile("\\[(\\d{1,2}):(\\d{2})(?:[.:](\\d{1,3}))?\\]\\s*(.*)");

    private final Context ctx;
    private final MiniChannel channel;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private static final float BASE_VOLUME = 0.45f;
    private static final float DUCK_VOLUME = 0.12f;

    private MediaPlayer player;
    private String current = "";
    private boolean ducked;
    private Map<String, String> index;
    private Map<String, String> titles;
    private long indexAt = -1;

    public MusicPlayer(Context ctx, MiniChannel channel) {
        this.ctx = ctx;
        this.channel = channel;
    }

    public File dir() {
        File d = new File(ctx.getFilesDir(), "music");
        if (!d.exists()) {
            d.mkdirs();
        }
        return d;
    }

    public synchronized List<String> list() {
        List<String> out = new ArrayList<String>();
        File[] files = dir().listFiles();
        if (files != null) {
            for (File f : files) {
                if (f.isFile() && f.getName().toLowerCase().endsWith(".mp3")) {
                    out.add(f.getName().substring(0, f.getName().length() - 4));
                }
            }
        }
        return out;
    }

    private synchronized void ensureIndex() {
        File f = new File(dir(), "index.json");
        long m = f.isFile() ? f.lastModified() : 0;
        if (index != null && m == indexAt) {
            return;
        }
        Map<String, String> idx = new HashMap<String, String>();
        Map<String, String> ttls = new HashMap<String, String>();
        if (f.isFile()) {
            try {
                JSONObject o = new JSONObject(readAll(f));
                JSONArray arr = o.optJSONArray("tracks");
                if (arr != null) {
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject t = arr.optJSONObject(i);
                        if (t == null) {
                            continue;
                        }
                        String file = t.optString("file", "").trim();
                        if (file.isEmpty()) {
                            continue;
                        }
                        if (file.toLowerCase().endsWith(".mp3")) {
                            file = file.substring(0, file.length() - 4);
                        }
                        String title = t.optString("title", "").trim();
                        addAlias(idx, title, file);
                        addAlias(idx, file, file);
                        JSONArray aliases = t.optJSONArray("aliases");
                        if (aliases != null) {
                            for (int j = 0; j < aliases.length(); j++) {
                                addAlias(idx, aliases.optString(j, ""), file);
                            }
                        }
                        if (!title.isEmpty()) {
                            ttls.put(file, title);
                        }
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "index: " + e.getMessage());
            }
        }
        index = idx;
        titles = ttls;
        indexAt = m;
    }

    private static void addAlias(Map<String, String> map, String text, String file) {
        String n = norm(text);
        if (!n.isEmpty() && !map.containsKey(n)) {
            map.put(n, file);
        }
    }

    private static String norm(String s) {
        return s == null ? "" : s.toLowerCase().replaceAll("[\\s\\p{P}\\p{S}]+", "");
    }

    public synchronized String resolve(String title) {
        ensureIndex();
        String n = norm(title);
        if (n.isEmpty()) {
            return null;
        }
        String hit = index.get(n);
        if (hit != null) {
            return hit;
        }
        for (Map.Entry<String, String> e : index.entrySet()) {
            if (e.getKey().contains(n) || n.contains(e.getKey())) {
                return e.getValue();
            }
        }
        File[] files = dir().listFiles();
        if (files != null) {
            for (File f : files) {
                if (f.isFile() && f.getName().toLowerCase().endsWith(".mp3")) {
                    String b = f.getName().substring(0, f.getName().length() - 4);
                    if (norm(b).contains(n)) {
                        return b;
                    }
                }
            }
        }
        return null;
    }

    public synchronized String firstFile() {
        ensureIndex();
        for (String v : index.values()) {
            return v;
        }
        File[] files = dir().listFiles();
        if (files != null) {
            for (File f : files) {
                if (f.isFile() && f.getName().toLowerCase().endsWith(".mp3")) {
                    return f.getName().substring(0, f.getName().length() - 4);
                }
            }
        }
        return null;
    }

    public synchronized String titleOf(String file) {
        ensureIndex();
        String t = titles.get(file);
        return t == null || t.isEmpty() ? file : t;
    }

    private static String readAll(File f) throws Exception {
        StringBuilder sb = new StringBuilder();
        BufferedReader r = new BufferedReader(new FileReader(f));
        try {
            String line;
            while ((line = r.readLine()) != null) {
                sb.append(line);
            }
        } finally {
            try { r.close(); } catch (Exception ignored) {}
        }
        return sb.toString();
    }

    public synchronized String play(String name) {
        stopInternal(false);
        if (name == null || name.trim().isEmpty() || name.contains("/") || name.contains("..")) {
            return "bad name";
        }
        File mp3 = new File(dir(), name + ".mp3");
        if (!mp3.exists()) {
            return "not found";
        }
        try {
            player = new MediaPlayer();
            player.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                @Override
                public boolean onError(MediaPlayer mp, int what, int extra) {
                    Log.w(TAG, "player error what=" + what + " extra=" + extra);
                    CompanionService.setScreen("音乐播放失败");
                    releasePlayer();
                    return true;
                }
            });
            player.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override
                public void onCompletion(MediaPlayer mp) {
                    Log.i(TAG, "play completed: " + current);
                    CompanionService.setScreen("音乐播放结束");
                    releasePlayer();
                }
            });
            player.setDataSource(mp3.getAbsolutePath());
            player.prepare();
            player.start();
            if (!player.isPlaying()) {
                stopInternal(true);
                return "error: not playing";
            }
            current = name;
            ducked = false;
            player.setVolume(BASE_VOLUME, BASE_VOLUME);
            CompanionService.setScreen("音乐：" + name);
            scheduleLrc(new File(dir(), name + ".lrc"));
            Log.i(TAG, "play " + name + " dur=" + player.getDuration());
            return "ok";
        } catch (Exception e) {
            Log.w(TAG, "play failed: " + e.getMessage());
            stopInternal(true);
            return "error: " + e.getMessage();
        }
    }

    public synchronized boolean isPlaying() {
        return player != null && player.isPlaying();
    }

    public synchronized long positionMs() {
        try {
            return player == null ? 0 : player.getCurrentPosition();
        } catch (Throwable ignored) {
            return 0;
        }
    }

    public synchronized long durationMs() {
        try {
            return player == null ? 0 : player.getDuration();
        } catch (Throwable ignored) {
            return 0;
        }
    }

    public synchronized boolean isDucked() {
        return ducked;
    }

    /** Lower the music briefly so wake/stop words can get through. */
    public synchronized void duck(boolean on) {
        if (player == null || ducked == on) {
            return;
        }
        ducked = on;
        try {
            float v = on ? DUCK_VOLUME : BASE_VOLUME;
            player.setVolume(v, v);
            Log.i(TAG, "duck=" + on);
        } catch (Throwable ignored) {
        }
    }

    public synchronized void stop() {
        stopInternal(true);
    }

    private void stopInternal(boolean announce) {
        try {
            handler.removeCallbacksAndMessages(null);
        } catch (Throwable ignored) {
        }
        releasePlayer();
        if (announce) {
            CompanionService.setScreen("音乐已停止");
        }
    }

    private synchronized void releasePlayer() {
        try {
            handler.removeCallbacksAndMessages(null);
        } catch (Throwable ignored) {
        }
        if (player != null) {
            try {
                player.stop();
            } catch (Throwable ignored) {
            }
            try {
                player.release();
            } catch (Throwable ignored) {
            }
            player = null;
        }
        current = "";
        ducked = false;
    }

    public synchronized String current() {
        return current;
    }

    private void scheduleLrc(File lrc) {
        if (!lrc.exists()) {
            return;
        }
        final List<long[]> times = new ArrayList<long[]>();
        final List<String> actions = new ArrayList<String>();
        BufferedReader reader = null;
        try {
            reader = new BufferedReader(new FileReader(lrc));
            String line;
            while ((line = reader.readLine()) != null) {
                Matcher m = LRC.matcher(line.trim());
                if (!m.find()) {
                    continue;
                }
                int min = Integer.parseInt(m.group(1));
                int sec = Integer.parseInt(m.group(2));
                String frac = m.group(3);
                int ms = 0;
                if (frac != null && !frac.isEmpty()) {
                    ms = Integer.parseInt(frac);
                    if (frac.length() == 1) {
                        ms *= 100;
                    } else if (frac.length() == 2) {
                        ms *= 10;
                    }
                }
                String text = m.group(4) == null ? "" : m.group(4).trim();
                if (text.startsWith("@")) {
                    actions.add(text.substring(1).trim());
                    times.add(new long[]{min * 60_000L + sec * 1000L + ms});
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "lrc: " + e.getMessage());
        } finally {
            if (reader != null) {
                try {
                    reader.close();
                } catch (Exception ignored) {
                }
            }
        }
        for (int i = 0; i < actions.size(); i++) {
            final String action = actions.get(i);
            long at = times.get(i)[0];
            if (at <= 0) {
                continue;
            }
            handler.postDelayed(new Runnable() {
                @Override
                public void run() {
                    runAction(action);
                }
            }, at);
        }
        Log.i(TAG, "lrc actions " + actions.size());
    }

    private void runAction(String action) {
        if (action == null || action.isEmpty()) {
            return;
        }
        try {
            CompanionService.setScreen("音乐动作：" + action);
            if (action.startsWith("jq_") || action.startsWith("cer_") || action.equals("juntaiquan_1")) {
                channel.customAction(action);
            } else if (action.startsWith("dance_")) {
                channel.behavior(action, true);
            } else {
                channel.action(action);
            }
        } catch (Exception e) {
            Log.w(TAG, "action " + action + " failed: " + e.getMessage());
        }
    }
}
