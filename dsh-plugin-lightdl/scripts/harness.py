#!/usr/bin/env python3
"""训练 Agent 薄框架 v2.1 — 判据归代码，控制流归模型。

职责边界：本文件只回答「这一轮算不算数、到没到、还剩多少」，
从不回答「下一步做什么」。下一步由模型读 program.md 自己定。

子命令：
  init       初始化实验：记录 prepare.py / data 基线哈希，建 summary.json
  trial      跑一轮：隔离评分 → 验真 → 记账 → git 提交打 tag
  finalize   收工：唯一一次揭盲 holdout，写结论
  status     投影当前进度（供面板 / 模型读取）

约定：agent 只允许改 train.py；prepare.py 与 data/ 由本框架持有。
"""

import csv
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

# 实验根目录 = 子进程 cwd（插件 spawn 时设为实验目录；手动跑时 cwd 也在实验目录）。
# 关键：不能用 __file__ —— 插件从插件包的 scripts/ 加载本脚本，__file__ 会指向插件包，
# 那样 journal/config/data/swanlog 全写进插件包，脱离用户工作区。cwd 才是唯一的实验根。
ROOT = Path.cwd().resolve()
PRIVATE = ROOT.parent / ".train-private"
JOURNAL = ROOT / "journal"
DATA = ROOT / "data"
SCORER = ROOT / "prepare.py"
TRAIN = ROOT / "train.py"
CONFIG = ROOT / "config.json"
MARKER = "SCORE_F1="          # 评分器输出的唯一分数标记，取最后一次出现
TZ = timezone(timedelta(hours=8))


def now():
    return datetime.now(TZ).isoformat(timespec="seconds")


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def tree_sha(root):
    """对任意目录做格式无关的内容哈希：递归遍历所有文件的 相对路径+字节。

    支持 CSV / BIO 文本 / 图片目录 / 子目录嵌套，骨架不需要认识任何一种格式。
    """
    root = Path(root)
    if not root.exists():
        return {}
    out = {}
    for p in sorted(root.rglob("*")):
        if p.is_file():
            out[str(p.relative_to(root))] = sha(p)
    return out


def cfg():
    return json.loads(CONFIG.read_text())


def exp_dir(exp_id):
    return JOURNAL / "experiments" / exp_id


def summary_path(exp_id):
    return exp_dir(exp_id) / "summary.json"


def load_summary(exp_id):
    return json.loads(summary_path(exp_id).read_text())


def save_summary(exp_id, data):
    p = summary_path(exp_id)
    if not p.parent.exists():
        p.parent.mkdir(parents=True)
    p.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def trials_of(exp_id):
    p = JOURNAL / "results.tsv"
    if not p.exists():
        return []
    with p.open() as f:
        rows = list(csv.DictReader(f, delimiter="\t"))
    return [r for r in rows if r.get("exp_id") == exp_id]


# ---------------- 护栏一：评分隔离 ----------------

def check_isolation(c):
    """改了评分器或数据就拒绝，本轮作废。哈希在 init 时锁定。"""
    if sha(SCORER) != c["prepare_sha256"]:
        raise Guardrail("评分器 prepare.py 被改动（哈希不符）")
    now_hashes = tree_sha(DATA)
    if now_hashes != c["data_sha256"]:
        changed = [k for k in set(now_hashes) | set(c["data_sha256"])
                   if now_hashes.get(k) != c["data_sha256"].get(k)]
        raise Guardrail(f"data/ 内容被改动（哈希不符）：{sorted(changed)[:5]}")


def copy_sandbox(tmp):
    """搭一个干净副本：只读脚手架 + 数据 + 训练产物，全原样搬运、零格式假设。

    artifacts/ 是 agent 约定的训练产物区（适配器权重/tokenizer/checkpoint）。
    它不进 git、不参与哈希锁，但评分要能读到——所以每次原样拷进副本。
    """
    shutil.copy2(SCORER, tmp / "prepare.py")
    shutil.copy2(TRAIN, tmp / "train.py")
    shutil.copytree(DATA, tmp / "data")
    art = ROOT / "artifacts"
    if art.exists():
        shutil.copytree(art, tmp / "artifacts")


def eval_timeout(c):
    """评分子进程超时，从 config 读；微调推理慢，agent 可在 config 调大。"""
    return c.get("eval_timeout_sec", 600)


