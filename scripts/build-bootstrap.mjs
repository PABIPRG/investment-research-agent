import './retired-distribution.mjs' // Historical implementation retained below for reference.
import './check-runtime-compatibility.mjs'
import { copyLicenseFiles } from './license-files.mjs'
import { build } from 'esbuild'
import { readFile, copyFile, chmod, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { validateReleaseSource } from '../lib/distribution/bootstrap/catalog.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const directory = process.argv[3] ? resolve(process.argv[3]) : join(root, 'packages/cli')
const output = join(directory, 'cli.js')
const manifest = process.argv[2]
// No catalog is synthesized from developer assumptions. Packaging for installation requires a validated release.
// A previous acceptance build must not silently leak its catalog into a later build.
await rm(join(directory, 'release.json'), { force: true })
if (manifest) {
  validateReleaseSource(JSON.parse(await readFile(manifest, 'utf8')))
  await copyFile(manifest, join(directory, 'release.json'))
}
const result = await build({ entryPoints: [join(root, 'distribution/bootstrap/entry.ts')], outfile: output,
  bundle: true, platform: 'node', format: 'esm', target: 'node24', metafile: true })
if (Object.keys(result.metafile.inputs).some(path => path.includes('node_modules'))) throw new Error('轻量入口错误包含外部运行依赖')
await chmod(output, 0o700)
await copyLicenseFiles(directory)
console.log(manifest ? '轻量入口已构建并绑定显式发行清单。' : '轻量入口已构建；未提供发行清单时不能进行首次安装。')
