import satisfies from 'semver/functions/satisfies.js'
import validRange from 'semver/ranges/valid.js'
import valid from 'semver/functions/valid.js'
import lt from 'semver/functions/lt.js'
import { runtimeEngines } from './compatibility.mjs'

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

// Some CLI wrappers hide the host manifest. Use a known Node requirement only
// for that exact release. The tested versions never control DSH admission.
const tested = [
  {
    versions: ['0.1.7-rc.2', '0.2.1-rc.1', '0.2.1-rc.2', '0.2.1-rc.3', '0.2.1-rc.4', '0.2.1-rc.5'],
  },
  {
    versions: ['0.2.2-rc.1', '0.2.2-rc.2', '0.2.2-rc.3', '0.2.2-rc.4', '0.2.2-rc.5'],
    node: '>=24.9.0',
  },
  {
    versions: [
      '0.3.0-rc.1',
      '0.3.0-rc.2',
      '0.3.0-rc.3',
      '0.3.0-rc.4',
      '0.3.0-rc.5',
      '0.4.0-alpha.1',
    ],
    node: '^24.22.3 || >=26.13.1',
  },
]

export const testedDshVersions = Object.freeze(tested.flatMap(({ versions }) => versions))

/** @param {unknown} actual @returns {string | null} */
export function dshVersion(actual) {
  return typeof actual === 'string' ? valid(actual) : null
}

/** Version metadata is diagnostic only. Never echo unparsed command output.
 * @param {unknown} actual
 * @param {unknown} range
 * @param {string} node
 * @param {unknown} [hostNode]
 */
export function dshWarnings(actual, range, node = process.versions.node, hostNode = undefined) {
  const host = dshVersion(actual)
  const warnings = []
  if (!host) warnings.push('无法确认 DSH 版本，将继续检查实际组件。')
  else if (!supportsDsh(host, range))
    warnings.push(`插件未声明兼容 DSH ${host}，将继续检查实际组件。`)
  else if (!testedDshVersions.includes(host))
    warnings.push(`DSH ${host} 与火火的兼容性尚未验证，将继续检查实际组件。`)

  if (!satisfies(node, runtimeEngines.node))
    warnings.push(`当前 Node.js ${node} 超出火火建议范围 ${runtimeEngines.node}，仍会继续尝试。`)
  const required = hostNode ?? tested.find(({ versions }) => host && versions.includes(host))?.node
  if (required !== undefined) {
    if (typeof required !== 'string' || !required.trim() || !validRange(required))
      warnings.push('无法识别宿主声明的 Node.js 范围，仍会继续尝试。')
    else if (!satisfies(node, required))
      warnings.push(`当前 Node.js ${node} 超出宿主声明的范围 ${required}，仍会继续尝试。`)
  }
  return warnings.map((warning) => '[版本提示] ' + warning)
}
