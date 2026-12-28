package com.ubt.companion.job;

/**
 * Pure preflight and Chinese failure mapping for movement / body actions (0.9.150).
 * Rules:
 *   - charging blocks motion and body actions;
 *   - battery below the configurable threshold (default 25%) blocks motion/actions;
 *   - explicit fallen postures 7/8 block; unknown posture -1 must NOT block;
 *   - IR obstacle below threshold blocks movement/turns only, never expressions/wave-like actions;
 *   - every failure maps to a short Chinese sentence; English "failed"/exception text is never spoken.
 */
public final class MotionPolicy {
    public static final int DEFAULT_MIN_BATTERY = 25;
    public static final int DEFAULT_OBSTACLE_MM = 500;
    public static final int FALLEN_SIDE = 7;
    public static final int FALLEN_BACK = 8;

    public static final String CHARGING_BLOCK = "我正在充电，先断开充电线再做动作吧";
    public static final String FALLEN_BLOCK = "我好像摔倒了，先把我扶正站稳再试试";
    public static final String FALLEN_STALE_BLOCK = PosturePolicy.STALE_BLOCK;
    public static final String OBSTACLE_BLOCK = "前面有东西挡着，我先不动，您先把障碍移开，或者把我放到平坦空地";

    public static final String MOVE_FAILURE = "我现在动不了，可能是地方太窄或没站稳，把我放到平坦地面再试试";
    public static final String MOVE_TIMEOUT = "移动没收到回音，可能被卡住了，把我放到平坦空地再试试";
    public static final String MOVE_BUSY = "我现在有点忙，稍后再让我动吧";
    public static final String MOVE_LOW_BATTERY = "电量有点低，先给我充会儿电再做动作吧";
    public static final String ACTION_FAILURE = "动作没成功，可能是地方太窄或没站稳，稍后再试一次";
    public static final String ACTION_TIMEOUT = "动作没收到回音，稍后再试一次";
    public static final String ACTION_BUSY = "我现在有点忙，稍后再试一次";
    public static final String SDK_OFFLINE = "动作服务还没连上，稍等几秒再试";
    public static final String MOVE_DROPPED = "动作服务刚才断开了，我已重连，稍后再让我走一次";
    public static final String ACTION_DROPPED = "动作服务刚才断开了，我已重连，稍后再试一次";
    public static final String NOT_READY = "我现在还动不了，稍后再试一次";

    private MotionPolicy() {
    }

    public static boolean fallen(int posture) {
        return posture == FALLEN_SIDE || posture == FALLEN_BACK;
    }

    public static boolean obstacle(int distanceMm, int obstacleMm) {
        return distanceMm > 0 && distanceMm < Math.max(1, obstacleMm);
    }

    public static String lowBattery(int battery) {
        return "电量只剩 " + Math.max(0, battery) + "%，先给我充会儿电再做动作吧";
    }

    /** Reason to reject a move/turn before calling the vendor channel, or null when allowed. */
    public static String moveBlockReason(boolean charging, int battery, int distanceMm,
                                         int posture, int minBattery, int obstacleMm) {
        return moveBlockReason(charging, battery, distanceMm, posture, minBattery, obstacleMm, false);
    }

    public static String moveBlockReason(boolean charging, int battery, int distanceMm,
                                         int posture, int minBattery, int obstacleMm,
                                         boolean allowChargingMotion) {
        return moveBlockReason(charging, battery, distanceMm, posture, minBattery, obstacleMm,
                allowChargingMotion, false);
    }

    public static String moveBlockReason(boolean charging, int battery, int distanceMm,
                                         int posture, int minBattery, int obstacleMm,
                                         boolean allowChargingMotion, boolean postureStale) {
        if (charging && !allowChargingMotion) {
            return CHARGING_BLOCK;
        }
        int min = minBattery <= 0 ? DEFAULT_MIN_BATTERY : minBattery;
        if (battery >= 0 && battery < min) {
            return lowBattery(battery);
        }
        if (fallen(posture)) {
            return postureStale ? FALLEN_STALE_BLOCK : FALLEN_BLOCK;
        }
        if (obstacle(distanceMm, obstacleMm <= 0 ? DEFAULT_OBSTACLE_MM : obstacleMm)) {
            return OBSTACLE_BLOCK;
        }
        return null;
    }

