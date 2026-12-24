/** DSH-owned business runtime. No standalone product installer or second Web process. */
import type { Context } from '@deepseek-ai/cordis'
import '@deepseek-ai/dsh-agent-default-model'
import '@deepseek-ai/dsh-app-boot'
import '@deepseek-ai/dsh-llm'
import { HarnessClient } from '@deepseek-ai/dsh-sdk-client'
import { HostModelBridge } from './host-model.js'
import { PluginLogs, retainEnvironments } from '../../distribution/plugin-storage.js'
import { runtimeOwners } from './runtime-owner.js'
import { createServer as netServer } from 'node:net'
import { mkdir, readFile, writeFile, rm, symlink, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes, randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { runAttempt, workerLoop, type RuntimeFactory } from '../../distribution/worker.js'
import { request, type Instance } from '../../distribution/instance.js'
import { initializeConversationWorkspace } from './workspace.js'
import { dshWarnings } from '../../runtime/dsh-compatibility.mjs'
import { acquireLock, atomicJSON } from '../../distribution/bootstrap/state.js'
import { interruptProcessTree } from '../../distribution/processes.js'
import { prepareEnvironment, componentRelease, checkComponentCompatibility, activateComponents, DependencySourceError, type Command, type PreparationProgress } from '../../distribution/plugin-environment.js'
import { runStrategyPlanner } from '../../distribution/strategy-worker.js'
import { PreparationTracker, preparationFailure, preparationStepTimeoutMs, pipLocalStepStalled, type PreparationDetail, type PreparationMode } from './preparation-progress.js'

const packageDirectory = fileURLToPath(new URL('./', import.meta.url))
export type State = PreparationProgress & { status: 'preparing' | 'ready' | 'failed' | 'stopping' | 'stopped'; error?: string; pid?: number; retryable?: boolean; version?: string; preparationMode?: PreparationMode; preparation?: PreparationDetail }
const ownRuntime = runtimeOwners<PluginRuntime>()
async function freePort() {
  const server = netServer()
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as { port: number }).port
  await new Promise<void>(resolve => server.close(() => resolve()))
  return port
}
export async function acquireRuntime(ctx: Context) {
  return ownRuntime(join(ctx.profileContext.dir, 'huohuo-data'), () => new PluginRuntime(ctx, join(ctx.profileContext.dir, 'huohuo-data')))
}

