// AUTO-GENERATED from src/index.ts by build.mjs — do not edit directly.
import { SandboxUnavailableError, classifyRunnerFailure, isRunnerSpawnFailure } from '@deepseek-ai/dsh-sandbox';
import Schema from '@deepseek-ai/schemastery';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { BUNDLED_SKILL_RANK } from '@deepseek-ai/dsh-skill';
import { parse as parseYaml } from 'yaml';
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, accessSync, statSync, readdirSync, constants } from 'node:fs';
import { execFile } from 'node:child_process';
import http from 'node:http';
import { promisify } from 'node:util';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const execFileAsync = promisify(execFile);
// 侧栏 SwanLab 面板使用的运行期状态（仅内存缓存，不是会话真相源）。
const recentWorkspaceDirs = [];
const dashboardStartJobs = new Map();
// 每个 swanlog 目录由独立 swanlab watch 进程服务；有界端口池 + LRU 回收，避免空间一多就爆进程。
const spaceServers = new Map();
const SPACE_PORT_BASE = 5092;
const MAX_SPACE_SERVERS = 8;
// 导入的实验空间与当前选中项按用户持久化在 DSH_HOME（与 account/db 同根），不写插件安装目录。
const IMPORTS_FILE = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'dsh-plugin-lightdl', 'imports.json');
function normalizePaths(value) {
    return Array.isArray(value)
        ? value.filter((p) => typeof p === 'string' && path.isAbsolute(p))
        : [];
}
function readImportsStore() {
    try {
        const parsed = JSON.parse(readFileSync(IMPORTS_FILE, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const obj = parsed;
            if (obj.version === 2 && obj.imports && typeof obj.imports === 'object' && !Array.isArray(obj.imports)) {
                const active = {};
                if (obj.active && typeof obj.active === 'object' && !Array.isArray(obj.active)) {
                    for (const [k, v] of Object.entries(obj.active)) {
                        if (v && typeof v === 'object' && typeof v.cwd === 'string') {
                            active[k] = { cwd: v.cwd, experiment: String(v.experiment || '') };
                        }
                    }
                }
                const imports = {};
                for (const [k, v] of Object.entries(obj.imports)) {
                    imports[k] = normalizePaths(v);
                }
                return { version: 2, imports, active };
            }
            // v1 兼容：顶层 { "<userKey>": ["/abs/space", ...] }
            const imports = {};
            for (const [k, v] of Object.entries(obj)) {
                if (Array.isArray(v))
                    imports[k] = normalizePaths(v);
            }
            return { version: 2, imports, active: {} };
        }
    }
    catch { /* 首次运行或文件损坏：按空表处理 */ }
    return { version: 2, imports: {}, active: {} };
}
function writeImportsStore(store) {
    mkdirSync(path.dirname(IMPORTS_FILE), { recursive: true });
    const tmp = `${IMPORTS_FILE}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    renameSync(tmp, IMPORTS_FILE);
}
// P1-4：进程内 Promise 队列串行化 imports.json 的读-改-写，
// 避免多标签页同时导入/取消/切换选中项时互相覆盖（不引入文件锁，规避 atomic-write 锁超时）。
let storeQueue = Promise.resolve();
function withStoreLock(fn) {
    const task = storeQueue.then(fn, fn);
    storeQueue = task.then(() => undefined, () => undefined);
    return task;
}
function mutateStore(fn) {
    return withStoreLock(() => {
        const store = readImportsStore();
        fn(store);
        writeImportsStore(store);
    });
}
function importedPaths(userKey) {
    return normalizePaths(readImportsStore().imports[userKey]);
}
function activeSelection(userKey) {
    const item = readImportsStore().active[userKey];
    return item && path.isAbsolute(item.cwd) ? item : null;
}
function setActiveSelection(userKey, active) {
    return mutateStore(store => {
        if (active && path.isAbsolute(active.cwd)) {
            store.active[userKey] = { cwd: active.cwd, experiment: active.experiment || '' };
        }
        else {
            delete store.active[userKey];
        }
    });
}
function rememberWorkspaceDir(...dirs) {
    for (const dir of [...dirs].reverse()) {
        if (!dir || !dir.startsWith(path.parse(dir).root))
            continue;
        const i = recentWorkspaceDirs.indexOf(dir);
        if (i !== -1)
            recentWorkspaceDirs.splice(i, 1);
        recentWorkspaceDirs.unshift(dir);
    }
    recentWorkspaceDirs.length = Math.min(recentWorkspaceDirs.length, 16);
}
function probeLocalHttp(url, timeoutMs = 1500) {
    return new Promise(resolve => {
        const req = http.get(url, { timeout: timeoutMs }, res => {
            res.resume();
            resolve(res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 400);
        });
        req.on('timeout', () => { req.destroy(); resolve(false); });
        req.on('error', () => resolve(false));
    });
}
/** 有界广度扫描候选工作区（最多访问 1500 个目录、深度 4），找出含 swanlog/ 的实验目录。 */
function discoverSwanlogCandidates(extraSeeds = []) {
    const skip = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.cache', 'dist', 'build', '.tox']);
    const out = new Map();
    const queue = [];
    const seeds = [...recentWorkspaceDirs, process.cwd(), ...extraSeeds];
    for (const seed of seeds) {
        if (seed && !queue.some(q => q.dir === seed))
            queue.push({ dir: seed, depth: 0 });
    }
    let visited = 0;
    while (queue.length > 0 && visited < 1500 && out.size < 30) {
        const { dir, depth } = queue.shift();
        visited++;
        const swanlogDir = path.join(dir, 'swanlog');
        const hasIndex = existsSync(path.join(swanlogDir, 'runs.swanlab'));
        const hasSwanlog = hasIndex || existsSync(swanlogDir);
        if (hasSwanlog && !out.has(dir))
            out.set(dir, { cwd: dir, hasIndex });
        if (depth >= 4)
            continue;
        let entries = [];
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const ent of entries) {
            if (!ent.isDirectory() || ent.isSymbolicLink())
                continue;
            if (skip.has(ent.name) || ent.name.startsWith('.'))
                continue;
            queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
        }
    }
    // 带 SQLite 索引（能正常出图）的目录排在前面
    return [...out.values()].sort((a, b) => Number(b.hasIndex) - Number(a.hasIndex));
}
function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
}
async function readJsonBody(req, maxBytes = 16384) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buf.length;
        if (size > maxBytes)
            throw new Error('request body too large');
        chunks.push(buf);
    }
    if (chunks.length === 0)
        return {};
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('JSON body must be an object');
    }
    return parsed;
}
export const name = 'dsh-easy-train';
// 全部交互走 cordis 总线：注册表、子进程、技能、系统提示、工作区、沙箱策略、沙箱。
// 不再自己解析 cwd、不再自己拼绝对路径、不再自己判定租户写面——这些都有现成服务。
export const inject = [
    'tools', 'subprocess', 'skills', 'systemPrompt',
    'workingDirectory', 'sandboxPolicy', 'sandbox', 'fs',
];
// 插件包自带目录：按模块自身位置解析，不依赖任何绝对路径。
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLED_SCRIPTS = path.join(PACKAGE_ROOT, 'scripts');
const BUNDLED_ASSETS = path.join(PACKAGE_ROOT, 'assets');
// Python 运行时：优先用包内 uv 管理的 .venv（不污染系统 Python）。
const VENV_PYTHON = process.platform === 'win32'
    ? path.join(PACKAGE_ROOT, '.venv', 'Scripts', 'python.exe')
    : path.join(PACKAGE_ROOT, '.venv', 'bin', 'python');
function resolvePython() {
    if (existsSync(VENV_PYTHON))
        return VENV_PYTHON;
    return '';
}
function isExecutable(file) {
    try {
        accessSync(file, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
        return true;
    }
    catch {
        return false;
    }
}
function findUvBinary() {
    const exe = process.platform === 'win32' ? 'uv.exe' : 'uv';
    const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
    for (const dir of dirs) {
        const candidate = path.join(dir, exe);
        if (isExecutable(candidate))
            return candidate;
    }
    const home = os.homedir();
    for (const candidate of [
        path.join(home, '.local', 'bin', exe),
        path.join(home, '.cargo', 'bin', exe),
        path.join('/opt/homebrew/bin', exe),
        path.join('/usr/local/bin', exe),
    ]) {
        if (isExecutable(candidate))
            return candidate;
    }
    return undefined;
}
let venvBootstrap;
/**
 * 自动解析/准备 Python 解释器，绝不静默回退到缺依赖的系统 python3：
 * 1. config.python 显式指定时优先使用；
 * 2. 包目录下已有 uv 管理的 .venv 时直接复用；
 * 3. 全新安装（npm/git）没有 .venv 时，首次调用工具前执行一次 `uv sync --frozen --project <包目录>` 自动创建。
 *    不在 apply() 阶段同步执行，避免首次装机下载依赖阻塞 DSH 启动；失败后清空缓存 Promise 允许重试。
 */
async function ensurePython(configured) {
    if (configured.trim() !== '')
        return configured;
    if (existsSync(VENV_PYTHON))
        return VENV_PYTHON;
    if (venvBootstrap === undefined) {
        venvBootstrap = (async () => {
            const uv = findUvBinary();
            if (uv === undefined) {
                throw new Error([
                    `lightdl: 插件 Python 环境尚未初始化（缺少 ${VENV_PYTHON}），且 PATH 与常见位置均未找到 uv。`,
                    '请先安装 uv（https://docs.astral.sh/uv/getting-started/installation/），然后重试本工具；或在插件 config.python 中指定已安装依赖的解释器路径。',
                ].join('\n'));
            }
            try {
                await execFileAsync(uv, ['sync', '--frozen', '--project', PACKAGE_ROOT], {
                    timeout: 20 * 60 * 1000,
                    maxBuffer: 8 * 1024 * 1024,
                    windowsHide: true,
                    env: { ...process.env, UV_NO_PROGRESS: '1' },
                });
            }
            catch (error) {
                const err = error;
                const detail = (err.stderr || err.stdout || err.message || String(error)).trim().slice(-2000);
                throw new Error([
                    `lightdl: 首次自动创建 Python 环境失败（uv sync --frozen --project "${PACKAGE_ROOT}"）。`,
                    detail ? `[uv 输出尾部]\n${detail}` : '',
                    '请检查网络/uv 状态后重试，或在插件目录手动执行 uv sync 后重试。',
                ].filter(Boolean).join('\n'));
            }
            if (!existsSync(VENV_PYTHON)) {
                throw new Error(`lightdl: uv sync 执行完成但未找到解释器 ${VENV_PYTHON}，请检查 uv Python 环境配置。`);
            }
            return VENV_PYTHON;
        })().catch(error => {
            venvBootstrap = undefined;
            throw error;
        });
    }
    return venvBootstrap;
}
const SKILL_NAME = 'model-training';
const SKILL_PROVIDER = 'dsh-easy-train';
// description 由 SKILL.md frontmatter 提供（单一真相源），不在代码里重复一份。
const SKILL_FILE = path.join(BUNDLED_ASSETS, SKILL_NAME, 'SKILL.md');
/** 解析 SKILL.md：frontmatter 用公共 yaml 库（与官方 dsh-skill-office 同款），不手写解析器。 */
function readSkill() {
    const raw = readFileSync(SKILL_FILE, 'utf8');
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw);
    if (!frontmatter?.[1])
        throw new Error(`dsh-easy-train: ${SKILL_FILE} has no YAML frontmatter`);
    const metadata = parseYaml(frontmatter[1]);
    const description = metadata && typeof metadata === 'object' && 'description' in metadata
        ? metadata.description
        : undefined;
    if (typeof description !== 'string' || description.length === 0) {
        throw new Error(`dsh-easy-train: ${SKILL_FILE} has no description`);
    }
    return { description, content: raw.slice(frontmatter[0].length).trim() };
}
export const Config = Schema.object({
    scriptsDir: Schema.string().default(BUNDLED_SCRIPTS),
    python: Schema.string().default(''),
});
/** 把一次 Python 脚本调用渲染成模型可读文本。非零退出显式打标，避免被当成“空结果”。 */
function renderRun(_args, value) {
    const body = value.output.trim() || '(no output)';
    const tail = value.error ? `\n[stderr] ${value.error.trim()}` : '';
    const head = value.ok ? '' : `[FAILED exit=${value.exitCode ?? '?'}]\n`;
    return [{ type: 'text', text: `${head}${body}${tail}` }];
}
const RUN_OUTPUT = {
    schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
            ok: { type: 'boolean', required: true },
            output: { type: 'string', required: true },
            error: { type: 'string' },
            exitCode: { type: 'number' },
        },
    },
    render: renderRun,
};
/**
 * 沙箱后端不可用时的专用错误：保留 SANDBOX_UNAVAILABLE 错误码，但把“该怎么办”说清楚，
 * 避免模型对着裸的 `sandbox-exec: sandbox_apply: Operation not permitted` 反复猜、
 * 甚至绕开 lightdl 去用 bash / cua_run_code 手写训练脚本。
 */
class SandboxUnavailableHint extends SandboxUnavailableError {
    constructor(mode, detail) {
        super(mode, detail);
        this.message = [
            `lightdl: 沙箱后端在本机不可用，脚本没有跑起来（这不是参数或脚本错误，原样重试不会成功）。`,
            `当前会话权限是 "${mode}"，lightdl_* 会把 Python 脚本包进系统沙箱（macOS Seatbelt / sandbox-exec）执行；本机沙箱拒绝了执行：${detail}`,
            '请让用户把会话权限切到 danger-full-access（会话里输入 /permission danger-full-access），切完后再重试同一个 lightdl_* 调用——该模式下 lightdl 不再包沙箱，可直接运行。',
            '在切换之前不要改用 bash / cua_run_code 手写下载或训练脚本绕过 lightdl：那样会丢掉实验账本、评分隔离和 holdout 机制。',
        ].join('\n');
    }
}
export function apply(ctx, config) {
    const scriptsDir = config.scriptsDir;
    // ---- Skill：走 ctx.skills 标准 provider（source=bundled / rank=BUNDLED_SKILL_RANK / resourceBase / locator）----
    // 说明书随包发布，frontmatter 单一真相源，沿用官方 dsh-skill-office 的 registerProvider 模式。
    ctx.skills.registerProvider(control => {
        const skill = readSkill();
        const directory = path.join(BUNDLED_ASSETS, SKILL_NAME);
        const candidate = {
            name: SKILL_NAME,
            description: skill.description,
            invocation: { modelInvocable: true, userInvocable: true },
            provider: SKILL_PROVIDER,
            source: 'bundled',
            rank: BUNDLED_SKILL_RANK,
            resourceBase: { kind: 'directory', path: directory.split(path.sep).join('/') },
            locator: SKILL_FILE,
        };
        return {
            name: SKILL_PROVIDER,
            async list() {
                return { candidates: [candidate], complete: true };
            },
            async get() {
                try {
                    const fresh = readSkill();
                    return { name: candidate.name, description: fresh.description, invocation: candidate.invocation,
                        source: candidate.source, provider: candidate.provider, resourceBase: candidate.resourceBase,
                        content: fresh.content };
                }
                catch (error) {
                    control.invalidate();
                    throw error;
                }
            },
        };
    });
    // 常驻引导段：让模型从第一轮就知道"训练任务先加载 model-training 技能"。走 ctx.systemPrompt 总线。
    ctx.systemPrompt.section({
        name: 'dsh-easy-train:bootstrap',
        order: 121,
        text: [
            'LightDL training workflow is available in this session.',
            'When the user asks to train, fine-tune, evaluate, deploy inference for a model, or asks about experiment progress/results, call the `skill` tool with name "model-training" FIRST, then follow its guidance and use the `lightdl_*` tools (fetch_dataset / setup_experiment / split / make_scorer / trial / status / infer / dashboard / finalize).',
            'Do not skip the experiment skeleton: an isolated git repo, a deterministic prepare.py scorer, recorded trials, and a single holdout reveal at finalize. Tools are a menu you choose from — no fixed order — but the three guardrails (scoring isolation, budget cap, result verification) are enforced by code.',
        ].join('\n'),
        interpolate: false,
    });
    console.log('[dsh-easy-train] plugin loaded; scriptsDir=' + scriptsDir + '; skill=' + SKILL_NAME + '; python=' + (config.python || resolvePython() || 'auto(uv sync on first call)'));
    // ---- SwanLab 左侧栏面板的后端接口（仅在 web profile 存在 webServer 服务时挂载；不影响纯 headless profile）----
    function registeredWorkspacePaths() {
        try {
            const reg = ctx.get('workspaceRegistry');
            return (reg?.list() ?? []).map(w => w.path).filter((p) => typeof p === 'string' && p.length > 0);
        }
        catch {
            return [];
        }
    }
    /** 跨 session 工作区真相源：所有 session header.cwd + 官方登记工作区（含历史/当前 session）。 */
    function sessionWorkspaceDirs() {
        try {
            const sessions = ctx.get('sessions', false);
            return (sessions?.list() ?? []).map(s => s.header?.cwd).filter((p) => typeof p === 'string' && path.isAbsolute(p));
        }
        catch {
            return [];
        }
    }
    function probeJson(url, timeoutMs = 1500) {
        return new Promise(resolve => {
            const req = http.get(url, { timeout: timeoutMs }, res => {
                let body = '';
                res.setEncoding('utf8');
                res.on('data', chunk => {
                    body += chunk;
                    if (body.length > 2 * 1024 * 1024)
                        req.destroy();
                });
                res.on('end', () => {
                    if (res.statusCode !== 200)
                        return resolve(null);
                    try {
                        resolve(JSON.parse(body));
                    }
                    catch {
                        resolve(null);
                    }
                });
            });
            req.on('timeout', () => { req.destroy(); resolve(null); });
            req.on('error', () => resolve(null));
        });
    }
    /** 读取某端口 swanboard 服务的 swanlog 目录，用于端口复用与归属校验。 */
    async function probeProjectLogdir(port) {
        const data = await probeJson(`http://127.0.0.1:${port}/api/v1/project`);
        return typeof data?.data?.logdir === 'string' ? data.data.logdir : null;
    }
    /** 当前会话工作区：最近创建的普通 session 的 cwd；不参与权限判定，仅用于置顶/筛选展示。 */
    function currentSessionCwd() {
        try {
            const sessions = ctx.get('sessions', false);
            const list = (sessions?.list() ?? []).filter(s => typeof s.header?.cwd === 'string' && path.isAbsolute(s.header.cwd));
            const ordinary = list.filter(s => !s.header?.parentSession && s.header?.origin !== 'subagent' && s.header?.origin !== 'side');
            return (ordinary.length > 0 ? ordinary : list)
                .sort((a, b) => (b.header?.createdAt ?? 0) - (a.header?.createdAt ?? 0))[0]?.header?.cwd || '';
        }
        catch {
            return '';
        }
    }
    /** 身份与工作目录权限全部软取既有总线服务；account 未启用时降级为 owner 单机模式。 */
    function resolveApiScope(req, peer) {
        const account = ctx.get('dsh-easy-account', false);
        const ws = ctx.get('easy-workspace', false);
        const user = account?.userFrom ? account.userFrom(req) : null;
        const isOwner = peer?.principal?.kind === 'owner';
        if (!isOwner && !user)
            return null;
        const userName = user && typeof user === 'object' && 'username' in user && typeof user.username === 'string'
            ? user.username
            : 'owner';
        const userKey = userName === 'owner' ? 'owner' : `user:${userName}`;
        // 导入路径走 exactRoots 精确命中，不放进 BFS seeds，避免递归扫它的子树。
        const exactRoots = importedPaths(userKey);
        const seeds = [...sessionWorkspaceDirs(), ...registeredWorkspacePaths(), ...recentWorkspaceDirs, process.cwd()];
        if (user && ws?.rootsForUser) {
            const allowed = ws.rootsForUser(user); // null = 管理员不受限
            if (allowed !== null) {
                const roots = new Set(allowed);
                for (const seed of seeds) {
                    if (allowed.some(r => seed === r || seed.startsWith(r + path.sep)))
                        roots.add(seed);
                }
                return {
                    roots: [...roots],
                    exactRoots: exactRoots.filter(cwd => allowed.some(r => cwd === r || cwd.startsWith(r + path.sep))),
                    scope: 'account',
                    userKey,
                    allows: cwd => ws.canAccessCwd ? ws.canAccessCwd(user, cwd) : allowed.some(r => cwd === r || cwd.startsWith(r + path.sep)),
                };
            }
            return { roots: [...new Set(seeds)], exactRoots, scope: 'admin', userKey, allows: () => true };
        }
        return { roots: [...new Set(seeds)], exactRoots, scope: 'owner', userKey, allows: () => true };
    }
    /** 标注空间来源（自动发现 / 手动导入）与是否属于当前会话工作区。 */
    function annotateSpaces(spaces, scope, sessionCwd) {
        return spaces.map(s => ({
            ...s,
            source: scope.exactRoots.includes(s.cwd) ? 'imported' : 'auto',
            inSession: Boolean(sessionCwd && (s.cwd === sessionCwd || s.cwd.startsWith(sessionCwd + path.sep) || sessionCwd.startsWith(s.cwd + path.sep))),
        }));
    }
    /** 走 ctx.subprocess 总线执行只读空间发现脚本（stdin 传已鉴权的 roots 与 exact_roots）。 */
    async function discoverSpaces(roots, exactRoots = []) {
        const pythonBin = await ensurePython(config.python || '');
        const script = path.join(scriptsDir, 'scan_spaces.py');
        const handle = ctx.subprocess.spawn({
            argv: [pythonBin, script],
            cwd: PACKAGE_ROOT,
            stdio: {
                stdin: 'pipe',
                stdout: { maxBytes: 4 * 1024 * 1024 },
                stderr: { maxBytes: 64 * 1024 },
            },
            graceMs: 5000,
        });
        handle.stdin?.end(JSON.stringify({ roots, exact_roots: exactRoots }));
        const { exitCode } = await handle.done;
        const stdout = handle.collected.stdout?.readFrom(0).text ?? '';
        const stderr = handle.collected.stderr?.readFrom(0).text ?? '';
        if (exitCode !== 0)
            throw new Error(`scan_spaces.py failed (${exitCode}): ${stderr.trim().slice(-1000)}`);
        const parsed = JSON.parse(stdout.trim());
        return { spaces: Array.isArray(parsed.spaces) ? parsed.spaces : [], visited: parsed.visited ?? 0 };
    }
    /** 走 ctx.subprocess 总线执行只读规范校验脚本，再叠加当前用户的多租户权限判定。 */
    async function validateSpace(rawPath, scope) {
        const pythonBin = await ensurePython(config.python || '');
        const script = path.join(scriptsDir, 'validate_space.py');
        const handle = ctx.subprocess.spawn({
            argv: [pythonBin, script],
            cwd: PACKAGE_ROOT,
            stdio: {
                stdin: 'pipe',
                stdout: { maxBytes: 1024 * 1024 },
                stderr: { maxBytes: 64 * 1024 },
            },
            graceMs: 5000,
        });
        handle.stdin?.end(JSON.stringify({ path: typeof rawPath === 'string' ? rawPath : '' }));
        const { exitCode } = await handle.done;
        const stdout = handle.collected.stdout?.readFrom(0).text ?? '';
        const stderr = handle.collected.stderr?.readFrom(0).text ?? '';
        if (exitCode !== 0)
            throw new Error(`validate_space.py failed (${exitCode}): ${stderr.trim().slice(-1000)}`);
        const result = JSON.parse(stdout.trim());
        const target = result.path ? path.resolve(result.path) : '';
        const permitted = Boolean(target) && scope.allows(target);
        result.checks.push({
            id: 'permission',
            label: '当前用户有权访问该目录',
            pass: permitted,
            detail: permitted ? '' : '当前用户无权访问该目录（不在允许的工作区根目录内）',
        });
        if (!permitted)
            result.reasons.push('当前用户无权访问该目录（不在允许的工作区根目录内）');
        result.valid = result.valid && permitted;
        return result;
    }
    async function startWatch(port, swanlog, cwd) {
        let job = dashboardStartJobs.get(port);
        if (!job) {
            job = (async () => {
                const pythonBin = await ensurePython(config.python || '');
                const script = path.join(scriptsDir, 'dashboard.py');
                try {
                    const { stdout } = await execFileAsync(pythonBin, [script, '--port', String(port), '--swanlog', swanlog], {
                        cwd,
                        timeout: 90_000,
                        maxBuffer: 4 * 1024 * 1024,
                        windowsHide: true,
                        env: { ...process.env, PYTHONUNBUFFERED: '1' },
                    });
                    rememberWorkspaceDir(cwd);
                    const match = /PANEL_URL=(\S+)/.exec(stdout);
                    const pidMatch = /WATCH_PID=(\d+)/.exec(stdout);
                    return {
                        ok: true,
                        url: match?.[1] || `http://127.0.0.1:${port}/`,
                        pid: pidMatch ? Number(pidMatch[1]) : undefined,
                        log: stdout.trim(),
                    };
                }
                catch (error) {
                    const err = error;
                    const detail = [err.stdout, err.stderr].filter(Boolean).join('\n').trim()
                        || err.message || String(error);
                    return { ok: false, error: detail.slice(-3000) };
                }
            })().finally(() => { dashboardStartJobs.delete(port); });
            dashboardStartJobs.set(port, job);
        }
        const result = await job;
        if (!result.ok)
            throw new Error(String(result.error || 'dashboard start failed'));
        const url = String(result.url);
        const pid = typeof result.pid === 'number' ? result.pid : undefined;
        spaceServers.set(swanlog, { swanlog, port, url, pid, lastUsed: Date.now() });
        return { port, url, pid };
    }
    /** 按 swanlog 绑定/复用独立 watch 端口；池满时回收最久未用的空间。 */
    async function ensureSpaceServer(swanlog, cwd) {
        const normalized = path.resolve(swanlog);
        const cached = spaceServers.get(normalized);
        if (cached) {
            const live = await probeProjectLogdir(cached.port);
            if (live && path.resolve(live) === normalized) {
                cached.lastUsed = Date.now();
                return cached;
            }
            spaceServers.delete(normalized);
        }
        for (let offset = 0; offset < MAX_SPACE_SERVERS; offset++) {
            const port = SPACE_PORT_BASE + offset;
            const live = await probeProjectLogdir(port);
            if (live === null) {
                if (await probeLocalHttp(`http://127.0.0.1:${port}/`))
                    continue; // 被非 swanboard 占用
                return startWatch(port, normalized, cwd);
            }
            if (path.resolve(live) === normalized) {
                const url = `http://127.0.0.1:${port}/`;
                spaceServers.set(normalized, { swanlog: normalized, port, url, lastUsed: Date.now() });
                return { port, url };
            }
        }
        const lru = [...spaceServers.values()]
            .filter(s => s.swanlog !== normalized)
            .sort((a, b) => a.lastUsed - b.lastUsed)[0];
        if (lru) {
            if (lru.pid) {
                try {
                    process.kill(lru.pid, 'SIGTERM');
                }
                catch { /* 进程已退出 */ }
            }
            spaceServers.delete(lru.swanlog);
            return startWatch(lru.port, normalized, cwd);
        }
        throw new Error(`没有可用看板端口（${SPACE_PORT_BASE}..${SPACE_PORT_BASE + MAX_SPACE_SERVERS - 1}）`);
    }
    async function handleDashboardApi(req, res, peer) {
        const scope = resolveApiScope(req, peer);
        if (!scope) {
            sendJson(res, 403, { ok: false, error: 'owner or account login required' });
            return;
        }
        try {
            const u = new URL(req.url || '/', 'http://127.0.0.1');
            if (req.method === 'GET') {
                const hint = u.searchParams.get('sessionCwd');
                const sessionCwd = hint && path.isAbsolute(hint) && scope.allows(path.resolve(hint))
                    ? path.resolve(hint)
                    : currentSessionCwd();
                const { spaces, visited } = await discoverSpaces(scope.roots, scope.exactRoots);
                const allowedSpaces = annotateSpaces(spaces.filter(s => scope.allows(s.cwd)), scope, sessionCwd);
                const requested = u.searchParams.get('space');
                const experiment = u.searchParams.get('experiment');
                if (requested) {
                    const found = allowedSpaces.find(s => s.cwd === requested);
                    if (!found) {
                        sendJson(res, 404, { ok: false, error: '空间不存在或当前用户无权访问' });
                        return;
                    }
                    const server = await ensureSpaceServer(found.swanlog, found.cwd);
                    const experimentUrl = experiment
                        ? `${server.url}experiment/${encodeURIComponent(experiment)}/chart`
                        : undefined;
                    sendJson(res, 200, { ok: true, ...server, space: found, experimentUrl, spaces: allowedSpaces });
                    return;
                }
                const rawPort = u.searchParams.get('port') || String(SPACE_PORT_BASE);
                const port = Number(rawPort);
                if (!Number.isInteger(port) || port < 1024 || port > 65535) {
                    sendJson(res, 400, { ok: false, error: 'port must be an integer in 1024..65535' });
                    return;
                }
                const url = `http://127.0.0.1:${port}/`;
                const running = await probeLocalHttp(url);
                const savedActive = activeSelection(scope.userKey);
                const active = savedActive && allowedSpaces.some(s => s.cwd === savedActive.cwd)
                    ? savedActive
                    : null;
                sendJson(res, 200, {
                    ok: true, running, url, port,
                    spaces: allowedSpaces,
                    visited,
                    scope: scope.scope,
                    defaultSpace: allowedSpaces[0]?.cwd || '',
                    active,
                    currentSessionCwd: sessionCwd,
                    imported: importedPaths(scope.userKey).filter(cwd => scope.allows(cwd)),
                    candidates: discoverSwanlogCandidates(scope.roots),
                });
                return;
            }
            if (req.method !== 'POST') {
                res.writeHead(405, { allow: 'GET, POST' });
                res.end();
                return;
            }
            const body = await readJsonBody(req);
            const explicitPort = body.port !== undefined && body.port !== null && body.port !== '';
            const port = explicitPort ? Number(body.port) : SPACE_PORT_BASE;
            if (!Number.isInteger(port) || port < 1024 || port > 65535) {
                sendJson(res, 400, { ok: false, error: '端口必须是 1024..65535 的整数' });
                return;
            }
            const requested = typeof body.space === 'string' && body.space.trim() !== ''
                ? body.space.trim()
                : (typeof body.cwd === 'string' && body.cwd.trim() !== '' ? body.cwd.trim() : '');
            if (requested && !path.isAbsolute(requested)) {
                sendJson(res, 400, { ok: false, error: '实验目录必须是绝对路径' });
                return;
            }
            const targetCwd = requested ? path.resolve(requested) : '';
            if (targetCwd && (!scope.allows(targetCwd) || !existsSync(path.join(targetCwd, 'swanlog', 'runs.swanlab')))) {
                sendJson(res, 403, { ok: false, error: '实验目录不存在、不是 LightDL 空间或当前用户无权访问' });
                return;
            }
            // 无显式端口时按空间端口池管理；显式端口仍沿用原单端口启动路径，兼容 lightdl_dashboard 工具。
            if (targetCwd && !explicitPort) {
                const server = await ensureSpaceServer(path.join(targetCwd, 'swanlog'), targetCwd);
                const experiment = typeof body.experiment === 'string' ? body.experiment : '';
                const experimentUrl = experiment ? `${server.url}experiment/${encodeURIComponent(experiment)}/chart` : undefined;
                sendJson(res, 200, { ok: true, ...server, experimentUrl });
                return;
            }
            let fallbackCwd = targetCwd;
            if (!fallbackCwd) {
                const { spaces } = await discoverSpaces(scope.roots, scope.exactRoots);
                fallbackCwd = spaces.find(s => scope.allows(s.cwd))?.cwd || recentWorkspaceDirs[0] || process.cwd();
            }
            let job = dashboardStartJobs.get(port);
            if (!job) {
                job = (async () => {
                    const pythonBin = await ensurePython(config.python || '');
                    const script = path.join(scriptsDir, 'dashboard.py');
                    try {
                        const { stdout } = await execFileAsync(pythonBin, [script, '--port', String(port)], {
                            cwd: fallbackCwd,
                            timeout: 90_000,
                            maxBuffer: 4 * 1024 * 1024,
                            windowsHide: true,
                            env: { ...process.env, PYTHONUNBUFFERED: '1' },
                        });
                        rememberWorkspaceDir(fallbackCwd);
                        const match = /PANEL_URL=(\S+)/.exec(stdout);
                        return { ok: true, url: match?.[1] || `http://127.0.0.1:${port}/`, log: stdout.trim() };
                    }
                    catch (error) {
                        const err = error;
                        const detail = [err.stdout, err.stderr].filter(Boolean).join('\n').trim()
                            || err.message || String(error);
                        return { ok: false, error: detail.slice(-3000) };
                    }
                })().finally(() => { dashboardStartJobs.delete(port); });
                dashboardStartJobs.set(port, job);
            }
            const result = await job;
            sendJson(res, result.ok ? 200 : 400, result);
        }
        catch (error) {
            sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
    }
    /** 左栏「导入空间」：GET 只读校验，POST 校验通过后登记，DELETE 取消登记。 */
    async function handleImportApi(req, res, peer) {
        const scope = resolveApiScope(req, peer);
        if (!scope) {
            sendJson(res, 403, { ok: false, valid: false, error: 'owner or account login required' });
            return;
        }
        try {
            const u = new URL(req.url || '/', 'http://127.0.0.1');
            if (req.method === 'GET') {
                const result = await validateSpace(u.searchParams.get('path'), scope);
                sendJson(res, 200, { ok: true, ...result });
                return;
            }
            if (req.method === 'POST' || req.method === 'DELETE') {
                const body = await readJsonBody(req);
                const sessionCwd = currentSessionCwd();
                // P0-1：记住当前选中的空间/实验（刷新后恢复）；仍受当前用户工作区权限与空间存在性约束。
                if (req.method === 'POST' && body.action === 'active') {
                    const rawCwd = typeof body.cwd === 'string' ? body.cwd.trim() : '';
                    if (!rawCwd || !path.isAbsolute(rawCwd)) {
                        sendJson(res, 400, { ok: false, error: 'active.cwd 必须是绝对路径' });
                        return;
                    }
                    const cwd = path.resolve(rawCwd);
                    const experiment = typeof body.experiment === 'string' ? body.experiment : '';
                    if (!scope.allows(cwd) || !existsSync(path.join(cwd, 'swanlog', 'runs.swanlab'))) {
                        sendJson(res, 403, { ok: false, error: '空间不存在或当前用户无权访问' });
                        return;
                    }
                    await setActiveSelection(scope.userKey, { cwd, experiment });
                    sendJson(res, 200, { ok: true, active: { cwd, experiment } });
                    return;
                }
                const raw = typeof body.path === 'string' ? body.path : u.searchParams.get('path') || '';
                if (req.method === 'DELETE') {
                    const target = path.resolve(raw);
                    let exactRoots = [];
                    await mutateStore(store => {
                        const current = normalizePaths(store.imports[scope.userKey]);
                        exactRoots = current.filter(p => p !== target);
                        store.imports[scope.userKey] = exactRoots;
                    });
                    const { spaces } = await discoverSpaces(scope.roots, exactRoots);
                    sendJson(res, 200, {
                        ok: true, removed: target,
                        spaces: annotateSpaces(spaces.filter(s => scope.allows(s.cwd)), { ...scope, exactRoots }, sessionCwd),
                        imported: exactRoots.filter(cwd => scope.allows(cwd)),
                    });
                    return;
                }
                const result = await validateSpace(raw, scope);
                if (!result.valid || !result.space) {
                    sendJson(res, 400, { ok: false, ...result, error: result.reasons.join('；') || '目录不符合 LightDL 实验空间规范' });
                    return;
                }
                const target = path.resolve(result.path);
                let exactRoots = [];
                await mutateStore(store => {
                    const current = normalizePaths(store.imports[scope.userKey]);
                    exactRoots = [...new Set([...current, target])];
                    store.imports[scope.userKey] = exactRoots;
                });
                const { spaces } = await discoverSpaces(scope.roots, exactRoots);
                const allowedSpaces = annotateSpaces(spaces.filter(s => scope.allows(s.cwd)), { ...scope, exactRoots }, sessionCwd);
                sendJson(res, 200, {
                    ok: true, ...result,
                    spaces: allowedSpaces,
                    imported: exactRoots.filter(cwd => scope.allows(cwd)),
                });
                return;
            }
            res.writeHead(405, { allow: 'GET, POST, DELETE' });
            res.end();
        }
        catch (error) {
            sendJson(res, 500, { ok: false, valid: false, error: error instanceof Error ? error.message : String(error) });
        }
    }
    ctx.inject(['webServer'], (webCtx) => {
        const server = webCtx.webServer;
        webCtx.effect(() => server.register({
            kind: 'exact',
            auth: 'required',
            path: '/dsh-easy-train/api/dashboard',
            handler: handleDashboardApi,
        }), 'dsh-easy-train: GET/POST /dsh-easy-train/api/dashboard');
        webCtx.effect(() => server.register({
            kind: 'exact',
            auth: 'required',
            path: '/dsh-easy-train/api/dashboard/import',
            handler: handleImportApi,
        }), 'dsh-easy-train: GET/POST/DELETE /dsh-easy-train/api/dashboard/import');
    });
    /**
     * 解析本次调用的可信工作目录与沙箱策略——全部走总线，不信任模型传来的路径：
     * - cwd 来自 ctx.workingDirectory.ensure(agent)，即 account 工作区闸校验过的 session 目录；
     * - 可选 subdir 只能是该目录下的相对子路径，且经 containment 校验（防越权写出租户 roots）；
     * - 写面由 ctx.sandboxPolicy.resolve + ctx.sandbox.confine 收归（与 account 的 terminal-fenced 同源）。
     */
    async function resolveExec(exec, subdir) {
        const agent = exec.agent;
        if (agent === undefined) {
            throw new ToolArgsError(['lightdl: no agent in tool context; cannot resolve a tenant-safe workspace']);
        }
        const root = await ctx.workingDirectory.ensure(agent, exec.signal);
        let cwd = root;
        if (subdir) {
            // containment 复用文件系统总线的 canonical resolve/contains：像 dsh-tool-fs 一样，
            // 既支持尚不存在的目标目录，又能挡住符号链接逃逸，不再手写 isAbsolute/startsWith。
            const rootTarget = await ctx.fs.resolve(root, { signal: exec.signal });
            const subTarget = await ctx.fs.resolve(subdir, { cwd: root, signal: exec.signal });
            if (!ctx.fs.contains(rootTarget, subTarget)) {
                throw new ToolArgsError([
                    `lightdl: subdir "${subdir}" escapes the session workspace.`,
                    `cwd / subdir must be a RELATIVE path inside the session workspace: ${root}`,
                    'Do not pass absolute paths or ../ outside it. Use lightdl_setup_experiment to create an experiment under this workspace first.',
                ].join('\n'));
            }
            // subprocess 的 cwd 仍用本地拼接：与 ensure() 返回的 spelling 一致，零行为回归。
            cwd = path.resolve(root, subdir);
        }
        const policy = ctx.sandboxPolicy.resolve({ session: agent.session });
        return { cwd, root, policy };
    }
    /** 校验相对落盘目标不越出给定目录（走 fs 总线 canonical 解析，挡绝对路径与 .. / 符号链接逃逸）。 */
    async function assertInside(base, rel, signal) {
        const baseTarget = await ctx.fs.resolve(base, { signal });
        const destTarget = await ctx.fs.resolve(rel, { cwd: base, signal });
        if (!ctx.fs.contains(baseTarget, destTarget)) {
            throw new ToolArgsError([
                `lightdl: destination "${rel}" escapes the workspace.`,
                `dest must be a RELATIVE path inside: ${base}`,
            ].join('\n'));
        }
    }
    /**
     * 通用执行器：用 ctx.subprocess 跑一个 Python 脚本，argv 经 ctx.sandbox.confine 收归写面。
     * - script: 脚本文件名（相对 scriptsDir，包内资产，非模型可控）
     * - positional/flags: 工具自己拼的确定性参数，不来自任意路径
     * - subdir: 相对 session 工作区的实验子目录（可选，经 containment 校验）
     */
    async function runScript(script, positional, flags, exec, subdir, cwdFlag) {
        const { cwd, root, policy } = await resolveExec(exec, subdir);
        rememberWorkspaceDir(cwd, root);
        // 提前校验 cwd 是否存在：否则 ctx.subprocess.spawn 会把「cwd 不存在」报成
        // 「python ENOENT」，误导模型以为解释器坏了转而手工折腾环境。
        if (!existsSync(cwd)) {
            throw new ToolArgsError([
                `lightdl: experiment directory does not exist: ${cwd}`,
                `It is resolved from the RELATIVE cwd/subdir argument against the session workspace: ${root}`,
                'Check the relative path, or call lightdl_setup_experiment first to create the experiment inside this workspace.',
            ].join('\n'));
        }
        const pythonBin = await ensurePython(config.python || '');
        let argv = [pythonBin, `${scriptsDir}/${script}`, ...positional];
        // 某些脚本（setup_experiment.py）需要显式 --workspace：这里注入的是总线解析出的可信 cwd，
        // 绝不使用模型传来的绝对路径，因此仍受租户工作区闸约束。
        if (cwdFlag)
            argv.push(`--${cwdFlag}`, cwd);
        for (const [k, v] of Object.entries(flags)) {
            if (v === undefined || v === '')
                continue;
            if (typeof v === 'boolean') {
                if (v)
                    argv.push(`--${k}`);
            }
            else {
                argv.push(`--${k}`, String(v));
            }
        }
        // 写面收归：复用沙箱服务，与终端围栏同源。danger-full-access 时无需包装。
        let confined;
        if (policy.mode !== 'danger-full-access') {
            try {
                confined = await ctx.sandbox.confine(argv, { ...policy, mode: policy.mode }, exec.signal);
            }
            catch (error) {
                if (error instanceof SandboxUnavailableError)
                    throw new SandboxUnavailableHint(policy.mode, error.message);
                throw error;
            }
            argv = confined.argv;
        }
        const isRunnerSpawn = (error) => {
            if (confined === undefined)
                return false;
            const cause = error instanceof Error && 'cause' in error ? error.cause : undefined;
            return isRunnerSpawnFailure(error, confined.argv[0], cwd) || isRunnerSpawnFailure(cause, confined.argv[0], cwd);
        };
        let handle;
        let exitCode;
        try {
            handle = ctx.subprocess.spawn({
                argv,
                cwd,
                stdio: {
                    stdin: 'ignore',
                    stdout: { maxBytes: 256 * 1024 },
                    stderr: { maxBytes: 64 * 1024 },
                },
                graceMs: 5000,
                signal: exec.signal,
            });
            ({ exitCode } = await handle.done);
        }
        catch (error) {
            // spawn 本身失败（runner 可执行文件缺失/被拒）：按沙箱不可用上报，而不是抛裸 ENOENT。
            if (isRunnerSpawn(error))
                throw new SandboxUnavailableHint(policy.mode, String(error));
            throw error;
        }
        // readFrom() 返回 { text, nextOffset, lossy, spillPath? }，取 .text。
        const stdout = handle.collected.stdout?.readFrom(0).text ?? '';
        const stderr = handle.collected.stderr?.readFrom(0).text ?? '';
        // 沙箱 runner 自己崩了（exit 71 / 签名命中）：与 bash 工具同源判定，直接报 SANDBOX_UNAVAILABLE，
        // 不再把 runner 的 stderr 当成脚本输出塞回给模型。
        if (confined !== undefined) {
            const runnerFailure = classifyRunnerFailure(exitCode, stderr, confined.runnerFailureRules);
            if (runnerFailure !== undefined)
                throw new SandboxUnavailableHint(policy.mode, runnerFailure.detail);
        }
        // harness.py 的护栏拦截（exit 2 + accepted:false JSON）是正常业务结果，原样返回；
        // 其余非零退出视为失败并抛错，让工具结果带 isError，模型不会把它当成功。
        const guardrailRejection = exitCode === 2 && /"accepted"\s*:\s*false/.test(stdout);
        if (exitCode !== 0 && !guardrailRejection) {
            const lines = [`lightdl: ${script} 执行失败（exit=${exitCode ?? 'signal'}）`];
            if (stdout.trim())
                lines.push(stdout.trim());
            if (stderr.trim())
                lines.push(`[stderr] ${stderr.trim()}`);
            lines.push('先根据上面的输出修正参数或环境再重试；不要用 bash 手写等价脚本绕过 lightdl。');
            throw new Error(lines.join('\n'));
        }
        return {
            ok: exitCode === 0,
            output: stdout,
            error: stderr,
            ...(typeof exitCode === 'number' ? { exitCode } : {}),
        };
    }
    // ---- 工具菜单：与 Python 脚本一一对应，无顺序、无编排。路径参数一律相对 session 工作区 ----
    ctx.tools.register(defineTool({
        name: 'lightdl_setup_experiment',
        description: 'Create a new LightDL experiment skeleton: an isolated git repo with empty data/, artifacts/, a private holdout dir and scorer/ledger scaffolding. Format-agnostic — does not parse data. Use when starting a training task.',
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
            }, exec, args.subdir, 'workspace');
        },
    }));
    ctx.tools.register(defineTool({
        name: 'lightdl_split',
        description: 'Format-agnostic mechanical dataset splitter: split a source dir into data/train, data/valid and private holdout by file/line/block. Does not guess format. Optional — the agent may write its own split.',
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
            }, exec, args.cwd);
        },
    }));
    ctx.tools.register(defineTool({
        name: 'lightdl_make_scorer',
        description: 'Generate a prepare.py scorer skeleton with TODOs. Optional — the agent may write prepare.py directly. The scorer is the judge: it imports train.predict, computes a deterministic metric and prints SCORE_F1=<float>.',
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
            }, exec, args.cwd);
        },
    }));
    ctx.tools.register(defineTool({
        name: 'lightdl_trial',
        description: 'Run one scored trial: isolated evaluation of the current train.py by prepare.py, verify the score, append to the ledger and tag a git commit. Call after changing train.py. All parameters optional. Holdout is NOT revealed here.',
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
            }, exec, args.cwd);
        },
    }));
    ctx.tools.register(defineTool({
        name: 'lightdl_status',
        description: 'Read current experiment progress as JSON: experiment id, status, best score, trial count, holdout-revealed flag, recent trials and decisions. Use when the user asks for progress or to restore context.',
        parameters: {
            cwd: { type: 'string', description: 'Experiment dir relative to the session workspace' },
        },
        output: RUN_OUTPUT,
        async execute(args, exec) {
            return runScript('harness.py', ['status'], {}, exec, args.cwd);
        },
    }));
    ctx.tools.register(defineTool({
        name: 'lightdl_finalize',
        description: 'Finish the experiment: the ONE-TIME holdout reveal. Injects the isolated holdout, computes the final score, writes the conclusion and locks the experiment. Only call when actually done — holdout can be revealed once.',
        parameters: {
            cwd: { type: 'string', description: 'Experiment dir relative to the session workspace' },
            conclusion: { type: 'string', required: true, description: 'One-line conclusion: succeeded/failed, blocker, next step' },
        },
        output: RUN_OUTPUT,
        async execute(args, exec) {
            return runScript('harness.py', ['finalize'], {
                conclusion: args.conclusion,
            }, exec, args.cwd);
        },
    }));
    ctx.tools.register(defineTool({
        name: 'lightdl_infer',
        description: 'Run inference with the trained model: single item, batch file, or interactive. Loads weights from artifacts/ and calls the agent-written predict(row). Model deployment / serving tool.',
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
            }, exec, args.cwd);
        },
    }));
    ctx.tools.register(defineTool({
        name: 'lightdl_dashboard',
        description: 'Start (or reuse) the local SwanLab offline dashboard for this experiment and print PANEL_URL=http://127.0.0.1:<port>/. Reply with that link: clicking it opens the dashboard inside the DSH right-sidebar browser tab (iframe). Once started, the user can also reopen it anytime from the fixed 「SwanLab」 entry in the DSH left sidebar, which embeds the dashboard in the main panel. SwanLab is the built-in open-source dashboard, so no chart/UI code is needed. Prerequisites: run at least one lightdl_trial first. Each trial injects LIGHTDL_SWAN_DIR/RUN/PROJECT into prepare.py, which writes the local swanlog/ and the swanlog/runs.swanlab SQLite index that swanlab watch reads; bypassing lightdl_trial with hand-written prepare.py or SwanLab logging leaves that index missing and the dashboard cannot start. The cwd argument must be a RELATIVE path to the experiment inside the session workspace, never an absolute path. If this tool reports a workspace escape or a missing directory, fix the relative cwd and retry (use lightdl_setup_experiment if the experiment does not exist yet) rather than launching swanlab watch by hand. If every run has only one logged point, this tool prints a Chinese diagnosis explaining that each lightdl_trial is a separate SwanLab run and curves require multiple swanlab.log(..., step=...) calls within one run; follow that guidance (init before training, log per epoch in train.py) instead of just repeating PANEL_URL. Dependencies (swanlab[dashboard], including swanboard) are already installed in the plugin uv venv.',
        parameters: {
            cwd: { type: 'string', description: 'Experiment dir relative to the session workspace' },
            port: { type: 'number', description: 'Dashboard port, default 5092' },
        },
        output: RUN_OUTPUT,
        async execute(args, exec) {
            return runScript('dashboard.py', [], { port: args.port }, exec, args.cwd);
        },
    }));
    ctx.tools.register(defineTool({
        name: 'lightdl_fetch_dataset',
        description: 'Fetch a dataset over the network into the session workspace. Works WITHOUT a proxy: HuggingFace requests automatically fall back from huggingface.co to the hf-mirror.com mirror on network failure/5xx, and ModelScope (ms://, modelscope.cn) is directly reachable from China with Chinese keyword search. Three modes: (1) search — query HuggingFace Hub AND ModelScope public datasets (source=auto, default) to find dataset IDs; (2) list — show the file list and sizes of an hf://<owner>/<repo>[/<path>] or ms://<namespace>/<name>[/<path>] repo (or https URL size) WITHOUT downloading, use it before downloading big repos; (3) download — fetch a direct http(s) URL, or hf://<owner>/<repo>[/<path-in-repo>], or ms://<namespace>/<name>[/<path-in-repo>] to download a whole dataset repo, a single file, or a subdirectory, into a RELATIVE dest path inside the session workspace. Dataset web page URLs (https://huggingface.co/datasets/..., https://hf-mirror.com/datasets/..., https://www.modelscope.cn/datasets/...) are auto-normalized to hf:// or ms://. hf:// is HuggingFace-only and ms:// is ModelScope-only; never put a Kaggle id or other site name in them. Optional source: auto | hf | hf-mirror | modelscope (restricts search/source; auto = HF official→mirror + ModelScope). Optional include (comma-separated globs matched against repo-relative paths, e.g. "*.tar.gz,*.txt"; * also matches across /) narrows a repo download; max_files (default 2000, hard cap 20000) caps how many repo files are selected. Transient network errors (TLS EOF, 502/503/timeout) are retried automatically and large downloads resume from .part via HTTP Range. Optional proxy (e.g. http://127.0.0.1:11888) applies only to this request; omit it when there is no proxy. Optional extract unpacks .zip/.tar.gz archives with zip-slip protection (up to 50000 files / 16GB extracted, independent of max_bytes). Private/loopback hosts are blocked and download size is capped (default 200MB via max_bytes, hard cap 16GB, plus free-disk-space check). dest is a directory (default data/raw) for repo/multi-file downloads, or a file path (e.g. data/raw/x.zip) for a single-file download. Format-agnostic: this only places files in the workspace; splitting and scoring remain with the agent.',
        parameters: {
            mode: { type: 'string', description: 'search | list | download (default download, or search when query is given)' },
            query: { type: 'string', description: 'Keywords for mode=search (English for HuggingFace, Chinese or English for ModelScope)' },
            url: { type: 'string', description: 'Direct http(s) URL, hf://<owner>/<repo>[/<path-in-repo>], or ms://<namespace>/<name>[/<path-in-repo>] for mode=download/list; dataset web page URLs are also accepted' },
            dest: { type: 'string', description: 'Destination RELATIVE to the experiment dir inside the session workspace (default data/raw). Directory for repo/multi-file downloads; for a single-file download it may be a file path like data/raw/x.zip' },
            include: { type: 'string', description: 'Comma-separated globs matched against repo-relative paths, e.g. "*.tar.gz,*.txt"; * matches across / (hf:// / ms:// repo downloads only)' },
            max_files: { type: 'number', description: 'Max number of repo files selected for a repo download (default 2000, hard cap 20000)' },
            source: { type: 'string', description: 'Dataset source: auto (default: HF official→hf-mirror + ModelScope) | hf | hf-mirror | modelscope' },
            proxy: { type: 'string', description: 'Optional single-request HTTP(S) proxy URL, e.g. http://127.0.0.1:11888; not needed for hf-mirror/ModelScope' },
            limit: { type: 'number', description: 'Max search results per source 1-20 (default 8)' },
            max_bytes: { type: 'number', description: 'Max download bytes (default 200MB, hard cap 16GB); for hf:// / ms:// repos it is the total budget of the selected files. Errors report the exact required value' },
            extract: { type: 'boolean', description: 'Auto-extract zip/tar.gz archives (single-file and hf:// / ms:// repo downloads)' },
            cwd: { type: 'string', description: 'Experiment dir relative to the session workspace' },
        },
        output: RUN_OUTPUT,
        async execute(args, exec) {
            const mode = args.mode || (args.query ? 'search' : 'download');
            if (mode !== 'search' && mode !== 'download' && mode !== 'list') {
                throw new ToolArgsError(['lightdl: mode must be "search", "list" or "download"']);
            }
            if (mode === 'download') {
                const { cwd } = await resolveExec(exec, args.cwd);
                await assertInside(cwd, args.dest || 'data/raw', exec.signal);
            }
            return runScript('fetch_dataset.py', [], {
                mode,
                query: args.query,
                url: args.url,
                dest: args.dest,
                include: args.include,
                'max-files': args.max_files,
                source: args.source,
                proxy: args.proxy,
                limit: args.limit,
                'max-bytes': args.max_bytes,
                extract: args.extract,
            }, exec, args.cwd);
        },
    }));
}
