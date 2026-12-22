"""agent 唯一可改的文件。改动要小、可解释，每轮都可回滚到 git tag。"""

# 示例：一个玩具 predict。真实任务里 agent 会换成 TextCNN / BERT / LightGBM。
THRESHOLD = 0.55


def predict(row):
    try:
        value = float(row.get("score", 0))
    except (TypeError, ValueError):
        return "neg"
    return "pos" if value >= THRESHOLD else "neg"
