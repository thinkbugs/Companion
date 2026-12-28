package com.ubt.companion.job;

/** Pure telephony naming and dial eligibility rules (0.9.156). */
public final class TelephonyPolicy {
    private TelephonyPolicy() {
    }

    public static String simStateName(int state) {
        switch (state) {
            case 0: return "SIM_STATE_UNKNOWN";
            case 1: return "SIM_STATE_ABSENT";
            case 2: return "SIM_STATE_PIN_REQUIRED";
            case 3: return "SIM_STATE_PUK_REQUIRED";
            case 4: return "SIM_STATE_NETWORK_LOCKED";
            case 5: return "SIM_STATE_READY";
            case 6: return "SIM_STATE_NOT_READY";
            case 7: return "SIM_STATE_PERM_DISABLED";
            case 8: return "SIM_STATE_CARD_IO_ERROR";
            default: return "UNKNOWN_" + state;
        }
    }

    public static String phoneTypeName(int type) {
        switch (type) {
            case 0: return "PHONE_TYPE_NONE";
            case 1: return "PHONE_TYPE_GSM";
            case 2: return "PHONE_TYPE_CDMA";
            case 3: return "PHONE_TYPE_SIP";
            default: return "UNKNOWN_" + type;
        }
    }

    public static String dataStateName(int state) {
        switch (state) {
            case 0: return "DATA_DISCONNECTED";
            case 1: return "DATA_CONNECTING";
            case 2: return "DATA_CONNECTED";
            case 3: return "DATA_SUSPENDED";
            case 4: return "DATA_DISCONNECTING";
            default: return "UNKNOWN_" + state;
        }
    }

    public static String callStateName(int state) {
        switch (state) {
            case 0: return "CALL_STATE_IDLE";
            case 1: return "CALL_STATE_RINGING";
            case 2: return "CALL_STATE_OFFHOOK";
            default: return "UNKNOWN_" + state;
        }
    }

    public static String serviceStateName(int state) {
        switch (state) {
            case 0: return "STATE_IN_SERVICE";
            case 1: return "STATE_OUT_OF_SERVICE";
            case 2: return "STATE_EMERGENCY_ONLY";
            case 3: return "STATE_POWER_OFF";
            default: return "UNKNOWN_" + state;
        }
    }

    public static String networkTypeName(int type) {
        switch (type) {
            case 0: return "NETWORK_TYPE_UNKNOWN";
            case 1: return "NETWORK_TYPE_GPRS";
            case 2: return "NETWORK_TYPE_EDGE";
            case 3: return "NETWORK_TYPE_UMTS";
            case 4: return "NETWORK_TYPE_CDMA";
            case 5: return "NETWORK_TYPE_EVDO_0";
            case 6: return "NETWORK_TYPE_EVDO_A";
            case 7: return "NETWORK_TYPE_1xRTT";
            case 8: return "NETWORK_TYPE_HSDPA";
            case 9: return "NETWORK_TYPE_HSUPA";
            case 10: return "NETWORK_TYPE_HSPA";
            case 11: return "NETWORK_TYPE_IDEN";
            case 12: return "NETWORK_TYPE_EVDO_B";
            case 13: return "NETWORK_TYPE_LTE";
            case 14: return "NETWORK_TYPE_EHRPD";
            case 15: return "NETWORK_TYPE_HSPAP";
            case 16: return "NETWORK_TYPE_GSM";
            case 17: return "NETWORK_TYPE_TD_SCDMA";
            case 18: return "NETWORK_TYPE_IWLAN";
            case 19: return "NETWORK_TYPE_LTE_CA";
            default: return "UNKNOWN_" + type;
        }
    }

    public static boolean isValidNumber(String number) {
        if (number == null) {
            return false;
        }
        String n = number.trim();
        return n.matches("[+0-9*#,;]{3,24}");
    }

    /**
     * Returns a Chinese reason when dialing must be rejected, or null when telephony,
     * voice capability, CALL_PHONE permission and number format all permit dialing.
     */
    public static String dialBlockReason(boolean hasTelephony, boolean voiceCapable,
                                         boolean callPermission, String number) {
        if (!hasTelephony) {
            return "本机没有蜂窝电话能力（无 Telephony 电话栈）";
        }
        if (!voiceCapable) {
            return "本机不支持语音通话（无语音通话能力，可能仅数据/IoT SIM）";
        }
        if (!callPermission) {
            return "未授予 CALL_PHONE 权限，无法拨号";
        }
        if (!isValidNumber(number)) {
            return "号码格式无效（仅支持数字、+、*、#、逗号或分号，长度3-24）";
        }
        return null;
    }
}
