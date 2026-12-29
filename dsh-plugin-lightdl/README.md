# LightDL DSH 插件

把 LightDL 训练助手封装成 DSH bundle：**9 个 `lightdl_*` 工具（菜单）+ 1 个 `model-training` Skill（说明书）+ 1 段常驻引导**。模型在 DSH 会话里自己决定用哪个工具、什么顺序——**无编排、无状态机**，控制流归模型。

工具让模型"能动手"，Skill 让模型"知道这类任务有这套骨架、该用这些工具"。两者随同一个 bundle 分发，装着插件就自带说明书，不依赖外部 WorkBuddy 技能。

## 状态

- 已验证：作为**正规 bundle** 装进 `web` profile，纯 profile（不带 `--patch`）启动即加载成功（终端打印 `[dsh-easy-train] plugin loaded; ...; skill=model-training; python=<包目录>/.venv/bin/python`），Web UI 正常起在 `http://127.0.0.1:3080`。`--dump-config` 里本插件作为独立层 `# == @lightdl/tools` 出现。
- 已验证 Skill：走标准 `ctx.skills.registerProvider`（`source:'bundled'`、`rank=BUNDLED_SKILL_RANK`、`resourceBase`、`locator`），frontmatter 用公共 `yaml` 库解析（与官方 `dsh-skill-office` 同款）；`skill` 工具加载时返回内容带 `Base directory: <包目录>/assets/model-training`。引导段 `dsh-easy-train:bootstrap`（order 121）随 system prompt 装配。
- 已验证端到端（local provider）：agent 先 `skill(model-training)` 再 `lightdl_setup_experiment`，一次成功建出骨架；`lightdl_trial` 完整跑通（评分/记账/git tag/swanlog）。修复过一次 `readFrom(0).text` 的输出 schema bug。
- 已验证总线合规（2026-12-22）：所有跨插件交互走 cordis 总线，无硬编码路径；cwd 经 `ctx.workingDirectory.ensure(agent)` 取、相对 `subdir` 做 containment 校验、argv 经 `ctx.sandbox.confine` 收归写面，与 account 的 `terminal-fenced` 同源。端到端确认实验产物落在 session 工作区、插件包无残留。
- UI 可见：插件管理器列出的是 profile dependencies 里带 `dsh.bundle.patch` 的 bundle；`@lightdl/tools` 已同时进入 `dependencies` 和 `dsh.profile.bundles`，因此会出现在「插件」页，可启用/禁用。
- 产物隔离已验证：所有脚本的 `ROOT` 基于 `cwd`（实验目录）而非 `__file__`（插件包），临时评分副本也建在实验目录内——产物全部落在用户工作区，插件包 `scripts/` 与系统 `/tmp` 无残留。

## 文件

