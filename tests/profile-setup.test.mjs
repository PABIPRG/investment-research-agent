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
import { assertDshHost, supportsDsh } from '../runtime/dsh-compatibility.mjs'
import plugin from '../packages/dsh-plugin/package.json' with { type: 'json' }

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
      write(join(plugin, 'package.json'), {
        name,
        version: release.version,
        engines: { dsh: release.dsh },
      })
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

test('published host range admits supported RCs without changing the exact plugin spec', async (t) => {
  t.mock.property(process.versions, 'node', '24.22.3')
  for (const host of [
    '0.2.1-rc.2',
    '0.2.1-rc.5',
    '0.2.2-rc.1',
    '0.2.2-rc.5',
    '0.3.0-rc.1',
    '0.3.0-rc.4',
  ]) {
    const { setup, run, calls, target } = fixture(t)
    const result = await setup({
      release: { ...release, dsh: plugin.engines.dsh },
      run(args, stage) {
        if (args[0] === '--version') return host + '\n'
        const output = run(args, stage)
        if (args.includes('add'))
          write(join(stage, 'profiles/huohuo/node_modules', name, 'package.json'), {
            name,
            version: release.version,
            engines: plugin.engines,
          })
        return output
      },
    })
    assert.equal(result.created, true, host)
    assert.equal(calls[1].at(-1), name + '@' + release.version)
    assert.ok(existsSync(target))
  }
})

test('DSH admission uses prerelease semver and the intersection of the host and plugin Node requirements', () => {
  const host = (version, node) => assertDshHost(version, plugin.engines.dsh, node)
  assert.equal(host('0.2.1-rc.2', '24.8.0'), '0.2.1-rc.2')
  assert.equal(host('0.2.2-rc.1', '24.9.0'), '0.2.2-rc.1')
  assert.equal(host('0.3.0-rc.4', '26.13.1'), '0.3.0-rc.4')
  assert.throws(() => host('0.2.2-rc.5', '24.8.9'), /24\.9/)
  for (const version of ['24.22.2', '25.0.0', '26.13.0', '27.0.0', '24.22.3-rc.1'])
    assert.throws(() => host('0.3.0-rc.4', version), /Node.js/)
  assert.equal(supportsDsh('0.2.2-rc.3', '>=0.2.1-rc.2 <0.3.0-0'), true)
  for (const range of [null, {}, '', '   ', 'invalid', '0.2.1-rc.2'])
    assert.equal(supportsDsh('0.3.0-rc.4', range), false)
})

test('unsupported hosts and malformed version output stop before creating profiles', async (t) => {
  for (const host of [
    '0.2.1-rc.1',
    '0.2.2-alpha.3',
    '0.2.3-alpha.4',
    '0.3.0-alpha.1',
    '0.3.0-rc.5',
    '0.3.0',
    '0.4.0-rc.1',
    '',
    '0.3.0-rc.4\nprivate-output',
    'unknown',
  ]) {
    const { setup, profiles } = fixture(t)
    await assert.rejects(
      setup({
        release: { ...release, dsh: plugin.engines.dsh },
        run(args) {
          assert.deepEqual(args, ['--version'])
          return host
        },
      }),
      (error) => /DSH/.test(error.message) && !error.message.includes('private-output'),
    )
    assert.equal(existsSync(profiles), false, host)
  }
})

test('an installed plugin incompatible with the current DSH needs an explicit update, never a host replacement', async (t) => {
  t.mock.property(process.versions, 'node', '24.22.3')
  const { setup, target, calls } = fixture(t)
  await setup()
  const path = join(target, 'node_modules', name, 'package.json')
  const before = read(path)
  calls.length = 0
  await assert.rejects(
    setup({
      release: { ...release, version: '0.1.0-preview.58', dsh: plugin.engines.dsh },
      run(args) {
        calls.push(args)
        return '0.3.0-rc.4'
      },
    }),
    /已安装.*0\.1\.0-preview\.57.*0\.3\.0-rc\.4.*dsh plugin --profile huohuo add/s,
  )
  assert.deepEqual(calls, [['--version']])
  // A local build must never redirect to another npm release or suggest downgrading.
  for (const version of ['0.1.0-preview.56', '0.1.0-preview.58']) {
    await assert.rejects(
      setup({
        release: { ...release, version, dsh: plugin.engines.dsh },
        tarball: '/tmp/this package.tgz',
        run(args) {
          assert.deepEqual(args, ['--version'])
          return '0.3.0-rc.4'
        },
      }),
      (error) => {
        assert.doesNotMatch(error.message, /@latest|<本次|\/tmp\//)
        if (version.endsWith('58')) assert.match(error.message, /dsh plugin .*"\$pkg"/)
        else assert.doesNotMatch(error.message, /plugin .* add/)
        return true
      },
    )
  }
  assert.equal(read(path), before)
})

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
  for (const failure of [
    'install',
    'web',
    'plugin',
    'id',
    'version',
    'host',
    'bundles',
    'tampered',
  ]) {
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
              if (failure === 'host')
                write(join(plugin, 'package.json'), {
                  name,
                  version: release.version,
                  engines: { dsh: '0.3.0-rc.4' },
                })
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
