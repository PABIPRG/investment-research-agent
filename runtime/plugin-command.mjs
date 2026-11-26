// Private preparation subprocess. EOF on its parent pipe stops the owned command tree,
// including when DSH is killed before plugin disposal can run.
import { spawn, execFile } from 'node:child_process'
import { join } from 'node:path'
const [command, ...args] = process.argv.slice(2)
if (!command) throw Error('Missing preparation command')
const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], detached: process.platform !== 'win32', windowsHide: true })
let stopping = false, timer
function signal(value) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') execFile(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000, windowsHide: true }, () => {})
  else { try { process.kill(-child.pid, value) } catch {} }
}
function stop() {
  if (stopping) return
  stopping = true; signal('SIGTERM'); timer = setTimeout(() => signal('SIGKILL'), 1000)
}
process.stdin.resume(); process.stdin.once('end', stop); process.stdin.once('error', stop)
process.once('SIGTERM', stop); process.once('SIGINT', stop)
child.once('error', () => { process.exitCode = 1; process.stdin.destroy() })
child.once('close', code => { clearTimeout(timer); process.stdin.destroy(); process.exitCode = code ?? 1 })