- `src/index.ts` — 插件主体：导出 `apply(ctx)`、`inject=['tools','subprocess','skills','systemPrompt','workingDirectory','sandboxPolicy','sandbox','fs']`、9 个 `defineTool` 工具；激活时 `ctx.skills.registerProvider()` 注册配套 Skill、`ctx.systemPrompt.section()` 注入引导段。跨插件能力全部复用总线服务，不自己造轮子。
- `assets/model-training/SKILL.md` — 配套 Skill 正文（标准 `assets/<name>/SKILL.md` 位置）：工具菜单说明、实验骨架、三道护栏、目录约定、微调现实边界。frontmatter 的 `description` 是唯一真相源。与 WorkBuddy 技能 `~/.workbuddy/skills/model-training/SKILL.md` 同源（DSH 版把命令示例换成 `lightdl_*` 工具参数）。
- `assets/swanboard-theme/` — 离线看板浅色主题覆盖层（`lightdl-theme.css` 对齐在线 swanlab.cn 的中性浅色配色；`lightdl-overview.js` 把概览「摘要」改名为「指标」并补「指标说明」卡），由 `scripts/swanboard_theme.py` 幂等注入 venv 内的 `swanboard/template/`。
- `package.json` — bundle 清单：包名 `@lightdl/tools`，`dsh.bundle.patch` 指向下面的 patch。
- `cordis.patch.yml` — bundle patch：以包名 `@lightdl/tools` 声明 row（不写绝对路径，默认用 schema 默认值），并启用 DSH 内置「浏览器」右侧栏 tab。
- `scripts/` — 插件自带的 Python 工具脚本（`harness.py`、`prepare.py`、`split.py`、`make_scorer.py`、`infer.py`、`dashboard.py`、`swanboard_theme.py`、`fetch_dataset.py` 等），默认 `scriptsDir` 按模块自身位置解析到 `<包目录>/scripts`，不需要任何绝对路径。所有脚本的 `ROOT = Path.cwd()`（实验目录），产物不写插件包。
- `pyproject.toml` + `uv.lock` — Python 运行时依赖声明与锁文件（仅 `swanlab[dashboard]` 及其传递依赖，含看板后端 `swanboard`），由 uv 管理、装进包内 `.venv`，不污染系统 Python。
- `.gitignore` — 排除 `.venv/` 与 `__pycache__/`（本地运行时产物，不随包分发）。
- `node_modules` — 本地开发时指向 DSH runtime 的 node_modules 的符号链接（让 ESM 能解析 `@deepseek-ai/*`），不进 git。

## 运行环境

DSH CLI 要求 Node ≥24.22.3 和 pnpm（`dsh plugin` 会转发给 pnpm）。下文用环境变量指代路径，按本机实际填写：

```bash
export DSH_RUNTIME=~/.dsh-runtime          # 放了 node/dsh CLI 的目录（dsh 与 pnpm 在其 node_modules/.bin）
export DSH_HOME=$DSH_RUNTIME/dsh-home      # 独立 DSH 配置目录（可选，默认 ~/.dsh）
export PATH="$DSH_RUNTIME/node_modules/.bin:$PATH"
```

## Python 运行时（uv 隔离，不污染系统）

工具脚本跑在包内 `.venv`，由 uv 管理：

```bash
cd dsh-plugin-lightdl
uv sync                 # 按 uv.lock 建 .venv 并装依赖（swanlab + numpy/pillow/torch/torchvision），只此一次
```

- 解释器解析顺序：`config.python` 非空时优先 → 已有 `<包目录>/.venv/bin/python`（Windows `Scripts/python.exe`）直接复用 → 首次调用工具时自动执行一次 `uv sync --frozen --project <包目录>` 建 `.venv`（不阻塞插件启动，失败可重试；找不到 `uv` 或同步失败会给明确报错，**不会静默回退到缺依赖的系统 `python3`**）。
- 可用 `cordis.patch.yml` 的 `config.python` 显式覆盖解释器路径。
- `harness.py` / `dashboard.py` 内部用 `sys.executable` 起子进程，`prepare.py` / `swanlab watch` 自动继承同一个 venv。
- **产物隔离**：所有脚本以 `cwd`（实验目录）为根，不写插件包；临时评分副本建在实验目录内、用完即删。你写的训练脚本若需额外依赖，用 `uv pip install <pkg> --python .venv/bin/python` 装进 venv，不要装全局；若 PATH 里找不到 `uv`，它通常在 `~/.local/bin/uv`（或 `~/.cargo/bin/uv`）。

## 安装（一次性，已完成）

bundle 通过 `dsh plugin add` 装进 web profile，会同时写入 `dependencies` 和 `dsh.profile.bundles`：

```bash
dsh plugin --profile web add ./dsh-plugin-lightdl        # 本地目录
# 卸载：dsh plugin --profile web remove @lightdl/tools
```

（`dsh plugin` 转发参数给 pnpm；`./dsh-plugin-lightdl` 可换成任意本机路径。）改了 `src/index.ts` 或 `cordis.patch.yml` 后因为 pnpm 用的是 link 协议（符号链接），无需重装，重启 web 即可。

