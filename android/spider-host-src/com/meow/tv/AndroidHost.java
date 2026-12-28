package com.meow.tv;

import dalvik.system.DexClassLoader;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import org.json.JSONArray;
import org.json.JSONObject;

import platform.Bridge;
import platform.ServerProvider;

/**
 * 宿主桥接：把 TVBox 的 ApiServer 跑在 App 进程里。
 * - 用 SocketHttpServer 替代桌面 Java 的 com.sun.net.httpserver；
 * - 站点 jar 用 Android 原生 DexClassLoader 加载（TVBox 的 jar 里带 classes.dex）；
 * - 根 spider / 站点 jar 由本类走 HttpURLConnection 下载并缓存到 dataDir/jars。
 */
public final class AndroidHost {
    private static File dataDir;
    private static File dexDir;
    private static File optDir;
    private static final Map<String, String> siteJars = new ConcurrentHashMap<>();
    private static final Map<String, DexClassLoader> loaders = new ConcurrentHashMap<>();
    private static final Map<String, String> downloaded = new ConcurrentHashMap<>();
    private static volatile String rootJar = "";

    private AndroidHost() {}

    public static synchronized void prepare(String dataDirPath, String dexDirPath, String optDirPath, Object androidContext) throws Exception {
        dataDir = new File(dataDirPath);
        dexDir = new File(dexDirPath);
        optDir = new File(optDirPath);
        if (!dataDir.exists()) dataDir.mkdirs();
        if (!optDir.exists()) optDir.mkdirs();

        // 0. 安卓 Application Context：部分站点/解析器在初始化时要拿 Context
        if (androidContext != null) {
            final Object ctx = androidContext;
            Bridge.installContext(new Bridge.ContextProvider() {
                @Override
                public Object get() {
                    return ctx;
                }
            });
        }
        Bridge.installLogger(new Bridge.Logger() {
            @Override
            public void log(String msg) {
                System.err.println("[Spider] " + msg);
            }
        });

        // 1. Android HTTP 服务实现
        ServerProvider.install(new ServerProvider.Factory() {
            @Override
            public platform.HttpServer create(InetSocketAddress addr, int backlog) throws IOException {
                return new SocketHttpServer(addr, backlog);
            }
        });

        // 2. 读取 config.sites.json，建立 key -> jar 映射
        siteJars.clear();
        rootJar = "";
        File cfg = new File(dataDir, "config.sites.json");
        if (cfg.isFile()) {
            String txt = new String(readAll(cfg), StandardCharsets.UTF_8);
            JSONObject json = new JSONObject(txt);
            if (json.has("spider") && !json.isNull("spider")) {
                rootJar = stripMd5(json.optString("spider", ""));
            }
            JSONArray sites = json.optJSONArray("sites");
            if (sites != null) {
                for (int i = 0; i < sites.length(); i++) {
                    JSONObject s = sites.optJSONObject(i);
                    if (s == null) continue;
                    String key = s.optString("key", "");
                    String jar = stripMd5(s.optString("jar", ""));
                    if (key != null && !key.isEmpty()) siteJars.put(key, jar.isEmpty() ? rootJar : jar);
                }
            }
        }

        // 3. 宿主桥接
        Bridge.installDownloader(new Bridge.Downloader() {
            @Override
            public boolean download(String url, String path) throws Exception {
                return downloadTo(url, path);
            }
        });
        Bridge.installSiteClassLoader(new Bridge.SiteClassLoaderHook() {
            @Override
            public Class<?> loadClassForSite(String siteKey, String className) throws ClassNotFoundException {
                String jar = siteKey == null ? "" : siteJars.get(siteKey);
                if (jar == null || jar.isEmpty()) jar = rootJar;
                if (jar == null || jar.isEmpty()) throw new ClassNotFoundException("没有为站点配置 spider/jar：" + className);
                try {
                    DexClassLoader loader = loaderFor(jar);
                    Class<?> cls = loader.loadClass(className);
                    System.err.println("[AndroidHost] loaded " + className + " for " + siteKey + " from " + jar);
                    return cls;
                } catch (Throwable t) {
                    System.err.println("[AndroidHost] load failed for site=" + siteKey + " class=" + className + " jar=" + jar + " : " + t);
                    t.printStackTrace();
                    throw new ClassNotFoundException("加载站点类失败（" + className + "）：" + t.getMessage(), t);
                }
            }
        });
        Bridge.installClassLoaderIfAbsent(new Bridge.ClassLoaderHook() {
            @Override
            public Class<?> loadClass(String className) throws ClassNotFoundException {
                try {
                    return AndroidHost.class.getClassLoader().loadClass(className);
                } catch (Throwable t) {
                    throw new ClassNotFoundException(className);
                }
            }
        });
    }

    private static String stripMd5(String raw) {
        String s = raw == null ? "" : raw.trim();
        int idx = s.indexOf(";md5;");
        if (idx >= 0) s = s.substring(0, idx);
        idx = s.indexOf(";md5=");
        if (idx >= 0) s = s.substring(0, idx);
        return s.trim();
    }

