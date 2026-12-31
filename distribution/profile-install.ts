/** Explicit installation from the packaged CLI. No Web host, database or workers. */
import { createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isPluginUpgrade } from '../runtime/dsh-compatibility.mjs'
import { acquireLock } from './bootstrap/state.js'
import {
  componentRelease,
  checkComponentCompatibility,
  prepareEnvironment,
} from './plugin-environment.js'
import { preparationCommand, preparationTracker, pythonSettings } from './plugin-preparation.js'
import { PluginLogs } from './plugin-storage.js'
import {
  checkMigration,
  checkProfileHost,
  dsh,
  inspect,
  name,
  setupProfile,
  type Run,
} from './profile-setup.js'

type Preparation = {
  root: string
  packageDirectory: string
  signal: AbortSignal
  report: (message: string) => void
}
type Options = Omit<Preparation, 'root'> & {
  operation: 'setup' | 'update'
  home: string
  tarball?: string
  run?: Run
  prepare?: (options: Preparation) => Promise<void>
}

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })

function archiveDigest(path: string) {
  if (!stat(path)?.isFile()) throw Error('请指定实际存在的本地 .tgz 安装包。')
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

async function prepareDependencies({ root, packageDirectory, signal, report }: Preparation) {
  const logs = new PluginLogs(root)
  const tracker = await preparationTracker(packageDirectory)
  let last = ''
  function show(message: string) {
    if (message !== last) report(message)
    last = message
  }
  const command = preparationCommand({
    root,
    packageDirectory,
    signal,
    tracker,
    logs,
    publish() {
      const detail = tracker.detail
      if (detail.package) {
        const action = detail.fileFromCache
          ? '读取缓存'
          : detail.activity === 'downloading'
            ? '正在下载'
            : '正在处理'
        show(`${action} ${detail.package}`)
      }
    },
  })
  try {
    await prepareEnvironment({
      root,
      packageDirectory,
      command,
      signal,
      ...pythonSettings(),
      preserveCompleted: true,
      onDependencyPlan: (names) => tracker.setDependencyPlan(names),
      progress: async ({ stage, dependencyCount, dependenciesReused, dependenciesInstalled }) => {
        const count =
          dependenciesReused === undefined ? '' : `，已复用 ${dependenciesReused} 个依赖`
        const pending =
          dependencyCount && !dependenciesInstalled ? `，需准备 ${dependencyCount} 个` : ''
        show(stage + count + pending)
      },
    })
  } finally {
    await logs.drain()
  }
}

async function lock(path: string) {
  try {
    return await acquireLock(path)
  } catch (cause) {
    throw Error('火火可能正在运行或更新。请先停止火火，确认目录可写后重试。', { cause })
  }
}

export async function installProfile({
  operation,
  home,
  packageDirectory,
  tarball,
  signal,
  report,
  run = dsh,
  prepare = prepareDependencies,
}: Options) {
  signal.throwIfAborted()
  const pkg = JSON.parse(readFileSync(join(packageDirectory, 'package.json'), 'utf8'))
  const candidate = await componentRelease(packageDirectory)
  if (
    pkg.name !== name ||
    pkg.version !== candidate.version ||
    !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(pkg.version)
  )
    throw Error('无法确认火火安装包的身份或版本。')
  const release = { version: candidate.version, id: candidate.id, dsh: pkg.engines?.dsh }
  const profiles = join(home, 'profiles')
  const target = join(profiles, 'huohuo')
  const setup =
    operation === 'setup' ? await setupProfile({ home, release, tarball, run, report }) : undefined
  if (!stat(profiles)?.isDirectory() || !stat(target)?.isDirectory())
    throw Error('没有找到独立的 huohuo Profile。首次安装请用 setup，迁移旧版请用 migrate。')
  checkMigration(profiles)
  const installed = await inspect(target)
  if (!installed) throw Error('无法确认原有火火安装完整，已停止。请检查 huohuo Profile。')
  if (setup?.created && installed.id !== release.id)
    throw Error('安装期间插件发生变化，请核对后重试。')
  const profile = realpathSync(target)
  const root = join(profile, 'huohuo-data')
  if (stat(root) && !stat(root)?.isDirectory()) throw Error('火火数据目录必须是实际目录。')
  if (
    setup &&
    !setup.created &&
    (installed.id !== release.id || stat(join(root, 'active-release.json')))
  ) {
    report(`huohuo Profile 已安装火火 ${installed.version}，保留原版本、配置与数据。`)
    if (setup.update) report(setup.update)
    return setup
  }
  const switching = operation === 'update' && installed.id !== release.id
  if (switching && !isPluginUpgrade(installed.version, release.version))
    throw Error('update 只升级到更高版本。同版本内容不一致或需要降级时，请核对安装包和版本。')
  if (operation === 'update') checkProfileHost(home, release.dsh, run, report)
  // The launch gate closes the gap before DSH takes the data lock. Older hosts
  // only own runtime-owner.lock. Always take these in the same order as DSH.
  const releaseLaunch = await lock(join(profile, '.huohuo-launch.lock'))
  try {
    const releaseRuntime = await lock(join(root, 'runtime-owner.lock'))
    try {
      checkMigration(profiles)
      signal.throwIfAborted()
      await checkComponentCompatibility(root, candidate)
      // For file installs an unrelated --tarball must not replace the live plugin.
      // Let DSH unpack and check that archive in a disposable, empty home.
      const originalDigest = switching && tarball ? archiveDigest(tarball) : undefined
      if (switching && tarball) {
        const stage = mkdtempSync(join(profiles, '.huohuo-verify-'))
        try {
          await setupProfile({ home: stage, release, tarball, run })
        } finally {
          rmSync(stage, { recursive: true, force: true })
        }
      }
      signal.throwIfAborted()
      report(`正在准备火火 ${release.version} 的运行环境…`)
      try {
        await prepare({ root, packageDirectory, signal, report })
        signal.throwIfAborted()
      } catch (cause) {
        const detail = signal.aborted
          ? '已取消准备。'
          : cause instanceof Error &&
              /[\u4e00-\u9fff]/.test(cause.message) &&
              !cause.message.includes(root)
            ? cause.message
            : '运行环境准备失败。'
        const retry = setup ? '请重新运行 setup 继续准备。' : '未切换插件，请重新运行 update。'
        throw Error(detail + retry, { cause })
      }
      // A direct DSH command is outside our ownership. Refuse a stale plan.
      checkMigration(profiles)
      if (
        (await inspect(target))?.id !== installed.id ||
        (await componentRelease(packageDirectory)).id !== release.id ||
        (originalDigest && tarball && archiveDigest(tarball) !== originalDigest)
      )
        throw Error('准备期间安装包或已安装版本发生变化，请核对后重试。')
      signal.throwIfAborted()
      if (switching) {
        report(`依赖已就绪，正在将火火从 ${installed.version} 更新至 ${release.version}…`)
        try {
          run(
            [
              'plugin',
              '--profile',
              'huohuo',
              'add',
              '--ignore-scripts',
              '--save-exact',
              tarball ?? name + '@' + release.version,
            ],
            home,
          )
          if ((await inspect(target))?.id !== release.id)
            throw Error('unexpected installed component')
        } catch (cause) {
          throw Error(
            'DSH 未能确认新版安装成功。请核对 huohuo 中的插件版本和包源，保留业务数据后重试。',
            { cause },
          )
        }
      }
      report(`火火 ${release.version} ${switching ? '更新完成' : '运行环境已就绪'}。`)
      return setup
    } finally {
      await releaseRuntime()
    }
  } finally {
    await releaseLaunch()
  }
}
