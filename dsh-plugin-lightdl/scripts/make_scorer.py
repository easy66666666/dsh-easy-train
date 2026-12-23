#!/usr/bin/env python3
"""评分器骨架生成器：给一份能跑的 prepare.py 骨架，agent 自己填任务逻辑。

它不写死任何指标算法和数据格式，只生成"接口骨架"：
- 默认模式读 data/ 算 CV，打印 SCORE_F1=<float>
- --holdout 模式从 HOLDOUT_DIR 读隔离数据，打印揭盲分
- 从 artifacts/ 加载模型（ARTIFACTS_DIR）

生成后 agent 自己填：怎么读数据、什么叫一条样本、指标怎么算。
也可以完全不用本工具，直接自己写 prepare.py。

用法（在实验目录里跑）：
  python3 make_scorer.py --metric f1 --task sequence_label
  python3 make_scorer.py --metric accuracy --task classification
  python3 make_scorer.py --metric mae --task regression
  python3 make_scorer.py --metric custom      # 留 TODO 给你自己写
"""

import argparse
from pathlib import Path

# 实验根 = 当前工作目录（插件 spawn 时设为实验目录，生成的 prepare.py 落在工作区内）。
ROOT = Path.cwd().resolve()

METRIC_HINT = {
    "f1": "分类/序列标注的 F1（序列标注用 span-level F1）",
    "accuracy": "分类准确率",
    "mae": "回归平均绝对误差（越低越好，记得把 target direction 设 lower）",
    "rmse": "回归均方根误差",
    "custom": "自定义指标——你自己实现 score_one()",
}

TASK_READ = {
    "sequence_label": '''def load_split(folder):
    """TODO(agent)：读序列标注数据。默认骨架按 JSONL，每行 {"tokens": [...], "labels": [...]}。
    你的数据是什么格式就怎么改——本骨架不预设。"""
    import json
    rows = []
    for p in sorted(Path(folder).rglob("*.jsonl")):
        for line in p.read_text(encoding="utf-8").splitlines():
            if line.strip():
                rows.append(json.loads(line))
    return rows''',
    "classification": '''def load_split(folder):
    """TODO(agent)：读分类数据。默认骨架按 JSONL，每行 {"text": "...", "label": "..."}。"""
    import json
    rows = []
    for p in sorted(Path(folder).rglob("*.jsonl")):
        for line in p.read_text(encoding="utf-8").splitlines():
            if line.strip():
                rows.append(json.loads(line))
    return rows''',
    "regression": '''def load_split(folder):
    """TODO(agent)：读回归数据。默认骨架按 JSONL，每行 {"text": "...", "value": 1.23}。"""
    import json
    rows = []
    for p in sorted(Path(folder).rglob("*.jsonl")):
        for line in p.read_text(encoding="utf-8").splitlines():
            if line.strip():
                rows.append(json.loads(line))
    return rows''',
    "custom": '''def load_split(folder):
    """TODO(agent)：读你的数据。骨架不预设任何格式。"""
    rows = []
    for p in sorted(Path(folder).rglob("*")):
        if p.is_file():
            rows.append(p)
    return rows''',
}

SCORE_IMPL = {
    "f1": '''def score(gold, preds):
    """TODO(agent)：F1。分类用标签相等；序列标注用 span-level F1。"""
    tp = sum(1 for g, p in zip(gold, preds) if g == p and g)
    fp = sum(1 for g, p in zip(gold, preds) if g != p and p)
    fn = sum(1 for g, p in zip(gold, preds) if g != p and g)
    return 2 * tp / (2 * tp + fp + fn) if (2 * tp + fp + fn) else 0.0''',
    "accuracy": '''def score(gold, preds):
    """TODO(agent)：准确率。"""
    return sum(1 for g, p in zip(gold, preds) if g == p) / len(gold) if gold else 0.0''',
    "mae": '''def score(gold, preds):
    """TODO(agent)：MAE，越低越好。"""
    return sum(abs(g - p) for g, p in zip(gold, preds)) / len(gold) if gold else 0.0''',
    "rmse": '''import math
def score(gold, preds):
    """TODO(agent)：RMSE，越低越好。"""
    return math.sqrt(sum((g - p) ** 2 for g, p in zip(gold, preds)) / len(gold)) if gold else 0.0''',
    "custom": '''def score(gold, preds):
    """TODO(agent)：实现你的指标。必须返回一个 float。"""
    raise NotImplementedError("请实现 score()")''',
}