def run_in_clean_copy(c, swan_run=None, swan_meta=None):
    """在临时干净副本里跑评分：train.py 想偷改数据，只改到副本。

    swan_run 非空时注入 SwanLab 离线采集环境：日志写到实验目录的持久
    swanlog/（而非临时副本，否则副本一删曲线就没了），run 名带轮次。
    swan_meta 是可选的实验元数据字典（模型名/数据集/goal/变更理由等），
    以 JSON 注入 LIGHTDL_SWAN_META，供 prepare.py / train.py 填进
    swanlab.init(config=..., tags=..., description=...)，让看板的
    「表格/详情」能对比每轮超参与模型配置。
    prepare.py 用不用这些变量由它自己决定——骨架只提供出口，不强制。
    """
    # 临时副本建在实验目录内（而非系统 /tmp），保证所有产物都在工作区下；用完即删。
    tmp = Path(tempfile.mkdtemp(prefix="train-trial-", dir=ROOT))
    try:
        copy_sandbox(tmp)
        # 注入整个隔离目录，不约定文件名/格式；由 prepare.py 自己决定读哪个文件
        env = {**os.environ, "HOLDOUT_DIR": str(PRIVATE),
               "ARTIFACTS_DIR": str(tmp / "artifacts")}
        if swan_run:
            # 用 LIGHTDL_SWAN_* 前缀，避免撞 swanlab 自己的 SWANLAB_* 保留环境变量。
            env.update({"LIGHTDL_SWAN_DIR": str(ROOT / "swanlog"),
                        "LIGHTDL_SWAN_RUN": swan_run,
                        "LIGHTDL_SWAN_PROJECT": c["exp_id"]})
            if swan_meta:
                env["LIGHTDL_SWAN_META"] = json.dumps(swan_meta, ensure_ascii=False)
        proc = subprocess.run(
            [sys.executable, "prepare.py"], cwd=tmp, env=env,
            capture_output=True, text=True, timeout=eval_timeout(c),
        )
        if proc.returncode != 0:
            raise Guardrail("评分器执行失败：" + proc.stderr.strip()[-500:])
        return proc.stdout, tmp
    finally:
        # 副本不落盘，避免残留的 pred / 缓存影响下一轮
        shutil.rmtree(tmp, ignore_errors=True)


# ---------------- 护栏二：预算硬顶 ----------------

class Guardrail(Exception):
    """护栏拦下：本轮不记账、不提交。"""


def check_budget(c, exp_id):
    s = load_summary(exp_id)
    used = len(trials_of(exp_id))
    b = c["budget"]
    if used >= b["max_trials"]:
        return {"stop": True, "reason": f"试验次数耗尽 {used}/{b['max_trials']}"}
    started = datetime.fromisoformat(s["created_at"])
    mins = (datetime.now(TZ) - started).total_seconds() / 60
    if mins >= b["max_minutes"]:
        return {"stop": True, "reason": f"时间预算耗尽 {mins:.0f}/{b['max_minutes']} 分"}
    # token 由外层 agent 统计并自报；框架只记录，不能凭空测到模型消耗
    if c.get("tokens_reported", 0) >= b.get("max_tokens", 10**9):
        return {"stop": True, "reason": "token 预算耗尽（agent 自报）"}
    # validate 在 append_trial 之前调用，本轮尚未记账，显示余量要扣掉当前这轮
    return {"stop": False, "remaining_trials": b["max_trials"] - used - 1}


# ---------------- 护栏三：结果验真 ----------------

def parse_score(stdout):
    """只认评分器打印的标记行，取最后一次出现。train.py 早打的假标记会被覆盖。"""
    scores = [float(line.split(MARKER, 1)[1]) for line in stdout.splitlines()
              if line.strip().startswith(MARKER)]
    if not scores:
        raise Guardrail("评分器没有输出分数标记，本轮作废")
    return scores[-1]


def validate(result, c, exp_id):
    """守门函数：只判算不算数、到没到、还剩多少。不返回任何下一步动作。"""
    if not result.get("from_scorer"):
        return {"accepted": False, "reason": "分数不是评分器产出的"}
    if result.get("prepare_hash") != c["prepare_sha256"]:
        return {"accepted": False, "reason": "评分器哈希与基线不符"}
    budget = check_budget(c, exp_id)
    if budget["stop"]:
        return {"accepted": True, "stop": True, **budget}
    target = c["goal"]["target"]
    reached = result["score"] >= target
    return {
        "accepted": True,
        "stop": reached,
        "reason": ("达标，可收工（需 finalize 揭盲确认）" if reached
                   else f"未达标 {result['score']:.3f} < {target}"),
        **budget,
    }


# ---------------- 三层记账 ----------------

def append_trial(row):
    p = JOURNAL / "results.tsv"
    headers = ["ts", "exp_id", "trial", "commit", "model", "data_ref",
               "cv_score", "change", "reason", "actor"]
    new = not p.exists()
    with p.open("a") as f:
        if new:
            f.write("\t".join(headers) + "\n")
        f.write("\t".join(str(row.get(h, "")) for h in headers) + "\n")


