# -*- coding: utf-8 -*-
"""
MovieSMX Android Python 片源宿主。

在 App 进程内通过 Chaquopy 运行 TVBox / 影视仓 type=3 的 Python Spider：
- 兼容 base.spider.Spider 基类；
- 每个站点维护独立 Spider 实例、独立本机代理端口，且只初始化一次；
- Java 通过 Chaquopy 同步调用 load_site / call_site，不再使用 stdin 协议；
- localProxy 提供 127.0.0.1 随机端口的本机 HTTP 代理（带 CORS）。
"""
import importlib.util
import json
import os
import re
import socket
import sys
import threading
import traceback
import types
import uuid
from urllib.parse import parse_qs, urlparse

# 脚本里常见的 requests.get(...) 不一定写 timeout，兜底限制阻塞时长
try:
    socket.setdefaulttimeout(20)
except Exception:
    pass


def _json_default(obj):
    if isinstance(obj, (bytes, bytearray)):
        return bytes(obj).decode("utf-8", "replace")
    try:
        return str(obj)
    except Exception:
        return None


def _dumps(obj):
    return json.dumps(obj, ensure_ascii=False, default=_json_default)


SESSIONS = {}
SESSIONS_LOCK = threading.RLock()
BASE_INSTALLED = False


class HostSpider:
    """TVBox base.spider.Spider 的最小兼容实现。"""

    siteKey = ""

    def __init__(self, *args, **kwargs):
        pass

    def init(self, extend=""):
        pass

    def getProxyUrl(self):
        return ""

    def getName(self):
        return "MovieSMX"

    def getDependence(self):
        return []

    def isVideoFormat(self, url):
        u = str(url or "").lower()
        return any(k in u for k in (".m3u8", ".mp4", ".flv", ".mkv", ".ts"))

    def log(self, *args, **kwargs):
        try:
            print(*args, file=sys.stderr)
        except Exception:
            pass

    def fetch(self, url, headers=None, timeout=15, **kwargs):
        import requests

        return requests.get(url, headers=headers or {}, timeout=timeout, **kwargs)

    def manualVideoCheck(self):
        return False

    def homeContent(self, filter=False):
        return {"class": [], "list": []}

    def homeVideoContent(self):
        return {"list": []}

    def categoryContent(self, tid, pg="1", filter=False, extend=""):
        return {"list": [], "page": int(pg or 1), "pagecount": 1, "limit": 0, "total": 0}

    def detailContent(self, ids):
        return {"list": []}

    def searchContent(self, key, quick=False, pg="1"):
        return {"list": [], "page": 1, "pagecount": 1, "limit": 0, "total": 0}

    def playerContent(self, flag, id, vipFlags=None):
        return {"parse": 0, "playUrl": "", "url": "", "header": ""}

    def localProxy(self, param=None):
        return None


def install_base_module():
    global BASE_INSTALLED
    if BASE_INSTALLED and "base.spider" in sys.modules:
        return
    base = types.ModuleType("base")
    base.__path__ = []
    spider_mod = types.ModuleType("base.spider")
    spider_mod.Spider = HostSpider
    base.spider = spider_mod
    sys.modules["base"] = base
    sys.modules["base.spider"] = spider_mod
    BASE_INSTALLED = True


