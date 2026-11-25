import { spawn, execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { atomicJSON, withLock } from './state.js'
import { control } from './control.js'
import { readInstallation } from './install.js'

const exec = promisify(execFile)
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'

export function residentServiceName(home: string) {
  return 'org.huohuo.resident.' + createHash('sha256').update(home).digest('hex').slice(0, 24)
}

// Keep this entry independent of npx's cache. The installation transaction selects
// the active release; managed() rechecks its digest, migration state and instance lock.
export const residentLauncher = String.raw`import { readFile, realpath } from 'node:fs/promises'
import { dirname, join, delimiter } from 'node:path'
import { userInfo } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
const home = await realpath(dirname(dirname(fileURLToPath(import.meta.url))))
const active = JSON.parse(await readFile(join(home, 'installation.json'), 'utf8'))
if (active.format !== 1 || active.home !== home || active.status !== 'ready' ||
    !/^[a-f0-9]{64}$/.test(active.releaseDigest) ||
    !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(active.release?.version)) {
  throw new Error('火火尚无可启动的受管安装')
}
const release = active.release.version + '-' + active.releaseDigest.slice(0, 16)
const runtime = join(home, 'releases', release, 'node_modules/@huohuo/research-agent/lib/distribution/managed.js')
const windows = process.platform === 'win32'
const accountHome = userInfo().homedir
if (windows) process.env.USERPROFILE = accountHome
else process.env.HOME = accountHome
const systemPath = windows ? join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
process.env.PATH = [dirname(process.execPath), systemPath, process.env.PATH].filter(Boolean).join(delimiter)
const { managed } = await import(pathToFileURL(runtime).href)
await managed('start', home, true)
// OS-level stop disables the job before terminating it. While the job remains
// enabled a sidecar exit can resolve managed() normally; Windows retries on failure.
process.exitCode = 1
`

function safePath(path: string) {
  if (!isAbsolute(path) || /[\x00-\x1f\x7f]/.test(path)) throw new Error('常驻服务需要不含控制字符的绝对路径。')
  return path
}

function unitArgument(path: string) {
  // systemd has its own argv parser, specifier expansion and environment expansion.
  return '"' + safePath(path).replace(/[\\"]/g, '\\$&').replaceAll('%', '%%').replaceAll('$', () => '$$') + '"'
}

export function linuxUnit(node: string, launcher: string) {
  return [
    '[Unit]', 'Description=Huohuo investment research service', '',
    '[Service]', 'Type=simple', 'ExecStart=' + unitArgument(node) + ' ' + unitArgument(launcher),
    'Restart=always', 'RestartSec=5', 'TimeoutStopSec=45', 'UMask=0077',
    '', '[Install]', 'WantedBy=default.target', '',
  ].join('\n')
}

function xml(s: string) {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

export function launchDaemon(label: string, owner: string, node: string, launcher: string) {
  if (!/^[a-z0-9.-]+$/.test(label) || !owner || owner === 'root' || /[\x00-\x1f]/.test(owner)) {
    throw new Error('无法核验常驻服务所属的普通用户。')
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '<key>Label</key><string>' + xml(label) + '</string>',
    '<key>UserName</key><string>' + xml(owner) + '</string>',
    '<key>ProgramArguments</key><array><string>' + xml(safePath(node)) + '</string><string>' + xml(safePath(launcher)) + '</string></array>',
    '<key>RunAtLoad</key><true/>',
    '<key>KeepAlive</key><true/>',
    '<key>ThrottleInterval</key><integer>5</integer>',
    '<key>Umask</key><integer>63</integer>',
    '</dict></plist>', '',
  ].join('\n')
}

async function writePrivate(path: string, content: string) {
  const pending = path + '.' + randomUUID() + '.tmp'
  await writeFile(pending, content, { mode: 0o600, flag: 'wx' })
  try { await rename(pending, path) } finally { await rm(pending, { force: true }) }
}

/** Prefer the stable Node installation link to a versioned Cellar binary. */
async function nodeExecutable() {
  const original = await realpath(process.execPath)
  for (const candidate of process.platform === 'win32' ? [] : ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']) {
    if (await realpath(candidate).catch(() => '') === original) return safePath(candidate)
  }
  if (/[\\/]_npx[\\/]/i.test(original)) throw new Error('常驻服务需要已安装在固定目录的 Node.js。')
  return safePath(original)
}

interface Receipt {
  format: 1
  home: string
  platform: string
  node: string
}

async function receipt(home: string): Promise<Receipt | undefined> {
  let data
  try { data = JSON.parse(await readFile(join(home, 'state/resident-service.json'), 'utf8')) }
  catch (e) { if (missing(e)) return; throw e }
  if (data?.format !== 1 || data.home !== home || data.platform !== process.platform || typeof data.node !== 'string') {
    throw new Error('常驻服务的安装记录与当前实例不符。')
  }
  safePath(data.node)
  return data
}

/** This record also covers interrupted OS registration so stop/uninstall can reconcile it. */
export async function hasResidentService(home: string): Promise<boolean> {
  return Boolean(await receipt(home))
}

async function runLinux(operation: 'install' | 'remove', record: Receipt, name: string, launcher: string) {
  const unit = name + '.service'
  const path = join(record.home, 'state', unit)
  const ctl = (...args: string[]) => exec('systemctl', ['--user', ...args], { timeout: 60_000 })
  const uid = String(process.getuid!())
  if (operation === 'install') {
    const linger = () => exec('loginctl', ['show-user', uid, '--property=Linger', '--value'])
    if ((await linger()).stdout.trim() !== 'yes') {
      console.log('正在启用此用户的开机后台服务（systemd linger），系统可能要求授权。')
      await exec('loginctl', ['enable-linger', uid]).catch(() => {
        throw new Error('请让管理员运行 sudo loginctl enable-linger ' + uid + '，然后以当前用户重试。')
      })
      if ((await linger()).stdout.trim() !== 'yes') throw new Error('无法确认 systemd 开机用户服务已启用。')
    }
  }
  const existing = await ctl('show', unit, '--property=FragmentPath', '--value').catch(e => {
    if (e.code === 4) return { stdout: '' }
    throw e
  })
  const fragment = existing.stdout.trim()
  if (fragment && await realpath(fragment) !== path) throw new Error('同名 systemd 服务属于其他安装。')
  if (operation === 'install') {
    await writePrivate(path, linuxUnit(record.node, launcher))
    // An external unit is linked and enabled by absolute path. The target is
    // tied to this home even when the CLI's XDG_CONFIG_HOME has changed.
    await ctl('enable', '--now', path)
    return
  }
  if (fragment) await ctl('disable', '--now', unit)
  await rm(path, { force: true })
  await ctl('daemon-reload')
}

async function sudo(command: string, args: string[], contents?: string) {
  await new Promise<void>((done, fail) => {
    const child = spawn('/usr/bin/sudo', [command, ...args], {
      stdio: [contents === undefined ? 'inherit' : 'pipe', contents === undefined ? 'inherit' : 'ignore', 'inherit'],
    })
    child.once('error', fail)
    child.once('close', code => code === 0 ? done() : fail(new Error('未完成系统服务授权。请用安装火火的普通用户在终端重试。')))
    if (child.stdin) { child.stdin.on('error', fail); child.stdin.end(contents) }
  })
}

async function runMac(operation: 'install' | 'remove', record: Receipt, name: string, launcher: string) {
  const plist = '/Library/LaunchDaemons/' + name + '.plist'
  const definition = launchDaemon(name, userInfo().username, record.node, launcher)
  const existing = await lstat(plist).catch(e => { if (!missing(e)) throw e })
  if (existing && (!existing.isFile() || existing.uid !== 0 || (existing.mode & 0o022) || await readFile(plist, 'utf8') !== definition)) {
    throw new Error('同名 launchd 服务的内容或所有权与当前安装不符。')
  }
  const target = 'system/' + name
  const job = await exec('/bin/launchctl', ['print', target]).then(result => result.stdout, e => {
    // launchctl uses ESRCH or its bootstrap-specific "service not found" exit.
    if (e.code === 3 || e.code === 113) return undefined
    throw e
  })
  if (job !== undefined && !existing) throw new Error('无法核验当前同名 launchd 服务。')
  if (operation === 'install') {
    const disabled = await exec('/bin/launchctl', ['print-disabled', 'system'])
    if (disabled.stdout.split('\n').some(line => {
      const [label, state] = line.trim().split(/\s*=>\s*/)
      return label === '"' + name + '"' && ['true', 'disabled'].includes(state?.replace(/,$/, ''))
    })) await sudo('/bin/launchctl', ['enable', target])
    if (job !== undefined) {
      if (!/^\s*state = running\s*$/m.test(job)) await sudo('/bin/launchctl', ['kickstart', target])
      return
    }
    console.log('macOS 需要管理员授权以安装开机服务。火火以你的普通用户身份运行。')
    // The elevated process receives the generated XML on stdin. It never
    // copies a mutable, user-owned plist into a root execution domain.
    if (!existing) {
      const temporary = plist + '.' + randomUUID() + '.tmp'
      try {
        await sudo('/usr/bin/tee', [temporary], definition)
        await sudo('/bin/chmod', ['0644', temporary])
        await sudo('/bin/mv', [temporary, plist])
      } finally {
        if (await lstat(temporary).catch(e => { if (!missing(e)) throw e })) await sudo('/bin/rm', [temporary])
      }
    }
    await sudo('/bin/launchctl', ['bootstrap', 'system', plist])
    return
  }
  if (job !== undefined) await sudo('/bin/launchctl', ['bootout', target])
  if (existing) await sudo('/bin/rm', [plist])
}

type WindowsOperation = 'install' | 'disable' | 'remove'
export function windowsTaskScript(operation: WindowsOperation, name: string, node: string, launcher: string, home: string) {
  const payload = Buffer.from(JSON.stringify({ operation, name, node, launcher, home })).toString('base64')
  return String.raw`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$d=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}'))|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if ($sid -in @('S-1-5-18','S-1-5-19','S-1-5-20')) { throw 'Use the installation owner account' }
$arg='"'+$d.launcher+'"'
$task=Get-ScheduledTask -TaskPath '\' -ErrorAction Stop | Where-Object TaskName -eq $d.name
$taskSid=if($task){
  if($task.Principal.UserId -like 'S-1-*'){$task.Principal.UserId}
  else{([Security.Principal.NTAccount]::new($task.Principal.UserId)).Translate([Security.Principal.SecurityIdentifier]).Value}
}
if($task -and ($task.Description -ne $d.name -or $taskSid -ne $sid -or
  @($task.Actions).Length -ne 1 -or $task.Actions[0].Execute -ne $d.node -or $task.Actions[0].Arguments -ne $arg)) {
  throw 'Existing task ownership or action did not match'
}
if($d.operation -eq 'install'){
  if(!$task){
    # Let Windows authenticate the owner in its native terminal prompt. The
    # password never enters Node, the task XML or a child process argument.
    $scheduler=New-Object -ComObject 'Schedule.Service'
    $scheduler.Connect()
    $def=$scheduler.NewTask(0)
    $def.RegistrationInfo.Description=$d.name
    $def.Principal.UserId=$sid
    $def.Principal.LogonType=1 # TASK_LOGON_PASSWORD supports unattended network access
    $def.Principal.RunLevel=0 # TASK_RUNLEVEL_LUA
    $null=$def.Triggers.Create(8) # TASK_TRIGGER_BOOT
    $action=$def.Actions.Create(0)
    $action.Path=$d.node
    $action.Arguments=$arg
    $action.WorkingDirectory=$d.home
    $def.Settings.DisallowStartIfOnBatteries=$false
    $def.Settings.StopIfGoingOnBatteries=$false
    $def.Settings.StartWhenAvailable=$true
    $def.Settings.ExecutionTimeLimit='PT0S'
    $def.Settings.RestartInterval='PT1M'
    $def.Settings.RestartCount=999
    $xml=Join-Path $d.home ('state/task-'+[guid]::NewGuid()+'.xml')
    try {
      [IO.File]::WriteAllText($xml,$def.XmlText,[Text.Encoding]::Unicode)
      $account=[Security.Principal.WindowsIdentity]::GetCurrent().Name
      & "$env:SystemRoot\System32\schtasks.exe" /Create /TN $d.name /XML $xml /RU $account /RP '*'
      if($LASTEXITCODE -ne 0){throw 'Windows did not register the boot task'}
    } finally {Remove-Item -LiteralPath $xml -ErrorAction SilentlyContinue}
  }
  Enable-ScheduledTask -TaskName $d.name -TaskPath '\' | Out-Null
  if((Get-ScheduledTask -TaskName $d.name -TaskPath '\').State -ne 'Running'){Start-ScheduledTask -TaskName $d.name -TaskPath '\'}
}elseif($d.operation -eq 'disable'){
  if(!$task){'missing';exit 0}
  $running=($task.State -eq 'Running')
  Disable-ScheduledTask -TaskName $d.name -TaskPath '\' | Out-Null
  if($running){'running'}else{'idle'}
}elseif($task){
  Stop-ScheduledTask -TaskName $d.name -TaskPath '\'
  Unregister-ScheduledTask -TaskName $d.name -TaskPath '\' -Confirm:$false
}
`
}

async function windowsTask(operation: WindowsOperation, record: Receipt, name: string, launcher: string) {
  const script = windowsTaskScript(operation, name, record.node, launcher, record.home)
  const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
  try {
    const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
    if (operation === 'install') {
      await new Promise<void>((done, fail) => {
        const child = spawn(ps, args, { stdio: 'inherit' })
        child.once('error', fail)
        child.once('close', code => code === 0 ? done() : fail(new Error('Windows 未完成开机任务注册。')))
      })
      return ''
    }
    const { stdout } = await exec(ps, args, { windowsHide: true, timeout: 60_000 })
    return stdout.trim()
  } catch (e) {
    throw new Error('Windows 计划任务操作失败。请使用安装火火的同一账户，以管理员身份打开终端重试。', { cause: e })
  }
}

async function configure(operation: 'install' | 'remove', record: Receipt) {
  const name = residentServiceName(record.home)
  const launcher = join(record.home, 'state/resident.mjs')
  if (process.platform === 'darwin') return runMac(operation, record, name, launcher)
  if (process.platform === 'linux') return runLinux(operation, record, name, launcher)
  if (process.platform === 'win32') {
    if (operation === 'install') { await windowsTask('install', record, name, launcher); return }
    if (await windowsTask('disable', record, name, launcher) === 'running') {
      const active = await readInstallation(record.home)
      if (active && await control(record.home, active.releaseDigest, 'stop')) {
        const until = Date.now() + 35_000
        while (await control(record.home, active.releaseDigest, 'status')) {
          if (Date.now() >= until) throw new Error('火火还在停止，稍后重试。')
          await delay(200)
        }
      }
    }
    await windowsTask('remove', record, name, launcher)
    return
  }
  throw new Error('此系统尚无火火常驻服务适配。')
}

export async function installResidentService(home: string): Promise<void> {
  home = safePath(await realpath(home))
  if (process.getuid?.() === 0) throw new Error('请使用火火实例所属的普通用户注册后台服务。')
  await mkdir(join(home, 'state'), { recursive: true, mode: 0o700 })
  await withLock(join(home, 'state/resident-service.lock'), async () => {
    const record = await receipt(home) ?? { format: 1, home, platform: process.platform, node: await nodeExecutable() } as const
    // Journal before touching the OS, allowing interrupted installs to be retried or removed.
    await atomicJSON(join(home, 'state/resident-service.json'), record)
    await writePrivate(join(home, 'state/resident.mjs'), residentLauncher)
    await configure('install', record)
  })
}

export async function removeResidentService(home: string): Promise<void> {
  if (!await hasResidentService(home)) return
  await withLock(join(home, 'state/resident-service.lock'), async () => {
    const record = await receipt(home)
    if (!record) return
    await configure('remove', record)
    await rm(join(home, 'state/resident.mjs'), { force: true })
    await rm(join(home, 'state/resident-service.json'), { force: true })
  })
}
