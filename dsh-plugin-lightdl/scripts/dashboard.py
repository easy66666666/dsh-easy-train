#!/usr/bin/env python3
"""为当前实验启动/复用 SwanLab 离线看板（swanlab watch），打印可在 DSH 内嵌浏览器 tab 打开的 URL。

用法（在实验目录内运行，或由 DSH 工具以 cwd=实验目录 调用）：
  <venv>/bin/python dashboard.py [--port 5092] [--swanlog swanlog]
  （DSH 工具会用插件包内 uv 管理的 .venv 解释器；swanlab 从该 venv 加载，不碰系统 Python）

行为：
- 读当前目录下的 swanlog/（harness.py trial 每轮由 prepare.py 写入 SwanLab 离线日志）
- 该端口已有服务在响应 → 直接复用并打印 URL（幂等，可反复调用）
- 否则后台启动 `sys.executable -m swanlab watch <swanlog> -p <port>`（用当前 venv 解释器，
  新会话/独立进程组，不随本次工具调用结束被带杀），等待 HTTP 200 后打印 URL
- 输出最后一行固定为 PANEL_URL=<url>，供 agent / 插件解析

看板本身是 SwanLab 自带的开源前端（不自研 UI）；DSH 侧通过内置右侧栏「浏览器」tab
（dsh-client-ui-sidebar-browser，iframe sandbox）把该 URL 嵌在会话旁边显示。
"""
import argparse
import subprocess
import sys
import time
import urllib.request
from pathlib import Path


def http_ok(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=1.5) as r:
            return r.status == 200
    except Exception:
        return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=5092, help="SwanLab watch 端口，默认 5092")
    ap.add_argument("--swanlog", default=None, help="SwanLab 日志目录，默认 ./swanlog")
    args = ap.parse_args()

    cwd = Path.cwd()
    swanlog = Path(args.swanlog) if args.swanlog else cwd / "swanlog"
    if not swanlog.is_dir():
        raise SystemExit(
            "没有 swanlog/ 目录：先跑至少一轮 trial（harness.py trial 会让 prepare.py 写 SwanLab 日志）"
        )

    url = f"http://127.0.0.1:{args.port}/"
    if http_ok(args.port):
        print(f"PANEL_URL={url}")
        print(f"（复用已运行的看板服务，端口 {args.port}）")
        return

    log = swanlog / ".watch.log"
    with open(log, "ab") as f:
        subprocess.Popen(
            [sys.executable, "-m", "swanlab", "watch", str(swanlog), "-p", str(args.port)],
            stdin=subprocess.DEVNULL,
            stdout=f,
            stderr=f,
            cwd=str(cwd),
            start_new_session=True,  # 脱离本次 DSH 子进程的进程组，工具返回后常驻
        )

    deadline = time.time() + 25
    while time.time() < deadline:
        if http_ok(args.port):
            print(f"PANEL_URL={url}")
            print("在 DSH 会话里点这个链接（默认在右侧边栏「浏览器」tab 内嵌打开）")
            return
        time.sleep(0.5)

    raise SystemExit(f"swanlab watch 未在 25s 内就绪，看日志：{log}")


if __name__ == "__main__":
    main()
