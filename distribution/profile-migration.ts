import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { assertDshHost, supportsDsh } from '../runtime/dsh-compatibility.mjs'
import { acquireLock, atomicJSON } from './bootstrap/state.js'
import { dsh, inspect, name, setupProfile, type Run, type Release } from './profile-setup.js'
import { prepareProfileData, assertEmptyTrial, assertUnchanged } from './profile-data.js'

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const dataDir = 'huohuo-data'
const conflict = '已有 huohuo Profile，无法确认它与本次安装包一致。请保留原目录并核对安装版本。'
const invalid = '无法确认 web 中的火火安装完整。请先检查原插件的安装状态。'
const interrupted = '检测到未完成的迁移。请保持 DSH 停止，按老用户切换指南核对备份和恢复记录。'
const changed = '迁移期间检测到原安装或目标发生变化，已停止。请确认 DSH 全部退出后重试。'
const tracked = ['package.json', 'pnpm-lock.yaml', 'node_modules']
const copyOptions = {
  recursive: true,
  verbatimSymlinks: true,
  force: false,
  errorOnExist: true,
} as const
type Move = (from: string, to: string) => void
type Options = {
  home: string
  release: Release
  tarball?: string
  run?: Run
  confirm: (version: string) => Promise<boolean>
  report?: (message: string) => void
  move?: Move
}
type Result = { status: 'not-legacy' | 'cancelled' } | { status: 'migrated'; backup: string }

function assertDirectory(path: string) {
  const info = stat(path)
  if (info && !info.isDirectory()) throw Error('迁移路径必须使用实际目录，不能是文件或符号链接。')
  return info
}

async function legacyInstallation(home: string) {
  const profiles = join(home, 'profiles'),
    web = join(profiles, 'web')
  if (!assertDirectory(home) || !assertDirectory(profiles)) return
  if (stat(join(profiles, '.huohuo-migration.json'))) throw Error(interrupted)
  if (!assertDirectory(web)) return
  const manifest = join(web, 'package.json')
  if (!stat(manifest)) return
  if (!stat(manifest)?.isFile()) throw Error(invalid)
  const value = json(manifest),
    bundles = value?.dsh?.profile?.bundles
  const enabled = Array.isArray(bundles) && bundles.includes(name)
  // Data can remain in Web indefinitely after a successful migration or an explicit uninstall.
  if (!enabled) return
  if (!value?.dependencies?.[name]) throw Error(invalid)
  for (const file of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'cordis.patch.yml', '.npmrc']) {
    const info = stat(join(web, file))
    if (info && !info.isFile()) throw Error(invalid)
  }
  for (const dir of ['node_modules', 'node_modules/@pab-iprg', join('node_modules', name), dataDir])
    assertDirectory(join(web, dir))
  const plugin = await inspect(web, 'web')
  if (!plugin) throw Error(invalid)
  return { manifest: value, plugin }
}

async function destination(target: string, release: Release) {
  if (!assertDirectory(target)) return
  const trial = Boolean(assertDirectory(join(target, dataDir)))
  for (const dir of ['node_modules', 'node_modules/@pab-iprg', join('node_modules', name)])
    assertDirectory(join(target, dir))
  const installed = await inspect(target)
  if (!installed || installed.id !== release.id) throw Error(conflict)
  return { component: installed, trial }
}

function backupHome(home: string, locks: string[]) {
  const directory = mkdtempSync(join(dirname(home), 'huohuo-backup-'))
  chmodSync(directory, 0o700)
  const snapshot = join(directory, 'dsh')
  try {
    cpSync(home, snapshot, { ...copyOptions, filter: (path) => !locks.includes(path) })
    return snapshot
  } catch (cause) {
    throw Error(
      '完整备份失败，未切换。请检查上级目录权限、磁盘空间及正在使用的文件。未完成的副本位于 ' +
        directory,
      { cause },
    )
  }
}

