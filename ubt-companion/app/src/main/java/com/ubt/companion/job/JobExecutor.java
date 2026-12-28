package com.ubt.companion.job;

import com.ubt.companion.CloudAgent;
import com.ubt.companion.CompanionService;

import java.util.Map;

/** Session lifecycle side effects for pause/resume/cancel (state lives in JobStore). */
public final class JobExecutor {

    private JobExecutor() {
    }

    public static Map<String, Object> state(String sessionId) {
        return JobStore.state(sessionId, System.currentTimeMillis());
    }

    public static Map<String, Object> pause(String sessionId) {
        Map<String, Object> snap = JobStore.setStatus(sessionId, JobStore.PAUSED,
                System.currentTimeMillis());
        CompanionService.stopMotion();
        CloudAgent.abortSpeech();
        return snap;
    }

    public static Map<String, Object> resume(String sessionId) {
        return JobStore.setStatus(sessionId, JobStore.RUNNING, System.currentTimeMillis());
    }

    public static Map<String, Object> cancel(String sessionId) {
        Map<String, Object> snap = JobStore.setStatus(sessionId, JobStore.CANCELLED,
                System.currentTimeMillis());
        CloudAgent.stopAllJson();
        CompanionService.stopMotion();
        return snap;
    }

    /** True when a resume/pause request targets an already cancelled session. */
    public static boolean refused(Map<String, Object> snap) {
        return snap != null && JobStore.CANCELLED.equals(snap.get("status"));
    }
}
