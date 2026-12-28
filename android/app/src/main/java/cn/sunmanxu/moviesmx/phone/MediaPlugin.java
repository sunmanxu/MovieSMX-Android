package cn.sunmanxu.moviesmx.phone;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.PictureInPictureParams;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Rational;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 播放系统集成：画中画（PiP）+ MediaSession（锁屏 / 通知栏 / 耳机控制）+ 后台播放常驻前台服务。
 * 通知栏按钮通过动态广播回传给 WebView，WebView 里的 Player 监听 window.__mxMedia。
 */
@CapacitorPlugin(name = "Media")
public class MediaPlugin extends Plugin {

    private static final String CHANNEL = "mx-playback";
    static final int NOTIFY_ID = 4802;
    private static final String ACTION_TOGGLE = "cn.sunmanxu.moviesmx.phone.MEDIA_TOGGLE";
    private static final String ACTION_NEXT = "cn.sunmanxu.moviesmx.phone.MEDIA_NEXT";
    private static final String ACTION_PREV = "cn.sunmanxu.moviesmx.phone.MEDIA_PREV";

    private static volatile boolean playing = false;
    private static volatile boolean autoPip = false;
    private static volatile boolean backgroundPlay = false;
    private static volatile String title = "";
    private static volatile String subtitle = "";
    private static volatile boolean hasNext = false;
    private static volatile boolean hasPrev = false;
    private static volatile MediaSession.Token sessionToken = null;
    private static MediaPlugin instance;

    private MediaSession session;
    private BroadcastReceiver receiver;

    static boolean isPlaying() {
        return playing;
    }

    static boolean shouldAutoPip() {
        // 开了后台播放就老老实实退后台听声音，不要再弹画中画挡住别的应用
        return playing && autoPip && !backgroundPlay;
    }

