import { createHash } from 'node:crypto'
import { access, copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { processor } from './processor.mjs'
import { basename, join } from 'node:path'

const site = import.meta.dirname
const root = join(site, '..')
const out = join(site, 'dist')
const { version, sha256, bytes } = JSON.parse(await readFile(join(site, 'release.json'), 'utf8'))
if (
  !/^\d+\.\d+\.\d+$/.test(version) ||
  !/^[0-9a-f]{64}$/.test(sha256) ||
  !Number.isSafeInteger(bytes) ||
  bytes <= 0
) {
  throw new Error('Invalid version, sha256 or bytes in website/release.json')
}

const filename = 'MikuFlux.dmg'
async function loadInstaller() {
  try {
    return await readFile(join(root, 'build', 'releases', version, filename))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const url = `https://github.com/miku-qaq/MikuFlux/releases/download/v${version}/${filename}`
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${url}`)
  return Buffer.from(await response.arrayBuffer())
}

// Validate before replacing a previous build, regardless of where the DMG came from.
const dmg = await loadInstaller()
if (dmg.length !== bytes || createHash('sha256').update(dmg).digest('hex') !== sha256) {
  throw new Error(`${filename} does not match website/release.json for v${version}`)
}
await access(join(root, 'dist', 'index.html'))
const html = (await readFile(join(site, 'public', 'index.html'), 'utf8'))
  .replace('{{processor}}', processor())
  .replaceAll('{{version}}', version)
  .replaceAll('{{sha256}}', sha256)
  .replaceAll('{{bytes}}', String(bytes))
  .replaceAll('{{size}}', `${(bytes / 1_000_000).toFixed(1)} MB`)

const copyOptions = { recursive: true, filter: (path) => basename(path) !== '.DS_Store' }
await rm(out, { recursive: true, force: true })
await cp(join(site, 'public'), out, copyOptions)
await writeFile(join(out, 'index.html'), html)
await copyFile(join(root, 'public', 'logo.svg'), join(out, 'logo.svg'))
await cp(join(root, 'dist'), join(out, 'demo'), copyOptions)
// Only the website's demo follows the site. The macOS build keeps native appearance handling.
await copyFile(join(out, 'theme.js'), join(out, 'demo', 'appearance.js'))
await copyFile(join(root, 'docs', 'THIRD_PARTY.md'), join(out, 'demo', 'THIRD_PARTY.md'))

const downloads = join(out, 'downloads', version)
await mkdir(downloads, { recursive: true })
await writeFile(join(downloads, filename), dmg)
await writeFile(join(downloads, filename + '.sha256'), `${sha256}  ${filename}\n`)
console.log(`Built website/dist with the browser demo and verified MikuFlux v${version} (${bytes} bytes)`)
