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
三种模式，不依赖 DSH 默认联网能力，**无代理也能用**：
- **数据源**：HuggingFace（`hf://<owner>/<repo>`，官方不可达时自动回退镜像 `hf-mirror.com`）；ModelScope 魔搭（`ms://<namespace>/<name>`，国内直连、支持中文搜索，也接受 `modelscope://`）；任意 http(s) 直链。数据集网页链接（`https://huggingface.co/datasets/...`、`https://hf-mirror.com/datasets/...`、`https://www.modelscope.cn/datasets/...`）可直接当 `url` 传入，工具会自动归一成 `hf://` / `ms://`。`source` 参数可选 `auto`（默认：HF 官方→镜像 + ModelScope）/ `hf` / `hf-mirror` / `modelscope`。
- **搜数据集**：`mode="search"` + `query="关键词"`（默认同时查 HuggingFace Hub 和 ModelScope，输出按 `[HF]` / `[MODELSCOPE]` 分段；`limit` 控制每源条数 1–20）。HF 搜索按仓库名子串匹配，词太多或中文整句常 0 命中——工具会自动从尾部缩短关键词重试（如 `chinese license plate recognition` → `chinese license plate`），输出会标明实际关键词；仍为 0 就换更短/更通用的词。**ModelScope 支持中文关键词**（如 `车牌识别`），结果里标 `[未公开/需登录授权，匿名不可下载]` 的匿名下不了，选没标的公开数据集。
- **看清单**：`mode="list"` + `url="hf://<owner>/<repo>[/<path>]"` 或 `ms://<namespace>/<name>[/<path>]` → 只列仓库文件与真实大小（含 LFS），一个字节都不下；`https://` 直链则 HEAD 看 Content-Length。**大仓库先 list 再决定下什么**。
- **下载**：`mode="download"` + `url` + `dest`（相对当前实验目录的路径，默认 `data/raw`）。`url` 可以是直链 http(s)，也可以是 `hf://<owner>/<repo>` / `ms://<namespace>/<name>`（整仓）或 `.../<仓库内路径>`（单个文件，如 `hf://richjjj/chinese_license_plate_rec/clpr_images.tar.gz`、`ms://isLinXu/ul-car-license-plate/images/train/xxx.jpg`；或目录前缀，如 `.../plate_labels`）。整仓可用 `include="*.tar.gz,*.txt"`（逗号分隔 glob，按仓库内相对路径匹配；`*` 会跨 `/`，所以 `images/*.jpg` 会匹配 `images/event/.../x.jpg` 这类嵌套路径）只挑需要的文件；整仓默认最多选 2000 个文件，可用 `max_files` 调大（硬上限 20000）。`extract=true` 自动解压 zip/tar.gz（单文件和仓库里的压缩包都生效；解压限额独立：最多 50000 个文件、解压后 16GB，与 `max_bytes` 无关）。`dest` 对整仓/多文件是目录；**单文件下载时 `dest` 可以直接写文件路径**（如 `dest="data/raw/clpr_images.tar.gz"`），写 `data/raw` 这类目录则落到 `data/raw/<文件名>`。
- **无代理可用 / 镜像回退**：不传 `proxy` 时，`hf://` 先试官方 `huggingface.co`，网络不可达或 429/5xx 自动切 `hf-mirror.com` 镜像（列表/下载单文件都会切，输出末尾 `endpoint=` 标明实际端点）；`ms://` 直连 `modelscope.cn`，无需代理。也可显式 `source="hf-mirror"` 强制走镜像。若确实需要代理（如企业网络只通代理），再传 `proxy="http://127.0.0.1:11888"`（按本机实际代理端口替换）；它只作用于本次下载，不改变 DSH 其他联网配置。网络层偶发 TLS 断流（`SSL: UNEXPECTED_EOF`）、读超时或 502 时工具会自动重试（单文件最多 60 次、单端点约 30 次、总时长上限 30 分钟；读流超时放宽到 60 秒），大文件用 `.part` + HTTP Range 断点续传并每 32MB 打印一次进度，HF 官方反复失败会切镜像；报"下载失败"/"下载总时长超过 30 分钟"才是真失败，且 `.part` 会保留，再次调用同一命令即可从断点续传（也可传 `proxy` 或 `source="hf-mirror"` 换链路）。`max_bytes` 默认 200MB、硬上限 16GB；对仓库下载是选中文件的总预算，超限报错会给出总大小、最大文件和**需要设置的精确 max_bytes 数值**（真实图像数据集单文件 1-3GB 很常见，直接照报错里的数值设置即可；落盘前还会检查磁盘剩余空间，空间不足会明确报错）。HTTP 416 时先用 HEAD 核实 `.part` 是否已完整（完整则直接落地），否则清掉残留重下。本机/私网地址、危险重定向与路径逃逸都会被拒绝。
- **`hf://` 只认 HuggingFace 仓库 id**（`<owner>/<repo>`），**`ms://` 只认 ModelScope 的 `<namespace>/<name>`**。Kaggle 或其他站点的数据集不要写成 `hf://Kaggle/...`——那会被拼成 `huggingface.co/datasets/Kaggle/...` 然后 404；请先找到可下载的 https 直链或 ModelScope 上的镜像仓库再传。不确定仓库 id 时先 `mode="search"` 查一下。
- 下载只负责把文件放进工作区，**不猜数据格式、不切分、不写死 pipeline**——后面自己决定怎么读、怎么切、怎么评分。

