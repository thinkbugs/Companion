package com.ubt.companion.job;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Robot-side job session state, 10-minute idempotency cache and structured log ring.
 * Pure Java; the backend remains the source of truth for persistence.
 */
public final class JobStore {

    public static final long IDEM_TTL_MS = 10L * 60L * 1000L;
    public static final int IDEM_MAX = 512;
    public static final int LOG_MAX = 200;

    public static final String RUNNING = "running";
    public static final String PAUSED = "paused";
    public static final String CANCELLED = "cancelled";

    public static final class Session {
        public final String id;
        public String status = RUNNING;
        public String stepId = "";
        public String lastTool = "";
        public String lastError = "";
        public long updatedAt;

        Session(String id, long now) {
            this.id = id;
            this.updatedAt = now;
        }

        public Map<String, Object> snapshot() {
            Map<String, Object> m = new LinkedHashMap<String, Object>();
            m.put("sessionId", id);
            m.put("stepId", stepId);
            m.put("status", status);
            m.put("lastTool", lastTool);
            m.put("lastError", lastError);
            m.put("updatedAt", updatedAt);
            return m;
        }
    }

    public static final class LogEntry {
        public final long at;
        public final String sessionId;
        public final String stepId;
        public final String toolCallId;
        public final String tool;
        public final boolean ok;
        public final String code;
        public final long latencyMs;

        LogEntry(long at, String sessionId, String stepId, String toolCallId,
                 String tool, boolean ok, String code, long latencyMs) {
            this.at = at;
            this.sessionId = sessionId;
            this.stepId = stepId;
            this.toolCallId = toolCallId;
            this.tool = tool;
            this.ok = ok;
            this.code = code;
            this.latencyMs = latencyMs;
        }

        public String line() {
            return "session=" + sessionId + " step=" + stepId + " call=" + toolCallId
                    + " tool=" + tool + " ok=" + ok + " code=" + code + " ms=" + latencyMs;
        }
    }

    private static final class Cached {
        final String json;
        final long at;

        Cached(String json, long at) {
            this.json = json;
            this.at = at;
        }
    }

    private static final Map<String, Session> SESSIONS = new LinkedHashMap<String, Session>();
    private static final Map<String, Cached> IDEM = new LinkedHashMap<String, Cached>();
    private static final List<LogEntry> LOG = new ArrayList<LogEntry>();

    private JobStore() {
    }

    private static Session session(String id, long now) {
        if (id == null || id.isEmpty()) {
            return null;
        }
        Session s = SESSIONS.get(id);
        if (s == null) {
            s = new Session(id, now);
            SESSIONS.put(id, s);
            trimSessions();
        }
        return s;
    }

    private static void trimSessions() {
        while (SESSIONS.size() > 64) {
            Iterator<String> it = SESSIONS.keySet().iterator();
            if (!it.hasNext()) {
                break;
            }
            it.next();
            it.remove();
        }
    }

    public static synchronized void touch(String sessionId, String stepId, String tool,
                                          boolean ok, String error, long now) {
        Session s = session(sessionId, now);
        if (s == null) {
            return;
        }
        s.stepId = stepId == null ? "" : stepId;
        s.lastTool = tool == null ? "" : tool;
        s.lastError = ok ? "" : (error == null ? "" : error);
        s.updatedAt = now;
    }

    public static synchronized Map<String, Object> state(String sessionId, long now) {
        if (sessionId != null && !sessionId.isEmpty()) {
            Session s = session(sessionId, now);
            return s == null ? null : s.snapshot();
        }
        Session latest = null;
        for (Session s : SESSIONS.values()) {
            latest = s;
        }
        return latest == null ? null : latest.snapshot();
    }

    /** Returns null when the session may run, otherwise the rejection code. */
    public static synchronized String gate(String sessionId, String tool, long now) {
        if (sessionId == null || sessionId.isEmpty()) {
            return null;
        }
        Session s = session(sessionId, now);
        if (s == null) {
            return null;
        }
        if (CANCELLED.equals(s.status)) {
            if ("get_state".equals(tool) || "stop".equals(tool) || "log".equals(tool)) {
                return null;
            }
            return "session_cancelled";
        }
        if (PAUSED.equals(s.status)) {
            if ("get_state".equals(tool) || "stop".equals(tool) || "log".equals(tool)) {
                return null;
            }
            return "session_paused";
        }
        return null;
    }

    public static synchronized Map<String, Object> setStatus(String sessionId, String status, long now) {
        Session s = session(sessionId, now);
        if (s == null) {
            return null;
        }
        if (CANCELLED.equals(s.status) && !CANCELLED.equals(status)) {
            s.lastError = "会话已取消，不能恢复";
            s.updatedAt = now;
            return s.snapshot();
        }
        s.status = status;
        s.updatedAt = now;
        return s.snapshot();
    }

    public static synchronized String getStatus(String sessionId) {
        Session s = SESSIONS.get(sessionId);
        return s == null ? null : s.status;
    }

    public static synchronized void putIdem(String key, String json, long now) {
        if (key == null || key.isEmpty()) {
            return;
        }
        IDEM.put(key, new Cached(json, now));
        pruneIdem(now);
        while (IDEM.size() > IDEM_MAX) {
            Iterator<String> it = IDEM.keySet().iterator();
            if (!it.hasNext()) {
                break;
            }
            it.next();
            it.remove();
        }
    }

    public static synchronized String getIdem(String key, long now) {
        if (key == null || key.isEmpty()) {
            return null;
        }
        Cached c = IDEM.get(key);
        if (c == null) {
            return null;
        }
        if (now - c.at > IDEM_TTL_MS) {
            IDEM.remove(key);
            return null;
        }
        return c.json;
    }

    /** Same key in a different session must not replay another session's result. */
    public static String scopedKey(String sessionId, String key) {
        if (key == null || key.isEmpty()) {
            return "";
        }
        if (sessionId == null || sessionId.isEmpty()) {
            return key;
        }
        return sessionId + "|" + key;
    }

    private static void pruneIdem(long now) {
        Iterator<Map.Entry<String, Cached>> it = IDEM.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, Cached> e = it.next();
            if (now - e.getValue().at > IDEM_TTL_MS) {
                it.remove();
            }
        }
    }

    public static synchronized int idemSize() {
        return IDEM.size();
    }

    public static synchronized void log(String sessionId, String stepId, String toolCallId,
                                        String tool, boolean ok, String code, long latencyMs, long now) {
        LOG.add(new LogEntry(now, sessionId, stepId, toolCallId, tool, ok, code, latencyMs));
        while (LOG.size() > LOG_MAX) {
            LOG.remove(0);
        }
    }

    public static synchronized List<String> recentLog(int limit) {
        List<String> out = new ArrayList<String>();
        int from = Math.max(0, LOG.size() - Math.max(0, limit));
        for (int i = from; i < LOG.size(); i++) {
            out.add(LOG.get(i).line());
        }
        return out;
    }
}
