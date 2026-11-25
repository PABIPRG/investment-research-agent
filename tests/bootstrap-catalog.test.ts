import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectRelease, validateCatalog, type ReleaseCatalog } from '../distribution/bootstrap/catalog.js'
import type { Release } from '../distribution/bootstrap/release.js'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { digest, installationPaths, assertHostCompatible, install, readInstallation, canRefreshPreflight } from '../distribution/bootstrap/install.js'
import { createHash } from 'node:crypto'
import { assetsDirectory } from '../distribution/bootstrap/assets.js'
import { pathToFileURL } from 'node:url'
import { validateRelease } from '../distribution/bootstrap/release.js'

const execute = promisify(execFile)
const licenseFiles = ['LICENSE', 'LICENSING.md', 'LICENSES/PolyForm-Noncommercial-1.0.0.md',
  'LICENSES/Huohuo-Personal-Investment-1.0.0.md', 'third-party/来源说明.md',
  'third-party/DSH-LICENSE', 'third-party/dsh-trading-core-LICENSE']

async function assertPackagedLicenses(tarball: string, extra: string[] = []) {
  const manifest = JSON.parse((await execute('tar', ['-xOzf', tarball, 'package/package.json'])).stdout)
  assert.equal(manifest.license, 'SEE LICENSE IN LICENSE')
  for (const path of [...licenseFiles, ...extra]) {
    const { stdout } = await execute('tar', ['-xOzf', tarball, `package/${path}`])
    assert.equal(stdout, await readFile(path, 'utf8'), `包内许可及归属材料须与源码一致：${path}`)
  }
}

function release(os: string, arch: string): Release {
  const hash = 'a'.repeat(64)
  const artifact = { url: `https://fixture.invalid/${os}-${arch}`, sha256: hash, downloadBytes: 100, expandedBytes: 200 }
  return {
    format: 1, bootstrapFormat: 1, version: '1.2.3', nodeMajor: 24, npmMajor: 11,
    qualification: 'controlled-acceptance-only',
    platform: { os, arch, minimumOsRelease: '1.0.0', ...(os === 'linux' ? { libc: 'glibc' as const } : {}) },
    runtime: { ...artifact, name: '@huohuo/research-agent', version: '1.2.3', integrity: 'sha512-YQ==' },
    python: { ...artifact, executable: 'python/bin/python3', build: 'fixture', license: 'LICENSE' },
    pythonDependencies: artifact, dsh: { version: '0.2.1-rc.2', assemblySha256: hash },
    requirementsSha256: hash, profilesSha256: hash,
    budget: { minimumEffectiveMemoryBytes: 100, startupHeadroomBytes: 100, heavyJobHeadroomBytes: 200,
      diskReserveBytes: 100, recoverySamples: 2, processTreeBudgetBytes: 100, sampleIntervalMs: 1000,
      sampleMaxAgeMs: 3000, installTemporaryBytes: 100, dependenciesBytes: 100, backupBytes: 100 },
    schema: { minimum: 1, maximum: 1, migrationsSha256: hash, files: { '001_fixture.sql': hash } },
  }
}
function catalog(): ReleaseCatalog {
  return { kind: 'huohuo-release-catalog', format: 1, version: '1.2.3',
    releases: [release('darwin', 'arm64'), release('linux', 'x64')] }
}

test('构建于 Node 24 的固定发行可在 Node 26 使用，不改变发行摘要', () => {
  const source = release(process.platform, process.arch)
  const before = digest(source)
  const host = { os: process.platform, arch: process.arch, osRelease: '99.0.0', node: '26.7.0' }
  assert.doesNotThrow(() => assertHostCompatible(source, host))
  assert.equal(digest(source), before)
  assert.throws(() => assertHostCompatible(source, { ...host, node: '24.7.0' }), /当前 Node.js 24.7.0/)
  assert.throws(() => assertHostCompatible(source, { ...host, arch: 'unsupported' }), /当前设备.*unsupported.*需要/)
  assert.throws(() => assertHostCompatible(source, { ...host, osRelease: '0.0.1' }), /系统版本 0.0.1.*至少 1.0.0/)
  assert.throws(() => assertHostCompatible({ ...source, nodeMajor: 28 }, host), /构建基线/)
})

