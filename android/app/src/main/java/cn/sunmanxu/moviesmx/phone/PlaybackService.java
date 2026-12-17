package cn.sunmanxu.moviesmx.phone;

import android.app.Notification;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

/**
 * 后台播放保活前台服务（mediaPlayback）。
 * 只负责把 MediaPlugin 已经维护好的播放通知挂成前台服务，让系统在切后台 / 锁屏后
 * 不冻结 WebView 进程，声音可以继续播；通知内容和播放控制仍由 MediaPlugin 更新。
 */
public class PlaybackService extends Service {

    private static final String TAG = "MovieSMX-BgPlay";

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            Notification n = MediaPlugin.buildNotification(this);
            if (n == null) {
                stopSelf();
                return START_NOT_STICKY;
            }
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(MediaPlugin.NOTIFY_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(MediaPlugin.NOTIFY_ID, n);
            }
        } catch (Throwable t) {
            Log.w(TAG, "startForeground failed", t);
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        try {
            // 退出前台时保留通知：暂停后还能从通知栏点播放继续
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_DETACH);
            else stopForeground(false);
        } catch (Throwable ignore) {}
        super.onDestroy();
    }
}