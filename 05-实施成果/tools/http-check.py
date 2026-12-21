#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
证据 04 生成器：本地服务器 HTTP 资源可达性与编码校验

用法：
    python tools/http-check.py 8796 [--out evidence/04-http-check.txt]

前提：先用 `python tools/serve.py 8796 --no-browser` 启动本地演示服务。
方法：Python urllib 逐路径请求，比对 HTTP 响应字节数与磁盘文件字节数，
      并校验响应头 Content-Type 是否携带 charset=utf-8（中文页面必需）。
口径：根路径 / 设计为 302 重定向到入口页，urllib 自动跟随，故不参与字节比对。
仅访问 127.0.0.1 本机回环地址，不向任何外部服务发送数据。
"""
import os
import sys
import datetime
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

ROOT_PATH = "/"
PATHS = [
    "/pages/html%E6%95%99%E6%9D%90/index.html",
    "/pages/html%E6%95%99%E6%9D%90/%E8%AF%BE%E5%A0%82%E5%85%A5%E5%8F%A3.html",
    "/pages/html%E6%95%99%E6%9D%90/%E5%8F%91%E8%B5%B7%E8%AF%BE%E5%A0%82.html",
    "/pages/html%E6%95%99%E6%9D%90/ch01.html",
    "/pages/html%E6%95%99%E6%9D%90/ch03.html",
    "/pages/html%E6%95%99%E6%9D%90/ch07.html",
    "/pages/html%E6%95%99%E6%9D%90/README.html",
    "/pages/html%E6%95%99%E6%9D%90/lab-redesign.html",
    "/src/classflow-core.js",
    "/src/classflow-config.js",
    "/src/classflow-auth.js",
    "/src/classflow-live.js",
    "/src/classflow-archive.js",
    "/src/classflow-cloud.js",
    "/src/classflow-portal.js",
    "/src/classflow.js",
    "/mock/cloud-mock.js",
    "/assets/classflow.css",
    "/data/roster-sample.csv",
    "/data/roster-sample.xlsx",
]


def to_disk_path(url_path):
    """把百分号编码的 URL 路径还原为磁盘相对路径。"""
    from urllib.parse import unquote
    rel = unquote(url_path).lstrip("/")
    return os.path.join(ROOT, rel.replace("/", os.sep))


def check(base, url_path, root_redirect=False):
    url = base + url_path
    req = urllib.request.Request(url, method="GET")
    with urllib.request.urlopen(req, timeout=10) as resp:
        body = resp.read()
        ctype = resp.headers.get("Content-Type", "") or ""
        status = resp.status
    binary = url_path.lower().endswith((".xlsx", ".xls", ".png", ".jpg", ".zip"))
    utf8_ok = "charset=utf-8" in ctype.lower()
    # 二进制资源不参与文本编码判定，只看状态码与字节一致
    ok = status == 200 and (utf8_ok or binary)
    if root_redirect:
        note = "[302 跳转，urllib 已跟随至入口页]"
        size_note = ""
    else:
        disk = to_disk_path(url_path)
        dsize = os.path.getsize(disk) if os.path.exists(disk) else -1
        same = dsize == len(body)
        ok = ok and same
        size_note = "[一致]" if same else "[不一致 磁盘=%dB]" % dsize
    flag = "OK " if ok else "BAD"
    enc_mark = "bin  " if binary else ("utf8✔" if utf8_ok else "utf8✘")
    line = "%s %3d %7dB  %s  %s  %s" % (
        flag, status, len(body), enc_mark,
        url_path, (size_note or note),
    )
    return ok, line


def main(argv):
    port = "8796"
    out = os.path.join(ROOT, "evidence", "04-http-check.txt")
    i = 1
    while i < len(argv):
        a = argv[i]
        if a == "--out" and i + 1 < len(argv):
            out = argv[i + 1]
            i += 2
            continue
        if a.isdigit():
            port = a
        i += 1
    base = "http://127.0.0.1:%s" % port
    now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    lines = []
    lines.append("=" * 68)
    lines.append("证据 04 · 本地服务器 HTTP 资源可达性与编码校验")
    lines.append("时间：%s Asia/Shanghai" % now)
    lines.append("服务：python tools/serve.py %s --no-browser（仅监听 127.0.0.1，不写任何数据）" % port)
    lines.append("方法：Python urllib 逐路径请求，比对 HTTP 响应字节数与磁盘文件字节数；")
    lines.append("      并校验响应头 Content-Type 是否携带 charset=utf-8（中文页面必需）。")
    lines.append("口径：根路径 / 设计为 302 重定向到入口页，urllib 自动跟随，故不参与字节比对。")
    lines.append("=" * 68)
    lines.append("")
    bad = 0
    ok, line = check(base, ROOT_PATH, root_redirect=True)
    lines.append(line)
    if not ok:
        bad += 1
    for p in PATHS:
        try:
            ok, line = check(base, p)
        except Exception as exc:  # 单个路径失败不影响其余路径
            ok, line = False, "BAD  ---  ---  ---  %s  [%s]" % (p, exc.__class__.__name__)
        if not ok:
            bad += 1
        lines.append(line)
    lines.append("")
    lines.append("RESULT bad = %d" % bad)
    lines.append("")
    text = "\n".join(lines)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    # 尽量以 UTF-8 输出到控制台；不支持时退回 ascii 替换，不影响证据文件本身
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    sys.stdout.write(text + "\n")
    return 0 if bad == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