**推荐流程（别自己 curl / git clone / huggingface-cli）**

1. 不知道仓库 id → `mode="search"`（别凭记忆猜 id，`Kaggle/...`、`fnlp/...` 这类经常不存在）；中文数据集/国内网络优先看 `[MODELSCOPE]` 段，用 `ms://` 下载。
2. 先 `mode="list"` 看清单和大小，尤其是整仓超过 200MB 的大仓库（例：`hf://richjjj/chinese_license_plate_rec` 整仓 2.2GB / 33 个文件，其中 `clpr_images.tar.gz` 682MB、`clpr_lmdb/train/data.mdb` 1.0GB）。
3. 按需下载：整仓太大就 `url="<scheme>://<repo>/<文件路径>"` 或 `include="*.tar.gz,*.txt"`；单文件 >200MB 时按报错提示把 `max_bytes` 设为文件字节数（硬上限 16GB，1.3GB 的 zip 设 1400000000 即可）；压缩包加 `extract=true`；文件数 >2000 才需要动 `max_files`。
4. 无代理时不要自己 export 代理：直接调用即可（HF 自动走镜像、ModelScope 直连）；确实需要代理才传 `proxy` 参数（用户给的 `http_proxy=http://127.0.0.1:11888` 同理），不要把 `export http_proxy` 塞进 bash 里再自己跑 curl。
5. 下载后 `ls -l` / `file` 核对：几十到几百字节、内容以 `version https://git-lfs.github.com/spec/v1` 开头的是 Git LFS 指针，**不是真数据**（说明用了 git clone 且没拉 LFS，改用 `lightdl_fetch_dataset` 的 `hf://`/`ms://` 直链即可拿到真文件）。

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

1. 每轮 `lightdl_trial` 由 `harness.py` 向 `prepare.py` 注入：`LIGHTDL_SWAN_DIR`（实验目录下的持久 `swanlog/`）、`LIGHTDL_SWAN_RUN`（`t1` / `t2`…）、`LIGHTDL_SWAN_PROJECT`（实验名）、`LIGHTDL_SWAN_META`（JSON，含 `model`/`dataset`/`goal`/`trial`/`change`/`reason`）。**每轮 trial 是一个独立 run（`t1`/`t2`/…）**。
2. `prepare.py` 模板里的 `metric_logger()` 检测到 `LIGHTDL_SWAN_DIR` 后，用 `swanlab.init(mode="local", log_dir=d, project=..., name=..., config=..., tags=..., description=..., group=...)` 初始化，把 `LIGHTDL_SWAN_META` 填进 config/tags/description/group，逐折 `swanlab.log({"cv/fold_f1": ...}, step=fold)`，结尾 `swanlab.finish()`。本地会生成 `swanlog/runs.swanlab`（SQLite 索引）、`files/config.yaml` 和 `swanlog/run-xxx/*.swanlab`。

**SwanLab 离线能力清单（`mode="local"` 全支持，不联网、不登录，尽量用足）**

