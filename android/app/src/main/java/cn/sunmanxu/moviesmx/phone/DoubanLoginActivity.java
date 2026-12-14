package cn.sunmanxu.moviesmx.phone;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

/**
 * 豆瓣登录窗口（App 内 WebView 登录，登录完直接把 Cookie 交回去）。
 *
 * 为什么必须走 App 内 WebView 而不是系统浏览器：
 * 安卓沙箱里两个进程的 Cookie 互不可见，浏览器登录完 App 也读不到；
 * 同一个进程的 WebView 才能 CookieManager.getCookie("https://www.douban.com") 拿到 dbcl2。
 * 桌面版（Electron）当年也是这么做的，逻辑完全一致。
 */
public class DoubanLoginActivity extends Activity {

    private static final String LOGIN_URL = "https://accounts.douban.com/passport/login";
    private static final String COOKIE_SITE = "https://www.douban.com";
    /** 登录成功后豆瓣一定会在 .douban.com 下落这一条 */
    private static final String COOKIE_KEY = "dbcl2=";

    /** 伪装成普通 Chrome：WebView 的 UA 带 "wv" 字样时，部分站点会弹「请在浏览器中打开」 */
    private static final String UA =
            "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) "
                    + "Chrome/131.0.0.0 Mobile Safari/537.36";

    private WebView web;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean finished;

    private final Runnable poll = new Runnable() {
        @Override
        public void run() {
            if (finished) return;
            String cookie = CookieManager.getInstance().getCookie(COOKIE_SITE);
            if (cookie != null && cookie.contains(COOKIE_KEY)) {
                finishOk(cookie);
                return;
            }
            handler.postDelayed(this, 1000);
        }
    };

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);

        // 这个页面是暗色顶栏 + 白色网页，系统栏跟着透明，让位交给下面的 root padding
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        WindowInsetsControllerCompat ctl =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        ctl.setAppearanceLightStatusBars(false);
        ctl.setAppearanceLightNavigationBars(false);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#0C0D10"));

        // ---- 顶栏：标题 + 「完成登录」/「关闭」
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(14), dp(8), dp(8), dp(8));

        TextView title = new TextView(this);
        title.setText("登录豆瓣");
        title.setTextColor(Color.parseColor("#F2F3F5"));
        title.setTextSize(16);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        bar.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        Button done = flatButton("完成登录", Color.parseColor("#3D7EFF"));
        done.setOnClickListener(v -> {
            String cookie = CookieManager.getInstance().getCookie(COOKIE_SITE);
            if (cookie != null && cookie.contains(COOKIE_KEY)) {
                finishOk(cookie);
            } else {
                Toast.makeText(this, "还没检测到登录，先在下面的页面登录完成", Toast.LENGTH_SHORT).show();
            }
        });
        bar.addView(done, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        Button close = flatButton("关闭", Color.parseColor("#9AA0A8"));
        close.setOnClickListener(v -> finishCancel());
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.leftMargin = dp(4);
        bar.addView(close, clp);

        root.addView(bar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // ---- 网页
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setUserAgentString(UA);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient());
        web.setBackgroundColor(Color.WHITE);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(web, true);

        root.addView(web, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        setContentView(root);

        // 状态栏 / 挖孔 / 手势条：root 自己让位，背景仍铺满
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        web.loadUrl(LOGIN_URL);
        handler.postDelayed(poll, 1200);
    }

    private Button flatButton(String text, int color) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(13);
        b.setTextColor(color);
        b.setBackgroundColor(Color.TRANSPARENT);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setPadding(dp(10), dp(4), dp(10), dp(4));
        return b;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        finishCancel();
    }

    private void finishOk(String cookie) {
        if (finished) return;
        finished = true;
        handler.removeCallbacksAndMessages(null);
        CookieManager.getInstance().flush(); // 落盘，App 被杀掉 Cookie 也还在
        ShellPlugin.deliverDoubanLogin(cookie, null);
        finish();
    }

    private void finishCancel() {
        if (finished) return;
        finished = true;
        handler.removeCallbacksAndMessages(null);
        ShellPlugin.deliverDoubanLogin(null, "已取消登录");
        finish();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (!finished) {
            finished = true;
            ShellPlugin.deliverDoubanLogin(null, "登录窗口已关闭");
        }
        if (web != null) {
            ViewGroup parent = (ViewGroup) web.getParent();
            if (parent != null) parent.removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
