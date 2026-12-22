# LightDL DSH 插件

把 LightDL 训练助手封装成 DSH bundle：**8 个 `lightdl_*` 工具（菜单）+ 1 个 `model-training` Skill（说明书）+ 1 段常驻引导**。模型在 DSH 会话里自己决定用哪个工具、什么顺序——**无编排、无状态机**，控制流归模型。

工具让模型"能动手"，Skill 让模型"知道这类任务有这套骨架、该用这些工具"。两者随同一个 bundle 分发，装着插件就自带说明书，不依赖外部 WorkBuddy 技能。

## 状态

- 已验证：作为**正规 bundle** 装进 `web` profile，纯 profile（不带 `--patch`）启动即加载成功（终端打印 `[lightdl-tools] plugin loaded; ...; skill=model-training`），Web UI 正常起在 `http://127.0.0.1:3080`。`--dump-config` 里本插件作为独立层 `# == @lightdl/tools` 出现。
- 已验证 Skill：运行时探针读到 `ctx.skills.list()` 含 `model-training`（与 office 等内置技能并列），`get('model-training')` 返回正文 5396 字节、provider=`lightdl-tools`。引导段 `lightdl:bootstrap`（order 121）随 system prompt 装配。
- UI 可见：插件管理器列出的是 profile dependencies 里带 `dsh.bundle.patch` 的 bundle；`@lightdl/tools` 已同时进入 `dependencies` 和 `dsh.profile.bundles`，因此会出现在「插件」页，可启用/禁用。
- 未验证：实际工具调用（需要配置 DeepSeek API key 进 Web 会话）。API key 由用户在「设置 → 模型」自行填写，插件不含密钥。

## 文件

- `src/index.ts` — 插件主体：导出 `apply(ctx)`、`inject=['tools','subprocess','skills','systemPrompt']`、8 个 `defineTool` 工具；激活时 `ctx.skills.register()` 注册配套 Skill、`ctx.systemPrompt.section()` 注入引导段。
- `skills/model-training/SKILL.md` — 配套 Skill 正文：工具菜单说明、实验骨架、三道护栏、目录约定、微调现实边界。与 WorkBuddy 技能 `~/.workbuddy/skills/model-training/SKILL.md` 同源（DSH 版把命令示例换成 `lightdl_*` 工具参数）。
- `package.json` — bundle 清单：包名 `@lightdl/tools`，`dsh.bundle.patch` 指向下面的 patch。
- `cordis.patch.yml` — bundle patch：以包名 `@lightdl/tools` 声明 row（不写绝对路径，默认用 schema 默认值），并启用 DSH 内置「浏览器」右侧栏 tab。
- `scripts/` — 插件自带的 Python 工具脚本（`harness.py`、`prepare.py`、`split.py`、`make_scorer.py`、`infer.py`、`dashboard.py` 等），默认 `scriptsDir` 按模块自身位置解析到 `<包目录>/scripts`，不需要任何绝对路径。
- `node_modules` — 本地开发时指向 DSH runtime 的 node_modules 的符号链接（让 ESM 能解析 `@deepseek-ai/*`），不进 git。

## 运行环境

DSH CLI 要求 Node ≥24.22.3 和 pnpm（`dsh plugin` 会转发给 pnpm）。下文用环境变量指代路径，按本机实际填写：

```bash
export DSH_RUNTIME=~/.dsh-runtime          # 放了 node/dsh CLI 的目录（dsh 与 pnpm 在其 node_modules/.bin）
export DSH_HOME=$DSH_RUNTIME/dsh-home      # 独立 DSH 配置目录（可选，默认 ~/.dsh）
export PATH="$DSH_RUNTIME/node_modules/.bin:$PATH"
```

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

## 工具菜单（8 个，与 Python 脚本一一对应）

| 工具 | Python 脚本 | 作用 |
|---|---|---|
| `lightdl_setup_experiment` | setup_experiment.py | 建空实验骨架（git 仓库 + 空 data/ + 脚手架） |
| `lightdl_split` | split.py | 格式无关的机械切分（可选） |
| `lightdl_make_scorer` | make_scorer.py | 生成 prepare.py 骨架（可选） |
| `lightdl_trial` | harness.py trial | 跑一轮评分 + 记账 + git tag |
| `lightdl_status` | harness.py status | 查进度 JSON |
| `lightdl_finalize` | harness.py finalize | 唯一一次 holdout 揭盲 |
| `lightdl_infer` | infer.py | 训练后推理（单条/批量/交互） |
| `lightdl_dashboard` | dashboard.py | 起/复用 SwanLab 离线看板，返回可在 DSH 内嵌打开的 URL |

Python 脚本是单一真相源（随包放在 `scripts/`，也在 WorkBuddy 技能 `~/.workbuddy/skills/model-training/scripts/` 有一份），本插件只做"注册 + 转发参数 + 回传输出"。

## 面板：训练曲线如何作为 UI 直接显示在 DSH 里

不自研任何图表 UI，全部复用开源 SwanLab 看板 + DSH 内置能力：

```
harness.py trial → prepare.py 调 swanlab.log() → <实验>/swanlog/（离线文件）
                                                   │
        lightdl_dashboard（dashboard.py）→ swanlab watch → http://127.0.0.1:5092
                                                   │
                        返回链接 → 点开 → DSH 右侧「浏览器」tab（iframe）内嵌显示
```

1. **数据**：`harness.py trial` 给评分器注入 `LIGHTDL_SWAN_*`，`prepare.py` 的 `metric_logger()` 用 `swanlab.log()` 把每折指标写进 `<实验>/swanlog/`（SwanLab 离线格式，不联网）。
2. **服务**：模型调用 `lightdl_dashboard` → `dashboard.py` 后台拉起 `swanlab watch <实验>/swanlog -p 5092`（已运行则复用）→ 输出 `PANEL_URL=http://127.0.0.1:5092/`。
3. **显示**：模型把 URL 贴进聊天；DSH 聊天默认 `linkOpening=sidebar`，且本 bundle 的 patch 启用了内置 `ui-sidebar-browser`（web profile 默认禁用，`disabled: false`）→ 点击链接就在右侧边栏的「浏览器」tab 里以 iframe 打开 SwanLab 看板。
   - 也可以手动：右侧栏 `+` → 「浏览器」→ 输入 `http://127.0.0.1:5092`。
   - swanlab watch 页面无 `X-Frame-Options` / CSP frame 限制（已实测），可正常 iframe 嵌入；DSH 侧 sandbox 允许脚本与同源。
4. **边界**：holdout 揭盲分不进 swanlog，只写 `summary.json`；看板只读，不碰账本。

> 后续可选：写一个小 client 插件注册专属 `sidebarRight` tab 类型（`ctx.sidebarRightTabs.register`）把看板嵌成「训练面板」固定 tab，或往 `sessionPanel` 加一个指标分栏；当前用内置浏览器 tab 已能达到同样效果，零自研 UI。

## 配置

`cordis.patch.yml` 的 `lightdl` 行可加 `config` 覆盖，默认（留空时）：
- `scriptsDir` — Python 脚本目录，默认 `<包目录>/scripts`
- `workspace` — 默认工作目录，默认 `process.cwd()`（各工具的 `cwd` 参数可覆盖）
