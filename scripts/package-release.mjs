import './retired-distribution.mjs' // Historical implementation retained below for reference.
import './check-runtime-compatibility.mjs'
import { licenseFiles, licenseMetadata } from './license-files.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { npmCommand } from '../runtime/npm.mjs'

const execute = promisify(execFile)
const npm = npmCommand()
const root = fileURLToPath(new URL('../', import.meta.url))
const output = resolve(process.argv[2] ?? join(root, 'artifacts/release'))
const targetPlatform = process.argv[3] ?? `${process.platform}-${process.arch}`
const lockFiles = { 'darwin-arm64': 'sidecar/requirements.lock', 'linux-x64': 'sidecar/locks/requirements.linux-x64.lock', 'win32-x64': 'sidecar/locks/requirements.win32-x64.lock' }
const requirementsSource = lockFiles[targetPlatform]
if (!requirementsSource) throw new Error(`尚未提供 ${targetPlatform} 的固定 Python 依赖锁，不能构建发行包`)
const sourcePath = path => join(root, path === 'sidecar/requirements.lock' ? requirementsSource : path)
await mkdir(output, { recursive: true })
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
if (manifest.license !== licenseMetadata) throw new Error('运行包必须声明完整许可组合')
if (manifest.private !== true) throw new Error('本次仅生成私有验证产物，private 必须保持 true')
const uiManifest = JSON.parse(await readFile(join(root, 'ui/package.json'), 'utf8'))
if (uiManifest.version !== manifest.version || uiManifest.peerDependencies?.[manifest.name] !== manifest.version) {
  throw new Error('客户端插件与运行包版本不一致；请重新构建后再打包')
}
const forbidden = /(^|\/)(?:node_modules|tests?|fixtures?|artifacts|__pycache__|\.instance|\.venv|\.git|\.cache)(\/|$)|(?:^|\/)(?:instance|credentials|secrets)\.json$|(?:^|\/)\.env(?:\.|$)|\.(?:pyc|sqlite3?|db|tgz|pem|key)$/i
const required = [...licenseFiles, 'lib/distribution/cli.js', 'lib/distribution/instance.js', 'lib/distribution/worker.js', 'lib/distribution/chat.js', 'lib/runtime/python.mjs', 'lib/product/tools/index.js',
  'lib/distribution/managed.js', 'lib/distribution/dsh-host.js', 'lib/distribution/dsh-settings-check.js', 'lib/distribution/resource-monitor.js',
  'lib/distribution/bootstrap/entry.js', 'lib/distribution/bootstrap/install.js', 'lib/distribution/bootstrap/maintenance.js', 'lib/distribution/bootstrap/resources.js',
  'lib/product/chat/tools.js', 'lib/product/ui/host.js', 'product/bundle/cordis.patch.yml', 'product/bundle/chat.patch.yml',
  'product/skills/chat/research-chat/SKILL.md', 'ui/client.js', 'ui/host.js', 'ui/package.json',
  'npm-shrinkwrap.json', 'sidecar/requirements.lock', 'sidecar/requirements.txt', 'third-party/DSH-LICENSE']
