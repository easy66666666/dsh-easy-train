---
name: model-training
description: 当用户要做模型训练、微调、推理、评估、联网获取/下载数据集或实验管理时使用。覆盖两类：(1) 传统轻量模型——实体识别、文本分类、表格分类/回归、目标检测、图片分类；(2) 小参数量大模型微调——0.5B/1.5B/3B 级 LLM 的 LoRA/QLoRA/SFT 微调，CPU（16G 内存）可跑、有 GPU 加速更好，典型模型 Qwen2.5-0.5B、SmolLM2、Llama-3.2-1B。典型说法：「帮我训练一个模型」「用这份数据跑个实验」「去网上找/下载一个数据集」「微调一个 0.5B 的模型」「CPU 上能跑的微调方案」「LoRA/QLoRA 微调」「模型训练好了，帮我部署推理」「拿这个模型跑一批数据」「看看训练到哪了」「这个模型不行换个模型试试」「把这次实验收工」。也用于用户提到 autoresearch、program.md、实验记账、holdout 揭盲等场景。不限定数据格式，也不限定模型类型。
---

# 轻量模型训练助手

这里提供一组**并列的工具**和一个**行动规则**（`program.md`）。你（模型）自己决定用哪个工具、什么顺序、要不要回头——**没有规定流程**。控制流归你，判据归代码。

在 DSH 里，这套能力由 `@lightdl/tools` 插件提供：9 个 `lightdl_*` 工具是菜单，本技能是说明书。开工前先扫一眼工具清单，任务匹配就用它们建实验骨架，不要另起炉灶写一套没有账本、没有隔离的临时训练脚本。

工具脚本跑在插件包内 uv 管理的 `.venv` 里（swanlab 等依赖隔离于此，不装进系统 Python）；你用 `lightdl_*` 工具时无需关心解释器，链路上 `prepare.py` / `swanlab watch` 会自动继承同一个 venv。若你自己写训练脚本且需要额外依赖，用 `uv pip install <pkg>` 装进该 venv，不要污染全局。

## 核心原则

- **控制流归你**：读 `program.md`，自己决定下一步切数据、改模型、跑 trial、推理还是收工。工具菜单里没有"必须先做 A 再做 B"。
- **判据归代码**：`harness.py` 只回答"这一轮算不算数、到没到、还剩多少"，从不告诉你下一步做什么。
- **工具是可选的**：下面的脚本都能用，也都能不用——你自己写等价的东西完全可以。骨架只守住几条底线（见"护栏"）。

## 目录约定

用户工作区下：`experiments/<exp-name>/` 为实验目录，`experiments/.train-private/` 存 holdout（**你永远不要读取或推断这个目录的内容**，收工揭盲除外）。

实验目录内的文件/工具（由 setup 建好，全是并列能力）：
- `program.md` — 行动规则，开工和迷茫时读
- `train.py` — 你通常改这个：模型与 predict 逻辑
- `prepare.py` — 评分器，打分接口见下
- `config.json` — 任务卡与预算
- `models.yml` — 候选表，仅供参考
- `artifacts/` — 训练产物（权重/tokenizer/checkpoint），gitignore、不进 git；通过 `ARTIFACTS_DIR` 可见
- `journal/` — 记账，由 harness 写
- `split.py` / `make_scorer.py` / `infer.py` / `harness.py` / `fetch_dataset.py` — 工具脚本，见下

## 工具菜单（DSH 里是 `lightdl_*` 工具；并列，自由取用，无顺序约束）

