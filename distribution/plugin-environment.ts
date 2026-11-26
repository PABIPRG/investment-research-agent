/** Plugin-owned components only. Never invokes the standalone product installer. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, rename, statfs } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { resolvePython } from '../runtime/python.mjs'
import { atomicJSON } from './bootstrap/state.js'
import { downloadArtifact, extractArchive, verifyArtifact } from './bootstrap/artifact.js'
import type { Artifact } from './bootstrap/release.js'

export type PreparationProgress = { stage: string; bytes?: number; totalBytes?: number }
export type ComponentRelease = { format: 1; version: string; id: string; files: Record<string, string>; migrations: Record<string, string> }
export type Command = (command: string, args: string[]) => Promise<void>
// Older system Python may bundle pip without raw progress. Keep installation
// compatible: those versions still report package/activity updates without bytes.
export const pipProgressRunner = `import runpy,sys
try:
 from pip._internal.cli.cmdoptions import progress_bar
 raw = 'raw' in progress_bar().choices
except (ImportError,AttributeError,TypeError):
 raw = False
sys.argv = ['pip', *sys.argv[1:], '--progress-bar=' + ('raw' if raw else 'off')]
runpy.run_module('pip', run_name='__main__')`
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const readJSON = async (file: string) => JSON.parse(await readFile(file, 'utf8'))
export async function componentRelease(directory: string): Promise<ComponentRelease> {
  const release = await readJSON(join(directory, 'component-release.json')) as ComponentRelease
  if (release.format !== 1 || !release.version || !release.files || !release.migrations
    || release.id !== sha(JSON.stringify({ version: release.version, files: release.files, migrations: release.migrations }))) throw Error('插件组件清单无效，请重新安装候选包。')
  for (const [path, digest] of Object.entries(release.files)) {
    if (!path || path.includes('\\') || path.split('/').some(part => part === '..' || !part) || resolve(directory, path) !== join(directory, path)
      || !resolve(directory, path).startsWith(resolve(directory) + sep) || !/^[a-f0-9]{64}$/.test(digest)) throw Error('插件组件清单路径无效。')
    if (sha(await readFile(join(directory, path))) !== digest) throw Error('插件组件校验失败，请重新安装候选包。')
  }
  return release
}

export async function checkDisk(root: string, required = 1024 * 1024 * 1024) {
  const disk = await statfs(root)
  if (disk.bavail * disk.bsize < required) throw Error('可用磁盘空间不足，请至少保留 1 GB 后重试。')
}

/** Called only under the data-directory owner lock. Incomplete slots are never selected. */
export async function prepareEnvironment(options: {
  root: string; packageDirectory: string; command: Command; signal: AbortSignal
  progress: (progress: PreparationProgress) => Promise<void>; explicitPython?: string; managed?: boolean
  discover?: typeof resolvePython; fetcher?: typeof fetch; disk?: typeof checkDisk
}): Promise<{ python: string; environment: string }> {
  const { root, packageDirectory, command, signal, progress } = options
  signal.throwIfAborted()
  await (options.disk ?? checkDisk)(root)
  await progress({ stage: '检查 Python 环境' })
  let python: { executable: string; version: string } | undefined
  if (!options.managed) {
    try { python = await (options.discover ?? resolvePython)({ explicit: options.explicitPython ?? '', candidates: ['python3', 'python', '/opt/homebrew/bin/python3', '/usr/local/bin/python3'] }) }
    catch (error) { if (options.explicitPython) throw Error('指定的 Python 无法运行，请修正启动配置后重试。', { cause: error }) }
  }
  let identity: string
  if (python) identity = `${python.executable}:${python.version}`
  else {
    const catalog = await readJSON(join(packageDirectory, 'python-catalog.json'))
    const artifact = catalog.platforms?.[`${process.platform}-${process.arch}`] as (Artifact & { executable: string; build: string }) | undefined
    if (catalog.format !== 1 || !artifact || !/^[a-f0-9]{64}$/.test(artifact.sha256)) throw Error('此平台尚无插件托管 Python，请安装 Python 3.11+ 后重试。')
    if (process.platform === 'linux' && !(process.report.getReport() as any).header?.glibcVersionRuntime) throw Error('托管 Python 需要 glibc；此系统请提供兼容的 Python 3.11+。')
    const archive = join(root, 'cache', artifact.sha256 + '.tgz')
    const target = join(root, 'runtimes', artifact.sha256)
    // Reject poisoned cache, but permit a bounded retry to replace it.
    try { await verifyArtifact(archive, artifact) } catch (error: any) { if (error.code !== 'ENOENT') await rm(archive, { force: true }) }
    let updates = Promise.resolve(), last = 0
    let progressError: unknown
    try { await downloadArtifact(artifact, archive, options.fetcher, event => {
      const now = Date.now()
      if (now - last < 250 && event.status === 'receiving') return
      last = now
      updates = updates.then(() => progress({ stage: '下载并校验 Python', bytes: event.bytes, totalBytes: artifact.downloadBytes })).catch(error => { progressError ??= error })
    }, signal) } finally { await updates }
    if (progressError) throw progressError
    signal.throwIfAborted()
    let installed = false
    try { installed = (await readJSON(join(target, 'complete.json'))).sha256 === artifact.sha256 } catch {}
    if (installed) {
      try { await command(join(target, artifact.executable), ['-c', 'import sys,ssl,sqlite3,venv; assert sys.version_info >= (3,11)']) }
      catch { signal.throwIfAborted(); installed = false }
    }
    if (!installed) {
      await progress({ stage: '展开并检查 Python' })
      await mkdir(join(root, 'runtimes'), { recursive: true, mode: 0o700 })
      const staging = join(root, 'runtimes', '.prepare-' + randomUUID())
      try {
        await extractArchive(archive, staging, artifact.expandedBytes)
        signal.throwIfAborted()
        await command(join(staging, artifact.executable), ['-c', 'import sys,ssl,sqlite3,venv; assert sys.version_info >= (3,11)'])
        await atomicJSON(join(staging, 'complete.json'), { sha256: artifact.sha256 })
        await rm(target, { recursive: true, force: true })
        await rename(staging, target)
      } finally { await rm(staging, { recursive: true, force: true }) }
    }
    python = { executable: join(target, artifact.executable), version: artifact.build }
    identity = artifact.sha256
  }
  const requirements = await readFile(join(packageDirectory, 'requirements.lock'))
  if (!requirements.length || !/^[\w.-]+==/m.test(requirements.toString()) || !requirements.includes('--hash=sha256:')) throw Error('业务依赖锁缺失或无摘要，请重新安装插件。')
  const key = sha(identity + ':' + sha(requirements) + ':' + sha(await readFile(join(packageDirectory, 'build-requirements.lock'))))
  const environment = join(root, 'environments', key)
  const executable = join(environment, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  const probe = ['-c', 'import ssl,sqlite3,pydantic,requests,akshare; import huohuo.server']
  const versions = ['-c', 'import importlib.metadata as m,re,pathlib,sys; pins=re.findall(r"^([\\w.-]+)==([^ \\n]+)",pathlib.Path(sys.argv[1]).read_text(),re.M); assert pins; assert all(m.version(name)==version for name,version in pins), "Dependency versions differ from lock"', join(packageDirectory, 'requirements.lock')]
  let complete = false
  try { complete = (await readJSON(join(environment, 'complete.json'))).key === key } catch {}
  if (complete) {
    // A marker alone is never sufficient evidence that the interpreter still works.
    await progress({ stage: '校验已有业务环境' })
    try {
      await command(executable, ['-m', 'pip', '--isolated', 'check'])
      await command(executable, versions)
      await command(executable, probe)
      return { python: executable, environment: key }
    } catch {
      signal.throwIfAborted()
      await rename(environment, environment + '.damaged-' + randomUUID())
    }
  }
  // Only the incomplete candidate slot is replaced. Existing completed slots and DB remain untouched.
  await rm(environment, { recursive: true, force: true })
  await mkdir(join(root, 'environments'), { recursive: true, mode: 0o700 })
  await progress({ stage: '准备独立业务环境' })
  await command(python.executable, ['-m', 'venv', environment])
  await progress({ stage: '下载并校验业务依赖' })
  await command(executable, ['-c', pipProgressRunner, '--isolated', 'install', '--disable-pip-version-check', '--no-input', '--require-hashes', '--only-binary=:all:', '--cache-dir', join(root, 'cache/pip'), '-r', join(packageDirectory, 'build-requirements.lock')])
  await command(executable, ['-c', pipProgressRunner, '--isolated', 'install', '--no-build-isolation', '--disable-pip-version-check', '--no-input', '--require-hashes', '--cache-dir', join(root, 'cache/pip'), '-r', join(packageDirectory, 'requirements.lock')])
  await progress({ stage: '检查依赖版本与可用性' })
  await command(executable, ['-m', 'pip', '--isolated', 'check'])
  await command(executable, versions)
  await command(executable, probe)
  signal.throwIfAborted()
  await atomicJSON(join(environment, 'complete.json'), { key, identity, requirements: sha(requirements) })
  return { python: executable, environment: key }
}

/** Called before sidecar can migrate/write DB. Existing migration semantics remain authoritative. */
export async function checkComponentCompatibility(root: string, release: ComponentRelease) {
  let previous: ComponentRelease | undefined
  try { previous = (await readJSON(join(root, 'active-release.json'))).release }
  catch (error: any) { if (error.code !== 'ENOENT') throw error }
  if (previous) for (const [name, digest] of Object.entries(previous.migrations)) {
    if (release.migrations[name] !== digest) throw Error('当前数据对应的迁移与此插件版本不兼容，已停止启动；请重新安装兼容版本。')
  }
}
export async function activateComponents(root: string, release: ComponentRelease, environment: string) {
  let previous: unknown
  try { previous = await readJSON(join(root, 'active-release.json')) } catch (error: any) { if (error.code !== 'ENOENT') throw error }
  if (previous && (previous as any).release?.id !== release.id) await atomicJSON(join(root, 'previous-release.json'), previous)
  await atomicJSON(join(root, 'active-release.json'), { release, environment, activatedAt: new Date().toISOString() })
}