| 能力 | 用法（同一 run 内、log 之前） | 看板效果 |
|---|---|---|
| 模型/数据集配置、超参数 | `swanlab.init(..., config={"model":..., "dataset":..., "epochs":..., "lr":...})`；模板已自动填 `LIGHTDL_SWAN_META`，`metric_logger(extra_config={...})` 可补超参；训练中也可用 `swanlab.config["key"]=...` 更新 | 「表格」「详情」里按 config 对比各轮，找哪次改动带来提升 |
| 实验标签 / 描述 / 分组 | `swanlab.init(..., tags=[...], description=..., group=exp_id)`；模板已自动填 | 标签栏筛选、分组对比（标签可放 HF/ModelScope/Git/arxiv 链接或 `apple`/`nvidia` 算力标记） |
| 指标分组 | 指标名用 `train/loss`、`valid/acc`、`cv/f1` 前缀（`define_metric("val/*", section_name="Validation")` 可自定义组名） | 图表按组归档，不堆在一起 |
| 自定义 X 轴 / 隐藏调试图 | `swanlab.define_metric("train/loss", x_axis="train/epoch")`、`define_metric("debug/*", hidden=True)`；须在首次 log 前调用（SDK ≥0.10.0） | 按 epoch 看曲线、折叠无关图表 |
| 数据与预测结果（图片/表格类） | `swanlab.log({"samples/predictions": swanlab.Image(pil_img, caption=...)}, step=epoch)`；在线示例里的 `train_batch2` 就是这种图卡。把固定样本的原图拼成网格，在每格下方用 `PIL.ImageDraw` 画 `GT:` / `PRED:`（对=绿、错=红），这样同一张图同时展示输入数据和预测结果 | 图表区出现带 step 滑块的图片卡，拖动滑块看同一批样本随 epoch 变准；离线 swanboard 0.1.10-beta2 的 `text` 图卡虽有容器但内容不渲染，**文字结论要画进图片里**，别只依赖 `swanlab.Text` |
| 媒体与分布 | 对象式 `swanlab.Image` / `Text` / `Histogram` / `ECharts`（含 `confusion_matrix`/`pr_curve`/`roc_curve`），或便捷函数 `swanlab.log_image(key=..., data=..., caption=..., step=...)` / `log_text` / `log_histogram` / `log_audio` / `log_echarts` / `log_video`（都接受 `caption`、`step`）。`Image` 可吃 PIL Image、numpy、torch Tensor、matplotlib Figure 或文件路径；`Histogram` 可吃列表 / numpy / Tensor | 图表卡片展示样例预测、混淆矩阵、权重分布；`Image` 离线实测可用，`Text` 离线前端不渲染，其余先小样本验证 |
| 运行时读写 config | `run = swanlab.init(..., config={...})` 后，`run.config.lr` / `run.config["lr"]` 可读，也可 `run.config["new_key"]=...` 更新 | 超参在 run 内可追溯，避免和训练代码里散落的常量对不上 |
| 异步指标 `async_log` | `fut = swanlab.async_log(heavy_metric_fn, x=..., step=epoch)`（默认 `mode="threading"`，另有 `spawn`/`fork`/`asyncio`）；`swanlab.finish()` 会等待所有未完成的异步任务 | 耗时的评估/统计放后台算，算完自动 log，不阻塞训练循环 |
| 结束状态与失败上报 | `swanlab.finish(state="success")`（默认）/ `finish(state="crashed", error="OOM")` / `finish(state="aborted")`。程序退出时 SwanLab 会自动补 `finish()`，但显式调用更可控 | 「详情/表格」里能区分成功与崩溃 run，附错误信息便于复盘 |
| 自动记录 | 无需代码：stdout/stderr、硬件(CPU/内存/Apple Silicon)、Python 环境与依赖、Git 分支/提交、运行耗时 | 「日志」「环境」tab，便于复现 |
| 指标口径说明 | 在实验目录写 `metrics.json`：`{"指标键": "这个指标怎么算的", ..., "_note": "补充说明"}`；`lightdl_dashboard` 会自动把它注入离线看板 | 概览「指标」卡下面多出一张「指标说明」卡，且「指标」表里鼠标悬停指标名可直接看口径 |

以上均在 `swanlab 0.10.7` + `mode="local"` 实测可用。**云端/联网功能不要用**：`swanlab login`、`swanlab sync`、`swanlab api`（需云端登录）、`resume`+`id`（本地模式实测会另起一个新 run，不会续写原 run）、`reinit=True`（会结束当前 run 再开新 run，不能替代下方「幂等 init」复用同一 run）、通知插件、多人协作——本链路全程离线本地，用 `lightdl_dashboard` 开看板即可。
3. **想画出曲线，必须在同一个 run 内多次 `swanlab.log(..., step=...)`；只在训练+验证全部结束后 `swanlab.log()` 一次，每个 run 就只有 1 个点，折线图画不出线**。不同 run 的同名指标不会被 SwanLab 自动连成一条线。所以：
   - **训练曲线（loss / 准确率随 epoch 变化）**：`swanlab.init(...)` 要在**训练开始前**调用，然后在 `train.py` 的训练循环里逐 epoch `swanlab.log({"train/loss": ..., "valid/exact_acc": ...}, step=epoch)`，最后 `swanlab.finish()`。`LIGHTDL_SWAN_*` 注入到 `prepare.py` 子进程，`prepare.py` 调 `train.train_model()` 时这些变量同样可见，train.py 可直接读。**准确率也要进曲线**：`train.py` 里逐 epoch 在验证集上算一次 acc 再 `log`（比如 `valid/exact_acc`），否则只有最终 `prepare.py` 在训练+验证结束后 log 的那一个 acc 点、画不出线。
   - **幂等 init（已盖章实验的 prepare.py 不能再改时）**：锁定的 `prepare.py` 若在 `train_model()` 之后自己又调一次 `swanlab.init()`，会报 `requires an inactive Run`。在 `train.py` 首次 init 前把 `swanlab.init` 包成幂等即可——`if swanlab.has_run(): return swanlab.get_run()`，这样 `prepare.py` 的二次 init 复用同一个 run，逐 epoch 曲线与最终验证指标写进同一条记录。
   - **多轮 trial 的分数演进**：模板默认 5 折 CV 就是 5 个点；若改成「训练一次 + 验证集评估」，记得至少在评分循环里按步多次 log，或补 log 历史 trial 分数，否则每轮只有一个总分点。
   - `lightdl_dashboard` 启动时会检测「每个 run 都只有 1 个点」并打印中文诊断与修复代码，看到该提示就按上面的方式补打点、再跑一轮 `lightdl_trial`。
