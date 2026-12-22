import satisfies from 'semver/functions/satisfies.js'
import valid from 'semver/functions/valid.js'
import lt from 'semver/functions/lt.js'
import { assertRuntimeVersion } from './compatibility.mjs'

// app-boot tests engines.dsh with prereleases enabled. Read the range from
// the plugin being installed or run, never from the SDK used to build it.
/** @param {string} actual @param {unknown} range */
export function supportsDsh(actual, range) {
  return (
    typeof range === 'string' &&
    range.trim() !== '' &&
    satisfies(actual, range, { includePrerelease: true })
  )
}

/** @param {string} installed @param {string} target */
export function isPluginUpgrade(installed, target) {
  return Boolean(valid(installed) && valid(target) && lt(installed, target))
}

/** @param {string} actual @param {unknown} range */
export function assertDshHost(actual, range, node = process.versions.node) {
  assertRuntimeVersion('node', node)
  const host = valid(actual)
  if (!host) throw Error('无法识别 DSH 版本。请确认 dsh --version 只输出版本号。')
  if (!supportsDsh(host, range))
    throw Error(
      `当前 DSH ${host} 与本次火火不兼容。需要 DSH ${range}。请保留现有 DSH，选择兼容的火火版本或使用独立环境。`,
    )
  // The plugin's Node floor still applies to older hosts. Later DSH releases
  // have their own higher floor, including on the Node 26 line.
  if (lt(host, '0.2.2-0')) return host
  const major = node.split('.')[0]
  const minimum = lt(host, '0.3.0-0') ? '24.9.0' : major === '24' ? '24.22.3' : '26.13.1'
  if (lt(node, minimum))
    throw Error(
      `当前 Node.js 为 ${node}。DSH ${host} 在 Node.js ${major}.x 上至少需要 ${minimum}，请切换 Node.js 后重试。`,
    )
  return host
}