## 启动（纯 profile，无需 --patch）

```bash
dsh web --no-open
```

终端会打印带 token 的地址（如 `http://127.0.0.1:3080/?token=xxx`），**必须带 token 访问**，否则 401。设置里填 DeepSeek API key，选工作区，即可在会话里让模型调用 `lightdl_*` 工具。插件页（左侧「插件」）能看到 `@lightdl/tools`。

## 工具菜单（9 个，与 Python 脚本一一对应）

| 工具 | Python 脚本 | 作用 |
|---|---|---|
| `lightdl_fetch_dataset` | fetch_dataset.py | 联网搜索/列清单/下载数据集（HuggingFace `hf://` 自动回退 hf-mirror、ModelScope `ms://`、直链，`include` 过滤，可选单次 proxy、解压；无代理可用） |
| `lightdl_setup_experiment` | setup_experiment.py | 建空实验骨架（git 仓库 + 空 data/ + 脚手架） |
| `lightdl_split` | split.py | 格式无关的机械切分（可选） |
| `lightdl_make_scorer` | make_scorer.py | 生成 prepare.py 骨架（可选） |
| `lightdl_trial` | harness.py trial | 跑一轮评分 + 记账 + git tag |
| `lightdl_status` | harness.py status | 查进度 JSON |
| `lightdl_finalize` | harness.py finalize | 唯一一次 holdout 揭盲 |
| `lightdl_infer` | infer.py | 训练后推理（单条/批量/交互） |
| `lightdl_dashboard` | dashboard.py | 起/复用 SwanLab 离线看板，返回可在 DSH 内嵌打开的 URL |

Python 脚本是单一真相源（随包放在 `scripts/`，也在 WorkBuddy 技能 `~/.workbuddy/skills/model-training/scripts/` 有一份），本插件只做"注册 + 转发参数 + 回传输出"。

### 数据集联网获取（不依赖 DSH 默认联网）

DSH 官方 `web_fetch` 只抓网页文本、拒绝二进制/压缩包，且部署代理不可用时抓不到数据；`lightdl_fetch_dataset` 独立提供「搜索 + 清单 + 下载」：

