// Run after npm ci. All text comes from local packages and package-lock.json.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const file = join(root, 'docs', 'THIRD_PARTY.md')
const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trimEnd()
const { packages } = JSON.parse(read(join(root, 'package-lock.json')))
const entries = []
for (const [path, info] of Object.entries(packages)) {
  if (!path || info.dev) continue
  const dir = join(root, path)
  const { name, version, license } = JSON.parse(read(join(dir, 'package.json')))
  if (version !== info.version || license !== info.license || !license) {
    throw new Error('Check the installed version and license of ' + name + ' against package-lock.json')
  }
  const notices = readdirSync(dir, { withFileTypes: true })
    .filter(f => f.isFile() && /^(license|licence|notice|copyright)/i.test(f.name))
    .map(f => f.name)
  const extra = join(dir, 'licenses')
  if (existsSync(extra)) {
    for (const f of readdirSync(extra, { withFileTypes: true })) {
      if (f.isFile()) notices.push('licenses/' + f.name)
    }
  }
  if (!notices.some(f => /^licen[cs]e/i.test(f))) throw new Error('No license file for ' + name)
  const texts = notices.sort().map(path => {
    const content = read(join(dir, path))
    if (!content) throw new Error('Empty notice for ' + name + ' at ' + path)
    return '### ' + path + '\n\n```text\n' + content + '\n```'
  })
  entries.push({ name, version, license, texts })
}

const output = [
  '# MikuFlux 第三方声明 · Third-party notices',
  '使用 `npm ci` 安装依赖后，可用 `node scripts/licenses.mjs` 根据本地安装包生成此文件。下表列出 `package-lock.json` 中未标为 dev 的依赖，含由运行库引用的类型包。仅用于开发和打包的工具不在此清单中。',
  '| 包名 | 版本 | 包声明的许可证 |\n| --- | --- | --- |\n' +
    entries.map(e => '| `' + e.name + '` | ' + e.version + ' | ' + e.license + ' |').join('\n'),
  'Lucide 中源于 Feather 的图标另附 MIT 条款。Apache ECharts 随附 NOTICE 及 d3 子组件的 BSD 条款。下文保留各安装包中的英文许可和版权声明。',
  '## 资源来源',
  '应用标志见 `public/logo.svg` 和 `scripts/Icon.swift`。芯片、主板和环境光通过 `src/twin/` 中的程序构造。界面图标来自 lucide-react。字体引用系统字体，应用不打包字体文件。macOS 系统框架、SQLite 和 OpenSSH 使用本机提供的实现。远端依赖目标机已有的 Python 和设备管理工具。',
  ...entries.map(e => '## ' + e.name + ' ' + e.version + '\n\n' + e.texts.join('\n\n')),
].join('\n\n') + '\n'

if (process.argv.includes('--check')) {
  if (readFileSync(file, 'utf8') !== output) throw new Error('Run node scripts/licenses.mjs to refresh docs/THIRD_PARTY.md')
} else {
  writeFileSync(file, output)
}
console.log('docs/THIRD_PARTY.md · ' + entries.length + ' locked packages')