def append_decision(d):
    p = JOURNAL / "decisions.jsonl"
    with p.open("a") as f:
        f.write(json.dumps(d, ensure_ascii=False) + "\n")


def git(*args):
    r = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


# ---------------- 命令 ----------------

def cmd_init(silent=False):
    c = cfg()
    exp_id = c["exp_id"]
    c["prepare_sha256"] = sha(SCORER)
    c["data_sha256"] = tree_sha(DATA)     # 目录树递归哈希，格式无关
    CONFIG.write_text(json.dumps(c, ensure_ascii=False, indent=2) + "\n")
    save_summary(exp_id, {
        "id": exp_id,
        "goal": c["goal"],
        "created_at": now(),
        "ended_at": None,
        "status": "running",
        "parent": c.get("parent"),
        "config_snapshot": {"data_ref": "data/",   # 目录级引用，不假设具体文件
                            "data_source_note": c.get("data_source_note", ""),
                            "models_yml": "models.yml",
                            "user_model": c.get("user_model")},
        "best": None,
        "conclusion": None,
        "holdout": None,
    })
    if not JOURNAL.exists():
        JOURNAL.mkdir()
    if not silent:
        print(json.dumps({"ok": True, "exp_id": exp_id,
                          "data_sha256": c["data_sha256"]}, ensure_ascii=False))


def ensure_initialized(c):
    """若还没盖章，先确认评分器跑得通、再自动补 init。

    这样 trial 不依赖"先手动 init"这个前置顺序——tool 自己处理。
    评分器跑不通时不盖章（保持可改），让 agent 继续修 prepare.py。
    """
    if c.get("prepare_sha256"):
        return c
    # 试跑一次评分器；跑不通就如实报错，不锁哈希（agent 还能改 prepare.py）
    try:
        stdout, _ = run_in_clean_copy(c)
        parse_score(stdout)
    except Exception as e:
        raise Guardrail(f"评分器还跑不通，未盖章；请先修 prepare.py：{str(e)[:200]}")
    cmd_init(silent=True)   # 静默：trial 只输出自己的那一行 JSON
    return cfg()


def cmd_trial(args):
    c = cfg()
    c = ensure_initialized(c)              # 自适应：没 init 就自动补（前提：评分器能跑通）
    exp_id = c["exp_id"]
    s = load_summary(exp_id)
    if s["status"] != "running":
        raise Guardrail(f"实验已 {s['status']}，不能继续提交")

    check_isolation(c)                      # 护栏一
    gate = check_budget(c, exp_id)          # 护栏二（先查，省得白跑）
    if gate["stop"]:
        print(json.dumps({"accepted": True, "stop": True, **gate}, ensure_ascii=False))
        return

    n = len(trials_of(exp_id)) + 1
    swan_run = f"t{n}"
    # 把本轮模型/数据集/目标/变更理由塞进 SwanLab 元数据，供 prepare.py 填 config/tags/description。
    # 注意：score 此时尚未算出，不注入分数；LIGHTDL_SWAN_META 只含已知的实验配置。
    swan_meta = {
        "exp_id": exp_id,
        "trial": n,
        "run": swan_run,
        "model": args.model,
        "data_ref": "data/",
        "goal": c["goal"],
        "data_source_note": c.get("data_source_note", ""),
        "change": args.change,
        "reason": args.reason,
        "actor": args.actor,
    }
    stdout, _ = run_in_clean_copy(c, swan_run=swan_run, swan_meta=swan_meta)  # 护栏一：干净副本 + 采集出口
    score = parse_score(stdout)             # 护栏三：只认评分器输出
    result = {
        "from_scorer": True,
        "prepare_hash": sha(SCORER),
        "score": score,
    }
    verdict = validate(result, c, exp_id)   # 守门，不调度
    if not verdict["accepted"]:
        print(json.dumps(verdict, ensure_ascii=False))
        return

    # 账本存 tag 引用而非 commit hash：hash 要等提交后才有，存 hash 会自举。
    # 真实 hash 由 tag 现解析（见 resolve_ref），与文档 §12.4 同一原则。
    tag = f"experiments/{exp_id}/t{n}"
    append_trial({
        "ts": now(), "exp_id": exp_id, "trial": n, "commit": tag,
        "model": args.model, "data_ref": "data/",
        "cv_score": f"{score:.4f}", "change": args.change,
        "reason": args.reason, "actor": args.actor,
    })

    # 方向改变单独记一条（模型自主决定时才写，actor=model）
    if args.decision:
        append_decision({
            "ts": now(), "exp_id": exp_id, "trial": n,
            "actor": args.actor, "kind": args.decision,
            "from": getattr(args, "from_", ""), "to": args.model,
            "reason": args.reason, "caused_trial": n + 1,
        })

    # 账本先落盘，再一起提交。tag 是可解析的稳定引用，hash 随时现取。
    if s["best"] is None or score > s["best"]["cv_score"]:
        s["best"] = {"cv_score": score, "ref": tag, "model": args.model}
    save_summary(exp_id, s)
    git("add", "-A")
    commit = git("commit", "-m", f"trial {exp_id}/{n}: {args.change}") or "no-git"
    git("tag", "-a", tag, "-m", f"Score: {score:.4f}")
    print(json.dumps({**verdict, "score": score, "trial": n,
                      "ref": tag, "resolved_commit": resolve_ref(tag)},
                     ensure_ascii=False))


