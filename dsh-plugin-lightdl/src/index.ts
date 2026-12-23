import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-fs'
import Schema from '@deepseek-ai/schemastery'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { BUNDLED_SKILL_RANK, type SkillCandidate } from '@deepseek-ai/dsh-skill'
import { parse as parseYaml } from 'yaml'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export const name = 'lightdl-tools'

// 全部交互走 cordis 总线：注册表、子进程、技能、系统提示、工作区、沙箱策略、沙箱。
// 不再自己解析 cwd、不再自己拼绝对路径、不再自己判定租户写面——这些都有现成服务。
export const inject = [
  'tools', 'subprocess', 'skills', 'systemPrompt',
  'workingDirectory', 'sandboxPolicy', 'sandbox', 'fs',
]

// 插件包自带目录：按模块自身位置解析，不依赖任何绝对路径。
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLED_SCRIPTS = path.join(PACKAGE_ROOT, 'scripts')
const BUNDLED_ASSETS = path.join(PACKAGE_ROOT, 'assets')

// Python 运行时：优先用包内 uv 管理的 .venv（不污染系统 Python）。
const VENV_PYTHON = process.platform === 'win32'
  ? path.join(PACKAGE_ROOT, '.venv', 'Scripts', 'python.exe')
  : path.join(PACKAGE_ROOT, '.venv', 'bin', 'python')
function resolvePython(): string {
  if (existsSync(VENV_PYTHON)) return VENV_PYTHON
  return 'python3'
}

const SKILL_NAME = 'model-training'
const SKILL_PROVIDER = 'lightdl-tools'
// description 由 SKILL.md frontmatter 提供（单一真相源），不在代码里重复一份。
const SKILL_FILE = path.join(BUNDLED_ASSETS, SKILL_NAME, 'SKILL.md')

/** 解析 SKILL.md：frontmatter 用公共 yaml 库（与官方 dsh-skill-office 同款），不手写解析器。 */
function readSkill(): { description: string; content: string } {
  const raw = readFileSync(SKILL_FILE, 'utf8')
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (!frontmatter?.[1]) throw new Error(`lightdl-tools: ${SKILL_FILE} has no YAML frontmatter`)
  const metadata: unknown = parseYaml(frontmatter[1])
  const description = metadata && typeof metadata === 'object' && 'description' in metadata
    ? (metadata as { description?: unknown }).description
    : undefined
  if (typeof description !== 'string' || description.length === 0) {
    throw new Error(`lightdl-tools: ${SKILL_FILE} has no description`)
  }
  return { description, content: raw.slice(frontmatter[0].length).trim() }
}

export interface Config {
  scriptsDir: string
  python: string
}

export const Config: Schema<Config> = Schema.object({
  scriptsDir: Schema.string().default(BUNDLED_SCRIPTS),
  python: Schema.string().default(resolvePython()),
})

/** 把一次 Python 脚本调用渲染成模型可读文本。 */
function renderRun(_args: unknown, value: { ok: boolean; output: string; error?: string }) {
  const body = value.output.trim() || '(no output)'
  const tail = value.error ? `\n[stderr] ${value.error.trim()}` : ''
  return [{ type: 'text' as const, text: `${body}${tail}` }]
}

const RUN_OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      ok: { type: 'boolean', required: true },
      output: { type: 'string', required: true },
      error: { type: 'string' },
    },
  },
  render: renderRun,
}

