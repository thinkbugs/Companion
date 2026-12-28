package com.ubt.companion.job;

import com.ubt.companion.CloudAgent;

import org.json.JSONObject;

/** TTS-then-listen helper; delegates to the voice engine's guarded ASR/ask path. */
public final class AskService {

    private AskService() {
    }

    public static JSONObject ask(String question, int timeoutMs, String[] choices) {
        return CloudAgent.askJson(question, timeoutMs, choices);
    }
}