    @Override
    public void load() {
        instance = this;
        ensureSession();
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String a = intent == null ? "" : intent.getAction();
                if (ACTION_TOGGLE.equals(a)) {
                    playing = !playing;
                    sendToWeb("toggle");
                    publish(false);
                } else if (ACTION_NEXT.equals(a)) {
                    sendToWeb("next");
                } else if (ACTION_PREV.equals(a)) {
                    sendToWeb("prev");
                }
            }
        };
        IntentFilter f = new IntentFilter();
        f.addAction(ACTION_TOGGLE);
        f.addAction(ACTION_NEXT);
        f.addAction(ACTION_PREV);
        try {
            ContextCompat.registerReceiver(getContext(), receiver, f, ContextCompat.RECEIVER_NOT_EXPORTED);
        } catch (Throwable t) {
            try {
                getContext().registerReceiver(receiver, f);
            } catch (Throwable ignore) {}
        }
    }

    @Override
    protected void handleOnDestroy() {
        try {
            if (receiver != null) getContext().unregisterReceiver(receiver);
        } catch (Throwable ignore) {}
        backgroundPlay = false;
        syncKeepAlive(getContext());
        clearNotification();
        if (session != null) {
            try {
                session.release();
            } catch (Throwable ignore) {}
            session = null;
        }
        sessionToken = null;
        if (instance == this) instance = null;
    }

    private void ensureSession() {
        if (session != null) return;
        try {
            session = new MediaSession(getContext(), "MovieSMX");
            session.setCallback(new MediaSession.Callback() {
                @Override
                public void onPlay() {
                    playing = true;
                    sendToWeb("toggle");
                    publish(false);
                }

                @Override
                public void onPause() {
                    playing = false;
                    sendToWeb("toggle");
                    publish(false);
                }

                @Override
                public void onSkipToNext() {
                    sendToWeb("next");
                }

                @Override
                public void onSkipToPrevious() {
                    sendToWeb("prev");
                }

                @Override
                public void onStop() {
                    playing = false;
                    sendToWeb("toggle");
                    publish(false);
                }
            });
            session.setActive(true);
            sessionToken = session.getSessionToken();
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX-Media", "session init failed", t);
        }
    }

    private void sendToWeb(String action) {
        try {
            WebView web = getBridge() == null ? null : getBridge().getWebView();
            if (web == null) return;
            String js = "(window.__mxMedia && window.__mxMedia('" + action + "')) || '0'";
            web.post(() -> web.evaluateJavascript(js, null));
        } catch (Throwable ignore) {}
    }

    @PluginMethod
    public void setMediaState(PluginCall call) {
        title = call.getString("title", "");
        subtitle = call.getString("subtitle", "");
        playing = Boolean.TRUE.equals(call.getBoolean("playing", false));
        hasNext = Boolean.TRUE.equals(call.getBoolean("hasNext", false));
        hasPrev = Boolean.TRUE.equals(call.getBoolean("hasPrev", false));
        autoPip = Boolean.TRUE.equals(call.getBoolean("autoPip", false));
        ensureSession();
        publish(true);
        call.resolve();
    }

    @PluginMethod
    public void clearMediaState(PluginCall call) {
        playing = false;
        backgroundPlay = false;
        title = "";
        subtitle = "";
        hasNext = false;
        hasPrev = false;
        syncKeepAlive(getContext());
        publish(false);
        call.resolve();
    }

    /** 后台播放开关：开启后切后台不再自动进画中画，并由前台服务保活声音 */
    @PluginMethod
    public void setBackgroundPlay(PluginCall call) {
        backgroundPlay = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        syncKeepAlive(getContext());
        call.resolve();
    }

    /** 直接退到后台，保持当前播放状态与声音 */
    @PluginMethod
    public void background(PluginCall call) {
        backgroundPlay = true;
        syncKeepAlive(getContext());
        final Activity act = getActivity();
        boolean ok = false;
        if (act != null) {
            try {
                act.runOnUiThread(() -> act.moveTaskToBack(true));
                ok = true;
            } catch (Throwable ignore) {}
        }
        JSObject r = new JSObject();
        r.put("ok", ok);
        call.resolve(r);
    }

    /** 系统亮度写入上限（不同厂商可能是 255 / 1023 / 4095），读取系统资源，缺省 255 */
    private static int maxBrightnessValue(Activity act) {
        try {
            int resId = act.getResources().getIdentifier(
                    "config_screenBrightnessSettingMaximum", "integer", "android");
            if (resId > 0) {
                int max = act.getResources().getInteger(resId);
                if (max > 0) return max;
            }
        } catch (Throwable ignore) {}
        return 255;
    }

    /** 读取系统当前屏幕亮度并归一化到 0~1（包含 0，不做 0.05 下限截断） */
    private static float readSystemBrightness(Activity act) {
        try {
            int max = maxBrightnessValue(act);
            int sys = Settings.System.getInt(
                    act.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS, Math.round(max * 0.5f));
            return Math.max(0f, Math.min(1f, sys / (float) max));
        } catch (Throwable t) {
            return 0.5f;
        }
    }

    /** 读取系统屏幕亮度 0~1；并带上是否可写系统设置，供播放页严格同步 */
    @PluginMethod
    public void getScreenBrightness(PluginCall call) {
        final Activity act = getActivity();
        float val = 1f;
        boolean canWrite = false;
        if (act != null) {
            val = readSystemBrightness(act);
            try {
                canWrite = Settings.System.canWrite(act);
            } catch (Throwable ignore) {}
        }
        JSObject r = new JSObject();
        r.put("value", (double) Math.max(0f, Math.min(1f, val)));
        r.put("canWrite", canWrite);
        call.resolve(r);
    }

    /**
     * 播放页手势调屏幕亮度：直接写系统亮度（0~1 映射到系统 0~max），窗口亮度保持跟随系统。
     * 如果还没授予 WRITE_SETTINGS，则先退回当前窗口亮度兜底并返回 synced=false，由前端引导授权。
     */
    @PluginMethod
    public void setScreenBrightness(PluginCall call) {
        Double raw = call.getDouble("value");
        float val = raw == null ? 1f : raw.floatValue();
        val = Math.max(0f, Math.min(1f, val));
        final float target = val;
        final Activity act = getActivity();
        JSObject r = new JSObject();
        if (act == null) {
            r.put("ok", false);
            r.put("synced", false);
            r.put("canWrite", false);
            call.resolve(r);
            return;
        }
        boolean canWrite = false;
        try {
            canWrite = Settings.System.canWrite(act);
        } catch (Throwable ignore) {}

        if (canWrite) {
            final int max = maxBrightnessValue(act);
            final int targetInt = Math.max(0, Math.min(max, Math.round(target * max)));
            boolean ok = false;
            try {
                // 手动调亮度时切到手动模式，和系统快捷亮度条的行为保持一致
                Settings.System.putInt(
                        act.getContentResolver(),
                        Settings.System.SCREEN_BRIGHTNESS_MODE,
                        Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL);
                ok = Settings.System.putInt(
                        act.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS, targetInt);
            } catch (Throwable ignore) {
                ok = false;
            }
            if (ok) {
                // 窗口不要额外覆盖亮度，严格跟随系统亮度
                act.runOnUiThread(() -> {
                    try {
                        Window win = act.getWindow();
                        WindowManager.LayoutParams lp = win.getAttributes();
                        lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                        win.setAttributes(lp);
                    } catch (Throwable ignore) {}
                });
                r.put("ok", true);
                r.put("synced", true);
                r.put("canWrite", true);
                r.put("value", (double) (targetInt / (float) max));
                call.resolve(r);
                return;
            }
        }

        // 无系统设置写入权限：先用窗口亮度兜底（也允许降到 0），同时告知前端去引导授权
        act.runOnUiThread(() -> {
            try {
                Window win = act.getWindow();
                WindowManager.LayoutParams lp = win.getAttributes();
                lp.screenBrightness = target;
                win.setAttributes(lp);
            } catch (Throwable ignore) {}
        });
        r.put("ok", true);
        r.put("synced", false);
        r.put("canWrite", false);
        r.put("value", (double) target);
        call.resolve(r);
    }

    /** 引导用户到系统「修改系统设置」页给本应用授权，授权后才能直接调系统亮度 */
    @PluginMethod
    public void openWriteSettings(PluginCall call) {
        final Activity act = getActivity();
        boolean ok = false;
        if (act != null) {
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS);
                i.setData(Uri.parse("package:" + act.getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                act.startActivity(i);
                ok = true;
            } catch (Throwable t) {
                try {
                    Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                    i.setData(Uri.parse("package:" + act.getPackageName()));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    act.startActivity(i);
                    ok = true;
                } catch (Throwable ignore) {}
            }
        }
        JSObject r = new JSObject();
        r.put("ok", ok);
        call.resolve(r);
    }

    /** 退出播放页只清窗口亮度覆盖；系统亮度保持用户手势调好的值 */
    @PluginMethod
    public void resetScreenBrightness(PluginCall call) {
        final Activity act = getActivity();
        if (act != null) {
            act.runOnUiThread(() -> {
                try {
                    Window win = act.getWindow();
                    WindowManager.LayoutParams lp = win.getAttributes();
                    lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                    win.setAttributes(lp);
                } catch (Throwable ignore) {}
            });
        }
        JSObject r = new JSObject();
        r.put("ok", true);
        call.resolve(r);
    }

    /** 后台播放保活服务启停（由 PlaybackService 以 mediaPlayback 前台服务运行） */
    static void syncKeepAlive(Context ctx) {
        if (ctx == null) return;
        try {
            Intent i = new Intent(ctx, PlaybackService.class);
            if (backgroundPlay && !title.isEmpty()) {
                ContextCompat.startForegroundService(ctx, i);
            } else {
                ctx.stopService(i);
            }
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX-Media", "syncKeepAlive failed", t);
        }
    }

    @PluginMethod
    public void enterPip(PluginCall call) {
        final Activity act = getActivity();
        final int w = Math.max(1, call.getInt("width", 16) == null ? 16 : call.getInt("width", 16));
        final int h = Math.max(1, call.getInt("height", 9) == null ? 9 : call.getInt("height", 9));
        if (act == null) {
            JSObject r = new JSObject();
            r.put("ok", false);
            call.resolve(r);
            return;
        }
        act.runOnUiThread(() -> {
            JSObject r = new JSObject();
            if (Build.VERSION.SDK_INT < 26) {
                r.put("ok", false);
                r.put("error", "安卓 8.0 以上才支持画中画");
                call.resolve(r);
                return;
            }
            try {
                if (act.isInPictureInPictureMode()) {
                    r.put("ok", true);
                    r.put("already", true);
                    call.resolve(r);
                    return;
                }
                PictureInPictureParams.Builder b = new PictureInPictureParams.Builder()
                        .setAspectRatio(new Rational(w, h));
                if (Build.VERSION.SDK_INT >= 31) {
                    b.setAutoEnterEnabled(autoPip);
                    b.setSeamlessResizeEnabled(true);
                }
                boolean ok = act.enterPictureInPictureMode(b.build());
                r.put("ok", ok);
                call.resolve(r);
            } catch (Throwable t) {
                r.put("ok", false);
                r.put("error", t.getMessage());
                call.resolve(r);
            }
        });
    }

    private void publish(boolean withMeta) {
        try {
            if (session == null) return;
            if (withMeta) {
                MediaMetadata.Builder mb = new MediaMetadata.Builder()
                        .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                        .putString(MediaMetadata.METADATA_KEY_ARTIST, subtitle.isEmpty() ? "MovieSMX" : subtitle);
                session.setMetadata(mb.build());
            }
            long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                    | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP;
            if (hasNext) actions |= PlaybackState.ACTION_SKIP_TO_NEXT;
            if (hasPrev) actions |= PlaybackState.ACTION_SKIP_TO_PREVIOUS;
            PlaybackState st = new PlaybackState.Builder()
                    .setActions(actions)
                    .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                            playing ? PlaybackState.PLAYBACK_POSITION_UNKNOWN : 0, 1f)
                    .build();
            session.setPlaybackState(st);
            if (title.isEmpty()) {
                clearNotification();
                syncKeepAlive(getContext());
                return;
            }
            if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(
                    getContext(), "android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
                syncKeepAlive(getContext());
                return;
            }
            Notification n = buildNotification(getContext());
            if (n != null) {
                NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) nm.notify(NOTIFY_ID, n);
            }
            syncKeepAlive(getContext());
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX-Media", "publish failed", t);
        }
    }

    static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT < 26 || ctx == null) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "播放控制", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    static Notification buildNotification(Context ctx) {
        if (ctx == null || title.isEmpty()) return null;
        ensureChannel(ctx);
        Notification.Builder nb = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(ctx, CHANNEL)
                : new Notification.Builder(ctx);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent piOpen = PendingIntent.getActivity(ctx, 1, open, flags);

        Notification.Action prev = new Notification.Action.Builder(
                android.R.drawable.ic_media_previous, "上一集",
                broadcast(ctx, ACTION_PREV, 2, flags)).build();
        Notification.Action toggle = new Notification.Action.Builder(
                playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                playing ? "暂停" : "播放", broadcast(ctx, ACTION_TOGGLE, 3, flags)).build();
        Notification.Action next = new Notification.Action.Builder(
                android.R.drawable.ic_media_next, "下一集",
                broadcast(ctx, ACTION_NEXT, 4, flags)).build();

        nb.setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(title)
                .setContentText(subtitle.isEmpty() ? "MovieSMX" : subtitle)
                .setContentIntent(piOpen)
                .setOngoing(playing)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setShowWhen(false)
                .setOnlyAlertOnce(true);
        if (sessionToken != null) {
            Notification.MediaStyle style = new Notification.MediaStyle()
                    .setMediaSession(sessionToken)
                    .setShowActionsInCompactView(hasPrev ? 1 : 0);
            nb.setStyle(style);
        }
        if (hasPrev) nb.addAction(prev);
        nb.addAction(toggle);
        if (hasNext) nb.addAction(next);
        return nb.build();
    }

    private static PendingIntent broadcast(Context ctx, String action, int req, int flags) {
        Intent i = new Intent(action);
        i.setPackage(ctx.getPackageName());
        return PendingIntent.getBroadcast(ctx, req, i, flags);
    }

    private void clearNotification() {
        try {
            NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(NOTIFY_ID);
        } catch (Throwable ignore) {}
    }
}