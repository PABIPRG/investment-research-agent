import { createRequire } from 'node:module'
import { readFile, mkdir, mkdtemp, open, rename, rm, lstat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { extractArchive, verifyArtifact } from './artifact.js'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Artifact, Release } from './release.js'

/** Resolve static npm resources without importing or executing companion package code. */
export async function assetsDirectory(release: Release | undefined, entryURL: string = import.meta.url): Promise<string> {
  if (!release?.assetPackage) return join(dirname(fileURLToPath(entryURL)), 'assets')
  const expected = release.assetPackage
  let file: string
  try { file = createRequire(entryURL).resolve(`${expected.name}/package.json`) }
  catch { throw new Error('没有找到当前设备的火火资源包。请重新执行完整安装命令，并确保没有跳过 npm 可选依赖。') }
  const manifest = JSON.parse(await readFile(file, 'utf8'))
  if (manifest.name !== expected.name || manifest.version !== expected.version) {
    throw new Error('火火入口与平台资源包版本不一致。请重新运行同一版本的完整安装命令。')
  }
  return join(dirname(file), 'assets')
}


const recovering = new Map<string, Promise<string>>()
interface RecoveryOptions { entryURL?: string; fetcher?: typeof fetch; progress?: (message: string) => void; signal?: AbortSignal }

/** Static companion archives are never installed or executed. The release's
 * already-pinned inner artifact hashes, not registry metadata, authorize bytes.
 * This also recovers older pinned releases that have no companion archive hash. */
export async function bundledAssetPath(release: Release, artifact: Artifact, home: string, options: RecoveryOptions = {}): Promise<string> {
  const localFile = async () => join(await assetsDirectory(release, options.entryURL), artifact.sha256 + '.tgz')
  if (!release.assetPackage) return localFile()
  const expected = release.assetPackage
  if (expected.name !== `@pab-iprg/huohuo-assets-${release.platform.os}-${release.platform.arch}`
    || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(expected.version)
    || ![release.runtime, release.pythonDependencies].some(a => a.bundled && a.sha256 === artifact.sha256)) throw new Error('平台安装资源身份无效')
  try { const file = await localFile(); await verifyArtifact(file, artifact); return file } catch { /* recover without modifying npm's cache */ }
  const key = createHash('sha256').update(JSON.stringify([expected.name, expected.version, release.runtime.sha256, release.pythonDependencies.sha256])).digest('hex')
  const directory = join(home, 'cache', 'platform-assets', key)
  let pending = recovering.get(directory)
  if (!pending) {
    pending = recoverCompanion(directory, release, options)
    recovering.set(directory, pending)
    void pending.finally(() => { if (recovering.get(directory) === pending) recovering.delete(directory) }).catch(() => {})
  }
  return join(await pending, 'assets', artifact.sha256 + '.tgz')
}

async function validateCompanion(directory: string, release: Release): Promise<void> {
  const meta = await lstat(directory)
  if (!meta.isDirectory() || meta.isSymbolicLink()) throw new Error('安装资源缓存身份无效')
  const file = join(directory, 'package.json')
  if ((await lstat(file)).size > 64 * 1024) throw new Error('安装资源清单过大')
  const manifest = JSON.parse(await readFile(file, 'utf8'))
  if (manifest.name !== release.assetPackage!.name || manifest.version !== release.assetPackage!.version) throw new Error('安装资源身份校验未通过')
  for (const artifact of [release.runtime, release.pythonDependencies]) await verifyArtifact(join(directory, 'assets', artifact.sha256 + '.tgz'), artifact)
}

async function recoverCompanion(directory: string, release: Release, options: RecoveryOptions): Promise<string> {
  try { await validateCompanion(directory, release); return directory } catch { /* no unverified cache is returned */ }
  const { name, version } = release.assetPackage!
  const basename = name.split('/')[1]
  const url = `https://registry.npmjs.org/${name}/-/${basename}-${encodeURIComponent(version)}.tgz`
  const limit = release.runtime.downloadBytes + release.pythonDependencies.downloadBytes + 128 * 1024
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error('安装资源大小无效')
  const parent = dirname(directory)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(parent, '.recover-'))
  try {
    options.progress?.('正在自动补齐当前设备的安装资源…')
    const archive = join(stage, 'companion.tgz')
    await downloadCompanion(url, archive, limit, options.fetcher ?? fetch, options.signal)
    const unpacked = join(stage, 'unpacked')
    const allowed = new Set(['package/package.json', 'package/README.md',
      ...[release.runtime, release.pythonDependencies].map(a => 'package/assets/' + a.sha256 + '.tgz')])
    await extractArchive(archive, unpacked, limit, allowed)
    const root = join(unpacked, 'package')
    await validateCompanion(root, release)
    // Retain an invalid prior cache for diagnosis; only the newly verified
    // directory becomes active. Instance records and user data are untouched.
    try { await rename(directory, directory + '.invalid-' + stage.slice(-6)) }
    catch (error: any) { if (error.code !== 'ENOENT') throw error }
    await rename(root, directory)
    options.progress?.('安装资源已补齐并校验，继续安装。')
    return directory
  } catch (error) {
    throw new Error('安装资源暂时未能准备好。请检查网络后重新运行同一条启动命令，已完成的步骤会保留。', { cause: error })
  } finally { await rm(stage, { recursive: true, force: true }) }
}

async function downloadCompanion(url: string, path: string, limit: number, fetcher: typeof fetch, signal?: AbortSignal): Promise<void> {
  // Fixed official HTTPS URL; no registry settings, tags, redirects, auth or npm
  // lifecycle scripts participate in recovery. Inner hashes are checked later.
  for (let attempt = 0; attempt < 2; attempt++) {
    const file = await open(path, 'w', 0o600)
    const idle = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const touch = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(), 45_000); timer.unref() }
    touch()
    try {
      const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.any([idle.signal, AbortSignal.timeout(30 * 60_000), ...(signal ? [signal] : [])]) })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw new Error(`安装资源下载暂不可用（HTTP ${response.status}）`)
      }
      touch()
      let size = 0
      for await (const chunk of response.body) {
        touch()
        size += chunk.byteLength
        if (size > limit) throw new Error('安装资源超过大小限制')
        await file.writeFile(chunk)
      }
      await file.sync()
      return
    } catch (error) { if (attempt === 1 || signal?.aborted) throw error }
    finally { clearTimeout(timer); await file.close() }
  }
}
