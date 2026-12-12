package com.ubt.companion;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.view.View;
import android.view.WindowManager;
import android.widget.TextView;

/** Full-screen assistant face with live captions. */
public class DisplayActivity extends Activity {
    private FaceView face;
    private TextView caption;
    private TextView status;
    private final Handler handler = new Handler();

    private final Runnable refresh = new Runnable() {
        @Override
        public void run() {
            String text = CompanionService.SCREEN_TEXT;
            caption.setText(text == null ? "" : text);
            String info = CompanionService.STATUS;
            int level = batteryLevel();
            if (level >= 0) {
                info += "  |  电量 " + level + "%";
            }
            status.setText(info);
            if (text != null && text.startsWith("（打断）")) {
                face.setState(FaceView.INTERRUPTED);
            } else if (text != null && text.startsWith("你说")) {
                face.setState(FaceView.LISTENING);
            } else if (text != null && text.startsWith("云班长：")) {
                face.setState(FaceView.SPEAKING);
            } else {
                face.setState(FaceView.IDLE);
            }
            handler.postDelayed(this, 500);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_display);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        face = (FaceView) findViewById(R.id.face);
        caption = findViewById(R.id.caption);
        status = findViewById(R.id.status);
        findViewById(R.id.gear).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startActivity(new Intent(DisplayActivity.this, MainActivity.class));
            }
        });
        if (!CompanionService.RUNNING) {
            Intent auto = new Intent(this, CompanionService.class);
            auto.setAction(CompanionService.ACTION_START);
            startService(auto);
        }
        if (android.os.Build.VERSION.SDK_INT >= 23
                && (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)
                != android.content.pm.PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(android.Manifest.permission.CAMERA)
                != android.content.pm.PackageManager.PERMISSION_GRANTED)) {
            requestPermissions(new String[]{
                    android.Manifest.permission.RECORD_AUDIO,
                    android.Manifest.permission.CAMERA}, 7);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        handler.post(refresh);
    }

    @Override
    protected void onPause() {
        super.onPause();
        handler.removeCallbacks(refresh);
    }

    private int batteryLevel() {
        try {
            Intent i = registerReceiver(null, new android.content.IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (i == null) {
                return -1;
            }
            int level = i.getIntExtra(android.os.BatteryManager.EXTRA_LEVEL, -1);
            int scale = i.getIntExtra(android.os.BatteryManager.EXTRA_SCALE, -1);
            if (level < 0 || scale <= 0) {
                return -1;
            }
            return level * 100 / scale;
        } catch (Exception e) {
            return -1;
        }
    }
}
