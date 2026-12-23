#!/usr/bin/env python3
"""建实验骨架：仓库 + 脚手架 + 空数据目录 + 隔离目录 + config。不碰数据内容。

用法：
  python setup_experiment.py --workspace <工作区> --name exp-001 \
      [--target 0.9] [--metric f1] [--max-trials 12] [--parent exp-000] \
      [--budget-minutes 120] [--eval-timeout 600] [--note "数据来源说明"]

约定（重要）：
- 实验目录 <workspace>/experiments/<name>/，内部自带独立 git 仓库；
- data/ 和 <workspace>/experiments/.train-private/ 都建成空目录，由 agent 自己填：
  数据什么格式、怎么切 train/holdout、评分器怎么写，全部由 agent 按任务决定，
  骨架不做任何格式假设；
- artifacts/ 放训练产物（适配器权重、checkpoint、tokenizer 等大文件），默认 gitignore，
  不进 git；harness 评分时会把它拷进干净副本，所以 train.py 可以把权重写这里、
  prepare.py 可以从这里读。骨架不认识里面是什么，只当普通目录原样搬运；
- harness init 之后 data/ 与 prepare.py 被哈希锁定，trial 阶段只能改 train.py 和 artifacts/。

这个脚本刻意不认识任何数据格式——它只搭台子。
"""

import argparse
import json
import shutil
import subprocess
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent


def git(cwd, *args):
    r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit(f"git {' '.join(args)} 失败: {r.stderr.strip()}")


def ensure_dir(p):
    # 沙箱下 mkdir(exist_ok=True) 可能被拦，先判断再建
    if not p.exists():
        p.mkdir(parents=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workspace", required=True)
    ap.add_argument("--name", required=True, help="实验目录名，如 exp-001")
    ap.add_argument("--target", type=float, default=0.9)
    ap.add_argument("--metric", default="f1", help="主指标名，仅记账展示，不影响护栏")
    ap.add_argument("--max-trials", type=int, default=12)
    ap.add_argument("--budget-minutes", type=int, default=120,
                    help="墙钟预算；微调场景建议调大（CPU 上 0.5B 一轮可能十几分钟）")
    ap.add_argument("--eval-timeout", type=int, default=600,
                    help="单次评分子进程超时秒数；微调推理建议调大")
    ap.add_argument("--parent", default=None)
    ap.add_argument("--note", default="", help="数据来源/任务的自由文本说明，仅记账")
    args = ap.parse_args()

    ws = Path(args.workspace).resolve()
    exp = ws / "experiments" / args.name
    if exp.exists():
        raise SystemExit(f"实验目录已存在：{exp}，请换 --name")
    ensure_dir(exp)
    private = ws / "experiments" / ".train-private"
    ensure_dir(private)
    ensure_dir(exp / "data")
    ensure_dir(exp / "artifacts")   # 训练产物：适配器/权重/tokenizer，gitignore

    # 复制脚手架（不含 setup 自身）。全部是并列工具，agent 自由取用、无顺序约束。
    for f in ("harness.py", "prepare.py", "train.py", "models.yml",
              "split.py", "make_scorer.py", "infer.py", "dashboard.py", "fetch_dataset.py"):
        shutil.copy2(SCRIPTS / f, exp / f)
    shutil.copy2(SCRIPTS / "program.template.md", exp / "program.md")

    cfg = {
        "exp_id": args.name,
        "parent": args.parent,
        "user_model": None,
        "data_source_note": args.note,
        "goal": {"metric": args.metric, "target": args.target,
                 "direction": "higher"},
        "budget": {"max_trials": args.max_trials,
                   "max_minutes": args.budget_minutes, "max_tokens": 200000},
        "eval_timeout_sec": args.eval_timeout,
        "tokens_reported": 0,
    }
    (exp / "config.json").write_text(
        json.dumps(cfg, ensure_ascii=False, indent=2) + "\n")
    # 只忽略产物目录，不全局忽略扩展名——否则会破坏"数据格式不限"
    # （用户数据可能本身就是 .bin/.pt）。权重缓存放 artifacts/，SwanLab 离线
    # 曲线日志放 swanlog/，两者都不进 git（每轮都变，不该污染版本历史）。
    (exp / ".gitignore").write_text("__pycache__/\nartifacts/\nswanlog/\n")

    # 独立 git 仓库：不污染用户工作区，也保证每轮 trial 有独立提交
    git(exp, "init", "-q")
    git(exp, "config", "user.email", "lightdl@local")
    git(exp, "config", "user.name", "LightDL")
    git(exp, "add", "-A")
    git(exp, "commit", "-qm", f"init experiment {args.name}")

    print(f"实验骨架已建立：{exp}")
    print("下一步：按 program.md 第 0 节准备数据（自己读数据 / 切 holdout / 写 prepare.py），")
    print("完成后运行 harness.py init 盖章锁定，之后进入 trial 循环。")
    print("骨架不认识任何数据格式——data/ 与 .train-private/ 里放什么、怎么组织，全部由你决定。")


if __name__ == "__main__":
    main()