async function sourceFiles(directory) {
  const result = []
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name === '.npmignore' || entry.name.endsWith('.pyc')) continue
    const path = `${directory}/${entry.name}`
    if (/\.d\.[cm]?ts$|\.map$/.test(path)) continue
    if (/\.md$/i.test(path) && !['product/skills/', 'LICENSES/', 'third-party/'].some(prefix => path.startsWith(prefix))) continue
    if (entry.isSymbolicLink()) throw new Error(`源码目录不能依赖符号链接：${path}`)
    if (entry.isDirectory()) result.push(...await sourceFiles(path)); else result.push(path)
  }
  return result
}
for (const directory of ['sidecar/huohuo', 'product/bundle', 'product/skills', 'product/ui/assets']) required.push(...await sourceFiles(directory))
// npm automatically includes a root README. Pack an isolated runtime tree so repository
// documentation cannot enter the archive through npm defaults.
const files = new Set(['package.json', ...licenseFiles])
for (const path of manifest.files) {
  if (path === 'third-party') {
    for (const file of licenseFiles.filter(path => path.startsWith('third-party/'))) files.add(file)
  } else if ((await stat(join(root, path))).isDirectory()) {
    for (const file of await sourceFiles(path)) files.add(file)
  } else files.add(path)
}
const stage = await mkdtemp(join(output, '.runtime-'))
let packed
try {
  for (const path of files) {
    if (forbidden.test(path) || /^(?:docs|design)\//i.test(path)) throw new Error(`产物含禁止内容：${path}`)
    const source = sourcePath(path)
    const content = await readFile(source)
    if (/\/(?:Users|home)\/[^/\s"'`]+\/|[A-Z]:[\\/]Users[\\/]|https?:\/\/(?:linear\.app|chatgpt\.com\/space)/i.test(content.toString('utf8'))) {
      throw new Error(`产物包含本机路径或内部链接：${path}`)
    }
    const destination = join(stage, path)
    await mkdir(dirname(destination), { recursive: true })
    await copyFile(source, destination)
  }
  const { stdout } = await execute(npm.command, [...npm.prefix, 'pack', '--json', '--ignore-scripts',
    '--pack-destination', output, '--cache', join(root, 'artifacts/npm-cache')], { cwd: stage, maxBuffer: 8 * 1024 * 1024 })
  ;[packed] = JSON.parse(stdout)
} finally {
  await rm(stage, { recursive: true, force: true })
}
const paths = new Set(packed.files.map(file => file.path))
if (paths.size !== files.size || [...paths].some(path => !files.has(path))) throw new Error('npm 包文件与运行清单不一致')
const missing = [...new Set(required)].filter(path => !paths.has(path))
if (missing.length) throw new Error(`产物缺少文件：${missing.join(', ')}`)
const tarball = join(output, packed.filename)
const digest = createHash('sha256').update(await readFile(tarball)).digest('hex')
// Windows 的 tar 按控制台代码页转码文件名；保持 UTF-8 locale 才能与 npm 清单比对。
const tarEnv = process.platform === 'win32' ? { ...process.env, LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' } : process.env
const { stdout: listing } = await execute('tar', ['-tzf', packed.filename], { cwd: output, env: tarEnv, maxBuffer: 8 * 1024 * 1024 })
const actual = listing.trim().split(/\r?\n/).map(path => path.replace(/^package\//, '')).filter(path => path && !path.endsWith('/'))
if (actual.length !== paths.size || actual.some(path => !paths.has(path))) throw new Error('tgz 实际清单与 npm 返回清单不一致')
const lock = JSON.parse(await readFile(join(root, 'npm-shrinkwrap.json'), 'utf8'))
if (lock.name !== manifest.name || lock.version !== manifest.version) throw new Error('发行锁与包身份不一致')
for (const [name, spec] of Object.entries(manifest.dependencies)) {
  if (/^(?:workspace:|file:|link:|\/)/.test(spec)) throw new Error(`运行依赖不是独立 registry 版本：${name}`)
}
await writeFile(join(output, 'package-report.json'), JSON.stringify({
  name: manifest.name, version: manifest.version, private: manifest.private, tarball, sha256: digest,
  targetPlatform, requirementsSource,
  requirementsLockSha256: createHash('sha256').update(await readFile(sourcePath('sidecar/requirements.lock'))).digest('hex'),
  file_count: paths.size, required_checked: new Set(required).size, forbidden_count: 0,
  files: packed.files, source_files: await Promise.all([...new Set(required)].map(async path => ({ path,
    sha256: createHash('sha256').update(await readFile(sourcePath(path))).digest('hex') }))),
}, null, 2) + '\n')
await writeFile(tarball + '.sha256', `${digest}  ${packed.filename}\n`)
console.log(JSON.stringify({ tarball, sha256: digest, files: paths.size, status: 'passed' }, null, 2))
