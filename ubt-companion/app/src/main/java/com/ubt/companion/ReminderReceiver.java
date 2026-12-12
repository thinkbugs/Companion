package com.ubt.companion;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;

public class ReminderReceiver extends BroadcastReceiver {
    private static final String TAG = "UbRemind";
    private static final String CHANNEL_ID = "reminders";

    @Override
    public void onReceive(Context context, Intent intent) {
        long id = intent == null ? 0 : intent.getLongExtra(ReminderScheduler.EXTRA_ID, 0);
        Reminder r = ReminderStore.get(context, id);
        if (r == null) {
            Log.w(TAG, "reminder gone id=" + id);
            return;
        }
        Log.i(TAG, "fire id=" + id + " text=" + r.text);
        CompanionService.setScreen("提醒：" + r.text);
        Intent svc = new Intent(context, CompanionService.class);
        svc.setAction(CompanionService.ACTION_START);
        try {
            context.startService(svc);
        } catch (Exception ignored) {
        }
        CloudAgent.sayNow("提醒你：" + r.text);
        notify(context, r);
        long now = System.currentTimeMillis();
        if (Reminder.REPEAT_NONE.equals(r.repeat)) {
            ReminderStore.delete(context, r.id);
        } else {
            r.at = ReminderScheduler.nextAt(r, Math.max(now, r.at));
            ReminderStore.put(context, r);
            ReminderScheduler.schedule(context, r);
        }
    }

    private void notify(Context ctx, Reminder r) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) {
                return;
            }
            Notification.Builder b;
            if (Build.VERSION.SDK_INT >= 26) {
                if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                    nm.createNotificationChannel(new NotificationChannel(
                            CHANNEL_ID, "提醒", NotificationManager.IMPORTANCE_HIGH));
                }
                b = new Notification.Builder(ctx, CHANNEL_ID);
            } else {
                b = new Notification.Builder(ctx);
            }
            Intent open = new Intent(ctx, DisplayActivity.class);
            open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent pi = PendingIntent.getActivity(ctx, (int) r.id, open, PendingIntent.FLAG_UPDATE_CURRENT);
            b.setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle("云班长提醒")
                    .setContentText(r.text)
                    .setAutoCancel(true)
                    .setContentIntent(pi);
            nm.notify((int) (r.id & 0x7fffffff), b.build());
        } catch (Exception e) {
            Log.w(TAG, "notify: " + e.getMessage());
        }
    }
}
