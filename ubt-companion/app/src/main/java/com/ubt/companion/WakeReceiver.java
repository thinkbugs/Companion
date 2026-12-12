package com.ubt.companion;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/** Receives the robot's own speech-service wake broadcast, when firmware sends it. */
public class WakeReceiver extends BroadcastReceiver {
    private static final String TAG = "UbWake";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? "" : String.valueOf(intent.getAction());
        Log.i(TAG, "system wake broadcast: " + action);
        CloudAgent.onExternalWake();
    }
}
