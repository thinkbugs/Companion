package com.ubt.companion.job;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Pure parsing/formatting for conversational YOLO vision replies (0.9.170). */
public final class VisionChatPolicy {
    public static final double MIN_CONF = 0.35;
    public static final int MAX_ITEMS = 6;
    public static final long THROTTLE_MS = 3000L;

    public static final class Intent {
        public final boolean matched;
        public final boolean targetQuery;
        public final String target;
        public final String raw;

        Intent(boolean matched, boolean targetQuery, String target, String raw) {
            this.matched = matched;
            this.targetQuery = targetQuery;
            this.target = target == null ? "" : target;
            this.raw = raw == null ? "" : raw;
        }
    }

    public static final class Detection {
        public final String label;
        public final double conf;
        public final int centerX;
        public final int centerY;
        public final boolean hasCenter;

        public Detection(String label, double conf, int centerX, int centerY, boolean hasCenter) {
            this.label = label == null ? "" : label;
            this.conf = conf;
            this.centerX = centerX;
            this.centerY = centerY;
            this.hasCenter = hasCenter;
        }
    }

    private static final Intent NONE = new Intent(false, false, "", "");
    private static final Map<String, String> ZH = new HashMap<String, String>();

    static {
        String[][] pairs = {
                {"person", "人"}, {"bicycle", "自行车"}, {"car", "汽车"}, {"motorcycle", "摩托车"},
                {"airplane", "飞机"}, {"bus", "公交车"}, {"train", "火车"}, {"truck", "卡车"},
                {"boat", "船"}, {"traffic light", "红绿灯"}, {"fire hydrant", "消防栓"},
                {"stop sign", "停车标志"}, {"parking meter", "停车计时器"}, {"bench", "长椅"},
                {"bird", "鸟"}, {"cat", "猫"}, {"dog", "狗"}, {"horse", "马"}, {"sheep", "羊"},
                {"cow", "牛"}, {"elephant", "大象"}, {"bear", "熊"}, {"zebra", "斑马"},
                {"giraffe", "长颈鹿"}, {"backpack", "背包"}, {"umbrella", "雨伞"},
                {"handbag", "手提包"}, {"tie", "领带"}, {"suitcase", "行李箱"},
                {"frisbee", "飞盘"}, {"skis", "滑雪板"}, {"snowboard", "单板滑雪板"},
                {"sports ball", "球"}, {"kite", "风筝"}, {"baseball bat", "棒球棒"},
                {"baseball glove", "棒球手套"}, {"skateboard", "滑板"}, {"surfboard", "冲浪板"},
                {"tennis racket", "网球拍"}, {"bottle", "瓶子"}, {"wine glass", "高脚杯"},
                {"cup", "杯子"}, {"fork", "叉子"}, {"knife", "刀"}, {"spoon", "勺子"},
                {"bowl", "碗"}, {"banana", "香蕉"}, {"apple", "苹果"}, {"sandwich", "三明治"},
                {"orange", "橙子"}, {"broccoli", "西兰花"}, {"carrot", "胡萝卜"},
                {"hot dog", "热狗"}, {"pizza", "披萨"}, {"donut", "甜甜圈"}, {"cake", "蛋糕"},
                {"chair", "椅子"}, {"couch", "沙发"}, {"potted plant", "盆栽"}, {"bed", "床"},
                {"dining table", "餐桌"}, {"toilet", "马桶"}, {"tv", "屏幕"}, {"laptop", "笔记本电脑"},
                {"mouse", "鼠标"}, {"remote", "遥控器"}, {"keyboard", "键盘"},
                {"cell phone", "手机"}, {"microwave", "微波炉"}, {"oven", "烤箱"},
                {"toaster", "烤面包机"}, {"sink", "水槽"}, {"refrigerator", "冰箱"},
                {"book", "书"}, {"clock", "时钟"}, {"vase", "花瓶"}, {"scissors", "剪刀"},
                {"teddy bear", "玩具熊"}, {"hair drier", "吹风机"}, {"toothbrush", "牙刷"},
                {"phone_stand", "手机支架"}
        };
        for (String[] p : pairs) {
            ZH.put(p[0], p[1]);
        }
    }

    private VisionChatPolicy() {
    }