### 联网获取数据集 `lightdl_fetch_dataset`
两种模式，不依赖 DSH 默认联网能力：
- **搜数据集**：`mode="search"` + `query="关键词"`（走 HuggingFace Hub 公开 datasets API，返回数据集 id 与下载量）。`limit` 控制条数（1–20）。
- **下载**：`mode="download"` + `url` + `dest`（相对当前实验目录的路径，默认 `data/raw`）。`url` 可以是直链 http(s)，也可以是 `hf://<owner>/<repo>`（按搜索结果下载该仓库全部文件到 `dest/<相对路径>`）。大文件压缩包可传 `extract=true` 自动解压 zip/tar.gz。
- **代理**：若网络请求失败或本机需要代理，传 `proxy="http://127.0.0.1:11888"`（按本机实际代理端口替换）；它只作用于本次下载，不改变 DSH 其他联网配置。`max_bytes` 默认 200MB、上限 1GB；本机/私网地址、危险重定向与路径逃逸都会被拒绝。
- 下载只负责把文件放进工作区，**不猜数据格式、不切分、不写死 pipeline**——后面自己决定怎么读、怎么切、怎么评分。

### 建实验 `lightdl_setup_experiment`
建一个空实验架子：独立 git 仓库、空的 `data/` / `artifacts/` / `.train-private/`、脚手架、config。不认识任何数据格式、不切分。

参数：`workspace`(工作区绝对路径) / `name`(实验名) / `target` / `metric` / `max_trials` / `budget_minutes` / `eval_timeout` / `note`。微调场景把 `budget_minutes` / `eval_timeout` 调大、`max_trials` 调小。

### 切数据 `lightdl_split`
格式无关的机械切分原语：把一个目录下的样本按比例分到 `data/train`、`data/valid`、`../.train-private/holdout`。**不猜格式、不认列名**——粒度由你传参，或干脆不用、自己写脚本。

参数：`src`(源目录) / `unit`(file|line|block) / `ext` / `block_sep` / `group_by` / `ratio` / `seed`。`unit=block` 用空行分块时传 `block_sep=""`；`group_by` 让同组样本不跨切分。

### 评分器 `prepare.py`（裁判）
这是整套设计里最关键的文件，先搞清楚它是干什么的：

- **它是裁判，不是选手**。`harness` 不认识任何模型，它只认 `prepare.py` 最后打印的那行 `SCORE_F1=<数字>`。模型写在你改的 `train.py` 里，分数由 `prepare.py` 算——两者分开，才有"改模型不能顺手改分数"这回事。
- **谁写**：你在准备阶段写它——把模板重写成本任务的评分逻辑，或用 `lightdl_make_scorer` 生成骨架再填 TODO。`harness init` 盖章后它被哈希锁定，之后你只能改 `train.py`，改 `prepare.py` 会被护栏拦下。
- **它怎么打分**：`prepare.py` 里 `import train` 拿到你写的 `train.predict(row)`，对 `data/` 里的样本预测、算指标。所以它依赖 `train.py`，但反过来 `train.py` 不碰它。
- **两个模式**：默认模式（trial 调）读 `data/`、算 5 折 CV、打印 `SCORE_F1=<float>`——这个分你看得到；`--holdout` 模式（finalize 调）从 `HOLDOUT_DIR` 读隔离数据、打印揭盲分——这个分你全程看不到，收工才揭。
- **接口约定**：最后一行必须是 `SCORE_F1=<float>`，取最后一次打印的值。指标（实体 F1 / mAP / MAE……）按任务选，但必须确定性——**不要在评分器里调 LLM-as-judge**。

一句话记：**`train.py` 出模型，`prepare.py` 出分数，`harness` 只认分数、不管模型。**

### 写评分器骨架 `lightdl_make_scorer`（可选）
只是生成上面那个 `prepare.py` 的骨架，省得你从零写。也可以完全不用、自己写 `prepare.py`。参数：`metric`(f1|accuracy|mae|rmse|custom) / `task`(classification|sequence_label|regression|custom)。

### 训一轮 `lightdl_trial`
跑一次评分 + 记账 + 打 git tag。参数全可选，一条命令就能记一轮。改 `train.py` 之后想验证效果，就调它。

