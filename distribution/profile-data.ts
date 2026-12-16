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

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })
const database = 'business.sqlite3'
const config = 'instance.json'
const invalid = '旧版火火的实例配置或数据库不完整，已停止迁移。请先检查原安装和备份。'
const unsafe = '业务目录含链接、特殊文件或异常路径，已停止迁移。'
const incompatible = '数据库版本与目标插件不兼容，已停止迁移。请使用兼容的火火版本。'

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

const trialConflict =
  '独立 huohuo 中已有记录或文件，无法确认是空库。请保留两份数据，不会覆盖或合并。'

async function validateDatabase(
  path: string,
  principal: string,
  release: ComponentRelease,
  emptyTrial = false,
) {
  const { DatabaseSync } = await import('node:sqlite')
  // Only open the private copy. SQLite can rebuild shared memory and checkpoint committed WAL frames here.
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA trusted_schema=OFF')
    const integrity = db.prepare('PRAGMA integrity_check').all()
    if (
      integrity.length !== 1 ||
      integrity[0].integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    )
      throw Error(invalid)
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
        .all()
        .map((r) => r.name),
    )
    if (
      ![
        'schema_info',
        'schema_migrations',
        'executions',
        'attempts',
        'commands',
        'evidence',
        'events',
        'mandates',
      ].every((table) => tables.has(table))
    )
      throw Error(invalid)
    const versions = db.prepare('SELECT version FROM schema_info').all()
    const migrations = db.prepare('SELECT version FROM schema_migrations').all()
    if (
      versions.length !== 1 ||
      versions[0].version !== 1 ||
      !migrations.length ||
      new Set(migrations.map((row) => row.version)).size !==
        Object.keys(release.migrations).length ||
      migrations.some(
        (row) =>
          typeof row.version !== 'string' ||
          !Object.hasOwn(release.migrations, row.version + '.sql'),
      )
    )
      throw Error(incompatible)
    if (emptyTrial) {
      // A first boot initializes only schema metadata and the notification origin.
      // Even one pending delivery, historical receipt or previously unknown table with rows is a conflict.
      for (const table of tables) {
        if (typeof table !== 'string') throw Error(trialConflict)
        if (['schema_info', 'schema_migrations'].includes(table)) continue
        const where =
          table === 'meta'
            ? " WHERE key NOT IN ('schema_version','strategy_core_upgrade_v1','notification_public_origin') OR key IS NULL"
            : ''
        if (
          db
            .prepare('SELECT 1 FROM "' + table.replaceAll('"', '""') + '"' + where + ' LIMIT 1')
            .get()
        )
          throw Error(trialConflict)
      }
    }
    for (const [table, column] of [
      ['executions', 'principal'],
      ['mandates', 'principal_id'],
      ['investment_facts', 'principal'],
    ]) {
      if (
        tables.has(table) &&
        db
          .prepare('SELECT 1 FROM ' + table + ' WHERE ' + column + ' IS NOT ? LIMIT 1')
          .get(principal)
      )
        throw Error('旧记录和实例身份不一致，已停止迁移。')
    }
    if (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy !== 0) throw Error(invalid)
  } finally {
    db.close()
  }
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
    'active-release.json',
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
  if (!readdirSync(snapshot).length) return
  if (stat(join(snapshot, 'sdk')) && !stat(join(snapshot, 'sdk'))?.isDirectory())
    throw Error(trialConflict)
  for (const entry of [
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
  const config = readConfig(snapshot, original)
  mkdirSync(stage, { mode: 0o700 })
  for (const file of [database, database + '-wal']) {
    if (stat(join(snapshot, file))) await copyVerified(join(snapshot, file), join(stage, file))
  }
  await validateDatabase(join(stage, database), config.principal, release, true)
}

// If another writer bypassed the normal runtime lock, refuse the switch instead of publishing stale data.
export async function assertUnchanged(
  original: string,
  snapshot: string,
  files = [config, 'active-release.json', database, database + '-wal', database + '-journal'],
) {
  for (const file of files) {
    const live = join(original, file),
      saved = join(snapshot, file)
    if (!stat(live) && !stat(saved)) continue
    if (
      !stat(live)?.isFile() ||
      !stat(saved)?.isFile() ||
      (await digest(live)) !== (await digest(saved))
    )
      throw Error('迁移期间业务数据发生变化，未切换。请确认所有 DSH 进程已经退出后重试。')
  }
}
