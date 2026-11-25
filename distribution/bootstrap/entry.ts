#!/usr/bin/env node
import { open, readFile, realpath } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { install, installationPaths, readInstallation, run, assertHostCompatible, canRefreshPreflight } from './install.js'
import { control, openCurrentWeb } from './control.js'
import { withLock } from './state.js'
import { readResidentMode, serverMode } from './resident-mode.js'
import { startResident, stopResident } from './resident.js'
import { upgrade, uninstall, upgradeJournal } from './maintenance.js'
import { selectRelease } from './catalog.js'
import type { Release } from './release.js'
import { installUI } from './install-ui.js'
import { showStatus } from './status-ui.js'
import { assetsDirectory, bundledAssetPath } from './assets.js'

export function artifactSource(source: Release | undefined, directory?: string, home?: string): typeof fetch {
  return async (url, options) => {
    const bundled = /^https:\/\/bundled\.invalid\/([a-f0-9]{64})\.tgz$/.exec(String(url))
    if (!directory && !bundled) return fetch(url, options)
    const artifact = source && [source.runtime, source.python, source.pythonDependencies].find(item => item.url === String(url))
    const sha256 = bundled?.[1] ?? artifact?.sha256
    if (!sha256) throw new Error('本机产物目录缺少该固定发行资源')
    const path = !directory && bundled && source && artifact && home
      ? await bundledAssetPath(source, artifact, home, { entryURL: import.meta.url, signal: options?.signal ?? undefined, progress: message => console.log(message) })
      : join(directory ?? await assetsDirectory(source, import.meta.url), sha256 + '.tgz')
    const file = await open(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' && bundled) throw new Error('缺少上次安装使用的文件。请用上次安装时的版本继续。')
      throw error
    })
    return new Response(Readable.toWeb(file.createReadStream({ signal: options?.signal ?? undefined })) as ReadableStream)
  }
}

