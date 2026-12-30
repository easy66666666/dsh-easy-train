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


def _run_names(swanlog):
    """读 runs.swanlab 把 run-xxx 目录名映射到 t1 / t2 …，让诊断更具体。"""
    names = {}
    try:
        import sqlite3
        con = sqlite3.connect(str(swanlog / "runs.swanlab"))
        for run_id, name in con.execute("select run_id, name from experiment"):
            names[run_id] = name
        con.close()
    except Exception:
        pass
    return names


def diagnose_sparse_runs(swanlog):
    """检测"图表只有一个点"：每个 run 的指标打分点数（logs/*/_summary.json 的 num）。
    若所有 run 都 <= 1 个点，返回中文诊断与修复建议，提示 agent 在训练循环里逐 epoch 打点。
    """
    import json

    stats = []
    for run_dir in sorted(swanlog.glob("run-*")):
        summaries = sorted(run_dir.glob("logs/*/_summary.json"))
        if not summaries:
            continue
        counts = []
        for s in summaries:
            try:
                counts.append(int(json.loads(s.read_text()).get("num", 0)))
            except Exception:
                pass
        if counts:
            stats.append((run_dir.name, max(counts)))
    if not stats or max(n for _, n in stats) > 1:
        return None
    names = _run_names(swanlog)
    detail = "、".join(f"{names.get(r, r)}={n}点" for r, n in stats)
    return (
        "⚠️ 诊断：当前每个 run 都只有 1 个数据点（" + detail + "），所以折线图画不出曲线。\n"
        "原因：每轮 lightdl_trial 都是一个独立 run（t1/t2…），一个 run 里只 swanlab.log() 一次"
        "就只有一个点；SwanLab 的折线是「同一 run 内多次 log、step 递增」连成的，"
        "不会把不同 run 的同名指标自动连成一条线。\n"
        "修复（选一，改 train.py 后重新跑 lightdl_trial）：\n"
        "  1) 想要训练曲线（loss/准确率先随 epoch 变化）：在 train.py 的训练循环里逐 epoch 打点，\n"
        "     swanlab.init(mode='local', log_dir=os.environ['LIGHTDL_SWAN_DIR'],\n"
        "                  project=os.environ.get('LIGHTDL_SWAN_PROJECT','exp'),\n"
        "                  name=os.environ.get('LIGHTDL_SWAN_RUN','run'),\n"
        "                  config={...})\n"
        "     每个 epoch 调 swanlab.log({'train/loss': loss, 'valid/acc': acc}, step=epoch)，"
        "结尾 swanlab.finish()；LIGHTDL_SWAN_* 由 harness 注入到 prepare.py 子进程，"
        "prepare.py 再调 train.train_model() 时同样可见。\n"
        "  2) 想看多轮 trial 的分数演进：在 prepare.py 的评分循环里按折/按步多次 log"
        "（模板默认 5 折就是 5 个点）；也可以在每个 run 里补 log 历史 trial 分数曲线。\n"
        "注意：init 要在训练开始前调用，不能等训练+验证全结束才 log 一次；"
        "每轮 trial 只补一个总分点是画不出曲线的。\n"
        "⚠️ 若本实验已盖章（prepare.py 哈希锁定）：改插件模板不会影响这个已建实验，"
        "而且 prepare.py 不能再改；此时只能改 train.py（训练前 init + 逐 epoch log + finish），"
        "或在新建实验时套用带 config/tags/description/define_metric 的新模板。"
    )


def diagnose_missing_config(swanlog):
    """检测"模型/数据集配置没进看板"：所有 run 的 files/config.yaml 都是空 {} 时给出提示。
    注意 SwanLab 即使没传 config 也会写一个空的 config.yaml，所以要检查是否真的有键。
    """
    run_dirs = sorted(d for d in swanlog.glob("run-*") if (d / "logs").is_dir())
    if not run_dirs:
        return None
    with_cfg = []
    for d in run_dirs:
        cfg = d / "files" / "config.yaml"
        if not cfg.is_file():
            continue
        # 有非空的 "key:" 行就算配置了（config.yaml 形如 key:\n  desc: ...\n  value: ...）
        lines = [ln for ln in cfg.read_text(encoding="utf-8", errors="replace").splitlines()
                 if ln.strip() and not ln.startswith(" ") and ln.rstrip().endswith(":")]
        if lines:
            with_cfg.append(d)
    if with_cfg:
        return None
    names = _run_names(swanlog)
    detail = "、".join(names.get(d.name, d.name) for d in run_dirs[:8])
    return (
        "⚠️ 诊断：当前所有 run 都没有实验配置（files/config.yaml 均为空 {}，涉及 " + detail
        + ("…" if len(run_dirs) > 8 else "") + "），看板「表格/详情」里看不到模型、数据集、超参数。\n"
        "原因：旧模板的 swanlab.init() 没传 config，harness 注入的 LIGHTDL_SWAN_META 未被使用。\n"
        "修复：新实验会自动用上带 config/tags/description/group/define_metric 的新模板；"
        "已盖章的旧实验改不了 prepare.py，可在 train.py 的 swanlab.init() 里补 "
        "config={'model':..., 'dataset':..., 'epochs':..., 'lr':...}（LIGHTDL_SWAN_META 含 "
        "model/dataset/goal/trial/change/reason，可直接 json.loads 读取），再跑一轮 lightdl_trial。"
    )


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

    # 离线 swanboard 前端是旧版深色顶栏配色，套一层接近在线 swanlab.cn 的浅色主题。
    # index.html 由 resp_static 每次请求现读，所以复用已运行看板时也能立即生效。
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from swanboard_theme import ensure_theme_patch
        ensure_theme_patch(swanlog=swanlog, verbose=True)
    except Exception as e:
        print(f"（主题补丁跳过：{e}）")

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

    sparse = diagnose_sparse_runs(swanlog)
    no_cfg = diagnose_missing_config(swanlog)

    url = f"http://127.0.0.1:{args.port}/"
    if http_status(args.port) == 200:
        print(f"PANEL_URL={url}")
        print(f"（复用已运行的看板服务，端口 {args.port}）")
        if sparse:
            print(sparse)
        if no_cfg:
            print(no_cfg)
        return

    log = swanlog / ".watch.log"
    with open(log, "ab") as f:
        watch = subprocess.Popen(
            [sys.executable, "-m", "swanlab", "watch", str(swanlog), "-p", str(args.port)],
            stdin=subprocess.DEVNULL,
            stdout=f,
            stderr=f,
            cwd=str(cwd),
            start_new_session=True,  # 脱离本次 DSH 子进程的进程组，工具返回后常驻
        )
        # 供插件面板做多空间端口池的 LRU 回收；复用已有服务时不会打印这一行。
        print(f"WATCH_PID={watch.pid}")

    deadline = time.time() + 25
    last_status = None
    while time.time() < deadline:
        last_status = http_status(args.port)
        if last_status == 200:
            print(f"PANEL_URL={url}")
            print("在 DSH 会话里点这个链接（默认在右侧边栏「浏览器」tab 内嵌打开）")
            if sparse:
                print(sparse)
            if no_cfg:
                print(no_cfg)
            return
        time.sleep(0.5)

    raise SystemExit(
        f"swanlab watch 未在 25s 内就绪（HTTP {last_status}），看日志：{log}\n"
        + (tail_log(log) or "(日志为空)")
    )


if __name__ == "__main__":
    main()
