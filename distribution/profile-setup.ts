import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import { assertDshHost, isPluginUpgrade, supportsDsh } from '../runtime/dsh-compatibility.mjs'
import { componentRelease } from './plugin-environment.js'

export const name = '@pab-iprg/huohuo-dsh'
const profile = 'huohuo'
const webLayers = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
const conflict =
  '已有同名 huohuo Profile，无法确认安装完整。为保护配置和数据，已停止，请检查该 Profile。'
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
export type Release = { version: string; dsh: string; id: string }
export type Run = (args: string[], home: string) => string

function upgradeHint(tarball: string | undefined, version: string) {
  const source = tarball ? '将 pkg 设为本次 .tgz 的绝对路径，' : ''
  const spec = tarball ? '"$pkg"' : name + '@' + version
  return `如需升级，请先停止火火，${source}运行 dsh plugin --profile huohuo add ${spec} --save-exact --ignore-scripts。`
}

export function dsh(args: string[], home: string) {
  const windows = process.platform === 'win32'
  // npm installs dsh.cmd on Windows. Do not send shell metacharacters to cmd.exe.
  if (windows && args.some((arg) => /[&|<>"%!^()\r\n]/.test(arg)))
    throw Error('请将本地安装包放在路径不含命令行特殊字符的目录。')
  const result = spawnSync(
    windows ? (process.env.ComSpec ?? 'cmd.exe') : 'dsh',
    windows ? ['/d', '/s', '/c', 'dsh', ...args] : args,
    {
      env: { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 8 * 1024 * 1024,
    },
  )
  // DSH output can include configuration or registry credentials. Never echo it.
  if (result.error || result.status !== 0) {
    if (args[0] === '--version')
      throw Error('未找到可用的 DSH。请先安装 DSH 和 pnpm，确认 dsh --version 可用。')
    if (result.stderr?.includes('pnpm was not found'))
      throw Error('未找到 pnpm。请先安装 pnpm@10.20.0，确认 pnpm --version 可用后重试。')
    if (
      args.some((arg) => arg.endsWith('.tgz')) &&
      (result.stdout?.includes('ENAMETOOLONG') || result.stderr?.includes('ENAMETOOLONG'))
    )
      throw Error('pnpm 安装路径过长。请把 .tgz 放到路径较短的固定目录，用新路径重试并保留该文件。')
    if (args[0] === 'plugin' && args[3] === 'remove')
      throw Error('无法从 Web 副本中移除火火。请检查 pnpm 和其他插件的安装状态。')
    if (args[0] === 'plugin')
      throw Error('DSH 安装插件失败。请检查 pnpm、安装包及 npm 源连接后重试。')
    throw Error('DSH 无法装配 Web 模板与火火插件，请检查 DSH 版本后重试。')
  }
  return result.stdout
}

export async function inspect(dir: string, expected: 'web' | 'huohuo' = profile) {
  if (!stat(dir)?.isDirectory()) return
  const plugin = join(dir, 'node_modules', name)
  try {
    const manifest = json(join(dir, 'package.json'))
    const layers = manifest.dsh?.profile?.bundles
    if (
      manifest.name !== 'dsh-profile-' + expected ||
      manifest.private !== true ||
      !manifest.dependencies?.[name] ||
      !Array.isArray(layers) ||
      !webLayers.every((layer, i) => layers[i] === layer) ||
      !layers.includes(name)
    )
      return
    const installed = json(join(plugin, 'package.json'))
    const component = await componentRelease(plugin)
    if (
      installed.name === name &&
      typeof installed.version === 'string' &&
      /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(installed.version) &&
      installed.version === component.version &&
      component.files['host.js'] &&
      component.files['cordis.patch.yml']
    )
      return {
        ...component,
        dsh: typeof installed.engines?.dsh === 'string' ? installed.engines.dsh : undefined,
      }
  } catch {
    /* A partial or unreadable installation must never be replaced. */
  }
}

/** Setup only creates a new profile. Updates and removal belong to dsh plugin. */
export async function setupProfile({
  home,
  release,
  tarball,
  run = dsh,
}: {
  home: string
  release: Release
  tarball?: string
  run?: Run
}) {
  const host = assertDshHost(run(['--version'], home).trim(), release.dsh)
  const profiles = join(home, 'profiles'),
    target = join(profiles, profile)
  mkdirSync(profiles, { recursive: true, mode: 0o700 })
  if (!stat(profiles)?.isDirectory()) throw Error('profiles 必须是实际目录，不能是符号链接。')
  function checkMigration() {
    if (
      stat(join(profiles, '.huohuo-migration.json')) ||
      stat(join(profiles, '.huohuo-migrate.lock'))
    )
      throw Error('有迁移正在执行或尚未完成。请先核对 migrate 的结果。')
  }
  checkMigration()
  const installedTarget = stat(target)
  // Migration deliberately leaves the original Web data and host workspace in place.
  const legacyWeb = Boolean(
    stat(join(profiles, 'web/node_modules', name)) ||
      (!installedTarget && stat(join(profiles, 'web/huohuo-data'))),
  )
  if (installedTarget) {
    const installed = await inspect(target)
    if (!installed) throw Error(conflict)
    const update = isPluginUpgrade(installed.version, release.version)
      ? upgradeHint(tarball, release.version)
      : undefined
    if (!supportsDsh(host, installed.dsh)) {
      throw Error(
        `已安装的火火 ${installed.version} 未声明兼容当前 DSH ${host}。已保留原插件、配置与数据。` +
          (update ?? '请先确认有兼容当前 DSH 的新版火火。'),
      )
    }
    return { created: false, version: installed.version, legacyWeb, update }
  }

  // --from-default-profile replaces an existing directory, including all its data.
  // Only ever run it under an empty private DSH_HOME on the target filesystem.
  const stage = mkdtempSync(join(profiles, '.huohuo-setup-'))
  try {
    run([profile, '--from-default-profile', 'web', '--dump-default-config'], stage)
    // pnpm records local tarballs relative to the temporary directory in its lockfile.
    // For local builds keep only the absolute file spec saved in package.json.
    const spec = tarball ? ['--lockfile=false', tarball] : [name + '@' + release.version]
    run(['plugin', '--profile', profile, 'add', '--ignore-scripts', '--save-exact', ...spec], stage)
    const fresh = join(stage, 'profiles', profile)
    const installed = await inspect(fresh)
    if (
      installed?.version !== release.version ||
      installed.id !== release.id ||
      !supportsDsh(host, installed.dsh)
    )
      throw Error('火火安装包校验失败，未启用新 Profile。请用同一版本的完整安装包重试。')
    const output = run([profile, '--dump-default-config'], stage)
    if (!/^- id: webserver\s*$/m.test(output) || !/^- id: huohuo-dsh-connection\s*$/m.test(output))
      throw Error('Web 或火火组件未加载，未启用新 Profile。请检查 DSH 版本后重试。')
    chmodSync(fresh, 0o700)
    checkMigration()
    if (stat(target)) throw Error(conflict)
    renameSync(fresh, target)
    return { created: true, version: release.version, legacyWeb }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
