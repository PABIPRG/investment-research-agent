import { interruptProcessTree } from '../processes.js'
import { readFile, mkdir, access, rename, rm, realpath, readdir } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { release as osRelease } from 'node:os'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { atomicJSON, withLock } from './state.js'
import { validateRelease, type Release } from './release.js'
import { downloadArtifact, extractArchive, verifyArtifact, type DownloadProgress } from './artifact.js'
import { evaluateResources, sampleResources, diskBudgets, type ResourceSample } from './resources.js'
import { npmCommand } from '../../runtime/npm.mjs'
import { assertLibcCompatible } from './catalog.js'
import { assertRuntimeVersion, assertRuntimeBaseline } from '../../runtime/compatibility.mjs'

export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
async function ownedDirectory(path: string, owner: string): Promise<void> {
  await mkdir(resolve(path, '..'), { recursive: true, mode: 0o700 })
  try {
    await mkdir(path, { mode: 0o700 })
    await atomicJSON(join(path, '.huohuo-owner.json'), { format: 1, owner })
  } catch (e: any) {
    if (e.code !== 'EEXIST') throw e
    const marker = JSON.parse(await readFile(join(path, '.huohuo-owner.json'), 'utf8'))
    if (marker.format !== 1 || marker.owner !== owner) throw new Error('目录归属无法核验；未接管或覆盖')
  }
}
export interface Installation {
  format: 1; release: Release; releaseDigest: string; home: string
  status: 'installing' | 'blocked' | 'failed' | 'prepared' | 'uninstalled' | 'ready'; stage: string
  stages: Record<string, { inputDigest: string; outputDigest?: string; startedAt: string; endedAt?: string; status: string; errorCode?: string }>
}
export interface InstallHooks {
  fetcher?: typeof fetch
  bundleDirectory?: string
  sample?: (paths: string[]) => Promise<ResourceSample>
  run?: (command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) => Promise<void>
  progress?: (stage: string) => void
  confirm?: (plan: InstallPlan) => Promise<boolean>
  downloadProgress?: (file: { name: string; index: number; total: number; size: number }, event: Parameters<DownloadProgress>[0]) => void
}

export interface InstallPlan {
  home: string
  resources: ReturnType<typeof evaluateResources>
  downloads: { name: string; size: number; host: string }[]
  bundled: number
  cached: number
  upstreamWheelCount?: number
}

export async function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env, onInterrupt?: () => Promise<boolean>): Promise<void> {
  await new Promise<void>((done, fail) => {
    const child = spawn(command, args, { cwd, env, stdio: 'inherit', detached: process.platform !== 'win32' })
    let interrupted = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const kill = (signal: NodeJS.Signals) => {
      interruptProcessTree(child, signal)
    }
    const stop = () => {
      if (interrupted) return
      interrupted = true
      // A running managed instance owns a cooperative stop endpoint. Let it
      // close the Python parent pipe and release locks before a forced fallback.
      if (process.platform === 'win32' && onInterrupt) {
        void onInterrupt().then(stopping => { if (!stopping) kill('SIGTERM') }, () => kill('SIGTERM'))
        timer = setTimeout(() => kill('SIGKILL'), 8000)
      } else { kill('SIGTERM'); timer = setTimeout(() => kill('SIGKILL'), 3000) }
    }
    process.on('SIGINT', stop); process.on('SIGTERM', stop)
    const cleanup = () => { clearTimeout(timer); process.off('SIGINT', stop); process.off('SIGTERM', stop) }
    child.once('error', error => { cleanup(); fail(error) })
    child.once('close', code => { cleanup(); code === 0 && (!interrupted || process.platform === 'win32' && onInterrupt !== undefined) ? done() : fail(Object.assign(new Error('本机安装子进程失败或中止，保留原阶段与实例'), { code: interrupted ? 'INTERRUPTED' : `CHILD_${code}` })) })
  })
}

