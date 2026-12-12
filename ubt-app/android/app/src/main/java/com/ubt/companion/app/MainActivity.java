package com.ubt.companion.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {
    private static final int REQ_PICK = 2001;
    private static final int REQ_MIC = 2002;
    private static final int REQ_RECORD = 2003;

    private WebView web;
    private Bridge bridge;
    private WavRecorder recorder;
    private final Handler ui = new Handler(Looper.getMainLooper());

    private FrameLayout nav;
    private TextView navTitle;
    private ImageView navBack;
    private LinearLayout tabBar;
    private ImageView splash;
    private String chromeJson;
    private int chromeColor = 0xFF12241F;
    private boolean chromeLightBar = false;

    private final List<Tab> tabs = new ArrayList<Tab>();
    private int selectedTab = -1;

    private String pendingPickId = null;
    private final List<String> pendingMicIds = new ArrayList<String>();
    private int[] pendingRecord = null;

    private static class Tab {
        String path;
        View root;
        ImageView icon;
        TextView label;
        Bitmap on;
        Bitmap off;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        recorder = new WavRecorder();

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xFFF4F0E6);
        final long launchAt = android.os.SystemClock.uptimeMillis();

        nav = buildNav();
        root.addView(nav, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)));

        web = new WebView(this);
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        web.requestFocus();
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setUserAgentString(s.getUserAgentString() + " UbtCompanionShell/0.20.0");
        web.setBackgroundColor(0xFFF4F0E6);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                long wait = Math.max(0, 1300 - (android.os.SystemClock.uptimeMillis() - launchAt));
                ui.postDelayed(new Runnable() {
                    public void run() { hideSplash(); }
                }, wait);
            }

            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                hideSplash();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(android.webkit.ConsoleMessage msg) {
                android.util.Log.d("UbtShell", msg.message() + " @" + msg.lineNumber());
                return true;
            }
        });
        boolean debuggable = (getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (Build.VERSION.SDK_INT >= 19) WebView.setWebContentsDebuggingEnabled(debuggable);

        bridge = new Bridge(this, web, recorder);
        web.addJavascriptInterface(bridge, "Android");

        root.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        tabBar = new LinearLayout(this);
        tabBar.setOrientation(LinearLayout.HORIZONTAL);
        tabBar.setBackgroundColor(0xFFFFFFFF);
        tabBar.setVisibility(View.GONE);
        tabBar.setElevation(dp(8));
        root.addView(tabBar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56)));

        FrameLayout outer = new FrameLayout(this);
        outer.addView(root, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        splash = new ImageView(this);
        splash.setScaleType(ImageView.ScaleType.CENTER_CROP);
        splash.setImageResource(R.drawable.splash);
        splash.setBackgroundColor(0xFF9FC7F2);
        splash.setClickable(true);
        outer.addView(splash, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(outer);

        Window w = getWindow();
        w.setStatusBarColor(0xFF9FC7F2);
        w.getDecorView().setSystemUiVisibility(w.getDecorView().getSystemUiVisibility() | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        w.setNavigationBarColor(0xFFF4F0E6);
        if (Build.VERSION.SDK_INT >= 26) {
            w.getDecorView().setSystemUiVisibility(w.getDecorView().getSystemUiVisibility() & ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        }
        ui.postDelayed(new Runnable() {
            public void run() { hideSplash(); }
        }, 6000);

        web.loadUrl("file:///android_asset/www/index.html");
    }

    private void hideSplash() {
        if (splash == null || splash.getVisibility() != View.VISIBLE) return;
        // A view with a lingering animation can still claim touches even when
        // GONE (canReceivePointerEvents), so stop intercepting immediately and
        // remove the view entirely when the fade ends.
        splash.setClickable(false);
        android.view.animation.AlphaAnimation anim = new android.view.animation.AlphaAnimation(1f, 0f);
        anim.setDuration(320);
        anim.setFillAfter(true);
        anim.setAnimationListener(new android.view.animation.Animation.AnimationListener() {
            public void onAnimationStart(android.view.animation.Animation animation) {}
            public void onAnimationRepeat(android.view.animation.Animation animation) {}
            public void onAnimationEnd(android.view.animation.Animation animation) {
                detachSplash();
            }
        });
        splash.startAnimation(anim);
        ui.postDelayed(new Runnable() {
            public void run() { detachSplash(); }
        }, 420);
    }

    private void detachSplash() {
        if (splash == null) return;
        ViewGroup parent = splash.getParent() instanceof ViewGroup ? (ViewGroup) splash.getParent() : null;
        splash.clearAnimation();
        splash.setVisibility(View.GONE);
        if (parent != null) parent.removeView(splash);
        splash = null;
        applyWindowChrome();
    }

    private void applyWindowChrome() {
        Window w = getWindow();
        w.setStatusBarColor(chromeColor);
        int flags = w.getDecorView().getSystemUiVisibility();
        if (chromeLightBar) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        else flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        w.getDecorView().setSystemUiVisibility(flags);
    }

    private FrameLayout buildNav() {
        FrameLayout bar = new FrameLayout(this);
        bar.setBackgroundColor(0xFF12241F);

        navTitle = new TextView(this);
        navTitle.setTextColor(0xFFFFFFFF);
        navTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        navTitle.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        navTitle.setSingleLine(true);
        navTitle.setEllipsize(android.text.TextUtils.TruncateAt.END);
        FrameLayout.LayoutParams tp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        tp.leftMargin = dp(56);
        tp.rightMargin = dp(56);
        bar.addView(navTitle, tp);

        navBack = new ImageView(this);
        navBack.setImageResource(R.drawable.ic_back);
        navBack.setPadding(dp(12), dp(12), dp(12), dp(12));
        navBack.setVisibility(View.GONE);
        navBack.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                web.evaluateJavascript("window.__appBack && window.__appBack()", null);
            }
        });
        FrameLayout.LayoutParams bp = new FrameLayout.LayoutParams(dp(48), dp(48), Gravity.START | Gravity.CENTER_VERTICAL);
        bar.addView(navBack, bp);
        return bar;
    }

    // ------------------------------------------------------------- chrome

    public void applyChrome(final String json) {
        ui.post(new Runnable() {
            public void run() {
                try {
                    JSONObject o = new JSONObject(json);
                    String title = o.optString("title", "云班长");
                    String bg = o.optString("bg", "#12241f");
                    String fg = o.optString("fg", "white");
                    boolean back = o.optBoolean("back", false);
                    boolean lightBar = o.optBoolean("lightStatusBar", false);
                    int color;
                    try { color = Color.parseColor(bg); } catch (Exception e) { color = 0xFF12241F; }
                    nav.setBackgroundColor(color);
                    chromeJson = json;
                    chromeColor = color;
                    chromeLightBar = lightBar;
                    int textColor = "black".equals(fg) || lightBar ? 0xFF12241F : 0xFFFFFFFF;
                    navTitle.setText(title);
                    navTitle.setTextColor(textColor);
                    navBack.setVisibility(back ? View.VISIBLE : View.INVISIBLE);
                    navBack.setColorFilter(textColor);
                    if (splash == null || splash.getVisibility() != View.VISIBLE) applyWindowChrome();
                } catch (Exception e) {
                    android.util.Log.w("UbtShell", "applyChrome: " + e.getMessage());
                }
            }
        });
    }

    public void applyTabs(final String json) {
        ui.post(new Runnable() {
            public void run() {
                try {
                    JSONArray arr = new JSONArray(json);
                    tabBar.removeAllViews();
                    tabs.clear();
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject o = arr.getJSONObject(i);
                        Tab t = new Tab();
                        t.path = o.optString("pagePath");
                        t.off = loadAssetBitmap(o.optString("icon"));
                        t.on = loadAssetBitmap(o.optString("sel"));

                        final Tab tab = t;
                        LinearLayout item = new LinearLayout(MainActivity.this);
                        item.setOrientation(LinearLayout.VERTICAL);
                        item.setGravity(Gravity.CENTER);
                        item.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));

                        t.icon = new ImageView(MainActivity.this);
                        if (t.off != null) t.icon.setImageBitmap(t.off);
                        LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(dp(23), dp(23));
                        ip.topMargin = dp(6);
                        item.addView(t.icon, ip);

                        t.label = new TextView(MainActivity.this);
                        t.label.setText(o.optString("text"));
                        t.label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
                        t.label.setTextColor(0xFF6B7A73);
                        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                        lp.topMargin = dp(3);
                        item.addView(t.label, lp);

                        item.setOnClickListener(new View.OnClickListener() {
                            public void onClick(View v) {
                                web.evaluateJavascript("wx.switchTab({url:'/" + tab.path + "'})", null);
                            }
                        });

                        t.root = item;
                        tabs.add(t);
                        tabBar.addView(item);
                    }
                    if (selectedTab >= 0) selectTab(selectedTab);
                } catch (Exception e) {
                    android.util.Log.w("UbtShell", "applyTabs: " + e.getMessage());
                }
            }
        });
    }

    public void selectTab(final int idx) {
        ui.post(new Runnable() {
            public void run() {
                if (tabs.isEmpty()) {
                    selectedTab = idx;
                    return;
                }
                if (idx < 0) {
                    tabBar.setVisibility(View.GONE);
                    selectedTab = -1;
                    return;
                }
                tabBar.setVisibility(View.VISIBLE);
                if (idx >= tabs.size()) return;
                selectedTab = idx;
                for (int i = 0; i < tabs.size(); i++) {
                    Tab t = tabs.get(i);
                    boolean active = i == idx;
                    if (t.icon != null) t.icon.setImageBitmap(active ? t.on : t.off);
                    if (t.label != null) t.label.setTextColor(active ? 0xFF2F6B57 : 0xFF6B7A73);
                    if (t.label != null) t.label.setTypeface(Typeface.DEFAULT, active ? Typeface.BOLD : Typeface.NORMAL);
                }
            }
        });
    }

    private Bitmap loadAssetBitmap(String path) {
        if (path == null || path.length() == 0) return null;
        try {
            InputStream in = getAssets().open("www/" + path);
            Bitmap b = BitmapFactory.decodeStream(in);
            in.close();
            return b;
        } catch (Exception e) {
            return null;
        }
    }

    // ------------------------------------------------------------- media

    public void startPick(final String id) {
        ui.post(new Runnable() {
            public void run() {
                pendingPickId = id;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.setType("image/*");
                i.addCategory(Intent.CATEGORY_OPENABLE);
                try {
                    startActivityForResult(Intent.createChooser(i, "选择图片"), REQ_PICK);
                } catch (Exception e) {
                    pendingPickId = null;
                }
            }
        });
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req != REQ_PICK) return;
        final String id = pendingPickId;
        pendingPickId = null;
        if (id == null || result != RESULT_OK || data == null || data.getData() == null) return;
        final android.net.Uri uri = data.getData();
        final String mime = data.getType() == null ? "image/jpeg" : data.getType();
        new Thread(new Runnable() {
            public void run() {
                try {
                    InputStream in = getContentResolver().openInputStream(uri);
                    ByteArrayOutputStream bos = new ByteArrayOutputStream();
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                    in.close();
                    byte[] bytes = bos.toByteArray();
                    if (bytes.length > 6 * 1024 * 1024) bytes = null;
                    if (bytes == null) return;
                    final String b64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
                    final String dataUrl = "data:" + mime + ";base64," + b64;
                    ui.post(new Runnable() {
                        public void run() {
                            web.evaluateJavascript("window.__imgPicked(" + Bridge.jsStr(id) + "," + Bridge.jsStr(dataUrl) + ")", null);
                        }
                    });
                } catch (Exception e) {
                    android.util.Log.w("UbtShell", "pickImage: " + e.getMessage());
                }
            }
        }).start();
    }

    public void checkMic(final String id) {
        ui.post(new Runnable() {
            public void run() {
                boolean granted = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
                web.evaluateJavascript("window.__micCb(" + Bridge.jsStr(id) + "," + granted + ")", null);
            }
        });
    }

    public void requestMic(final String id) {
        ui.post(new Runnable() {
            public void run() {
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    web.evaluateJavascript("window.__micCb(" + Bridge.jsStr(id) + ",true)", null);
                    return;
                }
                pendingMicIds.add(id);
                requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
            }
        });
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] grant) {
        super.onRequestPermissionsResult(req, perms, grant);
        final boolean ok = grant.length > 0 && grant[0] == PackageManager.PERMISSION_GRANTED;
        if (req == REQ_MIC) {
            for (String id : pendingMicIds) {
                web.evaluateJavascript("window.__micCb(" + Bridge.jsStr(id) + "," + ok + ")", null);
            }
            pendingMicIds.clear();
        } else if (req == REQ_RECORD) {
            final int[] p = pendingRecord;
            pendingRecord = null;
            if (!ok) {
                web.evaluateJavascript("window.__recEvent('error','','','需要麦克风权限')", null);
                return;
            }
            if (p != null) doStartRecord(p[0], p[1]);
        }
    }

    public void startRecording(final int rate, final int maxMs) {
        ui.post(new Runnable() {
            public void run() {
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                    pendingRecord = new int[]{rate, maxMs};
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_RECORD);
                    return;
                }
                doStartRecord(rate, maxMs);
            }
        });
    }

    private void doStartRecord(int rate, int maxMs) {
        recorder.start(rate, maxMs, new WavRecorder.Callback() {
            public void onStarted() {
                ui.post(new Runnable() {
                    public void run() { web.evaluateJavascript("window.__recEvent('start')", null); }
                });
            }

            public void onStopped(final String base64, final long durationMs) {
                ui.post(new Runnable() {
                    public void run() { web.evaluateJavascript("window.__recEvent('stop'," + Bridge.jsStr(base64) + "," + durationMs + ")", null); }
                });
            }

            public void onError(final String message) {
                ui.post(new Runnable() {
                    public void run() { web.evaluateJavascript("window.__recEvent('error','',''," + Bridge.jsStr(message) + ")", null); }
                });
            }
        });
    }

    public void stopRecording() {
        ui.post(new Runnable() {
            public void run() {
                recorder.stop();
            }
        });
    }

    // ------------------------------------------------------------- lifecycle

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.__appBack ? window.__appBack() : false", new android.webkit.ValueCallback<String>() {
            public void onReceiveValue(String value) {
                if (!"true".equals(value)) finish();
            }
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.evaluateJavascript("window.__appResume && window.__appResume()", null);
    }

    @Override
    protected void onDestroy() {
        if (recorder != null) recorder.stop();
        if (web != null) {
            web.removeJavascriptInterface("Android");
            web.destroy();
        }
        super.onDestroy();
    }

    public WebView webView() { return web; }

    public int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }
}
