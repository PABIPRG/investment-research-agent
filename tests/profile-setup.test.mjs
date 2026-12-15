import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setupProfile } from '../lib/distribution/profile-setup.js'

const name = '@pab-iprg/huohuo-dsh'
const digest = (value) => createHash('sha256').update(value).digest('hex')
const content = {
  version: '0.1.0-preview.57',
  files: { 'host.js': digest(''), 'cordis.patch.yml': digest('[]') },
  migrations: {},
}
const release = { version: content.version, dsh: '0.2.1-rc.2', id: digest(JSON.stringify(content)) }
const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', name]
const dump = '- id: webserver\n- id: huohuo-dsh-connection\n'
const write = (path, data) => writeFileSync(path, JSON.stringify(data))
const read = (path) => readFileSync(path, 'utf8')
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'huohuo-profile-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const profiles = join(home, 'profiles'),
    target = join(profiles, 'huohuo')
  const calls = []
  function run(args, stage) {
    calls.push(args)
    if (args[0] === '--version') return release.dsh
    assert.notEqual(stage, home)
    const profile = join(stage, 'profiles/huohuo')
    if (args.includes('--from-default-profile')) {
      assert.equal(existsSync(profile), false)
      mkdirSync(profile, { recursive: true })
      writeFileSync(join(profile, 'cordis.patch.yml'), '[]')
      return '- id: webserver'
    }
    if (args[0] === 'plugin') {
      const plugin = join(profile, 'node_modules', name)
      mkdirSync(plugin, { recursive: true })
      write(join(profile, 'package.json'), {
        name: 'dsh-profile-huohuo',
        private: true,
        dependencies: { [name]: release.version },
        dsh: { profile: { bundles } },
      })
      write(join(plugin, 'package.json'), { name, version: release.version })
      write(join(plugin, 'component-release.json'), { format: 1, ...content, id: release.id })
      writeFileSync(join(plugin, 'host.js'), '')
      writeFileSync(join(plugin, 'cordis.patch.yml'), '[]')
      return ''
    }
    return dump
  }
  const setup = (options) => setupProfile({ home, release, run, ...options })
  return { home, target, profiles, run, calls, setup }
}

test('stages the official Web template and exact plugin without copying or updating web', async (t) => {
  const { profiles, target, calls, setup } = fixture(t)
  const web = join(profiles, 'web')
  mkdirSync(join(web, 'huohuo-data'), { recursive: true })
  writeFileSync(join(web, 'cordis.patch.yml'), 'keep private web patch')
  writeFileSync(join(web, 'huohuo-data/old.db'), 'keep old database')
  const result = await setup()
  assert.equal(result.created, true)
  assert.equal(result.legacyWeb, true)
  assert.deepEqual(calls, [
    ['--version'],
    ['huohuo', '--from-default-profile', 'web', '--dump-default-config'],
    [
      'plugin',
      '--profile',
      'huohuo',
      'add',
      '--ignore-scripts',
      '--save-exact',
      name + '@' + release.version,
    ],
    ['huohuo', '--dump-default-config'],
  ])
  assert.equal(read(join(target, 'cordis.patch.yml')), '[]')
  assert.equal(read(join(web, 'cordis.patch.yml')), 'keep private web patch')
  assert.equal(read(join(web, 'huohuo-data/old.db')), 'keep old database')
  assert.equal(existsSync(join(target, 'huohuo-data')), false)
  if (process.platform !== 'win32') assert.equal(statSync(target).mode & 0o777, 0o700)
  assert.deepEqual(readdirSync(profiles).sort(), ['huohuo', 'web'])
})

test('the local candidate is installed from its absolute path without a stale staging lockfile', async (t) => {
  const { home, calls, setup } = fixture(t)
  const tarball = join(home, 'local package.tgz')
  await setup({ tarball })
  assert.deepEqual(calls[2].slice(-2), ['--lockfile=false', tarball])
})

test('reruns do not write, upgrade, downgrade, start or replace an installed profile', async (t) => {
  const { target, calls, setup } = fixture(t)
  assert.equal((await setup()).legacyWeb, false)
  mkdirSync(join(target, 'huohuo-data'))
  writeFileSync(join(target, 'huohuo-data/data.db'), 'keep')
  writeFileSync(join(target, 'cordis.patch.yml'), 'personal')
  for (const version of [release.version, '0.1.0-preview.56', '0.1.0-preview.60']) {
    calls.length = 0
    const result = await setup({ release: { ...release, version } })
    assert.equal(result.created, false)
    assert.equal(result.version, release.version)
    assert.deepEqual(calls, [['--version']])
    assert.equal(read(join(target, 'huohuo-data/data.db')), 'keep')
    assert.equal(read(join(target, 'cordis.patch.yml')), 'personal')
  }
})

test('never claims an unrelated, partial or linked profile', async (t) => {
  const { target, calls, setup } = fixture(t)
  mkdirSync(target, { recursive: true })
  for (const value of [
    '{broken',
    '{}',
    JSON.stringify({ name: 'dsh-profile-huohuo', private: true, dsh: { profile: { bundles } } }),
  ]) {
    writeFileSync(join(target, 'package.json'), value)
    await assert.rejects(() => setup(), /huohuo/)
    assert.equal(read(join(target, 'package.json')), value)
  }
  assert.ok(calls.every((args) => args[0] === '--version'))
  const linked = fixture(t)
  mkdirSync(linked.profiles)
  symlinkSync(target, linked.target, 'junction')
  await assert.rejects(() => linked.setup(), /huohuo/)
  const redirected = fixture(t)
  symlinkSync(linked.profiles, redirected.profiles, 'junction')
  await assert.rejects(() => redirected.setup(), /profiles/)
})

test('incompatible host, failed add or incomplete composition leaves no target and can be retried', async (t) => {
  const { profiles, target, run, setup } = fixture(t)
  await assert.rejects(() => setup({ run: () => '0.2.0' }), /0\.2\.1-rc\.2/)
  for (const failure of ['install', 'web', 'plugin', 'id', 'version', 'bundles', 'tampered']) {
    await assert.rejects(
      () =>
        setup({
          run(args, stage) {
            if (args[0] === 'plugin' && failure === 'install') throw Error('installation failed')
            const output = run(args, stage)
            if (args[0] === 'plugin') {
              const profile = join(stage, 'profiles/huohuo')
              const plugin = join(profile, 'node_modules', name)
              if (failure === 'tampered') writeFileSync(join(plugin, 'host.js'), 'modified')
              if (failure === 'id')
                write(join(plugin, 'component-release.json'), {
                  id: 'wrong',
                  version: release.version,
                })
              if (failure === 'version')
                write(join(plugin, 'package.json'), { name, version: '0.0.1' })
              if (failure === 'bundles')
                write(join(profile, 'package.json'), {
                  dsh: { profile: { bundles: bundles.slice(1) } },
                })
            }
            if (args.length === 2 && failure === 'web') return '- id: huohuo-dsh-connection'
            if (args.length === 2 && failure === 'plugin') return '- id: webserver'
            return output
          },
        }),
      undefined,
      failure,
    )
    assert.equal(existsSync(target), false)
    assert.deepEqual(readdirSync(profiles), [])
  }
  assert.equal((await setup()).created, true)
})

test('a concurrent profile appearing during installation wins even when empty', async (t) => {
  const { target, run, setup } = fixture(t)
  await assert.rejects(
    () =>
      setup({
        run(args, stage) {
          const output = run(args, stage)
          if (args[0] === 'plugin') mkdirSync(target)
          return output
        },
      }),
    /huohuo/,
  )
  assert.deepEqual(readdirSync(target), [])
})
