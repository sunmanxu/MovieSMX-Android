package cn.sunmanxu.moviesmx.phone;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;
import java.util.Random;

/**
 * 局域网互传（手机端）：在 Wi-Fi 上开一个只读下载页。
 * 电脑同 Wi-Fi 用浏览器打开 http://手机IP:8765，输入 5 位接收码即可下载已缓存视频。
 */
@CapacitorPlugin(name = "LanShare")
public class LanPlugin extends Plugin {

    private ServerSocket server;
    private Thread worker;
    private volatile boolean running = false;
    private volatile String code = "";
    private volatile List<ShareItem> items = new ArrayList<>();
    private volatile int port = 8765;

    static class ShareItem {
        String name;
        File file;
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (running) {
            call.resolve(statusObj());
            return;
        }
        try {
            JSONArray arr = call.getData().optJSONArray("items");
            if (arr == null) arr = new JSONArray();
            List<ShareItem> list = new ArrayList<>();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                String p = o.optString("path", "");
                String n = o.optString("name", "视频");
                if (p == null || p.isEmpty()) continue;
                File f = new File(p);
                if (f.exists() && f.isFile()) {
                    ShareItem it = new ShareItem();
                    it.name = sanitizeName(n);
                    it.file = f;
                    list.add(it);
                }
            }
            items = list;
            Random rnd = new Random();
            code = String.format(Locale.US, "%05d", rnd.nextInt(100000));
            int desired = call.getInt("port", 8765) == null ? 8765 : call.getInt("port", 8765);
            try {
                server = new ServerSocket(desired);
            } catch (Throwable busy) {
                server = new ServerSocket(0);
            }
            port = server.getLocalPort();
            running = true;
            worker = new Thread(this::acceptLoop, "mx-lan");
            worker.start();
            call.resolve(statusObj());
        } catch (Throwable t) {
            running = false;
            JSObject r = new JSObject();
            r.put("ok", false);
            r.put("error", t.getMessage());
            call.resolve(r);
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        running = false;
        try {
            if (server != null) server.close();
        } catch (Throwable ignore) {}
        server = null;
        JSObject r = new JSObject();
        r.put("ok", true);
        call.resolve(r);
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(statusObj());
    }

    private JSObject statusObj() {
        JSObject r = new JSObject();
        r.put("ok", running);
        if (running) {
            String ip = localIp();
            r.put("ip", ip);
            r.put("port", port);
            r.put("code", code);
            r.put("url", "http://" + ip + ":" + port + "/");
            r.put("count", items.size());
        }
        return r;
    }

