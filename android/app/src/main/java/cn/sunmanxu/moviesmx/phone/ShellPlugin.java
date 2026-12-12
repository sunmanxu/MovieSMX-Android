package cn.sunmanxu.moviesmx.phone;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 极小的系统壳层插件：只负责播放页的沉浸全屏（收 / 恢复系统栏） */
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
}
