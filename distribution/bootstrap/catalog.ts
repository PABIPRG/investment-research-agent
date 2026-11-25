import { validateRelease, type Release } from './release.js'

export interface ReleaseCatalog {
  kind: 'huohuo-release-catalog'; format: 1; version: string; releases: Release[]
}
export interface HostPlatform { os: string; arch: string; libc?: string }

export function hostPlatform(): HostPlatform {
  const host: HostPlatform = { os: process.platform, arch: process.arch }
  if (host.os === 'linux') {
    // Use Node's own runtime report, without shell commands or host configuration changes.
    const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined
    host.libc = report?.header?.glibcVersionRuntime ? 'glibc' : 'unknown'
  }
  return host
}

export function validateCatalog(input: unknown): ReleaseCatalog {
  const catalog = input as ReleaseCatalog
  if (!catalog || catalog.kind !== 'huohuo-release-catalog' || catalog.format !== 1
    || !Array.isArray(catalog.releases) || !catalog.releases.length || catalog.releases.length > 6) {
    throw new Error('平台发行索引无效；请使用完整的火火安装包')
  }
  const platforms = new Set<string>()
  for (const candidate of catalog.releases) {
    const release = validateRelease(candidate)
    const platform = `${release.platform.os}-${release.platform.arch}`
    if (release.version !== catalog.version || platforms.has(platform)) throw new Error('平台发行索引含混合版本或重复平台')
    if (release.platform.os === 'linux' && release.platform.libc !== 'glibc') throw new Error('Linux 平台发行必须明确 glibc 运行环境')
    platforms.add(platform)
  }
  return catalog
}

/** Single-release files remain supported for existing pinned acceptance and repair flows. */
export function validateReleaseSource(input: unknown): Release | ReleaseCatalog {
  if (input && typeof input === 'object' && ('kind' in input || 'releases' in input)) return validateCatalog(input)
  return validateRelease(input)
}

export function selectRelease(input: unknown, host: HostPlatform = hostPlatform()): Release {
  const source = validateReleaseSource(input)
  const releases = 'releases' in source ? source.releases : [source]
  const selected = releases.find(release => release.platform.os === host.os && release.platform.arch === host.arch)
  if (!selected) {
    throw new Error(`这个安装包尚未提供 ${host.os}-${host.arch} 版本。已收录：${releases.map(release => `${release.platform.os}-${release.platform.arch}`).join('、')}。请使用适配当前设备的发行版本；未下载或修改现有安装。`)
  }
  assertLibcCompatible(selected, host)
  return selected
}

export function assertLibcCompatible(release: Release, host: HostPlatform = hostPlatform()): void {
  if (release.platform.libc && host.libc !== release.platform.libc) {
    throw new Error('这个 Linux 安装包需要 glibc 环境，当前系统无法确认兼容（例如 Alpine/musl）。请使用已验证的 glibc 系统；未下载或修改现有安装。')
  }
}
