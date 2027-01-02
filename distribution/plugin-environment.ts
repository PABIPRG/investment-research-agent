/** Plugin-owned components only. Never invokes the standalone product installer. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, rename, readdir, statfs } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { resolvePython } from '../runtime/python.mjs'
import { atomicJSON } from './bootstrap/state.js'
import { downloadArtifact, extractArchive, verifyArtifact } from './bootstrap/artifact.js'
import type { Artifact } from './bootstrap/release.js'
import { dependencyContractRunner, dependencyReuseRunner, type DependencyContract } from './dependency-reuse.js'

export type PreparationProgress = { stage: string; bytes?: number; totalBytes?: number; dependencyCount?: number; dependenciesInstalled?: boolean; dependenciesReused?: number }
export type ComponentRelease = { format: 1; version: string; id: string; files: Record<string, string>; migrations: Record<string, string> }
export type Command = (command: string, args: string[], onStdout?: (chunk: string) => void, pipInstall?: true) => Promise<void>
export class DependencySourceError extends Error {
  constructor(readonly reason: 'network' | 'missing-distribution' | 'incomplete-download', message: string) { super(message) }
}
const defaultIndexes = [
  'https://pypi.org/simple',
  'https://pypi.tuna.tsinghua.edu.cn/simple',
  'https://mirrors.ustc.edu.cn/pypi/simple',
]
function dependencyIndexes(override?: string): string[] {
  if (!override) return defaultIndexes
  const url = URL.parse(override)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw Error('业务依赖源必须使用不含凭据、查询参数或片段的 HTTPS 地址。')
  }
  return [url.href]
}
// These locks pin the full dependency set. Read the new venv locally before pip fetches anything.
const dependencyCheckRunner = String.raw`import importlib.metadata as metadata
import json,pathlib,re,sys
from pip._vendor.packaging.requirements import Requirement
from pip._vendor.packaging.utils import canonicalize_name

pins = {}
for lock in sys.argv[1:]:
    text = pathlib.Path(lock).read_text(encoding='utf-8')
    for line in text.replace('\\' + '\n', ' ').splitlines():
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        requirement = Requirement(re.split(r'\s+--hash=', line, maxsplit=1)[0])
        specs = list(requirement.specifier)
        if requirement.url or requirement.extras or len(specs) != 1 or specs[0].operator != '==' or '*' in specs[0].version:
            raise ValueError('Dependency count requires exact pins')
        if requirement.marker and not requirement.marker.evaluate():
            continue
        name = canonicalize_name(requirement.name)
        if name in pins and pins[name] != specs[0]:
            raise ValueError('Dependency count requires consistent pins')
        pins[name] = specs[0]

pending = []
for name, spec in pins.items():
    try:
        installed = metadata.version(name)
    except metadata.PackageNotFoundError:
        pending.append(name)
        continue
    if not spec.contains(installed, prereleases=True):
        pending.append(name)
`
export const dependencyPlanRunner = dependencyCheckRunner + '\nprint(json.dumps(pending), flush=True)'
export const dependencyVerificationRunner = dependencyCheckRunner + '\nassert not pending, "Dependency versions differ from lock: " + ", ".join(pending)'
// AKShare eagerly imports hundreds of provider modules. Keep the same lazy
// boundary as the business services: check discoverability without loading every
// provider on each startup. Import native runtime dependencies and the API itself.
export const environmentProbeRunner = 'import ssl,sqlite3,pydantic,requests,numpy,pandas,py_mini_racer; import importlib.util; assert importlib.util.find_spec("akshare") is not None; import huohuo.server'
// Older system Python may bundle pip without raw progress. Keep installation
// compatible: those versions still report package/activity updates without bytes.
export const pipProgressRunner = `import os,runpy,sys,time
os.environ['PIP_CONFIG_FILE'] = os.devnull
try:
 from pip._internal.cli import cmdoptions
 raw = 'raw' in cmdoptions.progress_bar().choices
except (ImportError,AttributeError,TypeError):
 raw = False
try:
 from pip._internal.operations.prepare import RequirementPreparer
 prepare_linked_requirement = RequirementPreparer._prepare_linked_requirement
except (ImportError,AttributeError):
 pass
else:
 # With --require-hashes pip prepares and verifies the full file before returning.
 def track_prepared_dependency(self, req, *args, **kwargs):
  result = prepare_linked_requirement(self, req, *args, **kwargs)
  if req.name:
   print('Huohuo dependency prepared ' + req.name, flush=True)
  return result
 RequirementPreparer._prepare_linked_requirement = track_prepared_dependency
 print('Huohuo dependency tracking active', flush=True)
# Load the preparation module first, as some pip versions have a circular
# import when the download module loads before the requirement classes.
try:
 from pip._internal.network import download as pip_download
 response_chunks = pip_download.response_chunks
except (ImportError,AttributeError):
 pass
else:
 def track_transfer(response, *args, **kwargs):
  try:
   total = max(0, int(response.headers.get('Content-Length') or 0))
  except (TypeError,ValueError):
   total = 0
  source = 'cache' if getattr(response, 'from_cache', False) else 'network'
  received = reported = 0
  last = time.monotonic()
  print(f'Huohuo transfer 0 {total} {source} receiving', flush=True)
  try:
   for chunk in response_chunks(response, *args, **kwargs):
    received += len(chunk)
    now = time.monotonic()
    if now - last >= 0.4:
     print(f'Huohuo transfer {received} {total} {source} receiving', flush=True)
     last, reported = now, received
    yield chunk
  except Exception:
   if total and received < total:
    print(f'Huohuo transfer {received} {total} {source} incomplete', flush=True)
   elif received != reported:
    print(f'Huohuo transfer {received} {total} {source} receiving', flush=True)
   raise
  if total and received < total:
   print(f'Huohuo transfer {received} {total} {source} incomplete', flush=True)
   from pip._internal.exceptions import NetworkConnectionError
   raise NetworkConnectionError('Incomplete dependency download: connection ended before Content-Length')
  print(f'Huohuo transfer {received} {total} {source} complete', flush=True)
 pip_download.response_chunks = track_transfer
 raw = False
sys.argv = ['pip', *sys.argv[1:], '--progress-bar=' + ('raw' if raw else 'off')]
try:
 from pip._internal.cli.cmdoptions import resume_retries
 sys.argv.append('--resume-retries=0')
except ImportError:
 pass
runpy.run_module('pip', run_name='__main__')`
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const readJSON = async (file: string) => JSON.parse(await readFile(file, 'utf8'))
function validContract(value: unknown): value is DependencyContract {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length > 0 && Object.keys(value).length <= 512
    && Object.entries(value).every(([name, digest]) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest)))
}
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
  progress: (progress: PreparationProgress) => Promise<void>; explicitPython?: string; managed?: boolean; pipIndex?: string
  onDependencyPlan?: (names: string[]) => void
  onPreparationRequired?: () => void
  /** A ready startup needs only the local versions/import probe. CLI preflight still runs full checks. */
  startup?: boolean
  /** A candidate must never quarantine or replace a previously completed slot. */
  preserveCompleted?: boolean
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
    const artifact = catalog.platforms?.[`${process.platform}-${process.arch}`] as (Artifact & { executable: string; build: string; apiAsset?: string }) | undefined
    if (catalog.format !== 1 || !artifact || !/^[a-f0-9]{64}$/.test(artifact.sha256)) throw Error('此平台尚无插件托管 Python，请安装 Python 3.11+ 后重试。')
    if (process.platform === 'linux' && !(process.report.getReport() as any).header?.glibcVersionRuntime) throw Error('托管 Python 需要 glibc；此系统请提供兼容的 Python 3.11+。')
    const archive = join(root, 'cache', artifact.sha256 + '.tgz')
    const target = join(root, 'runtimes', artifact.sha256)
    let installed = false
    try { installed = (await readJSON(join(target, 'complete.json'))).sha256 === artifact.sha256 } catch {}
    if (installed) {
      try { await command(join(target, artifact.executable), ['-c', 'import sys,ssl,sqlite3,venv; assert sys.version_info >= (3,11)']) }
      catch {
        signal.throwIfAborted()
        if (options.preserveCompleted) throw Error('原有托管 Python 未通过检查，已停止准备。请先启动火火修复。')
        installed = false
      }
    }
    if (!installed) {
      options.onPreparationRequired?.()
      // Reject poisoned cache, but permit a bounded retry to replace it.
      try { await verifyArtifact(archive, artifact) } catch (error: any) { if (error.code !== 'ENOENT') await rm(archive, { force: true }) }
      const fetchArtifact = options.fetcher ?? fetch
      const fetchPython: typeof fetch = async (input, init) => {
        if (input !== artifact.apiAsset) return fetchArtifact(input, init)
        const response = await fetchArtifact(input, { ...init, headers: { Accept: 'application/octet-stream' } })
        // Unauthenticated asset requests can return metadata instead of a download.
        if (response.ok && /json/i.test(response.headers.get('content-type') ?? '')) {
          await response.body?.cancel()
          return new Response(null, { status: 404 })
        }
        return response
      }
      const download = { ...artifact, mirrors: [...(artifact.mirrors ?? []), ...(artifact.apiAsset ? [artifact.apiAsset] : [])] }
      let updates = Promise.resolve(), last = 0
      let usingFallback = false
      let progressError: unknown
      try { await downloadArtifact(download, archive, fetchPython, event => {
        const now = Date.now()
        if (now - last < 250 && event.status === 'receiving') return
        last = now
        if (event.status === 'retry') usingFallback = true
        const stage = usingFallback
          ? event.status === 'retry' || event.status === 'start' ? '正在切换 Python 下载源' : '下载并校验 Python（备用源）'
          : '下载并校验 Python'
        updates = updates.then(() => progress({ stage, bytes: event.bytes, totalBytes: artifact.downloadBytes })).catch(error => { progressError ??= error })
      }, signal) } finally { await updates }
      if (progressError) throw progressError
      signal.throwIfAborted()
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
  const requirementsPath = join(packageDirectory, 'requirements.lock')
  const buildRequirementsPath = join(packageDirectory, 'build-requirements.lock')
  const requirements = await readFile(requirementsPath)
  if (!requirements.length || !/^[\w.-]+==/m.test(requirements.toString()) || !requirements.includes('--hash=sha256:')) throw Error('业务依赖锁缺失或无摘要，请重新安装插件。')
  const key = sha(identity + ':' + sha(requirements) + ':' + sha(await readFile(buildRequirementsPath)))
  const environment = join(root, 'environments', key)
  const executable = join(environment, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  const probe = ['-c', environmentProbeRunner]
  const versions = ['-c', dependencyVerificationRunner, buildRequirementsPath, requirementsPath]
  const localProbe = (python: string) => command(python, [
    '-c', dependencyVerificationRunner + '\n' + environmentProbeRunner, buildRequirementsPath, requirementsPath,
  ])
  const marker = join(environment, 'complete.json')
  let saved
  try { saved = await readJSON(marker) } catch { /* An incomplete slot is never selected. */ }
  const complete = saved?.key === key
  if (options.startup && complete && validContract(saved.contract)
      && saved.identity === identity && saved.requirements === sha(requirements)) {
    // Keep checking every active pin and native imports, without pip check, lock parsing
    // in a separate interpreter, or rewriting the receipt on every launch.
    try {
      await localProbe(executable)
      signal.throwIfAborted()
      return { python: executable, environment: key }
    } catch { signal.throwIfAborted() } // Confirm the failure with full checks before repair.
  }
  let contract: DependencyContract | undefined
  try {
    let output = ''
    await command(python.executable, ['-c', dependencyContractRunner, buildRequirementsPath, requirementsPath], chunk => { if (output.length <= 65536) output += chunk })
    const value: unknown = output.length <= 65536 ? JSON.parse(output) : null
    if (validContract(value)) contract = value
  } catch { /* Older pip or an unknown lock layout uses the existing hash-locked installer. */ }
  signal.throwIfAborted()
  if (complete) {
    // A marker alone is never sufficient evidence that the interpreter still works.
    await progress({ stage: '校验已有业务环境', dependenciesInstalled: true, ...(contract ? { dependenciesReused: Object.keys(contract).length } : {}) })
    try {
      await command(executable, ['-m', 'pip', '--isolated', 'check'])
      await command(executable, versions)
      await command(executable, probe)
      // Enrich legacy markers only after the existing environment passes all checks.
      if (contract && (!validContract(saved.contract) || saved.identity !== identity || saved.requirements !== sha(requirements))) {
        await atomicJSON(marker, { key, identity, requirements: sha(requirements), contract })
      }
      return { python: executable, environment: key }
    } catch {
      signal.throwIfAborted()
      if (options.preserveCompleted) throw Error('已有环境未通过新版检查，已保留原环境。请先检查原版能否正常启动。')
      await rename(environment, environment + '.damaged-' + randomUUID())
    }
  }
  let seed: { directory: string; names: string[] } | undefined
  if (contract) {
    // Only completed, owned slots with the same interpreter and recorded artifact
    // contract qualify. Legacy markers are learned on an ordinary successful start.
    const slots = await readdir(join(root, 'environments'), { withFileTypes: true }).catch((error: any) => { if (error.code === 'ENOENT') return []; throw error })
    for (const slot of slots) {
      if (!slot.isDirectory() || !/^[a-f0-9]{64}$/.test(slot.name) || slot.name === key) continue
      const directory = join(root, 'environments', slot.name)
      let saved: any
      try { saved = await readJSON(join(directory, 'complete.json')) } catch { continue }
      if (saved.key !== slot.name || saved.identity !== identity || !validContract(saved.contract)) continue
      const names = Object.keys(contract).filter(name => saved.contract[name] === contract![name])
      if (names.length === Object.keys(contract).length && Object.keys(saved.contract).length === names.length) {
        const existingPython = join(directory, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
        await progress({ stage: '校验已有业务环境', dependenciesInstalled: true, dependenciesReused: names.length })
        try {
          if (options.startup) await localProbe(existingPython)
          else {
            await command(existingPython, ['-m', 'pip', '--isolated', 'check'])
            await command(existingPython, versions)
            await command(existingPython, probe)
          }
          signal.throwIfAborted()
          return { python: existingPython, environment: slot.name }
        } catch { signal.throwIfAborted() }
      } else if (names.length > (seed?.names.length ?? 0)) seed = { directory, names }
    }
  }
  if (options.preserveCompleted) {
    for (const file of ['active-release.json', 'previous-release.json']) {
      const pointer = await readJSON(join(root, file)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (pointer?.environment === key) throw Error('现有环境的完成记录缺失，已停止更新。请先启动原版修复。')
    }
  }
  options.onPreparationRequired?.()
  // Only the incomplete candidate slot is replaced. Existing completed slots and DB remain untouched.
  await rm(environment, { recursive: true, force: true })
  await mkdir(join(root, 'environments'), { recursive: true, mode: 0o700 })
  await progress({ stage: '准备独立业务环境' })
  await command(python.executable, ['-m', 'venv', environment])
  let dependenciesReused: number | undefined
  if (seed) {
    await progress({ stage: '复用已安装的业务依赖' })
    try {
      let output = ''
      await command(executable, ['-c', dependencyReuseRunner, seed.directory, JSON.stringify(seed.names)], chunk => { if (output.length <= 8192) output += chunk })
      const names: unknown = output.length <= 8192 ? JSON.parse(output) : null
      if (!Array.isArray(names) || !names.every(name => typeof name === 'string' && seed!.names.includes(name))) throw Error('Invalid dependency reuse result')
      dependenciesReused = new Set(names).size
    } catch {
      signal.throwIfAborted()
      // A partially copied candidate cannot be selected. Leave the source intact.
      await rm(environment, { recursive: true, force: true })
      await progress({ stage: '准备独立业务环境' })
      await command(python.executable, ['-m', 'venv', environment])
      dependenciesReused = 0
    }
  }
  let plan: string[] | undefined
  try {
    let output = ''
    const limit = 8192
    await command(executable, ['-c', dependencyPlanRunner, buildRequirementsPath, requirementsPath], chunk => {
      if (output.length <= limit) output += chunk.slice(0, limit + 1 - output.length)
    })
    const names: unknown = output.length <= limit ? JSON.parse(output) : null
    if (Array.isArray(names) && names.every(name => typeof name === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))) {
      plan = [...new Set<string>(names)]
    }
  } catch {
    // Counting is advisory. Compatibility failures here must leave pip as the authority.
  }
  signal.throwIfAborted()
  if (plan) options.onDependencyPlan?.(plan)
  const dependencyCount = plan?.length
  const indexes = dependencyIndexes(options.pipIndex)
  const stage = dependencyCount === 0 ? '校验业务依赖' : '准备并校验业务依赖'
  const reuseProgress = dependenciesReused === undefined ? {} : { dependenciesReused }
  await progress({ stage, dependencyCount, ...reuseProgress })
  let preferred = 0
  let bypassCache = false
  for (const [lock, flag] of [[buildRequirementsPath, '--only-binary=:all:'], [requirementsPath, '--no-build-isolation']]) {
    if (contract && plan) {
      const names = [...(await readFile(lock, 'utf8')).matchAll(/^([\w.-]+)==/gm)].map(match => match[1].toLowerCase().replace(/[-_.]+/g, '-'))
      if (!plan.some(name => names.includes(name))) continue
    }
    for (let attempt = 0; attempt < Math.max(2, indexes.length); attempt++) {
      signal.throwIfAborted()
      const source = (preferred + attempt) % indexes.length
      try {
        await command(executable, ['-c', pipProgressRunner, '--isolated', 'install', '--disable-pip-version-check',
          '--no-input', '--require-hashes', '--index-url', indexes[source], '--retries', '0', '--timeout', '20',
          ...(bypassCache ? ['--no-cache-dir'] : ['--cache-dir', join(root, 'cache/pip')]), flag, '-r', lock], undefined, true)
        preferred = source
        break
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof DependencySourceError)) throw error
        // A truncated cached response must not poison the next attempt. Keep the
        // healthy shared cache intact, but bypass it for the remainder of this run.
        if (error.reason === 'incomplete-download') bypassCache = true
        const limit = indexes.length === 1 && error.reason !== 'incomplete-download' ? 1 : Math.max(2, indexes.length)
        if (attempt + 1 >= limit) throw error
        await progress({ stage: indexes.length === 1 ? '正在重试业务依赖下载' : '正在切换业务依赖下载源', dependencyCount, ...reuseProgress })
      }
    }
  }
  await progress({ stage: '检查依赖版本与可用性', dependencyCount, dependenciesInstalled: true, ...reuseProgress })
  await command(executable, ['-m', 'pip', '--isolated', 'check'])
  await command(executable, versions)
  await command(executable, probe)
  signal.throwIfAborted()
  await atomicJSON(join(environment, 'complete.json'), { key, identity, requirements: sha(requirements), ...(contract ? { contract } : {}) })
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