export async function readInstallation(home: string, recordFile: 'installation.json' | 'state/upgrade-target.json' = 'installation.json'): Promise<Installation | undefined> {
  let record: Installation
  try { record = JSON.parse(await readFile(join(home, recordFile), 'utf8')) }
  catch (e: any) { if (e.code === 'ENOENT') return; throw new Error('安装记录无法读取，未重建实例', { cause: e }) }
  if (record.format !== 1 || record.home !== home || !record.stages || !['installing','blocked','failed','prepared','uninstalled','ready'].includes(record.status)) throw new Error('安装格式不兼容或目录绑定变化')
  validateRelease(record.release)
  if (record.releaseDigest !== digest(record.release)) throw new Error('安装发行摘要变化，停止恢复')
  return record
}

/** Legacy resource rejections before downloads may select the current entry's release. */
export function canRefreshPreflight(record: Installation | undefined): boolean {
  return record?.status === 'blocked' && record.stage === 'preflight'
    && record.stages.preflight?.status === 'failed'
    && record.stages.preflight?.errorCode === 'RESOURCE_BLOCKED'
    && Object.keys(record.stages).every(stage => stage === 'preflight')
}

export function installationPaths(home: string, release: Release) {
  const id = `${release.version}-${digest(release).slice(0, 16)}`
  const directory = join(home, 'releases', id)
  // A bundled download lock can differ from the legacy offline archive for the same Python lock.
  const dependencyBundle = release.pythonDependencies.bundled ? `-${release.pythonDependencies.sha256.slice(0, 16)}` : ''
  return { directory, runtime: join(directory, 'node_modules/@huohuo/research-agent'),
    python: join(home, 'runtimes/python', release.python.sha256),
    environment: join(home, 'environments', `${release.python.sha256.slice(0, 16)}-${release.requirementsSha256.slice(0, 16)}${dependencyBundle}`),
    archive: join(home, 'cache', release.runtime.sha256 + '.tgz'),
    pythonArchive: join(home, 'cache', release.python.sha256 + '.tgz') }
}

function versionAtLeast(actual: string, minimum: string) {
  if (![actual, minimum].every(value => /^\d+(?:\.\d+)*$/.test(value))) return false
  const a = actual.split('.').map(Number), b = minimum.split('.').map(Number)
  if ([...a, ...b].some(n => !Number.isSafeInteger(n))) return false
  for (let i = 0; i < Math.max(a.length, b.length); i++) { if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0) }
  return true
}

// Linux appends a distro/build identifier to the numeric kernel release. Compare
// kernel versions, not distro build numbers; this is not a security patch check.
export function osReleaseAtLeast(actual: string, minimum: string, platform: NodeJS.Platform = process.platform) {
  if (platform !== 'linux') return versionAtLeast(actual, minimum)
  const numericRelease = (value: string) => /^(\d+(?:\.\d+)*)(?:-[A-Za-z0-9][A-Za-z0-9.+_-]*)?$/.exec(value)?.[1]
  const a = numericRelease(actual), b = numericRelease(minimum)
  return a !== undefined && b !== undefined && versionAtLeast(a, b)
}

export function assertHostCompatible(release: Release, host = {
  os: process.platform as string, arch: process.arch as string, osRelease: osRelease(), node: process.versions.node,
}): void {
  assertRuntimeVersion('node', host.node)
  assertRuntimeBaseline(release)
  if (release.platform.os !== host.os || release.platform.arch !== host.arch) {
    throw new Error(`当前设备 ${host.os}-${host.arch}，此发行需要 ${release.platform.os}-${release.platform.arch}。请使用适配当前设备的发行版本；未下载或切换程序。`)
  }
  if (!osReleaseAtLeast(host.osRelease, release.platform.minimumOsRelease, host.os as NodeJS.Platform)) {
    throw new Error(`当前 ${host.os} 系统版本 ${host.osRelease}，此发行要求至少 ${release.platform.minimumOsRelease}。请升级系统或使用适配当前系统的发行版本；未下载或切换程序。`)
  }
  assertLibcCompatible(release)
}

