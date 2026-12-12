package com.ubt.companion;

import java.util.Calendar;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Pure-Java parser for Chinese reminder utterances. Unit-testable without Android. */
public final class ReminderParser {
    public static final int NONE = 0;
    public static final int ADD = 1;
    public static final int QUERY = 2;
    public static final int DELETE = 3;

    public static final class Result {
        public int type = NONE;
        public long at;
        public String text = "";
        public String repeat = Reminder.REPEAT_NONE;
        public String match = "";
        public String error = "";
    }

    private static final Pattern RELATIVE = Pattern.compile(
            "(\\d{1,4})\\s*(秒钟|秒|分钟|分|小时|钟头|天|日)\\s*(?:之后|以后|后)?\\s*(?:提醒我|提醒)?\\s*(.*)");
    private static final Pattern ABSOLUTE = Pattern.compile(
            "(凌晨|早上|上午|中午|下午|傍晚|晚上)?\\s*(\\d{1,2})\\s*(?:点|时)\\s*(半|\\d{1,2})?\\s*分?\\s*(?:提醒我|提醒)?\\s*(.*)");

    private ReminderParser() {
    }

    public static Result parse(String raw, long now) {
        Result r = new Result();
        if (raw == null) {
            return r;
        }
        String q = normalize(raw.trim());
        if (q.isEmpty() || !q.contains("提醒") && !q.contains("闹钟")) {
            return r;
        }
        if (containsAny(q, "查一下", "查询", "查看", "有哪些", "多少", "列表", "还有什么")) {
            r.type = QUERY;
            return r;
        }
        if (containsAny(q, "删除", "取消", "删掉", "去掉")) {
            r.type = DELETE;
            String m = q;
            m = m.replaceFirst("^.*?(?:删除|取消|删掉|去掉)", "");
            m = m.replaceFirst("(?:的)?(?:提醒|闹钟).*$", "");
            r.match = m.trim();
            return r;
        }

        boolean daily = q.contains("每天") || q.contains("每日");
        boolean weekdays = q.contains("工作日");
        if (weekdays) {
            daily = false;
        }
        r.repeat = daily ? Reminder.REPEAT_DAILY
                : weekdays ? Reminder.REPEAT_WEEKDAYS : Reminder.REPEAT_NONE;

        String body = q.replace("每天", "").replace("每日", "").replace("工作日", "");

        Matcher rel = RELATIVE.matcher(body);
        if (rel.find()) {
            int amount;
            try {
                amount = Integer.parseInt(rel.group(1));
            } catch (Exception e) {
                amount = 0;
            }
            String unit = rel.group(2);
            long ms;
            if (unit.startsWith("秒")) {
                ms = amount * 1000L;
            } else if (unit.startsWith("分")) {
                ms = amount * 60_000L;
            } else if (unit.startsWith("小时") || unit.startsWith("钟头")) {
                ms = amount * 3_600_000L;
            } else {
                ms = amount * 86_400_000L;
            }
            r.at = now + ms;
            r.text = cleanText(rel.group(3));
            r.type = ADD;
            return r;
        }

        Matcher abs = ABSOLUTE.matcher(body);
        if (abs.find()) {
            int hour;
            try {
                hour = Integer.parseInt(abs.group(2));
            } catch (Exception e) {
                hour = -1;
            }
            if (hour >= 0 && hour <= 24) {
                String period = abs.group(1) == null ? "" : abs.group(1);
                int minute = 0;
                String mm = abs.group(3);
                if ("半".equals(mm)) {
                    minute = 30;
                } else if (mm != null && !mm.isEmpty()) {
                    try {
                        minute = Integer.parseInt(mm);
                    } catch (Exception ignored) {
                    }
                }
                boolean pm = period.contains("下午") || period.contains("傍晚") || period.contains("晚上");
                boolean noon = period.contains("中午");
                if (pm && hour < 12) {
                    hour += 12;
                } else if (noon && hour < 11) {
                    hour += 12;
                }
                Calendar c = Calendar.getInstance(Locale.CHINA);
                c.setTimeInMillis(now);
                c.set(Calendar.HOUR_OF_DAY, Math.min(23, hour));
                c.set(Calendar.MINUTE, Math.min(59, minute));
                c.set(Calendar.SECOND, 0);
                c.set(Calendar.MILLISECOND, 0);
                if (c.getTimeInMillis() <= now) {
                    c.add(Calendar.DAY_OF_MONTH, 1);
                }
                if (weekdays) {
                    while (c.get(Calendar.DAY_OF_WEEK) == Calendar.SATURDAY
                            || c.get(Calendar.DAY_OF_WEEK) == Calendar.SUNDAY) {
                        c.add(Calendar.DAY_OF_MONTH, 1);
                    }
                }
                r.at = c.getTimeInMillis();
                r.text = cleanText(abs.group(4));
                r.type = ADD;
                return r;
            }
        }

        // "提醒我喝水" without time is not schedulable.
        r.error = "缺少时间";
        return r;
    }

    private static String normalize(String s) {
        StringBuilder b = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c >= '０' && c <= '９') {
                b.append((char) ('0' + (c - '０')));
            } else if (c == '：') {
                b.append(':');
            } else {
                b.append(c);
            }
        }
        return b.toString();
    }

    private static String cleanText(String s) {
        if (s == null) {
            return "时间到了";
        }
        String t = s.trim();
        t = t.replaceAll("^[，,。.！!？?、：:\\s]+", "");
        t = t.replaceAll("(?:提醒我|提醒|闹钟)$", "").trim();
        t = t.replaceAll("[。.！!]+$", "").trim();
        return t.isEmpty() ? "时间到了" : t;
    }

    private static boolean containsAny(String s, String... keys) {
        for (String k : keys) {
            if (s.contains(k)) {
                return true;
            }
        }
        return false;
    }
}
