package com.ubt.companion;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

public final class ReminderStore {
    private static final String PREFS = "ubt_reminders";
    private static final String KEY = "items";

    private ReminderStore() {
    }

    private static SharedPreferences sp(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static synchronized List<Reminder> list(Context ctx) {
        List<Reminder> out = new ArrayList<Reminder>();
        try {
            JSONArray arr = new JSONArray(sp(ctx).getString(KEY, "[]"));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o != null) {
                    out.add(Reminder.fromJson(o));
                }
            }
        } catch (Exception ignored) {
        }
        Collections.sort(out, new Comparator<Reminder>() {
            @Override
            public int compare(Reminder a, Reminder b) {
                return Long.compare(a.at, b.at);
            }
        });
        return out;
    }

    public static synchronized Reminder get(Context ctx, long id) {
        for (Reminder r : list(ctx)) {
            if (r.id == id) {
                return r;
            }
        }
        return null;
    }

    public static synchronized void put(Context ctx, Reminder reminder) {
        List<Reminder> all = list(ctx);
        boolean replaced = false;
        for (int i = 0; i < all.size(); i++) {
            if (all.get(i).id == reminder.id) {
                all.set(i, reminder);
                replaced = true;
                break;
            }
        }
        if (!replaced) {
            all.add(reminder);
        }
        save(ctx, all);
    }

    public static synchronized boolean delete(Context ctx, long id) {
        List<Reminder> all = list(ctx);
        boolean removed = false;
        for (int i = all.size() - 1; i >= 0; i--) {
            if (all.get(i).id == id) {
                all.remove(i);
                removed = true;
            }
        }
        if (removed) {
            save(ctx, all);
        }
        return removed;
    }

    private static void save(Context ctx, List<Reminder> all) {
        JSONArray arr = new JSONArray();
        for (Reminder r : all) {
            arr.put(r.toJson());
        }
        sp(ctx).edit().putString(KEY, arr.toString()).apply();
    }
}