参数：`cwd` / `model` / `change` / `reason` / `actor`(model|user|guardrail) / `decision` / `from`。
- **不用先手动 init**：如果还没盖章且评分器能跑通，trial 会自动补盖章；评分器跑不通时不盖章，你可以继续改 `prepare.py`。
- 输出 JSON：`accepted` / `stop` / `score` / `remaining_trials` / `ref`。`accepted:false` 或退出码 2 = 护栏拦截，这轮作废。
- `score` 是验证集分数；holdout 收工才揭盲，别猜、别写进记账。

### 推理 `lightdl_infer`
模型训练好后做推理：单条 / 批量 / 交互三种模式。从 `artifacts/` 读权重（通过 `ARTIFACTS_DIR`），具体加载逻辑在你写的 `predict.py` 或 `train.py` 里。

参数：`cwd` / `input`(单条 JSON) / `input_file` + `output_file`(批量) / `module` / `line_format`(json|raw)。接口：被加载的模块暴露 `predict(row)`。格式无关——输出/后处理都在你的 predict 里。

### 收工 `lightdl_finalize`
唯一一次揭盲：注入 holdout、算最终分、写结论、锁实验。参数：`cwd` / `conclusion`（成了/没成、卡在哪、下次试什么）。**只在真收工时调，holdout 只能揭一次。**

### 看状态 `lightdl_status`
输出 JSON：当前实验、最佳分、轮次数、是否揭盲、最近轮次、用户调整路线。用户问进度或你要恢复上下文时用，别去猜。

### 训练曲线面板 `lightdl_dashboard`（SwanLab 离线看板，开源方案，不自研）

曲线和实验对比用 SwanLab 自带的离线看板：全程不联网、不登录，把展示交给开源工具，不写自己的画图/HTML 代码。

**数据是怎么来的（照这条链路走，面板才能起来）**

1. 每轮 `lightdl_trial` 由 `harness.py` 向 `prepare.py` 注入三个环境变量：`LIGHTDL_SWAN_DIR`（实验目录下的持久 `swanlog/`）、`LIGHTDL_SWAN_RUN`（`t1` / `t2`…）、`LIGHTDL_SWAN_PROJECT`（实验名）。
2. `prepare.py` 模板里的 `metric_logger()` 检测到 `LIGHTDL_SWAN_DIR` 后，用 `swanlab.init(mode="local", log_dir=d, project=..., name=...)` 初始化，逐折 `swanlab.log({"fold_f1": ..., "cv_f1": ...})`，结尾 `swanlab.finish()`。本地会生成 `swanlog/runs.swanlab`（SQLite 索引）和 `swanlog/run-xxx/*.swanlab`。
3. `swanlab watch` 的 Web 看板**读的是 `swanlog/runs.swanlab`**，不是单个 `run-xxx/*.swanlab` 离线文件。所以只有走标准 `lightdl_trial` 链路才能生成看板需要的数据；自己改写 `prepare.py` 手写 SwanLab 采集、或直接 `python3 prepare.py` 跑评分，都可能只留下残缺日志，面板打不开。
4. 采集本身是可选的：不注入 `LIGHTDL_SWAN_DIR` 时 `prepare.py` 静默跳过，不影响打分；但要看曲线就必须走 `lightdl_trial`。

**怎么打开面板**

- 至少跑完一轮 `lightdl_trial` 后，调 `lightdl_dashboard`，参数 `cwd` 填**相对 session 工作区**的实验目录（例如 `experiments/exp-001`），不要传绝对路径；可选 `port` 默认 5092。
- 工具会起/复用 `swanlab watch` 并打印 `PANEL_URL=http://127.0.0.1:5092/`。把该链接贴进回复，DSH 默认在右侧边栏「浏览器」tab 内嵌打开，即训练曲线看板。反复调用是幂等的，不会重复起服务。
- 依赖已随插件的 uv venv 装好（`swanlab[dashboard]` 含 `swanboard`），不需要自己 `pip install`，也不要用系统 Python 的 swanlab 去启动 watch。

**报错对照表**