export class PluginRuntime {
  state: State = { status: 'preparing', stage: '初始化' }
  config?: Instance
  private abort = new AbortController()
  private sidecar?: ChildProcess
  private process?: ChildProcess
  private loop?: Promise<void>
  private unlock?: () => Promise<void>
  private closing?: Promise<void>
  private ready: Promise<void>
  private logs: PluginLogs
  private relay?: HostModelBridge
  private preparation?: PreparationTracker
  private writes = Promise.resolve()
  constructor(private ctx: Context, readonly root: string) {
    this.logs = new PluginLogs(root)
    this.ready = this.start()
  }
  private start() {
    return this.prepare().catch(async error => {
      if (this.unlock) await this.logs.append('prepare.log', String(error.stack ?? error) + '\n')
      await this.stopChildren()
      if (this.closing) return
      const message = String(error.message ?? error)
      this.state = { ...this.state, status: 'failed',
        preparation: this.preparation ? { ...this.preparation.detail } : undefined,
        error: /[\u4e00-\u9fff]/.test(message) && !message.includes(this.root) ? message : '环境准备或业务组件运行失败，请重试；详细原因已保存到私有日志。', retryable: Boolean(this.unlock) }
      if (this.unlock) await this.record().catch(() => {})
    })
  }
  private async record() {
    const snapshot = structuredClone(this.state)
    this.writes = this.writes.catch(() => {}).then(() => atomicJSON(join(this.root, 'status.json'), snapshot))
    await this.writes
  }
  private async stage(stage: string) {
    this.abort.signal.throwIfAborted()
    this.state = { ...this.state, status: 'preparing', stage,
      preparation: this.preparation ? { ...this.preparation.detail } : undefined }; await this.record()
  }
  private async command(command: string, args: string[], onStdout?: Parameters<Command>[2], pipInstall?: true) {
    this.abort.signal.throwIfAborted()
    this.preparation?.begin()
    await new Promise<void>((resolve, reject) => {
      const child = this.process = spawn(process.execPath, [join(packageDirectory, 'runtime/plugin-command.mjs'), command, ...args], { cwd: this.root, detached: process.platform !== 'win32',
        env: { PATH: process.env.PATH, HOME: this.root, TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot,
          PYTHONPATH: join(packageDirectory, 'sidecar'), PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1' },
        stdio: ['pipe', 'pipe', 'pipe'] })
      const abort = () => {
        if (kill) return
        interruptProcessTree(child, 'SIGTERM')
        kill = setTimeout(() => interruptProcessTree(child, 'SIGKILL'), 2000)
      }
      let kill: ReturnType<typeof setTimeout> | undefined
      let timedOut = false
      const expire = () => { timedOut = true; abort() }
      const timeout = pipInstall ? undefined : setTimeout(expire, preparationStepTimeoutMs)
      const publish = () => {
        if (this.state.status === 'preparing' && this.preparation) {
          const { detail } = this.preparation
          const stage = this.state.stage === '正在切换业务依赖下载源' && ['downloading', 'installing'].includes(detail.activity)
            ? '下载并校验业务依赖（备用源）' : this.state.stage
          this.state = { ...this.state, stage, preparation: { ...detail } }
          void this.record().catch(() => {})
        }
      }
      publish()
      const progressTimer = setInterval(() => {
        if (pipInstall && pipLocalStepStalled(this.preparation?.detail)) expire()
        publish()
      }, 1000)
      this.abort.signal.addEventListener('abort', abort, { once: true })
      const cleanup = () => { clearTimeout(timeout); clearTimeout(kill); clearInterval(progressTimer); this.abort.signal.removeEventListener('abort', abort); if (this.process === child) this.process = undefined }
      for (const stream of ['stdout', 'stderr'] as const) {
        child[stream]!.setEncoding('utf8')
        child[stream]!.on('data', (data: string) => {
          if (stream === 'stdout') onStdout?.(data)
          this.preparation?.feed(data, stream)
          void this.logs.append('prepare.log', data).catch(() => {})
        })
      }
      child.once('error', error => { cleanup(); reject(error) })
      child.once('close', code => {
        this.preparation?.finish()
        if (pipInstall && code === 0 && !timedOut && !this.abort.signal.aborted) this.preparation?.commitDependencies()
        publish()
        cleanup()
        if (code === 0 && !timedOut) return resolve()
        const detail = this.preparation?.detail
        const message = preparationFailure(detail, timedOut)
        if (pipInstall && !timedOut && (detail?.failure === 'network' || detail?.failure === 'missing-distribution' || detail?.failure === 'incomplete-download')) {
          return reject(new DependencySourceError(detail.failure, message))
        }
        reject(Error(message))
      })
    })
  }
  async retry() {
    if (!['failed', 'stopped'].includes(this.state.status) || !this.unlock || this.closing) throw Error('当前状态不能重试。')
    const previous = this.ready
    // Publish the replacement generation synchronously. Cancel/close must own its
    // controller and completion promise even while the previous run is settling.
    const controller = this.abort = new AbortController()
    this.state = { status: 'preparing', stage: '重新准备火火', preparationMode: this.state.preparationMode, version: this.state.version }
    this.ready = (async () => {
      await previous
      if (controller.signal.aborted || this.closing) return
      await this.start()
    })()
    await previous
  }
  async cancelPreparation() {
    if (this.state.status !== 'preparing') throw Error('当前没有可取消的准备任务。')
    this.state = { ...this.state, status: 'stopping', stage: '正在取消准备' }
    this.abort.abort()
    await this.ready
    this.state = { ...this.state, status: 'stopped', stage: '准备已取消，数据保留', error: undefined, retryable: Boolean(this.unlock) }
    if (this.unlock) await this.record()
  }
  private async prepare() {
    // Direct plugin upgrades can bypass setup. Check the same host that will
    // run the SDK workers before opening or changing any business state.
    const hostManifest = new URL(import.meta.resolve('@deepseek-ai/dsh/package.json'))
    const host = JSON.parse(await readFile(hostManifest, 'utf8'))
    const plugin = JSON.parse(await readFile(join(packageDirectory, 'package.json'), 'utf8'))
    for (const warning of dshWarnings(host.version, plugin.engines?.dsh, process.versions.node, host.engines?.node))
      console.warn(warning)
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    if (!this.unlock) {
      try { this.unlock = await acquireLock(join(this.root, 'runtime-owner.lock')) }
      catch (cause) { throw Error('此数据目录已由其他进程管理或锁归属未确认，请先停止对应 DSH 后再加载插件。', { cause }) }
    }
    const release = await componentRelease(packageDirectory)
    let previous: { release: { id: string } } | undefined
    try { previous = JSON.parse(await readFile(join(this.root, 'active-release.json'), 'utf8')) }
    catch (error: any) { if (error.code !== 'ENOENT') throw error }
    this.state = { ...this.state, version: release.version,
      preparationMode: previous ? previous.release.id === release.id ? 'startup' : 'upgrade' : 'install' }
    await this.stage('准备对话工作区')
    await initializeConversationWorkspace(this.ctx.workspaceRegistry, this.root)
    this.abort.signal.throwIfAborted()
    await checkComponentCompatibility(this.root, release)
    this.preparation = new PreparationTracker((await readFile(join(packageDirectory, 'requirements.lock'), 'utf8')) + '\n' + (await readFile(join(packageDirectory, 'build-requirements.lock'), 'utf8')))
    const prepared = await prepareEnvironment({ root: this.root, packageDirectory,
      command: (command, args, onStdout, pipInstall) => this.command(command, args, onStdout, pipInstall), signal: this.abort.signal,
      explicitPython: process.env.HUOHUO_PLUGIN_BASE_PYTHON,
      managed: process.env.HUOHUO_PLUGIN_MANAGED_PYTHON === '1',
      pipIndex: process.env.HUOHUO_PLUGIN_PIP_INDEX,
      onDependencyPlan: names => this.preparation!.setDependencyPlan(names),
      progress: async progress => {
        this.abort.signal.throwIfAborted()
        const tracker = this.preparation!
        if (progress.stage === '正在切换业务依赖下载源' || (this.state.totalBytes && !progress.totalBytes)) tracker.begin()
        const now = Date.now()
        tracker.detail.lastActivityAt = now
        if (progress.totalBytes !== undefined && progress.bytes !== undefined) {
          tracker.detail.package = 'Python'
          tracker.trackTransfer(progress.bytes, progress.totalBytes, now, false, progress.bytes === progress.totalBytes)
        }
        this.state = { status: 'preparing', preparationMode: this.state.preparationMode, version: release.version,
          dependenciesReused: this.state.dependenciesReused, ...progress, preparation: { ...tracker.detail } }
        await this.record()
      },
    })
    const python = prepared.python
    await this.stage('装配受限后台 Profile')
    const file = join(this.root, 'instance.json')
    try { this.config = JSON.parse(await readFile(file, 'utf8')) }
    catch (error: any) {
      if (error.code !== 'ENOENT') throw error
      this.config = { version: 1, host: '127.0.0.1', port: await freePort(), principal: randomUUID(),
        user_token: randomBytes(32).toString('base64url'), worker_token: randomBytes(32).toString('base64url'),
        database: join(this.root, 'business.sqlite3'), dsh_home: join(this.root, 'sdk'), workspace: join(this.root, 'workspace'),
        provider: 'huohuo-host', model: 'selected', python }
      await writeFile(file, JSON.stringify(this.config), { mode: 0o600, flag: 'wx' })
    }
    const config = this.config!
    config.python = python
    config.port = await freePort()
    await atomicJSON(file, config)
    await mkdir(config.workspace, { recursive: true, mode: 0o700 })
    for (const [profile, patch, entry] of [
      ['huohuo-worker', 'research.patch.yml', 'lib/product/tools/index.js'],
      ['huohuo-strategy-worker', 'strategy.patch.yml', 'lib/product/strategy-worker.js'],
    ]) {
      const path = join(config.dsh_home, 'profiles', profile)
      await mkdir(path, { recursive: true, mode: 0o700 })
      await writeFile(join(path, 'package.json'), JSON.stringify({ name: profile, private: true,
        dependencies: { '@pab-iprg/huohuo-dsh': 'link:' + packageDirectory },
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-sdk-app'] } } }), { mode: 0o600 })
      const link = join(path, 'node_modules/@pab-iprg/huohuo-dsh')
      await mkdir(dirname(link), { recursive: true, mode: 0o700 })
      try { await symlink(packageDirectory, link, process.platform === 'win32' ? 'junction' : 'dir') }
      catch (error: any) { if (error.code !== 'EEXIST') throw error
        if (await realpath(link) !== await realpath(packageDirectory)) {
          const { lstat } = await import('node:fs/promises')
          if (!(await lstat(link)).isSymbolicLink()) throw Error('后台 Profile 包链接不属于插件管理。')
          await rm(link); await symlink(packageDirectory, link, process.platform === 'win32' ? 'junction' : 'dir')
        } }
      const original = await readFile(join(packageDirectory, patch), 'utf8')
      const patched = original.replace(/'@huohuo\/research-agent(?:\/strategy-worker)?'/g, JSON.stringify(join(packageDirectory, entry)))
      await writeFile(join(path, 'cordis.patch.yml'), patched + `\n# Bounded attempts never compact or retry after a terminal model failure.\n- id: compaction-basic\n  config:\n    auto: false\n- id: llm-retry\n  disabled: true\n- id: llm-deepseek\n  disabled: true\n- id: llm-deepseek-account\n  disabled: true\n- id: llm-pi-ai\n  disabled: true\n- insert:\n    - id: huohuo-host-model\n      name: ${JSON.stringify(join(packageDirectory, 'model-relay.js'))}\n`, { mode: 0o600 })
    }
    this.relay = new HostModelBridge(this.ctx.llm, () => this.ctx.agentDefaultModel.currentSelection(), event => {
      void this.logs.append('model-observations.jsonl', JSON.stringify(event) + '\n').catch(() => {})
    })
    await this.relay.listen()
    await this.stage('启动业务组件')
    const fixture = process.env.HUOHUO_PLUGIN_TEST_SIDECAR
    this.sidecar = spawn(python, fixture ? [fixture, file] : ['-m', 'huohuo.server', '--config', file, '--parent-pipe'], {
      cwd: config.workspace, detached: process.platform !== 'win32', env: { PATH: process.env.PATH, HOME: this.root, SystemRoot: process.env.SystemRoot, PYTHONPATH: join(packageDirectory, 'sidecar'), PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const sidecar = this.sidecar
    sidecar.stderr!.on('data', data => { void this.logs.append('sidecar.log', data).catch(() => {}) })
    await new Promise<void>((resolve, reject) => {
      const done = (error?: Error) => {
        clearTimeout(timer); this.abort.signal.removeEventListener('abort', cancelled)
        sidecar.removeListener('error', failed); sidecar.removeListener('exit', exited); sidecar.stdout!.removeListener('data', started)
        error ? reject(error) : resolve()
      }
      const cancelled = () => done(Error('业务组件启动已取消'))
      const failed = (error: Error) => done(error)
      const exited = () => done(Error('业务组件提前退出'))
      const started = () => done()
      const timer = setTimeout(() => done(Error('业务组件启动超时')), 60000)
      this.abort.signal.addEventListener('abort', cancelled, { once: true })
      sidecar.once('error', failed); sidecar.once('exit', exited); sidecar.stdout!.once('data', started)
      if (this.abort.signal.aborted) cancelled()
    })
    await request(config, '/health', undefined, 'user', undefined, this.abort.signal)
    this.abort.signal.throwIfAborted()
    await activateComponents(this.root, release, prepared.environment)
    try {
      const environments = await retainEnvironments(this.root, prepared.environment)
      await atomicJSON(join(this.root, 'storage-maintenance.json'), {at:new Date().toISOString(),environments,diagnostics:this.logs.stats})
    } catch { await this.logs.append('prepare.log', '存储维护未完成；保留未确认文件，不影响业务启动。\n') }
    this.abort.signal.throwIfAborted()
    this.state = { status: 'ready', stage: '火火已就绪', pid: sidecar.pid, version: release.version }; await this.record()
    // Startup maintenance can take time; do not advertise or start claims for a child
    // that exited while it ran, or after cancellation during the status write.
    this.abort.signal.throwIfAborted()
    if (sidecar.exitCode !== null || sidecar.signalCode !== null) throw Error('业务组件在启动维护期间退出。')
    sidecar.once('exit', () => { if (!this.abort.signal.aborted) void this.runtimeFailed() })
    this.loop = this.work(fileURLToPath(new URL('./lib/bin.js', hostManifest))).catch(async () => {
      if (!this.abort.signal.aborted) void this.runtimeFailed()
    })
  }
  private async work(dshBin: string) {
    const config = this.config!, signal = this.abort.signal
    const withModel = async (job: { attempt_id: string }, tools: string[], run: (factory: RuntimeFactory) => Promise<'completed' | 'uncertain'>) => {
      const capability = this.relay!.grant(job.attempt_id, tools, signal)
      try {
        return await run(options => {
          const client = new HarnessClient({ ...options,
          dshBin,
          env: { PATH: process.env.PATH, HOME: this.root, TMPDIR: process.env.TMPDIR,
            SystemRoot: process.env.SystemRoot, DSH_HOME: config.dsh_home, DSH_TELEMETRY_DISABLED: '1',
            ...Object.fromEntries(Object.entries(options!.env!).filter(([key]) => key.startsWith('HUOHUO_'))),
            HUOHUO_MODEL_RELAY: this.relay!.url, HUOHUO_MODEL_CAPABILITY: capability.token },
          })
          const initialize = client.initialize.bind(client)
          client.initialize = async (...args) => {
            try { return await initialize(...args) }
            catch (error) { throw capability.failure() ?? error }
          }
          return client
        })
      } finally { capability.release() }
    }
    await workerLoop(config, signal, event => {
      void this.logs.append('observations.jsonl', JSON.stringify(event) + '\n').catch(() => {})
    }, {
      research: (instance, job, stopped, observer) => withModel(job, ['read_security_snapshot'], factory => runAttempt(instance, job, stopped, observer, factory)),
      strategy: (instance, job, stopped) => withModel(job, [], factory => runStrategyPlanner(instance, job, stopped, factory)),
    })
  }
  async binding() {
    if (this.state.status !== 'ready' || !this.config) return undefined
    return { api: `http://127.0.0.1:${this.config.port}`, token: this.config.user_token, principal: this.config.principal,
      scope: this.config.principal, instanceDirectory: this.root }
  }
  private async runtimeFailed() {
    // Stop claims before surfacing failure. Retry never creates a second live worker.
    this.abort.abort()
    await this.stopChildren()
    if (this.closing) return
    this.state = { status: 'failed', stage: '业务组件已停止', error: '运行中断，数据已保留。可以重新准备火火。', retryable: true }
    await this.record().catch(() => {})
  }
  private async stopChildren() {
    this.abort.abort()
    if (this.process) { this.process.stdin?.end(); interruptProcessTree(this.process, 'SIGTERM') }
    await this.loop
    this.loop = undefined
    await this.relay?.close()
    const child = this.sidecar
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(resolve => {
        child.once('close', resolve); child.stdin?.end()
        const timer = setTimeout(() => interruptProcessTree(child, 'SIGKILL'), 5000)
        child.once('close', () => clearTimeout(timer))
      })
    }
    this.sidecar = undefined
  }
  close() {
    return this.closing ??= (async () => {
      this.abort.abort()
      this.state = { status: 'stopping', stage: '正在停止业务组件' }
      if (this.unlock) await this.record().catch(() => {})
      await this.ready
      await this.stopChildren()
      await this.logs.drain()
      if (this.unlock) {
        await atomicJSON(join(this.root, 'diagnostic-retention.json'), {at:new Date().toISOString(),...this.logs.stats}).catch(() => {})
        try { this.state = { status: 'stopped', stage: '已停止，数据保留' }; await this.record() }
        finally { await this.unlock(); this.unlock = undefined }
      }
    })()
  }
}