    public static Intent parseIntent(String text) {
        if (text == null) {
            return NONE;
        }
        String raw = text.trim();
        if (raw.isEmpty()) {
            return NONE;
        }
        String compact = raw.replaceAll("[\\s\\p{P}\\p{S}]+", "");
        if (compact.isEmpty()) {
            return NONE;
        }
        // General "what do you see" phrases.
        String[] general = {
                "你看到什么", "你看见了什么", "你能看到什么", "你能看见什么", "你看得见什么",
                "前面有什么", "前面是什么", "前面都有什么", "前面有什么东西", "前面是什么东西",
                "你看看这是什么", "看看这是什么", "这是什么", "识别一下", "帮我看看前面",
                "看看前面", "你看看前面", "帮我看看这是什么", "周围有什么", "眼前有什么",
                "你看看前面有什么", "前面有啥", "看到什么了"
        };
        for (String g : general) {
            if (compact.equals(g) || compact.contains(g)) {
                return new Intent(true, false, "", raw);
            }
        }
        String s = compact.replaceFirst("^(请问|麻烦你|麻烦|请|帮我)+", "");
        s = s.replaceAll("(吗|呢|么|啊|呀|吧)+$", "");
        String target = null;
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("^(?:我)?前面(?:有没有|有|能看到|看得见|看见|是)(.+)$").matcher(s);
        if (m.matches()) {
            target = m.group(1);
        }
        if (target == null) {
            m = java.util.regex.Pattern
                    .compile("^(?:你)?(?:能|可以)?(?:看得到|看得见|看见|看到|识别到|识别|发现)(.+)$").matcher(s);
            if (m.matches()) {
                target = m.group(1);
            }
        }
        if (target == null) {
            m = java.util.regex.Pattern.compile("^有没有(.+)$").matcher(s);
            if (m.matches()) {
                target = m.group(1);
            }
        }
        if (target == null) {
            return NONE;
        }
        target = target.replaceAll("^(前面的|前面|一个|一下|个)+", "").trim();
        target = target.replaceAll("(吗|呢|么|啊|呀|吧)+$", "").trim();
        if (target.isEmpty()) {
            return NONE;
        }
        if ("什么".equals(target) || "啥".equals(target) || "什么东西".equals(target)
                || "啥东西".equals(target) || "哪些东西".equals(target)) {
            return new Intent(true, false, "", raw);
        }
        return new Intent(true, true, target, raw);
    }

    public static boolean throttleOk(long lastAttemptAt, long now) {
        return lastAttemptAt <= 0 || now - lastAttemptAt >= THROTTLE_MS;
    }

    /** Pure capture gate: privacy / active call / 3s throttle. Empty string means capture allowed. */
    public static String captureBlockReason(boolean privacy, boolean callActive,
                                            long lastAttemptAt, long now) {
        if (privacy) {
            return "privacy";
        }
        if (callActive) {
            return "call_active";
        }
        if (!throttleOk(lastAttemptAt, now)) {
            return "throttled";
        }
        return "";
    }

    /** Chinese-only failure speech for vision detect HTTP/network failures. */
    public static String errorSpeech(int http, String code) {
        if ("timeout".equals(code)) {
            return "视觉服务响应超时，我没看到内容。";
        }
        if (http == 404 || http == 501) {
            return "后台视觉服务暂时不可用，我没看到内容。";
        }
        if (http == 401 || http == 403) {
            return "视觉服务鉴权失败，我没看到内容。";
        }
        if (http == 400) {
            return "视觉请求被拒绝，我没看到内容。";
        }
        return "视觉服务暂时连不上，我没看到内容。";
    }

    public static String zhName(String label) {
        String key = label == null ? "" : label.trim().toLowerCase(Locale.ROOT);
        String zh = ZH.get(key);
        return zh == null ? key : zh;
    }

    public static List<Detection> filter(List<Detection> raw) {
        List<Detection> out = new ArrayList<Detection>();
        if (raw == null) {
            return out;
        }
        Collections.sort(out, new Comparator<Detection>() {
            @Override
            public int compare(Detection a, Detection b) {
                return Double.compare(b.conf, a.conf);
            }
        });
        Map<String, Detection> best = new HashMap<String, Detection>();
        Map<String, Integer> counts = new HashMap<String, Integer>();
        for (Detection d : raw) {
            if (d == null || d.label == null || d.label.trim().isEmpty()) {
                continue;
            }
            if (d.conf < MIN_CONF) {
                continue;
            }
            String key = zhName(d.label) + "|" + d.label.trim().toLowerCase(Locale.ROOT);
            Detection prev = best.get(key);
            if (prev == null || d.conf > prev.conf) {
                best.put(key, d);
            }
            Integer c = counts.get(key);
            counts.put(key, c == null ? 1 : c + 1);
        }
        for (Map.Entry<String, Detection> e : best.entrySet()) {
            out.add(e.getValue());
        }
        Collections.sort(out, new Comparator<Detection>() {
            @Override
            public int compare(Detection a, Detection b) {
                return Double.compare(b.conf, a.conf);
            }
        });
        if (out.size() > MAX_ITEMS) {
            out = new ArrayList<Detection>(out.subList(0, MAX_ITEMS));
        }
        return out;
    }

