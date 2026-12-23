# LightDL DSH 插件

把 LightDL 训练助手封装成 DSH bundle：**9 个 `lightdl_*` 工具（菜单）+ 1 个 `model-training` Skill（说明书）+ 1 段常驻引导**。模型在 DSH 会话里自己决定用哪个工具、什么顺序——**无编排、无状态机**，控制流归模型。

工具让模型"能动手"，Skill 让模型"知道这类任务有这套骨架、该用这些工具"。两者随同一个 bundle 分发，装着插件就自带说明书，不依赖外部 WorkBuddy 技能。

## 状态

- 已验证：作为**正规 bundle** 装进 `web` profile，纯 profile（不带 `--patch`）启动即加载成功（终端打印 `[lightdl-tools] plugin loaded; ...; skill=model-training; python=<包目录>/.venv/bin/python`），Web UI 正常起在 `http://127.0.0.1:3080`。`--dump-config` 里本插件作为独立层 `# == @lightdl/tools` 出现。
- 已验证 Skill：走标准 `ctx.skills.registerProvider`（`source:'bundled'`、`rank=BUNDLED_SKILL_RANK`、`resourceBase`、`locator`），frontmatter 用公共 `yaml` 库解析（与官方 `dsh-skill-office` 同款）；`skill` 工具加载时返回内容带 `Base directory: <包目录>/assets/model-training`。引导段 `lightdl:bootstrap`（order 121）随 system prompt 装配。
- 已验证端到端（local provider）：agent 先 `skill(model-training)` 再 `lightdl_setup_experiment`，一次成功建出骨架；`lightdl_trial` 完整跑通（评分/记账/git tag/swanlog）。修复过一次 `readFrom(0).text` 的输出 schema bug。
- 已验证总线合规（2026-12-22）：所有跨插件交互走 cordis 总线，无硬编码路径；cwd 经 `ctx.workingDirectory.ensure(agent)` 取、相对 `subdir` 做 containment 校验、argv 经 `ctx.sandbox.confine` 收归写面，与 account 的 `terminal-fenced` 同源。端到端确认实验产物落在 session 工作区、插件包无残留。
- UI 可见：插件管理器列出的是 profile dependencies 里带 `dsh.bundle.patch` 的 bundle；`@lightdl/tools` 已同时进入 `dependencies` 和 `dsh.profile.bundles`，因此会出现在「插件」页，可启用/禁用。
- 产物隔离已验证：所有脚本的 `ROOT` 基于 `cwd`（实验目录）而非 `__file__`（插件包），临时评分副本也建在实验目录内——产物全部落在用户工作区，插件包 `scripts/` 与系统 `/tmp` 无残留。

## 文件

- `src/index.ts` — 插件主体：导出 `apply(ctx)`、`inject=['tools','subprocess','skills','systemPrompt','workingDirectory','sandboxPolicy','sandbox','fs']`、9 个 `defineTool` 工具；激活时 `ctx.skills.registerProvider()` 注册配套 Skill、`ctx.systemPrompt.section()` 注入引导段。跨插件能力全部复用总线服务，不自己造轮子。
- `assets/model-training/SKILL.md` — 配套 Skill 正文（标准 `assets/<name>/SKILL.md` 位置）：工具菜单说明、实验骨架、三道护栏、目录约定、微调现实边界。frontmatter 的 `description` 是唯一真相源。与 WorkBuddy 技能 `~/.workbuddy/skills/model-training/SKILL.md` 同源（DSH 版把命令示例换成 `lightdl_*` 工具参数）。
- `package.json` — bundle 清单：包名 `@lightdl/tools`，`dsh.bundle.patch` 指向下面的 patch。
- `cordis.patch.yml` — bundle patch：以包名 `@lightdl/tools` 声明 row（不写绝对路径，默认用 schema 默认值），并启用 DSH 内置「浏览器」右侧栏 tab。
- `scripts/` — 插件自带的 Python 工具脚本（`harness.py`、`prepare.py`、`split.py`、`make_scorer.py`、`infer.py`、`dashboard.py`、`fetch_dataset.py` 等），默认 `scriptsDir` 按模块自身位置解析到 `<包目录>/scripts`，不需要任何绝对路径。所有脚本的 `ROOT = Path.cwd()`（实验目录），产物不写插件包。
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
uv sync                 # 按 uv.lock 建 .venv 并装依赖（swanlab 等），只此一次
```

- 插件激活时按模块位置探测 `<包目录>/.venv/bin/python`（Windows 为 `Scripts/python.exe`）作为解释器；找不到才回退 `python3`。启动日志会打印实际用的 `python=`。
- 可用 `cordis.patch.yml` 的 `config.python` 显式覆盖解释器路径。
- `harness.py` / `dashboard.py` 内部用 `sys.executable` 起子进程，`prepare.py` / `swanlab watch` 自动继承同一个 venv。
- **产物隔离**：所有脚本以 `cwd`（实验目录）为根，不写插件包；临时评分副本建在实验目录内、用完即删。你写的训练脚本若需额外依赖，用 `uv pip install <pkg>`（带 `--python .venv/bin/python` 或先 `source .venv/bin/activate`）装进 venv，不要装全局。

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
| `lightdl_fetch_dataset` | fetch_dataset.py | 联网搜索/下载数据集（HuggingFace Hub / 直链 / `hf://` 仓库，可选单次 proxy、解压） |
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

DSH 官方 `web_fetch` 只抓网页文本、拒绝二进制/压缩包，且部署代理不可用时抓不到数据；`lightdl_fetch_dataset` 独立提供「搜索 + 下载」：

