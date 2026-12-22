import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-system-prompt'
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export const name = 'lightdl-tools'

// 依赖：tools 注册表 + subprocess 服务 + skills 注册表 + 系统提示词服务。
export const inject = ['tools', 'subprocess', 'skills', 'systemPrompt']

// 插件包自带的目录：按模块自身位置解析，不依赖任何绝对路径。
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLED_SCRIPTS = path.join(PACKAGE_ROOT, 'scripts')

const SKILL_NAME = 'model-training'
const SKILL_DESCRIPTION = '模型训练/微调/推理/实验管理时使用：传统轻量模型（分类、NER、检测、CV）与小参数 LLM 的 LoRA/QLoRA/SFT 微调。讲清 8 个 lightdl_* 工具这个菜单、实验骨架、三道护栏与目录约定。用户说「训练一个模型」「跑个实验」「CPU 微调」「部署推理」「看看训练到哪了」「收工」时加载。'
const SKILL_FILE = path.join(PACKAGE_ROOT, 'skills', 'model-training', 'SKILL.md')

/** 从 SKILL.md 的 YAML frontmatter 里取正文（frontmatter 只用于文件系统 provider，运行时注册用显式 description）。 */
function readSkillBody(): string {
  const raw = readFileSync(SKILL_FILE, 'utf8')
  const m = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u.exec(raw)
  return (m ? raw.slice(m[0].length) : raw).trim()
}

export interface Config {
  scriptsDir: string
  workspace: string
}

// 默认值写在 schema 里；不同部署可在 cordis.patch.yml 的 config 覆盖。
export const Config: Schema<Config> = Schema.object({
  scriptsDir: Schema.string().default(BUNDLED_SCRIPTS),
  workspace: Schema.string().default(process.cwd()),
})

