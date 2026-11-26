import './retired-distribution.mjs' // Historical implementation retained below for reference.
import { licenseFiles, licenseMetadata } from './license-files.mjs'
// Aggregate previously built platform releases. This script only creates private candidates.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { validateCatalog, validateReleaseSource } from '../lib/distribution/bootstrap/catalog.js'
import { npmCommand } from '../runtime/npm.mjs'

const [destination, ...inputs] = process.argv.slice(2)
if (!destination || !inputs.length) throw new Error('用法：node scripts/pack-platform-entry.mjs <输出目录> <平台清单> [其他平台清单…]')
const releases = []
for (const input of inputs) {
  const source = validateReleaseSource(JSON.parse(await readFile(input, 'utf8')))
  releases.push(...('releases' in source ? source.releases : [source]))
}
const catalog = validateCatalog({ kind: 'huohuo-release-catalog', format: 1, version: releases[0].version, releases })
const output = resolve(destination)
await mkdir(output, { recursive: true })
const stage = await mkdtemp(join(output, '.entry-'))
const execute = promisify(execFile)
try {
  const path = join(output, 'release.json')
  await writeFile(path, JSON.stringify(catalog, null, 2) + '\n')
  await execute(process.execPath, ['scripts/build-bootstrap.mjs', path, stage])
  const template = JSON.parse(await readFile('packages/cli/package.json', 'utf8'))
  const manifest = { ...template, private: true, version: catalog.version, license: licenseMetadata }
  delete manifest.publishConfig
  await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  await copyFile('packages/cli/README.md', join(stage, 'README.md'))
  const npm = npmCommand()
  const { stdout } = await execute(npm.command, [...npm.prefix, 'pack', '--json', '--ignore-scripts', '--pack-destination', output,
    '--cache', join(output, 'npm-cache')], { cwd: stage })
  const [packed] = JSON.parse(stdout)
  if (packed.files.map(file => file.path).sort().join(',') !== ['README.md', 'cli.js', 'package.json', 'release.json', ...licenseFiles].sort().join(',')) throw new Error('统一入口包含预期之外的文件')
  console.log(JSON.stringify({ file: join(output, packed.filename), private: true, version: catalog.version,
    platforms: releases.map(release => `${release.platform.os}-${release.platform.arch}`), bytes: packed.size }))
} finally {
  await rm(stage, { recursive: true, force: true })
}
