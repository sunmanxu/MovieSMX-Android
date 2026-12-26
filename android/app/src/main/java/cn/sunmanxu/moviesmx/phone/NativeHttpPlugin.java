package cn.sunmanxu.moviesmx.phone;

import android.text.TextUtils;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import okhttp3.Headers;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * 原生通用 HTTP 请求：给 WebDAV 的 PROPFIND 等非标准方法兜底。
 *
 * CapacitorHttp 底层基于 HttpURLConnection，方法白名单只允许
 * OPTIONS/GET/HEAD/POST/PUT/DELETE/TRACE/PATCH，PROPFIND 会直接报
 * "Expected one of [...] but was PROPFIND"。这里用 OkHttp 发请求，
 * 支持任意方法、请求体和自定义头（Depth / Authorization 等）。
 */
@CapacitorPlugin(name = "NativeHttp")
public class NativeHttpPlugin extends Plugin {

    private static final MediaType DEFAULT_XML = MediaType.parse("application/xml; charset=utf-8");

    private final OkHttpClient baseClient = new OkHttpClient.Builder()
            .followRedirects(true)
            .followSslRedirects(true)
            .build();
    private final ExecutorService executor = Executors.newCachedThreadPool();

    @PluginMethod
    public void request(final PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || url.isEmpty()) {
            call.reject("缺少 url");
            return;
        }
        String method = call.getString("method", "GET");
        if (method == null || method.trim().isEmpty()) method = "GET";
        final String finalMethod = method.trim().toUpperCase(Locale.ROOT);

        Integer timeoutVal = call.getInt("timeout", 15000);
        final int timeout = timeoutVal == null || timeoutVal <= 0 ? 15000 : timeoutVal;

        final Map<String, String> headers = new LinkedHashMap<>();
        JSONObject hJson = call.getData().optJSONObject("headers");
        if (hJson != null) {
            Iterator<String> keys = hJson.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                if (k == null || k.trim().isEmpty()) continue;
                String v = hJson.optString(k, "");
                headers.put(k.trim(), v == null ? "" : v);
            }
        }

        final boolean hasBody = call.getData().has("body") && !call.getData().isNull("body");
        final String body = hasBody ? call.getString("body", "") : null;

        executor.execute(() -> {
            try {
                Request.Builder rb = new Request.Builder().url(url);
                for (Map.Entry<String, String> en : headers.entrySet()) {
                    rb.header(en.getKey(), en.getValue());
                }
                RequestBody reqBody = null;
                if (hasBody) {
                    String ct = null;
                    for (Map.Entry<String, String> en : headers.entrySet()) {
                        if ("Content-Type".equalsIgnoreCase(en.getKey())) {
                            ct = en.getValue();
                            break;
                        }
                    }
                    MediaType mt = ct != null && !ct.trim().isEmpty() ? MediaType.parse(ct) : DEFAULT_XML;
                    if (mt == null) mt = DEFAULT_XML;
                    byte[] bodyBytes = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
                    reqBody = RequestBody.create(bodyBytes, mt);
                }
                rb.method(finalMethod, reqBody);

                OkHttpClient client = baseClient.newBuilder()
                        .callTimeout(timeout, TimeUnit.MILLISECONDS)
                        .connectTimeout(timeout, TimeUnit.MILLISECONDS)
                        .readTimeout(timeout, TimeUnit.MILLISECONDS)
                        .writeTimeout(timeout, TimeUnit.MILLISECONDS)
                        .build();

                try (Response resp = client.newCall(rb.build()).execute()) {
                    ResponseBody rb2 = resp.body();
                    String text = rb2 == null ? "" : rb2.string();

                    JSObject hOut = new JSObject();
                    Headers hs = resp.headers();
                    for (String name : hs.names()) {
                        hOut.put(name.toLowerCase(Locale.ROOT), TextUtils.join(", ", hs.values(name)));
                    }

                    JSObject out = new JSObject();
                    out.put("status", resp.code());
                    out.put("data", text);
                    out.put("headers", hOut);
                    call.resolve(out);
                }
            } catch (Throwable t) {
                String msg = t.getMessage();
                call.reject(msg != null && !msg.isEmpty() ? msg : t.getClass().getSimpleName());
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}