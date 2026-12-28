package com.ubt.companion;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import org.json.JSONObject;

/** Auto-confirms the system installer dialog for our own OTA update (screenless device). */
public final class InstallHelperService extends AccessibilityService {
    private static final String TAG = "UbInstall";
    private static final String INSTALLER = "com.android.packageinstaller";
    private static final String SETTINGS = "com.android.settings";
    private static volatile long armedUntil;
    private static volatile int targetCode = 0;
    private static volatile String lastScreen = "";
    private static volatile long lastScreenAt = 0;
    private static volatile String lastClick = "";
    private static volatile InstallHelperService instance;
    private static volatile long callHangupUntil;
    private static volatile String lastCallScreen = "";
    private static volatile String lastCallHangupClick = "";
    private static volatile long lastCallHangupClickAt = 0;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private long lastClickAt;

    /** Arms the dialer end-call button clicker for the current call (no MODIFY_PHONE_STATE needed). */
    public static void armCallHangup(long durationMs) {
        callHangupUntil = System.currentTimeMillis() + Math.max(1500, durationMs);
        Log.i(TAG, "call hangup armed " + durationMs + "ms");
        MAIN.postDelayed(new Runnable() {
            @Override
            public void run() {
                pollCallHangup();
            }
        }, 250);
    }

    public static void cancelCallHangup() {
        callHangupUntil = 0;
    }

    public static long lastCallHangupClickAt() {
        return lastCallHangupClickAt;
    }

