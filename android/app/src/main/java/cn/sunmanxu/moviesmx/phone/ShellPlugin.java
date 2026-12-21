package cn.sunmanxu.moviesmx.phone;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 极小的系统壳层插件：播放页的沉浸全屏（收 / 恢复系统栏）+ 写系统剪贴板 + App 内豆瓣登录 */
@CapacitorPlugin(name = "Shell")
public class ShellPlugin extends Plugin {

    /** 等着豆瓣登录窗口回传的调用。窗口是另一个 Activity，只能借静态位把它递回去 */
    private static PluginCall pendingDouban;
    /** 等着「静默刷新豆瓣 Cookie（补 ck）」回传的调用 */
    private static PluginCall pendingDoubanRefresh;

    /** 由 DoubanLoginActivity 调用：cookie 非空即成功，否则把 error 原样交回去 */
    static void deliverDoubanLogin(String cookie, String error) {
        deliver(pendingDouban, cookie, error, "没有登录成功");
        pendingDouban = null;
    }

    static void deliverDoubanRefresh(String cookie, String error) {
        deliver(pendingDoubanRefresh, cookie, error, "豆瓣登录已失效");
        pendingDoubanRefresh = null;
    }

    private static void deliver(PluginCall call, String cookie, String error, String fallback) {
        if (call == null) return;
        JSObject r = new JSObject();
        if (cookie != null && cookie.length() > 0) {
            r.put("ok", true);
            r.put("cookie", cookie);
        } else {
            r.put("ok", false);
            r.put("error", error == null ? fallback : error);
        }
        call.resolve(r);
    }

    /**
     * 静默刷新豆瓣 Cookie：借 App 内 WebView 现有的登录态打开一次电影页，
     * 让豆瓣自己的 JS 把 ck 写进 Cookie，再把完整 Cookie 交回去。不要求用户重新输账号。
     */
    /**
     * 把设置里保存的豆瓣 Cookie 写进 WebView 的 CookieStore。
     * CapacitorHttp 在安卓上全局装了 CookieHandler，请求会自动从 WebView 取 Cookie，
     * 并盖掉手动传的 Cookie 头；不同步的话，WebView 登录态过期后在设置里保存的有效 Cookie 也用不上。
     */
    @PluginMethod
    public void doubanSyncCookie(PluginCall call) {
        String cookie = call.getString("cookie", "");
        try {
            android.webkit.CookieManager cm = android.webkit.CookieManager.getInstance();
            cm.setAcceptCookie(true);
            for (String part : cookie.split(";")) {
                String kv = part.trim();
                if (kv.isEmpty() || kv.indexOf('=') <= 0) continue;
                cm.setCookie("https://movie.douban.com/", kv + "; Domain=.douban.com; Path=/");
            }
            cm.flush();
            call.resolve();
        } catch (Throwable t) {
            call.reject(String.valueOf(t.getMessage()));
        }
    }

    @PluginMethod
    public void doubanRefreshCookie(PluginCall call) {
        if (pendingDoubanRefresh != null) {
            JSObject r = new JSObject();
            r.put("ok", false);
            r.put("error", "正在同步豆瓣登录，请稍候");
            call.resolve(r);
            return;
        }
        call.setKeepAlive(true);
        pendingDoubanRefresh = call;
        try {
            Intent i = new Intent(getContext(), DoubanLoginActivity.class);
            i.putExtra("refresh", true);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Throwable t) {
            pendingDoubanRefresh = null;
            JSObject r = new JSObject();
            r.put("ok", false);
            r.put("error", "打不开豆瓣登录页：" + t.getMessage());
            call.resolve(r);
        }
    }

    /**
     * 一键登录豆瓣：起一个 App 内的 WebView 窗口让用户登录，
     * 登录成功后同一进程的 CookieManager 直接能读到 dbcl2，不用用户复制任何东西。
     */
    @PluginMethod
    public void doubanLogin(PluginCall call) {
        if (pendingDouban != null) {
            JSObject r = new JSObject();
            r.put("ok", false);
            r.put("error", "登录窗口已经开着");
            call.resolve(r);
            return;
        }
        call.setKeepAlive(true);
        pendingDouban = call;
        try {
            Intent i = new Intent(getContext(), DoubanLoginActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Throwable t) {
            pendingDouban = null;
            JSObject r = new JSObject();
            r.put("ok", false);
            r.put("error", "打不开登录页：" + t.getMessage());
            call.resolve(r);
        }
    }

    @PluginMethod
    public void setImmersive(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        if (getActivity() instanceof MainActivity) {
            ((MainActivity) getActivity()).setImmersive(on);
        }
        call.resolve();
    }

    /** 意见反馈附带的基础系统信息：只给系统版本、机型和 CPU 架构，不碰设备标识或账号数据 */
    @PluginMethod
    public void deviceInfo(PluginCall call) {
        JSObject r = new JSObject();
        try {
            String arch = "";
            if (Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0) {
                arch = Build.SUPPORTED_ABIS[0];
            }
            if (arch == null || arch.length() == 0) {
                arch = System.getProperty("os.arch", "");
            }
            r.put("osVersion", Build.VERSION.RELEASE == null ? "" : Build.VERSION.RELEASE);
            r.put("sdk", String.valueOf(Build.VERSION.SDK_INT));
            r.put("model", Build.MODEL == null ? "" : Build.MODEL);
            r.put("manufacturer", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER);
            r.put("arch", arch == null ? "" : arch);
        } catch (Throwable t) {
            r.put("osVersion", "");
            r.put("sdk", "");
            r.put("model", "");
            r.put("manufacturer", "");
            r.put("arch", "");
        }
        call.resolve(r);
    }

    /** 写剪贴板。WebView 里 navigator.clipboard 常常没权限，直接走系统剪贴板最稳 */
    @PluginMethod
    public void copyText(PluginCall call) {
        String text = call.getString("text", "");
        JSObject r = new JSObject();
        try {
            ClipboardManager cm = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("MovieSMX", text == null ? "" : text));
            r.put("ok", true);
        } catch (Throwable t) {
            r.put("ok", false);
            r.put("error", t.getMessage());
        }
        call.resolve(r);
    }
}
