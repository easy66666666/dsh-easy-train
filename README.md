# @easy66666666/dsh-easy-train — DSH 轻量模型训练插件

一个 DSH（DeepSeek Harness）插件仓库。核心产物是 `dsh-plugin-lightdl/`：把 LightDL 训练助手封装成 DSH bundle，让模型在会话里自己组织传统轻量模型的训练、评估、推理与实验管理。

- npm（占位包）：`https://www.npmjs.com/package/@easy66666666/dsh-easy-train`
- 仓库：`https://github.com/easy66666666/dsh-easy-train`
- cordis 插件 id：`lightdl-tools`；bundle 包名：`@lightdl/tools`

> 仓库根是一个最小 npm 占位包（保留 npm 发布流水线与 `npm test`），真正的功能在 `dsh-plugin-lightdl/` 子目录。两层互不干扰：改插件不会破坏根 npm 的 `ci → test → publish` 流程。

## 设计原则

工具菜单 + agent loop + 三道护栏，**不做强状态机**：9 个 `lightdl_*` 工具是并列菜单，模型自己决定用哪个、什么顺序、是否回头；控制流归模型，判据归代码。不限定数据格式，不写死 pipeline，切分与评分交给 agent。

三道护栏由代码强制，不依赖模型自觉：

| 护栏 | 含义 |
|---|---|
| 评分隔离 | 评分器 `prepare.py` 在隔离副本里跑，训练代码不能直接读 holdout |
| 预算硬顶 | `max_trials` / `budget_minutes` 到顶即停，不无限试 |
| 结果验真 | 每轮分数验真后记账并打 git tag，holdout 只在 finalize 揭盲一次 |

## 目录结构

| 路径 | 说明 |
|---|---|
| `dsh-plugin-lightdl/` | DSH bundle：`@lightdl/tools`（9 工具 + `model-training` Skill + 常驻引导段） |
| `dsh-plugin-lightdl/src/index.ts` | 插件主体，跨插件能力全部走 cordis 总线 |
| `dsh-plugin-lightdl/assets/model-training/SKILL.md` | 配套 Skill 正文（标准 `assets/<name>/SKILL.md` 位置） |
| `dsh-plugin-lightdl/assets/swanboard-theme/` | 离线看板浅色主题覆盖层 + 指标说明卡片增强（`lightdl-theme.css` / `lightdl-overview.js`） |
| `dsh-plugin-lightdl/scripts/` | 插件自带 Python 工具脚本（harness/prepare/split/infer/dashboard/fetch_dataset/swanboard_theme 等） |
| `dsh-plugin-lightdl/cordis.patch.yml` | bundle patch：声明插件行，启用 DSH 内置「浏览器」右侧栏 tab |
| `dsh-plugin-lightdl/pyproject.toml` + `uv.lock` | Python 依赖与锁文件（含 swanlab[dashboard]、训练运行时依赖），由 uv 管理、装进包内 `.venv` |
| `index.js` / `test/index.test.js` | 根占位包入口与冒烟测试（保留 npm 流水线） |
| `.github/workflows/publish.yml` | 打 `v*` tag 触发 `npm ci → npm test → npm publish`（OIDC Trusted Publishing，仓库名须与 `package.json` 的 `repository.url` 一致） |

README 分工：本文件是仓库级入口；插件的安装、配置、面板、多租户隔离等细节见 [`dsh-plugin-lightdl/README.md`](dsh-plugin-lightdl/README.md)。

## 工具菜单（9 个）

| 工具 | 作用 |
|---|---|
| `lightdl_fetch_dataset` | 联网搜索/列清单/下载数据集（HuggingFace `hf://` 自动回退 `hf-mirror`、ModelScope `ms://`、直链；无代理可用、断点续传） |
| `lightdl_setup_experiment` | 建空实验骨架（隔离 git 仓库 + 脚手架） |
| `lightdl_split` | 格式无关的机械切分（可选） |
| `lightdl_make_scorer` | 生成 `prepare.py` 评分器骨架（可选） |
| `lightdl_trial` | 跑一轮评分 + 记账 + git tag |
| `lightdl_status` | 查进度 JSON |
| `lightdl_finalize` | 唯一一次 holdout 揭盲 |
| `lightdl_infer` | 训练后推理（单条 / 批量 / 交互） |
| `lightdl_dashboard` | 起/复用 SwanLab 离线看板，返回可在 DSH 内嵌打开的 URL |

