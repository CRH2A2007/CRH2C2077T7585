#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ClassFlow 演示站本地服务器（期末上机考核交付物）

为什么需要它：浏览器在 file:// 协议下会限制 localStorage 的同域共享与
脚本加载顺序，师生双端同步无法验证。用 HTTP 同源访问即可完整运行。

依赖：仅 Python 3 标准库，无第三方包（考试机房环境可直接用）。

用法：
    python tools/serve.py              # 默认 http://127.0.0.1:8765/
    python tools/serve.py 9000         # 换端口
    python tools/serve.py --no-browser # 不自动打开浏览器

停止：Ctrl + C
"""
import os
import sys
import webbrowser
import threading
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)                       # 05-实施成果/
ENTRY = "/pages/html%E6%95%99%E6%9D%90/index.html"  # 教材首页（中文路径需编码）
DEFAULT_PORT = 8765


class Handler(SimpleHTTPRequestHandler):
    """把根路径重定向到教材首页，并保证 UTF-8 文本不被当成二进制下载。"""

    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript;charset=utf-8",
        ".css": "text/css;charset=utf-8",
        ".html": "text/html;charset=utf-8",
        ".json": "application/json;charset=utf-8",
        ".csv": "text/csv;charset=utf-8",
    }

    def do_GET(self):
        if self.path in ("/", "/index.html", ""):
            self.send_response(302)
            self.send_header("Location", ENTRY)
            self.end_headers()
            return
        return SimpleHTTPRequestHandler.do_GET(self)

    def log_message(self, fmt, *args):
        # 只打印非静态资源噪声以外的信息，保持控制台可读
        try:
            line = fmt % args
        except Exception:
            line = str(args)
        if ".js" in line or ".css" in line or ".html" in line or "code 302" in line:
            return
        sys.stderr.write("[serve] %s - %s\n" % (self.address_string(), line))


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    flags = [a for a in sys.argv[1:] if a.startswith("--")]
    port = DEFAULT_PORT
    if args:
        try:
            port = int(args[0])
        except ValueError:
            print("端口不是数字：%s，改用默认 %d" % (args[0], DEFAULT_PORT))
            port = DEFAULT_PORT

    if not os.path.isdir(os.path.join(ROOT, "pages")):
        print("未找到 pages/ 目录，请在 05-实施成果/ 下运行本脚本。")
        sys.exit(1)

    handler = functools.partial(Handler, directory=ROOT)
    url = "http://127.0.0.1:%d/" % port
    print("=" * 58)
    print(" ClassFlow 演示站")
    print(" 根目录 : %s" % ROOT)
    print(" 访问   : %s" % url)
    print(" 课堂号 : TEST-ISAD（默认，可在进入课堂时改）")
    print(" 停止   : Ctrl + C")
    print("=" * 58)
    print("提示：完整体验师生双端同步，请再开一个浏览器标签页访问同一地址。")
    print("      演示口令见 README.md 的「演示凭据」一节，切勿用于真实课堂。\n")

    if "--no-browser" not in flags:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()

    server = ThreadingHTTPServer(("127.0.0.1", port), handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止。")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
