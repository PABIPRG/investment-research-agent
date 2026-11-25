import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const MAX_OUTPUT = 8 * 1024 * 1024
const prelude = "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);"
const sidPattern = /^S-\d+(?:-\d+){1,15}$/
export interface WindowsResourceSnapshot {
  availableBytes: number
  processes: { pid: number; parent: number; rss: number }[]
}

/** Only static application scripts and validated numeric PIDs reach this runner.
 * Calling PowerShell directly avoids cmd.exe argument interpolation and requires
 * neither a user profile, third-party shell nor a changed execution policy. */
async function powershell(script: string): Promise<string> {
  if (process.platform !== 'win32') throw new Error('Windows 探针只能在 Windows 本机执行')
  const root = process.env.SystemRoot ?? 'C:\\Windows'
  if (!win32.isAbsolute(root)) throw new Error('Windows 系统目录无效')
  const executable = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout } = await execute(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(prelude + script, 'utf16le').toString('base64')],
  { timeout: 5000, maxBuffer: MAX_OUTPUT, windowsHide: true, encoding: 'utf8' })
  return stdout
}

function document(stdout: string): any {
  if (Buffer.byteLength(stdout, 'utf8') > MAX_OUTPUT) throw new Error('Windows 探针响应超限')
  const value = JSON.parse(stdout.trim())
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.format !== 1) throw new Error('Windows 探针响应无效')
  return value
}
function sid(value: unknown): string {
  if (typeof value !== 'string' || value.length > 184 || !sidPattern.test(value)) throw new Error('Windows 用户身份未知')
  return value
}
function integer(value: unknown, label: string): number {
  // CIM's UInt64 values are emitted as decimal strings to avoid JSON precision loss.
  if (typeof value !== 'number' && !(typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value))) throw new Error(`Windows ${label}探针无效`)
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`Windows ${label}探针无效`)
  return n
}

export function parseWindowsUserIdentity(stdout: string): string {
  return sid(document(stdout).sid)
}
export async function windowsUserIdentity(): Promise<string> {
  return parseWindowsUserIdentity(await powershell("@{format=1;sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value}|ConvertTo-Json -Compress"))
}

export async function windowsBootIdentity(): Promise<string> {
  const value = (await powershell('(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks')).trim()
  if (!/^[1-9]\d{15,18}$/.test(value)) throw new Error('Windows 启动标识未知')
  return value
}

export function parseWindowsProcessIdentity(stdout: string): string | null {
  const value = document(stdout)
  if (value.exists === false && Object.keys(value).every(key => ['format', 'exists'].includes(key))) return null
  if (value.exists !== true || typeof value.created !== 'string' || !/^[1-9]\d{15,18}$/.test(value.created)) throw new Error('Windows 进程启动身份未知')
  return `${sid(value.sid)}:${value.created}`
}
export async function windowsProcessIdentity(pid: number): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffffffff) throw new Error('Windows 进程 PID 无效')
  // A successful CIM query with no match is the only source of null. Permission,
  // transport and process-owner errors reject, rather than looking like death.
  return parseWindowsProcessIdentity(await powershell(`$p=Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction Stop;
if($null -eq $p){@{format=1;exists=$false}|ConvertTo-Json -Compress}else{
 if($null -eq $p.CreationDate){throw 'Process creation time unavailable'};
 $owner=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid -ErrorAction Stop;
 if($owner.ReturnValue -ne 0 -or [string]::IsNullOrEmpty($owner.Sid)){throw 'Process owner unavailable'};
 @{format=1;exists=$true;sid=$owner.Sid;created=$p.CreationDate.ToUniversalTime().Ticks.ToString([Globalization.CultureInfo]::InvariantCulture)}|ConvertTo-Json -Compress
}`))
}

export function parseWindowsResourceSnapshot(stdout: string): WindowsResourceSnapshot {
  const value = document(stdout)
  const availableBytes = integer(value.availableKiB, '可用内存') * 1024
  if (!Number.isSafeInteger(availableBytes)
    || !Array.isArray(value.processes) || !value.processes.length || value.processes.length > 100000) throw new Error('Windows 资源快照无效')
  const seen = new Set<number>()
  const processes = value.processes.map((row: any) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Windows 进程快照无效')
    const pid = integer(row.pid, 'PID'), parent = integer(row.parent, '父进程'), rss = integer(row.rss, '工作集')
    if (pid > 0xffffffff || parent > 0xffffffff || seen.has(pid) || (pid !== 0 && pid === parent)) throw new Error('Windows 进程快照无效')
    seen.add(pid)
    return { pid, parent, rss }
  })
  return { availableBytes, processes }
}

let cached: { sampledAt: number; pending: Promise<WindowsResourceSnapshot> } | undefined
export async function windowsResourceSnapshot(): Promise<WindowsResourceSnapshot> {
  const now = performance.now()
  if (!cached || now - cached.sampledAt >= 1000) {
    const pending = powershell(`$memory=Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop;
$rows=@(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop|ForEach-Object {@{pid=[string]$_.ProcessId;parent=[string]$_.ParentProcessId;rss=[string]$_.WorkingSetSize}});
@{format=1;availableKiB=[string]$memory.FreePhysicalMemory;processes=$rows}|ConvertTo-Json -Compress -Depth 4`).then(parseWindowsResourceSnapshot)
    const entry = { sampledAt: now, pending }
    cached = entry
    void pending.catch(() => { if (cached === entry) cached = undefined })
  }
  // Both system memory and process-tree consumers share one bounded probe;
  // return a copy so neither consumer can corrupt the next caller's snapshot.
  return structuredClone(await cached.pending)
}
