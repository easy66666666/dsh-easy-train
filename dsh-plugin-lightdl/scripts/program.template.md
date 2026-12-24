# 训练任务规则

这份文件是你的行动规则。每次开始工作、每次拿不准下一步时，重新读一遍。

---

## 零、准备阶段（先做这个，再做下面的循环）

骨架**不认识任何数据格式**，也不替你切分。数据这件事从读、清、切到评分，全部由你按任务决定：

1. **读数据**：用户给的数据可能在任意位置、任意格式（CSV / BIO 标注 / JSONL / 图片目录 / 数据库导出……）。你自己看清楚结构，决定怎么读。
2. **切分**：把训练/验证部分放进 `data/`（文件怎么组织、叫什么名字都由你定）；把 holdout 放进 `experiments/.train-private/`（同样随你定格式）。**holdout 一旦放进去，trial 阶段你就不许再读 `.train-private/`**——它物理隔离，收工才揭盲。切分比例、随机种子由你定，写进 `train.py` 或记账。
3. **写评分器**：把 `prepare.py` 重写成这个任务的评分逻辑——读 `data/` 算 5 折 CV、打印 `SCORE_F1=<float>`；`--holdout` 模式从环境变量 `HOLDOUT_DIR` 拿隔离目录、按你的格式读 holdout 并打印揭盲分。指标（实体 F1 / mAP / MAE……）由你按任务选。评分器里那段 `swanlab.log()` 是可选的曲线采集——想看训练曲线就留着（用 `lightdl_dashboard` 打开），不想就删掉，不影响打分。**注意**：每轮 `lightdl_trial` 是一个独立 SwanLab run（`t1`/`t2`…），曲线由「同一 run 内多次 `swanlab.log(..., step=...)`」连成；只在训练+验证结束后 log 一次总分只会得到 1 个点、画不出线。要训练曲线就把 `swanlab.init(mode="local", log_dir=os.environ["LIGHTDL_SWAN_DIR"], project=os.environ.get("LIGHTDL_SWAN_PROJECT","exp"), name=os.environ.get("LIGHTDL_SWAN_RUN","run"))` 放在**训练开始前**，在 `train.py` 训练循环里逐 epoch `swanlab.log({"train_loss": ..., "valid_acc": ...}, step=epoch)`，结尾 `swanlab.finish()`；`LIGHTDL_SWAN_*` 由 harness 注入 prepare.py 子进程，prepare.py 调 `train.train_model()` 时同样可见。
   **用足 SwanLab 的离线能力**（`mode="local"` 全支持，不联网）：`harness` 每轮还注入 `LIGHTDL_SWAN_META`（JSON，含 `model`/`dataset`/`goal`/`trial`/`change`/`reason`），模板的 `metric_logger()` 已把它填进 `swanlab.init(config=..., tags=..., description=..., group=...)`，看板「表格/详情」能对比各轮模型配置。你可在 `train.py` 调用 `metric_logger(extra_config={"epochs":..., "lr":..., "batch_size":...}, tags=[...])` 补本轮超参；指标用 `train/loss`、`valid/acc`、`cv/f1` 这类「前缀/名称」自动分组，训练曲线用 `define_metric("train/loss", x_axis="train/epoch")` 自定义 X 轴、`define_metric("debug/*", hidden=True)` 折叠调试图；还可 `swanlab.Image` / `swanlab.Histogram` / `swanlab.ECharts` 记录样例预测、混淆矩阵等媒体（都在同一 run 内、带 step）。环境、Git、依赖、终端日志由 SwanLab 自动记录，不用手写。

   **展示数据与预测结果（在线示例里的 `train_batch2` 就是这种图卡）**：固定一批验证样本（如 `random.Random(2026).sample(...)`），每 epoch 用 `PIL.ImageDraw` 把原图拼成网格、在每格下方画 `GT:` / `PRED:`（对=绿、错=红），再 `swanlab.log({"samples/predictions": swanlab.Image(grid, caption=f"epoch {epoch+1}: {correct}/{n} 正确")}, step=epoch)`（等价便捷写法：`swanlab.log_image(key="samples/predictions", data=grid, caption=..., step=epoch)`；`Image` 也接受 numpy / torch Tensor / matplotlib Figure / 文件路径）。看板会出现带 step 滑块的图片卡，拖动滑块即可对比同一批输入数据在各 epoch 的预测。注意离线 swanboard 0.1.10-beta2 的 `text` 图卡只生成空容器、不渲染内容，因此文字结论要画进图片里，别只依赖 `swanlab.Text`。

   **其他离线可用的 SDK 写法**（`swanlab 0.10.7` + `mode="local"` 实测）：`run = swanlab.init(...)` 后 `run.config["lr"]` 可运行时读写；`swanlab.async_log(heavy_fn, step=epoch)` 把耗时评估放后台、算完自动 log（`finish()` 会等待）；`swanlab.finish(state="crashed", error="OOM")` 上报崩溃状态。不要用 `resume`+`id` / `reinit=True`（本地模式会另起新 run，不能续写或复用当前 run）；已盖章实验二次 init 仍用上面的幂等 shim。
   **写指标口径说明**：在实验目录放一个 `metrics.json`，逐个说明你 log 的指标是怎么算的（例：`{"valid_exact_acc": "整牌字符串完全一致的样本数 / 验证集总数", "valid_char_acc": "逐位置字符预测正确的个数 / 真实字符总数", "_note": "可选补充说明"}`）。`lightdl_dashboard` 会自动把它注入离线看板：概览「配置 / 指标」两栏下方出现「指标说明」卡，鼠标悬停「指标」表里的指标名也能直接看到口径。
