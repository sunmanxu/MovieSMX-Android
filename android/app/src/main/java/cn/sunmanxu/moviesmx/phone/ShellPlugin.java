package cn.sunmanxu.moviesmx.phone;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 极小的系统壳层插件：播放页的沉浸全屏（收 / 恢复系统栏）+ 写系统剪贴板 */
@CapacitorPlugin(name = "Shell")
public class ShellPlugin extends Plugin {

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