export async function install(home: string, candidate: unknown, hooks: InstallHooks = {}, programsOnly = false): Promise<Installation> {
  home = resolve(home)
  await mkdir(home, { recursive: true, mode: 0o700 })
  home = await realpath(home)
  return withLock(join(home, 'state/install.lock'), async () => {
    if (!programsOnly) {
      try { await access(join(home, 'state/default-run.lock')); throw new Error('实例仍有运行锁；先正常停止自己的实例再修复程序') }
      catch (e: any) { if (e.code !== 'ENOENT') throw e }
    }
    const recordFile = programsOnly ? 'state/upgrade-target.json' : 'installation.json'
    const recordPath = join(home, recordFile)
    let record = await readInstallation(home, recordFile)
    if (!programsOnly && !record && (await readdir(home)).some(name => name !== 'state')) throw new Error('目录含无安装记录的既有内容；请核查归属或选择空目录')
    if (!programsOnly && !record && (await readdir(join(home, 'state'))).some(name => name !== 'install.lock')) throw new Error('目录含无法确认归属的状态；未重建安装')
    if (programsOnly && (await readInstallation(home))?.status !== 'ready') throw new Error('当前安装不完整，先修复原版本')
    if (!programsOnly && candidate && canRefreshPreflight(record)) {
      const next = validateRelease(candidate)
      if (digest(next) !== record!.releaseDigest) {
        assertHostCompatible(next)
        record = undefined
        hooks.progress?.('recheck-preflight-release')
      }
    }
    const bundleDirectory = hooks.bundleDirectory
    if (!programsOnly && record && bundleDirectory && candidate
      && ['installing', 'blocked', 'failed'].includes(record.status)
      && ['preflight', 'download'].includes(record.stage)
      && Object.keys(record.stages).every(stage => stage === 'preflight' || stage === 'download')) {
      const hasFile = async (path: string) => {
        try { await access(path); return true }
        catch (error: any) { if (error.code === 'ENOENT') return false; throw error }
      }
      const bundled = (release: Release) => [release.runtime, release.python, release.pythonDependencies].filter(artifact => artifact.bundled)
      const oldAssets = bundled(record.release)
      const available = await Promise.all(oldAssets.map(async artifact => {
        const file = artifact.sha256 + '.tgz'
        return await hasFile(join(bundleDirectory, file)) || await hasFile(join(home, 'cache', file))
      }))
      if (available.includes(false)) {
        const next = validateRelease(candidate)
        const nextAssets = bundled(next)
        if (next.runtime.bundled && next.version === record.release.version
          && (await Promise.all(nextAssets.map(artifact => hasFile(join(bundleDirectory, artifact.sha256 + '.tgz'))))).every(Boolean)) {
          record = undefined
          hooks.progress?.('resume-current-package')
        }
      }
    }
    const release = record?.release ?? validateRelease(candidate)
    assertHostCompatible(release)
    // Recheck on resume as well: the terminal's npm may have changed since preflight.
    const npm = npmCommand()
    const npmVersion = await promisify(execFile)(npm.command, [...npm.prefix, '--version'], { timeout: 5000 })
      .then(({ stdout }) => stdout.trim(), () => 'unknown（无法执行 npm --version）')
    assertRuntimeVersion('npm', npmVersion)
    record ??= { format: 1, release, releaseDigest: digest(release), home, status: 'installing', stage: 'preflight', stages: {} }
    await atomicJSON(recordPath, record)
    const paths = installationPaths(home, release)
    const execute = hooks.run ?? run
    const sample = hooks.sample ?? sampleResources
    const files = [
      { name: '火火运行包', artifact: release.runtime, path: paths.archive },
      { name: 'Python 运行环境', artifact: release.python, path: paths.pythonArchive },
      { name: 'Python 依赖清单或离线包', artifact: release.pythonDependencies, path: join(home, 'cache', release.pythonDependencies.sha256 + '.tgz') },
    ]
    const withActivity = async (label: string, action: () => Promise<void>) => {
      hooks.progress?.(label)
      const timer = hooks.progress && setInterval(() => hooks.progress?.(`${label}仍在进行，请稍候`), 20_000)
      try { await action() } finally { if (timer) clearInterval(timer) }
    }
    const cached = async (path: string, artifact: Release['pythonDependencies']) => {
      try { await verifyArtifact(path, artifact); return true }
      catch (error: any) { if (error.code === 'ENOENT') return false; throw error }
    }
    const installed = async () => {
      try {
        const owner = JSON.parse(await readFile(join(paths.python, '.huohuo-owner.json'), 'utf8'))
        await access(join(paths.python, release.python.executable))
        const python = owner.owner === release.python.sha256
        const root = join(home, 'instances/default')
        const initialization = JSON.parse(await readFile(join(root, 'initialization.json'), 'utf8'))
        const dependencies = JSON.parse(await readFile(join(paths.environment, '.dependencies-ready.json'), 'utf8'))
        const worker = JSON.parse(await readFile(join(root, 'worker-install.json'), 'utf8'))
        const chat = JSON.parse(await readFile(join(root, 'dsh/profiles/huohuo-chat/installed.json'), 'utf8'))
        for (const profile of ['huohuo-chat','huohuo-worker','huohuo-strategy-worker']) await access(join(root, 'dsh/profiles', profile, 'node_modules/@huohuo/research-agent/package.json'))
        await access(join(paths.runtime, 'lib/distribution/managed.js'))
        return { python, dependencies: initialization.package_sha256 === release.runtime.sha256 && initialization.status === 'complete'
          && dependencies.sha256 === release.pythonDependencies.sha256 && worker.complete === true && chat.complete === true }
      } catch (error: any) {
        if (error.code !== 'ENOENT') throw error
        // Python is a separately verified component even while the aggregate Profile/dependency group is incomplete.
        try {
          const owner = JSON.parse(await readFile(join(paths.python, '.huohuo-owner.json'), 'utf8'))
          await access(join(paths.python, release.python.executable))
          return { python: owner.owner === release.python.sha256, dependencies: false }
        } catch { return { python: false, dependencies: false } }
      }
    }
    const installPlan = async (): Promise<InstallPlan> => {
      const [cacheHits, inventory] = await Promise.all([Promise.all(files.map(file => cached(file.path, file.artifact))), installed()])
      const remainingDependencies = inventory.dependencies ? 0 : release.budget.dependenciesBytes
      const costs = [
        { path: join(home, 'cache'), bytes: files.reduce((sum, file, index) => sum + (cacheHits[index] ? 0 : file.artifact.downloadBytes), 0) },
        { path: paths.directory, bytes: inventory.dependencies ? 0 : release.runtime.expandedBytes + release.budget.installTemporaryBytes },
        { path: paths.python, bytes: inventory.python ? 0 : release.python.expandedBytes },
        { path: paths.environment, bytes: 0 },
        { path: join(home, 'instances/default'), bytes: 0 },
        { path: paths.directory, bytes: inventory.dependencies ? 0 : release.pythonDependencies.expandedBytes },
        { path: join(home, 'backups'), bytes: release.budget.backupBytes },
      ]
      const observation = await sample(costs.map(c => c.path)).catch((): ResourceSample => ({
        availableMemoryBytes: null, pressure: 'unknown', sampledAt: new Date().toISOString(),
        adapter: process.platform, disks: [],
      }))
      // Reserve the aggregate dependency envelope once per actual filesystem, including Profile paths.
      const dependencyPaths = [paths.directory, paths.environment, join(home, 'instances/default')]
      const volumes = new Set<string>()
      for (const path of dependencyPaths) {
        const device = diskBudgets(observation, [{ path, bytes: 0 }], 0)[0].device
        if (!volumes.has(device)) { volumes.add(device); costs.push({ path, bytes: remainingDependencies }) }
      }
      const result = evaluateResources(observation, release.budget, costs)
      await atomicJSON(join(home, 'state/resources.json'), result)
      const pendingFiles = files.filter((_, index) => !cacheHits[index])
      return {
        home, resources: result, cached: files.length - pendingFiles.length,
        bundled: pendingFiles.filter(file => file.artifact.bundled).length,
        upstreamWheelCount: inventory.dependencies ? undefined : release.pythonDependencies.upstreamWheelCount,
        downloads: pendingFiles.filter(file => !file.artifact.bundled).map(file => ({
          name: file.name, size: file.artifact.downloadBytes, host: new URL(file.artifact.url).hostname,
        })),
      }
    }
    const stage = async (name: string, action: () => Promise<unknown>) => {
      hooks.progress?.(name)
      record!.stage = name; record!.status = 'installing'
      const inputDigest = digest({ release: record!.releaseDigest, stage: name })
      const entry = { inputDigest, startedAt: new Date().toISOString(), status: 'running' } as Installation['stages'][string]
      record!.stages[name] = entry
      await atomicJSON(recordPath, record)
      try {
        const output = await action()
        entry.status = 'verified'; entry.outputDigest = digest(output ?? null); entry.endedAt = new Date().toISOString()
      } catch (error: any) {
        entry.status = 'failed'; entry.endedAt = new Date().toISOString()
        entry.errorCode = typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'STAGE_FAILED'
        record!.status = entry.errorCode === 'INSTALL_CANCELLED' ? 'blocked' : 'failed'
        await atomicJSON(recordPath, record)
        throw error
      }
      await atomicJSON(recordPath, record)
    }
    await stage('preflight', async () => {
      const probe = join(home, `.write-probe-${randomUUID()}`)
      try { await atomicJSON(probe, { probe: true }) } finally { await rm(probe, { force: true }) }
      const plan = await installPlan()
      if (hooks.confirm && !await hooks.confirm(plan)) {
        throw Object.assign(new Error('已取消安装，本次没有进入下载。'), { code: 'INSTALL_CANCELLED' })
      }
    })
    await stage('download', async () => {
      for (const [index, file] of files.entries()) {
        const progress = (event: Parameters<DownloadProgress>[0]) => hooks.downloadProgress?.({
          name: file.name, index: index + 1, total: files.length, size: file.artifact.downloadBytes,
        }, event)
        try {
          await downloadArtifact(file.artifact, file.path, hooks.fetcher, progress)
        } catch (error) {
          progress({ status: 'failed', bytes: 0 })
          throw new Error(`${file.name}处理失败。 ${error instanceof Error ? error.message : '请重试安装。'}`, { cause: error })
        }
      }
      return [release.runtime.sha256, release.python.sha256, release.pythonDependencies.sha256]
    })
    await stage('install-runtime', async () => {
      try {
        await access(paths.python)
        const marker = JSON.parse(await readFile(join(paths.python, '.huohuo-owner.json'), 'utf8'))
        if (marker.owner !== release.python.sha256) throw new Error('受管 Python 归属不符')
        await access(join(paths.python, release.python.executable)); return release.python.sha256
      } catch (e: any) { if (e.code !== 'ENOENT') throw e }
      await mkdir(join(home, 'runtimes/python'), { recursive: true, mode: 0o700 })
      const staging = `${paths.python}.${randomUUID()}.staging`
      try {
        await extractArchive(paths.pythonArchive, staging, release.python.expandedBytes)
        await access(join(staging, release.python.executable))
        await atomicJSON(join(staging, '.huohuo-owner.json'), { format: 1, owner: release.python.sha256 })
        await rename(staging, paths.python)
      } finally { await rm(staging, { recursive: true, force: true }) }
      return release.python.sha256
    })
    await stage('install-dependencies', async () => {
      await ownedDirectory(paths.directory, record!.releaseDigest)
      // npm uses the runtime package's shrinkwrap. No dependency lifecycle scripts are allowed.
      await atomicJSON(join(paths.directory, 'package.json'), { name: 'huohuo-managed-release', private: true,
        dependencies: { '@huohuo/research-agent': `file:${paths.archive}` } })
      const npm = npmCommand()
      await withActivity('安装 npm 依赖', () => execute(npm.command, [...npm.prefix, 'install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', '--cache', join(home, 'cache/npm')], paths.directory))
      const runtime = JSON.parse(await readFile(join(paths.runtime, 'package.json'), 'utf8'))
      if (runtime.name !== release.runtime.name || runtime.version !== release.version) throw new Error('运行包身份不符')
      const requirements = await readFile(join(paths.runtime, 'sidecar/requirements.lock'))
      if (createHash('sha256').update(requirements).digest('hex') !== release.requirementsSha256) throw new Error('Python 依赖锁摘要不符')
      const assembly = await readFile(join(paths.runtime, 'npm-shrinkwrap.json'))
      if (createHash('sha256').update(assembly).digest('hex') !== release.dsh.assemblySha256) throw new Error('DSH 装配锁摘要不符')
      await ownedDirectory(paths.environment, `${release.python.sha256}:${release.requirementsSha256}`)
      const python = join(paths.environment, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
      const wheels = join(paths.directory, `wheels-${release.pythonDependencies.sha256}`)
      try { await access(join(wheels, 'requirements.txt')) }
      catch (e: any) {
        if (e.code !== 'ENOENT') throw e
        const staging = `${wheels}.${randomUUID()}.staging`
        try {
          await extractArchive(join(home, 'cache', release.pythonDependencies.sha256 + '.tgz'), staging, release.pythonDependencies.expandedBytes)
          await access(join(staging, 'requirements.txt'))
          await rename(staging, wheels)
        } finally { await rm(staging, { recursive: true, force: true }) }
      }
      let environmentReady = false
      try {
        const ready = JSON.parse(await readFile(join(paths.environment, '.dependencies-ready.json'), 'utf8'))
        if (ready.sha256 !== release.pythonDependencies.sha256) throw new Error('已有环境绑定不同 wheel 产物；不能原位改写共享环境')
        await access(python); environmentReady = true
      } catch (e: any) { if (e.code !== 'ENOENT') throw e }
      if (!environmentReady) {
        await execute(join(paths.python, release.python.executable), ['-m', 'venv', paths.environment], home)
        if (release.pythonDependencies.bundled && hooks.progress) {
          const lock = await readFile(join(wheels, 'requirements.txt'), 'utf8')
          const upstream = lock.split('\n').filter(line => /^[\w.-]+\s+@\s+https:\/\//.test(line)).length
          if (upstream) hooks.progress?.(`Python 依赖清单有 ${upstream} 个上游文件，下方显示正在处理的文件`)
        }
        await withActivity('安装 Python 依赖', () => execute(python, ['-m', 'pip', '--isolated', 'install', '--no-index', '--find-links', wheels,
          '--require-hashes', '--only-binary=:all:', ...(release.pythonDependencies.bundled ? ['--no-cache-dir'] : []),
          '-r', join(wheels, 'requirements.txt')], home))
      }
      await execute(python, ['-m', 'pip', '--isolated', 'check'], home)
      if (process.platform === 'win32') {
        // Wheel presence does not prove that native DLLs can load on this PC.
        // Fail here, before marking the dependency group ready, if they cannot.
        hooks.progress?.('检查 Windows Python 与本地依赖运行库')
        await execute(python, ['-c', 'import numpy,pandas,lxml.etree,pydantic_core,akshare; from py_mini_racer import MiniRacer; ctx=MiniRacer(); assert ctx.eval("1+1")==2; ctx.close(); print("Windows Python 依赖加载检查通过")'], home)
      }
      await atomicJSON(join(paths.environment, '.dependencies-ready.json'), { sha256: release.pythonDependencies.sha256 })
      return { python, runtime: release.runtime.sha256 }
    })
    if (programsOnly) {
      record.status = 'prepared'; record.stage = 'prepared'
      await atomicJSON(recordPath, record)
      return record
    }
    // Instance/Profile assembly is performed by the installed runtime, never by a new entry's business modules.
    await stage('assemble-profiles', async () => {
      await withActivity('配置对话与后台运行依赖', () => execute(process.execPath, [join(paths.runtime, 'lib/distribution/managed.js'), 'prepare', home], home))
      return { release: record!.releaseDigest }
    })
    await stage('verify', async () => {
      await execute(process.execPath, [join(paths.runtime, 'lib/distribution/managed.js'), 'verify-live', home], home)
      return { release: record!.releaseDigest }
    })
    record.status = 'ready'; record.stage = 'ready'
    await atomicJSON(recordPath, record)
    return record
  })
}