4. **盖章**：以上都就位后运行 `python3 harness.py init`。这一刻框架锁定 `prepare.py` 和整个 `data/` 目录的哈希。**盖章之后 `prepare.py` 和 `data/` 变成只读**，你只能改 `train.py`。

所以顺序是：先自由准备 → 再盖章锁定 → 然后才进入第一～七节的循环。没有准备好的数据就不要 init，init 之后再想改数据或评分器会被护栏拦下。

**一个事实，不是命令**：手动跑 `python3 prepare.py` 自测不计账、不进 git、没有 tag 血缘、不受预算管。想让一轮改动被记录和追溯，就调 `harness.py trial`——它会在评分器跑通时自动盖章，不需要你先 init。何时调、调几次，你自己判断。

**若是小参数量 LLM 微调（llm_sft），准备阶段另外注意**：
- 基座模型与适配器权重放 `artifacts/`（gitignore、不进 git），别放 `data/`——`data/` 只放训练/验证样本；基座缓存放工作区外公共目录。
- 评分时框架会把 `artifacts/` 拷进干净副本，并设 `ARTIFACTS_DIR` 指向它：train.py 从这读权重，prepare.py 从这加载模型。
- CPU 上用 LoRA + fp32（0.5B 起步）、小 batch、短序列；QLoRA 4-bit 和 fp16/bf16 需要 CUDA，CPU 上不可行。
- 评分器必须确定性：生成式任务用规则可判的指标（精确匹配/字段抽取/格式合规），**不要在 prepare.py 里调 LLM-as-judge**——不确定评分会让验真失效。需要主观判断就先把标签固化进 `data/`。

---

## 一、任务卡

- **目标**：（由 scaffold 填写，例：验证集 F1 ≥ 0.90）
- **任务类型**：（ner / text_clf / tabular_clf / tabular_reg / detect / llm_sft）
- **主指标**：（f1 / accuracy / auc / mae / rmse / r2）
- **训练数据**：`data/`（格式与文件组织由你定，init 后只读）
- **评分器**：`prepare.py`（你在准备阶段写，init 后只读）
- **预算**：最多 ___ 次试验、___ 分钟、___ 次模型调用

指标细节由 `prepare.py` 决定，不要自己另算。5 折 CV 的分数用于你自己判断；holdout 结果由框架保管，**你看不到**，收工时框架会告诉你。

---

## 二、你的自由度

你可以：

- 改 `train.py`（盖章后你唯一能改的代码文件）
- 换模型、加特征、调超参、改训练策略
- 需要补数据时，向用户说明缺什么；拿到新数据后按第零节重新准备并开新实验（`--parent` 指向当前实验）
- 尝试模型组合（需要至少两个已保留的候选）

你不能（盖章后）：改 `prepare.py`、改 `data/`、读 `.train-private/`、伪造分数、超预算继续提交。
盖章之前这些全是你的自由——第零节结束后才受限。

---

## 三、做决定时的考虑因素（不是流程）

下面这些是你拿不准时可以参考的点，**没有先后顺序，也不必都做**：

- **用户点名的模型**优先试——先看 `brief.md` 有没有指定。
- **`models.yml` 仅供参考**：从简到繁是一种思路，不是路径；TextCNN 够用就不上 BERT 这种判断由你做。
- **连续多次无提升**可以考虑换模型，也可以考虑调数据、换特征——没有"3 次就必须换"的规矩。
- **都试过还不达标**可以考虑补数据或换框架，并向用户说明缺口。
- **有多个保留候选**可以考虑组合，但不是必经阶段。

