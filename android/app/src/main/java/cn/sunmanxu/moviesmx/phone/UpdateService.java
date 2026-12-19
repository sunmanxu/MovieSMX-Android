package cn.sunmanxu.moviesmx.phone;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.content.pm.Signature;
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
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * 下载安装包 / 增量补丁的前台服务。
 *
 * 为什么必须用前台服务：普通后台线程在 App 切后台 / 息屏后会被系统掐 socket
 * （典型报错 "Software caused connection abort"），几十 MB 的包根本下不完。
 * 挂上 dataSync 类型的前台服务，系统才认这是「用户可见的下载」，不会限制网络。
 *
 * 增量更新走 ACTION_PATCH：先下差分包，用当前已安装 APK 做字节级合成，
 * 校验合成包的签名与版本号；任何一步失败自动改下完整 APK。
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
    private static final byte[] APK_MAGIC = new byte[]{0x50, 0x4B};
    private static final byte[] PATCH_MAGIC = "SMXDIF01".getBytes(StandardCharsets.US_ASCII);

    static final String ACTION_START = "cn.sunmanxu.moviesmx.phone.UPDATE_START";
    static final String ACTION_PATCH = "cn.sunmanxu.moviesmx.phone.UPDATE_PATCH";
    static final String ACTION_CANCEL = "cn.sunmanxu.moviesmx.phone.UPDATE_CANCEL";
    static final String ACTION_PAUSE = "cn.sunmanxu.moviesmx.phone.UPDATE_PAUSE";

    /** 插件实例，用来把进度事件转给 WebView。同一进程，静态引用够了 */
    static volatile UpdatePlugin bridge;

    private volatile boolean cancelled = false;
    private volatile boolean paused = false;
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

    static void startPatch(Context ctx, ArrayList<String> urls, ArrayList<String> names,
                           String patchName, long patchExpected,
                           ArrayList<String> fallbackUrls, ArrayList<String> fallbackNames,
                           String targetName, long fullExpected) {
        Intent i = new Intent(ctx, UpdateService.class);
        i.setAction(ACTION_PATCH);
        i.putStringArrayListExtra("urls", urls);
        i.putStringArrayListExtra("names", names);
        i.putExtra("fileName", patchName);
        i.putExtra("expected", patchExpected);
        i.putStringArrayListExtra("fallbackUrls", fallbackUrls);
        i.putStringArrayListExtra("fallbackNames", fallbackNames);
        i.putExtra("targetFileName", targetName);
        i.putExtra("fullExpected", fullExpected);
        ContextCompat.startForegroundService(ctx, i);
    }

    /** 暂停：断开当前连接但保留已下载的半成品，续下时用 Range 接着写 */
    static void pause(Context ctx) {
        Intent i = new Intent(ctx, UpdateService.class);
        i.setAction(ACTION_PAUSE);
        try {
            ctx.startService(i);
        } catch (Throwable t) {
            Log.w(TAG, "pause service failed", t);
        }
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
        if (ACTION_PAUSE.equals(intent.getAction())) {
            paused = true;
            HttpURLConnection c = current;
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Throwable ignore) {}
            }
            if (worker == null) stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_CANCEL.equals(intent.getAction())) {
            cancelled = true;
            paused = false;
            HttpURLConnection c = current;
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Throwable ignore) {}
            }
            stopSelf();
            return START_NOT_STICKY;
        }

        final boolean patchReq = ACTION_PATCH.equals(intent.getAction());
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

        if (patchReq) {
            final ArrayList<String> fallbackUrls = intent.getStringArrayListExtra("fallbackUrls");
            final String targetFileName = intent.getStringExtra("targetFileName");
            final long fullExpected = intent.getLongExtra("fullExpected", 0L);
            if (fallbackUrls == null || fallbackUrls.isEmpty() || targetFileName == null) {
                stopSelf();
                return START_NOT_STICKY;
            }

            final File patchFile = new File(dir, fileName);
            final File targetFile = new File(dir, targetFileName);
            if (expected > 0 && patchFile.exists() && patchFile.length() >= expected) patchFile.delete();

            Notification n = buildProgress(0, 0, 0, "准备下载增量包", true);
            startForegroundCompat(n);

            final ArrayList<String> pu = new ArrayList<>(urls);
            final ArrayList<String> pl = normalizeLabels(names, pu.size());
            final ArrayList<String> fullU = new ArrayList<>(fallbackUrls);
            final ArrayList<String> fullL = normalizeLabels(
                    intent.getStringArrayListExtra("fallbackNames"), fullU.size());

            cancelled = false;
            paused = false;
            worker = new Thread(() -> runPatch(pu, pl, patchFile, expected, fullU, fullL, targetFile, fullExpected),
                    "smx-update-patch");
            worker.setDaemon(true);
            worker.start();
            return START_NOT_STICKY;
        }

        final File out = new File(dir, fileName);
        if (expected > 0 && out.exists() && out.length() >= expected) out.delete();

        // 5 秒内必须 startForeground，否则系统判 ANR / 直接杀
        Notification n = buildProgress(0, 0, 0, "准备下载", false);
        startForegroundCompat(n);

        final ArrayList<String> u = new ArrayList<>(urls);
        final ArrayList<String> l = normalizeLabels(names, u.size());

        cancelled = false;
        paused = false;
        worker = new Thread(() -> run(u, l, out, expected), "smx-update-dl");
        worker.setDaemon(true);
        worker.start();
        return START_NOT_STICKY;
    }

    private void startForegroundCompat(Notification n) {
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFY_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIFY_ID, n);
        }
    }

    private static ArrayList<String> normalizeLabels(ArrayList<String> names, int count) {
        ArrayList<String> l = new ArrayList<>(names == null ? new ArrayList<String>() : names);
        while (l.size() < count) l.add("线路 " + (l.size() + 1));
        return l;
    }

    @Override
    public void onDestroy() {
        cancelled = true;
        super.onDestroy();
    }

    /* ------------------------------------------------------------------ 下载 */

    private void run(ArrayList<String> urls, ArrayList<String> labels, File out, long expected) {
        DlResult r = downloadWithLines(urls, labels, out, expected, false, "full");
        if (r.paused) {
            emitPaused(out, r.line, "full", urls.size());
            return;
        }
        if (r.cancelled) {
            if (out.exists()) out.delete();
            fail("已取消下载");
            return;
        }
        if (!r.ok) {
            fail(r.error);
            return;
        }
        finishOk(out, r.line, false, urls.size());
    }

    /**
     * 增量更新主流程：差分包下载 → 本地合成 → 校验签名/版本 → 成功；否则自动回退完整包。
     */
    private void runPatch(ArrayList<String> patchUrls, ArrayList<String> patchLabels,
                          File patchFile, long patchExpected,
                          ArrayList<String> fallbackUrls, ArrayList<String> fallbackLabels,
                          File targetFile, long fullExpected) {
        // 先只读补丁头 72 字节，核对补丁对应的旧 APK 大小；不匹配就别白下几 MB 差分包
        long patchOldSize = probePatchOldSize(patchUrls);
        long installedSize = new File(getApplicationInfo().sourceDir).length();
        if (patchOldSize > 0 && installedSize != patchOldSize) {
            Log.w(TAG, "patch base mismatch: installed=" + installedSize + " patchOld=" + patchOldSize);
            if (patchFile.exists()) patchFile.delete();
            emitFallback("当前安装包与增量包不匹配，已直接改用完整包", fallbackUrls.size(), fullExpected);
            DlResult sr = downloadWithLines(fallbackUrls, fallbackLabels, targetFile, fullExpected, false, "full");
            if (sr.paused) {
                emitPaused(targetFile, sr.line, "full", fallbackUrls.size());
                return;
            }
            if (sr.cancelled) {
                if (targetFile.exists()) targetFile.delete();
                fail("已取消下载");
                return;
            }
            if (!sr.ok) {
                fail(sr.error);
                return;
            }
            finishOk(targetFile, sr.line, false, fallbackUrls.size());
            return;
        }

        DlResult pr = downloadWithLines(patchUrls, patchLabels, patchFile, patchExpected, true, "patch");
        if (pr.paused) {
            emitPaused(patchFile, pr.line, "patch", patchUrls.size());
            return;
        }
        if (pr.cancelled) {
            if (patchFile.exists()) patchFile.delete();
            fail("已取消下载");
            return;
        }

        if (pr.ok) {
            File tmp = new File(targetFile.getParentFile(), targetFile.getName() + ".tmp");
            try {
                if (tmp.exists()) tmp.delete();
                DeltaPatch.apply(new File(getApplicationInfo().sourceDir), patchFile, tmp);
                if (cancelled) {
                    if (tmp.exists()) tmp.delete();
                    if (patchFile.exists()) patchFile.delete();
                    fail("已取消下载");
                    return;
                }
                verifyPatchedApk(tmp, fullExpected);
                if (targetFile.exists()) targetFile.delete();
                if (!tmp.renameTo(targetFile)) throw new Exception("安装包写入失败");
                if (patchFile.exists()) patchFile.delete();
                finishOk(targetFile, pr.line, true, patchUrls.size());
                return;
            } catch (Throwable t) {
                Log.w(TAG, "patch apply failed", t);
                if (tmp.exists()) tmp.delete();
                if (patchFile.exists()) patchFile.delete();
                if (cancelled) {
                    fail("已取消下载");
                    return;
                }
                String why = t.getMessage() == null ? "" : t.getMessage();
                emitFallback(why.isEmpty() ? "增量更新失败，已自动改用完整包"
                        : "增量更新失败（" + why + "），已自动改用完整包", fallbackUrls.size(), fullExpected);
            }
        } else {
            if (patchFile.exists()) patchFile.delete();
            if (cancelled) {
                fail("已取消下载");
                return;
            }
            emitFallback("增量更新线路不可用，已自动改用完整包", fallbackUrls.size(), fullExpected);
        }

        if (cancelled) {
            fail("已取消下载");
            return;
        }
        if (targetFile.exists()) targetFile.delete();
        DlResult fr = downloadWithLines(fallbackUrls, fallbackLabels, targetFile, fullExpected, false, "full");
        if (fr.paused) {
            emitPaused(targetFile, fr.line, "full", fallbackUrls.size());
            return;
        }
        if (fr.cancelled) {
            if (targetFile.exists()) targetFile.delete();
            fail("已取消下载");
            return;
        }
        if (!fr.ok) {
            fail(fr.error);
            return;
        }
        finishOk(targetFile, fr.line, false, fallbackUrls.size());
    }

    private DlResult downloadWithLines(ArrayList<String> urls, ArrayList<String> labels, File out,
                                       long expected, boolean patchMode, String mode) {
        String lastError = patchMode ? "增量包下载失败" : "下载失败";
        long offset = out.exists() ? out.length() : 0;
        if (expected > 0 && offset > expected) {
            out.delete();
            offset = 0;
        }
        int bestIdx = 0;
        long bestBytes = offset;

        for (int i = 0; i < urls.size(); i++) {
            if (paused) return DlResult.paused(labels.get(i), out.exists() ? out.length() : offset);
            if (cancelled) break;
            for (int tries = 0; tries < 2; tries++) {
                if (paused) return DlResult.paused(labels.get(i), out.exists() ? out.length() : offset);
                if (cancelled) break;
                switchLine(i, labels.get(i), mode);
                try {
                    offset = attempt(urls.get(i), labels.get(i), out, i, urls.size(), offset, patchMode, mode);
                    if (paused) return DlResult.paused(labels.get(i), out.exists() ? out.length() : offset);
                    if (cancelled) break;
                    if (expected > 0 && out.length() != expected) {
                        lastError = patchMode ? "增量包大小不对，换条线路重下" : "安装包大小不对，换条线路重下";
                        out.delete();
                        offset = 0;
                        break;
                    }
                    return DlResult.ok(labels.get(i));
                } catch (PausedException pe) {
                    return DlResult.paused(labels.get(i), out.exists() ? out.length() : offset);
                } catch (SlowLineException slow) {
                    if (paused) return DlResult.paused(labels.get(i), out.exists() ? out.length() : offset);
                    lastError = "这条线路太慢，已自动换线";
                    offset = out.exists() ? out.length() : 0;
                    break;
                } catch (NotApkException na) {
                    lastError = na.getMessage() == null
                            ? (patchMode ? "线路返回的不是增量包" : "线路返回的不是安装包")
                            : na.getMessage();
                    if (out.exists()) out.delete();
                    offset = 0;
                    break;
                } catch (CancelledException ce) {
                    if (out.exists()) out.delete();
                    return DlResult.cancelled();
                } catch (Throwable t) {
                    if (paused) return DlResult.paused(labels.get(i), out.exists() ? out.length() : offset);
                    if (cancelled) return DlResult.cancelled();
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
            if (paused) return DlResult.paused(labels.get(bestIdx), out.exists() ? out.length() : offset);
            int pick = bestIdx;
            try {
                switchLine(pick, labels.get(pick), mode);
                offset = attempt(urls.get(pick), labels.get(pick), out, urls.size() - 1,
                        urls.size(), offset, patchMode, mode);
                if (paused) return DlResult.paused(labels.get(pick), out.exists() ? out.length() : offset);
                if (cancelled) break;
                if (expected > 0 && out.length() != expected) {
                    lastError = patchMode ? "增量包不完整，请重试" : "安装包不完整，请重试";
                    out.delete();
                    offset = 0;
                } else {
                    return DlResult.ok(labels.get(pick));
                }
            } catch (PausedException pe) {
                return DlResult.paused(labels.get(pick), out.exists() ? out.length() : offset);
            } catch (CancelledException ce) {
                if (out.exists()) out.delete();
                return DlResult.cancelled();
            } catch (Throwable t) {
                if (paused) return DlResult.paused(labels.get(pick), out.exists() ? out.length() : offset);
                lastError = t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
                offset = out.exists() ? out.length() : 0;
                sleepQuiet(2000);
            }
        }

        if (paused) return DlResult.paused(labels.get(bestIdx), out.exists() ? out.length() : offset);
        if (cancelled) return DlResult.cancelled();
        return DlResult.fail(lastError);
    }

    /**
     * 从一条线路下（或续下）。resumeFrom > 0 带 Range：镜像回 206 就接着写，
     * 回 200 说明不支持续传，只能清空重来。返回「文件当前总字节数」。
     */
    private long attempt(String urlStr, String label, File out, int index, int count, long resumeFrom,
                         boolean patchMode, String mode) throws Exception {
        HttpURLConnection conn = null;
        FileOutputStream fos = null;
        InputStream in = null;
        try {
            if (paused) throw new PausedException();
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
            byte[] magic = patchMode ? PATCH_MAGIC : APK_MAGIC;
            byte[] head = new byte[magic.length];
            int headGot = base > 0 ? magic.length : 0;
            int n;
            while ((n = in.read(buf)) != -1) {
                if (paused) throw new PausedException();
                if (cancelled) throw new CancelledException();
                if (headGot < magic.length) {
                    int copy = Math.min(n, magic.length - headGot);
                    System.arraycopy(buf, 0, head, headGot, copy);
                    headGot += copy;
                    if (headGot >= magic.length && !magicMatches(head, magic)) {
                        throw new NotApkException(patchMode ? "这条线路返回的不是增量包" : "这条线路返回的不是安装包");
                    }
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
                    emitProgress(overall, total, speed, label, index, mode);
                }
                if (index < count - 1 && now - start > SLOW_AFTER_MS) {
                    double avg = (base + got) * 1000.0 / Math.max(1L, now - start);
                    if (total > 0 && avg < SLOW_BYTES_PER_SEC) throw new SlowLineException();
                }
            }
            if (headGot < magic.length) {
                throw new Exception("文件不完整");
            }
            fos.flush();
            long overall = base + got;
            if (total > 0 && overall < total) {
                throw new Exception("下载不完整（" + overall + "/" + total + "）");
            }
            emitProgress(overall, total > 0 ? total : overall, 0, label, index, mode);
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

    private static boolean magicMatches(byte[] head, byte[] magic) {
        if (head.length != magic.length) return false;
        for (int i = 0; i < magic.length; i++) {
            if (head[i] != magic[i]) return false;
        }
        return true;
    }

    /** 合成包必须还是同一个包名、同一个签名、版本号更高，否则不准拉起安装器 */
    private void verifyPatchedApk(File apk, long expectedSize) throws Exception {
        if (!apk.isFile()) throw new Exception("合成包不存在");
        if (expectedSize > 0 && apk.length() != expectedSize) {
            throw new Exception("合成包大小不对");
        }
        try (ZipFile zf = new ZipFile(apk)) {
            ZipEntry manifest = zf.getEntry("AndroidManifest.xml");
            ZipEntry dex = zf.getEntry("classes.dex");
            if (manifest == null || dex == null) throw new Exception("合成包不是有效 APK");
        }

        PackageManager pm = getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28
                ? PackageManager.GET_SIGNING_CERTIFICATES
                : PackageManager.GET_SIGNATURES;
        PackageInfo newInfo = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        PackageInfo curInfo = pm.getPackageInfo(getPackageName(), flags);
        if (newInfo == null || curInfo == null) throw new Exception("读不到安装包信息");
        if (!getPackageName().equals(newInfo.packageName)) throw new Exception("包名不一致");

        long curVc = Build.VERSION.SDK_INT >= 28 ? curInfo.getLongVersionCode() : curInfo.versionCode;
        long newVc = Build.VERSION.SDK_INT >= 28 ? newInfo.getLongVersionCode() : newInfo.versionCode;
        if (newVc <= curVc) throw new Exception("版本号没有提升");

        Signature[] ns = apkSignatures(newInfo);
        Signature[] cs = apkSignatures(curInfo);
        if (ns == null || cs == null || ns.length == 0 || ns.length != cs.length) {
            throw new Exception("签名信息缺失");
        }
        for (int i = 0; i < ns.length; i++) {
            if (!Arrays.equals(ns[i].toByteArray(), cs[i].toByteArray())) {
                throw new Exception("签名不一致");
            }
        }
    }

    private static Signature[] apkSignatures(PackageInfo pi) {
        if (Build.VERSION.SDK_INT >= 28 && pi.signingInfo != null) {
            Signature[] s = pi.signingInfo.getApkContentsSigners();
            if (s != null && s.length > 0) return s;
        }
        return pi.signatures;
    }

    /** 暂停完成：保留半成品文件，把路径与进度发给网页 */
    private void emitPaused(File out, String label, String mode, int lineCount) {
        JSObject d = new JSObject();
        d.put("path", out.getAbsolutePath());
        d.put("size", out.length());
        d.put("line", label == null ? "" : label);
        d.put("mode", mode);
        d.put("lineCount", lineCount);
        emit("paused", d);
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(NOTIFY_ID);
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
        else stopForeground(true);
        stopSelf();
    }

    /** 只取补丁头 72 字节，读出旧 APK 应有多大；拿不到返回 -1（照常试补丁） */
    private long probePatchOldSize(ArrayList<String> urls) {
        for (int i = 0; i < Math.min(urls.size(), 3); i++) {
            HttpURLConnection conn = null;
            InputStream in = null;
            try {
                conn = (HttpURLConnection) new URL(urls.get(i)).openConnection();
                conn.setConnectTimeout(3500);
                conn.setReadTimeout(4000);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("User-Agent", "MovieSMX-Android");
                conn.setRequestProperty("Range", "bytes=0-71");
                int code = conn.getResponseCode();
                if (code != 200 && code != 206) continue;
                in = conn.getInputStream();
                byte[] head = new byte[72];
                int got = 0;
                while (got < 72) {
                    int n = in.read(head, got, 72 - got);
                    if (n < 0) break;
                    got += n;
                }
                if (got < 72) continue;
                if (!magicMatches(Arrays.copyOfRange(head, 0, 8), PATCH_MAGIC)) continue;
                long v = 0;
                for (int b = 7; b >= 0; b--) v = (v << 8) | (head[8 + b] & 0xffL);
                if (v > 0 && v < 600L * 1024 * 1024) return v;
            } catch (Throwable ignore) {
            } finally {
                try { if (in != null) in.close(); } catch (Throwable ignore) {}
                if (conn != null) conn.disconnect();
            }
        }
        return -1;
    }

    private void finishOk(File out, String label, boolean viaPatch, int lineCount) {
        final long size = out.length();
        JSObject d = new JSObject();
        d.put("path", out.getAbsolutePath());
        d.put("size", size);
        d.put("line", label);
        d.put("mode", viaPatch ? "patch" : "full");
        emit("done", d);

        Notification n = buildDone(out, label, viaPatch);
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

    private void emitProgress(long got, long total, double speed, String line, int idx, String mode) {
        int pct = total > 0 ? (int) Math.min(100, Math.max(0, got * 100 / total)) : 0;
        JSObject o = new JSObject();
        o.put("received", got);
        o.put("total", total);
        o.put("percent", pct);
        o.put("speed", speed);
        o.put("line", line);
        o.put("lineIndex", idx);
        o.put("mode", mode);
        emit("progress", o);
        updateNotify(pct, got, total, line, "patch".equals(mode));
    }

    private void switchLine(int idx, String line, String mode) {
        JSObject o = new JSObject();
        o.put("lineIndex", idx);
        o.put("line", line);
        o.put("mode", mode);
        emit("switched", o);
    }

    private void emitFallback(String reason, int lineCount, long fullTotal) {
        JSObject o = new JSObject();
        o.put("reason", reason);
        o.put("lineCount", lineCount);
        o.put("total", fullTotal);
        emit("fallback", o);
        updateNotify(0, 0, fullTotal, "正在下载完整包", false);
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

    private Notification buildProgress(int pct, long got, long total, String line, boolean patchMode) {
        ensureChannel();
        String mb = String.format(java.util.Locale.US, "%.1f / %.1f MB",
                got / 1048576.0, total / 1048576.0);
        String title = patchMode ? "MovieSMX 正在增量更新" : "MovieSMX 正在下载更新";
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle(title)
                .setContentText(total > 0 ? mb : "已连接，等数据…")
                .setSubText(line)
                .setProgress(100, pct, total <= 0)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(contentIntent())
                .build();
    }

    private void updateNotify(int pct, long got, long total, String line, boolean patchMode) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIFY_ID, buildProgress(pct, got, total, line, patchMode));
        } catch (Throwable t) {
            Log.w(TAG, "updateNotify failed", t);
        }
    }

    private Notification buildDone(File apk, String line, boolean viaPatch) {
        ensureChannel();
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 4102, installIntent(apk), flags);
        String big = viaPatch
                ? "增量包已在本机合成完整安装包，点这条通知直接进系统安装界面；装完打开 MovieSMX 就是新版本。"
                : "安装包已下好，点这条通知直接进系统安装界面；装完打开 MovieSMX 就是新版本。";
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("更新已下载完成")
                .setContentText("点这里安装（来自 " + line + "）")
                .setStyle(new NotificationCompat.BigTextStyle().bigText(big))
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

    /* ------------------------------------------------------------------ 内部类型 */

    private static class DlResult {
        final boolean ok;
        final boolean cancelled;
        final boolean paused;
        final String line;
        final String error;

        private DlResult(boolean ok, boolean cancelled, boolean paused, String line, String error) {
            this.ok = ok;
            this.cancelled = cancelled;
            this.paused = paused;
            this.line = line;
            this.error = error;
        }

        static DlResult ok(String line) {
            return new DlResult(true, false, false, line, "");
        }

        static DlResult fail(String error) {
            return new DlResult(false, false, false, "", error == null ? "下载失败" : error);
        }

        static DlResult cancelled() {
            return new DlResult(false, true, false, "", "已取消下载");
        }

        static DlResult paused(String line, long bytes) {
            return new DlResult(false, false, true, line == null ? "" : line, "已暂停下载");
        }
    }

    private static class PausedException extends Exception {}

    private static class SlowLineException extends Exception {}

    private static class CancelledException extends Exception {}

    private static class NotApkException extends Exception {
        NotApkException(String msg) {
            super(msg);
        }
    }
}