## 安装

```sh
# 1) Python 运行时（包内 uv 隔离，不污染系统 Python）
cd dsh-plugin-lightdl && uv sync && cd ..

# 2) 把 bundle 装进 web profile
dsh plugin --profile web add ./dsh-plugin-lightdl

# 3) 启动（纯 profile，无需 --patch）
dsh web --no-open
```

终端会打印带 token 的地址，必须带 token 访问。设置里填模型 API key、选工作区，即可在会话里让模型调用 `lightdl_*` 工具；左侧「插件」页能看到 `@lightdl/tools`，可启用/禁用。

## 训练曲线面板

不自研图表 UI，复用开源 SwanLab（`mode="local"`）离线看板 + DSH 内置「浏览器」右侧栏 tab：

```
harness.py trial → prepare.py / train.py 调 swanlab.log() → <实验>/swanlog/（离线文件）
lightdl_dashboard → swanboard_theme.py 套浅色主题 + 指标说明 → swanlab watch → http://127.0.0.1:5092
返回链接 → 点击 → DSH 右侧「浏览器」tab（iframe）内嵌显示
```

- **离线能力**：`config` / `tags` / `description` / `group`、`define_metric` 指标分组与自定义 X 轴、`swanlab.Image` 样例预测图卡（带 step 滑块）、`async_log`、`finish(state=...)`，环境/Git/终端日志自动记录，全程不联网、不登录；云端功能（`login` / `sync` / `api` / `resume`）不用。
- **指标口径**：实验目录放 `metrics.json`（`{"指标键": "计算口径", ..., "_note": "..."}`），`lightdl_dashboard` 注入看板，概览「指标」栏下多出「指标说明」卡，悬停指标名也能看口径。
- **主题**：`swanboard_theme.py` 幂等套用接近在线 swanlab.cn 的浅色主题并注入指标说明；`uv sync` 重建 venv 后自动补齐，复用已运行看板时刷新即生效。
- **诊断**：`lightdl_dashboard` 自动检测「每个 run 只有 1 个点」「所有 run 都没有实验配置」并打印中文修复建议。

holdout 揭盲分不进 swanlog，只写 `summary.json`；看板只读，不碰账本。

## 多租户隔离

跨插件交互全部走 cordis 总线，不硬 import、不硬编码路径、不自己造轮子：

- **工作区**：`ctx.workingDirectory.ensure(agent)` 取 session 可信目录，`subdir` 经 `ctx.fs.resolve()` + `ctx.fs.contains()` canonical 校验（与官方 `dsh-tool-fs` 同款），越界直接拒绝，并挡住符号链接逃逸。
- **写面**：`ctx.sandboxPolicy.resolve()` + `ctx.sandbox.confine()` 把子进程写面收归工作区，与 account 的 `terminal-fenced` 同源。
- **Skill**：`ctx.skills.registerProvider()` 标准注册；**引导**：`ctx.systemPrompt.section()` 注入；**子进程**：`ctx.subprocess.spawn()`；**工具**：`ctx.tools.register()`。
- **产物**：所有脚本以实验目录为根，临时评分副本建在实验目录内——产物全部落在用户工作区，插件包无残留。

`sandbox.confine` 依赖可用的沙箱后端（macOS `sandbox-exec` / Linux bubblewrap）。本机 headless 下的 `Operation not permitted` 是系统限制，官方 bash 工具与 account 终端围栏同样受影响；确认跳过时可设 `DSH_PERMISSION_MODE=danger-full-access`。

## 开发

```sh
npm ci       # 根占位包依赖
npm test     # 根包冒烟测试
```

改 `dsh-plugin-lightdl/` 后因为 pnpm 用 link 协议（符号链接），无需重装，重启 web 即可生效。插件版本随 tag 独立演进，不占用根 npm 包的 `v*` 发布流水线。

根包发版：bump `package.json` 的 `version` 后打 `v*` tag（如 `v0.0.4`）推送，GitHub Actions 走 OIDC Trusted Publishing 自动 `npm publish`。**仓库名须与 `package.json` 的 `repository.url` 保持一致**，改名后需同步更新 `repository.url` 并在 npmjs.com 重建 Trusted Publisher 连接。

## License

MIT
