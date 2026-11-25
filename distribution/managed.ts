#!/usr/bin/env node
/** Installed runtime adapter. Bootstrap never imports Agent/sidecar modules into the lightweight entry. */
import { access, readFile, readdir, rm, copyFile, rename, mkdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { createHash } from 'node:crypto'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readInstallation, installationPaths } from './bootstrap/install.js'
import { atomicJSON, withLock, acquireLock } from './bootstrap/state.js'
import { initInstance, readInstance, repairInstance, ensureInstalled, packageRoot, installWorker, runProcess, validateWorkerUpgrade } from './instance.js'
import { installChat, validateChatUpgrade, launchChat, stopChat, checkChatPort } from './chat.js'
import { serve } from './cli.js'
import { readResidentMode } from './bootstrap/resident-mode.js'
import { startPairingServer } from './pairing-server.js'
import { startControl, openBrowser } from './bootstrap/control.js'
import { validateStrategyUpgrade } from './strategy-profile.js'
import { upgradeJournal, assertCompatibleUpgrade } from './bootstrap/maintenance.js'
import { directoryDigest } from './assembly-digest.js'
import { selectDshHost, type HostBinding } from './dsh-host.js'
import { verifyDshSettings } from './dsh-settings-check.js'
export { directoryDigest } from './assembly-digest.js'

export const profileDigest = (root: string) => directoryDigest(root, ['product/bundle', 'product/profile', 'product/skills', 'ui'])

async function freePort(): Promise<number> {
  const server = createServer()
  return new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') { server.close(); fail(new Error('未取得本机端口')); return }
      server.close(error => error ? fail(error) : done(address.port))
    })
  })
}