def render(metric, task):
    return f'''#!/usr/bin/env python3
"""评分器（骨架，由 make_scorer.py 生成）—— {METRIC_HINT[metric]}。

你负责填 TODO：怎么读数据、预测接口怎么接、指标怎么算。
唯一不能变的接口约定：默认模式打印 SCORE_F1=<float>，--holdout 模式也打印。
不要在评分器里调 LLM-as-judge——不确定评分会让验真失效。
可选：默认模式检测到 LIGHTDL_SWAN_DIR 时会把分数记进 SwanLab 离线看板，
用 `swanlab watch <LIGHTDL_SWAN_DIR>` 打开；没装/没注入都静默跳过。
"""

import os
import sys
from pathlib import Path

# 实验根 = 当前工作目录（评分时在临时副本内以 cwd=副本 运行，数据/产物都在工作区内）。
ROOT = Path.cwd().resolve()
DATA = ROOT / "data"
ART = Path(os.environ.get("ARTIFACTS_DIR", ROOT / "artifacts"))


{TASK_READ[task]}


{SCORE_IMPL[metric]}


def predict_all(rows):
    """TODO(agent)：加载模型（从 ART 读权重）并对 rows 逐条预测。
    默认从 train.py 取 predict(row)；你也可改成本任务需要的推理逻辑。"""
    sys.path.insert(0, str(ROOT))
    import train
    return [train.predict(r) for r in rows]


def labels_of(rows):
    """TODO(agent)：从样本取 gold 标签。默认读 "label" 字段。"""
    return [r.get("label") for r in rows]


def metric_logger(extra_config=None, tags=None):
    """可选：训练曲线采集。harness 每轮 trial 注入 LIGHTDL_SWAN_DIR/RUN/PROJECT/META(JSON)。
    META 含 model/dataset/goal/trial/change/reason，填进 config/tags/description/group，
    让看板「表格/详情」能对比每轮的模型配置与超参数。
    没装 swanlab 或没注入环境变量都静默跳过，不影响打分。看板用
    `swanlab watch <LIGHTDL_SWAN_DIR>` 打开（开源工具，骨架不自研 UI）。"""
    d = os.environ.get("LIGHTDL_SWAN_DIR")
    if not d:
        return None
    try:
        import json
        import swanlab
        meta = {{}}
        raw = os.environ.get("LIGHTDL_SWAN_META")
        if raw:
            try:
                meta = json.loads(raw)
            except Exception:
                pass
        cfg = {{
            "model": meta.get("model") or "unspecified",
            "dataset": meta.get("data_ref") or "data/",
            "goal_target": (meta.get("goal") or {{}}).get("target"),
            "trial": meta.get("trial"),
            "change": meta.get("change") or "",
        }}
        if meta.get("data_source_note"):
            cfg["data_source"] = meta["data_source_note"]
        if extra_config:
            cfg.update(extra_config)
        cfg = {{k: v for k, v in cfg.items() if v is not None}}
        tag_list = [t for t in [
            meta.get("exp_id"),
            f"trial-{{meta['trial']}}" if meta.get("trial") else None,
            meta.get("model"),
        ] if t]
        if tags:
            tag_list += list(tags)
        desc = " | ".join(p for p in [meta.get("change"), meta.get("reason")] if p)
        swanlab.init(
            mode="local", log_dir=d,
            project=os.environ.get("LIGHTDL_SWAN_PROJECT", "exp"),
            name=os.environ.get("LIGHTDL_SWAN_RUN", "run"),
            config=cfg,
            tags=tag_list or None,
            description=desc or None,
            group=meta.get("exp_id"),
        )
        if hasattr(swanlab, "define_metric"):
            swanlab.define_metric("train/*", section_name="Train")
            swanlab.define_metric("valid/*", section_name="Validation")
            swanlab.define_metric("val/*", section_name="Validation")
            swanlab.define_metric("debug/*", hidden=True)
        return swanlab
    except Exception:
        return None


def cv_score():
    train_rows = load_split(DATA / "train")
    valid_rows = load_split(DATA / "valid")
    if not train_rows or not valid_rows:
        raise SystemExit("data/train 或 data/valid 为空——先切数据或自己准备")
    preds = predict_all(valid_rows)
    s = score(labels_of(valid_rows), preds)
    swan = metric_logger()
    if swan:
        swan.log({{"cv/score": s}}, step=0)
        swan.finish()
    return s


def holdout_score():
    d = os.environ.get("HOLDOUT_DIR")
    if not d or not Path(d).exists():
        raise SystemExit("holdout 目录未注入：harness 只在 finalize 时设 HOLDOUT_DIR")
    rows = load_split(Path(d))
    preds = predict_all(rows)
    return score(labels_of(rows), preds)


if __name__ == "__main__":
    s = holdout_score() if "--holdout" in sys.argv else cv_score()
    print(f"SCORE_F1={{s:.4f}}")
'''


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--metric", choices=list(METRIC_HINT), default="f1")
    ap.add_argument("--task", choices=list(TASK_READ), default="classification")
    args = ap.parse_args()

    target = ROOT / "prepare.py"
    if target.exists():
        raise SystemExit("prepare.py 已存在，不覆盖。先移走它再生成，或直接改现有的。")
    target.write_text(render(args.metric, args.task), encoding="utf-8")
    import json
    print(json.dumps({
        "ok": True, "generated": "prepare.py",
        "metric": args.metric, "task": args.task,
        "next": "打开 prepare.py 填 TODO：读数据 / 预测 / 指标；可随时改写或删除本文件",
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