    private static void pollCallHangup() {
        if (System.currentTimeMillis() > callHangupUntil) {
            return;
        }
        InstallHelperService svc = instance;
        if (svc != null) {
            try {
                AccessibilityNodeInfo root = svc.getRootInActiveWindow();
                if (root != null) {
                    String screen = textOf(root, 0, new StringBuilder()).toString();
                    lastCallScreen = screen.length() > 400 ? screen.substring(0, 400) : screen;
                    AccessibilityNodeInfo btn = findCallEnd(root);
                    if (btn != null) {
                        CharSequence cd = btn.getContentDescription();
                        CharSequence tx = btn.getText();
                        String label = tx != null ? String.valueOf(tx)
                                : (cd != null ? String.valueOf(cd) : "end_call");
                        boolean ok = btn.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                        if (ok) {
                            lastCallHangupClickAt = System.currentTimeMillis();
                            lastCallHangupClick = "clicked " + label + " at=" + lastCallHangupClickAt;
                            Log.i(TAG, "call hangup " + lastCallHangupClick);
                            callHangupUntil = 0;
                            return;
                        }
                    }
                }
            } catch (Throwable e) {
                Log.w(TAG, "call hangup poll: " + e);
            }
        }
        MAIN.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (System.currentTimeMillis() <= callHangupUntil) {
                    pollCallHangup();
                }
            }
        }, 350);
    }

    private static AccessibilityNodeInfo findCallEnd(AccessibilityNodeInfo root) {
        String[] labels = {"结束通话", "挂断电话", "挂断", "结束呼叫", "End call", "Hang up",
                "Hangup", "Disconnect"};
        for (String label : labels) {
            AccessibilityNodeInfo n = findClickable(root, label);
            if (n != null) {
                return n;
            }
        }
        return null;
    }

    public static void arm(long durationMs) {
        arm(durationMs, 0);
    }

    public static void arm(long durationMs, int code) {
        armedUntil = System.currentTimeMillis() + Math.max(1000, durationMs);
        targetCode = code;
        Log.i(TAG, "armed for " + durationMs + "ms target=" + code);
    }

    private int installedVersion() {
        try {
            return getPackageManager().getPackageInfo("com.ubt.companion", 0).versionCode;
        } catch (Throwable e) {
            return -1;
        }
    }

    /** Last installer screen/click, exposed through /api/health for screenless OTA drills. */
    public static JSONObject stateJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("armed", System.currentTimeMillis() <= armedUntil);
            o.put("target", targetCode);
            o.put("screen", lastScreen);
            o.put("screenAt", lastScreenAt);
            o.put("click", lastClick);
            o.put("callHangupArmed", System.currentTimeMillis() <= callHangupUntil);
            o.put("callScreen", lastCallScreen);
            o.put("callHangupClick", lastCallHangupClick);
            o.put("callHangupClickAt", lastCallHangupClickAt);
        } catch (Exception ignored) {
        }
        return o;
    }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
        try {
            AccessibilityServiceInfo info = getServiceInfo();
            if (info != null) {
                info.eventTypes = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
                        | AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED;
                info.feedbackType = AccessibilityServiceInfo.FEEDBACK_GENERIC;
                info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
                info.packageNames = new String[]{INSTALLER, SETTINGS, "com.android.dialer",
                        "com.android.incallui", "com.android.server.telecom", "com.android.phone"};
                setServiceInfo(info);
            }
        } catch (Throwable e) {
            Log.w(TAG, "configure: " + e);
        }
        Log.i(TAG, "connected");
    }

    @Override
    public void onDestroy() {
        if (instance == this) {
            instance = null;
        }
        callHangupUntil = 0;
        super.onDestroy();
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null || event.getPackageName() == null) {
            return;
        }
        String pkg = String.valueOf(event.getPackageName());
        if ("com.android.dialer".equals(pkg) || "com.android.incallui".equals(pkg)
                || "com.android.server.telecom".equals(pkg) || "com.android.phone".equals(pkg)) {
            return;
        }
        if (!INSTALLER.equals(pkg) && !SETTINGS.equals(pkg)) {
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastClickAt < 800) {
            return;
        }
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) {
            return;
        }
        String screen = textOf(root, 0, new StringBuilder()).toString();
        lastScreen = screen.length() > 400 ? screen.substring(0, 400) : screen;
        lastScreenAt = now;
        if (SETTINGS.equals(pkg)) {
            // "禁止安装来源不明的应用" -> 设置 -> 未知来源/安装未知应用 -> 返回 -> 安装
            // Idempotent: only press "开启" when present; never toggle "关闭" back off.
            if (screen.contains("未知来源") || screen.contains("安装未知应用")
                    || screen.contains("允许来自此来源")) {
                AccessibilityNodeInfo enable = findClickable(root, "开启");
                if (enable == null) enable = findClickable(root, "允许");
                if (enable != null) {
                    lastClickAt = now;
                    boolean ok = enable.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                    lastClick = "settings enable ok=" + ok + " at=" + now;
                    Log.i(TAG, "auto settings enable ok=" + ok);
                } else {
                    lastClick = "settings already on (skip) at=" + now;
                    Log.i(TAG, "auto settings already on, skip toggle");
                }
                performGlobalAction(GLOBAL_ACTION_BACK);
            }
            return;
        }
        boolean armed = System.currentTimeMillis() <= armedUntil;
        if (!armed && !screen.contains("UBT Companion") && !screen.contains("云班长")) {
            return;
        }
        if (screen.contains("禁止安装") || screen.contains("来源不明") || screen.contains("未知来源")) {
            AccessibilityNodeInfo set = findClickable(root, "设置");
            if (set != null) {
                lastClickAt = now;
                boolean ok = set.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                lastClick = "goto settings ok=" + ok + " at=" + now;
                Log.i(TAG, "auto goto settings ok=" + ok);
            }
            return;
        }
        if (screen.contains("应用安装完成") || screen.contains("安装完成")) {
            // Only close with 完成. 打开 launches the app and would hide the
            // fact that a stale "完成" screen belongs to a previous version.
            boolean applied = targetCode <= 0 || installedVersion() >= targetCode;
            AccessibilityNodeInfo done = findClickable(root, "完成");
            if (done != null) {
                lastClickAt = now;
                if (applied) {
                    boolean ok = done.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                    lastClick = "done ok=" + ok + " applied=" + applied + " target=" + targetCode + " at=" + now;
                    Log.i(TAG, "auto done ok=" + ok + " applied=" + applied);
                } else {
                    // Close the stale page so the fresh installer can proceed.
                    AccessibilityNodeInfo staleDone = findClickable(root, "完成");
                    boolean closed = staleDone != null && staleDone.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                    lastClick = "stale done closed=" + closed + " target=" + targetCode + " at=" + now;
                    Log.i(TAG, "stale done screen closed=" + closed + " installed=" + installedVersion());
                }
            }
            return;
        }
        AccessibilityNodeInfo button = findClickable(root, "安装");
        if (button == null) button = findClickable(root, "下一步");
        if (button == null) button = findClickable(root, "继续");
        if (button == null) button = findClickable(root, "允许");
        if (button == null) button = findClickable(root, "确定");
        if (button == null) button = findClickable(root, "INSTALL");
        if (button == null) button = findClickable(root, "NEXT");
        if (button == null) button = findClickable(root, "OK");
        if (button != null) {
            lastClickAt = now;
            String label = String.valueOf(button.getText());
            boolean ok = button.performAction(AccessibilityNodeInfo.ACTION_CLICK);
            lastClick = label + " ok=" + ok + " at=" + now;
            Log.i(TAG, "auto click " + label + " ok=" + ok);
        }
    }

    private static StringBuilder textOf(AccessibilityNodeInfo node, int depth, StringBuilder sb) {
        if (node == null || depth > 12) {
            return sb;
        }
        CharSequence text = node.getText();
        if (text != null) {
            sb.append(text).append('\n');
        }
        CharSequence desc = node.getContentDescription();
        if (desc != null) {
            sb.append(desc).append('\n');
        }
        for (int i = 0; i < node.getChildCount(); i++) {
            textOf(node.getChild(i), depth + 1, sb);
        }
        return sb;
    }

    private static AccessibilityNodeInfo findClickable(AccessibilityNodeInfo root, String label) {
        java.util.List<AccessibilityNodeInfo> nodes = root.findAccessibilityNodeInfosByText(label);
        if (nodes == null) {
            return null;
        }
        for (AccessibilityNodeInfo node : nodes) {
            AccessibilityNodeInfo cur = node;
            for (int i = 0; i < 3 && cur != null; i++) {
                if (cur.isClickable() && cur.isEnabled()) {
                    return cur;
                }
                cur = cur.getParent();
            }
        }
        return null;
    }

    @Override
    public void onInterrupt() {
    }
}
