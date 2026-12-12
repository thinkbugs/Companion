package com.ubt.companion;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/** Debug bridge for automated tests: adb broadcast to inject ASR or ask text. */
public class DebugReceiver extends BroadcastReceiver {
    public static final String ACTION_ASR = "com.ubt.companion.DEBUG_ASR";
    public static final String ACTION_ASK = "com.ubt.companion.DEBUG_ASK";
    public static final String ACTION_KWS = "com.ubt.companion.DEBUG_KWS";
    public static final String ACTION_POSTURE = "com.ubt.companion.DEBUG_POSTURE";
    public static final String ACTION_WAKE = "com.ubt.companion.DEBUG_WAKE";
    private static final String TAG = "UbDebug";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? "" : String.valueOf(intent.getAction());
        String text = intent == null ? null : intent.getStringExtra("text");
        Log.i(TAG, "debug broadcast " + action + " text=" + text);
        if (ACTION_ASR.equals(action)) {
            CloudAgent.debugAsr(text);
        } else if (ACTION_ASK.equals(action)) {
            CloudAgent.debugAsk(text);
        } else if (ACTION_KWS.equals(action)) {
            CloudAgent.debugKwsFile(intent == null ? null : intent.getStringExtra("path"));
        } else if (ACTION_POSTURE.equals(action)) {
            CompanionService.debugPosture(intent == null ? -1 : intent.getIntExtra("status", -1));
        } else if (ACTION_WAKE.equals(action)) {
            CloudAgent.prepareWakeTest();
        }
    }
}
