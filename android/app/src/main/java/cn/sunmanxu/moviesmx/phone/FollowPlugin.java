package cn.sunmanxu.moviesmx.phone;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import androidx.core.app.ActivityCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 追剧提醒 JS 门面：同步后台检查间隔、查/申请通知权限、跳系统通知设置。
 * 真正的后台轮询在 FollowJobService。
 */
@CapacitorPlugin(name = "Follow")
public class FollowPlugin extends Plugin {

    private static final String TAG = "MovieSMX-Follow";
    private static final int REQ_NOTIFY = 7419;

    @PluginMethod
    public void sync(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        Integer intervalObj = call.getInt("intervalMinutes", 30);
        int interval = intervalObj == null ? 30 : intervalObj;
        boolean scheduled = FollowJobService.schedule(getContext(), enabled, interval);
        JSObject r = new JSObject();
        r.put("ok", true);
        r.put("scheduled", scheduled);
        call.resolve(r);
    }

    @PluginMethod
    public void status(PluginCall call) {
        Context ctx = getContext();
        JSObject r = new JSObject();
        r.put("permitted", FollowJobService.hasNotifyPermission(ctx));
        r.put("scheduled", FollowJobService.isScheduled(ctx));
        call.resolve(r);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        Context ctx = getContext();
        try {
            if (Build.VERSION.SDK_INT >= 33 && !FollowJobService.hasNotifyPermission(ctx)) {
                ActivityCompat.requestPermissions(getActivity(),
                        new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIFY);
            }
        } catch (Throwable t) {
            Log.w(TAG, "request notify permission failed", t);
        }
        JSObject r = new JSObject();
        // 系统弹窗是异步的，这里返回当前状态；用户点完授权后设置页回到前台会再刷新
        r.put("permitted", FollowJobService.hasNotifyPermission(ctx));
        call.resolve(r);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            i.putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Throwable t) {
            try {
                Context ctx = getContext();
                Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + ctx.getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
            } catch (Throwable ignore) {}
        }
        call.resolve();
    }
}