- 数据源：HuggingFace（`hf://<owner>/<repo>`，官方不可达自动回退镜像 `hf-mirror.com`）、ModelScope 魔搭（`ms://<namespace>/<name>`，国内直连、支持中文搜索，也接受 `modelscope://`）、任意 http(s) 直链；数据集网页链接（huggingface.co / hf-mirror.com / modelscope.cn 的 `/datasets/...`）可直接传入并自动归一。`source` 可选 `auto`（默认）/ `hf` / `hf-mirror` / `modelscope`。
- 搜索：`mode="search"`, `query="sentiment analysis"` → 默认同时查 HuggingFace Hub 与 ModelScope，输出按 `[HF]` / `[MODELSCOPE]` 分段，返回 `hf://` / `ms://` 数据集 id；ModelScope 支持中文关键词，未公开数据集会标注 `[未公开/需登录授权，匿名不可下载]`。
- 清单：`mode="list"`, `url="hf://<owner>/<repo>[/<path>]"` 或 `url="ms://<namespace>/<name>[/<path>]"` → 只列文件与真实大小（含 LFS），不下任何字节；`https://` 直链则用 HEAD 看 Content-Length。
- 下载：`mode="download"`, `url="<直链>"` 或 `url="hf://<owner>/<repo>[/<path>]"` / `url="ms://<namespace>/<name>[/<path>]"`, `dest="data/raw"`（相对实验目录，经 `fs.resolve/contains` 收归）→ 落盘到当前会话工作区。支持整仓、单文件（`hf://owner/repo/path/to/file`、`ms://ns/name/path/to/file`）和目录前缀（`hf://owner/repo/plate_labels`）；整仓可用 `include="*.tar.gz,*.txt"`（逗号分隔 glob，`*` 跨 `/`）只挑需要的文件，`max_files` 控制选中文件数（默认 2000 / 硬顶 20000）。`max_bytes` 对仓库下载是选中文件的总预算（默认 200MB / 硬顶 16GB），超限报错会给出总大小、最大文件与需要设置的精确 `max_bytes` 数值；落盘前检查磁盘剩余空间（留 256MB 余量）。`dest` 对整仓/多文件是目录；单文件下载时 `dest` 可直接写文件路径（如 `data/raw/x.zip`），写目录则落到 `data/raw/<文件名>`。可选 `extract=true` 对单文件和仓库里的压缩包都生效（自动创建子目录，保留 zip-slip 防护；解压限额独立：50000 文件 / 16GB）。
- 无代理 / 镜像回退：不传 `proxy` 时 `hf://` 先试官方，网络不可达或 429/5xx 自动切 `hf-mirror.com`（API、清单、单文件下载都会切，输出 `endpoint=` 标明实际端点）；`ms://` 直连 `modelscope.cn` 无需代理；也可显式 `source="hf-mirror"` 强制镜像。
- 重试与续传：TLS 断流（`SSL: UNEXPECTED_EOF`）、读超时、502/503/504 自动重试（单文件最多 60 次、HF 两端点各分一半预算、总时长上限 30 分钟，退避 0.5–2s；读流超时放宽到 60s）；大文件每 32MB 打印进度，失败后保留 `.part`，下次用 HTTP Range 断点续传；HTTP 416 时先用 HEAD 核实 `.part` 是否已完整（完整则直接落地，避免重下几 GB），否则清掉残留重下。
- 搜索降级：HF 搜索按仓库名子串匹配，0 命中时自动从尾部缩短关键词重试（`chinese license plate recognition` → `chinese license plate`），输出标明实际查询词；ModelScope 同样支持缩短重试。
- 代理：传 `proxy="http://127.0.0.1:11888"`（按本机实际端口）只作用于本次请求，不改 DSH 全局联网；未传时沿用子进程继承的环境代理。
- 安全：仅 http/https（及 `hf://`/`ms://` 数据集源）、拒绝私网/回环地址与危险重定向、大小上限（默认 200MB / 硬顶 16GB）+ 磁盘剩余空间检查、zip-slip 防护；不猜数据格式、不切分、不写死 pipeline。

## 面板：训练曲线如何作为 UI 直接显示在 DSH 里

不自研任何图表 UI，全部复用开源 SwanLab 看板 + DSH 内置能力：

```
harness.py trial → prepare.py 调 swanlab.log() → <实验>/swanlog/（离线文件）
                                                   │
        lightdl_dashboard（dashboard.py）→ swanlab watch → http://127.0.0.1:5092
                                                   │
                        返回链接 → 点开 → DSH 右侧「浏览器」tab（iframe）内嵌显示
```