/** 把一次 Python 脚本调用渲染成模型可读文本：stdout + 可选 stderr。 */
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
  const defaultWorkspace = config.workspace

  // ---- 配套 Skill：注册说明书，让模型在训练任务上知道"有这套骨架、该用这些工具" ----
  // 内容随包发布，激活时读一次。rank 250（runtime），同名用户级技能会被它盖过，项目级仍可覆盖。
  const skillBody = readSkillBody()
  ctx.skills.register({
    name: SKILL_NAME,
    description: SKILL_DESCRIPTION,
    source: 'runtime',
    provider: 'lightdl-tools',
    content: skillBody,
  })

  // 常驻引导段：让模型从第一轮就知道"训练任务先加载 model-training 技能"，
  // 不必等它自己猜到有个 skill 可用。order 121 = persona 之后、策略/工具之前。
  ctx.systemPrompt.section({
    name: 'lightdl:bootstrap',
    order: 121,
    text: [
      'LightDL training workflow is available in this session.',
      'When the user asks to train, fine-tune, evaluate, deploy inference for a model, or asks about experiment progress/results, call the `skill` tool with name "model-training" FIRST, then follow its guidance and use the `lightdl_*` tools (setup_experiment / split / make_scorer / trial / status / infer / dashboard / finalize).',
      'Do not skip the experiment skeleton: an isolated git repo, a deterministic prepare.py scorer, recorded trials, and a single holdout reveal at finalize. Tools are a menu you choose from — no fixed order — but the three guardrails (scoring isolation, budget cap, result verification) are enforced by code.',
    ].join('\n'),
    interpolate: false,
  })

  console.log('[lightdl-tools] plugin loaded; scriptsDir=' + scriptsDir + '; skill=' + SKILL_NAME)

  /**
   * 通用执行器：用 ctx.subprocess 跑一个 Python 脚本，收集有界输出。
   * - script: 脚本文件名（相对 scriptsDir）
   * - positional: 前缀位置参数，如 harness.py 的子命令 ['trial']
   * - flags: --key value 形式的命名参数
   * - cwd: 子进程工作目录（默认 defaultWorkspace）
   * 工具脚本是单一真相源；本插件只做"注册 + 转发参数 + 回传输出"，零编排。
   */
  async function runScript(
    script: string,
    positional: string[],
    flags: Record<string, string | number | boolean | undefined>,
    exec: { signal: AbortSignal },
    cwd?: string,
  ) {
    const argv: string[] = ['python3', `${scriptsDir}/${script}`, ...positional]
    for (const [k, v] of Object.entries(flags)) {
      if (v === undefined || v === '') continue
      if (typeof v === 'boolean') {
        if (v) argv.push(`--${k}`)
      } else {
        argv.push(`--${k}`, String(v))
      }
    }
    const handle = ctx.subprocess.spawn({
      argv,
      cwd: cwd || defaultWorkspace,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: 256 * 1024 },
        stderr: { maxBytes: 64 * 1024 },
      },
      graceMs: 5000,
      signal: exec.signal,
    })
    const { exitCode } = await handle.done
    // readFrom() 返回 { text, nextOffset, lossy, spillPath? }，必须取 .text——
    // 直接把对象塞进 output 会触发工具的 string schema 校验错误。
    const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
    const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
    return { ok: exitCode === 0, output: stdout, error: stderr }
  }

  // ---- 工具菜单：与 Python 脚本一一对应，无顺序、无编排 ----

  ctx.tools.register(defineTool({
    name: 'lightdl_setup_experiment',
    description:
      'Create a new LightDL experiment skeleton: an isolated git repo with empty data/, artifacts/, a private holdout dir and scorer/ledger scaffolding. Format-agnostic — does not parse data. Use when starting a training task.',
    parameters: {
      workspace: { type: 'string', description: 'Absolute workspace path (defaults to configured workspace)' },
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
        workspace: args.workspace || defaultWorkspace,
        name: args.name,
        target: args.target,
        metric: args.metric,
        'max-trials': args.max_trials,
        'budget-minutes': args.budget_minutes,
        note: args.note,
      }, exec)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'lightdl_split',
    description:
      'Format-agnostic mechanical dataset splitter: split a source dir into data/train, data/valid and private holdout by file/line/block. Does not guess format. Optional — the agent may write its own split.',
    parameters: {
      src: { type: 'string', required: true, description: 'Source directory to split' },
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
      }, exec)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'lightdl_make_scorer',
    description:
      'Generate a prepare.py scorer skeleton with TODOs. Optional — the agent may write prepare.py directly. The scorer is the judge: it imports train.predict, computes a deterministic metric and prints SCORE_F1=<float>.',
    parameters: {
      cwd: { type: 'string', description: 'Experiment directory to generate prepare.py in' },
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
      cwd: { type: 'string', description: 'Experiment directory (defaults to configured workspace)' },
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
      cwd: { type: 'string', description: 'Experiment directory (defaults to configured workspace)' },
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
      cwd: { type: 'string', description: 'Experiment directory (defaults to configured workspace)' },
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
      cwd: { type: 'string', description: 'Experiment directory (defaults to configured workspace)' },
      input: { type: 'string', description: 'Single JSON input, e.g. {"text":"..."}' },
      input_file: { type: 'string', description: 'Batch input file (jsonl)' },
      output_file: { type: 'string', description: 'Batch output file' },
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
      'Start (or reuse) the local SwanLab offline dashboard for this experiment and print its URL (PANEL_URL=http://127.0.0.1:<port>/). Reply with that link: clicking it opens the dashboard inside the DSH right-sidebar browser tab (iframe). Use after at least one trial exists.',
    parameters: {
      cwd: { type: 'string', description: 'Experiment directory (defaults to configured workspace)' },
      port: { type: 'number', description: 'Dashboard port, default 5092' },
    },
    output: RUN_OUTPUT,
    async execute(args, exec) {
      return runScript('dashboard.py', [], { port: args.port }, exec, args.cwd)
    },
  }))
}
