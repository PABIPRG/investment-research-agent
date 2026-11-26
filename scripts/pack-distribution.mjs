import './retired-distribution.mjs' // Historical implementation retained below for reference.
import { licenseFiles, licenseMetadata } from './license-files.mjs'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { validateRelease } from '../lib/distribution/bootstrap/release.js'
import { directoryDigest, profileDigest } from '../lib/distribution/managed.js'
import { assertDarwinArm64ReleaseFloor } from '../runtime/compatibility.mjs'

const run = promisify(execFile)
const [inputPath, reportPath, outputPath, tag] = process.argv.slice(2)
if (!inputPath || !reportPath || !outputPath) {
  throw new Error('用法：npm run distribution:pack -- <输入清单> <运行包报告> <输出目录> [发布 tag]')
}
const readJSON = async path => JSON.parse(await readFile(path, 'utf8'))
const input = await readJSON(inputPath)
const report = await readJSON(reportPath)
const manifest = await readJSON('packages/cli/package.json')
manifest.license = licenseMetadata
const output = resolve(outputPath)
const sha = (algorithm, bytes, encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding)
const runtime = await readFile(report.tarball)
const digest = sha('sha256', runtime)
if (report.sha256 !== digest || report.forbidden_count !== 0 || report.name !== '@huohuo/research-agent') {
  throw new Error('运行包身份、清单或摘要核验失败')
}
const { stdout } = await run('tar', ['-tzf', report.tarball], { maxBuffer: 8 * 1024 * 1024 })
const actual = stdout.trim().split('\n').map(path => path.replace(/^package\//, '')).filter(path => !path.endsWith('/'))
const expected = new Set(report.files.map(file => file.path))
if (actual.length !== expected.size || new Set(actual).size !== expected.size || actual.some(path =>
  !expected.has(path) || /^(?:docs|design)\/|(?:^|\/)(?:\.env|node_modules|README\.md)(?:$|[./])/i.test(path))) {
  throw new Error('运行包实际文件清单与审计报告不符')
}
if (input.requirementsSha256 !== sha('sha256', await readFile('sidecar/requirements.lock'))) {
  throw new Error('固定 wheel 清单与当前 Python 依赖锁不一致')
}
if (tag) {
  if (!/^huohuo-v\d+\.\d+\.\d+-preview\.\d+$/.test(tag) || input.qualification !== 'qualified') {
    throw new Error('公开候选要求 huohuo-vX.Y.Z-preview.N 标签及已确认的 qualified 资源清单')
  }
  if (input.platform.os !== 'darwin' || input.platform.arch !== 'arm64' || process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('首版预发行只允许在 macOS Apple Silicon 构建')
  }
  assertDarwinArm64ReleaseFloor(input.platform)
  manifest.version = tag.slice('huohuo-v'.length)
  if (manifest.version.split('-')[0] !== report.version) throw new Error('tag 的 X.Y.Z 须与运行包版本一致')
  delete manifest.private
  manifest.publishConfig = { access: 'public', tag: 'next' }
}
const runtimeURL = input.runtime.url
if (input.runtime.sha256 !== digest) throw new Error('发行清单必须绑定与实际运行包摘要一致的下载地址')
const migrations = 'sidecar/huohuo/research_partner/migrations'
const migrationFiles = Object.fromEntries(await Promise.all((await readdir(migrations))
  .filter(name => name.endsWith('.sql')).sort().map(async name =>
    [name, sha('sha256', await readFile(join(migrations, name)))])))
const release = validateRelease({
  ...input,
  version: report.version,
  runtime: {
    name: report.name, version: report.version, url: runtimeURL,
    sha256: digest, integrity: 'sha512-' + sha('sha512', runtime, 'base64'),
    downloadBytes: runtime.length, expandedBytes: report.files.reduce((sum, f) => sum + f.size, 0),
    redirectHosts: input.runtime.redirectHosts,
  },
  dsh: { ...input.dsh, assemblySha256: sha('sha256', await readFile('npm-shrinkwrap.json')) },
  profilesSha256: await profileDigest('.'),
  schema: { ...input.schema, files: migrationFiles, migrationsSha256: await directoryDigest('.', [migrations]) },
})
for (const artifact of [release.runtime, release.python, release.pythonDependencies]) {
  if (new URL(artifact.url).hostname.endsWith('.invalid')) throw new Error('发行资源需要实际 HTTPS 地址')
}
await mkdir(output, { recursive: true })
const stage = await mkdtemp(join(output, '.entry-'))
try {
  const catalog = join(output, 'release.json')
  await writeFile(catalog, JSON.stringify(release, null, 2) + '\n')
  await run(process.execPath, ['scripts/build-bootstrap.mjs', catalog, stage])
  await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  await copyFile('packages/cli/README.md', join(stage, 'README.md'))
  const { stdout: packed } = await run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', output], { cwd: stage })
  const [entry] = JSON.parse(packed)
  const entryPath = join(output, entry.filename)
  if (entry.files.map(f => f.path).sort().join(',') !== ['README.md', 'cli.js', 'package.json', 'release.json', ...licenseFiles].sort().join(',')) {
    throw new Error('入口包文件清单异常')
  }
  await copyFile(report.tarball, join(output, digest + '.tgz'))
  const entrySha = sha('sha256', await readFile(entryPath))
  const summary = { entry: basename(entryPath), entrySha256: entrySha, runtime: digest + '.tgz', runtimeSha256: digest, runtimeURL }
  await writeFile(join(output, 'distribution.json'), JSON.stringify(summary, null, 2) + '\n')
  console.log(JSON.stringify(summary))
} finally {
  await rm(stage, { recursive: true, force: true })
}
