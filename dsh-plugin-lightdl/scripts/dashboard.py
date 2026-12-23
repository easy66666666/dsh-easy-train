#!/usr/bin/env python3
"""为当前实验启动/复用 SwanLab 离线看板（swanlab watch），打印可在 DSH 内嵌浏览器 tab 打开的 URL。

用法（在实验目录内运行，或由 DSH 工具以 cwd=实验目录 调用）：
  <venv>/bin/python dashboard.py [--port 5092] [--swanlog swanlog]
  （DSH 工具会用插件包内 uv 管理的 .venv 解释器；swanlab 从该 venv 加载，不碰系统 Python）

行为：
- 读当前目录下的 swanlog/（harness.py trial 每轮由 prepare.py 写入 SwanLab 离线日志）
- 启动前校验 swanlog/runs.swanlab（swanboard 读取的 SQLite 索引）：缺失就直接报明原因，
  不起一个 HTTP 500 的空壳看板
- 该端口已有服务在响应 → 直接复用并打印 URL（幂等，可反复调用）
- 否则后台启动 `sys.executable -m swanlab watch <swanlog> -p <port>`（用当前 venv 解释器，
  新会话/独立进程组，不随本次工具调用结束被带杀），等待 HTTP 200 后打印 URL
- 输出含 PANEL_URL=<url>，供 agent / 插件解析

看板本身是 SwanLab 自带的开源前端（不自研 UI）；DSH 侧通过内置右侧栏「浏览器」tab
（dsh-client-ui-sidebar-browser，iframe sandbox）把该 URL 嵌在会话旁边显示。
"""
import argparse
import subprocess
import sys
import time
import urllib.request
from pathlib import Path


def http_status(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=1.5) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except Exception:
        return None


def tail_log(log, lines=12):
    if not log.is_file():
        return ""
    text = log.read_text(encoding="utf-8", errors="replace").strip().splitlines()
    return "\n".join(text[-lines:])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=5092, help="SwanLab watch 端口，默认 5092")
    ap.add_argument("--swanlog", default=None, help="SwanLab 日志目录，默认 ./swanlog")
    args = ap.parse_args()

    cwd = Path.cwd()
    swanlog = Path(args.swanlog) if args.swanlog else cwd / "swanlog"
    if not swanlog.is_dir():
        raise SystemExit(
            "没有 swanlog/ 目录：先跑至少一轮 lightdl_trial"
            "（harness.py trial 会让 prepare.py 写 SwanLab 离线日志）"
        )

    # swanboard 是 swanlab watch 的 Web 看板后端，随 pyproject.toml 的 swanlab[dashboard] 一起锁定。
    try:
        import swanboard  # noqa: F401
    except ImportError:
        raise SystemExit(
            "看板依赖缺失：当前 uv venv 没有 swanboard。"
            "请在插件目录执行 `uv sync`（pyproject.toml 已声明 swanlab[dashboard]），"
            "不要改用系统 Python 的 swanlab。"
        )

    # swanboard 读取 swanlog/runs.swanlab（SQLite 索引），而不是 run-xxx/*.swanlab 离线文件本身。
    # 手写 SwanLab 采集或绕开 lightdl_trial 时只会留下后者的残缺文件，watch 会返回 HTTP 500。
    index = swanlog / "runs.swanlab"
    if not index.is_file():
        raise SystemExit(
            f"SwanLab 日志索引不完整：找不到 {index}。\n"
            "原因：swanlab watch 的看板读取 swanlog/runs.swanlab（SQLite 索引）；"
            "只有走 lightdl_trial 的标准评分链路，harness.py 才会向 prepare.py 注入 "
            "LIGHTDL_SWAN_DIR / LIGHTDL_SWAN_RUN / LIGHTDL_SWAN_PROJECT 并生成完整日志。\n"
            "常见诱因：绕开 lightdl_trial 直接跑 prepare.py、自己改写 SwanLab 采集代码、"
            "或 swanlog/ 被清空。\n"
            "处理：恢复标准 prepare.py 模板，用 lightdl_trial 至少跑一轮，再调 lightdl_dashboard。"
        )

    url = f"http://127.0.0.1:{args.port}/"
    if http_status(args.port) == 200:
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
    last_status = None
    while time.time() < deadline:
        last_status = http_status(args.port)
        if last_status == 200:
            print(f"PANEL_URL={url}")
            print("在 DSH 会话里点这个链接（默认在右侧边栏「浏览器」tab 内嵌打开）")
            return
        time.sleep(0.5)

    raise SystemExit(
        f"swanlab watch 未在 25s 内就绪（HTTP {last_status}），看日志：{log}\n"
        + (tail_log(log) or "(日志为空)")
    )


if __name__ == "__main__":
    main()
