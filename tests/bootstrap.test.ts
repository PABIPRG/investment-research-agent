import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evaluateResources, diskBudgets, darwinAvailableMemory, linuxAvailableMemory, sampleResources, type ResourcePolicy, type ResourceSample } from '../distribution/bootstrap/resources.js'
import { validateRelease } from '../distribution/bootstrap/release.js'
import { selectRelease } from '../distribution/bootstrap/catalog.js'
import { withLock, atomicJSON, acquireLock } from '../distribution/bootstrap/state.js'
import { downloadArtifact, extractArchive } from '../distribution/bootstrap/artifact.js'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { startControl, control } from '../distribution/bootstrap/control.js'
import { type InstallPlan, digest, install, installationPaths, readInstallation, osReleaseAtLeast } from '../distribution/bootstrap/install.js'
import type { Release } from '../distribution/bootstrap/release.js'
import { release as osRelease } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { installUI } from '../distribution/bootstrap/install-ui.js'

function tar(entries: { name: string; value?: string; type?: string; link?: string }[]) {
  const pieces: Buffer[] = []
  for (const e of entries) {
    const header = Buffer.alloc(512), data = Buffer.from(e.value ?? '')
    header.write(e.name, 0, 100); header.write('0000700\0', 100); header.write(data.length.toString(8).padStart(11, '0') + '\0', 124)
    header.fill(32, 148, 156); header.write(e.type ?? '0', 156); header.write(e.link ?? '', 157, 100)
    header.write(header.reduce((a,b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148)
    pieces.push(header, data, Buffer.alloc((512 - data.length % 512) % 512))
  }
  return gzipSync(Buffer.concat([...pieces, Buffer.alloc(1024)]))
}

const policy: ResourcePolicy = { minimumEffectiveMemoryBytes: 100, startupHeadroomBytes: 200,
  heavyJobHeadroomBytes: 400, diskReserveBytes: 50, recoverySamples: 3,
  processTreeBudgetBytes: 1000, sampleIntervalMs: 1000, sampleMaxAgeMs: 3000 }
const sample: ResourceSample = { effectiveMemoryBytes: 1000, availableMemoryBytes: 500,
  pressure: 'normal', sampledAt: new Date().toISOString(), adapter: 'fixture', disks: [{ device: 'a', availableBytes: 1000, paths: ['/a'] }] }

test('macOS 正常压力计入文件缓存，不重复累计或把匿名/压缩内存当余量', () => {
  const vm = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free: 20000.
Pages purgeable: 30000.
Pages speculative: 1000.
File-backed pages: 300000.
Pages inactive: 900000.
Pages occupied by compressor: 600000.
`
  const total = 32 * 2 ** 30, free = 20000 * 16384
  const available = darwinAvailableMemory(free, 'normal', vm)
  assert.equal(available, (20000 + 300000 - 1000) * 16384)
  assert.equal(evaluateResources({ ...sample, effectiveMemoryBytes: total, availableMemoryBytes: available },
    { ...policy, startupHeadroomBytes: 2 ** 30 }, []).status, 'pass')
  for (const pressure of ['high', 'critical', 'unknown'] as const) {
    assert.equal(darwinAvailableMemory(free, pressure, vm), free)
    assert.notEqual(evaluateResources({ ...sample, pressure }, policy, []).status, 'pass')
  }
  assert.equal(darwinAvailableMemory(free, 'normal', vm, true), free)
  assert.equal(darwinAvailableMemory(null, 'normal', vm), null)
  assert.equal(darwinAvailableMemory(free, 'normal', vm.replace('300000.', '-1.')), free)
  assert.equal(darwinAvailableMemory(free, 'normal', ''), free)
  const scarce = vm.replace('300000.', '0.').replace('30000.', '0.')
  assert.equal(darwinAvailableMemory(free, 'normal', scarce), free)
  assert.equal(evaluateResources({ ...sample, availableMemoryBytes: free },
    { ...policy, startupHeadroomBytes: 2 ** 30 }, []).status, 'blocked')
  assert.equal(darwinAvailableMemory(free, 'normal', vm.replace('16384', '99999999999999999')), free)
  assert.equal(darwinAvailableMemory(0, 'normal', vm), null)
})

test('Linux 内核发行后缀不误判版本；低版本和无效版本仍拒绝', () => {
  for (const kernel of ['6.8.0-147-generic', '6.8.0-1020-aws', '6.8.0-azure', '6.8.0']) {
    assert.equal(osReleaseAtLeast(kernel, '6.8.0-147-generic', 'linux'), true)
  }
  assert.equal(osReleaseAtLeast('6.9.0-custom.1', '6.8.0', 'linux'), true)
  assert.equal(osReleaseAtLeast('6.7.12-999-generic', '6.8.0', 'linux'), false)
  assert.equal(osReleaseAtLeast('6.8.0', '6.8.1', 'linux'), false)
  for (const invalid of ['', '6..8', '6.8.0-', '6.8.0 unknown', 'unknown', '6.8.NaN']) {
    assert.equal(osReleaseAtLeast(invalid, '6.8.0', 'linux'), false)
    assert.equal(osReleaseAtLeast('6.8.0', invalid, 'linux'), false)
  }
  assert.equal(osReleaseAtLeast('25.6.0', '25.5.0', 'darwin'), true)
  assert.equal(osReleaseAtLeast('25.6.0-custom', '25.5.0', 'darwin'), false)
})

test('Linux 主机余量不能覆盖进程/cgroup 余量或掩盖未知探针', () => {
  assert.equal(linuxAvailableMemory(1024, 'MemAvailable: 4096 kB'), 1024)
  assert.equal(linuxAvailableMemory(8192, 'MemAvailable: 4 kB'), 4096)
  assert.equal(linuxAvailableMemory(1024, 'MemAvailable: 0 kB'), 0)
  for (const value of [null, 0, NaN, Infinity, -1]) {
    assert.equal(linuxAvailableMemory(value, 'MemAvailable: 4096 kB'), null)
  }
  assert.equal(linuxAvailableMemory(1024, ''), 1024)
})

test('Linux 真实采样不依赖 cgroup 根目录的 memory.current', {
  skip: process.platform !== 'linux' || !(process.availableMemory() > 0),
}, async () => {
  const measured = await sampleResources([tmpdir()])
  assert.notEqual(measured.availableMemoryBytes, null)
  assert.ok(measured.availableMemoryBytes! >= 0)
  assert.equal('effectiveMemoryBytes' in measured, false)
})

test('安装资源建议只看可用余量，区分采样未知、压力偏高与余量不足', () => {
  const gib = 2 ** 30
  const legacy = { ...policy, minimumEffectiveMemoryBytes: 32 * gib, startupHeadroomBytes: 128 * 2 ** 20, heavyJobHeadroomBytes: gib }
  for (const capacity of [8 * gib, 16 * gib, 64 * gib, null]) {
    assert.equal(evaluateResources({ ...sample, effectiveMemoryBytes: capacity, availableMemoryBytes: 2 * gib }, legacy, []).status, 'pass')
    const warning = evaluateResources({ ...sample, effectiveMemoryBytes: capacity, availableMemoryBytes: 64 * 2 ** 20 }, legacy, [])
    assert.equal(warning.status, 'blocked')
    assert.match(warning.reasons.join(), /当前可用内存.*64 MiB.*建议预留/)
  }
  assert.equal(evaluateResources({ ...sample, availableMemoryBytes: null }, legacy, []).status, 'unknown')
  for (const pressure of ['high', 'unknown'] as const) {
    assert.equal(evaluateResources({ ...sample, pressure, availableMemoryBytes: gib }, legacy, []).status, 'limited')
  }
  assert.equal(evaluateResources({ ...sample, pressure: 'critical' }, legacy, []).status, 'blocked')
})

test('安装确认展示余量和建议，资源不足时可继续', async t => {
  let output = ''
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => { output += String(chunk); return true })
  const resources = evaluateResources({ ...sample, effectiveMemoryBytes: 16 * 2 ** 30, availableMemoryBytes: 2 * 2 ** 30 },
    { ...policy, startupHeadroomBytes: 3 * 2 ** 30, minimumEffectiveMemoryBytes: 32 * 2 ** 30 }, [])
  assert.equal(await installUI(true).confirm!({ home: '/fixture', resources, downloads: [], bundled: 0, cached: 0 }), true)
  assert.match(output, /可用 2 GiB/)
  assert.match(output, /安装建议预留/)
  assert.match(output, /可以继续安装/)
  assert.doesNotMatch(output, /总量|最低容量/)
})

test('按实际文件系统合并新增峰值，每卷单独判断；缺卷探针给出未知提示', () => {
  const costs = [{ path: '/a/cache', bytes: 400 }, { path: '/a/releases', bytes: 600 }]
  assert.equal(diskBudgets(sample, costs, policy.diskReserveBytes)[0].requiredBytes, 1050)
  assert.equal(evaluateResources(sample, policy, costs).status, 'blocked')
  assert.equal(evaluateResources(sample, policy, [{ path: '/b/data', bytes: 1 }]).status, 'unknown')
  assert.equal(evaluateResources({ ...sample, disks: [...sample.disks, { device: 'b', availableBytes: 10, paths: ['/b'] }] },
    policy, [{ path: '/a', bytes: 1 }, { path: '/b', bytes: 1 }]).status, 'blocked')
})

test('发行清单拒绝浮动版本、未测预算、不安全下载和不兼容格式', () => {
  for (const value of [{}, { format: 2 }, { format: 1, version: 'latest' }]) assert.throws(() => validateRelease(value))
})

test('原子状态与独占锁；不删除未知遗留锁，不因 PID/超时接管', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-bootstrap-'))
  const lock = join(root, 'install.lock')
  try {
    await withLock(lock, async () => {
      await assert.rejects(withLock(lock, async () => {}), /锁/)
      await atomicJSON(join(root, 'state.json'), { version: '1.2.3' })
    })
    assert.deepEqual(JSON.parse(await readFile(join(root, 'state.json'), 'utf8')), { version: '1.2.3' })
    await writeFile(lock, JSON.stringify({ pid: 99999999, token: 'unknown' }))
    await assert.rejects(withLock(lock, async () => {}), /锁/)
    assert.equal(JSON.parse(await readFile(lock, 'utf8')).token, 'unknown')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('仅回收已核验死亡的受管锁；存活或身份未知的锁保持不动', { timeout: 10_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-stale-lock-'))
  const path = join(root, 'install.lock')
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import {withLock} from ${JSON.stringify(new URL('../distribution/bootstrap/state.js', import.meta.url).href)};await withLock(process.argv[1],async()=>{setInterval(()=>{},1000);console.log('held');await new Promise(()=>{})})`, path],
    { stdio: ['ignore', 'pipe', 'pipe'] })
  // Keep the child alive while its async lock scope is held.
  try {
    const started = await once(child.stdout!, 'data')
    assert.match(String(started[0]), /held/)
    await assert.rejects(withLock(path, async () => {}), /锁/)
    child.kill('SIGKILL'); await once(child, 'close')
    let entered = false
    await withLock(path, async () => { entered = true })
    assert.equal(entered, true)
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await rm(root, { recursive: true, force: true }) }
})

