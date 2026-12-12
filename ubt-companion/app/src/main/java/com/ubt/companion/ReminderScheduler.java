package com.ubt.companion;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;

import java.util.Calendar;
import java.util.List;
import java.util.Locale;

public final class ReminderScheduler {
    public static final String ACTION = "com.ubt.companion.REMIND";
    public static final String EXTRA_ID = "id";

    private ReminderScheduler() {
    }

    public static void schedule(Context ctx, Reminder r) {
        if (r == null || r.at <= 0) {
            return;
        }
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) {
            return;
        }
        PendingIntent pi = pending(ctx, r.id);
        try {
            am.setExact(AlarmManager.RTC_WAKEUP, r.at, pi);
        } catch (Throwable e) {
            am.set(AlarmManager.RTC_WAKEUP, r.at, pi);
        }
    }

    public static void cancel(Context ctx, long id) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am != null) {
            am.cancel(pending(ctx, id));
        }
    }

    public static void rescheduleAll(Context ctx) {
        long now = System.currentTimeMillis();
        List<Reminder> all = ReminderStore.list(ctx);
        for (Reminder r : all) {
            if (r.at <= now) {
                if (Reminder.REPEAT_NONE.equals(r.repeat)) {
                    ReminderStore.delete(ctx, r.id);
                    continue;
                }
                r.at = nextAt(r, now);
                ReminderStore.put(ctx, r);
            }
            schedule(ctx, r);
        }
    }

    public static long nextAt(Reminder r, long from) {
        if (Reminder.REPEAT_DAILY.equals(r.repeat)) {
            return from + 86_400_000L;
        }
        if (Reminder.REPEAT_WEEKDAYS.equals(r.repeat)) {
            Calendar c = Calendar.getInstance(Locale.CHINA);
            c.setTimeInMillis(from + 86_400_000L);
            int guard = 0;
            while (guard++ < 7 && (c.get(Calendar.DAY_OF_WEEK) == Calendar.SATURDAY
                    || c.get(Calendar.DAY_OF_WEEK) == Calendar.SUNDAY)) {
                c.add(Calendar.DAY_OF_MONTH, 1);
            }
            return c.getTimeInMillis();
        }
        return 0;
    }

    private static PendingIntent pending(Context ctx, long id) {
        Intent i = new Intent(ctx, ReminderReceiver.class);
        i.setAction(ACTION);
        i.putExtra(EXTRA_ID, id);
        int code = (int) (id ^ (id >>> 32));
        return PendingIntent.getBroadcast(ctx, code, i, PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