export async function main(args: string[] = process.argv.slice(2)): Promise<void> {
  let home = join(homedir(), '.huohuo'), noOpen = false, assumeYes = false, watch = false, command = 'start'
  let releaseFile: string | undefined, artifactDirectory: string | undefined
  let address: string | undefined, port: number | undefined
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--home') { if (!args[i + 1]) throw new Error('--home 需要目录'); home = resolve(args[++i]) }
    else if (args[i] === '--release' || args[i] === '--artifacts') {
      const option = args[i]
      if (!args[i + 1]) throw new Error(`${option} 需要本机路径`)
      if (option === '--release') releaseFile = resolve(args[++i]); else artifactDirectory = resolve(args[++i])
    }
    else if (args[i] === '--address') { address = args[++i]; if (!address) throw new Error('--address 需要服务器的局域网 IPv4 地址') }
    else if (args[i] === '--port') { port = Number(args[++i]); if (!Number.isInteger(port)) throw new Error('--port 需要端口号') }
    else if (args[i] === '--no-open') noOpen = true
    else if (args[i] === '--yes') assumeYes = true
    else if (args[i] === '--watch') watch = true
    else if (args[i] === '--version') {
      const packageFile = join(dirname(fileURLToPath(import.meta.url)), 'package.json')
      const manifest = JSON.parse(await readFile(packageFile, 'utf8'))
      console.log(`${manifest.name} ${manifest.version}${manifest.private ? '（本地候选）' : ''}`)
      return
    }
    else if (['start', 'local', 'server', 'status', 'doctor', 'stop', 'upgrade', 'uninstall', 'unpair-all'].includes(args[i])) command = args[i]
    else throw new Error('用法：huohuo [local|server|start|status|doctor|stop|upgrade|uninstall] [--home 目录] [--no-open]')
  }
  if ((address !== undefined || port !== undefined) && command !== 'server') throw new Error('--address、--port 仅用于 server')
  if (watch && command !== 'status') throw new Error('--watch 请与 status 一起使用')
  // Canonicalize an existing home; install canonicalizes it after creation as well.
  try { home = await realpath(home) } catch (e: any) { if (e.code !== 'ENOENT') throw e }
  if (command === 'status') return showStatus(home, watch)
  let record = await readInstallation(home)
  const labels: Record<string,string> = { preflight: '检查本机环境', download: '下载固定发行资源',
    'install-runtime': '准备 Python 运行环境', 'install-dependencies': '安装火火与固定依赖',
    'assemble-profiles': '配置对话与后台研究', verify: '检查安装结果',
    'recheck-preflight-release': '上次停在安装前检查，本次按当前安装包重新检查',
    'resume-current-package': '上次安装尚未写入运行环境，将使用当前版本重新检查' }
  const installStages = ['preflight', 'download', 'install-runtime', 'install-dependencies', 'assemble-profiles', 'verify']
  const progress = (stage: string) => {
    const index = ['start', 'local', 'server'].includes(command) ? installStages.indexOf(stage) : -1
    const step = index < 0 ? '' : `[${index + 1}/${installStages.length}] `
    console.log(`火火：${step}${labels[stage] ?? stage}`)
  }
  const ui = installUI(assumeYes)
  if (command === 'upgrade') {
    if (!record) throw new Error('这个目录还没有火火安装记录。首次安装请使用 start 或省略命令。若之前用过 --home，请指定原来的目录。')
    const candidate = selectRelease(JSON.parse(await readFile(releaseFile ?? join(dirname(fileURLToPath(import.meta.url)), 'release.json'), 'utf8')))
    const foreground = await withLock(join(home, 'state/resident-operation.lock'), async () => {
      const mode = await readResidentMode(home)
      await upgrade(home, candidate, { fetcher: artifactSource(candidate, artifactDirectory, home), progress, ...ui,
        suspendService: mode ? () => stopResident(home, true).then(() => {}) : undefined })
      const current = (await readInstallation(home))!
      if (mode) { await startResident(current, mode, noOpen); return }
      if (!await control(home, current.releaseDigest, noOpen ? 'status' : 'open')) return current
    })
    if (foreground) await run(process.execPath, [join(installationPaths(home, foreground.release).runtime, 'lib/distribution/managed.js'), 'start', home, ...(noOpen ? ['--no-open'] : [])], home, process.env, () => control(home, foreground.releaseDigest, 'stop'))
    return
  }
  if (command === 'uninstall' || command === 'stop') {
    if (!record) throw new Error('没有可核验的本机安装记录。')
    const installed = record
    await withLock(join(home, 'state/resident-operation.lock'), async () => {
      if (command === 'uninstall') {
        await uninstall(home, { progress, suspendService: () => stopResident(home).then(() => {}) }); return
      }
      const resident = await stopResident(home)
      if (!resident && !await control(home, installed.releaseDigest, 'stop')) throw new Error('没有可核验的本机运行控制入口；未向任何 PID 发送信号')
      console.log(resident ? '火火后台服务已停止，开机自启已关闭。' : '已请求原终端正常停止本实例')
    })
    return
  }
  if (command === 'unpair-all') {
    if (!record || !(await control(home, record.releaseDigest, 'unpair-all'))) throw new Error('请先启动服务器模式。')
    console.log('已撤销所有设备配对。需要连接的 DSH 可使用新的配对链接。')
    return
  }
  if (command === 'doctor') {
    if (!record) { console.log(JSON.stringify({ status: 'unknown', reason: '尚无持久安装', home })); return }
    console.log(JSON.stringify({ home, version: record.release.version, installation: record.status, stage: record.stage,
      upgrade: await upgradeJournal(home) }, null, 2))
    return
  }
  const pending = await upgradeJournal(home)
  if (pending && pending.stage !== 'complete') throw new Error('升级尚未对账；请继续同一固定发行的 upgrade，不会自动切回旧程序或覆盖新数据')
  if (record?.status === 'ready') {
    assertHostCompatible(record.release)
    if (command === 'start' && await readResidentMode(home)) {
      const active = noOpen ? await control(home, record.releaseDigest, 'status') : await openCurrentWeb(home, record.releaseDigest)
      if (active) { console.log(noOpen ? '火火正在后台运行。' : '已打开本机火火。'); return }
      throw new Error('请使用原来的 local 或 server 命令恢复常驻。')
    }
    if (command === 'start' && await control(home, record.releaseDigest, noOpen ? 'status' : 'open')) { console.log(noOpen ? '当前实例已在运行' : '已请求当前实例打开认证页面'); return }
    const runtime = installationPaths(home, record.release).runtime
    // A missing runtime is repairable; configuration errors and unknown formats never trigger a new install.
    try { await readFile(join(runtime, 'lib/distribution/managed.js')) }
    catch (e: any) { if (e.code !== 'ENOENT') throw e; record = undefined }
  }
  if (!record || record.status !== 'ready') {
    const persisted = await readInstallation(home)
    let source = persisted?.release
    if (!source || canRefreshPreflight(persisted)) {
      let catalog: unknown = null
      try { catalog = JSON.parse(await readFile(releaseFile ?? join(dirname(fileURLToPath(import.meta.url)), 'release.json'), 'utf8')) }
      catch (e: any) { if (e.code !== 'ENOENT') throw e }
      source = selectRelease(catalog)
    }
    // Explicit local artifact acceptance path. Content-addressed files still pass the exact same release checksums.
    const fetcher = artifactSource(source, artifactDirectory, home)
    record = await install(home, source, { fetcher, progress, ...ui })
  }
  // A fresh install resolves the directory after creating it, including macOS /var aliases.
  const installedHome = record.home
  if (command === 'local' || command === 'server') {
    const installed = record
    await withLock(join(installedHome, 'state/resident-operation.lock'), async () => {
      const previous = await readResidentMode(installedHome)
      const mode = command === 'local' ? { mode: 'local' as const } :
        serverMode(address ?? (previous?.mode === 'server' ? previous.address : undefined),
          port ?? (previous?.mode === 'server' ? previous.port : undefined))
      await startResident(installed, mode, noOpen)
    })
    return
  }
  if (await readResidentMode(installedHome)) throw new Error('此安装已配置常驻，请使用 local 或 server 继续启动，或运行 stop 关闭常驻。')
  await run(process.execPath, [join(installationPaths(installedHome, record.release).runtime, 'lib/distribution/managed.js'), 'start', installedHome, ...(noOpen ? ['--no-open'] : [])], installedHome, process.env, () => control(installedHome, record.releaseDigest, 'stop'))
}

if (process.argv[1] && await realpath(resolve(process.argv[1])).catch(() => '') === await realpath(fileURLToPath(import.meta.url))) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : '安装或启动失败')
    if (error?.code !== 'INSTALL_CANCELLED') process.exitCode = 1
  })
}
