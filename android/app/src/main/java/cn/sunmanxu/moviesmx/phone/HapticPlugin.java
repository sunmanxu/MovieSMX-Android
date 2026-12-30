package cn.sunmanxu.moviesmx.phone;

import android.content.Context;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 轻触震动：倍速滑杆滑回 1x 时给一下短促反馈。
 * 不走 WebView 的 navigator.vibrate（部分 ROM 上返回 true 但实际不震），直接调用系统 Vibrator。
 */
@CapacitorPlugin(name = "Haptic")
public class HapticPlugin extends Plugin {

    @PluginMethod
    public void tick(PluginCall call) {
        int ms = call.getInt("ms", 10) == null ? 10 : call.getInt("ms", 10);
        int amp = call.getInt("amplitude", 110) == null ? 110 : call.getInt("amplitude", 110);
        ms = Math.max(1, Math.min(60, ms));
        amp = Math.max(1, Math.min(255, amp));
        try {
            Vibrator vibrator;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) getContext().getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                vibrator = vm != null ? vm.getDefaultVibrator() : null;
            } else {
                vibrator = (Vibrator) getContext().getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (vibrator != null && vibrator.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createOneShot(ms, amp));
                } else {
                    vibrator.vibrate(ms);
                }
            }
            JSObject r = new JSObject();
            r.put("ok", true);
            call.resolve(r);
        } catch (Throwable t) {
            JSObject r = new JSObject();
            r.put("ok", false);
            r.put("error", String.valueOf(t.getMessage()));
            call.resolve(r);
        }
    }
}