    /**
     * Reason to reject a body action (wave / custom / builtin / dance) or null.
     * No IR check: small gestures and expressions must keep working on a sofa.
     */
    public static String actionBlockReason(boolean charging, int battery,
                                           int posture, int minBattery) {
        return actionBlockReason(charging, battery, posture, minBattery, false);
    }

    public static String actionBlockReason(boolean charging, int battery,
                                           int posture, int minBattery,
                                           boolean allowChargingMotion) {
        return actionBlockReason(charging, battery, posture, minBattery, allowChargingMotion, false);
    }

    public static String actionBlockReason(boolean charging, int battery,
                                           int posture, int minBattery,
                                           boolean allowChargingMotion, boolean postureStale) {
        if (charging && !allowChargingMotion) {
            return CHARGING_BLOCK;
        }
        int min = minBattery <= 0 ? DEFAULT_MIN_BATTERY : minBattery;
        if (battery >= 0 && battery < min) {
            return lowBattery(battery);
        }
        if (fallen(posture)) {
            return postureStale ? FALLEN_STALE_BLOCK : FALLEN_BLOCK;
        }
        return null;
    }

    /** Reload semantics: failed load retains the old value; successful load applies parsed (default false). */
    public static boolean applyAllowChargingConfig(boolean current, boolean parsed, boolean loadOk) {
        return loadOk ? parsed : current;
    }

    /** Compatibility with old backend configs: missing motion section or field defaults to false. */
    public static boolean parseAllowChargingMotion(boolean motionSectionPresent, boolean rawValue) {
        return motionSectionPresent && rawValue;
    }

    public static boolean isBusyCode(long code) {
        switch ((int) code) {
            case 102:
            case 104:
            case 105:
            case 106:
            case 403:
            case 408:
            case 409:
            case 500:
            case 1001:
            case 1101:
            case 1301:
            case 1302:
            case 1416:
                return true;
            default:
                return false;
        }
    }

    public static String moveDropHint(boolean reconnected) {
        return reconnected ? MOVE_DROPPED : SDK_OFFLINE;
    }

    public static String actionDropHint(boolean reconnected) {
        return reconnected ? ACTION_DROPPED : SDK_OFFLINE;
    }

    public static String moveFailure(boolean timedOut, long code) {
        if (timedOut) {
            return MOVE_TIMEOUT;
        }
        if (code == -2 || code == 1208) {
            return MOVE_LOW_BATTERY;
        }
        if (code == -3) {
            return FALLEN_BLOCK;
        }
        if (isBusyCode(code)) {
            return MOVE_BUSY;
        }
        return MOVE_FAILURE;
    }

    public static String actionFailure(boolean timedOut, long code) {
        if (timedOut) {
            return ACTION_TIMEOUT;
        }
        if (code == -2 || code == 1208) {
            return MOVE_LOW_BATTERY;
        }
        if (code == -3) {
            return FALLEN_BLOCK;
        }
        if (isBusyCode(code)) {
            return ACTION_BUSY;
        }
        return ACTION_FAILURE;
    }

    /** Raw English exception / "failed" must never reach TTS. */
    public static boolean isUnsafeRawText(String text) {
        if (text == null || text.trim().isEmpty()) {
            return true;
        }
        String lower = text.toLowerCase(java.util.Locale.ROOT);
        if (lower.contains("failed") || lower.contains("exception") || lower.contains("error")
                || lower.contains("timeout") || lower.contains("not ready") || lower.contains("null")
                || lower.contains("bad direction")) {
            return true;
        }
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c >= 0x4e00 && c <= 0x9fff) {
                return false;
            }
        }
        return true;
    }

    public static String safeMoveFailure(String raw) {
        return isUnsafeRawText(raw) ? MOVE_FAILURE : raw.trim();
    }

    public static String safeActionFailure(String raw) {
        return isUnsafeRawText(raw) ? ACTION_FAILURE : raw.trim();
    }
}