1. **数据**：`harness.py trial` 给评分器注入 `LIGHTDL_SWAN_DIR/RUN/PROJECT/META(JSON)`，`prepare.py` 的 `metric_logger()` 用 `swanlab.init(mode="local", log_dir=..., config=..., tags=..., description=..., group=...)` + `swanlab.log()` + `swanlab.finish()` 写进 `<实验>/swanlog/`（SwanLab 离线格式，不联网）。`train.py` / 评分器还可用官方 SwanLab-Skill 的离线安全 SDK 写法：`log_image()` / `log_text()` / `log_histogram()` 等便捷函数、`run.config` 运行时读写、`async_log()` 后台指标、`finish(state="crashed", error=...)` 失败上报——均在 `swanlab 0.10.7` + `mode="local"` 实测通过；`resume`+`id` / `reinit=True` 会另起新 run，不适合本链路。`META` 把每轮的 `model`/`dataset`/`goal`/`trial`/`change`/`reason` 自动填进 config/tags/description，看板「表格/详情」可按配置对比各轮；模板还用 `define_metric` 做指标分组、自定义 X 轴、隐藏调试图，并通过 `swanlab.Image` 展示固定验证样本的原图 + GT/PRED 预测拼图（在线示例 `train_batch2` 同款带 step 滑块图片卡；离线 `swanboard 0.1.10-beta2` 的 `text` 图卡不渲染内容，文字结论需画进图片），另有自动环境/Git/日志采集（均 `mode="local"` 实测可用）。其中 `swanlog/runs.swanlab` 是 SQLite 索引，`swanlab watch` 的 Web 看板读的就是它——绕开 `lightdl_trial` 手写采集日志只会留下单个 `run-xxx/*.swanlab`，看板打不开。
2. **服务**：模型调用 `lightdl_dashboard` → `dashboard.py` 先校验 `swanboard` 与 `runs.swanlab`（缺失直接报明原因，不起 HTTP 500 空壳），再由 `swanboard_theme.py` 幂等套上浅色主题（重映射 `:root` 变量 + 图表卡片圆角描边 + 在线配色，不动前端逻辑；`uv sync` 重建 venv 后也会自动补齐），并注入 `lightdl-overview.js`（概览「摘要」对齐在线版的「指标」卡 + 读实验目录 `metrics.json` 生成「指标说明」卡与悬停 tooltip）和 `lightdl-sidebar.js`（看板左侧栏自适应宽度：默认 `clamp(164px, 18vw, 224px)` 替代写死的 288px，右边缘可拖拽调宽并记忆、双击手柄恢复自适应，收起/展开功能保留）。然后后台拉起 `swanlab watch <实验>/swanlog -p 5092`（已运行则复用）→ 输出 `PANEL_URL=http://127.0.0.1:5092/`；25s 未就绪时附 `.watch.log` 尾部。
3. **显示（两条固定入口）**：
   - **左侧栏固定导航入口（推荐，已内置）**：bundle 通过官方 `dsh.client` 双端声明（`client.js`）把图标 + 标签注册进 `sidebar.panellist`（`order: 20`，位于「插件」「自动化任务」之后，不随会话列表增删而移动），点击在 root `main` 主区面板里全宽内嵌 SwanLab 页面。面板顶部工具栏支持「刷新 / 目录端口 / 新窗口打开」；若看板未运行，页面内可直接选目录、选端口一键启动。左侧行默认固定显示，用户也可通过悬停行尾的取消固定图标把它收进「更多」菜单（DSH 官方交互，只有 `plugins` 为系统级不可取消固定）。
   - **聊天链接 → 右侧栏「浏览器」tab**：模型调 `lightdl_dashboard` 后把 `PANEL_URL` 贴进聊天；DSH 聊天默认 `linkOpening=sidebar`，且本 bundle 的 patch 启用了 `ui-sidebar-browser`（`disabled: false`）→ 点击链接就在右侧边栏的「浏览器」tab 内嵌打开。也可手动：右侧栏 `+` → 「浏览器」→ 输入 `http://127.0.0.1:5092`。
   - swanlab watch 页面无 `X-Frame-Options` / CSP frame 限制（已实测），可正常 iframe 嵌入；DSH 侧 sandbox 允许脚本与同源。
4. **左侧栏面板后端接口**：Host 端通过 `ctx.inject(['webServer'])` 挂载 `GET/POST /dsh-easy-train/api/dashboard`（`auth: 'required'`，且仅 `owner` Peer 可用）：
   - `GET` 探测 `127.0.0.1:<port>`（默认 5092）是否在跑，并在近期会话工作区（每次 `lightdl_*` 工具调用记录）下做有界扫描列出含 `swanlog/` 的实验目录候选；
   - `POST { cwd?, port? }` 以参数数组方式调用插件 venv 的 `dashboard.py --port <port>`（无 shell 拼接，带端口级并发去重与 90s 超时），复用原有主题补丁、索引校验与中文报错逻辑。
