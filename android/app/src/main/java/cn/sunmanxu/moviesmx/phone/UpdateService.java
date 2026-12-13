package cn.sunmanxu.moviesmx.phone;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;

/**
 * 下载安装包的前台服务。
 *
 * 为什么必须用前台服务：普通后台线程在 App 切后台 / 息屏后会被系统掐 socket
 * （典型报错 "Software caused connection abort"），几十 MB 的包根本下不完。
 * 挂上 dataSync 类型的前台服务，系统才认这是「用户可见的下载」，不会限制网络。
 *
 * 进度两个出口：
 * 1) 通知栏（startForeground 那条，百分比 + 已下 / 总量 + 当前线路）
 * 2) 回调给 UpdatePlugin → 发给 WebView，画 App 内那条浮条
 */
public class UpdateService extends Service {

    private static final String TAG = "MovieSMX-Upd";
    private static final String CHANNEL_ID = "app-update";
    private static final int NOTIFY_ID = 4701;
    private static final long SLOW_BYTES_PER_SEC = 200 * 1024;
    private static final long SLOW_AFTER_MS = 8000;

    static final String ACTION_START = "cn.sunmanxu.moviesmx.phone.UPDATE_START";
    static final String ACTION_CANCEL = "cn.sunmanxu.moviesmx.phone.UPDATE_CANCEL";

    /** 插件实例，用来把进度事件转给 WebView。同一进程，静态引用够了 */
    static volatile UpdatePlugin bridge;

    private volatile boolean cancelled = false;
    private volatile Thread worker;
    private volatile HttpURLConnection current;

    static void start(Context ctx, ArrayList<String> urls, ArrayList<String> names, String fileName, long expected) {
        Intent i = new Intent(ctx, UpdateService.class);
        i.setAction(ACTION_START);
        i.putStringArrayListExtra("urls", urls);
        i.putStringArrayListExtra("names", names);
        i.putExtra("fileName", fileName);
        i.putExtra("expected", expected);
        ContextCompat.startForegroundService(ctx, i);
    }

