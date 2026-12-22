# LightDL DSH 插件

把 LightDL 训练助手的 Python 工具封装成 DSH 工具插件。模型在 DSH 会话里直接调用这些工具跑训练实验——**工具菜单，无编排、无状态机**，控制流归模型。

## 状态

- 已验证：作为**正规 bundle** 装进 `web` profile，纯 profile（不带 `--patch`）启动即加载成功（终端打印 `[lightdl-tools] plugin loaded`），Web UI 正常起在 `http://127.0.0.1:3080`。`--dump-config` 里本插件作为独立层 `# == @lightdl/tools` 出现。
- UI 可见：插件管理器列出的是 profile dependencies 里带 `dsh.bundle.patch` 的 bundle；`@lightdl/tools` 已同时进入 `dependencies` 和 `dsh.profile.bundles`，因此会出现在「插件」页，可启用/禁用。
- 未验证：实际工具调用（需要配置 DeepSeek API key 进 Web 会话）。API key 由用户在「设置 → 模型」自行填写，插件不含密钥。

## 文件

- `src/index.ts` — 插件主体：导出 `apply(ctx)`、`inject=['tools','subprocess']`、7 个 `defineTool` 工具。
- `package.json` — bundle 清单：包名 `@lightdl/tools`，`dsh.bundle.patch` 指向下面的 patch。
- `cordis.patch.yml` — bundle patch：以包名 `@lightdl/tools` 声明 row，并配置 `scriptsDir` / `workspace`。
- `node_modules` — 指向 `../.dsh-runtime/node_modules` 的符号链接（让 ESM 能解析 `@deepseek-ai/*`）。

## 运行环境（本机已备好）

DSH CLI 要求 Node ≥24.22.3，本机系统 node 是 v22。用工作区本地 node 24，不碰系统/brew/root 目录：

- Node 24 + DSH CLI：`/Users/zj/work/study/深挖dsh/.dsh-runtime/`（node v24.24.0，dsh 0.3.0-rc.4）
- 独立 DSH_HOME：`/Users/zj/work/study/深挖dsh/.dsh-runtime/dsh-home`（避开 root 建的 `~/.dsh`）
- 独立 npm cache：`/tmp/npmcache-zj`（避开 root 占用的 `~/.npm`）

## 安装（一次性，已完成）

bundle 通过 `dsh plugin add` 装进 web profile，会同时写入 `dependencies` 和 `dsh.profile.bundles`：

```bash
DIR=/Users/zj/work/study/深挖dsh/.dsh-runtime
export PATH="$DIR/node_modules/.bin:$PATH"   # 含 pnpm 10.34.10（dsh plugin 转发给 pnpm）
export DSH_HOME="$DIR/dsh-home"
dsh plugin --profile web add /Users/zj/work/study/深挖dsh/dsh-plugin-lightdl
# 卸载：dsh plugin --profile web remove @lightdl/tools
```

改了 `src/index.ts` 或 `cordis.patch.yml` 后因为 pnpm 用的是 link 协议（符号链接），无需重装，重启 web 即可。

## 启动（纯 profile，无需 --patch）

```bash
DIR=/Users/zj/work/study/深挖dsh/.dsh-runtime
export PATH="$DIR/node_modules/.bin:$PATH"
export DSH_HOME="$DIR/dsh-home"
dsh web --no-open
```

终端会打印带 token 的地址（如 `http://127.0.0.1:3080/?token=xxx`），**必须带 token 访问**，否则 401。设置里填 DeepSeek API key，选工作区，即可在会话里让模型调用 `lightdl_*` 工具。插件页（左侧「插件」）能看到 `@lightdl/tools`。

## 工具菜单（7 个，与 Python 脚本一一对应）

| 工具 | Python 脚本 | 作用 |
|---|---|---|
| `lightdl_setup_experiment` | setup_experiment.py | 建空实验骨架（git 仓库 + 空 data/ + 脚手架） |
| `lightdl_split` | split.py | 格式无关的机械切分（可选） |
| `lightdl_make_scorer` | make_scorer.py | 生成 prepare.py 骨架（可选） |
| `lightdl_trial` | harness.py trial | 跑一轮评分 + 记账 + git tag |
| `lightdl_status` | harness.py status | 查进度 JSON |
| `lightdl_finalize` | harness.py finalize | 唯一一次 holdout 揭盲 |
| `lightdl_infer` | infer.py | 训练后推理（单条/批量/交互） |

Python 脚本是单一真相源（在 `~/.workbuddy/skills/model-training/scripts/`），本插件只做"注册 + 转发参数 + 回传输出"。训练曲线走 SwanLab 离线看板（`swanlab watch swanlog/`），不再自研 UI。

## 配置

`cordis.patch.yml` 的 `config` 可改：
- `scriptsDir` — Python 脚本目录
- `workspace` — 默认工作目录（各工具的 `cwd` 参数可覆盖）
