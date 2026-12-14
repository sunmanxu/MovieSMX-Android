package cn.sunmanxu.moviesmx.phone;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;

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

    /** 由 DoubanLoginActivity 调用：cookie 非空即成功，否则把 error 原样交回去 */
    static void deliverDoubanLogin(String cookie, String error) {
        PluginCall call = pendingDouban;
        pendingDouban = null;
        if (call == null) return;
        JSObject r = new JSObject();
        if (cookie != null && cookie.length() > 0) {
            r.put("ok", true);
            r.put("cookie", cookie);
        } else {
            r.put("ok", false);
            r.put("error", error == null ? "没有登录成功" : error);
        }
        call.resolve(r);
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
