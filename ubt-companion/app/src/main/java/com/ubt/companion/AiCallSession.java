package com.ubt.companion;

import com.ubt.companion.job.EmergencyPolicy;

/** Emergency AI script injection + confirm transcript polling over the audio bridge (0.9.164). */
public final class AiCallSession {
    public static final class Result {
        public final boolean spoken;
        public final int frames;
        public final int pcmBytes;
        public final String error;

        Result(boolean spoken, int frames, int pcmBytes, String error) {
            this.spoken = spoken;
            this.frames = frames;
            this.pcmBytes = pcmBytes;
            this.error = error == null ? "" : error;
        }
    }

    private AiCallSession() {
    }

    /** Synthesizes script TTS to PCM16 16k and injects it into the audio bridge uplink. */
    public static Result playScript(String script) {
        String text = script == null ? "" : script.trim();
        if (text.isEmpty()) {
            return new Result(false, 0, 0, "empty_script");
        }
        if (!CallAudioBridge.isActive() || !CallAudioBridge.isConnected()) {
            return new Result(false, 0, 0, "bridge_not_connected");
        }
        byte[] pcm = CloudAgent.synthesizeSpeechPcm(text);
        if (pcm == null || pcm.length < 1600) {
            return new Result(false, 0, pcm == null ? 0 : pcm.length, "tts_pcm_unavailable");
        }
        int frames = CallAudioBridge.injectPcm(pcm);
        if (frames <= 0) {
            return new Result(false, 0, pcm.length, "inject_queue_full");
        }
        long waitMs = Math.min(30000L, 2000L + (long) frames * 20L);
        boolean drained = CallAudioBridge.waitInjected(waitMs);
        return new Result(true, frames, pcm.length, drained ? "" : "inject_drain_timeout");
    }

    /** Returns ASR transcript of accumulated peer downlink PCM, or empty when insufficient/error. */
    public static String pollDownlinkTranscript() {
        byte[] pcm = CallAudioBridge.takeDownlinkPcm();
        if (pcm == null || pcm.length < 3200) {
            return "";
        }
        String text = CloudAgent.transcribePcmPublic(pcm);
        if (text == null) {
            return "";
        }
        text = text.trim();
        return text;
    }

    public static boolean isConfirm(String transcript) {
        return EmergencyPolicy.containsConfirmWord(transcript)
                && !EmergencyPolicy.containsDeclineWord(transcript);
    }

    public static boolean isDecline(String transcript) {
        return EmergencyPolicy.containsDeclineWord(transcript);
    }
}
