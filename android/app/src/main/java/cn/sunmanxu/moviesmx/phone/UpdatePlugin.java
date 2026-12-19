package cn.sunmanxu.moviesmx.phone;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.util.Log;

import androidx.core.app.ActivityCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.util.ArrayList;

/**
 * App 内更新的 JS 门面：参数校验 + 起 UpdateService + 装包。
 * 真正的下载在 UpdateService（前台服务，切后台 / 息屏不会被系统掐网）。
 */
@CapacitorPlugin(name = "AppUpdate")
public class UpdatePlugin extends Plugin {

    private static final String TAG = "MovieSMX-Upd";

    @Override
    public void load() {
        UpdateService.bridge = this;
    }

    /** Service 把进度事件递回来，这里转给 WebView */
    void emitEvent(String event, JSObject data) {
        notifyListeners(event, data);
    }

    @PluginMethod
    public void download(final PluginCall call) {
        JSArray lines = call.getArray("lines");
        JSArray names = call.getArray("names");
        if (lines == null || lines.length() == 0) {
            call.reject("缺少下载地址");
            return;
        }
        final ArrayList<String> urls = new ArrayList<>();
        final ArrayList<String> labels = new ArrayList<>();
        try {
            for (int i = 0; i < lines.length(); i++) {
                urls.add(lines.getString(i));
                labels.add(names != null && i < names.length() ? names.getString(i) : ("线路 " + (i + 1)));
            }
        } catch (Exception e) {
            call.reject("下载参数不对");
            return;
        }

        String fileName = call.getString("fileName", "MovieSMX-update.apk");
        fileName = fileName.replaceAll("[^A-Za-z0-9._-]", "_");
        final long expected = readLong(call, "expectedSize", 0L);

        askNotifyPermission();
        UpdateService.start(getContext(), urls, labels, fileName, expected);

        File out = new File(new File(getContext().getCacheDir(), "updates"), fileName);
        JSObject r = new JSObject();
        r.put("ok", true);
        r.put("path", out.getAbsolutePath());
        call.resolve(r);
    }

    /**
     * 先下差分包再本地合成新 APK；差分包下载 / 合成 / 签名校验任何一步失败，
     * UpdateService 会自动改下 fallbackLines 里的完整包，不会让用户卡在半路。
     */
    @PluginMethod
    public void downloadPatch(final PluginCall call) {
        final ArrayList<String> urls = new ArrayList<>();
        final ArrayList<String> labels = new ArrayList<>();
        final ArrayList<String> fallbackUrls = new ArrayList<>();
        final ArrayList<String> fallbackLabels = new ArrayList<>();
        try {
            readLines(call.getArray("lines"), call.getArray("names"), urls, labels, 1);
            readLines(call.getArray("fallbackLines"), call.getArray("fallbackNames"),
                    fallbackUrls, fallbackLabels, 1);
        } catch (Exception e) {
            call.reject("增量下载参数不对");
            return;
        }
        if (urls.isEmpty() || fallbackUrls.isEmpty()) {
            call.reject("缺少下载地址");
            return;
        }

        String patchName = safeName(call.getString("fileName", "MovieSMX-update.patch"));
        String targetName = safeName(call.getString("targetFileName", "MovieSMX-update.apk"));
        final long patchExpected = readLong(call, "expectedSize", 0L);
        final long fullExpected = readLong(call, "targetSize", 0L);

        askNotifyPermission();
        UpdateService.startPatch(getContext(), urls, labels, patchName, patchExpected,
                fallbackUrls, fallbackLabels, targetName, fullExpected);

        File out = new File(new File(getContext().getCacheDir(), "updates"), targetName);
        JSObject r = new JSObject();
        r.put("ok", true);
        r.put("path", out.getAbsolutePath());
        call.resolve(r);
    }

    private static void readLines(JSArray lines, JSArray names,
                                  ArrayList<String> urls, ArrayList<String> labels, int startAt) throws Exception {
        if (lines == null) return;
        for (int i = 0; i < lines.length(); i++) {
            String u = lines.getString(i);
            if (u == null || u.isEmpty()) continue;
            urls.add(u);
            String label = names != null && i < names.length() ? names.getString(i) : null;
            labels.add(label == null || label.isEmpty() ? ("线路 " + (urls.size() + startAt - 1)) : label);
        }
    }

    private static String safeName(String name) {
        if (name == null || name.isEmpty()) return "MovieSMX-update.bin";
        return name.replaceAll("[^A-Za-z0-9._-]", "_");
    }

    /**
     * Capacitor 的 getLong 只认 Long，JSON 里小整数会被解析成 Integer 而返回 null；
     * 这里直接读原始数据，Integer / Long / Double / 字符串都能转。
     */
    private static long readLong(PluginCall call, String key, long fallback) {
        try {
            Object v = call.getData().opt(key);
            if (v instanceof Number) return ((Number) v).longValue();
            if (v instanceof String) {
                String s = ((String) v).trim();
                if (!s.isEmpty()) return Long.parseLong(s);
            }
        } catch (Throwable ignore) {}
        return fallback;
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        UpdateService.cancel(getContext());
        call.resolve();
    }

    @PluginMethod
    public void pause(PluginCall call) {
        UpdateService.pause(getContext());
        call.resolve();
    }

    @PluginMethod
    public void install(PluginCall call) {
        final String path = call.getString("path", "");
        final File f = new File(path);
        final JSObject r = new JSObject();
        if (!path.startsWith(getContext().getCacheDir().getAbsolutePath()) || !f.exists()) {
            r.put("ok", false);
            r.put("error", "安装包不在了，请重新下载");
            call.resolve(r);
            return;
        }
        if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
            r.put("ok", false);
            r.put("needPermission", true);
            r.put("error", "需要先允许安装应用");
            call.resolve(r);
            return;
        }
        try {
            Uri uri = androidx.core.content.FileProvider.getUriForFile(getContext(),
                    getContext().getPackageName() + ".fileprovider", f);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            r.put("ok", true);
        } catch (Throwable t) {
            Log.w(TAG, "start install failed", t);
            r.put("ok", false);
            r.put("error", "系统安装器没打开：" + t.getMessage());
        }
        call.resolve(r);
    }

    /** 用系统浏览器打开链接（下载直链、GitHub 发布页都走这里，别在 WebView 里开） */
    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) {
            call.resolve();
            return;
        }
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Throwable t) {
            Log.w(TAG, "open url failed", t);
        }
        call.resolve();
    }

    /** 跳到本应用的「安装未知应用」开关页 */
    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        try {
            Intent i = new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
            i.setData(Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Throwable t) {
            Log.w(TAG, "open install settings failed", t);
        }
        call.resolve();
    }

    /** 查缓存里的安装包还在不在（App 重开后恢复「安装」条用） */
    @PluginMethod
    public void exists(PluginCall call) {
        String path = call.getString("path", "");
        File f = new File(path);
        JSObject r = new JSObject();
        boolean ok = path.startsWith(getContext().getCacheDir().getAbsolutePath()) && f.isFile();
        r.put("exists", ok);
        if (ok) r.put("size", f.length());
        call.resolve(r);
    }

    /** Android 13+ 通知权限：只影响通知栏那条进度，拒绝也能下 */
    private void askNotifyPermission() {
        if (Build.VERSION.SDK_INT < 33) return;
        try {
            Context c = getContext();
            if (c.checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(getActivity(),
                        new String[]{"android.permission.POST_NOTIFICATIONS"}, 7412);
            }
        } catch (Throwable t) {
            Log.w(TAG, "ask notify permission failed", t);
        }
    }
}
