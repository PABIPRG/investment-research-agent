import './retired-distribution.mjs' // Historical implementation retained below for reference.
import { assertRuntimeVersion, darwinArm64MinimumOsRelease } from '../runtime/compatibility.mjs'
// Generate a private acceptance catalog from exact artifacts and an explicit policy file.
import { readFile, writeFile, stat, mkdir, copyFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { join, resolve } from 'node:path'
import { release as osRelease } from 'node:os'
import { profileDigest, directoryDigest } from '../lib/distribution/managed.js'
import { validateRelease } from '../lib/distribution/bootstrap/release.js'
import { hostPlatform } from '../lib/distribution/bootstrap/catalog.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const positional = process.argv.slice(2).filter(arg => arg !== '--bundled')
const bundled = process.argv.includes('--bundled')
const [runtimeReport, pythonReport, wheelReport, policyFile, destination] = positional
if (!destination) throw new Error('需要运行包报告、Python报告、wheel报告、显式资源策略和输出目录')
const runtime = JSON.parse(await readFile(runtimeReport, 'utf8'))
const python = JSON.parse(await readFile(pythonReport, 'utf8'))
const wheels = JSON.parse(await readFile(wheelReport, 'utf8'))
const policy = JSON.parse(await readFile(policyFile, 'utf8'))
if (process.platform === 'linux' && hostPlatform().libc !== 'glibc') throw new Error('当前 Linux 环境未确认 glibc，不能生成 glibc 发行清单')
if (!['controlled-acceptance-only', 'qualified'].includes(policy.qualification))
  throw new Error('资源策略须明确声明 controlled-acceptance-only 或 qualified')
if (policy.qualification === 'qualified' && (!Number.isSafeInteger(policy.budget?.observedInstallRssBytes) || new URL(python.url).hostname.endsWith('.invalid')))
  throw new Error('qualified 平台支持清单必须提供实测 RSS 峰值与公开 HTTPS Python 地址')
const output = resolve(destination)
await mkdir(output, { recursive: true })
const runtimeBytes = await readFile(runtime.tarball)
const runtimeSha = createHash('sha256').update(runtimeBytes).digest('hex')
if (runtimeSha !== runtime.sha256) throw new Error('运行包摘要不符')
const sourceRoot = resolve('.')
const shaFile = async path => createHash('sha256').update(await readFile(path)).digest('hex')
if (runtime.targetPlatform && runtime.targetPlatform !== `${process.platform}-${process.arch}`) throw new Error('受控清单须在目标平台构建和测量，不能用本机测量冒充其他平台')
const { stdout: packagedLock } = await promisify(execFile)('tar', ['-xOzf', runtime.tarball, 'package/sidecar/requirements.lock'], { encoding: 'buffer', maxBuffer: 1024 * 1024 })
const requirementsSha = createHash('sha256').update(packagedLock).digest('hex')
if (runtime.requirementsLockSha256 && runtime.requirementsLockSha256 !== requirementsSha) throw new Error('运行包中的 Python 依赖锁与报告不一致')
if (wheels.requirementsLockSha256 !== requirementsSha) throw new Error('wheel 产物与运行包中的 Python 依赖锁不一致')
const { minimumEffectiveMemoryBytes: _legacyCapacity, ...budget } = policy.budget
assertRuntimeVersion('node', process.versions.node)
const platform = `${process.platform}-${process.arch}`
const minimumOsRelease = platform === 'darwin-arm64' ? darwinArm64MinimumOsRelease
  : platform === 'linux-x64' ? '4.19.0' : osRelease()
const release = { format: 1, bootstrapFormat: 1, version: runtime.version, nodeMajor: Number(process.versions.node.split('.')[0]), npmMajor: 11,
  qualification: policy.qualification,
  platform: { os: process.platform, arch: process.arch, minimumOsRelease, ...(process.platform === 'linux' ? { libc: 'glibc' } : {}) },
  runtime: { name: '@huohuo/research-agent', version: runtime.version,
    url: bundled ? `https://bundled.invalid/${runtimeSha}.tgz` : (policy.runtimeUrl ?? `https://unpublished.invalid/${runtimeSha}.tgz`),
    ...(bundled ? { bundled: true } : {}),
    sha256: runtimeSha, integrity: `sha512-${createHash('sha512').update(runtimeBytes).digest('base64')}`,
    downloadBytes: runtimeBytes.length, expandedBytes: runtime.files.reduce((sum,f) => sum + f.size, 0) },
  python: { url: python.url, sha256: python.sha256, downloadBytes: python.downloadBytes,
    expandedBytes: gunzipSync(await readFile(join(resolve(pythonReport, '..'), 'python.tgz')), { maxOutputLength: 300_000_000 }).length,
    redirectHosts: python.redirectHosts, executable: 'python/bin/python3', build: python.name,
    license: 'python/lib/python3.13/LICENSE.txt' },
  pythonDependencies: {
    url: bundled ? `https://bundled.invalid/${wheels.sha256}.tgz` : (policy.wheelsUrl ?? `https://unpublished.invalid/${wheels.sha256}.tgz`),
    ...(bundled ? { bundled: true } : {}),
    sha256: wheels.sha256,
    downloadBytes: wheels.downloadBytes, expandedBytes: wheels.expandedBytes },
  dsh: { version: '0.2.1-rc.2', assemblySha256: await shaFile(join(sourceRoot, 'npm-shrinkwrap.json')) },
  requirementsSha256: requirementsSha,
  profilesSha256: await profileDigest(sourceRoot), budget, schema: { minimum: 1, maximum: 1,
    migrationsSha256: await directoryDigest(sourceRoot, ['sidecar/huohuo/research_partner/migrations']),
    files: Object.fromEntries(await Promise.all((await readdir(join(sourceRoot, 'sidecar/huohuo/research_partner/migrations'))).filter(name => name.endsWith('.sql')).sort().map(async name => [name, await shaFile(join(sourceRoot, 'sidecar/huohuo/research_partner/migrations', name))]))) } }
validateRelease(release)
await writeFile(join(output, 'release.json'), JSON.stringify(release, null, 2) + '\n', { mode: 0o600 })
for (const [path, expected] of [[runtime.tarball,runtimeSha], [join(resolve(pythonReport,'..'),'python.tgz'),python.sha256], [wheels.file,wheels.sha256]]) {
  if (await shaFile(path) !== expected) throw new Error('发行资源摘要不符')
  await copyFile(path, join(output, expected + '.tgz'))
}
console.log(JSON.stringify({ output, version: release.version, qualification: release.qualification, runtimeBytes: runtimeBytes.length,
  pythonBytes: release.python.downloadBytes, wheelsBytes: wheels.downloadBytes }))