test('新发行可以省略最低总容量，旧字段保留原摘要且不参与准入', () => {
  const old = release(process.platform, process.arch)
  const before = digest(old)
  assert.equal(validateRelease(old), old)
  assert.equal(digest(old), before)
  const next = structuredClone(old)
  delete next.budget.minimumEffectiveMemoryBytes
  assert.equal(validateRelease(next), next)
})

test('资源预检失败且从未下载的实例，用当前入口重新选择发行', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'huohuo-preflight-refresh-')))
  const home = join(root, 'home')
  const old = release(process.platform, process.arch)
  old.budget.minimumEffectiveMemoryBytes = 32 * 2 ** 30
  const next = structuredClone(old)
  next.version = next.runtime.version = '1.2.4'
  delete next.budget.minimumEffectiveMemoryBytes
  try {
    await mkdir(home)
    await writeFile(join(home, 'installation.json'), JSON.stringify({
      format: 1, home, release: old, releaseDigest: digest(old), status: 'blocked', stage: 'preflight',
      stages: { preflight: { status: 'failed', errorCode: 'RESOURCE_BLOCKED' } },
    }))
    const blocked = (await readInstallation(home))!
    assert.equal(canRefreshPreflight(blocked), true)
    for (const changed of [
      { ...blocked, status: 'ready' as const },
      { ...blocked, stage: 'download' },
      { ...blocked, stages: { ...blocked.stages, download: blocked.stages.preflight } },
      { ...blocked, stages: { preflight: { ...blocked.stages.preflight, errorCode: 'INSTALL_CANCELLED' } } },
    ]) assert.equal(canRefreshPreflight(changed), false)
    const input = join(root, 'release.json')
    await writeFile(input, JSON.stringify(next))
    await assert.rejects(execute(process.execPath, ['lib/distribution/bootstrap/entry.js', '--release', input, '--home', home, '--no-open']), /需要确认安装/)
    assert.equal((await readInstallation(home))?.releaseDigest, digest(next))
    await assert.rejects(access(join(home, 'releases')), { code: 'ENOENT' })
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('统一清单只选当前系统与 CPU 的固定发行，与顺序无关', () => {
  const source = catalog()
  assert.equal(selectRelease(source, { os: 'darwin', arch: 'arm64' }).platform.os, 'darwin')
  assert.equal(selectRelease(source, { os: 'linux', arch: 'x64', libc: 'glibc' }).platform.os, 'linux')
  source.releases.reverse()
  assert.equal(selectRelease(source, { os: 'darwin', arch: 'arm64' }).runtime.url, 'https://fixture.invalid/darwin-arm64')
})

test('Windows x64 使用同一索引及固定平台资源，ARM64 不误选 x64', () => {
  const source = catalog(); source.releases.push(release('win32', 'x64'))
  assert.equal(selectRelease(source, { os: 'win32', arch: 'x64' }).runtime.url, 'https://fixture.invalid/win32-x64')
  assert.throws(() => selectRelease(source, { os: 'win32', arch: 'arm64' }), /尚未提供/)
})

test('不支持的平台、未知 libc 与 musl 在下载前给出明确提示', () => {
  for (const host of [{ os: 'win32', arch: 'x64' }, { os: 'linux', arch: 'arm64', libc: 'glibc' }]) {
    assert.throws(() => selectRelease(catalog(), host), /尚未提供.*darwin-arm64.*linux-x64/)
  }
  for (const libc of [undefined, 'musl', 'unknown']) {
    assert.throws(() => selectRelease(catalog(), { os: 'linux', arch: 'x64', libc }), /glibc.*未下载/)
  }
})

test('拒绝重复平台、混合版本、未知格式和不完整的任一条目', () => {
  const duplicate = catalog(); duplicate.releases.push(duplicate.releases[0])
  const mixed = catalog(); mixed.releases[1].version = mixed.releases[1].runtime.version = '1.2.4'
  const malformed = catalog(); malformed.releases[1].python.sha256 = 'bad'
  const missingLibc = catalog(); delete missingLibc.releases[1].platform.libc
  for (const source of [duplicate, mixed, malformed, missingLibc, { ...catalog(), releases: [] },
    { ...catalog(), format: 9 }, { ...catalog(), kind: 'unknown' }, { ...catalog(), version: 'latest' }]) {
    assert.throws(() => validateCatalog(source))
  }
})

test('旧单平台输入保持兼容，但不能在其他平台安装', () => {
  const legacy = release('darwin', 'arm64')
  assert.deepEqual(selectRelease(legacy, { os: 'darwin', arch: 'arm64' }), legacy)
  assert.throws(() => selectRelease(legacy, { os: 'linux', arch: 'x64', libc: 'glibc' }), /尚未提供/)
  const linux = release('linux', 'x64'); delete linux.platform.libc
  assert.deepEqual(selectRelease(linux, { os: 'linux', arch: 'x64' }), linux)
})

test('平台静态资源包只能解析匹配的固定版本，旧入口仍支持随包 assets', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'huohuo-assets-')))
  const entry = pathToFileURL(join(root, 'cli.js')).href
  const local = release('darwin', 'arm64')
  const name = '@pab-iprg/huohuo-assets-darwin-arm64', version = '1.2.3-preview.1'
  try {
    assert.equal(await assetsDirectory(local, entry), join(root, 'assets'))
    for (const artifact of [local.runtime, local.pythonDependencies]) {
      artifact.url = `https://bundled.invalid/${artifact.sha256}.tgz`; artifact.bundled = true
    }
    local.assetPackage = { name, version }
    validateRelease(local)
    await assert.rejects(assetsDirectory(local, entry), /没有找到当前设备/)
    const directory = join(root, 'node_modules', name)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'package.json'), JSON.stringify({ name, version: '1.2.3-preview.2' }))
    await assert.rejects(assetsDirectory(local, entry), /版本不一致/)
    await writeFile(join(directory, 'package.json'), JSON.stringify({ name, version }))
    assert.equal(await assetsDirectory(local, entry), join(directory, 'assets'))
    local.assetPackage.name = '@pab-iprg/huohuo-assets-linux-x64'
    assert.throws(() => validateRelease(local), /发行清单无效/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('真实私有 npm 包：npx 入口选择、离线诊断、已安装启动、修复与升级目标保护', { timeout: 60_000 }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'huohuo-platform-entry-')))
  const source = catalog()
  const local = release(process.platform, process.arch)
  if (!source.releases.some(r => r.platform.os === process.platform && r.platform.arch === process.arch)) source.releases.push(local)
  const input = join(root, 'input.json'), output = join(root, 'packed'), home = join(root, 'home')
  const env = { ...process.env, npm_config_cache: join(root, 'npm-cache'), npm_config_offline: 'true', npm_config_audit: 'false' }
  const entry = (...args: string[]) => execute('npx', ['--yes', '--offline', '--package', join(output, 'pab-iprg-huohuo-1.2.3.tgz'),
    'huohuo', ...args], { env, timeout: 20_000 })
  try {
    await writeFile(input, JSON.stringify(source))
    const packed = JSON.parse((await execute(process.execPath, ['scripts/pack-platform-entry.mjs', output, input], { env })).stdout)
    assert.ok(packed.bytes < 100_000, '入口不得夹带平台大包')
    assert.equal(packed.private, true)
    const listing = (await execute('tar', ['-tzf', packed.file])).stdout.trim().split('\n').sort()
    assert.deepEqual(listing, ['package/README.md', 'package/cli.js', 'package/package.json', 'package/release.json', ...licenseFiles.map(path => `package/${path}`)].sort())
    await assertPackagedLicenses(packed.file)
    assert.equal(JSON.parse((await execute('tar', ['-xOzf', packed.file, 'package/package.json'])).stdout).private, true)
    assert.match((await entry('--version')).stdout, /1.2.3.*本地候选/)
    assert.equal(JSON.parse((await entry('doctor', '--home', home, '--release', 'missing.json')).stdout).status, 'unknown')
    await assert.rejects(entry('upgrade', '--home', home, '--release', 'missing.json'), /首次安装请使用 start/)
    await assert.rejects(access(home), { code: 'ENOENT' })
    const unsupported = join(root, 'unsupported.json')
    await writeFile(unsupported, JSON.stringify(release(process.platform === 'darwin' ? 'linux' : 'darwin', 'x64')))
    await assert.rejects(entry('start', '--home', home, '--release', unsupported), /尚未提供/)
    await assert.rejects(access(home), { code: 'ENOENT' })

    // A controlled local runtime proves dispatch and version pinning, not product functionality.
    await mkdir(home)
    const runtime = installationPaths(home, local).runtime
    await mkdir(join(runtime, 'lib/distribution'), { recursive: true })
    await writeFile(join(runtime, 'lib/distribution/managed.js'), 'console.log("CONTROLLED_LOCAL_RUNTIME")')
    const record = { format: 1, release: local, releaseDigest: digest(local), home, status: 'ready', stage: 'ready', stages: {} }
    await writeFile(join(home, 'installation.json'), JSON.stringify(record))
    await writeFile(join(home, 'user-data'), 'retained')
    await writeFile(input, 'invalid-json')
    assert.match((await entry('start', '--home', home, '--release', input, '--no-open')).stdout, /CONTROLLED_LOCAL_RUNTIME/)
    // The bundled catalog is selected for explicit upgrade; the same release is a no-op.
    assert.match((await entry('upgrade', '--home', home, '--no-open')).stdout, /无需迁移/)
    await mkdir(join(home, 'state'), { recursive: true })
    await writeFile(join(home, 'state/upgrade.json'), JSON.stringify({ format: 1, from: digest(local), to: 'b'.repeat(64),
      backup: join(home, 'backups/fixture'), stage: 'stopping' }))
    await assert.rejects(entry('upgrade', '--home', home, '--no-open'), /必须先继续原固定目标/)
    await rm(join(home, 'state/upgrade.json'))
    // Both an interrupted install and missing-runtime repair ignore the changed entry catalog.
    local.platform.minimumOsRelease = '999.0.0'
    for (const status of ['failed', 'ready']) {
      await rm(join(runtime, 'lib/distribution/managed.js'), { force: true })
      await writeFile(join(home, 'installation.json'), JSON.stringify({ ...record, status, release: local, releaseDigest: digest(local) }))
      await assert.rejects(entry('start', '--home', home, '--release', input, '--no-open'), /系统版本.*至少 999\.0\.0/)
    }
    assert.equal(await readFile(join(home, 'user-data'), 'utf8'), 'retained')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('平台运行包内嵌正确的依赖锁，保留源码锁且不携带其他平台锁', { timeout: 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-platform-runtime-'))
  const original = await readFile('sidecar/requirements.lock')
  try {
    for (const [platform, source] of [['darwin-arm64', 'sidecar/requirements.lock'], ['linux-x64', 'sidecar/locks/requirements.linux-x64.lock'], ['win32-x64', 'sidecar/locks/requirements.win32-x64.lock']]) {
      const output = join(root, platform)
      await execute(process.execPath, ['scripts/package-release.mjs', output, platform])
      const report = JSON.parse(await readFile(join(output, 'package-report.json'), 'utf8'))
      const { stdout: actual } = await execute('tar', ['-xOzf', report.tarball, 'package/sidecar/requirements.lock'])
      assert.equal(actual, await readFile(source, 'utf8'))
      assert.equal(report.requirementsLockSha256, createHash('sha256').update(actual).digest('hex'))
      assert.equal(report.targetPlatform, platform)
      await assertPackagedLicenses(report.tarball, ['product/ui/assets/companion/vendor/THREE-LICENSE.txt',
        'sidecar/huohuo/market/provenance.json', 'sidecar/huohuo/industry_chain/provenance.json',
        'sidecar/huohuo/investment/provenance.json', 'sidecar/huohuo/position_risk/provenance.json',
        'sidecar/huohuo/personalization/legacy/provenance.json', 'sidecar/huohuo/strategies/legacy/provenance.json'])
      const ui = JSON.parse((await execute('tar', ['-xOzf', report.tarball, 'package/ui/package.json'])).stdout)
      assert.equal(ui.license, 'SEE LICENSE IN ../LICENSE')
      assert.ok(!report.files.some((file: { path: string }) => file.path.startsWith('sidecar/locks/')))
      if (platform === `${process.platform}-${process.arch}`) {
        // The older single-platform distribution path must carry the same legal materials.
        const input = release(process.platform, process.arch)
        input.version = input.runtime.version = report.version
        input.runtime.sha256 = report.sha256
        input.runtime.url = 'https://example.org/runtime.tgz'
        input.python.url = 'https://example.org/python.tgz'
        input.pythonDependencies.url = 'https://example.org/wheels.tgz'
        input.requirementsSha256 = createHash('sha256').update(original).digest('hex')
        const inputFile = join(root, 'distribution-input.json')
        await writeFile(inputFile, JSON.stringify(input))
        const entryOutput = join(root, 'distribution-entry')
        const { stdout } = await execute(process.execPath, ['scripts/pack-distribution.mjs', inputFile,
          join(output, 'package-report.json'), entryOutput], { env: { ...process.env, npm_config_offline: 'true' } })
        await assertPackagedLicenses(join(entryOutput, JSON.parse(stdout).entry))
      }
    }
    await assert.rejects(execute(process.execPath, ['scripts/package-release.mjs', join(root, 'unsupported'), 'linux-arm64']), /尚未提供/)
    assert.deepEqual(await readFile('sidecar/requirements.lock'), original)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('npm 预览入口依赖固定平台资源包，资源包声明 OS/CPU 且不含安装脚本', { timeout: 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-npm-preview-'))
  try {
    const assets = join(root, 'assets'); await mkdir(assets)
    const source = catalog()
    source.releases.push(release('win32', 'x64'))
    for (const item of source.releases) {
      item.python.url = 'https://example.org/fixed-python.tgz'
      for (const [kind, artifact] of [['runtime', item.runtime], ['wheels', item.pythonDependencies]] as const) {
        const raw = Buffer.from(`${item.platform.os}-${kind}`)
        artifact.sha256 = createHash('sha256').update(raw).digest('hex')
        artifact.url = `https://bundled.invalid/${artifact.sha256}.tgz`
        artifact.bundled = true; artifact.downloadBytes = raw.length
        await writeFile(join(assets, artifact.sha256 + '.tgz'), raw)
      }
    }
    const mac = source.releases.find(item => item.platform.os === 'darwin')!
    const input = join(root, 'input.json')
    const args = ['scripts/pack-npm-preview.mjs', input, assets, join(root, 'output'), '1.2.3-preview.1']
    mac.platform.minimumOsRelease = '25.6.0'
    await writeFile(input, JSON.stringify(source))
    await assert.rejects(execute(process.execPath, args), /macOS.*24\.0\.0/)
    mac.platform.minimumOsRelease = '24.0.0'
    await writeFile(input, JSON.stringify(source))
    const { stdout } = await execute(process.execPath, args)
    const report = JSON.parse(stdout)
    assert.equal(report.packages.length, 4)
    for (const item of report.packages) {
      await assertPackagedLicenses(item.file)
      const manifest = JSON.parse((await execute('tar', ['-xOzf', item.file, 'package/package.json'])).stdout)
      assert.equal(manifest.scripts, undefined)
      assert.equal(manifest.publishConfig.tag, 'preview')
      if (item.name === '@pab-iprg/huohuo') {
        assert.deepEqual(manifest.optionalDependencies, {
          '@pab-iprg/huohuo-assets-darwin-arm64': '1.2.3-preview.1',
          '@pab-iprg/huohuo-assets-linux-x64': '1.2.3-preview.1',
          '@pab-iprg/huohuo-assets-win32-x64': '1.2.3-preview.1',
        })
        assert.equal(manifest.files.includes('assets'), false)
        const bundled = JSON.parse((await execute('tar', ['-xOzf', item.file, 'package/release.json'])).stdout)
        const host = { os: 'darwin', arch: 'arm64', osRelease: '24.6.0', node: '24.22.2' }
        const darwin = selectRelease(bundled, host)
        assert.doesNotThrow(() => assertHostCompatible(darwin, host))
        assert.throws(() => assertHostCompatible(darwin, { ...host, osRelease: '23.6.0' }), /至少 24\.0\.0/)
      } else {
        assert.equal(manifest.os.length, 1); assert.equal(manifest.cpu.length, 1)
        assert.ok(item.name.endsWith(`${manifest.os[0]}-${manifest.cpu[0]}`))
      }
    }
    const nextOut = join(root, 'output-next')
    const { stdout: nextStdout } = await execute(process.execPath, [
      'scripts/pack-npm-preview.mjs', input, assets, nextOut, '1.2.3-next.1', 'next',
    ])
    const nextReport = JSON.parse(nextStdout)
    assert.equal(nextReport.tag, 'next')
    const nextEntry = nextReport.packages.find((item: { name: string }) => item.name === '@pab-iprg/huohuo')
    const nextManifest = JSON.parse((await execute('tar', ['-xOzf', nextEntry.file, 'package/package.json'])).stdout)
    assert.equal(nextManifest.publishConfig.tag, 'next')
    assert.equal(nextManifest.publishConfig.access, 'public')
    await assert.rejects(
      execute(process.execPath, ['scripts/pack-npm-preview.mjs', input, assets, join(root, 'bad-latest'), '1.2.3', 'latest']),
      /qualified/,
    )
  } finally { await rm(root, { recursive: true, force: true }) }
})