    private String localIp() {
        try {
            Enumeration<NetworkInterface> nis = NetworkInterface.getNetworkInterfaces();
            List<String> cands = new ArrayList<>();
            while (nis != null && nis.hasMoreElements()) {
                NetworkInterface ni = nis.nextElement();
                if (!ni.isUp() || ni.isLoopback()) continue;
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (a instanceof Inet4Address && a.isSiteLocalAddress()) {
                        cands.add(a.getHostAddress());
                    }
                }
            }
            for (String s : cands) if (s.startsWith("192.168.")) return s;
            for (String s : cands) if (s.startsWith("10.")) return s;
            if (!cands.isEmpty()) return cands.get(0);
        } catch (Throwable ignore) {}
        return "127.0.0.1";
    }

    private void acceptLoop() {
        while (running) {
            try {
                Socket s = server.accept();
                Thread t = new Thread(() -> handle(s), "mx-lan-req");
                t.setDaemon(true);
                t.start();
            } catch (Throwable e) {
                if (running) {
                    try {
                        Thread.sleep(120);
                    } catch (InterruptedException ignore) {}
                }
            }
        }
    }

    private void handle(Socket s) {
        try (Socket sock = s) {
            sock.setSoTimeout(8000);
            BufferedReader br = new BufferedReader(
                    new InputStreamReader(sock.getInputStream(), StandardCharsets.UTF_8));
            String line = br.readLine();
            if (line == null) return;
            String[] parts = line.split(" ");
            if (parts.length < 2) return;
            String method = parts[0].toUpperCase(Locale.ROOT);
            String target = parts[1];
            while (true) {
                String h = br.readLine();
                if (h == null || h.isEmpty()) break;
            }
            if (!"GET".equals(method) && !"HEAD".equals(method)) {
                respond(sock.getOutputStream(), 405, "text/plain", "Method Not Allowed".getBytes(StandardCharsets.UTF_8), false);
                return;
            }
            String path = target;
            String query = "";
            int q = target.indexOf('?');
            if (q >= 0) {
                path = target.substring(0, q);
                query = target.substring(q + 1);
            }
            if ("/".equals(path) || "/index.html".equals(path)) {
                byte[] body = pageHtml().getBytes(StandardCharsets.UTF_8);
                respond(sock.getOutputStream(), 200, "text/html; charset=utf-8", body, "HEAD".equals(method));
                return;
            }
            String c = param(query, "code");
            if (!code.equals(c)) {
                respond(sock.getOutputStream(), 403, "application/json; charset=utf-8",
                        "{\"ok\":false,\"error\":\"接收码不对\"}".getBytes(StandardCharsets.UTF_8), false);
                return;
            }
            if ("/api/list".equals(path)) {
                JSONArray arr = new JSONArray();
                for (int i = 0; i < items.size(); i++) {
                    ShareItem it = items.get(i);
                    JSONObject o = new JSONObject();
                    o.put("i", i);
                    o.put("name", it.name);
                    o.put("size", it.file.length());
                    arr.put(o);
                }
                JSONObject root = new JSONObject();
                root.put("ok", true);
                root.put("files", arr);
                respond(sock.getOutputStream(), 200, "application/json; charset=utf-8",
                        root.toString().getBytes(StandardCharsets.UTF_8), false);
                return;
            }
            if ("/api/file".equals(path)) {
                int idx = -1;
                try {
                    idx = Integer.parseInt(param(query, "i"));
                } catch (Throwable ignore) {}
                if (idx < 0 || idx >= items.size()) {
                    respond(sock.getOutputStream(), 404, "text/plain", "Not Found".getBytes(StandardCharsets.UTF_8), false);
                    return;
                }
                ShareItem it = items.get(idx);
                OutputStream out = sock.getOutputStream();
                String head = "HTTP/1.1 200 OK\r\n"
                        + "Content-Type: application/octet-stream\r\n"
                        + "Content-Length: " + it.file.length() + "\r\n"
                        + "Content-Disposition: attachment; filename=\"" + it.name + "\"; filename*=UTF-8''"
                        + java.net.URLEncoder.encode(it.name, "UTF-8").replace("+", "%20") + "\r\n"
                        + "Connection: close\r\n\r\n";
                out.write(head.getBytes(StandardCharsets.UTF_8));
                if ("HEAD".equals(method)) {
                    out.flush();
                    return;
                }
                try (FileInputStream in = new FileInputStream(it.file)) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                out.flush();
                return;
            }
            respond(sock.getOutputStream(), 404, "text/plain", "Not Found".getBytes(StandardCharsets.UTF_8), false);
        } catch (Throwable ignore) {}
    }

    private String param(String query, String key) {
        if (query == null) return "";
        for (String kv : query.split("&")) {
            int i = kv.indexOf('=');
            String k = i >= 0 ? kv.substring(0, i) : kv;
            String v = i >= 0 ? kv.substring(i + 1) : "";
            if (k.equals(key)) {
                try {
                    return URLDecoder.decode(v, "UTF-8");
                } catch (Throwable e) {
                    return v;
                }
            }
        }
        return "";
    }

    private String sanitizeName(String n) {
        if (n == null || n.trim().isEmpty()) return "视频";
        return n.replace("\"", "'").replace("\r", " ").replace("\n", " ");
    }

    private void respond(OutputStream out, int code, String type, byte[] body, boolean headOnly) {
        try {
            String head = "HTTP/1.1 " + code + " " + (code == 200 ? "OK" : code == 403 ? "Forbidden" : code == 404 ? "Not Found" : "Error") + "\r\n"
                    + "Content-Type: " + type + "\r\n"
                    + "Content-Length: " + body.length + "\r\n"
                    + "Cache-Control: no-store\r\n"
                    + "Connection: close\r\n\r\n";
            out.write(head.getBytes(StandardCharsets.UTF_8));
            if (!headOnly) out.write(body);
            out.flush();
        } catch (Throwable ignore) {}
    }

    private String pageHtml() {
        return "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
                + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                + "<title>MovieSMX 局域网互传</title>"
                + "<style>body{font-family:system-ui,sans-serif;background:#0b0d10;color:#f2f4f7;margin:0;padding:32px}"
                + ".box{max-width:720px;margin:0 auto}h1{font-size:22px}p{color:#a7afbb}"
                + "input{height:42px;font-size:18px;letter-spacing:6px;padding:0 12px;border-radius:10px;border:1px solid #333a45;background:#14171c;color:#fff;width:160px}"
                + "button{height:42px;padding:0 18px;border:0;border-radius:10px;background:#3b82f6;color:#fff;font-size:15px;margin-left:8px;cursor:pointer}"
                + ".row{display:flex;gap:10px;align-items:center;margin:18px 0}.file{display:flex;justify-content:space-between;align-items:center;padding:12px 14px;margin:8px 0;background:#14171c;border:1px solid #232833;border-radius:10px}"
                + ".file a{color:#7fb3ff;text-decoration:none}.size{color:#7b8492;font-size:12px;margin-left:10px}"
                + "</style></head><body><div class=\"box\"><h1>MovieSMX 局域网互传</h1>"
                + "<p>在手机上点「局域网互传」查看 5 位接收码，输入后即可下载手机里已缓存的视频。电脑和手机需要连同一个 Wi-Fi。</p>"
                + "<div class=\"row\"><input id=\"code\" maxlength=\"5\" inputmode=\"numeric\" placeholder=\"00000\">"
                + "<button onclick=\"load()\">查看文件</button></div><div id=\"msg\"></div><div id=\"list\"></div></div>"
                + "<script>async function load(){const c=document.getElementById('code').value.trim();const m=document.getElementById('msg');const l=document.getElementById('list');"
                + "if(!/^\\d{5}$/.test(c)){m.textContent='请输入 5 位接收码';return}m.textContent='正在读取…';l.innerHTML='';"
                + "try{const r=await fetch('/api/list?code='+c);const j=await r.json();if(!j.ok){m.textContent=j.error||'读取失败';return}"
                + "m.textContent=j.files.length?('共 '+j.files.length+' 个文件'):'手机下载目录里还没有可分享的视频';"
                + "j.files.forEach(f=>{const d=document.createElement('div');d.className='file';"
                + "const a=document.createElement('a');a.href='/api/file?code='+c+'&i='+f.i;a.textContent=f.name;"
                + "const s=document.createElement('span');s.className='size';s.textContent=(f.size/1048576).toFixed(1)+' MB';"
                + "d.appendChild(a);d.appendChild(s);l.appendChild(d)});}catch(e){m.textContent='连接失败：'+e.message}}"
                + "document.getElementById('code').addEventListener('keydown',e=>{if(e.key==='Enter')load()});</script></body></html>";
    }
}