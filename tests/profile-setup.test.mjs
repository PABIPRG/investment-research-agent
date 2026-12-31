import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setupProfile } from '../lib/distribution/profile-setup.js'
import { dshWarnings, supportsDsh } from '../runtime/dsh-compatibility.mjs'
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

test('setup accepts older, stable and prerelease hosts without changing the exact plugin spec', async (t) => {
  t.mock.property(process.versions, 'node', '24.22.3')
  for (const host of [
    '0.1.7-rc.2',
    '0.2.1-rc.1',
    '0.2.1-rc.2',
    '0.2.1-rc.5',
    '0.2.2-alpha.3',
    '0.2.2-rc.1',
    '0.2.2-rc.5',
    '0.2.3-alpha.4',
    '0.3.0-alpha.1',
    '0.3.0-rc.1',
    '0.3.0-rc.4',
    '0.3.0-rc.5',
    '0.3.0',
    '0.4.0-alpha.1',
    '1.0.0',
    '9.0.0-next.1',
  ]) {
    const { setup, run, calls, target } = fixture(t)
    const messages = []
    const result = await setup({
      release: { ...release, dsh: plugin.engines.dsh },
      report: (message) => messages.push(message),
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
    if (host === '9.0.0-next.1') {
      assert.equal(messages.length, 1)
      assert.match(messages[0], /9\.0\.0-next\.1.*未验证/)
    }
    if (['0.1.7-rc.2', '0.2.1-rc.1', '0.3.0-rc.4', '0.3.0-rc.5', '0.4.0-alpha.1'].includes(host))
      assert.deepEqual(messages, [])
  }
})

test('DSH and Node declarations provide advisories only, including unknown future versions', () => {
  const warnings = (version, node, required) =>
    dshWarnings(version, plugin.engines.dsh, node, required).join(' ')
  assert.equal(warnings('0.2.1-rc.2', '24.8.0'), '')
  assert.equal(warnings('0.2.2-rc.1', '24.9.0'), '')
  assert.equal(warnings('0.3.0-rc.4', '26.13.1'), '')
  assert.match(warnings('0.2.2-rc.5', '24.8.9'), /24\.9/)
  for (const node of ['24.22.2', '25.0.0', '26.13.0', '27.0.0', '24.22.3-rc.1'])
    assert.match(warnings('0.3.0-rc.4', node), /Node.js/)
  assert.match(warnings('9.0.0-beta.1', '24.23.0', '>=26.13.1'), /Node\.js.*26\.13\.1/)
  assert.doesNotMatch(warnings('0.3.0-rc.6', '24.8.1'), /Node\.js/)
  assert.equal(warnings('0.3.0-rc.5', '24.8.1', '^24.8.0'), '')
  assert.match(warnings('0.3.0-rc.5', '24.8.1'), /24\.22\.3/)
  const invalid = warnings('9.0.0-beta.1', '24.23.0', 'invalid\nprivate-output')
  assert.match(invalid, /Node\.js/)
  assert.doesNotMatch(invalid, /private-output/)
  assert.equal(supportsDsh('0.2.2-rc.3', '>=0.2.1-rc.2 <0.3.0-0'), true)
  for (const range of [null, {}, '', '   ', 'invalid', '0.2.1-rc.2']) {
    assert.equal(supportsDsh('0.3.0-rc.4', range), false)
    assert.match(dshWarnings('0.3.0-rc.4', range).join(' '), /DSH/)
  }
})

test('unavailable or malformed version output never blocks real setup, even on a newer Node', async (t) => {
  t.mock.property(process.versions, 'node', '27.0.0')
  for (const host of ['', '0.3.0-rc.4\nprivate-output', 'unknown', '*', null, '0.2.0']) {
    const { setup, run, target } = fixture(t)
    const messages = []
    const result = await setup({
      report: (message) => messages.push(message),
      run(args, stage) {
        if (args[0] !== '--version') return run(args, stage)
        if (host === null) throw Error('private-output')
        return host
      },
    })
    assert.equal(result.created, true)
    assert.ok(existsSync(target))
    assert.match(messages.join(' '), /DSH/)
    assert.match(messages.join(' '), /Node\.js/)
    assert.doesNotMatch(messages.join(' '), /private-output/)
  }
})

test(
  'the actual DSH executable can declare a higher Node requirement without blocking setup',
  {
    skip: process.platform === 'win32',
  },
  async (t) => {
    const { home, setup } = fixture(t)
    await setup()
    const cli = join(home, 'cli')
    mkdirSync(join(cli, 'lib'), { recursive: true })
    writeFileSync(join(cli, 'lib/bin.js'), '#!/usr/bin/env node\nconsole.log("9.0.0-beta.1")\n', {
      mode: 0o755,
    })
    write(join(cli, 'package.json'), {
      name: '@deepseek-ai/dsh',
      version: '9.0.0-beta.1',
      bin: { dsh: 'lib/bin.js' },
      engines: { node: '>=99' },
    })
    symlinkSync(join(cli, 'lib/bin.js'), join(cli, 'dsh'))
    const before = process.env.PATH
    t.after(() => {
      process.env.PATH = before
    })
    process.env.PATH = cli + ':' + before
    const messages = []
    const result = await setupProfile({
      home,
      release,
      report: (message) => messages.push(message),
    })
    assert.equal(result.created, false)
    assert.match(messages.join(' '), /Node\.js.*99/)
  },
)

test('an older installed plugin triggers a warning and an explicit upgrade hint, without changing the host', async (t) => {
  const { setup, target } = fixture(t)
  await setup()
  const path = join(target, 'node_modules', name, 'package.json')
  const before = read(path)
  for (const [version, tarball] of [
    ['0.1.0-preview.58', undefined],
    ['0.1.0-preview.56', '/tmp/this package.tgz'],
    ['0.1.0-preview.58', '/tmp/this package.tgz'],
  ]) {
    const messages = []
    const result = await setup({
      release: { ...release, version, dsh: plugin.engines.dsh },
      tarball,
      report: (message) => messages.push(message),
      run(args) {
        assert.deepEqual(args, ['--version'])
        return '0.3.0-rc.4'
      },
    })
    assert.equal(result.created, false)
    assert.match(messages.join(' '), /已安装.*0\.1\.0-preview\.57.*0\.3\.0-rc\.4/)
    if (version.endsWith('56')) assert.equal(result.update, undefined)
    else
      assert.match(
        result.update,
        tarball ? /npx "file:\$pkg" update --tarball "\$pkg"/ : /npx .*@0\.1\.0-preview\.58 update/,
      )
    assert.doesNotMatch(result.update ?? '', /@latest|<本次|\/tmp\//)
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

test('failed add or incomplete composition leaves no target and can be retried', async (t) => {
  const { profiles, target, run, setup } = fixture(t)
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

function installFixture(t) {
  const f = fixture(t)
  const directory = join(f.home, 'candidate')
  const root = join(f.target, 'huohuo-data')
  const path = join(f.target, 'node_modules', name)
  const steps = []
  function candidate(version) {
    mkdirSync(directory, { recursive: true })
    const next = { ...content, version }
    const id = digest(JSON.stringify(next))
    write(join(directory, 'package.json'), { name, version, engines: { dsh: '*' } })
    write(join(directory, 'component-release.json'), { format: 1, ...next, id })
    writeFileSync(join(directory, 'host.js'), '')
    writeFileSync(join(directory, 'cordis.patch.yml'), '[]')
    return { version, id, dsh: '*' }
  }
  const current = () => JSON.parse(read(join(path, 'package.json'))).version
  const run = (args, home) => {
    if (home !== f.home || args[0] === '--version') return f.run(args, home)
    if (args[0] === 'plugin') {
      steps.push('switch')
      assert.ok(existsSync(join(root, 'runtime-owner.lock')))
      const installed = JSON.parse(read(join(directory, 'package.json')))
      assert.deepEqual(args, [
        'plugin',
        '--profile',
        'huohuo',
        'add',
        '--ignore-scripts',
        '--save-exact',
        name + '@' + installed.version,
      ])
      for (const file of readdirSync(directory))
        writeFileSync(join(path, file), read(join(directory, file)))
    }
    return dump
  }
  const prepare = async ({ root: data, packageDirectory }) => {
    assert.equal(data, join(realpathSync(f.target), 'huohuo-data'))
    assert.ok(existsSync(join(root, 'runtime-owner.lock')))
    assert.ok(existsSync(join(f.target, '.huohuo-launch.lock')))
    assert.equal(packageDirectory, directory)
    steps.push('prepare')
  }
  const controller = new AbortController()
  const install = async (operation, opts = {}) => {
    const { installProfile } = await import('../lib/distribution/profile-install.js')
    return installProfile({
      operation,
      home: f.home,
      packageDirectory: directory,
      signal: controller.signal,
      run,
      prepare,
      report: () => {},
      ...opts,
    })
  }
  candidate(release.version)
  return {
    ...f,
    root,
    directory,
    path,
    steps,
    candidate,
    current,
    install,
    controller,
    prepare,
    run,
  }
}

test('setup prepares the final path without running a service and can retry interrupted preparation', async (t) => {
  const f = installFixture(t)
  await assert.rejects(
    f.install('setup', {
      prepare: async () => {
        throw Error('网络中断')
      },
    }),
    /网络中断/,
  )
  assert.equal(f.current(), release.version)
  await f.install('setup')
  assert.deepEqual(f.steps, ['prepare'])
  for (const file of [
    'active-release.json',
    'instance.json',
    'business.sqlite3',
    'runtime-owner.lock',
  ])
    assert.equal(existsSync(join(f.root, file)), false)
  write(join(f.root, 'active-release.json'), { release: content })
  await f.install('setup')
  f.candidate('0.1.0-preview.58')
  await f.install('setup')
  assert.deepEqual(f.steps, ['prepare'])
  assert.equal(f.current(), release.version)
})

test('update prepares the pinned target before DSH changes the live profile, and does not activate it', async (t) => {
  const f = installFixture(t)
  await f.setup()
  mkdirSync(f.root)
  const active = join(f.root, 'active-release.json')
  write(active, { release: content, environment: 'old' })
  const old = read(active)
  writeFileSync(join(f.root, 'business.sqlite3'), 'untouched')
  const next = f.candidate('0.1.0-preview.58')
  await f.install('update', {
    prepare: async (args) => {
      assert.equal(f.current(), release.version)
      await f.prepare(args)
    },
  })
  assert.deepEqual(f.steps, ['prepare', 'switch'])
  assert.equal(f.current(), next.version)
  assert.equal(read(active), old)
  assert.equal(read(join(f.root, 'business.sqlite3')), 'untouched')
  await f.install('update')
  assert.deepEqual(f.steps, ['prepare', 'switch', 'prepare'])
  assert.equal(existsSync(join(f.target, '.huohuo-launch.lock')), false)
})

test('preparation failure, cancellation, incompatible migration or concurrent replacement cannot switch the plugin', async (t) => {
  for (const reason of ['offline', 'cancel', 'incompatible', 'replaced', 'changed-target']) {
    const f = installFixture(t)
    await f.setup()
    mkdirSync(f.root)
    f.candidate('0.1.0-preview.58')
    const active = join(f.root, 'active-release.json')
    write(active, {
      release: { ...content, migrations: reason === 'incompatible' ? { old: 'old' } : {} },
    })
    const old = read(active)
    await assert.rejects(
      f.install('update', {
        prepare: async (args) => {
          await f.prepare(args)
          if (reason === 'offline') throw Error('网络中断')
          if (reason === 'cancel') f.controller.abort()
          if (reason === 'replaced') writeFileSync(join(f.path, 'host.js'), 'other writer')
          if (reason === 'changed-target') writeFileSync(join(f.directory, 'host.js'), 'changed')
        },
      }),
      undefined,
      reason,
    )
    assert.deepEqual(f.steps, reason === 'incompatible' ? [] : ['prepare'])
    assert.equal(f.current(), release.version)
    assert.equal(read(active), old)
    assert.equal(existsSync(join(f.root, 'runtime-owner.lock')), false)
    assert.equal(existsSync(join(f.target, '.huohuo-launch.lock')), false)
  }
})

test('update refuses missing, redirected, busy, migrating, downgraded and mismatched local installs', async (t) => {
  for (const reason of [
    'missing',
    'link',
    'busy',
    'launching',
    'migration',
    'downgrade',
    'tarball',
    'same-version',
  ]) {
    const f = installFixture(t)
    if (reason !== 'missing') await f.setup()
    f.candidate(reason === 'downgrade' ? '0.1.0-preview.56' : '0.1.0-preview.58')
    if (reason === 'link') symlinkSync(f.directory, f.root, 'junction')
    if (reason === 'busy') {
      mkdirSync(f.root)
      write(join(f.root, 'runtime-owner.lock'), {})
    }
    if (reason === 'launching') write(join(f.target, '.huohuo-launch.lock'), {})
    if (reason === 'migration') write(join(f.profiles, '.huohuo-migration.json'), {})
    if (reason === 'tarball') writeFileSync(join(f.home, 'wrong.tgz'), 'unrelated package')
    if (reason === 'same-version') {
      f.candidate(release.version)
      const other = { ...content, migrations: { rewritten: 'bad' } }
      write(join(f.directory, 'component-release.json'), {
        format: 1,
        ...other,
        id: digest(JSON.stringify(other)),
      })
    }
    await assert.rejects(
      f.install('update', reason === 'tarball' ? { tarball: join(f.home, 'wrong.tgz') } : {}),
      undefined,
      reason,
    )
    assert.deepEqual(f.steps, [], reason)
    if (reason === 'missing') assert.equal(existsSync(f.target), false)
    else assert.equal(f.current(), release.version)
  }
})

test('a failed DSH switch or a mismatching installed version is never reported as a successful update', async (t) => {
  for (const failed of [false, true]) {
    const f = installFixture(t)
    await f.setup()
    f.candidate('0.1.0-preview.58')
    await assert.rejects(
      f.install('update', {
        run: (args, home) => {
          if (args[0] !== 'plugin') return f.run(args, home)
          if (failed) throw Error('DSH add error')
          return ''
        },
      }),
      /DSH|核对/,
    )
    assert.deepEqual(f.steps, ['prepare'])
    assert.equal(existsSync(join(f.root, 'runtime-owner.lock')), false)
  }
})

test('a local archive changed after validation cannot replace the live plugin', async (t) => {
  const f = installFixture(t)
  await f.setup()
  f.candidate('0.1.0-preview.58')
  const tarball = join(f.home, 'candidate.tgz')
  writeFileSync(tarball, 'original')
  const run = (args, home) => {
    const result = f.run(args, home)
    if (home !== f.home && args[0] === 'plugin') {
      const plugin = join(home, 'profiles/huohuo/node_modules', name)
      for (const file of readdirSync(f.directory))
        writeFileSync(join(plugin, file), read(join(f.directory, file)))
    }
    return result
  }
  await assert.rejects(
    f.install('update', {
      tarball,
      run,
      prepare: async (args) => {
        await f.prepare(args)
        writeFileSync(tarball, 'different')
      },
    }),
    /发生变化/,
  )
  assert.deepEqual(f.steps, ['prepare'])
  assert.equal(f.current(), release.version)
})