// Run DSH's normal pnpm operation on an isolated copy. Do not edit the user's bundle list ourselves.
function nativeWeb(snapshot: string, stage: string, run: Run) {
  const web = join(stage, 'profiles/web')
  const source = join(snapshot, 'profiles/web')
  const expected = json(join(source, 'package.json'))
  delete expected.dependencies[name]
  if (!Object.keys(expected.dependencies).length) delete expected.dependencies
  expected.dsh.profile.bundles = expected.dsh.profile.bundles.filter(
    (layer: unknown) => layer !== name,
  )
  cpSync(source, web, { ...copyOptions, filter: (path) => path !== join(source, dataDir) })
  run(['plugin', '--profile', 'web', 'remove', '--config.ignore-scripts=true', name], stage)
  const result = json(join(web, 'package.json'))
  if (result.dependencies && !Object.keys(result.dependencies).length) delete result.dependencies
  if (!isDeepStrictEqual(result, expected) || stat(join(web, 'node_modules', name)))
    throw Error('Web 副本的插件清单发生意外变化，未切换。')
  const output = run(['web', '--dump-default-config'], stage)
  if (!/^- id: webserver\s*$/m.test(output) || /^- id: huohuo-dsh-connection\s*$/m.test(output))
    throw Error('无法确认原生 DSH Web 装配，未切换。')
  return web
}

// pnpm writes file: dependencies relative to the Web profile, including its internal lockfile.
// Generate them at the same depth under a sibling of DSH_HOME, then stage the result on the
// profiles volume so the cutover and rollback can both use renames even for a mounted DSH_HOME.
function stageWeb(home: string, backup: string, stage: string, run: Run) {
  const sibling = mkdtempSync(join(dirname(home), '.huohuo-web-'))
  const dest = join(stage, 'profiles/web')
  try {
    const web = nativeWeb(backup, sibling, run)
    try {
      renameSync(web, dest)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
      cpSync(web, dest, copyOptions)
    }
    return dest
  } finally {
    rmSync(sibling, { recursive: true, force: true })
  }
}

// All cross-directory moves are on the profiles filesystem. Keep original entries until the final rename.
// No service is started in the cutover window. A crash leaves a private recovery record and the full snapshot.
function publish(
  web: string,
  native: string,
  stage: string,
  source: string | undefined,
  target: string,
  journal: string,
  move: Move,
  trial: boolean,
) {
  const saved = join(stage, 'original')
  mkdirSync(saved, { mode: 0o700 })
  const moves: [string, string][] = []
  function transfer(from: string, to: string) {
    if (stat(to)) throw Error(changed)
    move(from, to)
    moves.push([from, to])
  }
  try {
    if (
      !assertDirectory(dirname(web)) ||
      !assertDirectory(web) ||
      !assertDirectory(dirname(target))
    )
      throw Error(changed)
    if (trial && !assertDirectory(target)) throw Error(changed)
    for (const file of tracked) {
      const old = join(web, file),
        fresh = join(native, file)
      if (stat(old)) transfer(old, join(saved, file))
      if (stat(fresh)) transfer(fresh, old)
    }
    if (source && trial) {
      // Swap only business entries. Keep the existing target lock, caches, worker profiles and host workspace.
      const entries = new Set([
        ...readdirSync(source),
        'business.sqlite3-wal',
        'business.sqlite3-shm',
      ])
      if (entries.has('sdk') && assertDirectory(join(target, 'sdk'))) {
        entries.delete('sdk')
        for (const child of readdirSync(join(source, 'sdk'))) entries.add(join('sdk', child))
      }
      for (const entry of entries) {
        const old = join(target, entry),
          fresh = join(source, entry)
        if (stat(old)) {
          if (stat(old)?.isDirectory() && readdirSync(old).length) throw Error(changed)
          if (stat(old)?.isSymbolicLink()) throw Error(changed)
          transfer(old, join(saved, 'trial-' + moves.length))
        }
        if (stat(fresh)) transfer(fresh, old)
      }
    } else if (source) transfer(source, target)
    unlinkSync(journal)
  } catch (cause) {
    try {
      for (const [from, to] of moves.reverse()) {
        if (stat(from)) throw Error(changed)
        move(to, from)
      }
      unlinkSync(journal)
    } catch (restoreError) {
      throw Error('自动恢复未完成。' + interrupted, { cause: restoreError })
    }
    throw Error('切换未完成，已恢复原 Web 安装。请检查权限、磁盘空间和目标目录。', { cause })
  }
}

async function lock(path: string) {
  try {
    return await acquireLock(path)
  } catch (cause) {
    throw Error('火火正在运行、正在迁移或锁归属无法确认。请先正常停止 DSH，再重试 migrate。', {
      cause,
    })
  }
}

