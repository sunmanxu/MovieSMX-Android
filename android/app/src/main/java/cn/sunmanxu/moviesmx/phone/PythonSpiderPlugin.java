package cn.sunmanxu.moviesmx.phone;

import android.net.Uri;

import com.chaquo.python.PyObject;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.File;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * TVBox / 影视仓 type=3 Python 片源桥接：
 * - Chaquopy 内嵌 Python 运行时；
 * - 每个站点一条独立的单线程后台队列：不同 Python 站点互不堵塞，同站点调用按顺序执行；
 * - load / home / category / search / detail / play 直接同步调用 Python 宿主函数；
 * - 每个方法独立设超时，错误统一转成可读中文提示。
 */
@CapacitorPlugin(name = "PythonSpider")
public class PythonSpiderPlugin extends Plugin {
    /** 运行时状态查询等全局小任务 */
    private static final ExecutorService PY_EXECUTOR = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "moviesmx-python-spider");
        t.setDaemon(true);
        return t;
    });
    /** 每个站点独立单线程：一个慢 Python 源的搜索不能把其它源的搜索/详情/播放堵在后面 */
    private static final Map<String, ExecutorService> SITE_EXECUTORS = new ConcurrentHashMap<>();
    private static final ScheduledExecutorService TIMER = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "moviesmx-python-timer");
        t.setDaemon(true);
        return t;
    });
    private static final Object START_LOCK = new Object();
    private static PyObject hostModule;

    private static ExecutorService executorForSite(String siteId) {
        final String key = siteId == null ? "" : siteId;
        return SITE_EXECUTORS.computeIfAbsent(key, k -> {
            String raw = k.replaceAll("[^A-Za-z0-9_-]", "_");
            if (raw.length() > 24) raw = raw.substring(0, 24);
            final String safe = raw.isEmpty() ? "site" : raw;
            return Executors.newSingleThreadExecutor(r -> {
                Thread t = new Thread(r, "moviesmx-python-" + safe);
                t.setDaemon(true);
                return t;
            });
        });
    }

    private PyObject ensureHost() {
        synchronized (START_LOCK) {
            if (hostModule != null) return hostModule;
            if (!Python.isStarted()) {
                Python.start(new AndroidPlatform(getContext().getApplicationContext()));
            }
            hostModule = Python.getInstance().getModule("moviesmx_py.host");
            return hostModule;
        }
    }

    private interface PyCall {
        String run(PyObject host) throws Exception;
    }

    private void runPython(PluginCall call, long timeoutMs, String timeoutLabel, String errorLabel, PyCall work) {
        runPythonOn(PY_EXECUTOR, call, timeoutMs, timeoutLabel, errorLabel, work);
    }

    private void runPythonOn(ExecutorService executor, PluginCall call, long timeoutMs, String timeoutLabel, String errorLabel, PyCall work) {
        final AtomicBoolean finished = new AtomicBoolean(false);
        executor.submit(() -> {
            // 清掉上个超时任务留下的中断标记
            Thread.interrupted();
            final Thread worker = Thread.currentThread();
            final ScheduledFuture<?> timer = TIMER.schedule(() -> {
                if (finished.compareAndSet(false, true)) {
                    worker.interrupt();
                    call.reject(timeoutLabel + "（" + (timeoutMs / 1000) + " 秒）");
                }
            }, timeoutMs, TimeUnit.MILLISECONDS);
            try {
                String json = work.run(ensureHost());
                if (finished.compareAndSet(false, true)) {
                    timer.cancel(false);
                    call.resolve(wrapJson(json));
                }
            } catch (Throwable t) {
                if (finished.compareAndSet(false, true)) {
                    timer.cancel(false);
                    call.reject(errorLabel + "：" + friendlyError(t));
                }
            } finally {
                timer.cancel(false);
            }
        });
    }

    private JSObject wrapJson(String json) {
        JSObject ret = new JSObject();
        try {
            JSONTokener tokener = new JSONTokener(json == null ? "null" : json);
            Object value = tokener.nextValue();
            ret.put("data", value == null ? JSONObject.NULL : value);
        } catch (Exception e) {
            ret.put("data", json);
        }
        return ret;
    }

    private String friendlyError(Throwable t) {
        Throwable cur = t;
        int guard = 0;
        while (cur.getCause() != null && cur.getCause() != cur && guard++ < 6) {
            cur = cur.getCause();
        }
        String msg = cur.getMessage();
        if (msg == null || msg.trim().isEmpty()) msg = t.getMessage();
        if (msg == null || msg.trim().isEmpty()) msg = cur.getClass().getSimpleName();
        String[] lines = msg.split("\\r?\\n");
        String chosen = "";
        for (int i = lines.length - 1; i >= 0; i--) {
            String line = lines[i].trim();
            if (line.isEmpty()) continue;
            if (line.matches("^[A-Za-z_][\\w.]*(?:Error|Exception|Exit|Warning):\\s*.*")) {
                chosen = line.substring(line.indexOf(':') + 1).trim();
                break;
            }
            if (chosen.isEmpty()) chosen = line;
        }
        if (chosen == null || chosen.isEmpty()) chosen = msg.trim();
        if (chosen.length() > 500) chosen = chosen.substring(0, 500) + "…";
        return chosen;
    }

    private String normalizeScriptPath(String raw) {
        String s = raw == null ? "" : raw.trim();
        if (s.startsWith("file://")) {
            try {
                Uri u = Uri.parse(s);
                String p = u.getPath();
                if (p != null && !p.isEmpty()) return p;
            } catch (Exception ignored) {
                // fall through
            }
        }
        if (s.startsWith("content://")) {
            throw new IllegalArgumentException("暂不支持直接读取 content:// Python 脚本");
        }
        return s;
    }

    private void callAction(PluginCall call, String action, long timeoutMs) {
        final String id = call.getString("id", "");
        final String paramsJson = call.getString("paramsJson", "{}");
        if (id == null || id.trim().isEmpty()) {
            call.reject("Python 片源缺少站点 id");
            return;
        }
        runPythonOn(
            executorForSite(id),
            call,
            timeoutMs,
            "Python 脚本执行超时",
            "Python 脚本执行失败",
            host -> host.callAttr("call_site", id, action, paramsJson == null ? "{}" : paramsJson)
                    .toJava(String.class)
        );
    }

    @PluginMethod
    public void status(PluginCall call) {
        runPython(
            call,
            12000,
            "Python 运行时启动超时",
            "Python 运行时不可用",
            host -> host.callAttr("status").toJava(String.class)
        );
    }

    @PluginMethod
    public void load(PluginCall call) {
        final String id = call.getString("id", "");
        final String signature = call.getString("signature", "");
        final String rawPath = call.getString("scriptPath", "");
        final String ext = call.getString("ext", "");
        if (id == null || id.trim().isEmpty()) {
            call.reject("Python 片源缺少站点 id");
            return;
        }
        final String scriptPath;
        try {
            scriptPath = normalizeScriptPath(rawPath);
        } catch (Exception e) {
            call.reject("Python 脚本路径无效：" + friendlyError(e));
            return;
        }
        if (scriptPath == null || scriptPath.isEmpty() || !new File(scriptPath).isFile()) {
            call.reject("Python 脚本文件不存在：" + (scriptPath == null ? "" : scriptPath));
            return;
        }
        runPythonOn(
            executorForSite(id),
            call,
            30000,
            "Python 脚本加载超时",
            "Python 脚本加载失败",
            host -> host.callAttr(
                    "load_site",
                    id,
                    signature == null ? "" : signature,
                    scriptPath,
                    ext == null ? "" : ext
            ).toJava(String.class)
        );
    }

    @PluginMethod
    public void home(PluginCall call) {
        callAction(call, "home", 30000);
    }

    @PluginMethod
    public void category(PluginCall call) {
        callAction(call, "category", 30000);
    }

    @PluginMethod
    public void search(PluginCall call) {
        callAction(call, "search", 20000);
    }

    @PluginMethod
    public void detail(PluginCall call) {
        callAction(call, "detail", 45000);
    }

    @PluginMethod
    public void play(PluginCall call) {
        callAction(call, "play", 45000);
    }

    @PluginMethod
    public void close(PluginCall call) {
        final String id = call.getString("id", "");
        if (id == null || id.trim().isEmpty()) {
            call.reject("Python 片源缺少站点 id");
            return;
        }
        runPythonOn(
            executorForSite(id),
            call,
            8000,
            "Python 片源关闭超时",
            "Python 片源关闭失败",
            host -> host.callAttr("close_site", id).toJava(String.class)
        );
    }
}