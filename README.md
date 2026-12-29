# @easy66666666/dsh-easy-train — DSH 轻量模型训练插件

一个 DSH（DeepSeek Harness）插件仓库。把 LightDL 训练助手封装成 DSH bundle，让模型在会话里自己组织轻量模型的训练、评估、推理与实验管理。

- npm（正式 DSH bundle）：`https://www.npmjs.com/package/@easy66666666/dsh-easy-train`（≥ `0.1.0` 起携带完整插件代码，不再是占位包）
- 仓库：`https://github.com/easy66666666/dsh-easy-train`
- 根包 bundle：包名与行 `name` 均为 `@easy66666666/dsh-easy-train`，入口 `index.js` 再导出到编译产物 `dsh-plugin-lightdl/lib/index.js`
- 本地开发子包：目录 `dsh-plugin-lightdl/` 自身也是合规 bundle，包名 `@lightdl/tools`，供本机 `link:` 开发使用

> 根包与子包共用同一份 `src/`、`scripts/`、`assets/`、`pyproject.toml` 源码。npm 发布只发根包 `@easy66666666/dsh-easy-train`，通过 `files` 白名单把子目录运行资产一起打包，避免依赖私有子包。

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
| `dsh-plugin-lightdl/src/index.ts` → `lib/index.js` | 插件主体源码与转译产物（跨插件能力全部走 cordis 总线；npm 包内入口必须是 `.js`，因为 Node 拒绝剥离 `node_modules` 下 `.ts` 的类型） |
| `dsh-plugin-lightdl/assets/model-training/SKILL.md` | 配套 Skill 正文（标准 `assets/<name>/SKILL.md` 位置） |
| `dsh-plugin-lightdl/assets/swanboard-theme/` | 离线看板浅色主题覆盖层 + 指标说明卡片增强（`lightdl-theme.css` / `lightdl-overview.js`） |
| `dsh-plugin-lightdl/scripts/` | 插件自带 Python 工具脚本（harness/prepare/split/infer/dashboard/fetch_dataset/swanboard_theme 等） |
| `dsh-plugin-lightdl/cordis.patch.yml` | bundle patch：声明插件行，启用 DSH 内置「浏览器」右侧栏 tab |
| `dsh-plugin-lightdl/pyproject.toml` + `uv.lock` | Python 依赖与锁文件（含 swanlab[dashboard]、训练运行时依赖），由 uv 管理、装进包内 `.venv` |
| 根 `cordis.patch.yml` / `index.js` / `icon.svg` | 根 npm bundle 的 patch（插入 `name: '@easy66666666/dsh-easy-train'`）、入口与图标 |
| `dsh-plugin-lightdl/locale/*.json` / `icon.svg` / `LICENSE` | 合规展示元数据（`meta.title` / `meta.description`）、36×36 图标与许可证（子包同样齐全） |
| `test/index.test.js` | 根包 bundle 合规测试（patch 行名与包名一致、files 覆盖运行文件、locale/icon/LICENSE/engines 齐全） |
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

**方式 A：安装已发布的 npm bundle（推荐正式使用）**

在 DSH 的 **插件 → 添加插件** 中输入 `@easy66666666/dsh-easy-train`（由 `plugin_manager` 的 `install_bundle` 安装），或用 CLI：

```sh
dsh plugin --profile web add @easy66666666/dsh-easy-train
dsh web --no-open
```

**方式 B：本地目录开发安装**

```sh
# 可选预建 Python 运行时（不建也行，首次调用 lightdl_* 工具会自动 uv sync）
cd dsh-plugin-lightdl && uv sync && cd ..
dsh plugin --profile web add ./dsh-plugin-lightdl   # 本地包名 @lightdl/tools
dsh web --no-open
```

终端会打印带 token 的地址，必须带 token 访问。设置里填模型 API key、选工作区，即可在会话里让模型调用 `lightdl_*` 工具；左侧「插件」页显示本地化标题与图标（`LightDL 轻量训练` / `LightDL training`），可启用/禁用。