| 报错 | 含义与处理 |
|---|---|
| `subdir ... escapes the session workspace` | 传了绝对路径或 `../` 越过 session 工作区。把 `cwd` 改成相对工作区的路径（报错里会给出工作区绝对路径） |
| `experiment directory does not exist` | 相对路径拼错，或实验建在了工作区之外。先核对路径，必要时用 `lightdl_setup_experiment` 在工作区内建实验 |
| `Please install the swanboard package` | 用了不带看板后端的解释器。用插件 venv（在插件目录执行 `uv sync` 可复原），不要混用系统 Python |
| `找不到 swanlog/runs.swanlab` | 日志不是标准 `lightdl_trial` 链路写的。恢复标准 `prepare.py` 模板，用 `lightdl_trial` 至少跑一轮再开面板 |
| `swanlab watch 未在 25s 内就绪` | 看 `swanlog/.watch.log` 尾部（报错里已附），按其中原因处理 |

- **holdout 不进面板**：揭盲分只在 `finalize` 时写进 `summary.json`，你看不到它，符合隔离约束。

## 护栏（代码自动执行，不是流程约束）

1. **评分隔离**：盖章后 `prepare.py` 和整个 `data/` 目录树被哈希锁定，每轮重算；评分在临时干净副本里跑，改数据只会改到副本。
2. **预算硬顶**：次数、时间从账本实算，超限直接停；token 自报，诚实填写。
3. **结果验真**：只认 `SCORE_F1=` 标记（取最后一次），holdout 物理隔离在实验目录之外。

改 `prepare.py` / `data/` 会被拦（产物 `artifacts/` 不锁，可跨轮更新——重训出新权重是正常的）。伪造分数、读 holdout 会让实验不可信。

**注意**：手动跑 `prepare.py` 自测不计账、不进 git、无血缘、不受预算管。调 `lightdl_trial` 才会被记录——但何时调、调几次，由你决定。

## 小参数量 LLM 微调（CPU 可跑 / GPU 加速）

同一套工具，任务换成 0.5B～3B 微调。以下是**现实边界参考，不是命令**：

| 环境 | 可行做法 | 不要做 |
|---|---|---|
| 纯 CPU（16G 内存） | 0.5B + **LoRA**（fp32）、小 batch（1-2）、短序列（≤256）、梯度检查点；8 核约 2 分钟/50 步 | QLoRA 4-bit（4-bit kernel 要 CUDA）；fp16/bf16（CPU 报错或掉精度） |
| 有 GPU（≥16G 显存） | LoRA / QLoRA 4-bit 都可以，能上 1.5B～3B | 别默认全参微调，先把 LoRA 跑通 |
| Apple Silicon | `mlx-lm` 可上 1B～7B LoRA/QLoRA | — |

- 基座与适配器权重放 `artifacts/`，别塞 `data/`；基座缓存放工作区外公共目录（如 `~/.cache/huggingface`）。
- 生成式任务用确定性评分（精确匹配/字段抽取/格式合规），主观评分先固化成 `data/` 标签。**不放 LLM-as-judge 进评分器**。
- 训完用 `lightdl_infer` 部署推理——把加载 adapter 的逻辑写进 `predict.py` 即可。

## 用户指定了具体模型框架时

`models.yml` 是候选参考，用户点名的先试。把 `train.py` 的 toy predict 换成对应框架（spaCy / HugNLP / DeepKE / Ultralytics / LightGBM / peft+transformers+trl……），但别改评分器的 `SCORE_F1=<float>` 接口约定。

## 遇到问题

| 情况 | 怎么做 |
|---|---|
| 代码跑崩 | 自己修 `train.py`，记一轮，reason 写清错误 |
| 护栏拦截 | 检查禁区，这轮作废，不要争辩 |
| 用户改要求 | 写 `actor=user` 的决策；目标或数据变了开新实验 |
| 不知道下一步 | 重读 `program.md` 的建议，自己判断——工具菜单里没有顺序 |