    public static String position(int centerX, int frameWidth, boolean hasCenter) {
        if (!hasCenter || centerX < 0 || frameWidth <= 0) {
            return "";
        }
        double r = (double) centerX / (double) frameWidth;
        if (r < 0.35) {
            return "左边";
        }
        if (r > 0.65) {
            return "右边";
        }
        return "中间";
    }

    private static boolean isSelfTarget(String target) {
        String t = target == null ? "" : target.trim().toLowerCase(Locale.ROOT);
        return "我".equals(t) || "我自己".equals(t) || "自己".equals(t)
                || "me".equals(t) || "myself".equals(t);
    }

    private static boolean targetMatches(Detection d, String target) {
        if (d == null || target == null) {
            return false;
        }
        String t = target.trim().toLowerCase(Locale.ROOT);
        String en = d.label.trim().toLowerCase(Locale.ROOT);
        String zh = zhName(d.label);
        if (t.isEmpty()) {
            return false;
        }
        if (isSelfTarget(target)) {
            return "person".equals(en) || "人".equals(zh) || "我".equals(en);
        }
        if (t.contains("支架") && !zh.contains("支架") && !en.contains("支架")) {
            return false;
        }
        if (t.equals(zh) || t.equals(en)) {
            return true;
        }
        if (zh.contains(t) || en.contains(t)) {
            return true;
        }
        if (t.contains(zh) && t.length() <= zh.length() + 1) {
            return true;
        }
        if (t.contains(en) && t.length() <= en.length() + 1) {
            return true;
        }
        if (("tv".equals(en) || zh.contains("屏幕"))
                && (t.contains("屏幕") || t.contains("电视") || t.contains("显示器"))) {
            return true;
        }
        if (("cell phone".equals(en) || zh.contains("手机"))
                && (t.contains("手机") || t.contains("电话"))) {
            return true;
        }
        if (("cup".equals(en) || zh.contains("杯子"))
                && (t.contains("杯子") || "杯".equals(t))) {
            return true;
        }
        return false;
    }

    private static String item(Detection d, int frameWidth) {
        int pct = (int) Math.round(d.conf * 100);
        if (pct < 0) {
            pct = 0;
        }
        if (pct > 100) {
            pct = 100;
        }
        String pos = position(d.centerX, frameWidth, d.hasCenter);
        return zhName(d.label) + "（" + pct + "%" + (pos.isEmpty() ? "" : "，" + pos) + "）";
    }

    private static String joinItems(List<Detection> list, int frameWidth, Detection skip) {
        StringBuilder sb = new StringBuilder();
        for (Detection d : list) {
            if (d == skip) {
                continue;
            }
            if (sb.length() > 0) {
                sb.append("、");
            }
            sb.append(item(d, frameWidth));
        }
        return sb.toString();
    }

    public static String formatReply(List<Detection> raw, int frameWidth, boolean targetQuery,
                                     String target, int irMm) {
        List<Detection> filtered = filter(raw);
        boolean hadAny = raw != null && !raw.isEmpty();
        String ir = irMm > 0 ? "红外距离约" + irMm + "毫米。" : "";
        if (targetQuery && target != null && !target.trim().isEmpty()) {
            boolean self = isSelfTarget(target);
            Detection hit = null;
            for (Detection d : filtered) {
                if (targetMatches(d, target)) {
                    hit = d;
                    break;
                }
            }
            if (hit != null) {
                String msg = (self ? "看见你了，画面里看到" : "看到了") + item(hit, frameWidth);
                String others = joinItems(filtered, frameWidth, hit);
                if (!others.isEmpty()) {
                    msg += "；还看到：" + others;
                }
                return msg + "。" + ir;
            }
            if (self) {
                if (filtered.isEmpty()) {
                    if (hadAny) {
                        return "没太看清，识别置信度比较低，没看见你。";
                    }
                    return "没看见你，前面也没有看到能认出来的东西。" + ir;
                }
                return "没看见你。我看到：" + joinItems(filtered, frameWidth, null) + "。" + ir;
            }
            if (filtered.isEmpty()) {
                if (hadAny) {
                    return "没太看清，识别置信度比较低，没有识别到" + target.trim() + "。" + ir;
                }
                return "没有识别到" + target.trim() + "，前面也没有看到能认出来的东西。" + ir;
            }
            return "没有识别到" + target.trim() + "。我看到：" + joinItems(filtered, frameWidth, null)
                    + "。" + ir;
        }
        if (filtered.isEmpty()) {
            if (hadAny) {
                return "没太看清前面有什么，识别置信度比较低，可以让我靠近一点再试一次。";
            }
            return "前面没有看到能认出来的东西。";
        }
        return "前面看到：" + joinItems(filtered, frameWidth, null) + "。" + ir;
    }
}
