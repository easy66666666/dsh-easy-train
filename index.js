// 根 npm 包 @easy66666666/dsh-easy-train 的 DSH bundle 入口。
// 实际实现在子目录 dsh-plugin-lightdl/（本地开发时以 @lightdl/tools 单独 link），
// 发布到 npm 时根包通过 files 携带该目录全部运行资产，避免依赖未发布的私有子包。
// 入口指向编译后的 lib/index.js（Node 拒绝直接加载 node_modules 下的 .ts 文件）。
export { name, inject, Config, apply } from './dsh-plugin-lightdl/lib/index.js'
