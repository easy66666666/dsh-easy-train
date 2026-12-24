// 将 src/index.ts 转译为 lib/index.js。
// 必须保留编译产物：Node 原生 type-stripping 拒绝加载 node_modules 内的 .ts 文件
// （ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING），所以 npm/git 安装后入口必须是纯 .js。
// 运行方式（typescript 仅作开发工具，不进运行时 dependencies）：
//   npm exec --yes --package=typescript -- node build.mjs
import { createRequire } from 'node:module'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const ts = require('typescript')

const sourcePath = path.join(dir, 'src', 'index.ts')
const source = readFileSync(sourcePath, 'utf8')
const result = ts.transpileModule(source, {
  fileName: sourcePath,
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ES2022,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    verbatimModuleSyntax: true,
    removeComments: false,
  },
  reportDiagnostics: true,
})

const errors = (result.diagnostics ?? []).filter(d => d.category === ts.DiagnosticCategory.Error)
if (errors.length > 0) {
  for (const d of errors) console.error(ts.flattenDiagnosticMessageText(d.messageText, '\n'))
  process.exit(1)
}

const outDir = path.join(dir, 'lib')
mkdirSync(outDir, { recursive: true })
const banner = '// AUTO-GENERATED from src/index.ts by build.mjs — do not edit directly.\n'
writeFileSync(path.join(outDir, 'index.js'), banner + result.outputText, 'utf8')
console.log('built lib/index.js from src/index.ts')
