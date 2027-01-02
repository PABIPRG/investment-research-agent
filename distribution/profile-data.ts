/** Offline transfer of one plugin-owned instance. The sidecar still owns all schema changes. */
import { createHash, randomBytes } from 'node:crypto'
import {
  createReadStream,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  copyFileSync,
  chmodSync,
  constants,
} from 'node:fs'
import { join } from 'node:path'
import { atomicJSON } from './bootstrap/state.js'
import { checkComponentCompatibility, type ComponentRelease } from './plugin-environment.js'
import type { Instance } from './instance.js'
import {
  database,
  invalid,
  sourceStamp,
  trialConflict,
  validateDatabase,
} from './storage/sqlite-profile.js'

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })
const config = 'instance.json'
// Sidecar stores the files next to the database. A receipt alone cannot serve a download.
const deliverables = '.huohuo-deliverables'
const unsafe = '业务目录含链接、特殊文件或异常路径，已停止迁移。'

async function digest(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

// Follow neither user-created links nor generated worker package links into the old installation.
async function copyVerified(source: string, target: string) {
  const info = stat(source)
  if (info?.isDirectory()) {
    mkdirSync(target, { mode: 0o700 })
    for (const entry of readdirSync(source)) {
      await copyVerified(join(source, entry), join(target, entry))
    }
  } else if (info?.isFile()) {
    copyFileSync(source, target, constants.COPYFILE_EXCL)
    chmodSync(target, 0o600)
    if ((await digest(source)) !== (await digest(target)))
      throw Error('业务文件副本校验失败，已停止迁移。')
  } else throw Error(unsafe)
}

function readConfig(source: string, original: string): Instance {
  if (!stat(join(source, config))?.isFile() || !stat(join(source, database))?.isFile())
    throw Error(invalid)
  const value = JSON.parse(readFileSync(join(source, config), 'utf8'))
  if (
    value?.version !== 1 ||
    value.host !== '127.0.0.1' ||
    typeof value.principal !== 'string' ||
    !value.principal ||
    value.database !== join(original, database) ||
    value.workspace !== join(original, 'workspace') ||
    value.dsh_home !== join(original, 'sdk') ||
    value.provider !== 'huohuo-host' ||
    value.model !== 'selected' ||
    !value.user_token ||
    !value.worker_token ||
    !Number.isInteger(value.port) ||
    (value.instance_id !== undefined && value.instance_id !== value.principal)
  )
    throw Error(invalid)
  return value
}

/** The source is a private backup, never an active database. No credentials from a running process are reused. */
export async function prepareProfileData(
  original: string,
  source: string,
  stage: string,
  target: string,
  release: ComponentRelease,
) {
  if (!stat(source)?.isDirectory() || stat(join(source, database + '-journal')))
    throw Error(invalid)
  if (!readdirSync(source).length) return false // Installed, never started.
  // 本机迁移带走原标记，不用库内值重新生成。恢复后的不匹配状态必须保留到下次启动。
  const marker = stat(join(source, sourceStamp))
  if (marker && (!marker.isFile() || marker.size !== 32)) throw Error(invalid)
  const reports = stat(join(source, deliverables))
  if (reports && !reports.isDirectory()) throw Error(unsafe)
  const previous = readConfig(source, original)
  if (!stat(join(source, 'active-release.json'))?.isFile()) throw Error(invalid)
  const active = JSON.parse(readFileSync(join(source, 'active-release.json'), 'utf8')).release
  if (
    !active?.id ||
    !active.migrations ||
    !Object.keys(active.migrations).length ||
    active.id !==
      createHash('sha256')
        .update(
          JSON.stringify({
            version: active.version,
            files: active.files,
            migrations: active.migrations,
          }),
        )
        .digest('hex')
  )
    throw Error(invalid)
  await checkComponentCompatibility(source, release)

  mkdirSync(stage, { mode: 0o700 })
  // Keep host-owned conversation workspace registrations at their original paths. Never rewrite DSH storage.
  for (const file of [
    database,
    database + '-wal',
    sourceStamp,
    'active-release.json',
    deliverables,
    'workspace',
    'runs',
    'strategy-plugins',
    'market',
    'industry-chain',
  ]) {
    if (stat(join(source, file))) await copyVerified(join(source, file), join(stage, file))
  }
  const sdk = join(source, 'sdk')
  if (stat(sdk)) {
    if (!stat(sdk)?.isDirectory()) throw Error(unsafe)
    mkdirSync(join(stage, 'sdk'), { mode: 0o700 })
    for (const key of ['sessions', 'storages'])
      if (stat(join(sdk, key))) await copyVerified(join(sdk, key), join(stage, 'sdk', key))
  }
  try {
    await validateDatabase(join(stage, database), previous.principal, active)
  } catch (error) {
    if (error instanceof Error && !('code' in error)) throw error
    throw Error(invalid, { cause: error })
  }
  // Runtime assigns a fresh local port and verified Python executable before it starts a child.
  const next: Instance = {
    version: 1,
    host: '127.0.0.1',
    port: previous.port,
    principal: previous.principal,
    user_token: randomBytes(32).toString('base64url'),
    worker_token: randomBytes(32).toString('base64url'),
    database: join(target, database),
    dsh_home: join(target, 'sdk'),
    workspace: join(target, 'workspace'),
    provider: 'huohuo-host',
    model: 'selected',
    python: '',
  }
  await atomicJSON(join(stage, config), next)
  if (readConfig(stage, target).principal !== previous.principal) throw Error(invalid)
  return true
}

// A trial may have been launched before the user learned about migrate. Inspect only the private
// snapshot. The original DSH workspace, host stores, caches and generated worker profiles stay put.
export async function assertEmptyTrial(
  original: string,
  snapshot: string,
  stage: string,
  release: ComponentRelease,
) {
  if (!stat(snapshot)?.isDirectory()) throw Error(trialConflict)
  // setup now prepares Python before the first launch. These entries contain
  // no business records and are left in place by the migration cutover.
  if (
    readdirSync(snapshot, { withFileTypes: true }).every(
      (entry) =>
        (entry.isDirectory() && ['environments', 'cache', 'runtimes'].includes(entry.name)) ||
        (entry.isFile() && /^prepare\.log(?:\.[123])?$/.test(entry.name)),
    )
  )
    return
  if (stat(join(snapshot, 'sdk')) && !stat(join(snapshot, 'sdk'))?.isDirectory())
    throw Error(trialConflict)
  for (const entry of [
    deliverables,
    'workspace',
    'industry-chain',
    'market',
    'strategy-plugins',
    'runs',
    'sdk/sessions',
    'sdk/storages',
  ]) {
    const path = join(snapshot, entry)
    if (stat(path) && (!stat(path)?.isDirectory() || readdirSync(path).length))
      throw Error(trialConflict)
  }
  if (
    stat(join(snapshot, database + '-journal')) ||
    !stat(join(snapshot, 'active-release.json'))?.isFile() ||
    JSON.parse(readFileSync(join(snapshot, 'active-release.json'), 'utf8')).release?.id !==
      release.id
  )
    throw Error(trialConflict)
  const marker = stat(join(snapshot, sourceStamp))
  if (marker && (!marker.isFile() || marker.size !== 32)) throw Error(trialConflict)
  const config = readConfig(snapshot, original)
  mkdirSync(stage, { mode: 0o700 })
  for (const file of [database, database + '-wal', sourceStamp]) {
    if (stat(join(snapshot, file))) await copyVerified(join(snapshot, file), join(stage, file))
  }
  await validateDatabase(join(stage, database), config.principal, release, true)
}

// A late completed download or a replaced manifest must not be separated from its receipt.
async function unchangedReports(live: string, saved: string): Promise<boolean> {
  const current = stat(live)
  const snapshot = stat(saved)
  if (!current || !snapshot) return !current && !snapshot
  if (current.isFile() && snapshot.isFile())
    return current.size === snapshot.size && (await digest(live)) === (await digest(saved))
  if (!current.isDirectory() || !snapshot.isDirectory()) return false
  const entries = readdirSync(live)
  if (entries.length !== readdirSync(saved).length) return false
  for (const entry of entries) {
    if (!(await unchangedReports(join(live, entry), join(saved, entry)))) return false
  }
  return true
}

// If another writer bypassed the normal runtime lock, refuse the switch instead of publishing stale data.
export async function assertUnchanged(
  original: string,
  snapshot: string,
  files = [
    config,
    'active-release.json',
    database,
    database + '-wal',
    database + '-journal',
    sourceStamp,
    deliverables,
  ],
) {
  for (const file of files) {
    const live = join(original, file),
      saved = join(snapshot, file)
    if (!stat(live) && !stat(saved)) continue
    if (
      file === deliverables
        ? !(await unchangedReports(live, saved))
        : !stat(live)?.isFile() ||
          !stat(saved)?.isFile() ||
          (await digest(live)) !== (await digest(saved))
    )
      throw Error('迁移期间业务数据发生变化，未切换。请确认所有 DSH 进程已经退出后重试。')
  }
}
