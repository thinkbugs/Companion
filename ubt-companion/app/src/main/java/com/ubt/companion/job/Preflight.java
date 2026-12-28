package com.ubt.companion.job;

/** Motion gating rules from contract §4/§8.3/§13. Pure Java. */
public final class Preflight {

    public static final int FALLEN_SIDE = 7;
    public static final int FALLEN_BACK = 8;
    public static final int IR_BLOCK_MM = 400;
    public static final int MIN_BATTERY = 20;

    public static final class State {
        public boolean charging;
        public int battery = -1;
        public int posture = -1;
        public boolean postureStale;
        public boolean privacy;
        public int irMm = -1;
    }

    public static final class Decision {
        public final boolean ok;
        public final String code;
        public final String message;

        private Decision(boolean ok, String code, String message) {
            this.ok = ok;
            this.code = code;
            this.message = message;
        }

        public static Decision allow() {
            return new Decision(true, "ok", "");
        }

        public static Decision deny(String code, String message) {
            return new Decision(false, code, message);
        }
    }

    private Preflight() {
    }

    public static String postureName(int status) {
        switch (status) {
            case 1: return "站立";
            case 2: return "左弓步";
            case 3: return "右弓步";
            case 4: return "坐下";
            case 5: return "蹲下";
            case 6: return "跪下";
            case 7: return "侧躺";
            case 8: return "平躺";
            case 9: return "左劈叉";
            case 10: return "右劈叉";
            case 11: return "弯腰";
            default: return "未知";
        }
    }

    public static Decision checkMotion(State s, boolean forward) {
        if (s == null) {
            return Decision.deny("state_unavailable", "拿不到机器人状态，暂时不能做动作");
        }
        if (s.privacy) {
            return Decision.deny("privacy_on", "隐私模式已开启，请先关闭隐私模式再让我动");
        }
        if (s.charging) {
            return Decision.deny("charging", "正在充电，请拔掉充电线后再让我移动");
        }
        if (s.battery >= 0 && s.battery < MIN_BATTERY) {
            return Decision.deny("low_battery", "电量只有 " + s.battery
                    + "%，低于 " + MIN_BATTERY + "%，请先充电");
        }
        if (s.posture == FALLEN_SIDE || s.posture == FALLEN_BACK) {
            if (s.postureStale) {
                return Decision.deny("posture_stale", PosturePolicy.STALE_BLOCK);
            }
            return Decision.deny("fallen", "我现在是" + postureName(s.posture)
                    + "姿势，请先扶我站稳再下指令");
        }
        if (s.posture == 4 || s.posture == 5 || s.posture == 6
                || s.posture == 9 || s.posture == 10 || s.posture == 11) {
            return Decision.deny("posture_unstable", "我现在是" + postureName(s.posture)
                    + "姿势，请让我先站起来再移动");
        }
        if (forward && s.irMm > 0 && s.irMm < IR_BLOCK_MM) {
            return Decision.deny("obstacle", "前方障碍物只有 " + s.irMm
                    + " 毫米，请移开后再前进");
        }
        return Decision.allow();
    }
}