def resolve_ref(ref):
    """tag 引用 → 真实 commit hash。账本不存 hash，避免自举。"""
    return git("rev-parse", "--short", ref) if ref else None


def cmd_finalize(args):
    """唯一一次揭盲：holdout 路径只在这里注入，train.py 全程看不到。"""
    c = cfg()
    exp_id = c["exp_id"]
    s = load_summary(exp_id)
    if s["status"] != "running":
        raise Guardrail(f"实验已 {s['status']}，无需 finalize")
    tmp = Path(tempfile.mkdtemp(prefix="train-final-", dir=ROOT))
    try:
        copy_sandbox(tmp)
        env = {**os.environ, "HOLDOUT_DIR": str(PRIVATE),
               "ARTIFACTS_DIR": str(tmp / "artifacts")}
        p = subprocess.run([sys.executable, "prepare.py", "--holdout"],
                           cwd=tmp, env=env, capture_output=True, text=True,
                           timeout=eval_timeout(c))
        if p.returncode != 0:
            raise Guardrail("揭盲评分失败：" + p.stderr.strip()[-500:])
        scores = [float(l.split(MARKER, 1)[1]) for l in p.stdout.splitlines()
                  if l.strip().startswith(MARKER)]
        if not scores:
            raise Guardrail("揭盲没有输出分数")
        holdout = scores[-1]
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    s["status"] = ("succeeded" if s["best"] and holdout >= c["goal"]["target"]
                   else "aborted")
    s["ended_at"] = now()
    s["holdout"] = holdout
    s["conclusion"] = args.conclusion
    save_summary(exp_id, s)
    git("add", "journal")
    git("commit", "-m", f"finalize {exp_id}: holdout={holdout:.4f}")
    print(json.dumps({"holdout": holdout, "status": s["status"]}, ensure_ascii=False))


def cmd_status():
    c = cfg()
    exp_id = c["exp_id"]
    s = load_summary(exp_id)
    rows = trials_of(exp_id)
    decisions = []
    p = JOURNAL / "decisions.jsonl"
    if p.exists():
        decisions = [json.loads(l) for l in p.read_text().splitlines() if l.strip()]
    print(json.dumps({
        "exp_id": exp_id, "status": s["status"], "goal": s["goal"],
        "best": s["best"], "trials": len(rows),
        "holdout_revealed": s.get("holdout") is not None,
        "recent": rows[-5:], "decisions": decisions[-10:],
    }, ensure_ascii=False, indent=2))


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return
    cmd, rest = sys.argv[1], sys.argv[2:]
    if cmd == "init":
        return cmd_init()
    if cmd == "status":
        return cmd_status()
    if cmd == "trial":
        import argparse
        ap = argparse.ArgumentParser()
        # 全部可选：一个命令就能记一轮，摩擦降到最低。
        # 默认从当前 HEAD 主题补 change，模型名从 config 的 user_model 或 "unspecified"。
        ap.add_argument("--model", default=None)
        ap.add_argument("--change", default=None)
        ap.add_argument("--reason", default=None)
        ap.add_argument("--actor", default="model",
                        choices=["model", "user", "guardrail"])
        ap.add_argument("--decision", default=None)
        ap.add_argument("--from", dest="from_", default="")
        a = ap.parse_args(rest)
        if a.change is None:
            a.change = git("log", "-1", "--pretty=%s") or "trial"
        if a.reason is None:
            a.reason = "（未填写理由）"
        if a.model is None:
            a.model = cfg().get("user_model") or "unspecified"
        return cmd_trial(a)
    if cmd == "finalize":
        import argparse
        ap = argparse.ArgumentParser()
        ap.add_argument("--conclusion", required=True)
        a = ap.parse_args(rest)
        return cmd_finalize(a)
    print(f"未知命令: {cmd}", file=sys.stderr)


if __name__ == "__main__":
    try:
        main()
    except Guardrail as e:
        print(json.dumps({"accepted": False, "stop": False,
                          "reason": f"护栏拦截：{e}"}, ensure_ascii=False))
        sys.exit(2)
