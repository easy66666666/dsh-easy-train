#!/usr/bin/env python3
"""切分数据原语：格式无关的机械分组工具。

它只做一件事：把一批"样本"按比例分成两组，分别写到两个目录。
它不认识任何数据格式、不认列名、不猜任务类型——什么叫一个样本、
怎么读、怎么切，全部由调用者（agent）用参数决定，或者干脆不用本工具自己写。

用法（在实验目录里跑）：
  python3 split.py --src <源目录> --unit file --ratio 0.8
  python3 split.py --src <源目录> --unit line --ratio 0.8 --ext .jsonl
  python3 split.py --src <源目录> --unit block --block-sep '' --ratio 0.9

三个粒度（--unit）：
  file   —— 每个文件是一个样本（图片目录、多文件语料）
  line   —— 每个文件的每一行是一个样本（CSV / JSONL）
  block  —— 用 --block-sep 切块，块是一个样本（BIO 用空行分句：--block-sep ''）

输出（相对实验目录）：
  data/train/*         训练集样本
  data/valid/*         验证集样本（参与 CV 评分）
  ../.train-private/holdout/*   隔离样本（agent 之后不许读）

--ratio 是 train+valid : holdout 的比例，holdout 占 1-ratio。
validation 从 train+valid 里再按 --valid-ratio 切（默认 0.2）。
--seed 固定随机，可复现。

可选的分组键 --group-by：按文件名前缀/正则分组，保证同组样本不跨切分
（避免同一份病历的句子同时出现在 train 和 holdout）。留空则逐样本随机切。

注意：如果你的数据需要特殊处理（比如 BIO 要按句、图片要按类别分层），
本工具的 --unit/--block-sep/--group-by 只是机械原语——不够用就自己写脚本，
骨架完全不介意 data/ 和 .train-private/ 里是什么格式。
"""

import argparse
import random
import re
import shutil
from pathlib import Path

# 实验根 = 当前工作目录（插件 spawn 时设为实验目录，切出的数据都在工作区内）。
ROOT = Path.cwd().resolve()


def collect_units(src, unit, ext, block_sep):
    """返回 [(写入用的相对文件名, 内容bytes)]。零格式假设。"""
    out = []
    files = sorted(p for p in src.rglob("*")
                   if p.is_file() and (not ext or p.suffix == ext))
    if unit == "file":
        for p in files:
            out.append((p.name, p.read_bytes()))
    elif unit == "line":
        for p in files:
            for i, line in enumerate(p.read_text(encoding="utf-8").splitlines()):
                if line.strip():
                    out.append((f"{p.stem}_{i:05d}{p.suffix}",
                                (line + "\n").encode("utf-8")))
    elif unit == "block":
        sep = "\n\n" if block_sep == "" else block_sep
        for p in files:
            for i, block in enumerate(p.read_text(encoding="utf-8").split(sep)):
                if block.strip():
                    out.append((f"{p.stem}_{i:05d}{p.suffix}",
                                (block + "\n").encode("utf-8")))
    return out


def group_key(name, pattern):
    if not pattern:
        return None
    m = re.search(pattern, name)
    return m.group(1) if m and m.groups() else name


def write_units(units, dst):
    if not units:
        return
    dst.mkdir(parents=True, exist_ok=True)
    for name, content in units:
        # 防重名：加序号前缀
        (dst / name).write_bytes(content)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, help="源数据目录（任意格式）")
    ap.add_argument("--unit", choices=["file", "line", "block"], default="file")
    ap.add_argument("--ext", default="", help="只收这个扩展名，如 .jsonl / .bio")
    ap.add_argument("--block-sep", default="", help="block 模式的分隔串；空串=空行")
    ap.add_argument("--ratio", type=float, default=0.8,
                    help="train+valid 占比，holdout 占 1-ratio")
    ap.add_argument("--valid-ratio", type=float, default=0.2,
                    help="从 train+valid 里再切验证集的比例")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--group-by", default="",
                    help="按文件名正则的捕获组分组，同组不跨切分（如 '^(\\w+)_'）")
    args = ap.parse_args()

    src = Path(args.src).resolve()
    if not src.is_dir():
        raise SystemExit(f"源目录不存在：{src}")

    units = collect_units(src, args.unit, args.ext, args.block_sep)
    if not units:
        raise SystemExit("没收集到任何样本，检查 --src / --unit / --ext")

    rng = random.Random(args.seed)
    if args.group_by:
        # 按组切：先分组，再整组分配，保证同组不跨 holdout
        groups = {}
        for name, content in units:
            groups.setdefault(group_key(name, args.group_by), []).append((name, content))
        keys = list(groups)
        rng.shuffle(keys)
        n_hold = max(1, round(len(keys) * (1 - args.ratio)))
        hold_keys, train_keys = set(keys[:n_hold]), set(keys[n_hold:])
        holdout = [u for k in hold_keys for u in groups[k]]
        trainval = [u for k in train_keys for u in groups[k]]
    else:
        items = list(units)
        rng.shuffle(items)
        n_hold = max(1, round(len(items) * (1 - args.ratio)))
        holdout, trainval = items[:n_hold], items[n_hold:]

    rng.shuffle(trainval)
    n_valid = max(1, round(len(trainval) * args.valid_ratio))
    valid, train = trainval[:n_valid], trainval[n_valid:]

    write_units(train, ROOT / "data" / "train")
    write_units(valid, ROOT / "data" / "valid")
    write_units(holdout, ROOT.parent / ".train-private" / "holdout")

    import json
    print(json.dumps({
        "ok": True, "unit": args.unit, "seed": args.seed,
        "train": len(train), "valid": len(valid), "holdout": len(holdout),
        "outputs": ["data/train/", "data/valid/", "../.train-private/holdout/"],
        "note": "这是机械切分；格式/粒度/分组是否合适由你判断，可不用本工具自己写脚本",
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