- 搜索：`mode="search"`, `query="sentiment analysis"` → 查 HuggingFace Hub 公开 datasets API，返回数据集 id。
- 下载：`mode="download"`, `url="<直链>"` 或 `url="hf://<owner>/<repo>"`, `dest="data/raw"`（相对实验目录，经 `fs.resolve/contains` 收归）→ 落盘到当前会话工作区，可选 `extract=true` 解压。
- 代理：传 `proxy="http://127.0.0.1:11888"`（按本机实际端口）只作用于本次请求，不改 DSH 全局联网；未传时沿用子进程继承的环境代理。
- 安全：仅 http/https、拒绝私网/回环地址与危险重定向、大小上限（默认 200MB / 硬顶 1GB）、zip-slip 防护；不猜数据格式、不切分、不写死 pipeline。

## 面板：训练曲线如何作为 UI 直接显示在 DSH 里

不自研任何图表 UI，全部复用开源 SwanLab 看板 + DSH 内置能力：

```
harness.py trial → prepare.py 调 swanlab.log() → <实验>/swanlog/（离线文件）
                                                   │
        lightdl_dashboard（dashboard.py）→ swanlab watch → http://127.0.0.1:5092
                                                   │
                        返回链接 → 点开 → DSH 右侧「浏览器」tab（iframe）内嵌显示
```

1. **数据**：`harness.py trial` 给评分器注入 `LIGHTDL_SWAN_DIR/RUN/PROJECT`，`prepare.py` 的 `metric_logger()` 用 `swanlab.init(mode="local", log_dir=...)` + `swanlab.log()` + `swanlab.finish()` 写进 `<实验>/swanlog/`（SwanLab 离线格式，不联网）。其中 `swanlog/runs.swanlab` 是 SQLite 索引，`swanlab watch` 的 Web 看板读的就是它——绕开 `lightdl_trial` 手写采集日志只会留下单个 `run-xxx/*.swanlab`，看板打不开。
2. **服务**：模型调用 `lightdl_dashboard` → `dashboard.py` 先校验 `swanboard` 与 `runs.swanlab`（缺失直接报明原因，不起 HTTP 500 空壳），再后台拉起 `swanlab watch <实验>/swanlog -p 5092`（已运行则复用）→ 输出 `PANEL_URL=http://127.0.0.1:5092/`；25s 未就绪时附 `.watch.log` 尾部。
3. **显示**：模型把 URL 贴进聊天；DSH 聊天默认 `linkOpening=sidebar`，且本 bundle 的 patch 启用了内置 `ui-sidebar-browser`（web profile 默认禁用，`disabled: false`）→ 点击链接就在右侧边栏的「浏览器」tab 里以 iframe 打开 SwanLab 看板。
   - 也可以手动：右侧栏 `+` → 「浏览器」→ 输入 `http://127.0.0.1:5092`。
   - swanlab watch 页面无 `X-Frame-Options` / CSP frame 限制（已实测），可正常 iframe 嵌入；DSH 侧 sandbox 允许脚本与同源。
4. **边界**：holdout 揭盲分不进 swanlog，只写 `summary.json`；看板只读，不碰账本。

> 后续可选：写一个小 client 插件注册专属 `sidebarRight` tab 类型（`ctx.sidebarRightTabs.register`）把看板嵌成「训练面板」固定 tab，或往 `sessionPanel` 加一个指标分栏；当前用内置浏览器 tab 已能达到同样效果，零自研 UI。

## 多租户隔离（对齐 account 插件）

跨插件交互全部走 cordis 总线，不硬编码路径、不自己造轮子（复用 `dsh-skill` / `dsh-working-directory` / `dsh-sandbox-policy` / `dsh-sandbox` / `dsh-tools`）：

- **工作区**：`ctx.workingDirectory.ensure(agent)` 取 session 的可信工作目录——已由 account 的 `workspace` 闸按用户 `rootsForUser` 校验过。工具参数里**没有**绝对路径入口；`subdir` / `cwd` 只能是相对该目录的子路径，且经 containment 校验（越界直接 `ToolArgsError`），模型无法写出租户 roots。containment 复用 `ctx.fs.resolve()` + `ctx.fs.contains()` 的 canonical 校验（与官方 `dsh-tool-fs` 同款）：支持尚未创建的目录，并挡住符号链接逃逸。
- **写面**：`ctx.sandboxPolicy.resolve({session})` + `ctx.sandbox.confine(argv, policy)` 把子进程写面收归工作区，与 account 的 `terminal-fenced` 同源。沙箱不可用时按官方策略拒绝执行，不降级为无围栏运行。
- **Skill**：`ctx.skills.registerProvider` 标准注册（`source:'bundled'` / `BUNDLED_SKILL_RANK` / `resourceBase` / `locator`），正文在标准 `assets/<name>/SKILL.md`。
- **路径**：`setup_experiment.py` 的 `--workspace` 由总线解析出的可信 cwd 注入，不使用模型传参；其余脚本以 `cwd` 为根。

> **环境要求**：`sandbox.confine` 依赖可用的沙箱后端（macOS `sandbox-exec` / Linux bubblewrap）。本机 headless 下 `sandbox-exec: sandbox_apply: Operation not permitted` 是系统限制——官方 `bash` 工具与 account 终端围栏同样受影响，不是本插件的 bug。若确认要在本机跳过沙箱，可设 `DSH_PERMISSION_MODE=danger-full-access`（与 DSH 全局权限模型一致，跳过 confine）。

## 配置

`cordis.patch.yml` 的 `lightdl` 行可加 `config` 覆盖，默认（留空时）：
- `scriptsDir` — Python 脚本目录，默认 `<包目录>/scripts`
- `python` — Python 解释器，默认 `<包目录>/.venv/bin/python`（Windows `Scripts/python.exe`）
