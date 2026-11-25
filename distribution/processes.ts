import { execFile, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'

/** Only an in-memory ChildProcess created by this caller can be stopped here.
 * Never accepts a PID from persisted state. Windows has no POSIX process groups. */
export function interruptProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    const executable = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
    execFile(executable, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, error => {
      if (error && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    })
  } else {
    try { process.kill(-child.pid, signal) } catch {}
  }
}
