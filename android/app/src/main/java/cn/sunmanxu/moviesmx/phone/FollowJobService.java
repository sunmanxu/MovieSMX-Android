package cn.sunmanxu.moviesmx.phone;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;

import androidx.core.app.NotificationCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 追剧后台检查（JobScheduler 周期任务）。
 *
 * JS 把追剧列表写在 files/data/follows.json，原生任务直接读这份 JSON，
 * 逐个向采集站查 ac=detail，比较选集数量是否比上次多；变多时发通知并把
 * 最新集数写回 follows.json，前台 App 回到前台后重读磁盘就能对上。
 */
public class FollowJobService extends JobService {

    private static final String TAG = "MovieSMX-Follow";
    static final int JOB_ID = 7413;
    static final String CHANNEL_ID = "follow_updates";
    static final String ACTION_OPEN_FOLLOW = "cn.sunmanxu.moviesmx.phone.OPEN_FOLLOW";
    static final String EXTRA_SITE = "follow_site";
    static final String EXTRA_VOD = "follow_vod";

    private static final Object FILE_LOCK = new Object();
    private static final Pattern EP_PATTERN =
            Pattern.compile("(?:更新至|全)\\s*第?\\s*(\\d+)|第\\s*(\\d+)\\s*集");

    @Override
    public boolean onStartJob(final JobParameters params) {
        final Context ctx = getApplicationContext();
        Thread worker = new Thread(() -> {
            try {
                checkAll(ctx);
            } catch (Throwable t) {
                Log.w(TAG, "follow check failed", t);
            } finally {
                jobFinished(params, false);
            }
        }, "follow-check");
        worker.start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false;
    }

    /* ------------------------------------------------------- 任务调度 */

