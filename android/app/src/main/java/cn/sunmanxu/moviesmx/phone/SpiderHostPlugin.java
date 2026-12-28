package cn.sunmanxu.moviesmx.phone;

import android.content.Context;
import android.content.res.AssetManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import dalvik.system.DexClassLoader;

/**
 * 安卓内置 Java Spider 宿主：
 * 把 PC 端的 apiserver.jar（已转成 dex）和站点的 TVBox jar 在 App 进程内跑起来，
 * 通过 127.0.0.1 随机端口提供和桌面端一致的 /api/{key}/{home|category|search|detail|play} 接口。
 */
@CapacitorPlugin(name = "SpiderHost")
public class SpiderHostPlugin extends Plugin {
    private static final String ASSET_DIR = "spider-host";
    private static final Map<String, Entry> entries = new ConcurrentHashMap<>();
    private static volatile boolean dexReady = false;
    private static volatile String dexError = "";

    private static class Entry {
        String signature;
        int port;
        DexClassLoader loader;
    }

    @PluginMethod
    public void status(PluginCall call) {
        try {
            File hostDir = ensureHostDex();
            dexReady = true;
            dexError = "";
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("path", hostDir.getAbsolutePath());
            ret.put("version", "Android ART / " + System.getProperty("java.vm.version", ""));
            call.resolve(ret);
        } catch (Throwable t) {
            dexReady = false;
            dexError = String.valueOf(t.getMessage());
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "Java Spider 运行时未安装或无法加载：" + dexError);
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        final String id = call.getString("id", "default");
        final String signature = call.getString("signature", "");
        final String configJson = call.getString("configJson", "{}");
        new Thread(() -> {
            try {
                File hostDir = ensureHostDex();
                Entry existing = entries.get(id);
                if (existing != null && signature.equals(existing.signature) && existing.port > 0) {
                    JSObject ret = new JSObject();
                    ret.put("port", existing.port);
                    call.resolve(ret);
                    return;
                }
                File dir = new File(new File(getContext().getFilesDir(), "spider-runtime"), id);
                if (!dir.exists()) dir.mkdirs();
                File cfg = new File(dir, "config.sites.json");
                FileOutputStream fos = new FileOutputStream(cfg);
                fos.write(configJson.getBytes("UTF-8"));
                fos.flush();
                fos.close();

                int port = freePort();
                File optDir = new File(dir, "opt");
                if (!optDir.exists()) optDir.mkdirs();
                // 每个订阅配置独立 ClassLoader：ApiServer 的静态字段互不干扰
                DexClassLoader loader = new DexClassLoader(
                        new File(hostDir, "classes.dex").getAbsolutePath(),
                        optDir.getAbsolutePath(),
                        null,
                        getContext().getClassLoader()
                );
                Class<?> host = loader.loadClass("com.meow.tv.AndroidHost");
                Method prepare = host.getMethod("prepare", String.class, String.class, String.class, Object.class);
                prepare.invoke(null, dir.getAbsolutePath(), hostDir.getAbsolutePath(), optDir.getAbsolutePath(), getContext().getApplicationContext());

                System.setProperty("meow-host-keeper", "false");
                System.setProperty("meow-host-watchdog", "false");
                Class<?> server = loader.loadClass("ApiServer");
                final Method main = server.getMethod("main", String[].class);
                final String[] args = new String[] {
                        "--port=" + port,
                        "--bind=127.0.0.1",
                        "--data-dir=" + dir.getAbsolutePath()
                };
                final Object[] invokeArgs = new Object[] { args };
                Thread runner = new Thread(() -> {
                    try {
                        main.invoke(null, invokeArgs);
                    } catch (Throwable t) {
                        Throwable cause = t.getCause() != null ? t.getCause() : t;
                        System.err.println("[SpiderHost] ApiServer exited: " + cause);
                    }
                }, "spider-api-" + id);
                runner.setDaemon(true);
                runner.start();

                Entry entry = new Entry();
                entry.signature = signature;
                entry.port = port;
                entry.loader = loader;
                entries.put(id, entry);
                JSObject ret = new JSObject();
                ret.put("port", port);
                call.resolve(ret);
            } catch (Throwable t) {
                Throwable cause = t.getCause() != null ? t.getCause() : t;
                call.reject("Java Spider 启动失败：" + cause.getMessage());
            }
        }, "spider-start-" + id).start();
    }

    private int freePort() throws Exception {
        ServerSocket s = new ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"));
        int port = s.getLocalPort();
        s.close();
        return port;
    }

    private File ensureHostDex() throws Exception {
        Context ctx = getContext();
        File dir = new File(ctx.getFilesDir(), ASSET_DIR);
        if (!dir.exists()) dir.mkdirs();
        File marker = new File(dir, ".ready");
        File hostDex = new File(dir, "classes.dex");
        if (dexReady && marker.isFile() && hostDex.isFile()) return dir;
        synchronized (SpiderHostPlugin.class) {
            AssetManager am = ctx.getAssets();
            String[] list = am.list(ASSET_DIR);
            if (list == null || list.length == 0) throw new Exception("assets/" + ASSET_DIR + " 为空");
            int copied = 0;
            for (String name : list) {
                if (!name.endsWith(".dex")) continue;
                File out = new File(dir, name);
                // 上次可能是只读 dex（Android 14+ 要求），先删掉再写
                if (out.exists()) out.delete();
                InputStream in = am.open(ASSET_DIR + "/" + name);
                FileOutputStream fos = new FileOutputStream(out);
                byte[] buf = new byte[32768];
                int n;
                while ((n = in.read(buf)) > 0) fos.write(buf, 0, n);
                fos.flush();
                fos.close();
                in.close();
                // Android 14 起 DexClassLoader 只允许加载只读 dex 文件
                if (out.canWrite()) out.setReadOnly();
                copied++;
            }
            if (copied == 0) throw new Exception("assets/" + ASSET_DIR + " 里没有 dex 文件");
            FileOutputStream w = new FileOutputStream(marker);
            w.write("ok".getBytes("UTF-8"));
            w.close();
            return dir;
        }
    }
}