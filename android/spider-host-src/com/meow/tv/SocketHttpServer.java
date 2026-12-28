package com.meow.tv;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import platform.Headers;
import platform.HttpExchange;
import platform.HttpServer;

/** 极简 HTTP/1.1 服务：给 ApiServer 在 Android ART 上提供 socket 监听（无需 com.sun.net.httpserver）。 */
public class SocketHttpServer extends HttpServer {
    private final ServerSocket server;
    private final ExecutorService pool = Executors.newFixedThreadPool(8);
    private final AtomicBoolean running = new AtomicBoolean(false);
    private volatile Handler handler;

    public SocketHttpServer(InetSocketAddress addr, int backlog) throws IOException {
        this.server = new ServerSocket();
        this.server.setReuseAddress(true);
        this.server.bind(addr, backlog > 0 ? backlog : 64);
    }

    /** ServerProvider.autoDetect() 的反射入口（jvm.JvmHttpServer 在 Android 上不可用时回退到这里） */
    public static HttpServer create(InetSocketAddress addr, int backlog) throws IOException {
        return new SocketHttpServer(addr, backlog);
    }

    @Override
    public void start(Handler h, int threads) throws IOException {
        this.handler = h;
        if (!running.compareAndSet(false, true)) return;
        Thread accept = new Thread(() -> {
            while (running.get()) {
                try {
                    final Socket sock = server.accept();
                    pool.execute(() -> serve(sock));
                } catch (IOException e) {
                    if (running.get()) {
                        // accept 偶尔失败后继续监听
                    }
                }
            }
        }, "spider-http-accept");
        accept.setDaemon(true);
        accept.start();
    }

    @Override
    public int getPort() {
        return server.getLocalPort();
    }

    @Override
    public void stop() {
        running.set(false);
        try { server.close(); } catch (IOException ignore) {}
        pool.shutdownNow();
    }

    private void serve(Socket sock) {
        try {
            sock.setSoTimeout(60000);
            BufferedInputStream in = new BufferedInputStream(sock.getInputStream());
            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            String target = parts[1];
            Headers reqHeaders = new Headers();
            String line;
            int contentLength = 0;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx <= 0) continue;
                String k = line.substring(0, idx).trim();
                String v = line.substring(idx + 1).trim();
                reqHeaders.add(k, v);
                if (k.equalsIgnoreCase("Content-Length")) {
                    try { contentLength = Integer.parseInt(v.trim()); } catch (NumberFormatException ignore) {}
                }
            }
            if (contentLength < 0 || contentLength > 16 * 1024 * 1024) contentLength = 0;
            byte[] body = new byte[contentLength];
            int read = 0;
            while (read < contentLength) {
                int n = in.read(body, read, contentLength - read);
                if (n < 0) break;
                read += n;
            }
            String uriText = target;
            try {
                if (!target.startsWith("http://") && !target.startsWith("https://")) {
                    uriText = "http://127.0.0.1" + (target.startsWith("/") ? target : "/" + target);
                }
            } catch (Throwable ignore) {}
            Exchange ex = new Exchange(method, URI.create(uriText), reqHeaders, body, sock.getInetAddress(), sock.getPort());
            Handler h = this.handler;
            if (h != null) {
                try {
                    h.handle(ex);
                } catch (Throwable t) {
                    ex.sendError(500, "spider handler error: " + t);
                }
            }
            ex.finish(sock.getOutputStream());
        } catch (Throwable ignore) {
        } finally {
            try { sock.close(); } catch (IOException ignore) {}
        }
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) >= 0) {
            if (c == '\n') break;
            if (c != '\r') buf.write(c);
            if (buf.size() > 65536) break;
        }
        if (c < 0 && buf.size() == 0) return null;
        return new String(buf.toByteArray(), StandardCharsets.ISO_8859_1);
    }

    static final class Exchange extends HttpExchange {
        private final String method;
        private final URI uri;
        private final Headers reqHeaders;
        private final Headers resHeaders = new Headers();
        private final InputStream reqBody;
        private final ByteArrayOutputStream resBody = new ByteArrayOutputStream();
        private final InetSocketAddress remote;
        private int status = 200;
        private boolean statusSent = false;
        private boolean closed = false;

        Exchange(String method, URI uri, Headers reqHeaders, byte[] body, InetAddress addr, int port) {
            this.method = method;
            this.uri = uri;
            this.reqHeaders = reqHeaders;
            this.reqBody = new ByteArrayInputStream(body == null ? new byte[0] : body);
            this.remote = new InetSocketAddress(addr, port);
        }

        @Override public String getRequestMethod() { return method; }
        @Override public URI getRequestURI() { return uri; }
        @Override public Headers getRequestHeaders() { return reqHeaders; }
        @Override public InputStream getRequestBody() { return reqBody; }
        @Override public OutputStream getResponseBody() { return resBody; }
        @Override public Headers getResponseHeaders() { return resHeaders; }
        @Override public InetSocketAddress getRemoteAddress() { return remote; }

        @Override
        public void sendResponseHeaders(int rCode, long responseLength) throws IOException {
            this.status = rCode;
            this.statusSent = true;
            if (responseLength > 0) resHeaders.set("Content-Length", String.valueOf(responseLength));
        }

        @Override
        public void close() {
            this.closed = true;
        }

        void sendError(int code, String message) {
            try {
                resBody.reset();
                status = code;
                statusSent = true;
                resHeaders.set("Content-Type", "application/json; charset=utf-8");
                resBody.write(("{\"code\":-1,\"msg\":\"" + message.replace("\\", "\\\\").replace("\"", "\\\"") + "\"}").getBytes(StandardCharsets.UTF_8));
            } catch (Throwable ignore) {}
        }

        void finish(OutputStream out) throws IOException {
            byte[] bytes = resBody.toByteArray();
            StringBuilder head = new StringBuilder();
            head.append("HTTP/1.1 ").append(status).append(' ').append(reason(status)).append("\r\n");
            Map<String, List<String>> map = resHeaders.asMap();
            boolean hasLength = false;
            boolean hasType = false;
            for (Map.Entry<String, List<String>> e : map.entrySet()) {
                String k = e.getKey();
                if (k == null || k.equalsIgnoreCase("Transfer-Encoding") || k.equalsIgnoreCase("Connection")) continue;
                if (k.equalsIgnoreCase("Content-Length")) hasLength = true;
                if (k.equalsIgnoreCase("Content-Type")) hasType = true;
                for (String v : e.getValue()) {
                    head.append(k).append(": ").append(v).append("\r\n");
                }
            }
            if (!hasLength) head.append("Content-Length: ").append(bytes.length).append("\r\n");
            if (!hasType) head.append("Content-Type: application/json; charset=utf-8\r\n");
            head.append("Connection: close\r\n\r\n");
            out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
            if (!"HEAD".equalsIgnoreCase(method)) out.write(bytes);
            out.flush();
        }

        private static String reason(int code) {
            switch (code) {
                case 200: return "OK";
                case 204: return "No Content";
                case 301: return "Moved Permanently";
                case 302: return "Found";
                case 400: return "Bad Request";
                case 403: return "Forbidden";
                case 404: return "Not Found";
                case 405: return "Method Not Allowed";
                case 500: return "Internal Server Error";
                default: return "Status";
            }
        }
    }
}