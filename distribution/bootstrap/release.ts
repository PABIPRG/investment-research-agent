import type { ResourcePolicy } from './resources.js'

export interface Artifact {
  url: string; sha256: string; downloadBytes: number; expandedBytes: number
  redirectHosts?: string[]; mirrors?: string[]; bundled?: true
}
export interface Release {
  // Artifact build baseline; supported host versions are defined by runtime/compatibility.mjs.
  format: 1; version: string; bootstrapFormat: 1; nodeMajor: number; npmMajor: number
  qualification?: 'controlled-acceptance-only' | 'qualified'
  platform: { os: string; arch: string; minimumOsRelease: string; libc?: 'glibc' }
  assetPackage?: { name: string; version: string }
  runtime: Artifact & { name: '@huohuo/research-agent'; version: string; integrity: string }
  python: Artifact & { build: string; executable: string; license: string }
  pythonDependencies: Artifact & { upstreamWheelCount?: number }
  dsh: { version: string; assemblySha256: string }
  requirementsSha256: string; profilesSha256: string
  budget: ResourcePolicy & { installTemporaryBytes: number; dependenciesBytes: number; backupBytes: number }
  schema: { minimum: number; maximum: number; migrationsSha256: string; files: Record<string, string> }
}
const version = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/
const hash = /^[a-f0-9]{64}$/
function integer(n: unknown): n is number { return Number.isSafeInteger(n) && Number(n) >= 0 }
function httpsURL(value: unknown): boolean {
  if (typeof value !== 'string') return false
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password && !u.hash } catch { return false }
}
function artifact(a: any): boolean {
  if (!a || !hash.test(a.sha256) || !integer(a.downloadBytes) || !integer(a.expandedBytes) || !a.downloadBytes || !a.expandedBytes) return false
  if (a.redirectHosts !== undefined && (!Array.isArray(a.redirectHosts) || a.redirectHosts.length > 4 || !a.redirectHosts.every((s: unknown) => typeof s === 'string' && /^[a-z0-9.-]+$/.test(s)))) return false
  if (a.bundled !== undefined) return a.bundled === true && a.url === `https://bundled.invalid/${a.sha256}.tgz` && a.redirectHosts === undefined && a.mirrors === undefined
  return httpsURL(a.url) && (a.mirrors === undefined || Array.isArray(a.mirrors) && a.mirrors.length <= 3 && a.mirrors.every(httpsURL))
}
export function validateRelease(input: unknown): Release {
  const r = input as Release
  if (!r || r.format !== 1 || r.bootstrapFormat !== 1 || !version.test(r.version)
    || !integer(r.nodeMajor) || r.nodeMajor < 24 || !integer(r.npmMajor) || r.npmMajor < 11 || !r.platform?.minimumOsRelease
    || !['darwin', 'linux', 'win32'].includes(r.platform.os) || !['arm64', 'x64'].includes(r.platform.arch)
    || (r.platform.libc !== undefined && (r.platform.os !== 'linux' || r.platform.libc !== 'glibc'))
    || (r.assetPackage !== undefined && (r.assetPackage.name !== `@pab-iprg/huohuo-assets-${r.platform.os}-${r.platform.arch}`
      || !version.test(r.assetPackage.version) || !r.runtime?.bundled || !r.pythonDependencies?.bundled))
    || !artifact(r.runtime) || r.runtime.name !== '@huohuo/research-agent' || r.runtime.version !== r.version
    || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(r.runtime.integrity)
    || !artifact(r.python) || !artifact(r.pythonDependencies) || !r.python.build || !r.python.license
    || (r.pythonDependencies.upstreamWheelCount !== undefined && !integer(r.pythonDependencies.upstreamWheelCount))
    || !r.python.executable || r.python.executable.startsWith('/') || r.python.executable.split(/[\\/]/).some(p => p === '..' || !p)
    || !version.test(r.dsh?.version) || !hash.test(r.dsh?.assemblySha256)
    || !hash.test(r.requirementsSha256) || !hash.test(r.profilesSha256)
    || !r.budget || !['startupHeadroomBytes', 'heavyJobHeadroomBytes', 'diskReserveBytes',
      'recoverySamples', 'installTemporaryBytes', 'dependenciesBytes', 'backupBytes', 'processTreeBudgetBytes', 'sampleIntervalMs', 'sampleMaxAgeMs'].every(k => integer((r.budget as any)[k]))
    || (r.budget.observedInstallRssBytes !== undefined && (!integer(r.budget.observedInstallRssBytes) || r.budget.observedInstallRssBytes <= 0))
    || (r.budget.minimumEffectiveMemoryBytes !== undefined && !integer(r.budget.minimumEffectiveMemoryBytes))
    || r.budget.startupHeadroomBytes <= 0
    || r.budget.diskReserveBytes <= 0 || r.budget.recoverySamples < 2 || r.budget.heavyJobHeadroomBytes < r.budget.startupHeadroomBytes
    || r.budget.processTreeBudgetBytes <= 0 || r.budget.sampleIntervalMs < 1000
    || r.budget.sampleMaxAgeMs < r.budget.sampleIntervalMs * 2 || r.budget.sampleMaxAgeMs > 30_000
    || !r.schema || !integer(r.schema.minimum) || !integer(r.schema.maximum) || r.schema.minimum > r.schema.maximum) {
    throw new Error('发行清单无效或尚未完成平台、摘要与资源测量；不能安装')
  }
  if (!hash.test(r.schema.migrationsSha256)) throw new Error('缺少数据库迁移装配摘要')
  if (!r.schema.files || !Object.keys(r.schema.files).length || !Object.entries(r.schema.files).every(([name, sha]) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name) && hash.test(sha))) throw new Error('数据库迁移文件清单无效')
  return r
}