    static boolean schedule(Context ctx, boolean enabled, int intervalMinutes) {
        try {
            JobScheduler js = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js == null) return false;
            js.cancel(JOB_ID);
            if (!enabled) return false;
            int mins = Math.max(15, Math.min(180, intervalMinutes));
            JobInfo.Builder b = new JobInfo.Builder(JOB_ID, new ComponentName(ctx, FollowJobService.class));
            b.setPeriodic(mins * 60_000L);
            b.setPersisted(true);
            b.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY);
            return js.schedule(b.build()) == JobScheduler.RESULT_SUCCESS;
        } catch (Throwable t) {
            Log.w(TAG, "schedule follow job failed", t);
            return false;
        }
    }

    static boolean isScheduled(Context ctx) {
        try {
            JobScheduler js = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            return js != null && js.getPendingJob(JOB_ID) != null;
        } catch (Throwable t) {
            return false;
        }
    }

    /* ------------------------------------------------------- 读写 JSON */

    private static File dataDir(Context ctx) {
        return new File(ctx.getFilesDir(), "data");
    }

    private static File followsFile(Context ctx) {
        return new File(dataDir(ctx), "follows.json");
    }

    static JSONArray readFollows(Context ctx) {
        synchronized (FILE_LOCK) {
            try {
                File f = followsFile(ctx);
                if (!f.isFile()) return new JSONArray();
                String s = readText(f);
                if (s.trim().isEmpty()) return new JSONArray();
                return new JSONArray(s);
            } catch (Throwable t) {
                Log.w(TAG, "read follows failed: " + t.getMessage());
                return new JSONArray();
            }
        }
    }

    static void writeFollows(Context ctx, JSONArray arr) {
        synchronized (FILE_LOCK) {
            try {
                File dir = dataDir(ctx);
                if (!dir.exists()) dir.mkdirs();
                File dst = followsFile(ctx);
                File tmp = new File(dir, "follows.json.tmp");
                byte[] bytes = arr.toString(2).getBytes(StandardCharsets.UTF_8);
                FileOutputStream fos = new FileOutputStream(tmp);
                try {
                    fos.write(bytes);
                    fos.flush();
                    try {
                        fos.getFD().sync();
                    } catch (Throwable ignore) {}
                } finally {
                    fos.close();
                }
                if (!tmp.renameTo(dst)) {
                    // 个别文件系统不支持覆盖式 rename：退回复制写入
                    FileOutputStream out = new FileOutputStream(dst);
                    try {
                        out.write(bytes);
                        out.flush();
                    } finally {
                        out.close();
                    }
                    //noinspection ResultOfMethodCallIgnored
                    tmp.delete();
                }
            } catch (Throwable t) {
                Log.w(TAG, "write follows failed", t);
            }
        }
    }

    private static JSONObject readSettings(Context ctx) {
        try {
            File f = new File(dataDir(ctx), "settings.json");
            if (!f.isFile()) return null;
            String s = readText(f);
            if (s.trim().isEmpty()) return null;
            return new JSONObject(s);
        } catch (Throwable t) {
            return null;
        }
    }

    private static String readText(File f) throws Exception {
        FileInputStream in = new FileInputStream(f);
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            in.close();
        }
    }

    private static String resolveApi(Context ctx, String siteId, String current) {
        if (current != null && !current.trim().isEmpty()) return current.trim();
        try {
            File f = new File(dataDir(ctx), "subs.json");
            if (!f.isFile()) return "";
            JSONArray subs = new JSONArray(readText(f));
            for (int i = 0; i < subs.length(); i++) {
                JSONObject sub = subs.optJSONObject(i);
                if (sub == null) continue;
                JSONArray sites = sub.optJSONArray("sites");
                if (sites == null) continue;
                for (int j = 0; j < sites.length(); j++) {
                    JSONObject site = sites.optJSONObject(j);
                    if (site != null && siteId.equals(site.optString("id"))) {
                        return site.optString("api", "").trim();
                    }
                }
            }
        } catch (Throwable ignore) {}
        return "";
    }

    /* ------------------------------------------------------- 检查逻辑 */

    private static void checkAll(final Context ctx) {
        JSONArray follows = readFollows(ctx);
        if (follows.length() == 0) return;
        JSONObject settings = readSettings(ctx);
        boolean enabled = settings == null || settings.optBoolean("followNotify", true);
        boolean permitted = hasNotifyPermission(ctx);

        List<JSONObject> originals = new ArrayList<>();
        for (int i = 0; i < follows.length(); i++) {
            JSONObject item = follows.optJSONObject(i);
            if (item != null) originals.add(item);
        }
        if (originals.isEmpty()) return;

        int threads = Math.min(4, originals.size());
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        List<Future<JSONObject>> futures = new ArrayList<>();
        for (final JSONObject item : originals) {
            futures.add(pool.submit(() -> {
                try {
                    return checkOne(ctx, new JSONObject(item.toString()), enabled, permitted);
                } catch (Throwable t) {
                    try {
                        JSONObject copy = new JSONObject(item.toString());
                        copy.put("lastCheckAt", System.currentTimeMillis());
                        copy.put("error", shortMsg(t));
                        return copy;
                    } catch (Throwable ignore) {
                        return item;
                    }
                }
            }));
        }

        JSONArray out = new JSONArray();
        for (int i = 0; i < futures.size(); i++) {
            try {
                JSONObject done = futures.get(i).get(35, TimeUnit.SECONDS);
                out.put(done != null ? done : originals.get(i));
            } catch (Throwable t) {
                out.put(originals.get(i));
            }
        }
        pool.shutdownNow();
        writeFollows(ctx, out);
    }

    private static JSONObject checkOne(Context ctx, JSONObject item, boolean enabled, boolean permitted) throws Exception {
        String siteId = item.optString("siteId", "");
        String vodId = item.optString("vodId", "");
        String name = item.optString("name", "追剧");
        long now = System.currentTimeMillis();
        item.put("lastCheckAt", now);

        String api = resolveApi(ctx, siteId, item.optString("api", ""));
        if (api.isEmpty() || vodId.isEmpty()) {
            item.put("error", "片源信息不完整");
            return item;
        }
        item.put("api", api);

        JSONObject vod;
        try {
            vod = fetchDetail(api, vodId);
        } catch (Throwable t) {
            item.put("error", shortMsg(t));
            return item;
        }
        if (vod == null) {
            item.put("error", "站点没返回这部影片");
            return item;
        }

        String remarks = vod.optString("vod_remarks", "").trim();
        int count = episodeCount(vod, remarks);
        int oldLatest = Math.max(0, item.optInt("latestCount", 0));
        if (count <= 0 && oldLatest <= 0) {
            item.put("error", "没拿到选集");
            return item;
        }
        String pic = item.optString("pic", "");
        if (pic.isEmpty()) item.put("pic", vod.optString("vod_pic", ""));
        String typeName = item.optString("typeName", "");
        if (typeName.isEmpty()) item.put("typeName", vod.optString("type_name", ""));
        String oldRemarks = item.optString("remarks", "");
        if (oldRemarks.isEmpty()) item.put("remarks", remarks);
        item.put("lastRemarks", remarks);
        item.remove("error");

        int latest = Math.max(oldLatest, count);
        if (count > oldLatest) {
            item.put("latestCount", latest);
            item.put("updatedAt", now);
            int notified = Math.max(item.optInt("notifiedCount", oldLatest), oldLatest);
            if (count > notified) {
                boolean muted = item.optBoolean("muted", false);
                if (enabled && permitted && !muted) {
                    sendUpdateNotification(ctx, siteId, vodId, name, latest, remarks);
                }
                // 不管这次有没有弹出来（用户关了通知/权限），都记下已提醒过的集数，避免下次补发旧更新
                item.put("notifiedCount", latest);
            }
        }
        return item;
    }

    private static JSONObject fetchDetail(String api, String vodId) throws Exception {
        String sep = api.endsWith("?") || api.endsWith("&") ? "" : (api.contains("?") ? "&" : "?");
        String urlStr = api + sep + "ac=detail&ids=" + URLEncoder.encode(vodId, "UTF-8");
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(12000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("Accept", "application/json, text/plain, */*");
            conn.setRequestProperty("User-Agent",
                    "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36");
            conn.setInstanceFollowRedirects(true);
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) throw new Exception("片源返回 HTTP " + code);
            InputStream in = conn.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            int total = 0;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > 4 * 1024 * 1024) break; // 详情 JSON 不可能这么大，防异常流
                out.write(buf, 0, n);
            }
            in.close();
            String body = new String(out.toByteArray(), StandardCharsets.UTF_8);
            JSONObject root = new JSONObject(body);
            JSONArray list = root.optJSONArray("list");
            if (list != null && list.length() > 0) return list.optJSONObject(0);
            if (root.has("vod_id") || root.has("vod_play_url")) return root;
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static int episodeCount(JSONObject vod, String remarks) {
        int count = 0;
        String playUrl = vod.optString("vod_play_url", "");
        if (!playUrl.isEmpty()) {
            String[] lines = playUrl.split("\\$\\$\\$");
            for (String line : lines) {
                int c = 0;
                String[] eps = line.split("#");
                for (String ep : eps) {
                    if (!ep.trim().isEmpty()) c++;
                }
                if (c > count) count = c;
            }
        }
        int rn = 0;
        if (remarks != null && !remarks.isEmpty()) {
            Matcher m = EP_PATTERN.matcher(remarks);
            if (m.find()) {
                String g1 = m.group(1);
                String g2 = m.group(2);
                try {
                    rn = Integer.parseInt(g1 != null && !g1.isEmpty() ? g1 : (g2 != null ? g2 : "0"));
                } catch (Throwable ignore) {}
            }
        }
        return Math.max(count, rn);
    }

    private static String shortMsg(Throwable t) {
        String s = t.getMessage();
        if (s == null || s.trim().isEmpty()) s = t.getClass().getSimpleName();
        if (s.length() > 100) s = s.substring(0, 100) + "…";
        return s;
    }

    /* ------------------------------------------------------- 通知 */

    static boolean hasNotifyPermission(Context ctx) {
        if (Build.VERSION.SDK_INT < 33) return true;
        try {
            return ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                    == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable t) {
            return false;
        }
    }

    static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID, "追剧更新", NotificationManager.IMPORTANCE_DEFAULT);
            ch.setDescription("正在追的剧有新集数时提醒");
            ch.enableVibration(true);
            nm.createNotificationChannel(ch);
        } catch (Throwable ignore) {}
    }

    private static void sendUpdateNotification(Context ctx, String siteId, String vodId,
                                               String name, int count, String remarks) {
        try {
            if (!hasNotifyPermission(ctx)) return;
            ensureChannel(ctx);
            int id = Math.abs((siteId + "|" + vodId).hashCode());
            Intent i = new Intent(ctx, MainActivity.class);
            i.setAction(ACTION_OPEN_FOLLOW);
            i.putExtra(EXTRA_SITE, siteId);
            i.putExtra(EXTRA_VOD, vodId);
            i.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(ctx, id, i, flags);

            String body = remarks != null && !remarks.trim().isEmpty()
                    ? remarks.trim()
                    : "更新至第 " + count + " 集";
            if (!body.matches(".*\\d.*")) body = body + " · 更新至第 " + count + " 集";
            Notification n = new NotificationCompat.Builder(ctx, CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.stat_notify_sync)
                    .setContentTitle("《" + name + "》更新了")
                    .setContentText(body)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                    .setColor(0xFFF26A3D)
                    .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                    .setAutoCancel(true)
                    .setContentIntent(pi)
                    .build();
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(id, n);
        } catch (Throwable t) {
            Log.w(TAG, "send follow notification failed", t);
        }
    }
}