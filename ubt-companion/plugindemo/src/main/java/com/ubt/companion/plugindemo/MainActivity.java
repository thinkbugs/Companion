package com.ubt.companion.plugindemo;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.TextView;

public class MainActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        TextView tv = new TextView(this);
        tv.setText("云班长插件演示\n版本 1.0\n已通过签名门禁安装，可由控制台分发。");
        tv.setTextSize(22);
        tv.setGravity(Gravity.CENTER);
        tv.setTextColor(Color.WHITE);
        setContentView(tv);
    }
}
