package cn.sunmanxu.moviesmx.phone;

import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

/**
 * 系统栏处理约定（所有安卓项目统一按这套来，参照 MusicSMX 安卓版）：
 *
 * 1) 真 edge-to-edge：WebView 一直铺到屏幕最边上，状态栏 / 任务栏本身画成**完全透明**，
 *    并且关掉系统的对比度遮罩（setNavigationBarContrastEnforced(false)）——
 *    那条"白条 / 灰条"就是这层系统遮罩垫出来的，不关掉永远有一条色带。
 *    于是系统栏那一条露出来的是软件自己的背景，视觉上连续。
 * 2) 让位交给网页：DecorView 的 padding 必须清零（原生加 padding 就是色条的来源），
 *    只把真实 insets 换算成 CSS 像素推给渲染层（--inset-*），
 *    由 CSS 在「顶栏 / 侧栏 / 内容区」内部留白，背景照样铺满。
 * 3) 播放页：进入时 hide(systemBars()) 全屏沉浸，退出时 show() 恢复，
 *    上滑可临时唤出，随后自动隐藏。
 */
public class MainActivity extends BridgeActivity {

    private int lastT = 0;
    private int lastR = 0;
    private int lastB = 0;
    private int lastL = 0;
    // 导航栏 / 手势条的独立高度：沉浸时布局 inset 归零让画面铺满，但播放控制条仍要避开手势条
    private int navB = 0;
    // 挖孔（displayCutout）单独留一份：横屏时它在左右某一侧，沉浸态也不归零，
    // 否则播放页全屏后控制条两端会被摄像头压住
    private int cutT = 0;
    private int cutR = 0;
    private int cutB = 0;
    private int cutL = 0;
    /**
     * 播放页沉浸态。
     * 系统栏收起后 systemBars() 的 inset 会归零，但 displayCutout() 不会——
     * 手机挖孔在顶部中间，那一条 43px 的"停靠区"会一直算进 --inset-top，
     * 结果就是播放页顶部永远留一条黑边、画面顶不到屏幕最上沿。
     * 沉浸时统一按 0 推，播放页顶栏自己用 max(--inset-top, 18px) 兜住挖孔。
     */
    private boolean immersive = false;
    /** 点追剧通知进来时要跳的详情页 hash（等 WebView 就绪后再跳） */
    private String pendingFollow = null;

