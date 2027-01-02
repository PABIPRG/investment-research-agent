#!/usr/bin/env node
import { lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { name } from './profile-setup.js'
import { installProfile } from './profile-install.js'
import { migrateProfile } from './profile-migration.js'

const usage = `用法：
  npx ${name}@latest setup
  npx ${name}@latest update
  npx ${name}@latest migrate [--yes]
本地包可在命令后加 --tarball <文件.tgz>。
setup 安装并准备独立的 huohuo Profile。停止火火后用 update 准备依赖并升级。
migrate 将旧 web 安装迁入 huohuo，找不到旧安装时退出。
停止所有使用同一 DSH_HOME 的进程后再迁移。--yes 表示已确认备份并切换。
启动火火请运行 dsh huohuo，启动原生 DSH Web 请运行 dsh web。`

async function main([command, ...args]: string[]) {
  if (args.length === 0 && ['--help', '-h'].includes(command)) return console.log(usage)
  if (command !== 'setup' && command !== 'update' && command !== 'migrate') throw Error(usage)
  let tarball: string | undefined
  let yes = false
  while (args.length) {
    const arg = args.shift()
    if (command === 'migrate' && arg === '--yes' && !yes) yes = true
    else if (arg === '--tarball' && !tarball && args[0]?.endsWith('.tgz')) {
      tarball = resolve(args.shift()!)
      if (!lstatSync(tarball, { throwIfNoEntry: false })?.isFile())
        throw Error('请指定实际存在的本地 .tgz 安装包。')
    } else throw Error(usage)
  }
  const options = {
    home: resolveDshHome(),
    tarball,
    report: (message: string) => console.log(message),
  }
  if (command === 'migrate') {
    const json = (file: string) => JSON.parse(readFileSync(join(import.meta.dirname, file), 'utf8'))
    const pkg = json('package.json')
    const component = json('component-release.json')
    if (pkg.name !== name || pkg.version !== component.version)
      throw Error('火火安装包不完整，请重新获取安装包。')
    const result = await migrateProfile({
      ...options,
      release: { version: pkg.version, dsh: pkg.engines?.dsh, id: component.id },
      confirm: async (version) => {
        console.log('检测到 web 中的火火 ' + version + '。请先停止使用此 DSH_HOME 的所有进程。')
        console.log('本次 DSH 数据目录为 ' + JSON.stringify(options.home))
        console.log(
          '将备份整个 DSH 数据目录，把火火迁入 huohuo，再从 web 移除火火插件。旧数据保留。',
        )
        console.log('新环境启动后，已有的委托和提醒可继续执行。')
        if (yes) return true
        if (!process.stdin.isTTY)
          throw Error('未确认，已退出。请在交互终端确认，或核对后使用 migrate --yes。')
        const term = createInterface({ input: process.stdin, output: process.stdout })
        try {
          return /^(y|yes|是)$/i.test((await term.question('确认迁移？[y/N] ')).trim())
        } finally {
          term.close()
        }
      },
    })
    if (result.status === 'not-legacy')
      return console.log('未检测到 web 中启用的旧版火火，无需迁移，未作更改。')
    if (result.status === 'cancelled') return console.log('已取消迁移，未作更改。')
    console.log('迁移完成。用 dsh huohuo 启动火火，用 dsh web 启动原生 DSH Web。')
    console.log('请用本次启动打印的完整认证地址核对业务记录。请保留备份和原 Web 数据目录。')
    return
  }
  console.log('正在检查 DSH 和独立的 huohuo Profile…')
  const controller = new AbortController()
  const cancel = () => controller.abort()
  process.on('SIGINT', cancel)
  process.on('SIGTERM', cancel)
  let result
  try {
    result = await installProfile({
      ...options,
      operation: command,
      packageDirectory: import.meta.dirname,
      signal: controller.signal,
    })
  } catch (error) {
    if (error === controller.signal.reason) throw Error('已取消准备。')
    throw error
  } finally {
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
  }
  if (result?.legacyWeb)
    console.log(
      '检测到 web 中的火火插件或数据。setup 未迁移记录。若仍使用旧安装，请在首次启动独立火火前运行 migrate。',
    )
  console.log('启动独立的火火请运行 dsh huohuo。打开本次启动打印的完整认证地址。')
}

try {
  await main(process.argv.slice(2))
} catch (error) {
  console.error(
    error instanceof Error && !('code' in error) && !(error instanceof SyntaxError)
      ? error.message
      : '无法准备 huohuo Profile，请检查 DSH_HOME、磁盘空间及目录权限。',
  )
  process.exitCode = 1
}
