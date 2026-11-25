// One policy for package engines, installer admission and actionable diagnostics.
// Package JSON mirrors are checked during check/build/package, without a runtime dependency.
// The pinned DSH boot path loads node-addon-require-builtin-darwin-arm64,
// whose ARM64 binary targets macOS 15. Recheck the floor when native locks change.
export const darwinArm64MinimumOsRelease = '24.0.0'

/** @param {{ os: string, arch: string, minimumOsRelease: string }} platform */
export function assertDarwinArm64ReleaseFloor(platform) {
  if (platform.os === 'darwin' && platform.arch === 'arm64' && platform.minimumOsRelease !== darwinArm64MinimumOsRelease) {
    throw new Error(`macOS Apple Silicon 发行清单的 minimumOsRelease 应为 ${darwinArm64MinimumOsRelease}（macOS 15），请更新清单后重新打包。`)
  }
}

const minimumVersions = {
  node: ['24.8.0', '26.0.0'],
  npm: ['11.0.0'],
}
export const runtimeEngines = Object.freeze({
  node: minimumVersions.node.map(version => `^${version}`).join(' || '),
  npm: minimumVersions.npm.map(version => `^${version}`).join(' || '),
})

/** @param {'node' | 'npm'} kind @param {string} actual */
export function supportsRuntimeVersion(kind, actual) {
  if (!/^\d+\.\d+\.\d+$/.test(actual)) return false
  const parts = actual.split('.').map(Number)
  if (!parts.every(Number.isSafeInteger)) return false
  return minimumVersions[kind].some(minimum => {
    const [major, minor, patch] = minimum.split('.').map(Number)
    return parts[0] === major && (parts[1] > minor || parts[1] === minor && parts[2] >= patch)
  })
}

/** @param {'node' | 'npm'} kind @param {string} actual */
export function assertRuntimeVersion(kind, actual) {
  if (supportsRuntimeVersion(kind, actual)) return
  const name = kind === 'node' ? 'Node.js' : 'npm'
  const action = kind === 'node'
    ? '请安装 Node.js 24.8+（24.x）或 26.x，重新打开终端，用 node --version 确认后重试原命令。'
    : '请使用 Node.js 随附的 npm 11.x，重新打开终端，用 npm --version 确认后重试原命令。'
  throw new Error(`当前 ${name} ${actual} 不在支持范围 ${runtimeEngines[kind]}。${action}`)
}

/** Release majors describe the artifact baseline; supported host majors need not equal it.
 * @param {{nodeMajor: number, npmMajor: number}} release
 */
export function assertRuntimeBaseline(release) {
  for (const kind of /** @type {const} */ (['node', 'npm'])) {
    const major = release[kind === 'node' ? 'nodeMajor' : 'npmMajor']
    if (!minimumVersions[kind].some(version => Number(version.split('.')[0]) === major)) {
      throw new Error(`此发行的 ${kind} ${major}.x 构建基线超出当前入口支持范围 ${runtimeEngines[kind]}；请使用与发行匹配的安装入口。`)
    }
  }
}