5. **边界**：holdout 揭盲分不进 swanlog，只写 `summary.json`；看板只读，不碰账本。客户端代码遵循官方 UI 规范：只 `require('react')`、使用 `--dsw-alias-*` 主题 token、走 `ctx.locale` 中英文词典与 `ctx.slots.inject` 生命周期托管，不 require 其他 Harness client 包。

## 多租户隔离（对齐 account 插件）

跨插件交互全部走 cordis 总线，不硬编码路径、不自己造轮子（复用 `dsh-skill` / `dsh-working-directory` / `dsh-sandbox-policy` / `dsh-sandbox` / `dsh-tools`）：

- **工作区**：`ctx.workingDirectory.ensure(agent)` 取 session 的可信工作目录——已由 account 的 `workspace` 闸按用户 `rootsForUser` 校验过。工具参数里**没有**绝对路径入口；`subdir` / `cwd` 只能是相对该目录的子路径，且经 containment 校验（越界直接 `ToolArgsError`），模型无法写出租户 roots。containment 复用 `ctx.fs.resolve()` + `ctx.fs.contains()` 的 canonical 校验（与官方 `dsh-tool-fs` 同款）：支持尚未创建的目录，并挡住符号链接逃逸。
- **写面**：`ctx.sandboxPolicy.resolve({session})` + `ctx.sandbox.confine(argv, policy)` 把子进程写面收归工作区，与 account 的 `terminal-fenced` 同源。沙箱不可用时按官方策略拒绝执行，不降级为无围栏运行。
- **失败语义**：沙箱 runner 自己失败（exit 71 / `sandbox-exec:` 签名命中，或 runner 可执行文件 spawn 失败）→ 用 `classifyRunnerFailure` / `isRunnerSpawnFailure` 判定后抛 `SANDBOX_UNAVAILABLE`，消息直接告诉模型「让用户切到 danger-full-access 再重试，不要用 bash/cua 绕过」；脚本自身非零退出 → 抛错（工具结果 `isError=true`）并附 stdout/stderr；唯一例外是 `harness.py` 的护栏拦截（exit 2 + `accepted:false`），属于正常业务结果，按 `[FAILED exit=2]` 渲染返回。
- **Skill**：`ctx.skills.registerProvider` 标准注册（`source:'bundled'` / `BUNDLED_SKILL_RANK` / `resourceBase` / `locator`），正文在标准 `assets/<name>/SKILL.md`。
- **路径**：`setup_experiment.py` 的 `--workspace` 由总线解析出的可信 cwd 注入，不使用模型传参；其余脚本以 `cwd` 为根。

> **环境要求**：`sandbox.confine` 依赖可用的沙箱后端（macOS `sandbox-exec` / Linux bubblewrap）。本机 headless 下 `sandbox-exec: sandbox_apply: Operation not permitted` 是系统限制——官方 `bash` 工具与 account 终端围栏同样受影响，不是本插件的 bug。若确认要在本机跳过沙箱，可设 `DSH_PERMISSION_MODE=danger-full-access`（与 DSH 全局权限模型一致，跳过 confine）。

## 配置

`cordis.patch.yml` 的 `lightdl` 行可加 `config` 覆盖，默认（留空时）：
- `scriptsDir` — Python 脚本目录，默认 `<包目录>/scripts`
- `python` — Python 解释器绝对路径，默认 `""`（自动使用 `<包目录>/.venv/bin/python`，缺失时首次调用前自动 `uv sync` 创建）

本包已按 DSH bundle 规范补齐展示与分发元数据：`icon.svg`（`icon` 字段 + `./icon` 导出）、`locale/en.json` 与 `locale/zh.json`（`meta.title`/`meta.description` + `./locale/*.json` 导出）、`engines.dsh` / `engines.node`、`files` 白名单、`license` 与随包 `LICENSE`。详情页未声明 `meta.detail`，按官方规则回退展示本 README。
