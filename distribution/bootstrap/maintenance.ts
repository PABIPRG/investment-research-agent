import { access, readFile, readdir, rename, rm, realpath } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { atomicJSON, withLock, acquireLock } from './state.js'
import { install, installationPaths, readInstallation, digest, run, assertHostCompatible, type InstallHooks } from './install.js'
import { control } from './control.js'
import { validateRelease, type Release } from './release.js'

export interface UpgradeJournal { format: 1; from: string; to: string; backup: string;
  stage: 'stopping' | 'backed-up' | 'schema-unchanged' | 'profiles' | 'migrated' | 'verified' | 'complete' }
export async function upgradeJournal(home: string): Promise<UpgradeJournal | undefined> {
  try {
    const value = JSON.parse(await readFile(join(home, 'state/upgrade.json'), 'utf8'))
    if (value.format !== 1 || !/^[a-f0-9]{64}$/.test(value.from) || !/^[a-f0-9]{64}$/.test(value.to)
      || !['stopping','backed-up','schema-unchanged','profiles','migrated','verified','complete'].includes(value.stage)
      || !value.backup.startsWith(join(home, 'backups') + sep)) throw new Error('升级记录无效')
    return value
  } catch (error: any) { if (error.code === 'ENOENT') return; throw error }
}

export function assertCompatibleUpgrade(previous: Release, next: Release): void {
  if (previous.schema.minimum !== next.schema.minimum || previous.schema.maximum !== next.schema.maximum
    || previous.dsh.version !== next.dsh.version) {
    throw new Error('数据或 DSH 会话迁移超出已验证范围；未停止原实例或覆盖新数据')
  }
  const oldFiles = Object.keys(previous.schema.files).sort(), added = Object.keys(next.schema.files).filter(name => !(name in previous.schema.files)).sort()
  if (oldFiles.some(name => next.schema.files[name] !== previous.schema.files[name])
    || added.some(name => name <= oldFiles.at(-1)!)
    || (previous.schema.migrationsSha256 !== next.schema.migrationsSha256 && !added.length)) throw new Error('迁移不是已定义的不可变前缀追加；未切换数据或程序')
  const before = previous.version.split('-')[0].split('.').map(Number), after = next.version.split('-')[0].split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (after[i] > before[i]) return
    if (after[i] < before[i]) throw new Error('upgrade 不执行版本降级；需要明确的兼容回退方案')
  }
  if (!previous.version.includes('-') && next.version.includes('-')) throw new Error('不自动从稳定版本切换到预发布')
}

async function stopOwned(home: string, releaseDigest: string): Promise<void> {
  if (!await control(home, releaseDigest, 'stop')) return
  for (let i = 0; i < 100; i++) {
    try { await access(join(home, 'state/default-run.lock')) }
    catch (error: any) { if (error.code === 'ENOENT') return; throw error }
    await delay(100)
  }
  throw new Error('原实例尚未确认退出；未并行启动、未强制杀进程')
}