export async function managed(command: string, home: string, noOpen = false): Promise<void> {
  home = resolve(home)
  const record = await readInstallation(home, ['prepare-upgrade', 'migrate-upgrade', 'verify-upgrade'].includes(command) ? 'state/upgrade-target.json' : 'installation.json')
  if (!record) throw new Error('没有持久安装记录')
  const paths = installationPaths(home, record.release)
  if (resolve(packageRoot) !== paths.runtime) throw new Error('运行器与固定发行绑定不符')
  if (await profileDigest(packageRoot) !== record.release.profilesSha256) throw new Error('发行模板摘要不符')
  if (await directoryDigest(packageRoot, ['sidecar/huohuo/research_partner/migrations']) !== record.release.schema.migrationsSha256) throw new Error('数据库迁移装配摘要不符')
  const migrations = join(packageRoot, 'sidecar/huohuo/research_partner/migrations')
  if (Object.keys(record.release.schema.files).sort().join('\n') !== (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort().join('\n')) throw new Error('迁移文件集合不符')
  for (const [name, sha] of Object.entries(record.release.schema.files)) {
    if (createHash('sha256').update(await readFile(join(migrations, name))).digest('hex') !== sha) throw new Error('单项迁移文件摘要不符')
  }
  const directory = join(home, 'instances/default')
  const python = join(paths.environment, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  const portsFile = join(home, 'state/default-ports.json')
  const bindHost = async (config: Awaited<ReturnType<typeof readInstance>>) => {
    let saved: HostBinding | undefined
    try {
      saved = JSON.parse(await readFile(join(home, 'state/dsh-host.json'), 'utf8'))
      if (saved?.format !== 1 || !['reused','managed'].includes(saved.mode)) throw new Error('DSH 宿主绑定不兼容')
    } catch (error: any) { if (error.code !== 'ENOENT') throw error }
    const binding = await selectDshHost(join(config.dsh_home, 'profiles/huohuo-chat'), record.release.dsh.assemblySha256, saved)
    binding.profiles = { chat: binding.bin,
      worker: join(config.dsh_home, 'profiles/huohuo-worker/node_modules/@deepseek-ai/dsh/lib/bin.js'),
      strategy: join(config.dsh_home, 'profiles/huohuo-strategy-worker/node_modules/@deepseek-ai/dsh/lib/bin.js') }
    const bound = { ...config, dsh_bin: binding.bin, dsh_bins: binding.profiles }
    await atomicJSON(join(home, 'state/dsh-host.json'), binding)
    await atomicJSON(join(directory, 'instance.json'), bound)
    console.log(binding.reason)
    return bound
  }
  if (command === 'prepare-upgrade') {
    const previous = await readInstallation(home)
    if (!previous) throw new Error('缺少原发行绑定')
    assertCompatibleUpgrade(previous.release, record.release)
    const config = await readInstance(directory)
    await validateChatUpgrade(config); await validateStrategyUpgrade(config); await validateWorkerUpgrade(config)
    const initialization = JSON.parse(await readFile(join(directory, 'initialization.json'), 'utf8'))
    if (initialization.version !== 1) throw new Error('初始化记录不兼容')
    await copyFile(paths.archive, join(directory, 'product.upgrade-pending.tgz'))
    await rename(join(directory, 'product.upgrade-pending.tgz'), join(directory, 'product.tgz'))
    const next = { ...config, python, release_digest: record.releaseDigest }
    await atomicJSON(join(directory, 'instance.json'), next)
    await installWorker(next, true); await installChat(next, true)
    await atomicJSON(join(directory, 'initialization.json'), { ...initialization, prepared_python: python,
      package_sha256: record.release.runtime.sha256, stage: 'complete', status: 'complete' })
    await bindHost(next)
    return
  }
  if (command === 'prepare') {
    let exists = false
    try { await access(directory); exists = true } catch (e: any) { if (e.code !== 'ENOENT') throw e }
    if (exists) {
      const config = await readInstance(directory)
      if (config.python !== python) throw new Error('已有实例的 Python 绑定不同，不能覆盖')
      await repairInstance(directory)
    } else {
      const port = await freePort()
      await initInstance(directory, paths.archive, port, python, join(home, 'cache/npm'))
    }
    await installChat(await readInstance(directory))
    const bound = await readInstance(directory)
    await bindHost({ ...bound, release_digest: record.releaseDigest })
    try { await access(portsFile) } catch (e: any) {
      if (e.code !== 'ENOENT') throw e
      await atomicJSON(portsFile, { format: 1, web: await freePort() })
    }
    return
  }
  let config = await readInstance(directory)
  if (config.python !== python || config.dsh_home !== join(directory, 'dsh') || config.database !== join(directory, 'business.sqlite3')) throw new Error('实例路径与安装绑定不符')
  if (config.npm_cache !== join(home, 'cache/npm')) throw new Error('实例缓存与受管安装绑定不符')
  if (config.release_digest !== record.releaseDigest) throw new Error('实例与固定发行绑定不符')
  if (command === 'backup') {
    const journal = JSON.parse(await readFile(join(home, 'state/upgrade.json'), 'utf8'))
    if (journal.format !== 1 || journal.from !== record.releaseDigest || typeof journal.backup !== 'string'
      || !journal.backup.startsWith(join(home, 'backups') + sep)) throw new Error('升级备份绑定无效')
    await runProcess(python, ['-c', backupProgram, directory, journal.backup, journal.to], home)
    return
  }
  if (command === 'uninstall-programs') {
    await validateChatUpgrade(config); await validateStrategyUpgrade(config); await validateWorkerUpgrade(config)
    for (const name of ['huohuo-chat', 'huohuo-worker', 'huohuo-strategy-worker']) {
      await rm(join(config.dsh_home, 'profiles', name, 'node_modules'), { recursive: true, force: true })
    }
    return
  }
  await ensureInstalled(config)
  await validateChatUpgrade(config)
  await access(join(config.dsh_home, 'profiles/huohuo-chat/node_modules/@deepseek-ai/dsh/lib/bin.js'))
  if (command === 'verify') return
  if (command === 'migrate-upgrade') {
    const stop = new AbortController()
    await serve(config, join(directory, 'instance.json'), stop.signal, async () => { stop.abort() })
    return
  }
  if (command === 'verify-live' || command === 'verify-upgrade') {
    config = await bindHost(config)
    const ports = JSON.parse(await readFile(portsFile, 'utf8'))
    const stop = new AbortController()
    let chat: Awaited<ReturnType<typeof launchChat>> | undefined
    try {
      await serve(config, join(directory, 'instance.json'), stop.signal, async () => {
        let authenticated = ''
        chat = await launchChat(config, ports.web, true, url => { authenticated = url })
        await verifyDshSettings(authenticated, config)
        await stopChat(chat); stop.abort()
      })
    } finally { stop.abort(); if (chat) await stopChat(chat) }
    return
  }
  if (command !== 'start') throw new Error('不支持的受管运行命令')
  const pending = await upgradeJournal(home)
  if (pending && pending.stage !== 'complete') throw new Error('升级事务未对账，拒绝普通启动')
  if (record.status !== 'ready') throw new Error('安装尚未通过完整校验')
  const ports = JSON.parse(await readFile(portsFile, 'utf8'))
  if (ports.format !== 1) throw new Error('实例端口记录不兼容')
  let releaseRun: (() => Promise<void>) | undefined
  await withLock(join(home, 'state/install.lock'), async () => {
    if ((await readInstallation(home))?.releaseDigest !== record.releaseDigest) throw new Error('启动前发行绑定已变化')
    config = await bindHost(config)
    releaseRun = await acquireLock(join(home, 'state/default-run.lock'))
  })
  try {
    await checkChatPort(config.port); await checkChatPort(ports.web)
    let chat: Awaited<ReturnType<typeof launchChat>> | undefined
    let closeControl: (() => Promise<void>) | undefined
    let webFailed = false
    let gateway: Awaited<ReturnType<typeof startPairingServer>> | undefined
    const stop = new AbortController()
    try {
      await serve(config, join(directory, 'instance.json'), stop.signal, async () => {
        let authenticated = ''
        chat = await launchChat(config, ports.web, true, url => { authenticated = url })
        if (process.env.HUOHUO_PRIVATE_AUTH_HANDOFF === '1') {
          await atomicJSON(join(home, 'state/auth-handoff.json'), { pid: process.pid, principal: config.principal,
            releaseDigest: record.releaseDigest, url: authenticated })
        }
        const open = async () => {
          if (!chat || chat.exitCode !== null || chat.signalCode !== null) throw new Error('聊天进程已退出')
          await openBrowser(authenticated)
        }
        const mode = await readResidentMode(home)
        if (mode) chat.once('exit', () => {
          if (!stop.signal.aborted) { webFailed = true; stop.abort() }
        })
        if (mode?.mode === 'server') gateway = await startPairingServer(home, mode, config)
        closeControl = await startControl(home, record.releaseDigest, { open, stop: () => stop.abort(),
          ...(gateway && { revoke: gateway.revokeAll }),
          links: pairing => ({ web: authenticated, ...(pairing && gateway && { pairing: gateway.link() }) }) })
        if (!noOpen) {
          try { await open() } catch {
            console.error('浏览器打开失败；服务已保留。可在此私密终端重新打开当前入口。')
            if (process.stdout.isTTY) console.log(authenticated)
          }
        } else if (process.stdout.isTTY) console.log(authenticated)
        console.log('火火服务已启动；浏览器打开请求不代表页面已加载。聊天与后台模型需分别在设置中核验。')
      })
      if (webFailed) throw new Error('火火网页进程退出，常驻管理器将重新启动实例。')
    } finally {
      stop.abort(); await closeControl?.(); await gateway?.close(); if (chat) await stopChat(chat)
      if (process.env.HUOHUO_PRIVATE_AUTH_HANDOFF === '1') await rm(join(home, 'state/auth-handoff.json'), { force: true })
    }
  } finally { await releaseRun?.() }
}

export const backupProgram = String.raw`
import hashlib,json,os,pathlib,shutil,sqlite3,sys,uuid
source,target=map(pathlib.Path,sys.argv[1:3]);request=sys.argv[3]
def sha(path):
 with path.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()
if target.exists():
 if (target/'backup-manifest.json').exists():
  report=json.loads((target/'backup-manifest.json').read_text())
  if report['request']!=request or report['source']!=str(source):raise RuntimeError('备份归属不符')
  for f in report['files']:
   relative=pathlib.Path(f['path'])
   if relative.is_absolute() or '..' in relative.parts:raise RuntimeError('备份路径无效')
   if sha(target/relative)!=f['sha256']:raise RuntimeError('备份校验失败')
  sys.exit(0)
 owner=json.loads((target/'.backup-in-progress.json').read_text())
 if owner!={'request':request,'source':str(source)}:raise RuntimeError('不接管未知备份目录')
 target.rename(target.with_name(target.name+'.incomplete-'+str(uuid.uuid4())))
target.mkdir(mode=0o700,parents=True)
(target/'.backup-in-progress.json').write_text(json.dumps({'request':request,'source':str(source)}))
(target/'.backup-in-progress.json').chmod(0o600)
files=[]
for root,dirs,names in os.walk(source,followlinks=False):
 dirs[:]=sorted(d for d in dirs if d not in ('node_modules','cache','python','__pycache__'))
 if any((pathlib.Path(root)/d).is_symlink() for d in dirs):raise RuntimeError('实例备份不接管未知目录链接')
 for name in sorted(names):
  item=pathlib.Path(root)/name
  if item.is_symlink():raise RuntimeError('实例备份不接管未知符号链接')
  if name.endswith(('-wal','-shm')):continue
  out=target/item.relative_to(source);out.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
  with item.open('rb') as stream:sqlite=stream.read(16)==bytes.fromhex('53514c69746520666f726d6174203300')
  if sqlite:
   src=sqlite3.connect(item.as_uri()+'?mode=ro',uri=True);dst=sqlite3.connect(out)
   try:
    src.backup(dst)
    if dst.execute('PRAGMA integrity_check').fetchone()[0]!='ok':raise RuntimeError('SQLite 备份不可读')
   finally:src.close();dst.close()
  else:shutil.copyfile(item,out)
  out.chmod(0o600)
  with out.open('rb') as stream:os.fsync(stream.fileno())
  files.append({'path':str(item.relative_to(source)),'sha256':sha(out),'sqlite':sqlite})
  if len(files)>200000:raise RuntimeError('备份文件数超出已支持范围')
with (target/'backup-manifest.json').open('x') as stream:
 json.dump({'format':1,'request':request,'source':str(source),'files':files},stream);stream.flush();os.fsync(stream.fileno())
(target/'backup-manifest.json').chmod(0o600)
`

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  managed(process.argv[2], process.argv[3], process.argv.includes('--no-open')).catch(error => {
    console.error(error instanceof Error ? error.message : '受管运行失败'); process.exitCode = 1
  })
}
