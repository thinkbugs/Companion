package com.ubt.companion;

import org.json.JSONObject;

public final class Reminder {
    public static final String REPEAT_NONE = "none";
    public static final String REPEAT_DAILY = "daily";
    public static final String REPEAT_WEEKDAYS = "weekdays";

    public long id;
    public long at;
    public String text;
    public String repeat;

    public Reminder() {
        repeat = REPEAT_NONE;
    }

    public Reminder(long id, long at, String text, String repeat) {
        this.id = id;
        this.at = at;
        this.text = text == null ? "" : text;
        this.repeat = repeat == null ? REPEAT_NONE : repeat;
    }

    public JSONObject toJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("id", id);
            o.put("at", at);
            o.put("text", text);
            o.put("repeat", repeat);
        } catch (Exception ignored) {
        }
        return o;
    }

    public static Reminder fromJson(JSONObject o) {
        Reminder r = new Reminder();
        r.id = o.optLong("id", 0);
        r.at = o.optLong("at", 0);
        r.text = o.optString("text", "");
        r.repeat = o.optString("repeat", REPEAT_NONE);
        return r;
    }
}