    private static DexClassLoader loaderFor(String jarUrl) throws Exception {
        DexClassLoader cached = loaders.get(jarUrl);
        if (cached != null) return cached;
        synchronized (AndroidHost.class) {
            cached = loaders.get(jarUrl);
            if (cached != null) return cached;
            File local = localJarFile(jarUrl);
            // TVBox 的 jar 可能是 JDK jar（里面带 classes.dex 或 classes.jar）；直接交给 DexClassLoader
            String dexPath = local.getAbsolutePath();
            // 原始 dex 文件（不是 zip）：Android DexClassLoader 直接加载 classes.dex 文件路径
            if (!isZip(local)) {
                File dir = new File(dataDir, "dex-" + md5(jarUrl));
                if (!dir.exists()) dir.mkdirs();
                File target = new File(dir, "classes.dex");
                if (!target.exists()) copyFile(local, target);
                if (target.canWrite()) target.setReadOnly();
                dexPath = target.getAbsolutePath();
            }
            DexClassLoader loader = new DexClassLoader(dexPath, optDir.getAbsolutePath(), null, AndroidHost.class.getClassLoader());
            loaders.put(jarUrl, loader);
            return loader;
        }
    }

    private static File localJarFile(String jarUrl) throws Exception {
        File out = new File(dataDir, "jars/" + md5(jarUrl) + (isDexUrl(jarUrl) ? ".dex" : ".jar"));
        if (out.isFile() && out.length() > 0) {
            if (out.canWrite()) out.setReadOnly();
            return out;
        }
        if (jarUrl.startsWith("file://")) {
            File src = new File(jarUrl.substring(7));
            if (src.isFile()) return src;
        }
        boolean ok = downloadTo(jarUrl, out.getAbsolutePath());
        System.err.println("[AndroidHost] downloaded " + jarUrl + " ok=" + ok + " exists=" + out.isFile() + " len=" + out.length());
        if (!ok || !out.isFile() || out.length() == 0) throw new IOException("下载 spider/jar 失败：" + jarUrl);
        return out;
    }

    private static boolean isDexUrl(String url) {
        String clean = url.toLowerCase();
        int q = clean.indexOf('?');
        if (q >= 0) clean = clean.substring(0, q);
        return clean.endsWith(".dex");
    }

    private static boolean isZip(File f) {
        try {
            FileInputStream in = new FileInputStream(f);
            byte[] b = new byte[4];
            int n = in.read(b);
            in.close();
            return n >= 2 && b[0] == 'P' && b[1] == 'K';
        } catch (Throwable t) {
            return false;
        }
    }

    private static synchronized boolean downloadTo(String url, String path) throws Exception {
        if (url == null || url.isEmpty()) return false;
        String key = url + "|" + path;
        if (downloaded.containsKey(key)) {
            File existing = new File(path);
            if (existing.isFile() && existing.length() > 0) return true;
        }
        File dest = new File(path);
        File parent = dest.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        File tmp = new File(path + ".part");
        if (url.startsWith("file://")) {
            File src = new File(url.substring(7));
            if (!src.isFile()) return false;
            copyFile(src, dest);
            downloaded.put(key, "1");
            return true;
        }
        HttpURLConnection conn = null;
        try {
            URL u = new URL(url);
            conn = (HttpURLConnection) u.openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(45000);
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) MovieSMX");
            int code = conn.getResponseCode();
            if (code >= 400) return false;
            InputStream in = conn.getInputStream();
            FileOutputStream fos = new FileOutputStream(tmp);
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) fos.write(buf, 0, n);
            fos.flush();
            fos.close();
            in.close();
            if (dest.exists()) dest.delete();
            if (!tmp.renameTo(dest)) {
                copyFile(tmp, dest);
                tmp.delete();
            }
            downloaded.put(key, "1");
            // Android 14 起 DexClassLoader 只允许加载只读 zip/dex
            if (dest.canWrite()) dest.setReadOnly();
            return dest.isFile() && dest.length() > 0;
        } catch (Throwable t) {
            try { if (tmp.exists()) tmp.delete(); } catch (Throwable ignore) {}
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static void copyFile(File src, File dest) throws IOException {
        FileInputStream in = new FileInputStream(src);
        FileOutputStream out = new FileOutputStream(dest);
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        out.flush();
        out.close();
        in.close();
    }

    private static byte[] readAll(File f) throws IOException {
        FileInputStream in = new FileInputStream(f);
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        in.close();
        return bos.toByteArray();
    }

    private static String md5(String text) {
        try {
            MessageDigest md = MessageDigest.getInstance("MD5");
            byte[] d = md.digest(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format("%02x", b & 0xff));
            return sb.toString();
        } catch (Throwable t) {
            return String.valueOf(text.hashCode());
        }
    }
}