test('下载失败不提交产物；校验缓存后无需联网；改变内容不能拼接恢复', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-download-'))
  try {
    const path = join(root, 'runtime.tgz'), data = Buffer.from('verified-archive')
    const artifact = { url: 'https://example.invalid/runtime.tgz', downloadBytes: data.length, expandedBytes: 100,
      sha256: createHash('sha256').update(data).digest('hex') }
    await assert.rejects(downloadArtifact(artifact, path, (async () => new Response('bad')) as typeof fetch), /摘要/)
    await assert.rejects(readFile(path), { code: 'ENOENT' })
    const mirror = 'https://mirror.invalid/runtime.tgz'
    const events: string[] = []
    await downloadArtifact({ ...artifact, mirrors: [mirror] }, path, async (url, options) =>
      options?.method === 'HEAD' ? new Response(null, { status: 405 })
        : url === artifact.url ? new Response(null, { status: 503 }) : new Response(data), event => {
      events.push(event.status)
      if (event.status === 'receiving') assert.equal(event.bytes, data.length)
    })
    assert.deepEqual(events, ['probing', 'start', 'retry', 'start', 'receiving', 'verified'])
    await downloadArtifact({ ...artifact, mirrors: [mirror] }, join(root, 'probe-selected.tgz'), async (url, options) => {
      if (options?.method === 'HEAD') return new Response(null, { status: url === mirror ? 200 : 503 })
      assert.equal(url, mirror)
      return new Response(data)
    })
    await downloadArtifact(artifact, path, (async () => { throw new Error('不应联网') }) as unknown as typeof fetch)
    await writeFile(path, 'modified')
    await assert.rejects(downloadArtifact(artifact, path), /摘要/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('流式解包保留内部解释器链接；拒绝路径穿越、链接越界与解压膨胀', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-archive-'))
  try {
    const path = join(root, 'a.tgz')
    await writeFile(path, tar([{ name: 'python/bin/python3', value: 'binary' }, { name: 'python/bin/python', type: '2', link: 'python3' }]))
    await extractArchive(path, join(root, 'valid'), 100)
    assert.equal(await readFile(join(root, 'valid/python/bin/python'), 'utf8'), 'binary')
    for (const [index, entries] of [
      [{ name: '../outside', value: 'bad' }],
      [{ name: 'link', type: '2', link: '../outside' }],
      [{ name: 'big', value: 'b'.repeat(101) }],
      [{ name: 'link', type: '2', link: 'missing' }],
    ].entries()) {
      await writeFile(path, tar(entries))
      await assert.rejects(extractArchive(path, join(root, String(index)), 100), /越界|预算|缺失/)
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('系统重启后可以恢复带旧启动标识的锁，即使 PID 已经被复用', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'huohuo-reboot-lock-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'run.lock')
  const release = await acquireLock(path)
  const lock = JSON.parse(await readFile(path, 'utf8'))
  if (!lock.boot) { await release(); t.skip('当前系统无法读取启动标识'); return }
  lock.boot = process.platform === 'win32' ? '133904000000000000' : '00000000-0000-4000-8000-000000000001'
  await writeFile(path, JSON.stringify(lock))
  const replacement = await acquireLock(path)
  try {
    await release()
    assert.notEqual(JSON.parse(await readFile(path, 'utf8')).token, lock.token)
  } finally { await replacement() }
})

test('已有实例控制由原进程执行，只认证本机控制口；关闭后清理私密记录', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-control-'))
  let closed: (() => Promise<void>) | undefined
  let releaseLock: (() => Promise<void>) | undefined
  try {
    await mkdir(join(root, 'state'))
    releaseLock = await acquireLock(join(root, 'state/default-run.lock'))
    let opens = 0, stops = 0
    closed = await startControl(root, 'release-a', { open: async () => { opens++ }, stop: () => { stops++ } })
    await assert.rejects(control(root, 'release-b', 'stop'), /绑定/)
    assert.equal(stops, 0)
    assert.equal(await control(root, 'release-a', 'open'), true)
    assert.equal(opens, 1)
    assert.equal(await control(root, 'release-a', 'stop'), true)
    assert.equal(stops, 1)
    const path = join(root, 'state/default-control.json')
    const original = await readFile(path, 'utf8')
    await writeFile(path, JSON.stringify({ ...JSON.parse(original), runOwner: '00000000-0000-4000-8000-000000000001' }))
    assert.equal(await control(root, 'release-a', 'status'), false)
    assert.equal(await control(root, 'release-a', 'stop'), false)
    assert.equal(stops, 1)
    await writeFile(path, original)
    await closed(); closed = undefined
    assert.equal(await control(root, 'release-a', 'open'), false)
  } finally { await closed?.(); await releaseLock?.(); await rm(root, { recursive: true, force: true }) }
})

test('npm bin 符号链接实际执行轻量入口，不会静默跳过 main', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-bin-link-'))
  try {
    const bin = join(root, 'huohuo')
    await symlink(new URL('../distribution/bootstrap/entry.js', import.meta.url), bin)
    const child = spawn(process.execPath, [bin, 'doctor', '--home', join(root, 'not-installed')], { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''; child.stdout.on('data', data => { output += data })
    const [code] = await once(child, 'close')
    assert.equal(code, 0); assert.equal(JSON.parse(output).status, 'unknown')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('安装阶段故障后沿用原精确发行；最新入口不会改变中断目标或用户文件', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'huohuo-install-transaction-')))
  try {
    const data = tar([{ name: 'python/bin/python3', value: 'controlled-python' }, { name: 'requirements.txt', value: 'fixture' }])
    const sha = createHash('sha256').update(data).digest('hex'), lock = Buffer.from('locked-fixture')
    const lockSha = createHash('sha256').update(lock).digest('hex')
    const release: Release = { format: 1, bootstrapFormat: 1, version: '1.2.3', nodeMajor: 24, npmMajor: 11,
      platform: { os: process.platform, arch: process.arch, minimumOsRelease: osRelease() },
      runtime: { name: '@huohuo/research-agent', version: '1.2.3', url: 'https://fixture.invalid/runtime',
        sha256: sha, integrity: `sha512-${createHash('sha512').update(data).digest('base64')}`, downloadBytes: data.length, expandedBytes: 5000 },
      python: { url: 'https://fixture.invalid/python', sha256: sha, downloadBytes: data.length, expandedBytes: 5000,
        executable: 'python/bin/python3', build: 'fixture-only', license: 'fixture-only' },
      pythonDependencies: { url: 'https://fixture.invalid/wheels', sha256: sha, downloadBytes: data.length, expandedBytes: 5000 },
      dsh: { version: '0.2.1-rc.2', assemblySha256: lockSha }, requirementsSha256: lockSha, profilesSha256: lockSha,
      budget: { ...policy, installTemporaryBytes: 100, dependenciesBytes: 100, backupBytes: 100 }, schema: { minimum: 1, maximum: 1, migrationsSha256: lockSha, files: { '001_fixture.sql': lockSha } } }
    validateRelease(release)
    const other: Release = structuredClone(release)
    other.platform = { os: process.platform === 'darwin' ? 'linux' : 'darwin', arch: 'arm64', minimumOsRelease: '1.0.0',
      ...(process.platform === 'darwin' ? { libc: 'glibc' as const } : {}) }
    other.runtime.url = 'https://fixture.invalid/other-platform'
    if (release.platform.os === 'linux') release.platform.libc = 'glibc'
    const selected = selectRelease({ kind: 'huohuo-release-catalog', format: 1, version: release.version, releases: [other, release] })
    let confirmed = false
    await assert.rejects(install(root, release, {
      sample: async () => ({ ...sample, disks: [{ device: 'fixture', availableBytes: 1_000_000, paths: [root] }] }),
      confirm: async plan => { confirmed = true; assert.equal(plan.downloads.length, 3); return false },
      fetcher: async () => assert.fail('未确认时不能下载'),
    }), { code: 'INSTALL_CANCELLED' })
    assert.ok(confirmed)
    const interruptedHome = join(root, 'interrupted')
    const bundleDirectory = join(root, 'bundle')
    const oldSha = 'a'.repeat(64)
    const oldRelease = { ...release, runtime: { ...release.runtime, bundled: true as const,
      sha256: oldSha, url: `https://bundled.invalid/${oldSha}.tgz` } }
    const newRelease = { ...release, runtime: { ...release.runtime, bundled: true as const,
      url: `https://bundled.invalid/${sha}.tgz` } }
    await mkdir(interruptedHome)
    await mkdir(bundleDirectory)
    await writeFile(join(bundleDirectory, sha + '.tgz'), data)
    await atomicJSON(join(interruptedHome, 'installation.json'), {
      format: 1, release: oldRelease, releaseDigest: digest(oldRelease), home: interruptedHome,
      status: 'failed', stage: 'download', stages: {},
    })
    await assert.rejects(install(interruptedHome, newRelease, {
      bundleDirectory,
      sample: async () => ({ ...sample, disks: [{ device: 'fixture', availableBytes: 1_000_000, paths: [root] }] }),
      fetcher: async url => {
        assert.equal(url, newRelease.runtime.url)
        throw new Error('已切到新版资源')
      },
    }), /已切到新版资源/)
    assert.equal((await readInstallation(interruptedHome))?.releaseDigest, digest(newRelease))
    await rm(interruptedHome, { recursive: true })
    await rm(bundleDirectory, { recursive: true })
    let fail = true, downloads = 0, samples = 0, confirmations = 0
    const hooks = { fetcher: (async (url: string | URL | Request) => {
      assert.notEqual(String(url), other.runtime.url)
      downloads++; return new Response(new Uint8Array(data))
    }) as typeof fetch,
      sample: async () => {
        samples++
        return { ...sample, availableMemoryBytes: 0, pressure: 'critical' as const,
          disks: [{ device: 'fixture', availableBytes: null, paths: [root] }] }
      },
      confirm: async (plan: InstallPlan) => {
        confirmations++
        assert.ok(plan.resources.reasons.some(reason => reason.includes('当前可用内存')))
        assert.ok(plan.resources.reasons.some(reason => reason.includes('磁盘') || reason.includes('文件系统')))
        return true
      },
      run: async (command: string, args: string[]) => {
        const paths = installationPaths(root, release)
        if (args.includes('install') && !args.includes('-m')) {
          await mkdir(join(paths.runtime, 'sidecar'), { recursive: true })
          await writeFile(join(paths.runtime, 'package.json'), JSON.stringify({ name: release.runtime.name, version: release.version }))
          await writeFile(join(paths.runtime, 'sidecar/requirements.lock'), lock)
          await writeFile(join(paths.runtime, 'npm-shrinkwrap.json'), lock)
        }
        if (args.includes('prepare') && fail) throw Object.assign(new Error('注入 Profile 中断'), { code: 'INJECTED_STOP' })
      } }
    await assert.rejects(install(root, selected, hooks), /注入/)
    const failed = await readInstallation(root)
    assert.equal(failed?.release.version, '1.2.3'); assert.equal(failed?.status, 'failed')
    assert.equal(failed?.stage, 'assemble-profiles')
    await writeFile(join(root, 'user-data'), 'retained')
    fail = false
    const next = await install(root, { format: 999, version: 'latest' }, hooks)
    assert.equal(next.status, 'ready'); assert.equal(next.release.version, '1.2.3')
    assert.equal(samples, 2) // one advisory sample per install attempt
    assert.equal(confirmations, 2)
    assert.equal(downloads, 1) // both fixture components share the same verified content address
    assert.equal(await readFile(join(root, 'user-data'), 'utf8'), 'retained')
  } finally { await rm(root, { recursive: true, force: true }) }
})
