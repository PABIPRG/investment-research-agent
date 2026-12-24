/** 只对停机后的私有副本做离线核对。升级和全部业务写入仍由 sidecar 完成。 */
import type { DatabaseSync } from 'node:sqlite'
import { lstatSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ComponentRelease } from '../plugin-environment.js'

export const database = 'business.sqlite3'
export const sourceStamp = '.' + database + '.sources-current'
export const invalid = '旧版火火的实例配置或数据库不完整，已停止迁移。请先检查原安装和备份。'
const incompatible = '数据库版本与目标插件不兼容，已停止迁移。请使用兼容的火火版本。'
export const trialConflict =
  '独立 huohuo 中已有记录或文件，无法确认是空库。请保留两份数据，不会覆盖或合并。'

// 初始化数据不包含任何业务操作。只认可对应版本、结构和初始值，未知表仍逐一查空。
function bootMetadata(
  db: DatabaseSync,
  path: string,
  release: ComponentRelease,
  tables: Set<unknown>,
) {
  const allowed = new Set(['schema_info', 'schema_migrations'])
  const stamp = join(dirname(path), sourceStamp)
  const info = lstatSync(stamp, { throwIfNoEntry: false })
  if (Object.hasOwn(release.migrations, '034_source_checkpoint.sql')) {
    if (!tables.has('data_source_checkpoint') || !info?.isFile() || info.size !== 32)
      throw Error(trialConflict)
    const rows = db.prepare('SELECT * FROM data_source_checkpoint LIMIT 2').all()
    if (
      rows.length !== 1 ||
      Object.keys(rows[0]).length !== 3 ||
      rows[0].id !== 1 ||
      rows[0].epoch !== '' ||
      typeof rows[0].stamp !== 'string' ||
      !/^[a-f0-9]{32}$/.test(rows[0].stamp) ||
      rows[0].stamp !== readFileSync(stamp, 'utf8')
    )
      throw Error(trialConflict)
    allowed.add('data_source_checkpoint')
  } else if (info) throw Error(trialConflict)
  if (Object.hasOwn(release.migrations, '035_source_agreements.sql')) {
    if (
      !tables.has('data_source_signer') ||
      db.prepare('PRAGMA table_xinfo(data_source_signer)').all().length !== 2
    )
      throw Error(trialConflict)
    // 不读取密钥内容，只核对初始化时生成的单条记录和字节数。
    const keys = db
      .prepare(
        'SELECT id, typeof(secret) AS kind, length(secret) AS size FROM data_source_signer LIMIT 2',
      )
      .all()
    if (keys.length !== 1 || keys[0].id !== 1 || keys[0].kind !== 'blob' || keys[0].size !== 32)
      throw Error(trialConflict)
    allowed.add('data_source_signer')
  }
  return allowed
}

export async function validateDatabase(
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
      migrations.length !== Object.keys(release.migrations).length ||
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
      const initialized = bootMetadata(db, path, release, tables)
      // Even one pending delivery, historical receipt or previously unknown table with rows is a conflict.
      for (const table of tables) {
        if (typeof table !== 'string') throw Error(trialConflict)
        if (initialized.has(table)) continue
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