工具菜单里的东西（切数据、写评分器、训一轮、推理、盖章、收工）你随时可用、可跳、可不用自己的脚本替代。**唯一要交代的是：做了什么、为什么做**（写进 change/reason 或 decisions）。这才是这份设计真正要求你的——自主决策 + 如实记账，而不是照着某条路线走。

---

## 四、完成判据

同时满足才算完成：

1. 主指标达到目标；
2. 结果通过框架验真（分数来自评分器、评分器哈希未变、holdout 未参与你的选择）；
3. 仍在预算内。

你自己判断何时收工，但要给出证据。框架如果说"验真失败"，这一轮不算数，重来。

---

## 五、记账要求（每次都要做）

记账不是形式，它是系统的真相源——面板、恢复、事后复盘全部读它。

### 5.1 每轮追加一行 `results.tsv`

```
ts	exp_id	trial	commit	model	data_ref	cv_score	change	reason	actor
```

- `change`：这一轮具体改了什么（例：`lr 1e-3 → 5e-4`）
- `reason`：为什么这么改
- `actor`：`model`（你自己决定）/ `user`（用户要求）/ `guardrail`（护栏触发）
- **不要写 holdout 分数**，你拿不到，也不要猜

### 5.2 每次方向改变追加一行 `decisions.jsonl`

"方向改变"指：换模型、补数据、改目标、放弃某条路、开始组合、收工。一次实验里没有方向改变就不写。

```json
{
  "ts": "2026-12-18T15:30:00+08:00",
  "exp_id": "exp-007",
  "trial": 12,
  "actor": "user",
  "kind": "model_hint",
  "from": "textcnn_crf",
  "to": "bert_finetune",
  "reason": "用户原话：先试试 BERT，看能不能到 0.9",
  "caused_trial": 13
}
```

`kind` 取值：`target_change` / `model_hint` / `data_swap` / `constraint_change` / `strategy_change` / `stop`。

`actor` 必须如实填：用户说的就是 `user`，你自己判断的就是 `model`，预算耗尽或验真失败导致的是 `guardrail`。**不要把所有决定都记成 `model`**——这条路线是给别人复盘看的。

### 5.3 每次实验写一份 `experiments/<exp_id>/summary.json`

实验开始前建，结束时补全。一次实验 = 从定题到收工/放弃的一整段。

```json
{
  "id": "exp-007",
  "goal": {"metric": "f1", "target": 0.90, "direction": "higher"},
  "created_at": "2026-12-18T15:00:00+08:00",
  "ended_at": null,
  "status": "running",
  "parent": "exp-005",
  "config_snapshot": {
    "data_ref": "materials/data/clinical-notes/v3/",
    "models_yml_commit": "abc123",
    "user_model": null
  },
  "best": {"cv_score": 0.86, "commit": "7b2d9f0", "model": "textcnn_crf"},
  "conclusion": null
}
```

- `parent`：这次实验从哪次派生。`exp-006` 失败后用户换了数据重开 `exp-007`，就填 `exp-006`。没有就填 `null`。
- `status`：`running` / `succeeded` / `aborted` / `forked`
- `conclusion`：收工时写一句话——成了/没成、卡在哪、下次该试什么。

---

## 六、遇到问题

| 情况 | 怎么做 |
|---|---|
| 代码跑崩 | 自己修 `train.py`，记一轮 `actor=model, kind=strategy_change` |
| 验真失败 | 不要争辩，检查是不是碰了禁区；这一轮作废 |
| 预算快用完 | 用当前最好的结果收工，在 `conclusion` 里说明没达到目标的原因 |
| 用户中途改要求 | 写一条 `actor=user` 的决策；如果目标或数据变了，开新实验并在 `parent` 里指向当前实验 |
| 数据格式不认识 | 这正是第零节的活：自己看结构、自己写读法，骨架不提供任何格式预设 |
| 不知道下一步 | 重读第三节的"考虑因素"，自己判断下一步；工具菜单里没有顺序，在 `reason` 里写明你的依据 |

---

## 七、恢复

重新开始时，按顺序读：

1. `experiments/` 下 `status=running` 的实验 → 接着它做，不要新建；
2. 该实验的 `results.tsv` 尾部 → 看已经试过什么；
3. `decisions.jsonl` 尾部 → 看用户最近改了什么要求；
4. `brief.md` → 确认目标和约束。

**日志即状态**。不要试图从别处重建"现在做到哪了"。
