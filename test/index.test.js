import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))

test('root npm package is a real DSH bundle with matching patch row name', () => {
  assert.equal(manifest.name, '@easy66666666/dsh-easy-train')
  assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.equal(manifest.repository?.url, 'git+https://github.com/easy66666666/dsh-easy-train.git')
  assert.equal(manifest.private, undefined)

  const patchPath = path.join(root, manifest.dsh.bundle.patch)
  assert.ok(existsSync(patchPath), 'cordis.patch.yml must exist')
  const patch = parseYaml(readFileSync(patchPath, 'utf8'))
  assert.ok(Array.isArray(patch), 'cordis.patch.yml must be a YAML sequence')
  const inserted = patch.flatMap(item => Array.isArray(item?.insert) ? item.insert : [])
  const ownRow = inserted.find(row => row.name === manifest.name)
  assert.ok(ownRow, 'patch must insert a row whose name equals package.json name')
  assert.equal(ownRow.id, 'dsh-easy-train')

  // 身份统一铁律：cordis 插件 id（export const name）、insert.id、HTTP 路由前缀、
  // skill provider 必须同源于包名去 scope（dsh-easy-train），禁止「包名 A、插件 id B」。
  const libCode = readFileSync(path.join(root, 'dsh-plugin-lightdl/lib/index.js'), 'utf8')
  assert.ok(libCode.includes("export const name = 'dsh-easy-train'"), 'plugin id must equal dsh-easy-train')
  assert.ok(libCode.includes("'/dsh-easy-train/api/dashboard'"), 'route prefix must be /dsh-easy-train/*')
  assert.ok(!libCode.includes('/lightdl/api/'), 'legacy /lightdl route must be gone')
})

test('entry re-export target exists and files whitelist covers all runtime paths', () => {
  const entry = path.resolve(root, manifest.main)
  assert.ok(existsSync(entry), 'main entry must exist')
  assert.match(readFileSync(entry, 'utf8'), /dsh-plugin-lightdl\/lib\/index\.js/)
  assert.ok(existsSync(path.join(root, 'dsh-plugin-lightdl/src/index.ts')))
  assert.ok(existsSync(path.join(root, 'dsh-plugin-lightdl/lib/index.js')))
  for (const rel of manifest.files) {
    assert.ok(existsSync(path.join(root, rel)), `files entry missing on disk: ${rel}`)
  }
})

test('display metadata (locales, icon, license, engines) follows DSH checklist', () => {
  assert.ok(manifest.engines?.dsh, 'engines.dsh required')
  assert.ok(manifest.engines?.node, 'engines.node required')
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.icon, './icon.svg')

  const iconPath = path.join(root, manifest.icon)
  assert.ok(statSync(iconPath).size <= 256 * 1024, 'icon must be <= 256 KiB')
  const svg = readFileSync(iconPath, 'utf8')
  assert.match(svg, /width="36" height="36" viewBox="0 0 36 36"/)
  assert.doesNotMatch(svg, /<script|<text|<style|foreignObject/)

  for (const lang of ['en', 'zh']) {
    const localePath = path.join(root, 'dsh-plugin-lightdl/locale', `${lang}.json`)
    assert.ok(existsSync(localePath))
    const locale = JSON.parse(readFileSync(localePath, 'utf8'))
    assert.equal(typeof locale.meta?.title, 'string')
    assert.ok(locale.meta.title.length > 0)
    assert.equal(typeof locale.meta?.description, 'string')
    assert.ok(locale.meta.description.length > 20)
  }
  assert.ok(existsSync(path.join(root, 'LICENSE')))
  assert.ok(existsSync(path.join(root, 'dsh-plugin-lightdl/LICENSE')))
})

test('web client declares dsh.client, ./client export and matching ModuleLoader id', () => {
  assert.equal(manifest.dsh?.client?.platform, 'web')
  const clientExport = manifest.exports?.['./client']
  assert.ok(typeof clientExport === 'string', 'exports["./client"] required')
  const clientPath = path.resolve(root, clientExport)
  assert.ok(existsSync(clientPath), 'client.js bundle must exist')
  assert.ok(manifest.files.includes(clientExport.replace(/^\.\//, '')))
  const code = readFileSync(clientPath, 'utf8')
  assert.match(code, /window\.__ModuleLoader__\.load\(/)
  assert.ok(code.includes(`id: '${manifest.name}'`), 'ModuleLoader id must equal package.json name')
  assert.ok(!code.includes('__LIGHTDL_PACKAGE_ID__'), 'template placeholder must be substituted')

  const subManifest = JSON.parse(readFileSync(path.join(root, 'dsh-plugin-lightdl/package.json'), 'utf8'))
  assert.equal(subManifest.dsh?.client?.platform, 'web')
  const subCode = readFileSync(path.resolve(root, 'dsh-plugin-lightdl', subManifest.exports['./client']), 'utf8')
  assert.ok(subCode.includes(`id: '${subManifest.name}'`))
})