    static void cancel(Context ctx) {
        Intent i = new Intent(ctx, UpdateService.class);
        i.setAction(ACTION_CANCEL);
        try {
            ctx.startService(i);
        } catch (Throwable t) {
            Log.w(TAG, "cancel service failed", t);
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_CANCEL.equals(intent.getAction())) {
            cancelled = true;
            HttpURLConnection c = current;
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Throwable ignore) {}
            }
            stopSelf();
            return START_NOT_STICKY;
        }

        final ArrayList<String> urls = intent.getStringArrayListExtra("urls");
        final ArrayList<String> names = intent.getStringArrayListExtra("names");
        final String fileName = intent.getStringExtra("fileName");
        final long expected = intent.getLongExtra("expected", 0L);
        if (urls == null || urls.isEmpty() || fileName == null) {
            stopSelf();
            return START_NOT_STICKY;
        }

        File dir = new File(getCacheDir(), "updates");
        if (!dir.exists()) dir.mkdirs();
        final File out = new File(dir, fileName);
        if (expected > 0 && out.exists() && out.length() >= expected) out.delete();

        // 5 秒内必须 startForeground，否则系统判 ANR / 直接杀
        Notification n = buildProgress(0, 0, 0, "准备下载");
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFY_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIFY_ID, n);
        }

        final ArrayList<String> u = new ArrayList<>(urls);
        final ArrayList<String> l = new ArrayList<>(names == null ? new ArrayList<String>() : names);
        while (l.size() < u.size()) l.add("线路 " + (l.size() + 1));

        cancelled = false;
        worker = new Thread(() -> run(u, l, out, expected), "smx-update-dl");
        worker.setDaemon(true);
        worker.start();
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        cancelled = true;
        super.onDestroy();
    }

    /* ------------------------------------------------------------------ 下载 */

    private void run(ArrayList<String> urls, ArrayList<String> labels, File out, long expected) {
        String lastError = "下载失败";
        long offset = out.exists() ? out.length() : 0;
        int bestIdx = 0;
        long bestBytes = offset;

        for (int i = 0; i < urls.size(); i++) {
            if (cancelled) break;
            for (int tries = 0; tries < 2; tries++) {
                if (cancelled) break;
                switchLine(i, labels.get(i));
                try {
                    offset = attempt(urls.get(i), labels.get(i), out, i, urls.size(), offset);
                    if (cancelled) break;
                    if (expected > 0 && out.length() != expected) {
                        lastError = "安装包大小不对，换条线路重下";
                        out.delete();
                        offset = 0;
                        break;
                    }
                    finishOk(out, labels.get(i));
                    return;
                } catch (SlowLineException slow) {
                    lastError = "这条线路太慢，已自动换线";
                    offset = out.exists() ? out.length() : 0;
                    break;
                } catch (NotApkException na) {
                    lastError = na.getMessage() == null ? "线路返回的不是安装包" : na.getMessage();
                    if (out.exists()) out.delete();
                    offset = 0;
                    break;
                } catch (CancelledException ce) {
                    if (out.exists()) out.delete();
                    fail("已取消下载");
                    return;
                } catch (Throwable t) {
                    lastError = t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
                    Log.w(TAG, "line failed: " + labels.get(i) + " -> " + lastError);
                    offset = out.exists() ? out.length() : 0;
                    sleepQuiet(1200);
                }
                if (offset > bestBytes) {
                    bestBytes = offset;
                    bestIdx = i;
                }
            }
        }

        // 兜底：挑下得最多的那条死磕三次，最后一次不再按速度换线
        for (int k = 0; k < 3 && !cancelled; k++) {
            int pick = bestIdx;
            try {
                switchLine(pick, labels.get(pick));
                offset = attempt(urls.get(pick), labels.get(pick), out, urls.size() - 1, urls.size(), offset);
                if (cancelled) break;
                if (expected > 0 && out.length() != expected) {
                    lastError = "安装包不完整，请重试";
                    out.delete();
                    offset = 0;
                } else {
                    finishOk(out, labels.get(pick));
                    return;
                }
            } catch (CancelledException ce) {
                if (out.exists()) out.delete();
                fail("已取消下载");
                return;
            } catch (Throwable t) {
                lastError = t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
                offset = out.exists() ? out.length() : 0;
                sleepQuiet(2000);
            }
        }

        fail(cancelled ? "已取消下载" : lastError);
    }

    private void attemptCore() {}

    /**
     * 从一条线路下（或续下）。resumeFrom > 0 带 Range：镜像回 206 就接着写，
     * 回 200 说明不支持续传，只能清空重来。返回「文件当前总字节数」。
     */
    private long attempt(String urlStr, String label, File out, int index, int count, long resumeFrom)
            throws Exception {
        HttpURLConnection conn = null;
        FileOutputStream fos = null;
        InputStream in = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(25000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", "MovieSMX-Android");
            conn.setRequestProperty("Accept", "*/*");
            if (resumeFrom > 0) conn.setRequestProperty("Range", "bytes=" + resumeFrom + "-");
            current = conn;

            int code = conn.getResponseCode();
            boolean append;
            long base;
            long total;
            if (code == 206 && resumeFrom > 0) {
                append = true;
                base = resumeFrom;
                long len = conn.getContentLengthLong();
                total = len > 0 ? base + len : -1;
            } else if (code == HttpURLConnection.HTTP_OK) {
                append = false;
                base = 0;
                total = conn.getContentLengthLong();
            } else {
                throw new Exception("HTTP " + code);
            }

            in = conn.getInputStream();
            fos = new FileOutputStream(out, append);
            byte[] buf = new byte[32 * 1024];
            long got = 0;
            long start = System.currentTimeMillis();
            long winStart = start;
            long winBytes = 0;
            long lastEmit = 0;
            boolean headerChecked = base > 0;
            int n;
            while ((n = in.read(buf)) != -1) {
                if (cancelled) throw new CancelledException();
                if (!headerChecked) {
                    if (n < 2 || buf[0] != 0x50 || buf[1] != 0x4B) {
                        throw new NotApkException("这条线路返回的不是安装包");
                    }
                    headerChecked = true;
                }
                fos.write(buf, 0, n);
                got += n;
                winBytes += n;
                long now = System.currentTimeMillis();
                long overall = base + got;
                if (now - lastEmit >= 250) {
                    lastEmit = now;
                    double speed = winBytes * 1000.0 / Math.max(1L, now - winStart);
                    if (now - winStart > 1500) {
                        winStart = now;
                        winBytes = 0;
                    }
                    emitProgress(overall, total, speed, label, index);
                }
                if (index < count - 1 && now - start > SLOW_AFTER_MS) {
                    double avg = (base + got) * 1000.0 / Math.max(1L, now - start);
                    if (total > 0 && avg < SLOW_BYTES_PER_SEC) throw new SlowLineException();
                }
            }
            fos.flush();
            long overall = base + got;
            if (total > 0 && overall < total) {
                throw new Exception("下载不完整（" + overall + "/" + total + "）");
            }
            emitProgress(overall, total > 0 ? total : overall, 0, label, index);
            return overall;
        } finally {
            current = null;
            try {
                if (fos != null) fos.close();
            } catch (Throwable ignore) {}
            try {
                if (in != null) in.close();
            } catch (Throwable ignore) {}
            if (conn != null) conn.disconnect();
        }
    }

    private void finishOk(File out, String label) {
        final long size = out.length();
        JSObject d = new JSObject();
        d.put("path", out.getAbsolutePath());
        d.put("size", size);
        d.put("line", label);
        emit("done", d);

        Notification n = buildDone(out, label);
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIFY_ID, n);
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_DETACH);
            else stopForeground(false);
        }
        stopSelf();
    }

    private void fail(String message) {
        JSObject o = new JSObject();
        o.put("message", message);
        emit("failed", o);
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(NOTIFY_ID);
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private void emit(String event, JSObject data) {
        UpdatePlugin b = bridge;
        if (b != null) b.emitEvent(event, data);
    }

    private void emitProgress(long got, long total, double speed, String line, int idx) {
        int pct = total > 0 ? (int) Math.min(100, Math.max(0, got * 100 / total)) : 0;
        JSObject o = new JSObject();
        o.put("received", got);
        o.put("total", total);
        o.put("percent", pct);
        o.put("speed", speed);
        o.put("line", line);
        o.put("lineIndex", idx);
        emit("progress", o);
        updateNotify(pct, got, total, line);
    }

    private void switchLine(int idx, String line) {
        JSObject o = new JSObject();
        o.put("lineIndex", idx);
        o.put("line", line);
        emit("switched", o);
    }

    /* ------------------------------------------------------------------ 通知 */

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID, "软件更新下载", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("下载新版本安装包时的进度");
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    private PendingIntent contentIntent() {
        Intent i = new Intent(this, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(this, 4101, i, flags);
    }

    private Notification buildProgress(int pct, long got, long total, String line) {
        ensureChannel();
        String mb = String.format(java.util.Locale.US, "%.1f / %.1f MB",
                got / 1048576.0, total / 1048576.0);
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle("MovieSMX 正在下载更新")
                .setContentText(total > 0 ? mb : "已连接，等数据…")
                .setSubText(line)
                .setProgress(100, pct, total <= 0)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(contentIntent())
                .build();
    }

    private void updateNotify(int pct, long got, long total, String line) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIFY_ID, buildProgress(pct, got, total, line));
        } catch (Throwable t) {
            Log.w(TAG, "updateNotify failed", t);
        }
    }

    private Notification buildDone(File apk, String line) {
        ensureChannel();
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 4102, installIntent(apk), flags);
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("更新已下载完成")
                .setContentText("点这里安装（来自 " + line + "）")
                .setStyle(new NotificationCompat.BigTextStyle()
                        .bigText("安装包已下好，点这条通知直接进系统安装界面；装完打开 MovieSMX 就是新版本。"))
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build();
    }

    private Intent installIntent(File apk) {
        Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", apk);
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        return i;
    }

    private static void sleepQuiet(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignore) {
            Thread.currentThread().interrupt();
        }
    }

    /* ------------------------------------------------------------------ 内部异常 */

    private static class SlowLineException extends Exception {}

    private static class CancelledException extends Exception {}

    private static class NotApkException extends Exception {
        NotApkException(String msg) {
            super(msg);
        }
    }
}