/** No DSH commands or filesystem writes before a real legacy installation is confirmed. */
export async function migrateProfile({
  home,
  release,
  tarball,
  confirm,
  run = dsh,
  report = () => {},
  move = renameSync,
}: Options): Promise<Result> {
  home = resolve(home)
  const old = await legacyInstallation(home)
  if (!old) return { status: 'not-legacy' }
  if (!(await confirm(old.plugin.version))) return { status: 'cancelled' }
  // The old Web plugin is read and removed, never started. Only the new
  // distribution has to support this host. Check before taking locks/backing up.
  const host = assertDshHost(run(['--version'], home).trim(), release.dsh)
  const profiles = join(home, 'profiles'),
    web = join(profiles, 'web'),
    source = join(web, dataDir)
  const target = join(profiles, 'huohuo'),
    data = join(target, dataDir)
  const guard = join(profiles, '.huohuo-migrate.lock'),
    owner = join(source, 'runtime-owner.lock')
  const journal = join(profiles, '.huohuo-migration.json')
  const releaseGuard = await lock(guard)
  const unlocks = [releaseGuard]
  let stage: string | undefined
  try {
    const existing = await destination(target, release)
    if (existing && !supportsDsh(host, existing.component.dsh)) throw Error(conflict)
    const current = await legacyInstallation(home)
    if (!isDeepStrictEqual(current, old)) throw Error(changed)
    unlocks.push(await lock(owner))
    const locks = [guard, owner]
    if (existing?.trial) {
      const targetOwner = join(data, 'runtime-owner.lock')
      unlocks.push(await lock(targetOwner))
      locks.push(targetOwner)
    }
    report('正在备份完整 DSH 数据目录…')
    const backup = backupHome(home, locks)
    const oldSnapshot = join(backup, 'profiles/web', dataDir),
      trialSnapshot = join(backup, 'profiles/huohuo', dataDir)
    report('私有备份已保存到 ' + backup)
    stage = mkdtempSync(join(profiles, '.huohuo-migrate-'))
    if (existing?.trial)
      await assertEmptyTrial(data, trialSnapshot, join(stage, 'trial'), existing.component)
    const candidate = join(stage, 'profiles/huohuo')
    if (!existing) {
      report('正在安装并检查独立火火…')
      await setupProfile({ home: stage, release, tarball, run })
    } else mkdirSync(candidate, { recursive: true, mode: 0o700 })
    const component = existing?.component ?? (await inspect(candidate))
    if (
      !component ||
      component.version !== release.version ||
      component.id !== release.id ||
      !supportsDsh(host, component.dsh)
    )
      throw Error(conflict)
    report('正在核对实例身份、数据库和业务文件…')
    const prepared = join(candidate, dataDir)
    const transferred = await prepareProfileData(source, oldSnapshot, prepared, data, component)
    report('正在验证原生 Web 和其他插件…')
    const native = stageWeb(home, backup, stage, run)
    if (
      !isDeepStrictEqual(await legacyInstallation(home), old) ||
      !isDeepStrictEqual(await destination(target, release), existing)
    )
      throw Error(changed)
    await assertUnchanged(web, join(backup, 'profiles/web'), [
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'cordis.patch.yml',
    ])
    await assertUnchanged(source, oldSnapshot)
    if (existing?.trial) await assertUnchanged(data, trialSnapshot)
    const record = {
      format: 1,
      from: 'web',
      to: 'huohuo',
      sourceVersion: old.plugin.version,
      targetVersion: component.version,
      transferred,
      createdAt: new Date().toISOString(),
    }
    const history = join(dirname(backup), 'migration.json')
    await atomicJSON(history, { ...record, status: 'prepared' })
    await atomicJSON(journal, { ...record, backup, stage })
    publish(
      web,
      native,
      stage,
      existing ? (transferred ? prepared : undefined) : candidate,
      existing ? data : target,
      journal,
      move,
      existing?.trial ?? false,
    )
    await atomicJSON(history, { ...record, status: 'completed' }).catch(() =>
      report('已完成切换，备份目录中的迁移结果记录未能更新。'),
    )
    return { status: 'migrated', backup }
  } finally {
    try {
      if (stage && !stat(journal)) {
        try {
          rmSync(stage, { recursive: true, force: true })
        } catch {
          report('临时目录未清理，请妥善保管 ' + stage)
        }
      }
    } finally {
      await Promise.all(unlocks.reverse().map((unlock) => unlock()))
    }
  }
}
