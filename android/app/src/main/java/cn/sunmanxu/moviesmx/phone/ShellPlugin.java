package cn.sunmanxu.moviesmx.phone;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Environment;

import androidx.core.app.NotificationCompat;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;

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

    /* ---------------- 分享 / 外部打开 / 深链 ---------------- */
    private static JSObject pendingLaunch;

    /** MainActivity 在 onCreate / onNewIntent 时调用，把外部 intent 先存起来等网页来取 */
    public static synchronized void captureFromIntent(Context ctx, Intent intent) {
        if (ctx == null || intent == null || intent.getAction() == null) return;
        try {
            String action = intent.getAction();
            JSObject out = new JSObject();
            if (Intent.ACTION_VIEW.equals(action)) {
                Uri data = intent.getData();
                if (data == null) return;
                String scheme = data.getScheme() == null ? "" : data.getScheme();
                if ("moviesmx".equalsIgnoreCase(scheme)) {
                    out.put("type", "deeplink");
                    out.put("uri", data.toString());
                } else if ("content".equalsIgnoreCase(scheme) || "file".equalsIgnoreCase(scheme)) {
                    String mime = intent.getType() == null ? "" : intent.getType();
                    if (mime.startsWith("video/") || mime.isEmpty()) {
                        String path = copyUriToCache(ctx, data, mime);
                        if (path != null) {
                            out.put("type", "video");
                            out.put("path", path);
                            out.put("name", queryDisplayName(ctx, data));
                        }
                    }
                } else if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                    out.put("type", "url");
                    out.put("url", data.toString());
                }
            } else if (Intent.ACTION_SEND.equals(action)) {
                String mime = intent.getType() == null ? "" : intent.getType();
                if (mime.startsWith("video/")) {
                    Uri stream = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                    if (stream == null) stream = intent.getData();
                    if (stream != null) {
                        String path = copyUriToCache(ctx, stream, mime);
                        if (path != null) {
                            out.put("type", "video");
                            out.put("path", path);
                            out.put("name", queryDisplayName(ctx, stream));
                        }
                    }
                } else {
                    CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
                    String s = text == null ? "" : text.toString();
                    String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
                    out.put("type", "text");
                    out.put("text", s);
                    if (subject != null) out.put("subject", subject);
                }
            }
            if (out.has("type")) pendingLaunch = out;
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "captureFromIntent failed", t);
        }
    }

    private static String queryDisplayName(Context ctx, Uri uri) {
        try (android.database.Cursor c = ctx.getContentResolver().query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String n = c.getString(idx);
                    if (n != null && !n.isEmpty()) return n;
                }
            }
        } catch (Throwable ignore) {
            /* ignore */
        }
        String last = uri.getLastPathSegment();
        return last == null ? "分享的视频" : last;
    }

    private static String copyUriToCache(Context ctx, Uri uri, String mime) {
        try {
            File dir = new File(ctx.getCacheDir(), "shared");
            if (!dir.exists()) dir.mkdirs();
            String name = queryDisplayName(ctx, uri);
            String ext = "";
            int dot = name.lastIndexOf('.');
            if (dot >= 0 && dot < name.length() - 1) ext = name.substring(dot);
            if (ext.length() > 8) ext = "";
            File out = new File(dir, "shared_" + System.currentTimeMillis() + ext);
            try (InputStream in = ctx.getContentResolver().openInputStream(uri);
                 FileOutputStream fos = new FileOutputStream(out)) {
                if (in == null) return null;
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) fos.write(buf, 0, n);
            }
            return out.getAbsolutePath();
        } catch (Throwable t) {
            android.util.Log.w("MovieSMX", "copyUriToCache failed", t);
            return null;
        }
    }

    @PluginMethod
    public void consumeLaunch(PluginCall call) {
        JSObject r;
        synchronized (ShellPlugin.class) {
            if (pendingLaunch == null) {
                r = new JSObject();
                r.put("type", "none");
            } else {
                r = pendingLaunch;
                pendingLaunch = null;
            }
        }
        call.resolve(r);
    }

    /* ---------------- 下载通知 / 网络状态 ---------------- */
    @PluginMethod
    public void networkStatus(PluginCall call) {
        JSObject r = new JSObject();
        boolean online = true;
        boolean wifi = true;
        try {
            ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                Network n = cm.getActiveNetwork();
                if (n == null) {
                    online = false;
                    wifi = false;
                } else {
                    NetworkCapabilities cap = cm.getNetworkCapabilities(n);
                    online = cap != null && cap.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
                    wifi = cap != null && (cap.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                            || cap.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET));
                }
            }
        } catch (Throwable ignore) {
            /* 查不到就放行，别把下载卡死 */
        }
        r.put("online", online);
        r.put("wifi", wifi);
        call.resolve(r);
    }

    @PluginMethod
    public void notifyDownload(PluginCall call) {
        try {
            Context ctx = getContext();
            String id = call.getString("id", "download");
            String title = call.getString("title", "MovieSMX 下载");
            String text = call.getString("text", "");
            int progress = call.getInt("progress", -1);
            boolean done = Boolean.TRUE.equals(call.getBoolean("done", false));
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) {
                call.resolve();
                return;
            }
            String chId = "mx_download";
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel ch = new NotificationChannel(chId, "离线下载", NotificationManager.IMPORTANCE_LOW);
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
            Intent open = new Intent(ctx, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            open.setData(Uri.parse("moviesmx://downloads"));
            PendingIntent pi = PendingIntent.getActivity(ctx, 9911, open,
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE : PendingIntent.FLAG_UPDATE_CURRENT);
            NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, chId)
                    .setSmallIcon(done ? android.R.drawable.stat_sys_download_done : android.R.drawable.stat_sys_download)
                    .setContentTitle(title == null ? "MovieSMX 下载" : title)
                    .setContentText(text == null ? "" : text)
                    .setOngoing(!done)
                    .setOnlyAlertOnce(true)
                    .setContentIntent(pi)
                    .setPriority(NotificationCompat.PRIORITY_LOW);
            if (!done && progress >= 0) {
                b.setProgress(100, Math.min(100, Math.max(0, progress)), false);
            } else if (!done) {
                b.setProgress(0, 0, true);
            }
            nm.notify(("mxdl:" + id).hashCode(), b.build());
            call.resolve();
        } catch (Throwable t) {
            call.resolve();
        }
    }

    @PluginMethod
    public void clearDownloadNotify(PluginCall call) {
        try {
            String id = call.getString("id", "download");
            NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(("mxdl:" + id).hashCode());
        } catch (Throwable ignore) {
            /* ignore */
        }
        call.resolve();
    }

    /* ---------------- 桌面小组件数据 ---------------- */
    @PluginMethod
    public void setWidgetData(PluginCall call) {
        try {
            SharedPreferences sp = getContext().getSharedPreferences("mx_widget", Context.MODE_PRIVATE);
            sp.edit()
                    .putBoolean("has", Boolean.TRUE.equals(call.getBoolean("has", false)))
                    .putString("title", call.getString("title", ""))
                    .putString("sub", call.getString("sub", ""))
                    .putInt("progress", call.getInt("progress", 0))
                    .apply();
            ContinueWidgetProvider.updateAll(getContext());
        } catch (Throwable ignore) {
            /* ignore */
        }
        call.resolve();
    }
}

