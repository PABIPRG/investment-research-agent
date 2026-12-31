import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { acquireLock } from '../lib/distribution/bootstrap/state.js'
import { migrateProfile } from '../lib/distribution/profile-migration.js'
import candidate from '../packages/dsh-plugin/package.json' with { type: 'json' }

const name = '@pab-iprg/huohuo-dsh'
const layers = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
const hash = (b) => createHash('sha256').update(b).digest('hex')
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const write = (path, data) => writeFileSync(path, JSON.stringify(data))
const component = (version) => {
  const content = {
    version,
    files: { 'host.js': hash(''), 'cordis.patch.yml': hash('[]') },
    migrations: { '001_init.sql': hash('one') },
  }
  return { format: 1, ...content, id: hash(JSON.stringify(content)) }
}
const current = component('0.1.0-preview.57')
current.migrations['002_next.sql'] = hash('next')
current.id = hash(
  JSON.stringify({
    version: current.version,
    files: current.files,
    migrations: current.migrations,
  }),
)
const legacy = component('0.1.0-preview.42')
const release = { version: current.version, id: current.id, dsh: '0.2.1-rc.2' }

function install(path, profile, c) {
  const plugin = join(path, 'node_modules', name)
  mkdirSync(plugin, { recursive: true })
  const extra = profile === 'web' ? ['other-plugin'] : []
  write(join(path, 'package.json'), {
    name: 'dsh-profile-' + profile,
    private: true,
    dependencies: { ...(extra.length ? { 'other-plugin': '1.0.0' } : {}), [name]: c.version },
    dsh: { profile: { bundles: [...layers, ...extra, name] } },
  })
  write(join(plugin, 'package.json'), {
    name,
    version: c.version,
    engines: { dsh: profile === 'web' ? release.dsh : candidate.engines.dsh },
  })
  write(join(plugin, 'component-release.json'), c)
  writeFileSync(join(plugin, 'host.js'), '')
  writeFileSync(join(plugin, 'cordis.patch.yml'), '[]')
  writeFileSync(join(path, 'cordis.patch.yml'), 'personal ' + profile)
  writeFileSync(join(path, 'pnpm-lock.yaml'), 'previous')
}
function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'huohuo-migrate-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'private dsh'),
    web = join(home, 'profiles/web'),
    target = join(home, 'profiles/huohuo')
  const old = join(web, 'huohuo-data'),
    data = join(target, 'huohuo-data')
  const principal = randomUUID()
  const config = {
    version: 1,
    host: '127.0.0.1',
    principal,
    port: 4567,
    provider: 'huohuo-host',
    model: 'selected',
    user_token: 'old-user',
    worker_token: 'old-worker',
    python: join(old, 'environments/old/python'),
    database: join(old, 'business.sqlite3'),
    dsh_home: join(old, 'sdk'),
    workspace: join(old, 'workspace'),
  }
  if (options.install !== false) {
    install(web, 'web', legacy)
    writeFileSync(join(home, 'host-only.txt'), 'host state')
    if (options.data !== false) {
      for (const dir of [
        'workspace',
        'strategy-plugins',
        'industry-chain',
        'sdk/sessions',
        'conversation-workspace',
        'runs',
        'cache',
        'environments',
        'sdk/profiles',
      ]) {
        mkdirSync(join(old, dir), { recursive: true })
        writeFileSync(join(old, dir, 'item'), dir)
      }
      write(join(old, 'instance.json'), config)
      write(join(old, 'active-release.json'), { release: legacy, environment: hash('env') })
      write(join(old, 'status.json'), { status: 'stopped', pid: 9999 })
      const db = new DatabaseSync(config.database)
      db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE schema_info(version INTEGER PRIMARY KEY);
        INSERT INTO schema_info VALUES(1);
        CREATE TABLE schema_migrations(version TEXT);
        INSERT INTO schema_migrations VALUES('001_init');
        CREATE TABLE executions(id TEXT PRIMARY KEY,principal TEXT);
        CREATE TABLE attempts(id TEXT PRIMARY KEY,execution_id TEXT REFERENCES executions(id));
        CREATE TABLE commands(id TEXT);
        CREATE TABLE evidence(id TEXT);
        CREATE TABLE events(id TEXT);
        CREATE TABLE mandates(mandate_id TEXT,principal_id TEXT);
        CREATE TABLE investment_facts(principal TEXT, version INTEGER);
        CREATE TABLE notification_receipts(id TEXT,status TEXT);
        INSERT INTO notification_receipts VALUES ('n','unknown');`)
      db.prepare('INSERT INTO executions VALUES(?,?)').run('research', principal)
      db.prepare('INSERT INTO investment_facts VALUES(?,?)').run(principal, 3)
      db.close()
    }
  }
  const calls = []
  function run(args, stage) {
    calls.push(args)
    if (args[0] === '--version') return release.dsh
    assert.notEqual(stage, home, 'never invoke the package manager against the live web profile')
    if (args.includes('--from-default-profile')) return ''
    if (args.includes('add')) {
      install(join(stage, 'profiles/huohuo'), 'huohuo', current)
      return ''
    }
    if (args.includes('remove')) {
      assert.deepEqual(args.slice(0, 4), ['plugin', '--profile', 'web', 'remove'])
      assert.ok(args.includes('--config.ignore-scripts=true'))
      const dir = join(stage, 'profiles/web')
      assert.equal(existsSync(join(dir, 'huohuo-data')), false)
      const path = join(dir, 'package.json'),
        m = read(path)
      delete m.dependencies[name]
      m.dsh.profile.bundles = m.dsh.profile.bundles.filter((x) => x !== name)
      write(path, m)
      rmSync(join(dir, 'node_modules', name), { recursive: true })
      writeFileSync(join(dir, 'pnpm-lock.yaml'), 'native')
      return ''
    }
    return '- id: webserver\n' + (args[0] === 'huohuo' ? '- id: huohuo-dsh-connection\n' : '')
  }
  const migrate = (overrides) =>
    migrateProfile({ home, release, run, confirm: async () => true, ...overrides })
  return { root, home, web, target, old, data, config, calls, migrate, run }
}

test('migration continues after unrecognized and out-of-range host version warnings', async (t) => {
  for (const version of ['unknown', '0.3.0-rc.5']) {
    const f = fixture(t)
    const messages = []
    const result = await f.migrate({
      release,
      run: (args, stage) => (args[0] === '--version' ? version : f.run(args, stage)),
      report: (message) => messages.push(message),
    })
    assert.equal(result.status, 'migrated')
    assert.ok(messages.some((message) => /DSH/.test(message) && /提示/.test(message)))
  }
})

test('migration reports an untested host once and preserves identity', async (t) => {
  t.mock.property(process.versions, 'node', '24.22.3')
  const f = fixture(t)
  const runWith = (host) => (args, stage) => (args[0] === '--version' ? host : f.run(args, stage))
  const target = { ...release, dsh: candidate.engines.dsh }
  assert.deepEqual(readdirSync(f.root), ['private dsh'])
  assert.equal(existsSync(f.target), false)
  assert.ok(read(join(f.web, 'package.json')).dependencies[name])
  const messages = []
  const outcome = await f.migrate({
    release: target,
    run: runWith('9.0.0-beta.1'),
    report: (message) => messages.push(message),
  })
  assert.equal(messages.filter((message) => /9\.0\.0-beta\.1.*未验证/.test(message)).length, 1)
  assert.equal(outcome.status, 'migrated')
  assert.equal(read(join(f.data, 'instance.json')).principal, f.config.principal)
  assert.equal(existsSync(join(f.web, 'node_modules', name)), false)
})

test('non-legacy homes and data-only remnants do nothing, including no DSH invocation or prompt', async (t) => {
  const { root, home, web, old, migrate, calls } = fixture(t, { install: false })
  const check = async () =>
    assert.equal((await migrate({ confirm: async () => assert.fail() })).status, 'not-legacy')
  await check()
  assert.equal(existsSync(home), false)
  mkdirSync(old, { recursive: true })
  writeFileSync(join(old, 'business.sqlite3'), 'do not open')
  write(join(web, 'package.json'), {
    name: 'dsh-profile-web',
    private: true,
    dsh: { profile: { bundles: layers } },
  })
  await check()
  const disabled = read(join(web, 'package.json'))
  disabled.dependencies = { [name]: legacy.version }
  write(join(web, 'package.json'), disabled)
  await check()
  assert.deepEqual(calls, [])
  assert.deepEqual(readdirSync(root), ['private dsh'])
})
test('cancellation leaves the legacy installation and data intact', async (t) => {
  const { root, web, target, migrate, calls } = fixture(t)
  assert.equal((await migrate({ confirm: async () => false })).status, 'cancelled')
  assert.equal(existsSync(target), false)
  assert.equal(read(join(web, 'package.json')).dependencies[name], legacy.version)
  assert.deepEqual(readdirSync(root), ['private dsh'])
  assert.ok(calls.every((a) => a[0] === '--version'))
})
test('migrates once, keeps identity, files, unknown receipts and host state, rotates local secrets and restores native Web', async (t) => {
  const { root, home, web, old, data, config, migrate, calls } = fixture(t)
  const saved = readFileSync(config.database)
  const result = await migrate()
  assert.equal(result.status, 'migrated')
  assert.equal(read(join(result.backup, '..', 'migration.json')).status, 'completed')
  assert.equal(readFileSync(join(result.backup, 'host-only.txt'), 'utf8'), 'host state')
  assert.deepEqual(
    readFileSync(join(result.backup, 'profiles/web/huohuo-data/business.sqlite3')),
    saved,
  )
  assert.equal(
    existsSync(join(result.backup, 'profiles/web/huohuo-data/runtime-owner.lock')),
    false,
  )
  if (process.platform !== 'win32')
    assert.equal(statSync(join(result.backup, '..')).mode & 0o077, 0)
  assert.deepEqual(read(join(old, 'instance.json')), config)
  assert.deepEqual(readFileSync(config.database), saved)
  assert.equal(readFileSync(join(home, 'host-only.txt'), 'utf8'), 'host state')
  assert.equal(readFileSync(join(web, 'cordis.patch.yml'), 'utf8'), 'personal web')
  assert.deepEqual(read(join(web, 'package.json')).dependencies, { 'other-plugin': '1.0.0' })
  assert.equal(existsSync(join(web, 'node_modules', name)), false)
  const next = read(join(data, 'instance.json'))
  assert.equal(next.principal, config.principal)
  assert.notEqual(next.user_token, config.user_token)
  assert.notEqual(next.worker_token, config.worker_token)
  assert.ok(next.user_token.length > 20 && next.worker_token.length > 20)
  assert.equal(next.database, join(data, 'business.sqlite3'))
  assert.equal(next.dsh_home, join(data, 'sdk'))
  assert.equal(next.workspace, join(data, 'workspace'))
  assert.ok(!JSON.stringify(next).includes('/web/'))
  const db = new DatabaseSync(next.database, { readOnly: true })
  assert.equal(db.prepare('SELECT principal FROM executions').get().principal, config.principal)
  assert.equal(db.prepare('SELECT version FROM investment_facts').get().version, 3)
  assert.equal(db.prepare('SELECT status FROM notification_receipts').get().status, 'unknown')
  db.close()
  for (const dir of ['workspace', 'strategy-plugins', 'industry-chain', 'sdk/sessions', 'runs'])
    assert.equal(readFileSync(join(data, dir, 'item'), 'utf8'), dir)
  for (const path of ['cache', 'environments', 'runtime-owner.lock', 'status.json', 'sdk/profiles'])
    assert.equal(existsSync(join(data, path)), false, path)
  assert.equal(
    readFileSync(join(old, 'conversation-workspace/item'), 'utf8'),
    'conversation-workspace',
  )
  calls.length = 0
  assert.equal((await migrate()).status, 'not-legacy')
  assert.deepEqual(calls, [])
  assert.equal(readdirSync(root).length, 2)
})
test('a local Web plugin still resolves from the published pnpm lockfiles', async (t) => {
  const f = fixture(t)
  const tarball = join(f.root, 'other plugin.tgz')
  writeFileSync(tarball, 'other plugin')
  const manifest = read(join(f.web, 'package.json'))
  manifest.dependencies['other-plugin'] = 'file:' + tarball
  write(join(f.web, 'package.json'), manifest)
  const lockfiles = ['pnpm-lock.yaml', 'node_modules/.pnpm/lock.yaml']
  await f.migrate({
    run(args, home) {
      const result = f.run(args, home)
      if (args.includes('remove')) {
        // pnpm records a relative location even when given an absolute file spec.
        const copy = join(home, 'profiles/web')
        mkdirSync(join(copy, 'node_modules/.pnpm'), { recursive: true })
        for (const file of lockfiles) writeFileSync(join(copy, file), relative(copy, tarball))
      }
      return result
    },
  })
  for (const file of lockfiles) {
    const path = resolve(f.web, readFileSync(join(f.web, file), 'utf8'))
    assert.equal(path, tarball)
    assert.equal(readFileSync(path, 'utf8'), 'other plugin')
  }
})

test('includes committed WAL frames from a stopped instance and leaves the backup unmodified', async (t) => {
  const { data, config, migrate } = fixture(t)
  const writer = new DatabaseSync(config.database)
  try {
    writer.exec('PRAGMA wal_autocheckpoint=0; UPDATE investment_facts SET version=8')
    const wal = readFileSync(config.database + '-wal')
    const result = await migrate()
    const db = new DatabaseSync(join(data, 'business.sqlite3'), { readOnly: true })
    assert.equal(db.prepare('SELECT version FROM investment_facts').get().version, 8)
    db.close()
    assert.deepEqual(
      readFileSync(join(result.backup, 'profiles/web/huohuo-data/business.sqlite3-wal')),
      wal,
    )
  } finally {
    writer.close()
  }
})
test('can migrate a registered but never opened Web installation and reuse a verified unopened target', async (t) => {
  const empty = fixture(t, { data: false })
  assert.equal((await empty.migrate()).status, 'migrated')
  assert.equal(existsSync(join(empty.data, 'instance.json')), false)
  const f = fixture(t)
  install(f.target, 'huohuo', current)
  writeFileSync(join(f.target, 'cordis.patch.yml'), 'custom target')
  assert.equal((await f.migrate()).status, 'migrated')
  assert.equal(readFileSync(join(f.target, 'cordis.patch.yml'), 'utf8'), 'custom target')
  assert.ok(!f.calls.some((args) => args.includes('add')))
  assert.equal(read(join(f.data, 'instance.json')).principal, f.config.principal)
})
test('refuses occupied, unrelated or partially installed destinations and live runtimes', async (t) => {
  for (const conflict of [
    'unknown',
    'existing',
    'running',
    'redirect',
    'partial',
    'wrong-package',
    'invalid-lock',
  ]) {
    const f = fixture(t)
    let unlock
    if (conflict === 'unknown') mkdirSync(f.target)
    if (conflict === 'existing') {
      install(f.target, 'huohuo', current)
      mkdirSync(f.data)
      writeFileSync(join(f.data, 'business.sqlite3'), 'keep')
    }
    if (conflict === 'running') unlock = await acquireLock(join(f.old, 'runtime-owner.lock'))
    if (conflict === 'redirect') symlinkSync(f.web, f.target, 'junction')
    if (conflict === 'partial') rmSync(join(f.web, 'node_modules', name), { recursive: true })
    if (conflict === 'wrong-package')
      write(join(f.web, 'node_modules', name, 'package.json'), {
        name: 'other',
        version: legacy.version,
      })
    if (conflict === 'invalid-lock') write(join(f.old, 'runtime-owner.lock'), { untrusted: true })
    try {
      await assert.rejects(() => f.migrate(), undefined, conflict)
      assert.ok(!f.calls.some((a) => a.includes('remove')), conflict)
      assert.equal(read(join(f.web, 'package.json')).dependencies[name], legacy.version)
      if (conflict === 'existing')
        assert.equal(readFileSync(join(f.data, 'business.sqlite3'), 'utf8'), 'keep')
    } finally {
      await unlock?.()
    }
  }
})
test('rejects a damaged, mismatched or incompatible source before web removal', async (t) => {
  for (const fault of [
    'missing-db',
    'broken',
    'future',
    'digest',
    'path',
    'identity',
    'files',
    'orphan',
  ]) {
    const f = fixture(t)
    if (fault === 'missing-db') rmSync(f.config.database)
    if (fault === 'broken') writeFileSync(f.config.database, 'broken db')
    if (fault === 'future' || fault === 'orphan') {
      const db = new DatabaseSync(f.config.database)
      db.exec(
        fault === 'future'
          ? "INSERT INTO schema_migrations VALUES ('future')"
          : "PRAGMA foreign_keys=OFF; INSERT INTO attempts VALUES ('a','missing')",
      )
      db.close()
    }
    if (fault === 'digest')
      write(join(f.old, 'active-release.json'), {
        release: { ...legacy, migrations: { '001_init.sql': 'altered' } },
      })
    if (fault === 'path')
      write(join(f.old, 'instance.json'), { ...f.config, database: join(f.root, 'another.db') })
    if (fault === 'identity')
      write(join(f.old, 'instance.json'), { ...f.config, principal: randomUUID() })
    if (fault === 'files') symlinkSync(f.root, join(f.old, 'workspace', 'external'), 'junction')
    await assert.rejects(() => f.migrate(), undefined, fault)
    assert.equal(existsSync(f.target), false)
    assert.ok(!f.calls.some((a) => a.includes('remove')))
    assert.equal(read(join(f.web, 'package.json')).dependencies[name], legacy.version)
  }
})
test('failed add, failed native removal, altered dependencies and racing destinations never take down web', async (t) => {
  for (const fault of ['install', 'remove', 'unrelated', 'race']) {
    const f = fixture(t)
    const run = (args, stage) => {
      if (fault === 'install' && args.includes('add')) throw Error('install failed')
      const output = f.run(args, stage)
      if (args.includes('remove')) {
        if (fault === 'remove') throw Error('uninstall failed')
        if (fault === 'unrelated') {
          const path = join(stage, 'profiles/web/package.json'),
            m = read(path)
          delete m.dependencies['other-plugin']
          write(path, m)
        }
        if (fault === 'race') {
          mkdirSync(f.target)
          writeFileSync(join(f.target, 'mine'), 'mine')
        }
      }
      return output
    }
    await assert.rejects(() => f.migrate({ run }))
    assert.equal(read(join(f.web, 'package.json')).dependencies[name], legacy.version)
    assert.equal(existsSync(join(f.web, 'node_modules', name)), true)
    assert.equal(readFileSync(join(f.web, 'pnpm-lock.yaml'), 'utf8'), 'previous')
    assert.ok(!readdirSync(f.root).some((path) => path.startsWith('.huohuo-web-')))
    if (fault === 'race') assert.equal(readFileSync(join(f.target, 'mine'), 'utf8'), 'mine')
    else assert.equal(existsSync(f.target), false)
    assert.equal(
      (
        await f.migrate({
          run: () => assert.fail('no calls after cancellation'),
          confirm: async () => false,
        })
      ).status,
      'cancelled',
    )
  }
})
test('a file switch failure reverses prior moves, leaves no half-installed profile and can be retried', async (t) => {
  const f = fixture(t)
  let cut = false
  await assert.rejects(() =>
    f.migrate({
      move: (from, to) => {
        if (to === f.target && !cut) {
          cut = true
          throw Error('simulated IO failure')
        }
        renameSync(from, to)
      },
    }),
  )
  assert.equal(cut, true)
  assert.equal(read(join(f.web, 'package.json')).dependencies[name], legacy.version)
  assert.equal(readFileSync(join(f.web, 'pnpm-lock.yaml'), 'utf8'), 'previous')
  assert.equal(existsSync(join(f.web, 'node_modules', name)), true)
  assert.equal(existsSync(f.target), false)
  assert.equal((await f.migrate()).status, 'migrated')
})

function trialTarget(f, keepRecords = false, trialRelease = current) {
  install(f.target, 'huohuo', trialRelease)
  mkdirSync(f.data)
  const config = {
    ...f.config,
    principal: randomUUID(),
    database: join(f.data, 'business.sqlite3'),
    dsh_home: join(f.data, 'sdk'),
    workspace: join(f.data, 'workspace'),
  }
  write(join(f.data, 'instance.json'), config)
  write(join(f.data, 'active-release.json'), { release: trialRelease, environment: hash('trial') })
  mkdirSync(config.workspace)
  mkdirSync(join(f.data, 'conversation-workspace'))
  writeFileSync(join(f.data, 'conversation-workspace/preserve'), 'host-owned workspace')
  writeFileSync(config.database, readFileSync(f.config.database))
  const db = new DatabaseSync(config.database)
  try {
    db.exec(
      "DELETE FROM investment_facts; DELETE FROM executions; INSERT INTO schema_migrations VALUES ('002_next'); CREATE TABLE meta(key TEXT, value TEXT); INSERT INTO meta VALUES('schema_version','1.0')",
    )
    if (!keepRecords) db.exec('DELETE FROM notification_receipts')
  } finally {
    db.close()
  }
  return config
}

const stampFile = '.business.sqlite3.sources-current'
const bootStamp = 'abcd'.repeat(8)

function sourceRelease(base) {
  const migrations = { ...base.migrations }
  const statements = []
  for (const name of ['034_source_checkpoint', '035_source_agreements']) {
    const sql = readFileSync(`sidecar/huohuo/research_partner/migrations/${name}.sql`, 'utf8')
    migrations[name + '.sql'] = hash(sql)
    statements.push(sql, `INSERT INTO schema_migrations VALUES ('${name}')`)
  }
  const content = { version: base.version, files: base.files, migrations }
  const component = { format: 1, ...content, id: hash(JSON.stringify(content)) }
  return { component, statements }
}

function initializeSources(directory, statements, stamp, extra = '') {
  const db = new DatabaseSync(join(directory, 'business.sqlite3'))
  try {
    for (const sql of statements) db.exec(sql)
    db.prepare("INSERT INTO data_source_checkpoint VALUES (1,?,'')").run(stamp)
    if (extra) db.exec(extra)
  } finally {
    db.close()
  }
  writeFileSync(join(directory, stampFile), stamp)
}

test('a fresh V1.5 trial has no user records and never lends its local stamp to the incoming database', async (t) => {
  const f = fixture(t)
  const { component, statements } = sourceRelease(current)
  trialTarget(f, false, component)
  initializeSources(f.data, statements, bootStamp)
  const result = await f.migrate({ release: { ...release, id: component.id } })
  assert.equal(result.status, 'migrated')
  assert.equal(existsSync(join(f.data, stampFile)), false)
  assert.equal(read(join(f.data, 'instance.json')).principal, f.config.principal)
})

test('an initialized trial still rejects real source data, stale checkpoints and damaged boot records', async (t) => {
  const { component, statements } = sourceRelease(current)
  for (const extra of [
    "INSERT INTO data_source_review VALUES ('person','connection')",
    "UPDATE data_source_checkpoint SET epoch='restored'",
    'UPDATE data_source_checkpoint SET stamp=lower(hex(randomblob(16)))',
    "UPDATE data_source_signer SET secret=x'01'",
    "INSERT INTO notification_receipts VALUES ('important','unknown')",
    "CREATE TABLE private_records(id TEXT); INSERT INTO private_records VALUES ('keep')",
  ]) {
    const f = fixture(t)
    const trial = trialTarget(f, false, component)
    initializeSources(f.data, statements, bootStamp, extra)
    const before = hash(readFileSync(trial.database))
    await assert.rejects(f.migrate({ release: { ...release, id: component.id } }), /空库/)
    assert.equal(hash(readFileSync(trial.database)), before)
    assert.equal(read(join(f.data, 'instance.json')).principal, trial.principal)
  }
})

test('a local profile move preserves the existing checkpoint without repairing a mismatch', async (t) => {
  const { component, statements } = sourceRelease(current)
  for (const local of [bootStamp, 'ef01'.repeat(8)]) {
    const f = fixture(t)
    trialTarget(f, false, component)
    initializeSources(f.data, statements, '4321'.repeat(8))
    const old = sourceRelease(legacy)
    install(f.web, 'web', old.component)
    write(join(f.old, 'active-release.json'), { release: old.component, environment: hash('env') })
    initializeSources(f.old, old.statements, bootStamp)
    writeFileSync(join(f.old, stampFile), local)
    const result = await f.migrate({ release: { ...release, id: component.id } })
    assert.equal(result.status, 'migrated')
    assert.equal(readFileSync(join(f.data, stampFile), 'utf8'), local)
    const db = new DatabaseSync(join(f.data, 'business.sqlite3'), { readOnly: true })
    try {
      assert.equal(db.prepare('SELECT stamp FROM data_source_checkpoint').get().stamp, bootStamp)
    } finally {
      db.close()
    }
  }
})

const artifacts = '.huohuo-deliverables'

test('the migration keeps managed files alongside their database receipts', async (t) => {
  const f = fixture(t)
  trialTarget(f)
  const path = join(artifacts, 'report')
  mkdirSync(join(f.old, path), { recursive: true })
  writeFileSync(join(f.old, path, 'report.csv'), 'id,value\n1,2')
  write(join(f.old, path, 'manifest.json'), { id: 'report' })
  assert.equal((await f.migrate()).status, 'migrated')
  for (const name of ['manifest.json', 'report.csv']) {
    const copy = join(f.data, path, name)
    assert.deepEqual(readFileSync(copy), readFileSync(join(f.old, path, name)))
    if (process.platform !== 'win32') assert.equal(statSync(copy).mode & 0o777, 0o600)
  }
})

test('a trial with files, a linked artifact or a late report edit blocks the switch', async (t) => {
  for (const reason of ['occupied', 'link', 'edited', 'added', 'removed']) {
    if (reason === 'link' && process.platform === 'win32') continue
    const f = fixture(t)
    trialTarget(f)
    const dir = join(f.old, artifacts)
    const file = join(dir, 'report')
    mkdirSync(dir)
    writeFileSync(file, 'initial')
    if (reason === 'occupied') {
      mkdirSync(join(f.data, artifacts))
      writeFileSync(join(f.data, artifacts, 'keep'), 'previous')
    }
    if (reason === 'link') symlinkSync(f.config.database, join(dir, 'unsafe'))
    await assert.rejects(
      () =>
        f.migrate({
          run(args, cwd) {
            const result = f.run(args, cwd)
            if (args.includes('remove')) {
              if (reason === 'edited') writeFileSync(file, 'updated')
              if (reason === 'added') writeFileSync(join(dir, 'extra'), 'new')
              if (reason === 'removed') rmSync(file)
            }
            return result
          },
        }),
      undefined,
      reason,
    )
    assert.equal(existsSync(join(f.web, 'node_modules', name)), true)
    if (reason === 'occupied') {
      assert.equal(readFileSync(join(f.data, artifacts, 'keep'), 'utf8'), 'previous')
    }
  }
})

test('a previously launched empty trial can receive old data without replacing DSH workspace files', async (t) => {
  const f = fixture(t)
  const empty = trialTarget(f)
  const result = await f.migrate()
  assert.equal(result.status, 'migrated')
  assert.equal(read(join(f.data, 'instance.json')).principal, f.config.principal)
  assert.equal(
    readFileSync(join(f.data, 'conversation-workspace/preserve'), 'utf8'),
    'host-owned workspace',
  )
  assert.equal(
    read(join(result.backup, 'profiles/huohuo/huohuo-data/instance.json')).principal,
    empty.principal,
  )
  assert.equal(existsSync(join(f.data, 'runtime-owner.lock')), false)
})
test('a single notification receipt, an existing artifact or a running trial blocks cutover', async (t) => {
  for (const reason of ['receipt', 'file', 'running']) {
    const f = fixture(t)
    const before = trialTarget(f, reason === 'receipt')
    const unlock =
      reason === 'running' ? await acquireLock(join(f.data, 'runtime-owner.lock')) : undefined
    if (reason === 'file') writeFileSync(join(before.workspace, 'important'), 'keep')
    try {
      await assert.rejects(() => f.migrate(), undefined, reason)
      assert.deepEqual(read(join(f.data, 'instance.json')), before)
      assert.equal(existsSync(join(f.web, 'node_modules', name)), true)
      assert.ok(!f.calls.some((a) => a.includes('remove')))
    } finally {
      await unlock?.()
    }
  }
})
test('writes to the old database during staging invalidate the snapshot', async (t) => {
  const f = fixture(t)
  await assert.rejects(
    () =>
      f.migrate({
        run(args, dir) {
          const out = f.run(args, dir)
          if (args.includes('remove')) {
            const db = new DatabaseSync(f.config.database)
            try {
              db.exec('UPDATE investment_facts SET version=7')
            } finally {
              db.close()
            }
          }
          return out
        },
      }),
    /变化/,
  )
  assert.equal(existsSync(f.target), false)
  assert.equal(read(join(f.web, 'package.json')).dependencies[name], legacy.version)
})
test('a failed rollback keeps recovery files and blocks both migration and setup', async (t) => {
  const f = fixture(t)
  let failed = false
  await assert.rejects(
    () =>
      f.migrate({
        move(from, to) {
          if (to === f.target || failed) {
            failed = true
            throw Error('simulated filesystem error')
          }
          renameSync(from, to)
        },
      }),
    /恢复/,
  )
  const journal = read(join(f.home, 'profiles', '.huohuo-migration.json'))
  assert.equal(existsSync(join(journal.stage, 'original/package.json')), true)
  assert.equal(
    read(join(journal.backup, 'profiles/web/package.json')).dependencies[name],
    legacy.version,
  )
  await assert.rejects(() => f.migrate(), /未完成/)
  const { setupProfile } = await import('../lib/distribution/profile-setup.js')
  await assert.rejects(() => setupProfile({ home: f.home, release, run: f.run }), /迁移/)
})

test('a corrupt migration history or a changed Web lockfile stops before replacing live files', async (t) => {
  for (const reason of ['schema', 'lockfile']) {
    const f = fixture(t)
    if (reason === 'schema') {
      const release = component(legacy.version)
      release.migrations['002_next.sql'] = hash('next')
      release.id = hash(
        JSON.stringify({
          version: release.version,
          files: release.files,
          migrations: release.migrations,
        }),
      )
      // The recorded release and the set of applied SQL migrations must agree.
      write(join(f.old, 'active-release.json'), { release })
    }
    await assert.rejects(() =>
      f.migrate({
        run(args, dir) {
          const out = f.run(args, dir)
          if (reason === 'lockfile' && args.includes('remove'))
            writeFileSync(join(f.web, 'pnpm-lock.yaml'), 'newer')
          return out
        },
      }),
    )
    assert.equal(existsSync(f.target), false)
    if (reason === 'lockfile')
      assert.equal(readFileSync(join(f.web, 'pnpm-lock.yaml'), 'utf8'), 'newer')
  }
})
test('backs up unrelated links without following them', async (t) => {
  const f = fixture(t)
  symlinkSync(f.root, join(f.web, 'other-linked-directory'), 'junction')
  const result = await f.migrate()
  const { lstatSync } = await import('node:fs')
  assert.ok(lstatSync(join(result.backup, 'profiles/web/other-linked-directory')).isSymbolicLink())
})
test('restores an empty trial and the original Web when the final data swap fails', async (t) => {
  const f = fixture(t)
  const before = trialTarget(f)
  const initial = readFileSync(before.database)
  let cut = false
  await assert.rejects(() =>
    f.migrate({
      move: (from, to) => {
        if (to === join(f.data, 'instance.json') && !cut) {
          cut = true
          throw Error('simulated disk fault')
        }
        renameSync(from, to)
      },
    }),
  )
  assert.equal(cut, true)
  assert.deepEqual(read(join(f.data, 'instance.json')), before)
  assert.deepEqual(readFileSync(before.database), initial)
  assert.equal(read(join(f.web, 'package.json')).dependencies[name], legacy.version)
  assert.equal(existsSync(join(f.data, 'runtime-owner.lock')), false)
})

test('a trial SDK redirected during staging cannot receive migrated files through a link', async (t) => {
  const f = fixture(t)
  trialTarget(f)
  const outside = join(f.root, 'elsewhere')
  mkdirSync(outside)
  await assert.rejects(() =>
    f.migrate({
      run(args, stage) {
        const result = f.run(args, stage)
        if (args.includes('remove')) symlinkSync(outside, join(f.data, 'sdk'), 'junction')
        return result
      },
    }),
  )
  assert.deepEqual(readdirSync(outside), [])
  assert.equal(read(join(f.web, 'package.json')).dependencies[name], legacy.version)
})

test('rerunning setup after migration does not flag the preserved Web backup as a pending migration', async (t) => {
  const f = fixture(t)
  assert.equal((await f.migrate()).status, 'migrated')
  const { setupProfile } = await import('../lib/distribution/profile-setup.js')
  const result = await setupProfile({ home: f.home, release, run: f.run })
  assert.equal(result.created, false)
  assert.equal(result.legacyWeb, false)
  assert.ok(existsSync(f.config.database))
})

test('a prepared but never launched setup can receive old data without replacing its dependencies', async (t) => {
  const f = fixture(t)
  install(f.target, 'huohuo', current)
  for (const dir of ['environments', 'cache', 'runtimes'])
    mkdirSync(join(f.data, dir), { recursive: true })
  writeFileSync(join(f.data, 'environments/owned'), 'prepared')
  writeFileSync(join(f.data, 'prepare.log'), 'prepared')
  assert.equal((await f.migrate()).status, 'migrated')
  assert.equal(read(join(f.data, 'instance.json')).principal, f.config.principal)
  assert.equal(readFileSync(join(f.data, 'environments/owned'), 'utf8'), 'prepared')
})
