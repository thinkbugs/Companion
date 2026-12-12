package com.ubt.companion;

import android.content.Context;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** HTTP client for the Agent Gateway (tasks, agents, artifacts). */
public final class AgentHubClient {
    private static final String TAG = "UbAgentHub";

    private AgentHubClient() {
    }

    public static JSONObject listAgents(Context ctx) throws Exception {
        return call(ctx, "GET", "/v1/agents", null);
    }

    public static JSONObject createTask(Context ctx, String agent, String prompt) throws Exception {
        JSONObject body = new JSONObject();
        body.put("agent", agent);
        body.put("prompt", prompt);
        body.put("session_id", Config.robotSn(ctx));
        return call(ctx, "POST", "/v1/tasks", body);
    }

    public static JSONObject getTask(Context ctx, String id) throws Exception {
        return call(ctx, "GET", "/v1/tasks/" + id, null);
    }

    public static JSONObject cancelTask(Context ctx, String id) throws Exception {
        return call(ctx, "POST", "/v1/tasks/" + id + "/cancel", new JSONObject());
    }

    public static JSONObject listTasks(Context ctx) throws Exception {
        return call(ctx, "GET", "/v1/tasks", null);
    }

    private static JSONObject call(Context ctx, String method, String path, JSONObject body) throws Exception {
        String base = Config.agentHubUrl(ctx);
        if (base.endsWith("/")) {
            base = base.substring(0, base.length() - 1);
        }
        HttpURLConnection c = (HttpURLConnection) new URL(base + path).openConnection();
        if (c instanceof javax.net.ssl.HttpsURLConnection) Tls.apply((javax.net.ssl.HttpsURLConnection) c);
        c.setConnectTimeout(5000);
        c.setReadTimeout(20000);
        c.setRequestMethod(method);
        c.setRequestProperty("Authorization", "Bearer " + Config.agentHubToken(ctx));
        c.setRequestProperty("Accept-Encoding", "identity");
        if (body != null) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            OutputStream out = c.getOutputStream();
            out.write(body.toString().getBytes(StandardCharsets.UTF_8));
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
            throw new IllegalStateException("agent hub HTTP " + code + " " + sb);
        }
        Log.i(TAG, method + " " + path + " -> " + code);
        return new JSONObject(sb.toString());
    }
}
