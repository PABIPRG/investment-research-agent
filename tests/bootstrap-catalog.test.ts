import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectRelease, validateCatalog, type ReleaseCatalog } from '../distribution/bootstrap/catalog.js'
import type { Release } from '../distribution/bootstrap/release.js'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { digest, installationPaths, assertHostCompatible, readInstallation, canRefreshPreflight } from '../distribution/bootstrap/install.js'
import { createHash } from 'node:crypto'
import { assetsDirectory } from '../distribution/bootstrap/assets.js'
import { pathToFileURL } from 'node:url'
import { validateRelease } from '../distribution/bootstrap/release.js'
import { npmCommand } from '../runtime/npm.mjs'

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

// Shared bootstrap catalog/compatibility coverage above remains useful to the plugin.
// Standalone product packers are intentionally retired; they must never publish another product.
test('retired standalone packers refuse before creating artifacts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-retired-entry-'))
  try {
    for (const script of ['build-bootstrap', 'create-bootstrap-release', 'pack-distribution', 'pack-npm-preview', 'pack-platform-entry', 'package-release']) {
      const output = join(root, script)
      await assert.rejects(execute(process.execPath, ['scripts/' + script + '.mjs', output]), /独立火火发行入口已停用/)
      await assert.rejects(access(output), {code: 'ENOENT'})
    }
    const source = JSON.parse(await readFile('package.json', 'utf8'))
    assert.equal(source.private, true)
    assert.equal(source.bin, undefined)
    assert.equal(source.scripts['pack:release'], 'npm run check && npm run build && npm run plugin:pack')
  } finally { await rm(root, {recursive: true, force: true}) }
})

test('the native plugin tarball preserves licenses and bounded component entries', {timeout: 60_000}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-plugin-artifact-'))
  try {
    // Empty npm configuration; package locally without registry or existing account access.
    for (const name of ['user.npmrc', 'global.npmrc']) await writeFile(join(root, name), '')
    const env = {PATH: process.env.PATH, HOME: root, SystemRoot: process.env.SystemRoot,
      NPM_CONFIG_USERCONFIG: join(root, 'user.npmrc'), NPM_CONFIG_GLOBALCONFIG: join(root, 'global.npmrc'), npm_config_offline: 'true'}
    const packed = JSON.parse((await execute(process.execPath, ['scripts/pack-dsh-plugin.mjs', join(root, 'packed')], {env})).stdout)
    await assertPackagedLicenses(packed.tarball, ['sidecar/huohuo/industry_chain/provenance.json', 'sidecar/huohuo/market/provenance.json', 'sidecar/huohuo/investment/provenance.json',
      'sidecar/huohuo/position_risk/provenance.json', 'sidecar/huohuo/personalization/legacy/provenance.json', 'sidecar/huohuo/strategies/legacy/provenance.json'])
    assert.equal(packed.name, '@pab-iprg/huohuo-dsh'); assert.equal(packed.published, false)
    assert.equal(createHash('sha256').update(await readFile(packed.tarball)).digest('hex'), packed.sha256)
    assert.ok(packed.files.includes('component-release.json'))
    // Exercise npm's bin resolution from the real tarball in an empty offline home.
    const npm = npmCommand()
    const helper = [...npm.prefix, 'exec', '--offline', '--yes', '--', 'file:' + packed.tarball]
    const options = { cwd: root, env: { ...env, DSH_HOME: join(root, 'dsh'), npm_config_cache: join(root, 'cache') } }
    assert.match((await execute(npm.command, [...helper, '--help'], options)).stdout, /dsh huohuo/)
    assert.match((await execute(npm.command, [...helper, 'migrate'], options)).stdout, /无需迁移/)
    await assert.rejects(execute(npm.command, [...helper, 'migrate', '--profile', 'web'], options), /用法/)
    await assert.rejects(execute(npm.command, [...helper, 'setup', '--yes'], options), /用法/)
    await assert.rejects(execute(npm.command, [...helper, 'setup', '--profile', 'web'], options), /用法/)
    await assert.rejects(access(options.env.DSH_HOME), {code: 'ENOENT'})
    assert.deepEqual(packed.files.filter((path: string) => path.startsWith('lib/')).sort(), ['lib/product/strategy-worker.js', 'lib/product/tools/index.js'])
    assert.ok(!packed.files.some((path: string) => /(?:credentials|instance)\.json$|product\.tgz$/.test(path)))
  } finally { await rm(root, {recursive: true, force: true}) }
})