**Python 运行时**：无需手动建 venv。插件首次调用工具时优先复用 `<包目录>/.venv`，缺失则在后台自动执行一次 `uv sync --frozen --project <包目录>`（需本机有 `uv` CLI 和首次下载依赖的网络；不会静默回退到缺依赖的系统 `python3`）。也可在 `config.python` 中显式指定解释器路径。

## 训练曲线面板

不自研图表 UI，复用开源 SwanLab（`mode="local"`）离线看板，提供两条内嵌入口：

- **左侧栏固定「SwanLab」入口（默认显示）**：通过官方 `dsh.client` + `client.js` 注册 `sidebar.panellist` 导航行（图标 + 名称，`order: 20`）和 `main` 主面板，点击即在中间主区域全宽打开 SwanLab 页面，不依赖某个会话的聊天链接。看板未运行时面板内可直接选实验目录（自动列出候选）与端口一键启动；顶部有「刷新 / 目录端口 / 新窗口打开」。后端走插件自带 `GET/POST /dsh-easy-train/api/dashboard`（仅已认证的 `owner` 可访问）。用户可悬停该行点「取消固定」收进「更多」菜单（DSH 官方设计，只有「插件」不可取消固定）。
- **聊天链接 → 右侧「浏览器」tab**：工具调用后把 `PANEL_URL` 贴进会话，点击在右侧「浏览器」tab 内嵌打开（`ui-sidebar-browser` 已由 patch 启用）。

```
harness.py trial → prepare.py / train.py 调 swanlab.log() → <实验>/swanlog/（离线文件）
lightdl_dashboard → swanboard_theme.py 套浅色主题 + 指标说明 → swanlab watch → http://127.0.0.1:5092
左侧栏「SwanLab」点击 / 聊天返回链接点击 → 中栏主面板 或 右侧「浏览器」tab（iframe）内嵌显示
```

- **离线能力**：`config` / `tags` / `description` / `group`、`define_metric` 指标分组与自定义 X 轴、`swanlab.Image` 样例预测图卡（带 step 滑块）、`async_log`、`finish(state=...)`，环境/Git/终端日志自动记录，全程不联网、不登录；云端功能（`login` / `sync` / `api` / `resume`）不用。
- **指标口径**：实验目录放 `metrics.json`（`{"指标键": "计算口径", ..., "_note": "..."}`），`lightdl_dashboard` 注入看板，概览「指标」栏下多出「指标说明」卡，悬停指标名也能看口径。
- **主题**：`swanboard_theme.py` 幂等套用接近在线 swanlab.cn 的浅色主题并注入指标说明；`uv sync` 重建 venv 后自动补齐，复用已运行看板时刷新即生效。看板左侧栏也已改为自适应宽度（默认 `164~224px` 替代 288px，可拖拽调宽记忆、双击手柄恢复自适应）。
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
npm ci       # 安装根包依赖（仅 yaml 与 @deepseek-ai/schemastery，均为 npm 公共包）
npm test     # 校验 bundle patch、files、locale、icon 等规范项
```

改 `dsh-plugin-lightdl/src/index.ts` 后需重建编译入口（`lib/index.js` 随 git 提交，CI 的 `npm ci → npm test` 不依赖 TypeScript）：

```sh
cd dsh-plugin-lightdl
npm exec --yes --package=typescript -- node build.mjs
```

其余目录改动因为 pnpm 用 link 协议（符号链接），无需重装，按 HMR/重组合刷新即可生效；准备提交前把子目录改动同步进 git 并确认根包 `files` 仍覆盖所有新增运行目录。

根包发版：bump 根 `package.json` 的 `version` 后打与版本一致的 `v*` tag（如版本 `0.1.0` 对应 `git tag v0.1.0 && git push origin v0.1.0`），GitHub Actions 自动执行 `npm ci → npm test → npm publish`（OIDC Trusted Publishing）。**包名 `name`、仓库名与 `package.json` 的 `repository.url` 需保持稳定**：根包名已绑定 npm 上的 Trusted Publisher，改包名或改 GitHub 仓库名都需要在 npmjs.com 重建 Trusted Publisher 连接。

## License

MIT