export function apply(ctx: Context, config: Config) {
  const scriptsDir = config.scriptsDir
  const pythonBin = config.python || resolvePython()

  // ---- Skill：走 ctx.skills 标准 provider（source=bundled / rank=BUNDLED_SKILL_RANK / resourceBase / locator）----
  // 说明书随包发布，frontmatter 单一真相源，沿用官方 dsh-skill-office 的 registerProvider 模式。
  ctx.skills.registerProvider(control => {
    const skill = readSkill()
    const directory = path.join(BUNDLED_ASSETS, SKILL_NAME)
    const candidate: SkillCandidate = {
      name: SKILL_NAME,
      description: skill.description,
      invocation: { modelInvocable: true, userInvocable: true },
      provider: SKILL_PROVIDER,
      source: 'bundled',
      rank: BUNDLED_SKILL_RANK,
      resourceBase: { kind: 'directory', path: directory.split(path.sep).join('/') },
      locator: SKILL_FILE,
    }
    return {
      name: SKILL_PROVIDER,
      async list() {
        return { candidates: [candidate], complete: true }
      },
      async get() {
        try {
          const fresh = readSkill()
          return { name: candidate.name, description: fresh.description, invocation: candidate.invocation,
            source: candidate.source, provider: candidate.provider, resourceBase: candidate.resourceBase,
            content: fresh.content }
        } catch (error) {
          control.invalidate()
          throw error
        }
      },
    }
  })

  // 常驻引导段：让模型从第一轮就知道"训练任务先加载 model-training 技能"。走 ctx.systemPrompt 总线。
  ctx.systemPrompt.section({
    name: 'lightdl:bootstrap',
    order: 121,
    text: [
      'LightDL training workflow is available in this session.',
      'When the user asks to train, fine-tune, evaluate, deploy inference for a model, or asks about experiment progress/results, call the `skill` tool with name "model-training" FIRST, then follow its guidance and use the `lightdl_*` tools (fetch_dataset / setup_experiment / split / make_scorer / trial / status / infer / dashboard / finalize).',
      'Do not skip the experiment skeleton: an isolated git repo, a deterministic prepare.py scorer, recorded trials, and a single holdout reveal at finalize. Tools are a menu you choose from — no fixed order — but the three guardrails (scoring isolation, budget cap, result verification) are enforced by code.',
    ].join('\n'),
    interpolate: false,
  })

  console.log('[lightdl-tools] plugin loaded; scriptsDir=' + scriptsDir + '; skill=' + SKILL_NAME + '; python=' + pythonBin)

  /**
   * 解析本次调用的可信工作目录与沙箱策略——全部走总线，不信任模型传来的路径：
   * - cwd 来自 ctx.workingDirectory.ensure(agent)，即 account 工作区闸校验过的 session 目录；
   * - 可选 subdir 只能是该目录下的相对子路径，且经 containment 校验（防越权写出租户 roots）；
   * - 写面由 ctx.sandboxPolicy.resolve + ctx.sandbox.confine 收归（与 account 的 terminal-fenced 同源）。
   */
  async function resolveExec(exec: { agent?: unknown; signal: AbortSignal }, subdir?: string) {
    const agent = exec.agent as Parameters<typeof ctx.workingDirectory.ensure>[0] | undefined
    if (agent === undefined) {
      throw new ToolArgsError(['lightdl: no agent in tool context; cannot resolve a tenant-safe workspace'])
    }
    const root = await ctx.workingDirectory.ensure(agent, exec.signal)
    let cwd = root
    if (subdir) {
      // containment 复用文件系统总线的 canonical resolve/contains：像 dsh-tool-fs 一样，
      // 既支持尚不存在的目标目录，又能挡住符号链接逃逸，不再手写 isAbsolute/startsWith。
      const rootTarget = await ctx.fs.resolve(root, { signal: exec.signal })
      const subTarget = await ctx.fs.resolve(subdir, { cwd: root, signal: exec.signal })
      if (!ctx.fs.contains(rootTarget, subTarget)) {
        throw new ToolArgsError([
          `lightdl: subdir "${subdir}" escapes the session workspace.`,
          `cwd / subdir must be a RELATIVE path inside the session workspace: ${root}`,
          'Do not pass absolute paths or ../ outside it. Use lightdl_setup_experiment to create an experiment under this workspace first.',
        ].join('\n'))
      }
      // subprocess 的 cwd 仍用本地拼接：与 ensure() 返回的 spelling 一致，零行为回归。
      cwd = path.resolve(root, subdir)
    }
    const policy = ctx.sandboxPolicy.resolve({ session: agent.session })
    return { cwd, root, policy }
  }

  /** 校验相对落盘目标不越出给定目录（走 fs 总线 canonical 解析，挡绝对路径与 .. / 符号链接逃逸）。 */
  async function assertInside(base: string, rel: string, signal: AbortSignal) {
    const baseTarget = await ctx.fs.resolve(base, { signal })
    const destTarget = await ctx.fs.resolve(rel, { cwd: base, signal })
    if (!ctx.fs.contains(baseTarget, destTarget)) {
      throw new ToolArgsError([
        `lightdl: destination "${rel}" escapes the workspace.`,
        `dest must be a RELATIVE path inside: ${base}`,
      ].join('\n'))
    }
  }

  /**
   * 通用执行器：用 ctx.subprocess 跑一个 Python 脚本，argv 经 ctx.sandbox.confine 收归写面。
   * - script: 脚本文件名（相对 scriptsDir，包内资产，非模型可控）
   * - positional/flags: 工具自己拼的确定性参数，不来自任意路径
   * - subdir: 相对 session 工作区的实验子目录（可选，经 containment 校验）
   */
  async function runScript(
    script: string,
    positional: string[],
    flags: Record<string, string | number | boolean | undefined>,
    exec: { agent?: unknown; signal: AbortSignal },
    subdir?: string,
    cwdFlag?: string,
  ) {
    const { cwd, root, policy } = await resolveExec(exec, subdir)
    // 提前校验 cwd 是否存在：否则 ctx.subprocess.spawn 会把「cwd 不存在」报成
    // 「python ENOENT」，误导模型以为解释器坏了转而手工折腾环境。
    if (!existsSync(cwd)) {
      throw new ToolArgsError([
        `lightdl: experiment directory does not exist: ${cwd}`,
        `It is resolved from the RELATIVE cwd/subdir argument against the session workspace: ${root}`,
        'Check the relative path, or call lightdl_setup_experiment first to create the experiment inside this workspace.',
      ].join('\n'))
    }
    let argv: string[] = [pythonBin, `${scriptsDir}/${script}`, ...positional]
    // 某些脚本（setup_experiment.py）需要显式 --workspace：这里注入的是总线解析出的可信 cwd，
    // 绝不使用模型传来的绝对路径，因此仍受租户工作区闸约束。
    if (cwdFlag) argv.push(`--${cwdFlag}`, cwd)
    for (const [k, v] of Object.entries(flags)) {
      if (v === undefined || v === '') continue
      if (typeof v === 'boolean') {
        if (v) argv.push(`--${k}`)
      } else {
        argv.push(`--${k}`, String(v))
      }
    }
    // 写面收归：复用沙箱服务，与终端围栏同源。danger-full-access 时无需包装。
    if (policy.mode !== 'danger-full-access') {
      argv = (await ctx.sandbox.confine(argv, { ...policy, mode: policy.mode }, exec.signal)).argv
    }
    const handle = ctx.subprocess.spawn({
      argv,
      cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: 256 * 1024 },
        stderr: { maxBytes: 64 * 1024 },
      },
      graceMs: 5000,
      signal: exec.signal,
    })
    const { exitCode } = await handle.done
    // readFrom() 返回 { text, nextOffset, lossy, spillPath? }，取 .text。
    const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
    const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
    return { ok: exitCode === 0, output: stdout, error: stderr }
  }

  // ---- 工具菜单：与 Python 脚本一一对应，无顺序、无编排。路径参数一律相对 session 工作区 ----

  ctx.tools.register(defineTool({
    name: 'lightdl_setup_experiment',
    description:
      'Create a new LightDL experiment skeleton: an isolated git repo with empty data/, artifacts/, a private holdout dir and scorer/ledger scaffolding. Format-agnostic — does not parse data. Use when starting a training task.',
    parameters: {
      subdir: { type: 'string', description: 'Experiment parent dir relative to the session workspace (default workspace root)' },
      name: { type: 'string', required: true, description: 'Experiment name, e.g. exp-001' },
      target: { type: 'number', description: 'Target score, default 0.9' },
      metric: { type: 'string', description: 'Metric name for ledger display, e.g. f1/accuracy/mae' },
      max_trials: { type: 'number', description: 'Trial budget, default 12' },
      budget_minutes: { type: 'number', description: 'Wall-clock budget in minutes' },
      note: { type: 'string', description: 'Free-text data source / task note' },
    },
    output: RUN_OUTPUT,
    async execute(args, exec) {
      return runScript('setup_experiment.py', [], {
        name: args.name,
        target: args.target,
        metric: args.metric,
        'max-trials': args.max_trials,
        'budget-minutes': args.budget_minutes,
        note: args.note,
      }, exec, args.subdir, 'workspace')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'lightdl_split',
    description:
      'Format-agnostic mechanical dataset splitter: split a source dir into data/train, data/valid and private holdout by file/line/block. Does not guess format. Optional — the agent may write its own split.',
    parameters: {
      cwd: { type: 'string', description: 'Experiment dir relative to the session workspace' },
      src: { type: 'string', required: true, description: 'Source directory to split (relative to experiment dir)' },
      unit: { type: 'string', description: 'Split unit: file | line | block (default file)' },
      ext: { type: 'string', description: 'File extension filter, e.g. .jsonl' },
      'block-sep': { type: 'string', description: 'Block separator for unit=block ("" = blank line)' },
      'group-by': { type: 'string', description: 'Regex to keep same-group samples together' },
      ratio: { type: 'number', description: 'Train ratio, default 0.8' },
      seed: { type: 'number', description: 'Random seed' },
    },
    output: RUN_OUTPUT,
    async execute(args, exec) {
      return runScript('split.py', [], {
        src: args.src,
        unit: args.unit,
        ext: args.ext,
        'block-sep': args['block-sep'],
        'group-by': args['group-by'],
        ratio: args.ratio,
        seed: args.seed,
      }, exec, args.cwd)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'lightdl_make_scorer',
    description:
      'Generate a prepare.py scorer skeleton with TODOs. Optional — the agent may write prepare.py directly. The scorer is the judge: it imports train.predict, computes a deterministic metric and prints SCORE_F1=<float>.',
    parameters: {
      cwd: { type: 'string', description: 'Experiment dir relative to the session workspace' },
      metric: { type: 'string', description: 'f1 | accuracy | mae | rmse | custom' },
      task: { type: 'string', description: 'classification | sequence_label | regression | custom' },
    },
    output: RUN_OUTPUT,
    async execute(args, exec) {
      return runScript('make_scorer.py', [], {
        metric: args.metric,
        task: args.task,
      }, exec, args.cwd)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'lightdl_trial',
    description:
      'Run one scored trial: isolated evaluation of the current train.py by prepare.py, verify the score, append to the ledger and tag a git commit. Call after changing train.py. All parameters optional. Holdout is NOT revealed here.',
    parameters: {
      cwd: { type: 'string', description: 'Experiment dir relative to the session workspace' },
      model: { type: 'string', description: 'Model name for this trial' },
      change: { type: 'string', description: 'What changed this round' },
      reason: { type: 'string', description: 'Why this change was made' },
      actor: { type: 'string', description: 'model | user | guardrail (default model)' },
      decision: { type: 'string', description: 'Kind of direction change, if any' },
      from: { type: 'string', description: 'Previous model, when direction changed' },
    },
    output: RUN_OUTPUT,
    async execute(args, exec) {
      return runScript('harness.py', ['trial'], {
        model: args.model,
        change: args.change,
        reason: args.reason,
        actor: args.actor,
        decision: args.decision,
        from: args.from,
      }, exec, args.cwd)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'lightdl_status',
    description:
      'Read current experiment progress as JSON: experiment id, status, best score, trial count, holdout-revealed flag, recent trials and decisions. Use when the user asks for progress or to restore context.',
    parameters: {
      cwd: { type: 'string', description: 'Experiment dir relative to the session workspace' },
    },
    output: RUN_OUTPUT,
    async execute(args, exec) {
      return runScript('harness.py', ['status'], {}, exec, args.cwd)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'lightdl_finalize',
    description:
      'Finish the experiment: the ONE-TIME holdout reveal. Injects the isolated holdout, computes the final score, writes the conclusion and locks the experiment. Only call when actually done — holdout can be revealed once.',
    parameters: {
      cwd: { type: 'string', description: 'Experiment dir relative to the session workspace' },
      conclusion: { type: 'string', required: true, description: 'One-line conclusion: succeeded/failed, blocker, next step' },
    },
    output: RUN_OUTPUT,
    async execute(args, exec) {
      return runScript('harness.py', ['finalize'], {
        conclusion: args.conclusion,
      }, exec, args.cwd)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'lightdl_infer',
    description:
      'Run inference with the trained model: single item, batch file, or interactive. Loads weights from artifacts/ and calls the agent-written predict(row). Model deployment / serving tool.',
    parameters: {
      cwd: { type: 'string', description: 'Experiment dir relative to the session workspace' },
      input: { type: 'string', description: 'Single JSON input, e.g. {"text":"..."}' },
      input_file: { type: 'string', description: 'Batch input file relative to experiment dir (jsonl)' },
      output_file: { type: 'string', description: 'Batch output file relative to experiment dir' },
      module: { type: 'string', description: 'Module exposing predict(row), e.g. predict.py' },
      line_format: { type: 'string', description: 'json | raw (default json)' },
    },
    output: RUN_OUTPUT,
    async execute(args, exec) {
      return runScript('infer.py', [], {
        input: args.input,
        'input-file': args.input_file,
        'output-file': args.output_file,
        module: args.module,
        'line-format': args.line_format,
      }, exec, args.cwd)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'lightdl_dashboard',
    description:
      'Start (or reuse) the local SwanLab offline dashboard for this experiment and print PANEL_URL=http://127.0.0.1:<port>/. Reply with that link: clicking it opens the dashboard inside the DSH right-sidebar browser tab (iframe). SwanLab is the built-in open-source dashboard, so no chart/UI code is needed. Prerequisites: run at least one lightdl_trial first. Each trial injects LIGHTDL_SWAN_DIR/RUN/PROJECT into prepare.py, which writes the local swanlog/ and the swanlog/runs.swanlab SQLite index that swanlab watch reads; bypassing lightdl_trial with hand-written prepare.py or SwanLab logging leaves that index missing and the dashboard cannot start. The cwd argument must be a RELATIVE path to the experiment inside the session workspace, never an absolute path. If this tool reports a workspace escape or a missing directory, fix the relative cwd and retry (use lightdl_setup_experiment if the experiment does not exist yet) rather than launching swanlab watch by hand. Dependencies (swanlab[dashboard], including swanboard) are already installed in the plugin uv venv.',
    parameters: {
      cwd: { type: 'string', description: 'Experiment dir relative to the session workspace' },
      port: { type: 'number', description: 'Dashboard port, default 5092' },
    },
    output: RUN_OUTPUT,
    async execute(args, exec) {
      return runScript('dashboard.py', [], { port: args.port }, exec, args.cwd)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'lightdl_fetch_dataset',
    description:
      'Fetch a dataset over the network into the session workspace. Two modes: (1) search — query the HuggingFace Hub public datasets API to find dataset IDs; (2) download — fetch a direct http(s) URL, or hf://<owner>/<repo> to download all files of a HuggingFace dataset repo, into a RELATIVE dest path inside the session workspace. Optional proxy (e.g. http://127.0.0.1:11888) applies only to this request; DSH default networking does not need to be changed. Optional extract unpacks .zip/.tar.gz archives with zip-slip protection. Private/loopback hosts are blocked and download size is capped. Format-agnostic: this only places files in the workspace; splitting and scoring remain with the agent.',
    parameters: {
      mode: { type: 'string', description: 'search | download (default download, or search when query is given)' },
      query: { type: 'string', description: 'Keywords for mode=search' },
      url: { type: 'string', description: 'Direct http(s) URL or hf://<owner>/<repo> for mode=download' },
      dest: { type: 'string', description: 'Destination RELATIVE to the experiment dir inside the session workspace (default data/raw)' },
      proxy: { type: 'string', description: 'Optional single-request HTTP(S) proxy URL, e.g. http://127.0.0.1:11888' },
      limit: { type: 'number', description: 'Max search results 1-20 (default 8)' },
      max_bytes: { type: 'number', description: 'Max download bytes (default 200MB, hard cap 1GB)' },
      extract: { type: 'boolean', description: 'Auto-extract zip/tar.gz archives' },
      cwd: { type: 'string', description: 'Experiment dir relative to the session workspace' },
    },
    output: RUN_OUTPUT,
    async execute(args, exec) {
      const mode = args.mode || (args.query ? 'search' : 'download')
      if (mode !== 'search' && mode !== 'download') {
        throw new ToolArgsError(['lightdl: mode must be "search" or "download"'])
      }
      if (mode === 'download') {
        const { cwd } = await resolveExec(exec, args.cwd)
        await assertInside(cwd, args.dest || 'data/raw', exec.signal)
      }
      return runScript('fetch_dataset.py', [], {
        mode,
        query: args.query,
        url: args.url,
        dest: args.dest,
        proxy: args.proxy,
        limit: args.limit,
        'max-bytes': args.max_bytes,
        extract: args.extract,
      }, exec, args.cwd)
    },
  }))
}
