#!/usr/bin/env python3
"""评分器模板（占位示例）— 由 agent 在「准备阶段」按任务重写，init 后框架锁定。

这是一个能跑的 CSV 二分类 toy 示例，仅用于演示接口约定。真实任务里你要：
- 把 load / f1 换成该任务的读法与指标（NER 实体 F1、检测 mAP、回归 MAE……）；
- 数据爱放 data/ 下什么格式、什么子目录都行，只要这里能读；
- holdout 放在 experiments/.train-private/ 里任意文件，--holdout 时从
  环境变量 HOLDOUT_DIR 拿目录路径，自己决定读哪个文件；
- 若训练产物（适配器权重/tokenizer）在 artifacts/，副本里从环境变量
  ARTIFACTS_DIR 拿路径去读；生成式任务请用确定性指标（精确匹配/字段抽取/
  格式合规），不要在评分器里调 LLM-as-judge——不确定评分会让验真失效。

唯一不能变的接口约定：
- 默认模式读 data/，算 5 折 CV，最后打印 SCORE_F1=<float>（取最后一次）；
- --holdout 模式读 HOLDOUT_DIR 里的隔离数据，打印 SCORE_F1=<float>；
- 两种模式都不得让 holdout 标签出现在默认模式的输出里。

可选：训练曲线。默认模式若检测到 LIGHTDL_SWAN_DIR 环境变量，会把逐折分数记进
SwanLab 离线看板（没装 swanlab / 没注入则静默跳过，不影响打分）。看板用
`swanlab watch <LIGHTDL_SWAN_DIR>` 打开——展示交给开源工具，骨架不自研 UI。
"""

import csv
import os
import sys
from pathlib import Path

# 实验根 = 当前工作目录（评分时在临时副本内以 cwd=副本 运行，产物/数据都在工作区内）。
ROOT = Path.cwd().resolve()
FOLDS = 5
DATA = ROOT / "data"


def load_csv(path):
    with open(path, newline="") as f:
        return list(csv.DictReader(f))


def load_data():
    """默认：读 data/ 下第一个 csv。按你的任务改这段。"""
    files = sorted(DATA.rglob("*.csv"))
    if not files:
        raise SystemExit("data/ 下没有可评分的数据，请让 agent 准备数据")
    return load_csv(files[0])


def f1(rows, predict):
    tp = sum(1 for r in rows if predict(r) == r["label"] == "pos")
    fp = sum(1 for r in rows if predict(r) == "pos" and r["label"] != "pos")
    fn = sum(1 for r in rows if predict(r) != "pos" and r["label"] == "pos")
    return 2 * tp / (2 * tp + fp + fn) if (2 * tp + fp + fn) else 0.0


def candidate_predictor():
    """加载 agent 改写的 train.py，取它暴露的 predict(row) 函数。"""
    sys.path.insert(0, str(ROOT))
    import train                                  # noqa: E402
    return train.predict


# ---- 可选：训练曲线采集（SwanLab 离线看板，不装则静默跳过）----
# harness 在每轮 trial 时注入 LIGHTDL_SWAN_DIR / RUN / PROJECT / META(JSON)。
# META 含 model/dataset/goal/trial/change/reason，填进 config/tags/description/group，
# 让看板「表格/详情」能对比每轮的模型配置与超参数。
# 没装 swanlab 或没注入环境变量都不是错误，直接跳过。
# 面板用 `swanlab watch <LIGHTDL_SWAN_DIR>` 打开——展示交给开源工具，本骨架不自研 UI。
def metric_logger(extra_config=None, tags=None):
    d = os.environ.get("LIGHTDL_SWAN_DIR")
    if not d:
        return None
    try:
        import json
        import swanlab
        meta = {}
        raw = os.environ.get("LIGHTDL_SWAN_META")
        if raw:
            try:
                meta = json.loads(raw)
            except Exception:
                pass
        cfg = {
            "model": meta.get("model") or "unspecified",
            "dataset": meta.get("data_ref") or "data/",
            "goal_target": (meta.get("goal") or {}).get("target"),
            "trial": meta.get("trial"),
            "change": meta.get("change") or "",
        }
        if meta.get("data_source_note"):
            cfg["data_source"] = meta["data_source_note"]
        if extra_config:
            cfg.update(extra_config)
        cfg = {k: v for k, v in cfg.items() if v is not None}
        tag_list = [t for t in [
            meta.get("exp_id"),
            f"trial-{meta['trial']}" if meta.get("trial") else None,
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
        # 指标分组/自定义 X 轴（swanlab >= 0.10.0；旧版静默跳过）。
        # 必须在第一次 log 前定义；train.py 里也可用同样的前缀分组。
        if hasattr(swanlab, "define_metric"):
            swanlab.define_metric("train/*", section_name="Train")
            swanlab.define_metric("valid/*", section_name="Validation")
            swanlab.define_metric("val/*", section_name="Validation")
            swanlab.define_metric("debug/*", hidden=True)
        return swanlab
    except Exception:
        return None


def cv_score():
    rows = load_data()
    predict = candidate_predictor()
    swan = metric_logger()
    scores = []
    for fold in range(FOLDS):
        valid = [r for i, r in enumerate(rows) if i % FOLDS == fold]
        trainset = [r for i, r in enumerate(rows) if i % FOLDS != fold]
        positives = sum(1 for r in trainset if r["label"] == "pos")
        threshold = positives / len(trainset) if trainset else 0.5
        def fold_predict(r, t=threshold, p=predict):
            return p(r) if t >= 0.5 else ("pos" if r.get("score", "0") else "neg")
        s = f1(valid, fold_predict)
        scores.append(s)
        if swan:
            # 显式 step=fold：5 折就是 5 个点，折线画得出走势
            swan.log({"cv/fold_f1": s}, step=fold)
    mean = sum(scores) / len(scores)
    if swan:
        swan.log({"cv/f1": mean}, step=FOLDS)
        swan.finish()
    return mean


def holdout_score():
    d = os.environ.get("HOLDOUT_DIR")
    if not d or not Path(d).exists():
        raise SystemExit("holdout 目录未注入：harness 在 finalize 时才会设置 HOLDOUT_DIR")
    files = sorted(Path(d).rglob("*.csv"))
    if not files:
        raise SystemExit("holdout 目录里没有可评分的数据")
    rows = load_csv(files[0])
    predict = candidate_predictor()
    return f1(rows, predict)


if __name__ == "__main__":
    score = holdout_score() if "--holdout" in sys.argv else cv_score()
    print(f"SCORE_F1={score:.4f}")