export async function upgrade(home: string, candidate: unknown, hooks: InstallHooks & { suspendService?: () => Promise<void> } = {}): Promise<void> {
  home = await realpath(resolve(home))
  const next = validateRelease(candidate)
  assertHostCompatible(next)
  let current = await readInstallation(home)
  if (!current || current.status !== 'ready') throw new Error('先修复当前安装，不能在不完整实例上升级')
  let journal = await upgradeJournal(home)
  if (journal && journal.stage !== 'complete' && journal.to !== digest(next)) throw new Error('存在未完成升级；必须先继续原固定目标')
  if (current.releaseDigest === digest(next)) {
    if (journal && journal.to === current.releaseDigest && journal.stage !== 'complete') {
      await (hooks.run ?? run)(process.execPath, [join(installationPaths(home, next).runtime, 'lib/distribution/managed.js'), 'verify-live', home], home)
      journal.stage = 'complete'; await atomicJSON(join(home, 'state/upgrade.json'), journal)
    }
    hooks.progress?.('已经是同一发行，无需迁移'); return
  }
  assertCompatibleUpgrade(current.release, next)
  if (journal?.stage === 'complete') {
    await withLock(join(home, 'state/install.lock'), async () => {
      await rename(join(home, 'state/upgrade.json'), join(home, `state/upgrade-${randomUUID()}.json`))
      try { await rename(join(home, 'state/upgrade-target.json'), join(home, `state/upgrade-target-${randomUUID()}.json`)) }
      catch (error: any) { if (error.code !== 'ENOENT') throw error }
    })
    journal = undefined
  }
  const target = await install(home, next, hooks, true)
  if (target.releaseDigest !== digest(next)) throw new Error('升级恢复目标与请求不同；保留原固定目标')
  const execute = hooks.run ?? run
  await withLock(join(home, 'state/install.lock'), async () => {
    current = (await readInstallation(home))!
    if (journal && journal.from !== current.releaseDigest) throw new Error('升级期间原发行绑定变化；请先对账')
    journal ??= { format: 1, from: current.releaseDigest, to: target.releaseDigest,
      backup: join(home, 'backups', `upgrade-${target.releaseDigest.slice(0, 16)}-${randomUUID()}`), stage: 'stopping' }
    await atomicJSON(join(home, 'state/upgrade.json'), journal)
    await hooks.suspendService?.()
    await stopOwned(home, current.releaseDigest)
    const releaseRun = await acquireLock(join(home, 'state/default-run.lock'))
    try {
      if (journal.stage === 'stopping') {
        await execute(process.execPath, [join(installationPaths(home, current.release).runtime, 'lib/distribution/managed.js'), 'backup', home], home)
        journal.stage = 'backed-up'; await atomicJSON(join(home, 'state/upgrade.json'), journal)
      }
      // Existing core migration ownership remains unchanged. Never restore a backup over newer business writes.
      const runtime = installationPaths(home, target.release).runtime
      await execute(process.execPath, [join(runtime, 'lib/distribution/managed.js'), 'prepare-upgrade', home], home)
      journal.stage = 'profiles'; await atomicJSON(join(home, 'state/upgrade.json'), journal)
      if (current.release.schema.migrationsSha256 !== target.release.schema.migrationsSha256) {
        await execute(process.execPath, [join(runtime, 'lib/distribution/managed.js'), 'migrate-upgrade', home], home)
      }
      journal.stage = 'migrated'; await atomicJSON(join(home, 'state/upgrade.json'), journal)
      await execute(process.execPath, [join(runtime, 'lib/distribution/managed.js'), 'verify-upgrade', home], home)
      journal.stage = 'verified'; await atomicJSON(join(home, 'state/upgrade.json'), journal)
      target.status = 'ready'; target.stage = 'ready'
      await atomicJSON(join(home, 'installation.json'), target)
      journal.stage = 'complete'; await atomicJSON(join(home, 'state/upgrade.json'), journal)
      hooks.progress?.('升级验证通过，已切换发行绑定；备份保留')
    } finally { await releaseRun() }
  })
}

async function removeOwned(path: string, expected: string): Promise<void> {
  try {
    const marker = JSON.parse(await readFile(join(path, '.huohuo-owner.json'), 'utf8'))
    if (marker.format !== 1 || marker.owner !== expected) throw new Error('受管目录归属不符，未删除')
    await rm(path, { recursive: true })
  } catch (error: any) { if (error.code !== 'ENOENT') throw error }
}

export async function uninstall(home: string, hooks: InstallHooks & { suspendService?: () => Promise<void> } = {}): Promise<void> {
  home = await realpath(resolve(home))
  await withLock(join(home, 'state/install.lock'), async () => {
    const current = await readInstallation(home)
    if (!current) throw new Error('没有可核验的持久安装')
    const journal = await upgradeJournal(home)
    if (journal && journal.stage !== 'complete') throw new Error('升级尚未对账，不能卸载程序')
    await hooks.suspendService?.()
    await stopOwned(home, current.releaseDigest)
    const releaseRun = await acquireLock(join(home, 'state/default-run.lock'))
    try {
      const paths = installationPaths(home, current.release)
      if ((await readdir(join(home, 'instances'))).some(name => name !== 'default')) throw new Error('检测到其他实例；共享运行环境归属需先核查，未删除')
      if (current.status !== 'uninstalled') {
        await (hooks.run ?? run)(process.execPath, [join(paths.runtime, 'lib/distribution/managed.js'), 'uninstall-programs', home], home)
        // Persist the maintenance state before removing its runner, so interruption remains recoverable.
        current.status = 'uninstalled'; current.stage = 'uninstalled'
        await atomicJSON(join(home, 'installation.json'), current)
      }
      await removeOwned(paths.directory, current.releaseDigest)
      await removeOwned(paths.environment, `${current.release.python.sha256}:${current.release.requirementsSha256}`)
      // Other retained releases may share Python; keep it rather than guessing their references.
      if (!(await readdir(join(home, 'releases'))).length) await removeOwned(paths.python, current.release.python.sha256)
      hooks.progress?.(`已卸载可再生成程序；实例、凭据、会话和备份保留在 ${home}`)
    } finally { await releaseRun() }
  })
}