    /** 底部边缘上滑返回桌面兜底手势（防止某些 ROM 在沉浸态把系统手势区吃掉） */
    private boolean edgeHomeArmed = false;
    private int edgeHomePointerId = -1;
    private float edgeHomeStartX = 0f;
    private float edgeHomeStartY = 0f;
    private long edgeHomeDownTime = 0L;

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        try {
            trackEdgeHomeGesture(ev);
        } catch (Throwable ignore) {}
        return super.dispatchTouchEvent(ev);
    }

    /**
     * 系统手势兜底：从屏幕最底端边缘起手、快速向上滑，直接回桌面。
     * 只在最底部一小条热区内生效，不拦截/不消费原生事件；系统自己处理了会发 ACTION_CANCEL，
     * 兜底只负责系统没识别到的那部分触摸。
     */
    private void trackEdgeHomeGesture(MotionEvent ev) {
        final int action = ev.getActionMasked();
        final float density = getResources().getDisplayMetrics().density;
        if (action == MotionEvent.ACTION_DOWN) {
            edgeHomeArmed = false;
            edgeHomePointerId = -1;
            if (ev.getPointerCount() != 1) return;
            final float h = getWindow().getDecorView().getHeight();
            final float edge = 32f * density;
            final float y = ev.getY();
            if (h > 0 && y >= h - edge) {
                edgeHomeArmed = true;
                edgeHomePointerId = ev.getPointerId(0);
                edgeHomeStartX = ev.getX();
                edgeHomeStartY = y;
                edgeHomeDownTime = ev.getEventTime();
            }
        } else if (action == MotionEvent.ACTION_MOVE) {
            if (!edgeHomeArmed) return;
            final int idx = ev.findPointerIndex(edgeHomePointerId);
            if (idx < 0) return;
            final float dx = ev.getX(idx) - edgeHomeStartX;
            final float up = edgeHomeStartY - ev.getY(idx);
            final long dt = ev.getEventTime() - edgeHomeDownTime;
            if (up > 48f * density && up > Math.abs(dx) * 1.2f && dt < 800L) {
                edgeHomeArmed = false;
                edgeHomePointerId = -1;
                goHome();
            }
        } else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
            edgeHomeArmed = false;
            edgeHomePointerId = -1;
        }
    }

    private void goHome() {
        try {
            Intent home = new Intent(Intent.ACTION_MAIN);
            home.addCategory(Intent.CATEGORY_HOME);
            home.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(home);
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "goHome failed", t);
            try {
                moveTaskToBack(true);
            } catch (Throwable ignore) {}
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 自定义插件要在 super.onCreate 之前注册
        registerPlugin(ShellPlugin.class);
        registerPlugin(UpdatePlugin.class);
        registerPlugin(FollowPlugin.class);
        registerPlugin(StoragePlugin.class);
        registerPlugin(FileDownloadPlugin.class);
        registerPlugin(MediaPlugin.class);
        registerPlugin(LanPlugin.class);
        registerPlugin(NativeHttpPlugin.class);
        registerPlugin(SpiderHostPlugin.class);
        registerPlugin(PythonSpiderPlugin.class);
        registerPlugin(HapticPlugin.class);
        super.onCreate(savedInstanceState);
        handleFollowIntent(getIntent());
        ShellPlugin.captureFromIntent(this, getIntent());

        final WebView web = getBridge().getWebView();

        // 看片时别自动息屏
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        applyEdgeToEdge(web);
        applyInsetsBridge(web);
        applyBarsForOrientation();
        // 刚进后台/旋转时窗口还没 attach，hide() 会被系统忽略，隔几拍再压一次
        final View rootDecor = getWindow().getDecorView();
        rootDecor.postDelayed(this::applyBarsForOrientation, 300);
        rootDecor.postDelayed(this::applyBarsForOrientation, 900);
        rootDecor.postDelayed(this::applyBarsForOrientation, 1800);

        // 页面这时可能还没加载完，补推几次，最后几次落在页面就绪之后
        final View decor = getWindow().getDecorView();
        for (int i = 0; i < 5; i++) {
            decor.postDelayed(this::repushInsets, 400L * (i + 1));
        }
        // 若是从追剧通知冷启动进来的，等网页加载好了再跳到对应详情页
        decor.postDelayed(this::openPendingFollow, 900);
        decor.postDelayed(this::openPendingFollow, 2400);
        decor.postDelayed(this::openPendingFollow, 5000);

        // 返回键 / 系统侧滑返回：统一走 AndroidX 的 OnBackPressedDispatcher。
        // AndroidX Activity 会自动把它桥接到 Android 13+ 的 OnBackInvokedDispatcher，
        // 这里再单独注册一次平台回调会导致一次返回触发两遍（浮层刚关又退一层页面）。
        try {
            getOnBackPressedDispatcher().addCallback(this,
                    new androidx.activity.OnBackPressedCallback(true) {
                        @Override
                        public void handleOnBackPressed() {
                            handleBack();
                        }
                    });
            android.util.Log.i("MovieSMX", "back callback installed");
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "install back callback failed", t);
        }
        // 兜底：万一某个系统版本还是走老通道
        // （只保留 OnBackPressedDispatcher 一个入口，禁止再注册平台 OnBackInvokedCallback）
    }

    /** 让内容铺满整屏（含状态栏 / 导航栏区域），系统栏本身画成透明 */
    private void applyEdgeToEdge(final WebView web) {
        try {
            WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= 29) {
                // 手势条 / 三键那一块别垫系统默认的半透明遮罩，否则底部又是一条灰带
                getWindow().setNavigationBarDividerColor(Color.TRANSPARENT);
                getWindow().setNavigationBarContrastEnforced(false);
                getWindow().setStatusBarContrastEnforced(false);
            }
            getWindow().getDecorView().setBackgroundColor(Color.TRANSPARENT);
            // WebView 自己默认白底，透明掉才能看到网页自己的背景
            if (web != null) web.setBackgroundColor(0x00000000);
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "applyEdgeToEdge failed", t);
        }
    }

    /** 监听 insets：清掉原生 padding，只把数值推给网页 */
    private void applyInsetsBridge(final WebView web) {
        try {
            final View decor = getWindow().getDecorView();
            decor.setFitsSystemWindows(false);
            ViewCompat.setOnApplyWindowInsetsListener(decor, (v, insets) -> {
                Insets bars = insets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
                Insets cut = insets.getInsets(WindowInsetsCompat.Type.displayCutout());
                Insets nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars());
                navB = nav.bottom;
                cutT = cut.top;
                cutR = cut.right;
                cutB = cut.bottom;
                cutL = cut.left;
                if (immersive) {
                    lastT = 0;
                    lastR = 0;
                    lastL = 0;
                    lastB = 0;
                } else {
                    lastT = bars.top;
                    lastR = bars.right;
                    lastL = bars.left;
                    // 输入法弹出时也算进底部，输入框不会被挡
                    lastB = Math.max(bars.bottom, ime.bottom);
                }
                // 关键：原生这层 padding 就是"深灰横条"的来源，必须清零
                v.setPadding(0, 0, 0, 0);
                pushInsetsToWeb(web, lastT, lastR, lastB, lastL);
                return insets;
            });
            ViewCompat.requestApplyInsets(decor);
            decor.requestLayout();
            pushInsetsToWeb(web, lastT, lastR, lastB, lastL);
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "applyInsetsBridge failed", t);
        }
    }

    private void repushInsets() {
        final WebView web = getBridge().getWebView();
        final View decor = getWindow().getDecorView();
        WindowInsetsCompat wi = ViewCompat.getRootWindowInsets(decor);
        if (wi != null) {
            Insets bars = wi.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = wi.getInsets(WindowInsetsCompat.Type.ime());
            Insets cut = wi.getInsets(WindowInsetsCompat.Type.displayCutout());
            Insets nav = wi.getInsets(WindowInsetsCompat.Type.navigationBars());
            navB = nav.bottom;
            cutT = cut.top;
            cutR = cut.right;
            cutB = cut.bottom;
            cutL = cut.left;
            if (immersive) {
                lastT = 0;
                lastR = 0;
                lastL = 0;
                lastB = 0;
            } else {
                lastT = bars.top;
                lastR = bars.right;
                lastL = bars.left;
                lastB = Math.max(bars.bottom, ime.bottom);
            }
        }
        pushInsetsToWeb(web, lastT, lastR, lastB, lastL);
    }

    /** 把 insets 换算成 CSS 像素写进根元素（用 density，跟 WebView 的 CSS px 一致） */
    private void pushInsetsToWeb(final WebView web,
                                 final int top, final int right, final int bottom, final int left) {
        if (web == null) return;
        try {
            final float dens = getResources().getDisplayMetrics().density;
            final float t = top / dens;
            final float r = right / dens;
            final float b = bottom / dens;
            final float l = left / dens;
            final float nav = navB / dens;
            final String js =
                    "document.documentElement.style.setProperty('--inset-top', '" + t + "px');"
                    + "document.documentElement.style.setProperty('--inset-right', '" + r + "px');"
                    + "document.documentElement.style.setProperty('--inset-bottom', '" + b + "px');"
                    + "document.documentElement.style.setProperty('--inset-left', '" + l + "px');"
                    + "document.documentElement.style.setProperty('--nav-inset-bottom', '" + nav + "px');"
                    + "document.documentElement.style.setProperty('--cut-top', '" + (cutT / dens) + "px');"
                    + "document.documentElement.style.setProperty('--cut-right', '" + (cutR / dens) + "px');"
                    + "document.documentElement.style.setProperty('--cut-bottom', '" + (cutB / dens) + "px');"
                    + "document.documentElement.style.setProperty('--cut-left', '" + (cutL / dens) + "px');";
            web.post(() -> web.evaluateJavascript(js, null));
        } catch (Throwable ignore) {}
    }

    /**
     * 播放页沉浸：收起状态栏，但**始终保留透明的导航栏/手势条**。
     *
     * 之前把 systemBars() 一起隐藏，部分 HyperOS 机型会把手势热区弄错位，
     * 表现成「底部上滑回桌面消失、要在屏幕中间上滑才行」。
     * 背景仍是 edge-to-edge 铺满，手势条只是透明叠在画面上，系统原生上滑回桌面始终从最底端生效。
     */
    public void setImmersive(final boolean on) {
        runOnUiThread(() -> {
            immersive = on;
            try {
                WindowInsetsControllerCompat c =
                        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
                if (on) {
                    c.setSystemBarsBehavior(
                            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    // 保留导航栏（手势条），只隐藏状态栏；两种布局 / 横竖屏统一，避免系统手势被吞
                    c.show(WindowInsetsCompat.Type.navigationBars());
                    c.hide(WindowInsetsCompat.Type.statusBars());
                } else {
                    c.show(WindowInsetsCompat.Type.systemBars());
                    c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_DEFAULT);
                    // 恢复常驻时的图标明暗：深色底 → 浅色图标
                    c.setAppearanceLightStatusBars(false);
                    c.setAppearanceLightNavigationBars(false);
                    applyBarsForOrientation();
                }
            } catch (Throwable t) {
                android.util.Log.w("MovieSMX", "setImmersive failed", t);
            }
            // 系统栏显隐会改 insets，主线程稍后补推一次
            getWindow().getDecorView().postDelayed(this::repushInsets, 60);
            getWindow().getDecorView().postDelayed(this::repushInsets, 420);
        });
    }

    /**
     * 常态布局：手机横屏隐藏状态栏，让网页整体顶到屏幕上沿；底部导航栏保持显示，
     * 避免系统上滑回桌面手势被吞。平板横屏不隐藏（HyperOS 平板隐藏系统栏会被吞手势），
     * 只有进入播放页 setImmersive(true) 才收起 systemBars，退出时恢复。
     */
    private void applyBarsForOrientation() {
        if (immersive) return;
        try {
            WindowInsetsControllerCompat c =
                    WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
            Configuration cfg = getResources().getConfiguration();
            boolean phoneLandscape = cfg.smallestScreenWidthDp < 600
                    && cfg.orientation == Configuration.ORIENTATION_LANDSCAPE;
            c.setAppearanceLightStatusBars(false);
            c.setAppearanceLightNavigationBars(false);
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
            if (phoneLandscape) {
                c.setSystemBarsBehavior(
                        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                c.show(WindowInsetsCompat.Type.navigationBars());
                c.hide(WindowInsetsCompat.Type.statusBars());
            } else {
                c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_DEFAULT);
                c.show(WindowInsetsCompat.Type.systemBars());
            }
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "applyBarsForOrientation failed", t);
        }
        final View decor = getWindow().getDecorView();
        decor.postDelayed(this::repushInsets, 80);
        decor.postDelayed(this::repushInsets, 480);
    }

    /** 按 Home 离开时，如果正在播放且允许自动画中画，就缩成小窗继续播 */
    @Override
    public void onUserLeaveHint() {
        super.onUserLeaveHint();
        try {
            if (Build.VERSION.SDK_INT >= 26 && MediaPlugin.shouldAutoPip() && !isInPictureInPictureMode()) {
                android.app.PictureInPictureParams.Builder b = new android.app.PictureInPictureParams.Builder()
                        .setAspectRatio(new android.util.Rational(16, 9));
                if (Build.VERSION.SDK_INT >= 31) b.setAutoEnterEnabled(true);
                enterPictureInPictureMode(b.build());
            }
        } catch (Throwable ignore) {}
    }

    /** 横竖屏切换 Activity 不重建（configChanges 接管了），insets 会变，重新推一遍 */
    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        final View decor = getWindow().getDecorView();
        decor.postDelayed(this::applyBarsForOrientation, 120);
        decor.postDelayed(this::repushInsets, 200);
        decor.postDelayed(this::repushInsets, 900);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        ShellPlugin.captureFromIntent(this, intent);
        final View decorLaunch = getWindow().getDecorView();
        decorLaunch.postDelayed(() -> {
            try {
                WebView wv = getBridge() == null ? null : getBridge().getWebView();
                if (wv != null) wv.evaluateJavascript("window.dispatchEvent(new CustomEvent('mx:launch'))", null);
            } catch (Throwable ignore) {}
        }, 350);
        handleFollowIntent(intent);
        final View decor = getWindow().getDecorView();
        decor.postDelayed(this::openPendingFollow, 350);
        decor.postDelayed(this::openPendingFollow, 1200);
    }

    private void handleFollowIntent(Intent intent) {
        if (intent == null) return;
        String siteId = intent.getStringExtra(FollowJobService.EXTRA_SITE);
        String vodId = intent.getStringExtra(FollowJobService.EXTRA_VOD);
        if ((siteId == null || siteId.isEmpty() || vodId == null || vodId.isEmpty())
                && !FollowJobService.ACTION_OPEN_FOLLOW.equals(intent.getAction())) {
            return;
        }
        if (siteId != null && !siteId.isEmpty() && vodId != null && !vodId.isEmpty()) {
            pendingFollow = "#/detail/" + android.net.Uri.encode(siteId) + "/" + android.net.Uri.encode(vodId);
        }
        // 清掉 extra，避免 Activity 重建/重复 resume 时又跳一次
        intent.removeExtra(FollowJobService.EXTRA_SITE);
        intent.removeExtra(FollowJobService.EXTRA_VOD);
        intent.setAction(null);
    }

    private void openPendingFollow() {
        if (pendingFollow == null) return;
        try {
            if (getBridge() == null || getBridge().getWebView() == null) return;
            final WebView web = getBridge().getWebView();
            final String hash = pendingFollow;
            final String js = "(function(){try{window.location.hash=" + org.json.JSONObject.quote(hash)
                    + ";return '1';}catch(e){return '0';}})()";
            web.evaluateJavascript(js, value -> {
                if (value != null && value.contains("1")) pendingFollow = null;
            });
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "openPendingFollow failed", t);
        }
    }

    /**
     * 返回键：先问网页，网页处理掉了（关抽屉 / 关浮层 / 退一层页面）就什么都不做，
     * 网页说没得退了（返回 "0"）才真的 finish。
     *
     * targetSdk 36 + Android 15 以上走 OnBackInvokedDispatcher，
     * 老的 onBackPressed() 根本不会被调用；所以两个入口都接上，谁生效算谁。
     */
    /** 从后台回来、下拉通知栏收起后，系统会把状态栏顶回来，重新压一次 */
    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyBarsForOrientation();
    }

    @Override
    public void onBackPressed() {
        handleBack();
    }

    @Override
    protected void attachBaseContext(android.content.Context base) {
        super.attachBaseContext(base);
    }

    private void handleBack() {
        android.util.Log.i("MovieSMX", "handleBack()");
        WebView web = null;
        try {
            web = getBridge() == null ? null : getBridge().getWebView();
        } catch (Throwable ignore) {}
        if (web == null) {
            finish();
            return;
        }
        web.evaluateJavascript("(window.__mxBack && window.__mxBack()) || '0'", value -> {
            android.util.Log.i("MovieSMX", "handleBack js=" + value);
            if (value == null || !value.contains("1")) runOnUiThread(this::finish);
        });
    }
}

