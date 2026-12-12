package com.ubt.companion;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;

public class MainActivity extends Activity {

    private TextView screenText;
    private TextView status;
    private EditText port;
    private Button toggle;
    private final Handler handler = new Handler();

    private final Runnable refresh = new Runnable() {
        @Override
        public void run() {
            screenText.setText(CompanionService.SCREEN_TEXT);
            String info = CompanionService.STATUS;
            if (WebConsole.URL != null && !WebConsole.URL.isEmpty()) {
                info += "\n" + WebConsole.URL;
            }
            if (CompanionService.RUNNING && !CompanionService.CLIENT_INFO.isEmpty()) {
                info += "  |  PC " + CompanionService.CLIENT_INFO;
            }
            status.setText(info);
            toggle.setText(CompanionService.RUNNING ? "停止服务" : "启动服务");
            handler.postDelayed(this, 1000);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        screenText = findViewById(R.id.screen_text);
        status = findViewById(R.id.status);
        port = findViewById(R.id.port);
        toggle = findViewById(R.id.toggle);

        port.setText(String.valueOf(Config.port(this)));

        handleIntent(getIntent());

        toggle.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (CompanionService.RUNNING) {
                    Intent stop = new Intent(MainActivity.this, CompanionService.class);
                    stop.setAction(CompanionService.ACTION_STOP);
                    startService(stop);
                } else {
                    int p = parsePort();
                    Config.setPort(MainActivity.this, p);
                    Intent start = new Intent(MainActivity.this, CompanionService.class);
                    start.setAction(CompanionService.ACTION_START);
                    startService(start);
                }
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
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleIntent(intent);
    }

    private void handleIntent(Intent intent) {
        if (intent == null) {
            return;
        }
        String provisionKey = intent.getStringExtra("device_key");
        if (provisionKey != null && !provisionKey.isEmpty()) {
            String base = intent.getStringExtra("cloud_base");
            String sn = intent.getStringExtra("robot_sn");
            Config.setCloud(this,
                    base == null || base.isEmpty() ? Config.cloudBase(this) : base,
                    sn == null || sn.isEmpty() ? Config.robotSn(this) : sn,
                    provisionKey);
        }
        String askText = intent.getStringExtra("ask_text");
        if (askText != null && !askText.isEmpty()) {
            CloudAgent.debugAsk(askText);
        }
        if (intent.hasExtra("ignore_low_battery")) {
            Config.setDevIgnoreLowBattery(this, intent.getBooleanExtra("ignore_low_battery", false));
        }
        String fakeAsr = intent.getStringExtra("fake_asr");
        if (fakeAsr != null && !fakeAsr.isEmpty()) {
            CloudAgent.debugAsr(fakeAsr);
        }
        String updateUrl = intent.getStringExtra("update_url");
        if (updateUrl != null) {
            Config.setUpdateUrl(this, updateUrl);
        }
        String hubUrl = intent.getStringExtra("agent_hub_url");
        if (hubUrl != null) {
            Config.setAgentHubUrl(this, hubUrl);
        }
        String hubToken = intent.getStringExtra("agent_hub_token");
        if (hubToken != null) {
            Config.setAgentHubToken(this, hubToken);
        }
        if (intent.getBooleanExtra("listen_once", false)) {
            CloudAgent.debugListen();
        }
        int probeSecs = intent.getIntExtra("probe_record", 0);
        if (probeSecs > 0) {
            String probePath = intent.getStringExtra("probe_record_path");
            ProbeAudio.record(probeSecs, probePath == null || probePath.isEmpty() ? "/sdcard/ubt_probe.pcm" : probePath);
        }
        String playPath = intent.getStringExtra("probe_play");
        if (playPath != null && !playPath.isEmpty()) {
            ProbeAudio.play(playPath);
        }
    }

    private int parsePort() {        try {
            int p = Integer.parseInt(port.getText().toString().trim());
            if (p > 0 && p < 65536) {
                return p;
            }
        } catch (NumberFormatException ignored) {
        }
        return Config.DEFAULT_PORT;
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
}
