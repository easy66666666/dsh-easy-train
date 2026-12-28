// 将 src/index.ts 转译为 lib/index.js。
// 必须保留编译产物：Node 原生 type-stripping 拒绝加载 node_modules 内的 .ts 文件
// （ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING），所以 npm/git 安装后入口必须是纯 .js。
// 运行方式（typescript 仅作 devDependencies，不进运行时 dependencies；
// 必须锁 5.x：TS 7 原生版不再提供 require('typescript').transpileModule）：
//   npm run build
import { createRequire } from 'node:module'
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

// 1) Client bundle: plain self-contained JS wrapping window.__ModuleLoader__.load.
//    The module id MUST equal the package name that Loader rows reference:
//    - local dev profile installs subpackage @lightdl/tools
//    - root npm package @easy66666666/dsh-easy-train ships its own cordis.patch.yml row
function writeClient(targetDir, pkgName) {
  const template = readFileSync(path.join(dir, 'src', 'client.template.js'), 'utf8')
  const pkg = JSON.parse(readFileSync(path.join(targetDir, 'package.json'), 'utf8'))
  const code = template.replaceAll('__LIGHTDL_PACKAGE_ID__', pkg.name || pkgName)
  writeFileSync(path.join(targetDir, 'client.js'), code, 'utf8')
  console.log(`built client.js for ${pkg.name || pkgName}`)
}
writeClient(dir, '@lightdl/tools')
const repoRoot = path.resolve(dir, '..')
if (existsSync(path.join(repoRoot, 'package.json'))) {
  const rootPkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  if (rootPkg.dsh?.client) writeClient(repoRoot, rootPkg.name)
}

// 2) Host entry: src/index.ts -> lib/index.js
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
