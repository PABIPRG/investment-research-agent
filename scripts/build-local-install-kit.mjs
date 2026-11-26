import { readFile, writeFile, mkdir, copyFile, rename, rm } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
const source = fileURLToPath(new URL('../', import.meta.url))
const [reportPath, outputPath] = process.argv.slice(2)
if (!reportPath || !outputPath) throw Error('提供已验收 package-report.json 和全新的验收包输出目录。')
const report = JSON.parse(await readFile(resolve(reportPath), 'utf8'))
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
if (report.name !== '@pab-iprg/huohuo-dsh' || digest(await readFile(report.tarball)) !== report.sha256) throw Error('候选摘要或包名不符。')
const output = resolve(outputPath), staging = output + '.prepare-' + randomUUID()
await mkdir(dirname(output), { recursive: true })
await mkdir(staging, { mode: 0o700 })
try {
  await copyFile(report.tarball, join(staging, 'candidate.tgz'))
  await copyFile(join(source, 'scripts/local-plugin-entry.mjs'), join(staging, 'entry.mjs'))
  await copyFile(join(source, 'tests/single-plugin-sidecar.py'), join(staging, 'controlled-sidecar.py'))
  await build({ entryPoints: [join(source, 'tests/single-plugin-model.ts')], outfile: join(staging, 'controlled-model.mjs'), platform: 'node', format: 'esm', bundle: true, packages: 'external' })
  const manifest = { format: 1, controlled: true, version: report.version, files: {} }
  for (const name of ['candidate.tgz', 'entry.mjs', 'controlled-sidecar.py', 'controlled-model.mjs']) manifest.files[name] = digest(await readFile(join(staging, name)))
  await writeFile(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  await rename(staging, output)
  console.log(`本地受控安装包：${output}\n候选 SHA256：${report.sha256}\n尚未为用户安装或启动。`)
} finally { await rm(staging, { recursive: true, force: true }) }
