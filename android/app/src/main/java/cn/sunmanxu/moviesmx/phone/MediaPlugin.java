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
import android.os.Build;
import android.util.Rational;
import android.webkit.WebView;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 播放系统集成：画中画（PiP）+ MediaSession（锁屏 / 通知栏 / 耳机控制）。
 * 通知栏按钮通过动态广播回传给 WebView，WebView 里的 Player 监听 window.__mxMedia。
 */
@CapacitorPlugin(name = "Media")
public class MediaPlugin extends Plugin {

    private static final String CHANNEL = "mx-playback";
    private static final int NOTIFY_ID = 4802;
    private static final String ACTION_TOGGLE = "cn.sunmanxu.moviesmx.phone.MEDIA_TOGGLE";
    private static final String ACTION_NEXT = "cn.sunmanxu.moviesmx.phone.MEDIA_NEXT";
    private static final String ACTION_PREV = "cn.sunmanxu.moviesmx.phone.MEDIA_PREV";

    private static volatile boolean playing = false;
    private static volatile boolean autoPip = false;
    private static volatile String title = "";
    private static volatile String subtitle = "";
    private static volatile boolean hasNext = false;
    private static volatile boolean hasPrev = false;
    private static MediaPlugin instance;

    private MediaSession session;
    private BroadcastReceiver receiver;

    static boolean isPlaying() {
        return playing;
    }

    static boolean shouldAutoPip() {
        return playing && autoPip;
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
        clearNotification();
        if (session != null) {
            try {
                session.release();
            } catch (Throwable ignore) {}
            session = null;
        }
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
        title = "";
        subtitle = "";
        hasNext = false;
        hasPrev = false;
        publish(false);
        call.resolve();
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
                return;
            }
            if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(
                    getContext(), "android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
                return;
            }
            NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "播放控制", NotificationManager.IMPORTANCE_LOW);
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
            Notification.Builder nb = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(getContext(), CHANNEL)
                    : new Notification.Builder(getContext());
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
            Intent open = new Intent(getContext(), MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent piOpen = PendingIntent.getActivity(getContext(), 1, open, flags);

            Notification.Action prev = new Notification.Action.Builder(
                    android.R.drawable.ic_media_previous, "上一集",
                    broadcast(ACTION_PREV, 2, flags)).build();
            Notification.Action toggle = new Notification.Action.Builder(
                    playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                    playing ? "暂停" : "播放", broadcast(ACTION_TOGGLE, 3, flags)).build();
            Notification.Action next = new Notification.Action.Builder(
                    android.R.drawable.ic_media_next, "下一集",
                    broadcast(ACTION_NEXT, 4, flags)).build();

            nb.setSmallIcon(android.R.drawable.ic_media_play)
                    .setContentTitle(title)
                    .setContentText(subtitle.isEmpty() ? "MovieSMX" : subtitle)
                    .setContentIntent(piOpen)
                    .setOngoing(playing)
                    .setVisibility(Notification.VISIBILITY_PUBLIC)
                    .setShowWhen(false)
                    .setOnlyAlertOnce(true);
            if (session != null) {
                Notification.MediaStyle style = new Notification.MediaStyle()
                        .setMediaSession(session.getSessionToken())
                        .setShowActionsInCompactView(hasPrev ? 1 : 0);
                nb.setStyle(style);
            }
            if (hasPrev) nb.addAction(prev);
            nb.addAction(toggle);
            if (hasNext) nb.addAction(next);
            Notification n = nb.build();
            nm.notify(NOTIFY_ID, n);
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX-Media", "publish failed", t);
        }
    }

    private PendingIntent broadcast(String action, int req, int flags) {
        Intent i = new Intent(action);
        i.setPackage(getContext().getPackageName());
        return PendingIntent.getBroadcast(getContext(), req, i, flags);
    }

    private void clearNotification() {
        try {
            NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(NOTIFY_ID);
        } catch (Throwable ignore) {}
    }
}