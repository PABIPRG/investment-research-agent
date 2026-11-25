import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { windowsResourceSnapshot } from './windows.js'

const execute = promisify(execFile)
export async function processTreeRss(root: number): Promise<number | null> {
  if (process.platform === 'win32') {
    try {
      const { processes } = await windowsResourceSnapshot()
      const included = new Set([root])
      let previous = 0
      while (previous !== included.size) { previous = included.size; for (const row of processes) if (included.has(row.parent)) included.add(row.pid) }
      if (!processes.some(row => row.pid === root)) return null
      const rss = processes.filter(row => included.has(row.pid)).reduce((sum, row) => sum + row.rss, 0)
      return Number.isSafeInteger(rss) ? rss : null
    } catch { return null }
  }
  if (!['darwin', 'linux'].includes(process.platform)) return null
  try {
    const { stdout } = await execute('ps', ['-axo', 'pid=,ppid=,rss='], { timeout: 2000, maxBuffer: 4 * 1024 * 1024 })
    const rows = stdout.trim().split('\n').map(line => line.trim().split(/\s+/).map(Number))
    if (rows.some(row => row.length !== 3 || row.some(n => !Number.isSafeInteger(n) || n < 0))) return null
    const included = new Set([root])
    let previous = 0
    while (previous !== included.size) { previous = included.size; for (const [pid, parent] of rows) if (included.has(parent)) included.add(pid) }
    if (!rows.some(([pid]) => pid === root)) return null
    // RSS sum is a conservative estimate, including shared pages; system pressure remains a separate signal.
    return rows.filter(([pid]) => included.has(pid)).reduce((sum, row) => sum + row[2] * 1024, 0)
  } catch { return null }
}