4. `swanlab watch` 的 Web 看板**读的是 `swanlog/runs.swanlab`**，不是单个 `run-xxx/*.swanlab` 离线文件。所以只有走标准 `lightdl_trial` 链路才能生成看板需要的数据；自己改写 `prepare.py` 手写 SwanLab 采集、或直接 `python3 prepare.py` 跑评分，都可能只留下残缺日志，面板打不开。
5. 采集本身是可选的：不注入 `LIGHTDL_SWAN_DIR` 时 `prepare.py` 静默跳过，不影响打分；但要看曲线就必须走 `lightdl_trial`。

**怎么打开面板**

- 至少跑完一轮 `lightdl_trial` 后，调 `lightdl_dashboard`，参数 `cwd` 填**相对 session 工作区**的实验目录（例如 `experiments/exp-001`），不要传绝对路径；可选 `port` 默认 5092。
- 工具会起/复用 `swanlab watch` 并打印 `PANEL_URL=http://127.0.0.1:5092/`。把该链接贴进回复，DSH 默认在右侧边栏「浏览器」tab 内嵌打开，即训练曲线看板。反复调用是幂等的，不会重复起服务。用户也可以随时点击 DSH **左侧栏固定的「SwanLab」入口**，在中栏直接查看同一个看板（未运行时在页面里一键启动）。
- 依赖已随插件的 uv venv 装好（`swanlab[dashboard]` 含 `swanboard`），不需要自己 `pip install`，也不要用系统 Python 的 swanlab 去启动 watch。

**报错对照表**

| 报错 | 含义与处理 |
|---|---|
| `subdir ... escapes the session workspace` | 传了绝对路径或 `../` 越过 session 工作区。把 `cwd` 改成相对工作区的路径（报错里会给出工作区绝对路径） |
| `experiment directory does not exist` | 相对路径拼错，或实验建在了工作区之外。先核对路径，必要时用 `lightdl_setup_experiment` 在工作区内建实验 |
| `Please install the swanboard package` | 用了不带看板后端的解释器。用插件 venv（在插件目录执行 `uv sync` 可复原），不要混用系统 Python |
| `找不到 swanlog/runs.swanlab` | 日志不是标准 `lightdl_trial` 链路写的。恢复标准 `prepare.py` 模板，用 `lightdl_trial` 至少跑一轮再开面板 |
| 面板里「每个 run 只有一个点」 | 每个 trial 是独立 run，run 内只 log 了一次总分。把 `swanlab.init` 挪到训练开始前、在训练循环里逐 epoch `swanlab.log(..., step=epoch)`（或评分循环里多次 log），再跑一轮 `lightdl_trial`；详见上文第 3 条。**已盖章实验的 `prepare.py` 被哈希锁定、不能改，改插件模板也不影响它**——只能改 `train.py`（新实验才套用新模板） |
| 面板里「所有 run 都没有实验配置」 | 旧模板 `swanlab.init()` 没传 `config`，`config.yaml` 是空 `{}`。新实验自动套用带 `config/tags/description` 的新模板；已盖章旧实验在 `train.py` 的 `swanlab.init(...)` 里补 `config={'model':..., 'dataset':..., 'epochs':..., 'lr':...}`（`LIGHTDL_SWAN_META` 可 `json.loads` 读） |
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
| `lightdl_*` 报 `沙箱后端在本机不可用`（SANDBOX_UNAVAILABLE） | 不是参数/脚本问题，原样重试不会成功。请用户把会话权限切到 `danger-full-access`（会话里输入 `/permission danger-full-access`），切完重试同一个 `lightdl_*` 调用；切换前不要改用 bash / cua 手写下载或训练脚本绕过 lightdl |
| `lightdl_*` 报 `执行失败（exit=N）` | 脚本真实失败，按返回的 stdout/stderr 修参数或环境后重试，不要用 bash 手写等价脚本绕过 |
| 用户改要求 | 写 `actor=user` 的决策；目标或数据变了开新实验 |
| 不知道下一步 | 重读 `program.md` 的建议，自己判断——工具菜单里没有顺序 |
