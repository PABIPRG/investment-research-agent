import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir, release as osRelease } from 'node:os'
import { createHash } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { atomicJSON } from '../distribution/bootstrap/state.js'
import { digest, installationPaths, readInstallation, type Installation } from '../distribution/bootstrap/install.js'
import { assertCompatibleUpgrade, upgrade, upgradeJournal, uninstall } from '../distribution/bootstrap/maintenance.js'
import { main } from '../distribution/bootstrap/entry.js'
import { backupProgram } from '../distribution/managed.js'
import type { Release } from '../distribution/bootstrap/release.js'

const execute = promisify(execFile)
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'huohuo-upgrade-')))
  const content = join(root, 'content')
  await mkdir(join(content, 'python/bin'), { recursive: true })
  await writeFile(join(content, 'python/bin/python3'), 'fixture')
  await writeFile(join(content, 'requirements.txt'), 'fixture')
  const archive = join(root, 'fixture.tgz')
  await execute('tar', ['-czf', archive, '-C', content, 'python', 'requirements.txt'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const raw = await readFile(archive), lock = Buffer.from('fixture-lock')
  const sha = createHash('sha256').update(raw).digest('hex'), lockSha = createHash('sha256').update(lock).digest('hex')
  const home = join(root, 'home'); await mkdir(join(home, 'instances/default'), { recursive: true })
  const artifact = { url: 'https://fixture.invalid/component', sha256: sha, downloadBytes: raw.length, expandedBytes: 100_000 }
  const release: Release = { format: 1, bootstrapFormat: 1, version: '1.0.0', nodeMajor: 24, npmMajor: 11,
    platform: { os: process.platform, arch: process.arch, minimumOsRelease: osRelease() },
    runtime: { ...artifact, name: '@huohuo/research-agent', version: '1.0.0', integrity: `sha512-${createHash('sha512').update(raw).digest('base64')}` },
    python: { ...artifact, executable: 'python/bin/python3', build: 'fixture', license: 'fixture' }, pythonDependencies: artifact,
    dsh: { version: '0.2.1-rc.2', assemblySha256: lockSha }, requirementsSha256: lockSha, profilesSha256: lockSha,
    budget: { minimumEffectiveMemoryBytes: 1, startupHeadroomBytes: 1, heavyJobHeadroomBytes: 1,
      diskReserveBytes: 1, recoverySamples: 2, processTreeBudgetBytes: 100, sampleIntervalMs: 1000, sampleMaxAgeMs: 3000,
      installTemporaryBytes: 1, dependenciesBytes: 1, backupBytes: 1 }, schema: { minimum: 1, maximum: 1, migrationsSha256: lockSha, files: { '001_fixture.sql': lockSha } } }
  const initial: Installation = { format: 1, release, releaseDigest: digest(release), home, status: 'ready', stage: 'ready', stages: {} }
  await atomicJSON(join(home, 'installation.json'), initial)
  await writeFile(join(home, 'instances/default/instance.json'), 'retained-identity')
  await writeFile(join(home, 'instances/default/business.sqlite3'), 'retained-business')
  const next: Release = { ...release, version: '1.0.1', runtime: { ...release.runtime, version: '1.0.1' } }
  return { root, home, initial, next, raw, lock }
}

test('兼容预检拒绝迁移变化、DSH 会话变化与降级，不借升级覆盖新数据', async () => {
  const f = await fixture()
  try {
    assert.doesNotThrow(() => assertCompatibleUpgrade(f.initial.release, f.next))
    assert.throws(() => assertCompatibleUpgrade(f.initial.release, { ...f.next, schema: { ...f.next.schema, migrationsSha256: 'b'.repeat(64) } }), /迁移/)
    assert.throws(() => assertCompatibleUpgrade(f.initial.release, { ...f.next, dsh: { ...f.next.dsh, version: '0.3.0' } }), /迁移/)
    assert.throws(() => assertCompatibleUpgrade(f.next, f.initial.release), /降级/)
    assert.doesNotThrow(() => assertCompatibleUpgrade(f.initial.release, { ...f.next, schema: { ...f.next.schema,
      migrationsSha256: 'c'.repeat(64), files: { ...f.next.schema.files, '002_append.sql': 'd'.repeat(64) } } }))
  } finally { await rm(f.root, { recursive: true, force: true }) }
})

test('升级在 Profile 故障后保留原绑定并阻止混合启动；恢复验证后才切换，卸载保留身份数据', async () => {
  const f = await fixture()
  let fail = true
  let migrationFails = true
  f.next.schema = { ...f.next.schema, migrationsSha256: 'c'.repeat(64),
    files: { ...f.next.schema.files, '002_append.sql': 'd'.repeat(64) } }
  const commands: string[] = []
  let samples = 0
  const hooks = {
    sample: async () => { samples++; throw new Error('受控安装探针失败') },
    fetcher: (async () => new Response(new Uint8Array(f.raw))) as typeof fetch,
    run: async (_: string, args: string[]) => {
      const command = args[1] ?? args[0]; commands.push(command)
      if (args[0] === 'install') {
        const runtime = installationPaths(f.home, f.next).runtime
        await mkdir(join(runtime, 'sidecar'), { recursive: true })
        await writeFile(join(runtime, 'package.json'), JSON.stringify({ name: '@huohuo/research-agent', version: f.next.version }))
        await writeFile(join(runtime, 'sidecar/requirements.lock'), f.lock)
        await writeFile(join(runtime, 'npm-shrinkwrap.json'), f.lock)
      }
      if (command === 'backup') {
        const journal = await upgradeJournal(f.home)
        await mkdir(journal!.backup, { recursive: true })
        await writeFile(join(journal!.backup, 'fixture-backup'), 'verified-by-separate-backup-test')
      }
      if (command === 'prepare-upgrade' && fail) throw new Error('注入 Profile 故障')
      if (command === 'migrate-upgrade') {
        await writeFile(join(f.home, 'instances/default/business.sqlite3'), 'new-schema-data-retained')
        if (migrationFails) throw new Error('注入迁移已提交但回执中断')
      }
    },
  }
  try {
    await assert.rejects(upgrade(f.home, f.next, hooks), /注入/)
    assert.equal((await readInstallation(f.home))?.releaseDigest, f.initial.releaseDigest)
    assert.equal((await upgradeJournal(f.home))?.stage, 'backed-up')
    await assert.rejects(main(['start', '--home', f.home]), /升级尚未对账/)
    assert.equal(await readFile(join(f.home, 'instances/default/business.sqlite3'), 'utf8'), 'retained-business')
    fail = false
    await assert.rejects(upgrade(f.home, f.next, hooks), /迁移已提交/)
    assert.equal((await readInstallation(f.home))?.releaseDigest, f.initial.releaseDigest)
    assert.equal((await upgradeJournal(f.home))?.stage, 'profiles')
    assert.equal(await readFile(join(f.home, 'instances/default/business.sqlite3'), 'utf8'), 'new-schema-data-retained')
    migrationFails = false
    await upgrade(f.home, f.next, hooks)
    assert.equal((await readInstallation(f.home))?.release.version, '1.0.1')
    assert.equal((await upgradeJournal(f.home))?.stage, 'complete')
    assert.equal(samples, 3) // one advisory sample for each upgrade attempt
    assert.equal(commands.filter(c => c === 'backup').length, 1)
    assert.ok(commands.indexOf('backup') < commands.indexOf('prepare-upgrade'))
    assert.ok(commands.indexOf('prepare-upgrade') < commands.indexOf('verify-upgrade'))
    await uninstall(f.home, hooks)
    assert.equal((await readInstallation(f.home))?.status, 'uninstalled')
    assert.equal(await readFile(join(f.home, 'instances/default/instance.json'), 'utf8'), 'retained-identity')
    assert.equal(await readFile(join(f.home, 'instances/default/business.sqlite3'), 'utf8'), 'new-schema-data-retained')
  } finally { await rm(f.root, { recursive: true, force: true }) }
})

test('一致性备份包含 WAL 已提交数据，重复核验不覆盖损坏备份或回写业务数据', { timeout: 15_000 }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'huohuo-backup-wal-')))
  const source = join(root, 'instance'), target = join(root, 'backup'), python = process.env.HUOHUO_PYTHON ?? 'python3'
  await mkdir(source)
  const writer = spawn(python, ['-u', '-c', `import sqlite3,time,sys\nc=sqlite3.connect(sys.argv[1]);c.execute('PRAGMA journal_mode=WAL');c.execute('CREATE TABLE sample(value)');c.execute('INSERT INTO sample VALUES(42)');c.commit();print('ready',flush=True);time.sleep(30)`, join(source, 'business.sqlite3')], { stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    await once(writer.stdout!, 'data')
    await execute(python, ['-c', backupProgram, source, target, 'request'])
    const manifest = JSON.parse(await readFile(join(target, 'backup-manifest.json'), 'utf8'))
    assert.equal(manifest.files.find((f: any) => f.path === 'business.sqlite3').sqlite, true)
    const { stdout } = await execute(python, ['-c', 'import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute("SELECT value FROM sample").fetchone()[0])', join(target, 'business.sqlite3')])
    assert.equal(stdout.trim(), '42')
    await execute(python, ['-c', backupProgram, source, target, 'request'])
    await writeFile(join(target, 'business.sqlite3'), 'changed-backup')
    await assert.rejects(execute(python, ['-c', backupProgram, source, target, 'request']), /备份校验失败/)
    assert.equal(await readFile(join(target, 'business.sqlite3'), 'utf8'), 'changed-backup')
  } finally { writer.kill('SIGTERM'); await once(writer, 'close'); await rm(root, { recursive: true, force: true }) }
})
