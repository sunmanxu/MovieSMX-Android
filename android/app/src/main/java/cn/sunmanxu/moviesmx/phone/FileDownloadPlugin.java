package cn.sunmanxu.moviesmx.phone;

import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** 直链 MP4 离线下载（HLS 分片由 JS 侧处理）；写应用专属外部目录，不需要存储权限 */
@CapacitorPlugin(name = "FileDownload")
public class FileDownloadPlugin extends Plugin {

    private static final String TAG = "MovieSMX-Dl";

    static class State {
        volatile String status = "running"; // running | done | error | cancelled
        volatile long done = 0;
        volatile long total = 0;
        volatile String error = "";
        volatile String path = "";
        volatile boolean cancel = false;
        volatile HttpURLConnection conn;
        long startAt = System.currentTimeMillis();
    }

    private static final Map<String, State> MAP = new ConcurrentHashMap<>();

    @PluginMethod
    public void start(PluginCall call) {
        String id = call.getString("id", "");
        String url = call.getString("url", "");
        String referer = call.getString("referer", "");
        if (id == null || id.isEmpty() || url == null || url.isEmpty()) {
            JSObject r = new JSObject();
            r.put("ok", false);
            r.put("error", "缺少参数");
            call.resolve(r);
            return;
        }
        State st = new State();
        MAP.put(id, st);
        Thread t = new Thread(() -> download(id, url, referer, st), "mx-dl-" + id);
        t.start();
        JSObject r = new JSObject();
        r.put("ok", true);
        call.resolve(r);
    }

    private void download(String id, String url, String referer, State st) {
        File dir = new File(getContext().getExternalFilesDir(null), "downloads/" + id);
        if (!dir.exists()) dir.mkdirs();
        File part = new File(dir, "video.mp4.part");
        File out = new File(dir, "video.mp4");
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36");
            if (referer != null && !referer.isEmpty()) conn.setRequestProperty("Referer", referer);
            int code = conn.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = conn.getHeaderField("Location");
                if (loc != null) {
                    conn.disconnect();
                    url = loc;
                    conn = (HttpURLConnection) new URL(url).openConnection();
                    conn.setInstanceFollowRedirects(true);
                    conn.setConnectTimeout(20000);
                    conn.setReadTimeout(30000);
                    conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14)");
                    if (referer != null && !referer.isEmpty()) conn.setRequestProperty("Referer", referer);
                    code = conn.getResponseCode();
                }
            }
            if (code < 200 || code >= 300) throw new Exception("HTTP " + code);
            st.conn = conn;
            st.total = conn.getContentLengthLong();
            st.startAt = System.currentTimeMillis();
            try (InputStream in = conn.getInputStream(); FileOutputStream fos = new FileOutputStream(part)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    if (st.cancel) throw new Exception("已取消");
                    fos.write(buf, 0, n);
                    st.done += n;
                }
                fos.flush();
            }
            if (out.exists()) out.delete();
            if (!part.renameTo(out)) throw new Exception("重命名失败");
            st.path = out.getAbsolutePath();
            st.status = "done";
        } catch (Throwable e) {
            Log.w(TAG, "download failed", e);
            st.status = st.cancel ? "cancelled" : "error";
            st.error = e.getMessage() == null ? "下载失败" : e.getMessage();
            if (part.exists()) part.delete();
        } finally {
            if (conn != null) conn.disconnect();
            st.conn = null;
        }
    }

    @PluginMethod
    public void progress(PluginCall call) {
        String id = call.getString("id", "");
        State st = MAP.get(id);
        JSObject r = new JSObject();
        if (st == null) {
            r.put("exists", false);
            call.resolve(r);
            return;
        }
        long elapsed = Math.max(1, System.currentTimeMillis() - st.startAt);
        r.put("exists", true);
        r.put("status", st.status);
        r.put("done", st.done);
        r.put("total", st.total);
        r.put("speed", st.done * 1000L / elapsed);
        r.put("path", st.path);
        r.put("error", st.error);
        call.resolve(r);
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String id = call.getString("id", "");
        State st = MAP.get(id);
        if (st != null) {
            st.cancel = true;
            HttpURLConnection c = st.conn;
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Throwable ignore) {}
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String id = call.getString("id", "");
        MAP.remove(id);
        try {
            File dir = new File(getContext().getExternalFilesDir(null), "downloads/" + id);
            deleteTree(dir);
        } catch (Throwable ignore) {}
        call.resolve();
    }

    static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] cs = f.listFiles();
            if (cs != null) for (File c : cs) deleteTree(c);
        }
        f.delete();
    }
}