def load_spider_module(script_path, mod_name=None):
    script_path = os.path.abspath(str(script_path or ""))
    if not os.path.isfile(script_path):
        raise RuntimeError("找不到 Python 片源脚本：%s" % script_path)
    script_dir = os.path.dirname(script_path)
    if script_dir:
        # 每站点脚本目录优先，保证相邻模块导入时先找到自己的依赖
        if script_dir in sys.path:
            sys.path.remove(script_dir)
        sys.path.insert(0, script_dir)
    install_base_module()
    mod_name = mod_name or ("moviesmx_spider_" + uuid.uuid4().hex[:10])
    spec = importlib.util.spec_from_file_location(mod_name, script_path)
    if spec is None or spec.loader is None:
        raise RuntimeError("无法加载 Python 脚本：%s" % script_path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = module
    try:
        spec.loader.exec_module(module)
    except Exception:
        sys.modules.pop(mod_name, None)
        raise
    return module


class ProxyServer:
    """每个站点独立的本机代理，处理 localProxy 返回的 m3u8/分片/文本。"""

    def __init__(self, session):
        self.session = session
        self.server = None
        self.port = 0
        self._thread = None

    def start(self):
        import http.server as hs
        import socketserver as ss

        session = self.session

        class Handler(hs.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def _cors(self):
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "*")
                self.send_header("Access-Control-Max-Age", "86400")

            def _plain(self, code):
                self.send_response(code)
                self.send_header("Content-Length", "0")
                self._cors()
                self.end_headers()

            def do_OPTIONS(self):
                self.send_response(204)
                self.send_header("Content-Length", "0")
                self._cors()
                self.end_headers()

            def _handle(self):
                try:
                    parsed = urlparse(self.path)
                    if not parsed.path.startswith("/pyproxy"):
                        self._plain(404)
                        return
                    params = {}
                    for k, vals in parse_qs(parsed.query, keep_blank_values=True).items():
                        params[k] = vals[-1] if vals else ""
                    result = session.handle_local_proxy(params)
                    if not isinstance(result, (list, tuple)) or len(result) < 3:
                        self._plain(404)
                        return
                    code = int(result[0] or 200)
                    ctype = str(result[1] or "application/octet-stream")
                    body = result[2]
                    headers = result[3] if len(result) > 3 and isinstance(result[3], dict) else {}
                    if isinstance(body, str):
                        body = body.encode("utf-8")
                    elif body is None:
                        body = b""
                    elif not isinstance(body, (bytes, bytearray)):
                        body = str(body).encode("utf-8")
                    body = bytes(body)
                    lower = {str(k).lower(): str(v) for k, v in headers.items()}
                    self.send_response(code)
                    self.send_header("Content-Type", ctype)
                    if "content-length" not in lower:
                        self.send_header("Content-Length", str(len(body)))
                    for k, v in headers.items():
                        self.send_header(str(k), str(v))
                    if "access-control-allow-origin" not in lower:
                        self.send_header("Access-Control-Allow-Origin", "*")
                    if "access-control-allow-methods" not in lower:
                        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
                    if "access-control-allow-headers" not in lower:
                        self.send_header("Access-Control-Allow-Headers", "*")
                    self.end_headers()
                    if self.command != "HEAD":
                        self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass
                except Exception:
                    traceback.print_exc()
                    try:
                        self._plain(502)
                    except Exception:
                        pass

            def do_GET(self):
                self._handle()

            def do_HEAD(self):
                self._handle()

        class Server(ss.ThreadingMixIn, hs.HTTPServer):
            daemon_threads = True
            allow_reuse_address = True

            def handle_error(self, request, client_address):
                pass

        self.server = Server(("127.0.0.1", 0), Handler)
        self.port = int(self.server.server_address[1])
        self._thread = threading.Thread(
            target=self.server.serve_forever,
            kwargs={"poll_interval": 0.1},
            daemon=True,
            name="pyproxy-%d" % self.port,
        )
        self._thread.start()

    def stop(self):
        srv = self.server
        self.server = None
        if srv is not None:
            try:
                srv.shutdown()
            except Exception:
                pass
            try:
                srv.server_close()
            except Exception:
                pass


class SiteSession:
    """单个站点一份独立 Spider 实例 / 模块 / 本机代理。"""

    def __init__(self, session_id, script_path, signature, ext):
        self.id = str(session_id)
        self.script_path = os.path.abspath(str(script_path))
        self.signature = str(signature or "")
        self.ext = ext if isinstance(ext, str) else ("" if ext is None else str(ext))
        self.module = None
        self.spider = None
        self.proxy = None
        self.initialized = False
        self.lock = threading.RLock()
        safe_id = re.sub(r"[^A-Za-z0-9_]", "_", self.id)[:24] or "site"
        self.module_name = "moviesmx_spider_%s_%s" % (safe_id, uuid.uuid4().hex[:6])

    def boot(self):
        self.module = load_spider_module(self.script_path, self.module_name)
        self.proxy = ProxyServer(self)
        self.proxy.start()
        self.spider = self._make_spider()

    def _make_spider(self):
        cls = getattr(self.module, "Spider", None)
        if not isinstance(cls, type):
            return None
        inst = cls()
        if self.proxy and self.proxy.port:
            base = "http://127.0.0.1:%d/pyproxy/playlist.m3u8?do=py" % self.proxy.port
            try:
                inst.getProxyUrl = lambda base=base: base
            except Exception:
                pass
            try:
                inst.siteKey = "smx"
            except Exception:
                pass
        return inst

    def init_once(self):
        if self.initialized:
            return
        init_fn = None
        if self.spider is not None:
            cand = getattr(self.spider, "init", None)
            if callable(cand):
                init_fn = cand
        if init_fn is None:
            cand = getattr(self.module, "init", None)
            if callable(cand):
                init_fn = cand
        if init_fn is not None:
            init_fn(self.ext)
        self.initialized = True

    def call_method(self, name, args):
        fn = getattr(self.spider, name, None) if self.spider is not None else None
        if not callable(fn):
            fn = getattr(self.module, name, None)
        if not callable(fn):
            raise RuntimeError("脚本没有实现 %s" % name)
        return fn(*args)

    def handle_local_proxy(self, params):
        with self.lock:
            fn = getattr(self.spider, "localProxy", None) if self.spider is not None else None
            if not callable(fn):
                fn = getattr(self.module, "localProxy", None)
            if not callable(fn):
                return None
            return fn(params)

    def call_action(self, action, params):
        with self.lock:
            self.init_once()
            if action == "home":
                return self.call_method("homeContent", [bool(params.get("filter", False))])
            if action == "category":
                return self.call_method(
                    "categoryContent",
                    [
                        params.get("tid", ""),
                        str(params.get("pg", 1)),
                        bool(params.get("filter", False)),
                        params.get("extend", ""),
                    ],
                )
            if action == "search":
                page = params.get("pg", 1)
                try:
                    return self.call_method(
                        "searchContent",
                        [str(params.get("wd", "")), bool(params.get("quick", True)), str(page)],
                    )
                except TypeError:
                    return self.call_method(
                        "searchContent",
                        [str(params.get("wd", "")), bool(params.get("quick", True))],
                    )
            if action == "detail":
                vid = params.get("id", "")
                return self.call_method("detailContent", [[vid]])
            if action == "play":
                flags = params.get("flags", "")
                if not isinstance(flags, str):
                    flags = ""
                return self.call_method(
                    "playerContent",
                    [str(params.get("flag", "")), str(params.get("id", "")), flags],
                )
            raise RuntimeError("不支持的 Python 脚本动作：%s" % action)

    def close(self):
        proxy = self.proxy
        self.proxy = None
        if proxy is not None:
            proxy.stop()


def status():
    return _dumps({"ok": True, "python": sys.version.split()[0], "localProxy": True})


def load_site(session_id, signature, script_path, ext=""):
    """同步加载并初始化一个站点的 Python Spider，同签名重复调用复用已有实例。"""
    sid = str(session_id or "").strip()
    if not sid:
        raise RuntimeError("Python 片源会话 id 不能为空")
    script_path = os.path.abspath(str(script_path or ""))
    if not os.path.isfile(script_path):
        raise RuntimeError("找不到 Python 片源脚本：%s" % script_path)
    signature = str(signature or "")
    ext_text = ext if isinstance(ext, str) else ("" if ext is None else str(ext))
    with SESSIONS_LOCK:
        old = SESSIONS.get(sid)
        if (
            old is not None
            and old.signature == signature
            and old.script_path == script_path
            and old.spider is not None
            and os.path.isfile(old.script_path)
        ):
            return _dumps({"port": old.proxy.port if old.proxy else 0, "reused": True})
        new_session = SiteSession(sid, script_path, signature, ext_text)
        try:
            new_session.boot()
            new_session.init_once()
        except Exception:
            new_session.close()
            raise
        SESSIONS[sid] = new_session
        if old is not None:
            old.close()
        return _dumps(
            {
                "port": new_session.proxy.port if new_session.proxy else 0,
                "proxyUrl": "http://127.0.0.1:%d/pyproxy/playlist.m3u8?do=py"
                % (new_session.proxy.port if new_session.proxy else 0),
                "reused": False,
            }
        )


def call_site(session_id, action, params_json="{}"):
    """Java 同步调用入口：按 action 执行一个站点的 Python Spider。"""
    sid = str(session_id or "").strip()
    with SESSIONS_LOCK:
        session = SESSIONS.get(sid)
    if session is None:
        raise RuntimeError("Python 片源尚未加载：%s" % sid)
    try:
        params = json.loads(params_json or "{}")
        if not isinstance(params, dict):
            params = {}
        data = session.call_action(str(action or ""), params)
        return _dumps(data)
    except Exception:
        traceback.print_exc()
        raise


def close_site(session_id):
    sid = str(session_id or "").strip()
    with SESSIONS_LOCK:
        old = SESSIONS.pop(sid, None)
    if old is not None:
        old.close()
    return _dumps({"ok": True})