package com.ubt.companion;

import android.content.ContentResolver;
import android.content.Context;
import android.provider.Settings;
import android.util.Log;

/** Keeps our installer-confirmation accessibility service enabled across updates/reboots. */
public final class AccessibilityHelper {
    private static final String TAG = "UbA11y";
    private static final String COMPONENT =
            "com.ubt.companion/com.ubt.companion.InstallHelperService";

    private AccessibilityHelper() {
    }

    public static void ensureEnabled(Context ctx) {
        try {
            ContentResolver cr = ctx.getContentResolver();
            String current = Settings.Secure.getString(cr, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            if (current == null) {
                current = "";
            }
            if (!current.contains(COMPONENT)) {
                String next = current.isEmpty() ? COMPONENT : current + ":" + COMPONENT;
                Settings.Secure.putString(cr, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, next);
                Log.i(TAG, "added component, before=" + current);
            }
            Settings.Secure.putInt(cr, Settings.Secure.ACCESSIBILITY_ENABLED, 1);
        } catch (Throwable e) {
            Log.w(TAG, "ensure: " + e);
        }
    }
}
